/**
 * PEGS · Local file store (V0.5)
 *
 * Single-user persistence on this machine only. Everything lives under
 * `%USERPROFILE%\PEGS\data` (override with PEGS_DATA_DIR):
 *
 *   state.json                 records, analyses, goal, insights, skill tree
 *   backups/state-*.json       rolling backups written before every change
 *   backups/import-*.json      the one-time localStorage import, kept verbatim
 *   memory/summary.json        long-term AI memory
 *   memory/summary.md          the same memory as readable Markdown
 *   memory/history/*.json|md   archived memories, written before a rebuild
 *
 * Every write is atomic (temp file → fsync → rename) and serialised through one
 * queue, so a crash can never leave a half-written state file. Reads validate
 * the document; a corrupt file is quarantined and the newest valid backup is
 * restored instead of silently returning empty data.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sanitizeGrowthRecord } from '../src/growth-store.js';
import type { GrowthAnalysis } from '../shared/growth-analysis.js';
import { sanitizeAnalysis } from '../src/growth-analysis-store.js';
import type { GrowthInsightRecord } from '../shared/growth-insight.js';
import { normalizeGoalText } from '../shared/growth-insight.js';
import { sanitizeInsightRecord } from '../src/growth-insight-store.js';
import type { SkillTree } from '../shared/skill-tree.js';
import { sanitizeReport, sanitizeTree } from '../src/skill-tree-store.js';
import { deleteKnowledgeEntity, pruneKnowledgeRecord, sanitizeKnowledgeState } from '../shared/knowledge.js';
import { sanitizeTasksState } from '../shared/tasks.js';
import {
  PEGS_BACKUP_LIMIT,
  PEGS_MEMORY_HISTORY_LIMIT,
  PEGS_MEMORY_MAX_POINT_LENGTH,
  PEGS_MEMORY_MAX_POINTS,
  PEGS_MEMORY_MAX_RECORD_IDS,
  PEGS_MEMORY_MAX_SUMMARY,
  PEGS_MEMORY_VERSION,
  PEGS_STATE_MAX_ANALYSES,
  PEGS_STATE_MAX_INSIGHTS,
  PEGS_STATE_MAX_RECORDS,
  PEGS_STATE_MAX_REPORTS,
  PEGS_STATE_MAX_SNAPSHOTS,
  PEGS_STATE_MAX_TOMBSTONES,
  PEGS_STATE_VERSION,
  createEmptyMemory,
  createEmptyState,
  isPegsStateEmpty,
  type PegsGoal,
  type PegsMemory,
  type PegsMemoryStatus,
  type PegsRecord,
  type PegsSkillReport,
  type PegsSkillSnapshot,
  type PegsSkillsState,
  type PegsState,
  type PegsTombstone
} from '../shared/pegs-state.js';

export const PEGS_DAILY_BACKUP_LIMIT = 30;
export const PEGS_MONTHLY_BACKUP_LIMIT = 24;

export type PegsStateStatus = 'ok' | 'empty' | 'corrupt' | 'recovered';

export interface PegsStateRead {
  state: PegsState;
  status: PegsStateStatus;
  dropped: number;
  recoveredFrom?: string;
  dataDir: string;
}

export interface PegsWriteResult {
  conflict: boolean;
  /** Always the newest state, whether the write landed or was refused. */
  state: PegsState;
  revision: number;
}

export interface PegsStateCounts {
  records: number;
  analyses: number;
  insights: number;
  goal: number;
  reports: number;
  snapshots: number;
  treeNodes: number;
  knowledgeEntities: number;
  knowledgeRelations: number;
  tasks: number;
  taskEvents: number;
}

export interface PegsImportResult {
  imported: boolean;
  reason?: 'already_initialized';
  backupFile?: string;
  counts?: PegsStateCounts;
  expected?: PegsStateCounts;
  dataDir: string;
}

export interface PegsMemoryRead {
  memory: PegsMemory;
  status: PegsMemoryStatus;
  dataDir: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? normalized.slice(0, max).trim() : normalized;
}

