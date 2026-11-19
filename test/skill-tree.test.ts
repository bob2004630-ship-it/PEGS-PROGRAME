import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExtraction,
  createEmptyTree,
  deleteNode,
  isAbilityNode,
  mergeNodes,
  nodePath,
  reclassifyFromKnowledge,
  setManualScore,
  skillNodeId,
  skillNodeKind,
  treeStats,
  type SkillExtraction
} from '../shared/skill-tree.js';
import { snapToRubric, SKILL_RUBRIC_VERSION } from '../shared/skill-rubric.js';

const extraction: SkillExtraction = {
  summary: 'Embedded work',
  rubricVersion: SKILL_RUBRIC_VERSION,
  skills: [
    {
      name: 'Protothreads',
      aliases: ['PT'],
      domain: 'Embedded',
      parentPath: ['Software', 'Embedded', 'RTOS'],
      score: 85,
      reason: 'Used in a shipped firmware project.'
    },
    { name: 'RTOS', aliases: [], domain: 'Embedded', parentPath: ['Software', 'Embedded'], score: 60, reason: 'States the skill is known.' }
  ]
};

test('tools, platforms and projects never enter the ability average', () => {
  const mixed: SkillExtraction = {
    summary: 'SPI session',
    rubricVersion: SKILL_RUBRIC_VERSION,
    skills: [
      { name: 'SPI 驱动开发', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 85, reason: 'Finished driver.' },
      { name: 'STM32F407', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 85, reason: 'Used the board.', kind: 'platform' },
      { name: '智能车项目', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 95, reason: 'Delivered.', kind: 'project' }
    ]
  };
  const built = applyExtraction(createEmptyTree(), mixed, { sourceId: 'r1' }).tree;
  const stats = treeStats(built);
  assert.equal(stats.scored, 1, 'only the ability node is counted');
  assert.equal(stats.average, 85);
  assert.equal(isAbilityNode(built.nodes.find(node => node.name === 'STM32F407')!), false);
  assert.equal(skillNodeKind(built.nodes.find(node => node.name === 'STM32F407')!), 'platform');
});

test('a placeholder that later receives evidence becomes a scored ability', () => {
  const built = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' }).tree;
  const rtos = built.nodes.find(node => node.name === 'RTOS');
  assert.ok(rtos);
  assert.equal(rtos.placeholder, false);
  assert.equal(skillNodeKind(rtos), 'skill');
  assert.equal(treeStats(built).scored, 2);
});

test('knowledge reclassifies a scored concept without losing its score or id', () => {
  const withConcept: SkillExtraction = {
    summary: 'SPI',
    rubricVersion: SKILL_RUBRIC_VERSION,
    skills: [
      { name: 'SPI 驱动开发', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 85, reason: 'Driver shipped.' },
      { name: 'CPOL', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 60, reason: 'Read the timing docs.' }
    ]
  };
  const built = applyExtraction(createEmptyTree(), withConcept, { sourceId: 'r1' }).tree;
  const at = '2026-11-18T00:00:00.000Z';
  const knowledge = {
    version: 1,
    updatedAt: at,
    entities: [
      {
        id: 'ke_cpol',
        name: 'CPOL',
        aliases: ['Clock Polarity'],
        type: 'concept' as const,
        domain: 'Embedded',
        definition: '',
        parentId: null,
        relatedEntityIds: [],
        sourceRecordIds: ['r1'],
        abilityNodeIds: [],
        origin: 'ai' as const,
        extractionVersion: 1,
        createdAt: at,
        updatedAt: at
      }
    ],
    relations: []
  };
  const original = built.nodes.find(node => node.name === 'CPOL');
  const result = reclassifyFromKnowledge(built, knowledge, at);
  assert.equal(result.changes.length, 1);
  const cpol = result.tree.nodes.find(node => node.name === 'CPOL');
  assert.ok(cpol && original);
  assert.equal(cpol.kind, 'concept');
  assert.equal(cpol.id, original.id, 'the id is preserved');
  assert.equal(cpol.score, 60, 'the score is preserved');
  assert.deepEqual(cpol.sources, original.sources);
  assert.equal(result.tree.nodes.find(node => node.name === 'SPI 驱动开发')?.kind, 'skill');
  assert.ok(result.tree.events.some(item => item.kind === 'reclassified'));
  assert.equal(treeStats(result.tree).scored, 1, 'the concept leaves the ability average');
});

test('extraction creates scored skills and dim structural ancestors', () => {
  const result = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1', at: '2026-11-17T10:00:00.000Z' });
  const tree = result.tree;
  assert.equal(tree.nodes.length, 4);
  const pt = tree.nodes.find(node => node.name === 'Protothreads');
  assert.ok(pt);
  assert.equal(pt.score, 85);
  assert.equal(pt.placeholder, false);
  assert.deepEqual(pt.sources, ['r1']);
  const ancestors = nodePath(tree, pt).map(node => node.name);
  assert.deepEqual(ancestors, ['Software', 'Embedded', 'RTOS', 'Protothreads']);
  const rtos = tree.nodes.find(node => node.name === 'RTOS');
  assert.equal(rtos?.score, 60, 'a placeholder is upgraded when the skill itself is scored');
  assert.equal(tree.nodes.filter(node => node.placeholder).length, 2);
  assert.equal(result.created.length, 1, 'structural ancestors are not counted as new skills');
  assert.equal(result.updated.length, 1, 'the placeholder RTOS node was upgraded');
});

