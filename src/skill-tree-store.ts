/**
 * PEGS · Skill tree storage (V0.3)
 *
 * Three PEGS-owned keys:
 *   pegs.skilltree.v1            the tree itself (nodes + score history)
 *   pegs.skill.reports.v1        every submitted report, raw text kept verbatim
 *   pegs.skilltree.snapshots.v1  last N trees, used by "undo"
 *
 * Shapes map 1:1 to future PostgreSQL tables (skills, skill_events, skill_reports,
 * skill_tree_snapshots), so the adapter can be replaced without touching the UI.
 */

import {
  SKILL_RUBRIC_VERSION,
  isSkillScore,
  type SkillScore
} from '../shared/skill-rubric.js';
import {
  SKILL_TREE_MAX_EVENTS,
  SKILL_TREE_VERSION,
  createEmptyTree,
  normalizeSkillName,
  reclassifyTree,
  type SkillEventKind,
  type SkillNodeKind,
  type SkillScoreEvent,
  type SkillTree,
  type SkillTreeNode
} from '../shared/skill-tree.js';
import { syncSkillReports, syncSkillSnapshots, syncSkillTree } from './pegs-sync.js';

export const SKILL_TREE_STORAGE_KEY = 'pegs.skilltree.v1';
export const SKILL_REPORTS_STORAGE_KEY = 'pegs.skill.reports.v1';
export const SKILL_SNAPSHOTS_STORAGE_KEY = 'pegs.skilltree.snapshots.v1';
export const SKILL_REPORT_MAX_CHARS = 20_000;
export const SKILL_REPORT_MAX_COUNT = 100;
export const SKILL_SNAPSHOT_MAX = 8;

export type SkillReportKind = 'growth-record' | 'ai-report' | 'text-report' | 'markdown';
export type SkillReportStatus = 'pending' | 'analyzed' | 'failed';

export interface SkillReport {
  id: string;
  kind: SkillReportKind;
  title: string;
  content: string;
  createdAt: string;
  status: SkillReportStatus;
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

export interface SkillTreeSnapshot {
  at: string;
  label: string;
  tree: SkillTree;
}

export type SkillTreeStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface SkillTreeLoadResult {
  tree: SkillTree;
  status: SkillTreeStorageStatus;
  dropped: number;
}

const EVENT_KINDS: SkillEventKind[] = ['created', 'raised', 'corrected', 'manual', 'merge', 'delete', 'reclassified'];
const NODE_KINDS: SkillNodeKind[] = [
  'domain',
  'skill',
  'knowledge',
  'concept',
  'tool',
  'platform',
  'resource',
  'practice',
  'outcome',
  'project'
];
const REPORT_KINDS: SkillReportKind[] = ['growth-record', 'ai-report', 'text-report', 'markdown'];
const REPORT_STATUSES: SkillReportStatus[] = ['pending', 'analyzed', 'failed'];

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_tree_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? normalized.slice(0, max).trim() : normalized;
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  for (const item of value) {
    const entry = text(item, maxLength);
    if (entry) output.push(entry);
    if (output.length >= maxItems) break;
  }
  return output;
}

function scoreOrNull(value: unknown): SkillScore | null {
  return isSkillScore(value) ? value : null;
}

function sanitizeNode(value: unknown): SkillTreeNode | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 80);
  const name = text(raw.name, 60);
  const createdAt = isoDate(raw.createdAt);
  if (!id || !name || !createdAt) return null;
  const score = scoreOrNull(raw.score);
  return {
    id,
    name,
    aliases: stringList(raw.aliases, 8, 40).filter(alias => normalizeSkillName(alias) !== normalizeSkillName(name)),
    domain: text(raw.domain, 40),
    parentId: text(raw.parentId, 80) || null,
    score,
    placeholder: score === null,
    rubricVersion: Number.isFinite(Number(raw.rubricVersion)) ? Number(raw.rubricVersion) : SKILL_RUBRIC_VERSION,
    sources: stringList(raw.sources, 200, 80),
    origin: oneOf(raw.origin, ['ai', 'manual', 'placeholder'] as const, score === null ? 'placeholder' : 'ai'),
    // Left undefined for legacy rows so the migration can still infer platform/project.
    kind: NODE_KINDS.includes(raw.kind as SkillNodeKind) ? (raw.kind as SkillNodeKind) : undefined,
    related: stringList(raw.related, 8, 60).filter(item => normalizeSkillName(item) !== normalizeSkillName(name)),
    createdAt,
    updatedAt: isoDate(raw.updatedAt) ?? createdAt
  };
}

