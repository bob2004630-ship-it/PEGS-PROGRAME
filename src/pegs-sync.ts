/**
 * PEGS · localStorage ⇄ local file sync (V0.5)
 *
 * The server owns the durable copy; localStorage stays as a fast, offline cache
 * so the existing modules keep working unchanged. Order of operations:
 *
 *   1. hydrate: read /api/pegs/state before any PEGS module mounts
 *   2. if the server is empty and this browser has data, import it once
 *   3. otherwise the server copy wins, with local-only records merged back in
 *   4. every later write mirrors its domain to the server
 *
 * The original localStorage payload is never deleted. During import it is sent
 * verbatim and kept under `backups/import-*.json` on disk.
 */

import type { PegsGoal, PegsMemory, PegsRecord, PegsState } from '../shared/pegs-state.js';
import { PEGS_STATE_VERSION, isPegsStateEmpty } from '../shared/pegs-state.js';
import { createEmptyKnowledge, deleteKnowledgeEntity, type KnowledgeState } from '../shared/knowledge.js';
import { createEmptyTasksState, sanitizeTasksState, type TasksState } from '../shared/tasks.js';
import { mergePegsState } from '../shared/pegs-merge.js';
import {
  PEGS_SYNC_STATUS_EVENT,
  PegsSyncStatusTracker,
  type PegsSyncState,
  type PegsSyncStatus
} from '../shared/sync-status.js';

const KEYS = {
  records: 'pegs.growth.records.v1',
  analyses: 'pegs.growth.analyses.v1',
  goal: 'pegs.growth.goal.v1',
  insights: 'pegs.growth.insights.v1',
  tree: 'pegs.skilltree.v1',
  reports: 'pegs.skill.reports.v1',
  snapshots: 'pegs.skilltree.snapshots.v1',
  knowledge: 'pegs.knowledge.v1',
  tasks: 'pegs.tasks.v1'
} as const;

/** Deleted record ids. Without this a reload could re-import a just-deleted entry. */
export const PEGS_TOMBSTONE_KEY = 'pegs.deleted.records.v1';
/** Deleted knowledge entity ids; protects manual curation from an older tab. */
export const PEGS_KNOWLEDGE_TOMBSTONE_KEY = 'pegs.deleted.knowledge.v1';
/** Permanently deleted task ids; protects Trash permanent delete from an older tab. */
export const PEGS_TASK_TOMBSTONE_KEY = 'pegs.deleted.tasks.v1';
const TOMBSTONE_LIMIT = 500;
const SYNC_CHANNEL = 'pegs-sync';

const CATEGORIES = new Set(['learning', 'work', 'project', 'other']);

interface LocalSnapshot {
  records: unknown[];
  analyses: unknown[];
  insights: unknown[];
  goal: unknown;
  skills: { tree: unknown; reports: unknown[]; snapshots: unknown[] };
  knowledge: unknown;
  tasks: unknown;
  raw: Record<string, string | null>;
}

export interface ImportCounts {
  records: number;
  analyses: number;
  insights: number;
  goal: number;
  reports: number;
  snapshots: number;
  treeNodes: number;
  knowledgeEntities?: number;
  knowledgeRelations?: number;
  tasks?: number;
  taskEvents?: number;
}

export interface PegsImportResponse {
  imported: boolean;
  reason?: 'already_initialized';
  backupFile?: string;
  counts?: ImportCounts;
  expected?: ImportCounts;
  dataDir?: string;
}

export type HydrationMode = 'server' | 'imported' | 'empty' | 'unavailable';

export interface HydrationResult {
  mode: HydrationMode;
  state?: PegsState;
  imported?: PegsImportResponse;
  merged?: boolean;
  error?: string;
}

let enabled = false;
let queue: Promise<void> = Promise.resolve();
/** Revision of the server state this tab last read or wrote. */
let revision = 0;
let revisionKnown = false;
let pendingWrites = 0;
let authoritativeTasks: TasksState | null = null;
let authoritativeRecords: PegsRecord[] | null = null;
let authoritativeRecordCount = 0;
let recordsOmitted = false;
let recentRecordPreview: PegsRecord[] = [];
const retryQueue = new Map<string, () => Promise<void>>();
const OFFLINE_CREATE_QUEUE_KEY = 'pegs.records.offline-creates.v1';
const syncTracker = new PegsSyncStatusTracker();
const tabId = Math.random().toString(36).slice(2);
let channel: BroadcastChannel | null = null;

class SyncConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncConflictError';
  }
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function rawValue(target: Storage, key: string): string | null {
  try {
    return target.getItem(key);
  } catch {
    return null;
  }
}

