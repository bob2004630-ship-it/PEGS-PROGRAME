/**
 * PEGS · Long-Term Task Management — client repository (V0.7.1)
 *
 * Uses the server-hydrated state (`pegs-sync`) as the authoritative source of
 * truth and keeps a best-effort localStorage cache (`pegs.tasks.v1`). Even if
 * browser localStorage quota is full with 1,000+ tasks, the in-memory copy and
 * server persistence continue working without dropping data.
 */

import {
  archiveTask,
  createEmptyTasksState,
  createTask,
  exportTasksPayload,
  importTasksPayload,
  permanentlyDeleteTask,
  restoreTask,
  sanitizeTasksState,
  softDeleteTask,
  transitionTaskStatus,
  unarchiveTask,
  updateTask,
  type CreateTaskInput,
  type Task,
  type TaskImportResult,
  type TaskStatus,
  type TasksExportDocument,
  type TasksState,
  type UpdateTaskInput
} from '../shared/tasks.js';
import { getAuthoritativeTasks, rememberDeletedTask, syncTasks } from './pegs-sync.js';

export const TASKS_STORAGE_KEY = 'pegs.tasks.v1';

export type TasksStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface TasksLoadResult {
  state: TasksState;
  status: TasksStorageStatus;
  dropped: number;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_tasks_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

export class LocalTasksRepository {
  private readonly key: string;
  private memoryState: TasksState | null = null;

  constructor(key: string = TASKS_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<TasksLoadResult> {
    const serverCopy = getAuthoritativeTasks();
    if (serverCopy) {
      const sanitized = sanitizeTasksState(serverCopy);
      this.memoryState = sanitized.state;
      return {
        state: sanitized.state,
        status: sanitized.state.tasks.length > 0 ? 'ok' : 'empty',
        dropped: sanitized.dropped
      };
    }

    const target = storage();
    if (!target) {
      const fallback = this.memoryState ?? createEmptyTasksState();
      return {
        state: fallback,
        status: fallback.tasks.length > 0 ? 'ok' : 'unavailable',
        dropped: 0
      };
    }

    let raw: string | null = null;
    try {
      raw = target.getItem(this.key);
    } catch {
      const fallback = this.memoryState ?? createEmptyTasksState();
      return { state: fallback, status: 'unavailable', dropped: 0 };
    }

    if (!raw || !raw.trim()) {
      const state = this.memoryState ?? createEmptyTasksState();
      return { state, status: state.tasks.length > 0 ? 'ok' : 'empty', dropped: 0 };
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      const sanitized = sanitizeTasksState(parsed);
      this.memoryState = sanitized.state;
      return {
        state: sanitized.state,
        status: sanitized.state.tasks.length > 0 ? 'ok' : 'empty',
        dropped: sanitized.dropped
      };
    } catch {
      try {
        target.setItem(`${this.key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
      } catch {
        /* best effort */
      }
      const empty = createEmptyTasksState();
      this.memoryState = empty;
      return { state: empty, status: 'corrupt', dropped: 0 };
    }
  }

  private persist(next: TasksState): void {
    this.memoryState = next;
    const target = storage();
    if (target) {
      try {
        target.setItem(this.key, JSON.stringify(next));
      } catch {
        /* Authoritative persistence is on the local server via syncTasks(). */
      }
    }
    syncTasks(next);
  }

  async create(input: CreateTaskInput, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = createTask(current.state, input, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async update(id: string, patch: UpdateTaskInput, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = updateTask(current.state, id, patch, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async setStatus(id: string, status: TaskStatus, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = transitionTaskStatus(current.state, id, status, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async archive(id: string, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = archiveTask(current.state, id, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async unarchive(id: string, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = unarchiveTask(current.state, id, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async softDelete(id: string, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = softDeleteTask(current.state, id, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async restore(id: string, now = new Date()): Promise<{ state: TasksState; task: Task; changed: boolean }> {
    const current = await this.load();
    const result = restoreTask(current.state, id, now);
    if (result.changed) {
      this.persist(result.state);
    }
    return { state: result.state, task: result.task, changed: result.changed };
  }

  async permanentlyDelete(id: string, now = new Date()): Promise<{ state: TasksState; removed: boolean }> {
    const current = await this.load();
    const result = permanentlyDeleteTask(current.state, id, now);
    if (result.removed) {
      rememberDeletedTask(id);
      this.persist(result.state);
    }
    return result;
  }

  async exportJson(now = new Date()): Promise<TasksExportDocument> {
    const current = await this.load();
    return exportTasksPayload(current.state, now);
  }

  async importJson(payload: unknown, now = new Date()): Promise<TaskImportResult> {
    const current = await this.load();
    const result = importTasksPayload(current.state, payload, now);
    if (result.importedCount > 0 || result.updatedCount > 0 || result.eventsAdded > 0) {
      this.persist(result.state);
    }
    return result;
  }
}
