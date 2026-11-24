/**
 * PEGS · Long-Term Task Management Domain Model (V0.7.1)
 *
 * Pure, deterministic task lifecycle, event audit trail, validation,
 * import/export deduplication, filtering, and statistics calculation.
 * Shared across server persistence, browser UI, and automated tests.
 */

export const TASKS_VERSION = 1;
export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 8000;
export const TASKS_MAX_COUNT = 50_000;
export const TASK_EVENTS_MAX_COUNT = 200_000;
export const TASK_LINKED_RECORDS_MAX = 100;

export const TASK_STATUSES = ['todo', 'in_progress', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_EVENT_TYPES = [
  'created',
  'updated',
  'status_changed',
  'completed',
  'reopened',
  'cancelled',
  'archived',
  'unarchived',
  'deleted',
  'restored'
] as const;
export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  dueAt: string | null;
  completedAt: string | null;
  archivedAt: string | null;
  deletedAt: string | null;
  /** Reserved extensible relationship for linking growth records in future versions. */
  linkedRecordIds?: string[];
}

export interface TaskStateSnapshot {
  title?: string;
  description?: string;
  status?: TaskStatus;
  dueAt?: string | null;
  completedAt?: string | null;
  archivedAt?: string | null;
  deletedAt?: string | null;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  eventType: TaskEventType;
  previousState: TaskStateSnapshot | null;
  newState: TaskStateSnapshot;
  occurredAt: string;
}

export interface TasksState {
  version: number;
  tasks: Task[];
  events: TaskEvent[];
  updatedAt: string;
}

export interface CreateTaskInput {
  id?: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  dueAt?: string | null;
  linkedRecordIds?: string[];
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  dueAt?: string | null;
  linkedRecordIds?: string[];
}

export interface TaskMutationResult {
  state: TasksState;
  task: Task;
  event: TaskEvent | null;
  changed: boolean;
}

export interface TaskFilterOptions {
  status?: TaskStatus | 'all';
  dateMode?: 'all' | 'has_due' | 'due_today' | 'overdue' | 'created_range';
  dateFrom?: string;
  dateTo?: string;
  query?: string;
}

export interface TaskTrendPoint {
  key: string;
  label: string;
  created: number;
  completed: number;
}

export interface TaskYearSummary {
  year: string;
  created: number;
  completed: number;
  cancelled: number;
  archived: number;
  completionRate: number;
}

export interface TaskStatsSummary {
  activeTodoCount: number;
  activeInProgressCount: number;
  activeDoneCount: number;
  activeCancelledCount: number;
  archivedTotalCount: number;
  archivedDoneCount: number;
  archivedUnfinishedCount: number;
  archivedCancelledCount: number;
  totalCreatedCount: number;
  totalCompletedCount: number;
  effectiveTotalCount: number;
  completionRate: number;
  cancelledCount: number;
  deletedCount: number;
  completedThisWeek: number;
  completedThisMonth: number;
  completedThisYear: number;
  weeklyTrend: TaskTrendPoint[];
  monthlyTrend: TaskTrendPoint[];
  yearlyTrend: TaskTrendPoint[];
  yearlyBreakdown: TaskYearSummary[];
  earliestTaskAt: string | null;
  latestCompletedAt: string | null;
  eventCount: number;
}

export interface TaskImportResult {
  state: TasksState;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  invalidCount: number;
  eventsAdded: number;
}

export class TaskValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskValidationError';
  }
}

const TASK_STATUS_SET = new Set<string>(TASK_STATUSES);
const TASK_EVENT_TYPE_SET = new Set<string>(TASK_EVENT_TYPES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TASK_TITLE_MAX);
}

function normalizeDescription(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim().slice(0, TASK_DESCRIPTION_MAX);
}

function normalizeLinkedRecordIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 128);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    ids.push(trimmed);
    if (ids.length >= TASK_LINKED_RECORDS_MAX) break;
  }
  return ids.length > 0 ? ids : undefined;
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && TASK_STATUS_SET.has(value);
}

export function normalizeDueAt(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const localEnd = new Date(year, month - 1, day, 23, 59, 59, 0);
    if (
      localEnd.getFullYear() === year &&
      localEnd.getMonth() === month - 1 &&
      localEnd.getDate() === day
    ) {
      return localEnd.toISOString();
    }
    return null;
  }
  return isoOrNull(trimmed);
}