function parseJson(raw: string | null): unknown {
  if (!raw || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseList(raw: string | null, key: string): unknown[] {
  const parsed = parseJson(raw);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)[key])) {
    return (parsed as Record<string, unknown[]>)[key] as unknown[];
  }
  return [];
}

function isRecord(value: unknown, check: (raw: Record<string, unknown>) => boolean): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && check(value as Record<string, unknown>);
}

function validRecord(value: unknown): boolean {
  return isRecord(
    value,
    raw =>
      typeof raw.id === 'string' &&
      Boolean(raw.id) &&
      typeof raw.content === 'string' &&
      CATEGORIES.has(String(raw.category)) &&
      typeof raw.createdAt === 'string' &&
      Number.isFinite(Date.parse(raw.createdAt))
  );
}

function validAnalysis(value: unknown): boolean {
  return isRecord(
    value,
    raw =>
      typeof raw.id === 'string' &&
      typeof raw.recordId === 'string' &&
      typeof raw.analyzedAt === 'string' &&
      Number.isFinite(Date.parse(raw.analyzedAt)) &&
      Array.isArray(raw.findings) &&
      raw.findings.length > 0
  );
}

function validInsight(value: unknown): boolean {
  return isRecord(
    value,
    raw =>
      typeof raw.id === 'string' &&
      typeof raw.analyzedAt === 'string' &&
      Number.isFinite(Date.parse(raw.analyzedAt)) &&
      typeof raw.insight === 'object' &&
      raw.insight !== null &&
      typeof (raw.insight as Record<string, unknown>).growthSummary === 'string'
  );
}

function readLocalSnapshot(): LocalSnapshot {
  const target = storage();
  if (!target) {
    return {
      records: [],
      analyses: [],
      insights: [],
      goal: null,
      skills: { tree: null, reports: [], snapshots: [] },
      knowledge: null,
      tasks: null,
      raw: {}
    };
  }
  const raw = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, rawValue(target, key)])) as Record<string, string | null>;
  const goalEnvelope = parseJson(rawValue(target, KEYS.goal));
  const goal =
    goalEnvelope && typeof goalEnvelope === 'object' && 'goal' in (goalEnvelope as Record<string, unknown>)
      ? (goalEnvelope as Record<string, unknown>).goal
      : goalEnvelope;
  return {
    records: parseList(rawValue(target, KEYS.records), 'records'),
    analyses: parseList(rawValue(target, KEYS.analyses), 'analyses'),
    insights: parseList(rawValue(target, KEYS.insights), 'insights'),
    goal,
    skills: {
      tree: parseJson(rawValue(target, KEYS.tree)),
      reports: parseList(rawValue(target, KEYS.reports), 'reports'),
      snapshots: parseList(rawValue(target, KEYS.snapshots), 'snapshots')
    },
    knowledge: parseJson(rawValue(target, KEYS.knowledge)),
    tasks: parseJson(rawValue(target, KEYS.tasks)),
    raw
  };
}

function snapshotHasData(snapshot: LocalSnapshot): boolean {
  const treeNodes = isRecord(snapshot.skills.tree, raw => Array.isArray(raw.nodes) && raw.nodes.length > 0);
  const knowledgeEntities = isRecord(snapshot.knowledge, raw => Array.isArray(raw.entities) && raw.entities.length > 0);
  const taskItems = isRecord(snapshot.tasks, raw => Array.isArray(raw.tasks) && raw.tasks.length > 0);
  return (
    snapshot.records.length > 0 ||
    snapshot.analyses.length > 0 ||
    snapshot.insights.length > 0 ||
    snapshot.goal !== null ||
    snapshot.skills.reports.length > 0 ||
    treeNodes ||
    knowledgeEntities ||
    taskItems
  );
}

function toGoal(value: unknown): PegsGoal | null {
  if (!isRecord(value, raw => typeof raw.text === 'string' && Boolean((raw.text as string).trim()))) return null;
  const raw = value as Record<string, unknown>;
  const updatedAt = typeof raw.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : new Date().toISOString();
  return { text: String(raw.text), updatedAt };
}

function emptyLocalState(): PegsState {
  return {
    version: PEGS_STATE_VERSION,
    revision: 0,
    updatedAt: new Date().toISOString(),
    records: [],
    analyses: [],
    goal: null,
    insights: [],
    skills: { tree: null, reports: [], snapshots: [] },
    knowledge: createEmptyKnowledge(),
    tasks: createEmptyTasksState(),
    deletedRecords: [],
    deletedKnowledge: [],
    deletedTasks: []
  };
}

