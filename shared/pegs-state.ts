/**
 * PEGS · Local state contract (V0.5)
 *
 * V0.5 moves the single user's data from browser localStorage onto the local
 * disk. This file is the shape that the server writes, the browser hydrates
 * from and both sides validate — it is intentionally a plain JSON document so
 * a future SQLite migration can import it one row at a time.
 *
 * Nothing here knows about GitHub, sessions or other users: PEGS is a
 * single-user, local-first application.
 */

import type { GrowthAnalysis } from './growth-analysis.js';
import type { GrowthInsightRecord } from './growth-insight.js';
import { createEmptyKnowledge, KNOWLEDGE_MAX_ENTITIES, KNOWLEDGE_MAX_RELATIONS, type KnowledgeState } from './knowledge.js';
import type { SkillTree } from './skill-tree.js';
import { createEmptyTasksState, type TasksState } from './tasks.js';

export const PEGS_APP_VERSION = 'V0.7.3';
export const PEGS_STATE_VERSION = 4;
export const PEGS_MEMORY_VERSION = 1;

/** Hard caps so a runaway client cannot grow one JSON file without bound. */
export const PEGS_STATE_MAX_RECORDS = 20_000;
export const PEGS_STATE_MAX_ANALYSES = 200;
export const PEGS_STATE_MAX_INSIGHTS = 20;
export const PEGS_STATE_MAX_REPORTS = 100;
export const PEGS_STATE_MAX_SNAPSHOTS = 8;
export const PEGS_STATE_MAX_TOMBSTONES = 2000;
export const PEGS_BACKUP_LIMIT = 10;
export const PEGS_MEMORY_HISTORY_LIMIT = 20;
export const PEGS_STATE_MAX_KNOWLEDGE_ENTITIES = KNOWLEDGE_MAX_ENTITIES;
export const PEGS_STATE_MAX_KNOWLEDGE_RELATIONS = KNOWLEDGE_MAX_RELATIONS;

export const PEGS_MEMORY_MAX_SUMMARY = 8000;
export const PEGS_MEMORY_MAX_RECORD_IDS = 2000;
export const PEGS_MEMORY_MAX_POINTS = 8;
export const PEGS_MEMORY_MAX_POINT_LENGTH = 200;
/** How much of the stored memory is shown to the model on the next run. */
export const PEGS_MEMORY_PROMPT_LIMIT = 1800;

export type PegsCategory = 'learning' | 'work' | 'project' | 'other';
export type PegsSkillReportKind = 'growth-record' | 'ai-report' | 'text-report' | 'markdown';
export type PegsSkillReportStatus = 'pending' | 'analyzed' | 'failed';

/** Same fields as `GrowthRecord`; kept local so the shared file stays dependency-free. */
export interface PegsRecord {
  id: string;
  content: string;
  category: PegsCategory;
  createdAt: string;
  /** V0.6.2: optional so every pre-existing record stays valid without migration. */
  title?: string;
  source?: 'learning' | 'ai-report' | 'other';
  /** Experience calendar date (YYYY-MM-DD); distinct from createdAt when backdated. */
  date?: string;
  /** Experience occurrence timestamp (ISO 8601), optional for backwards compatibility. */
  occurredAt?: string;
  /** Optional user-defined tags for filtering and search. */
  tags?: string[];
  /** Archive timestamp (ISO 8601) when manually archived; null/undefined when active. */
  archivedAt?: string | null;
  /** Last metadata update timestamp (e.g. archive/restore). */
  updatedAt?: string;
}

export interface PegsGoal {
  text: string;
  updatedAt: string;
}

/** Same fields as the client `SkillReport`. */
export interface PegsSkillReport {
  id: string;
  kind: PegsSkillReportKind;
  title: string;
  content: string;
  createdAt: string;
  status: PegsSkillReportStatus;
  sourceRef?: string;
  model?: string;
  provider?: string;
  analyzedAt?: string;
  skillCount?: number;
  createdNodes?: number;
  updatedNodes?: number;
  rubricVersion: number;
  error?: string;
  summary?: string;
}

