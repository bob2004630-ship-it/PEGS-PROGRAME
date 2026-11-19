/**
 * PEGS · Growth insight — shared contract (V0.2.1)
 *
 * A growth insight is a *cross-record* reading of the user: many records, the
 * confirmed skill decisions that came out of earlier single-record analyses, and
 * the user's own growth goal. It is deliberately separate from
 * `growth-analysis.ts` (one record → quoted evidence) so the older, auditable
 * layer keeps working untouched.
 *
 * Vocabulary is strict on purpose. A single note can prove that something was
 * *learned* or *practised*; it can almost never prove an *outcome*. The four
 * bases below are the only allowed claims, and `trends` is only meaningful when
 * enough history exists — see `assessInsightSufficiency`.
 */

import type { SkillKey } from './types.js';

export const GROWTH_INSIGHT_RESULT_VERSION = 1;
export const GROWTH_INSIGHT_STORAGE_KEY = 'pegs.growth.insights.v1';
export const GROWTH_INSIGHT_SCHEMA_VERSION = 1;
export const GROWTH_GOAL_STORAGE_KEY = 'pegs.growth.goal.v1';

/** Hard limits, enforced on the client *and* again on the server. */
export const GROWTH_GOAL_MAX_LENGTH = 300;
export const GROWTH_INSIGHT_MAX_RECORDS = 20;
export const GROWTH_INSIGHT_WINDOW_DAYS = 30;
export const GROWTH_INSIGHT_MAX_CHARS = 12_000;
export const GROWTH_INSIGHT_MAX_HISTORY = 20;

export const GROWTH_INSIGHT_MAX_TOPICS = 8;
export const GROWTH_INSIGHT_MAX_SKILLS = 8;
export const GROWTH_INSIGHT_MAX_DIRECTIONS = 3;
export const GROWTH_INSIGHT_MAX_STRENGTHS = 5;
export const GROWTH_INSIGHT_MAX_GAPS = 5;
export const GROWTH_INSIGHT_MAX_TRENDS = 4;
export const GROWTH_INSIGHT_MAX_ACTIONS = 3;
export const GROWTH_INSIGHT_MAX_SUGGESTIONS = 3;

/**
 * What the records actually support.
 *  learned     — read/studied, no practice claimed
 *  practiced   — did it, but no outcome stated
 *  artifact    — produced something inspectable (code, doc, report, test run)
 *  unverified  — claimed, needs confirmation; must not be read as a level
 */
export type GrowthEvidenceBasis = 'learned' | 'practiced' | 'artifact' | 'unverified';
export const GROWTH_EVIDENCE_BASES: readonly GrowthEvidenceBasis[] = ['learned', 'practiced', 'artifact', 'unverified'];

/** How much history the model was given. Drives whether trends are allowed at all. */
export type GrowthDataSufficiency = 'insufficient' | 'limited' | 'sufficient';

export interface InsightSourceRecord {
  id: string;
  createdAt: string;
  category: string;
  content: string;
}

export interface GrowthInsightScope {
  recordIds: string[];
  recordCount: number;
  windowDays: number;
  oldestAt: string | null;
  newestAt: string | null;
  totalChars: number;
}

export interface GrowthInsightTopic {
  name: string;
  note: string;
  recordIds: string[];
}

export interface GrowthInsightSkill {
  name: string;
  skillKey: SkillKey | null;
  domain: string;
  basis: GrowthEvidenceBasis;
  note: string;
  recordIds: string[];
}

export interface GrowthInsightAction {
  action: string;
  reason: string;
}

export interface GrowthGoalAlignment {
  /** Echo of the user's stored goal, or null when no goal is set. Never model-invented. */
  goal: string | null;
  alignment: string;
  suggestions: string[];
}

export interface GrowthInsight {
  growthSummary: string;
  learnedTopics: GrowthInsightTopic[];
  practicedSkills: GrowthInsightSkill[];
  growthDirection: string[];
  strengths: string[];
  knowledgeGaps: string[];
  trends: string[];
  nextActions: GrowthInsightAction[];
  goalAlignment: GrowthGoalAlignment;
  referencedRecordIds: string[];
}

export interface GrowthInsightPayload {
  insight: GrowthInsight;
  model: string;
  provider: string;
  analyzedAt: string;
  resultVersion: number;
  sufficiency: GrowthDataSufficiency;
  spanDays: number;
  /** Exactly what the server was given, for audit. */
  inputRecordIds: string[];
  inputRecordCount: number;
  totalChars: number;
  goalUsed: string | null;
}

export interface GrowthInsightResponse {
  insight: GrowthInsightPayload;
  latencyMs: number;
}

/** Persisted form: the payload plus its own id, appended — never overwritten. */
export interface GrowthInsightRecord extends GrowthInsightPayload {
  id: string;
}

