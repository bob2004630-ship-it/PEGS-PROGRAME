/**
 * PEGS · Knowledge extraction (V0.6)
 *
 * Server-only. Turns one growth record into proposed *knowledge entities*:
 * topics, concepts, abilities, tools, platforms, resources, practices and
 * outcomes, plus the relations between them. No scores are produced here —
 * ability scores stay in the existing skill extractor.
 *
 * Design rules (shared with the prompt):
 *  - the model only reads the submitted text and never invents an entity;
 *  - a valid answer may contain zero entities (a pure opinion, an empty note);
 *  - long text is split into paragraph-aware chunks and merged, never truncated;
 *  - every accepted entity keeps a verbatim evidence quote when it provided one.
 */

import { assertSafeAiEndpoint } from './ollama.js';
import { GrowthAiError, type GrowthAiConfig } from './growth-ai.js';
import {
  KNOWLEDGE_EXTRACTION_VERSION,
  KNOWLEDGE_MAX_NAME,
  normalizeKnowledgeName,
  type ExtractedEntity,
  type KnowledgeEntityType,
  type KnowledgeExtraction
} from '../shared/knowledge.js';

export const KNOWLEDGE_EXTRACTION_MAX_CHARS = 24_000;
export const KNOWLEDGE_EXTRACTION_CHUNK_CHARS = 6_000;
export const KNOWLEDGE_EXTRACTION_MAX_CHUNKS = 4;
export const KNOWLEDGE_EXTRACTION_MAX_ENTITIES = 60;
export const KNOWLEDGE_EXTRACTION_MAX_KNOWN = 200;

export interface KnownEntityHint {
  name: string;
  type?: string;
  domain?: string;
}

export interface KnowledgeExtractionInput {
  text: string;
  sourceType: string;
  sourceRecordId?: string;
  knownEntities?: KnownEntityHint[];
}

export interface KnowledgeExtractionResponse {
  extraction: KnowledgeExtraction;
  model: string;
  provider: string;
  analyzedAt: string;
  latencyMs: number;
  chunks: number;
}

const TYPE_GUIDE = [
  'knowledge  — a topic or body of knowledge (SPI protocol, compound interest, the French Revolution)',
  'concept    — a smaller idea inside a topic (CPOL, CPHA, pointers, recursion)',
  'ability    — something the owner can do, and only when the text shows practice or a finished outcome (SPI driver development, English listening)',
  'tool       — software or instrument used (oscilloscope, Git, a compiler)',
  'platform   — a chip, board, MCU or online platform (STM32, CH571F, Coursera)',
  'resource   — a book, course, article or video',
  'practice   — a deliberate exercise session (driver debugging, English shadowing)',
  'outcome    — a delivered result (finished a project, shipped a feature)'
].join('\n');

