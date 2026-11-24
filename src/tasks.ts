/**
 * PEGS · Long-Term Task Management UI (V0.7.1)
 *
 * Three main workspaces under `#tasks`:
 *   1. Task List   — quick create, edit, status transitions, filters, search, trash
 *   2. Archive     — year-month browsing, search, detail/event history, restore
 *   3. Statistics  — overview KPIs, period completions, W/M/Y trends, full history
 */

import { getLocale, type Locale } from './i18n.js';
import {
  TASK_STATUSES,
  TaskValidationError,
  computeTaskStats,
  filterActiveTasks,
  filterArchivedTasks,
  getTaskEvents,
  groupArchivedByYearMonth,
  localDateKey,
  type Task,
  type TaskEvent,
  type TaskEventType,
  type TaskFilterOptions,
  type TaskStatus,
  type TaskTrendPoint,
  type TasksState
} from '../shared/tasks.js';
import { LocalTasksRepository } from './tasks-store.js';

const PAGE_SIZE = 50;

const copyEn = {
  entry: 'TASKS',
  eyebrow: 'TASKS / LONG-TERM EXECUTION',
  title: 'Tasks & Execution',
  intro:
    'Record daily and long-term tasks, track completion times, archive history by month and year, and inspect real statistics. Stored atomically in local PEGS data files.',
  exportJson: 'EXPORT JSON',
  importJson: 'IMPORT JSON',
  tabList: 'TASK LIST',
  tabArchive: 'ARCHIVE',
  tabStats: 'STATISTICS',
  tabTrash: 'TRASH',
  summaryTodo: 'TODO',
  summaryProgress: 'IN PROGRESS',
  summaryDone: 'COMPLETED',
  summaryArchived: 'ARCHIVED',
  summaryTrash: 'TRASH',
  composerLabel: 'NEW TASK',
  titlePlaceholder: 'Task title (required)…',
  descPlaceholder: 'Notes or details (optional)…',
  dueLabel: 'DUE DATE',
  statusLabel: 'INITIAL STATUS',
  addBtn: 'ADD TASK',
  addingBtn: 'SAVING…',
  titleRequired: 'Please enter a task title.',
  searchPlaceholder: 'Search title or notes…',
  statusAll: 'ALL',
  statusTodo: 'TODO',
  statusInProgress: 'IN PROGRESS',
  statusDone: 'DONE',
  statusCancelled: 'CANCELLED',
  dateAll: 'All dates',
  dateHasDue: 'Has due date',
  dateToday: 'Due today',
  dateOverdue: 'Overdue',
  dateRange: 'Created date range',
  dateFrom: 'From',
  dateTo: 'To',
  showingCount: 'Showing {shown} / {total}',
  pagePrev: 'PREV',
  pageNext: 'NEXT',
  pageInfo: 'Page {page} / {pages}',
  emptyListTitle: 'No matching tasks',
  emptyListBody: 'Create a task above or adjust your status/date/keyword filters.',
  startAction: 'START',
  completeAction: 'COMPLETE',
  reopenAction: 'REOPEN',
  todoAction: 'MOVE TO TODO',
  cancelAction: 'CANCEL',
  editAction: 'EDIT',
  archiveAction: 'ARCHIVE',
  deleteAction: 'DELETE',
  saveEdit: 'SAVE',
  cancelEdit: 'CANCEL',
  historyToggle: 'HISTORY ({count})',
  unarchiveAction: 'RESTORE TO LIST',
  restoreAction: 'RESTORE',
  permDeleteAction: 'DELETE FOREVER',
  permConfirmPrompt: 'Permanently delete? Cannot be undone.',
  permConfirmYes: 'CONFIRM DELETE',
  permConfirmNo: 'KEEP',
  dueTag: 'DUE {date}',
  overdueTag: 'OVERDUE · DUE {date}',
  createdMeta: 'Created {time}',
  updatedMeta: 'Updated {time}',
  completedMeta: 'Completed {time}',
  archivedMeta: 'Archived {time}',
  deletedMeta: 'Deleted {time}',
  archiveNotice: 'Archived tasks are kept permanently without auto-expiry and remain included in historical statistics.',
  archiveAllMonths: 'All months ({count})',
  emptyArchiveTitle: 'No archived tasks',
  emptyArchiveBody: 'Archive completed, pending, or cancelled tasks from the Task List to browse them by month and year.',
  emptyTrashTitle: 'Trash is empty',
  emptyTrashBody: 'Deleted tasks land here first so you can restore them anytime.',
  trashNotice: 'Soft-deleted tasks are excluded from completion stats. Only confirmed permanent deletion removes a task forever.',
  kpiTodo: 'ACTIVE TODO',
  kpiProgress: 'ACTIVE IN PROGRESS',
  kpiCreated: 'TOTAL CREATED',
  kpiCompleted: 'TOTAL COMPLETED',
  kpiWeek: 'THIS WEEK',
  kpiMonth: 'THIS MONTH',
  kpiYear: 'THIS YEAR',
  kpiRate: 'COMPLETION RATE',
  sepArchived: 'ARCHIVED TASKS',
  sepArchivedSub: '{done} completed · {other} non-done',
  sepCancelled: 'CANCELLED TASKS',
  sepCancelledSub: 'Separated from completion denominator',
  sepTrash: 'IN TRASH',
  sepTrashSub: 'Excluded from statistics',
  sepEvents: 'AUDIT EVENTS',
  sepEventsSub: 'State transition trail',
  trendTitle: 'Completion Trend',
  trendWeekly: 'WEEKLY (12W)',
  trendMonthly: 'MONTHLY (12M)',
  trendYearly: 'YEARLY (ALL)',
  legendCompleted: 'Completed',
  legendCreated: 'Created',
  historyTitle: 'Full-History Breakdown',
  colYear: 'YEAR',
  colCreated: 'CREATED',
  colCompleted: 'COMPLETED',
  colCancelled: 'CANCELLED',
  colArchived: 'ARCHIVED',
  colRate: 'RATE',
  totalRow: 'ALL HISTORY',
  methodologyTitle: 'Accounting Rules',
  methodologyBody:
    'Statistics are computed directly from non-deleted tasks (active + archived). Period completions use each task’s authoritative completedAt timestamp, so archiving, double-clicking, or reopening/re-completing never creates duplicate counts. Cancelled and trashed tasks are tracked separately.',
  toastCreated: 'Task created.',
  toastUpdated: 'Task updated.',
  toastCompleted: 'Task completed.',
  toastReopened: 'Task reopened.',
  toastCancelled: 'Task cancelled.',
  toastArchived: 'Task archived.',
  toastUnarchived: 'Task restored from archive.',
  toastDeleted: 'Task moved to Trash.',
  toastRestored: 'Task restored.',
  toastPermDeleted: 'Task permanently deleted.',
  toastExported: 'Tasks exported ({count} tasks).',
  toastImported: 'Import done: {added} added, {updated} updated, {skipped} skipped.',
  toastImportInvalid: 'Could not import JSON: {detail}',
  evCreated: 'Created',
  evUpdated: 'Edited',
  evStatus: 'Status changed',
  evCompleted: 'Completed',
  evReopened: 'Reopened',
  evCancelled: 'Cancelled',
  evArchived: 'Archived',
  evUnarchived: 'Unarchived',
  evDeleted: 'Moved to Trash',
  evRestored: 'Restored'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  entry: '任务',
  eyebrow: '任务管理 / 长期计划与执行',
  title: '任务与执行',
  intro: '记录日常与长期任务，追踪准确完成时间，按年月浏览历史归档，并基于真实任务与状态历史计算长期统计。数据原子写入本机 PEGS 存储。',
  exportJson: '导出 JSON',
  importJson: '导入 JSON',
  tabList: '任务列表',
  tabArchive: '历史归档',
  tabStats: '任务统计',
  tabTrash: '回收站',
  summaryTodo: '待办',
  summaryProgress: '进行中',
  summaryDone: '已完成',
  summaryArchived: '已归档',
  summaryTrash: '回收站',
  composerLabel: '新建任务',
  titlePlaceholder: '输入任务标题（必填）…',
  descPlaceholder: '备注说明（可选）…',
  dueLabel: '截止日期（可选）',
  statusLabel: '初始状态',
  addBtn: '添加任务',
  addingBtn: '保存中…',
  titleRequired: '请先输入任务标题。',
  searchPlaceholder: '搜索任务标题或备注…',
  statusAll: '全部状态',
  statusTodo: '待办',
  statusInProgress: '进行中',
  statusDone: '已完成',
  statusCancelled: '已取消',
  dateAll: '全部日期',
  dateHasDue: '有截止日期',
  dateToday: '今天截止',
  dateOverdue: '已逾期',
  dateRange: '按创建日期范围',
  dateFrom: '开始',
  dateTo: '结束',
  showingCount: '显示 {shown} / {total} 条',
  pagePrev: '上一页',
  pageNext: '下一页',
  pageInfo: '第 {page} / {pages} 页',
  emptyListTitle: '暂无符合条件的任务',
  emptyListBody: '可以在上方快速创建任务，或调整状态、日期与关键词筛选。',
  startAction: '开始',
  completeAction: '完成',
  reopenAction: '重新打开',
  todoAction: '退回待办',
  cancelAction: '取消任务',
  editAction: '编辑',
  archiveAction: '归档',
  deleteAction: '删除',
  saveEdit: '保存修改',
  cancelEdit: '取消',
  historyToggle: '状态历史 ({count})',
  unarchiveAction: '恢复到任务列表',
  restoreAction: '恢复',
  permDeleteAction: '永久删除',
  permConfirmPrompt: '确认永久删除？此操作不可恢复。',
  permConfirmYes: '确认永久删除',
  permConfirmNo: '保留',
  dueTag: '截止 {date}',
  overdueTag: '已逾期 · 截止 {date}',
  createdMeta: '创建于 {time}',
  updatedMeta: '更新于 {time}',
  completedMeta: '完成于 {time}',
  archivedMeta: '归档于 {time}',
  deletedMeta: '删除于 {time}',
  archiveNotice: '历史归档永久保存，不会因年份较久、数量增多或版本升级而自动清理；归档任务仍完整计入历史统计，且不改变原完成时间。',
  archiveAllMonths: '全部年月 ({count})',
  emptyArchiveTitle: '历史归档为空',
  emptyArchiveBody: '在任务列表中点击「归档」，即可把已完成、未完成或已取消的任务按年月归档保存。',
  emptyTrashTitle: '回收站为空',
  emptyTrashBody: '删除的任务会先进入回收站，可随时恢复。',
  trashNotice: '回收站任务已采用软删除，不计入完成统计；只有经过二次确认的永久删除才会彻底移除。',
  kpiTodo: '当前待办',
  kpiProgress: '当前进行中',
  kpiCreated: '累计创建任务',
  kpiCompleted: '累计已完成',
  kpiWeek: '本周完成',
  kpiMonth: '本月完成',
  kpiYear: '本年完成',
  kpiRate: '总体完成占比',
  sepArchived: '历史归档任务',
  sepArchivedSub: '其中已完成 {done} · 非完成 {other}',
  sepCancelled: '已取消任务',
  sepCancelledSub: '与正常完成任务分开统计',
  sepTrash: '回收站任务',
  sepTrashSub: '不计入累计与完成占比',
  sepEvents: '状态变更事件',
  sepEventsSub: '审计与统计追溯记录',
  trendTitle: '完成趋势',
  trendWeekly: '周趋势（近12周）',
  trendMonthly: '月趋势（近12月）',
  trendYearly: '年趋势（全部年份）',
  legendCompleted: '已完成',
  legendCreated: '新创建',
  historyTitle: '全历史统计（按年份）',
  colYear: '年份',
  colCreated: '累计创建',
  colCompleted: '已完成',
  colCancelled: '已取消',
  colArchived: '已归档',
  colRate: '完成占比',
  totalRow: '全历史合计',
  methodologyTitle: '统计口径说明',
  methodologyBody:
    '统计直接从真实任务与状态历史计算：包含当前任务与历史归档任务，不包含回收站任务；总体完成占比 = 累计已完成 ÷ (累计创建 − 已取消)；期间完成数依据任务实际完成时间（completedAt），重复点击完成、归档或重新打开后再完成均不会重复计数。',
  toastCreated: '任务已创建。',
  toastUpdated: '任务已更新。',
  toastCompleted: '任务已完成。',
  toastReopened: '任务已重新打开。',
  toastCancelled: '任务已取消。',
  toastArchived: '任务已移入历史归档。',
  toastUnarchived: '任务已从归档恢复。',
  toastDeleted: '任务已移入回收站。',
  toastRestored: '任务已恢复。',
  toastPermDeleted: '任务已永久删除。',
  toastExported: '已导出任务备份（共 {count} 条）。',
  toastImported: '导入完成：新增 {added} 条，更新 {updated} 条，跳过重复 {skipped} 条。',
  toastImportInvalid: '导入失败：{detail}',
  evCreated: '创建任务',
  evUpdated: '编辑内容',
  evStatus: '变更状态',
  evCompleted: '完成任务',
  evReopened: '重新打开',
  evCancelled: '取消任务',
  evArchived: '移入归档',
  evUnarchived: '取消归档',
  evDeleted: '移入回收站',
  evRestored: '从回收站恢复'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};

