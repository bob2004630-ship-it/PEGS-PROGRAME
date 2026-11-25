/**
 * PEGS · Growth Records — Long-Term Archive, Search & Paged Timeline UI (V0.7.3)
 *
 * Keeps the unified intake composer while upgrading the timeline into a
 * scalable archive:
 *   - Server-backed (or offline-equivalent) pagination (20 / 50 per page; never renders all records)
 *   - Recent / Archived / All views with manual archive & restore
 *   - Experience date vs Creation date filtering (year, month, custom date range)
 *   - Multi-field keyword search across content, title, tags, and confirmed knowledge
 *   - Full-record detail modal linking back to Knowledge Graph, Skill Tree, and AI findings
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
import { LocalGrowthAnalysisRepository } from './growth-analysis-store.js';
import { LocalKnowledgeRepository } from './knowledge-store.js';
import { LocalSkillTreeRepository, type SkillReport } from './skill-tree-store.js';
import {
  flushPegsSync,
  isServerSyncEnabled,
  rememberDeletedRecord
} from './pegs-sync.js';
import {
  getGrowthRecordDetail,
  queryGrowthArchive,
  type GrowthArchiveItem,
  type GrowthArchivePageResult,
  type GrowthArchiveQuery,
  type GrowthArchiveScope,
  type GrowthDateField,
  type GrowthPageSize,
  type GrowthRecordDetail,
  type GrowthSourceFilter
} from '../shared/growth-archive.js';
import { createEmptyState, type PegsState } from '../shared/pegs-state.js';
import { navigateStudio } from './studio.js';

const copyEn = {
  entry: 'GROWTH LOG',
  eyebrow: 'GROWTH RECORD / UNIFIED INTAKE & ARCHIVE',
  title: 'Log what you learn',
  intro:
    'Log learning notes, AI reports, or import Markdown/TXT. Filter across years by occurred or created time, browse by page, and archive anytime.',
  composerLabel: 'NEW ENTRY',
  titleLabel: 'TITLE (OPTIONAL)',
  titlePlaceholder: 'e.g. SPI timing practice, DeepSeek capability review',
  tagsLabel: 'TAGS (OPTIONAL)',
  tagsPlaceholder: 'Comma-separated tags, e.g. SPI, DMA, Debug',
  contentLabel: 'Record content',
  placeholder:
    'What did you study, build, debug or decide? Paste an AI capability report or technical notes here too — long text is kept in full.',
  dateLabel: 'EXPERIENCE DATE',
  sourceLabel: 'SOURCE TYPE',
  sourceLearning: 'Learning record',
  sourceAiReport: 'AI capability report',
  sourceOther: 'Other record',
  sourceHint: 'Experience date defaults to today while creation timestamp records when you saved it.',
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
  hint: 'Saved to local PEGS storage · up to 20,000 characters · supports multi-year archiving & fast search.',
  statusEyebrow: 'STORAGE / LOCAL FILES',
  statusStorage: 'ADAPTER',
  statusKey: 'LOCATION',
  statusSchema: 'SCHEMA',
  statusEntries: 'ENTRIES',
  statusSaved: 'LAST SAVE',
  export: 'EXPORT JSON BACKUP',
  note: 'Archiving keeps all raw text, AI confirmations, knowledge links, and skill scores intact.',
  timelineTitle: 'Growth Archive & Timeline',
  count: '{total} MATCHED · {all} TOTAL',
  scopeRecent: 'RECENT',
  scopeArchived: 'ARCHIVED',
  scopeAll: 'ALL RECORDS',
  searchPlaceholder: 'Search content, title, tags, confirmed knowledge…',
  categoryAll: 'All categories',
  dateFieldOccurred: 'By experience date',
  dateFieldCreated: 'By creation time',
  yearAll: 'All years',
  monthAll: 'All months',
  fromLabel: 'From',
  toLabel: 'To',
  resetFilters: 'RESET FILTERS',
  pageSize20: '20 / page',
  pageSize50: '50 / page',
  pageInfo: 'Page {page} / {pages} · {total} records',
  pagePrev: 'PREV',
  pageNext: 'NEXT',
  filterAll: 'ALL',
  filterLearning: 'LEARNING RECORDS',
  filterAi: 'AI REPORTS',
  filterOther: 'OTHER',
  emptyTitle: 'No records yet',
  emptyArchivedTitle: 'No archived records yet',
  emptyBody: 'Save your first entry above — it will still be here after a refresh.',
  emptyArchivedBody: 'Archive older entries to keep your recent view clean while preserving every knowledge and skill link.',
  emptyFilter: 'No entries match the current filters.',
  expand: 'READ FULL TEXT',
  collapse: 'COLLAPSE',
  detailBtn: 'OPEN FULL',
  archiveBtn: 'ARCHIVE',
  unarchiveBtn: 'RESTORE',
  archivedBadge: 'ARCHIVED',
  occurredLabel: 'Occurred {date}',
  createdLabel: 'Created {time}',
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
  detailEyebrow: 'FULL GROWTH RECORD / DETAIL & LINKS',
  detailOccurred: 'EXPERIENCE DATE',
  detailCreated: 'CREATED AT',
  detailArchived: 'ARCHIVED AT',
  detailNotArchived: 'Active (not archived)',
  detailTags: 'TAGS',
  detailKnowledge: 'LINKED KNOWLEDGE NODES ({count})',
  detailKnowledgeEmpty: 'No knowledge graph entity linked to this record yet.',
  detailSkills: 'LINKED SKILL TREE NODES ({count})',
  detailSkillsEmpty: 'No skill tree node linked to this record yet.',
  detailAi: 'AI ANALYSIS & CONFIRMED FINDINGS',
  detailAiEmpty: 'No AI analysis recorded for this entry yet.',
  detailOpenKnowledge: 'Open in Knowledge Graph →',
  detailOpenSkills: 'Open Skill Tree →',
  detailClose: 'CLOSE',
  decisionConfirmed: 'CONFIRMED',
  decisionPending: 'PENDING',
  decisionRejected: 'REJECTED',
  errorEmpty: 'Write at least 1 character before saving.',
  errorTooLong: 'Keep the entry under 20,000 characters.',
  errorQuota: 'Browser storage is full. Export a backup, then delete older entries.',
  errorUnavailable: 'This browser blocks local storage, so the entry cannot be saved.',
  errorInvalid: 'The entry could not be validated. Check the content and type.',
  toastSaved: 'Growth record saved.',
  toastSavedAnalyzing: 'Growth record saved — analysis started.',
  toastArchived: 'Record moved to historical archive.',
  toastUnarchived: 'Record restored to recent view.',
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
  eyebrow: '成长记录 / 写作与长期档案',
  title: '记录每一次成长',
  intro:
    '记录学习心得、能力报告，或导入 Markdown/TXT。支持按发生时间 / 创建时间跨年筛选、分页浏览与归档。',
  composerLabel: '新建记录',
  titleLabel: '记录标题（可选）',
  titlePlaceholder: '例如：SPI 时序练习、DeepSeek 能力评估',
  tagsLabel: '标签（可选）',
  tagsPlaceholder: '多个标签可用逗号分隔，如：SPI, DMA, 调试复盘',
  contentLabel: '记录内容',
  placeholder: '今天学了什么、做了什么、修了什么 Bug？也可以直接粘贴 AI 能力报告或技术笔记，长文会完整保留。',
  dateLabel: '经历发生日期',
  sourceLabel: '来源类型',
  sourceLearning: '普通学习记录',
  sourceAiReport: 'AI 能力报告',
  sourceOther: '其他记录',
  sourceHint: '经历日期用于回顾发生时间；创建时间自动记录实际落盘时刻。',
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
  hint: '保存在本机 PEGS 数据目录 · 最多 20000 字 · 支持数千条跨年份检索与归档。',
  statusEyebrow: '存储 / 本地文件',
  statusStorage: '适配器',
  statusKey: '位置',
  statusSchema: '数据版本',
  statusEntries: '总记录数',
  statusSaved: '最近保存',
  export: '导出 JSON 备份',
  note: '归档仅改变记录收纳视图，完整保留原文、AI 确认结论、知识图谱、能力树与长期记忆关联。',
  timelineTitle: '成长档案与时间线',
  count: '匹配 {total} 条 · 共 {all} 条',
  scopeRecent: '最近记录',
  scopeArchived: '历史归档',
  scopeAll: '全部记录',
  searchPlaceholder: '搜索原始内容、标题、标签或已确认知识点…',
  categoryAll: '全部类型',
  dateFieldOccurred: '按经历发生时间',
  dateFieldCreated: '按创建时间',
  yearAll: '全部年份',
  monthAll: '全部月份',
  fromLabel: '从',
  toLabel: '至',
  resetFilters: '清空筛选',
  pageSize20: '每页 20 条',
  pageSize50: '每页 50 条',
  pageInfo: '第 {page} / {pages} 页 · 共 {total} 条',
  pagePrev: '上一页',
  pageNext: '下一页',
  filterAll: '全部来源',
  filterLearning: '普通学习记录',
  filterAi: 'AI 能力报告',
  filterOther: '其他记录',
  emptyTitle: '还没有任何记录',
  emptyArchivedTitle: '历史归档为空',
  emptyBody: '在上方保存第一条记录，刷新页面后它依然会在这里。',
  emptyArchivedBody: '对较早的记录点击「归档」可保持最近列表清爽，所有知识与能力关联仍完整保留。',
  emptyFilter: '当前组合筛选条件下没有匹配的记录。',
  expand: '展开全文',
  collapse: '收起',
  detailBtn: '查看详情',
  archiveBtn: '归档',
  unarchiveBtn: '恢复归档',
  archivedBadge: '已归档',
  occurredLabel: '经历日期 {date}',
  createdLabel: '创建于 {time}',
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
  detailEyebrow: '完整成长记录 / 内容与知识能力关联',
  detailOccurred: '经历发生日期',
  detailCreated: '创建时间',
  detailArchived: '归档状态',
  detailNotArchived: '未归档（最近记录）',
  detailTags: '记录标签',
  detailKnowledge: '关联知识图谱（{count}）',
  detailKnowledgeEmpty: '这条记录还没有关联的知识图谱节点。',
  detailSkills: '关联能力树节点（{count}）',
  detailSkillsEmpty: '这条记录还没有关联的能力节点。',
  detailAi: 'AI 分析与已确认知识点',
  detailAiEmpty: '这条记录暂无单条 AI 分析结果。',
  detailOpenKnowledge: '去知识图谱查看 →',
  detailOpenSkills: '去能力树查看 →',
  detailClose: '关闭',
  decisionConfirmed: '已确认',
  decisionPending: '待确认',
  decisionRejected: '已驳回',
  errorEmpty: '请至少输入 1 个字符后再保存。',
  errorTooLong: '记录内容不能超过 20000 个字符。',
  errorQuota: '浏览器本地存储已满，请先导出备份，再删除旧记录。',
  errorUnavailable: '当前浏览器禁止本地存储，记录无法保存。',
  errorInvalid: '记录校验未通过，请检查内容与类型。',
  toastSaved: '成长记录已保存。',
  toastSavedAnalyzing: '成长记录已保存，已开始分析。',
  toastArchived: '已移入历史归档，原内容与分析关联已保留。',
  toastUnarchived: '已恢复至最近记录列表。',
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

const filterLabels: Record<Locale, Record<GrowthSourceFilter, string>> = {
  en: { all: 'ALL', learning: 'LEARNING RECORDS', 'ai-report': 'AI REPORTS', other: 'OTHER' },
  zh: { all: '全部来源', learning: '普通学习记录', 'ai-report': 'AI 能力报告', other: '其他记录' }
};

const closedReportStatus: Partial<Record<SkillReport['status'], CopyKey>> = {
  pending: 'reportPending',
  failed: 'reportFailed'
};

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
  if (!Number.isFinite(date.getTime())) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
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

function fallbackTitle(content: string): string {
  const line = content
    .split(/\r?\n/)
    .map(part => part.replace(/^#{1,6}\s*/, '').trim())
    .find(Boolean);
  if (!line) return '—';
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

