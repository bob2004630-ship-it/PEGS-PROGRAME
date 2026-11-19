/**
 * PEGS · Insight request client (V0.5)
 *
 * One tiny transport shared by the insight view and the long-term memory
 * builder, so error codes are mapped the same way in both places.
 */

import type { GrowthAiErrorCode } from '../shared/growth-analysis.js';
import type { ConfirmedSkill, GrowthInsightResponse } from '../shared/growth-insight.js';

export class InsightError extends Error {
  readonly code: GrowthAiErrorCode | 'network';

  constructor(code: GrowthAiErrorCode | 'network', detail?: string) {
    super(detail || code);
    this.name = 'InsightError';
    this.code = code;
  }
}

export interface InsightRequest {
  records: { id: string; createdAt: string; category: string; content: string }[];
  goal: string;
  confirmedSkills: ConfirmedSkill[];
  previousSummary: string;
  /** V0.5: treat previousSummary as accumulated memory that new records update. */
  memoryMode?: boolean;
}

export async function requestInsight(payload: InsightRequest): Promise<GrowthInsightResponse> {
  let response: Response;
  try {
    response = await fetch('/api/growth/insight', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(150_000)
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new InsightError(timeout ? 'ai_timeout' : 'network', error instanceof Error ? error.message : undefined);
  }
  const data = (await response.json().catch(() => null)) as
    | (Partial<GrowthInsightResponse> & { error?: string; code?: GrowthAiErrorCode })
    | null;
  if (!response.ok) throw new InsightError(data?.code ?? 'ai_request_failed', data?.error ?? undefined);
  if (!data?.insight?.insight || typeof data.insight.insight.growthSummary !== 'string' || !Array.isArray(data.insight.inputRecordIds)) {
    throw new InsightError('ai_invalid_response');
  }
  return { insight: data.insight, latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : 0 };
}