function pointList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  for (const item of value) {
    const entry = text(item, PEGS_MEMORY_MAX_POINT_LENGTH);
    if (!entry || output.includes(entry)) continue;
    output.push(entry);
    if (output.length >= PEGS_MEMORY_MAX_POINTS) break;
  }
  return output;
}

export function sanitizeGoal(value: unknown): PegsGoal | null {
  if (!isRecord(value)) return null;
  const goalText = normalizeGoalText(value.text ?? value.goal ?? value.content);
  if (!goalText) return null;
  return { text: goalText, updatedAt: isoOrNull(value.updatedAt ?? value.updated_at) ?? new Date().toISOString() };
}

function sanitizeSnapshot(value: unknown): PegsSkillSnapshot | null {
  if (!isRecord(value)) return null;
  const at = isoOrNull(value.at);
  if (!at) return null;
  const { tree } = sanitizeTree(value.tree);
  return { at, label: text(value.label, 120) || 'Change', tree };
}

function normalizeSkills(value: unknown): { skills: PegsSkillsState; dropped: number } {
  const raw = isRecord(value) ? value : {};
  let dropped = 0;

  let tree: SkillTree | null = null;
  if (raw.tree !== null && raw.tree !== undefined) {
    const result = sanitizeTree(raw.tree);
    dropped += result.dropped;
    tree = result.tree.nodes.length > 0 ? result.tree : null;
  }

  const reports: PegsSkillReport[] = [];
  const reportIds = new Set<string>();
  if (Array.isArray(raw.reports)) {
    for (const item of raw.reports) {
      const report = sanitizeReport(item);
      if (!report || reportIds.has(report.id)) {
        dropped += 1;
        continue;
      }
      reportIds.add(report.id);
      reports.push(report);
      if (reports.length >= PEGS_STATE_MAX_REPORTS) break;
    }
  }

  const snapshots: PegsSkillSnapshot[] = [];
  if (Array.isArray(raw.snapshots)) {
    for (const item of raw.snapshots) {
      const snapshot = sanitizeSnapshot(item);
      if (snapshot) snapshots.push(snapshot);
    }
  }

  return { skills: { tree, reports, snapshots: snapshots.slice(-PEGS_STATE_MAX_SNAPSHOTS) }, dropped };
}

/**
 * Validates a state document from disk or an import payload. `recognized` is
 * false only when the input cannot possibly be PEGS state, which is what turns
 * a parsed-but-wrong file into a corrupt file instead of an empty one.
 */
/** Tombstones are tiny and monotonic: keep the newest entry per id. */
function normalizeTombstones(value: unknown): PegsTombstone[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: PegsTombstone[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const id = item.id.trim().slice(0, 120);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    output.push({ id, at: isoOrNull(item.at) ?? new Date().toISOString() });
    if (output.length >= PEGS_STATE_MAX_TOMBSTONES) break;
  }
  return output;
}

/** No duplicate tombstone entries; the newest timestamp per id wins. */
function mergeTombstones(base: PegsTombstone[], extra: PegsTombstone[]): PegsTombstone[] {
  const byId = new Map<string, PegsTombstone>();
  for (const entry of [...base, ...extra]) {
    const previous = byId.get(entry.id);
    if (!previous || Date.parse(entry.at) > Date.parse(previous.at)) byId.set(entry.id, entry);
  }
  return [...byId.values()]
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, PEGS_STATE_MAX_TOMBSTONES);
}

