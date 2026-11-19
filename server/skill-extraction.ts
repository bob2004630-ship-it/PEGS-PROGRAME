/**
 * PEGS · Skill extraction (V0.3)
 *
 * Server-only. Turns one report (growth record, pasted AI capability report, or an
 * imported markdown/text file) into scored skills using the shared rubric, so every
 * model produces comparable scores. Invalid output is an error, never a partial tree.
 */

import { assertSafeAiEndpoint } from './ollama.js';
import { GrowthAiError, type GrowthAiConfig } from './growth-ai.js';
import {
  DEFAULT_SKILL_SCORE,
  RUBRIC_LEVELS,
  RUBRIC_RULES_EN,
  SKILL_RUBRIC_VERSION,
  snapToRubric
} from '../shared/skill-rubric.js';
import type { ExtractedSkill, SkillExtraction, SkillNodeKind } from '../shared/skill-tree.js';
import { looksLikePlatformName, normalizeSkillName } from '../shared/skill-tree.js';

export const SKILL_EXTRACTION_MAX_SKILLS = 12;
export const SKILL_EXTRACTION_MAX_TEXT = 20_000;
export const SKILL_EXTRACTION_MAX_KNOWN = 120;

export interface KnownSkillHint {
  name: string;
  aliases?: string[];
  domain?: string;
  score?: number | null;
}

export interface SkillExtractionInput {
  text: string;
  sourceType: string;
  knownSkills?: KnownSkillHint[];
}

export interface SkillExtractionResponse {
  extraction: SkillExtraction & { adjustedScores: number };
  model: string;
  provider: string;
  analyzedAt: string;
  latencyMs: number;
}

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    skills: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          aliases: { type: 'array', items: { type: 'string' } },
          domain: { type: 'string' },
          kind: { type: 'string' },
          relatedTo: { type: 'array', items: { type: 'string' } },
          parentPath: { type: 'array', items: { type: 'string' } },
          score: { type: 'integer', minimum: 40, maximum: 95 },
          reason: { type: 'string' },
          evidenceQuote: { type: 'string' },
          correctsPrevious: { type: 'boolean' }
        },
        required: ['name', 'aliases', 'domain', 'parentPath', 'score', 'reason']
      }
    }
  },
  required: ['summary', 'skills']
};