function importPayload(snapshot: LocalSnapshot): { state: PegsState; localStorage: Record<string, string | null> } {
  const tasksSource = authoritativeTasks ?? snapshot.tasks;
  const tasks = tasksSource ? sanitizeTasksState(tasksSource).state : createEmptyTasksState();
  const records = authoritativeRecords ?? (snapshot.records.filter(validRecord) as PegsState['records']);
  const state: PegsState = {
    ...emptyLocalState(),
    records,
    analyses: snapshot.analyses.filter(validAnalysis) as PegsState['analyses'],
    insights: snapshot.insights.filter(validInsight) as PegsState['insights'],
    goal: toGoal(snapshot.goal),
    skills: {
      tree: snapshot.skills.tree as PegsState['skills']['tree'],
      reports: snapshot.skills.reports as PegsState['skills']['reports'],
      snapshots: snapshot.skills.snapshots as PegsState['skills']['snapshots']
    },
    knowledge: (snapshot.knowledge as KnowledgeState | null) ?? createEmptyKnowledge(),
    tasks
  };
  return { state, localStorage: snapshot.raw };
}

/** Rebuilds the local cache as a full `PegsState`, using the same validators. */
function localState(): PegsState {
  return importPayload(readLocalSnapshot()).state;
}

/** Compares everything a user can see, ignoring timestamps and the revision. */
function samePegsData(left: PegsState, right: PegsState): boolean {
  const pick = (state: PegsState): string =>
    JSON.stringify({
      records: state.records,
      analyses: state.analyses,
      insights: state.insights,
      goal: state.goal,
      skills: state.skills,
      // Ignore the graph timestamp: merging always stamps it, and comparing it
      // made every cross-tab refresh look like a change (a write ping-pong).
      knowledge: { entities: state.knowledge.entities, relations: state.knowledge.relations },
      tasks: { tasks: state.tasks?.tasks ?? [], events: state.tasks?.events ?? [] },
      deletedRecords: state.deletedRecords ?? [],
      deletedKnowledge: state.deletedKnowledge ?? [],
      deletedTasks: state.deletedTasks ?? []
    });
  return pick(left) === pick(right);
}

/** Local tombstones plus the durable ones the server already holds. */
function allDeletedRecordIds(): Set<string> {
  return readDeletedRecordIds();
}

/** Merge and then enforce both local and durable knowledge & task deletions. */
function mergeWithLocal(server: PegsState): PegsState {
  let merged = mergePegsState(server, localState(), allDeletedRecordIds());
  const blocked = new Set<string>([
    ...readDeletedKnowledgeIds(),
    ...(merged.deletedKnowledge ?? []).map(entry => entry.id)
  ]);
  for (const id of blocked) {
    merged = { ...merged, knowledge: deleteKnowledgeEntity(merged.knowledge, id) };
  }
  const blockedTasks = new Set<string>([
    ...readDeletedTaskIds(),
    ...(merged.deletedTasks ?? []).map(entry => entry.id)
  ]);
  if (blockedTasks.size > 0 && merged.tasks) {
    merged = {
      ...merged,
      tasks: {
        ...merged.tasks,
        tasks: merged.tasks.tasks.filter(task => !blockedTasks.has(task.id)),
        events: merged.tasks.events.filter(event => !blockedTasks.has(event.taskId))
      }
    };
  }
  return merged;
}

function notifyDomains(): void {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent('pegs:growth-changed'));
  document.dispatchEvent(new CustomEvent('pegs:skilltree-changed'));
  document.dispatchEvent(new CustomEvent('pegs:knowledge-changed'));
  document.dispatchEvent(new CustomEvent('pegs:tasks-changed'));
}

function writeLocalState(
  state: PegsState,
  options: { omitted?: boolean; totalRecords?: number } = {}
): void {
  const omitted = options.omitted ?? false;
  recordsOmitted = omitted;
  authoritativeTasks = state.tasks ?? createEmptyTasksState();
  recentRecordPreview = (state.records ?? []).slice(0, 20);
  authoritativeRecordCount = options.totalRecords ?? (state.records?.length ?? 0);
  authoritativeRecords = omitted ? null : (state.records ?? []);
  const target = storage();
  if (!target) return;
  const updatedAt = state.updatedAt || new Date().toISOString();
  const put = (key: string, value: string): void => {
    try {
      target.setItem(key, value);
    } catch {
      /* The server copy is authoritative; a full cache must not break the boot. */
    }
  };
  const remove = (key: string): void => {
    try {
      target.removeItem(key);
    } catch {
      /* best effort */
    }
  };

  if (!omitted || (state.records?.length ?? 0) <= 500) {
    put(KEYS.records, JSON.stringify({ version: 1, updatedAt, records: state.records }));
  } else {
    put(KEYS.records, JSON.stringify({ version: 1, updatedAt, records: recentRecordPreview }));
  }
  put(KEYS.analyses, JSON.stringify({ version: 1, updatedAt, analyses: state.analyses }));
  put(KEYS.insights, JSON.stringify({ version: 1, updatedAt, insights: state.insights }));
  put(KEYS.reports, JSON.stringify({ version: 1, updatedAt, reports: state.skills.reports }));
  put(KEYS.snapshots, JSON.stringify({ version: 1, snapshots: state.skills.snapshots }));
  if (state.goal) put(KEYS.goal, JSON.stringify({ version: 1, goal: state.goal }));
  else remove(KEYS.goal);
  if (state.skills.tree) put(KEYS.tree, JSON.stringify(state.skills.tree));
  else remove(KEYS.tree);
  put(KEYS.knowledge, JSON.stringify(state.knowledge ?? createEmptyKnowledge()));
  put(KEYS.tasks, JSON.stringify(state.tasks ?? createEmptyTasksState()));
}