export interface PegsSkillSnapshot {
  at: string;
  label: string;
  tree: SkillTree;
}

/**
 * V0.6.1: a deletion marker. It lives in the durable state, not only in one tab,
 * so a stale tab that still has the old list cannot bring the entry back.
 */
export interface PegsTombstone {
  id: string;
  at: string;
}

export interface PegsSkillsState {
  /** null only before the first report creates a tree. */
  tree: SkillTree | null;
  reports: PegsSkillReport[];
  snapshots: PegsSkillSnapshot[];
}

/** One JSON document: the entire growth history of this machine's owner. */
export interface PegsState {
  version: number;
  /**
   * V0.6.1: monotonic write counter. Every successful server write increments it
   * and every client write must state the revision it read, so an older tab can
   * never silently replace newer data.
   */
  revision: number;
  updatedAt: string;
  records: PegsRecord[];
  analyses: GrowthAnalysis[];
  goal: PegsGoal | null;
  insights: GrowthInsightRecord[];
  skills: PegsSkillsState;
  /**
   * V0.6: the personal knowledge graph, stored beside the skill tree and never
   * merged into it. Older state.json files simply lack this field; the store adds
   * an empty graph on read, so a V0.5 file opens unchanged.
   */
  knowledge: KnowledgeState;
  /**
   * V0.7.1: long-term tasks and their state-transition audit events.
   * Additive field: older state.json files initialize empty tasks on read.
   */
  tasks: TasksState;
  /** Deleted growth record ids; the server filters them from every write. */
  deletedRecords: PegsTombstone[];
  /** Deleted knowledge entity ids; same protection for manual curation. */
  deletedKnowledge: PegsTombstone[];
  /** Permanently deleted task ids (soft-deleted tasks remain in tasks.tasks). */
  deletedTasks: PegsTombstone[];
}

/**
 * Long-term AI memory. `summary` is the model's integrated reading of every
 * record covered so far; it is not evidence for new claims, only accumulated
 * context. `recordIds` keeps the link back to the raw records so a wrong
 * summary can always be traced and regenerated from source.
 */
export interface PegsMemory {
  version: number;
  status: 'empty' | 'ready';
  summary: string;
  direction: string[];
  strengths: string[];
  gaps: string[];
  recordIds: string[];
  recordCount: number;
  /** Newest record included in this memory; the next run only adds records after it. */
  coveredUntil: string | null;
  updatedAt: string;
  model: string;
  provider: string;
  generations: number;
}

export type PegsMemoryStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export function createEmptyMemory(now = new Date()): PegsMemory {
  return {
    version: PEGS_MEMORY_VERSION,
    status: 'empty',
    summary: '',
    direction: [],
    strengths: [],
    gaps: [],
    recordIds: [],
    recordCount: 0,
    coveredUntil: null,
    updatedAt: now.toISOString(),
    model: '',
    provider: '',
    generations: 0
  };
}

export function createEmptySkillsState(): PegsSkillsState {
  return { tree: null, reports: [], snapshots: [] };
}

export function createEmptyState(now = new Date()): PegsState {
  return {
    version: PEGS_STATE_VERSION,
    revision: 0,
    updatedAt: now.toISOString(),
    records: [],
    analyses: [],
    goal: null,
    insights: [],
    skills: createEmptySkillsState(),
    knowledge: createEmptyKnowledge(now.toISOString()),
    tasks: createEmptyTasksState(now.toISOString()),
    deletedRecords: [],
    deletedKnowledge: [],
    deletedTasks: []
  };
}

/** True when the server holds no user data yet, so a one-time import may run. */
export function isPegsStateEmpty(state: PegsState): boolean {
  return (
    state.records.length === 0 &&
    state.analyses.length === 0 &&
    state.insights.length === 0 &&
    state.goal === null &&
    state.skills.reports.length === 0 &&
    !state.skills.tree?.nodes.length &&
    (state.knowledge?.entities.length ?? 0) === 0 &&
    (state.tasks?.tasks.length ?? 0) === 0
  );
}
