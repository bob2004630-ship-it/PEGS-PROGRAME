/**
 * PEGS · AI growth insight UI (V0.2.1)
 *
 * The primary AI surface: a cross-record reading of the user's growth, plus the
 * growth goal that gives that reading a direction. It reads the existing local
 * records and the confirmed decisions from the single-record analyses, and never
 * writes to either of them.
 *
 * Everything the user wrote or the model returned is rendered with textContent.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  GROWTH_INSIGHT_MAX_HISTORY,
  GROWTH_GOAL_MAX_LENGTH,
  normalizeGoalText,
  resolveInsightRecords,
  selectInsightContext,
  type ConfirmedSkill,
  type GrowthDataSufficiency,
  type GrowthEvidenceBasis,
  type GrowthGoal,
  type GrowthInsightRecord,
  type GrowthInsightResponse,
  type GrowthInsightScope,
  type InsightSourceRecord
} from '../shared/growth-insight.js';
import { GROWTH_SKILL_CATALOG, type GrowthAiErrorCode, type GrowthAiStatus } from '../shared/growth-analysis.js';
import { LocalGrowthRepository, type GrowthRecord } from './growth-store.js';
import { effectiveFinding, LocalGrowthAnalysisRepository } from './growth-analysis-store.js';
import { LocalGrowthGoalRepository } from './growth-goal-store.js';
import { LocalGrowthInsightRepository, type GrowthInsightStorageStatus } from './growth-insight-store.js';
import { InsightError, requestInsight } from './growth-ai-client.js';
import { loadGrowthMemory, memoryPrompt, rebuildGrowthMemory, updateGrowthMemoryFromInsight } from './pegs-memory.js';
import { flushPegsSync } from './pegs-sync.js';
import type { PegsMemory } from '../shared/pegs-state.js';

const copyEn = {
  eyebrow: 'AI GROWTH INSIGHT / CROSS-RECORD',
  title: 'Where your growth is heading',
  intro:
    'One reading of everything you have logged: what you studied, what you actually practised, what is still unproven, and what to do next. Runs only when you press the button — nothing is uploaded automatically.',
  goalLabel: 'GROWTH GOAL',
  goalEmpty: 'No goal set. The insight will stay exploratory instead of pretending to know where you are going.',
  goalPlaceholder: 'e.g. Become a Python backend engineer who can deliver a project end to end.',
  goalEdit: 'SET GOAL',
  goalChange: 'CHANGE',
  goalSave: 'SAVE GOAL',
  goalCancel: 'CANCEL',
  goalClear: 'REMOVE',
  goalChars: '{count} / {max}',
  runScope: 'WILL SEND',
  runScopeLine: '{records} records · {chars} characters · {span} days',
  runScopeEmpty: 'No records to send yet',
  runGenerate: 'GENERATE GROWTH INSIGHT',
  runGenerating: 'ANALYSING {records} RECORDS…',
  runRetry: 'RETRY',
  runHint: 'Only the records listed above leave this browser, and only after you press the button.',
  statusChecking: 'Checking AI…',
  statusOn: '{model} · {source}',
  statusOff: 'AI not configured',
  statusOffline: 'Local API unavailable',
  sourceSettings: 'account settings',
  sourceEnv: 'environment',
  sourceDefault: 'local Ollama',
  noticeNoRecords: 'Save at least one growth record above — an insight needs something to read.',
  noticeNotConfigured: 'AI is not configured on the server. Set PEGS_AI_MODEL / PEGS_AI_BASE_URL / PEGS_AI_API_KEY (or OLLAMA_*), then retry.',
  noticeCorrupt: 'Saved insights were unreadable and have been ignored. The raw payload is kept for recovery.',
  noticeFailed: 'The insight could not be generated: {detail}',
  noticeLimit: 'Only the {count} most recent records are used, up to {chars} characters.',
  secSummary: 'PERIOD SUMMARY',
  secSkills: 'SKILLS & KNOWLEDGE',
  secInsight: 'GROWTH INSIGHT',
  secActions: 'NEXT STEPS',
  secGoal: 'GOAL',
  learnedTitle: 'STUDIED',
  practicedTitle: 'PRACTISED',
  noLearned: 'No study-only topics in this period.',
  noPracticed: 'No practised skills in this period.',
  directionTitle: 'DIRECTION',
  strengthsTitle: 'ACCUMULATED',
  gapsTitle: 'TO STRENGTHEN',
  trendsTitle: 'TREND',
  trendsInsufficient: 'Not enough dated history for a trend — more records are needed before direction of travel means anything.',
  none: 'None recorded.',
  basisLearned: 'studied',
  basisPracticed: 'practised',
  basisArtifact: 'artifact',
  basisUnverified: 'unverified',
  reasonPrefix: 'Why: ',
  goalNotSet: 'Set a goal to see how these records line up against it.',
  goalLinks: 'RELATED SUGGESTIONS',
  metaGenerated: 'GENERATED',
  metaModel: 'MODEL',
  metaScope: 'INPUT',
  metaCited: 'CITED',
  metaVersion: 'VERSION',
  sufficiencyInsufficient: 'Thin history',
  sufficiencyLimited: 'Limited history',
  sufficiencySufficient: 'Enough history',
  historyTitle: 'Previous insights',
  historyEmpty: 'No earlier runs.',
  historyLatest: 'LATEST',
  historyOpen: 'VIEW',
  citeTitle: 'Records cited ({count})',
  emptyTitle: 'No insight yet',
  emptyBody: 'Press GENERATE GROWTH INSIGHT once you have a few records. Earlier runs are kept, never replaced.',
  toastSaved: 'Growth insight generated.',
  toastGoalSaved: 'Growth goal saved.',
  toastGoalCleared: 'Growth goal removed.',
  toastGoalError: 'The growth goal could not be saved.',
  toastExport: 'Insight backup exported · {count} runs',
  exportLabel: 'EXPORT',
  errorNetwork: 'The local API could not be reached.',
  errorTimeout: 'The model did not answer in time. Raise PEGS_AI_TIMEOUT_MS or retry.',
  errorInvalid: 'The model returned an unusable result, so nothing was saved.',
  errorRate: 'Too many runs in a minute. Wait a moment and retry.',
  errorNotConfigured: 'AI is not configured on the server, so no request was sent.',
  errorGeneric: 'Request failed: {detail}',
  memoryLabel: 'LONG-TERM MEMORY',
  memoryEmpty: 'No long-term memory yet. Generate an insight once and PEGS will start accumulating a summary that later runs build on.',
  memoryMeta: 'Covers {records} records · updated {at}',
  memoryRebuild: 'REBUILD MEMORY',
  memoryRebuilding: 'REBUILDING {batch}/{batches}…',
  memoryReady: 'Long-term memory rebuilt.',
  memoryFailed: 'Memory rebuild failed: {detail}',
  memoryStale: '{count} newer records are not in this memory yet — rebuild it to include them.',
  memoryArchiveHint: 'The previous memory is archived on disk before a rebuild.'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  eyebrow: 'AI 成长洞察 / 综合分析',
  title: '你正在往哪里长',
  intro:
    '把你写下的所有记录合成一次阅读：学了什么、真正做了什么、哪些还只是说法、下一步该做什么。只在你点击按钮时才会发送记录，不会自动上传任何历史数据。',
  goalLabel: '成长目标',
  goalEmpty: '还没有设定目标。分析会保持探索性，不会替你虚构一个方向。',
  goalPlaceholder: '例如：成为能独立交付项目的 Python 后端工程师。',
  goalEdit: '设定目标',
  goalChange: '修改目标',
  goalSave: '保存目标',
  goalCancel: '取消',
  goalClear: '删除目标',
  goalChars: '{count} / {max}',
  runScope: '将发送',
  runScopeLine: '{records} 条记录 · {chars} 字 · 跨度 {span} 天',
  runScopeEmpty: '还没有可发送的记录',
  runGenerate: '生成成长分析',
  runGenerating: '正在分析 {records} 条记录…',
  runRetry: '重试',
  runHint: '只有上面列出的记录会离开这台浏览器，且只在你点击按钮之后。',
  statusChecking: '正在检测 AI…',
  statusOn: '{model} · {source}',
  statusOff: 'AI 未配置',
  statusOffline: '本地 API 不可用',
  sourceSettings: '账号设置',
  sourceEnv: '环境变量',
  sourceDefault: '本地 Ollama',
  noticeNoRecords: '先在上方保存至少一条成长记录，综合分析才有内容可读。',
  noticeNotConfigured: '服务端尚未配置 AI。请设置 PEGS_AI_MODEL / PEGS_AI_BASE_URL / PEGS_AI_API_KEY（或 OLLAMA_*）后重试。',
  noticeCorrupt: '本地洞察数据格式异常，已忽略。原始数据已保留以便恢复。',
  noticeFailed: '生成失败：{detail}',
  noticeLimit: '仅使用最近 {count} 条记录，且不超过 {chars} 字。',
  secSummary: '阶段总结',
  secSkills: '技能与知识积累',
  secInsight: '成长洞察',
  secActions: '下一步建议',
  secGoal: '成长目标',
  learnedTitle: '学习过',
  practicedTitle: '已实践',
  noLearned: '本阶段没有纯学习类知识点。',
  noPracticed: '本阶段没有实践类技能。',
  directionTitle: '当前方向',
  strengthsTitle: '已有积累',
  gapsTitle: '待加强',
  trendsTitle: '变化趋势',
  trendsInsufficient: '历史记录不足，暂不给出趋势判断 —— 日期跨度不够时，谈“进步”只是猜测。',
  none: '暂无记录。',
  basisLearned: '学习过',
  basisPracticed: '实践过',
  basisArtifact: '有成果',
  basisUnverified: '待验证',
  reasonPrefix: '推荐原因：',
  goalNotSet: '设定目标后，可以看到这些记录与目标之间的关系。',
  goalLinks: '相关建议',
  metaGenerated: '生成时间',
  metaModel: '模型',
  metaScope: '输入范围',
  metaCited: '引用记录',
  metaVersion: '版本',
  sufficiencyInsufficient: '历史偏少',
  sufficiencyLimited: '历史有限',
  sufficiencySufficient: '历史充足',
  historyTitle: '历史分析',
  historyEmpty: '还没有更早的分析。',
  historyLatest: '最新',
  historyOpen: '查看',
  citeTitle: '引用的记录（{count} 条）',
  emptyTitle: '还没有成长洞察',
  emptyBody: '积累几条记录后点击「生成成长分析」。历史结果会保留，不会被覆盖。',
  toastSaved: '成长洞察已生成。',
  toastGoalSaved: '成长目标已保存。',
  toastGoalCleared: '成长目标已删除。',
  toastGoalError: '成长目标保存失败。',
  toastExport: '洞察备份已导出 · {count} 次分析',
  exportLabel: '导出',
  errorNetwork: '无法连接到本地 API。',
  errorTimeout: '模型响应超时，可调大 PEGS_AI_TIMEOUT_MS 后重试。',
  errorInvalid: '模型返回的结果不可用，本次未保存。',
  errorRate: '一分钟内请求过多，请稍后再试。',
  errorNotConfigured: '服务端尚未配置 AI，本次没有发起请求。',
  errorGeneric: '请求失败：{detail}',
  memoryLabel: '长期成长记忆',
  memoryEmpty: '还没有长期记忆。生成一次成长分析后，PEGS 会开始积累一份后续分析可以继承的长期摘要。',
  memoryMeta: '覆盖 {records} 条记录 · 更新于 {at}',
  memoryRebuild: '重新生成记忆',
  memoryRebuilding: '正在重建 {batch}/{batches}…',
  memoryReady: '长期记忆已重建。',
  memoryFailed: '记忆重建失败：{detail}',
  memoryStale: '还有 {count} 条新记录尚未纳入这份长期记忆，点击「重新生成记忆」即可更新。',
  memoryArchiveHint: '重建前会先把旧记忆归档到本地磁盘。'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};
const pad = (value: number): string => String(value).padStart(2, '0');

const basisKeys: Record<GrowthEvidenceBasis, CopyKey> = {
  learned: 'basisLearned',
  practiced: 'basisPracticed',
  artifact: 'basisArtifact',
  unverified: 'basisUnverified'
};

function formatStamp(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function newInsightId(): string {
  const api = globalThis.crypto;
  if (api && typeof api.randomUUID === 'function') return `gi_${api.randomUUID()}`;
  return `gi_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

interface Refs {
  section: HTMLElement;
  status: HTMLElement;
  goalText: HTMLElement;
  goalMeta: HTMLElement;
  goalButton: HTMLButtonElement;
  goalForm: HTMLFormElement;
  goalInput: HTMLTextAreaElement;
  goalCounter: HTMLElement;
  goalClear: HTMLButtonElement;
  scopeValue: HTMLElement;
  scopeHint: HTMLElement;
  generate: HTMLButtonElement;
  notice: HTMLElement;
  memory: HTMLElement;
  memoryText: HTMLElement;
  memoryMeta: HTMLElement;
  memoryButton: HTMLButtonElement;
  view: HTMLElement;
  empty: HTMLElement;
  history: HTMLElement;
  historyList: HTMLElement;
  historyCount: HTMLElement;
}

class GrowthInsightView {
  private readonly root: HTMLElement;
  private readonly records = new LocalGrowthRepository();
  private readonly analyses = new LocalGrowthAnalysisRepository();
  private readonly goals = new LocalGrowthGoalRepository();
  private readonly repository = new LocalGrowthInsightRepository();
  private readonly refs: Refs;

  private recordList: GrowthRecord[] = [];
  private confirmed: ConfirmedSkill[] = [];
  private goal: GrowthGoal | null = null;
  private insights: GrowthInsightRecord[] = [];
  private scope: GrowthInsightScope = { recordIds: [], recordCount: 0, windowDays: 30, oldestAt: null, newestAt: null, totalChars: 0 };
  private sufficiency: GrowthDataSufficiency = 'insufficient';
  private spanDays = 0;
  private status: GrowthAiStatus | null = null;
  private statusError = false;
  private storageStatus: GrowthInsightStorageStatus = 'empty';
  private running = false;
  private editingGoal = false;
  private viewing: string | null = null;
  private error: string | null = null;
  private memory: PegsMemory | null = null;
  private rebuilding = false;
  private rebuildProgress = '';
  private refreshing: Promise<void> | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.refs = this.build();
    this.bind();
    this.applyCopy();
    this.render();
    void this.refresh();
    void this.loadStatus();
  }

  /* ---------------- DOM ---------------- */

  private build(): Refs {
    const section = element('section', 'gi');
    section.id = 'growthInsight';
    section.setAttribute('aria-labelledby', 'growthInsightTitle');

    const head = element('header', 'gi-head');
    const headCopy = element('div');
    const eyebrow = element('p', 'eyebrow');
    eyebrow.dataset.gi = 'eyebrow';
    const title = element('h3');
    title.id = 'growthInsightTitle';
    title.dataset.gi = 'title';
    headCopy.append(eyebrow, title);

    const tools = element('div', 'gi-tools');
    const status = element('span', 'gi-status', '—');
    status.id = 'giStatus';
    status.setAttribute('role', 'status');
    tools.append(status);
    head.append(headCopy, tools);

    const intro = element('p', 'gi-intro');
    intro.dataset.gi = 'intro';

    const setup = element('div', 'gi-setup');

    const goalCard = element('div', 'gi-goal');
    const goalHead = element('div', 'gi-goal-head');
    const goalLabel = element('span', 'gi-label');
    goalLabel.dataset.gi = 'goalLabel';
    const goalButton = element('button', 'gi-ghost');
    goalButton.type = 'button';
    goalButton.dataset.gi = 'goalEdit';
    goalHead.append(goalLabel, goalButton);
    const goalText = element('p', 'gi-goal-text');
    const goalMeta = element('span', 'gi-goal-meta');
    goalCard.append(goalHead, goalText, goalMeta);

    const goalForm = element('form', 'gi-goal-form');
    goalForm.hidden = true;
    const goalInput = element('textarea', 'gi-goal-input');
    goalInput.rows = 3;
    goalInput.maxLength = GROWTH_GOAL_MAX_LENGTH;
    goalInput.spellcheck = false;
    const goalFormFoot = element('div', 'gi-goal-foot');
    const goalCounter = element('span', 'gi-goal-counter');
    const goalActions = element('div', 'gi-goal-actions');
    const goalSave = element('button', 'gi-primary gi-goal-save');
    goalSave.type = 'submit';
    goalSave.dataset.gi = 'goalSave';
    const goalCancel = element('button', 'gi-ghost');
    goalCancel.type = 'button';
    goalCancel.dataset.gi = 'goalCancel';
    goalCancel.dataset.action = 'goal-cancel';
    const goalClear = element('button', 'gi-ghost gi-danger');
    goalClear.type = 'button';
    goalClear.dataset.gi = 'goalClear';
    goalClear.dataset.action = 'goal-clear';
    goalActions.append(goalSave, goalCancel, goalClear);
    goalFormFoot.append(goalCounter, goalActions);
    goalForm.append(goalInput, goalFormFoot);
    goalCard.append(goalForm);

    const run = element('div', 'gi-run');
    const scopeLabel = element('span', 'gi-label');
    scopeLabel.dataset.gi = 'runScope';
    const scopeValue = element('b', 'gi-scope-value', '—');
    scopeValue.id = 'giScope';
    const scopeHint = element('small', 'gi-scope-hint');
    scopeHint.dataset.gi = 'runHint';
    const generate = element('button', 'gi-primary gi-generate');
    generate.type = 'button';
    generate.dataset.gi = 'runGenerate';
    run.append(scopeLabel, scopeValue, scopeHint, generate);

    setup.append(goalCard, run);

    const memory = element('div', 'gi-memory');
    const memoryHead = element('div', 'gi-memory-head');
    const memoryLabel = element('span', 'gi-label');
    memoryLabel.dataset.gi = 'memoryLabel';
    const memoryButton = element('button', 'gi-ghost');
    memoryButton.type = 'button';
    memoryButton.dataset.gi = 'memoryRebuild';
    memoryHead.append(memoryLabel, memoryButton);
    const memoryText = element('p', 'gi-memory-text');
    const memoryMeta = element('span', 'gi-memory-meta');
    memory.append(memoryHead, memoryText, memoryMeta);

    const notice = element('p', 'gi-notice');
    notice.id = 'giNotice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;

    const view = element('div', 'gi-view');
    view.id = 'giView';

    const empty = element('div', 'gi-empty');
    const emptyTitle = element('b');
    emptyTitle.dataset.gi = 'emptyTitle';
    const emptyBody = element('span');
    emptyBody.dataset.gi = 'emptyBody';
    empty.append(emptyTitle, emptyBody);

    const history = element('details', 'gi-history');
    const historySummary = element('summary');
    const historyTitle = element('span');
    historyTitle.dataset.gi = 'historyTitle';
    const historyCount = element('em', 'gi-history-count', '0');
    historySummary.append(historyTitle, historyCount);
    const historyList = element('div', 'gi-history-list');
    history.append(historySummary, historyList);

    section.append(head, intro, setup, notice, memory, view, empty, history);
    this.root.append(section);

    return {
      section,
      status,
      goalText,
      goalMeta,
      goalButton,
      goalForm,
      goalInput,
      goalCounter,
      goalClear,
      scopeValue,
      scopeHint,
      generate,
      notice,
      memory,
      memoryText,
      memoryMeta,
      memoryButton,
      view,
      empty,
      history,
      historyList,
      historyCount
    };
  }

  private bind(): void {
    this.refs.goalButton.addEventListener('click', () => this.toggleGoalForm(true));
    this.refs.goalForm.addEventListener('submit', event => {
      event.preventDefault();
      void this.saveGoal();
    });
    this.refs.goalInput.addEventListener('input', () => this.updateGoalCounter());
    this.refs.goalForm.addEventListener('click', event => {
      const action = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]')?.dataset.action;
      if (action === 'goal-cancel') this.toggleGoalForm(false);
      if (action === 'goal-clear') void this.clearGoal();
    });
    this.refs.generate.addEventListener('click', () => void this.generate());
    this.refs.memoryButton.addEventListener('click', () => void this.rebuildMemory());
    this.refs.historyList.addEventListener('click', event => {
      const id = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-insight-id]')?.dataset.insightId;
      if (!id) return;
      this.viewing = id;
      this.renderView();
    });
    this.refs.section.addEventListener('click', event => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-gi-action]');
      if (target?.dataset.giAction === 'edit-goal') this.toggleGoalForm(true);
    });
    document.addEventListener('devtree:localechange', () => {
      this.applyCopy();
      this.render();
    });
    window.addEventListener('storage', event => {
      if (event.key && !event.key.startsWith('pegs.growth.')) return;
      void this.refresh();
    });
    // V0.6 fix: saving a record dispatches this event, but the view used to ignore
    // it, so an insight pressed right after a save could analyse a stale list.
    document.addEventListener('pegs:growth-changed', () => void this.refresh());
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.refs.section.querySelectorAll<HTMLElement>('[data-gi]').forEach(node => {
      const key = node.dataset.gi as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    this.refs.goalInput.placeholder = dictionary.goalPlaceholder;
  }

  /* ---------------- data ---------------- */

  private refresh(): Promise<void> {
    // Coalesce overlapping refreshes: a save fires one event, a manual action can
    // fire another, and both must leave the view on the newest data.
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.loadAll().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async loadAll(): Promise<void> {
    const [records, analyses, goalResult, insightResult, memoryResult] = await Promise.all([
      this.records.load(),
      this.analyses.load(),
      this.goals.load(),
      this.repository.load(),
      loadGrowthMemory()
    ]);
    this.recordList = records.records;
    this.goal = goalResult.goal;
    this.insights = insightResult.insights;
    this.storageStatus = insightResult.status;
    this.memory = memoryResult.memory.summary ? memoryResult.memory : null;
    this.confirmed = this.collectConfirmed(analyses.analyses);

    const context = selectInsightContext(
      this.recordList.map(record => ({
        id: record.id,
        createdAt: record.createdAt,
        category: record.category,
        content: record.content
      }))
    );
    this.scope = context.scope;
    this.sufficiency = context.sufficiency;
    this.spanDays = context.spanDays;
    this.render();
  }

  /** Confirmed decisions only — a pending or rejected finding is not an accumulation. */
  private collectConfirmed(analyses: Awaited<ReturnType<LocalGrowthAnalysisRepository['load']>>['analyses']): ConfirmedSkill[] {
    const output: ConfirmedSkill[] = [];
    const seen = new Set<string>();
    for (const analysis of analyses) {
      for (const finding of analysis.findings) {
        const decision = analysis.decisions.find(item => item.findingId === finding.id);
        if (decision?.decision !== 'confirmed') continue;
        const shown = effectiveFinding(analysis, finding);
        const key = `${shown.name.toLowerCase()}|${shown.skillKey ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        output.push({ name: shown.name, skillKey: shown.skillKey, recordId: analysis.recordId });
      }
    }
    return output.slice(0, 20);
  }

  private async loadStatus(): Promise<void> {
    this.refs.status.textContent = text('statusChecking');
    try {
      const response = await fetch('/api/growth/ai-status', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.status = (await response.json()) as GrowthAiStatus;
      this.statusError = false;
    } catch {
      this.status = null;
      this.statusError = true;
    }
    this.renderStatus();
  }

  /* ---------------- render ---------------- */

  private render(): void {
    this.renderStatus();
    this.renderGoal();
    this.renderScope();
    this.renderNotice();
    this.renderMemory();
    this.renderView();
    this.renderHistory();
  }

  private renderStatus(): void {
    if (this.statusError) {
      this.refs.status.textContent = text('statusOffline');
      this.refs.status.dataset.state = 'offline';
      return;
    }
    if (!this.status) {
      this.refs.status.textContent = text('statusChecking');
      this.refs.status.dataset.state = 'checking';
      return;
    }
    if (!this.status.configured) {
      this.refs.status.textContent = text('statusOff');
      this.refs.status.dataset.state = 'off';
      return;
    }
    const source =
      this.status.source === 'settings' ? text('sourceSettings') : this.status.source === 'env' ? text('sourceEnv') : text('sourceDefault');
    this.refs.status.textContent = fill(text('statusOn'), { model: this.status.model || '—', source });
    this.refs.status.dataset.state = 'on';
  }

  private renderGoal(): void {
    if (this.editingGoal) {
      this.refs.goalForm.hidden = false;
      this.refs.goalText.hidden = true;
      this.refs.goalMeta.hidden = true;
      this.refs.goalButton.hidden = true;
      this.refs.goalClear.hidden = !this.goal;
      if (document.activeElement !== this.refs.goalInput) this.refs.goalInput.value = this.goal?.text ?? '';
      this.updateGoalCounter();
      return;
    }
    this.refs.goalForm.hidden = true;
    this.refs.goalText.hidden = false;
    this.refs.goalMeta.hidden = !this.goal;
    this.refs.goalButton.hidden = false;
    this.refs.goalButton.dataset.gi = this.goal ? 'goalChange' : 'goalEdit';
    this.refs.goalButton.textContent = text(this.goal ? 'goalChange' : 'goalEdit');

    if (this.goal) {
      this.refs.goalText.textContent = this.goal.text;
      this.refs.goalText.dataset.empty = 'false';
      this.refs.goalMeta.textContent = formatStamp(this.goal.updatedAt);
    } else {
      this.refs.goalText.textContent = text('goalEmpty');
      this.refs.goalText.dataset.empty = 'true';
      this.refs.goalMeta.textContent = '';
    }
  }

  private renderScope(): void {
    const { recordCount, totalChars } = this.scope;
    if (recordCount === 0) {
      this.refs.scopeValue.textContent = text('runScopeEmpty');
    } else {
      this.refs.scopeValue.textContent = fill(text('runScopeLine'), {
        records: recordCount,
        chars: totalChars,
        span: this.spanDays
      });
    }
    this.refs.generate.disabled = this.running || recordCount === 0;
    this.refs.generate.textContent = this.running
      ? fill(text('runGenerating'), { records: recordCount })
      : this.error
        ? text('runRetry')
        : text('runGenerate');
    this.refs.generate.dataset.state = this.running ? 'busy' : this.error ? 'retry' : 'idle';
  }

  private renderNotice(): void {
    let message = '';
    let tone = 'info';
    if (this.error) {
      message = this.error;
      tone = 'error';
    } else if (this.scope.recordCount === 0) {
      message = text('noticeNoRecords');
      tone = 'warn';
    } else if (this.status && !this.status.configured) {
      message = `${text('noticeNotConfigured')}${this.status.reason ? ` ${this.status.reason}` : ''}`;
      tone = 'warn';
    } else if (this.storageStatus === 'corrupt') {
      message = text('noticeCorrupt');
      tone = 'warn';
    }
    this.refs.notice.hidden = message === '';
    this.refs.notice.textContent = message;
    this.refs.notice.dataset.tone = tone;
  }

  private renderMemory(): void {
    const memory = this.memory;
    const configured = this.status ? this.status.configured : true;
    this.refs.memoryText.textContent = memory?.summary || text('memoryEmpty');
    this.refs.memoryText.dataset.empty = memory?.summary ? 'false' : 'true';
    const meta = memory?.summary
      ? fill(text('memoryMeta'), { records: memory.recordCount, at: formatStamp(memory.updatedAt) })
      : text('memoryArchiveHint');
    // V0.6: make staleness visible instead of silently analysing with old memory.
    const stale = memory?.summary ? this.uncoveredRecords(memory) : 0;
    this.refs.memoryMeta.textContent = stale > 0 ? `${meta} · ${fill(text('memoryStale'), { count: stale })}` : meta;
    this.refs.memoryMeta.dataset.stale = stale > 0 ? 'true' : 'false';
    this.refs.memoryButton.disabled = this.rebuilding || this.running || this.scope.recordCount === 0 || !configured;
    this.refs.memoryButton.textContent = this.rebuilding ? this.rebuildProgress || text('memoryRebuild') : text('memoryRebuild');
  }

  /** Records saved after the memory's `coveredUntil` were never folded in. */
  private uncoveredRecords(memory: PegsMemory): number {
    if (!memory.coveredUntil) return this.recordList.length;
    const covered = Date.parse(memory.coveredUntil);
    if (!Number.isFinite(covered)) return 0;
    return this.recordList.filter(record => {
      const stamp = Date.parse(record.createdAt);
      return Number.isFinite(stamp) ? stamp > covered : false;
    }).length;
  }

  private currentRecord(): GrowthInsightRecord | null {
    if (this.viewing) {
      const found = this.insights.find(item => item.id === this.viewing);
      if (found) return found;
    }
    return this.insights[0] ?? null;
  }

  private renderView(): void {
    const record = this.currentRecord();
    this.refs.view.hidden = !record;
    this.refs.empty.hidden = Boolean(record);
    if (!record) {
      this.refs.view.replaceChildren();
      return;
    }
    this.refs.view.replaceChildren(this.insightCard(record));
  }

  private insightCard(record: GrowthInsightRecord): HTMLElement {
    const insight = record.insight;
    const card = element('article', 'gi-card');
    card.dataset.insightId = record.id;

    const head = element('header', 'gi-card-head');
    const where = element('div', 'gi-card-where');
    where.append(
      element('span', 'gi-model', `${record.model} · v${record.resultVersion} · ${record.provider}`),
      element('time', 'gi-card-time', formatStamp(record.analyzedAt))
    );
    const suffText: Record<GrowthDataSufficiency, CopyKey> = {
      insufficient: 'sufficiencyInsufficient',
      limited: 'sufficiencyLimited',
      sufficient: 'sufficiencySufficient'
    };
    const sufficiency = element('span', 'gi-suff', text(suffText[record.sufficiency]));
    sufficiency.dataset.level = record.sufficiency;
    head.append(where, sufficiency);

    const summary = element('section', 'gi-block gi-block-summary');
    const summaryLabel = element('span', 'gi-block-label', text('secSummary'));
    summary.append(summaryLabel, element('p', 'gi-summary', insight.growthSummary));

    const skills = element('section', 'gi-block');
    skills.append(element('span', 'gi-block-label', text('secSkills')));
    const columns = element('div', 'gi-columns');
    columns.append(
      this.topicColumn(text('learnedTitle'), insight.learnedTopics, text('noLearned')),
      this.skillColumn(text('practicedTitle'), insight.practicedSkills, text('noPracticed'))
    );
    skills.append(columns);

    const detail = element('section', 'gi-block');
    detail.append(element('span', 'gi-block-label', text('secInsight')));
    const grid = element('div', 'gi-insight-grid');
    grid.append(
      this.chipGroup(text('directionTitle'), insight.growthDirection, 'direction'),
      this.listGroup(text('strengthsTitle'), insight.strengths, 'strength', '✓'),
      this.listGroup(text('gapsTitle'), insight.knowledgeGaps, 'gap', '△'),
      record.sufficiency === 'insufficient'
        ? this.noteGroup(text('trendsTitle'), text('trendsInsufficient'))
        : this.listGroup(text('trendsTitle'), insight.trends, 'trend', '↗')
    );
    detail.append(grid);

    const actions = element('section', 'gi-block');
    actions.append(element('span', 'gi-block-label', text('secActions')));
    const actionList = element('ol', 'gi-actions');
    if (insight.nextActions.length === 0) {
      actionList.append(element('li', 'gi-empty-line', text('none')));
    } else {
      for (const item of insight.nextActions) {
        const li = element('li');
        li.append(element('b', undefined, item.action));
        if (item.reason) {
          const reason = element('small');
          reason.append(element('span', 'gi-reason-label', text('reasonPrefix')), document.createTextNode(item.reason));
          li.append(reason);
        }
        actionList.append(li);
      }
    }
    actions.append(actionList);

    const goal = element('section', 'gi-block gi-block-goal');
    goal.append(element('span', 'gi-block-label', text('secGoal')));
    if (insight.goalAlignment.goal) {
      goal.append(element('p', 'gi-goal-line', insight.goalAlignment.goal));
      if (insight.goalAlignment.alignment) goal.append(element('p', 'gi-goal-align', insight.goalAlignment.alignment));
      if (insight.goalAlignment.suggestions.length) {
        const wrap = element('div', 'gi-goal-suggest');
        wrap.append(element('span', 'gi-mini-label', text('goalLinks')));
        const ul = element('ul');
        for (const suggestion of insight.goalAlignment.suggestions) ul.append(element('li', undefined, suggestion));
        wrap.append(ul);
        goal.append(wrap);
      }
    } else {
      const prompt = element('p', 'gi-goal-empty', text('goalNotSet'));
      const button = element('button', 'gi-ghost', text('goalEdit'));
      button.type = 'button';
      button.dataset.giAction = 'edit-goal';
      prompt.append(' ', button);
      goal.append(prompt);
      if (insight.goalAlignment.suggestions.length) {
        const ul = element('ul', 'gi-goal-list');
        for (const suggestion of insight.goalAlignment.suggestions) ul.append(element('li', undefined, suggestion));
        goal.append(ul);
      }
    }

    const foot = element('footer', 'gi-card-foot');
    const meta = element('dl', 'gi-meta');
    const addMeta = (label: string, value: string): void => {
      const row = element('div');
      row.append(element('dt', undefined, label), element('dd', undefined, value));
      meta.append(row);
    };
    addMeta(text('metaGenerated'), formatStamp(record.analyzedAt));
    addMeta(text('metaModel'), record.model || '—');
    addMeta(text('metaScope'), fill(text('runScopeLine'), { records: record.inputRecordCount, chars: record.totalChars, span: record.spanDays }));
    addMeta(text('metaCited'), String(record.insight.referencedRecordIds.length));
    foot.append(meta);

    const cited = element('details', 'gi-cite');
    cited.append(element('summary', undefined, fill(text('citeTitle'), { count: record.insight.referencedRecordIds.length })));
    const citedList = element('ul');
    for (const id of record.insight.referencedRecordIds) {
      const source = this.recordList.find(item => item.id === id);
      const li = element('li');
      li.append(element('code', undefined, id));
      li.append(element('span', undefined, source ? `${formatDay(source.createdAt)} · ${source.category}` : '—'));
      citedList.append(li);
    }
    if (record.insight.referencedRecordIds.length === 0) citedList.append(element('li', 'gi-empty-line', text('none')));
    cited.append(citedList);
    foot.append(cited);

    card.append(head, summary, skills, detail, actions, goal, foot);
    return card;
  }

  private topicColumn(label: string, topics: GrowthInsightRecord['insight']['learnedTopics'], emptyText: string): HTMLElement {
    const column = element('div', 'gi-column');
    column.append(element('span', 'gi-mini-label', label));
    if (topics.length === 0) {
      column.append(element('p', 'gi-empty-line', emptyText));
      return column;
    }
    const list = element('ul', 'gi-items');
    for (const topic of topics) {
      const li = element('li', 'gi-item');
      li.append(element('b', undefined, topic.name));
      if (topic.note) li.append(element('span', 'gi-item-note', topic.note));
      if (topic.recordIds.length) li.append(element('small', 'gi-item-ref', `↳ ${topic.recordIds.length}`));
      list.append(li);
    }
    column.append(list);
    return column;
  }

  private skillColumn(label: string, skills: GrowthInsightRecord['insight']['practicedSkills'], emptyText: string): HTMLElement {
    const column = element('div', 'gi-column');
    column.append(element('span', 'gi-mini-label', label));
    if (skills.length === 0) {
      column.append(element('p', 'gi-empty-line', emptyText));
      return column;
    }
    const list = element('ul', 'gi-items');
    for (const skill of skills) {
      const li = element('li', 'gi-item');
      const top = element('div', 'gi-item-head');
      top.append(element('b', undefined, skill.name));
      const chip = element('span', 'gi-basis', text(basisKeys[skill.basis]));
      chip.dataset.basis = skill.basis;
      top.append(chip);
      li.append(top);
      if (skill.note) li.append(element('span', 'gi-item-note', skill.note));
      const tail = element('div', 'gi-item-tail');
      if (skill.skillKey) {
        const node = GROWTH_SKILL_CATALOG.find(item => item.key === skill.skillKey);
        tail.append(element('span', 'gi-node', node ? node.title : skill.skillKey.toUpperCase()));
      }
      if (skill.recordIds.length) tail.append(element('small', 'gi-item-ref', `↳ ${skill.recordIds.length}`));
      if (tail.childElementCount) li.append(tail);
      list.append(li);
    }
    column.append(list);
    return column;
  }

  private chipGroup(label: string, values: string[], kind: string): HTMLElement {
    const group = element('div', 'gi-group');
    group.dataset.kind = kind;
    group.append(element('span', 'gi-mini-label', label));
    if (values.length === 0) {
      group.append(element('p', 'gi-empty-line', text('none')));
      return group;
    }
    const wrap = element('div', 'gi-chips');
    for (const value of values) wrap.append(element('span', 'gi-chip', value));
    group.append(wrap);
    return group;
  }

  private listGroup(label: string, values: string[], kind: string, mark: string): HTMLElement {
    const group = element('div', 'gi-group');
    group.dataset.kind = kind;
    group.append(element('span', 'gi-mini-label', label));
    if (values.length === 0) {
      group.append(element('p', 'gi-empty-line', text('none')));
      return group;
    }
    const list = element('ul', 'gi-lines');
    for (const value of values) {
      const li = element('li');
      li.append(element('i', 'gi-mark', mark), document.createTextNode(value));
      list.append(li);
    }
    group.append(list);
    return group;
  }

  private noteGroup(label: string, note: string): HTMLElement {
    const group = element('div', 'gi-group');
    group.dataset.kind = 'trend';
    group.append(element('span', 'gi-mini-label', label));
    group.append(element('p', 'gi-empty-line', note));
    return group;
  }

  private renderHistory(): void {
    this.refs.historyCount.textContent = String(this.insights.length);
    this.refs.history.hidden = this.insights.length === 0;
    const current = this.currentRecord();
    this.refs.historyList.replaceChildren(
      ...this.insights.slice(0, GROWTH_INSIGHT_MAX_HISTORY).map((record, index) => {
        const button = element('button', 'gi-history-item');
        button.type = 'button';
        button.dataset.insightId = record.id;
        if (record.id === current?.id) button.dataset.active = 'true';
        const stamp = element('span', 'gi-history-stamp', formatStamp(record.analyzedAt));
        const detail = element('span', 'gi-history-detail', fill(text('runScopeLine'), {
          records: record.inputRecordCount,
          chars: record.totalChars,
          span: record.spanDays
        }));
        button.append(stamp, detail);
        if (index === 0) button.append(element('em', 'gi-history-badge', text('historyLatest')));
        return button;
      })
    );
  }

  /* ---------------- actions ---------------- */

  private toggleGoalForm(open: boolean): void {
    this.editingGoal = open;
    this.renderGoal();
    if (open) {
      this.refs.goalInput.value = this.goal?.text ?? '';
      this.updateGoalCounter();
      this.refs.goalInput.focus();
    }
  }

  private updateGoalCounter(): void {
    const length = this.refs.goalInput.value.trim().length;
    this.refs.goalCounter.textContent = fill(text('goalChars'), { count: length, max: GROWTH_GOAL_MAX_LENGTH });
    this.refs.goalCounter.dataset.state = length > GROWTH_GOAL_MAX_LENGTH ? 'over' : 'ok';
  }

  private async saveGoal(): Promise<void> {
    const value = normalizeGoalText(this.refs.goalInput.value);
    if (!value) {
      this.toast(text('toastGoalError'));
      this.refs.goalInput.focus();
      return;
    }
    try {
      this.goal = await this.goals.save(value);
      this.editingGoal = false;
      this.render();
      this.toast(text('toastGoalSaved'));
    } catch {
      this.toast(text('toastGoalError'));
    }
  }

  private async clearGoal(): Promise<void> {
    await this.goals.clear();
    this.goal = null;
    this.editingGoal = false;
    this.render();
    this.toast(text('toastGoalCleared'));
  }

  private async generate(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.error = null;
    this.render();

    try {
      // V0.6 fix: always re-read the records first. The composer dispatches
      // "growth changed" asynchronously, so this list could be one save behind.
      await this.refresh();
      // Then wait for the queued mirror write and read the server's authoritative
      // copy, so a record saved seconds ago is never missing from the run.
      await flushPegsSync();
      const merged = resolveInsightRecords(this.sourceRecords(this.recordList), await this.remoteRecords());
      const context = selectInsightContext(merged);
      this.scope = context.scope;
      this.sufficiency = context.sufficiency;
      this.spanDays = context.spanDays;
      this.render();
      if (context.selected.length === 0) {
        this.error = text('noticeNoRecords');
        return;
      }

      const memory = this.memory;
      const latest = this.insights[0];
      const response = await requestInsight({
        records: context.selected,
        goal: this.goal?.text ?? '',
        confirmedSkills: this.confirmed,
        previousSummary: memoryPrompt(memory) || (latest ? latest.insight.growthSummary.slice(0, 600) : ''),
        memoryMode: Boolean(memory?.summary)
      });
      const record: GrowthInsightRecord = {
        ...response.insight,
        id: newInsightId()
      };
      await this.repository.save(record);
      // Keep the long-term memory growing from the same run; a memory failure
      // must never discard the insight the user just paid for.
      try {
        await updateGrowthMemoryFromInsight(memory, response, context.selected);
      } catch (memoryError) {
        console.warn('[PEGS] long-term memory update failed:', memoryError);
      }
      this.viewing = null;
      await this.refresh();
      this.toast(text('toastSaved'));
    } catch (error) {
      this.error = fill(text('noticeFailed'), { detail: this.describe(error) });
      this.toast(this.error);
    } finally {
      this.running = false;
      this.render();
    }
  }

  /** Local records in the shape the shared insight selector expects. */
  private sourceRecords(records: readonly GrowthRecord[]): InsightSourceRecord[] {
    return records.map(record => ({
      id: record.id,
      createdAt: record.createdAt,
      category: record.category,
      content: record.content
    }));
  }

  /**
   * The durable copy on disk. When the local API is unreachable this returns an
   * empty list and the local cache is used, exactly like V0.5 offline behaviour.
   */
  private async remoteRecords(): Promise<InsightSourceRecord[]> {
    try {
      const response = await fetch('/api/pegs/records', { cache: 'no-store' });
      if (!response.ok) return [];
      const payload = (await response.json()) as { records?: unknown };
      if (!Array.isArray(payload.records)) return [];
      return payload.records
        .filter((item): item is GrowthRecord => {
          if (!item || typeof item !== 'object') return false;
          const raw = item as Record<string, unknown>;
          return (
            typeof raw.id === 'string' &&
            typeof raw.content === 'string' &&
            typeof raw.createdAt === 'string' &&
            Number.isFinite(Date.parse(raw.createdAt))
          );
        })
        .map(record => ({
          id: record.id,
          createdAt: record.createdAt,
          category: record.category,
          content: record.content
        }));
    } catch {
      return [];
    }
  }

  private async rebuildMemory(): Promise<void> {
    if (this.rebuilding || this.running) return;
    this.rebuilding = true;
    this.rebuildProgress = '';
    this.error = null;
    this.render();
    try {
      const memory = await rebuildGrowthMemory(progress => {
        this.rebuildProgress = fill(text('memoryRebuilding'), { batch: progress.batch, batches: progress.batches });
        this.renderMemory();
      });
      this.memory = memory.summary ? memory : null;
      this.toast(text('memoryReady'));
    } catch (error) {
      this.error = fill(text('memoryFailed'), { detail: this.describe(error) });
      this.toast(this.error);
    } finally {
      this.rebuilding = false;
      this.rebuildProgress = '';
      this.render();
    }
  }

  private describe(error: unknown): string {
    if (error instanceof InsightError) {
      switch (error.code) {
        case 'ai_not_configured':
          return text('errorNotConfigured');
        case 'ai_timeout':
          return text('errorTimeout');
        case 'ai_invalid_response':
          return text('errorInvalid');
        case 'rate_limited':
          return text('errorRate');
        case 'network':
          return text('errorNetwork');
        default:
          return fill(text('errorGeneric'), { detail: error.message });
      }
    }
    return error instanceof Error ? error.message : 'unknown';
  }

  private toast(message: string): void {
    document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: message }));
  }
}

let mounted = false;

export function initGrowthInsight(): void {
  if (mounted) return;
  const root = document.querySelector<HTMLElement>('#memory') ?? document.querySelector<HTMLElement>('#growth');
  if (!root) return;
  mounted = true;
  new GrowthInsightView(root);
}
