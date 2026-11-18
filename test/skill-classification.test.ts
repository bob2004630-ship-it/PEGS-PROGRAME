import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSkillExtraction } from '../server/skill-extraction.js';
import {
  SKILL_TREE_VERSION,
  applyExtraction,
  createEmptyTree,
  reclassifyTree,
  type SkillTreeNode,
  type SkillTree
} from '../shared/skill-tree.js';

const at = '2026-11-18T00:00:00.000Z';

const makeNode = (values: Partial<SkillTreeNode> & Pick<SkillTreeNode, 'id' | 'name'>): SkillTreeNode => ({
  aliases: [],
  domain: '',
  parentId: null,
  score: 60,
  placeholder: false,
  rubricVersion: 1,
  sources: ['sr_1'],
  origin: 'ai',
  createdAt: at,
  updatedAt: at,
  ...values
});

test('a platform is never used as the parent of a technique', () => {
  const result = normalizeSkillExtraction({
    summary: 'CH571F 项目',
    skills: [
      { name: 'CH571F', domain: '嵌入式', kind: '平台', parentPath: [], score: 85, reason: '项目' },
      { name: 'DataFlash', domain: '嵌入式', kind: '技能', parentPath: ['CH571F'], score: 85, reason: '存储', relatedTo: ['CH571F'] },
      { name: 'CRC32', domain: '嵌入式', kind: '技能', parentPath: ['CH571F'], score: 85, reason: '校验', relatedTo: ['CH571F'] }
    ]
  });
  const byName = Object.fromEntries(result.skills.map(skill => [skill.name, skill]));
  assert.equal(byName.CH571F?.kind, 'platform');
  assert.deepEqual(byName.DataFlash?.parentPath, ['嵌入式'], 'platform stripped, domain anchors the chain');
  assert.deepEqual(byName.CRC32?.parentPath, ['嵌入式']);
  assert.deepEqual(byName.DataFlash?.relatedTo, ['CH571F'], 'the project/platform link is kept as context, not hierarchy');
});

test('sub-knowledge stays under its real parent and the domain anchors the path', () => {
  const result = normalizeSkillExtraction({
    skills: [
      { name: 'Protothreads', domain: '嵌入式', parentPath: [], score: 40, reason: '学习' },
      { name: 'PT_WAIT_UNTIL', domain: '嵌入式', parentPath: ['Protothreads'], score: 40, reason: '接触' },
      { name: 'PT_YIELD', domain: '嵌入式', parentPath: ['Protothreads'], score: 40, reason: '接触' }
    ]
  });
  for (const skill of result.skills.filter(item => item.name !== 'Protothreads')) {
    assert.deepEqual(skill.parentPath, ['嵌入式', 'Protothreads']);
  }
  assert.deepEqual(result.skills.find(item => item.name === 'Protothreads')?.parentPath, ['嵌入式']);
});

test('a same-sentence neighbour is not turned into a parent', () => {
  const result = normalizeSkillExtraction({
    skills: [
      { name: 'C 语言', domain: '编程语言', parentPath: [], score: 60, reason: '掌握' },
      { name: 'switch-case', domain: '编程语言', parentPath: ['C 语言'], score: 75, reason: '独立使用' },
      { name: '状态机', domain: '嵌入式', parentPath: ['C 语言'], score: 75, reason: '独立编写' }
    ]
  });
  const byName = Object.fromEntries(result.skills.map(skill => [skill.name, skill]));
  assert.deepEqual(byName['switch-case']?.parentPath, ['编程语言', 'C 语言']);
  assert.deepEqual(byName['状态机']?.parentPath, ['嵌入式'], 'a skill from another field is a neighbour, not a parent');
});

