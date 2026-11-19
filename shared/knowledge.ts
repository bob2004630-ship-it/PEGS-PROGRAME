/**
 * PEGS · Personal knowledge model (V0.6)
 *
 * V0.5 turned records into scored skills. That conflated very different things:
 * a protocol you read about, a chip you used, a book, and an ability you can
 * actually demonstrate all ended up in one scored tree.
 *
 * V0.6 adds a *separate* knowledge graph next to the existing skill tree:
 *
 *   KnowledgeEntity  — one thing the owner learned, used, read or practised
 *   KnowledgeRelation — related / prerequisite / appliedIn
 *   entity.parentId  — the taxonomy edge (a child has exactly one parent)
 *
 * The graph is deliberately AI-agnostic: the model proposes names, types and
 * relations; every write, merge, cycle check and dedupe rule below is
 * deterministic and shared by the browser, the server and the tests.
 */

import { looksLikePlatformName } from './skill-tree.js';

export const KNOWLEDGE_VERSION = 1;
export const KNOWLEDGE_EXTRACTION_VERSION = 1;

export const KNOWLEDGE_MAX_ENTITIES = 1500;
export const KNOWLEDGE_MAX_RELATIONS = 3000;
export const KNOWLEDGE_MAX_SOURCES = 200;
export const KNOWLEDGE_MAX_RELATED = 24;
export const KNOWLEDGE_MAX_ALIASES = 12;
export const KNOWLEDGE_MAX_ABILITIES = 16;
export const KNOWLEDGE_MAX_DEFINITION = 400;
export const KNOWLEDGE_MAX_DEPTH = 6;
export const KNOWLEDGE_MAX_NAME = 80;

/**
 * What a node stands for. Only `knowledge` and `concept` may own children: a
 * chip, a book, an outcome or an ability is context, never a category.
 */
export type KnowledgeEntityType =
  | 'knowledge'
  | 'concept'
  | 'ability'
  | 'tool'
  | 'platform'
  | 'resource'
  | 'practice'
  | 'outcome';

export const KNOWLEDGE_ENTITY_TYPES: readonly KnowledgeEntityType[] = [
  'knowledge',
  'concept',
  'ability',
  'tool',
  'platform',
  'resource',
  'practice',
  'outcome'
];

export type KnowledgeOrigin = 'ai' | 'manual' | 'placeholder';

export interface KnowledgeEntity {
  /** Stable, name-derived id. Survives reloads, reclassification and migration. */
  id: string;
  name: string;
  aliases: string[];
  type: KnowledgeEntityType;
  /** Broad study area, e.g. "嵌入式", "英语", "历史". Free text, never a fixed map. */
  domain: string;
  definition: string;
  /** Taxonomy edge only. Related links live in `relatedEntityIds`. */
  parentId: string | null;
  relatedEntityIds: string[];
  /** Growth record ids this entity was extracted from. The source of truth. */
  sourceRecordIds: string[];
  /** Skill tree node ids (abilities) this knowledge supports. Never a score by itself. */
  abilityNodeIds: string[];
  origin: KnowledgeOrigin;
  extractionVersion: number;
  createdAt: string;
  updatedAt: string;
}

export type KnowledgeRelationType = 'related' | 'prerequisite' | 'appliedIn' | 'sourcedFrom';
export type KnowledgeRelationTarget = 'entity' | 'ability' | 'record';

