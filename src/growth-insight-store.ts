/**
 * PEGS · Growth insight storage (V0.2.1)
 *
 * Insights are append-only history: a new run never overwrites an older one, so
 * the user can compare what the model said before and after more records existed.
 * Records, single-record analyses and confirmed skill decisions are never touched
 * here — an insight is a read on top of them.
 *
 * Shape maps to a future table:
 *   growth_insights(id, generated_at, model, provider, result_version, goal,
 *                   input_record_ids jsonb, sufficiency, insight jsonb)
 */

import {
  GROWTH_EVIDENCE_BASES,
  GROWTH_INSIGHT_MAX_HISTORY,
  GROWTH_INSIGHT_MAX_RECORDS,
  GROWTH_INSIGHT_RESULT_VERSION,
  GROWTH_INSIGHT_SCHEMA_VERSION,
  GROWTH_INSIGHT_STORAGE_KEY,
  type GrowthDataSufficiency,
  type GrowthEvidenceBasis,
  type GrowthInsight,
  type GrowthInsightAction,
  type GrowthInsightRecord,
  type GrowthInsightSkill,
  type GrowthInsightTopic
} from '../shared/growth-insight.js';
import { GROWTH_SKILL_KEYS } from '../shared/growth-analysis.js';
import type { SkillKey } from '../shared/types.js';
import { syncGrowthInsights } from './pegs-sync.js';

export const GROWTH_INSIGHT_STORE_VERSION = GROWTH_INSIGHT_SCHEMA_VERSION;
export type GrowthInsightStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface GrowthInsightLoadResult {
  insights: GrowthInsightRecord[];
  status: GrowthInsightStorageStatus;
  dropped: number;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_insight_probe__';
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

function iso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

function list(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  for (const item of value) {
    const entry = text(item, maxLength);
    if (!entry || output.includes(entry)) continue;
    output.push(entry);
    if (output.length >= maxItems) break;
  }
  return output;
}

function ids(value: unknown, allowed: Set<string>, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || (allowed.size > 0 && !allowed.has(id)) || output.includes(id)) continue;
    output.push(id);
    if (output.length >= maxItems) break;
  }
  return output;
}

function basis(value: unknown): GrowthEvidenceBasis {
  return typeof value === 'string' && (GROWTH_EVIDENCE_BASES as readonly string[]).includes(value)
    ? (value as GrowthEvidenceBasis)
    : 'unverified';
}

function skillKey(value: unknown): SkillKey | null {
  return typeof value === 'string' && (GROWTH_SKILL_KEYS as readonly string[]).includes(value) ? (value as SkillKey) : null;
}

function topic(value: unknown, allowed: Set<string>): GrowthInsightTopic | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = text(raw.name, 60);
  if (!name) return null;
  return { name, note: text(raw.note, 200), recordIds: ids(raw.recordIds, allowed, 6) };
}

function skill(value: unknown, allowed: Set<string>): GrowthInsightSkill | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = text(raw.name, 60);
  if (!name) return null;
  return {
    name,
    skillKey: skillKey(raw.skillKey),
    domain: text(raw.domain, 40),
    basis: basis(raw.basis),
    note: text(raw.note, 240),
    recordIds: ids(raw.recordIds, allowed, 6)
  };
}

function action(value: unknown): GrowthInsightAction | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const label = text(raw.action, 200);
  if (!label) return null;
  return { action: label, reason: text(raw.reason, 240) };
}

function sufficiency(value: unknown): GrowthDataSufficiency {
  return value === 'insufficient' || value === 'limited' || value === 'sufficient' ? value : 'insufficient';
}

