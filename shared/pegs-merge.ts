/**
 * PEGS · Deterministic state merging (V0.6.1)
 *
 * The server copy wins by default, but nothing the owner did in another tab may
 * be lost. Merge rules:
 *
 *  - records/analyses/insights: union by id / recordId, newest first, tombstones win
 *  - knowledge: union by id; sources, aliases, related ids and ability links are
 *    unioned; a manual parent/type/definition beats an AI value
 *  - skill tree: the newer `updatedAt` wins (a tree cannot be merged node by node
 *    without inventing history); reports and snapshots are unioned
 *
 * Pure functions only, so the same merge runs in the browser, on the server and
 * in the tests.
 */

import { PEGS_STATE_MAX_RECORDS, PEGS_STATE_MAX_TOMBSTONES, type PegsGoal, type PegsState, type PegsTombstone } from './pegs-state.js';
import {
  createEmptyTasksState,
  sanitizeTasksState,
  type Task,
  type TaskEvent,
  type TasksState
} from './tasks.js';
import {
  KNOWLEDGE_MAX_ABILITIES,
  KNOWLEDGE_MAX_ALIASES,
  KNOWLEDGE_MAX_RELATED,
  KNOWLEDGE_MAX_SOURCES,
  deleteKnowledgeEntity,
  sanitizeKnowledgeState,
  type KnowledgeEntity,
  type KnowledgeRelation,
  type KnowledgeState
} from './knowledge.js';

function newestFirst<T>(items: T[], at: (item: T) => string, limit: number): T[] {
  return [...items]
    .sort((left, right) => Date.parse(at(right)) - Date.parse(at(left)))
    .slice(0, limit);
}

function pushUnique(target: string[], values: readonly string[], limit: number): void {
  for (const value of values) {
    if (!value || target.includes(value)) continue;
    target.push(value);
    if (target.length >= limit) break;
  }
}

function mergeEntity(server: KnowledgeEntity, local: KnowledgeEntity): KnowledgeEntity {
  const manual = local.origin === 'manual' ? local : server.origin === 'manual' ? server : null;
  const next: KnowledgeEntity = {
    ...server,
    aliases: [...server.aliases],
    relatedEntityIds: [...server.relatedEntityIds],
    sourceRecordIds: [...server.sourceRecordIds],
    abilityNodeIds: [...server.abilityNodeIds]
  };
  pushUnique(next.aliases, local.aliases, KNOWLEDGE_MAX_ALIASES);
  pushUnique(next.relatedEntityIds, local.relatedEntityIds, KNOWLEDGE_MAX_RELATED);
  pushUnique(next.sourceRecordIds, local.sourceRecordIds, KNOWLEDGE_MAX_SOURCES);
  pushUnique(next.abilityNodeIds, local.abilityNodeIds, KNOWLEDGE_MAX_ABILITIES);
  if (manual) {
    next.name = manual.name;
    next.type = manual.type;
    next.parentId = manual.parentId;
    next.definition = manual.definition || next.definition;
    next.origin = 'manual';
  } else {
    next.definition = server.definition || local.definition;
    if (!next.parentId) next.parentId = local.parentId;
    if (!next.domain) next.domain = local.domain;
  }
  next.updatedAt = Date.parse(local.updatedAt) > Date.parse(server.updatedAt) ? local.updatedAt : server.updatedAt;
  return next;
}

export function mergeKnowledgeStates(server: KnowledgeState, local: KnowledgeState): KnowledgeState {
  const byId = new Map<string, KnowledgeEntity>();
  for (const entity of server.entities) byId.set(entity.id, entity);
  for (const entity of local.entities) {
    const existing = byId.get(entity.id);
    byId.set(entity.id, existing ? mergeEntity(existing, entity) : entity);
  }

  const relationById = new Map<string, KnowledgeRelation>();
  for (const relation of server.relations) relationById.set(relation.id, relation);
  for (const relation of local.relations) {
    const existing = relationById.get(relation.id);
    if (!existing) {
      relationById.set(relation.id, relation);
      continue;
    }
    const merged: KnowledgeRelation = {
      ...existing,
      sourceRecordIds: [...existing.sourceRecordIds],
      evidence: existing.evidence || relation.evidence
    };
    pushUnique(merged.sourceRecordIds, relation.sourceRecordIds, KNOWLEDGE_MAX_SOURCES);
    relationById.set(relation.id, merged);
  }

  const sanitized = sanitizeKnowledgeState({
    version: Math.max(server.version, local.version),
    entities: [...byId.values()],
    relations: [...relationById.values()],
    updatedAt: new Date().toISOString()
  });
  // No real change: keep the server object (including its timestamp) so a
  // refresh in another tab does not look like a new write and ping-pong.
  if (
    JSON.stringify(sanitized.state.entities) === JSON.stringify(server.entities) &&
    JSON.stringify(sanitized.state.relations) === JSON.stringify(server.relations)
  ) {
    return server;
  }
  return sanitized.state;
}