function buildPrompt(input: SkillExtractionInput): string {
  const rubric = RUBRIC_LEVELS.map(level => `- ${level.score}: ${level.en} — ${level.hintEn}`).join('\n');
  const known = (input.knownSkills ?? []).slice(0, SKILL_EXTRACTION_MAX_KNOWN).map(skill => ({
    name: skill.name,
    aliases: skill.aliases ?? [],
    domain: skill.domain ?? '',
    score: skill.score ?? null
  }));
  const chinese = /[\u4e00-\u9fff]/.test(input.text);
  return `You are PEGS, a personal engineering growth system. Read ONE submitted report and extract the skills it evidences, then score them with a fixed rubric.

FIXED RUBRIC (use these exact values only):
${rubric}

RULES:
${RUBRIC_RULES_EN}
- Extract only skills the text actually evidences. Never invent projects, tools, numbers or outcomes.
- COVERAGE: every technology, language, language construct, library, macro, protocol, tool, chip/board or platform the report names explicitly must appear as its own skill entry. Never fold one named entity into another skill's name or aliases.
- Name every skill with the exact term used in the report (keep abbreviations such as CRC32, PT_YIELD, CH571F, switch-case verbatim, and keep the report's own form when it writes "C 语言"). Do not pad a name with descriptive words — put the longer phrase in aliases instead.
- SPLIT NAMED CONCEPTS: when one sentence names two things, they are two skills. "用 switch-case 编写状态机" yields both switch-case and 状态机. "DataFlash 循环存储" yields DataFlash (alias: 循环存储), not one merged name.
- A named construct, macro or API (switch-case, PT_WAIT_UNTIL, PT_YIELD) is its own skill even when it belongs to a larger skill (C, Protothreads); give it the parentPath of that larger skill.
- A chip, board or platform (CH571F) is a skill when the report describes work done with it; score it from that work.
- Score each skill from the sentence that mentions it. The same report can hold different levels: an entity named only while learning is 40, while an entity used inside a finished project is 85.
- Reuse an existing skill name from KNOWN SKILLS when the report clearly refers to it, so the tree does not duplicate nodes. Otherwise create a new skill name.
- CLASSIFY BY TAXONOMY, NOT BY SENTENCE ORDER. Set kind to one of:
  skill — something the owner can DO and the report evidences (writing a driver, debugging timing, giving a talk). ONLY skill nodes are ability scores;
  knowledge — a topic or body of knowledge studied (SPI protocol, compound interest, the French Revolution);
  concept — a smaller idea inside a topic (CPOL, CPHA, pointers, recursion);
  tool — software or instrument used (oscilloscope, Git, a compiler);
  platform — a chip, board, MCU or online service (STM32F407, CH571F);
  resource — a book, course, article or video;
  practice — a deliberate exercise session;
  outcome — a delivered result (finished a project, shipped a feature);
  domain / project — a broad field or a named delivery.
- NEVER label a concept, a tool, a chip/board, a book or a resource as "skill". "理解了 CPOL" is a concept; "用 STM32 驱动 OLED" makes STM32 and OLED platforms, and only the capability (e.g. SPI 驱动开发) may be a skill.
- A concept still gets a score for its depth of understanding, but it will be excluded from the ability average. Prefer kind=skill only when the text shows doing, not just knowing.
- Domain is a short technical field (e.g. "Backend", "Embedded", "Testing"). Reuse existing domain names when they fit.
- parentPath is the taxonomy chain only, from the broadest field to the immediate parent, e.g. ["Embedded","RTOS","Protothreads"]. It must start with the domain. Never include the skill itself, and never list a cousin or a neighbour from the same sentence.
- A platform (CH571F, ESP32) or a project is CONTEXT, not a category: it may sit under a field, but it must never be the parent of a technique. Put it in relatedTo instead.
- Co-occurrence is not hierarchy. DataFlash (storage), CRC32 (checksums) and CH571F (MCU platform) can all appear in one project without any of them parenting another; link them with relatedTo.
- Protothreads belongs to the RTOS / cooperative-scheduling direction; PT_WAIT_UNTIL and PT_YIELD are its knowledge points and take parentPath ["Embedded","RTOS","Protothreads"] (use the Chinese domain names when the report is Chinese).
- Prefer the specific topic under the domain over the bare domain: DataFlash → ["Embedded","Embedded storage"], CRC32 → ["Embedded","Data integrity"], Protothreads → ["Embedded","RTOS"].
- reason: one sentence quoting what in the report justifies the score.
- evidenceQuote: an exact substring of the report (max 160 characters). Never paraphrase.
- correctsPrevious: true only when the report explicitly revises an earlier ability claim ("actually I only know the basics"). Otherwise false.
- Return 0 to ${SKILL_EXTRACTION_MAX_SKILLS} skills, strongest first. Do not repeat the same skill.
- ZERO SKILLS IS A VALID ANSWER: a note that only records a concept, a book passage or a definition with no practice evidence has no ability to score. Return {"summary":"…","skills":[]} instead of inventing a skill.
- ${chinese ? 'The report is in Chinese: write summary, skill names, domains and reasons in Simplified Chinese (domain examples: 嵌入式, 编程语言, 工具链); keep evidenceQuote verbatim.' : 'Write every free-text field in the same language as the report.'}
- Answer with JSON only, no markdown fences.

JSON shape:
{"summary":"one sentence about the report","skills":[{"name":"skill","aliases":["alias"],"domain":"field","kind":"skill","relatedTo":["context"],"parentPath":["field"],"score":60,"reason":"why this score","evidenceQuote":"verbatim text","correctsPrevious":false}]}

KNOWN SKILLS (may be empty):
${JSON.stringify(known)}

REPORT (${input.sourceType}):
${JSON.stringify({ text: input.text })}`;
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function stringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const output: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const text = cleanText(item, maxLength);
    if (!text) continue;
    const key = normalizeSkillName(text);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(text);
    if (output.length >= maxItems) break;
  }
  return output;
}

function extractJsonObject(text: string): unknown {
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
      /* next candidate */
    }
  }
  throw new GrowthAiError('ai_invalid_response', 'The model response was not valid JSON.');
}

const KIND_ALIASES: Record<string, SkillNodeKind> = {
  domain: 'domain', field: 'domain', category: 'domain', area: 'domain', 领域: 'domain', 分类: 'domain', 方向: 'domain',
  platform: 'platform', chip: 'platform', mcu: 'platform', soc: 'platform', board: 'platform', 平台: 'platform', 芯片: 'platform', 单片机: 'platform', 开发板: 'platform',
  project: 'project', product: 'project', 项目: 'project', 产品: 'project',
  skill: 'skill', ability: 'skill', technique: 'skill', 技能: 'skill', 能力: 'skill', 技术: 'skill',
  concept: 'concept', idea: 'concept', term: 'concept', construct: 'concept', 概念: 'concept', 术语: 'concept', 知识点: 'concept',
  knowledge: 'knowledge', topic: 'knowledge', subject: 'knowledge', 知识: 'knowledge', 主题: 'knowledge',
  tool: 'tool', instrument: 'tool', software: 'tool', 工具: 'tool', 软件: 'tool', 仪器: 'tool',
  resource: 'resource', book: 'resource', course: 'resource', article: 'resource', 资源: 'resource', 书籍: 'resource', 课程: 'resource',
  practice: 'practice', exercise: 'practice', training: 'practice', 实践: 'practice', 练习: 'practice',
  outcome: 'outcome', deliverable: 'outcome', 成果: 'outcome', 作品: 'outcome'
};

