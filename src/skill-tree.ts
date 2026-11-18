/**
 * PEGS · Personal skill tree UI (V0.3)
 *
 * Inputs: growth records, pasted capability reports, imported .md/.txt files.
 * The model only extracts and scores; this module owns dedupe, tree mutation,
 * history, undo and every manual correction the owner makes.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  DEFAULT_SKILL_SCORE,
  RUBRIC_LEVELS,
  SKILL_RUBRIC_VERSION,
  SKILL_SCORES,
  rubricLabel,
  rubricLevel,
  scoreIntensity,
  snapToRubric,
  type SkillScore
} from '../shared/skill-rubric.js';
import {
  applyExtraction,
  createEmptyTree,
  deleteNode,
  mergeNodes,
  nodeChildren,
  nodePath,
  normalizeSkillName,
  setManualScore,
  treeStats,
  type ExtractedSkill,
  type SkillExtraction,
  type SkillScoreEvent,
  type SkillTree,
  type SkillTreeNode
} from '../shared/skill-tree.js';
import {
  LocalSkillTreeRepository,
  SKILL_REPORT_MAX_CHARS,
  type SkillReport,
  type SkillReportKind,
  type SkillReportStatus
} from './skill-tree-store.js';

const copyEn = {
  entry: 'SKILL TREE',
  eyebrow: 'SKILL ARCHIVE / REPORTS AND CORRECTIONS',
  title: 'Reports, scores and history.',
  intro:
    'Submit capability reports and correct scores here. The map above is the same data drawn as a tree — this archive keeps every report, alias and score change.',
  statSkills: 'SKILLS',
  statAverage: 'AVG SCORE',
  statDomains: 'DOMAINS',
  statNew: 'NEW / 7D',
  undo: 'UNDO',
  undoTitle: 'Undo the last tree change',
  export: 'EXPORT JSON',
  addReport: 'ADD REPORT',
  recheck: 'RECHECK',
  statusChecking: 'Checking AI…',
  statusOn: '{model} · {source}',
  statusOff: 'AI is not configured',
  statusOffline: 'Local API unavailable',
  sourceSettings: 'account settings',
  sourceEnv: 'environment',
  sourceDefault: 'local Ollama',
  search: 'Filter skills, aliases or domains',
  rubricLegend: 'RUBRIC',
  emptyTitle: 'No skills yet.',
  emptyBody: 'Add a capability report below, or press SKILLS on any growth record. The first submission creates the tree.',
  detailEmptyTitle: 'Select a skill.',
  detailEmptyBody: 'Every node keeps its score, its source reports and the full history of score changes.',
  detailPath: 'PATH',
  detailAliases: 'ALIASES',
  detailSources: 'SOURCE REPORTS',
  detailHistory: 'SCORE HISTORY',
  noHistory: 'No score change recorded yet.',
  noSources: 'No report linked yet.',
  placeholder: 'STRUCTURAL',
  noScore: '—',
  level: 'L{level}',
  nodeSources: '{count} linked',
  updatedBadge: 'UPDATED',
  scoreLabel: 'SCORE',
  apply: 'APPLY',
  mergeTarget: 'MERGE INTO',
  merge: 'MERGE',
  delete: 'DELETE',
  deleteConfirm: 'DELETE?',
  cancel: 'CANCEL',
  historyCreated: 'CREATED',
  historyRaised: 'RAISED',
  historyCorrected: 'CORRECTED',
  historyManual: 'MANUAL',
  historyMerge: 'MERGE',
  historyDelete: 'DELETED',
  historyReclassified: 'RE-CLASSIFIED',
  reportTitle: 'Add a capability report',
  reportIntro: 'Paste an AI capability report, a self review, or import a Markdown/TXT file. The raw text is stored with a unique id before analysis.',
  reportKind: 'SOURCE TYPE',
  kindAi: 'AI capability report',
  kindText: 'Written report',
  kindMarkdown: 'Markdown / TXT file',
  kindRecord: 'Growth record',
  chooseFile: 'CHOOSE FILE',
  fileHint: 'or drop .md / .txt content into the box',
  reportName: 'TITLE (OPTIONAL)',
  reportNamePlaceholder: 'e.g. DeepSeek evaluation, Q4 self review',
  reportContent: 'REPORT CONTENT',
  reportPlaceholder: 'Paste the report here. Concrete statements about what you can do produce better scores.',
  submit: 'SUBMIT & EXTRACT SKILLS',
  submitting: 'EXTRACTING SKILLS…',
  charCount: '{count} / {max}',
  reportNote: 'The model only reads what you send. A failed extraction never changes the tree.',
  reportsTitle: 'Submitted reports',
  reportsEmpty: 'No reports yet.',
  reportSkills: '{count} skills',
  reportDelta: '+{created} new · {updated} updated',
  reportPending: 'ANALYZING',
  reportAnalyzed: 'ANALYZED',
  reportFailed: 'FAILED',
  viewRaw: 'view raw text',
  linkedRecord: 'from a growth record',
  toastAnalyzed: 'Skills extracted · {created} new, {updated} updated',
  toastNothingNew: 'Report analysed · no new skill, existing scores kept',
  toastUndo: 'Last tree change undone',
  toastMerged: 'Nodes merged',
  toastDeleted: 'Node deleted',
  toastManual: 'Score updated',
  toastExported: 'Skill tree exported',
  toastExportFailed: 'The export could not be created',
  errorNotConfigured: 'AI is not configured on the server, so nothing was extracted.',
  errorTimeout: 'The model did not answer in time. Retry, or raise PEGS_AI_TIMEOUT_MS.',
  errorInvalid: 'The model did not return a usable skill list. The tree was left untouched.',
  errorRequest: 'The AI request failed: {detail}',
  errorRate: 'Too many extractions in a minute. Wait a moment.',
  errorInput: 'Write at least 1 character before submitting.',
  errorTooLong: 'Reports are limited to 20,000 characters.',
  errorNetwork: 'The local API could not be reached.',
  errorUndoEmpty: 'Nothing to undo yet.',
  errorNoTarget: 'Choose a node to merge into.',
  confirmMerge: 'Merge "{name}" into "{target}"? Aliases and sources move over, the strongest score is kept.',
  confirmDelete: 'Delete "{name}"? Its children move up one level. This can be undone.',
  noticeCorrupt: 'Saved tree data was partly unreadable; the valid nodes were kept.',
  noticeUnavailable: 'Local storage is unavailable, so the tree cannot persist.',
  noticeUnconfigured: 'AI is not configured. Set PEGS_AI_* (or OLLAMA_*) on the server, then press RECHECK.',
  noticeAnalyzing: 'Extracting skills with {model}…',
  newBadge: 'NEW',
  rootLabel: 'ROOT',
  generatedFrom: 'Generated from {count} reports · rubric v{version}',
  scoreBasis: 'Every skill uses the same five levels. 60 is the default for a possessed skill with no stated depth.'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  entry: '技能树',
  eyebrow: '技能档案 / 报告与评分修正',
  title: '报告、评分与历史。',
  intro: '在这里提交能力报告、修正评分。上方技能树与这里是同一份数据；档案保留每份报告、别名和评分变化。',
  statSkills: '技能数',
  statAverage: '平均分',
  statDomains: '领域',
  statNew: '近 7 天新增',
  undo: '撤销',
  undoTitle: '撤销上一次技能树变更',
  export: '导出 JSON',
  addReport: '添加报告',
  recheck: '重新检测',
  statusChecking: '正在检测 AI…',
  statusOn: '{model} · {source}',
  statusOff: 'AI 未配置',
  statusOffline: '本地 API 不可用',
  sourceSettings: '账号设置',
  sourceEnv: '环境变量',
  sourceDefault: '本地 Ollama',
  search: '搜索技能、别名或领域',
  rubricLegend: '评分标准',
  emptyTitle: '还没有任何技能。',
  emptyBody: '在下方添加一份能力报告，或在任意成长记录上点「技能」。第一次提交就会生成技能树。',
  detailEmptyTitle: '选择一个技能。',
  detailEmptyBody: '每个节点都保留评分、来源报告和完整的评分变化历史。',
  detailPath: '层级路径',
  detailAliases: '别名',
  detailSources: '来源报告',
  detailHistory: '评分历史',
  noHistory: '还没有评分变化记录。',
  noSources: '还没有关联报告。',
  placeholder: '结构节点',
  noScore: '—',
  level: 'L{level}',
  nodeSources: '关联 {count}',
  updatedBadge: '更新',
  scoreLabel: '评分',
  apply: '应用',
  mergeTarget: '合并到',
  merge: '合并',
  delete: '删除',
  deleteConfirm: '确认删除？',
  cancel: '取消',
  historyCreated: '新建',
  historyRaised: '提升',
  historyCorrected: '纠正',
  historyManual: '手动',
  historyMerge: '合并',
  historyDelete: '删除',
  historyReclassified: '重新分类',
  reportTitle: '添加能力报告',
  reportIntro: '粘贴 AI 能力报告、自我总结，或导入 Markdown/TXT 文件。原文会带唯一 ID 保存在本地后再分析。',
  reportKind: '来源类型',
  kindAi: 'AI 能力报告',
  kindText: '文本报告',
  kindMarkdown: 'Markdown / TXT 文件',
  kindRecord: '成长记录',
  chooseFile: '选择文件',
  fileHint: '也可以直接把 .md / .txt 内容粘进输入框',
  reportName: '标题（可选）',
  reportNamePlaceholder: '例如：DeepSeek 能力评估、Q4 自我总结',
  reportContent: '报告内容',
  reportPlaceholder: '把报告粘贴到这里。写得越具体，评分越准确。',
  submit: '提交并识别技能',
  submitting: '正在识别技能…',
  charCount: '{count} / {max}',
  reportNote: '模型只读取你提交的内容；分析失败不会改动技能树。',
  reportsTitle: '已提交报告',
  reportsEmpty: '还没有报告。',
  reportSkills: '{count} 个技能',
  reportDelta: '+{created} 新技能 · 更新 {updated}',
  reportPending: '分析中',
  reportAnalyzed: '已分析',
  reportFailed: '失败',
  viewRaw: '查看原文',
  linkedRecord: '来自成长记录',
  toastAnalyzed: '技能已提取 · 新增 {created} 个，更新 {updated} 个',
  toastNothingNew: '分析完成 · 没有新技能，已有评分保持不变',
  toastUndo: '已撤销上一次变更',
  toastMerged: '节点已合并',
  toastDeleted: '节点已删除',
  toastManual: '评分已更新',
  toastExported: '技能树已导出',
  toastExportFailed: '导出失败',
  errorNotConfigured: '服务端尚未配置 AI，本次没有执行识别。',
  errorTimeout: '模型响应超时，请重试或调大 PEGS_AI_TIMEOUT_MS。',
  errorInvalid: '模型没有返回可用的技能列表，技能树未被改动。',
  errorRequest: '调用模型失败：{detail}',
  errorRate: '一分钟内请求过多，请稍后再试。',
  errorInput: '请至少输入 1 个字符。',
  errorTooLong: '报告最多 20000 字符。',
  errorNetwork: '无法连接到本地 API。',
  errorUndoEmpty: '当前没有可撤销的变更。',
  errorNoTarget: '请选择要合并到的节点。',
  confirmMerge: '将「{name}」合并到「{target}」？别名和来源会迁移，评分取两者较高值。',
  confirmDelete: '删除「{name}」？其子节点会上移一层，可通过撤销恢复。',
  noticeCorrupt: '本地技能树数据部分损坏，已保留可用节点。',
  noticeUnavailable: '当前浏览器不可用本地存储，技能树无法保存。',
  noticeUnconfigured: 'AI 尚未配置。请在服务端设置 PEGS_AI_*（或 OLLAMA_*），然后点击「重新检测」。',
  noticeAnalyzing: '正在使用 {model} 提取技能…',
  newBadge: '新',
  rootLabel: '根节点',
  generatedFrom: '来自 {count} 份报告 · 评分标准 v{version}',
  scoreBasis: '所有技能使用同一套五档标准。仅说明“已具备”而没有深度信息时，默认 60 分。'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};
const pad = (value: number): string => String(value).padStart(2, '0');

const reportKindLabels: Record<Locale, Record<SkillReportKind, string>> = {
  en: { 'growth-record': 'Growth record', 'ai-report': 'AI capability report', 'text-report': 'Written report', markdown: 'Markdown / TXT file' },
  zh: { 'growth-record': '成长记录', 'ai-report': 'AI 能力报告', 'text-report': '文本报告', markdown: 'Markdown / TXT 文件' }
};

const historyLabels: Record<SkillScoreEvent['kind'], CopyKey> = {
  created: 'historyCreated',
  raised: 'historyRaised',
  corrected: 'historyCorrected',
  manual: 'historyManual',
  merge: 'historyMerge',
  delete: 'historyDelete',
  reclassified: 'historyReclassified'
};

const reportStatusLabels: Record<SkillReportStatus, CopyKey> = {
  pending: 'reportPending',
  analyzed: 'reportAnalyzed',
  failed: 'reportFailed'
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function formatStamp(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function newReportId(): string {
  const api = globalThis.crypto;
  if (api && typeof api.randomUUID === 'function') return `sr_${api.randomUUID()}`;
  return `sr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

class SkillApiError extends Error {
  readonly code: string;
  constructor(code: string, detail?: string) {
    super(detail || code);
    this.code = code;
  }
}

interface SkillExtractionApiResponse {
  extraction: SkillExtraction & { adjustedScores?: number };
  model: string;
  provider: string;
  analyzedAt: string;
  latencyMs: number;
}

interface SkillTreeRefs {
  section: HTMLElement;
  stats: HTMLElement;
  undo: HTMLButtonElement;
  exportButton: HTMLButtonElement;
  addReport: HTMLButtonElement;
  status: HTMLElement;
  recheck: HTMLButtonElement;
  search: HTMLInputElement;
  list: HTMLElement;
  empty: HTMLElement;
  detail: HTMLElement;
  notice: HTMLElement;
  form: HTMLFormElement;
  kind: HTMLSelectElement;
  title: HTMLInputElement;
  content: HTMLTextAreaElement;
  counter: HTMLElement;
  file: HTMLInputElement;
  submit: HTMLButtonElement;
  reportList: HTMLElement;
  reportEmpty: HTMLElement;
}

class SkillTreeView {
  private readonly root: HTMLElement;
  private readonly repository = new LocalSkillTreeRepository();
  private readonly refs: SkillTreeRefs;
  /** Tree mutations must wait for the initial load, otherwise an early submit could save an empty tree. */
  private readonly ready: Promise<void>;
  private tree: SkillTree = createEmptyTree();
  private reports: SkillReport[] = [];
  private snapshots = 0;
  private storageStatus: 'ok' | 'empty' | 'corrupt' | 'unavailable' = 'empty';
  private selectedId: string | null = null;
  private collapsed = new Set<string>();
  private search = '';
  private busy = false;
  private notice: string | null = null;
  private recentBadges = new Map<string, 'new' | 'updated'>();
  private configState: 'checking' | 'on' | 'off' | 'offline' = 'checking';
  private configLabel = '';
  private deleteArmed = false;

  constructor(root: HTMLElement) {
    this.root = root;
    this.refs = this.build();
    this.bind();
    this.ready = this.load();
    this.render();
  }

  /* ------------------------------- shell ------------------------------- */

  private build(): SkillTreeRefs {
    const section = this.root;
    section.classList.add('skilltree');
    if (!section.id) section.id = 'skills';
    section.setAttribute('aria-labelledby', 'skillTreeTitle');

    const head = element('div', 'section-heading skilltree-head');
    const headCopy = element('div');
    const eyebrow = element('p', 'eyebrow');
    eyebrow.dataset.st = 'eyebrow';
    const title = element('h2');
    title.id = 'skillTreeTitle';
    title.dataset.st = 'title';
    headCopy.append(eyebrow, title);
    const intro = element('p', 'skilltree-intro');
    intro.dataset.st = 'intro';
    head.append(headCopy, intro);

    const stats = element('div', 'skilltree-stats');
    const status = element('span', 'skilltree-status', text('statusChecking'));
    status.setAttribute('role', 'status');
    const undo = element('button', 'st-ghost');
    undo.type = 'button';
    undo.dataset.st = 'undo';
    const exportButton = element('button', 'st-ghost');
    exportButton.type = 'button';
    exportButton.dataset.st = 'export';
    const addReport = element('button', 'st-ghost st-ghost-strong');
    addReport.type = 'button';
    addReport.dataset.st = 'addReport';
    const recheck = element('button', 'st-ghost');
    recheck.type = 'button';
    recheck.dataset.st = 'recheck';
    recheck.hidden = true;
    const actions = element('div', 'skilltree-stats-actions');
    actions.append(status, undo, exportButton, addReport, recheck);

    const board = element('div', 'skilltree-board');
    const panel = element('div', 'skilltree-panel');
    const toolbar = element('div', 'skilltree-toolbar');
    const search = element('input', 'skilltree-search');
    search.type = 'search';
    search.id = 'skillTreeSearch';
    search.autocomplete = 'off';
    toolbar.append(this.legend(), search);
    const list = element('div', 'skilltree-list');
    list.id = 'skillTreeList';
    const empty = element('div', 'skilltree-empty');
    const emptyTitle = element('b');
    emptyTitle.dataset.st = 'emptyTitle';
    const emptyBody = element('span');
    emptyBody.dataset.st = 'emptyBody';
    empty.append(emptyTitle, emptyBody);
    panel.append(toolbar, list, empty);

    const detail = element('aside', 'skill-detail');
    detail.id = 'skillDetail';
    board.append(panel, detail);

    const reports = element('div', 'skilltree-reports');
    const form = element('form', 'st-report-form');
    form.id = 'skillReportForm';
    form.noValidate = true;
    const formHead = element('div', 'st-report-head');
    const formTitle = element('h3');
    formTitle.dataset.st = 'reportTitle';
    const kind = element('select', 'st-report-kind');
    kind.name = 'kind';
    for (const value of ['ai-report', 'text-report', 'markdown'] as SkillReportKind[]) {
      const option = element('option', undefined, reportKindLabels[getLocale()][value]);
      option.value = value;
      kind.append(option);
    }
    formHead.append(formTitle, kind);

    const formIntro = element('p', 'st-report-intro');
    formIntro.dataset.st = 'reportIntro';

    const titleInput = element('input', 'st-report-name');
    titleInput.type = 'text';
    titleInput.maxLength = 80;

    const content = element('textarea', 'st-report-content');
    content.rows = 7;
    content.maxLength = SKILL_REPORT_MAX_CHARS;

    const tools = element('div', 'st-report-tools');
    const file = element('input');
    file.type = 'file';
    file.accept = '.md,.markdown,.txt,text/plain';
    file.hidden = true;
    file.id = 'skillReportFile';
    const fileLabel = element('label', 'st-ghost st-file', text('chooseFile'));
    fileLabel.htmlFor = 'skillReportFile';
    const counter = element('span', 'st-counter', `0 / ${SKILL_REPORT_MAX_CHARS}`);
    tools.append(file, fileLabel, counter);

    const foot = element('div', 'st-report-foot');
    const submit = element('button', 'st-submit');
    submit.type = 'submit';
    submit.dataset.st = 'submit';
    foot.append(submit);

    const note = element('p', 'st-report-note');
    note.dataset.st = 'reportNote';

    form.append(formHead, formIntro, titleInput, content, tools, foot, note);

    const reportListWrap = element('div', 'st-report-list-wrap');
    const reportListTitle = element('h3');
    reportListTitle.dataset.st = 'reportsTitle';
    const reportList = element('div', 'st-report-list');
    const reportEmpty = element('p', 'st-report-empty');
    reportEmpty.dataset.st = 'reportsEmpty';
    reportListWrap.append(reportListTitle, reportEmpty, reportList);
    reports.append(form, reportListWrap);

    const notice = element('p', 'skilltree-notice');
    notice.setAttribute('role', 'status');
    notice.hidden = true;

    section.replaceChildren(head, stats, actions, board, reports, notice);

    return {
      section,
      stats,
      undo,
      exportButton,
      addReport,
      status,
      recheck,
      search,
      list,
      empty,
      detail,
      notice,
      form,
      kind,
      title: titleInput,
      content,
      counter,
      file,
      submit,
      reportList,
      reportEmpty
    };
  }

  private legend(): HTMLElement {
    const wrap = element('div', 'st-legend');
    const label = element('span', 'st-legend-label', text('rubricLegend'));
    wrap.append(label);
    for (const level of RUBRIC_LEVELS) {
      const chip = element('span', 'st-legend-chip', String(level.score));
      chip.title = `${level.score} · ${getLocale() === 'zh' ? level.zh : level.en}`;
      chip.dataset.band = String(level.score);
      wrap.append(chip);
    }
    return wrap;
  }

  private bind(): void {
    this.refs.form.addEventListener('submit', event => {
      event.preventDefault();
      void this.submitReport();
    });
    this.refs.content.addEventListener('input', () => this.updateCounter());
    this.refs.file.addEventListener('change', () => void this.importFile());
    this.refs.search.addEventListener('input', () => {
      this.search = this.refs.search.value;
      this.renderTree();
    });
    this.refs.undo.addEventListener('click', () => void this.undo());
    this.refs.exportButton.addEventListener('click', () => void this.exportTree());
    this.refs.addReport.addEventListener('click', () => {
      this.refs.form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      this.refs.content.focus({ preventScroll: true });
    });
    this.refs.recheck.addEventListener('click', () => void this.loadConfig());
    this.refs.list.addEventListener('click', event => void this.handleTreeClick(event));
    this.refs.detail.addEventListener('click', event => void this.handleDetailClick(event));
    this.refs.detail.addEventListener('change', () => {
      this.deleteArmed = false;
    });

    document.addEventListener('pegs:extract-skills', event => {
      const detail = (event as CustomEvent<{ recordId?: string; content?: string; createdAt?: string; category?: string }>).detail;
      if (!detail || !detail.content) return;
      const date = detail.createdAt ? formatStamp(detail.createdAt) : '';
      void this.extract({
        kind: 'growth-record',
        title: `${text('kindRecord')} · ${date}`,
        content: detail.content,
        sourceRef: detail.recordId
      });
    });
    document.addEventListener('devtree:localechange', () => {
      for (const option of Array.from(this.refs.kind.options)) {
        const value = option.value as SkillReportKind;
        if (reportKindLabels[getLocale()][value]) option.textContent = reportKindLabels[getLocale()][value];
      }
      this.applyCopy();
      this.render();
    });
    window.addEventListener('storage', event => {
      if (event.key && !event.key.startsWith('pegs.skill')) return;
      void this.load();
    });
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.refs.section.querySelectorAll<HTMLElement>('[data-st]').forEach(node => {
      const key = node.dataset.st as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    this.refs.search.placeholder = dictionary.search;
    this.refs.title.placeholder = dictionary.reportNamePlaceholder;
    this.refs.content.placeholder = dictionary.reportPlaceholder;
    this.refs.undo.title = dictionary.undoTitle;
    this.updateCounter();
  }

  /* ------------------------------- data ------------------------------- */

  private async load(): Promise<void> {
    const result = await this.repository.loadTree();
    this.tree = result.tree;
    this.storageStatus = result.status;
    this.reports = await this.repository.loadReports();
    this.snapshots = (await this.repository.loadSnapshots()).length;
    if (this.selectedId && !this.tree.nodes.some(node => node.id === this.selectedId)) this.selectedId = null;
    this.render();
    void this.loadConfig();
  }

  private async loadConfig(): Promise<void> {
    this.configState = 'checking';
    this.renderStatus();
    try {
      const response = await fetch('/api/growth/ai-status', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { configured?: boolean; model?: string; source?: string; reason?: string };
      if (data.configured) {
        this.configState = 'on';
        const source =
          data.source === 'settings' ? text('sourceSettings') : data.source === 'env' ? text('sourceEnv') : text('sourceDefault');
        this.configLabel = fill(text('statusOn'), { model: data.model || '—', source });
      } else {
        this.configState = 'off';
        this.configLabel = data.reason ? `${text('statusOff')} · ${data.reason}` : text('statusOff');
      }
    } catch {
      this.configState = 'offline';
      this.configLabel = text('statusOffline');
    }
    this.renderStatus();
    this.renderNotice();
  }

  private render(): void {
    this.applyCopy();
    this.renderStatus();
    this.renderStats();
    this.renderTree();
    this.renderDetail();
    this.renderReports();
    this.renderNotice();
    document.dispatchEvent(new CustomEvent('pegs:skilltree-changed'));
  }

  private renderStatus(): void {
    this.refs.status.dataset.state = this.configState === 'on' ? 'on' : this.configState === 'checking' ? 'checking' : this.configState === 'offline' ? 'offline' : 'off';
    this.refs.status.textContent =
      this.configState === 'on' ? this.configLabel : this.configState === 'checking' ? text('statusChecking') : this.configLabel || text('statusOff');
    this.refs.recheck.hidden = this.configState === 'on' || this.configState === 'checking';
    this.refs.undo.disabled = this.snapshots === 0;
    this.refs.undo.title = text('undoTitle');
    this.refs.undo.textContent = this.snapshots > 0 ? `${text('undo')} (${this.snapshots})` : text('undo');
    this.refs.exportButton.textContent = text('export');
    this.refs.addReport.textContent = text('addReport');
    this.refs.recheck.textContent = text('recheck');
  }

  private renderStats(): void {
    const stats = treeStats(this.tree);
    const cell = (value: string, label: CopyKey): HTMLElement => {
      const wrap = element('div', 'st-stat');
      wrap.append(element('b', undefined, value), element('span', undefined, text(label)));
      return wrap;
    };
    this.refs.stats.replaceChildren(
      cell(String(stats.scored), 'statSkills'),
      cell(stats.average === null ? '—' : String(stats.average), 'statAverage'),
      cell(String(stats.domains), 'statDomains'),
      cell(String(stats.recent), 'statNew')
    );
    const note = element('p', 'skilltree-generated', fill(text('generatedFrom'), { count: this.reports.length, version: SKILL_RUBRIC_VERSION }));
    this.refs.stats.append(note);
  }

  private renderNotice(): void {
    let message = this.notice;
    if (!message && this.busy) message = fill(text('noticeAnalyzing'), { model: this.configLabel || '—' });
    if (!message && this.storageStatus === 'unavailable') message = text('noticeUnavailable');
    if (!message && this.storageStatus === 'corrupt') message = text('noticeCorrupt');
    if (!message && this.configState === 'off') message = text('noticeUnconfigured');
    this.refs.notice.hidden = !message;
    this.refs.notice.textContent = message ?? '';
    this.refs.notice.dataset.tone = this.notice ? 'error' : this.busy ? 'busy' : 'warn';
  }

  private updateCounter(): void {
    this.refs.counter.textContent = fill(text('charCount'), { count: this.refs.content.value.length, max: SKILL_REPORT_MAX_CHARS });
  }

  /* ------------------------------- tree ------------------------------- */

  private visibleSet(): Set<string> | null {
    const query = normalizeSkillName(this.search);
    if (!query) return null;
    const matched = new Set<string>();
    for (const node of this.tree.nodes) {
      const haystack = [node.name, node.domain, ...node.aliases].map(item => normalizeSkillName(item)).join(' ');
      if (haystack.includes(query)) matched.add(node.id);
    }
    const visible = new Set(matched);
    for (const id of matched) {
      const node = this.tree.nodes.find(item => item.id === id);
      if (!node) continue;
      for (const ancestor of nodePath(this.tree, node)) visible.add(ancestor.id);
    }
    return visible;
  }

  private sortNodes(nodes: SkillTreeNode[]): SkillTreeNode[] {
    return [...nodes].sort((left, right) => (right.score ?? -1) - (left.score ?? -1) || left.name.localeCompare(right.name));
  }

  private renderTree(): void {
    const visible = this.visibleSet();
    const roots = this.sortNodes(nodeChildren(this.tree, null)).filter(node => !visible || visible.has(node.id));
    this.refs.list.replaceChildren(...roots.map(node => this.nodeTree(this.tree, node, visible)));
    const isEmpty = this.tree.nodes.length === 0;
    this.refs.list.hidden = isEmpty;
    this.refs.empty.hidden = !isEmpty;
  }

  private nodeTree(tree: SkillTree, node: SkillTreeNode, visible: Set<string> | null): HTMLElement {
    const item = element('div', 'st-node');
    item.dataset.id = node.id;
    if (this.selectedId === node.id) item.dataset.selected = 'true';
    const badge = this.recentBadges.get(node.id);
    if (badge) item.dataset.new = 'true';

    const row = element('div', 'st-row');
    const children = this.sortNodes(nodeChildren(tree, node.id)).filter(child => !visible || visible.has(child.id));
    if (children.length > 0) {
      const caret = element('button', 'st-caret', this.collapsed.has(node.id) && !this.search ? '▸' : '▾');
      caret.type = 'button';
      caret.dataset.action = 'toggle';
      caret.setAttribute('aria-expanded', String(!this.collapsed.has(node.id) || Boolean(this.search)));
      caret.setAttribute('aria-label', node.name);
      row.append(caret);
    } else {
      row.append(element('span', 'st-caret st-caret-empty'));
    }

    const main = element('button', 'st-main');
    main.type = 'button';
    main.dataset.action = 'select';
    main.dataset.level = String(node.score ?? 0);

    const ring = element('span', 'st-ring');
    if (node.score === null) {
      ring.dataset.empty = 'true';
      ring.append(element('b', undefined, text('noScore')));
    } else {
      ring.style.setProperty('--p', String(Math.round(scoreIntensity(node.score) * 100)));
      ring.append(element('b', undefined, String(node.score)));
    }

    const label = element('span', 'st-node-text');
    label.append(element('b', undefined, node.name));
    const metaParts: string[] = [];
    if (node.domain) metaParts.push(node.domain);
    metaParts.push(fill(text('nodeSources'), { count: node.sources.length }));
    label.append(element('small', undefined, metaParts.join(' · ')));

    const bar = element('span', 'st-bar');
    const barFill = element('i');
    barFill.style.width = node.score === null ? '0%' : `${Math.round((node.score / 95) * 100)}%`;
    bar.append(barFill);

    const level = element('span', 'st-level');
    level.textContent = node.score === null ? text('placeholder') : fill(text('level'), { level: rubricLevel(node.score).level });
    if (node.score !== null) level.dataset.band = String(node.score);

    main.append(ring, label, bar, level);
    if (badge) main.append(element('span', 'st-new', badge === 'new' ? text('newBadge') : text('updatedBadge')));
    row.append(main);
    item.append(row);

    const expanded = !this.collapsed.has(node.id) || Boolean(this.search);
    if (children.length > 0 && expanded) {
      const list = element('div', 'st-children');
      list.append(...children.map(child => this.nodeTree(tree, child, visible)));
      item.append(list);
    }
    return item;
  }

  private async handleTreeClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const nodeEl = target.closest<HTMLElement>('.st-node');
    if (!nodeEl || !nodeEl.dataset.id) return;
    const id = nodeEl.dataset.id;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (action === 'toggle') {
      if (this.collapsed.has(id)) this.collapsed.delete(id);
      else this.collapsed.add(id);
      this.renderTree();
      return;
    }
    if (action === 'select' || !action) {
      this.selectedId = id;
      this.deleteArmed = false;
      this.renderTree();
      this.renderDetail();
    }
  }

  /* ------------------------------- detail ------------------------------- */

  private renderDetail(): void {
    const node = this.tree.nodes.find(item => item.id === this.selectedId);
    if (!node) {
      const empty = element('div', 'st-detail-empty');
      const title = element('b', undefined, text('detailEmptyTitle'));
      const body = element('p', undefined, text('detailEmptyBody'));
      const rubric = element('div', 'st-detail-rubric');
      for (const level of RUBRIC_LEVELS) {
        const row = element('div');
        row.dataset.band = String(level.score);
        row.append(element('b', undefined, String(level.score)), element('span', undefined, getLocale() === 'zh' ? level.zh : level.en));
        rubric.append(row);
      }
      const hint = element('p', 'st-detail-hint', text('scoreBasis'));
      empty.append(title, body, rubric, hint);
      this.refs.detail.replaceChildren(empty);
      return;
    }

    const path = nodePath(this.tree, node);
    const head = element('div', 'st-detail-head');
    const headTop = element('div', 'st-detail-title');
    headTop.append(element('span', 'st-detail-level', node.score === null ? '—' : fill(text('level'), { level: rubricLevel(node.score).level })));
    headTop.append(element('h3', undefined, node.name));
    head.append(headTop);
    if (node.domain) head.append(element('span', 'st-domain', node.domain));
    if (node.placeholder) head.append(element('span', 'st-placeholder', text('placeholder')));

    const scoreBox = element('div', 'st-detail-score');
    const bigRing = element('span', 'st-ring st-ring-lg');
    if (node.score === null) {
      bigRing.dataset.empty = 'true';
      bigRing.append(element('b', undefined, text('noScore')));
    } else {
      bigRing.style.setProperty('--p', String(Math.round(scoreIntensity(node.score) * 100)));
      bigRing.append(element('b', undefined, String(node.score)));
    }
    const scoreCopy = element('div');
    scoreCopy.append(element('b', undefined, node.score === null ? text('placeholder') : rubricLabel(node.score, getLocale())));
    const level = node.score === null ? null : rubricLevel(node.score);
    if (level) scoreCopy.append(element('p', undefined, getLocale() === 'zh' ? level.hintZh : level.hintEn));
    scoreBox.append(bigRing, scoreCopy);

    const pathLine = element('p', 'st-detail-path');
    pathLine.append(element('span', undefined, text('detailPath')));
    pathLine.append(element('code', undefined, path.map(item => item.name).join(' / ')));

    const aliases = element('p', 'st-detail-aliases');
    aliases.append(element('span', undefined, text('detailAliases')));
    aliases.append(element('code', undefined, node.aliases.length ? node.aliases.join(' · ') : '—'));

    const sources = element('div', 'st-detail-section');
    sources.append(element('h4', undefined, text('detailSources')));
    const linked = node.sources.map(id => this.reports.find(report => report.id === id)).filter((report): report is SkillReport => Boolean(report));
    if (linked.length === 0) {
      sources.append(element('p', 'st-muted', text('noSources')));
    } else {
      const listEl = element('ul', 'st-source-list');
      for (const report of linked.slice(0, 5)) {
        const li = element('li');
        li.append(element('b', undefined, report.title), element('small', undefined, `${reportKindLabels[getLocale()][report.kind]} · ${formatStamp(report.createdAt)}`));
        listEl.append(li);
      }
      sources.append(listEl);
    }

    const history = element('div', 'st-detail-section');
    history.append(element('h4', undefined, text('detailHistory')));
    const events = this.tree.events.filter(item => item.nodeId === node.id).slice(-8).reverse();
    if (events.length === 0) {
      history.append(element('p', 'st-muted', text('noHistory')));
    } else {
      const listEl = element('ul', 'st-history');
      for (const event of events) {
        const li = element('li');
        li.dataset.kind = event.kind;
        const delta = element('span', 'st-history-delta', `${event.from ?? '—'} → ${event.to ?? '—'}`);
        const copy = element('div');
        copy.append(element('b', undefined, text(historyLabels[event.kind])), element('small', undefined, `${formatStamp(event.at)} · ${event.reason}`));
        li.append(delta, copy);
        listEl.append(li);
      }
      history.append(listEl);
    }

    const actions = element('div', 'st-detail-actions');
    if (node.score !== null || !node.placeholder) {
      const scoreRow = element('div', 'st-action-row');
      const scoreLabel = element('label', undefined, text('scoreLabel'));
      scoreLabel.htmlFor = 'stManualScore';
      const scoreSelect = element('select', 'st-score-select');
      scoreSelect.id = 'stManualScore';
      for (const value of SKILL_SCORES) {
        const option = element('option', undefined, `${value} · ${rubricLabel(value, getLocale())}`);
        option.value = String(value);
        scoreSelect.append(option);
      }
      scoreSelect.value = String(node.score ?? DEFAULT_SKILL_SCORE);
      const apply = element('button', 'st-mini', text('apply'));
      apply.type = 'button';
      apply.dataset.action = 'apply-score';
      scoreRow.append(scoreLabel, scoreSelect, apply);
      actions.append(scoreRow);
    }

    const mergeRow = element('div', 'st-action-row');
    const mergeLabel = element('label', undefined, text('mergeTarget'));
    const mergeSelect = element('select', 'st-merge-select');
    mergeSelect.id = 'stMergeTarget';
    const emptyOption = element('option', undefined, '—');
    emptyOption.value = '';
    mergeSelect.append(emptyOption);
    for (const candidate of this.tree.nodes) {
      if (candidate.id === node.id) continue;
      const option = element('option', undefined, candidate.name);
      option.value = candidate.id;
      mergeSelect.append(option);
    }
    const merge = element('button', 'st-mini', text('merge'));
    merge.type = 'button';
    merge.dataset.action = 'merge';
    mergeRow.append(mergeLabel, mergeSelect, merge);
    actions.append(mergeRow);

    const dangerRow = element('div', 'st-action-row st-action-danger');
    if (this.deleteArmed) {
      const confirm = element('button', 'st-mini st-mini-danger', text('deleteConfirm'));
      confirm.type = 'button';
      confirm.dataset.action = 'delete-confirm';
      const cancel = element('button', 'st-mini', text('cancel'));
      cancel.type = 'button';
      cancel.dataset.action = 'delete-cancel';
      dangerRow.append(confirm, cancel);
    } else {
      const remove = element('button', 'st-mini', text('delete'));
      remove.type = 'button';
      remove.dataset.action = 'delete';
      dangerRow.append(remove);
    }
    actions.append(dangerRow);

    this.refs.detail.replaceChildren(head, scoreBox, pathLine, aliases, sources, history, actions);
  }

  private async handleDetailClick(event: MouseEvent): Promise<void> {
    await this.ready;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    const node = this.tree.nodes.find(item => item.id === this.selectedId);
    if (!node) return;

    if (action === 'apply-score') {
      const select = this.refs.detail.querySelector<HTMLSelectElement>('#stManualScore');
      if (!select) return;
      const value = Number(select.value);
      await this.mutate(`Manual score ${node.name}`, setManualScore(this.tree, node.id, value));
      this.dispatchToast(text('toastManual'));
      return;
    }
    if (action === 'merge') {
      const select = this.refs.detail.querySelector<HTMLSelectElement>('#stMergeTarget');
      const targetId = select?.value || '';
      const targetNode = this.tree.nodes.find(item => item.id === targetId);
      if (!targetNode) {
        this.notice = text('errorNoTarget');
        this.renderNotice();
        return;
      }
      if (!window.confirm(fill(text('confirmMerge'), { name: node.name, target: targetNode.name }))) return;
      await this.mutate(`Merge ${node.name}`, mergeNodes(this.tree, node.id, targetNode.id));
      this.selectedId = targetNode.id;
      this.renderDetail();
      this.dispatchToast(text('toastMerged'));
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
    if (action === 'delete-confirm') {
      if (!window.confirm(fill(text('confirmDelete'), { name: node.name }))) return;
      this.deleteArmed = false;
      await this.mutate(`Delete ${node.name}`, deleteNode(this.tree, node.id));
      this.selectedId = null;
      this.renderDetail();
      this.dispatchToast(text('toastDeleted'));
    }
  }

  private async mutate(label: string, next: SkillTree): Promise<void> {
    await this.ready;
    if (next === this.tree) return;
    await this.repository.pushSnapshot(this.tree, label);
    this.snapshots = (await this.repository.loadSnapshots()).length;
    this.tree = next;
    try {
      await this.repository.saveTree(this.tree);
    } catch (error) {
      this.notice = error instanceof Error ? error.message : text('noticeUnavailable');
    }
    this.render();
  }

  /* ------------------------------- reports ------------------------------- */

  private renderReports(): void {
    this.refs.reportEmpty.hidden = this.reports.length > 0;
    this.refs.reportList.replaceChildren(...this.reports.slice(0, 12).map(report => this.reportCard(report)));
    this.refs.submit.disabled = this.busy;
    this.refs.submit.textContent = this.busy ? text('submitting') : text('submit');
    this.refs.reportEmpty.textContent = text('reportsEmpty');
  }

  private reportCard(report: SkillReport): HTMLElement {
    const item = element('details', 'st-report');
    item.dataset.status = report.status;
    const summary = element('summary');
    const top = element('div', 'st-report-line');
    top.append(element('span', 'st-report-kind', reportKindLabels[getLocale()][report.kind]));
    const status = element('span', 'st-report-status', text(reportStatusLabels[report.status]));
    status.dataset.status = report.status;
    top.append(status);
    const title = element('b', undefined, report.title);
    const meta = element('small');
    const parts = [formatStamp(report.createdAt)];
    if (report.model) parts.push(report.model);
    if (typeof report.skillCount === 'number') parts.push(fill(text('reportSkills'), { count: report.skillCount }));
    if (typeof report.createdNodes === 'number' || typeof report.updatedNodes === 'number') {
      parts.push(fill(text('reportDelta'), { created: report.createdNodes ?? 0, updated: report.updatedNodes ?? 0 }));
    }
    if (report.sourceRef) parts.push(text('linkedRecord'));
    meta.textContent = parts.join(' · ');
    summary.append(top, title, meta);

    const body = element('div', 'st-report-body');
    if (report.status === 'failed' && report.error) body.append(element('p', 'st-report-error', report.error));
    if (report.summary) body.append(element('p', 'st-report-summary', report.summary));
    const raw = element('pre', 'st-report-raw', report.content);
    body.append(raw);
    item.append(summary, body);
    return item;
  }

  private async importFile(): Promise<void> {
    const file = this.refs.file.files?.[0];
    if (!file) return;
    if (file.size > 400_000) {
      this.notice = text('errorTooLong');
      this.renderNotice();
      return;
    }
    const content = await file.text();
    this.refs.content.value = content.slice(0, SKILL_REPORT_MAX_CHARS);
    this.refs.kind.value = 'markdown';
    if (!this.refs.title.value) this.refs.title.value = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
    this.updateCounter();
    this.refs.content.focus();
  }

  private async submitReport(): Promise<void> {
    const content = this.refs.content.value.trim();
    if (!content) {
      this.notice = text('errorInput');
      this.renderNotice();
      this.refs.content.focus();
      return;
    }
    if (content.length > SKILL_REPORT_MAX_CHARS) {
      this.notice = text('errorTooLong');
      this.renderNotice();
      return;
    }
    const kind = this.refs.kind.value as SkillReportKind;
    const title = this.refs.title.value.trim() || content.split(/\r?\n/)[0]?.slice(0, 60) || reportKindLabels[getLocale()][kind];
    this.refs.content.value = '';
    this.refs.title.value = '';
    this.updateCounter();
    await this.extract({ kind, title, content });
  }

  private async extract(input: { kind: SkillReportKind; title: string; content: string; sourceRef?: string }): Promise<void> {
    if (this.busy) return;
    await this.ready;
    const report: SkillReport = {
      id: newReportId(),
      kind: input.kind,
      title: input.title.slice(0, 120),
      content: input.content,
      createdAt: new Date().toISOString(),
      status: 'pending',
      sourceRef: input.sourceRef,
      rubricVersion: SKILL_RUBRIC_VERSION
    };
    this.busy = true;
    this.notice = null;
    this.reports = await this.repository.upsertReport(report);
    this.snapshots = (await this.repository.loadSnapshots()).length;
    this.render();

    try {
      const response = await fetch('/api/skills/extract', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: input.content, sourceType: input.kind, knownSkills: this.knownSkills() }),
        signal: AbortSignal.timeout(150_000)
      });
      const data = (await response.json().catch(() => null)) as (Partial<SkillExtractionApiResponse> & { error?: string; code?: string }) | null;
      if (!response.ok) throw new SkillApiError(data?.code || 'ai_request_failed', data?.error);
      const extraction = data?.extraction;
      if (!extraction || !Array.isArray(extraction.skills) || extraction.skills.length === 0) {
        throw new SkillApiError('ai_invalid_response');
      }

      await this.repository.pushSnapshot(this.tree, `${report.title}`);
      const applied = applyExtraction(this.tree, toSkillExtraction(extraction), { sourceId: report.id });
      this.tree = applied.tree;
      await this.repository.saveTree(this.tree);
      this.snapshots = (await this.repository.loadSnapshots()).length;
      this.recentBadges = new Map<string, 'new' | 'updated'>([
        ...applied.created.map(id => [id, 'new'] as const),
        ...applied.updated.map(id => [id, 'updated'] as const)
      ]);
      this.reports = await this.repository.upsertReport({
        ...report,
        status: 'analyzed',
        model: data?.model,
        provider: data?.provider,
        analyzedAt: data?.analyzedAt,
        skillCount: extraction.skills.length,
        createdNodes: applied.created.length,
        updatedNodes: applied.updated.length,
        rubricVersion: extraction.rubricVersion ?? SKILL_RUBRIC_VERSION,
        summary: extraction.summary
      });
      if (applied.created.length === 0 && applied.updated.length === 0) this.dispatchToast(text('toastNothingNew'));
      else this.dispatchToast(fill(text('toastAnalyzed'), { created: applied.created.length, updated: applied.updated.length }));
      this.refs.section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      window.setTimeout(() => {
        this.recentBadges.clear();
        this.renderTree();
      }, 8000);
    } catch (error) {
      const message = this.describeError(error);
      this.notice = message;
      this.reports = await this.repository.upsertReport({ ...report, status: 'failed', error: message });
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private knownSkills(): Array<{ name: string; aliases: string[]; domain: string; score: number | null }> {
    return this.tree.nodes.slice(0, 120).map(node => ({ name: node.name, aliases: node.aliases, domain: node.domain, score: node.score }));
  }

  private describeError(error: unknown): string {
    if (error instanceof SkillApiError) {
      switch (error.code) {
        case 'ai_not_configured':
          return text('errorNotConfigured');
        case 'ai_timeout':
          return text('errorTimeout');
        case 'ai_invalid_response':
          return text('errorInvalid');
        case 'rate_limited':
          return text('errorRate');
        case 'invalid_input':
          return text('errorInput');
        case 'network':
          return text('errorNetwork');
        default:
          return fill(text('errorRequest'), { detail: error.message || error.code });
      }
    }
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return text('errorTimeout');
    return error instanceof Error ? error.message : text('errorNetwork');
  }

  /* ------------------------------- global actions ------------------------------- */

  private async undo(): Promise<void> {
    await this.ready;
    if (this.snapshots === 0) {
      this.notice = text('errorUndoEmpty');
      this.renderNotice();
      return;
    }
    const snapshot = await this.repository.popSnapshot();
    if (!snapshot) return;
    this.tree = snapshot.tree;
    this.snapshots = (await this.repository.loadSnapshots()).length;
    await this.repository.saveTree(this.tree);
    if (this.selectedId && !this.tree.nodes.some(node => node.id === this.selectedId)) this.selectedId = null;
    this.render();
    this.dispatchToast(text('toastUndo'));
  }

  private async exportTree(): Promise<void> {
    try {
      const json = await this.repository.exportAll();
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `pegs-skill-tree-${stamp}.json`;
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      this.dispatchToast(text('toastExported'));
    } catch {
      this.dispatchToast(text('toastExportFailed'));
    }
  }

  private dispatchToast(message: string): void {
    document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: message }));
  }
}