export interface GrowthGoal {
  text: string;
  updatedAt: string;
}

/** Skill decisions the user already confirmed, so the insight can build on them. */
export interface ConfirmedSkill {
  name: string;
  skillKey: SkillKey | null;
  recordId: string;
}

/* ------------------------------------------------------------------ */
/* Pure helpers — shared by the browser, the API and the tests.        */
/* ------------------------------------------------------------------ */

export function normalizeGoalText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > GROWTH_GOAL_MAX_LENGTH ? normalized.slice(0, GROWTH_GOAL_MAX_LENGTH).trim() : normalized;
}

/** Day span between the oldest and newest record (0 when fewer than two). */
export function insightSpanDays(records: readonly InsightSourceRecord[]): number {
  if (records.length < 2) return 0;
  let oldest = Number.POSITIVE_INFINITY;
  let newest = Number.NEGATIVE_INFINITY;
  for (const record of records) {
    const stamp = Date.parse(record.createdAt);
    if (!Number.isFinite(stamp)) continue;
    if (stamp < oldest) oldest = stamp;
    if (stamp > newest) newest = stamp;
  }
  if (!Number.isFinite(oldest) || !Number.isFinite(newest)) return 0;
  return Math.max(0, Math.round((newest - oldest) / 86_400_000));
}

/**
 * Trends require real history. One record can be summarised, it cannot show a
 * direction of travel — so the server drops any trend the model produces here.
 */
export function assessInsightSufficiency(
  records: readonly InsightSourceRecord[],
  spanDays = insightSpanDays(records)
): GrowthDataSufficiency {
  if (records.length < 3 || spanDays < 7) return 'insufficient';
  if (records.length < 8 || spanDays < 14) return 'limited';
  return 'sufficient';
}

/**
 * V0.6 fix: an insight must run on every saved record, not on a stale list.
 * The save → "growth changed" event is asynchronous, so the in-memory list can be
 * one render behind while the server copy (or localStorage) already holds the new
 * entry. The union by id is newest-first and a local record wins for the same id
 * because it carries the text the owner just edited.
 */
export function resolveInsightRecords(
  local: readonly InsightSourceRecord[],
  remote: readonly InsightSourceRecord[] = []
): InsightSourceRecord[] {
  const byId = new Map<string, InsightSourceRecord>();
  for (const record of remote) {
    if (record?.id) byId.set(record.id, record);
  }
  for (const record of local) {
    if (record?.id) byId.set(record.id, record);
  }
  return [...byId.values()].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

/**
 * Picks what an insight run is allowed to see: recent first, within the window,
 * capped by record count *and* total characters. When the window holds fewer than
 * three records the selection widens to the newest records overall, so a user who
 * wrote three entries last month still gets a usable (if limited) reading.
 */
export function selectInsightContext(
  records: readonly InsightSourceRecord[],
  options: { maxRecords?: number; windowDays?: number; maxChars?: number; now?: Date } = {}
): { selected: InsightSourceRecord[]; scope: GrowthInsightScope; sufficiency: GrowthDataSufficiency; spanDays: number } {
  const maxRecords = Math.min(GROWTH_INSIGHT_MAX_RECORDS, Math.max(1, options.maxRecords ?? GROWTH_INSIGHT_MAX_RECORDS));
  const windowDays = Math.max(1, options.windowDays ?? GROWTH_INSIGHT_WINDOW_DAYS);
  const maxChars = Math.max(1, options.maxChars ?? GROWTH_INSIGHT_MAX_CHARS);
  const now = options.now ?? new Date();

  const sorted = [...records]
    .filter(record => record.id && record.content.trim() && Number.isFinite(Date.parse(record.createdAt)))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .slice(0, GROWTH_INSIGHT_MAX_RECORDS * 4);

  const cutoff = now.getTime() - windowDays * 86_400_000;
  const inWindow = sorted.filter(record => Date.parse(record.createdAt) >= cutoff);
  const pool = inWindow.length >= 3 ? inWindow : sorted;

  const selected: InsightSourceRecord[] = [];
  let totalChars = 0;
  for (const record of pool) {
    if (selected.length >= maxRecords) break;
    const next = record.content.trim().length;
    if (selected.length > 0 && totalChars + next > maxChars) break;
    selected.push(record);
    totalChars += next;
  }

  const spanDays = insightSpanDays(selected);
  const scope: GrowthInsightScope = {
    recordIds: selected.map(record => record.id),
    recordCount: selected.length,
    windowDays,
    oldestAt: selected.length ? selected[selected.length - 1]?.createdAt ?? null : null,
    newestAt: selected[0]?.createdAt ?? null,
    totalChars
  };
  return { selected, scope, sufficiency: assessInsightSufficiency(selected, spanDays), spanDays };
}