function buildPrompt(input: KnowledgeExtractionInput, chunk: string): string {
  const chinese = /[\u4e00-\u9fff]/.test(chunk);
  const known = (input.knownEntities ?? []).slice(0, KNOWLEDGE_EXTRACTION_MAX_KNOWN).map(entity => ({
    name: entity.name,
    type: entity.type ?? '',
    domain: entity.domain ?? ''
  }));
  return `You are PEGS, a personal knowledge system. Read ONE growth record and extract the things its owner learned, used, read or practised.

ENTITY TYPES:
${TYPE_GUIDE}

RULES:
- Extract only what the text actually says. Never invent a project, tool, book, outcome or ability.
- Use the exact term from the text as "name" (keep abbreviations such as SPI, CPOL, CRC32, C 语言). Put alternative spellings in "aliases".
- Separate the entities: "用 STM32 调试 SPI，理解了 CPOL 和 CPHA" yields SPI (knowledge), CPOL (concept), CPHA (concept), STM32 (platform). Never fold them into one name.
- "domain" is the broad study area in the text's own language: 嵌入式, 通信协议, 编程语言, 英语, 历史, 数学… Reuse an existing domain from KNOWN ENTITIES when it fits.
- Never create nodes for ordinary words with no independent knowledge value: 学习, 知识, 方法, 技术, 系统, 工具, 平台, 经验, 问题 (and their English equivalents). If the text only mentions a broad activity, omit it.
- Merge the same concept into one entity. If one word truly means two different things, keep both and make their "domain" different.
- "parentPath" is a taxonomy chain, broadest first, e.g. ["嵌入式","通信协议","SPI"], at most 3 levels. Every level must be a real category, not a product model, a sentence or the entity itself. Co-occurrence is NOT taxonomy: two things mentioned in one sentence are not parent and child.
- "relatedTo" links entities that are genuinely connected without being parent/child (SPI ↔ I2C, CPOL ↔ CPHA). Only list a link when this record supports it; at most 4.
- "prerequisites" lists only knowledge the text explicitly says was needed first; at most 2, otherwise leave it empty.
- "abilities" lists ability names that this knowledge supports, and ONLY names present in KNOWN ABILITIES. Knowledge does not grant an ability; knowledge may support one.
- Tools, platforms, devices and works are never abilities: 示波器, STM32, 一本书, a website. A platform model is "platform" even when the owner used it to learn.
- Only output an "ability" entity when the text shows the owner actually doing it or delivering an outcome. Studying a definition is not an ability.
- "definition": one short sentence, only from the text. Never add outside facts.
- "evidenceQuote": an exact substring of the record (max 160 characters). Use "" when no single quote fits.
- A reading note with no practice still yields knowledge/concept/resource entities and zero abilities. An entry with nothing extractable is valid too: return {"summary":"…","entities":[]}.
- Return up to ${KNOWLEDGE_EXTRACTION_MAX_ENTITIES} entities, most important first. Do not repeat a name.
- ${chinese ? 'Write summary, names, domains, definitions in Simplified Chinese; keep evidenceQuote verbatim.' : 'Write every free-text field in the same language as the record.'}
- Answer with JSON only, no markdown fences.

JSON shape:
{"summary":"one sentence about this entry","entities":[{"name":"SPI","aliases":["Serial Peripheral Interface"],"type":"knowledge","domain":"嵌入式","definition":"一种同步串行通信总线。","parentPath":["嵌入式","通信协议"],"relatedTo":["I2C"],"prerequisites":[],"abilities":["SPI 驱动开发"],"evidenceQuote":"今天学习 SPI"}]}

KNOWN ENTITIES (may be empty):
${JSON.stringify(known)}

RECORD (${input.sourceType}${input.sourceRecordId ? `, id ${input.sourceRecordId}` : ''}):
${JSON.stringify({ text: chunk })}`;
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
    const key = normalizeKnowledgeName(text);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(text);
    if (output.length >= maxItems) break;
  }
  return output;
}

const TYPE_ALIASES: Record<string, KnowledgeEntityType> = {
  knowledge: 'knowledge', topic: 'knowledge', subject: 'knowledge', 知识: 'knowledge', 知识点: 'knowledge', 主题: 'knowledge', 学科: 'knowledge',
  concept: 'concept', idea: 'concept', term: 'concept', 概念: 'concept', 术语: 'concept', 原理: 'concept',
  ability: 'ability', skill: 'ability', capability: 'ability', 能力: 'ability', 技能: 'ability',
  tool: 'tool', instrument: 'tool', software: 'tool', 工具: 'tool', 软件: 'tool', 仪器: 'tool',
  platform: 'platform', chip: 'platform', board: 'platform', mcu: 'platform', 平台: 'platform', 芯片: 'platform', 单片机: 'platform', 开发板: 'platform',
  resource: 'resource', book: 'resource', course: 'resource', article: 'resource', video: 'resource', 资源: 'resource', 书籍: 'resource', 课程: 'resource', 文章: 'resource',
  practice: 'practice', exercise: 'practice', training: 'practice', 实践: 'practice', 练习: 'practice', 训练: 'practice',
  outcome: 'outcome', project: 'outcome', deliverable: 'outcome', result: 'outcome', 成果: 'outcome', 项目: 'outcome', 作品: 'outcome'
};

function parseType(value: unknown): KnowledgeEntityType {
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase();
    const mapped = TYPE_ALIASES[key] ?? TYPE_ALIASES[value.trim()];
    if (mapped) return mapped;
  }
  return 'knowledge';
}