/** Keeps the server response honest: re-snaps scores and drops malformed rows. */
function toSkillExtraction(raw: SkillExtraction): SkillExtraction {
  const skills: ExtractedSkill[] = [];
  for (const item of raw.skills ?? []) {
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 60) : '';
    if (!name) continue;
    skills.push({
      name,
      aliases: Array.isArray(item.aliases) ? item.aliases.filter(alias => typeof alias === 'string').slice(0, 6) : [],
      domain: typeof item.domain === 'string' ? item.domain.slice(0, 40) : '',
      kind: item.kind === 'domain' || item.kind === 'platform' || item.kind === 'project' ? item.kind : 'skill',
      relatedTo: Array.isArray(item.relatedTo) ? item.relatedTo.filter(entry => typeof entry === 'string').slice(0, 6) : [],
      parentPath: Array.isArray(item.parentPath) ? item.parentPath.filter(entry => typeof entry === 'string').slice(0, 4) : [],
      score: snapToRubric(Number(item.score)),
      reason: typeof item.reason === 'string' ? item.reason.slice(0, 240) : '',
      evidenceQuote: typeof item.evidenceQuote === 'string' ? item.evidenceQuote.slice(0, 300) : undefined,
      correctsPrevious: item.correctsPrevious === true
    });
  }
  return { summary: typeof raw.summary === 'string' ? raw.summary : '', skills, rubricVersion: raw.rubricVersion ?? SKILL_RUBRIC_VERSION };
}

let mounted = false;

export function initSkillTree(): void {
  if (mounted) return;
  const root = document.querySelector<HTMLElement>('#skills');
  if (!root) return;
  mounted = true;
  new SkillTreeView(root);
}