export interface KnowledgeRelation {
  id: string;
  fromId: string;
  toId: string;
  type: KnowledgeRelationType;
  toKind: KnowledgeRelationTarget;
  evidence: string;
  sourceRecordIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeState {
  version: number;
  entities: KnowledgeEntity[];
  relations: KnowledgeRelation[];
  updatedAt: string;
}

/** One model-proposed entity, validated before it reaches the graph. */
export interface ExtractedEntity {
  name: string;
  aliases: string[];
  type: KnowledgeEntityType;
  domain: string;
  definition: string;
  parentPath: string[];
  relatedTo: string[];
  prerequisites: string[];
  /** Ability names that this knowledge supports, matched against the skill tree. */
  abilities: string[];
  evidenceQuote?: string;
}

export interface KnowledgeExtraction {
  summary: string;
  entities: ExtractedEntity[];
  extractionVersion: number;
}

export interface ApplyKnowledgeResult {
  state: KnowledgeState;
  created: string[];
  updated: string[];
  linked: string[];
}

export function createEmptyKnowledge(at = new Date().toISOString()): KnowledgeState {
  return { version: KNOWLEDGE_VERSION, entities: [], relations: [], updatedAt: at };
}

export function normalizeKnowledgeName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function isKnowledgeEntityType(value: unknown): value is KnowledgeEntityType {
  return typeof value === 'string' && (KNOWLEDGE_ENTITY_TYPES as readonly string[]).includes(value);
}

/** Knowledge and concept are the same family; tool and platform describe a thing you use. */
function typeFamily(value: KnowledgeEntityType): string {
  if (value === 'knowledge' || value === 'concept') return 'idea';
  if (value === 'tool' || value === 'platform') return 'tool';
  return value;
}

export function typesAreCompatible(left: KnowledgeEntityType, right: KnowledgeEntityType): boolean {
  return typeFamily(left) === typeFamily(right);
}

/** Only these types may own children; a chip or a book is never a category. */
export function canOwnKnowledgeChildren(type: KnowledgeEntityType | undefined): boolean {
  return type === 'knowledge' || type === 'concept';
}

function hash32(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 24)
    .replace(/^-+|-+$/g, '');
}

export function knowledgeEntityId(name: string): string {
  const normalized = normalizeKnowledgeName(name);
  const slug = slugify(normalized);
  return `ke_${slug ? `${slug}_` : ''}${hash32(normalized)}`;
}

export function knowledgeRelationId(fromId: string, type: KnowledgeRelationType, toId: string): string {
  return `kr_${hash32(`${fromId}|${type}|${toId}`)}`;
}

function clampText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max).trim() : text;
}

function isoOr(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : fallback;
}

function uniqueStrings(values: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const text = clampText(value, maxLength);
    if (!text) continue;
    const key = normalizeKnowledgeName(text);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(text);
    if (output.length >= max) break;
  }
  return output;
}

function findEntity(entities: readonly KnowledgeEntity[], reference: string): KnowledgeEntity | undefined {
  const key = normalizeKnowledgeName(reference);
  if (!key) return undefined;
  return entities.find(
    entity =>
      normalizeKnowledgeName(entity.name) === key ||
      entity.aliases.some(alias => normalizeKnowledgeName(alias) === key)
  );
}

export function findKnowledgeEntity(state: KnowledgeState, reference: string): KnowledgeEntity | undefined {
  return findEntity(state.entities, reference);
}

export function knowledgeEntityById(state: KnowledgeState, id: string | null): KnowledgeEntity | undefined {
  if (!id) return undefined;
  return state.entities.find(entity => entity.id === id);
}

export function knowledgeChildren(state: KnowledgeState, parentId: string | null): KnowledgeEntity[] {
  return state.entities.filter(entity => entity.parentId === parentId);
}

export function knowledgePath(state: KnowledgeState, entity: KnowledgeEntity): KnowledgeEntity[] {
  const path: KnowledgeEntity[] = [];
  const guard = new Set<string>();
  let current: KnowledgeEntity | undefined = entity;
  while (current && !guard.has(current.id) && path.length < KNOWLEDGE_MAX_DEPTH + 2) {
    guard.add(current.id);
    path.unshift(current);
    current = knowledgeEntityById(state, current.parentId);
  }
  return path;
}

function isDescendant(state: KnowledgeState, candidateId: string, ancestorId: string): boolean {
  let current = knowledgeEntityById(state, candidateId);
  const guard = new Set<string>();
  while (current && !guard.has(current.id)) {
    if (current.id === ancestorId) return true;
    guard.add(current.id);
    current = knowledgeEntityById(state, current.parentId);
  }
  return false;
}

