/**
 * PEGS · Growth analysis — shared contract (V0.2)
 *
 * These types travel between the browser, the `/api/growth/analyze` endpoint and
 * (later) a PostgreSQL table, so they live in `shared/` and stay JSON-serialisable.
 * The AI never mutates a growth record: findings are a separate, immutable layer.
 */

import type { SkillKey } from './types.js';

export const GROWTH_ANALYSIS_RESULT_VERSION = 1;
export const GROWTH_ANALYSIS_STORAGE_KEY = 'pegs.growth.analyses.v1';
export const GROWTH_ANALYSIS_MAX_FINDINGS = 6;
export const GROWTH_ANALYSIS_MAX_RECORDS = 200;

export interface GrowthSkillCatalogItem {
  key: SkillKey;
  title: string;
  hint: string;
}

/** Existing DevTree skill nodes. AI extraction maps onto these, it never creates new ones. */
export const GROWTH_SKILL_CATALOG: readonly GrowthSkillCatalogItem[] = [
  { key: 'python', title: 'Python', hint: 'language, async IO, typing, packaging' },
  { key: 'fastapi', title: 'FastAPI', hint: 'services, dependency injection, middleware, streaming' },
  { key: 'api', title: 'API Design', hint: 'REST/HTTP contracts, versioning, error models' },
  { key: 'llm', title: 'LLM', hint: 'model integration, prompting, providers, streaming' },
  { key: 'testing', title: 'Testing', hint: 'unit/integration tests, fixtures, coverage' },
  { key: 'database', title: 'Databases', hint: 'PostgreSQL, schema, migrations, query tuning' },
  { key: 'rag', title: 'RAG', hint: 'chunking, embeddings, vector search, reranking' },
  { key: 'agents', title: 'Agents', hint: 'tool calling, planning, orchestration, durable state' },
  { key: 'evaluation', title: 'Evaluation', hint: 'datasets, metrics, regression, tracing' }
];

export const GROWTH_SKILL_KEYS: readonly SkillKey[] = GROWTH_SKILL_CATALOG.map(item => item.key);

export type GrowthActivityType = 'learning' | 'practice' | 'project' | 'work' | 'other';
export type GrowthEvidenceType = 'learning' | 'practice' | 'artifact' | 'reflection' | 'other';
export type GrowthSufficiency = 'strong' | 'moderate' | 'weak';
export type GrowthSkillDecision = 'pending' | 'confirmed' | 'rejected';

export const GROWTH_ACTIVITY_TYPES: readonly GrowthActivityType[] = ['learning', 'practice', 'project', 'work', 'other'];
export const GROWTH_EVIDENCE_TYPES: readonly GrowthEvidenceType[] = ['learning', 'practice', 'artifact', 'reflection', 'other'];
export const GROWTH_SUFFICIENCY_LEVELS: readonly GrowthSufficiency[] = ['strong', 'moderate', 'weak'];
export const GROWTH_SKILL_DECISIONS: readonly GrowthSkillDecision[] = ['pending', 'confirmed', 'rejected'];

/** One extracted skill, exactly as returned by the model (after server validation). */
export interface GrowthSkillFinding {
  /** Stable within one analysis; user decisions reference it. */
  id: string;
  name: string;
  /** Mapped DevTree node, or null when nothing fits. */
  skillKey: SkillKey | null;
  domain: string;
  knowledgePoints: string[];
  activityType: GrowthActivityType;
  /** Verbatim excerpt from the record. */
  evidenceQuote: string;
  evidenceType: GrowthEvidenceType;
  sufficiency: GrowthSufficiency;
  sufficiencyNote: string;
  needsVerification: boolean;
  verificationHint: string;
  /** Computed server-side: does the quote actually appear in the record? */
  quoteVerified: boolean;
}

export interface GrowthAnalysisPayload {
  summary: string;
  findings: GrowthSkillFinding[];
  model: string;
  provider: string;
  analyzedAt: string;
  resultVersion: number;
}

export interface GrowthAnalyzeResponse {
  analysis: GrowthAnalysisPayload;
  latencyMs: number;
}

export type GrowthAiErrorCode =
  | 'invalid_input'
  | 'rate_limited'
  | 'ai_not_configured'
  | 'ai_endpoint_invalid'
  | 'ai_timeout'
  | 'ai_invalid_response'
  | 'ai_request_failed';

export interface GrowthAiErrorBody {
  error: string;
  code: GrowthAiErrorCode;
}

export interface GrowthAiStatus {
  configured: boolean;
  provider?: string;
  model?: string;
  /** Where the configuration came from: saved account settings, env, or the default local Ollama. */
  source?: 'settings' | 'env' | 'default-ollama';
  reason?: string;
}

/** User decision, stored next to (never inside) the model output. */
export interface GrowthSkillDecisionRecord {
  findingId: string;
  decision: GrowthSkillDecision;
  editedName?: string;
  editedSkillKey?: SkillKey | null;
  editedDomain?: string;
  decidedAt?: string;
}

export interface GrowthAnalysis {
  id: string;
  recordId: string;
  resultVersion: number;
  model: string;
  provider: string;
  analyzedAt: string;
  summary: string;
  findings: GrowthSkillFinding[];
  decisions: GrowthSkillDecisionRecord[];
  /** What the model was shown, kept for audit and for deleted records. */
  recordSnapshot: { content: string; category: string; createdAt: string };
}
