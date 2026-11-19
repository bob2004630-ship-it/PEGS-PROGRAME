/**
 * PEGS · Growth record analysis (V0.2)
 *
 * Server-only. Resolves an AI endpoint from saved account settings or environment
 * variables, asks the model for structured skill evidence, then validates the answer
 * before it can ever reach the UI. A malformed model response is an error, never a
 * guessed success.
 */

import { assertSafeAiEndpoint } from './ollama.js';
import type { AiProvider, SkillKey } from '../shared/types.js';
import {
  GROWTH_ACTIVITY_TYPES,
  GROWTH_ANALYSIS_MAX_FINDINGS,
  GROWTH_ANALYSIS_RESULT_VERSION,
  GROWTH_EVIDENCE_TYPES,
  GROWTH_SKILL_CATALOG,
  GROWTH_SKILL_KEYS,
  GROWTH_SUFFICIENCY_LEVELS,
  type GrowthActivityType,
  type GrowthAiErrorCode,
  type GrowthAnalysisPayload,
  type GrowthEvidenceType,
  type GrowthSkillFinding,
  type GrowthSufficiency
} from '../shared/growth-analysis.js';
import {
  GROWTH_EVIDENCE_BASES,
  GROWTH_INSIGHT_MAX_ACTIONS,
  GROWTH_INSIGHT_MAX_DIRECTIONS,
  GROWTH_INSIGHT_MAX_GAPS,
  GROWTH_INSIGHT_MAX_RECORDS,
  GROWTH_INSIGHT_MAX_SKILLS,
  GROWTH_INSIGHT_MAX_STRENGTHS,
  GROWTH_INSIGHT_MAX_SUGGESTIONS,
  GROWTH_INSIGHT_MAX_TOPICS,
  GROWTH_INSIGHT_MAX_TRENDS,
  GROWTH_INSIGHT_RESULT_VERSION,
  assessInsightSufficiency,
  insightSpanDays,
  normalizeGoalText,
  type ConfirmedSkill,
  type GrowthDataSufficiency,
  type GrowthEvidenceBasis,
  type GrowthInsightAction,
  type GrowthInsightPayload,
  type GrowthInsightSkill,
  type GrowthInsightTopic,
  type InsightSourceRecord
} from '../shared/growth-insight.js';

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3.6:latest';
const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_TIMEOUT_MS = 180_000;
const MIN_TIMEOUT_MS = 5_000;

/**
 * One model call reads at most this many characters. A long AI report is split
 * on paragraph/sentence boundaries and merged; the stored record is never cut.
 */
export const GROWTH_ANALYSIS_CHUNK_CHARS = 6_000;
export const GROWTH_ANALYSIS_MAX_CHUNKS = 6;

export interface GrowthAiRuntimeSettings {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface GrowthAiConfig extends GrowthAiRuntimeSettings {
  timeoutMs: number;
  source: 'settings' | 'env' | 'default-ollama';
}

export interface GrowthAiResolution {
  config: GrowthAiConfig | null;
  reason?: string;
}

export class GrowthAiError extends Error {
  readonly code: GrowthAiErrorCode;
  readonly status: number;

  constructor(code: GrowthAiErrorCode, message: string, status = 502) {
    super(message);
    this.name = 'GrowthAiError';
    this.code = code;
    this.status = status;
  }
}

function envValue(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function timeoutFromEnv(): number {
  const raw = Number(envValue('PEGS_AI_TIMEOUT_MS', 'OLLAMA_TIMEOUT_MS'));
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(raw)));
}

/**
 * Priority: saved account settings → explicit PEGS_AI_* / OLLAMA_* env → default local Ollama.
 * Returns config: null when nothing is configured, so callers can answer 503 instead of
 * pretending an analysis happened.
 */