function parseKind(value: unknown, name: string): SkillNodeKind {
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase();
    const mapped = KIND_ALIASES[key] ?? KIND_ALIASES[value.trim()];
    if (mapped) return mapped;
  }
  return looksLikePlatformName(name) ? 'platform' : 'skill';
}

/**
 * A parent path is a taxonomy chain, never a sentence order. Platforms and
 * projects are stripped out, the domain anchors the chain, and depth is capped.
 */
function taxonomyPath(
  entries: string[],
  kind: SkillNodeKind,
  domain: string,
  kindByName: Map<string, SkillNodeKind>,
  domainByName: Map<string, string>
): string[] {
  const isNonParent = (entry: string): boolean => {
    const key = normalizeSkillName(entry);
    const mapped = kindByName.get(key);
    // V0.6: only a skill/domain may own children; every other kind is context.
    if (mapped && mapped !== 'skill' && mapped !== 'domain') return true;
    if (looksLikePlatformName(entry)) return true;
    // A scored skill from another field in the same sentence is a neighbour, not a parent.
    const entryDomain = domainByName.get(key);
    if (!entryDomain || !domain) return false;
    if (normalizeSkillName(entryDomain) === normalizeSkillName(domain)) return false;
    return mapped !== 'domain';
  };
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const entry of entries) {
    if (isNonParent(entry)) continue;
    const key = normalizeSkillName(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(entry);
  }
  if (kind === 'platform' || kind === 'project') return domain ? [domain] : cleaned.slice(0, 1);
  if (!domain) return cleaned.slice(0, 3);
  if (cleaned.length === 0) return [domain];
  // The domain anchors the chain; if the model already placed it deeper, keep its order.
  return seen.has(normalizeSkillName(domain)) ? cleaned.slice(0, 3) : [domain, ...cleaned].slice(0, 3);
}

