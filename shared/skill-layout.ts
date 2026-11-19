/**
 * PEGS · Skill tree layout (V0.3.1)
 *
 * A tidy tree layout: leaves get consecutive slots, every parent is centred over
 * its own children, and each subtree owns a contiguous horizontal band. That is
 * what keeps one branch from stretching a connector across the whole map.
 *
 * Pure functions only, so the browser and the tests share the exact same geometry.
 */

import type { SkillNodeKind } from './skill-tree.js';

export interface LayoutInput {
  id: string;
  parentId: string | null;
  name: string;
  kind: SkillNodeKind;
  score: number | null;
  domain: string;
}

export interface LayoutOptions {
  /** Distance between two neighbouring leaves. */
  slotWidth: number;
  rowHeight: number;
  paddingX: number;
  paddingY: number;
  /** Viewport width of the map; the canvas never gets narrower than this. */
  minWidth: number;
  minHeight: number;
}

export interface LayoutPosition {
  id: string;
  depth: number;
  slot: number;
  x: number;
  y: number;
}

export interface LayoutResult {
  positions: Map<string, LayoutPosition>;
  /** Root ids in render order, so callers can keep a stable paint order. */
  order: string[];
  width: number;
  height: number;
  leaves: number;
  maxDepth: number;
}

const KIND_WEIGHT: Record<SkillNodeKind, number> = {
  domain: 0,
  knowledge: 1,
  skill: 1,
  concept: 2,
  practice: 2,
  platform: 3,
  tool: 3,
  resource: 3,
  outcome: 4,
  project: 4
};

/** Roots are grouped by domain so unrelated branches never interleave. */
function compareRoots(left: LayoutInput, right: LayoutInput): number {
  return (
    left.domain.localeCompare(right.domain) ||
    KIND_WEIGHT[left.kind] - KIND_WEIGHT[right.kind] ||
    (right.score ?? -1) - (left.score ?? -1) ||
    left.name.localeCompare(right.name)
  );
}

function compareChildren(left: LayoutInput, right: LayoutInput): number {
  return (
    KIND_WEIGHT[left.kind] - KIND_WEIGHT[right.kind] ||
    (right.score ?? -1) - (left.score ?? -1) ||
    left.name.localeCompare(right.name)
  );
}

export function tidyLayout(nodes: LayoutInput[], options: LayoutOptions): LayoutResult {
  const empty: LayoutResult = {
    positions: new Map(),
    order: [],
    width: options.minWidth,
    height: options.minHeight,
    leaves: 0,
    maxDepth: 0
  };
  if (nodes.length === 0) return empty;

  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string | null, LayoutInput[]>();
  const roots: LayoutInput[] = [];

  for (const node of nodes) {
    const parent = node.parentId && byId.has(node.parentId) && node.parentId !== node.id ? node.parentId : null;
    if (parent === null) {
      roots.push(node);
      continue;
    }
    const list = children.get(parent) ?? [];
    list.push(node);
    children.set(parent, list);
  }
  // A node may still point at a cycle that survived sanitising; promote it to a root.
  const reachable = new Set<string>();
  roots.sort(compareRoots);
  for (const list of children.values()) list.sort(compareChildren);

  const positions = new Map<string, LayoutPosition>();
  let cursor = 0;
  let maxDepth = 0;

  const place = (node: LayoutInput, depth: number, guard: Set<string>): { first: number; last: number } => {
    if (guard.has(node.id)) return { first: Math.max(0, cursor - 1), last: Math.max(0, cursor - 1) };
    guard.add(node.id);
    reachable.add(node.id);
    maxDepth = Math.max(maxDepth, depth);
    const kids = (children.get(node.id) ?? []).filter(kid => !guard.has(kid.id));
    if (kids.length === 0) {
      const slot = cursor;
      cursor += 1;
      positions.set(node.id, { id: node.id, depth, slot, x: 0, y: 0 });
      guard.delete(node.id);
      return { first: slot, last: slot };
    }
    const spans = kids.map(kid => place(kid, depth + 1, guard));
    const first = spans[0]?.first ?? 0;
    const last = spans[spans.length - 1]?.last ?? first;
    // Centre over the leaves of the whole subtree, not over the child centres,
    // so an uneven branch never drags its parent off-centre.
    const slot = (first + last) / 2;
    positions.set(node.id, { id: node.id, depth, slot, x: 0, y: 0 });
    guard.delete(node.id);
    return { first, last };
  };

  const guard = new Set<string>();
  for (const root of roots) place(root, 0, guard);
  // Anything trapped in a cycle becomes a root of its own, never dropped silently.
  for (const node of nodes) {
    if (!reachable.has(node.id)) {
      roots.push(node);
      place(node, 0, guard);
    }
  }

  const leaves = Math.max(1, cursor);
  const contentWidth = leaves * options.slotWidth;
  const width = Math.max(options.minWidth, contentWidth + options.paddingX * 2);
  const originX = (width - contentWidth) / 2;
  const height = Math.max(options.minHeight, options.paddingY * 2 + maxDepth * options.rowHeight + 40);

  for (const position of positions.values()) {
    position.x = originX + (position.slot + 0.5) * options.slotWidth;
    position.y = options.paddingY + position.depth * options.rowHeight;
  }

  return {
    positions,
    order: roots.map(root => root.id),
    width,
    height,
    leaves,
    maxDepth
  };
}