export function resolveGrowthAiConfig(settings?: GrowthAiRuntimeSettings | null): GrowthAiResolution {
  const timeoutMs = timeoutFromEnv();
  if (settings) return { config: { ...settings, timeoutMs, source: 'settings' } };

  const configuredProvider = envValue('PEGS_AI_PROVIDER') ?? 'ollama';
  if (configuredProvider !== 'ollama' && configuredProvider !== 'openai-compatible') {
    return { config: null, reason: 'PEGS_AI_PROVIDER must be "ollama" or "openai-compatible".' };
  }
  const provider = configuredProvider as AiProvider;
  const explicitBase = envValue('PEGS_AI_BASE_URL');
  const ollamaUrl = envValue('OLLAMA_URL');
  const enabled = process.env.OLLAMA_ENABLED !== 'false';
  const baseUrl = explicitBase ?? ollamaUrl ?? (provider === 'ollama' && enabled ? DEFAULT_OLLAMA_URL : undefined);

  if (!baseUrl) {
    return {
      config: null,
      reason:
        provider === 'ollama'
          ? 'Local AI is disabled (OLLAMA_ENABLED=false) and no PEGS_AI_BASE_URL is configured.'
          : 'Set PEGS_AI_BASE_URL (and PEGS_AI_API_KEY) to enable a cloud provider.'
    };
  }

  const apiKey = envValue('PEGS_AI_API_KEY');
  if (provider === 'openai-compatible' && !apiKey) {
    return { config: null, reason: 'PEGS_AI_API_KEY is required for a cloud provider.' };
  }

  try {
    assertSafeAiEndpoint(provider, baseUrl);
  } catch (error) {
    return { config: null, reason: error instanceof Error ? error.message : 'Unsafe AI endpoint.' };
  }

  const source: GrowthAiConfig['source'] = explicitBase || ollamaUrl || envValue('PEGS_AI_MODEL', 'OLLAMA_MODEL', 'PEGS_AI_API_KEY') ? 'env' : 'default-ollama';
  return {
    config: {
      provider,
      baseUrl,
      model: envValue('PEGS_AI_MODEL', 'OLLAMA_MODEL') ?? DEFAULT_MODEL,
      apiKey,
      timeoutMs,
      source
    }
  };
}

function outputLanguageHint(content: string): string {
  return /[\u4e00-\u9fff]/.test(content)
    ? 'The record is written in Chinese: write summary, names, domains, notes and hints in Simplified Chinese, but copy evidenceQuote exactly as written.'
    : 'Write every free-text field in the same language as the record.';
}

function buildPrompt(content: string, category: string): string {
  const catalog = GROWTH_SKILL_CATALOG.map(item => `- ${item.key} (${item.title}): ${item.hint}`).join('\n');
  return `You extract verifiable engineering growth evidence from ONE personal growth record.

Hard rules:
1. Use only what the record states. Never invent projects, employers, numbers, technologies, or outcomes.
2. evidenceQuote must be copied verbatim from the record (an exact substring, max 200 characters). If no exact sentence supports a finding, return fewer findings. Never paraphrase inside evidenceQuote.
3. Map each finding to at most one DevTree skill node, or an empty string when nothing fits:
${catalog}
4. Return 1 to ${GROWTH_ANALYSIS_MAX_FINDINGS} findings, most important first. Never split one activity into duplicates.
5. sufficiency: "strong" = concrete work with specifics or a stated outcome; "moderate" = clear practice but thin detail; "weak" = a passing mention.
6. needsVerification must be true when the record claims an outcome that the text alone cannot prove.
7. activityType is one of: ${GROWTH_ACTIVITY_TYPES.join(', ')}.
8. evidenceType is one of: ${GROWTH_EVIDENCE_TYPES.join(', ')} (artifact = produced code/document/report, reflection = self-review or lesson).
9. ${outputLanguageHint(content)}
10. Answer with JSON only. No markdown fences, no commentary.

Required JSON shape:
{"summary":"one sentence about what this record proves","findings":[{"name":"skill or capability name","skillKey":"python (or empty string when no node fits)","domain":"technical area","knowledgePoints":["point"],"activityType":"practice","evidenceQuote":"exact substring of the record","evidenceType":"practice","sufficiency":"moderate","sufficiencyNote":"why this level","needsVerification":true,"verificationHint":"what evidence would confirm it"}]}

The record is supplied as JSON after this line:
${JSON.stringify({ category, content })}`;
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          skillKey: { type: 'string' },
          domain: { type: 'string' },
          knowledgePoints: { type: 'array', items: { type: 'string' } },
          activityType: { type: 'string', enum: [...GROWTH_ACTIVITY_TYPES] },
          evidenceQuote: { type: 'string' },
          evidenceType: { type: 'string', enum: [...GROWTH_EVIDENCE_TYPES] },
          sufficiency: { type: 'string', enum: [...GROWTH_SUFFICIENCY_LEVELS] },
          sufficiencyNote: { type: 'string' },
          needsVerification: { type: 'boolean' },
          verificationHint: { type: 'string' }
        },
        required: ['name', 'skillKey', 'domain', 'knowledgePoints', 'activityType', 'evidenceQuote', 'evidenceType', 'sufficiency', 'sufficiencyNote', 'needsVerification', 'verificationHint']
      }
    }
  },
  required: ['summary', 'findings']
};