export function normalizePegsState(value: unknown): { state: PegsState; dropped: number; recognized: boolean } {
  const container = isRecord(value) ? value : null;
  const raw = container && isRecord(container.state) ? (container.state as Record<string, unknown>) : container;
  if (!raw) {
    return { state: createEmptyState(), dropped: 0, recognized: false };
  }
  const recognized =
    Array.isArray(raw.records) ||
    Array.isArray(raw.analyses) ||
    Array.isArray(raw.insights) ||
    Array.isArray(raw.reports) ||
    isRecord(raw.skills) ||
    isRecord(raw.tasks) ||
    'goal' in raw;
  if (!recognized) {
    return { state: createEmptyState(), dropped: 0, recognized: false };
  }

  let dropped = 0;

  const deletedRecords = normalizeTombstones(raw.deletedRecords);
  const deletedKnowledge = normalizeTombstones(raw.deletedKnowledge);
  const deletedTasks = normalizeTombstones(raw.deletedTasks);
  const deletedRecordIds = new Set(deletedRecords.map(entry => entry.id));
  const deletedKnowledgeIds = new Set(deletedKnowledge.map(entry => entry.id));
  const deletedTaskIds = new Set(deletedTasks.map(entry => entry.id));

  const records: PegsRecord[] = [];
  const recordIds = new Set<string>();
  if (Array.isArray(raw.records)) {
    for (const item of raw.records) {
      const record = sanitizeGrowthRecord(item);
      if (!record || recordIds.has(record.id) || deletedRecordIds.has(record.id)) {
        dropped += 1;
        continue;
      }
      recordIds.add(record.id);
      records.push(record);
      if (records.length >= PEGS_STATE_MAX_RECORDS) break;
    }
  }
  records.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  const analyses: GrowthAnalysis[] = [];
  const analysedRecords = new Set<string>();
  if (Array.isArray(raw.analyses)) {
    for (const item of raw.analyses) {
      const analysis = sanitizeAnalysis(item);
      if (!analysis || analysedRecords.has(analysis.recordId) || deletedRecordIds.has(analysis.recordId)) {
        dropped += 1;
        continue;
      }
      analysedRecords.add(analysis.recordId);
      analyses.push(analysis);
      if (analyses.length >= PEGS_STATE_MAX_ANALYSES) break;
    }
  }
  analyses.sort((left, right) => Date.parse(right.analyzedAt) - Date.parse(left.analyzedAt));

  const insights: GrowthInsightRecord[] = [];
  const insightIds = new Set<string>();
  if (Array.isArray(raw.insights)) {
    for (const item of raw.insights) {
      const insight = sanitizeInsightRecord(item);
      if (!insight || insightIds.has(insight.id)) {
        dropped += 1;
        continue;
      }
      insightIds.add(insight.id);
      insights.push(insight);
      if (insights.length >= PEGS_STATE_MAX_INSIGHTS) break;
    }
  }
  insights.sort((left, right) => Date.parse(right.analyzedAt) - Date.parse(left.analyzedAt));

  const skillsResult = normalizeSkills(raw.skills);
  dropped += skillsResult.dropped;

  // V0.6 migration: a V0.5 document has no `knowledge` key. It is added as an
  // empty graph and every existing field (ids, scores, history, sources) is kept.
  const knowledgeResult = sanitizeKnowledgeState(raw.knowledge);
  dropped += knowledgeResult.dropped;
  // Tombstones are enforced at the storage boundary too, so a caller cannot
  // smuggle a deleted record or a hand-deleted knowledge node back in.
  let knowledge = knowledgeResult.state;
  for (const entry of deletedKnowledge) knowledge = deleteKnowledgeEntity(knowledge, entry.id);
  for (const id of deletedRecordIds) knowledge = pruneKnowledgeRecord(knowledge, id);

  const tasksResult = sanitizeTasksState(raw.tasks);
  dropped += tasksResult.dropped;
  const tasks =
    deletedTaskIds.size > 0
      ? {
          ...tasksResult.state,
          tasks: tasksResult.state.tasks.filter(task => !deletedTaskIds.has(task.id)),
          events: tasksResult.state.events.filter(event => !deletedTaskIds.has(event.taskId))
        }
      : tasksResult.state;

  return {
    state: {
      version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : PEGS_STATE_VERSION,
      revision: Number.isFinite(Number(raw.revision)) ? Math.max(0, Math.floor(Number(raw.revision))) : 0,
      updatedAt: isoOrNull(raw.updatedAt) ?? new Date().toISOString(),
      records,
      analyses,
      goal: sanitizeGoal(raw.goal),
      insights,
      skills: skillsResult.skills,
      knowledge,
      tasks,
      deletedRecords,
      deletedKnowledge,
      deletedTasks
    },
    dropped,
    recognized: true
  };
}