export function newTaskId(): string {
  const cryptoApi: Crypto | undefined = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `tsk_${cryptoApi.randomUUID()}`;
  }
  return `tsk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function newTaskEventId(): string {
  const cryptoApi: Crypto | undefined = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `tev_${cryptoApi.randomUUID()}`;
  }
  return `tev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createEmptyTasksState(at = new Date().toISOString()): TasksState {
  return {
    version: TASKS_VERSION,
    tasks: [],
    events: [],
    updatedAt: at
  };
}

function snapshotOf(task: Task): TaskStateSnapshot {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    dueAt: task.dueAt,
    completedAt: task.completedAt,
    archivedAt: task.archivedAt,
    deletedAt: task.deletedAt
  };
}

function sanitizeSnapshot(value: unknown): TaskStateSnapshot | null {
  if (!isPlainRecord(value)) return null;
  const snapshot: TaskStateSnapshot = {};
  if (typeof value.title === 'string') snapshot.title = normalizeTitle(value.title);
  if (typeof value.description === 'string') snapshot.description = normalizeDescription(value.description);
  if (isTaskStatus(value.status)) snapshot.status = value.status;
  if ('dueAt' in value) snapshot.dueAt = normalizeDueAt(value.dueAt);
  if ('completedAt' in value) snapshot.completedAt = isoOrNull(value.completedAt);
  if ('archivedAt' in value) snapshot.archivedAt = isoOrNull(value.archivedAt);
  if ('deletedAt' in value) snapshot.deletedAt = isoOrNull(value.deletedAt);
  return snapshot;
}

