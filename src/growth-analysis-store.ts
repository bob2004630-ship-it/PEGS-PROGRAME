/**
 * PEGS · Growth analysis storage (V0.2)
 *
 * One analysis per growth record, stored beside the record (never inside it), in a
 * versioned envelope that maps 1:1 to future PostgreSQL columns:
 *   growth_analyses(id, record_id, model, provider, analyzed_at, result_version,
 *                   summary, findings jsonb, decisions jsonb, record_snapshot jsonb)
 */

import {
  GROWTH_ACTIVITY_TYPES,
  GROWTH_ANALYSIS_MAX_RECORDS,
  GROWTH_ANALYSIS_RESULT_VERSION,
  GROWTH_ANALYSIS_STORAGE_KEY,
  GROWTH_EVIDENCE_TYPES,
  GROWTH_SKILL_DECISIONS,
  GROWTH_SKILL_KEYS,
  GROWTH_SUFFICIENCY_LEVELS,
  type GrowthActivityType,
  type GrowthAnalysis,
  type GrowthEvidenceType,
  type GrowthSkillDecision,
  type GrowthSkillDecisionRecord,
  type GrowthSkillFinding,
  type GrowthSufficiency
} from '../shared/growth-analysis.js';
import type { SkillKey } from '../shared/types.js';
import { GROWTH_CONTENT_MAX_LENGTH } from './growth-store.js';
import { syncGrowthAnalyses } from './pegs-sync.js';

export const GROWTH_ANALYSIS_SCHEMA_VERSION = 1;
export type GrowthAnalysisStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface GrowthAnalysisLoadResult {
  analyses: GrowthAnalysis[];
  status: GrowthAnalysisStorageStatus;
  dropped: number;
}

export interface GrowthAnalysisSummary {
  recordId: string;
  analysisId: string;
  findings: number;
  confirmed: number;
  rejected: number;
  pending: number;
  analyzedAt: string;
  model: string;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_analysis_probe__';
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

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function skillKey(value: unknown): SkillKey | null {
  if (typeof value !== 'string') return null;
  return (GROWTH_SKILL_KEYS as readonly string[]).includes(value) ? (value as SkillKey) : null;
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

function sanitizeFinding(value: unknown, index: number): GrowthSkillFinding | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = text(raw.name, 60);
  if (!name) return null;
  const points = Array.isArray(raw.knowledgePoints)
    ? raw.knowledgePoints.map(item => text(item, 60)).filter(Boolean).slice(0, 8)
    : [];
  return {
    id: text(raw.id, 32) || `f${index + 1}`,
    name,
    skillKey: skillKey(raw.skillKey),
    domain: text(raw.domain, 40),
    knowledgePoints: points,
    activityType: oneOf<GrowthActivityType>(raw.activityType, GROWTH_ACTIVITY_TYPES, 'other'),
    evidenceQuote: text(raw.evidenceQuote, 400),
    evidenceType: oneOf<GrowthEvidenceType>(raw.evidenceType, GROWTH_EVIDENCE_TYPES, 'other'),
    sufficiency: oneOf<GrowthSufficiency>(raw.sufficiency, GROWTH_SUFFICIENCY_LEVELS, 'weak'),
    sufficiencyNote: text(raw.sufficiencyNote, 240),
    needsVerification: raw.needsVerification === true,
    verificationHint: text(raw.verificationHint, 200),
    quoteVerified: raw.quoteVerified === true
  };
}

function sanitizeDecision(value: unknown, findingIds: Set<string>): GrowthSkillDecisionRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const findingId = text(raw.findingId, 32);
  if (!findingId || !findingIds.has(findingId)) return null;
  return {
    findingId,
    decision: oneOf<GrowthSkillDecision>(raw.decision, GROWTH_SKILL_DECISIONS, 'pending'),
    editedName: text(raw.editedName, 60) || undefined,
    editedSkillKey: 'editedSkillKey' in raw ? (raw.editedSkillKey === null ? null : skillKey(raw.editedSkillKey)) : undefined,
    editedDomain: text(raw.editedDomain, 40) || undefined,
    decidedAt: isoDate(raw.decidedAt) ?? undefined
  };
}

export function sanitizeAnalysis(value: unknown): GrowthAnalysis | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = text(raw.id, 64);
  const recordId = text(raw.recordId, 64);
  const analyzedAt = isoDate(raw.analyzedAt);
  if (!id || !recordId || !analyzedAt) return null;
  if (!Array.isArray(raw.findings) || raw.findings.length === 0) return null;

  const findings: GrowthSkillFinding[] = [];
  const seen = new Set<string>();
  raw.findings.forEach((item, index) => {
    const finding = sanitizeFinding(item, index);
    if (!finding || seen.has(finding.id)) return;
    seen.add(finding.id);
    findings.push(finding);
  });
  if (findings.length === 0) return null;

  const decisions: GrowthSkillDecisionRecord[] = [];
  if (Array.isArray(raw.decisions)) {
    for (const item of raw.decisions) {
      const decision = sanitizeDecision(item, seen);
      if (decision) decisions.push(decision);
    }
  }
  for (const finding of findings) {
    if (!decisions.some(item => item.findingId === finding.id)) decisions.push({ findingId: finding.id, decision: 'pending' });
  }

  const snapshotRaw = (raw.recordSnapshot ?? {}) as Record<string, unknown>;
  return {
    id,
    recordId,
    resultVersion: Number.isFinite(Number(raw.resultVersion)) ? Number(raw.resultVersion) : GROWTH_ANALYSIS_RESULT_VERSION,
    model: text(raw.model, 80) || 'unknown',
    provider: text(raw.provider, 40) || 'unknown',
    analyzedAt,
    summary: text(raw.summary, 400),
    findings,
    decisions,
    recordSnapshot: {
      content: typeof snapshotRaw.content === 'string' ? snapshotRaw.content.slice(0, GROWTH_CONTENT_MAX_LENGTH) : '',
      category: text(snapshotRaw.category, 20) || 'other',
      createdAt: isoDate(snapshotRaw.createdAt) ?? analyzedAt
    }
  };
}

