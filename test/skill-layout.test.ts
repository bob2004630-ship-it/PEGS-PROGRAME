import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyLayout, type LayoutInput } from '../shared/skill-layout.js';

const node = (id: string, parentId: string | null, extra: Partial<LayoutInput> = {}): LayoutInput => ({
  id,
  parentId,
  name: id,
  kind: 'skill',
  score: 60,
  domain: 'Embedded',
  ...extra
});

const OPTIONS = { slotWidth: 100, rowHeight: 150, paddingX: 20, paddingY: 60, minWidth: 600, minHeight: 500 };

test('children of one parent occupy consecutive slots, so their branch stays together', () => {
  const { positions } = tidyLayout(
    [node('A', null), node('B', 'A'), node('B1', 'B'), node('B2', 'B'), node('C', 'A'), node('C1', 'C')],
    OPTIONS
  );
  const slot = (id: string) => positions.get(id)!.slot;
  assert.deepEqual([slot('B1'), slot('B2'), slot('C1')], [0, 1, 2], 'leaves are numbered without gaps');
  assert.equal(slot('B'), 0.5, 'a parent sits over the middle of its own children');
  assert.equal(slot('C'), 2);
  assert.equal(slot('A'), 1, 'the root centres over the union of its subtree');
  assert.ok(positions.get('B1')!.x < positions.get('B2')!.x);
  assert.equal(positions.get('C1')!.x - positions.get('B2')!.x, OPTIONS.slotWidth, 'adjacent leaves are one slot apart');
});

test('a deeper branch never pushes a sibling branch sideways', () => {
  const { positions } = tidyLayout(
    [
      node('Root', null),
      node('Left', 'Root'),
      node('L1', 'Left'),
      node('L1a', 'L1'),
      node('L1b', 'L1'),
      node('Right', 'Root'),
      node('R1', 'Right')
    ],
    OPTIONS
  );
  const left = positions.get('Left')!;
  const right = positions.get('Right')!;
  const deepest = positions.get('L1b')!;
  assert.ok(deepest.x < right.x, 'the nested branch stays left of its sibling branch');
  assert.ok(left.x < right.x);
  assert.equal(left.depth, 1);
  assert.equal(deepest.depth, 3);
});

test('a single chain keeps every node in one vertical line', () => {
  const { positions, leaves } = tidyLayout(
    [node('A', null), node('B', 'A'), node('C', 'B')],
    OPTIONS
  );
  assert.equal(leaves, 1);
  const xs = ['A', 'B', 'C'].map(id => positions.get(id)!.x);
  assert.equal(new Set(xs).size, 1, 'no elbow is needed for a straight branch');
  assert.deepEqual(['A', 'B', 'C'].map(id => positions.get(id)!.depth), [0, 1, 2]);
});

test('canvas grows with the leaf count and never shrinks below the viewport', () => {
  const wide = tidyLayout(
    [node('R', null), ...Array.from({ length: 20 }, (_, index) => node(`K${index}`, 'R'))],
    OPTIONS
  );
  assert.equal(wide.leaves, 20);
  assert.equal(wide.width, 20 * OPTIONS.slotWidth + OPTIONS.paddingX * 2);

  const small = tidyLayout([node('Only', null)], OPTIONS);
  assert.equal(small.width, OPTIONS.minWidth);
  assert.equal(small.height, OPTIONS.minHeight);
});

test('cycles and missing parents are handled without losing nodes', () => {
  const { positions } = tidyLayout(
    [node('A', 'B'), node('B', 'A'), node('C', 'missing')],
    OPTIONS
  );
  assert.equal(positions.size, 3, 'every node still gets a position');
});

test('platforms sort after skills under the same parent', () => {
  const { positions } = tidyLayout(
    [
      node('Root', null),
      node('Platform', 'Root', { kind: 'platform' }),
      node('Topic', 'Root', { kind: 'skill', score: 60 })
    ],
    OPTIONS
  );
  assert.ok(positions.get('Topic')!.slot < positions.get('Platform')!.slot);
});