function sanitizeEvent(value: unknown, nodeIds: Set<string>): SkillScoreEvent | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const nodeId = text(raw.nodeId, 80);
  const at = isoDate(raw.at);
  if (!nodeId || !at) return null;
  return {
    id: text(raw.id, 80) || `ev_${at}_${nodeIds.size}`,
    nodeId,
    nodeName: text(raw.nodeName, 60),
    at,
    from: scoreOrNull(raw.from),
    to: scoreOrNull(raw.to),
    kind: oneOf<SkillEventKind>(raw.kind, EVENT_KINDS, 'created'),
    reason: text(raw.reason, 240),
    sourceId: text(raw.sourceId, 80) || undefined
  };
}

/** Validates a stored tree; broken nodes are dropped rather than crashing the page. */
export function sanitizeTree(value: unknown): { tree: SkillTree; dropped: number } {
  if (!value || typeof value !== 'object') return { tree: createEmptyTree(), dropped: 0 };
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.nodes)) return { tree: createEmptyTree(), dropped: 0 };

  const nodes: SkillTreeNode[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of raw.nodes) {
    const node = sanitizeNode(item);
    if (!node || seen.has(node.id)) {
      dropped += 1;
      continue;
    }
    seen.add(node.id);
    nodes.push(node);
  }
  for (const node of nodes) {
    if (node.parentId && !seen.has(node.parentId)) node.parentId = null;
  }
  // Break accidental parent cycles so rendering can never loop forever.
  for (const node of nodes) {
    const visited = new Set<string>([node.id]);
    let parent = nodes.find(candidate => candidate.id === node.parentId);
    while (parent) {
      if (visited.has(parent.id)) {
        node.parentId = null;
        break;
      }
      visited.add(parent.id);
      parent = nodes.find(candidate => candidate.id === parent?.parentId);
    }
  }

  const events: SkillScoreEvent[] = [];
  if (Array.isArray(raw.events)) {
    for (const item of raw.events) {
      const event = sanitizeEvent(item, seen);
      if (event && seen.has(event.nodeId)) events.push(event);
    }
  }

  const tree: SkillTree = {
    version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : SKILL_TREE_VERSION,
    rubricVersion: Number.isFinite(Number(raw.rubricVersion)) ? Number(raw.rubricVersion) : SKILL_RUBRIC_VERSION,
    nodes,
    events: events.slice(-SKILL_TREE_MAX_EVENTS),
    updatedAt: isoDate(raw.updatedAt) ?? new Date().toISOString()
  };
  return { tree, dropped };
}

export function sanitizeReport(value: unknown): SkillReport | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 80);
  const content = typeof raw.content === 'string' ? raw.content.slice(0, SKILL_REPORT_MAX_CHARS) : '';
  const createdAt = isoDate(raw.createdAt);
  if (!id || !content.trim() || !createdAt) return null;
  const kind = oneOf<SkillReportKind>(raw.kind, REPORT_KINDS, 'text-report');
  const title = text(raw.title, 120) || content.trim().split(/\r?\n/)[0]?.slice(0, 60) || 'Report';
  return {
    id,
    kind,
    title,
    content,
    createdAt,
    status: oneOf<SkillReportStatus>(raw.status, REPORT_STATUSES, 'analyzed'),
    sourceRef: text(raw.sourceRef, 80) || undefined,
    model: text(raw.model, 80) || undefined,
    provider: text(raw.provider, 40) || undefined,
    analyzedAt: isoDate(raw.analyzedAt) ?? undefined,
    skillCount: Number.isFinite(Number(raw.skillCount)) ? Number(raw.skillCount) : undefined,
    createdNodes: Number.isFinite(Number(raw.createdNodes)) ? Number(raw.createdNodes) : undefined,
    updatedNodes: Number.isFinite(Number(raw.updatedNodes)) ? Number(raw.updatedNodes) : undefined,
    rubricVersion: Number.isFinite(Number(raw.rubricVersion)) ? Number(raw.rubricVersion) : SKILL_RUBRIC_VERSION,
    error: text(raw.error, 300) || undefined,
    summary: text(raw.summary, 400) || undefined
  };
}

function parseEnvelope(raw: string | null, listKey: string): unknown[] | null {
  if (raw === null || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)[listKey])) {
    return (parsed as Record<string, unknown[]>)[listKey] as unknown[];
  }
  return null;
}

