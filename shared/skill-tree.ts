/**
 * PEGS · Skill tree domain logic (V0.3)
 *
 * Pure, DOM-free functions so the same rules run in the browser and in node tests.
 * A tree never stores demo data: every node is created from a submitted report.
 */

import {
  DEFAULT_SKILL_SCORE,
  SKILL_RUBRIC_VERSION,
  snapToRubric,
  type SkillScore
} from './skill-rubric.js';
import type { KnowledgeEntityType, KnowledgeState } from './knowledge.js';

export const SKILL_TREE_VERSION = 2;
export const SKILL_TREE_MAX_EVENTS = 300;
export const SKILL_TREE_MAX_DEPTH = 6;

export type SkillOrigin = 'ai' | 'manual' | 'placeholder';
export type SkillEventKind = 'created' | 'raised' | 'corrected' | 'manual' | 'merge' | 'delete' | 'reclassified';

/**
 * What a node stands for. Only `domain` and `skill` may own children: a chip, a
 * tool, a book, a concept or a named project is context, not a category.
 * V0.6 adds the knowledge kinds so the ability tree can hold context without
 * turning it into a scored ability.
 */
export type SkillNodeKind =
  | 'domain'
  | 'skill'
  | 'knowledge'
  | 'concept'
  | 'tool'
  | 'platform'
  | 'resource'
  | 'practice'
  | 'outcome'
  | 'project';