const SKILL_ALIASES: Record<string, SkillKey> = {
  python: 'python', py: 'python', asyncio: 'python', typing: 'python',
  fastapi: 'fastapi', starlette: 'fastapi', pydantic: 'fastapi',
  api: 'api', rest: 'api', http: 'api', openapi: 'api', graphql: 'api', 'api design': 'api',
  llm: 'llm', llm_integration: 'llm', prompt: 'llm', prompting: 'llm', openai: 'llm',
  testing: 'testing', test: 'testing', tests: 'testing', pytest: 'testing', unittest: 'testing',
  database: 'database', databases: 'database', postgres: 'database', postgresql: 'database', sql: 'database', mysql: 'database',
  rag: 'rag', retrieval: 'rag', embedding: 'rag', embeddings: 'rag',
  agents: 'agents', agent: 'agents', 'tool calling': 'agents',
  evaluation: 'evaluation', eval: 'evaluation', evals: 'evaluation', benchmark: 'evaluation'
};

/** Collapses whitespace so a quote wrapped across lines still matches the record. */
export function normalizeForMatch(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function normalizeSkillKey(value: unknown): SkillKey | null {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase();
  if (!key || key === 'null' || key === 'none' || key === 'unknown') return null;
  if ((GROWTH_SKILL_KEYS as readonly string[]).includes(key)) return key as SkillKey;
  return SKILL_ALIASES[key] ?? null;
}

function cleanText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return normalized.length > maxLength ? normalized.slice(0, maxLength).trim() : normalized;
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const item of value) {
    const text = cleanText(item, maxLength);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(text);
    if (output.length >= maxItems) break;
  }
  return output;
}

const ACTIVITY_ALIASES: Record<string, GrowthActivityType> = {
  '学习': 'learning', '实践': 'practice', '练习': 'practice', '项目': 'project', '项目实践': 'project', '工作': 'work', '其他': 'other'
};
const EVIDENCE_ALIASES: Record<string, GrowthEvidenceType> = {
  '学习': 'learning', '学习笔记': 'learning', '实践': 'practice', '实践记录': 'practice',
  '产出': 'artifact', '成果': 'artifact', '交付物': 'artifact', '反思': 'reflection', '复盘': 'reflection', '其他': 'other'
};
const SUFFICIENCY_ALIASES: Record<string, GrowthSufficiency> = {
  '充分': 'strong', '强': 'strong', '一般': 'moderate', '中等': 'moderate', '不足': 'weak', '弱': 'weak'
};

/** Accepts the English enum, a Chinese label, or a cased variant; falls back safely. */
function enumValue<T extends string>(value: unknown, allowed: readonly T[], aliases: Record<string, T>, fallback: T): T {
  if (typeof value !== 'string') return fallback;
  const key = value.trim();
  if ((allowed as readonly string[]).includes(key)) return key as T;
  const lower = key.toLowerCase();
  const match = allowed.find(item => item.toLowerCase() === lower);
  return match ?? aliases[key] ?? aliases[lower] ?? fallback;
}

function coerceBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return ['true', 'yes', '1'].includes(value.trim().toLowerCase());
  return false;
}

/** Pulls the first JSON object out of a model answer, tolerating fences or prose. */
export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new GrowthAiError('ai_invalid_response', 'The model returned an empty response.');
  const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  const candidates = [unfenced];
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next candidate */
    }
  }
  throw new GrowthAiError('ai_invalid_response', 'The model response was not valid JSON.');
}

function normalizeFinding(value: unknown, index: number, content: string): GrowthSkillFinding | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = cleanText(raw.name ?? raw.skill ?? raw.title, 60);
  if (!name) return null;
  const evidenceQuote = cleanText(raw.evidenceQuote ?? raw.quote ?? raw.evidence, 400);
  const normalizedQuote = normalizeForMatch(evidenceQuote);
  const quoteVerified = normalizedQuote.length >= 4 && normalizeForMatch(content).includes(normalizedQuote);
  return {
    id: `f${index + 1}`,
    name,
    skillKey: normalizeSkillKey(raw.skillKey ?? raw.skill_key ?? raw.skill ?? raw.devTreeSkill ?? raw.devTreeNode ?? raw.skillKeyGuess),
    domain: cleanText(raw.domain ?? raw.technicalDomain ?? raw.field, 40),
    knowledgePoints: stringList(raw.knowledgePoints ?? raw.knowledge_points ?? raw.knowledge ?? raw.points, 8, 60),
    activityType: enumValue<GrowthActivityType>(raw.activityType ?? raw.activity, GROWTH_ACTIVITY_TYPES, ACTIVITY_ALIASES, 'other'),
    evidenceQuote,
    evidenceType: enumValue<GrowthEvidenceType>(raw.evidenceType ?? raw.evidence_type, GROWTH_EVIDENCE_TYPES, EVIDENCE_ALIASES, 'other'),
    sufficiency: enumValue<GrowthSufficiency>(raw.sufficiency ?? raw.evidenceStrength, GROWTH_SUFFICIENCY_LEVELS, SUFFICIENCY_ALIASES, 'weak'),
    sufficiencyNote: cleanText(raw.sufficiencyNote ?? raw.sufficiency_note ?? raw.sufficiencyReason, 240),
    needsVerification: coerceBoolean(raw.needsVerification ?? raw.needs_verification ?? raw.requiresVerification),
    verificationHint: cleanText(raw.verificationHint ?? raw.verification_hint ?? raw.verification, 200),
    quoteVerified
  };
}