async function request<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  const response = await fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
    ...init
  });
  const data = (await response.json().catch(() => null)) as T | null;
  return { status: response.status, data };
}

interface WriteAnswer {
  status: number;
  data: Record<string, unknown> | null;
}

/** Every write names the revision this tab read, so the server can refuse a stale one. */
async function sendPut(path: string, payload: unknown): Promise<WriteAnswer> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (revisionKnown) headers['x-pegs-revision'] = String(revision);
  const response = await fetch(path, {
    method: 'PUT',
    headers,
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000)
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, data };
}

function report(state: PegsSyncState, detail?: string): void {
  const status = syncTracker.set(state, { pending: pendingWrites, detail });
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent<PegsSyncStatus>(PEGS_SYNC_STATUS_EVENT, { detail: status }));
  }
}

/** Last known sync state, for a badge that mounts after the fact. */
export function getSyncStatus(): PegsSyncStatus {
  return syncTracker.current;
}

export function subscribeSyncStatus(listener: (status: PegsSyncStatus) => void): () => void {
  return syncTracker.subscribe(listener);
}

function broadcast(type: 'state-changed' | 'record-deleted' | 'knowledge-deleted' | 'task-deleted', id?: string): void {
  try {
    channel?.postMessage({ type, tabId, id });
  } catch {
    /* A closed channel only means this tab cannot notify its siblings. */
  }
}

function adoptServerState(
  state: PegsState,
  options: { omitted?: boolean; totalRecords?: number } = {}
): void {
  if (Number.isFinite(state.revision)) revision = state.revision;
  revisionKnown = true;
  writeLocalState(state, options);
  notifyDomains();
}

/**
 * The server refused a stale write (409) or a client without a revision (428).
 * Merge the newest server copy with this tab's cache and retry the full state,
 * at most twice, then surface the conflict instead of pretending it saved.
 */
async function reconcileConflict(answer: WriteAnswer): Promise<boolean> {
  let server = answer.data?.state as PegsState | undefined;
  let serverRevision = Number(answer.data?.revision);
  if (!server || !Number.isFinite(serverRevision)) {
    const latest = await request<PegsStateRead>('/api/pegs/state');
    if (latest.status !== 200 || !latest.data?.state) return false;
    server = latest.data.state;
    serverRevision = server.revision;
  }
  let merged = mergeWithLocal(server);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    revision = serverRevision;
    revisionKnown = true;
    const retry = await sendPut('/api/pegs/state', merged);
    if (retry.status === 200 && retry.data?.state) {
      adoptServerState(retry.data.state as PegsState);
      broadcast('state-changed');
      return true;
    }
    if ((retry.status === 409 || retry.status === 428) && retry.data?.state) {
      const newest = retry.data.state as PegsState;
      const newestRevision = Number(retry.data.revision);
      if (!Number.isFinite(newestRevision)) break;
      serverRevision = newestRevision;
      merged = mergeWithLocal(newest);
      continue;
    }
    break;
  }
  // Keep the union locally so nothing this tab wrote disappears.
  writeLocalState(merged);
  notifyDomains();
  return false;
}