export function sanitizeTask(value: unknown): Task | null {
  if (!isPlainRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim().slice(0, 128) : '';
  if (!id) return null;
  const title = normalizeTitle(value.title);
  if (!title) return null;
  const status: TaskStatus = isTaskStatus(value.status) ? value.status : 'todo';
  const createdAt = isoOrNull(value.createdAt);
  if (!createdAt) return null;
  const updatedAt = isoOrNull(value.updatedAt) ?? createdAt;
  const dueAt = normalizeDueAt(value.dueAt);
  const completedAt = status === 'done' ? (isoOrNull(value.completedAt) ?? updatedAt) : null;
  const archivedAt = isoOrNull(value.archivedAt);
  const deletedAt = isoOrNull(value.deletedAt);
  const linkedRecordIds = normalizeLinkedRecordIds(value.linkedRecordIds);

  const task: Task = {
    id,
    title,
    description: normalizeDescription(value.description),
    status,
    createdAt,
    updatedAt,
    dueAt,
    completedAt,
    archivedAt,
    deletedAt
  };
  if (linkedRecordIds) task.linkedRecordIds = linkedRecordIds;
  return task;
}

export function sanitizeTaskEvent(value: unknown): TaskEvent | null {
  if (!isPlainRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim().slice(0, 128) : '';
  const taskId = typeof value.taskId === 'string' ? value.taskId.trim().slice(0, 128) : '';
  const eventType = typeof value.eventType === 'string' && TASK_EVENT_TYPE_SET.has(value.eventType)
    ? (value.eventType as TaskEventType)
    : null;
  const occurredAt = isoOrNull(value.occurredAt);
  if (!id || !taskId || !eventType || !occurredAt) return null;
  const previousState = value.previousState === null ? null : sanitizeSnapshot(value.previousState);
  const newState = sanitizeSnapshot(value.newState) ?? {};
  return {
    id,
    taskId,
    eventType,
    previousState,
    newState,
    occurredAt
  };
}

export function sanitizeTasksState(value: unknown): { state: TasksState; dropped: number } {
  if (!isPlainRecord(value)) {
    return { state: createEmptyTasksState(), dropped: 0 };
  }
  let dropped = 0;
  const tasks: Task[] = [];
  const taskById = new Map<string, Task>();
  if (Array.isArray(value.tasks)) {
    for (const item of value.tasks) {
      const task = sanitizeTask(item);
      if (!task) {
        dropped += 1;
        continue;
      }
      const existing = taskById.get(task.id);
      if (existing) {
        if (Date.parse(task.updatedAt) > Date.parse(existing.updatedAt)) {
          taskById.set(task.id, task);
        }
        dropped += 1;
        continue;
      }
      taskById.set(task.id, task);
    }
  }
  for (const task of taskById.values()) {
    tasks.push(task);
    if (tasks.length >= TASKS_MAX_COUNT) break;
  }
  tasks.sort((left, right) => {
    const delta = Date.parse(right.createdAt) - Date.parse(left.createdAt);
    return delta !== 0 ? delta : right.id.localeCompare(left.id);
  });

  const validTaskIds = new Set(tasks.map(task => task.id));
  const events: TaskEvent[] = [];
  const eventIds = new Set<string>();
  if (Array.isArray(value.events)) {
    for (const item of value.events) {
      const event = sanitizeTaskEvent(item);
      if (!event || eventIds.has(event.id) || !validTaskIds.has(event.taskId)) {
        dropped += 1;
        continue;
      }
      eventIds.add(event.id);
      events.push(event);
      if (events.length >= TASK_EVENTS_MAX_COUNT) break;
    }
  }
  events.sort((left, right) => {
    const delta = Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
    return delta !== 0 ? delta : left.id.localeCompare(right.id);
  });

  return {
    state: {
      version: Number.isFinite(Number(value.version)) ? Math.max(1, Math.floor(Number(value.version))) : TASKS_VERSION,
      tasks,
      events,
      updatedAt: isoOrNull(value.updatedAt) ?? new Date().toISOString()
    },
    dropped
  };
}

function appendEvent(
  events: TaskEvent[],
  taskId: string,
  eventType: TaskEventType,
  previousState: TaskStateSnapshot | null,
  newState: TaskStateSnapshot,
  occurredAt: string
): { events: TaskEvent[]; event: TaskEvent } {
  const event: TaskEvent = {
    id: newTaskEventId(),
    taskId,
    eventType,
    previousState,
    newState,
    occurredAt
  };
  const next = [...events, event];
  if (next.length > TASK_EVENTS_MAX_COUNT) {
    next.splice(0, next.length - TASK_EVENTS_MAX_COUNT);
  }
  return { events: next, event };
}

export function createTask(
  state: TasksState,
  input: CreateTaskInput,
  now = new Date()
): TaskMutationResult {
  const title = normalizeTitle(input.title);
  if (!title) {
    throw new TaskValidationError('Task title is required.');
  }
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim().slice(0, 128) : newTaskId();
  const existing = state.tasks.find(task => task.id === id);
  if (existing) {
    return { state, task: existing, event: null, changed: false };
  }

  const nowIso = now.toISOString();
  const status: TaskStatus = isTaskStatus(input.status) ? input.status : 'todo';
  const linkedRecordIds = normalizeLinkedRecordIds(input.linkedRecordIds);
  const task: Task = {
    id,
    title,
    description: normalizeDescription(input.description),
    status,
    createdAt: nowIso,
    updatedAt: nowIso,
    dueAt: normalizeDueAt(input.dueAt),
    completedAt: status === 'done' ? nowIso : null,
    archivedAt: null,
    deletedAt: null
  };
  if (linkedRecordIds) task.linkedRecordIds = linkedRecordIds;

  const { events, event } = appendEvent(state.events, task.id, 'created', null, snapshotOf(task), nowIso);
  const tasks = [task, ...state.tasks].slice(0, TASKS_MAX_COUNT);
  return {
    state: { ...state, tasks, events, updatedAt: nowIso },
    task,
    event,
    changed: true
  };
}

function classifyStatusEvent(previousStatus: TaskStatus, nextStatus: TaskStatus): TaskEventType {
  if (nextStatus === 'done') return 'completed';
  if (previousStatus === 'done' && (nextStatus === 'todo' || nextStatus === 'in_progress')) return 'reopened';
  if (nextStatus === 'cancelled') return 'cancelled';
  return 'status_changed';
}

export function updateTask(
  state: TasksState,
  id: string,
  patch: UpdateTaskInput,
  now = new Date()
): TaskMutationResult {
  const index = state.tasks.findIndex(task => task.id === id);
  if (index < 0) {
    throw new TaskValidationError('Task not found.');
  }
  const current = state.tasks[index]!;
  if (current.deletedAt !== null) {
    throw new TaskValidationError('Restore the task from Trash before editing.');
  }

  const nextTitle = patch.title !== undefined ? normalizeTitle(patch.title) : current.title;
  if (!nextTitle) {
    throw new TaskValidationError('Task title is required.');
  }
  const nextDescription =
    patch.description !== undefined ? normalizeDescription(patch.description) : current.description;
  const nextDueAt = patch.dueAt !== undefined ? normalizeDueAt(patch.dueAt) : current.dueAt;
  const nextStatus = patch.status !== undefined && isTaskStatus(patch.status) ? patch.status : current.status;
  const nextLinked =
    patch.linkedRecordIds !== undefined
      ? normalizeLinkedRecordIds(patch.linkedRecordIds)
      : current.linkedRecordIds;

  const statusChanged = nextStatus !== current.status;
  const nowIso = now.toISOString();

  let nextCompletedAt = current.completedAt;
  if (statusChanged) {
    if (nextStatus === 'done') {
      nextCompletedAt = nowIso;
    } else {
      nextCompletedAt = null;
    }
  }

  const fieldChanged =
    nextTitle !== current.title ||
    nextDescription !== current.description ||
    nextDueAt !== current.dueAt ||
    statusChanged ||
    JSON.stringify(nextLinked ?? []) !== JSON.stringify(current.linkedRecordIds ?? []);

  if (!fieldChanged) {
    return { state, task: current, event: null, changed: false };
  }

  const updated: Task = {
    ...current,
    title: nextTitle,
    description: nextDescription,
    status: nextStatus,
    dueAt: nextDueAt,
    completedAt: nextCompletedAt,
    updatedAt: nowIso
  };
  if (nextLinked) updated.linkedRecordIds = nextLinked;
  else delete updated.linkedRecordIds;

  const eventType: TaskEventType = statusChanged
    ? classifyStatusEvent(current.status, nextStatus)
    : 'updated';

  const { events, event } = appendEvent(
    state.events,
    updated.id,
    eventType,
    snapshotOf(current),
    snapshotOf(updated),
    nowIso
  );

  const tasks = [...state.tasks];
  tasks[index] = updated;
  return {
    state: { ...state, tasks, events, updatedAt: nowIso },
    task: updated,
    event,
    changed: true
  };
}

export function transitionTaskStatus(
  state: TasksState,
  id: string,
  nextStatus: TaskStatus,
  now = new Date()
): TaskMutationResult {
  const current = state.tasks.find(task => task.id === id);
  if (!current) {
    throw new TaskValidationError('Task not found.');
  }
  if (current.status === nextStatus) {
    return { state, task: current, event: null, changed: false };
  }
  return updateTask(state, id, { status: nextStatus }, now);
}

export function archiveTask(state: TasksState, id: string, now = new Date()): TaskMutationResult {
  const index = state.tasks.findIndex(task => task.id === id);
  if (index < 0) throw new TaskValidationError('Task not found.');
  const current = state.tasks[index]!;
  if (current.deletedAt !== null) {
    throw new TaskValidationError('Cannot archive a deleted task.');
  }
  if (current.archivedAt !== null) {
    return { state, task: current, event: null, changed: false };
  }

  const nowIso = now.toISOString();
  // Archiving never alters completedAt, createdAt, or actual status.
  const updated: Task = {
    ...current,
    archivedAt: nowIso,
    updatedAt: nowIso
  };
  const { events, event } = appendEvent(
    state.events,
    updated.id,
    'archived',
    snapshotOf(current),
    snapshotOf(updated),
    nowIso
  );
  const tasks = [...state.tasks];
  tasks[index] = updated;
  return { state: { ...state, tasks, events, updatedAt: nowIso }, task: updated, event, changed: true };
}

export function unarchiveTask(state: TasksState, id: string, now = new Date()): TaskMutationResult {
  const index = state.tasks.findIndex(task => task.id === id);
  if (index < 0) throw new TaskValidationError('Task not found.');
  const current = state.tasks[index]!;
  if (current.archivedAt === null) {
    return { state, task: current, event: null, changed: false };
  }

  const nowIso = now.toISOString();
  const updated: Task = {
    ...current,
    archivedAt: null,
    updatedAt: nowIso
  };
  const { events, event } = appendEvent(
    state.events,
    updated.id,
    'unarchived',
    snapshotOf(current),
    snapshotOf(updated),
    nowIso
  );
  const tasks = [...state.tasks];
  tasks[index] = updated;
  return { state: { ...state, tasks, events, updatedAt: nowIso }, task: updated, event, changed: true };
}

export function softDeleteTask(state: TasksState, id: string, now = new Date()): TaskMutationResult {
  const index = state.tasks.findIndex(task => task.id === id);
  if (index < 0) throw new TaskValidationError('Task not found.');
  const current = state.tasks[index]!;
  if (current.deletedAt !== null) {
    return { state, task: current, event: null, changed: false };
  }

  const nowIso = now.toISOString();
  const updated: Task = {
    ...current,
    deletedAt: nowIso,
    updatedAt: nowIso
  };
  const { events, event } = appendEvent(
    state.events,
    updated.id,
    'deleted',
    snapshotOf(current),
    snapshotOf(updated),
    nowIso
  );
  const tasks = [...state.tasks];
  tasks[index] = updated;
  return { state: { ...state, tasks, events, updatedAt: nowIso }, task: updated, event, changed: true };
}

export function restoreTask(state: TasksState, id: string, now = new Date()): TaskMutationResult {
  const index = state.tasks.findIndex(task => task.id === id);
  if (index < 0) throw new TaskValidationError('Task not found.');
  const current = state.tasks[index]!;
  if (current.deletedAt === null) {
    return { state, task: current, event: null, changed: false };
  }

  const nowIso = now.toISOString();
  const updated: Task = {
    ...current,
    deletedAt: null,
    updatedAt: nowIso
  };
  const { events, event } = appendEvent(
    state.events,
    updated.id,
    'restored',
    snapshotOf(current),
    snapshotOf(updated),
    nowIso
  );
  const tasks = [...state.tasks];
  tasks[index] = updated;
  return { state: { ...state, tasks, events, updatedAt: nowIso }, task: updated, event, changed: true };
}

export function permanentlyDeleteTask(
  state: TasksState,
  id: string,
  now = new Date()
): { state: TasksState; removed: boolean } {
  const exists = state.tasks.some(task => task.id === id);
  if (!exists) return { state, removed: false };
  const nowIso = now.toISOString();
  return {
    state: {
      ...state,
      tasks: state.tasks.filter(task => task.id !== id),
      events: state.events.filter(event => event.taskId !== id),
      updatedAt: nowIso
    },
    removed: true
  };
}

/* ---------------- Local Date Helpers ---------------- */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function localDateKey(dateOrIso: Date | string): string {
  const date = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localYearMonthKey(dateOrIso: Date | string): string {
  const date = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

export function localYearKey(dateOrIso: Date | string): string {
  const date = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
  if (!Number.isFinite(date.getTime())) return '';
  return String(date.getFullYear());
}

export function localWeekStartKey(dateOrIso: Date | string): string {
  const date = typeof dateOrIso === 'string' ? new Date(dateOrIso) : dateOrIso;
  if (!Number.isFinite(date.getTime())) return '';
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = copy.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + offset);
  return localDateKey(copy);
}

/* ---------------- Filtering & Grouping ---------------- */

export function filterActiveTasks(
  tasks: readonly Task[],
  options: TaskFilterOptions = {},
  now = new Date()
): Task[] {
  const statusFilter = options.status ?? 'all';
  const dateMode = options.dateMode ?? 'all';
  const dateFrom = options.dateFrom?.trim() || '';
  const dateTo = options.dateTo?.trim() || '';
  const query = (options.query ?? '').trim().toLowerCase();
  const todayKey = localDateKey(now);
  const nowMs = now.getTime();

  return tasks.filter(task => {
    if (task.deletedAt !== null || task.archivedAt !== null) return false;
    if (statusFilter !== 'all' && task.status !== statusFilter) return false;

    if (dateMode === 'has_due' && !task.dueAt) return false;
    if (dateMode === 'due_today') {
      if (!task.dueAt || localDateKey(task.dueAt) !== todayKey) return false;
    }
    if (dateMode === 'overdue') {
      if (!task.dueAt || task.status === 'done' || task.status === 'cancelled') return false;
      if (Date.parse(task.dueAt) >= nowMs) return false;
    }
    if (dateMode === 'created_range') {
      const createdKey = localDateKey(task.createdAt);
      if (dateFrom && createdKey < dateFrom) return false;
      if (dateTo && createdKey > dateTo) return false;
    }

    if (query) {
      const haystackTitle = task.title.toLowerCase();
      const haystackDesc = task.description.toLowerCase();
      if (!haystackTitle.includes(query) && !haystackDesc.includes(query)) return false;
    }
    return true;
  });
}

export interface ArchiveMonthGroup {
  yearMonth: string;
  count: number;
  tasks: Task[];
}

export function filterArchivedTasks(
  tasks: readonly Task[],
  options: { yearMonth?: string; status?: TaskStatus | 'all'; query?: string } = {}
): Task[] {
  const yearMonth = options.yearMonth ?? 'all';
  const status = options.status ?? 'all';
  const query = (options.query ?? '').trim().toLowerCase();

  return tasks
    .filter(task => {
      if (task.deletedAt !== null || task.archivedAt === null) return false;
      if (status !== 'all' && task.status !== status) return false;
      if (yearMonth !== 'all' && localYearMonthKey(task.archivedAt) !== yearMonth) return false;
      if (query) {
        if (!task.title.toLowerCase().includes(query) && !task.description.toLowerCase().includes(query)) {
          return false;
        }
      }
      return true;
    })
    .sort((left, right) => Date.parse(right.archivedAt!) - Date.parse(left.archivedAt!));
}

export function groupArchivedByYearMonth(tasks: readonly Task[]): ArchiveMonthGroup[] {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    if (task.deletedAt !== null || task.archivedAt === null) continue;
    const key = localYearMonthKey(task.archivedAt);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(task);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort((left, right) => right[0].localeCompare(left[0]))
    .map(([yearMonth, items]) => ({
      yearMonth,
      count: items.length,
      tasks: items.sort((left, right) => Date.parse(right.archivedAt!) - Date.parse(left.archivedAt!))
    }));
}

export function getTaskEvents(state: TasksState, taskId: string): TaskEvent[] {
  return state.events
    .filter(event => event.taskId === taskId)
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
}

/* ---------------- Statistics Engine ---------------- */

/**
 * Computes all task metrics directly from authoritative Task objects.
 *
 * Accounting rules:
 * - Soft-deleted tasks (`deletedAt !== null`) are excluded from normal counts and counted separately (`deletedCount`).
 * - Archived tasks (`archivedAt !== null && deletedAt === null`) remain included in historical creation and completion counts.
 * - Cancelled tasks (`status === 'cancelled'`) are separated from normal completion counts and excluded from the completion-rate denominator.
 * - Completion counts use each task's unique `completedAt` while `status === 'done'`, so double-clicks, archiving, or reopening/re-completing never double-count.
 */
export function computeTaskStats(state: TasksState, now = new Date()): TaskStatsSummary {
  let activeTodoCount = 0;
  let activeInProgressCount = 0;
  let activeDoneCount = 0;
  let activeCancelledCount = 0;
  let archivedTotalCount = 0;
  let archivedDoneCount = 0;
  let archivedUnfinishedCount = 0;
  let archivedCancelledCount = 0;
  let totalCreatedCount = 0;
  let totalCompletedCount = 0;
  let cancelledCount = 0;
  let deletedCount = 0;
  let completedThisWeek = 0;
  let completedThisMonth = 0;
  let completedThisYear = 0;
  let earliestTaskAt: string | null = null;
  let latestCompletedAt: string | null = null;

  const currentWeekKey = localWeekStartKey(now);
  const currentMonthKey = localYearMonthKey(now);
  const currentYearKey = localYearKey(now);

  const createdByWeek = new Map<string, number>();
  const completedByWeek = new Map<string, number>();
  const createdByMonth = new Map<string, number>();
  const completedByMonth = new Map<string, number>();
  const createdByYear = new Map<string, number>();
  const completedByYear = new Map<string, number>();
  const cancelledByYear = new Map<string, number>();
  const archivedByYear = new Map<string, number>();

  for (const task of state.tasks) {
    if (task.deletedAt !== null) {
      deletedCount += 1;
      continue;
    }

    totalCreatedCount += 1;
    if (!earliestTaskAt || Date.parse(task.createdAt) < Date.parse(earliestTaskAt)) {
      earliestTaskAt = task.createdAt;
    }

    const createdWeek = localWeekStartKey(task.createdAt);
    const createdMonth = localYearMonthKey(task.createdAt);
    const createdYear = localYearKey(task.createdAt);
    if (createdWeek) createdByWeek.set(createdWeek, (createdByWeek.get(createdWeek) ?? 0) + 1);
    if (createdMonth) createdByMonth.set(createdMonth, (createdByMonth.get(createdMonth) ?? 0) + 1);
    if (createdYear) createdByYear.set(createdYear, (createdByYear.get(createdYear) ?? 0) + 1);

    if (task.archivedAt !== null) {
      archivedTotalCount += 1;
      const archivedYear = localYearKey(task.archivedAt);
      if (archivedYear) archivedByYear.set(archivedYear, (archivedByYear.get(archivedYear) ?? 0) + 1);
      if (task.status === 'done') archivedDoneCount += 1;
      else if (task.status === 'cancelled') archivedCancelledCount += 1;
      else archivedUnfinishedCount += 1;
    } else {
      if (task.status === 'todo') activeTodoCount += 1;
      else if (task.status === 'in_progress') activeInProgressCount += 1;
      else if (task.status === 'done') activeDoneCount += 1;
      else if (task.status === 'cancelled') activeCancelledCount += 1;
    }

    if (task.status === 'cancelled') {
      cancelledCount += 1;
      if (createdYear) cancelledByYear.set(createdYear, (cancelledByYear.get(createdYear) ?? 0) + 1);
      continue;
    }

    if (task.status === 'done' && task.completedAt) {
      totalCompletedCount += 1;
      if (!latestCompletedAt || Date.parse(task.completedAt) > Date.parse(latestCompletedAt)) {
        latestCompletedAt = task.completedAt;
      }
      const doneWeek = localWeekStartKey(task.completedAt);
      const doneMonth = localYearMonthKey(task.completedAt);
      const doneYear = localYearKey(task.completedAt);

      if (doneWeek === currentWeekKey) completedThisWeek += 1;
      if (doneMonth === currentMonthKey) completedThisMonth += 1;
      if (doneYear === currentYearKey) completedThisYear += 1;

      if (doneWeek) completedByWeek.set(doneWeek, (completedByWeek.get(doneWeek) ?? 0) + 1);
      if (doneMonth) completedByMonth.set(doneMonth, (completedByMonth.get(doneMonth) ?? 0) + 1);
      if (doneYear) completedByYear.set(doneYear, (completedByYear.get(doneYear) ?? 0) + 1);
    }
  }

  const effectiveTotalCount = Math.max(0, totalCreatedCount - cancelledCount);
  const completionRate =
    effectiveTotalCount > 0 ? Math.round((totalCompletedCount / effectiveTotalCount) * 1000) / 10 : 0;

  // Weekly trend: last 12 weeks ending on currentWeekKey
  const weeklyTrend: TaskTrendPoint[] = [];
  const baseWeekParts = currentWeekKey.split('-').map(Number);
  const currentMonday = new Date(baseWeekParts[0]!, (baseWeekParts[1]! - 1), baseWeekParts[2]!);
  for (let offset = 11; offset >= 0; offset -= 1) {
    const start = new Date(currentMonday.getFullYear(), currentMonday.getMonth(), currentMonday.getDate() - offset * 7);
    const key = localDateKey(start);
    weeklyTrend.push({
      key,
      label: key.slice(5), // MM-DD
      created: createdByWeek.get(key) ?? 0,
      completed: completedByWeek.get(key) ?? 0
    });
  }

  // Monthly trend: last 12 months ending on currentMonthKey
  const monthlyTrend: TaskTrendPoint[] = [];
  for (let offset = 11; offset >= 0; offset -= 1) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    const key = localYearMonthKey(monthDate);
    monthlyTrend.push({
      key,
      label: key,
      created: createdByMonth.get(key) ?? 0,
      completed: completedByMonth.get(key) ?? 0
    });
  }

  // Yearly trend & full-history breakdown: all years present in data + current year
  const allYearKeys = new Set<string>([
    currentYearKey,
    ...createdByYear.keys(),
    ...completedByYear.keys(),
    ...cancelledByYear.keys(),
    ...archivedByYear.keys()
  ]);
  const sortedYears = [...allYearKeys].filter(Boolean).sort();
  const yearlyTrend: TaskTrendPoint[] = sortedYears.map(year => ({
    key: year,
    label: year,
    created: createdByYear.get(year) ?? 0,
    completed: completedByYear.get(year) ?? 0
  }));

  const yearlyBreakdown: TaskYearSummary[] = [...sortedYears].reverse().map(year => {
    const created = createdByYear.get(year) ?? 0;
    const completed = completedByYear.get(year) ?? 0;
    const cancelled = cancelledByYear.get(year) ?? 0;
    const archived = archivedByYear.get(year) ?? 0;
    const effective = Math.max(0, created - cancelled);
    const rate = effective > 0 ? Math.round((completed / effective) * 1000) / 10 : 0;
    return { year, created, completed, cancelled, archived, completionRate: rate };
  });

  return {
    activeTodoCount,
    activeInProgressCount,
    activeDoneCount,
    activeCancelledCount,
    archivedTotalCount,
    archivedDoneCount,
    archivedUnfinishedCount,
    archivedCancelledCount,
    totalCreatedCount,
    totalCompletedCount,
    effectiveTotalCount,
    completionRate,
    cancelledCount,
    deletedCount,
    completedThisWeek,
    completedThisMonth,
    completedThisYear,
    weeklyTrend,
    monthlyTrend,
    yearlyTrend,
    yearlyBreakdown,
    earliestTaskAt,
    latestCompletedAt,
    eventCount: state.events.length
  };
}

/* ---------------- JSON Export & Deduplicated Import ---------------- */

export interface TasksExportDocument {
  app: 'PEGS';
  kind: 'tasks-export';
  schemaVersion: number;
  exportedAt: string;
  count: number;
  tasks: Task[];
  events: TaskEvent[];
}

export function exportTasksPayload(state: TasksState, now = new Date()): TasksExportDocument {
  return {
    app: 'PEGS',
    kind: 'tasks-export',
    schemaVersion: TASKS_VERSION,
    exportedAt: now.toISOString(),
    count: state.tasks.length,
    tasks: state.tasks,
    events: state.events
  };
}

export function importTasksPayload(
  currentState: TasksState,
  payload: unknown,
  now = new Date()
): TaskImportResult {
  let rawTasks: unknown[] | null = null;
  let rawEvents: unknown[] = [];

  if (Array.isArray(payload)) {
    rawTasks = payload;
  } else if (isPlainRecord(payload)) {
    if (Array.isArray(payload.tasks)) {
      rawTasks = payload.tasks;
      if (Array.isArray(payload.events)) rawEvents = payload.events;
    } else if (isPlainRecord(payload.state) && isPlainRecord(payload.state.tasks) && Array.isArray(payload.state.tasks.tasks)) {
      rawTasks = payload.state.tasks.tasks;
      if (Array.isArray(payload.state.tasks.events)) rawEvents = payload.state.tasks.events;
    } else if (isPlainRecord(payload.tasks) && Array.isArray(payload.tasks.tasks)) {
      rawTasks = payload.tasks.tasks;
      if (Array.isArray(payload.tasks.events)) rawEvents = payload.tasks.events;
    }
  }

  if (!rawTasks) {
    throw new TaskValidationError('Invalid tasks JSON payload: expected a tasks array.');
  }

  const byId = new Map<string, Task>();
  for (const existing of currentState.tasks) {
    byId.set(existing.id, existing);
  }

  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;
  const seenInPayload = new Set<string>();

  for (const item of rawTasks) {
    const task = sanitizeTask(item);
    if (!task) {
      invalidCount += 1;
      continue;
    }
    if (seenInPayload.has(task.id)) {
      skippedCount += 1;
      continue;
    }
    seenInPayload.add(task.id);

    const existing = byId.get(task.id);
    if (!existing) {
      byId.set(task.id, task);
      importedCount += 1;
    } else if (Date.parse(task.updatedAt) > Date.parse(existing.updatedAt)) {
      byId.set(task.id, task);
      updatedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  const validTaskIds = new Set(byId.keys());
  const eventsById = new Map<string, TaskEvent>();
  for (const event of currentState.events) {
    if (validTaskIds.has(event.taskId)) eventsById.set(event.id, event);
  }
  let eventsAdded = 0;
  for (const rawEvent of rawEvents) {
    const event = sanitizeTaskEvent(rawEvent);
    if (!event || !validTaskIds.has(event.taskId) || eventsById.has(event.id)) continue;
    eventsById.set(event.id, event);
    eventsAdded += 1;
  }

  const tasks = [...byId.values()]
    .sort((left, right) => {
      const delta = Date.parse(right.createdAt) - Date.parse(left.createdAt);
      return delta !== 0 ? delta : right.id.localeCompare(left.id);
    })
    .slice(0, TASKS_MAX_COUNT);

  const events = [...eventsById.values()]
    .sort((left, right) => {
      const delta = Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
      return delta !== 0 ? delta : left.id.localeCompare(right.id);
    })
    .slice(-TASK_EVENTS_MAX_COUNT);

  return {
    state: {
      version: TASKS_VERSION,
      tasks,
      events,
      updatedAt: importedCount > 0 || updatedCount > 0 || eventsAdded > 0 ? now.toISOString() : currentState.updatedAt
    },
    importedCount,
    updatedCount,
    skippedCount,
    invalidCount,
    eventsAdded
  };
}