export function sanitizeInsightRecord(value: unknown): GrowthInsightRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 64);
  const analyzedAt = iso(raw.analyzedAt);
  const payload = raw.insight;
  if (!id || !analyzedAt || typeof payload !== 'object' || payload === null) return null;

  const source = payload as Record<string, unknown>;
  const growthSummary = text(source.growthSummary, 1200);
  if (!growthSummary) return null;

  const inputIds = ids(raw.inputRecordIds, new Set(), GROWTH_INSIGHT_MAX_RECORDS);
  const allowed = new Set(inputIds);
  const learnedTopics = Array.isArray(source.learnedTopics)
    ? source.learnedTopics.map(item => topic(item, allowed)).filter((item): item is GrowthInsightTopic => item !== null).slice(0, 8)
    : [];
  const practicedSkills = Array.isArray(source.practicedSkills)
    ? source.practicedSkills.map(item => skill(item, allowed)).filter((item): item is GrowthInsightSkill => item !== null).slice(0, 8)
    : [];
  if (learnedTopics.length === 0 && practicedSkills.length === 0) return null;

  const goalRaw = (typeof source.goalAlignment === 'object' && source.goalAlignment !== null ? source.goalAlignment : {}) as Record<string, unknown>;
  const goalUsed = text(raw.goalUsed, 300) || null;

  const insight: GrowthInsight = {
    growthSummary,
    learnedTopics,
    practicedSkills,
    growthDirection: list(source.growthDirection, 3, 80),
    strengths: list(source.strengths, 5, 160),
    knowledgeGaps: list(source.knowledgeGaps, 5, 160),
    trends: list(source.trends, 4, 160),
    nextActions: Array.isArray(source.nextActions)
      ? source.nextActions.map(action).filter((item): item is GrowthInsightAction => item !== null).slice(0, 3)
      : [],
    goalAlignment: {
      goal: goalUsed,
      alignment: text(goalRaw.alignment, 400),
      suggestions: list(goalRaw.suggestions, 3, 160)
    },
    referencedRecordIds: ids(source.referencedRecordIds, allowed, GROWTH_INSIGHT_MAX_RECORDS)
  };

  return {
    id,
    analyzedAt,
    model: text(raw.model, 80) || 'unknown',
    provider: text(raw.provider, 40) || 'unknown',
    resultVersion: Number.isFinite(Number(raw.resultVersion)) ? Number(raw.resultVersion) : GROWTH_INSIGHT_RESULT_VERSION,
    sufficiency: sufficiency(raw.sufficiency),
    spanDays: Number.isFinite(Number(raw.spanDays)) ? Number(raw.spanDays) : 0,
    inputRecordIds: inputIds,
    inputRecordCount: Number.isFinite(Number(raw.inputRecordCount)) ? Number(raw.inputRecordCount) : inputIds.length,
    totalChars: Number.isFinite(Number(raw.totalChars)) ? Number(raw.totalChars) : 0,
    goalUsed,
    insight
  };
}

export class LocalGrowthInsightRepository {
  private readonly key: string;

  constructor(key: string = GROWTH_INSIGHT_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<GrowthInsightLoadResult> {
    const target = storage();
    if (!target) return { insights: [], status: 'unavailable', dropped: 0 };
    let raw: string | null;
    try {
      raw = target.getItem(this.key);
    } catch {
      return { insights: [], status: 'unavailable', dropped: 0 };
    }
    if (raw === null || raw.trim() === '') return { insights: [], status: 'empty', dropped: 0 };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantine(target, raw);
      return { insights: [], status: 'corrupt', dropped: 0 };
    }
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { insights?: unknown }).insights)
        ? (parsed as { insights: unknown[] }).insights
        : null;
    if (!list) {
      this.quarantine(target, raw);
      return { insights: [], status: 'corrupt', dropped: 0 };
    }

    const insights: GrowthInsightRecord[] = [];
    const seen = new Set<string>();
    let dropped = 0;
    for (const item of list) {
      const record = sanitizeInsightRecord(item);
      if (!record || seen.has(record.id)) {
        dropped += 1;
        continue;
      }
      seen.add(record.id);
      insights.push(record);
    }
    insights.sort((left, right) => Date.parse(right.analyzedAt) - Date.parse(left.analyzedAt));
    return { insights, status: insights.length ? 'ok' : 'empty', dropped };
  }

  /** Appends — an older insight is never replaced by a newer one. */
  async save(record: GrowthInsightRecord): Promise<void> {
    const current = await this.load();
    const next = [record, ...current.insights].slice(0, GROWTH_INSIGHT_MAX_HISTORY);
    this.write(next);
  }

  async latest(): Promise<GrowthInsightRecord | null> {
    const current = await this.load();
    return current.insights[0] ?? null;
  }

  async exportBackup(): Promise<string> {
    const current = await this.load();
    return JSON.stringify(
      {
        app: 'PEGS',
        kind: 'growth-insights',
        schemaVersion: GROWTH_INSIGHT_STORE_VERSION,
        resultVersion: GROWTH_INSIGHT_RESULT_VERSION,
        storageKey: this.key,
        exportedAt: new Date().toISOString(),
        count: current.insights.length,
        insights: current.insights
      },
      null,
      2
    );
  }

  private write(insights: GrowthInsightRecord[]): void {
    const target = storage();
    if (!target) throw new Error('localStorage is not available in this browser.');
    try {
      target.setItem(this.key, JSON.stringify({ version: GROWTH_INSIGHT_STORE_VERSION, updatedAt: new Date().toISOString(), insights }));
    } catch {
      throw new Error('Browser storage is full; delete older insights or export a backup.');
    }
    syncGrowthInsights(insights);
  }

  private quarantine(target: Storage, raw: string): void {
    try {
      target.setItem(`${this.key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
    } catch {
      /* best effort */
    }
  }
}