async function refreshFromServer(): Promise<void> {
  if (!enabled) return;
  const result = await request<PegsStateRead>('/api/pegs/state?summary=1');
  if (result.status !== 200 || !result.data?.state) return;
  const server = result.data.state;
  const omitted = Boolean(result.data.recordsOmitted);
  const totalRecords = result.data.counts?.records ?? server.records.length;
  // Ignore an out-of-order read from before this tab's own last write.
  if (revisionKnown && server.revision < revision) return;
  if (omitted) {
    // Only merge non-record domains when records are summary-truncated, so a
    // partial record array can never overwrite or tombstone older history.
    const merged = mergeWithLocal({ ...server, records: [] });
    const serverComparable: PegsState = { ...server, records: [] };
    const mergedComparable: PegsState = { ...merged, records: [] };
    if (samePegsData(serverComparable, mergedComparable)) {
      adoptServerState(server, { omitted: true, totalRecords });
      return;
    }
    revision = server.revision;
    revisionKnown = true;
    const patchBody: Record<string, unknown> = { ...merged };
    delete patchBody.records;
    const pushed = await sendPut('/api/pegs/state', patchBody);
    if (pushed.status === 200 && pushed.data?.state) {
      const next = pushed.data.state as PegsState;
      const nextTotal = (pushed.data.counts as ImportCounts | undefined)?.records ?? next.records.length;
      adoptServerState(
        nextTotal > 20 ? { ...next, records: next.records.slice(0, 20) } : next,
        { omitted: nextTotal > 20, totalRecords: nextTotal }
      );
      broadcast('state-changed');
    } else {
      writeLocalState(server, { omitted: true, totalRecords });
      notifyDomains();
    }
    return;
  }

  const merged = mergeWithLocal(server);
  if (samePegsData(server, merged)) {
    adoptServerState(server);
    return;
  }
  revision = server.revision;
  revisionKnown = true;
  const pushed = await sendPut('/api/pegs/state', merged);
  if (pushed.status === 200 && pushed.data?.state) {
    adoptServerState(pushed.data.state as PegsState);
    broadcast('state-changed');
  } else {
    writeLocalState(merged);
    notifyDomains();
  }
}

async function putDomain(path: string, payload: unknown): Promise<void> {
  const answer = await sendPut(path, payload);
  if (answer.status === 200) {
    const nextRevision = Number(answer.data?.revision);
    if (Number.isFinite(nextRevision)) {
      revision = nextRevision;
      revisionKnown = true;
    }
    broadcast('state-changed');
    return;
  }
  if (answer.status === 409 || answer.status === 428) {
    report('conflict');
    const ok = await reconcileConflict(answer);
    if (!ok) {
      throw new SyncConflictError('Another tab saved first. This tab reloaded the newest copy; retry the change.');
    }
    return;
  }
  throw new Error(`Local sync failed (${answer.status}).`);
}

/**
 * Waits until every queued mirror write has reached the server. Callers that need
 * the authoritative copy immediately (an AI run right after a save) use this so a
 * pending PUT cannot make the server look one record behind.
 */
export function flushPegsSync(): Promise<void> {
  return queue.then(
    () => undefined,
    () => undefined
  );
}

/** Re-sends writes that failed while the local server was unreachable. */
export function retryPendingSync(): void {
  if (!enabled || retryQueue.size === 0) return;
  const waiting = [...retryQueue.entries()];
  retryQueue.clear();
  for (const [key, task] of waiting) enqueue(key, task);
}

function enqueue(key: string, task: () => Promise<void>): void {
  if (!enabled) return;
  pendingWrites += 1;
  // The change is already in localStorage, which is what `local` means.
  report('local');
  queue = queue
    .then(async () => {
      report('syncing');
      try {
        await task();
        retryQueue.delete(key);
      } catch (error) {
        retryQueue.set(key, task);
        throw error;
      } finally {
        pendingWrites = Math.max(0, pendingWrites - 1);
      }
      if (pendingWrites === 0) report('synced');
    })
    .catch(error => {
      const message = error instanceof Error ? error.message : 'Local sync failed.';
      report(error instanceof SyncConflictError ? 'conflict' : 'error', message);
      document.dispatchEvent(new CustomEvent<string>('pegs:sync-error', { detail: message }));
    });
}

function openChannel(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(SYNC_CHANNEL);
    channel.onmessage = event => {
      const data = event.data as { type?: unknown; tabId?: unknown; id?: unknown } | null;
      if (!data || data.tabId === tabId) return;
      if (data.type === 'record-deleted' && typeof data.id === 'string') rememberDeletedRecord(data.id);
      if (data.type === 'knowledge-deleted' && typeof data.id === 'string') rememberDeletedKnowledge(data.id);
      if (data.type === 'task-deleted' && typeof data.id === 'string') rememberDeletedTask(data.id);
      // Pull the newer copy after this tab's own queued writes have landed.
      void queue.then(() => refreshFromServer()).catch(() => undefined);
    };
  } catch {
    channel = null;
  }
}

/**
 * Runs once, before any PEGS module mounts. Never throws: when the local API is
 * unavailable the browser simply keeps using localStorage as in V0.4.
 */