function normalizeParentPath(value: unknown, name: string, domain: string): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const entry of raw) {
    const text = cleanText(entry, 60);
    const key = normalizeKnowledgeName(text);
    if (!key || key === normalizeKnowledgeName(name) || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(text);
    if (cleaned.length >= 3) break;
  }
  if (!domain) return cleaned;
  if (cleaned.some(entry => normalizeKnowledgeName(entry) === normalizeKnowledgeName(domain))) {
    return cleaned.slice(0, 3);
  }
  return [domain, ...cleaned].slice(0, 3);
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

/** Exported for tests: validates one model answer; zero entities is valid. */
export function normalizeKnowledgeExtraction(raw: unknown): KnowledgeExtraction {
  if (typeof raw !== 'object' || raw === null) {
    throw new GrowthAiError('ai_invalid_response', 'The model response was not a JSON object.');
  }
  const body = raw as Record<string, unknown>;
  const rawEntities = body.entities ?? body.findings ?? body.items ?? body.knowledge;
  if (!Array.isArray(rawEntities)) {
    throw new GrowthAiError('ai_invalid_response', 'The model response has no entities array.');
  }

  const entities: ExtractedEntity[] = [];
  const byKey = new Map<string, ExtractedEntity>();
  for (const item of rawEntities) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = cleanText(record.name ?? record.title ?? record.term, KNOWLEDGE_MAX_NAME);
    if (!name) continue;
    const type = parseType(record.type ?? record.kind ?? record.category);
    const domain = cleanText(record.domain ?? record.field ?? record.area, 40);
    const candidate: ExtractedEntity = {
      name,
      aliases: stringArray(record.aliases ?? record.alias, 6, KNOWLEDGE_MAX_NAME).filter(
        alias => normalizeKnowledgeName(alias) !== normalizeKnowledgeName(name)
      ),
      type,
      domain,
      definition: cleanText(record.definition ?? record.description ?? record.note, 400),
      parentPath: normalizeParentPath(record.parentPath ?? record.parent_path ?? record.parent, name, domain),
      relatedTo: stringArray(record.relatedTo ?? record.related ?? record.connections, 6, 60).filter(
        entry => normalizeKnowledgeName(entry) !== normalizeKnowledgeName(name)
      ),
      prerequisites: stringArray(record.prerequisites ?? record.requires ?? record.dependsOn, 4, 60).filter(
        entry => normalizeKnowledgeName(entry) !== normalizeKnowledgeName(name)
      ),
      abilities: stringArray(record.abilities ?? record.supports ?? record.ability, 6, 60),
      evidenceQuote: cleanText(record.evidenceQuote ?? record.evidence ?? record.quote, 160) || undefined
    };
    const key = `${normalizeKnowledgeName(name)}|${normalizeKnowledgeName(domain)}`;
    const existing = byKey.get(key);
    if (existing) {
      for (const alias of candidate.aliases) {
        if (!existing.aliases.some(item => normalizeKnowledgeName(item) === normalizeKnowledgeName(alias))) existing.aliases.push(alias);
      }
      for (const entry of candidate.relatedTo) if (!existing.relatedTo.includes(entry)) existing.relatedTo.push(entry);
      for (const entry of candidate.abilities) if (!existing.abilities.includes(entry)) existing.abilities.push(entry);
      if (!existing.definition && candidate.definition) existing.definition = candidate.definition;
      if (!existing.evidenceQuote && candidate.evidenceQuote) existing.evidenceQuote = candidate.evidenceQuote;
      if (!existing.parentPath.length && candidate.parentPath.length) existing.parentPath = candidate.parentPath;
      continue;
    }
    byKey.set(key, candidate);
    entities.push(candidate);
    if (entities.length >= KNOWLEDGE_EXTRACTION_MAX_ENTITIES) break;
  }

  return {
    summary: cleanText(body.summary ?? body.overview, 400),
    entities,
    extractionVersion: KNOWLEDGE_EXTRACTION_VERSION
  };
}

/**
 * Paragraph-aware chunking. A 20k-character report is analysed in full instead of
 * being cut at a fixed limit; a single oversized paragraph still gets split.
 */