/**
 * Paragraph/sentence-aware split so a 20k report is read in full instead of being
 * truncated at a fixed limit. Returns one element when the text already fits.
 */
export function splitAnalysisChunks(
  text: string,
  maxChars = GROWTH_ANALYSIS_CHUNK_CHARS,
  maxChunks = GROWTH_ANALYSIS_MAX_CHUNKS
): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const paragraphs = normalized.split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed || chunks.length >= maxChunks) return;
    chunks.push(trimmed);
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) {
        push(current);
        current = '';
      }
      const sentences = paragraph.split(/(?<=[。！？.!?])\s*/);
      let buffer = '';
      for (const sentence of sentences) {
        if (sentence.length > maxChars) {
          if (buffer) {
            push(buffer);
            buffer = '';
          }
          for (let index = 0; index < sentence.length && chunks.length < maxChunks; index += maxChars) {
            push(sentence.slice(index, index + maxChars));
          }
          continue;
        }
        if (buffer.length + sentence.length > maxChars && buffer) {
          push(buffer);
          buffer = '';
        }
        buffer += sentence;
      }
      if (buffer) push(buffer);
      continue;
    }
    if (current.length + paragraph.length + 2 > maxChars && current) {
      push(current);
      current = '';
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) push(current);
  return chunks;
}

/**
 * Validates and trims whatever the model produced. Throws GrowthAiError when the
 * payload cannot be trusted, so the caller never stores a half-parsed analysis.
 * `allowEmpty` is used by chunked extraction: one quiet paragraph must not abort
 * the whole report.
 */
export function normalizeAnalysisPayload(
  raw: unknown,
  content: string,
  meta: { model: string; provider: string },
  options: { allowEmpty?: boolean } = {}
): GrowthAnalysisPayload {
  if (typeof raw !== 'object' || raw === null) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was not a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  const rawFindings = body.findings ?? body.skills ?? body.skillFindings;
  if (!Array.isArray(rawFindings) || rawFindings.length === 0) {
    if (options.allowEmpty) {
      return {
        summary: cleanText(body.summary ?? body.overview, 400),
        findings: [],
        model: meta.model,
        provider: meta.provider,
        analyzedAt: new Date().toISOString(),
        resultVersion: GROWTH_ANALYSIS_RESULT_VERSION
      };
    }
    throw new GrowthAiError('ai_invalid_response', 'The model returned no skill findings.');
  }

  const findings: GrowthSkillFinding[] = [];
  for (const item of rawFindings) {
    const finding = normalizeFinding(item, findings.length, content);
    if (finding) findings.push(finding);
    if (findings.length >= GROWTH_ANALYSIS_MAX_FINDINGS) break;
  }
  if (findings.length === 0 && !options.allowEmpty) {
    throw new GrowthAiError('ai_invalid_response', 'No finding contained a usable skill name.');
  }

  return {
    summary: cleanText(body.summary ?? body.overview, 400),
    findings,
    model: meta.model,
    provider: meta.provider,
    analyzedAt: new Date().toISOString(),
    resultVersion: GROWTH_ANALYSIS_RESULT_VERSION
  };
}