const statusKeyMap: Record<TaskStatus, CopyKey> = {
  todo: 'statusTodo',
  in_progress: 'statusInProgress',
  done: 'statusDone',
  cancelled: 'statusCancelled'
};

const eventKeyMap: Record<TaskEventType, CopyKey> = {
  created: 'evCreated',
  updated: 'evUpdated',
  status_changed: 'evStatus',
  completed: 'evCompleted',
  reopened: 'evReopened',
  cancelled: 'evCancelled',
  archived: 'evArchived',
  unarchived: 'evUnarchived',
  deleted: 'evDeleted',
  restored: 'evRestored'
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLocalDateTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatLocalDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

function toInputDate(iso: string | null): string {
  if (!iso) return '';
  return localDateKey(iso);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  content?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function notifyToast(message: string): void {
  document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: message }));
}

type TasksTab = 'list' | 'archive' | 'stats' | 'trash';
type TrendPeriod = 'weekly' | 'monthly' | 'yearly';

class TasksView {
  private readonly section: HTMLElement;
  private readonly repo = new LocalTasksRepository();
  private state: TasksState = { version: 1, tasks: [], events: [], updatedAt: new Date().toISOString() };
  private activeTab: TasksTab = 'list';
  private listStatusFilter: TaskStatus | 'all' = 'all';
  private listDateMode: NonNullable<TaskFilterOptions['dateMode']> = 'all';
  private listDateFrom = '';
  private listDateTo = '';
  private listQuery = '';
  private listPage = 1;