export function mergeTasksStates(
  server: TasksState | undefined,
  local: TasksState | undefined,
  deletedTaskIds: ReadonlySet<string> = new Set()
): TasksState {
  const safeServer = server ?? createEmptyTasksState();
  const safeLocal = local ?? safeServer;

  const taskById = new Map<string, Task>();
  for (const task of safeServer.tasks) {
    if (!deletedTaskIds.has(task.id)) taskById.set(task.id, task);
  }
  for (const task of safeLocal.tasks) {
    if (deletedTaskIds.has(task.id)) continue;
    const existing = taskById.get(task.id);
    if (!existing || Date.parse(task.updatedAt) > Date.parse(existing.updatedAt)) {
      taskById.set(task.id, task);
    }
  }

  const validTaskIds = new Set(taskById.keys());
  const eventById = new Map<string, TaskEvent>();
  for (const event of safeServer.events) {
    if (validTaskIds.has(event.taskId) && !deletedTaskIds.has(event.taskId)) {
      eventById.set(event.id, event);
    }
  }
  for (const event of safeLocal.events) {
    if (validTaskIds.has(event.taskId) && !deletedTaskIds.has(event.taskId) && !eventById.has(event.id)) {
      eventById.set(event.id, event);
    }
  }

  const sanitized = sanitizeTasksState({
    version: Math.max(safeServer.version, safeLocal.version),
    tasks: [...taskById.values()],
    events: [...eventById.values()],
    updatedAt: new Date().toISOString()
  });

  if (
    JSON.stringify(sanitized.state.tasks) === JSON.stringify(safeServer.tasks) &&
    JSON.stringify(sanitized.state.events) === JSON.stringify(safeServer.events)
  ) {
    return safeServer;
  }
  return sanitized.state;
}

/* ---------------- whole-state merge ---------------- */

interface MinimalRecord {
  id: string;
  createdAt: string;
  updatedAt?: string;
}

interface MinimalAnalysis {
  id: string;
  recordId: string;
  analyzedAt: string;
}

interface MinimalInsight {
  id: string;
  analyzedAt: string;
}

function mergeRecords<T extends MinimalRecord>(server: T[], local: T[], tombstones: ReadonlySet<string>): T[] {
  const byId = new Map<string, T>();
  for (const record of server) {
    if (!tombstones.has(record.id)) byId.set(record.id, record);
  }
  for (const record of local) {
    if (tombstones.has(record.id)) continue;
    const existing = byId.get(record.id);
    if (!existing) {
      byId.set(record.id, record);
      continue;
    }
    const localUpdated = Date.parse(record.updatedAt ?? record.createdAt);
    const serverUpdated = Date.parse(existing.updatedAt ?? existing.createdAt);
    if (Number.isFinite(localUpdated) && (!Number.isFinite(serverUpdated) || localUpdated > serverUpdated)) {
      byId.set(record.id, record);
    }
  }
  return newestFirst([...byId.values()], record => record.createdAt, PEGS_STATE_MAX_RECORDS);
}

function mergeAnalyses<T extends MinimalAnalysis>(server: T[], local: T[], tombstones: ReadonlySet<string>): T[] {
  const byRecord = new Map<string, T>();
  for (const analysis of server) {
    if (!tombstones.has(analysis.recordId)) byRecord.set(analysis.recordId, analysis);
  }
  for (const analysis of local) {
    if (tombstones.has(analysis.recordId)) continue;
    const existing = byRecord.get(analysis.recordId);
    if (!existing || Date.parse(analysis.analyzedAt) > Date.parse(existing.analyzedAt)) {
      byRecord.set(analysis.recordId, analysis);
    }
  }
  return newestFirst([...byRecord.values()], analysis => analysis.analyzedAt, 200);
}

function mergeInsights<T extends MinimalInsight>(server: T[], local: T[], tombstones: ReadonlySet<string>): T[] {
  const byId = new Map<string, T>();
  for (const insight of server) byId.set(insight.id, insight);
  for (const insight of local) if (!byId.has(insight.id)) byId.set(insight.id, insight);
  // An insight can mention deleted records; keep it as historical prose.
  return newestFirst([...byId.values()], insight => insight.analyzedAt, 20).slice(0, 20);
}