test('re-submitting the same report never duplicates or inflates a score', () => {
  const first = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' });
  const second = applyExtraction(first.tree, extraction, { sourceId: 'r2' });
  assert.equal(second.created.length, 0);
  assert.equal(second.updated.length, 0);
  assert.equal(second.tree.nodes.length, first.tree.nodes.length);
  const pt = second.tree.nodes.find(node => node.name === 'Protothreads');
  assert.equal(pt?.score, 85);
  assert.deepEqual(pt?.sources, ['r1', 'r2'], 'sources accumulate without new nodes');
  assert.ok(!(pt?.aliases ?? []).some(alias => alias.toLowerCase() === 'protothreads'), 'a merged node never aliases its own name');
  assert.equal(second.tree.events.filter(item => item.nodeId === pt?.id && item.kind !== 'created').length, 0);
});

test('stronger evidence raises a score, weaker evidence does not lower it', () => {
  const base = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' });
  const stronger = applyExtraction(
    base.tree,
    { ...extraction, skills: [{ ...extraction.skills[0]!, score: 95, reason: 'Optimised the scheduler for others.' }] },
    { sourceId: 'r2' }
  );
  assert.equal(stronger.tree.nodes.find(node => node.name === 'Protothreads')?.score, 95);
  assert.equal(stronger.updated.length, 1);

  const weaker = applyExtraction(
    stronger.tree,
    { ...extraction, skills: [{ ...extraction.skills[0]!, score: 60, reason: 'Mentioned again.' }] },
    { sourceId: 'r3' }
  );
  assert.equal(weaker.tree.nodes.find(node => node.name === 'Protothreads')?.score, 95, 'silence or repetition cannot lower a score');

  const corrected = applyExtraction(
    weaker.tree,
    { ...extraction, skills: [{ ...extraction.skills[0]!, score: 40, reason: 'Explicitly corrected: only read about it.', correctsPrevious: true }] },
    { sourceId: 'r4' }
  );
  assert.equal(corrected.tree.nodes.find(node => node.name === 'Protothreads')?.score, 40);
  assert.ok(corrected.tree.events.some(item => item.kind === 'corrected'));
});

test('manual score edits snap to the rubric and keep history', () => {
  const base = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' });
  const pt = base.tree.nodes.find(node => node.name === 'Protothreads');
  assert.ok(pt);
  const edited = setManualScore(base.tree, pt.id, 78, '2026-11-17T12:00:00.000Z');
  assert.equal(edited.nodes.find(node => node.id === pt.id)?.score, 75);
  const event = edited.events[edited.events.length - 1];
  assert.equal(event?.kind, 'manual');
  assert.equal(event?.from, 85);
  assert.equal(event?.to, 75);
  assert.equal(snapToRubric(50), 40, 'ties round down to stay conservative');
});

test('merging duplicates keeps the strongest score and moves children', () => {
  const base = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' });
  const duplicateId = skillNodeId('Proto Threads');
  const withDuplicate = {
    ...base.tree,
    nodes: [
      ...base.tree.nodes,
      {
        id: duplicateId,
        name: 'Proto Threads',
        aliases: ['proto'],
        domain: 'Embedded',
        parentId: null,
        score: 60 as const,
        placeholder: false,
        rubricVersion: SKILL_RUBRIC_VERSION,
        sources: ['r9'],
        origin: 'ai' as const,
        createdAt: '2026-11-17T11:00:00.000Z',
        updatedAt: '2026-11-17T11:00:00.000Z'
      }
    ]
  };
  const target = base.tree.nodes.find(node => node.name === 'Protothreads');
  assert.ok(target);
  const merged = mergeNodes(withDuplicate, duplicateId, target.id);
  assert.equal(merged.nodes.length, withDuplicate.nodes.length - 1);
  const node = merged.nodes.find(item => item.id === target.id);
  assert.equal(node?.score, 85);
  assert.ok(node?.aliases.includes('Proto Threads'));
  assert.ok(node?.aliases.includes('proto'));
  assert.ok(node?.sources.includes('r9'));
  assert.ok(merged.events.some(item => item.kind === 'merge'));
});

test('deleting a node re-attaches its children and records the removal', () => {
  const base = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' });
  const rtos = base.tree.nodes.find(node => node.name === 'RTOS');
  assert.ok(rtos);
  const deleted = deleteNode(base.tree, rtos.id);
  assert.equal(deleted.nodes.some(node => node.id === rtos.id), false);
  const pt = deleted.nodes.find(node => node.name === 'Protothreads');
  const embedded = deleted.nodes.find(node => node.name === 'Embedded');
  assert.equal(pt?.parentId, embedded?.id);
  assert.ok(deleted.events.some(item => item.kind === 'delete'));
});

test('node ids are stable for the same skill name', () => {
  assert.equal(skillNodeId('RTOS'), skillNodeId(' rtos '));
  assert.notEqual(skillNodeId('RTOS'), skillNodeId('Protothreads'));
  const tree = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' }).tree;
  const stats = treeStats(tree);
  assert.equal(stats.total, 4);
  assert.equal(stats.scored, 2);
  assert.equal(stats.placeholders, 2);
  assert.equal(stats.average, 73);
});