  private archiveMonth = 'all';
  private archiveStatus: TaskStatus | 'all' = 'all';
  private archiveQuery = '';
  private archivePage = 1;

  private trendPeriod: TrendPeriod = 'monthly';
  private editingTaskId: string | null = null;
  private expandedHistoryIds = new Set<string>();
  private confirmPermDeleteId: string | null = null;
  private submitting = false;

  private navLabel: HTMLElement | null = document.querySelector('#tasksEntryLabel');

  constructor(section: HTMLElement) {
    this.section = section;
    this.bindGlobalEvents();
    this.syncNavLabel();
    void this.reload();
  }

  private bindGlobalEvents(): void {
    document.addEventListener('pegs:tasks-changed', () => void this.reload());
    document.addEventListener('devtree:localechange', () => {
      this.syncNavLabel();
      this.render();
    });
    window.addEventListener('storage', event => {
      if (event.key === null || event.key === 'pegs.tasks.v1') void this.reload();
    });
  }

  private syncNavLabel(): void {
    if (this.navLabel) this.navLabel.textContent = text('entry');
  }

  private async reload(): Promise<void> {
    const loaded = await this.repo.load();
    this.state = loaded.state;
    this.render();
  }

  private async runMutation(
    fn: () => Promise<{ state: TasksState; changed?: boolean }>,
    toastKey?: CopyKey
  ): Promise<void> {
    try {
      const result = await fn();
      this.state = result.state;
      this.render();
      if (toastKey && result.changed !== false) {
        notifyToast(text(toastKey));
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Operation failed.';
      notifyToast(msg);
    }
  }

  private render(): void {
    const stats = computeTaskStats(this.state);
    const root = el('div', 'tk-shell');

    // Header
    const head = el('div', 'tk-head');
    const headLeft = el('div');
    const eyebrow = el('p', 'eyebrow', text('eyebrow'));
    const h2 = el('h2', undefined, text('title'));
    h2.id = 'tasksTitle';
    const intro = el('p', 'tk-intro', text('intro'));
    headLeft.append(eyebrow, h2, intro);

    const headActions = el('div', 'tk-head-actions');
    const exportBtn = el('button', 'tk-outline-btn', text('exportJson'));
    exportBtn.type = 'button';
    exportBtn.id = 'tasksExportBtn';
    exportBtn.addEventListener('click', () => void this.handleExport());

    const importLabel = el('label', 'tk-outline-btn tk-import-label');
    importLabel.append(document.createTextNode(text('importJson')));
    const importInput = el('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.className = 'sr-only';
    importInput.id = 'tasksImportInput';
    importInput.addEventListener('change', () => void this.handleImport(importInput));
    importLabel.append(importInput);

    headActions.append(exportBtn, importLabel);
    head.append(headLeft, headActions);

    // Top summary strip
    const summary = el('div', 'tk-summary');
    const makeChip = (label: string, value: number, accent?: string) => {
      const box = el('div', 'tk-summary-item');
      if (accent) box.dataset.accent = accent;
      box.append(el('b', undefined, String(value)), el('span', undefined, label));
      return box;
    };
    summary.append(
      makeChip(text('summaryTodo'), stats.activeTodoCount, 'todo'),
      makeChip(text('summaryProgress'), stats.activeInProgressCount, 'progress'),
      makeChip(text('summaryDone'), stats.totalCompletedCount, 'done'),
      makeChip(text('summaryArchived'), stats.archivedTotalCount),
      makeChip(text('summaryTrash'), stats.deletedCount)
    );

    // Tab switcher
    const tabs = el('div', 'tk-tabs');
    tabs.setAttribute('role', 'tablist');
    const tabItems: Array<{ id: TasksTab; label: string }> = [
      { id: 'list', label: `${text('tabList')} (${stats.activeTodoCount + stats.activeInProgressCount + stats.activeDoneCount + stats.activeCancelledCount})` },
      { id: 'archive', label: `${text('tabArchive')} (${stats.archivedTotalCount})` },
      { id: 'stats', label: text('tabStats') },
      { id: 'trash', label: `${text('tabTrash')} (${stats.deletedCount})` }
    ];
    for (const item of tabItems) {
      const btn = el('button', 'tk-tab', item.label);
      btn.type = 'button';
      btn.dataset.tab = item.id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(this.activeTab === item.id));
      if (this.activeTab === item.id) btn.classList.add('active');
      btn.addEventListener('click', () => {
        this.activeTab = item.id;
        this.editingTaskId = null;
        this.confirmPermDeleteId = null;
        this.render();
      });
      tabs.append(btn);
    }

    const body = el('div', 'tk-body');
    if (this.activeTab === 'list') body.append(this.renderListView());
    else if (this.activeTab === 'archive') body.append(this.renderArchiveView());
    else if (this.activeTab === 'stats') body.append(this.renderStatsView());
    else body.append(this.renderTrashView());

    root.append(head, summary, tabs, body);
    this.section.replaceChildren(root);
  }

  /* ---------------- View 1: Task List ---------------- */

  private renderListView(): HTMLElement {
    const wrap = el('div', 'tk-list-view');

    // Quick Create Composer
    const form = el('form', 'tk-composer');
    form.id = 'taskComposerForm';
    const composerHead = el('div', 'tk-composer-head');
    composerHead.append(el('span', undefined, text('composerLabel')));

    const titleInput = el('input', 'tk-input tk-title-input');
    titleInput.id = 'taskTitleInput';
    titleInput.placeholder = text('titlePlaceholder');
    titleInput.maxLength = 200;
    titleInput.required = true;

    const descInput = el('textarea', 'tk-input tk-desc-input');
    descInput.id = 'taskDescInput';
    descInput.placeholder = text('descPlaceholder');
    descInput.rows = 2;
    descInput.maxLength = 8000;

    const metaRow = el('div', 'tk-composer-meta');
    const dueField = el('label', 'tk-field');
    dueField.append(el('span', undefined, text('dueLabel')));
    const dueInput = el('input', 'tk-input');
    dueInput.type = 'date';
    dueInput.id = 'taskDueInput';
    dueField.append(dueInput);

    const statusField = el('label', 'tk-field');
    statusField.append(el('span', undefined, text('statusLabel')));
    const statusSelect = el('select', 'tk-input');
    statusSelect.id = 'taskStatusInput';
    for (const s of ['todo', 'in_progress'] as TaskStatus[]) {
      const opt = el('option', undefined, text(statusKeyMap[s]));
      opt.value = s;
      statusSelect.append(opt);
    }
    statusField.append(statusSelect);

    const submitBtn = el('button', 'tk-primary-btn', text('addBtn'));
    submitBtn.type = 'submit';
    submitBtn.id = 'taskSubmitBtn';

    const errMsg = el('p', 'tk-error');
    errMsg.hidden = true;

    metaRow.append(dueField, statusField, submitBtn);
    form.append(composerHead, titleInput, descInput, metaRow, errMsg);

    form.addEventListener('submit', event => {
      event.preventDefault();
      if (this.submitting) return;
      const title = titleInput.value.trim();
      if (!title) {
        errMsg.textContent = text('titleRequired');
        errMsg.hidden = false;
        titleInput.focus();
        return;
      }
      errMsg.hidden = true;
      this.submitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = text('addingBtn');
      void this.repo
        .create({
          title,
          description: descInput.value,
          dueAt: dueInput.value || null,
          status: (statusSelect.value as TaskStatus) || 'todo'
        })
        .then(result => {
          this.state = result.state;
          this.listPage = 1;
          notifyToast(text('toastCreated'));
          this.render();
        })
        .catch(error => {
          errMsg.textContent = error instanceof Error ? error.message : text('titleRequired');
          errMsg.hidden = false;
        })
        .finally(() => {
          this.submitting = false;
        });
    });

    // Toolbar
    const toolbar = el('div', 'tk-toolbar');
    const searchInput = el('input', 'tk-search');
    searchInput.id = 'taskSearchInput';
    searchInput.type = 'search';
    searchInput.placeholder = text('searchPlaceholder');
    searchInput.value = this.listQuery;
    searchInput.addEventListener('input', () => {
      this.listQuery = searchInput.value;
      this.listPage = 1;
      this.refreshListBodyOnly();
    });

    const statusPills = el('div', 'tk-pills');
    for (const key of ['all', ...TASK_STATUSES] as Array<TaskStatus | 'all'>) {
      const btn = el('button', 'tk-pill', key === 'all' ? text('statusAll') : text(statusKeyMap[key]));
      btn.type = 'button';
      btn.dataset.statusFilter = key;
      btn.setAttribute('aria-pressed', String(this.listStatusFilter === key));
      btn.addEventListener('click', () => {
        this.listStatusFilter = key;
        this.listPage = 1;
        this.render();
      });
      statusPills.append(btn);
    }

    const dateSelect = el('select', 'tk-select');
    dateSelect.id = 'taskDateModeSelect';
    const dateOptions: Array<{ value: NonNullable<TaskFilterOptions['dateMode']>; label: string }> = [
      { value: 'all', label: text('dateAll') },
      { value: 'has_due', label: text('dateHasDue') },
      { value: 'due_today', label: text('dateToday') },
      { value: 'overdue', label: text('dateOverdue') },
      { value: 'created_range', label: text('dateRange') }
    ];
    for (const item of dateOptions) {
      const opt = el('option', undefined, item.label);
      opt.value = item.value;
      if (this.listDateMode === item.value) opt.selected = true;
      dateSelect.append(opt);
    }
    dateSelect.addEventListener('change', () => {
      this.listDateMode = dateSelect.value as NonNullable<TaskFilterOptions['dateMode']>;
      this.listPage = 1;
      this.render();
    });

    toolbar.append(searchInput, statusPills, dateSelect);

    if (this.listDateMode === 'created_range') {
      const rangeBox = el('div', 'tk-date-range');
      const fromLbl = el('label');
      fromLbl.append(el('span', undefined, text('dateFrom')));
      const fromInput = el('input');
      fromInput.type = 'date';
      fromInput.value = this.listDateFrom;
      fromInput.addEventListener('change', () => {
        this.listDateFrom = fromInput.value;
        this.listPage = 1;
        this.refreshListBodyOnly();
      });
      fromLbl.append(fromInput);

      const toLbl = el('label');
      toLbl.append(el('span', undefined, text('dateTo')));
      const toInput = el('input');
      toInput.type = 'date';
      toInput.value = this.listDateTo;
      toInput.addEventListener('change', () => {
        this.listDateTo = toInput.value;
        this.listPage = 1;
        this.refreshListBodyOnly();
      });
      toLbl.append(toInput);

      rangeBox.append(fromLbl, toLbl);
      toolbar.append(rangeBox);
    }

    const listHost = el('div', 'tk-list-host');
    listHost.id = 'taskListHost';
    this.populateListHost(listHost);

    wrap.append(form, toolbar, listHost);
    return wrap;
  }

  private refreshListBodyOnly(): void {
    const host = this.section.querySelector<HTMLElement>('#taskListHost');
    if (host) this.populateListHost(host);
  }

  private populateListHost(host: HTMLElement): void {
    const filtered = filterActiveTasks(this.state.tasks, {
      status: this.listStatusFilter,
      dateMode: this.listDateMode,
      dateFrom: this.listDateFrom,
      dateTo: this.listDateTo,
      query: this.listQuery
    });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (this.listPage > totalPages) this.listPage = totalPages;
    const start = (this.listPage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    const countBar = el(
      'div',
      'tk-count-bar',
      fill(text('showingCount'), { shown: pageItems.length, total })
    );

    if (pageItems.length === 0) {
      const empty = el('div', 'tk-empty');
      empty.append(el('b', undefined, text('emptyListTitle')), el('p', undefined, text('emptyListBody')));
      host.replaceChildren(countBar, empty);
      return;
    }

    const list = el('ul', 'tk-cards');
    for (const task of pageItems) {
      list.append(this.renderTaskCard(task, 'list'));
    }

    const children: HTMLElement[] = [countBar, list];
    if (totalPages > 1) {
      children.push(
        this.renderPagination(this.listPage, totalPages, next => {
          this.listPage = next;
          this.populateListHost(host);
        })
      );
    }
    host.replaceChildren(...children);
  }

  private renderTaskCard(task: Task, mode: 'list' | 'archive' | 'trash'): HTMLElement {
    const li = el('li', 'tk-card');
    li.dataset.status = task.status;
    li.dataset.taskId = task.id;

    if (mode === 'list' && this.editingTaskId === task.id) {
      li.append(this.renderEditForm(task));
      return li;
    }

    const top = el('div', 'tk-card-top');
    const left = el('div', 'tk-card-badges');
    const badge = el('span', 'tk-status-badge', text(statusKeyMap[task.status]));
    badge.dataset.status = task.status;
    left.append(badge);

    if (task.dueAt) {
      const overdue =
        task.status !== 'done' && task.status !== 'cancelled' && Date.parse(task.dueAt) < Date.now();
      const dueBadge = el(
        'span',
        overdue ? 'tk-due-badge overdue' : 'tk-due-badge',
        fill(text(overdue ? 'overdueTag' : 'dueTag'), { date: formatLocalDate(task.dueAt) })
      );
      left.append(dueBadge);
    }

    const actions = el('div', 'tk-card-actions');
    if (mode === 'list') {
      if (task.status === 'todo') {
        actions.append(
          this.actionBtn(text('startAction'), 'accent', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'in_progress'), 'toastUpdated')
          ),
          this.actionBtn(text('completeAction'), 'primary', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'done'), 'toastCompleted')
          )
        );
      } else if (task.status === 'in_progress') {
        actions.append(
          this.actionBtn(text('completeAction'), 'primary', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'done'), 'toastCompleted')
          ),
          this.actionBtn(text('todoAction'), 'ghost', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'todo'), 'toastUpdated')
          )
        );
      } else {
        actions.append(
          this.actionBtn(text('reopenAction'), 'accent', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'todo'), 'toastReopened')
          )
        );
      }

      actions.append(
        this.actionBtn(text('editAction'), 'ghost', () => {
          this.editingTaskId = task.id;
          this.render();
        }),
        this.actionBtn(text('archiveAction'), 'ghost', () =>
          void this.runMutation(() => this.repo.archive(task.id), 'toastArchived')
        )
      );

      if (task.status === 'todo' || task.status === 'in_progress') {
        actions.append(
          this.actionBtn(text('cancelAction'), 'ghost', () =>
            void this.runMutation(() => this.repo.setStatus(task.id, 'cancelled'), 'toastCancelled')
          )
        );
      }

      actions.append(
        this.actionBtn(text('deleteAction'), 'danger', () =>
          void this.runMutation(() => this.repo.softDelete(task.id), 'toastDeleted')
        )
      );
    } else if (mode === 'archive') {
      actions.append(
        this.actionBtn(text('unarchiveAction'), 'accent', () =>
          void this.runMutation(() => this.repo.unarchive(task.id), 'toastUnarchived')
        ),
        this.actionBtn(text('deleteAction'), 'danger', () =>
          void this.runMutation(() => this.repo.softDelete(task.id), 'toastDeleted')
        )
      );
    } else {
      if (this.confirmPermDeleteId === task.id) {
        actions.append(
          el('span', 'tk-confirm-label', text('permConfirmPrompt')),
          this.actionBtn(text('permConfirmYes'), 'danger-solid', () => {
            this.confirmPermDeleteId = null;
            void this.runMutation(() => this.repo.permanentlyDelete(task.id), 'toastPermDeleted');
          }),
          this.actionBtn(text('permConfirmNo'), 'ghost', () => {
            this.confirmPermDeleteId = null;
            this.render();
          })
        );
      } else {
        actions.append(
          this.actionBtn(text('restoreAction'), 'accent', () =>
            void this.runMutation(() => this.repo.restore(task.id), 'toastRestored')
          ),
          this.actionBtn(text('permDeleteAction'), 'danger', () => {
            this.confirmPermDeleteId = task.id;
            this.render();
          })
        );
      }
    }

    top.append(left, actions);

    const titleEl = el('h4', 'tk-card-title', task.title);
    li.append(top, titleEl);

    if (task.description) {
      li.append(el('p', 'tk-card-desc', task.description));
    }

    const meta = el('div', 'tk-card-meta');
    meta.append(el('span', undefined, fill(text('createdMeta'), { time: formatLocalDateTime(task.createdAt) })));
    if (task.completedAt) {
      meta.append(el('span', 'tk-meta-done', fill(text('completedMeta'), { time: formatLocalDateTime(task.completedAt) })));
    }
    if (task.archivedAt) {
      meta.append(el('span', undefined, fill(text('archivedMeta'), { time: formatLocalDateTime(task.archivedAt) })));
    }
    if (task.deletedAt) {
      meta.append(el('span', undefined, fill(text('deletedMeta'), { time: formatLocalDateTime(task.deletedAt) })));
    }

    const events = getTaskEvents(this.state, task.id);
    const historyBtn = el(
      'button',
      'tk-history-toggle',
      fill(text('historyToggle'), { count: events.length })
    );
    historyBtn.type = 'button';
    historyBtn.addEventListener('click', () => {
      if (this.expandedHistoryIds.has(task.id)) this.expandedHistoryIds.delete(task.id);
      else this.expandedHistoryIds.add(task.id);
      this.render();
    });
    meta.append(historyBtn);

    li.append(meta);

    if (this.expandedHistoryIds.has(task.id)) {
      li.append(this.renderEventTimeline(events));
    }

    return li;
  }

  private renderEditForm(task: Task): HTMLElement {
    const form = el('form', 'tk-edit-form');
    const titleInput = el('input', 'tk-input');
    titleInput.value = task.title;
    titleInput.maxLength = 200;
    titleInput.required = true;

    const descInput = el('textarea', 'tk-input');
    descInput.value = task.description;
    descInput.rows = 3;
    descInput.maxLength = 8000;

    const row = el('div', 'tk-edit-row');
    const dueInput = el('input', 'tk-input');
    dueInput.type = 'date';
    dueInput.value = toInputDate(task.dueAt);

    const statusSelect = el('select', 'tk-input');
    for (const s of TASK_STATUSES) {
      const opt = el('option', undefined, text(statusKeyMap[s]));
      opt.value = s;
      if (task.status === s) opt.selected = true;
      statusSelect.append(opt);
    }

    const saveBtn = el('button', 'tk-primary-btn', text('saveEdit'));
    saveBtn.type = 'submit';
    const cancelBtn = el('button', 'tk-outline-btn', text('cancelEdit'));
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => {
      this.editingTaskId = null;
      this.render();
    });

    row.append(dueInput, statusSelect, saveBtn, cancelBtn);
    form.append(titleInput, descInput, row);

    form.addEventListener('submit', event => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title) {
        notifyToast(text('titleRequired'));
        titleInput.focus();
        return;
      }
      this.editingTaskId = null;
      void this.runMutation(
        () =>
          this.repo.update(task.id, {
            title,
            description: descInput.value,
            dueAt: dueInput.value || null,
            status: statusSelect.value as TaskStatus
          }),
        'toastUpdated'
      );
    });

    return form;
  }

  private renderEventTimeline(events: TaskEvent[]): HTMLElement {
    const list = el('ol', 'tk-events');
    for (const ev of events) {
      const li = el('li');
      const time = el('time', undefined, formatLocalDateTime(ev.occurredAt));
      const label = el('strong', undefined, text(eventKeyMap[ev.eventType]));
      const detailParts: string[] = [];
      if (ev.previousState?.status && ev.newState.status && ev.previousState.status !== ev.newState.status) {
        detailParts.push(`${text(statusKeyMap[ev.previousState.status])} → ${text(statusKeyMap[ev.newState.status])}`);
      } else if (ev.newState.status && !ev.previousState) {
        detailParts.push(text(statusKeyMap[ev.newState.status]));
      }
      li.append(time, label);
      if (detailParts.length > 0) {
        li.append(el('span', 'tk-event-detail', detailParts.join(' · ')));
      }
      list.append(li);
    }
    return list;
  }

  /* ---------------- View 2: History Archive ---------------- */

  private renderArchiveView(): HTMLElement {
    const wrap = el('div', 'tk-archive-view');
    const notice = el('div', 'tk-notice', text('archiveNotice'));

    const allArchived = this.state.tasks.filter(task => task.deletedAt === null && task.archivedAt !== null);
    const groups = groupArchivedByYearMonth(this.state.tasks);

    const monthsBar = el('div', 'tk-months');
    const allChip = el('button', 'tk-pill', fill(text('archiveAllMonths'), { count: allArchived.length }));
    allChip.type = 'button';
    allChip.setAttribute('aria-pressed', String(this.archiveMonth === 'all'));
    allChip.addEventListener('click', () => {
      this.archiveMonth = 'all';
      this.archivePage = 1;
      this.render();
    });
    monthsBar.append(allChip);

    for (const group of groups) {
      const chip = el('button', 'tk-pill', `${group.yearMonth} (${group.count})`);
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(this.archiveMonth === group.yearMonth));
      chip.addEventListener('click', () => {
        this.archiveMonth = group.yearMonth;
        this.archivePage = 1;
        this.render();
      });
      monthsBar.append(chip);
    }

    const toolbar = el('div', 'tk-toolbar');
    const searchInput = el('input', 'tk-search');
    searchInput.id = 'archiveSearchInput';
    searchInput.type = 'search';
    searchInput.placeholder = text('searchPlaceholder');
    searchInput.value = this.archiveQuery;
    searchInput.addEventListener('input', () => {
      this.archiveQuery = searchInput.value;
      this.archivePage = 1;
      this.refreshArchiveHostOnly();
    });

    const statusSelect = el('select', 'tk-select');
    for (const key of ['all', ...TASK_STATUSES] as Array<TaskStatus | 'all'>) {
      const opt = el('option', undefined, key === 'all' ? text('statusAll') : text(statusKeyMap[key]));
      opt.value = key;
      if (this.archiveStatus === key) opt.selected = true;
      statusSelect.append(opt);
    }
    statusSelect.addEventListener('change', () => {
      this.archiveStatus = statusSelect.value as TaskStatus | 'all';
      this.archivePage = 1;
      this.render();
    });

    toolbar.append(searchInput, statusSelect);

    const host = el('div', 'tk-list-host');
    host.id = 'archiveListHost';
    this.populateArchiveHost(host);

    wrap.append(notice, monthsBar, toolbar, host);
    return wrap;
  }

  private refreshArchiveHostOnly(): void {
    const host = this.section.querySelector<HTMLElement>('#archiveListHost');
    if (host) this.populateArchiveHost(host);
  }

  private populateArchiveHost(host: HTMLElement): void {
    const filtered = filterArchivedTasks(this.state.tasks, {
      yearMonth: this.archiveMonth,
      status: this.archiveStatus,
      query: this.archiveQuery
    });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (this.archivePage > totalPages) this.archivePage = totalPages;
    const start = (this.archivePage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    const countBar = el('div', 'tk-count-bar', fill(text('showingCount'), { shown: pageItems.length, total }));
    if (pageItems.length === 0) {
      const empty = el('div', 'tk-empty');
      empty.append(el('b', undefined, text('emptyArchiveTitle')), el('p', undefined, text('emptyArchiveBody')));
      host.replaceChildren(countBar, empty);
      return;
    }

    const list = el('ul', 'tk-cards');
    for (const task of pageItems) {
      list.append(this.renderTaskCard(task, 'archive'));
    }
    const children: HTMLElement[] = [countBar, list];
    if (totalPages > 1) {
      children.push(
        this.renderPagination(this.archivePage, totalPages, next => {
          this.archivePage = next;
          this.populateArchiveHost(host);
        })
      );
    }
    host.replaceChildren(...children);
  }

  /* ---------------- View 3: Statistics ---------------- */

  private renderStatsView(): HTMLElement {
    const stats = computeTaskStats(this.state);
    const wrap = el('div', 'tk-stats-view');

    // Primary KPI Grid
    const kpiGrid = el('div', 'tk-kpi-grid');
    const addKpi = (label: string, value: string, tone?: string) => {
      const card = el('div', 'tk-kpi');
      if (tone) card.dataset.tone = tone;
      card.append(el('span', 'tk-kpi-label', label), el('b', 'tk-kpi-value', value));
      kpiGrid.append(card);
    };
    addKpi(text('kpiTodo'), String(stats.activeTodoCount));
    addKpi(text('kpiProgress'), String(stats.activeInProgressCount));
    addKpi(text('kpiCreated'), String(stats.totalCreatedCount));
    addKpi(text('kpiCompleted'), String(stats.totalCompletedCount), 'cyan');
    addKpi(text('kpiWeek'), String(stats.completedThisWeek), 'cyan');
    addKpi(text('kpiMonth'), String(stats.completedThisMonth), 'cyan');
    addKpi(text('kpiYear'), String(stats.completedThisYear), 'cyan');
    addKpi(text('kpiRate'), `${stats.completionRate}%`, 'ink');

    // Secondary Separate Breakdown Strip
    const sepGrid = el('div', 'tk-sep-grid');
    const addSep = (label: string, value: number, sub: string) => {
      const card = el('div', 'tk-sep-card');
      card.append(
        el('span', 'tk-sep-label', label),
        el('b', 'tk-sep-value', String(value)),
        el('small', 'tk-sep-sub', sub)
      );
      sepGrid.append(card);
    };
    addSep(
      text('sepArchived'),
      stats.archivedTotalCount,
      fill(text('sepArchivedSub'), {
        done: stats.archivedDoneCount,
        other: stats.archivedUnfinishedCount + stats.archivedCancelledCount
      })
    );
    addSep(text('sepCancelled'), stats.cancelledCount, text('sepCancelledSub'));
    addSep(text('sepTrash'), stats.deletedCount, text('sepTrashSub'));
    addSep(text('sepEvents'), stats.eventCount, text('sepEventsSub'));

    // Trend Chart Panel
    const trendPanel = el('div', 'tk-panel');
    const trendHead = el('div', 'tk-panel-head');
    trendHead.append(el('h3', undefined, text('trendTitle')));
    const switcher = el('div', 'tk-pills');
    const periods: Array<{ id: TrendPeriod; label: string }> = [
      { id: 'weekly', label: text('trendWeekly') },
      { id: 'monthly', label: text('trendMonthly') },
      { id: 'yearly', label: text('trendYearly') }
    ];
    for (const p of periods) {
      const btn = el('button', 'tk-pill', p.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(this.trendPeriod === p.id));
      btn.addEventListener('click', () => {
        this.trendPeriod = p.id;
        this.render();
      });
      switcher.append(btn);
    }
    trendHead.append(switcher);

    const points: TaskTrendPoint[] =
      this.trendPeriod === 'weekly'
        ? stats.weeklyTrend
        : this.trendPeriod === 'monthly'
          ? stats.monthlyTrend
          : stats.yearlyTrend;

    const chart = this.renderTrendChart(points);
    const legend = el('div', 'tk-chart-legend');
    const legDone = el('span', 'tk-leg-item');
    legDone.append(el('i', 'tk-leg-dot done'), document.createTextNode(text('legendCompleted')));
    const legCreated = el('span', 'tk-leg-item');
    legCreated.append(el('i', 'tk-leg-dot created'), document.createTextNode(text('legendCreated')));
    legend.append(legDone, legCreated);
    trendPanel.append(trendHead, chart, legend);

    // Full-History Yearly Table
    const historyPanel = el('div', 'tk-panel');
    const historyHead = el('div', 'tk-panel-head');
    historyHead.append(el('h3', undefined, text('historyTitle')));

    const tableWrap = el('div', 'tk-table-wrap');
    const table = el('table', 'tk-table');
    const thead = el('thead');
    const headRow = el('tr');
    for (const col of [
      text('colYear'),
      text('colCreated'),
      text('colCompleted'),
      text('colCancelled'),
      text('colArchived'),
      text('colRate')
    ]) {
      headRow.append(el('th', undefined, col));
    }
    thead.append(headRow);

    const tbody = el('tbody');
    for (const row of stats.yearlyBreakdown) {
      const tr = el('tr');
      tr.append(
        el('td', undefined, row.year),
        el('td', undefined, String(row.created)),
        el('td', undefined, String(row.completed)),
        el('td', undefined, String(row.cancelled)),
        el('td', undefined, String(row.archived)),
        el('td', undefined, `${row.completionRate}%`)
      );
      tbody.append(tr);
    }
    const totalTr = el('tr', 'tk-total-row');
    totalTr.append(
      el('td', undefined, text('totalRow')),
      el('td', undefined, String(stats.totalCreatedCount)),
      el('td', undefined, String(stats.totalCompletedCount)),
      el('td', undefined, String(stats.cancelledCount)),
      el('td', undefined, String(stats.archivedTotalCount)),
      el('td', undefined, `${stats.completionRate}%`)
    );
    tbody.append(totalTr);

    table.append(thead, tbody);
    tableWrap.append(table);
    historyPanel.append(historyHead, tableWrap);

    // Methodology box
    const noteBox = el('div', 'tk-methodology');
    noteBox.append(el('strong', undefined, text('methodologyTitle')), el('p', undefined, text('methodologyBody')));

    wrap.append(kpiGrid, sepGrid, trendPanel, historyPanel, noteBox);
    return wrap;
  }

  private renderTrendChart(points: TaskTrendPoint[]): HTMLElement {
    const chart = el('div', 'tk-chart');
    const maxVal = Math.max(1, ...points.flatMap(p => [p.created, p.completed]));

    for (const point of points) {
      const col = el('div', 'tk-chart-col');
      col.title = `${point.key} · ${text('legendCompleted')}: ${point.completed}, ${text('legendCreated')}: ${point.created}`;

      const nums = el('span', 'tk-chart-num', `${point.completed}/${point.created}`);
      const bars = el('div', 'tk-chart-bars');

      const doneBar = el('i', 'tk-bar done');
      doneBar.style.height = `${Math.round((point.completed / maxVal) * 100)}%`;

      const createdBar = el('i', 'tk-bar created');
      createdBar.style.height = `${Math.round((point.created / maxVal) * 100)}%`;

      bars.append(doneBar, createdBar);
      const label = el('span', 'tk-chart-label', point.label);
      col.append(nums, bars, label);
      chart.append(col);
    }
    return chart;
  }

  /* ---------------- View 4: Trash ---------------- */

  private renderTrashView(): HTMLElement {
    const wrap = el('div', 'tk-trash-view');
    const notice = el('div', 'tk-notice', text('trashNotice'));
    const trashed = this.state.tasks
      .filter(task => task.deletedAt !== null)
      .sort((left, right) => Date.parse(right.deletedAt!) - Date.parse(left.deletedAt!));

    if (trashed.length === 0) {
      const empty = el('div', 'tk-empty');
      empty.append(el('b', undefined, text('emptyTrashTitle')), el('p', undefined, text('emptyTrashBody')));
      wrap.append(notice, empty);
      return wrap;
    }

    const list = el('ul', 'tk-cards');
    for (const task of trashed) {
      list.append(this.renderTaskCard(task, 'trash'));
    }
    wrap.append(notice, list);
    return wrap;
  }

  /* ---------------- Helpers & Import/Export ---------------- */

  private actionBtn(label: string, variant: string, onClick: () => void): HTMLButtonElement {
    const btn = el('button', 'tk-action-btn', label);
    btn.type = 'button';
    btn.dataset.variant = variant;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private renderPagination(page: number, totalPages: number, onSelect: (next: number) => void): HTMLElement {
    const nav = el('div', 'tk-pagination');
    const prev = el('button', 'tk-outline-btn', text('pagePrev'));
    prev.type = 'button';
    prev.disabled = page <= 1;
    prev.addEventListener('click', () => onSelect(Math.max(1, page - 1)));

    const info = el('span', undefined, fill(text('pageInfo'), { page, pages: totalPages }));

    const next = el('button', 'tk-outline-btn', text('pageNext'));
    next.type = 'button';
    next.disabled = page >= totalPages;
    next.addEventListener('click', () => onSelect(Math.min(totalPages, page + 1)));

    nav.append(prev, info, next);
    return nav;
  }

  private async handleExport(): Promise<void> {
    const doc = await this.repo.exportJson();
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `pegs-tasks-${localDateKey(new Date())}.json`;
    link.click();
    URL.revokeObjectURL(url);
    notifyToast(fill(text('toastExported'), { count: doc.count }));
  }

  private async handleImport(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as unknown;
      const result = await this.repo.importJson(parsed);
      this.state = result.state;
      this.render();
      notifyToast(
        fill(text('toastImported'), {
          added: result.importedCount,
          updated: result.updatedCount,
          skipped: result.skippedCount
        })
      );
    } catch (error) {
      const detail = error instanceof TaskValidationError || error instanceof Error ? error.message : 'Invalid JSON';
      notifyToast(fill(text('toastImportInvalid'), { detail }));
    }
  }
}

let mounted = false;

export function initTasks(): void {
  if (mounted) return;
  const section = document.querySelector<HTMLElement>('#tasks');
  if (!section) return;
  mounted = true;
  new TasksView(section);
}