export class LocalSkillTreeRepository {
  async loadTree(): Promise<SkillTreeLoadResult> {
    const target = storage();
    if (!target) return { tree: createEmptyTree(), status: 'unavailable', dropped: 0 };
    let raw: string | null;
    try {
      raw = target.getItem(SKILL_TREE_STORAGE_KEY);
    } catch {
      return { tree: createEmptyTree(), status: 'unavailable', dropped: 0 };
    }
    if (raw === null || raw.trim() === '') return { tree: createEmptyTree(), status: 'empty', dropped: 0 };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantine(target, SKILL_TREE_STORAGE_KEY, raw);
      return { tree: createEmptyTree(), status: 'corrupt', dropped: 0 };
    }
    const { tree, dropped } = sanitizeTree(parsed);
    if (tree.nodes.length === 0) return { tree, status: dropped > 0 ? 'corrupt' : 'empty', dropped };
    // V0.3.1: repair taxonomy mistakes (platform parents, cross-domain children) once,
    // then persist so the same migration never runs twice.
    const migrated = reclassifyTree(tree);
    if (migrated.moved > 0 || migrated.kinds > 0 || tree.version !== SKILL_TREE_VERSION) {
      try {
        target.setItem(SKILL_TREE_STORAGE_KEY, JSON.stringify(migrated.tree));
      } catch {
        /* Storage full: keep the repaired tree in memory for this session. */
      }
    }
    return { tree: migrated.tree, status: 'ok', dropped };
  }

  async saveTree(tree: SkillTree): Promise<void> {
    const target = storage();
    if (!target) throw new Error('Local storage is unavailable in this browser.');
    try {
      target.setItem(SKILL_TREE_STORAGE_KEY, JSON.stringify(tree));
    } catch {
      throw new Error('Browser storage is full; export a backup, then remove old reports.');
    }
    syncSkillTree(tree);
  }

  async loadReports(): Promise<SkillReport[]> {
    const target = storage();
    if (!target) return [];
    let raw: string | null;
    try {
      raw = target.getItem(SKILL_REPORTS_STORAGE_KEY);
    } catch {
      return [];
    }
    const list = parseEnvelope(raw, 'reports');
    if (!list) {
      if (raw) this.quarantine(target, SKILL_REPORTS_STORAGE_KEY, raw);
      return [];
    }
    const reports: SkillReport[] = [];
    for (const item of list) {
      const report = sanitizeReport(item);
      if (report) reports.push(report);
    }
    return reports.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, SKILL_REPORT_MAX_COUNT);
  }

  async saveReports(reports: SkillReport[]): Promise<void> {
    const target = storage();
    if (!target) return;
    try {
      target.setItem(
        SKILL_REPORTS_STORAGE_KEY,
        JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), reports: reports.slice(0, SKILL_REPORT_MAX_COUNT) })
      );
    } catch {
      /* reports are secondary; the tree write already surfaced quota problems */
    }
    syncSkillReports(reports.slice(0, SKILL_REPORT_MAX_COUNT));
  }

  async upsertReport(report: SkillReport): Promise<SkillReport[]> {
    const reports = await this.loadReports();
    const next = [report, ...reports.filter(item => item.id !== report.id)].slice(0, SKILL_REPORT_MAX_COUNT);
    await this.saveReports(next);
    return next;
  }

  async loadSnapshots(): Promise<SkillTreeSnapshot[]> {
    const target = storage();
    if (!target) return [];
    let raw: string | null;
    try {
      raw = target.getItem(SKILL_SNAPSHOTS_STORAGE_KEY);
    } catch {
      return [];
    }
    const list = parseEnvelope(raw, 'snapshots');
    if (!list) return [];
    const snapshots: SkillTreeSnapshot[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rawItem = item as Record<string, unknown>;
      const at = isoDate(rawItem.at);
      if (!at) continue;
      const { tree } = sanitizeTree(rawItem.tree);
      snapshots.push({ at, label: text(rawItem.label, 120) || 'Change', tree });
    }
    return snapshots.slice(-SKILL_SNAPSHOT_MAX);
  }

  async pushSnapshot(tree: SkillTree, label: string): Promise<void> {
    const target = storage();
    if (!target) return;
    const snapshots = await this.loadSnapshots();
    const next = [...snapshots, { at: new Date().toISOString(), label, tree }].slice(-SKILL_SNAPSHOT_MAX);
    try {
      target.setItem(SKILL_SNAPSHOTS_STORAGE_KEY, JSON.stringify({ version: 1, snapshots: next }));
    } catch {
      /* undo is best effort; never block the actual change */
    }
    syncSkillSnapshots(next);
  }

  async popSnapshot(): Promise<SkillTreeSnapshot | null> {
    const target = storage();
    if (!target) return null;
    const snapshots = await this.loadSnapshots();
    const last = snapshots.pop();
    if (!last) return null;
    try {
      target.setItem(SKILL_SNAPSHOTS_STORAGE_KEY, JSON.stringify({ version: 1, snapshots }));
    } catch {
      return null;
    }
    syncSkillSnapshots(snapshots);
    return last;
  }

  async exportAll(): Promise<string> {
    const [{ tree }, reports, snapshots] = await Promise.all([this.loadTree(), this.loadReports(), this.loadSnapshots()]);
    return JSON.stringify(
      {
        app: 'PEGS',
        kind: 'skill-tree',
        schemaVersion: SKILL_TREE_VERSION,
        rubricVersion: tree.rubricVersion,
        exportedAt: new Date().toISOString(),
        tree,
        reports,
        snapshots
      },
      null,
      2
    );
  }

  private quarantine(target: Storage, key: string, raw: string): void {
    try {
      target.setItem(`${key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
    } catch {
      /* best effort */
    }
  }
}