function mergeTombstones(server: PegsTombstone[], local: PegsTombstone[]): PegsTombstone[] {
  const byId = new Map<string, PegsTombstone>();
  for (const entry of [...server, ...local]) {
    if (!entry?.id) continue;
    const previous = byId.get(entry.id);
    if (!previous || Date.parse(entry.at) > Date.parse(previous.at)) byId.set(entry.id, entry);
  }
  return [...byId.values()]
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, PEGS_STATE_MAX_TOMBSTONES);
}

function newerGoal(server: PegsGoal | null, local: PegsGoal | null): PegsGoal | null {
  if (!server) return local;
  if (!local) return server;
  return Date.parse(local.updatedAt) > Date.parse(server.updatedAt) ? local : server;
}

/**
 * Produces the state a stale tab should retry with. The returned state always
 * carries the server revision it was based on; the caller re-submits once.
 */
export function mergePegsState(
  server: PegsState,
  local: PegsState,
  tombstones: ReadonlySet<string> = new Set()
): PegsState {
  const serverTree = server.skills.tree;
  const localTree = local.skills.tree;
  const localTreeIsNewer =
    Boolean(localTree?.nodes.length) &&
    (!serverTree?.nodes.length || Date.parse(localTree?.updatedAt ?? '') > Date.parse(serverTree?.updatedAt ?? ''));

  const reports = new Map(server.skills.reports.map(report => [report.id, report]));
  for (const report of local.skills.reports) if (!reports.has(report.id)) reports.set(report.id, report);
  const snapshots = new Map(server.skills.snapshots.map(snapshot => [snapshot.at, snapshot]));
  for (const snapshot of local.skills.snapshots) if (!snapshots.has(snapshot.at)) snapshots.set(snapshot.at, snapshot);

  const deletedRecords = mergeTombstones(server.deletedRecords ?? [], local.deletedRecords ?? []);
  const deletedKnowledge = mergeTombstones(server.deletedKnowledge ?? [], local.deletedKnowledge ?? []);
  const deletedTasks = mergeTombstones(server.deletedTasks ?? [], local.deletedTasks ?? []);
  const blockedRecords = new Set<string>([...tombstones, ...deletedRecords.map(entry => entry.id)]);
  const blockedTasks = new Set<string>(deletedTasks.map(entry => entry.id));

  let knowledge = mergeKnowledgeStates(server.knowledge, local.knowledge ?? server.knowledge);
  for (const entry of deletedKnowledge) knowledge = deleteKnowledgeEntity(knowledge, entry.id);
  // Tombstoned record ids must also disappear from the knowledge sources.
  knowledge = pruneTombstones(knowledge, blockedRecords);
  const tasks = mergeTasksStates(server.tasks, local.tasks, blockedTasks);

  return {
    ...server,
    revision: server.revision,
    version: Math.max(server.version, local.version),
    updatedAt: new Date().toISOString(),
    records: mergeRecords(server.records, local.records, blockedRecords),
    analyses: mergeAnalyses(server.analyses, local.analyses, blockedRecords),
    insights: mergeInsights(server.insights, local.insights, blockedRecords),
    goal: newerGoal(server.goal, local.goal),
    skills: {
      tree: localTreeIsNewer ? localTree : serverTree,
      reports: [...reports.values()],
      snapshots: newestFirst([...snapshots.values()], snapshot => snapshot.at, 8)
    },
    knowledge,
    tasks,
    deletedRecords,
    deletedKnowledge,
    deletedTasks
  };
}

function pruneTombstones(knowledge: KnowledgeState, tombstones: ReadonlySet<string>): KnowledgeState {
  if (tombstones.size === 0) return knowledge;
  let changed = false;
  const entities = knowledge.entities.map(entity => {
    if (!entity.sourceRecordIds.some(id => tombstones.has(id))) return entity;
    changed = true;
    const sources = entity.sourceRecordIds.filter(id => !tombstones.has(id));
    return {
      ...entity,
      sourceRecordIds: sources,
      origin: sources.length === 0 ? ('manual' as const) : entity.origin,
      updatedAt: new Date().toISOString()
    };
  });
  if (!changed) return knowledge;
  return sanitizeKnowledgeState({ ...knowledge, entities, updatedAt: new Date().toISOString() }).state;
}