test('existing trees are repaired without changing ids, scores or evidence', () => {
  const tree: SkillTree = {
    version: 1,
    rubricVersion: 1,
    updatedAt: at,
    nodes: [
      makeNode({ id: 'sk_c', name: 'C 语言', domain: '编程语言', score: 60, sources: ['sr_1'] }),
      makeNode({ id: 'sk_switch', name: 'switch-case', domain: '编程语言', parentId: 'sk_c', score: 75, sources: ['sr_1'] }),
      makeNode({ id: 'sk_fsm', name: '状态机', domain: '嵌入式', parentId: 'sk_c', score: 85, sources: ['sr_2'] }),
      makeNode({ id: 'sk_ch', name: 'CH571F', domain: '嵌入式', score: 85, sources: ['sr_1', 'sr_2'] }),
      makeNode({ id: 'sk_flash', name: 'DataFlash', domain: '嵌入式', parentId: 'sk_ch', score: 85, sources: ['sr_1'] }),
      makeNode({ id: 'sk_crc', name: 'CRC32', domain: '嵌入式', parentId: 'sk_ch', score: 85, sources: ['sr_1'] }),
      makeNode({ id: 'sk_embed', name: '嵌入式', domain: '嵌入式', score: null, placeholder: true, origin: 'placeholder' }),
      makeNode({ id: 'sk_pt', name: 'Protothreads', domain: '嵌入式', parentId: 'sk_embed', score: 85, sources: ['sr_1', 'sr_2'] }),
      makeNode({ id: 'sk_wait', name: 'PT_WAIT_UNTIL', domain: '嵌入式', parentId: 'sk_pt', score: 95, sources: ['sr_2'] })
    ],
    events: [
      { id: 'ev_1', nodeId: 'sk_switch', nodeName: 'switch-case', at, from: null, to: 75, kind: 'created', reason: 'x' }
    ]
  };
  const before = new Map(tree.nodes.map(node => [node.id, { score: node.score, sources: [...node.sources], origin: node.origin }]));

  const { tree: repaired, moved } = reclassifyTree(tree, '2026-11-18T01:00:00.000Z');
  const byId = new Map(repaired.nodes.map(node => [node.id, node]));

  assert.equal(repaired.version, SKILL_TREE_VERSION);
  assert.equal(byId.get('sk_ch')?.kind, 'platform', 'CH571F is recognised as a platform');
  assert.equal(byId.get('sk_flash')?.parentId, 'sk_embed', 'DataFlash leaves the platform');
  assert.equal(byId.get('sk_crc')?.parentId, 'sk_embed');
  assert.equal(byId.get('sk_fsm')?.parentId, 'sk_embed', 'a cross-domain child leaves its language parent');
  assert.equal(byId.get('sk_switch')?.parentId, 'sk_c', 'a same-domain child keeps its parent');
  assert.equal(byId.get('sk_wait')?.parentId, 'sk_pt', 'the Protothreads branch is untouched');
  assert.equal(byId.get('sk_pt')?.parentId, 'sk_embed');
  assert.ok(moved >= 3);

  for (const [id, snapshot] of before) {
    const node = byId.get(id);
    assert.ok(node, `${id} was not deleted`);
    assert.equal(node!.score, snapshot.score, `${id} keeps its score`);
    assert.deepEqual(node!.sources, snapshot.sources, `${id} keeps its reports`);
    assert.equal(node!.origin, snapshot.origin, `${id} keeps its origin`);
  }
  assert.ok(repaired.events.some(event => event.kind === 'reclassified'), 'the move is recorded in history');
  assert.equal(repaired.events.filter(event => event.id === 'ev_1').length, 1, 'old history is preserved');

  const second = reclassifyTree(repaired, '2026-11-18T02:00:00.000Z');
  assert.equal(second.moved, 0, 'the migration is idempotent');
  assert.equal(second.tree.events.length, repaired.events.length);
});

test('an empty tree stays empty and only gains the new version', () => {
  const empty = createEmptyTree(at);
  const { tree, moved } = reclassifyTree(empty);
  assert.equal(moved, 0);
  assert.equal(tree.nodes.length, 0);
  assert.equal(tree.version, SKILL_TREE_VERSION);
});

test('a later report can deepen a node into a more specific topic, never sideways', () => {
  const tree: SkillTree = {
    version: SKILL_TREE_VERSION,
    rubricVersion: 1,
    updatedAt: at,
    nodes: [
      makeNode({ id: 'sk_embed', name: '嵌入式', domain: '嵌入式', score: null, placeholder: true, origin: 'placeholder', kind: 'domain' }),
      makeNode({ id: 'sk_flash', name: 'DataFlash', domain: '嵌入式', parentId: 'sk_embed', score: 85, sources: ['sr_1'] }),
      makeNode({ id: 'sk_crc', name: 'CRC32', domain: '嵌入式', parentId: 'sk_embed', score: 85, sources: ['sr_1'] })
    ],
    events: []
  };
  const extraction = {
    summary: '',
    rubricVersion: 1,
    skills: [
      {
        name: 'DataFlash',
        aliases: [],
        domain: '嵌入式',
        kind: 'skill' as const,
        parentPath: ['嵌入式', '嵌入式存储'],
        score: 85 as const,
        reason: '项目中使用'
      }
    ]
  };
  const applied = applyExtraction(tree, extraction, { sourceId: 'sr_2', at: '2026-11-18T03:00:00.000Z' });
  const byId = new Map(applied.tree.nodes.map(node => [node.id, node]));
  const storage = applied.tree.nodes.find(node => node.name === '嵌入式存储');

  assert.ok(storage, 'the more specific topic is created as a structural node');
  assert.equal(byId.get('sk_flash')?.parentId, storage?.id, 'the node moves one level deeper');
  assert.equal(byId.get('sk_flash')?.score, 85, 'the score never changes');
  assert.equal(byId.get('sk_crc')?.parentId, 'sk_embed', 'skills not mentioned by the new report stay put');
  assert.ok(applied.tree.events.some(event => event.kind === 'reclassified'));
});