export function normalizePegsMemory(value: unknown): PegsMemory {
  const raw = isRecord(value) && isRecord(value.memory) ? (value.memory as Record<string, unknown>) : isRecord(value) ? value : {};
  const summary = typeof raw.summary === 'string' ? raw.summary.trim().slice(0, PEGS_MEMORY_MAX_SUMMARY) : '';
  const ids: string[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.recordIds)) {
    for (const item of raw.recordIds) {
      if (typeof item !== 'string') continue;
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= PEGS_MEMORY_MAX_RECORD_IDS) break;
    }
  }
  return {
    version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : PEGS_MEMORY_VERSION,
    status: summary ? 'ready' : 'empty',
    summary,
    direction: pointList(raw.direction),
    strengths: pointList(raw.strengths),
    gaps: pointList(raw.gaps),
    recordIds: ids,
    recordCount: Number.isFinite(Number(raw.recordCount)) ? Math.max(0, Math.round(Number(raw.recordCount))) : ids.length,
    coveredUntil: isoOrNull(raw.coveredUntil),
    updatedAt: isoOrNull(raw.updatedAt) ?? new Date().toISOString(),
    model: text(raw.model, 80),
    provider: text(raw.provider, 40),
    generations: Number.isFinite(Number(raw.generations)) ? Math.max(0, Math.round(Number(raw.generations))) : 0
  };
}

export function stateCounts(state: PegsState): PegsStateCounts {
  return {
    records: state.records.length,
    analyses: state.analyses.length,
    insights: state.insights.length,
    goal: state.goal ? 1 : 0,
    reports: state.skills.reports.length,
    snapshots: state.skills.snapshots.length,
    treeNodes: state.skills.tree?.nodes.length ?? 0,
    knowledgeEntities: state.knowledge?.entities.length ?? 0,
    knowledgeRelations: state.knowledge?.relations.length ?? 0,
    tasks: state.tasks?.tasks.length ?? 0,
    taskEvents: state.tasks?.events.length ?? 0
  };
}

