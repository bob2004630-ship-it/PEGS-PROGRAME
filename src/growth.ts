/**
 * PEGS · Growth Records — UI module (V0.6.2)
 *
 * One entry point for every kind of learning material: a short learning note, a
 * pasted AI capability report, a technical note, or an imported Markdown/TXT file.
 * The composer keeps the raw text verbatim (nothing is truncated), detects a
 * source type that the owner can correct, and hands the same record to the
 * existing analysis, knowledge and ability pipelines after saving.
 *
 * Historical capability reports (`pegs.skill.reports.v1`) are not migrated or
 * deleted: they are adapted into this timeline through `legacyItems()`, so their
 * ids, raw text, skill events and knowledge links all stay valid.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  detectGrowthSource,
  GROWTH_CATEGORIES,
  GROWTH_CONTENT_MAX_LENGTH,
  GROWTH_SCHEMA_VERSION,
  GROWTH_SOURCES,
  GROWTH_STORAGE_KEY,
  GrowthStorageError,
  LocalGrowthRepository,
  validateGrowthContent,
  type GrowthCategory,
  type GrowthLoadResult,
  type GrowthRecord,
  type GrowthRecordSource
} from './growth-store.js';
import type { GrowthAnalysisSummary } from './growth-analysis-store.js';
import { LocalKnowledgeRepository } from './knowledge-store.js';
import { LocalSkillTreeRepository, type SkillReport } from './skill-tree-store.js';
import { rememberDeletedRecord } from './pegs-sync.js';

const copyEn = {
  entry: 'GROWTH LOG',
  eyebrow: 'GROWTH RECORD / UNIFIED INTAKE',
  title: 'Log what you learn',
  intro:
    'Write a learning note, paste an AI capability report or import a Markdown/TXT file here. PEGS detects what kind of material it is, keeps the full text, and the same record can feed analysis, knowledge and abilities.',
  composerLabel: 'NEW ENTRY',
  titleLabel: 'TITLE (OPTIONAL)',
  titlePlaceholder: 'e.g. SPI timing practice, DeepSeek capability review',
  contentLabel: 'Record content',
  placeholder:
    'What did you study, build, debug or decide? Paste an AI capability report or technical notes here too — long text is kept in full.',
  dateLabel: 'DATE',
  sourceLabel: 'SOURCE TYPE',
  sourceLearning: 'Learning record',
  sourceAiReport: 'AI capability report',
  sourceOther: 'Other record',
  sourceHint: 'Detected from the content; change it if needed.',
  typeLabel: 'RECORD TYPE',
  importFile: 'IMPORT .MD / .TXT',
  importHint: 'The file text is placed in the box above, never cut.',
  importTooLarge: 'That file is larger than 2 MB. Split it before importing.',
  importWrongType: 'Only Markdown or plain text files can be imported.',
  importFailed: 'The file could not be read.',
  modeLabel: 'AFTER SAVE',
  modeFollow: 'Follow my auto-analyse setting',
  modeSave: 'Save only',
  modeAnalyze: 'Save and analyse',
  save: 'SAVE ENTRY',
  hint: 'Saved to the local PEGS data folder · up to 20,000 characters · long reports are analysed in parts, never cut.',
  statusEyebrow: 'STORAGE / LOCAL FILES',
  statusStorage: 'ADAPTER',
  statusKey: 'LOCATION',
  statusSchema: 'SCHEMA',
  statusEntries: 'ENTRIES',
  statusSaved: 'LAST SAVE',
  export: 'EXPORT JSON BACKUP',
  note: 'Records use id / title / content / source / category / createdAt. The browser keeps a cache, while the server writes an atomic JSON file under PEGS/data.',
  timelineTitle: 'Timeline',
  count: '{count} ENTRIES',
  filterAll: 'ALL',
  filterLearning: 'LEARNING RECORDS',
  filterAi: 'AI REPORTS',
  filterOther: 'OTHER',
  emptyTitle: 'No records yet',
  emptyBody: 'Save your first entry above — it will still be here after a refresh.',
  emptyFilter: 'No entries in this filter.',
  expand: 'READ FULL TEXT',
  collapse: 'COLLAPSE',
  delete: 'DELETE',
  skills: 'SKILLS',
  knowledge: 'KNOWLEDGE',
  analyze: 'ANALYSE & EXTRACT',
  analyzing: 'ANALYSING…',
  aiChip: 'AI {confirmed}/{total}',
  aiChipTitle: '{model} · {pending} findings still pending review',
  knowledgeChip: '{count} knowledge',
  abilityChip: '{created} new · {updated} updated',
  reportPending: 'ABILITIES RUNNING',
  reportFailed: 'ABILITY ANALYSIS FAILED',
  reportNoSkills: 'KNOWLEDGE ONLY',
  legacyBadge: 'HISTORICAL REPORT',
  legacyNote: 'Kept from the old report entry. The raw text, report id and its ability history are unchanged.',
  confirmText: 'Delete this entry?',
  confirmYes: 'DELETE',
  confirmCancel: 'CANCEL',
  errorEmpty: 'Write at least 1 character before saving.',
  errorTooLong: 'Keep the entry under 20,000 characters.',
  errorQuota: 'Browser storage is full. Export a backup, then delete older entries.',
  errorUnavailable: 'This browser blocks local storage, so the entry cannot be saved.',
  errorInvalid: 'The entry could not be validated. Check the content and type.',
  toastSaved: 'Growth record saved.',
  toastSavedAnalyzing: 'Growth record saved — analysis started.',
  toastDeleted: 'Growth record deleted.',
  toastSaveFailed: 'The growth record was not saved.',
  toastDeleteFailed: 'The growth record was not deleted.',
  toastExported: 'Backup exported · {count} records',
  toastExportFailed: 'The backup file could not be created.',
  warnCorrupt: 'Stored data was unreadable and has been ignored. The raw payload is kept under pegs.growth.records.v1.corrupt.',
  warnPartial: '{count} unreadable entries were skipped.',
  warnUnavailable: 'Local storage is unavailable in this browser — entries will not survive a reload.'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  entry: '成长记录',
  eyebrow: '成长记录 / 统一入口',
  title: '记录每一次成长',
  intro:
    '学习总结、AI 能力报告、技术笔记、Markdown 或 TXT 都写在这里。PEGS 自动识别来源类型，完整保留原文；同一条记录可以同时进入分析、知识和能力体系。',
  composerLabel: '新建记录',
  titleLabel: '记录标题（可选）',
  titlePlaceholder: '例如：SPI 时序练习、DeepSeek 能力评估',
  contentLabel: '记录内容',
  placeholder: '今天学了什么、做了什么、修了什么 Bug？也可以直接粘贴 AI 能力报告或技术笔记，长文会完整保留。',
  dateLabel: '日期',
  sourceLabel: '来源类型',
  sourceLearning: '普通学习记录',
  sourceAiReport: 'AI 能力报告',
  sourceOther: '其他记录',
  sourceHint: '根据内容自动识别，可手动修正。',
  typeLabel: '记录类型',
  importFile: '导入 .MD / .TXT',
  importHint: '文件内容会放入上方输入框，不会被截断。',
  importTooLarge: '文件超过 2 MB，请拆分后再导入。',
  importWrongType: '只支持 Markdown 或纯文本文件。',
  importFailed: '文件读取失败。',
  modeLabel: '保存后',
  modeFollow: '跟随自动分析设置',
  modeSave: '只保存',
  modeAnalyze: '保存并分析',
  save: '保存记录',
  hint: '保存在本机 PEGS 数据目录 · 最多 20000 字 · 长报告分段分析，不会截断原文。',
  statusEyebrow: '存储 / 本地文件',
  statusStorage: '适配器',
  statusKey: '位置',
  statusSchema: '数据版本',
  statusEntries: '记录条数',
  statusSaved: '最近保存',
  export: '导出 JSON 备份',
  note: '记录字段为 id / title / content / source / category / createdAt。浏览器保留缓存，服务端在 PEGS/data 下写入原子更新的 JSON 文件。',
  timelineTitle: '成长时间线',
  count: '{count} 条记录',
  filterAll: '全部',
  filterLearning: '普通学习记录',
  filterAi: 'AI 能力报告',
  filterOther: '其他记录',
  emptyTitle: '还没有任何记录',
  emptyBody: '在上方保存第一条记录，刷新页面后它依然会在这里。',
  emptyFilter: '这个筛选下还没有记录。',
  expand: '展开全文',
  collapse: '收起',
  delete: '删除',
  skills: '提取技能',
  knowledge: '提取知识',
  analyze: '分析与提取',
  analyzing: '分析中…',
  aiChip: 'AI {confirmed}/{total}',
  aiChipTitle: '{model} · 还有 {pending} 条待确认',
  knowledgeChip: '{count} 条知识',
  abilityChip: '新增 {created} · 更新 {updated}',
  reportPending: '能力分析中',
  reportFailed: '能力分析失败',
  reportNoSkills: '仅知识',
  legacyBadge: '历史能力报告',
  legacyNote: '来自旧的能力报告入口，报告 ID、原文和能力历史均保持不变。',
  confirmText: '确认删除这条记录？',
  confirmYes: '删除',
  confirmCancel: '取消',
  errorEmpty: '请至少输入 1 个字符后再保存。',
  errorTooLong: '记录内容不能超过 20000 个字符。',
  errorQuota: '浏览器本地存储已满，请先导出备份，再删除旧记录。',
  errorUnavailable: '当前浏览器禁止本地存储，记录无法保存。',
  errorInvalid: '记录校验未通过，请检查内容与类型。',
  toastSaved: '成长记录已保存。',
  toastSavedAnalyzing: '成长记录已保存，已开始分析。',
  toastDeleted: '成长记录已删除。',
  toastSaveFailed: '成长记录保存失败。',
  toastDeleteFailed: '成长记录删除失败。',
  toastExported: '已导出备份 · {count} 条记录',
  toastExportFailed: '备份文件创建失败。',
  warnCorrupt: '本地记录数据格式异常，已忽略。原始数据保留在 pegs.growth.records.v1.corrupt。',
  warnPartial: '已跳过 {count} 条无法识别的记录。',
  warnUnavailable: '当前浏览器不可用本地存储，记录在刷新后会丢失。'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };

const categoryLabels: Record<Locale, Record<GrowthCategory, string>> = {
  en: { learning: 'LEARNING', work: 'WORK', project: 'PROJECT', other: 'OTHER' },
  zh: { learning: '学习', work: '工作', project: '项目实践', other: '其他' }
};

const sourceLabels: Record<Locale, Record<GrowthRecordSource, string>> = {
  en: { learning: 'LEARNING RECORD', 'ai-report': 'AI REPORT', other: 'OTHER RECORD' },
  zh: { learning: '普通学习记录', 'ai-report': 'AI 能力报告', other: '其他记录' }
};

const filterLabels: Record<Locale, Record<'all' | GrowthRecordSource, string>> = {
  en: { all: 'ALL', learning: 'LEARNING RECORDS', 'ai-report': 'AI REPORTS', other: 'OTHER' },
  zh: { all: '全部', learning: '普通学习记录', 'ai-report': 'AI 能力报告', other: '其他记录' }
};

const closedReportStatus: Partial<Record<SkillReport['status'], CopyKey>> = {
  pending: 'reportPending',
  failed: 'reportFailed'
};

type Filter = 'all' | GrowthRecordSource;
type SaveMode = 'follow' | 'save' | 'analyze';

const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};
const pad = (value: number): string => String(value).padStart(2, '0');

function formatClock(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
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

/** First meaningful line; used when a record has no explicit title. */
function fallbackTitle(content: string): string {
  const line = content
    .split(/\r?\n/)
    .map(part => part.replace(/^#{1,6}\s*/, '').trim())
    .find(Boolean);
  if (!line) return '—';
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

function reportSource(report: SkillReport): GrowthRecordSource {
  if (report.kind === 'ai-report') return 'ai-report';
  if (report.kind === 'growth-record') return 'learning';
  return 'other';
}

interface GrowthRefs {
  form: HTMLFormElement;
  title: HTMLInputElement;
  textarea: HTMLTextAreaElement;
  date: HTMLInputElement;
  source: HTMLSelectElement;
  sourceHint: HTMLElement;
  counter: HTMLElement;
  error: HTMLElement;
  save: HTMLButtonElement;
  mode: HTMLSelectElement;
  file: HTMLInputElement;
  fileName: HTMLElement;
  typeInputs: Map<GrowthCategory, HTMLInputElement>;
  timeline: HTMLOListElement;
  filters: HTMLElement;
  empty: HTMLElement;
  count: HTMLElement;
  statusCount: HTMLElement;
  statusSaved: HTMLElement;
  exportButton: HTMLButtonElement;
  warning: HTMLElement;
  entryLink: HTMLAnchorElement | null;
}

interface TimelineRecord {
  kind: 'record';
  id: string;
  at: string;
  record: GrowthRecord;
  source: GrowthRecordSource;
}

interface TimelineReport {
  kind: 'report';
  id: string;
  at: string;
  report: SkillReport;
  source: GrowthRecordSource;
}

type TimelineItem = TimelineRecord | TimelineReport;

class GrowthView {
  private readonly root: HTMLElement;
  private readonly repository: LocalGrowthRepository;
  private readonly knowledgeRepository = new LocalKnowledgeRepository();
  private readonly skillRepository = new LocalSkillTreeRepository();
  private readonly refs: GrowthRefs;
  private records: GrowthRecord[] = [];
  private reports: SkillReport[] = [];
  private knowledgeCounts = new Map<string, number>();
  private loadResult: GrowthLoadResult = { records: [], status: 'empty', dropped: 0 };
  private pendingDeleteId: string | null = null;
  private analysisSummaries = new Map<string, GrowthAnalysisSummary>();
  private analyzingIds = new Set<string>();
  private expanded = new Set<string>();
  private selectedCategory: GrowthCategory = 'learning';
  private sourceTouched = false;
  private filter: Filter = 'all';
  private savedAt: string | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    this.repository = new LocalGrowthRepository();
    this.refs = this.build();
    this.bind();
    this.applyCopy();
    void this.refresh();
    if (location.hash === '#growth') requestAnimationFrame(() => root.scrollIntoView({ block: 'start' }));
  }

  private build(): GrowthRefs {
    const root = this.root;
    root.classList.add('growth');

    const head = element('div', 'section-heading growth-head');
    const headCopy = element('div');
    const eyebrow = element('p', 'eyebrow');
    eyebrow.dataset.growth = 'eyebrow';
    const title = element('h2');
    title.id = 'growthTitle';
    title.dataset.growth = 'title';
    headCopy.append(eyebrow, title);
    const intro = element('p', 'growth-intro');
    intro.dataset.growth = 'intro';
    head.append(headCopy, intro);

    const board = element('div', 'growth-board');

    const form = element('form', 'growth-composer');
    form.id = 'growthForm';
    form.noValidate = true;
    const formHead = element('div', 'growth-composer-head');
    const composerLabel = element('span');
    composerLabel.dataset.growth = 'composerLabel';
    const counter = element('span', 'growth-counter', `0 / ${GROWTH_CONTENT_MAX_LENGTH}`);
    counter.id = 'growthCounter';
    formHead.append(composerLabel, counter);

    const titleField = element('label', 'growth-title-field');
    const titleLabel = element('span', 'sr-only');
    titleLabel.dataset.growth = 'titleLabel';
    const titleInput = element('input', 'growth-title');
    titleInput.id = 'growthTitleInput';
    titleInput.type = 'text';
    titleInput.autocomplete = 'off';
    titleInput.maxLength = 120;
    titleField.append(titleLabel, titleInput);

    const field = element('label', 'growth-field');
    const fieldLabel = element('span', 'sr-only');
    fieldLabel.dataset.growth = 'contentLabel';
    const textarea = element('textarea', 'growth-content');
    textarea.id = 'growthContent';
    textarea.rows = 7;
    // No maxLength: the browser would silently cut a pasted 30k report. Saving
    // validates the real limit and shows an explicit error instead.
    textarea.spellcheck = false;
    field.append(fieldLabel, textarea);

    const meta = element('div', 'growth-meta');
    const dateField = element('label', 'growth-meta-field');
    const dateLabel = element('span');
    dateLabel.dataset.growth = 'dateLabel';
    const date = element('input', 'growth-date');
    date.type = 'date';
    date.value = today();
    dateField.append(dateLabel, date);

    const sourceField = element('label', 'growth-meta-field');
    const sourceLabel = element('span');
    sourceLabel.dataset.growth = 'sourceLabel';
    const source = element('select', 'growth-select');
    for (const value of GROWTH_SOURCES) {
      const option = element('option', undefined, sourceLabels[getLocale()][value]);
      option.value = value;
      source.append(option);
    }
    sourceField.append(sourceLabel, source);
    const sourceHint = element('small', 'growth-source-hint');
    sourceHint.dataset.growth = 'sourceHint';
    meta.append(dateField, sourceField, sourceHint);

    const types = element('fieldset', 'growth-types');
    const legend = element('legend');
    legend.dataset.growth = 'typeLabel';
    types.append(legend);
    const typeInputs = new Map<GrowthCategory, HTMLInputElement>();
    for (const category of GROWTH_CATEGORIES) {
      const option = element('label', 'growth-type');
      option.dataset.category = category;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'growth-category';
      input.value = category;
      input.checked = category === this.selectedCategory;
      const label = element('span', 'growth-type-label');
      option.append(input, label);
      types.append(option);
      typeInputs.set(category, input);
    }

    const tools = element('div', 'growth-tools');
    const file = element('input');
    file.type = 'file';
    file.accept = '.md,.markdown,.txt,text/plain';
    file.hidden = true;
    file.id = 'growthFile';
    const fileLabel = element('label', 'growth-file', text('importFile'));
    fileLabel.htmlFor = 'growthFile';
    fileLabel.dataset.growth = 'importFile';
    const fileName = element('span', 'growth-file-name');
    tools.append(file, fileLabel, fileName);

    const modeField = element('label', 'growth-mode');
    const modeLabel = element('span');
    modeLabel.dataset.growth = 'modeLabel';
    const mode = element('select', 'growth-select');
    for (const [value, key] of [
      ['follow', 'modeFollow'],
      ['save', 'modeSave'],
      ['analyze', 'modeAnalyze']
    ] as Array<[SaveMode, CopyKey]>) {
      const option = element('option', undefined, text(key));
      option.value = value;
      mode.append(option);
    }
    mode.value = 'follow';
    modeField.append(modeLabel, mode);

    const foot = element('div', 'growth-composer-foot');
    const error = element('p', 'growth-error');
    error.id = 'growthError';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const save = element('button', 'growth-save');
    save.type = 'submit';
    const saveLabel = element('span');
    saveLabel.dataset.growth = 'save';
    const saveMark = element('span', 'growth-save-mark', '→');
    saveMark.setAttribute('aria-hidden', 'true');
    save.append(saveLabel, saveMark);
    foot.append(error, save);

    const hint = element('p', 'growth-hint');
    hint.dataset.growth = 'hint';
    form.append(formHead, titleField, field, meta, types, tools, modeField, foot, hint);
    sourceHint.textContent = text('sourceHint');

    const status = element('aside', 'growth-status');
    const statusEyebrow = element('p', 'eyebrow');
    statusEyebrow.dataset.growth = 'statusEyebrow';
    const list = element('dl', 'growth-status-list');
    const row = (key: CopyKey, value: string): { wrapper: HTMLElement; detail: HTMLElement } => {
      const wrapper = element('div');
      const term = element('dt');
      term.dataset.growth = key;
      const detail = element('dd', undefined, value);
      wrapper.append(term, detail);
      return { wrapper, detail };
    };
    const storageRow = row('statusStorage', 'LOCAL FILES');
    const keyRow = row('statusKey', 'PEGS / data');
    const schemaRow = row('statusSchema', `v${GROWTH_SCHEMA_VERSION}`);
    const entriesRow = row('statusEntries', '0');
    const savedRow = row('statusSaved', '—');
    const statusCount = entriesRow.detail;
    const statusSaved = savedRow.detail;
    list.append(
      storageRow.wrapper,
      keyRow.wrapper,
      schemaRow.wrapper,
      entriesRow.wrapper,
      savedRow.wrapper
    );
    const exportButton = element('button', 'growth-export');
    exportButton.type = 'button';
    const exportLabel = element('span');
    exportLabel.dataset.growth = 'export';
    const exportMark = element('span', 'growth-export-mark', '↓');
    exportMark.setAttribute('aria-hidden', 'true');
    exportButton.append(exportLabel, exportMark);
    const note = element('p', 'growth-note');
    note.dataset.growth = 'note';
    status.append(statusEyebrow, list, exportButton, note);
    board.append(form, status);

    const warning = element('p', 'growth-warning');
    warning.id = 'growthWarning';
    warning.setAttribute('role', 'status');
    warning.hidden = true;

    const block = element('div', 'growth-timeline-block');
    const timelineHead = element('div', 'growth-timeline-head');
    const timelineTitle = element('h3');
    timelineTitle.dataset.growth = 'timelineTitle';
    const count = element('span', 'growth-count');
    timelineHead.append(timelineTitle, count);

    const filters = element('div', 'growth-filters');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', text('filterAll'));

    const timeline = element('ol', 'growth-timeline');
    timeline.id = 'growthTimeline';
    timeline.tabIndex = -1;
    const empty = element('div', 'growth-empty');
    empty.id = 'growthEmpty';
    const emptyTitle = element('b');
    emptyTitle.dataset.growth = 'emptyTitle';
    const emptyBody = element('span');
    emptyBody.dataset.growth = 'emptyBody';
    empty.append(emptyTitle, emptyBody);
    block.append(timelineHead, filters, timeline, empty);

    root.replaceChildren(head, board, warning, block);

    return {
      form,
      title: titleInput,
      textarea,
      date,
      source,
      sourceHint,
      counter,
      error,
      save,
      mode,
      file,
      fileName,
      typeInputs,
      timeline,
      filters,
      empty,
      count,
      statusCount,
      statusSaved,
      exportButton,
      warning,
      entryLink: document.querySelector<HTMLAnchorElement>('#growthEntry')
    };
  }

  private bind(): void {
    this.refs.form.addEventListener('submit', event => {
      event.preventDefault();
      void this.handleSubmit();
    });
    this.refs.textarea.addEventListener('input', () => {
      this.updateCounter();
      if (!this.sourceTouched) this.refs.source.value = detectGrowthSource(this.refs.textarea.value);
      if (!this.refs.error.hidden) this.showError(null);
    });
    this.refs.source.addEventListener('change', () => {
      this.sourceTouched = true;
    });
    this.refs.file.addEventListener('change', () => void this.importFile());
    this.refs.typeInputs.forEach((input, category) => {
      input.addEventListener('change', () => {
        if (input.checked) this.selectedCategory = category;
      });
    });
    this.refs.filters.addEventListener('click', event => this.handleFilterClick(event));
    this.refs.timeline.addEventListener('click', event => void this.handleTimelineClick(event));
    this.refs.exportButton.addEventListener('click', () => void this.handleExport());
    this.refs.entryLink?.addEventListener('click', () => this.refs.entryLink?.setAttribute('aria-current', 'true'));

    document.addEventListener('pegs:growth-analyses', event => {
      const summaries = (event as CustomEvent<GrowthAnalysisSummary[]>).detail ?? [];
      this.analysisSummaries = new Map(summaries.map(item => [item.recordId, item]));
      this.renderTimeline();
    });
    document.addEventListener('pegs:growth-analysis-state', event => {
      const detail = (event as CustomEvent<{ recordId: string; running: boolean }>).detail;
      if (!detail || !detail.recordId) return;
      if (detail.running) this.analyzingIds.add(detail.recordId);
      else this.analyzingIds.delete(detail.recordId);
      this.renderTimeline();
    });
    document.addEventListener('pegs:skilltree-changed', () => void this.refreshReports());
    document.addEventListener('pegs:knowledge-changed', () => void this.refreshKnowledge());
    window.addEventListener('hashchange', () => this.syncEntryState());
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === GROWTH_STORAGE_KEY) void this.refresh();
    });
    document.addEventListener('devtree:localechange', () => this.applyCopy());
    this.syncEntryState();
  }

  private syncEntryState(): void {
    this.refs.entryLink?.setAttribute('aria-current', location.hash === '#growth' ? 'true' : 'false');
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.root.querySelectorAll<HTMLElement>('[data-growth]').forEach(node => {
      const key = node.dataset.growth as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    this.refs.title.placeholder = dictionary.titlePlaceholder;
    this.refs.title.setAttribute('aria-label', dictionary.titleLabel);
    this.refs.textarea.placeholder = dictionary.placeholder;
    this.refs.textarea.setAttribute('aria-label', dictionary.contentLabel);
    this.refs.date.setAttribute('aria-label', dictionary.dateLabel);
    this.refs.source.setAttribute('aria-label', dictionary.sourceLabel);
    this.refs.mode.setAttribute('aria-label', dictionary.modeLabel);
    this.refs.sourceHint.textContent = dictionary.sourceHint;
    this.refs.filters.setAttribute('aria-label', dictionary.filterAll);
    this.refs.typeInputs.forEach((input, category) => {
      const label = input.parentElement?.querySelector<HTMLElement>('.growth-type-label');
      if (label) label.textContent = categoryLabels[getLocale()][category];
    });
    for (const option of Array.from(this.refs.source.options)) {
      option.textContent = sourceLabels[getLocale()][option.value as GrowthRecordSource];
    }
    for (const option of Array.from(this.refs.mode.options)) {
      const key = option.value === 'save' ? 'modeSave' : option.value === 'analyze' ? 'modeAnalyze' : 'modeFollow';
      option.textContent = dictionary[key];
    }
    if (this.refs.entryLink) {
      const entryLabel = this.refs.entryLink.querySelector<HTMLElement>('[data-growth="entry"]');
      if (entryLabel) entryLabel.textContent = dictionary.entry;
      this.refs.entryLink.setAttribute('aria-label', dictionary.entry);
    }
    this.updateCounter();
    this.renderFilters();
    this.renderTimeline();
    this.renderStorageState();
  }

  private async refresh(): Promise<void> {
    const result = await this.repository.load();
    this.loadResult = result;
    this.records = result.records;
    await Promise.all([this.refreshReports(), this.refreshKnowledge()]);
    this.renderTimeline();
    this.renderStorageState();
    document.dispatchEvent(new CustomEvent('pegs:growth-changed'));
  }

  private async refreshReports(): Promise<void> {
    this.reports = await this.skillRepository.loadReports();
    this.renderTimeline();
  }

  private async refreshKnowledge(): Promise<void> {
    const { state } = this.knowledgeRepository.load();
    const counts = new Map<string, number>();
    for (const entity of state.entities) {
      for (const id of entity.sourceRecordIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    this.knowledgeCounts = counts;
    this.renderTimeline();
  }

  private renderStorageState(): void {
    this.refs.statusCount.textContent = String(this.records.length);
    this.refs.statusSaved.textContent = this.savedAt ? formatClock(this.savedAt) : '—';

    const messages: string[] = [];
    if (this.loadResult.status === 'unavailable') messages.push(text('warnUnavailable'));
    if (this.loadResult.status === 'corrupt') messages.push(text('warnCorrupt'));
    if (this.loadResult.dropped > 0) messages.push(fill(text('warnPartial'), { count: this.loadResult.dropped }));
    this.refs.warning.hidden = messages.length === 0;
    this.refs.warning.textContent = messages.join(' ');
  }

  private renderFilters(): void {
    const counts: Record<Filter, number> = { all: 0, learning: 0, 'ai-report': 0, other: 0 };
    for (const item of this.mergedItems()) {
      counts.all += 1;
      counts[item.source] += 1;
    }
    this.refs.filters.replaceChildren(
      ...(['all', 'learning', 'ai-report', 'other'] as Filter[]).map(value => {
        const button = element('button', 'growth-filter', `${filterLabels[getLocale()][value]} · ${counts[value]}`);
        button.type = 'button';
        button.dataset.filter = value;
        button.setAttribute('aria-pressed', String(this.filter === value));
        return button;
      })
    );
  }

  /** Old reports stay visible here, adapted — never copied or re-created. */
  private legacyItems(): TimelineReport[] {
    const linked = new Set(this.records.map(record => record.id));
    return this.reports
      .filter(report => !report.sourceRef || !linked.has(report.sourceRef))
      .map(report => ({
        kind: 'report' as const,
        id: `report:${report.id}`,
        at: report.createdAt,
        report,
        source: reportSource(report)
      }));
  }

  private mergedItems(): TimelineItem[] {
    const records: TimelineRecord[] = this.records.map(record => ({
      kind: 'record' as const,
      id: `record:${record.id}`,
      at: record.createdAt,
      record,
      source: record.source ?? detectGrowthSource(record.content)
    }));
    return [...records, ...this.legacyItems()].sort((left, right) => {
      const delta = Date.parse(right.at) - Date.parse(left.at);
      return delta !== 0 ? delta : right.id.localeCompare(left.id);
    });
  }

  private renderTimeline(): void {
    const items = this.mergedItems();
    const visible = this.filter === 'all' ? items : items.filter(item => item.source === this.filter);
    this.refs.timeline.replaceChildren(
      ...visible.map(item => (item.kind === 'record' ? this.recordNode(item) : this.reportNode(item)))
    );
    this.refs.timeline.hidden = visible.length === 0;
    this.refs.empty.hidden = visible.length > 0;
    const emptyTitle = this.refs.empty.querySelector<HTMLElement>('[data-growth="emptyTitle"]');
    if (emptyTitle) emptyTitle.textContent = items.length === 0 ? text('emptyTitle') : text('emptyFilter');
    this.refs.count.textContent = fill(text('count'), { count: items.length });
    this.renderFilters();
  }

  private timeNode(iso: string): HTMLElement {
    const created = new Date(iso);
    const time = element('time', 'growth-record-time');
    time.dateTime = iso;
    time.title = new Intl.DateTimeFormat(getLocale() === 'zh' ? 'zh-CN' : 'en-GB', {
      dateStyle: 'full',
      timeStyle: 'short'
    }).format(created);
    time.append(
      element('b', undefined, `${pad(created.getMonth() + 1)}.${pad(created.getDate())}`),
      element('span', 'growth-record-clock', formatClock(iso)),
      element('small', undefined, String(created.getFullYear()))
    );
    return time;
  }

  private tag(label: string, key: string, value: string): HTMLElement {
    const tag = element('span', 'growth-tag', label);
    tag.dataset[key] = value;
    return tag;
  }

  private contentBlock(id: string, content: string): HTMLElement {
    const isLong = content.length > 420;
    const open = this.expanded.has(id);
    const body = element('div', 'growth-content-block');
    const paragraph = element(
      'p',
      'growth-record-text',
      isLong && !open ? `${content.slice(0, 380).trimEnd()}…` : content
    );
    if (isLong) paragraph.dataset.collapsed = String(!open);
    body.append(paragraph);
    if (isLong) {
      const toggle = element('button', 'growth-expand', open ? text('collapse') : text('expand'));
      toggle.type = 'button';
      toggle.dataset.action = 'expand';
      toggle.setAttribute('aria-expanded', String(open));
      body.append(toggle);
    }
    return body;
  }

  private recordNode(item: TimelineRecord): HTMLLIElement {
    const { record } = item;
    const node = element('li', 'growth-record');
    node.dataset.id = record.id;
    node.dataset.source = item.source;

    const meta = element('div', 'growth-record-meta');
    const metaLeft = element('div', 'growth-record-meta-left');
    metaLeft.append(
      this.tag(sourceLabels[getLocale()][item.source], 'source', item.source),
      this.tag(categoryLabels[getLocale()][record.category], 'category', record.category)
    );

    const summary = this.analysisSummaries.get(record.id);
    if (summary) {
      const chip = element('span', 'growth-ai-chip', fill(text('aiChip'), { confirmed: summary.confirmed, total: summary.findings }));
      chip.title = fill(text('aiChipTitle'), { model: summary.model, pending: summary.pending });
      metaLeft.append(chip);
    }

    const knowledgeCount = this.knowledgeCounts.get(record.id) ?? 0;
    if (knowledgeCount > 0) {
      metaLeft.append(element('span', 'growth-chip', fill(text('knowledgeChip'), { count: knowledgeCount })));
    }

    const report = this.reports
      .filter(item => item.sourceRef === record.id)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
    if (report) {
      const statusKey = closedReportStatus[report.status];
      if (statusKey) {
        const status = element('span', 'growth-chip', text(statusKey));
        status.dataset.state = report.status;
        metaLeft.append(status);
      } else if (report.createdNodes !== undefined || report.updatedNodes !== undefined) {
        const delta = fill(text('abilityChip'), { created: report.createdNodes ?? 0, updated: report.updatedNodes ?? 0 });
        metaLeft.append(element('span', 'growth-chip growth-chip-ability', delta));
      }
      if (report.status === 'analyzed' && report.skillCount === 0) {
        metaLeft.append(element('span', 'growth-chip', text('reportNoSkills')));
      }
    }

    const actions = element('div', 'growth-record-actions');
    if (this.pendingDeleteId === record.id) {
      const question = element('span', 'growth-confirm-text', text('confirmText'));
      const confirm = element('button', 'growth-confirm-yes', text('confirmYes'));
      confirm.type = 'button';
      confirm.dataset.action = 'confirm';
      const cancel = element('button', 'growth-confirm-cancel', text('confirmCancel'));
      cancel.type = 'button';
      cancel.dataset.action = 'cancel';
      actions.append(question, confirm, cancel);
    } else {
      const running = this.analyzingIds.has(record.id);
      const analyze = element('button', 'growth-analyze', running ? text('analyzing') : text('analyze'));
      analyze.type = 'button';
      analyze.dataset.action = 'analyze';
      analyze.disabled = running;
      analyze.setAttribute('aria-busy', String(running));
      const skills = element('button', 'growth-skills', text('skills'));
      skills.type = 'button';
      skills.dataset.action = 'skills';
      const knowledge = element('button', 'growth-knowledge', text('knowledge'));
      knowledge.type = 'button';
      knowledge.dataset.action = 'knowledge';
      const remove = element('button', 'growth-delete', text('delete'));
      remove.type = 'button';
      remove.dataset.action = 'delete';
      actions.append(knowledge, skills, analyze, remove);
    }

    meta.append(metaLeft, actions);

    const body = element('div', 'growth-record-body');
    const heading = element('h4', 'growth-record-title', record.title || fallbackTitle(record.content));
    // The expanded-state key must match `data-id` (the raw record id).
    body.append(meta, heading, this.contentBlock(record.id, record.content));
    node.append(this.timeNode(record.createdAt), body);
    return node;
  }

  private reportNode(item: TimelineReport): HTMLLIElement {
    const { report, id } = item;
    const node = element('li', 'growth-record growth-record-legacy');
    node.dataset.id = `report:${report.id}`;
    node.dataset.source = item.source;

    const meta = element('div', 'growth-record-meta');
    const metaLeft = element('div', 'growth-record-meta-left');
    metaLeft.append(
      this.tag(sourceLabels[getLocale()][item.source], 'source', item.source),
      element('span', 'growth-tag growth-tag-legacy', text('legacyBadge'))
    );
    const statusKey = closedReportStatus[report.status];
    if (statusKey) {
      const status = element('span', 'growth-chip', text(statusKey));
      status.dataset.state = report.status;
      metaLeft.append(status);
    } else if (report.createdNodes !== undefined || report.updatedNodes !== undefined) {
      metaLeft.append(
        element(
          'span',
          'growth-chip growth-chip-ability',
          fill(text('abilityChip'), { created: report.createdNodes ?? 0, updated: report.updatedNodes ?? 0 })
        )
      );
    }

    const body = element('div', 'growth-record-body');
    const heading = element('h4', 'growth-record-title', report.title);
    const note = element('p', 'growth-legacy-note', text('legacyNote'));
    body.append(meta, heading, this.contentBlock(id, report.content), note);
    node.append(this.timeNode(report.createdAt), body);
    return node;
  }

  private handleFilterClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>('[data-filter]');
    if (!button) return;
    this.filter = (button.dataset.filter as Filter) ?? 'all';
    this.renderTimeline();
  }

  private async handleTimelineClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    const holder = target.closest<HTMLElement>('.growth-record');
    const dataId = holder?.dataset.id;
    if (!action || !dataId) return;

    if (action === 'expand') {
      if (this.expanded.has(dataId)) this.expanded.delete(dataId);
      else this.expanded.add(dataId);
      this.renderTimeline();
      return;
    }

    const record = holder && !dataId.startsWith('report:') ? this.records.find(item => item.id === dataId) : undefined;
    if (!record) return;

    if (action === 'skills') {
      this.dispatchSkills(record);
      return;
    }
    if (action === 'knowledge') {
      this.dispatchKnowledge(record);
      return;
    }
    if (action === 'analyze') {
      this.dispatchAnalysis(record);
      this.dispatchKnowledge(record);
      this.dispatchSkills(record);
      return;
    }
    if (action === 'delete') {
      this.pendingDeleteId = record.id;
      this.renderTimeline();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${record.id}"] [data-action="confirm"]`)?.focus();
      return;
    }
    if (action === 'cancel') {
      this.pendingDeleteId = null;
      this.renderTimeline();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${record.id}"] [data-action="delete"]`)?.focus();
      return;
    }
    if (action !== 'confirm') return;

    try {
      await this.repository.remove(record.id);
      // Record the deletion before any reload can race the server mirror.
      rememberDeletedRecord(record.id);
      document.dispatchEvent(new CustomEvent<string>('pegs:record-deleted', { detail: record.id }));
      this.pendingDeleteId = null;
      this.savedAt = new Date().toISOString();
      await this.refresh();
      this.dispatchToast(text('toastDeleted'));
      this.refs.timeline.focus({ preventScroll: true });
    } catch (error) {
      this.pendingDeleteId = null;
      this.renderTimeline();
      this.showError(this.describeFailure(error, 'toastDeleteFailed'));
    }
  }

  private dispatchAnalysis(record: GrowthRecord): void {
    document.dispatchEvent(
      new CustomEvent('pegs:analyze-record', {
        detail: { recordId: record.id, content: record.content, category: record.category, createdAt: record.createdAt }
      })
    );
  }

  private dispatchKnowledge(record: GrowthRecord): void {
    document.dispatchEvent(
      new CustomEvent('pegs:extract-knowledge', {
        detail: { recordId: record.id, content: record.content, createdAt: record.createdAt, category: record.category }
      })
    );
  }

  private dispatchSkills(record: GrowthRecord): void {
    document.dispatchEvent(
      new CustomEvent('pegs:extract-skills', {
        detail: { recordId: record.id, content: record.content, createdAt: record.createdAt, category: record.category }
      })
    );
  }

  private async importFile(): Promise<void> {
    const file = this.refs.file.files?.[0];
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name)) {
      this.showError(text('importWrongType'));
      this.refs.file.value = '';
      return;
    }
    if (file.size > 2_000_000) {
      this.showError(text('importTooLarge'));
      this.refs.file.value = '';
      return;
    }
    try {
      const content = await file.text();
      this.refs.textarea.value = content;
      if (!this.refs.title.value.trim()) this.refs.title.value = file.name.replace(/\.[^.]+$/, '').slice(0, 120);
      this.sourceTouched = false;
      this.refs.source.value = detectGrowthSource(content, file.name);
      this.refs.fileName.textContent = file.name;
      this.updateCounter();
      if (content.length > GROWTH_CONTENT_MAX_LENGTH) this.showError(text('errorTooLong'));
      else this.showError(null);
      this.refs.textarea.focus();
    } catch {
      this.showError(text('importFailed'));
    } finally {
      this.refs.file.value = '';
    }
  }

  private async handleSubmit(): Promise<void> {
    const value = this.refs.textarea.value;
    const check = validateGrowthContent(value);
    if (!check.ok) {
      this.showError(check.reason === 'too-long' ? text('errorTooLong') : text('errorEmpty'));
      this.refs.textarea.focus();
      return;
    }

    const mode = (this.refs.mode.value as SaveMode) ?? 'follow';
    this.showError(null);
    this.refs.save.disabled = true;
    try {
      const record = await this.repository.create({
        content: value,
        category: this.selectedCategory,
        title: this.refs.title.value,
        source: this.refs.source.value as GrowthRecordSource,
        date: this.refs.date.value
      });
      this.refs.textarea.value = '';
      this.refs.title.value = '';
      this.refs.fileName.textContent = '';
      this.refs.date.value = today();
      this.sourceTouched = false;
      this.savedAt = new Date().toISOString();
      this.updateCounter();
      await this.refresh();
      // `auto: false` lets the knowledge module honour an explicit save-only or
      // save-and-analyse choice instead of also running its own auto pass.
      document.dispatchEvent(
        new CustomEvent('pegs:record-saved', { detail: { record, auto: mode === 'follow' } })
      );
      if (mode === 'analyze') {
        this.dispatchAnalysis(record);
        this.dispatchKnowledge(record);
        this.dispatchSkills(record);
        this.dispatchToast(text('toastSavedAnalyzing'));
      } else {
        this.dispatchToast(text('toastSaved'));
      }
      this.refs.textarea.focus();
    } catch (error) {
      // Content stays in the textarea: a failed save never loses typed text.
      this.showError(this.describeFailure(error, 'toastSaveFailed'));
    } finally {
      this.refs.save.disabled = false;
    }
  }

  private async handleExport(): Promise<void> {
    try {
      const json = await this.repository.exportBackup();
      const now = new Date();
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `pegs-growth-${stamp}.json`;
      link.rel = 'noopener';
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      this.dispatchToast(fill(text('toastExported'), { count: this.records.length }));
    } catch {
      this.showError(text('toastExportFailed'));
    }
  }

  private describeFailure(error: unknown, fallback: CopyKey): string {
    if (error instanceof GrowthStorageError) {
      if (error.reason === 'quota') return text('errorQuota');
      if (error.reason === 'unavailable') return text('errorUnavailable');
      if (error.reason === 'invalid') return text('errorInvalid');
    }
    return text(fallback);
  }

  private showError(message: string | null): void {
    this.refs.error.hidden = message === null;
    this.refs.error.textContent = message ?? '';
  }

  private updateCounter(): void {
    const length = this.refs.textarea.value.length;
    this.refs.counter.textContent = `${length} / ${GROWTH_CONTENT_MAX_LENGTH}`;
    this.refs.counter.dataset.state =
      length > GROWTH_CONTENT_MAX_LENGTH ? 'limit' : length > GROWTH_CONTENT_MAX_LENGTH * 0.9 ? 'near' : 'ok';
  }

  private dispatchToast(message: string): void {
    document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: message }));
  }
}

let mounted = false;

export function initGrowthRecords(): void {
  if (mounted) return;
  const root = document.querySelector<HTMLElement>('#growth');
  if (!root) return;
  mounted = true;
  new GrowthView(root);
}