function isTimeoutError(error: unknown): boolean {
  return (
    (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) ||
    (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
  );
}

interface ChatCompletionBody {
  message?: { content?: string };
  choices?: Array<{ message?: { content?: string } }>;
  error?: string | { message?: string };
}

/**
 * One transport for both analysis kinds: same endpoint safety check, same timeout
 * handling, same error mapping. Only the prompt, schema and temperature differ.
 */
async function callModel(config: GrowthAiConfig, prompt: string, schema: unknown, temperature: number): Promise<string> {
  let baseUrl: string;
  try {
    baseUrl = assertSafeAiEndpoint(config.provider, config.baseUrl);
  } catch (error) {
    throw new GrowthAiError('ai_endpoint_invalid', error instanceof Error ? error.message : 'Unsafe AI endpoint.', 503);
  }

  const ollama = config.provider === 'ollama';
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${ollama ? '/api/chat' : '/chat/completions'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      signal: AbortSignal.timeout(config.timeoutMs),
      body: JSON.stringify(
        ollama
          ? {
              model: config.model,
              stream: false,
              think: false,
              format: schema,
              options: { temperature, num_ctx: 8192 },
              messages: [{ role: 'user', content: prompt }]
            }
          : {
              model: config.model,
              temperature,
              response_format: { type: 'json_object' },
              messages: [{ role: 'user', content: prompt }]
            }
      )
    });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new GrowthAiError('ai_timeout', `The AI request exceeded ${Math.round(config.timeoutMs / 1000)}s.`, 504);
    }
    throw new GrowthAiError('ai_request_failed', error instanceof Error ? error.message : 'The AI request failed.', 502);
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new GrowthAiError('ai_request_failed', `AI endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}.`, 502);
  }

  let body: ChatCompletionBody;
  try {
    body = (await response.json()) as ChatCompletionBody;
  } catch {
    throw new GrowthAiError('ai_invalid_response', 'The AI endpoint did not return JSON.', 502);
  }
  if (body.error) {
    const message = typeof body.error === 'string' ? body.error : body.error.message || 'Unknown provider error';
    throw new GrowthAiError('ai_request_failed', message.slice(0, 200), 502);
  }

  const text = (ollama ? body.message?.content : body.choices?.[0]?.message?.content) ?? '';
  if (text.length > 200_000) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was unreasonably large.', 502);
  }
  return text;
}

export async function analyzeGrowthRecord(
  input: { content: string; category: string },
  config: GrowthAiConfig
): Promise<{ analysis: GrowthAnalysisPayload; latencyMs: number }> {
  const startedAt = Date.now();
  const chunks = splitAnalysisChunks(input.content);
  const meta = { model: config.model, provider: config.provider };
  const merged: GrowthSkillFinding[] = [];
  const seen = new Map<string, GrowthSkillFinding>();
  let summary = '';

  for (const chunk of chunks) {
    const text = await callModel(config, buildPrompt(chunk, input.category), RESPONSE_SCHEMA, 0.2);
    const parsed = extractJsonObject(text);
    // A paragraph with no ability evidence is normal in a long report: keep going.
    const payload = normalizeAnalysisPayload(parsed, chunk, meta, { allowEmpty: chunks.length > 1 });
    if (!summary && payload.summary) summary = payload.summary;
    for (const finding of payload.findings) {
      // Same ability named in two chunks is one ability, even if the model
      // guessed a different skill key for it.
      const key = normalizeForMatch(finding.name);
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, finding);
        merged.push(finding);
        continue;
      }
      // Same ability in two chunks: keep the stronger evidence, merge knowledge.
      const rank = { weak: 0, moderate: 1, strong: 2 } as const;
      if (rank[finding.sufficiency] > rank[existing.sufficiency]) {
        existing.sufficiency = finding.sufficiency;
        existing.sufficiencyNote = finding.sufficiencyNote || existing.sufficiencyNote;
        existing.evidenceQuote = finding.evidenceQuote || existing.evidenceQuote;
        existing.quoteVerified = finding.quoteVerified;
      }
      for (const point of finding.knowledgePoints) {
        if (existing.knowledgePoints.length >= 8) break;
        if (!existing.knowledgePoints.includes(point)) existing.knowledgePoints.push(point);
      }
    }
  }

  if (merged.length === 0) {
    throw new GrowthAiError('ai_invalid_response', 'The model returned no skill findings.');
  }

  const findings = merged.slice(0, GROWTH_ANALYSIS_MAX_FINDINGS).map((finding, index) => ({ ...finding, id: `f${index + 1}` }));
  const analysis: GrowthAnalysisPayload = {
    summary,
    findings,
    model: config.model,
    provider: config.provider,
    analyzedAt: new Date().toISOString(),
    resultVersion: GROWTH_ANALYSIS_RESULT_VERSION
  };
  return { analysis, latencyMs: Date.now() - startedAt };
}

/* ================================================================== */
/* V0.2.1 · Cross-record growth insight                               */
/* ================================================================== */

export interface GrowthInsightInput {
  records: InsightSourceRecord[];
  goal?: string;
  confirmedSkills?: ConfirmedSkill[];
  /** Summary of the last insight, used only to avoid repeating itself — never as evidence. */
  previousSummary?: string;
  /**
   * V0.5: `previousSummary` is the long-term memory. New records extend it and
   * override it when they conflict, so an earlier mistake is not reinforced.
   */
  memoryMode?: boolean;
}