/**
 * Ordinary words that carry no independent knowledge value. Models like to emit
 * them ("学习", "方法", "工具"), and they make the graph look busy without
 * teaching anything. AI extraction refuses to create them; existing data stays.
 */
const GENERIC_KNOWLEDGE_NAMES = new Set<string>([
  '知识', '知识点', '学习', '学习方法', '内容', '方法', '概念', '基础', '基础知识', '原理',
  '技术', '能力', '技能', '经验', '问题', '系统', '工具', '平台', '项目', '课程', '笔记',
  '总结', '记录', '理论', '实践', '应用', '知识体系', '心得', '体会', '收获',
  'knowledge', 'learning', 'content', 'method', 'methods', 'concept', 'concepts',
  'basics', 'fundamentals', 'principles', 'technique', 'techniques', 'skill', 'skills',
  'ability', 'abilities', 'experience', 'problem', 'problems', 'system', 'systems',
  'tool', 'tools', 'platform', 'project', 'projects', 'course', 'notes', 'summary',
  'theory', 'practice', 'application', 'insight', 'takeaway'
]);

export function isGenericKnowledgeName(name: string): boolean {
  return GENERIC_KNOWLEDGE_NAMES.has(normalizeKnowledgeName(name));
}

/** Word and CJK bigram tokens; good enough to tell two definitions apart. */
function definitionTokens(value: string): Set<string> {
  const text = value.normalize('NFKC').toLowerCase();
  const tokens = new Set<string>(text.match(/[a-z0-9+#.]{2,}/g) ?? []);
  for (const run of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2));
  }
  return tokens;
}

/** Two non-empty definitions that share no word at all describe different things. */
function definitionsAgree(left: string, right: string): boolean {
  if (!left || !right) return true;
  const a = definitionTokens(left);
  const b = definitionTokens(right);
  if (a.size === 0 || b.size === 0) return true;
  for (const token of a) if (b.has(token)) return true;
  return false;
}

/**
 * Two entities with the same written name but different domains, incompatible
 * types or unrelated definitions are different things ("Python" the language vs
 * a pet named Python). They are stored separately instead of being merged.
 */
function sameMeaning(
  entity: KnowledgeEntity,
  candidate: {
    name: string;
    aliases: string[];
    type: KnowledgeEntityType;
    domain: string;
    definition?: string;
  }
): boolean {
  const candidateNames = [candidate.name, ...candidate.aliases].map(normalizeKnowledgeName).filter(Boolean);
  const existingNames = [entity.name, ...entity.aliases].map(normalizeKnowledgeName).filter(Boolean);
  if (!candidateNames.some(name => existingNames.includes(name))) return false;
  if (!typesAreCompatible(entity.type, candidate.type)) return false;
  const left = normalizeKnowledgeName(entity.domain);
  const right = normalizeKnowledgeName(candidate.domain);
  if (left && right && left !== right) return false;
  return definitionsAgree(entity.definition, candidate.definition ?? '');
}

interface SanitizeResult {
  state: KnowledgeState;
  dropped: number;
}

/** Validates a persisted/imported graph. Never throws; unusable items are dropped. */
export function sanitizeKnowledgeState(value: unknown, at = new Date().toISOString()): SanitizeResult {
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
  const rawEntities = Array.isArray(raw.entities) ? raw.entities : [];
  const entities: KnowledgeEntity[] = [];
  const ids = new Set<string>();
  let dropped = 0;

  for (const item of rawEntities) {
    if (!item || typeof item !== 'object') {
      dropped += 1;
      continue;
    }
    const record = item as Record<string, unknown>;
    const name = clampText(record.name, KNOWLEDGE_MAX_NAME);
    if (!name) {
      dropped += 1;
      continue;
    }
    const type = isKnowledgeEntityType(record.type) ? record.type : 'knowledge';
    const id = clampText(record.id, 120) || knowledgeEntityId(name);
    if (ids.has(id)) {
      dropped += 1;
      continue;
    }
    ids.add(id);
    const createdAt = isoOr(record.createdAt, at);
    entities.push({
      id,
      name,
      aliases: uniqueStrings(record.aliases, KNOWLEDGE_MAX_ALIASES, KNOWLEDGE_MAX_NAME).filter(
        alias => normalizeKnowledgeName(alias) !== normalizeKnowledgeName(name)
      ),
      type,
      domain: clampText(record.domain, 40),
      definition: clampText(record.definition, KNOWLEDGE_MAX_DEFINITION),
      parentId: typeof record.parentId === 'string' && record.parentId ? record.parentId : null,
      relatedEntityIds: uniqueStrings(record.relatedEntityIds, KNOWLEDGE_MAX_RELATED, 120),
      sourceRecordIds: uniqueStrings(record.sourceRecordIds, KNOWLEDGE_MAX_SOURCES, 128),
      abilityNodeIds: uniqueStrings(record.abilityNodeIds, KNOWLEDGE_MAX_ABILITIES, 120),
      origin: record.origin === 'manual' || record.origin === 'placeholder' ? record.origin : 'ai',
      extractionVersion: Number.isFinite(Number(record.extractionVersion))
        ? Math.max(0, Math.round(Number(record.extractionVersion)))
        : KNOWLEDGE_EXTRACTION_VERSION,
      createdAt,
      updatedAt: isoOr(record.updatedAt, createdAt)
    });
    if (entities.length >= KNOWLEDGE_MAX_ENTITIES) break;
  }

  // Repair edges: unknown parents, self-parenting and cycles all become roots.
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  for (const entity of entities) {
    if (!entity.parentId) continue;
    if (entity.parentId === entity.id || !byId.has(entity.parentId)) {
      entity.parentId = null;
      dropped += 1;
      continue;
    }
    const seen = new Set<string>([entity.id]);
    let current = byId.get(entity.parentId);
    while (current) {
      if (seen.has(current.id)) {
        entity.parentId = null;
        dropped += 1;
        break;
      }
      seen.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
  }

  for (const entity of entities) {
    entity.relatedEntityIds = entity.relatedEntityIds.filter(
      id => id !== entity.id && byId.has(id) && entity.parentId !== id
    );
  }

  const relations: KnowledgeRelation[] = [];
  const relationIds = new Set<string>();
  const rawRelations = Array.isArray(raw.relations) ? raw.relations : [];
  for (const item of rawRelations) {
    if (!item || typeof item !== 'object') {
      dropped += 1;
      continue;
    }
    const record = item as Record<string, unknown>;
    const fromId = clampText(record.fromId, 120);
    const toId = clampText(record.toId, 128);
    const type = record.type === 'related' || record.type === 'prerequisite' || record.type === 'appliedIn' || record.type === 'sourcedFrom'
      ? record.type
      : null;
    if (!fromId || !toId || !type || !byId.has(fromId)) {
      dropped += 1;
      continue;
    }
    const toKind: KnowledgeRelationTarget =
      record.toKind === 'ability' || record.toKind === 'record' ? (record.toKind as KnowledgeRelationTarget) : 'entity';
    if (toKind === 'entity' && !byId.has(toId)) {
      dropped += 1;
      continue;
    }
    const id = knowledgeRelationId(fromId, type, toId);
    if (relationIds.has(id)) continue;
    relationIds.add(id);
    const createdAt = isoOr(record.createdAt, at);
    relations.push({
      id,
      fromId,
      toId,
      type,
      toKind,
      evidence: clampText(record.evidence, 240),
      sourceRecordIds: uniqueStrings(record.sourceRecordIds, KNOWLEDGE_MAX_SOURCES, 128),
      createdAt,
      updatedAt: isoOr(record.updatedAt, createdAt)
    });
    if (relations.length >= KNOWLEDGE_MAX_RELATIONS) break;
  }

  return {
    state: {
      version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : KNOWLEDGE_VERSION,
      entities,
      relations,
      updatedAt: isoOr(raw.updatedAt, at)
    },
    dropped
  };
}

function clone(state: KnowledgeState): KnowledgeState {
  return {
    version: state.version,
    updatedAt: state.updatedAt,
    entities: state.entities.map(entity => ({
      ...entity,
      aliases: [...entity.aliases],
      relatedEntityIds: [...entity.relatedEntityIds],
      sourceRecordIds: [...entity.sourceRecordIds],
      abilityNodeIds: [...entity.abilityNodeIds]
    })),
    relations: state.relations.map(relation => ({ ...relation, sourceRecordIds: [...relation.sourceRecordIds] }))
  };
}

function link(state: KnowledgeState, input: {
  fromId: string;
  toId: string;
  type: KnowledgeRelationType;
  toKind: KnowledgeRelationTarget;
  evidence?: string;
  sourceRecordId?: string;
  at: string;
}): boolean {
  const id = knowledgeRelationId(input.fromId, input.type, input.toId);
  const existing = state.relations.find(relation => relation.id === id);
  if (existing) {
    if (input.sourceRecordId && !existing.sourceRecordIds.includes(input.sourceRecordId)) {
      existing.sourceRecordIds.push(input.sourceRecordId);
      existing.updatedAt = input.at;
    }
    if (!existing.evidence && input.evidence) existing.evidence = input.evidence;
    return false;
  }
  state.relations.push({
    id,
    fromId: input.fromId,
    toId: input.toId,
    type: input.type,
    toKind: input.toKind,
    evidence: input.evidence ? clampText(input.evidence, 240) : '',
    sourceRecordIds: input.sourceRecordId ? [input.sourceRecordId] : [],
    createdAt: input.at,
    updatedAt: input.at
  });
  return true;
}

/**
 * Ensures the taxonomy chain exists. Created ancestors are structural
 * (`placeholder`), carry the child's domain and are idempotent: an existing
 * entity is reused, never duplicated.
 */
function ensureParentChain(
  state: KnowledgeState,
  path: readonly string[],
  domain: string,
  sourceRecordId: string,
  at: string
): string | null {
  let parentId: string | null = null;
  for (const rawName of path.slice(0, KNOWLEDGE_MAX_DEPTH - 1)) {
    const name = clampText(rawName, KNOWLEDGE_MAX_NAME);
    if (!name) continue;
    // A part number (STM32, CH571F) is context, never a category — even when the
    // model puts it first in the taxonomy chain by mistake.
    if (looksLikePlatformName(name)) continue;
    const existing = findEntity(state.entities, name);
    if (!existing && isGenericKnowledgeName(name)) continue;
    if (existing) {
      if (!canOwnKnowledgeChildren(existing.type)) continue;
      parentId = existing.id;
      continue;
    }
    const id = knowledgeEntityId(name);
    const clash = state.entities.find(entity => entity.id === id);
    if (clash) {
      if (canOwnKnowledgeChildren(clash.type)) parentId = clash.id;
      continue;
    }
    const entity: KnowledgeEntity = {
      id,
      name,
      aliases: [],
      type: 'knowledge',
      domain,
      definition: '',
      parentId,
      relatedEntityIds: [],
      sourceRecordIds: sourceRecordId ? [sourceRecordId] : [],
      abilityNodeIds: [],
      origin: 'placeholder',
      extractionVersion: KNOWLEDGE_EXTRACTION_VERSION,
      createdAt: at,
      updatedAt: at
    };
    state.entities.push(entity);
    parentId = entity.id;
  }
  return parentId;
}

/**
 * Applies one model extraction. Names that already exist are merged (aliases,
 * sources, related links) and never duplicated; repeated study adds a source but
 * does not change any ability score — abilities live in the skill tree.
 */
export function applyKnowledgeExtraction(
  state: KnowledgeState,
  extraction: KnowledgeExtraction,
  options: {
    sourceRecordId?: string;
    at?: string;
    /** normalized ability name → skill node id, from the current ability tree. */
    abilityIndex?: Map<string, string>;
  } = {}
): ApplyKnowledgeResult {
  const at = options.at ?? new Date().toISOString();
  const sourceRecordId = options.sourceRecordId ?? '';
  const next = clone(state);
  const created: string[] = [];
  const updated: string[] = [];
  const linked: string[] = [];
  // Links are applied after every entity exists, so an entity may reference a
  // sibling that the model returned later in the same answer.
  const pending: Array<{ entityId: string; candidate: ExtractedEntity }> = [];

  for (const candidate of extraction.entities) {
    const name = clampText(candidate.name, KNOWLEDGE_MAX_NAME);
    if (!name) continue;
    let type = isKnowledgeEntityType(candidate.type) ? candidate.type : 'knowledge';
    // A chip, device, app or work is context, never an ability just because it
    // was used while learning. Abilities are demonstrated, not possessed.
    if (type === 'ability' && looksLikePlatformName(name)) type = 'platform';
    const domain = clampText(candidate.domain, 40);
    const aliases = uniqueStrings(candidate.aliases, KNOWLEDGE_MAX_ALIASES, KNOWLEDGE_MAX_NAME).filter(
      alias => normalizeKnowledgeName(alias) !== normalizeKnowledgeName(name)
    );
    const existing = next.entities.find(
      entity => sameMeaning(entity, { name, aliases, type, domain, definition: candidate.definition })
    );
    // Ordinary words ("学习", "方法") have no independent knowledge value.
    // Never create one; an entity that already exists is left untouched.
    if (!existing && isGenericKnowledgeName(name)) continue;

    if (!existing) {
      const id = knowledgeEntityId(name);
      let finalId = id;
      let suffix = 1;
      while (next.entities.some(entity => entity.id === finalId)) finalId = `${id}_${suffix++}`;
      const parentId = ensureParentChain(next, candidate.parentPath, domain, sourceRecordId, at);
      const entity: KnowledgeEntity = {
        id: finalId,
        name,
        aliases,
        type,
        domain,
        definition: clampText(candidate.definition, KNOWLEDGE_MAX_DEFINITION),
        parentId,
        relatedEntityIds: [],
        sourceRecordIds: sourceRecordId ? [sourceRecordId] : [],
        abilityNodeIds: [],
        origin: 'ai',
        extractionVersion: KNOWLEDGE_EXTRACTION_VERSION,
        createdAt: at,
        updatedAt: at
      };
      next.entities.push(entity);
      created.push(entity.id);
      pending.push({ entityId: entity.id, candidate });
      continue;
    }

    const before = JSON.stringify([existing.aliases, existing.sourceRecordIds, existing.relatedEntityIds, existing.parentId]);
    for (const alias of aliases) {
      if (alias === existing.name) continue;
      if (!existing.aliases.some(item => normalizeKnowledgeName(item) === normalizeKnowledgeName(alias))) {
        existing.aliases.push(alias);
      }
      if (existing.aliases.length >= KNOWLEDGE_MAX_ALIASES) break;
    }
    if (!existing.domain && domain) existing.domain = domain;
    if (!existing.definition && candidate.definition) existing.definition = clampText(candidate.definition, KNOWLEDGE_MAX_DEFINITION);
    if (sourceRecordId && !existing.sourceRecordIds.includes(sourceRecordId)) {
      existing.sourceRecordIds.push(sourceRecordId);
      if (existing.sourceRecordIds.length > KNOWLEDGE_MAX_SOURCES) existing.sourceRecordIds.shift();
    }
    if (!existing.parentId && candidate.parentPath.length > 0) {
      const parentId = ensureParentChain(next, candidate.parentPath, existing.domain, sourceRecordId, at);
      if (parentId && parentId !== existing.id && !isDescendant(next, parentId, existing.id)) existing.parentId = parentId;
    }
    pending.push({ entityId: existing.id, candidate });
    if (before === JSON.stringify([existing.aliases, existing.sourceRecordIds, existing.relatedEntityIds, existing.parentId])) {
      linked.push(existing.id);
    } else {
      existing.updatedAt = at;
      updated.push(existing.id);
    }
  }

  for (const item of pending) {
    const entity = next.entities.find(entry => entry.id === item.entityId);
    if (!entity) continue;
    applyLinks(next, entity, item.candidate, sourceRecordId, at, options.abilityIndex, linked);
  }

  next.updatedAt = at;
  return { state: next, created, updated, linked };
}

function applyLinks(
  state: KnowledgeState,
  entity: KnowledgeEntity,
  candidate: ExtractedEntity,
  sourceRecordId: string,
  at: string,
  abilityIndex: Map<string, string> | undefined,
  linked: string[]
): void {
  const evidence = clampText(candidate.evidenceQuote, 240);
  // A connection needs a stated basis. Without a quote the model is guessing,
  // and guessed links are what made the graph noisy.
  const related = evidence ? [...new Set(candidate.relatedTo ?? [])].slice(0, 4) : [];
  for (const reference of related) {
    const target = findEntity(state.entities, reference);
    if (!target || target.id === entity.id) continue;
    if (!entity.relatedEntityIds.includes(target.id)) {
      entity.relatedEntityIds.push(target.id);
      if (entity.relatedEntityIds.length > KNOWLEDGE_MAX_RELATED) entity.relatedEntityIds.shift();
    }
    if (!target.relatedEntityIds.includes(entity.id)) {
      target.relatedEntityIds.push(entity.id);
      if (target.relatedEntityIds.length > KNOWLEDGE_MAX_RELATED) target.relatedEntityIds.shift();
    }
    link(state, { fromId: entity.id, toId: target.id, type: 'related', toKind: 'entity', evidence: candidate.evidenceQuote, sourceRecordId, at });
    linked.push(entity.id);
  }

  const prerequisites = evidence ? [...new Set(candidate.prerequisites ?? [])].slice(0, 2) : [];
  for (const reference of prerequisites) {
    const target = findEntity(state.entities, reference);
    if (!target || target.id === entity.id) continue;
    // A tool, platform, resource or outcome is never a learning prerequisite.
    if (!canOwnKnowledgeChildren(target.type) && target.type !== 'practice') continue;
    link(state, { fromId: target.id, toId: entity.id, type: 'prerequisite', toKind: 'entity', evidence, sourceRecordId, at });
    linked.push(entity.id);
  }

  if (abilityIndex && candidate.abilities.length > 0) {
    for (const reference of candidate.abilities) {
      const nodeId = abilityIndex.get(normalizeKnowledgeName(reference));
      if (!nodeId) continue;
      if (!entity.abilityNodeIds.includes(nodeId)) {
        entity.abilityNodeIds.push(nodeId);
        if (entity.abilityNodeIds.length > KNOWLEDGE_MAX_ABILITIES) entity.abilityNodeIds.shift();
      }
      link(state, { fromId: entity.id, toId: nodeId, type: 'appliedIn', toKind: 'ability', evidence: candidate.evidenceQuote, sourceRecordId, at });
      linked.push(entity.id);
    }
  }

  if (candidate.evidenceQuote && sourceRecordId) {
    link(state, {
      fromId: entity.id,
      toId: sourceRecordId,
      type: 'sourcedFrom',
      toKind: 'record',
      evidence: candidate.evidenceQuote,
      sourceRecordId,
      at
    });
  }
}

/** Manual reclassification: cycles and non-category parents are refused. */
export function setKnowledgeParent(
  state: KnowledgeState,
  entityId: string,
  parentId: string | null,
  at = new Date().toISOString()
): KnowledgeState {
  const next = clone(state);
  const entity = next.entities.find(item => item.id === entityId);
  if (!entity) return state;
  if (parentId !== null) {
    const parent = next.entities.find(item => item.id === parentId);
    if (!parent || parent.id === entity.id) return state;
    if (!canOwnKnowledgeChildren(parent.type)) return state;
    if (isDescendant(next, parent.id, entity.id)) return state;
  }
  if (entity.parentId === parentId) return state;
  entity.parentId = parentId;
  entity.origin = 'manual';
  entity.updatedAt = at;
  next.updatedAt = at;
  return next;
}

export function setKnowledgeType(
  state: KnowledgeState,
  entityId: string,
  type: KnowledgeEntityType,
  at = new Date().toISOString()
): KnowledgeState {
  const next = clone(state);
  const entity = next.entities.find(item => item.id === entityId);
  if (!entity || entity.type === type) return state;
  entity.type = type;
  entity.origin = 'manual';
  entity.updatedAt = at;
  // A reclassified non-category keeps its children but its own parent edge may now
  // be invalid only if it was a category; nothing to repair here.
  next.updatedAt = at;
  return next;
}

/** Deleting a node never deletes knowledge: children move up one level. */
export function deleteKnowledgeEntity(
  state: KnowledgeState,
  entityId: string,
  at = new Date().toISOString()
): KnowledgeState {
  const next = clone(state);
  const entity = next.entities.find(item => item.id === entityId);
  if (!entity) return state;
  for (const child of next.entities) {
    if (child.parentId === entityId) child.parentId = entity.parentId;
  }
  next.entities = next.entities.filter(item => item.id !== entityId);
  next.relations = next.relations.filter(relation => relation.fromId !== entityId && !(relation.toKind === 'entity' && relation.toId === entityId));
  for (const item of next.entities) {
    item.relatedEntityIds = item.relatedEntityIds.filter(id => id !== entityId);
  }
  next.updatedAt = at;
  return next;
}

/**
 * A deleted growth record must not linger as evidence. Entities and relations keep
 * their other sources; an entity with no source left is kept (the owner still
 * learned it) but marked as manual so it is never treated as fresh evidence.
 */
export function pruneKnowledgeRecord(
  state: KnowledgeState,
  recordId: string,
  at = new Date().toISOString()
): KnowledgeState {
  if (!recordId) return state;
  let changed = false;
  const next = clone(state);
  for (const entity of next.entities) {
    const before = entity.sourceRecordIds.length;
    entity.sourceRecordIds = entity.sourceRecordIds.filter(id => id !== recordId);
    if (entity.sourceRecordIds.length !== before) {
      changed = true;
      entity.updatedAt = at;
      if (entity.sourceRecordIds.length === 0) entity.origin = 'manual';
    }
  }
  next.relations = next.relations.filter(relation => {
    if (!relation.sourceRecordIds.includes(recordId) && !(relation.toKind === 'record' && relation.toId === recordId)) return true;
    changed = true;
    relation.sourceRecordIds = relation.sourceRecordIds.filter(id => id !== recordId);
    return relation.toKind !== 'record';
  });
  if (!changed) return state;
  next.updatedAt = at;
  return next;
}

export interface KnowledgeStats {
  total: number;
  knowledge: number;
  concepts: number;
  abilities: number;
  tools: number;
  resources: number;
  practices: number;
  outcomes: number;
  domains: number;
  relations: number;
  sources: number;
  lastUpdatedAt: string | null;
}

export function knowledgeStats(state: KnowledgeState): KnowledgeStats {
  const count = (type: KnowledgeEntityType): number => state.entities.filter(entity => entity.type === type).length;
  const sources = new Set<string>();
  for (const entity of state.entities) for (const id of entity.sourceRecordIds) sources.add(id);
  return {
    total: state.entities.length,
    knowledge: count('knowledge'),
    concepts: count('concept'),
    abilities: count('ability'),
    tools: count('tool') + count('platform'),
    resources: count('resource'),
    practices: count('practice'),
    outcomes: count('outcome'),
    domains: new Set(state.entities.map(entity => entity.domain).filter(Boolean)).size,
    relations: state.relations.length,
    sources: sources.size,
    lastUpdatedAt: state.entities.length ? state.updatedAt : null
  };
}

export function searchKnowledge(state: KnowledgeState, query: string): KnowledgeEntity[] {
  const key = normalizeKnowledgeName(query);
  if (!key) return [];
  return state.entities.filter(entity => {
    if (normalizeKnowledgeName(entity.name).includes(key)) return true;
    if (entity.aliases.some(alias => normalizeKnowledgeName(alias).includes(key))) return true;
    if (normalizeKnowledgeName(entity.definition).includes(key)) return true;
    return normalizeKnowledgeName(entity.domain).includes(key);
  });
}
