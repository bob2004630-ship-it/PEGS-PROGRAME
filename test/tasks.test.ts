/**
 * PEGS V0.7.1 · Long-Term Task Management, Archive, Statistics & Durability Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  archiveTask,
  computeTaskStats,
  createEmptyTasksState,
  createTask,
  exportTasksPayload,
  filterActiveTasks,
  filterArchivedTasks,
  getTaskEvents,
  groupArchivedByYearMonth,
  importTasksPayload,
  permanentlyDeleteTask,
  restoreTask,
  softDeleteTask,
  transitionTaskStatus,
  unarchiveTask,
  updateTask,
  TaskValidationError
} from '../shared/tasks.js';
import { createEmptyState, type PegsState } from '../shared/pegs-state.js';
import { mergePegsState } from '../shared/pegs-merge.js';
import { PegsFileStore, stateCounts } from '../server/pegs-store.js';
import { handleApiRequest } from '../server/api.js';

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pegs-tasks-'));
}

test('task lifecycle: create, edit (preserving createdAt), complete, reopen, cancel, archive, unarchive', () => {
  const t0 = new Date('2026-11-01T09:00:00.000Z');
  const t1 = new Date('2026-11-02T10:30:00.000Z');
  const t2 = new Date('2026-11-03T14:15:00.000Z');
  const t3 = new Date('2026-11-04T08:00:00.000Z');
  const t4 = new Date('2026-11-05T12:00:00.000Z');
  const t5 = new Date('2026-11-06T16:45:00.000Z');

  let state = createEmptyTasksState(t0.toISOString());
  assert.throws(() => createTask(state, { title: '   ' }, t0), TaskValidationError);

  const created = createTask(
    state,
    { id: 'tsk_alpha', title: 'Write SPI DMA driver', description: 'Use circular buffer', dueAt: '2026-11-10', linkedRecordIds: ['gr_1'] },
    t0
  );
  state = created.state;
  assert.equal(created.changed, true);
  assert.equal(created.task.status, 'todo');
  assert.equal(created.task.createdAt, t0.toISOString());
  assert.deepEqual(created.task.linkedRecordIds, ['gr_1']);

  // Duplicate create with same id is idempotent
  const dup = createTask(state, { id: 'tsk_alpha', title: 'Should not duplicate' }, t1);
  assert.equal(dup.changed, false);
  assert.equal(dup.state.tasks.length, 1);

  // Edit preserves createdAt
  const edited = updateTask(state, 'tsk_alpha', { title: 'Write SPI DMA driver v2', description: 'Verified on STM32' }, t1);
  state = edited.state;
  assert.equal(edited.task.createdAt, t0.toISOString());
  assert.equal(edited.task.updatedAt, t1.toISOString());
  assert.equal(edited.task.title, 'Write SPI DMA driver v2');

  // Complete records exact completedAt
  const completed = transitionTaskStatus(state, 'tsk_alpha', 'done', t2);
  state = completed.state;
  assert.equal(completed.task.status, 'done');
  assert.equal(completed.task.completedAt, t2.toISOString());

  // Reopen clears completedAt and records reopened event
  const reopened = transitionTaskStatus(state, 'tsk_alpha', 'todo', t3);
  state = reopened.state;
  assert.equal(reopened.task.status, 'todo');
  assert.equal(reopened.task.completedAt, null);

  // Re-complete and then archive without changing completedAt
  state = transitionTaskStatus(state, 'tsk_alpha', 'done', t4).state;
  const archived = archiveTask(state, 'tsk_alpha', t5);
  state = archived.state;
  assert.equal(archived.task.archivedAt, t5.toISOString());
  assert.equal(archived.task.completedAt, t4.toISOString());
  assert.equal(archived.task.status, 'done');

  // Unarchive restores to active list keeping completedAt
  const unarchived = unarchiveTask(state, 'tsk_alpha', t5);
  state = unarchived.state;
  assert.equal(unarchived.task.archivedAt, null);
  assert.equal(unarchived.task.completedAt, t4.toISOString());

  // Allow archiving unfinished / cancelled tasks while preserving actual status
  const cancelledTask = createTask(state, { id: 'tsk_beta', title: 'Deprecated task' }, t0);
  state = transitionTaskStatus(cancelledTask.state, 'tsk_beta', 'cancelled', t1).state;
  state = archiveTask(state, 'tsk_beta', t2).state;
  const beta = state.tasks.find(t => t.id === 'tsk_beta');
  assert.equal(beta?.status, 'cancelled');
  assert.equal(beta?.archivedAt, t2.toISOString());

  const events = getTaskEvents(state, 'tsk_alpha');
  assert.deepEqual(
    events.map(e => e.eventType),
    ['created', 'updated', 'completed', 'reopened', 'completed', 'archived', 'unarchived']
  );
});

test('soft delete, restore, permanent delete, and stale-tab tombstone protection', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);

  let tasks = createEmptyTasksState();
  tasks = createTask(tasks, { id: 'tsk_1', title: 'Keep me' }).state;
  tasks = createTask(tasks, { id: 'tsk_2', title: 'Trash me' }).state;
  tasks = softDeleteTask(tasks, 'tsk_2').state;

  const t2Soft = tasks.tasks.find(t => t.id === 'tsk_2');
  assert.ok(t2Soft?.deletedAt);

  // Restore brings it back cleanly
  tasks = restoreTask(tasks, 'tsk_2').state;
  assert.equal(tasks.tasks.find(t => t.id === 'tsk_2')?.deletedAt, null);

  // Persist, then permanently delete tsk_2
  const initial = await store.writeState({ ...createEmptyState(), tasks });
  const perm = permanentlyDeleteTask(initial.tasks, 'tsk_2');
  assert.equal(perm.removed, true);

  const afterPerm = await store.patchStateChecked(() => ({ tasks: perm.state }), initial.revision);
  assert.equal(afterPerm.conflict, false);
  assert.deepEqual(afterPerm.state.tasks.tasks.map(t => t.id), ['tsk_1']);
  assert.deepEqual(afterPerm.state.deletedTasks.map(d => d.id), ['tsk_2']);

  // Stale tab still holds tsk_2 in cache and merges against server
  const staleTab: PegsState = {
    ...afterPerm.state,
    tasks,
    deletedTasks: []
  };
  const merged = mergePegsState(afterPerm.state, staleTab, new Set());
  assert.deepEqual(merged.tasks.tasks.map(t => t.id), ['tsk_1'], 'permanently deleted task cannot be resurrected');

  await fs.rm(dir, { recursive: true, force: true });
});

test('statistics consistency across archive, double-complete, reopen, cancelled, trash, and cross-year history', () => {
  const now = new Date(2026, 10, 24, 15, 0, 0); // 2026-11-24 local time
  const d2024 = new Date(2024, 4, 10, 10, 0, 0);
  const d2025 = new Date(2025, 8, 15, 10, 0, 0);
  const dThisMonth = new Date(2026, 10, 5, 10, 0, 0);
  const dThisWeek = new Date(2026, 10, 23, 11, 0, 0); // Monday of 2026-11-24 week

  let state = createEmptyTasksState();
  state = createTask(state, { id: 't_2024', title: '2024 item' }, d2024).state;
  state = transitionTaskStatus(state, 't_2024', 'done', d2024).state;

  state = createTask(state, { id: 't_2025', title: '2025 item' }, d2025).state;
  state = transitionTaskStatus(state, 't_2025', 'done', d2025).state;

  state = createTask(state, { id: 't_month', title: 'Nov item' }, dThisMonth).state;
  state = transitionTaskStatus(state, 't_month', 'done', dThisMonth).state;
  // Double-clicking complete must not alter completedAt or create duplicate completion count
  const doubleComplete = transitionTaskStatus(state, 't_month', 'done', dThisWeek);
  assert.equal(doubleComplete.changed, false);
  state = doubleComplete.state;

  state = createTask(state, { id: 't_week', title: 'Week item' }, dThisWeek).state;
  // Complete -> reopen -> complete again must count as 1 completed task at final completedAt
  state = transitionTaskStatus(state, 't_week', 'done', dThisMonth).state;
  state = transitionTaskStatus(state, 't_week', 'todo', dThisWeek).state;
  state = transitionTaskStatus(state, 't_week', 'done', dThisWeek).state;

  state = createTask(state, { id: 't_todo', title: 'Pending item' }, dThisWeek).state;
  state = createTask(state, { id: 't_prog', title: 'Active item', status: 'in_progress' }, dThisWeek).state;
  state = createTask(state, { id: 't_cancel', title: 'Cancelled item' }, dThisWeek).state;
  state = transitionTaskStatus(state, 't_cancel', 'cancelled', dThisWeek).state;
  state = createTask(state, { id: 't_trash', title: 'Deleted item' }, dThisWeek).state;
  state = transitionTaskStatus(state, 't_trash', 'done', dThisWeek).state;
  state = softDeleteTask(state, 't_trash', now).state;

  const beforeArchive = computeTaskStats(state, now);
  assert.equal(beforeArchive.activeTodoCount, 1);
  assert.equal(beforeArchive.activeInProgressCount, 1);
  assert.equal(beforeArchive.totalCreatedCount, 7); // excludes t_trash
  assert.equal(beforeArchive.totalCompletedCount, 4); // t_2024, t_2025, t_month, t_week
  assert.equal(beforeArchive.cancelledCount, 1);
  assert.equal(beforeArchive.deletedCount, 1);
  assert.equal(beforeArchive.completedThisWeek, 1); // only t_week
  assert.equal(beforeArchive.completedThisMonth, 2); // t_month + t_week
  assert.equal(beforeArchive.completedThisYear, 2);
  assert.equal(beforeArchive.effectiveTotalCount, 6); // 7 - 1 cancelled
  assert.equal(beforeArchive.completionRate, 66.7);

  // Archive historical done tasks: stats (totalCreated, totalCompleted, period counts, rate) stay identical!
  state = archiveTask(state, 't_2024', new Date(2024, 5, 1)).state;
  state = archiveTask(state, 't_2025', new Date(2025, 9, 1)).state;
  state = archiveTask(state, 't_month', now).state;
  const afterArchive = computeTaskStats(state, now);

  assert.equal(afterArchive.totalCreatedCount, beforeArchive.totalCreatedCount);
  assert.equal(afterArchive.totalCompletedCount, beforeArchive.totalCompletedCount);
  assert.equal(afterArchive.completedThisWeek, beforeArchive.completedThisWeek);
  assert.equal(afterArchive.completedThisMonth, beforeArchive.completedThisMonth);
  assert.equal(afterArchive.completedThisYear, beforeArchive.completedThisYear);
  assert.equal(afterArchive.completionRate, beforeArchive.completionRate);
  assert.equal(afterArchive.archivedTotalCount, 3);
  assert.equal(afterArchive.archivedDoneCount, 3);

  // Cross-year archive grouping & breakdown
  const groups = groupArchivedByYearMonth(state.tasks);
  assert.deepEqual(groups.map(g => g.yearMonth), ['2026-11', '2025-10', '2024-06']);
  assert.equal(afterArchive.yearlyBreakdown.length, 3);
  assert.deepEqual(afterArchive.yearlyBreakdown.map(y => y.year), ['2026', '2025', '2024']);
});

test('handles 1,250+ tasks across search, archive grouping, stats, and file persistence', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  let tasksState = createEmptyTasksState();
  const baseMs = Date.UTC(2025, 0, 1, 8, 0, 0);

  for (let i = 0; i < 1250; i += 1) {
    const at = new Date(baseMs + i * 3600_000);
    const created = createTask(
      tasksState,
      {
        id: `tsk_bulk_${i}`,
        title: i % 50 === 0 ? `Benchmark SPI target #${i}` : `Routine task #${i}`,
        description: i % 25 === 0 ? 'Embedded systems work' : '',
        status: 'todo'
      },
      at
    );
    tasksState = created.state;
    if (i % 3 === 0) {
      tasksState = transitionTaskStatus(tasksState, `tsk_bulk_${i}`, 'done', new Date(at.getTime() + 600_000)).state;
    }
    if (i < 400) {
      tasksState = archiveTask(tasksState, `tsk_bulk_${i}`, new Date(at.getTime() + 1200_000)).state;
    }
  }

  const matched = filterActiveTasks(tasksState.tasks, { query: 'Benchmark SPI' });
  assert.ok(matched.length > 0);
  const archivedSearch = filterArchivedTasks(tasksState.tasks, { query: 'Benchmark SPI' });
  assert.equal(archivedSearch.length, 8); // indices 0, 50, 100, ..., 350

  const stats = computeTaskStats(tasksState, new Date(baseMs + 1300 * 3600_000));
  assert.equal(stats.totalCreatedCount, 1250);
  assert.equal(stats.archivedTotalCount, 400);
  assert.equal(stats.totalCompletedCount, 417); // Math.ceil(1250 / 3)

  const written = await store.writeState({ ...createEmptyState(), tasks: tasksState });
  const restarted = new PegsFileStore(dir);
  const readBack = await restarted.readState();
  assert.equal(readBack.state.tasks.tasks.length, 1250);
  assert.equal(readBack.state.revision, written.revision);
  assert.equal(stateCounts(readBack.state).tasks, 1250);

  await fs.rm(dir, { recursive: true, force: true });
});

test('JSON export and deduplicated import protect against duplicate tasks and invalid payloads', () => {
  let state = createEmptyTasksState();
  state = createTask(state, { id: 'tsk_a', title: 'Task A', description: 'Original' }, new Date('2026-11-01T00:00:00.000Z')).state;
  state = transitionTaskStatus(state, 'tsk_a', 'done', new Date('2026-11-02T00:00:00.000Z')).state;
  state = createTask(state, { id: 'tsk_b', title: 'Task B' }, new Date('2026-11-03T00:00:00.000Z')).state;

  const exported = exportTasksPayload(state);
  assert.equal(exported.kind, 'tasks-export');
  assert.equal(exported.count, 2);

  // Importing into empty state adds both
  const firstImport = importTasksPayload(createEmptyTasksState(), exported);
  assert.equal(firstImport.importedCount, 2);
  assert.equal(firstImport.state.tasks.length, 2);

  // Importing the same export again produces 0 duplicates
  const secondImport = importTasksPayload(firstImport.state, exported);
  assert.equal(secondImport.importedCount, 0);
  assert.equal(secondImport.updatedCount, 0);
  assert.equal(secondImport.skippedCount, 2);
  assert.equal(secondImport.state.tasks.length, 2);

  // Reject invalid JSON structure
  assert.throws(() => importTasksPayload(state, { invalid: true }), TaskValidationError);
});

test('concurrent revision protection and multi-tab task merge preserve both tabs tasks', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const initial = await store.writeState(createEmptyState());

  let tabA = createEmptyTasksState();
  tabA = createTask(tabA, { id: 'tsk_tab_a', title: 'From Tab A' }).state;

  let tabB = createEmptyTasksState();
  tabB = createTask(tabB, { id: 'tsk_tab_b', title: 'From Tab B' }).state;

  const writeA = await store.patchStateChecked(() => ({ tasks: tabA }), initial.revision);
  assert.equal(writeA.conflict, false);

  const staleWriteB = await store.patchStateChecked(() => ({ tasks: tabB }), initial.revision);
  assert.equal(staleWriteB.conflict, true);

  // Merge Tab B's local state onto the newest server state returned by 409
  const merged = mergePegsState(staleWriteB.state, { ...staleWriteB.state, tasks: tabB }, new Set());
  const retryB = await store.patchStateChecked(() => ({ tasks: merged.tasks }), staleWriteB.revision);
  assert.equal(retryB.conflict, false);
  assert.deepEqual(
    retryB.state.tasks.tasks.map(t => t.id).sort(),
    ['tsk_tab_a', 'tsk_tab_b']
  );

  await fs.rm(dir, { recursive: true, force: true });
});

test('backup retention keeps daily/monthly/yearly recovery points and yearly backups never auto-prune', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir, 3, 5, 4);

  let state = createEmptyState();
  state.tasks = createTask(state.tasks, { id: 'tsk_survive', title: 'Important task' }).state;
  await store.writeState(state);
  state.tasks = createTask(state.tasks, { id: 'tsk_survive_2', title: 'Second task' }).state;
  await store.writeState(state);

  const backups = await fs.readdir(store.backupsDir);
  assert.ok(backups.some(name => name.startsWith('state-')));
  assert.ok(backups.some(name => name.startsWith('daily-')));
  assert.ok(backups.some(name => name.startsWith('monthly-')));
  assert.ok(backups.some(name => name.startsWith('yearly-')));

  // Simulate historical daily, monthly, and yearly files across years
  const samplePayload = JSON.stringify(state);
  for (const day of ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06']) {
    await fs.writeFile(path.join(store.backupsDir, `daily-${day}.json`), samplePayload, 'utf8');
  }
  for (const month of ['2025-08', '2025-09', '2025-10', '2025-11', '2025-12']) {
    await fs.writeFile(path.join(store.backupsDir, `monthly-${month}.json`), samplePayload, 'utf8');
  }
  for (const year of ['2020', '2021', '2022', '2023', '2024', '2025']) {
    await fs.writeFile(path.join(store.backupsDir, `yearly-${year}.json`), samplePayload, 'utf8');
  }

  await store.enforceBackupRetention();
  const after = await fs.readdir(store.backupsDir);
  assert.equal(after.filter(name => name.startsWith('daily-')).length, 5);
  assert.equal(after.filter(name => name.startsWith('monthly-')).length, 4);
  for (const year of ['2020', '2021', '2022', '2023', '2024', '2025']) {
    assert.ok(after.includes(`yearly-${year}.json`), `yearly-${year}.json must never be auto-deleted`);
  }

  // Corrupt state.json recovery restores tasks intact
  await fs.writeFile(store.statePath, '{corrupt', 'utf8');
  const recovered = await store.readState();
  assert.equal(recovered.status, 'recovered');
  assert.ok(recovered.state.tasks.tasks.some(t => t.id === 'tsk_survive'));

  await fs.rm(dir, { recursive: true, force: true });
});

test('additive state upgrade preserves existing records, knowledge, and skill tree alongside new tasks', async () => {
  const dir = await tempDir();
  const at = '2026-11-10T09:00:00.000Z';
  const v3State = {
    version: 3,
    revision: 7,
    updatedAt: at,
    records: [{ id: 'gr_existing', content: 'Kept record', category: 'learning', createdAt: at }],
    analyses: [],
    goal: { text: 'Master embedded systems', updatedAt: at },
    insights: [],
    skills: { tree: null, reports: [], snapshots: [] },
    knowledge: {
      version: 1,
      updatedAt: at,
      entities: [
        {
          id: 'ke_uart',
          name: 'UART',
          aliases: [],
          type: 'knowledge',
          domain: 'Embedded',
          definition: 'Serial bus',
          parentId: null,
          relatedEntityIds: [],
          sourceRecordIds: ['gr_existing'],
          abilityNodeIds: [],
          origin: 'ai',
          extractionVersion: 1,
          createdAt: at,
          updatedAt: at
        }
      ],
      relations: []
    },
    deletedRecords: [],
    deletedKnowledge: []
  };
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify(v3State), 'utf8');

  const store = new PegsFileStore(dir);
  const loaded = await store.readState();
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.state.records.length, 1);
  assert.equal(loaded.state.knowledge.entities.length, 1);
  assert.equal(loaded.state.tasks.tasks.length, 0);

  const nextTasks = createTask(loaded.state.tasks, { id: 'tsk_new', title: 'Post-upgrade task' }).state;
  const saved = await store.patchStateChecked(() => ({ tasks: nextTasks }), loaded.state.revision);
  assert.equal(saved.conflict, false);
  assert.equal(saved.state.records.length, 1);
  assert.equal(saved.state.knowledge.entities.length, 1);
  assert.equal(saved.state.tasks.tasks.length, 1);

  await fs.rm(dir, { recursive: true, force: true });
});

async function invokeApi(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1:5174', ...headers };
  (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: '127.0.0.1' };

  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    setHeader() {},
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return this;
    }
  } as unknown as ServerResponse;

  await handleApiRequest(req, res);
  const text = Buffer.concat(chunks).toString('utf8');
  return { status, json: text ? JSON.parse(text) : null };
}

test('HTTP tasks API enforces revision checks and handles export/import', async () => {
  const dir = await tempDir();
  const previousEnv = process.env.PEGS_DATA_DIR;
  process.env.PEGS_DATA_DIR = dir;

  try {
    const initialRes = await invokeApi('GET', '/api/pegs/tasks');
    assert.equal(initialRes.status, 200);
    const initialJson = initialRes.json as { revision: number; tasks: ReturnType<typeof createEmptyTasksState> };
    assert.equal(initialJson.revision, 0);

    // Missing x-pegs-revision returns 428
    const noRevRes = await invokeApi(
      'PUT',
      '/api/pegs/tasks',
      { 'content-type': 'application/json' },
      { tasks: createEmptyTasksState() }
    );
    assert.equal(noRevRes.status, 428);

    // Valid revision saves task
    const withTask = createTask(initialJson.tasks, { id: 'tsk_api_1', title: 'API persisted task' }).state;
    const putRes = await invokeApi(
      'PUT',
      '/api/pegs/tasks',
      { 'content-type': 'application/json', 'x-pegs-revision': String(initialJson.revision) },
      { tasks: withTask }
    );
    assert.equal(putRes.status, 200);
    const putJson = putRes.json as { revision: number; counts: { tasks: number } };
    assert.equal(putJson.counts.tasks, 1);

    // Export and deduplicated import via HTTP
    const exportRes = await invokeApi('GET', '/api/pegs/tasks/export');
    assert.equal(exportRes.status, 200);

    const importRes = await invokeApi(
      'POST',
      '/api/pegs/tasks/import',
      { 'content-type': 'application/json', 'x-pegs-revision': String(putJson.revision) },
      exportRes.json
    );
    assert.equal(importRes.status, 200);
    const importJson = importRes.json as { importedCount: number; skippedCount: number; counts: { tasks: number } };
    assert.equal(importJson.importedCount, 0);
    assert.equal(importJson.skippedCount, 1);
    assert.equal(importJson.counts.tasks, 1);
  } finally {
    if (previousEnv === undefined) delete process.env.PEGS_DATA_DIR;
    else process.env.PEGS_DATA_DIR = previousEnv;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
