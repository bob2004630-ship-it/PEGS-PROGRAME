/**
 * PEGS · Long-term growth memory (V0.5)
 *
 * An insight only sees the most recent records (max 20). This module keeps an
 * accumulated summary on the server so the model can read years of history:
 *
 *   - every insight run feeds its result back into the memory
 *   - only records after `coveredUntil` are new to the next run
 *   - a rebuild archives the old memory first, then re-reads every raw record
 *
 * Memory is context, never evidence: the prompt is told to keep only what the
 * new records still support, so a wrong summary fades instead of hardening.
 */

import {
  GROWTH_INSIGHT_MAX_CHARS,
  GROWTH_INSIGHT_MAX_RECORDS,
  type GrowthInsightResponse,
  type InsightSourceRecord
} from '../shared/growth-insight.js';
import {
  PEGS_MEMORY_MAX_POINTS,
  PEGS_MEMORY_MAX_SUMMARY,
  PEGS_MEMORY_PROMPT_LIMIT,
  PEGS_MEMORY_VERSION,
  createEmptyMemory,
  type PegsMemory
} from '../shared/pegs-state.js';
import { LocalGrowthRepository } from './growth-store.js';
import { LocalGrowthGoalRepository } from './growth-goal-store.js';
import { requestInsight } from './growth-ai-client.js';
import { saveGrowthMemory } from './pegs-sync.js';

export interface MemoryRead {
  memory: PegsMemory;
  status: 'ok' | 'empty' | 'corrupt' | 'unavailable';
  dataDir?: string;
}

/** Never throws: a missing local API simply means "no memory yet". */
export async function loadGrowthMemory(): Promise<MemoryRead> {
  try {
    const response = await fetch('/api/pegs/memory', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as MemoryRead;
    return {
      memory: data.memory ?? createEmptyMemory(),
      status: data.status ?? 'empty',
      dataDir: data.dataDir
    };
  } catch {
    return { memory: createEmptyMemory(), status: 'unavailable' };
  }
}

/** Compact text form shown to the model; capped so the prompt stays small. */
export function memoryPrompt(memory: PegsMemory | null): string {
  if (!memory?.summary.trim()) return '';
  const parts = [memory.summary.trim()];
  if (memory.direction.length) parts.push(`Direction: ${memory.direction.join('; ')}`);
  if (memory.strengths.length) parts.push(`Strengths: ${memory.strengths.join('; ')}`);
  if (memory.gaps.length) parts.push(`Gaps: ${memory.gaps.join('; ')}`);
  return parts.join('\n').slice(0, PEGS_MEMORY_PROMPT_LIMIT);
}

/**
 * Folds one AI result into the stored memory. Records are linked by id, not
 * copied, so a later rebuild can always go back to the raw source.
 */
export function memoryFromInsight(
  previous: PegsMemory | null,
  response: GrowthInsightResponse,
  records: readonly InsightSourceRecord[]
): PegsMemory {
  const insight = response.insight.insight;
  const known = new Set(previous?.recordIds ?? []);
  let added = 0;
  for (const record of records) {
    if (known.has(record.id)) continue;
    known.add(record.id);
    added += 1;
  }
  let coverage = previous?.coveredUntil ? Date.parse(previous.coveredUntil) : Number.NEGATIVE_INFINITY;
  for (const record of records) {
    const stamp = Date.parse(record.createdAt);
    if (Number.isFinite(stamp) && stamp > coverage) coverage = stamp;
  }
  const summary = insight.growthSummary.trim().slice(0, PEGS_MEMORY_MAX_SUMMARY);
  return {
    version: PEGS_MEMORY_VERSION,
    status: summary ? 'ready' : 'empty',
    summary,
    direction: insight.growthDirection.slice(0, PEGS_MEMORY_MAX_POINTS),
    strengths: insight.strengths.slice(0, PEGS_MEMORY_MAX_POINTS),
    gaps: insight.knowledgeGaps.slice(0, PEGS_MEMORY_MAX_POINTS),
    recordIds: [...known].slice(-2000),
    recordCount: (previous?.recordCount ?? 0) + added,
    coveredUntil: Number.isFinite(coverage) ? new Date(coverage).toISOString() : null,
    updatedAt: new Date().toISOString(),
    model: response.insight.model,
    provider: response.insight.provider,
    generations: (previous?.generations ?? 0) + 1
  };
}

export async function updateGrowthMemoryFromInsight(
  previous: PegsMemory | null,
  response: GrowthInsightResponse,
  records: readonly InsightSourceRecord[]
): Promise<PegsMemory> {
  return saveGrowthMemory(memoryFromInsight(previous, response, records));
}

export interface RebuildProgress {
  batch: number;
  batches: number;
  records: number;
}

function batchesOf(records: readonly InsightSourceRecord[]): InsightSourceRecord[][] {
  const batches: InsightSourceRecord[][] = [];
  let current: InsightSourceRecord[] = [];
  let chars = 0;
  const flush = (): void => {
    if (current.length) batches.push(current);
    current = [];
    chars = 0;
  };
  for (const record of records) {
    const length = record.content.trim().length;
    if (current.length >= GROWTH_INSIGHT_MAX_RECORDS) flush();
    if (current.length && chars + length > GROWTH_INSIGHT_MAX_CHARS) flush();
    current.push(record);
    chars += length;
  }
  flush();
  return batches;
}

/**
 * Regenerates memory from every raw record, oldest first. The previous memory is
 * archived on disk before the first AI call; the stored copy is only replaced
 * after the whole rebuild succeeds, so a failure leaves the old memory intact.
 */
export async function rebuildGrowthMemory(onProgress?: (progress: RebuildProgress) => void): Promise<PegsMemory> {
  const loaded = await new LocalGrowthRepository().load();
  const goal = (await new LocalGrowthGoalRepository().load()).goal;
  const records: InsightSourceRecord[] = loaded.records
    .map(record => ({ id: record.id, createdAt: record.createdAt, category: record.category, content: record.content }))
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));

  const archived = await fetch('/api/pegs/memory/rebuild', { method: 'POST', signal: AbortSignal.timeout(15_000) });
  if (!archived.ok) throw new Error(`Memory archive failed (${archived.status}).`);

  if (!records.length) return saveGrowthMemory(createEmptyMemory());

  const batches = batchesOf(records);
  let memory: PegsMemory | null = null;
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index] as InsightSourceRecord[];
    onProgress?.({ batch: index + 1, batches: batches.length, records: batch.length });
    const response = await requestInsight({
      records: [...batch].reverse(),
      goal: goal?.text ?? '',
      confirmedSkills: [],
      previousSummary: memoryPrompt(memory),
      memoryMode: true
    });
    memory = memoryFromInsight(memory, response, batch);
  }
  return saveGrowthMemory(memory as PegsMemory);
}