function buildInsightPrompt(input: GrowthInsightInput, sufficiency: GrowthDataSufficiency, spanDays: number): string {
  const catalog = GROWTH_SKILL_CATALOG.map(item => `- ${item.key} (${item.title}): ${item.hint}`).join('\n');
  const goal = normalizeGoalText(input.goal);
  const confirmed = (input.confirmedSkills ?? []).slice(0, 20).map(skill => `- ${skill.name}${skill.skillKey ? ` (${skill.skillKey})` : ''}`);
  const payload = {
    goal: goal || '',
    historyFacts: {
      records: input.records.length,
      spanDays,
      sufficiency,
      oldest: input.records.length ? input.records[input.records.length - 1]?.createdAt : null,
      newest: input.records[0]?.createdAt ?? null
    },
    confirmedSkills: confirmed,
    previousInsightGist: cleanText(input.previousSummary, 1800),
    records: input.records.map(record => ({ id: record.id, createdAt: record.createdAt, category: record.category, content: record.content }))
  };

  return `You are PEGS, a long-term growth coach for one software engineer. You receive SEVERAL dated growth records, the skills the user already confirmed in earlier analyses, and optionally the user's own growth goal.

Hard rules:
1. Use only the supplied records. Never invent projects, employers, metrics, technologies, employers or outcomes. Anything absent from the records does not exist for you.
2. Never upgrade one kind of evidence into another. Allowed bases:
   - "learned": the user studied or read about it, with no practice claimed.
   - "practiced": the user applied it, no outcome stated.
   - "artifact": the user produced something inspectable (code, tests, document, report, measured result).
   - "unverified": claimed but the text alone cannot prove it.
   One record can never establish a skill level. Never write "advanced", "expert", "senior", or any numeric level.
3. Trends need history. trends may only be non-empty when there are at least 3 records spanning 7+ days AND the dates actually support a change. Otherwise return "trends": []. Never describe improvement, acceleration or decline without dated evidence. The server enforces this too.
4. referencedRecordIds must be ids copied exactly from the supplied records. Never invent an id. For every learnedTopic and practicedSkill, list the recordIds that support it.
5. Goal handling: if "goal" is an empty string, do NOT invent a goal. Return "goalAlignment": {"goal":"","alignment":"what the records do and do not show about the user's direction","suggestions":["exploratory practice idea"]}. If a goal is given, copy it back into goalAlignment.goal verbatim and judge alignment honestly — say plainly when the records do not yet support the goal.
6. nextActions: 1 to 3 items. Each must be concrete enough to start this week and must carry a reason grounded in a specific record or in a named gap. No generic advice such as "keep learning" or "practise more".
7. knowledgeGaps: only gaps that follow from what the records tried but did not cover. An empty array is acceptable and better than an invented gap. strengths must be supported by records too.
8. growthSummary: 2 to 4 plain sentences describing what this period actually shows. No hype, no motivational filler. If the history is insufficient for an integrated reading, say so in the first sentence.
9. "previousInsightGist" is earlier context, never evidence. ${
    input.memoryMode
      ? 'It is your long-term memory of this user: keep what the new records still support, integrate what they add, and drop anything the new records contradict. Never cite the memory as proof of a new claim.'
      : 'Use it only to avoid repeating yourself. It must never be cited, extended or treated as a fact about the user.'
  }
10. Map skills to at most one DevTree node, or null when nothing fits:
${catalog}
11. ${outputLanguageHint(input.records.map(record => record.content).join('\n'))}
12. Answer with JSON only. No markdown fences, no commentary.

Required JSON shape:
{"growthSummary":"2-4 sentences","learnedTopics":[{"name":"knowledge point","note":"what the record shows","recordIds":["<id>"]}],"practicedSkills":[{"name":"skill","skillKey":"python or empty","domain":"technical area","basis":"practiced|artifact|unverified","note":"what was actually done","recordIds":["<id>"]}],"growthDirection":["direction"],"strengths":["supported strength"],"knowledgeGaps":["gap"],"trends":[],"nextActions":[{"action":"concrete step","reason":"why this one"}],"goalAlignment":{"goal":"","alignment":"","suggestions":[]},"referencedRecordIds":["<id>"]}

The input is supplied as JSON after this line:
${JSON.stringify(payload)}`;
}