function readOfflineRecordQueue(): PegsRecord[] {
  const target = storage();
  if (!target) return [];
  const parsed = parseJson(rawValue(target, OFFLINE_CREATE_QUEUE_KEY));
  return Array.isArray(parsed) ? (parsed.filter(validRecord) as PegsRecord[]) : [];
}

function writeOfflineRecordQueue(records: PegsRecord[]): void {
  const target = storage();
  if (!target) return;
  try {
    if (records.length === 0) target.removeItem(OFFLINE_CREATE_QUEUE_KEY);
    else target.setItem(OFFLINE_CREATE_QUEUE_KEY, JSON.stringify(records));
  } catch {
    /* best effort */
  }
}

export function rememberOfflineRecordCreate(record: PegsRecord): void {
  const current = readOfflineRecordQueue().filter(item => item.id !== record.id);
  writeOfflineRecordQueue([record, ...current].slice(0, 200));
}

export async function hydratePegsFromServer(): Promise<HydrationResult> {
  const snapshot = readLocalSnapshot();
  try {
    const first = await request<PegsStateRead>('/api/pegs/state?summary=1');
    if (first.status !== 200 || !first.data?.state) throw new Error(`Local API returned ${first.status}.`);

    let server = first.data.state;
    let omitted = Boolean(first.data.recordsOmitted);
    let totalRecords = first.data.counts?.records ?? server.records.length;
    let mode: HydrationMode = 'server';
    let imported: PegsImportResponse | undefined;
    if (isPegsStateEmpty(server)) {
      if (!snapshotHasData(snapshot)) {
        authoritativeTasks = server.tasks ?? createEmptyTasksState();
        authoritativeRecords = server.records ?? [];
        authoritativeRecordCount = 0;
        recordsOmitted = false;
        recentRecordPreview = [];
        revision = server.revision;
        revisionKnown = true;
        enabled = true;
        openChannel();
        report('synced');
        return { mode: 'empty', state: server };
      }
      const importedAnswer = await request<PegsImportResponse>('/api/pegs/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(importPayload(snapshot))
      });
      if (importedAnswer.status === 201 && importedAnswer.data?.imported) {
        imported = importedAnswer.data;
        mode = 'imported';
        // The import is one atomic write; read it back to learn its revision.
        const after = await request<PegsStateRead>('/api/pegs/state?summary=1');
        if (after.status !== 200 || !after.data?.state) throw new Error('The imported state could not be read back.');
        server = after.data.state;
        omitted = Boolean(after.data.recordsOmitted);
        totalRecords = after.data.counts?.records ?? server.records.length;
      } else if (importedAnswer.status === 409) {
        const retry = await request<PegsStateRead>('/api/pegs/state?summary=1');
        if (retry.status !== 200 || !retry.data?.state) throw new Error('The server state could not be reloaded.');
        server = retry.data.state;
        omitted = Boolean(retry.data.recordsOmitted);
        totalRecords = retry.data.counts?.records ?? server.records.length;
      } else {
        throw new Error(importedAnswer.data?.reason || `Import failed (${importedAnswer.status}).`);
      }
    }

    revision = server.revision;
    revisionKnown = true;

    let changed = false;
    if (omitted) {
      // Flush any records created while offline safely via incremental POST.
      const queuedCreates = readOfflineRecordQueue();
      if (queuedCreates.length > 0) {
        const remaining: PegsRecord[] = [];
        for (const rec of queuedCreates) {
          try {
            const headers: Record<string, string> = {
              'content-type': 'application/json',
              'x-pegs-revision': String(revision)
            };
            const res = await request<{ revision?: number; counts?: ImportCounts }>('/api/pegs/records/create', {
              method: 'POST',
              headers,
              body: JSON.stringify({ record: rec })
            });
            if ((res.status === 200 || res.status === 201) && res.data && Number.isFinite(Number(res.data.revision))) {
              revision = Number(res.data.revision);
              totalRecords = res.data.counts?.records ?? totalRecords + 1;
              recentRecordPreview = [rec, ...recentRecordPreview.filter(item => item.id !== rec.id)].slice(0, 20);
            } else {
              remaining.push(rec);
            }
          } catch {
            remaining.push(rec);
          }
        }
        writeOfflineRecordQueue(remaining);
      }

      const merged = mergeWithLocal({ ...server, records: [] });
      changed = !samePegsData({ ...server, records: [] }, { ...merged, records: [] });
      if (changed) {
        const patchBody: Record<string, unknown> = { ...merged };
        delete patchBody.records;
        const saved = await sendPut('/api/pegs/state', patchBody);
        if (saved.status === 200 && saved.data?.state) {
          const next = saved.data.state as PegsState;
          totalRecords = (saved.data.counts as ImportCounts | undefined)?.records ?? totalRecords;
          server = next.records.length > 20 ? { ...next, records: next.records.slice(0, 20) } : next;
          revision = server.revision;
        }
      }
      writeLocalState(server, { omitted: true, totalRecords });
    } else {
      writeOfflineRecordQueue([]);
      const merged = mergeWithLocal(server);
      changed = !samePegsData(server, merged);
      if (changed) {
        const saved = await sendPut('/api/pegs/state', merged);
        if (saved.status === 200 && saved.data?.state) {
          server = saved.data.state as PegsState;
          revision = server.revision;
        } else if (saved.status === 409 || saved.status === 428) {
          const ok = await reconcileConflict(saved);
          if (ok) {
            const latest = await request<PegsStateRead>('/api/pegs/state?summary=1');
            if (latest.status === 200 && latest.data?.state) {
              server = latest.data.state;
              omitted = Boolean(latest.data.recordsOmitted);
              totalRecords = latest.data.counts?.records ?? server.records.length;
            }
          }
        }
      }
      writeLocalState(server, { omitted, totalRecords });
    }

    enabled = true;
    openChannel();
    if (typeof window !== 'undefined') window.addEventListener('online', retryPendingSync);
    report('synced');
    return { mode, state: server, merged: changed, imported };
  } catch (error) {
    enabled = false;
    return { mode: 'unavailable', error: error instanceof Error ? error.message : 'The local PEGS API is unavailable.' };
  }
}