export interface SkillTreeNode {
  /** Stable, name-derived id; survives reloads and future database moves. */
  id: string;
  name: string;
  aliases: string[];
  domain: string;
  parentId: string | null;
  /** null for structural ancestors that no report has scored yet. */
  score: SkillScore | null;
  placeholder: boolean;
  rubricVersion: number;
  /** Report ids that produced or reinforced this node. */
  sources: string[];
  origin: SkillOrigin;
  kind?: SkillNodeKind;
  /** Names of related skills/platforms from other branches; never a hierarchy. */
  related?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface SkillScoreEvent {
  id: string;
  nodeId: string;
  nodeName: string;
  at: string;
  from: SkillScore | null;
  to: SkillScore | null;
  kind: SkillEventKind;
  reason: string;
  sourceId?: string;
}

export interface SkillTree {
  version: number;
  rubricVersion: number;
  nodes: SkillTreeNode[];
  events: SkillScoreEvent[];
  updatedAt: string;
}

export interface ExtractedSkill {
  name: string;
  aliases: string[];
  domain: string;
  parentPath: string[];
  score: SkillScore;
  reason: string;
  evidenceQuote?: string;
  /** True only when the text explicitly corrects an earlier claim. */
  correctsPrevious?: boolean;
  /** Taxonomy role of the entity; platforms and projects may never own children. */
  kind?: SkillNodeKind;
  /** Cross-domain context (same project, same platform) that is not a parent link. */
  relatedTo?: string[];
}

export interface SkillExtraction {
  summary: string;
  skills: ExtractedSkill[];
  rubricVersion: number;
}

export interface ApplyExtractionResult {
  tree: SkillTree;
  created: string[];
  updated: string[];
  linked: string[];
}

export function createEmptyTree(at = new Date().toISOString()): SkillTree {
  return { version: SKILL_TREE_VERSION, rubricVersion: SKILL_RUBRIC_VERSION, nodes: [], events: [], updatedAt: at };
}

export function normalizeSkillName(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Chip / board / module part numbers (CH571F, ESP32, STM32F407, nRF52840).
 * They are platforms you work *with*, never a parent category.
 */
const PLATFORM_PART_NUMBER = /^(ch|esp|stm|nrf|gd|apm|at|pic|msp|rp|ra|lpc|samd|cc|bl|bk|rtl|qcc|axp)\d{2,}[a-z0-9-]*$/i;
const PLATFORM_WORD = /^(mcu|soc|cpu|fpga|dsp|芯片|单片机|开发板|模组)$/i;

export function looksLikePlatformName(name: string): boolean {
  const compact = name.replace(/[\s_-]+/g, '');
  return PLATFORM_PART_NUMBER.test(compact) || PLATFORM_WORD.test(compact);
}

/** Platforms, tools, resources and projects are leaves: they never own children. */
export function canOwnChildren(kind: SkillNodeKind | undefined): boolean {
  return kind === 'domain' || kind === 'skill';
}

function inferKind(node: SkillTreeNode): SkillNodeKind {
  if (node.kind) return node.kind;
  if (node.score === null) return 'domain';
  if (looksLikePlatformName(node.name)) return 'platform';
  return 'skill';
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

export function skillNodeId(name: string): string {
  const normalized = normalizeSkillName(name);
  const slug = slugify(normalized);
  return `sk_${slug ? `${slug}_` : ''}${hash32(normalized)}`;
}

function uniquePush(target: string[], values: Array<string | undefined>): void {
  const seen = new Set(target.map(item => normalizeSkillName(item)));
  for (const value of values) {
    if (!value) continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = normalizeSkillName(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    target.push(trimmed);
  }
}

export function findNode(nodes: SkillTreeNode[], reference: string): SkillTreeNode | undefined {
  const key = normalizeSkillName(reference);
  if (!key) return undefined;
  return nodes.find(node => normalizeSkillName(node.name) === key || node.aliases.some(alias => normalizeSkillName(alias) === key));
}

export function nodeById(tree: SkillTree, id: string | null): SkillTreeNode | undefined {
  if (!id) return undefined;
  return tree.nodes.find(node => node.id === id);
}

export function nodePath(tree: SkillTree, node: SkillTreeNode): SkillTreeNode[] {
  const path: SkillTreeNode[] = [];
  const guard = new Set<string>();
  let current: SkillTreeNode | undefined = node;
  while (current && !guard.has(current.id) && path.length < SKILL_TREE_MAX_DEPTH + 2) {
    guard.add(current.id);
    path.unshift(current);
    current = nodeById(tree, current.parentId);
  }
  return path;
}

export function nodeChildren(tree: SkillTree, parentId: string | null): SkillTreeNode[] {
  return tree.nodes.filter(node => node.parentId === parentId);
}

export function nodeDepth(tree: SkillTree, node: SkillTreeNode): number {
  return Math.max(0, nodePath(tree, node).length - 1);
}

function event(target: SkillTree, input: Omit<SkillScoreEvent, 'id'>): void {
  target.events.push({ ...input, id: `ev_${input.at.replace(/\D/g, '')}_${target.events.length + 1}` });
  if (target.events.length > SKILL_TREE_MAX_EVENTS) target.events.splice(0, target.events.length - SKILL_TREE_MAX_EVENTS);
}

function clone(tree: SkillTree): SkillTree {
  return {
    version: tree.version,
    rubricVersion: tree.rubricVersion,
    updatedAt: tree.updatedAt,
    nodes: tree.nodes.map(node => ({
      ...node,
      aliases: [...node.aliases],
      sources: [...node.sources],
      related: node.related ? [...node.related] : []
    })),
    events: tree.events.map(item => ({ ...item }))
  };
}

function createNode(
  name: string,
  at: string,
  values: {
    domain?: string;
    parentId?: string | null;
    score?: SkillScore | null;
    aliases?: string[];
    sources?: string[];
    origin?: SkillOrigin;
    kind?: SkillNodeKind;
    related?: string[];
  }
): SkillTreeNode {
  const score = values.score ?? null;
  return {
    id: skillNodeId(name),
    name: name.trim(),
    aliases: values.aliases ? [...values.aliases] : [],
    domain: values.domain ?? '',
    parentId: values.parentId ?? null,
    score,
    placeholder: score === null,
    rubricVersion: SKILL_RUBRIC_VERSION,
    sources: values.sources ? [...values.sources] : [],
    origin: values.origin ?? (score === null ? 'placeholder' : 'ai'),
    kind: values.kind ?? (score === null ? 'domain' : 'skill'),
    related: values.related ? [...values.related] : [],
    createdAt: at,
    updatedAt: at
  };
}

/**
 * Resolves a parent path, creating dim structural nodes for ancestors nobody has scored yet.
 * A platform or project node is skipped instead of becoming a parent.
 */
function ensureParentPath(nodes: SkillTreeNode[], path: string[], sourceId: string, at: string): string | null {
  let parentId: string | null = null;
  for (const rawName of path.slice(0, SKILL_TREE_MAX_DEPTH - 1)) {
    const name = rawName.trim();
    if (!name) continue;
    const existing = findNode(nodes, name);
    if (existing) {
      if (!canOwnChildren(existing.kind ?? 'skill')) continue;
      parentId = existing.id;
      continue;
    }
    const node = createNode(name, at, { parentId, sources: [sourceId], origin: 'placeholder', kind: 'domain' });
    const clash = nodes.find(item => item.id === node.id);
    if (clash) {
      if (canOwnChildren(clash.kind ?? 'skill')) parentId = clash.id;
      continue;
    }
    nodes.push(node);
    parentId = node.id;
  }
  return parentId;
}

/**
 * Applies one extraction. Existing skills keep their score unless the new evidence is
 * stronger (or explicitly corrects an earlier claim); repeated mentions never inflate.
 */
export function applyExtraction(
  tree: SkillTree,
  extraction: SkillExtraction,
  options: { sourceId: string; at?: string }
): ApplyExtractionResult {
  const at = options.at ?? new Date().toISOString();
  const next = clone(tree);
  const created: string[] = [];
  const updated: string[] = [];
  const linked: string[] = [];

  for (const skill of extraction.skills) {
    const name = skill.name.trim();
    if (!name) continue;
    const score = snapToRubric(skill.score ?? DEFAULT_SKILL_SCORE);
    const aliases = (skill.aliases ?? []).map(alias => alias.trim()).filter(Boolean);
    const existing = findNode(next.nodes, name) ?? aliases.map(alias => findNode(next.nodes, alias)).find(Boolean);

    if (!existing) {
      const parentId = ensureParentPath(next.nodes, skill.parentPath ?? [], options.sourceId, at);
      const node = createNode(name, at, {
        domain: skill.domain,
        parentId,
        score,
        aliases,
        sources: [options.sourceId],
        origin: 'ai',
        kind: skill.kind ?? 'skill',
        related: (skill.relatedTo ?? []).filter(item => normalizeSkillName(item) !== normalizeSkillName(name))
      });
      const clash = next.nodes.find(item => item.id === node.id);
      if (clash) {
        // Same derived id with a different display name: keep both, disambiguate.
        node.id = `${node.id}_${next.nodes.length + 1}`;
      }
      next.nodes.push(node);
      created.push(node.id);
      event(next, {
        nodeId: node.id,
        nodeName: node.name,
        at,
        from: null,
        to: score,
        kind: 'created',
        reason: skill.reason || 'Extracted from a submitted report.',
        sourceId: options.sourceId
      });
      continue;
    }

    const wasPlaceholder = existing.placeholder || existing.score === null;
    if (!existing.sources.includes(options.sourceId)) existing.sources.push(options.sourceId);
    // A merged node must never list its own name as an alias.
    uniquePush(existing.aliases, [
      ...(normalizeSkillName(name) === normalizeSkillName(existing.name) ? [] : [name]),
      ...aliases.filter(alias => normalizeSkillName(alias) !== normalizeSkillName(existing.name))
    ]);
    if (!existing.domain && skill.domain) existing.domain = skill.domain;
    if (!existing.kind && skill.kind) existing.kind = skill.kind;
    const related = (skill.relatedTo ?? []).filter(item => normalizeSkillName(item) !== normalizeSkillName(existing.name));
    if (related.length > 0) {
      existing.related = existing.related ?? [];
      uniquePush(existing.related, related);
    }
    if (!existing.parentId && (skill.parentPath ?? []).length > 0) {
      existing.parentId = ensureParentPath(next.nodes, skill.parentPath ?? [], options.sourceId, at);
    } else if ((existing.kind ?? 'skill') !== 'domain' && (skill.parentPath ?? []).length >= 2) {
      // A node parked directly under its domain may move one level deeper when a later
      // report names a more specific topic. It never moves sideways or up.
      const path = (skill.parentPath ?? []).filter(Boolean);
      const parentName = path[path.length - 1] ?? '';
      const current = nodeById(next, existing.parentId);
      if (current && (current.kind ?? 'skill') === 'domain' && normalizeSkillName(current.name) !== normalizeSkillName(parentName)) {
        const parentId = ensureParentPath(next.nodes, path, options.sourceId, at);
        if (parentId && parentId !== existing.parentId) {
          const fromName = current.name;
          existing.parentId = parentId;
          existing.updatedAt = at;
          event(next, {
            nodeId: existing.id,
            nodeName: existing.name,
            at,
            from: existing.score,
            to: existing.score,
            kind: 'reclassified',
            reason: `Moved from "${fromName}" into "${parentName}" (a more specific topic).`,
            sourceId: options.sourceId
          });
        }
      }
    }

    if (wasPlaceholder) {
      existing.score = score;
      existing.placeholder = false;
      existing.origin = 'ai';
      existing.rubricVersion = SKILL_RUBRIC_VERSION;
      // A structural ancestor that now has its own evidence becomes a real node.
      existing.kind = skill.kind ?? 'skill';
      existing.updatedAt = at;
      updated.push(existing.id);
      event(next, {
        nodeId: existing.id,
        nodeName: existing.name,
        at,
        from: null,
        to: score,
        kind: 'created',
        reason: skill.reason || 'First scored evidence.',
        sourceId: options.sourceId
      });
      continue;
    }

    const previous = existing.score as SkillScore;
    const corrected = Boolean(skill.correctsPrevious) && score < previous;
    if (score > previous || corrected) {
      existing.score = score;
      existing.rubricVersion = SKILL_RUBRIC_VERSION;
      existing.updatedAt = at;
      updated.push(existing.id);
      event(next, {
        nodeId: existing.id,
        nodeName: existing.name,
        at,
        from: previous,
        to: score,
        kind: corrected ? 'corrected' : 'raised',
        reason: skill.reason || 'New report evidence.',
        sourceId: options.sourceId
      });
    } else {
      existing.updatedAt = at;
      linked.push(existing.id);
    }
  }

  next.updatedAt = at;
  return { tree: next, created, updated, linked };
}

export function setManualScore(tree: SkillTree, nodeId: string, value: number, at = new Date().toISOString(), note = ''): SkillTree {
  const next = clone(tree);
  const node = next.nodes.find(item => item.id === nodeId);
  if (!node) return tree;
  const score = snapToRubric(value);
  if (node.score === score) return tree;
  const previous = node.score;
  node.score = score;
  node.placeholder = false;
  node.origin = 'manual';
  node.updatedAt = at;
  event(next, {
    nodeId: node.id,
    nodeName: node.name,
    at,
    from: previous,
    to: score,
    kind: 'manual',
    reason: note || 'Adjusted manually by the owner.'
  });
  next.updatedAt = at;
  return next;
}

export function mergeNodes(tree: SkillTree, duplicateId: string, targetId: string, at = new Date().toISOString()): SkillTree {
  if (duplicateId === targetId) return tree;
  const next = clone(tree);
  const duplicate = next.nodes.find(item => item.id === duplicateId);
  const target = next.nodes.find(item => item.id === targetId);
  if (!duplicate || !target) return tree;

  uniquePush(target.aliases, [duplicate.name, ...duplicate.aliases]);
  uniquePush(target.sources, duplicate.sources);
  if (!target.domain && duplicate.domain) target.domain = duplicate.domain;
  const previousScore = target.score;
  const mergedScore = previousScore === null ? duplicate.score : duplicate.score === null ? previousScore : (Math.max(previousScore, duplicate.score) as SkillScore);
  target.score = mergedScore;
  target.placeholder = mergedScore === null;
  if (mergedScore !== null) target.origin = target.origin === 'manual' ? 'manual' : 'ai';
  for (const node of next.nodes) {
    if (node.parentId === duplicateId) node.parentId = targetId;
  }
  next.nodes = next.nodes.filter(item => item.id !== duplicateId);
  target.updatedAt = at;
  event(next, {
    nodeId: target.id,
    nodeName: target.name,
    at,
    from: previousScore,
    to: mergedScore,
    kind: 'merge',
    reason: `Merged duplicate "${duplicate.name}" into "${target.name}".`
  });
  next.updatedAt = at;
  return next;
}

export function deleteNode(tree: SkillTree, nodeId: string, at = new Date().toISOString()): SkillTree {
  const next = clone(tree);
  const node = next.nodes.find(item => item.id === nodeId);
  if (!node) return tree;
  for (const child of next.nodes) {
    if (child.parentId === nodeId) child.parentId = node.parentId;
  }
  next.nodes = next.nodes.filter(item => item.id !== nodeId);
  event(next, {
    nodeId: node.id,
    nodeName: node.name,
    at,
    from: node.score,
    to: null,
    kind: 'delete',
    reason: 'Node removed by the owner; children were re-attached to its parent.'
  });
  next.updatedAt = at;
  return next;
}

export interface ReclassifyResult {
  tree: SkillTree;
  /** Nodes whose parent changed. */
  moved: number;
  /** Nodes that received a taxonomy kind for the first time. */
  kinds: number;
}

/**
 * Repairs a stored tree without touching any evidence: ids, scores, sources and
 * history stay exactly as they were. Only two structural mistakes are corrected:
 *  1. a platform/project used as a parent (CH571F → DataFlash),
 *  2. a skill filed under a parent from a different domain (状态机 → C 语言).
 * The node is re-attached to its own domain anchor, and the move is recorded.
 */
export function reclassifyTree(tree: SkillTree, at = new Date().toISOString()): ReclassifyResult {
  if (tree.nodes.length === 0) {
    return { tree: tree.version === SKILL_TREE_VERSION ? tree : { ...tree, version: SKILL_TREE_VERSION }, moved: 0, kinds: 0 };
  }

  const next = clone(tree);
  let kinds = 0;
  for (const node of next.nodes) {
    if (!node.kind) {
      node.kind = inferKind(node);
      kinds += 1;
    }
  }

  const ensureDomain = (domain: string): SkillTreeNode | null => {
    if (!domain) return null;
    const existing = findNode(next.nodes, domain);
    if (existing) return canOwnChildren(existing.kind) ? existing : null;
    const node = createNode(domain, at, { kind: 'domain', origin: 'placeholder' });
    let id = node.id;
    let suffix = 1;
    while (next.nodes.some(item => item.id === id)) id = `${node.id}_${suffix++}`;
    node.id = id;
    next.nodes.push(node);
    return node;
  };

  const isDescendantOf = (candidateId: string, nodeId: string): boolean => {
    let current = nodeById(next, candidateId);
    const guard = new Set<string>();
    while (current && !guard.has(current.id)) {
      if (current.id === nodeId) return true;
      guard.add(current.id);
      current = nodeById(next, current.parentId);
    }
    return false;
  };

  let moved = 0;
  for (const node of [...next.nodes]) {
    if (!node.parentId) continue;
    const parent = nodeById(next, node.parentId);
    if (!parent) continue;
    const parentKind = parent.kind ?? 'skill';
    const blocked = !canOwnChildren(parentKind);
    const crossDomain = Boolean(node.domain && parent.domain && node.domain !== parent.domain && parentKind !== 'domain');
    if (!blocked && !crossDomain) continue;

    let target = node.domain ? ensureDomain(node.domain) : null;
    if (!target || target.id === node.id || isDescendantOf(target.id, node.id)) target = null;
    if (!target) {
      const chain = nodePath(next, parent).reverse();
      target = chain.find(item => (item.kind ?? 'skill') === 'domain' && item.id !== node.id && !isDescendantOf(item.id, node.id)) ?? null;
    }
    const nextParentId = target ? target.id : null;
    if (nextParentId === node.parentId) continue;

    const reason = blocked
      ? `Moved out of "${parent.name}" (${parentKind} is context, not a category) into "${target?.name ?? 'the root'}".`
      : `Moved from "${parent.name}" (${parent.domain || 'no domain'}) into "${target?.name ?? 'the root'}" to match its own domain.`;
    node.parentId = nextParentId;
    node.updatedAt = at;
    moved += 1;
    event(next, {
      nodeId: node.id,
      nodeName: node.name,
      at,
      from: node.score,
      to: node.score,
      kind: 'reclassified',
      reason
    });
  }

  next.version = SKILL_TREE_VERSION;
  if (moved > 0 || kinds > 0) next.updatedAt = at;
  return { tree: next, moved, kinds };
}

export interface SkillTreeStats {
  total: number;
  scored: number;
  placeholders: number;
  domains: number;
  average: number | null;
  recent: number;
  lastUpdatedAt: string | null;
}

/**
 * V0.6: only a node that genuinely stands for an *ability* may enter the score
 * average. A chip/board (platform), a named project or a structural category is
 * context — learning about STM32 must not raise "your ability is 85".
 */
export function skillNodeKind(node: SkillTreeNode): SkillNodeKind {
  // An explicit non-ability kind always wins: nothing below re-scores a chip,
  // a book, a concept or a delivery.
  if (node.kind && node.kind !== 'domain' && node.kind !== 'skill') return node.kind;
  // A node with no score is structural (or an unscored topic).
  if (node.score === null) return node.kind ?? 'domain';
  // A scored "domain" is a placeholder that later received real evidence, which
  // is exactly how V0.5 stored RTOS before it was upgraded.
  return 'skill';
}

export function isAbilityNode(node: SkillTreeNode): boolean {
  return node.score !== null && (node.kind === undefined || node.kind === 'skill' || node.kind === 'domain');
}

export function treeStats(tree: SkillTree, now = Date.now()): SkillTreeStats {
  const scored = tree.nodes.filter(isAbilityNode);
  const week = 7 * 24 * 60 * 60 * 1000;
  return {
    total: tree.nodes.length,
    scored: scored.length,
    placeholders: tree.nodes.length - scored.length,
    domains: new Set(tree.nodes.map(node => node.domain).filter(Boolean)).size,
    average: scored.length ? Math.round(scored.reduce((sum, node) => sum + (node.score ?? 0), 0) / scored.length) : null,
    recent: scored.filter(node => now - Date.parse(node.createdAt) < week).length,
    lastUpdatedAt: tree.updatedAt
  };
}

const KNOWLEDGE_TO_NODE_KIND: Record<KnowledgeEntityType, SkillNodeKind> = {
  knowledge: 'knowledge',
  concept: 'concept',
  ability: 'skill',
  tool: 'tool',
  platform: 'platform',
  resource: 'resource',
  practice: 'practice',
  outcome: 'outcome'
};

export interface TreeReclassification {
  nodeId: string;
  name: string;
  from: SkillNodeKind;
  to: SkillNodeKind;
}

/**
 * V0.6 migration: the knowledge graph knows what a name actually is. A node the
 * V0.5 extractor scored as a "skill" but the knowledge extraction typed as a
 * concept, tool, resource or outcome is reclassified here.
 *
 * The score, id, sources and history are never changed. A new `reclassified`
 * event records the decision, so the change is auditable and reversible.
 */
export function reclassifyFromKnowledge(
  tree: SkillTree,
  knowledge: KnowledgeState,
  at = new Date().toISOString()
): { tree: SkillTree; changes: TreeReclassification[] } {
  if (knowledge.entities.length === 0 || tree.nodes.length === 0) return { tree, changes: [] };
  const next = clone(tree);
  const changes: TreeReclassification[] = [];
  const byName = new Map<string, KnowledgeEntityType[]>();
  for (const entity of knowledge.entities) {
    const names = [entity.name, ...entity.aliases].map(normalizeSkillName);
    for (const name of names) {
      if (!name) continue;
      const list = byName.get(name) ?? [];
      list.push(entity.type);
      byName.set(name, list);
    }
  }

  for (const node of next.nodes) {
    if (node.score === null) continue;
    const current = node.kind ?? 'skill';
    if (current !== 'skill' && current !== 'domain') continue;
    const types = byName.get(normalizeSkillName(node.name));
    if (!types || types.length === 0) continue;
    // If any same-named entity is an ability, the node really is an ability.
    if (types.includes('ability')) continue;
    const target = types.find(type => type !== 'knowledge');
    if (!target) continue;
    const kind = KNOWLEDGE_TO_NODE_KIND[target];
    if (kind === current) continue;
    node.kind = kind;
    node.updatedAt = at;
    changes.push({ nodeId: node.id, name: node.name, from: current, to: kind });
    event(next, {
      nodeId: node.id,
      nodeName: node.name,
      at,
      from: node.score,
      to: node.score,
      kind: 'reclassified',
      reason: `Knowledge graph classifies this as ${kind}; the score and history are kept.`
    });
  }

  if (changes.length === 0) return { tree, changes };
  next.updatedAt = at;
  return { tree: next, changes };
}
