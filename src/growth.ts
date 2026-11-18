/**
 * PEGS · Growth Records — UI module (V0.1)
 *
 * Renders the composer and timeline into the existing index.html shell.
 * Everything the user typed is written through textContent, never innerHTML,
 * so HTML or script fragments are displayed as plain text.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  GROWTH_CATEGORIES,
  GROWTH_CONTENT_MAX_LENGTH,
  GROWTH_SCHEMA_VERSION,
  GROWTH_STORAGE_KEY,
  GrowthStorageError,
  LocalGrowthRepository,
  validateGrowthContent,
  type GrowthCategory,
  type GrowthLoadResult,
  type GrowthRecord
} from './growth-store.js';
import type { GrowthAnalysisSummary } from './growth-analysis-store.js';

const copyEn = {
  entry: 'GROWTH LOG',
  eyebrow: 'GROWTH RECORD / LOCAL FIRST',
  title: 'Log what you learn.',
  intro:
    'Written records become the raw material for future AI analysis, knowledge distillation and skill-tree updates. V0.1 keeps every entry in this browser.',
  composerLabel: 'NEW ENTRY',
  contentLabel: 'Record content',
  placeholder: 'What did you study, build, debug or decide? Concrete details will be far more useful when this entry is analysed later.',
  typeLabel: 'RECORD TYPE',
  save: 'SAVE ENTRY',
  hint: 'Saved under pegs.growth.records.v1 · 1–3,000 characters per entry · refreshed automatically on reload.',
  statusEyebrow: 'STORAGE / LOCAL',
  statusStorage: 'ADAPTER',
  statusKey: 'KEY',
  statusSchema: 'SCHEMA',
  statusEntries: 'ENTRIES',
  statusSaved: 'LAST SAVE',
  export: 'EXPORT JSON BACKUP',
  note: 'Records use id / content / category / createdAt — the same shape a PostgreSQL table will use, so the storage adapter can be swapped without touching this screen.',
  timelineTitle: 'Timeline',
  count: '{count} ENTRIES',
  emptyTitle: 'No records yet.',
  emptyBody: 'Save your first entry above — it will still be here after a refresh.',
  delete: 'DELETE',
  skills: 'SKILLS',
  skillsHint: 'Extract scored skills from this record into your skill tree',
  analyze: 'AI ANALYZE',
  reanalyze: 'AI RE-ANALYZE',
  analyzing: 'ANALYZING…',
  aiChip: 'AI {confirmed}/{total}',
  aiChipTitle: '{model} · {pending} findings still pending review',
  aiHint: 'Send this record to the configured model and extract skill evidence',
  confirmText: 'Delete this entry?',
  confirmYes: 'DELETE',
  confirmCancel: 'CANCEL',
  errorEmpty: 'Write at least 1 character before saving.',
  errorTooLong: 'Keep the entry under 3,000 characters.',
  errorQuota: 'Browser storage is full. Export a backup, then delete older entries.',
  errorUnavailable: 'This browser blocks local storage, so the entry cannot be saved.',
  errorInvalid: 'The entry could not be validated. Check the content and type.',
  toastSaved: 'Growth record saved.',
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
  eyebrow: '成长记录 / 本地优先',
  title: '记录每一次成长。',
  intro: '写下来的记录，会成为后续 AI 分析、知识沉淀与技能树更新的原始素材。V0.1 先把记录保存在这台浏览器里。',
  composerLabel: '新建记录',
  contentLabel: '记录内容',
  placeholder: '今天学了什么、做了什么、修了什么 Bug、做了什么决定？写得越具体，后续分析越有价值。',
  typeLabel: '记录类型',
  save: '保存记录',
  hint: '保存在 pegs.growth.records.v1 · 每条 1–3000 字 · 刷新页面后自动恢复。',
  statusEyebrow: '存储 / 本地',
  statusStorage: '适配器',
  statusKey: '键名',
  statusSchema: '数据版本',
  statusEntries: '记录条数',
  statusSaved: '最近保存',
  export: '导出 JSON 备份',
  note: '记录字段为 id / content / category / createdAt，与未来的 PostgreSQL 表结构一致，迁移时只需替换存储适配器。',
  timelineTitle: '成长时间线',
  count: '{count} 条记录',
  emptyTitle: '还没有任何记录。',
  emptyBody: '在上方保存第一条记录，刷新页面后它依然会在这里。',
  delete: '删除',
  skills: '技能',
  skillsHint: '从这条记录中提取技能并更新个人技能树',
  analyze: 'AI 分析',
  reanalyze: 'AI 重新分析',
  analyzing: '分析中…',
  aiChip: 'AI {confirmed}/{total}',
  aiChipTitle: '{model} · 还有 {pending} 条待确认',
  aiHint: '将该记录发送给已配置的模型，提取技能与证据',
  confirmText: '确认删除这条记录？',
  confirmYes: '删除',
  confirmCancel: '取消',
  errorEmpty: '请至少输入 1 个字符后再保存。',
  errorTooLong: '记录内容不能超过 3000 个字符。',
  errorQuota: '浏览器本地存储已满，请先导出备份，再删除旧记录。',
  errorUnavailable: '当前浏览器禁止本地存储，记录无法保存。',
  errorInvalid: '记录校验未通过，请检查内容与类型。',
  toastSaved: '成长记录已保存。',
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

interface GrowthRefs {
  form: HTMLFormElement;
  textarea: HTMLTextAreaElement;
  counter: HTMLElement;
  error: HTMLElement;
  save: HTMLButtonElement;
  typeInputs: Map<GrowthCategory, HTMLInputElement>;
  timeline: HTMLOListElement;
  empty: HTMLElement;
  count: HTMLElement;
  statusCount: HTMLElement;
  statusSaved: HTMLElement;
  exportButton: HTMLButtonElement;
  warning: HTMLElement;
  entryLink: HTMLAnchorElement | null;
}

class GrowthView {
  private readonly root: HTMLElement;
  private readonly repository: LocalGrowthRepository;
  private readonly refs: GrowthRefs;
  private records: GrowthRecord[] = [];
  private loadResult: GrowthLoadResult = { records: [], status: 'empty', dropped: 0 };
  private pendingDeleteId: string | null = null;
  private analysisSummaries = new Map<string, GrowthAnalysisSummary>();
  private analyzingIds = new Set<string>();
  private selectedCategory: GrowthCategory = 'learning';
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

    const field = element('label', 'growth-field');
    const fieldLabel = element('span', 'sr-only');
    fieldLabel.dataset.growth = 'contentLabel';
    const textarea = element('textarea', 'growth-content');
    textarea.id = 'growthContent';
    textarea.rows = 6;
    textarea.maxLength = GROWTH_CONTENT_MAX_LENGTH;
    textarea.spellcheck = false;
    field.append(fieldLabel, textarea);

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
    form.append(formHead, field, types, foot, hint);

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
    const storageRow = row('statusStorage', 'localStorage');
    const keyRow = row('statusKey', GROWTH_STORAGE_KEY);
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
    block.append(timelineHead, timeline, empty);

    root.replaceChildren(head, board, warning, block);

    return {
      form,
      textarea,
      counter,
      error,
      save,
      typeInputs,
      timeline,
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
      if (!this.refs.error.hidden) this.showError(null);
    });
    this.refs.typeInputs.forEach((input, category) => {
      input.addEventListener('change', () => {
        if (input.checked) this.selectedCategory = category;
      });
    });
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
    this.refs.textarea.placeholder = dictionary.placeholder;
    this.refs.textarea.setAttribute('aria-label', dictionary.contentLabel);
    this.refs.typeInputs.forEach((input, category) => {
      const label = input.parentElement?.querySelector<HTMLElement>('.growth-type-label');
      if (label) label.textContent = categoryLabels[getLocale()][category];
    });
    if (this.refs.entryLink) {
      const entryLabel = this.refs.entryLink.querySelector<HTMLElement>('[data-growth="entry"]');
      if (entryLabel) entryLabel.textContent = dictionary.entry;
      this.refs.entryLink.setAttribute('aria-label', dictionary.entry);
    }
    this.updateCounter();
    this.renderTimeline();
    this.renderStorageState();
  }

  private async refresh(): Promise<void> {
    const result = await this.repository.load();
    this.loadResult = result;
    this.records = result.records;
    this.renderTimeline();
    this.renderStorageState();
    document.dispatchEvent(new CustomEvent('pegs:growth-changed'));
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

  private renderTimeline(): void {
    this.refs.timeline.replaceChildren(...this.records.map(record => this.recordNode(record)));
    this.refs.timeline.hidden = this.records.length === 0;
    this.refs.empty.hidden = this.records.length > 0;
    this.refs.count.textContent = fill(text('count'), { count: this.records.length });
  }

  private recordNode(record: GrowthRecord): HTMLLIElement {
    const item = element('li', 'growth-record');
    item.dataset.id = record.id;

    const created = new Date(record.createdAt);
    const time = element('time', 'growth-record-time');
    time.dateTime = record.createdAt;
    time.title = new Intl.DateTimeFormat(getLocale() === 'zh' ? 'zh-CN' : 'en-GB', {
      dateStyle: 'full',
      timeStyle: 'short'
    }).format(created);
    time.append(
      element('b', undefined, `${pad(created.getMonth() + 1)}.${pad(created.getDate())}`),
      element('span', 'growth-record-clock', formatClock(record.createdAt)),
      element('small', undefined, String(created.getFullYear()))
    );

    const body = element('div', 'growth-record-body');
    const meta = element('div', 'growth-record-meta');
    const metaLeft = element('div', 'growth-record-meta-left');
    const tag = element('span', 'growth-tag', categoryLabels[getLocale()][record.category]);
    tag.dataset.category = record.category;
    metaLeft.append(tag);
    const summary = this.analysisSummaries.get(record.id);
    if (summary) {
      const chip = element('span', 'growth-ai-chip', fill(text('aiChip'), { confirmed: summary.confirmed, total: summary.findings }));
      chip.title = fill(text('aiChipTitle'), { model: summary.model, pending: summary.pending });
      metaLeft.append(chip);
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
      const analyze = element('button', 'growth-analyze', running ? text('analyzing') : summary ? text('reanalyze') : text('analyze'));
      analyze.type = 'button';
      analyze.dataset.action = 'analyze';
      analyze.disabled = running;
      analyze.title = text('aiHint');
      analyze.setAttribute('aria-busy', String(running));
      const skills = element('button', 'growth-skills', text('skills'));
      skills.type = 'button';
      skills.dataset.action = 'skills';
      skills.title = text('skillsHint');
      const remove = element('button', 'growth-delete', text('delete'));
      remove.type = 'button';
      remove.dataset.action = 'delete';
      actions.append(skills, analyze, remove);
    }

    meta.append(metaLeft, actions);
    const content = element('p', 'growth-record-text', record.content);
    body.append(meta, content);
    item.append(time, body);
    return item;
  }

  private async handleTimelineClick(event: MouseEvent): Promise<void> {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    const id = target.closest<HTMLElement>('.growth-record')?.dataset.id;
    if (!action || !id) return;

    if (action === 'skills') {
      const record = this.records.find(item => item.id === id);
      if (!record) return;
      document.dispatchEvent(
        new CustomEvent('pegs:extract-skills', {
          detail: { recordId: record.id, content: record.content, createdAt: record.createdAt, category: record.category }
        })
      );
      return;
    }
    if (action === 'analyze') {
      const record = this.records.find(item => item.id === id);
      if (!record) return;
      document.dispatchEvent(
        new CustomEvent('pegs:analyze-record', {
          detail: { recordId: record.id, content: record.content, category: record.category, createdAt: record.createdAt }
        })
      );
      return;
    }
    if (action === 'delete') {
      this.pendingDeleteId = id;
      this.renderTimeline();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${id}"] [data-action="confirm"]`)?.focus();
      return;
    }
    if (action === 'cancel') {
      this.pendingDeleteId = null;
      this.renderTimeline();
      this.refs.timeline.querySelector<HTMLElement>(`[data-id="${id}"] [data-action="delete"]`)?.focus();
      return;
    }
    if (action !== 'confirm') return;

    try {
      await this.repository.remove(id);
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

  private async handleSubmit(): Promise<void> {
    const value = this.refs.textarea.value;
    const check = validateGrowthContent(value);
    if (!check.ok) {
      this.showError(check.reason === 'too-long' ? text('errorTooLong') : text('errorEmpty'));
      this.refs.textarea.focus();
      return;
    }

    this.showError(null);
    this.refs.save.disabled = true;
    try {
      await this.repository.create({ content: value, category: this.selectedCategory });
      this.refs.textarea.value = '';
      this.savedAt = new Date().toISOString();
      this.updateCounter();
      await this.refresh();
      this.dispatchToast(text('toastSaved'));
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
      length >= GROWTH_CONTENT_MAX_LENGTH ? 'limit' : length > GROWTH_CONTENT_MAX_LENGTH * 0.9 ? 'near' : 'ok';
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