interface PegsStateRead {
  state: PegsState;
  status: string;
  counts?: ImportCounts;
  recordsOmitted?: boolean;
}

/* ---------------- write mirrors ---------------- */

export function getAuthoritativeRecords(): PegsRecord[] | null {
  return authoritativeRecords;
}

export function getRecordSummary(): { omitted: boolean; total: number; recent: PegsRecord[] } {
  return {
    omitted: recordsOmitted,
    total: authoritativeRecordCount,
    recent: recentRecordPreview
  };
}

async function postIncrementalRecord<T extends Record<string, unknown>>(
  endpoint: '/api/pegs/records/create' | '/api/pegs/records/archive' | '/api/pegs/records/delete',
  payload: Record<string, unknown>
): Promise<T> {
  await flushPegsSync();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!revisionKnown) {
      const latest = await request<PegsStateRead>('/api/pegs/state?summary=1');
      if (latest.status === 200 && latest.data?.state) {
        revision = latest.data.state.revision;
        revisionKnown = true;
      }
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (revisionKnown) headers['x-pegs-revision'] = String(revision);
    const response = await request<Record<string, unknown>>(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });
    if (response.status >= 200 && response.status < 300 && response.data) {
      const nextRev = Number(response.data.revision);
      if (Number.isFinite(nextRev)) {
        revision = nextRev;
        revisionKnown = true;
      }
      const nextCount = Number((response.data.counts as ImportCounts | undefined)?.records);
      if (Number.isFinite(nextCount)) authoritativeRecordCount = nextCount;
      broadcast('state-changed');
      report('synced');
      return response.data as T;
    }
    if ((response.status === 409 || response.status === 428) && response.data) {
      const serverRev = Number(response.data.revision);
      if (Number.isFinite(serverRev)) {
        revision = serverRev;
        revisionKnown = true;
        continue;
      }
    }
    const errMsg = typeof response.data?.error === 'string' ? response.data.error : `Record update failed (${response.status}).`;
    throw new Error(errMsg);
  }
  throw new SyncConflictError('Another tab saved first. Retry the record change.');
}

export async function syncRecordCreate(record: PegsRecord): Promise<PegsRecord> {
  const result = await postIncrementalRecord<{ record?: PegsRecord; counts?: ImportCounts }>('/api/pegs/records/create', { record });
  const saved = result.record ?? record;
  recentRecordPreview = [saved, ...recentRecordPreview.filter(item => item.id !== saved.id)].slice(0, 20);
  if (authoritativeRecords) {
    authoritativeRecords = [saved, ...authoritativeRecords.filter(item => item.id !== saved.id)];
  }
  return saved;
}

export async function syncRecordArchive(id: string, archived: boolean): Promise<PegsRecord | null> {
  const result = await postIncrementalRecord<{ record?: PegsRecord }>('/api/pegs/records/archive', { id, archived });
  const updated = result.record ?? null;
  if (updated) {
    recentRecordPreview = recentRecordPreview.map(item => (item.id === updated.id ? updated : item));
    if (authoritativeRecords) {
      authoritativeRecords = authoritativeRecords.map(item => (item.id === updated.id ? updated : item));
    }
  }
  return updated;
}