async function atomicWrite(file: string, data: string): Promise<void> {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(data, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
  try {
    const directory = await fs.open(dir, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    /* Windows may refuse to fsync a directory; the rename itself is still atomic. */
  }
}

function memoryMarkdown(memory: PegsMemory): string {
  const lines = [
    '# PEGS Long-Term Growth Memory',
    '',
    `- Status: ${memory.status}`,
    `- Updated: ${memory.updatedAt}`,
    `- Records covered: ${memory.recordCount}`,
    `- Covered until: ${memory.coveredUntil ?? '—'}`,
    `- Model: ${memory.model || '—'}${memory.provider ? ` (${memory.provider})` : ''}`,
    `- Generations: ${memory.generations}`,
    '',
    '## Summary',
    '',
    memory.summary || '_No memory has been generated yet._'
  ];
  const section = (title: string, values: string[]): void => {
    if (!values.length) return;
    lines.push('', `## ${title}`, '', ...values.map(value => `- ${value}`));
  };
  section('Direction', memory.direction);
  section('Strengths', memory.strengths);
  section('Needs work', memory.gaps);
  return `${lines.join('\n')}\n`;
}

export class PegsFileStore {
  private readonly explicitDir?: string;
  /** One promise chain: every mutation is applied in order, never concurrently. */
  private chain: Promise<void> = Promise.resolve();
  private cachedRead: {
    statePath: string;
    mtimeMs: number;
    size: number;
    read: PegsStateRead;
  } | null = null;

  constructor(
    dir?: string,
    private readonly backupLimit = PEGS_BACKUP_LIMIT,
    private readonly dailyBackupLimit = PEGS_DAILY_BACKUP_LIMIT,
    private readonly monthlyBackupLimit = PEGS_MONTHLY_BACKUP_LIMIT
  ) {
    this.explicitDir = dir;
  }

  get dataDir(): string {
    return this.explicitDir || process.env.PEGS_DATA_DIR?.trim() || path.join(os.homedir(), 'PEGS', 'data');
  }

  get statePath(): string {
    return path.join(this.dataDir, 'state.json');
  }

  get backupsDir(): string {
    return path.join(this.dataDir, 'backups');
  }

  get memoryPath(): string {
    return path.join(this.dataDir, 'memory', 'summary.json');
  }

  get memoryMarkdownPath(): string {
    return path.join(this.dataDir, 'memory', 'summary.md');
  }

  get memoryHistoryDir(): string {
    return path.join(this.dataDir, 'memory', 'history');
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /* ---------------- state ---------------- */

  readState(): Promise<PegsStateRead> {
    return this.enqueue(() => this.readStateLocked());
  }

  writeState(value: unknown): Promise<PegsState> {
    return this.enqueue(() => this.writeStateLocked(value));
  }

  /** Read-modify-write under the same lock, so two patches cannot lose each other. */
  patchState(patch: (current: PegsState) => Partial<PegsState> | PegsState): Promise<PegsState> {
    return this.enqueue(async () => {
      const current = await this.readStateLocked();
      const next = patch(current.state);
      return this.writeStateLocked({ ...current.state, ...next });
    });
  }

  /**
   * V0.6.1: compare-and-write under the same queue that serialises every other
   * write, so nothing can slip between the version check and the rename.
   * `expectedRevision === null` means "I did not know the version"; that is only
   * allowed for the one-time import path, never for a normal save.
   */
  patchStateChecked(
    patch: (current: PegsState) => Partial<PegsState> | PegsState,
    expectedRevision: number | null
  ): Promise<PegsWriteResult> {
    return this.enqueue(async () => {
      const current = await this.readStateLocked();
      if (expectedRevision !== null && expectedRevision !== current.state.revision) {
        return { conflict: true, state: current.state, revision: current.state.revision };
      }
      if (expectedRevision === null && !isPegsStateEmpty(current.state)) {
        return { conflict: true, state: current.state, revision: current.state.revision };
      }
      const next = patch(current.state);
      const candidate: PegsState = { ...current.state, ...next };
      // Any list a caller replaces is checked against the current one. Ids that
      // disappeared were deletions, so they become tombstones and later stale
      // writes cannot resurrect them.
      let deletedRecords = mergeTombstones(current.state.deletedRecords, candidate.deletedRecords ?? []);
      let deletedKnowledge = mergeTombstones(current.state.deletedKnowledge, candidate.deletedKnowledge ?? []);
      let deletedTasks = mergeTombstones(current.state.deletedTasks, candidate.deletedTasks ?? []);
      if (next.records !== undefined) {
        const incoming = new Set(candidate.records.map(record => record.id));
        for (const record of current.state.records) {
          if (!incoming.has(record.id)) deletedRecords.push({ id: record.id, at: new Date().toISOString() });
        }
        deletedRecords = mergeTombstones(deletedRecords, []);
        const blocked = new Set(deletedRecords.map(entry => entry.id));
        candidate.records = candidate.records.filter(record => !blocked.has(record.id));
      }
      if (next.knowledge !== undefined) {
        const incoming = new Set(candidate.knowledge.entities.map(entity => entity.id));
        for (const entity of current.state.knowledge.entities) {
          if (!incoming.has(entity.id)) deletedKnowledge.push({ id: entity.id, at: new Date().toISOString() });
        }
        deletedKnowledge = mergeTombstones(deletedKnowledge, []);
        const blocked = new Set(deletedKnowledge.map(entry => entry.id));
        candidate.knowledge = {
          ...candidate.knowledge,
          entities: candidate.knowledge.entities.filter(entity => !blocked.has(entity.id))
        };
      }
      if (next.tasks !== undefined) {
        const incoming = new Set(candidate.tasks.tasks.map(task => task.id));
        for (const task of current.state.tasks.tasks) {
          if (!incoming.has(task.id)) deletedTasks.push({ id: task.id, at: new Date().toISOString() });
        }
        deletedTasks = mergeTombstones(deletedTasks, []);
        const blocked = new Set(deletedTasks.map(entry => entry.id));
        candidate.tasks = {
          ...candidate.tasks,
          tasks: candidate.tasks.tasks.filter(task => !blocked.has(task.id)),
          events: candidate.tasks.events.filter(event => !blocked.has(event.taskId))
        };
      }
      candidate.deletedRecords = mergeTombstones(deletedRecords, candidate.deletedRecords ?? []);
      candidate.deletedKnowledge = mergeTombstones(deletedKnowledge, candidate.deletedKnowledge ?? []);
      candidate.deletedTasks = mergeTombstones(deletedTasks, candidate.deletedTasks ?? []);
      const written = await this.writeStateLocked(candidate);
      return { conflict: false, state: written, revision: written.revision };
    });
  }

  importState(payload: unknown, options: { force?: boolean } = {}): Promise<PegsImportResult> {
    return this.enqueue(async () => {
      const current = await this.readStateLocked();
      if (!isPegsStateEmpty(current.state) && !options.force) {
        return { imported: false, reason: 'already_initialized', dataDir: this.dataDir };
      }

      const normalized = normalizePegsState(payload);
      const backupFile = path.join(this.backupsDir, `import-${stamp()}.json`);
      await atomicWrite(
        backupFile,
        JSON.stringify(
          { app: 'PEGS', kind: 'local-import', importedAt: new Date().toISOString(), previousState: current.state, payload },
          null,
          2
        )
      );
      await this.pruneBackups('import');
      await this.backupCurrentState();

      const written = await this.writeStateLocked(normalized.state);
      const verified = await this.readStateLocked();
      const expected = stateCounts(written);
      const actual = stateCounts(verified.state);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        if (isPegsStateEmpty(current.state)) await fs.rm(this.statePath, { force: true });
        else await this.writeStateLocked(current.state);
        throw new Error('PEGS import verification failed; the previous state was restored.');
      }

      return { imported: true, backupFile, counts: actual, expected, dataDir: this.dataDir };
    });
  }

  private async readStateLocked(): Promise<PegsStateRead> {
    const currentPath = this.statePath;
    let fileStat: { mtimeMs: number; size: number };
    try {
      fileStat = await fs.stat(currentPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cachedRead = null;
        return { state: createEmptyState(), status: 'empty', dropped: 0, dataDir: this.dataDir };
      }
      throw error;
    }

    if (
      this.cachedRead &&
      this.cachedRead.statePath === currentPath &&
      this.cachedRead.mtimeMs === fileStat.mtimeMs &&
      this.cachedRead.size === fileStat.size
    ) {
      return this.cachedRead.read;
    }

    let raw: string;
    try {
      raw = await fs.readFile(currentPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cachedRead = null;
        return { state: createEmptyState(), status: 'empty', dropped: 0, dataDir: this.dataDir };
      }
      throw error;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.cachedRead = null;
      return this.recoverState(raw);
    }
    const normalized = normalizePegsState(parsed);
    if (!normalized.recognized) {
      this.cachedRead = null;
      return this.recoverState(raw);
    }
    const result: PegsStateRead = {
      state: normalized.state,
      status: isPegsStateEmpty(normalized.state) ? 'empty' : 'ok',
      dropped: normalized.dropped,
      dataDir: this.dataDir
    };
    this.cachedRead = {
      statePath: currentPath,
      mtimeMs: fileStat.mtimeMs,
      size: fileStat.size,
      read: result
    };
    return result;
  }

  private async writeStateLocked(value: unknown): Promise<PegsState> {
    const normalized = normalizePegsState(value);
    // The counter is monotonic even if a caller built its payload from an older
    // copy: the next revision is always greater than whatever is on disk now.
    const currentRevision = await this.currentRevisionLocked();
    const state: PegsState = {
      ...normalized.state,
      version: PEGS_STATE_VERSION,
      revision: Math.max(currentRevision, normalized.state.revision) + 1,
      updatedAt: new Date().toISOString()
    };
    await fs.mkdir(this.dataDir, { recursive: true });
    await this.backupCurrentState();
    await this.recordMigration(state);
    const encoded = state.records.length > 500 ? JSON.stringify(state) : JSON.stringify(state, null, 2);
    await atomicWrite(this.statePath, encoded);
    try {
      const nextStat = await fs.stat(this.statePath);
      this.cachedRead = {
        statePath: this.statePath,
        mtimeMs: nextStat.mtimeMs,
        size: nextStat.size,
        read: {
          state,
          status: isPegsStateEmpty(state) ? 'empty' : 'ok',
          dropped: normalized.dropped,
          dataDir: this.dataDir
        }
      };
    } catch {
      this.cachedRead = null;
    }
    return state;
  }

  private async currentRevisionLocked(): Promise<number> {
    try {
      const raw = await fs.readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const value = Number(parsed.revision);
      return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * A V0.5 file has no knowledge graph and older skill nodes may lack a `kind`.
   * The migration is additive, so the only thing worth writing down is that it
   * happened and what the counts were before/after.
   */
  private async recordMigration(state: PegsState): Promise<void> {
    try {
      const raw = await fs.readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const previousVersion = Number(parsed.version);
      const hadKnowledge = Boolean(parsed.knowledge);
      const hadTasks = Boolean(parsed.tasks);
      if (Number.isFinite(previousVersion) && previousVersion >= PEGS_STATE_VERSION && hadKnowledge && hadTasks) return;
      const note = {
        app: 'PEGS',
        kind: 'state-migration',
        at: new Date().toISOString(),
        fromVersion: Number.isFinite(previousVersion) ? previousVersion : null,
        toVersion: PEGS_STATE_VERSION,
        knowledgeAdded: !hadKnowledge,
        tasksAdded: !hadTasks,
        counts: stateCounts(state),
        note: 'Additive migration: existing ids, scores, sources and history are preserved.'
      };
      await atomicWrite(path.join(this.backupsDir, `migration-${stamp()}.json`), JSON.stringify(note, null, 2));
      await this.pruneBackups('migration');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      console.warn('[PEGS] migration note could not be written:', error instanceof Error ? error.message : error);
    }
  }

  /** Restores the newest valid backup after a corrupt state file is found. */
  private async recoverState(raw: string): Promise<PegsStateRead> {
    const corruptFile = path.join(this.backupsDir, `state.corrupt-${stamp()}.json`);
    await atomicWrite(corruptFile, raw);
    await this.pruneBackups('state.corrupt');

    const candidates = [
      ...(await this.backupFiles('state')),
      ...(await this.backupFiles('daily')),
      ...(await this.backupFiles('monthly')),
      ...(await this.backupFiles('yearly'))
    ];
    for (const file of candidates) {
      try {
        const backupRaw = await fs.readFile(file, 'utf8');
        const normalized = normalizePegsState(JSON.parse(backupRaw));
        if (!normalized.recognized) continue;
        await atomicWrite(this.statePath, JSON.stringify({ ...normalized.state, updatedAt: new Date().toISOString() }, null, 2));
        return {
          state: normalized.state,
          status: 'recovered',
          dropped: normalized.dropped,
          recoveredFrom: file,
          dataDir: this.dataDir
        };
      } catch {
        /* Try the next backup. */
      }
    }
    return { state: createEmptyState(), status: 'corrupt', dropped: 0, dataDir: this.dataDir };
  }

  private async backupCurrentState(now = new Date()): Promise<string | null> {
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const file = path.join(this.backupsDir, `state-${stamp()}.json`);
    await atomicWrite(file, raw);
    await this.pruneBackups('state', this.backupLimit);

    // Tiered long-term retention: recent daily snapshots, long-term monthly
    // snapshots, and permanent yearly recovery points (never auto-pruned).
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const dailyFile = path.join(this.backupsDir, `daily-${year}-${month}-${day}.json`);
    const monthlyFile = path.join(this.backupsDir, `monthly-${year}-${month}.json`);
    const yearlyFile = path.join(this.backupsDir, `yearly-${year}.json`);

    const dailyExisted = await fs.access(dailyFile).then(() => true, () => false);
    await atomicWrite(dailyFile, raw);
    if (!dailyExisted || !(await fs.access(monthlyFile).then(() => true, () => false))) {
      await atomicWrite(monthlyFile, raw);
    }
    if (!dailyExisted || !(await fs.access(yearlyFile).then(() => true, () => false))) {
      await atomicWrite(yearlyFile, raw);
    }
    await this.enforceBackupRetention();
    return file;
  }

  /** Prunes rolling, daily, and monthly backups while preserving yearly points indefinitely. */
  async enforceBackupRetention(): Promise<void> {
    await this.pruneBackups('state', this.backupLimit);
    await this.pruneBackups('daily', this.dailyBackupLimit);
    await this.pruneBackups('monthly', this.monthlyBackupLimit);
    // Yearly recovery points (`yearly-YYYY.json`) are intentionally never auto-deleted.
  }

  private async backupFiles(prefix: string): Promise<string[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.backupsDir);
    } catch {
      return [];
    }
    return entries
      .filter(name => name.startsWith(`${prefix}-`) && name.endsWith('.json') && !name.startsWith(`${prefix}.corrupt`))
      .sort()
      .reverse()
      .map(name => path.join(this.backupsDir, name));
  }

  private async pruneBackups(prefix: string, limit = this.backupLimit): Promise<void> {
    if (limit <= 0) return;
    const files = await this.backupFiles(prefix);
    for (const file of files.slice(limit)) await fs.rm(file, { force: true });
  }

  /* ---------------- long-term memory ---------------- */

  readMemory(): Promise<PegsMemoryRead> {
    return this.enqueue(async () => {
      let raw: string;
      try {
        raw = await fs.readFile(this.memoryPath, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return { memory: createEmptyMemory(), status: 'empty', dataDir: this.dataDir };
        }
        return { memory: createEmptyMemory(), status: 'unavailable', dataDir: this.dataDir };
      }
      try {
        const memory = normalizePegsMemory(JSON.parse(raw));
        return { memory, status: memory.status === 'empty' ? 'empty' : 'ok', dataDir: this.dataDir };
      } catch {
        await atomicWrite(path.join(this.dataDir, 'memory', `summary.corrupt-${stamp()}.json`), raw);
        return { memory: createEmptyMemory(), status: 'corrupt', dataDir: this.dataDir };
      }
    });
  }

  saveMemory(value: unknown): Promise<PegsMemory> {
    return this.enqueue(async () => {
      const normalized = normalizePegsMemory(value);
      const memory: PegsMemory = {
        ...normalized,
        version: PEGS_MEMORY_VERSION,
        updatedAt: new Date().toISOString()
      };
      await atomicWrite(this.memoryPath, JSON.stringify(memory, null, 2));
      await atomicWrite(this.memoryMarkdownPath, memoryMarkdown(memory));
      return memory;
    });
  }

  /** Archives the current memory before a rebuild, so a wrong summary is never lost evidence. */
  archiveMemory(reason = 'manual'): Promise<{ archived: boolean; file: string | null }> {
    return this.enqueue(async () => {
      let raw: string;
      try {
        raw = await fs.readFile(this.memoryPath, 'utf8');
      } catch {
        return { archived: false, file: null };
      }
      const memory = normalizePegsMemory(JSON.parse(raw));
      if (memory.status === 'empty') return { archived: false, file: null };

      const safeReason = reason.replace(/[^a-z0-9-]/gi, '') || 'manual';
      const base = `${stamp()}-${safeReason}`;
      const jsonFile = path.join(this.memoryHistoryDir, `${base}.json`);
      const markdownFile = path.join(this.memoryHistoryDir, `${base}.md`);
      await atomicWrite(jsonFile, JSON.stringify(memory, null, 2));
      await atomicWrite(markdownFile, memoryMarkdown(memory));

      const entries = await fs.readdir(this.memoryHistoryDir).catch(() => [] as string[]);
      const jsonFiles = entries.filter(name => name.endsWith('.json')).sort();
      for (const name of jsonFiles.slice(0, Math.max(0, jsonFiles.length - PEGS_MEMORY_HISTORY_LIMIT))) {
        await fs.rm(path.join(this.memoryHistoryDir, name), { force: true });
        await fs.rm(path.join(this.memoryHistoryDir, `${name.slice(0, -5)}.md`), { force: true });
      }
      return { archived: true, file: jsonFile };
    });
  }
}

/** The whole app shares one store; tests construct their own with a temp dir. */
export const pegsStore = new PegsFileStore();
