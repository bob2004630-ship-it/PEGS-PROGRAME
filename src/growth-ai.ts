/**
 * PEGS · AI growth analysis UI (V0.2)
 *
 * Owns the "AI 分析结果" section under the growth timeline: triggers a user-initiated
 * analysis, renders extracted skills and evidence, and stores confirm / edit / reject
 * decisions next to the model output. Nothing here touches skill levels or the skill tree.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  GROWTH_SKILL_CATALOG,
  type GrowthAiErrorCode,
  type GrowthAiStatus,
  type GrowthAnalysis,
  type GrowthAnalyzeResponse,
  type GrowthSkillDecision,
  type GrowthSkillDecisionRecord,
  type GrowthSkillFinding
} from '../shared/growth-analysis.js';
import type { SkillKey } from '../shared/types.js';
import { LocalGrowthRepository } from './growth-store.js';
import {
  effectiveFinding,
  LocalGrowthAnalysisRepository,
  summarizeAnalysis,
  type GrowthAnalysisSummary,
  type GrowthAnalysisStorageStatus
} from './growth-analysis-store.js';

const copyEn = {
  eyebrow: 'DETAILED LAYER / SINGLE RECORD',
  title: 'Record-level evidence',
  intro:
    'One record at a time, with the quoted evidence kept for audit. Findings stay pending until you confirm them, and nothing here changes skills or levels. The cross-record reading lives above.',
  detailLabel: 'SINGLE-RECORD ANALYSIS (EVIDENCE)',
  factsToggle: 'Evidence & basis',
  emptyTitle: 'No analysis yet',
  emptyBody: 'Press AI ANALYZE on any record above. Requests are only sent when you ask for them.',
  recheck: 'RECHECK',
  export: 'EXPORT',
  statusChecking: 'Checking AI configuration…',
  statusConfigured: '{model} · {source}',
  statusUnconfigured: 'AI is not configured',
  statusOffline: 'Local API unavailable',
  sourceSettings: 'account settings',
  sourceEnv: 'environment',
  sourceDefault: 'local Ollama',
  noticeUnconfigured:
    'AI is not configured, so no analysis can run. Set PEGS_AI_MODEL / PEGS_AI_BASE_URL / PEGS_AI_API_KEY on the server (or OLLAMA_*), then press RECHECK.',
  noticeCorrupt: 'Saved analyses were unreadable and have been ignored. The raw payload is kept for recovery.',
  noticeAnalyzing: 'Analysing this record with {model}…',
  recordDeleted: 'SOURCE RECORD DELETED',
  snapshotLabel: 'SOURCE',
  locate: 'LOCATE RECORD',
  cardHint: 'Findings stay local and pending review — they do not modify the skill tree.',
  fieldDomain: 'DOMAIN',
  fieldActivity: 'ACTIVITY',
  fieldPoints: 'KNOWLEDGE',
  fieldEvidenceType: 'EVIDENCE TYPE',
  fieldQuote: 'EVIDENCE QUOTE',
  fieldSufficiency: 'SUFFICIENCY',
  fieldVerify: 'VERIFICATION',
  quoteMissing: 'Quote not found in the record',
  verifyYes: 'Needs verification',
  verifyNo: 'No extra verification suggested',
  confirm: 'CONFIRM',
  edit: 'EDIT',
  reject: 'REJECT',
  statePending: 'PENDING',
  stateConfirmed: 'CONFIRMED',
  stateRejected: 'REJECTED',
  editedBadge: 'EDITED',
  nodeNone: 'NO DEV TREE NODE',
  skillLabel: 'SKILL',
  nameLabel: 'SKILL NAME',
  nodeLabel: 'DEV TREE NODE',
  domainLabel: 'DOMAIN',
  save: 'SAVE',
  cancel: 'CANCEL',
  confirmedLabel: 'confirmed',
  toastAnalyzed: 'AI analysis complete — review each finding.',
  toastSaved: 'Skill decision saved.',
  toastRejected: 'Skill rejected.',
  toastExported: 'Analysis backup exported · {count} records',
  toastExportFailed: 'The analysis backup could not be created.',
  errorNotConfigured: 'AI is not configured on the server, so no analysis was run.',
  errorTimeout: 'The model did not answer in time. Retry, or raise PEGS_AI_TIMEOUT_MS.',
  errorInvalid: 'The model returned invalid structured JSON. The result was discarded.',
  errorRequest: 'The AI request failed: {detail}',
  errorRate: 'Too many analyses in a minute. Wait a moment and retry.',
  errorInput: 'That record cannot be analysed (1–20,000 characters).',
  errorNetwork: 'The local API could not be reached.',
  errorName: 'Give the skill a name before saving.',
  errorSave: 'The decision could not be saved to this browser.',
  confirmReplace: 'Re-analysing replaces the current result and its review decisions. Continue?'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  eyebrow: '明细层 / 单条记录',
  title: '单条记录分析',
  intro: '逐条记录分析，并保留可核查的证据原文；每条结论都需要你确认，这里不会修改技能或等级。综合性的成长洞察见上方。',
  detailLabel: '单条记录分析（证据级）',
  factsToggle: '证据与判定依据',
  emptyTitle: '还没有分析结果',
  emptyBody: '在上方任意记录上点击「AI 分析」。只有你点击时才会发起请求，不会自动消耗额度。',
  recheck: '重新检测',
  export: '导出分析',
  statusChecking: '正在检测 AI 配置…',
  statusConfigured: '{model} · {source}',
  statusUnconfigured: 'AI 未配置',
  statusOffline: '本地 API 不可用',
  sourceSettings: '账号设置',
  sourceEnv: '环境变量',
  sourceDefault: '本地 Ollama',
  noticeUnconfigured:
    'AI 尚未配置，无法进行分析。请在服务端设置 PEGS_AI_MODEL / PEGS_AI_BASE_URL / PEGS_AI_API_KEY（或 OLLAMA_*），然后点击「重新检测」。',
  noticeCorrupt: '本地分析数据格式异常，已忽略。原始数据已保留以便恢复。',
  noticeAnalyzing: '正在使用 {model} 分析这条记录…',
  recordDeleted: '原始记录已删除',
  snapshotLabel: '原始记录',
  locate: '定位原记录',
  cardHint: '分析结果保存在本地，需人工确认后才可用于能力画像，不会自动修改技能树。',
  fieldDomain: '技术领域',
  fieldActivity: '活动类型',
  fieldPoints: '相关知识点',
  fieldEvidenceType: '证据类型',
  fieldQuote: '证据原文',
  fieldSufficiency: '证据充分性',
  fieldVerify: '进一步验证',
  quoteMissing: '摘录未能在原文中定位',
  verifyYes: '需要验证',
  verifyNo: '暂不需要额外验证',
  confirm: '确认',
  edit: '修改',
  reject: '拒绝',
  statePending: '待确认',
  stateConfirmed: '已确认',
  stateRejected: '已拒绝',
  editedBadge: '已修改',
  nodeNone: '未对应技能节点',
  skillLabel: '技能',
  nameLabel: '技能名称',
  nodeLabel: '对应技能节点',
  domainLabel: '技术领域',
  save: '保存',
  cancel: '取消',
  confirmedLabel: '已确认',
  toastAnalyzed: 'AI 分析完成，请逐条确认。',
  toastSaved: '技能判定已保存。',
  toastRejected: '已拒绝该技能。',
  toastExported: '分析备份已导出 · {count} 条记录',
  toastExportFailed: '分析备份创建失败。',
  errorNotConfigured: '服务端尚未配置 AI，本次没有执行分析。',
  errorTimeout: '模型响应超时，请重试或调大 PEGS_AI_TIMEOUT_MS。',
  errorInvalid: '模型返回的结构化 JSON 无效，本次结果已丢弃。',
  errorRequest: '调用模型失败：{detail}',
  errorRate: '一分钟内请求过多，请稍后再试。',
  errorInput: '该记录无法分析（需 1–20000 字）。',
  errorNetwork: '无法连接到本地 API。',
  errorName: '保存前请填写技能名称。',
  errorSave: '判定结果无法保存到本地存储。',
  confirmReplace: '重新分析会替换当前结果和已完成的确认状态，是否继续？'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};
const pad = (value: number): string => String(value).padStart(2, '0');

const activityLabels: Record<Locale, Record<string, string>> = {
  en: { learning: 'Learning', practice: 'Practice', project: 'Project', work: 'Work', other: 'Other' },
  zh: { learning: '学习', practice: '实践', project: '项目实践', work: '工作', other: '其他' }
};
const evidenceLabels: Record<Locale, Record<string, string>> = {
  en: { learning: 'Learning note', practice: 'Practice', artifact: 'Artifact', reflection: 'Reflection', other: 'Other' },
  zh: { learning: '学习笔记', practice: '实践记录', artifact: '产出物', reflection: '反思复盘', other: '其他' }
};
const sufficiencyLabels: Record<Locale, Record<string, string>> = {
  en: { strong: 'Strong', moderate: 'Moderate', weak: 'Weak' },
  zh: { strong: '充分', moderate: '一般', weak: '不足' }
};
const decisionLabels: Record<GrowthSkillDecision, CopyKey> = {
  pending: 'statePending',
  confirmed: 'stateConfirmed',
  rejected: 'stateRejected'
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

class AnalyzeError extends Error {
  readonly code: GrowthAiErrorCode | 'network';
  readonly detail?: string;

  constructor(code: GrowthAiErrorCode | 'network', detail?: string) {
    super(detail || code);
    this.name = 'AnalyzeError';
    this.code = code;
    this.detail = detail;
  }
}

interface AnalyzeRequest {
  recordId: string;
  content: string;
  category: string;
  createdAt: string;
}

async function requestAnalysis(content: string, category: string): Promise<GrowthAnalyzeResponse> {
  let response: Response;
  try {
    response = await fetch('/api/growth/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, category }),
      // A long report is analysed in several server-side passes.
      signal: AbortSignal.timeout(240_000)
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new AnalyzeError(timeout ? 'ai_timeout' : 'network', error instanceof Error ? error.message : undefined);
  }

  const data = (await response.json().catch(() => null)) as (Partial<GrowthAnalyzeResponse> & { error?: string; code?: GrowthAiErrorCode }) | null;
  if (!response.ok) throw new AnalyzeError(data?.code ?? 'ai_request_failed', data?.error);
  const analysis = data?.analysis;
  if (!analysis || !Array.isArray(analysis.findings) || analysis.findings.length === 0 || typeof analysis.analyzedAt !== 'string') {
    throw new AnalyzeError('ai_invalid_response');
  }
  return { analysis, latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0 };
}

function newAnalysisId(): string {
  const api = globalThis.crypto;
  if (api && typeof api.randomUUID === 'function') return `ga_${api.randomUUID()}`;
  return `ga_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function buildAnalysis(payload: GrowthAnalyzeResponse['analysis'], request: AnalyzeRequest): GrowthAnalysis {
  return {
    id: newAnalysisId(),
    recordId: request.recordId,
    resultVersion: Number.isFinite(payload.resultVersion) ? payload.resultVersion : 1,
    model: payload.model,
    provider: payload.provider,
    analyzedAt: Number.isFinite(Date.parse(payload.analyzedAt)) ? new Date(payload.analyzedAt).toISOString() : new Date().toISOString(),
    summary: payload.summary,
    findings: payload.findings,
    decisions: payload.findings.map(finding => ({ findingId: finding.id, decision: 'pending' as GrowthSkillDecision })),
    recordSnapshot: { content: request.content, category: request.category, createdAt: request.createdAt }
  };
}

interface AiRefs {
  section: HTMLElement;
  status: HTMLElement;
  recheck: HTMLButtonElement;
  exportButton: HTMLButtonElement;
  list: HTMLElement;
  empty: HTMLElement;
  notice: HTMLElement;
  count: HTMLElement;
  body: HTMLDetailsElement;
}

class GrowthAiView {
  private readonly root: HTMLElement;
  private readonly repository = new LocalGrowthAnalysisRepository();
  private readonly growthRepository = new LocalGrowthRepository();
  private readonly refs: AiRefs;
  private analyses: GrowthAnalysis[] = [];
  private recordIds = new Set<string>();
  private status: GrowthAiStatus | null = null;
  private statusError: string | null = null;
  private storageStatus: GrowthAnalysisStorageStatus = 'empty';
  private pendingRecords = new Set<string>();
  private analyzingRecord: string | null = null;
  private editing: string | null = null;
  private error: string | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.refs = this.build();
    this.bind();
    this.applyCopy();
    this.render();
    void this.refresh();
    void this.loadStatus();
  }

  private build(): AiRefs {
    const section = element('section', 'growth-ai');
    section.id = 'growthAi';
    section.setAttribute('aria-labelledby', 'growthAiTitle');

    const head = element('div', 'growth-ai-head');
    const headCopy = element('div');
    const eyebrow = element('p', 'eyebrow');
    eyebrow.dataset.ai = 'eyebrow';
    const title = element('h3');
    title.id = 'growthAiTitle';
    title.dataset.ai = 'title';
    headCopy.append(eyebrow, title);

    const tools = element('div', 'growth-ai-tools');
    const status = element('span', 'growth-ai-status', '—');
    status.id = 'growthAiStatus';
    status.setAttribute('role', 'status');
    const recheck = element('button', 'growth-ai-ghost');
    recheck.type = 'button';
    recheck.dataset.ai = 'recheck';
    recheck.hidden = true;
    const exportButton = element('button', 'growth-ai-ghost');
    exportButton.type = 'button';
    exportButton.dataset.ai = 'export';
    tools.append(status, recheck, exportButton);
    head.append(headCopy, tools);

    const intro = element('p', 'growth-ai-intro');
    intro.dataset.ai = 'intro';

    const notice = element('p', 'growth-ai-notice');
    notice.id = 'growthAiNotice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;

    const list = element('div', 'growth-ai-list');
    list.id = 'growthAiList';

    const empty = element('div', 'growth-ai-empty');
    empty.id = 'growthAiEmpty';
    const emptyTitle = element('b');
    emptyTitle.dataset.ai = 'emptyTitle';
    const emptyBody = element('span');
    emptyBody.dataset.ai = 'emptyBody';
    empty.append(emptyTitle, emptyBody);

    // V0.2.1: the record-level layer is secondary. It stays available, collapsed,
    // so the evidence fields never dominate the growth insight above it.
    const body = element('details', 'growth-ai-body');
    const bodySummary = element('summary', 'growth-ai-summary');
    const detailLabel = element('span');
    detailLabel.dataset.ai = 'detailLabel';
    const count = element('em', 'growth-ai-count', '0');
    bodySummary.append(detailLabel, count);
    body.append(bodySummary, intro, notice, list, empty);

    section.append(head, body);
    this.root.append(section);

    return { section, status, recheck, exportButton, list, empty, notice, count, body };
  }

  private bind(): void {
    this.refs.recheck.addEventListener('click', () => void this.loadStatus());
    this.refs.exportButton.addEventListener('click', () => void this.exportAnalyses());
    this.refs.list.addEventListener('click', event => void this.handleAction(event));
    this.refs.list.addEventListener('submit', event => {
      event.preventDefault();
      void this.handleEditSubmit(event);
    });
    document.addEventListener('pegs:analyze-record', event => {
      const detail = (event as CustomEvent<AnalyzeRequest>).detail;
      if (detail && detail.recordId) void this.analyze(detail);
    });
    document.addEventListener('devtree:localechange', () => {
      this.applyCopy();
      this.render();
    });
    window.addEventListener('storage', event => {
      if (event.key && !event.key.startsWith('pegs.growth.')) return;
      void this.refresh();
    });
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.refs.section.querySelectorAll<HTMLElement>('[data-ai]').forEach(node => {
      const key = node.dataset.ai as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
  }

  private async refresh(): Promise<void> {
    const result = await this.repository.load();
    this.analyses = result.analyses;
    this.storageStatus = result.status;
    const records = await this.growthRepository.load();
    this.recordIds = new Set(records.records.map(record => record.id));
    this.render();
    this.dispatchSummaries();
  }

  private async loadStatus(): Promise<void> {
    this.refs.status.textContent = text('statusChecking');
    try {
      const response = await fetch('/api/growth/ai-status', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.status = (await response.json()) as GrowthAiStatus;
      this.statusError = null;
    } catch {
      this.status = null;
      this.statusError = text('statusOffline');
    }
    this.render();
  }

  private render(): void {
    this.refs.list.replaceChildren(...this.analyses.map(analysis => this.card(analysis)));
    this.refs.list.hidden = this.analyses.length === 0;
    this.refs.empty.hidden = this.analyses.length > 0;
    this.refs.exportButton.disabled = this.analyses.length === 0;
    this.refs.count.textContent = String(this.analyses.length);
    this.renderStatus();
    this.renderNotice();
  }

  private renderStatus(): void {
    if (this.statusError) {
      this.refs.status.textContent = this.statusError;
      this.refs.status.dataset.state = 'offline';
      this.refs.recheck.hidden = false;
      return;
    }
    if (!this.status) {
      this.refs.status.textContent = text('statusChecking');
      this.refs.status.dataset.state = 'checking';
      return;
    }
    if (!this.status.configured) {
      this.refs.status.textContent = text('statusUnconfigured');
      this.refs.status.dataset.state = 'off';
      this.refs.recheck.hidden = false;
      return;
    }
    const source =
      this.status.source === 'settings' ? text('sourceSettings') : this.status.source === 'env' ? text('sourceEnv') : text('sourceDefault');
    this.refs.status.textContent = fill(text('statusConfigured'), { model: this.status.model || '—', source });
    this.refs.status.dataset.state = 'on';
    this.refs.recheck.hidden = true;
  }

  private renderNotice(): void {
    let message = '';
    let tone = 'info';
    if (this.error) {
      message = this.error;
      tone = 'error';
    } else if (this.analyzingRecord) {
      message = fill(text('noticeAnalyzing'), { model: this.status?.model || '—' });
      tone = 'busy';
    } else if (this.status && !this.status.configured) {
      message = `${text('noticeUnconfigured')}${this.status.reason ? ` ${this.status.reason}` : ''}`;
      tone = 'warn';
    } else if (this.storageStatus === 'corrupt') {
      message = text('noticeCorrupt');
      tone = 'warn';
    }
    this.refs.notice.hidden = message === '';
    this.refs.notice.textContent = message;
    this.refs.notice.dataset.tone = tone;
  }

  private card(analysis: GrowthAnalysis): HTMLElement {
    const card = element('article', 'ai-card');
    card.dataset.analysisId = analysis.id;
    card.dataset.recordId = analysis.recordId;

    const head = element('header', 'ai-card-head');
    const where = element('div', 'ai-card-where');
    where.append(
      element('span', 'ai-model', `${analysis.model} · v${analysis.resultVersion} · ${analysis.provider}`),
      element('time', 'ai-card-time', formatStamp(analysis.analyzedAt))
    );
    const progress = element('div', 'ai-card-progress');
    const summary = summarizeAnalysis(analysis);
    progress.append(
      element('b', undefined, `${summary.confirmed}/${summary.findings}`),
      element('span', undefined, text('confirmedLabel'))
    );
    head.append(where, progress);

    const summaryText = element('p', 'ai-card-summary', analysis.summary || '—');

    const snapshot = element('p', 'ai-card-snapshot');
    const snapshotLabel = element('span', 'ai-snapshot-label', text('snapshotLabel'));
    const snapshotText = element('span', 'ai-snapshot-text');
    const content = analysis.recordSnapshot.content.replace(/\s+/g, ' ').trim();
    snapshotText.textContent = content.length > 140 ? `${content.slice(0, 140)}…` : content;
    snapshot.append(snapshotLabel, snapshotText);
    if (!this.recordIds.has(analysis.recordId)) snapshot.append(element('span', 'ai-orphan', text('recordDeleted')));

    const findings = element('div', 'ai-findings');
    findings.append(...analysis.findings.map(finding => this.findingCard(analysis, finding)));

    const foot = element('footer', 'ai-card-foot');
    const locate = element('button', 'ai-ghost', text('locate'));
    locate.type = 'button';
    locate.dataset.action = 'locate';
    const hint = element('span', 'ai-card-hint', text('cardHint'));
    foot.append(locate, hint);

    card.append(head, summaryText, snapshot, findings, foot);
    return card;
  }

  private findingCard(analysis: GrowthAnalysis, finding: GrowthSkillFinding): HTMLElement {
    const decision = analysis.decisions.find(item => item.findingId === finding.id);
    const state: GrowthSkillDecision = decision?.decision ?? 'pending';
    const shown = effectiveFinding(analysis, finding);
    const edited = Boolean(decision?.editedName || decision?.editedDomain || decision?.editedSkillKey !== undefined);

    const item = element('article', 'ai-finding');
    item.dataset.findingId = finding.id;
    item.dataset.decision = state;

    const head = element('div', 'ai-finding-head');
    head.append(element('b', 'ai-finding-name', shown.name));
    if (shown.skillKey) {
      head.append(element('span', 'ai-node', shown.skillKey.toUpperCase()));
    } else {
      head.append(element('span', 'ai-node ai-node-none', text('nodeNone')));
    }
    const sufficiency = element('span', 'ai-suff', sufficiencyLabels[getLocale()][finding.sufficiency] ?? finding.sufficiency);
    sufficiency.dataset.level = finding.sufficiency;
    head.append(sufficiency);
    head.append(element('span', 'ai-state', text(decisionLabels[state])));
    if (edited) head.append(element('span', 'ai-edited', text('editedBadge')));

    const facts = element('dl', 'ai-facts');
    const fact = (label: string, value: string | HTMLElement): HTMLElement => {
      const row = element('div');
      row.append(element('dt', undefined, label));
      const cell = element('dd');
      if (typeof value === 'string') cell.textContent = value || '—';
      else cell.append(value);
      row.append(cell);
      return row;
    };

    const points = element('div', 'ai-points');
    if (finding.knowledgePoints.length) {
      for (const point of finding.knowledgePoints) points.append(element('span', undefined, point));
    } else {
      points.textContent = '—';
    }

    const quote = element('div', 'ai-quote');
    quote.append(element('q', undefined, finding.evidenceQuote || '—'));
    if (finding.evidenceQuote && !finding.quoteVerified) quote.append(element('span', 'ai-quote-flag', text('quoteMissing')));

    const verify = element('span', undefined, finding.needsVerification ? text('verifyYes') : text('verifyNo'));
    if (finding.needsVerification && finding.verificationHint) {
      verify.append(element('small', undefined, ` · ${finding.verificationHint}`));
    }

    facts.append(
      fact(text('fieldDomain'), shown.domain),
      fact(text('fieldActivity'), activityLabels[getLocale()][finding.activityType] ?? finding.activityType),
      fact(text('fieldPoints'), points),
      fact(text('fieldEvidenceType'), evidenceLabels[getLocale()][finding.evidenceType] ?? finding.evidenceType),
      fact(text('fieldQuote'), quote),
      fact(text('fieldSufficiency'), `${sufficiencyLabels[getLocale()][finding.sufficiency] ?? finding.sufficiency}${finding.sufficiencyNote ? ` · ${finding.sufficiencyNote}` : ''}`),
      fact(text('fieldVerify'), verify)
    );

    const actions = element('div', 'ai-finding-actions');
    for (const [label, action] of [
      [text('confirm'), 'confirm'],
      [text('edit'), 'edit'],
      [text('reject'), 'reject']
    ] as const) {
      const button = element('button', `ai-decision ai-decision-${action}`, label);
      button.type = 'button';
      button.dataset.decision = action;
      const pressed =
        (action === 'confirm' && state === 'confirmed') ||
        (action === 'reject' && state === 'rejected') ||
        (action === 'edit' && this.editing === `${analysis.id}:${finding.id}`);
      button.setAttribute('aria-pressed', String(pressed));
      actions.append(button);
    }

    // Evidence fields are the audit trail, not the headline: collapsed by default.
    const detailBlock = element('details', 'ai-finding-details');
    detailBlock.append(element('summary', 'ai-finding-toggle', text('factsToggle')), facts);

    item.append(head, detailBlock, actions);
    if (this.editing === `${analysis.id}:${finding.id}`) item.append(this.editForm(analysis, finding, shown));
    return item;
  }

  private editForm(analysis: GrowthAnalysis, finding: GrowthSkillFinding, shown: { name: string; skillKey: SkillKey | null; domain: string }): HTMLFormElement {
    const form = element('form', 'ai-edit');
    form.dataset.findingId = finding.id;

    const field = (labelText: string, control: HTMLElement): HTMLElement => {
      const label = element('label');
      label.append(element('span', undefined, labelText), control);
      return label;
    };

    const name = element('input');
    name.name = 'name';
    name.maxLength = 60;
    name.value = shown.name;
    name.required = true;

    const select = element('select');
    select.name = 'skillKey';
    const none = element('option', undefined, text('nodeNone'));
    none.value = '';
    select.append(none);
    for (const item of GROWTH_SKILL_CATALOG) {
      const option = element('option', undefined, `${item.title} · ${item.key}`);
      option.value = item.key;
      select.append(option);
    }
    select.value = shown.skillKey ?? '';

    const domain = element('input');
    domain.name = 'domain';
    domain.maxLength = 40;
    domain.value = shown.domain;

    const actions = element('div', 'ai-edit-actions');
    const save = element('button', 'ai-decision ai-decision-confirm', text('save'));
    save.type = 'submit';
    const cancel = element('button', 'ai-decision', text('cancel'));
    cancel.type = 'button';
    cancel.dataset.decision = 'cancel';
    actions.append(save, cancel);

    form.append(field(text('nameLabel'), name), field(text('nodeLabel'), select), field(text('domainLabel'), domain), actions);
    return form;
  }

  private async handleAction(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const card = target.closest<HTMLElement>('.ai-card');
    if (!card) return;
    const analysis = this.analyses.find(item => item.id === card.dataset.analysisId);
    if (!analysis) return;

    const locate = target.closest<HTMLElement>('[data-action="locate"]');
    if (locate) {
      this.locateRecord(analysis.recordId);
      return;
    }

    const button = target.closest<HTMLElement>('[data-decision]');
    const findingItem = target.closest<HTMLElement>('.ai-finding');
    if (!button || !findingItem) return;
    const findingId = findingItem.dataset.findingId;
    if (!findingId) return;
    const action = button.dataset.decision;

    if (action === 'edit') {
      this.editing = `${analysis.id}:${findingId}`;
      this.render();
      this.refs.list.querySelector<HTMLInputElement>('.ai-edit input[name="name"]')?.focus();
      return;
    }
    if (action === 'cancel') {
      this.editing = null;
      this.render();
      return;
    }
    if (action !== 'confirm' && action !== 'reject') return;

    const current = analysis.decisions.find(item => item.findingId === findingId)?.decision ?? 'pending';
    const decision: GrowthSkillDecision = current === (action === 'confirm' ? 'confirmed' : 'rejected') ? 'pending' : action === 'confirm' ? 'confirmed' : 'rejected';
    await this.persist(analysis, findingId, { decision });
  }

  private async handleEditSubmit(event: Event): Promise<void> {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const card = form.closest<HTMLElement>('.ai-card');
    const item = form.closest<HTMLElement>('.ai-finding');
    if (!card || !item) return;
    const analysis = this.analyses.find(entry => entry.id === card.dataset.analysisId);
    const findingId = item.dataset.findingId;
    if (!analysis || !findingId) return;

    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim().slice(0, 60);
    const domain = String(data.get('domain') ?? '').trim().slice(0, 40);
    const key = String(data.get('skillKey') ?? '').trim();
    if (!name) {
      this.error = text('errorName');
      this.render();
      return;
    }
    this.error = null;
    this.editing = null;
    await this.persist(analysis, findingId, {
      decision: 'confirmed',
      editedName: name,
      editedDomain: domain,
      editedSkillKey: GROWTH_SKILL_CATALOG.some(item => item.key === key) ? (key as SkillKey) : null
    });
  }

  private async persist(analysis: GrowthAnalysis, findingId: string, patch: Partial<GrowthSkillDecisionRecord>): Promise<void> {
    const existing = analysis.decisions.find(item => item.findingId === findingId) ?? { findingId, decision: 'pending' as GrowthSkillDecision };
    const updatedRecord: GrowthSkillDecisionRecord = { ...existing, ...patch, findingId, decidedAt: new Date().toISOString() };
    const decisions = analysis.decisions.some(item => item.findingId === findingId)
      ? analysis.decisions.map(item => (item.findingId === findingId ? updatedRecord : item))
      : [...analysis.decisions, updatedRecord];

    try {
      const saved = await this.repository.updateDecisions(analysis.id, decisions);
      if (saved) {
        this.analyses = this.analyses.map(item => (item.id === saved.id ? saved : item));
        this.dispatchSummaries();
        this.dispatchToast(text('toastSaved'));
      }
    } catch {
      this.error = text('errorSave');
    }
    this.render();
  }

  private async analyze(request: AnalyzeRequest): Promise<void> {
    if (this.pendingRecords.has(request.recordId)) return;
    const existing = this.analyses.find(item => item.recordId === request.recordId);
    if (existing && existing.decisions.some(item => item.decision !== 'pending')) {
      if (!window.confirm(text('confirmReplace'))) return;
    }

    this.error = null;
    this.editing = null;
    this.pendingRecords.add(request.recordId);
    this.analyzingRecord = request.recordId;
    // Reveal the evidence layer so the running state is visible where the user clicked.
    this.refs.body.open = true;
    this.dispatchState(request.recordId, true);
    this.render();

    try {
      const response = await requestAnalysis(request.content, request.category);
      const analysis = buildAnalysis(response.analysis, request);
      await this.repository.save(analysis);
      await this.reload();
      this.dispatchToast(text('toastAnalyzed'));
    } catch (error) {
      this.error = this.describeError(error);
      this.dispatchToast(this.error);
    } finally {
      this.pendingRecords.delete(request.recordId);
      this.analyzingRecord = null;
      this.dispatchState(request.recordId, false);
      this.render();
    }
  }

  private async reload(): Promise<void> {
    const result = await this.repository.load();
    this.analyses = result.analyses;
    this.storageStatus = result.status;
    this.render();
    this.dispatchSummaries();
  }

  private async exportAnalyses(): Promise<void> {
    try {
      const json = await this.repository.exportBackup();
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `pegs-growth-analyses-${stamp}.json`;
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      this.dispatchToast(fill(text('toastExported'), { count: this.analyses.length }));
    } catch {
      this.dispatchToast(text('toastExportFailed'));
    }
  }

  private locateRecord(recordId: string): void {
    const node = document.querySelector<HTMLElement>(`.growth-record[data-id="${recordId}"]`);
    if (!node) {
      this.dispatchToast(text('recordDeleted'));
      return;
    }
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.add('growth-record-focus');
    window.setTimeout(() => node.classList.remove('growth-record-focus'), 1600);
  }

  private describeError(error: unknown): string {
    if (error instanceof AnalyzeError) {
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
          return fill(text('errorRequest'), { detail: error.detail || error.code });
      }
    }
    return error instanceof Error ? error.message : text('errorRequest').replace('{detail}', 'unknown');
  }

  private dispatchSummaries(): void {
    const summaries: GrowthAnalysisSummary[] = this.analyses.map(summarizeAnalysis);
    document.dispatchEvent(new CustomEvent<GrowthAnalysisSummary[]>('pegs:growth-analyses', { detail: summaries }));
  }

  private dispatchState(recordId: string, running: boolean): void {
    document.dispatchEvent(new CustomEvent('pegs:growth-analysis-state', { detail: { recordId, running } }));
  }

  private dispatchToast(message: string): void {
    document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: message }));
  }
}

let mounted = false;

export function initGrowthAnalysis(): void {
  if (mounted) return;
  const root = document.querySelector<HTMLElement>('#growth');
  if (!root) return;
  mounted = true;
  new GrowthAiView(root);
}