interface GrowthRefs {
  form: HTMLFormElement;
  title: HTMLInputElement;
  tags: HTMLInputElement;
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
  archiveTabs: HTMLElement;
  searchInput: HTMLInputElement;
  categoryFilter: HTMLSelectElement;
  dateFieldFilter: HTMLSelectElement;
  yearFilter: HTMLSelectElement;
  monthFilter: HTMLSelectElement;
  dateFrom: HTMLInputElement;
  dateTo: HTMLInputElement;
  resetBtn: HTMLButtonElement;
  pageSizeSelect: HTMLSelectElement;
  timeline: HTMLOListElement;
  filters: HTMLElement;
  pagination: HTMLElement;
  empty: HTMLElement;
  count: HTMLElement;
  statusCount: HTMLElement;
  statusSaved: HTMLElement;
  exportButton: HTMLButtonElement;
  warning: HTMLElement;
  detailModal: HTMLElement;
  detailBody: HTMLElement;
  entryLink: HTMLAnchorElement | null;
}

class GrowthView {
  private readonly root: HTMLElement;
  private readonly repository = new LocalGrowthRepository();
  private readonly analysisRepository = new LocalGrowthAnalysisRepository();
  private readonly knowledgeRepository = new LocalKnowledgeRepository();
  private readonly skillRepository = new LocalSkillTreeRepository();
  private readonly refs: GrowthRefs;

