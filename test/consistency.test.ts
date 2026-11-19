/**
 * PEGS V0.6.1 · data consistency tests
 *
 * Reproduces the exact situations that made V0.6.0 show 50 knowledge nodes in
 * the browser but 49 on disk: two tabs writing, a stale tab retrying, a delete
 * followed by an old cache, and a restart. Everything here runs on the real
 * store and the real shared merge, not on mocks.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PegsFileStore, stateCounts } from '../server/pegs-store.js';
import { createEmptyState, type PegsRecord, type PegsState } from '../shared/pegs-state.js';
import {
  applyKnowledgeExtraction,
  createEmptyKnowledge,
  type ExtractedEntity,
  type KnowledgeExtraction
} from '../shared/knowledge.js';
import { mergePegsState } from '../shared/pegs-merge.js';
import { PegsSyncStatusTracker } from '../shared/sync-status.js';
import {
  applyExtraction,
  createEmptyTree,
  reclassifyFromKnowledge,
  treeStats,
  type SkillExtraction
} from '../shared/skill-tree.js';
import { SKILL_RUBRIC_VERSION } from '../shared/skill-rubric.js';

function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pegs-consistency-'));
}

function record(id: string, content = `note ${id}`): PegsRecord {
  return { id, content, category: 'learning', createdAt: new Date(2026, 10, 19, 8, 0, 0).toISOString() };
}

function entity(
  name: string,
  domain: string,
  overrides: Partial<ExtractedEntity> = {}
): ExtractedEntity {
  return {
    name,
    aliases: [],
    type: 'knowledge',
    domain,
    definition: '',
    parentPath: [],
    relatedTo: [],
    prerequisites: [],
    abilities: [],
    evidenceQuote: `今天学习了${name}`,
    ...overrides
  };
}

function extractionOf(...entities: ExtractedEntity[]): KnowledgeExtraction {
  return { summary: 'one record', entities, extractionVersion: 1 };
}

test('two tabs writing different knowledge keep both graphs after a merge', () => {
  const base = createEmptyState();
  const tabA: PegsState = {
    ...base,
    knowledge: applyKnowledgeExtraction(
      createEmptyKnowledge(),
      extractionOf(entity('SPI', '嵌入式'), entity('CPOL', '嵌入式', { type: 'concept' })),
      { sourceRecordId: 'r1' }
    ).state
  };
  const tabB: PegsState = {
    ...base,
    knowledge: applyKnowledgeExtraction(
      createEmptyKnowledge(),
      extractionOf(entity('虚拟语气', '英语', { type: 'concept' })),
      { sourceRecordId: 'r2' }
    ).state
  };

  // Tab B writes first, then tab A retries from the stale server copy it read.
  const afterB = mergePegsState(base, tabB, new Set());
  const afterA = mergePegsState(afterB, tabA, new Set());
  const names = afterA.knowledge.entities.map(item => item.name);

  assert.ok(names.includes('SPI'));
  assert.ok(names.includes('CPOL'));
  assert.ok(names.includes('虚拟语气'), 'the other tab is not overwritten');
});

test('a stale revision is refused atomically and the newest state comes back', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  await store.writeState(createEmptyState());
  const first = await store.readState();

  const accepted = await store.patchStateChecked(() => ({ records: [record('r1')] }), first.state.revision);
  assert.equal(accepted.conflict, false);
  assert.equal(accepted.revision, first.state.revision + 1);

  const stale = await store.patchStateChecked(() => ({ records: [record('r2')] }), first.state.revision);
  assert.equal(stale.conflict, true, 'the old tab cannot overwrite newer data');
  assert.deepEqual(stale.state.records.map(item => item.id), ['r1']);
  assert.equal(stale.revision, accepted.revision);

  await fs.rm(dir, { recursive: true, force: true });
});

test('a deleted record cannot be resurrected by an old tab', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  await store.writeState({ ...createEmptyState(), records: [record('r1'), record('r2')] });
  const current = await store.readState();

  const deleted = await store.patchStateChecked(() => ({ records: [record('r1')] }), current.state.revision);
  assert.equal(deleted.conflict, false);
  assert.deepEqual(deleted.state.deletedRecords.map(entry => entry.id), ['r2']);

  // The old tab still has r2 in its cache and merges against the newest state.
  const staleCache: PegsState = {
    ...deleted.state,
    records: [record('r2'), record('r1')],
    deletedRecords: []
  };
  const merged = mergePegsState(deleted.state, staleCache, new Set());
  assert.deepEqual(merged.records.map(item => item.id), ['r1']);

  await fs.rm(dir, { recursive: true, force: true });
});

test('the same knowledge from two records keeps both source links', () => {
  let knowledge = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extractionOf(entity('SPI', '嵌入式')),
    { sourceRecordId: 'r1' }
  ).state;
  knowledge = applyKnowledgeExtraction(knowledge, extractionOf(entity('SPI', '嵌入式')), {
    sourceRecordId: 'r2'
  }).state;

  const spi = knowledge.entities.filter(item => item.name === 'SPI');
  assert.equal(spi.length, 1, 'the entity is reused, not duplicated');
  assert.deepEqual([...spi[0]!.sourceRecordIds].sort(), ['r1', 'r2'], 'both records stay as evidence');
});

test('sync status moves local → syncing → error → syncing → synced', () => {
  let tick = 0;
  const tracker = new PegsSyncStatusTracker(
    () => new Date(Date.UTC(2026, 10, 19, 8, 0, 0) + tick++ * 1000).toISOString()
  );
  const seen: string[] = [];
  tracker.subscribe(status => seen.push(status.state));

  tracker.set('local', { pending: 2 });
  tracker.set('syncing', { pending: 2 });
  const failed = tracker.set('error', { pending: 2, detail: 'Local API unreachable' });
  assert.equal(failed.detail, 'Local API unreachable');
  tracker.set('syncing', { pending: 2 });
  tracker.set('synced', { pending: 0 });

  assert.deepEqual(seen, ['local', 'syncing', 'error', 'syncing', 'synced']);
  assert.equal(tracker.current.state, 'synced');
  assert.equal(tracker.current.pending, 0);
});

test('rapid consecutive saves keep every record and a strictly growing revision', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  let revision = 0;
  const revisions: number[] = [];
  let state = createEmptyState();
  for (let index = 1; index <= 6; index += 1) {
    state = await store.writeState({ ...state, records: [...state.records, record(`r${index}`)] });
    assert.ok(state.revision > revision, 'revision only moves forward');
    revision = state.revision;
    revisions.push(state.revision);
  }

  const result = await store.readState();
  assert.deepEqual(result.state.records.map(item => item.id).sort(), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  assert.deepEqual(revisions, [...revisions].sort((left, right) => left - right));

  await fs.rm(dir, { recursive: true, force: true });
});

test('reclassification keeps the score, id, sources and history', () => {
  const extraction: SkillExtraction = {
    summary: 'SPI',
    rubricVersion: SKILL_RUBRIC_VERSION,
    skills: [
      { name: 'SPI 驱动开发', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 85, reason: 'Driver shipped.' },
      { name: 'CPOL', aliases: [], domain: 'Embedded', parentPath: ['Embedded'], score: 60, reason: 'Read the timing docs.' }
    ]
  };
  const built = applyExtraction(createEmptyTree(), extraction, { sourceId: 'r1' }).tree;
  const at = '2026-11-19T00:00:00.000Z';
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
  const cpol = result.tree.nodes.find(node => node.name === 'CPOL');

  assert.ok(original && cpol);
  assert.equal(cpol.id, original.id);
  assert.equal(cpol.score, original.score);
  assert.deepEqual(cpol.sources, original.sources);
  assert.ok(result.tree.events.some(event => event.kind === 'reclassified'));
  assert.equal(treeStats(result.tree).scored, 1);
});

test('a restarted store reads the same revision, ids and sources', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const knowledge = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extractionOf(entity('SPI', '嵌入式'), entity('I2C', '嵌入式', { relatedTo: ['SPI'] })),
    { sourceRecordId: 'r1' }
  ).state;
  const written = await store.writeState({ ...createEmptyState(), records: [record('r1')], knowledge });

  const restarted = new PegsFileStore(dir);
  const result = await restarted.readState();
  assert.equal(result.state.revision, written.revision);
  assert.deepEqual(
    result.state.knowledge.entities.map(item => item.id).sort(),
    written.knowledge.entities.map(item => item.id).sort()
  );

  await fs.rm(dir, { recursive: true, force: true });
});

test('client and server agree on node counts, ids and source relations', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const knowledge = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extractionOf(
      entity('SPI', '嵌入式', { parentPath: ['嵌入式', '通信协议'] }),
      entity('CPOL', '嵌入式', { type: 'concept', parentPath: ['嵌入式', '通信协议', 'SPI'], prerequisites: ['SPI'] }),
      entity('I2C', '嵌入式', { relatedTo: ['SPI'] })
    ),
    { sourceRecordId: 'r1' }
  ).state;
  const client: PegsState = { ...createEmptyState(), records: [record('r1')], knowledge };

  await store.writeState(client);
  const server = (await store.readState()).state;

  assert.deepEqual(stateCounts(server), stateCounts(client));
  assert.deepEqual(
    server.knowledge.entities.map(item => item.id).sort(),
    client.knowledge.entities.map(item => item.id).sort()
  );
  const sourcePairs = (state: PegsState) =>
    state.knowledge.entities
      .map(item => `${item.id}:${[...item.sourceRecordIds].sort().join(',')}`)
      .sort();
  assert.deepEqual(sourcePairs(server), sourcePairs(client));
  assert.equal(
    server.knowledge.relations.length,
    client.knowledge.relations.length,
    'no relation is silently dropped between client and server'
  );

  await fs.rm(dir, { recursive: true, force: true });
});