export function splitKnowledgeChunks(text: string, maxChars = KNOWLEDGE_EXTRACTION_CHUNK_CHARS, maxChunks = KNOWLEDGE_EXTRACTION_MAX_CHUNKS): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  const paragraphs = normalized.split(/\n{2,}/).map(part => part.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = (value: string): void => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (chunks.length >= maxChunks) return;
    chunks.push(trimmed);
  };
  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) {
        push(current);
        current = '';
      }
      const sentences = paragraph.split(/(?<=[。！？.!?])\s*/);
      let sentenceBuffer = '';
      for (const sentence of sentences) {
        if (sentence.length > maxChars) {
          if (sentenceBuffer) {
            push(sentenceBuffer);
            sentenceBuffer = '';
          }
          for (let index = 0; index < sentence.length && chunks.length < maxChunks; index += maxChars) {
            push(sentence.slice(index, index + maxChars));
          }
          continue;
        }
        if (sentenceBuffer.length + sentence.length > maxChars && sentenceBuffer) {
          push(sentenceBuffer);
          sentenceBuffer = '';
        }
        sentenceBuffer += sentence;
      }
      if (sentenceBuffer) push(sentenceBuffer);
      continue;
    }
    if (current.length + paragraph.length + 2 > maxChars && current) {
      push(current);
      current = '';
    }
    current = current ? `${current}\n\n${paragraph}` : paragraph;
  }
  if (current) push(current);
  return chunks.slice(0, maxChunks);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

interface ChatBody {
  message?: { content?: string };
  choices?: Array<{ message?: { content?: string } }>;
  error?: string | { message?: string };
}

async function callModel(prompt: string, config: GrowthAiConfig, baseUrl: string): Promise<string> {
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
  return content;
}

export async function extractKnowledge(input: KnowledgeExtractionInput, config: GrowthAiConfig): Promise<KnowledgeExtractionResponse> {
  const text = input.text.trim();
  if (!text) throw new GrowthAiError('invalid_input', 'The record is empty.', 400);
  if (text.length > KNOWLEDGE_EXTRACTION_MAX_CHARS) {
    throw new GrowthAiError('invalid_input', `The record exceeds ${KNOWLEDGE_EXTRACTION_MAX_CHARS} characters.`, 400);
  }

  let baseUrl: string;
  try {
    baseUrl = assertSafeAiEndpoint(config.provider, config.baseUrl);
  } catch (error) {
    throw new GrowthAiError('ai_endpoint_invalid', error instanceof Error ? error.message : 'Unsafe AI endpoint.', 503);
  }

  const chunks = splitKnowledgeChunks(text);
  const startedAt = Date.now();
  const merged: ExtractedEntity[] = [];
  const byKey = new Map<string, ExtractedEntity>();
  let summary = '';

  for (const chunk of chunks) {
    const raw = await callModel(buildPrompt(input, chunk), config, baseUrl);
    const parsed = normalizeKnowledgeExtraction(extractJsonObject(raw));
    if (!summary) summary = parsed.summary;
    for (const entity of parsed.entities) {
      const key = normalizeKnowledgeName(entity.name);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, entity);
        merged.push(entity);
        continue;
      }
      for (const alias of entity.aliases) {
        if (!existing.aliases.some(item => normalizeKnowledgeName(item) === normalizeKnowledgeName(alias))) existing.aliases.push(alias);
      }
      for (const entry of entity.relatedTo) if (!existing.relatedTo.includes(entry)) existing.relatedTo.push(entry);
      for (const entry of entity.prerequisites) if (!existing.prerequisites.includes(entry)) existing.prerequisites.push(entry);
      for (const entry of entity.abilities) if (!existing.abilities.includes(entry)) existing.abilities.push(entry);
      if (!existing.definition && entity.definition) existing.definition = entity.definition;
      if (!existing.evidenceQuote && entity.evidenceQuote) existing.evidenceQuote = entity.evidenceQuote;
      if (!existing.domain && entity.domain) existing.domain = entity.domain;
      if (!existing.parentPath.length && entity.parentPath.length) existing.parentPath = entity.parentPath;
    }
  }

  return {
    extraction: {
      summary,
      entities: merged.slice(0, KNOWLEDGE_EXTRACTION_MAX_ENTITIES),
      extractionVersion: KNOWLEDGE_EXTRACTION_VERSION
    },
    model: config.model,
    provider: config.provider,
    analyzedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    chunks: chunks.length
  };
}