  private loadResult: GrowthLoadResult = { records: [], status: 'empty', dropped: 0 };
  private pageResult: GrowthArchivePageResult = {
    items: [],
    total: 0,
    page: 1,
    pageSize: 20,
    totalPages: 1,
    overallTotal: 0,
    archiveCounts: { recent: 0, archived: 0, all: 0 },
    sourceCounts: { all: 0, learning: 0, 'ai-report': 0, other: 0 },
    availableYears: []
  };

  private pendingDeleteId: string | null = null;
  private analyzingIds = new Set<string>();
  private expanded = new Set<string>();
  private selectedCategory: GrowthCategory = 'learning';
  private sourceTouched = false;
  private savedAt: string | null = null;
  private searchTimer: number | undefined;
  private queryTicket = 0;

  private query: Required<GrowthArchiveQuery> = {
    archive: 'recent',
    source: 'all',
    category: 'all',
    dateField: 'occurred',
    year: 'all',
    month: 'all',
    from: '',
    to: '',
    q: '',
    page: 1,
    pageSize: 20
  };

  constructor(root: HTMLElement) {
    this.root = root;
    this.refs = this.build();
    this.bind();
    this.applyCopy();
    void this.refresh();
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

    const tagsField = element('label', 'growth-title-field');
    const tagsLabel = element('span', 'sr-only');
    tagsLabel.dataset.growth = 'tagsLabel';
    const tagsInput = element('input', 'growth-title growth-tags-input');
    tagsInput.id = 'growthTagsInput';
    tagsInput.type = 'text';
    tagsInput.autocomplete = 'off';
    tagsInput.maxLength = 160;
    tagsField.append(tagsLabel, tagsInput);

    const field = element('label', 'growth-field');
    const fieldLabel = element('span', 'sr-only');
    fieldLabel.dataset.growth = 'contentLabel';
    const textarea = element('textarea', 'growth-content');
    textarea.id = 'growthContent';
    textarea.rows = 7;
    textarea.spellcheck = false;
    field.append(fieldLabel, textarea);

    const meta = element('div', 'growth-meta');
    const dateField = element('label', 'growth-meta-field');
    const dateLabel = element('span');
    dateLabel.dataset.growth = 'dateLabel';
    const date = element('input', 'growth-date');
    date.id = 'growthDateInput';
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
    form.append(formHead, titleField, tagsField, field, meta, types, tools, modeField, foot, hint);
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

    // Archive Scope Switcher (Recent / Archived / All)
    const archiveTabs = element('div', 'growth-archive-tabs');
    archiveTabs.id = 'growthArchiveTabs';
    archiveTabs.setAttribute('role', 'tablist');

    // Combined Search & Date Query Toolbar
    const archiveBar = element('div', 'growth-archive-bar');

    const searchRow = element('div', 'growth-search-row');
    const searchInput = element('input', 'growth-search-input');
    searchInput.id = 'growthSearchInput';
    searchInput.type = 'search';

    const categoryFilter = element('select', 'growth-filter-select');
    categoryFilter.id = 'growthCategoryFilter';

    const pageSizeSelect = element('select', 'growth-filter-select');
    pageSizeSelect.id = 'growthPageSize';

    searchRow.append(searchInput, categoryFilter, pageSizeSelect);

    const dateRow = element('div', 'growth-date-row');
    const dateFieldFilter = element('select', 'growth-filter-select');
    dateFieldFilter.id = 'growthDateField';

    const yearFilter = element('select', 'growth-filter-select');
    yearFilter.id = 'growthYearFilter';

    const monthFilter = element('select', 'growth-filter-select');
    monthFilter.id = 'growthMonthFilter';

    const fromWrap = element('label', 'growth-range-field');
    const fromLabel = element('span');
    fromLabel.dataset.growth = 'fromLabel';
    const dateFrom = element('input', 'growth-filter-date');
    dateFrom.id = 'growthDateFrom';
    dateFrom.type = 'date';
    fromWrap.append(fromLabel, dateFrom);

    const toWrap = element('label', 'growth-range-field');
    const toLabel = element('span');
    toLabel.dataset.growth = 'toLabel';
    const dateTo = element('input', 'growth-filter-date');
    dateTo.id = 'growthDateTo';
    dateTo.type = 'date';
    toWrap.append(toLabel, dateTo);

    const resetBtn = element('button', 'growth-reset-btn');
    resetBtn.type = 'button';
    resetBtn.id = 'growthFilterReset';
    resetBtn.dataset.growth = 'resetFilters';

    dateRow.append(dateFieldFilter, yearFilter, monthFilter, fromWrap, toWrap, resetBtn);
    archiveBar.append(searchRow, dateRow);

    const filters = element('div', 'growth-filters');
    filters.setAttribute('role', 'group');

    const timeline = element('ol', 'growth-timeline');
    timeline.id = 'growthTimeline';
    timeline.tabIndex = -1;

    const pagination = element('div', 'growth-pagination');
    pagination.id = 'growthPagination';
    pagination.hidden = true;

    const empty = element('div', 'growth-empty');
    empty.id = 'growthEmpty';
    const emptyTitle = element('b');
    emptyTitle.dataset.growth = 'emptyTitle';
    const emptyBody = element('span');
    emptyBody.dataset.growth = 'emptyBody';
    empty.append(emptyTitle, emptyBody);

    block.append(timelineHead, archiveTabs, archiveBar, filters, timeline, pagination, empty);

    // Full Record Detail Modal
    const detailModal = element('div', 'growth-detail-modal');
    detailModal.id = 'growthDetailModal';
    detailModal.hidden = true;
    detailModal.setAttribute('aria-hidden', 'true');
    const detailBody = element('div', 'growth-detail-dialog');
    detailBody.setAttribute('role', 'dialog');
    detailBody.setAttribute('aria-modal', 'true');
    detailModal.append(detailBody);

    root.replaceChildren(head, board, warning, block, detailModal);

    return {
      form,
      title: titleInput,
      tags: tagsInput,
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
      archiveTabs,
      searchInput,
      categoryFilter,
      dateFieldFilter,
      yearFilter,
      monthFilter,
      dateFrom,
      dateTo,
      resetBtn,
      pageSizeSelect,
      timeline,
      filters,
      pagination,
      empty,
      count,
      statusCount: entriesRow.detail,
      statusSaved: savedRow.detail,
      exportButton,
      warning,
      detailModal,
      detailBody,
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

    this.refs.archiveTabs.addEventListener('click', event => {
      const btn = (event.target as Element | null)?.closest<HTMLElement>('[data-archive-scope]');
      if (!btn) return;
      this.query.archive = (btn.dataset.archiveScope as GrowthArchiveScope) ?? 'recent';
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.searchInput.addEventListener('input', () => {
      if (this.searchTimer) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => {
        this.query.q = this.refs.searchInput.value;
        this.query.page = 1;
        void this.loadPage();
      }, 140);
    });

    this.refs.categoryFilter.addEventListener('change', () => {
      this.query.category = (this.refs.categoryFilter.value as 'all' | GrowthCategory) || 'all';
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.pageSizeSelect.addEventListener('change', () => {
      this.query.pageSize = Number(this.refs.pageSizeSelect.value) === 50 ? 50 : 20;
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.dateFieldFilter.addEventListener('change', () => {
      this.query.dateField = this.refs.dateFieldFilter.value === 'created' ? 'created' : 'occurred';
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.yearFilter.addEventListener('change', () => {
      this.query.year = this.refs.yearFilter.value || 'all';
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.monthFilter.addEventListener('change', () => {
      this.query.month = this.refs.monthFilter.value || 'all';
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.dateFrom.addEventListener('change', () => {
      this.query.from = this.refs.dateFrom.value;
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.dateTo.addEventListener('change', () => {
      this.query.to = this.refs.dateTo.value;
      this.query.page = 1;
      void this.loadPage();
    });

    this.refs.resetBtn.addEventListener('click', () => {
      this.query = {
        ...this.query,
        source: 'all',
        category: 'all',
        dateField: 'occurred',
        year: 'all',
        month: 'all',
        from: '',
        to: '',
        q: '',
        page: 1
      };
      this.syncFilterInputs();
      void this.loadPage();
    });

    this.refs.filters.addEventListener('click', event => this.handleFilterClick(event));
    this.refs.timeline.addEventListener('click', event => void this.handleTimelineClick(event));
    this.refs.exportButton.addEventListener('click', () => void this.handleExport());

    this.refs.detailModal.addEventListener('click', event => {
      if (event.target === this.refs.detailModal) this.closeDetailModal();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this.refs.detailModal.hidden) this.closeDetailModal();
    });

    document.addEventListener('pegs:growth-analyses', () => void this.loadPage());
    document.addEventListener('pegs:open-record-detail', event => {
      const idOrKey = (event as CustomEvent<string>).detail;
      if (!idOrKey) return;
      void this.openDetailModal(idOrKey);
    });
    document.addEventListener('pegs:growth-analysis-state', event => {
      const detail = (event as CustomEvent<{ recordId: string; running: boolean }>).detail;
      if (!detail || !detail.recordId) return;
      if (detail.running) this.analyzingIds.add(detail.recordId);
      else this.analyzingIds.delete(detail.recordId);
      this.renderPage();
    });
    document.addEventListener('pegs:skilltree-changed', () => void this.loadPage());
    document.addEventListener('pegs:knowledge-changed', () => void this.loadPage());
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === GROWTH_STORAGE_KEY) void this.refresh();
    });
    document.addEventListener('devtree:localechange', () => {
      this.applyCopy();
      this.renderPage();
    });
  }

  private applyCopy(): void {
    const dictionary = dictionaries[getLocale()];
    this.root.querySelectorAll<HTMLElement>('[data-growth]').forEach(node => {
      const key = node.dataset.growth as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    this.refs.title.placeholder = dictionary.titlePlaceholder;
    this.refs.title.setAttribute('aria-label', dictionary.titleLabel);
    this.refs.tags.placeholder = dictionary.tagsPlaceholder;
    this.refs.tags.setAttribute('aria-label', dictionary.tagsLabel);
    this.refs.textarea.placeholder = dictionary.placeholder;
    this.refs.textarea.setAttribute('aria-label', dictionary.contentLabel);
    this.refs.date.setAttribute('aria-label', dictionary.dateLabel);
    this.refs.source.setAttribute('aria-label', dictionary.sourceLabel);
    this.refs.mode.setAttribute('aria-label', dictionary.modeLabel);
    this.refs.sourceHint.textContent = dictionary.sourceHint;
    this.refs.searchInput.placeholder = dictionary.searchPlaceholder;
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

    this.populateStaticSelects();
    this.syncFilterInputs();
    this.updateCounter();
    this.renderPage();
    this.renderStorageState();
  }

  private populateStaticSelects(): void {
    const locale = getLocale();
    this.refs.categoryFilter.replaceChildren(
      ...(['all', ...GROWTH_CATEGORIES] as const).map(val => {
        const opt = element('option', undefined, val === 'all' ? text('categoryAll') : categoryLabels[locale][val]);
        opt.value = val;
        return opt;
      })
    );

    this.refs.pageSizeSelect.replaceChildren(
      ...([
        [20, text('pageSize20')],
        [50, text('pageSize50')]
      ] as const).map(([val, label]) => {
        const opt = element('option', undefined, label);
        opt.value = String(val);
        return opt;
      })
    );

    this.refs.dateFieldFilter.replaceChildren(
      ...([
        ['occurred', text('dateFieldOccurred')],
        ['created', text('dateFieldCreated')]
      ] as const).map(([val, label]) => {
        const opt = element('option', undefined, label);
        opt.value = val;
        return opt;
      })
    );

    const monthOptions = [
      element('option', undefined, text('monthAll')),
      ...Array.from({ length: 12 }, (_, idx) => {
        const m = pad(idx + 1);
        const opt = element('option', undefined, locale === 'zh' ? `${idx + 1} 月` : m);
        opt.value = m;
        return opt;
      })
    ];
    monthOptions[0]!.value = 'all';
    this.refs.monthFilter.replaceChildren(...monthOptions);
  }

  private syncFilterInputs(): void {
    this.refs.searchInput.value = this.query.q;
    this.refs.categoryFilter.value = this.query.category;
    this.refs.pageSizeSelect.value = String(this.query.pageSize);
    this.refs.dateFieldFilter.value = this.query.dateField;
    this.refs.monthFilter.value = this.query.month;
    this.refs.dateFrom.value = this.query.from;
    this.refs.dateTo.value = this.query.to;
  }

  private async refresh(): Promise<void> {
    if (!isServerSyncEnabled()) {
      this.loadResult = await this.repository.load();
    } else {
      this.loadResult = { records: [], status: 'ok', dropped: 0 };
    }
    await this.loadPage();
    this.renderStorageState();
    document.dispatchEvent(new CustomEvent('pegs:growth-changed'));
  }

  private async loadPage(): Promise<void> {
    const ticket = ++this.queryTicket;
    const params = new URLSearchParams({
      paged: '1',
      archive: this.query.archive,
      source: this.query.source,
      category: this.query.category,
      dateField: this.query.dateField,
      year: this.query.year,
      month: this.query.month,
      from: this.query.from,
      to: this.query.to,
      q: this.query.q,
      page: String(this.query.page),
      pageSize: String(this.query.pageSize)
    });

    if (isServerSyncEnabled()) {
      try {
        await flushPegsSync();
        const response = await fetch(`/api/pegs/records?${params.toString()}`, { cache: 'no-store' });
        if (response.ok) {
          const data = (await response.json()) as GrowthArchivePageResult;
          if (ticket !== this.queryTicket) return;
          this.pageResult = data;
          this.query.page = data.page;
          this.renderPage();
          this.renderStorageState();
          return;
        }
      } catch {
        /* Fallback cleanly to local query engine */
      }
    }

    const [recordsRes, analysesRes, knowledgeRes, treeRes, reportsRes] = await Promise.all([
      this.repository.load(),
      this.analysisRepository.load(),
      Promise.resolve(this.knowledgeRepository.load()),
      this.skillRepository.loadTree(),
      this.skillRepository.loadReports()
    ]);
    if (ticket !== this.queryTicket) return;
    this.loadResult = recordsRes;

    const syntheticState: PegsState = {
      ...createEmptyState(),
      records: recordsRes.records,
      analyses: analysesRes.analyses,
      knowledge: knowledgeRes.state,
      skills: { tree: treeRes.tree, reports: reportsRes, snapshots: [] }
    };
    const result = queryGrowthArchive(syntheticState, this.query);
    this.pageResult = result;
    this.query.page = result.page;
    this.renderPage();
    this.renderStorageState();
  }

  private renderStorageState(): void {
    const totalCount = this.pageResult.overallTotal || this.loadResult.records.length;
    this.refs.statusCount.textContent = String(totalCount);
    this.refs.statusSaved.textContent = this.savedAt ? formatClock(this.savedAt) : '—';

    const messages: string[] = [];
    if (this.loadResult.status === 'unavailable') messages.push(text('warnUnavailable'));
    if (this.loadResult.status === 'corrupt') messages.push(text('warnCorrupt'));
    if (this.loadResult.dropped > 0) messages.push(fill(text('warnPartial'), { count: this.loadResult.dropped }));
    this.refs.warning.hidden = messages.length === 0;
    this.refs.warning.textContent = messages.join(' ');
  }

  private renderArchiveTabs(): void {
    const { archiveCounts } = this.pageResult;
    const tabs: Array<{ scope: GrowthArchiveScope; label: string; count: number }> = [
      { scope: 'recent', label: text('scopeRecent'), count: archiveCounts.recent },
      { scope: 'archived', label: text('scopeArchived'), count: archiveCounts.archived },
      { scope: 'all', label: text('scopeAll'), count: archiveCounts.all }
    ];
    this.refs.archiveTabs.replaceChildren(
      ...tabs.map(item => {
        const btn = element('button', 'growth-archive-tab', `${item.label} · ${item.count}`);
        btn.type = 'button';
        btn.dataset.archiveScope = item.scope;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', String(this.query.archive === item.scope));
        return btn;
      })
    );
  }

  private renderYearOptions(): void {
    const years = ['all', ...this.pageResult.availableYears];
    if (this.query.year !== 'all' && !years.includes(this.query.year)) {
      years.push(this.query.year);
    }
    this.refs.yearFilter.replaceChildren(
      ...years.map(val => {
        const opt = element('option', undefined, val === 'all' ? text('yearAll') : val);
        opt.value = val;
        return opt;
      })
    );
    this.refs.yearFilter.value = this.query.year;
  }

  private renderFilters(): void {
    const counts = this.pageResult.sourceCounts;
    this.refs.filters.replaceChildren(
      ...(['all', 'learning', 'ai-report', 'other'] as GrowthSourceFilter[]).map(value => {
        const button = element('button', 'growth-filter', `${filterLabels[getLocale()][value]} · ${counts[value]}`);
        button.type = 'button';
        button.dataset.filter = value;
        button.setAttribute('aria-pressed', String(this.query.source === value));
        return button;
      })
    );
  }

  private renderPagination(): void {
    const { total, page, totalPages } = this.pageResult;
    if (total === 0) {
      this.refs.pagination.hidden = true;
      this.refs.pagination.replaceChildren();
      return;
    }
    this.refs.pagination.hidden = false;

    const prev = element('button', 'growth-page-btn', text('pagePrev'));
    prev.type = 'button';
    prev.disabled = page <= 1;
    prev.addEventListener('click', () => {
      if (this.query.page <= 1) return;
      this.query.page -= 1;
      void this.loadPage();
    });

    const info = element('span', 'growth-page-info', fill(text('pageInfo'), { page, pages: totalPages, total }));

    const next = element('button', 'growth-page-btn', text('pageNext'));
    next.type = 'button';
    next.disabled = page >= totalPages;
    next.addEventListener('click', () => {
      if (this.query.page >= totalPages) return;
      this.query.page += 1;
      void this.loadPage();
    });

    this.refs.pagination.replaceChildren(prev, info, next);
  }

  private renderPage(): void {
    this.renderArchiveTabs();
    this.renderYearOptions();
    this.renderFilters();
    this.renderPagination();

    const { items, total, overallTotal } = this.pageResult;
    this.refs.count.textContent = fill(text('count'), { total, all: overallTotal });

    this.refs.timeline.replaceChildren(
      ...items.map(item => (item.kind === 'record' ? this.recordNode(item) : this.reportNode(item)))
    );
    this.refs.timeline.hidden = items.length === 0;
    this.refs.empty.hidden = items.length > 0;

    const emptyTitle = this.refs.empty.querySelector<HTMLElement>('[data-growth="emptyTitle"]');
    const emptyBody = this.refs.empty.querySelector<HTMLElement>('[data-growth="emptyBody"]');
    if (emptyTitle && emptyBody) {
      if (overallTotal === 0) {
        emptyTitle.textContent = text('emptyTitle');
        emptyBody.textContent = text('emptyBody');
      } else if (this.query.archive === 'archived' && this.pageResult.archiveCounts.archived === 0) {
        emptyTitle.textContent = text('emptyArchivedTitle');
        emptyBody.textContent = text('emptyArchivedBody');
      } else {
        emptyTitle.textContent = text('emptyFilter');
        emptyBody.textContent = '';
      }
    }
  }

  private timeNode(item: GrowthArchiveItem): HTMLElement {
    const primaryIso = this.query.dateField === 'created' ? item.createdAt : item.occurredAt;
    const primaryDate = new Date(primaryIso);
    const time = element('time', 'growth-record-time');
    time.dateTime = primaryIso;
    time.title = `${fill(text('occurredLabel'), { date: item.occurredDate })} · ${fill(text('createdLabel'), { time: formatDateTime(item.createdAt) })}`;

    const monthDay =
      this.query.dateField === 'created'
        ? `${pad(primaryDate.getMonth() + 1)}.${pad(primaryDate.getDate())}`
        : `${item.occurredDate.slice(5, 7)}.${item.occurredDate.slice(8, 10)}`;
    const year = this.query.dateField === 'created' ? String(primaryDate.getFullYear()) : item.occurredDate.slice(0, 4);

    time.append(
      element('b', undefined, monthDay),
      element('span', 'growth-record-clock', formatClock(item.createdAt)),
      element('small', undefined, year)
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

  private recordNode(item: GrowthArchiveItem): HTMLLIElement {
    const record = item.record!;
    const node = element('li', 'growth-record');
    node.dataset.id = record.id;
    node.dataset.source = item.source;
    if (item.archivedAt) node.dataset.archived = 'true';

    const meta = element('div', 'growth-record-meta');
    const metaLeft = element('div', 'growth-record-meta-left');
    metaLeft.append(
      this.tag(sourceLabels[getLocale()][item.source], 'source', item.source),
      this.tag(categoryLabels[getLocale()][record.category], 'category', record.category)
    );

    if (item.archivedAt) {
      metaLeft.append(element('span', 'growth-chip growth-chip-archived', text('archivedBadge')));
    }

    for (const userTag of item.tags) {
      metaLeft.append(element('span', 'growth-chip growth-chip-user-tag', `#${userTag}`));
    }

    if (item.analysisSummary) {
      const chip = element(
        'span',
        'growth-ai-chip',
        fill(text('aiChip'), { confirmed: item.analysisSummary.confirmed, total: item.analysisSummary.findings })
      );
      chip.title = fill(text('aiChipTitle'), {
        model: item.analysisSummary.model,
        pending: item.analysisSummary.pending
      });
      metaLeft.append(chip);
    }

    if (item.knowledgeCount > 0) {
      const chip = element('span', 'growth-chip', fill(text('knowledgeChip'), { count: item.knowledgeCount }));
      if (item.knowledgePreview.length > 0) chip.title = item.knowledgePreview.join(' · ');
      metaLeft.append(chip);
    }

    if (item.reportStatus) {
      const statusKey = closedReportStatus[item.reportStatus.status];
      if (statusKey) {
        const status = element('span', 'growth-chip', text(statusKey));
        status.dataset.state = item.reportStatus.status;
        metaLeft.append(status);
      } else if (item.reportStatus.createdNodes !== undefined || item.reportStatus.updatedNodes !== undefined) {
        const delta = fill(text('abilityChip'), {
          created: item.reportStatus.createdNodes ?? 0,
          updated: item.reportStatus.updatedNodes ?? 0
        });
        metaLeft.append(element('span', 'growth-chip growth-chip-ability', delta));
      }
      if (item.reportStatus.status === 'analyzed' && item.reportStatus.skillCount === 0) {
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
      const detail = element('button', 'growth-detail-btn', text('detailBtn'));
      detail.type = 'button';
      detail.dataset.action = 'detail';

      const archive = element(
        'button',
        'growth-archive-btn',
        item.archivedAt ? text('unarchiveBtn') : text('archiveBtn')
      );
      archive.type = 'button';
      archive.dataset.action = item.archivedAt ? 'unarchive' : 'archive';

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

      actions.append(detail, knowledge, skills, analyze, archive, remove);
    }

    meta.append(metaLeft, actions);

    const body = element('div', 'growth-record-body');
    const headingBtn = element('button', 'growth-record-title-btn', record.title || fallbackTitle(record.content));
    headingBtn.type = 'button';
    headingBtn.dataset.action = 'detail';
    const heading = element('h4', 'growth-record-title');
    heading.append(headingBtn);

    const timeFoot = element('div', 'growth-record-submeta');
    timeFoot.append(
      element('span', undefined, fill(text('occurredLabel'), { date: item.occurredDate })),
      element('span', undefined, fill(text('createdLabel'), { time: formatDateTime(item.createdAt) }))
    );

    body.append(meta, heading, this.contentBlock(record.id, record.content), timeFoot);
    node.append(this.timeNode(item), body);
    return node;
  }

  private reportNode(item: GrowthArchiveItem): HTMLLIElement {
    const report = item.report!;
    const node = element('li', 'growth-record growth-record-legacy');
    node.dataset.id = item.id;
    node.dataset.source = item.source;

    const meta = element('div', 'growth-record-meta');
    const metaLeft = element('div', 'growth-record-meta-left');
    metaLeft.append(
      this.tag(sourceLabels[getLocale()][item.source], 'source', item.source),
      element('span', 'growth-tag growth-tag-legacy', text('legacyBadge'))
    );
    if (item.reportStatus) {
      const statusKey = closedReportStatus[item.reportStatus.status];
      if (statusKey) {
        const status = element('span', 'growth-chip', text(statusKey));
        status.dataset.state = item.reportStatus.status;
        metaLeft.append(status);
      } else if (item.reportStatus.createdNodes !== undefined || item.reportStatus.updatedNodes !== undefined) {
        metaLeft.append(
          element(
            'span',
            'growth-chip growth-chip-ability',
            fill(text('abilityChip'), {
              created: item.reportStatus.createdNodes ?? 0,
              updated: item.reportStatus.updatedNodes ?? 0
            })
          )
        );
      }
    }

    const actions = element('div', 'growth-record-actions');
    const detail = element('button', 'growth-detail-btn', text('detailBtn'));
    detail.type = 'button';
    detail.dataset.action = 'detail';
    actions.append(detail);
    meta.append(metaLeft, actions);

    const body = element('div', 'growth-record-body');
    const heading = element('h4', 'growth-record-title', report.title);
    const note = element('p', 'growth-legacy-note', text('legacyNote'));
    body.append(meta, heading, this.contentBlock(item.id, report.content), note);
    node.append(this.timeNode(item), body);
    return node;
  }

  private handleFilterClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>('[data-filter]');
    if (!button) return;
    this.query.source = (button.dataset.filter as GrowthSourceFilter) ?? 'all';
    this.query.page = 1;
    void this.loadPage();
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
      this.renderPage();
      return;
    }

    if (action === 'detail') {
      await this.openDetailModal(dataId);
      return;
    }

    const item = this.pageResult.items.find(entry => entry.recordId === dataId || entry.id === dataId);
    const record = item?.record;
    if (!record) return;

    if (action === 'archive' || action === 'unarchive') {
      const archived = action === 'archive';
      try {
        await this.repository.setArchive(record.id, archived);
        this.savedAt = new Date().toISOString();
        await this.loadPage();
        this.dispatchToast(text(archived ? 'toastArchived' : 'toastUnarchived'));
      } catch (error) {
        this.showError(this.describeFailure(error, 'toastSaveFailed'));
      }
      return;
    }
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
      this.renderPage();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${record.id}"] [data-action="confirm"]`)?.focus();
      return;
    }
    if (action === 'cancel') {
      this.pendingDeleteId = null;
      this.renderPage();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${record.id}"] [data-action="delete"]`)?.focus();
      return;
    }
    if (action !== 'confirm') return;

    try {
      await this.repository.remove(record.id);
      rememberDeletedRecord(record.id);
      document.dispatchEvent(new CustomEvent<string>('pegs:record-deleted', { detail: record.id }));
      this.pendingDeleteId = null;
      this.savedAt = new Date().toISOString();
      await this.refresh();
      this.dispatchToast(text('toastDeleted'));
      this.refs.timeline.focus({ preventScroll: true });
    } catch (error) {
      this.pendingDeleteId = null;
      this.renderPage();
      this.showError(this.describeFailure(error, 'toastDeleteFailed'));
    }
  }

  private async openDetailModal(idOrKey: string): Promise<void> {
    let detail: GrowthRecordDetail | null = null;
    if (isServerSyncEnabled()) {
      try {
        await flushPegsSync();
        const res = await fetch(`/api/pegs/records/detail?id=${encodeURIComponent(idOrKey)}`, { cache: 'no-store' });
        if (res.ok) detail = (await res.json()) as GrowthRecordDetail;
      } catch {
        /* fallback locally */
      }
    }

    if (!detail) {
      const [recordsRes, analysesRes, knowledgeRes, treeRes, reportsRes] = await Promise.all([
        this.repository.load(),
        this.analysisRepository.load(),
        Promise.resolve(this.knowledgeRepository.load()),
        this.skillRepository.loadTree(),
        this.skillRepository.loadReports()
      ]);
      const syntheticState: PegsState = {
        ...createEmptyState(),
        records: recordsRes.records,
        analyses: analysesRes.analyses,
        knowledge: knowledgeRes.state,
        skills: { tree: treeRes.tree, reports: reportsRes, snapshots: [] }
      };
      detail = getGrowthRecordDetail(syntheticState, idOrKey);
    }

    if (!detail) return;
    this.renderDetailModal(detail);
    this.refs.detailModal.hidden = false;
    this.refs.detailModal.setAttribute('aria-hidden', 'false');
  }

  private renderDetailModal(detail: GrowthRecordDetail): void {
    const { item, linkedKnowledge, linkedSkills, analysis } = detail;
    const body = this.refs.detailBody;

    const head = element('div', 'growth-detail-head');
    const headLeft = element('div');
    headLeft.append(
      element('p', 'eyebrow', text('detailEyebrow')),
      element('h3', 'growth-detail-title', item.title || fallbackTitle(item.content))
    );
    const closeBtn = element('button', 'growth-detail-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', text('detailClose'));
    closeBtn.addEventListener('click', () => this.closeDetailModal());
    head.append(headLeft, closeBtn);

    const metaGrid = element('dl', 'growth-detail-meta');
    const addMeta = (label: string, value: string) => {
      const row = element('div');
      row.append(element('dt', undefined, label), element('dd', undefined, value));
      metaGrid.append(row);
    };
    addMeta(text('detailOccurred'), item.occurredDate);
    addMeta(text('detailCreated'), formatDateTime(item.createdAt));
    addMeta(
      text('detailArchived'),
      item.archivedAt ? formatDateTime(item.archivedAt) : text('detailNotArchived')
    );
    if (item.tags.length > 0) addMeta(text('detailTags'), item.tags.join(', '));

    const contentEl = element('div', 'growth-detail-content', item.content);

    // Linked Knowledge section
    const knSec = element('section', 'growth-detail-sec');
    const knHead = element('div', 'growth-detail-sec-head');
    knHead.append(element('h4', undefined, fill(text('detailKnowledge'), { count: linkedKnowledge.length })));
    if (linkedKnowledge.length > 0) {
      const jump = element('button', 'growth-detail-jump', text('detailOpenKnowledge'));
      jump.type = 'button';
      jump.addEventListener('click', () => {
        this.closeDetailModal();
        navigateStudio('knowledge');
      });
      knHead.append(jump);
    }
    knSec.append(knHead);
    if (linkedKnowledge.length === 0) {
      knSec.append(element('p', 'growth-detail-empty', text('detailKnowledgeEmpty')));
    } else {
      const chips = element('div', 'growth-detail-links');
      for (const entity of linkedKnowledge) {
        const chip = element('button', 'growth-detail-chip', `${entity.name} · ${entity.domain || entity.type}`);
        chip.type = 'button';
        if (entity.definition) chip.title = entity.definition;
        chip.addEventListener('click', () => {
          this.closeDetailModal();
          navigateStudio('knowledge');
          document.dispatchEvent(
            new CustomEvent('pegs:select-knowledge', {
              detail: {
                id: entity.id,
                fromRecordId: item.recordId,
                fromTitle: item.title || fallbackTitle(item.content)
              }
            })
          );
        });
        chips.append(chip);
      }
      knSec.append(chips);
    }

    // Linked Skills section
    const skSec = element('section', 'growth-detail-sec');
    const skHead = element('div', 'growth-detail-sec-head');
    skHead.append(element('h4', undefined, fill(text('detailSkills'), { count: linkedSkills.length })));
    if (linkedSkills.length > 0) {
      const jump = element('button', 'growth-detail-jump', text('detailOpenSkills'));
      jump.type = 'button';
      jump.addEventListener('click', () => {
        this.closeDetailModal();
        navigateStudio('skills');
      });
      skHead.append(jump);
    }
    skSec.append(skHead);
    if (linkedSkills.length === 0) {
      skSec.append(element('p', 'growth-detail-empty', text('detailSkillsEmpty')));
    } else {
      const chips = element('div', 'growth-detail-links');
      for (const skill of linkedSkills) {
        const label = skill.score !== null ? `${skill.name} (${skill.score})` : skill.name;
        const chip = element('button', 'growth-detail-chip skill', label);
        chip.type = 'button';
        chip.addEventListener('click', () => {
          this.closeDetailModal();
          navigateStudio('skills');
          document.dispatchEvent(
            new CustomEvent('pegs:select-skill', {
              detail: {
                id: skill.id,
                fromRecordId: item.recordId,
                fromTitle: item.title || fallbackTitle(item.content)
              }
            })
          );
        });
        chips.append(chip);
      }
      skSec.append(chips);
    }

    // AI Analysis section
    const aiSec = element('section', 'growth-detail-sec');
    aiSec.append(element('h4', undefined, text('detailAi')));
    if (!analysis) {
      aiSec.append(element('p', 'growth-detail-empty', text('detailAiEmpty')));
    } else {
      const decisionMap = new Map(analysis.decisions.map(d => [d.findingId, d]));
      const list = element('ul', 'growth-detail-findings');
      for (const finding of analysis.findings) {
        const dec = decisionMap.get(finding.id);
        const state = dec?.decision ?? 'pending';
        const stateLabel =
          state === 'confirmed'
            ? text('decisionConfirmed')
            : state === 'rejected'
              ? text('decisionRejected')
              : text('decisionPending');
        const li = element('li', 'growth-detail-finding');
        li.dataset.decision = state;
        const top = element('div', 'growth-detail-finding-top');
        top.append(
          element('strong', undefined, dec?.editedName || finding.name),
          element('span', 'growth-detail-decision', stateLabel)
        );
        li.append(top);
        if (finding.knowledgePoints.length > 0) {
          li.append(element('small', 'growth-detail-kps', finding.knowledgePoints.join(' · ')));
        }
        if (finding.evidenceQuote) {
          li.append(element('blockquote', 'growth-detail-quote', finding.evidenceQuote));
        }
        list.append(li);
      }
      aiSec.append(list);
    }

    const foot = element('div', 'growth-detail-foot');
    if (item.kind === 'record' && item.record) {
      const rec = item.record;
      const archBtn = element(
        'button',
        'growth-archive-btn',
        item.archivedAt ? text('unarchiveBtn') : text('archiveBtn')
      );
      archBtn.type = 'button';
      archBtn.addEventListener('click', async () => {
        const nextArchived = !item.archivedAt;
        try {
          await this.repository.setArchive(rec.id, nextArchived);
          this.savedAt = new Date().toISOString();
          await this.loadPage();
          this.closeDetailModal();
          this.dispatchToast(text(nextArchived ? 'toastArchived' : 'toastUnarchived'));
        } catch (error) {
          this.showError(this.describeFailure(error, 'toastSaveFailed'));
        }
      });
      foot.append(archBtn);
    }
    const closeFooterBtn = element('button', 'growth-detail-close-btn', text('detailClose'));
    closeFooterBtn.type = 'button';
    closeFooterBtn.addEventListener('click', () => this.closeDetailModal());
    foot.append(closeFooterBtn);

    body.replaceChildren(head, metaGrid, contentEl, knSec, skSec, aiSec, foot);
  }

  private closeDetailModal(): void {
    this.refs.detailModal.hidden = true;
    this.refs.detailModal.setAttribute('aria-hidden', 'true');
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
        date: this.refs.date.value,
        tags: this.refs.tags.value
      });
      this.refs.textarea.value = '';
      this.refs.title.value = '';
      this.refs.tags.value = '';
      this.refs.fileName.textContent = '';
      this.refs.date.value = today();
      this.sourceTouched = false;
      this.savedAt = new Date().toISOString();
      this.query.page = 1;
      this.updateCounter();
      await this.refresh();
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
      this.dispatchToast(fill(text('toastExported'), { count: this.pageResult.overallTotal }));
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