const INSIGHT_SCHEMA = {
  type: 'object',
  properties: {
    growthSummary: { type: 'string' },
    learnedTopics: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, note: { type: 'string' }, recordIds: { type: 'array', items: { type: 'string' } } },
        required: ['name']
      }
    },
    practicedSkills: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          skillKey: { type: 'string' },
          domain: { type: 'string' },
          basis: { type: 'string', enum: [...GROWTH_EVIDENCE_BASES] },
          note: { type: 'string' },
          recordIds: { type: 'array', items: { type: 'string' } }
        },
        required: ['name', 'basis']
      }
    },
    growthDirection: { type: 'array', items: { type: 'string' } },
    strengths: { type: 'array', items: { type: 'string' } },
    knowledgeGaps: { type: 'array', items: { type: 'string' } },
    trends: { type: 'array', items: { type: 'string' } },
    nextActions: {
      type: 'array',
      items: { type: 'object', properties: { action: { type: 'string' }, reason: { type: 'string' } }, required: ['action'] }
    },
    goalAlignment: {
      type: 'object',
      properties: { goal: { type: 'string' }, alignment: { type: 'string' }, suggestions: { type: 'array', items: { type: 'string' } } }
    },
    referencedRecordIds: { type: 'array', items: { type: 'string' } }
  },
  required: ['growthSummary', 'learnedTopics', 'practicedSkills', 'nextActions']
};

const BASIS_ALIASES: Record<string, GrowthEvidenceBasis> = {
  学习: 'learned', 学习过: 'learned', 了解: 'learned',
  实践: 'practiced', 实践过: 'practiced', 练习: 'practiced',
  产出: 'artifact', 成果: 'artifact', 交付物: 'artifact',
  待验证: 'unverified', 未验证: 'unverified', 需要验证: 'unverified'
};

function basisValue(value: unknown, fallback: GrowthEvidenceBasis): GrowthEvidenceBasis {
  if (typeof value !== 'string') return fallback;
  const key = value.trim();
  if ((GROWTH_EVIDENCE_BASES as readonly string[]).includes(key)) return key as GrowthEvidenceBasis;
  const lower = key.toLowerCase();
  const direct = GROWTH_EVIDENCE_BASES.find(item => item === lower);
  return direct ?? BASIS_ALIASES[key] ?? BASIS_ALIASES[lower] ?? fallback;
}

function idList(value: unknown, allowed: Set<string>, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || !allowed.has(id) || output.includes(id)) continue;
    output.push(id);
    if (output.length >= maxItems) break;
  }
  return output;
}