function newestFirst(left: GrowthAnalysis, right: GrowthAnalysis): number {
  return Date.parse(right.analyzedAt) - Date.parse(left.analyzedAt);
}

export function summarizeAnalysis(analysis: GrowthAnalysis): GrowthAnalysisSummary {
  const counts = { confirmed: 0, rejected: 0, pending: 0 };
  for (const decision of analysis.decisions) counts[decision.decision] += 1;
  return {
    recordId: analysis.recordId,
    analysisId: analysis.id,
    findings: analysis.findings.length,
    confirmed: counts.confirmed,
    rejected: counts.rejected,
    pending: counts.pending,
    analyzedAt: analysis.analyzedAt,
    model: analysis.model
  };
}

export function summarizeAnalyses(analyses: GrowthAnalysis[]): GrowthAnalysisSummary[] {
  return analyses.map(summarizeAnalysis);
}

/** Display values: user edits win over the raw model output, which is never mutated. */
export function effectiveFinding(analysis: GrowthAnalysis, finding: GrowthSkillFinding): { name: string; skillKey: SkillKey | null; domain: string } {
  const decision = analysis.decisions.find(item => item.findingId === finding.id);
  return {
    name: decision?.editedName || finding.name,
    skillKey: decision && decision.editedSkillKey !== undefined ? decision.editedSkillKey : finding.skillKey,
    domain: decision?.editedDomain || finding.domain
  };
}

export class LocalGrowthAnalysisRepository {
  private readonly key: string;

  constructor(key: string = GROWTH_ANALYSIS_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<GrowthAnalysisLoadResult> {
    const target = storage();
    if (!target) return { analyses: [], status: 'unavailable', dropped: 0 };
    let raw: string | null;
    try {
      raw = target.getItem(this.key);
    } catch {
      return { analyses: [], status: 'unavailable', dropped: 0 };
    }
    if (raw === null || raw.trim() === '') return { analyses: [], status: 'empty', dropped: 0 };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantine(target, raw);
      return { analyses: [], status: 'corrupt', dropped: 0 };
    }
    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { analyses?: unknown }).analyses)
        ? ((parsed as { analyses: unknown[] }).analyses)
        : null;
    if (!list) {
      this.quarantine(target, raw);
      return { analyses: [], status: 'corrupt', dropped: 0 };
    }

    const analyses: GrowthAnalysis[] = [];
    const seenRecords = new Set<string>();
    let dropped = 0;
    for (const item of list) {
      const analysis = sanitizeAnalysis(item);
      if (!analysis || seenRecords.has(analysis.recordId)) {
        dropped += 1;
        continue;
      }
      seenRecords.add(analysis.recordId);
      analyses.push(analysis);
    }
    analyses.sort(newestFirst);
    return { analyses, status: analyses.length ? 'ok' : 'empty', dropped };
  }

  async save(analysis: GrowthAnalysis): Promise<void> {
    const current = await this.load();
    const next = [analysis, ...current.analyses.filter(item => item.recordId !== analysis.recordId)].slice(0, GROWTH_ANALYSIS_MAX_RECORDS);
    this.write(next);
  }

  async updateDecisions(analysisId: string, decisions: GrowthSkillDecisionRecord[]): Promise<GrowthAnalysis | null> {
    const current = await this.load();
    const target = current.analyses.find(item => item.id === analysisId);
    if (!target) return null;
    const updated: GrowthAnalysis = { ...target, decisions };
    this.write(current.analyses.map(item => (item.id === analysisId ? updated : item)));
    return updated;
  }

  async exportBackup(): Promise<string> {
    const current = await this.load();
    return JSON.stringify(
      {
        app: 'PEGS',
        kind: 'growth-analyses',
        schemaVersion: GROWTH_ANALYSIS_SCHEMA_VERSION,
        resultVersion: GROWTH_ANALYSIS_RESULT_VERSION,
        storageKey: this.key,
        exportedAt: new Date().toISOString(),
        count: current.analyses.length,
        analyses: current.analyses
      },
      null,
      2
    );
  }

  private write(analyses: GrowthAnalysis[]): void {
    const target = storage();
    if (!target) throw new Error('localStorage is not available in this browser.');
    try {
      target.setItem(
        this.key,
        JSON.stringify({ version: GROWTH_ANALYSIS_SCHEMA_VERSION, updatedAt: new Date().toISOString(), analyses })
      );
    } catch {
      throw new Error('Browser storage is full; delete older analyses or export a backup.');
    }
    syncGrowthAnalyses(analyses);
  }

  private quarantine(target: Storage, raw: string): void {
    try {
      target.setItem(`${this.key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
    } catch {
      /* best effort */
    }
  }
}