/** Exported for tests: validates, trims and rubric-snaps a model answer. */
export function normalizeSkillExtraction(raw: unknown): SkillExtraction & { adjustedScores: number } {
  if (typeof raw !== 'object' || raw === null) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was not a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  const rawSkills = body.skills ?? body.findings ?? body.items;
  if (!Array.isArray(rawSkills)) {
    throw new GrowthAiError('ai_invalid_response', 'The model response has no skills array.');
  }
  // V0.6: zero skills is a legitimate answer (a reading note or a concept with no
  // practice evidence). Only a missing/malformed `skills` array is a failure.
  if (rawSkills.length === 0) {
    return {
      summary: cleanText(body.summary ?? body.overview, 400),
      skills: [],
      rubricVersion: SKILL_RUBRIC_VERSION,
      adjustedScores: 0
    };
  }

  // Kinds of every entry first, so a platform named elsewhere in the answer can
  // never sneak into another skill's parent path.
  const kindByName = new Map<string, SkillNodeKind>();
  const domainByName = new Map<string, string>();
  for (const item of rawSkills) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const name = cleanText(record.name ?? record.skill, 60);
    if (!name) continue;
    const key = normalizeSkillName(name);
    kindByName.set(key, parseKind(record.kind ?? record.nodeKind ?? record.type, name));
    const domain = cleanText(record.domain ?? record.field ?? record.category, 40);
    if (domain) domainByName.set(key, domain);
  }

  const skills: ExtractedSkill[] = [];
  const byName = new Map<string, ExtractedSkill>();
  let adjustedScores = 0;

  for (const item of rawSkills) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const name = cleanText(record.name ?? record.skill, 60);
    if (!name) continue;
    const rawScore = Number(record.score ?? record.rating ?? record.level);
    const score = snapToRubric(Number.isFinite(rawScore) ? rawScore : DEFAULT_SKILL_SCORE);
    if (!Number.isFinite(rawScore) || rawScore !== score) adjustedScores += 1;

    const kind = parseKind(record.kind ?? record.nodeKind ?? record.type, name);
    const domain = cleanText(record.domain ?? record.field ?? record.category, 40);
    const aliases = stringArray(record.aliases ?? record.alias, 6, 40).filter(alias => normalizeSkillName(alias) !== normalizeSkillName(name));
    const parentSource = record.parentPath ?? record.parent_path ?? record.parent ?? record.path;
    const parentEntries = Array.isArray(parentSource)
      ? stringArray(parentSource, 4, 60)
      : typeof parentSource === 'string'
        ? stringArray([parentSource], 4, 60)
        : [];
    const parentPath = taxonomyPath(
      parentEntries.filter(entry => normalizeSkillName(entry) !== normalizeSkillName(name)),
      kind,
      domain,
      kindByName,
      domainByName
    );
    const relatedTo = stringArray(
      record.relatedTo ?? record.related ?? record.sameProject ?? record.contexts,
      6,
      60
    ).filter(entry => normalizeSkillName(entry) !== normalizeSkillName(name));

    const candidate: ExtractedSkill = {
      name,
      aliases,
      domain,
      kind,
      relatedTo,
      parentPath,
      score,
      reason: cleanText(record.reason ?? record.rationale ?? record.why, 240),
      evidenceQuote: cleanText(record.evidenceQuote ?? record.evidence ?? record.quote, 300) || undefined,
      correctsPrevious: record.correctsPrevious === true
    };

    const key = normalizeSkillName(name);
    const existing = byName.get(key);
    if (existing) {
      if (candidate.score > existing.score) existing.score = candidate.score;
      for (const alias of aliases) if (!existing.aliases.some(item => normalizeSkillName(item) === normalizeSkillName(alias))) existing.aliases.push(alias);
      if (!existing.domain && candidate.domain) existing.domain = candidate.domain;
      if (!existing.reason && candidate.reason) existing.reason = candidate.reason;
      if (!existing.relatedTo && candidate.relatedTo) existing.relatedTo = candidate.relatedTo;
      continue;
    }
    byName.set(key, candidate);
    skills.push(candidate);
    if (skills.length >= SKILL_EXTRACTION_MAX_SKILLS) break;
  }

  if (skills.length === 0) {
    throw new GrowthAiError('ai_invalid_response', 'No skill had a usable name.');
  }

  return {
    summary: cleanText(body.summary ?? body.overview, 400),
    skills,
    rubricVersion: SKILL_RUBRIC_VERSION,
    adjustedScores
  };
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

interface ChatBody {
  message?: { content?: string };
  choices?: Array<{ message?: { content?: string } }>;
  error?: string | { message?: string };
}

export async function extractSkills(input: SkillExtractionInput, config: GrowthAiConfig): Promise<SkillExtractionResponse> {
  const text = input.text.trim();
  if (!text) throw new GrowthAiError('invalid_input', 'The report is empty.', 400);

  let baseUrl: string;
  try {
    baseUrl = assertSafeAiEndpoint(config.provider, config.baseUrl);
  } catch (error) {
    throw new GrowthAiError('ai_endpoint_invalid', error instanceof Error ? error.message : 'Unsafe AI endpoint.', 503);
  }

  const ollama = config.provider === 'ollama';
  const prompt = buildPrompt({ ...input, text });
  const startedAt = Date.now();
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
              format: RESPONSE_SCHEMA,
              options: { temperature: 0.1, num_ctx: 16384 },
              messages: [{ role: 'user', content: prompt }]
            }
          : {
              model: config.model,
              temperature: 0.1,
              response_format: { type: 'json_object' },
              messages: [{ role: 'user', content: prompt }]
            }
      )
    });
  } catch (error) {
    if (isTimeout(error)) {
      throw new GrowthAiError('ai_timeout', `The AI request exceeded ${Math.round(config.timeoutMs / 1000)}s.`, 504);
    }
    throw new GrowthAiError('ai_request_failed', error instanceof Error ? error.message : 'The AI request failed.', 502);
  }

  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
    throw new GrowthAiError('ai_request_failed', `AI endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : ''}.`, 502);
  }

  let body: ChatBody;
  try {
    body = (await response.json()) as ChatBody;
  } catch {
    throw new GrowthAiError('ai_invalid_response', 'The AI endpoint did not return JSON.', 502);
  }
  if (body.error) {
    const message = typeof body.error === 'string' ? body.error : body.error.message || 'Unknown provider error';
    throw new GrowthAiError('ai_request_failed', message.slice(0, 200), 502);
  }

  const content = (ollama ? body.message?.content : body.choices?.[0]?.message?.content) ?? '';
  if (content.length > 200_000) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was unreasonably large.', 502);
  }

  const extraction = normalizeSkillExtraction(extractJsonObject(content));
  return {
    extraction,
    model: config.model,
    provider: config.provider,
    analyzedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt
  };
}