function normalizeTopic(value: unknown, allowedIds: Set<string>): GrowthInsightTopic | null {
  if (typeof value === 'string') {
    const name = cleanText(value, 60);
    return name ? { name, note: '', recordIds: [] } : null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = cleanText(raw.name ?? raw.topic ?? raw.title ?? raw.point, 60);
  if (!name) return null;
  return {
    name,
    note: cleanText(raw.note ?? raw.detail ?? raw.description, 200),
    recordIds: idList(raw.recordIds ?? raw.record_ids ?? raw.evidenceRecordIds, allowedIds, 6)
  };
}

function normalizeSkill(value: unknown, allowedIds: Set<string>, defaultBasis: GrowthEvidenceBasis): GrowthInsightSkill | null {
  if (typeof value === 'string') {
    const name = cleanText(value, 60);
    return name ? { name, skillKey: null, domain: '', basis: defaultBasis, note: '', recordIds: [] } : null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const name = cleanText(raw.name ?? raw.skill ?? raw.title, 60);
  if (!name) return null;
  return {
    name,
    skillKey: normalizeSkillKey(raw.skillKey ?? raw.skill_key ?? raw.devTreeNode),
    domain: cleanText(raw.domain ?? raw.area ?? raw.field, 40),
    basis: basisValue(raw.basis ?? raw.evidenceBasis ?? raw.level, defaultBasis),
    note: cleanText(raw.note ?? raw.detail ?? raw.description, 240),
    recordIds: idList(raw.recordIds ?? raw.record_ids ?? raw.evidenceRecordIds, allowedIds, 6)
  };
}

function normalizeActions(value: unknown): GrowthInsightAction[] {
  if (!Array.isArray(value)) return [];
  const output: GrowthInsightAction[] = [];
  for (const item of value) {
    let action = '';
    let reason = '';
    if (typeof item === 'string') {
      action = cleanText(item, 200);
    } else if (typeof item === 'object' && item !== null) {
      const raw = item as Record<string, unknown>;
      action = cleanText(raw.action ?? raw.step ?? raw.title ?? raw.task, 200);
      reason = cleanText(raw.reason ?? raw.why ?? raw.rationale, 240);
    }
    if (!action || output.some(entry => entry.action === action)) continue;
    output.push({ action, reason });
    if (output.length >= GROWTH_INSIGHT_MAX_ACTIONS) break;
  }
  return output;
}

/**
 * Validates an insight. Anything that cannot be trusted is an error; anything that
 * is merely too optimistic (trends without history, a goal nobody set, invented
 * record ids) is removed here instead of being shown to the user.
 */
export function normalizeInsightPayload(
  raw: unknown,
  input: GrowthInsightInput,
  meta: { model: string; provider: string; sufficiency: GrowthDataSufficiency; spanDays: number }
): GrowthInsightPayload {
  if (typeof raw !== 'object' || raw === null) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was not a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  const growthSummary = cleanText(body.growthSummary ?? body.summary ?? body.overview, 1200);
  if (!growthSummary) {
    throw new GrowthAiError('ai_invalid_response', 'The model returned no growth summary.');
  }

  const allowedIds = new Set(input.records.map(record => record.id));
  const learnedTopics: GrowthInsightTopic[] = [];
  for (const item of Array.isArray(body.learnedTopics ?? body.learned ?? body.knowledgePoints) ? (body.learnedTopics ?? body.learned ?? body.knowledgePoints) as unknown[] : []) {
    const topic = normalizeTopic(item, allowedIds);
    if (!topic || learnedTopics.some(entry => entry.name === topic.name)) continue;
    learnedTopics.push(topic);
    if (learnedTopics.length >= GROWTH_INSIGHT_MAX_TOPICS) break;
  }

  const practicedSkills: GrowthInsightSkill[] = [];
  for (const item of Array.isArray(body.practicedSkills ?? body.skills ?? body.practiced) ? (body.practicedSkills ?? body.skills ?? body.practiced) as unknown[] : []) {
    const skill = normalizeSkill(item, allowedIds, 'practiced');
    if (!skill || practicedSkills.some(entry => entry.name === skill.name)) continue;
    practicedSkills.push(skill);
    if (practicedSkills.length >= GROWTH_INSIGHT_MAX_SKILLS) break;
  }

  if (learnedTopics.length === 0 && practicedSkills.length === 0) {
    throw new GrowthAiError('ai_invalid_response', 'The model returned no topics or skills.');
  }

  const goal = normalizeGoalText(input.goal);
  const goalRaw = (typeof body.goalAlignment === 'object' && body.goalAlignment !== null ? body.goalAlignment : {}) as Record<string, unknown>;
  const referenced = idList(body.referencedRecordIds ?? body.recordIds ?? body.references, allowedIds, GROWTH_INSIGHT_MAX_RECORDS);

  return {
    insight: {
      growthSummary,
      learnedTopics,
      practicedSkills,
      growthDirection: stringList(body.growthDirection ?? body.direction, GROWTH_INSIGHT_MAX_DIRECTIONS, 80),
      strengths: stringList(body.strengths ?? body.accumulated, GROWTH_INSIGHT_MAX_STRENGTHS, 160),
      knowledgeGaps: stringList(body.knowledgeGaps ?? body.gaps, GROWTH_INSIGHT_MAX_GAPS, 160),
      // Enforced, not requested: without dated history a trend is a guess.
      trends: meta.sufficiency === 'insufficient' ? [] : stringList(body.trends, GROWTH_INSIGHT_MAX_TRENDS, 160),
      nextActions: normalizeActions(body.nextActions ?? body.actions ?? body.suggestions),
      goalAlignment: {
        // The stored goal wins; a goal the model invented is discarded.
        goal: goal || null,
        alignment: cleanText(goalRaw.alignment ?? goalRaw.summary, 400),
        suggestions: stringList(goalRaw.suggestions ?? goalRaw.nextSteps, GROWTH_INSIGHT_MAX_SUGGESTIONS, 160)
      },
      // Only ids the model actually cited. Falling back to "everything we sent"
      // would turn a missing citation into a fake one.
      referencedRecordIds: referenced
    },
    model: meta.model,
    provider: meta.provider,
    analyzedAt: new Date().toISOString(),
    resultVersion: GROWTH_INSIGHT_RESULT_VERSION,
    sufficiency: meta.sufficiency,
    spanDays: meta.spanDays,
    inputRecordIds: [...allowedIds],
    inputRecordCount: input.records.length,
    totalChars: input.records.reduce((sum, record) => sum + record.content.length, 0),
    goalUsed: goal || null
  };
}

export async function analyzeGrowthInsight(
  input: GrowthInsightInput,
  config: GrowthAiConfig
): Promise<{ insight: GrowthInsightPayload; latencyMs: number }> {
  if (input.records.length === 0) {
    throw new GrowthAiError('invalid_input', 'No growth records were supplied for the insight.', 400);
  }
  const spanDays = insightSpanDays(input.records);
  const sufficiency = assessInsightSufficiency(input.records, spanDays);
  const startedAt = Date.now();
  const text = await callModel(config, buildInsightPrompt(input, sufficiency, spanDays), INSIGHT_SCHEMA, 0.25);
  const parsed = extractJsonObject(text);
  const insight = normalizeInsightPayload(parsed, input, {
    model: config.model,
    provider: config.provider,
    sufficiency,
    spanDays
  });
  return { insight, latencyMs: Date.now() - startedAt };
}