export async function syncRecordDelete(id: string): Promise<void> {
  await postIncrementalRecord<{ deleted?: boolean }>('/api/pegs/records/delete', { id });
  recentRecordPreview = recentRecordPreview.filter(item => item.id !== id);
  if (authoritativeRecords) {
    authoritativeRecords = authoritativeRecords.filter(item => item.id !== id);
  }
}

export function syncGrowthRecords(records: unknown[]): void {
  authoritativeRecords = records as PegsRecord[];
  enqueue('records', () => putDomain('/api/pegs/records', { records }));
}

export function syncGrowthAnalyses(analyses: unknown[]): void {
  enqueue('analyses', () => putDomain('/api/pegs/analyses', { analyses }));
}

export function syncGrowthInsights(insights: unknown[]): void {
  enqueue('insights', () => putDomain('/api/pegs/insights', { insights }));
}

export function syncGrowthGoal(goal: PegsGoal | null): void {
  enqueue('goal', () => putDomain('/api/pegs/goal', { goal }));
}

export function syncSkillTree(tree: unknown): void {
  enqueue('skills.tree', () => putDomain('/api/pegs/skills', { tree }));
}

export function syncSkillReports(reports: unknown[]): void {
  enqueue('skills.reports', () => putDomain('/api/pegs/skills', { reports }));
}

export function syncSkillSnapshots(snapshots: unknown[]): void {
  enqueue('skills.snapshots', () => putDomain('/api/pegs/skills', { snapshots }));
}

export function syncKnowledge(knowledge: unknown): void {
  enqueue('knowledge', () => putDomain('/api/pegs/knowledge', { knowledge }));
}

export function getAuthoritativeTasks(): TasksState | null {
  return authoritativeTasks;
}

export function isServerSyncEnabled(): boolean {
  return enabled;
}

export function syncTasks(tasks: TasksState): void {
  authoritativeTasks = tasks;
  enqueue('tasks', () => putDomain('/api/pegs/tasks', { tasks }));
}

/* ---------------- deletion tombstones ---------------- */

interface TombstoneEntry {
  id: string;
  at: string;
}

function readTombstones(key: string): TombstoneEntry[] {
  const target = storage();
  if (!target) return [];
  try {
    const raw = target.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { records?: unknown };
    if (!Array.isArray(parsed.records)) return [];
    return parsed.records
      .filter((item): item is TombstoneEntry => Boolean(item) && typeof item === 'object' && typeof (item as TombstoneEntry).id === 'string')
      .slice(0, TOMBSTONE_LIMIT);
  } catch {
    return [];
  }
}

function rememberTombstone(key: string, id: string): void {
  if (!id) return;
  const target = storage();
  if (!target) return;
  const entries = readTombstones(key);
  if (entries.some(entry => entry.id === id)) return;
  const next = [{ id, at: new Date().toISOString() }, ...entries].slice(0, TOMBSTONE_LIMIT);
  try {
    target.setItem(key, JSON.stringify({ version: 1, records: next }));
  } catch {
    /* best effort */
  }
}

export function readDeletedRecordIds(): Set<string> {
  return new Set(readTombstones(PEGS_TOMBSTONE_KEY).map(entry => entry.id));
}

export function readDeletedKnowledgeIds(): Set<string> {
  return new Set(readTombstones(PEGS_KNOWLEDGE_TOMBSTONE_KEY).map(entry => entry.id));
}

export function readDeletedTaskIds(): Set<string> {
  return new Set(readTombstones(PEGS_TASK_TOMBSTONE_KEY).map(entry => entry.id));
}

/**
 * Called synchronously when the owner deletes a record. Hydration uses the same
 * list, so a reload that races the server mirror can never resurrect the entry.
 */
export function rememberDeletedRecord(id: string): void {
  rememberTombstone(PEGS_TOMBSTONE_KEY, id);
  broadcast('record-deleted', id);
}

/** Same protection for a hand-deleted knowledge entity. */
export function rememberDeletedKnowledge(id: string): void {
  rememberTombstone(PEGS_KNOWLEDGE_TOMBSTONE_KEY, id);
  broadcast('knowledge-deleted', id);
}

/** Same protection for a permanently deleted task (never used for soft-delete). */
export function rememberDeletedTask(id: string): void {
  rememberTombstone(PEGS_TASK_TOMBSTONE_KEY, id);
  broadcast('task-deleted', id);
}

export function saveGrowthMemory(memory: PegsMemory): Promise<PegsMemory> {
  return request<{ memory: PegsMemory }>('/api/pegs/memory', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memory })
  }).then(result => {
    if (result.status !== 200 || !result.data?.memory) throw new Error('The growth memory could not be saved.');
    return result.data.memory;
  });
}
