/**
 * PEGS · Personal knowledge system — UI (V0.6)
 *
 * Reads the knowledge graph from localStorage (hydrated from the server by
 * pegs-sync) and renders it as a browsable, searchable hierarchy with a detail
 * panel. It never scores anything: abilities stay in the skill tree.
 *
 * Automatic analysis is opt-in and idempotent: the same record content is never
 * sent twice unless the owner explicitly presses re-analyse.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  applyKnowledgeExtraction,
  deleteKnowledgeEntity,
  knowledgeChildren,
  knowledgeEntityById,
  knowledgePath,
  knowledgeStats,
  normalizeKnowledgeName,
  pruneKnowledgeRecord,
  sanitizeKnowledgeState,
  searchKnowledge,
  setKnowledgeParent,
  setKnowledgeType,
  type KnowledgeEntity,
  type KnowledgeEntityType,
  type KnowledgeExtraction,
  type KnowledgeState
} from '../shared/knowledge.js';
import { KNOWLEDGE_ENTITY_TYPES } from '../shared/knowledge.js';
import type { SkillTree } from '../shared/skill-tree.js';
import { isAbilityNode, reclassifyFromKnowledge } from '../shared/skill-tree.js';
import { LocalSkillTreeRepository } from './skill-tree-store.js';
import { LocalGrowthRepository, type GrowthRecord } from './growth-store.js';
import { rememberDeletedKnowledge } from './pegs-sync.js';
import { navigateStudio } from './studio.js';
import {
  DEFAULT_KNOWLEDGE_SETTINGS,
  LocalKnowledgeRepository,
  type KnowledgeSettings,
  type KnowledgeStorageStatus
} from './knowledge-store.js';

const copyEn = {
  entry: 'KNOWLEDGE',
  eyebrow: 'PERSONAL KNOWLEDGE / AUTO-GROWING',
  title: 'What you have learned',
  intro:
    'Topics, concepts, tools, resources and abilities, linked to the records they came from. Knowledge is never a score — abilities live in the ability tree.',
  statEntities: 'NODES',
  statIdeas: 'KNOWLEDGE',
  statConcepts: 'CONCEPTS',
  statRelations: 'LINKS',
  statSources: 'SOURCE RECORDS',
  statDomains: 'FIELDS',
  search: 'Search knowledge, aliases, definitions…',
  typeAll: 'All types',
  auto: 'Auto-analyse new records',
  autoHint: 'Off by default. When on, saving a record sends it to the model once.',
  analysePending: 'ANALYSE UNPROCESSED',
  statusIdle: 'Nothing analysed by you yet',
  statusBusy: 'Analysing {count} record(s)…',
  statusDone: '{records} records analysed · {entities} nodes',
  emptyTreeTitle: 'No knowledge yet',
  emptyTreeBody: 'Save a growth record, then press KNOWLEDGE on it. Or switch on auto-analysis above.',
  emptyDetailTitle: 'Select a knowledge node',
  emptyDetailBody: 'Each node keeps its definition, aliases, sources, related knowledge and linked abilities.',
  treeCount: '{count} nodes',
  treeTitle: 'KNOWLEDGE TREE',
  detailPath: 'PATH',
  detailType: 'TYPE',
  detailDomain: 'FIELD',
  detailOrigin: 'ORIGIN',
  detailUpdated: 'UPDATED',
  definitionEmpty: 'No definition recorded. Re-analyse the source record to fill it in.',
  aliases: 'ALIASES',
  abilities: 'LINKED ABILITIES',
  abilitiesEmpty: 'No ability linked. Knowledge does not create a score by itself.',
  abilitiesHint: 'A link explains what this knowledge supports. It never means the ability is already scored.',
  related: 'RELATED KNOWLEDGE',
  relatedEmpty: 'No related node yet.',
  prerequisites: 'LEARNED AFTER',
  prerequisitesEmpty: 'No dependency recorded.',
  sources: 'SOURCE RECORDS',
  sourcesEmpty: 'The source records were deleted. The node is kept, unverified.',
  reanalyze: 'RE-ANALYSE',
  sourceDeleted: 'Record deleted',
  manual: 'MANUAL CORRECTION',
  parentLabel: 'Parent category',
  parentNone: 'No parent (root)',
  typeLabel: 'Node type',
  delete: 'DELETE NODE',
  confirmDelete: 'DELETE?',
  cancel: 'CANCEL',
  deleteHint: 'Children move up one level. Source records are not touched.',
  toastCreated: 'Knowledge updated · {created} new, {updated} merged',
  toastNone: 'No new knowledge found — the record is stored anyway',
  toastSaved: 'Knowledge node updated',
  toastDeleted: 'Knowledge node deleted',
  noticeNotConfigured: 'AI is not configured on the server, so nothing was analysed.',
  noticeFailed: 'Knowledge analysis failed: {detail}',
  noticeInvalid: 'The model returned an unusable result; the record was left unchanged.',
  noticeRate: 'Too many analyses in a minute. Wait a moment.',
  noticeTimeout: 'The model did not answer in time. Retry, or raise PEGS_AI_TIMEOUT_MS.',
  noticeCorrupt: 'Saved knowledge data was partly unreadable; valid nodes were kept.',
  noticeReclassified: '{count} scored node(s) were reclassified as tools, platforms or concepts from the knowledge graph. Scores and history are kept; they no longer count toward the ability average.',
  noticeUnavailable: 'Local storage is unavailable, so knowledge cannot be cached in this browser.',
  noticeNoRecord: 'That record is no longer available.',
  originAi: 'AI extracted',
  originManual: 'Manual',
  originPlaceholder: 'Structural',
  typeKnowledge: 'knowledge',
  typeConcept: 'concept',
  typeAbility: 'ability',
  typeTool: 'tool',
  typePlatform: 'platform',
  typeResource: 'resource',
  typePractice: 'practice',
  typeOutcome: 'outcome',
  unscoped: 'Unfiled'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  entry: '知识体系',
  eyebrow: '个人知识体系 / 自动生长',
  title: '你都学过什么',
  intro: '把知识、概念、工具、资源和能力分开管理，并保留每一条的来源记录。知识本身不评分 —— 能力在能力树里。',
  statEntities: '知识节点',
  statIdeas: '知识',
  statConcepts: '概念',
  statRelations: '关联',
  statSources: '来源记录',
  statDomains: '领域',
  search: '搜索知识、别名或说明…',
  typeAll: '全部类型',
  auto: '自动分析新记录',
  autoHint: '默认关闭。开启后，保存记录时会自动调用一次模型。',
  analysePending: '分析未整理记录',
  statusIdle: '还没有手动整理过记录',
  statusBusy: '正在分析 {count} 条记录…',
  statusDone: '已整理 {records} 条记录 · {entities} 个节点',
  emptyTreeTitle: '还没有知识节点',
  emptyTreeBody: '先保存一条成长记录，再点该记录的「提取知识」；或者打开上方的自动分析。',
  emptyDetailTitle: '选择一个知识节点',
  emptyDetailBody: '每个节点都会保留说明、别名、来源记录、相关知识以及关联能力。',
  treeCount: '{count} 个节点',
  treeTitle: '知识树',
  detailPath: '分类路径',
  detailType: '类型',
  detailDomain: '领域',
  detailOrigin: '来源方式',
  detailUpdated: '更新时间',
  definitionEmpty: '还没有说明。可以重新分析来源记录来补全。',
  aliases: '别名',
  abilities: '关联能力',
  abilitiesEmpty: '还没有关联能力。知识本身不会直接产生评分。',
  abilitiesHint: '关联只说明这条知识支撑哪个能力，不代表该能力已经获得评分。',
  related: '相关知识',
  relatedEmpty: '还没有相关知识。',
  prerequisites: '前置知识',
  prerequisitesEmpty: '没有记录依赖关系。',
  sources: '来源记录',
  sourcesEmpty: '来源记录已删除。节点保留，但不再视为新证据。',
  reanalyze: '重新分析',
  sourceDeleted: '记录已删除',
  manual: '手动修正',
  parentLabel: '父级分类',
  parentNone: '无父级（根节点）',
  typeLabel: '节点类型',
  delete: '删除节点',
  confirmDelete: '确认删除？',
  cancel: '取消',
  deleteHint: '删除后子节点会上移一级，来源记录不受影响。',
  toastCreated: '知识已更新 · 新增 {created} 个，合并 {updated} 个',
  toastNone: '没有发现新知识 —— 记录本身已保留',
  toastSaved: '知识节点已更新',
  toastDeleted: '知识节点已删除',
  noticeNotConfigured: '服务端尚未配置 AI，本次没有执行分析。',
  noticeFailed: '知识分析失败：{detail}',
  noticeInvalid: '模型返回的结果不可用，记录未被改动。',
  noticeRate: '一分钟内请求过多，请稍后再试。',
  noticeTimeout: '模型响应超时，可调大 PEGS_AI_TIMEOUT_MS 后重试。',
  noticeCorrupt: '知识数据有部分无法读取，已保留有效节点。',
  noticeReclassified: '已根据知识体系把 {count} 个节点重新归类为工具、平台或概念。评分与历史全部保留，但不再计入能力平均分。',
  noticeUnavailable: '当前浏览器无法使用本地存储，知识体系无法缓存。',
  noticeNoRecord: '找不到这条记录，可能已被删除。',
  originAi: 'AI 抽取',
  originManual: '手动',
  originPlaceholder: '结构分类',
  typeKnowledge: '知识',
  typeConcept: '概念',
  typeAbility: '能力',
  typeTool: '工具',
  typePlatform: '平台',
  typeResource: '资源',
  typePractice: '实践',
  typeOutcome: '成果',
  unscoped: '未归类'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};

const typeKeys: Record<KnowledgeEntityType, CopyKey> = {
  knowledge: 'typeKnowledge',
  concept: 'typeConcept',
  ability: 'typeAbility',
  tool: 'typeTool',
  platform: 'typePlatform',
  resource: 'typeResource',
  practice: 'typePractice',
  outcome: 'typeOutcome'
};

function typeLabel(type: KnowledgeEntityType): string {
  return text(typeKeys[type]);
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatStamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  content?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

interface KnowledgeRefs {
  section: HTMLElement;
  stats: HTMLElement;
  search: HTMLInputElement;
  typeFilter: HTMLSelectElement;
  auto: HTMLInputElement;
  analyse: HTMLButtonElement;
  status: HTMLElement;
  notice: HTMLElement;
  tree: HTMLElement;
  detail: HTMLElement;
  treeCount: HTMLElement;
}

interface ExtractRequest {
  recordId: string;
  content: string;
  createdAt?: string;
  category?: string;
}

class KnowledgeView {
  private readonly root: HTMLElement;
  private readonly repository = new LocalKnowledgeRepository();
  private readonly skillRepository = new LocalSkillTreeRepository();
  private readonly growthRepository = new LocalGrowthRepository();
  private readonly refs: KnowledgeRefs;

  private state: KnowledgeState;
  private tree: SkillTree | null = null;
  private records: GrowthRecord[] = [];
  private settings: KnowledgeSettings = { ...DEFAULT_KNOWLEDGE_SETTINGS };
  private storageStatus: KnowledgeStorageStatus = 'empty';
  private selectedId: string | null = null;
  private query = '';
  private typeFilter: KnowledgeEntityType | 'all' = 'all';
  private busy = new Set<string>();
  private notice: { message: string; tone: 'info' | 'error' } | null = null;
  private deleteArmed = false;
  private analysing = 0;
  private returnToArchive: { recordId: string; title: string } | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.state = sanitizeKnowledgeState(null).state;
    this.refs = this.build();
    this.bind();
    this.applyCopy();
    void this.refresh();
  }

  /* ------------------------------- DOM ------------------------------- */

  private build(): KnowledgeRefs {
    const root = this.root;
    root.classList.add('knowledge');

    const head = element('div', 'kn-head');
    const headCopy = element('div');
    const eyebrow = element('p', 'eyebrow');
    eyebrow.dataset.kn = 'eyebrow';
    const title = element('h2');
    title.id = 'knowledgeTitle';
    title.dataset.kn = 'title';
    const intro = element('p', 'kn-intro');
    intro.dataset.kn = 'intro';
    headCopy.append(eyebrow, title, intro);
    head.append(headCopy);

    const stats = element('div', 'kn-stats');

    const toolbar = element('div', 'kn-toolbar');
    const search = element('input', 'kn-search');
    search.type = 'search';
    search.dataset.kn = 'search';
    const typeFilter = element('select', 'kn-select');
    const all = element('option', undefined, 'All types');
    all.value = 'all';
    typeFilter.append(all);
    for (const type of KNOWLEDGE_ENTITY_TYPES) {
      const option = element('option', undefined, type);
      option.value = type;
      typeFilter.append(option);
    }
    const autoLabel = element('label', 'kn-auto');
    const auto = element('input');
    auto.type = 'checkbox';
    const autoText = element('span');
    autoText.dataset.kn = 'auto';
    const autoHint = element('small');
    autoHint.dataset.kn = 'autoHint';
    autoLabel.append(auto, autoText, autoHint);
    const analyse = element('button', 'kn-link-btn');
    analyse.type = 'button';
    analyse.dataset.kn = 'analysePending';
    const status = element('span', 'kn-status');
    status.dataset.state = 'idle';
    toolbar.append(search, typeFilter, autoLabel, analyse, status);

    const notice = element('p', 'kn-notice');
    notice.hidden = true;
    notice.setAttribute('role', 'status');

    const layout = element('div', 'kn-layout');
    const treePanel = element('div', 'kn-panel');
    const treeHead = element('div', 'kn-panel-head');
    const treeLabel = element('span');
    treeLabel.dataset.kn = 'treeTitle';
    const treeCount = element('span', undefined, '0');
    treeHead.append(treeLabel, treeCount);
    const tree = element('div', 'kn-tree');
    treePanel.append(treeHead, tree);

    const detailPanel = element('div', 'kn-panel');
    const detailHead = element('div', 'kn-panel-head');
    const detailLabel = element('span');
    detailLabel.dataset.kn = 'detailType';
    detailHead.append(detailLabel);
    const detail = element('div', 'kn-detail');
    detailPanel.append(detailHead, detail);

    layout.append(treePanel, detailPanel);
    root.replaceChildren(head, stats, toolbar, notice, layout);

    return { section: root, stats, search, typeFilter, auto, analyse, status, notice, tree, detail, treeCount };
  }

  private bind(): void {
    this.refs.search.addEventListener('input', () => {
      this.query = this.refs.search.value;
      this.renderTree();
    });
    this.refs.typeFilter.addEventListener('change', () => {
      this.typeFilter = this.refs.typeFilter.value === 'all' ? 'all' : (this.refs.typeFilter.value as KnowledgeEntityType);
      this.renderTree();
    });
    this.refs.auto.addEventListener('change', () => {
      this.settings = this.repository.saveSettings({ ...this.settings, autoAnalyze: this.refs.auto.checked });
      this.renderToolbar();
    });
    this.refs.analyse.addEventListener('click', () => void this.analysePending());
    this.refs.tree.addEventListener('click', event => {
      const id = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-entity-id]')?.dataset.entityId;
      if (!id) return;
      this.selectedId = id;
      this.deleteArmed = false;
      this.renderTree();
      this.renderDetail();
    });
    this.refs.detail.addEventListener('click', event => void this.handleDetailClick(event));
    this.refs.detail.addEventListener('change', event => void this.handleDetailChange(event));

    document.addEventListener('pegs:extract-knowledge', event => {
      const detail = (event as CustomEvent<ExtractRequest>).detail;
      if (!detail || !detail.recordId) return;
      void this.analyseRecord(detail.recordId, detail.content, 'manual');
    });
    document.addEventListener('pegs:record-saved', event => {
      if (!this.settings.autoAnalyze) return;
      const detail = (event as CustomEvent<{ record?: GrowthRecord; auto?: boolean } | GrowthRecord>).detail;
      // V0.6.2: an explicit save-only / save-and-analyse choice overrides the
      // automatic setting, so the record is not analysed twice.
      const record = detail && 'record' in detail ? detail.record : (detail as GrowthRecord | undefined);
      if (detail && 'auto' in detail && detail.auto === false) return;
      if (!record?.id) return;
      void this.analyseRecord(record.id, record.content, 'auto');
    });
    document.addEventListener('pegs:record-deleted', event => void this.handleRecordDeleted((event as CustomEvent<string>).detail));
    document.addEventListener('pegs:select-knowledge', event => {
      const payload = (event as CustomEvent<string | { id?: string; fromRecordId?: string; fromTitle?: string }>).detail;
      const entityId = typeof payload === 'string' ? payload : payload?.id;
      if (!entityId) return;
      this.selectedId = entityId;
      this.returnToArchive =
        typeof payload === 'object' && payload?.fromRecordId
          ? { recordId: payload.fromRecordId, title: payload.fromTitle ?? '' }
          : null;
      this.query = '';
      this.typeFilter = 'all';
      this.refs.search.value = '';
      this.refs.typeFilter.value = 'all';
      this.render();
      this.refs.tree.querySelector<HTMLElement>(`[data-entity-id="${entityId}"]`)?.scrollIntoView({ block: 'nearest' });
    });
    document.addEventListener('pegs:growth-changed', () => void this.refreshRecords());
    document.addEventListener('pegs:skilltree-changed', () => void this.refreshTree());
    document.addEventListener('devtree:localechange', () => {
      this.applyCopy();
      this.render();
    });
    window.addEventListener('storage', event => {
      if (event.key && !event.key.startsWith('pegs.knowledge.')) return;
      void this.refresh();
    });
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.root.querySelectorAll<HTMLElement>('[data-kn]').forEach(node => {
      const key = node.dataset.kn as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    this.refs.search.placeholder = dictionary.search;
    const options = Array.from(this.refs.typeFilter.options);
    if (options[0]) options[0].textContent = dictionary.typeAll;
    options.slice(1).forEach(option => {
      const type = option.value as KnowledgeEntityType;
      option.textContent = typeLabel(type);
    });
    const entry = document.querySelector<HTMLElement>('#knowledgeEntryLabel');
    if (entry) entry.textContent = dictionary.entry;
  }

  /* ------------------------------- data ------------------------------- */

  private async refresh(): Promise<void> {
    const stored = this.repository.load();
    this.state = stored.state;
    this.storageStatus = stored.status;
    this.settings = this.repository.loadSettings();
    await Promise.all([this.refreshRecords(), this.refreshTree()]);
    if (this.selectedId && !knowledgeEntityById(this.state, this.selectedId)) this.selectedId = null;
    if (!this.selectedId) this.selectedId = this.state.entities[0]?.id ?? null;
    this.render();
  }

  private async refreshRecords(): Promise<void> {
    const result = await this.growthRepository.load();
    this.records = result.records;
    this.renderDetail();
    this.renderStatus();
  }

  private async refreshTree(): Promise<void> {
    const result = await this.skillRepository.loadTree();
    this.tree = result.tree;
    // V0.6 migration: the graph may know that a scored node is really a concept,
    // a tool or a resource. Reclassify in place — ids, scores and history stay.
    if (this.state.entities.length > 0) {
      const reclassified = reclassifyFromKnowledge(this.tree, this.state);
      if (reclassified.changes.length > 0) {
        await this.skillRepository.saveTree(reclassified.tree);
        this.tree = reclassified.tree;
        this.notice = {
          message: fill(text('noticeReclassified'), { count: reclassified.changes.length }),
          tone: 'info'
        };
        this.renderNotice();
        document.dispatchEvent(new CustomEvent('pegs:skilltree-changed'));
      }
    }
    this.renderDetail();
  }

  private entityHints(): Array<{ name: string; type: string; domain: string }> {
    return this.state.entities.slice(0, 200).map(entity => ({ name: entity.name, type: entity.type, domain: entity.domain }));
  }

  private abilityIndex(): Map<string, string> {
    const index = new Map<string, string>();
    for (const node of this.tree?.nodes ?? []) {
      if (!isAbilityNode(node)) continue;
      index.set(normalizeKnowledgeName(node.name), node.id);
      for (const alias of node.aliases) {
        const key = normalizeKnowledgeName(alias);
        if (!index.has(key)) index.set(key, node.id);
      }
    }
    return index;
  }

  private async analyseRecord(recordId: string, content: string, reason: 'manual' | 'auto'): Promise<void> {
    if (this.busy.has(recordId)) return;
    if (reason === 'auto' && this.repository.isFresh(recordId, content)) return;
    this.busy.add(recordId);
    this.analysing += 1;
    this.notice = null;
    this.renderStatus();
    try {
      const response = await fetch('/api/knowledge/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: content,
          sourceType: 'growth-record',
          sourceRecordId: recordId,
          knownEntities: this.entityHints()
        }),
        signal: AbortSignal.timeout(150_000)
      });
      const data = (await response.json().catch(() => null)) as
        | { extraction?: KnowledgeExtraction; model?: string; error?: string; code?: string }
        | null;
      if (!response.ok) {
        const code = data?.code;
        if (code === 'ai_not_configured') throw new Error(text('noticeNotConfigured'));
        if (code === 'ai_timeout') throw new Error(text('noticeTimeout'));
        if (code === 'rate_limited') throw new Error(text('noticeRate'));
        if (code === 'ai_invalid_response') throw new Error(text('noticeInvalid'));
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      const extraction = data?.extraction;
      if (!extraction || !Array.isArray(extraction.entities)) throw new Error(text('noticeInvalid'));

      const applied = applyKnowledgeExtraction(this.state, extraction, {
        sourceRecordId: recordId,
        abilityIndex: this.abilityIndex()
      });
      this.state = this.repository.save(applied.state);
      this.repository.markExtracted(recordId, content, extraction.entities.length);
      this.storageStatus = 'ok';
      document.dispatchEvent(new CustomEvent('pegs:knowledge-changed'));
      if (applied.created.length > 0) this.selectedId = applied.created[0] ?? this.selectedId;
      this.notice = { message: fill(text('toastCreated'), { created: applied.created.length, updated: applied.updated.length }), tone: 'info' };
      if (applied.created.length === 0 && applied.updated.length === 0) {
        this.notice = { message: text('toastNone'), tone: 'info' };
      }
      this.render();
    } catch (error) {
      this.notice = { message: fill(text('noticeFailed'), { detail: error instanceof Error ? error.message : 'unknown' }), tone: 'error' };
      this.renderNotice();
      document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: this.notice.message }));
    } finally {
      this.busy.delete(recordId);
      this.analysing = Math.max(0, this.analysing - 1);
      this.renderStatus();
    }
  }

  private async analysePending(): Promise<void> {
    if (this.analysing > 0) return;
    const pending = this.records.filter(record => !this.repository.isFresh(record.id, record.content)).slice(0, 3);
    if (pending.length === 0) {
      this.notice = { message: text('toastNone'), tone: 'info' };
      this.renderNotice();
      return;
    }
    for (const record of pending) {
      await this.analyseRecord(record.id, record.content, 'manual');
    }
  }

  private async handleRecordDeleted(recordId: string): Promise<void> {
    if (!recordId) return;
    const pruned = pruneKnowledgeRecord(this.state, recordId);
    this.repository.forgetRecord(recordId);
    if (pruned !== this.state) {
      this.state = this.repository.save(pruned);
      if (this.selectedId && !knowledgeEntityById(this.state, this.selectedId)) this.selectedId = null;
      this.render();
    }
    await this.refreshRecords();
  }

  /* ------------------------------ render ------------------------------ */

  private render(): void {
    this.applyCopy();
    this.renderStats();
    this.renderToolbar();
    this.renderNotice();
    this.renderTree();
    this.renderDetail();
  }

  private renderStats(): void {
    const stats = knowledgeStats(this.state);
    const cell = (value: string, label: CopyKey): HTMLElement => {
      const wrap = element('div', 'kn-stat');
      wrap.append(element('b', undefined, value), element('span', undefined, text(label)));
      return wrap;
    };
    this.refs.stats.replaceChildren(
      cell(String(stats.total), 'statEntities'),
      cell(String(stats.knowledge), 'statIdeas'),
      cell(String(stats.concepts), 'statConcepts'),
      cell(String(stats.relations), 'statRelations'),
      cell(String(stats.sources), 'statSources'),
      cell(String(stats.domains), 'statDomains')
    );
  }

  private renderToolbar(): void {
    this.refs.auto.checked = this.settings.autoAnalyze;
    this.refs.analyse.disabled = this.analysing > 0;
    this.refs.analyse.textContent = text('analysePending');
    this.renderStatus();
  }

  private renderStatus(): void {
    const stats = knowledgeStats(this.state);
    const status = this.refs.status;
    if (this.analysing > 0) {
      status.textContent = fill(text('statusBusy'), { count: this.analysing });
      status.dataset.state = 'busy';
      return;
    }
    status.dataset.state = 'idle';
    status.textContent =
      stats.total > 0 ? fill(text('statusDone'), { records: stats.sources, entities: stats.total }) : text('statusIdle');
  }

  private renderNotice(): void {
    const messages: string[] = [];
    if (this.notice) messages.push(this.notice.message);
    if (this.storageStatus === 'corrupt') messages.push(text('noticeCorrupt'));
    if (this.storageStatus === 'unavailable') messages.push(text('noticeUnavailable'));
    this.refs.notice.hidden = messages.length === 0;
    this.refs.notice.textContent = messages.join(' ');
    this.refs.notice.dataset.tone = this.notice?.tone ?? 'info';
  }

  private filteredEntities(): KnowledgeEntity[] {
    let list = this.state.entities;
    if (this.typeFilter !== 'all') list = list.filter(entity => entity.type === this.typeFilter);
    if (this.query.trim()) {
      const matched = new Set(searchKnowledge(this.state, this.query).map(entity => entity.id));
      list = list.filter(entity => matched.has(entity.id));
    }
    return list;
  }

  private renderTree(): void {
    const list = this.filteredEntities();
    this.refs.treeCount.textContent = fill(text('treeCount'), { count: list.length });
    if (this.state.entities.length === 0) {
      const empty = element('div', 'kn-empty');
      empty.append(element('b', undefined, text('emptyTreeTitle')), element('span', undefined, text('emptyTreeBody')));
      this.refs.tree.replaceChildren(empty);
      return;
    }
    if (list.length === 0) {
      const empty = element('div', 'kn-empty');
      empty.append(element('b', undefined, text('emptyTreeTitle')), element('span', undefined, text('search')));
      this.refs.tree.replaceChildren(empty);
      return;
    }

    const filtered = this.query.trim() || this.typeFilter !== 'all';
    const allowed = new Set(list.map(entity => entity.id));
    const container = element('div');

    if (filtered) {
      for (const entity of list.sort((left, right) => left.name.localeCompare(right.name))) {
        container.append(this.nodeButton(entity, 0));
      }
      this.refs.tree.replaceChildren(container);
      return;
    }

    const groups = new Map<string, KnowledgeEntity[]>();
    for (const entity of list.filter(item => !item.parentId || !allowed.has(item.parentId))) {
      const domain = entity.domain || text('unscoped');
      const bucket = groups.get(domain) ?? [];
      bucket.push(entity);
      groups.set(domain, bucket);
    }
    for (const [domain, roots] of [...groups.entries()].sort((left, right) => left[0].localeCompare(right[0]))) {
      const heading = element('p', 'kn-group', domain);
      container.append(heading);
      const ul = element('ul', 'kn-branch');
      for (const root of roots.sort((left, right) => left.name.localeCompare(right.name))) {
        ul.append(this.branchItem(root, 0, allowed));
      }
      container.append(ul);
    }
    this.refs.tree.replaceChildren(container);
  }

  private branchItem(entity: KnowledgeEntity, depth: number, allowed: Set<string>): HTMLLIElement {
    const item = element('li');
    item.append(this.nodeButton(entity, depth));
    if (depth >= 5) return item;
    const children = knowledgeChildren(this.state, entity.id)
      .filter(child => allowed.has(child.id))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (children.length === 0) return item;
    const ul = element('ul', 'kn-branch');
    for (const child of children) ul.append(this.branchItem(child, depth + 1, allowed));
    item.append(ul);
    return item;
  }

  private nodeButton(entity: KnowledgeEntity, depth: number): HTMLElement {
    const button = element('button', 'kn-node');
    button.type = 'button';
    button.dataset.entityId = entity.id;
    button.setAttribute('aria-current', String(this.selectedId === entity.id));
    button.style.paddingLeft = `${8 + depth * 4}px`;
    const badge = element('span', 'kn-badge', typeLabel(entity.type));
    badge.dataset.type = entity.type;
    const name = element('span', 'kn-node-name', entity.name);
    name.title = entity.definition || entity.name;
    const count = element('small', undefined, String(entity.sourceRecordIds.length));
    count.title = text('sources');
    button.append(badge, name, count);
    return button;
  }

  private renderDetail(): void {
    const detail = this.refs.detail;
    const entity = this.selectedId ? knowledgeEntityById(this.state, this.selectedId) : undefined;
    if (!entity) {
      const empty = element('div', 'kn-empty');
      empty.append(element('b', undefined, text('emptyDetailTitle')), element('span', undefined, text('emptyDetailBody')));
      detail.replaceChildren(empty);
      return;
    }

    const typeBadge = element('span', 'kn-badge', typeLabel(entity.type));
    typeBadge.dataset.type = entity.type;
    const title = element('h3', undefined, entity.name);
    const path = knowledgePath(this.state, entity).map(item => item.name).join(' → ');
    const pathLine = element('p', 'kn-detail-path', `${text('detailPath')}: ${path}`);
    const definition = element(
      'p',
      'kn-detail-definition',
      entity.definition || text('definitionEmpty')
    );

    const meta = element('div', 'kn-chips');
    for (const value of [
      `${text('detailDomain')}: ${entity.domain || '—'}`,
      `${text('detailOrigin')}: ${text(entity.origin === 'manual' ? 'originManual' : entity.origin === 'placeholder' ? 'originPlaceholder' : 'originAi')}`,
      `${text('detailUpdated')}: ${formatStamp(entity.updatedAt)}`
    ]) {
      meta.append(element('span', 'kn-chip', value));
    }

    const backBar = this.returnToArchive
      ? (() => {
          const origin = this.returnToArchive;
          const wrap = element('div', 'pegs-archive-return');
          const backBtn = element(
            'button',
            'pegs-archive-return-btn',
            getLocale() === 'zh' ? '← 返回成长档案详情' : '← Back to Growth Archive'
          );
          backBtn.type = 'button';
          backBtn.addEventListener('click', () => {
            this.returnToArchive = null;
            this.renderDetail();
            navigateStudio('growth');
            document.dispatchEvent(new CustomEvent<string>('pegs:open-record-detail', { detail: origin.recordId }));
          });
          wrap.append(backBtn);
          if (origin.title) wrap.append(element('span', 'pegs-archive-return-note', origin.title));
          return wrap;
        })()
      : null;

    detail.replaceChildren(...(backBar ? [backBar, typeBadge, title, pathLine, definition, meta] : [typeBadge, title, pathLine, definition, meta]));

    if (entity.aliases.length > 0) {
      detail.append(
        this.section(
          text('aliases'),
          entity.aliases.map(alias => element('span', 'kn-chip', alias))
        )
      );
    }

    // Linked abilities (skill tree nodes). Knowledge never implies a score.
    const abilities = entity.abilityNodeIds
      .map(id => this.tree?.nodes.find(node => node.id === id))
      .filter((node): node is NonNullable<typeof node> => Boolean(node));
    const abilityChips = abilities.map(node => {
      const chip = element('span', 'kn-chip', `${node.name} · ${node.score ?? '—'}`);
      chip.dataset.kind = 'ability';
      return chip;
    });
    const abilitySection = this.section(
      text('abilities'),
      abilityChips.length > 0 ? abilityChips : [element('span', 'kn-hint', text('abilitiesEmpty'))]
    );
    abilitySection.append(element('p', 'kn-hint', text('abilitiesHint')));
    detail.append(abilitySection);

    const related = entity.relatedEntityIds
      .map(id => knowledgeEntityById(this.state, id))
      .filter((item): item is KnowledgeEntity => Boolean(item));
    detail.append(
      this.section(
        text('related'),
        related.length > 0
          ? related.map(item => {
              const chip = element('button', 'kn-chip', `${item.name} · ${typeLabel(item.type)}`);
              chip.type = 'button';
              chip.dataset.knAction = 'select';
              chip.dataset.entityId = item.id;
              return chip;
            })
          : [element('span', 'kn-hint', text('relatedEmpty'))]
      )
    );

    const prerequisites = this.state.relations
      .filter(relation => relation.type === 'prerequisite' && relation.toId === entity.id)
      .map(relation => knowledgeEntityById(this.state, relation.fromId))
      .filter((item): item is KnowledgeEntity => Boolean(item));
    detail.append(
      this.section(
        text('prerequisites'),
        prerequisites.length > 0
          ? prerequisites.map(item => {
              const chip = element('button', 'kn-chip', item.name);
              chip.type = 'button';
              chip.dataset.knAction = 'select';
              chip.dataset.entityId = item.id;
              return chip;
            })
          : [element('span', 'kn-hint', text('prerequisitesEmpty'))]
      )
    );

    // Sources: the raw records behind this node, with a re-analysis action.
    const sources = entity.sourceRecordIds.map(id => this.records.find(record => record.id === id));
    const sourceBlocks: HTMLElement[] = [];
    if (sources.every(item => !item)) {
      sourceBlocks.push(element('p', 'kn-hint', text('sourcesEmpty')));
    }
    entity.sourceRecordIds.forEach((id, index) => {
      const record = sources[index];
      const block = element('div', 'kn-source');
      if (!record) {
        block.append(element('time', undefined, text('sourceDeleted')));
        return;
      }
      const stamp = element('time', undefined, formatStamp(record.createdAt));
      const body = element('p', undefined, record.content.length > 220 ? `${record.content.slice(0, 220)}…` : record.content);
      const foot = element('div', 'kn-source-foot');
      const again = element('button', 'kn-link-btn', text('reanalyze'));
      again.type = 'button';
      again.dataset.knAction = 'reanalyze';
      again.dataset.recordId = record.id;
      foot.append(again);
      block.append(stamp, body, foot);
      sourceBlocks.push(block);
    });
    detail.append(this.section(text('sources'), sourceBlocks));

    // Manual correction: parent, type, delete.
    const manual = element('div', 'kn-section');
    manual.append(element('h4', undefined, text('manual')));

    const parentField = element('label', 'kn-field');
    parentField.append(element('span', undefined, text('parentLabel')));
    const parentSelect = element('select');
    parentSelect.dataset.knParent = 'true';
    const none = element('option', undefined, text('parentNone'));
    none.value = '';
    parentSelect.append(none);
    for (const candidate of this.state.entities
      .filter(item => item.id !== entity.id && (item.type === 'knowledge' || item.type === 'concept'))
      .sort((left, right) => left.name.localeCompare(right.name))) {
      const option = element('option', undefined, `${candidate.name} · ${candidate.domain || '—'}`);
      option.value = candidate.id;
      parentSelect.append(option);
    }
    parentSelect.value = entity.parentId ?? '';
    parentField.append(parentSelect);

    const typeField = element('label', 'kn-field');
    typeField.append(element('span', undefined, text('typeLabel')));
    const typeSelect = element('select');
    typeSelect.dataset.knType = 'true';
    for (const type of KNOWLEDGE_ENTITY_TYPES) {
      const option = element('option', undefined, typeLabel(type));
      option.value = type;
      typeSelect.append(option);
    }
    typeSelect.value = entity.type;
    typeField.append(typeSelect);

    const actions = element('div', 'kn-chips');
    const remove = element('button', 'kn-link-btn', this.deleteArmed ? text('confirmDelete') : text('delete'));
    remove.type = 'button';
    remove.dataset.knAction = this.deleteArmed ? 'delete-confirm' : 'delete';
    remove.dataset.danger = 'true';
    actions.append(remove);
    if (this.deleteArmed) {
      const cancel = element('button', 'kn-link-btn', text('cancel'));
      cancel.type = 'button';
      cancel.dataset.knAction = 'delete-cancel';
      actions.append(cancel);
    }

    manual.append(parentField, typeField, actions, element('p', 'kn-hint', text('deleteHint')));
    detail.append(manual);
  }

  private section(label: string, children: HTMLElement[]): HTMLElement {
    const wrap = element('div', 'kn-section');
    wrap.append(element('h4', undefined, label), element('div', 'kn-chips'));
    const chips = wrap.querySelector<HTMLElement>('.kn-chips')!;
    chips.append(...children);
    return wrap;
  }

  private async handleDetailClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLElement>('[data-kn-action]')?.dataset.knAction;
    if (!action) return;
    const entity = this.selectedId ? knowledgeEntityById(this.state, this.selectedId) : undefined;

    if (action === 'select') {
      const id = target.closest<HTMLElement>('[data-entity-id]')?.dataset.entityId;
      if (!id) return;
      this.selectedId = id;
      this.deleteArmed = false;
      this.renderTree();
      this.renderDetail();
      return;
    }
    if (action === 'reanalyze') {
      const recordId = target.closest<HTMLElement>('[data-record-id]')?.dataset.recordId;
      const record = recordId ? this.records.find(item => item.id === recordId) : undefined;
      if (!record) {
        this.notice = { message: text('noticeNoRecord'), tone: 'error' };
        this.renderNotice();
        return;
      }
      await this.analyseRecord(record.id, record.content, 'manual');
      return;
    }
    if (action === 'delete') {
      this.deleteArmed = true;
      this.renderDetail();
      return;
    }
    if (action === 'delete-cancel') {
      this.deleteArmed = false;
      this.renderDetail();
      return;
    }
    if (action === 'delete-confirm' && entity) {
      // V0.6.1: a durable tombstone stops an older tab from restoring the node.
      rememberDeletedKnowledge(entity.id);
      this.state = this.repository.save(deleteKnowledgeEntity(this.state, entity.id));
      this.deleteArmed = false;
      this.selectedId = this.state.entities[0]?.id ?? null;
      this.render();
      document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: text('toastDeleted') }));
    }
  }

  private async handleDetailChange(event: Event): Promise<void> {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    const entity = this.selectedId ? knowledgeEntityById(this.state, this.selectedId) : undefined;
    if (!entity) return;
    if (target.dataset.knParent) {
      const parentId = target.value || null;
      const next = setKnowledgeParent(this.state, entity.id, parentId);
      if (next === this.state) {
        this.notice = { message: text('noticeInvalid'), tone: 'error' };
        this.render();
        return;
      }
      this.state = this.repository.save(next);
      this.render();
      document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: text('toastSaved') }));
      return;
    }
    if (target.dataset.knType) {
      const next = setKnowledgeType(this.state, entity.id, target.value as KnowledgeEntityType);
      if (next === this.state) return;
      this.state = this.repository.save(next);
      this.render();
      document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: text('toastSaved') }));
    }
  }
}

let mounted = false;

export function initKnowledge(): void {
  if (mounted) return;
  const root = document.querySelector<HTMLElement>('#knowledge');
  if (!root) return;
  mounted = true;
  new KnowledgeView(root);
}
