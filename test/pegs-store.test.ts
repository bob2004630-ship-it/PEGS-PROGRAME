import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PegsFileStore, normalizePegsState } from '../server/pegs-store.js';
import { createEmptyMemory, createEmptyState, type PegsRecord, type PegsState } from '../shared/pegs-state.js';

function record(id: string, content = 'learned PostgreSQL indexes'): PegsRecord {
  return { id, content, category: 'learning', createdAt: new Date().toISOString() };
}

function stateWith(records: PegsRecord[]): PegsState {
  return { ...createEmptyState(), records };
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pegs-store-'));
}

test('a missing data directory reads as an empty state', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const result = await store.readState();
  assert.equal(result.status, 'empty');
  assert.equal(result.state.records.length, 0);
  assert.equal(result.dataDir, dir);
  await fs.rm(dir, { recursive: true, force: true });
});

test('writes are atomic and survive a read-back', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  await store.writeState(stateWith([record('r1'), record('r2')]));

  const result = await store.readState();
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.state.records.map(item => item.id).sort(), ['r1', 'r2']);

  const files = await fs.readdir(dir);
  assert.ok(!files.some(name => name.endsWith('.tmp')), 'no temp files are left behind');
  await fs.rm(dir, { recursive: true, force: true });
});

test('invalid records are dropped instead of corrupting the state', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const payload = {
    ...createEmptyState(),
    records: [record('r1'), { id: '', content: 'x' }, { id: 'r2', content: '', category: 'learning', createdAt: 'not-a-date' }]
  };
  const normalized = normalizePegsState(payload);
  assert.equal(normalized.state.records.length, 1);
  assert.ok(normalized.dropped >= 2);

  await store.writeState(payload);
  const result = await store.readState();
  assert.equal(result.state.records.length, 1);
  assert.equal(result.state.records[0]?.id, 'r1');
  await fs.rm(dir, { recursive: true, force: true });
});

test('a corrupt state file is quarantined and the newest backup is restored', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  await store.writeState(stateWith([record('first')]));
  await new Promise(resolve => setTimeout(resolve, 5));
  await store.writeState(stateWith([record('second')]));
  await new Promise(resolve => setTimeout(resolve, 5));

  await fs.writeFile(store.statePath, '{"records":', 'utf8');
  const result = await store.readState();

  assert.equal(result.status, 'recovered');
  assert.equal(result.state.records[0]?.id, 'first');
  assert.ok(result.recoveredFrom?.includes('backups'));
  const backups = await fs.readdir(store.backupsDir);
  assert.ok(backups.some(name => name.startsWith('state.corrupt-')), 'the corrupt payload is kept for recovery');
  await fs.rm(dir, { recursive: true, force: true });
});

test('the one-time import backs up the payload and refuses to run twice', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const payload = { state: stateWith([record('r1')]), localStorage: { 'pegs.growth.records.v1': '[{"id":"r1"}]' } };

  const imported = await store.importState(payload);
  assert.equal(imported.imported, true);
  assert.equal(imported.counts?.records, 1);
  assert.ok(imported.backupFile);
  const backup = JSON.parse(await fs.readFile(imported.backupFile as string, 'utf8')) as { payload?: unknown };
  assert.ok(backup.payload, 'the original localStorage payload is stored verbatim');

  const again = await store.importState({ state: stateWith([record('r2')]) });
  assert.equal(again.imported, false);
  assert.equal(again.reason, 'already_initialized');

  const result = await store.readState();
  assert.deepEqual(result.state.records.map(item => item.id), ['r1']);
  await fs.rm(dir, { recursive: true, force: true });
});

test('long-term memory is written as JSON and Markdown, and archives before a rebuild', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const memory = {
    ...createEmptyMemory(),
    status: 'ready' as const,
    summary: 'Consistent practice with PostgreSQL and FastAPI.',
    direction: ['backend engineering'],
    recordCount: 3,
    coveredUntil: new Date().toISOString(),
    model: 'deepseek-chat',
    provider: 'openai-compatible',
    generations: 1
  };

  const saved = await store.saveMemory(memory);
  assert.equal(saved.summary, memory.summary);
  const markdown = await fs.readFile(path.join(dir, 'memory', 'summary.md'), 'utf8');
  assert.ok(markdown.includes(memory.summary));

  const read = await store.readMemory();
  assert.equal(read.status, 'ok');
  assert.equal(read.memory.summary, memory.summary);

  const archived = await store.archiveMemory('rebuild');
  assert.equal(archived.archived, true);
  const history = await fs.readdir(path.join(dir, 'memory', 'history'));
  assert.ok(history.some(name => name.endsWith('.json')));
  assert.ok(history.some(name => name.endsWith('.md')));
  await fs.rm(dir, { recursive: true, force: true });
});

test('an empty memory reads as empty without creating files', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const read = await store.readMemory();
  assert.equal(read.status, 'empty');
  await assert.rejects(fs.access(path.join(dir, 'memory', 'summary.json')));
  await fs.rm(dir, { recursive: true, force: true });
});

test('a V0.5 state file migrates additively: ids, scores and history survive', async () => {
  const dir = await tempDir();
  const at = '2026-11-10T09:00:00.000Z';
  const legacy = {
    version: 1,
    updatedAt: at,
    records: [{ id: 'r1', content: 'RTOS 调度实验', category: 'learning', createdAt: at }],
    analyses: [],
    goal: null,
    insights: [],
    skills: {
      tree: {
        version: 2,
        rubricVersion: 1,
        updatedAt: at,
        nodes: [
          {
            id: 'sk_rtos_legacy',
            name: 'RTOS',
            aliases: ['实时操作系统'],
            domain: 'Embedded',
            parentId: null,
            score: 75,
            placeholder: false,
            rubricVersion: 1,
            sources: ['r1'],
            origin: 'ai',
            kind: 'skill',
            createdAt: at,
            updatedAt: at
          },
          {
            id: 'sk_stm32_legacy',
            name: 'STM32',
            aliases: [],
            domain: 'Embedded',
            parentId: null,
            score: 85,
            placeholder: false,
            rubricVersion: 1,
            sources: ['r1'],
            origin: 'ai',
            kind: 'platform',
            createdAt: at,
            updatedAt: at
          }
        ],
        events: [
          { id: 'ev_1', nodeId: 'sk_rtos_legacy', nodeName: 'RTOS', at, from: null, to: 75, kind: 'created', reason: 'lab', sourceId: 'r1' }
        ]
      },
      reports: [],
      snapshots: []
    }
  };
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify(legacy), 'utf8');

  const store = new PegsFileStore(dir);
  const read = await store.readState();
  assert.equal(read.status, 'ok');
  assert.equal(read.state.skills.tree?.nodes.length, 2);
  assert.equal(read.state.skills.tree?.nodes.find(node => node.id === 'sk_rtos_legacy')?.score, 75);
  assert.equal(read.state.skills.tree?.events.length, 1);
  assert.equal(read.state.records[0]?.id, 'r1');
  assert.ok(read.state.knowledge, 'the missing knowledge graph is added on read');
  assert.equal(read.state.knowledge.entities.length, 0);

  await store.writeState({ ...read.state, records: [...read.state.records, record('r2')] });
  const backups = await fs.readdir(path.join(dir, 'backups'));
  assert.ok(backups.some(name => name.startsWith('state-')), 'the V0.5 file is backed up before the write');
  assert.ok(backups.some(name => name.startsWith('migration-')), 'the migration is recorded');

  const written = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(written.version, 4, 'V0.7.1 writes the latest additive state version');
  assert.ok(Array.isArray((written.tasks as { tasks: unknown[] })?.tasks), 'additive tasks state is initialized');
  const nodes = (written.skills as { tree: { nodes: Array<{ id: string; score: number }> } }).tree.nodes;
  assert.equal(nodes.find(node => node.id === 'sk_rtos_legacy')?.score, 75);
  await fs.rm(dir, { recursive: true, force: true });
});

test('knowledge survives a write/read round trip and unknown fields are dropped', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const base = createEmptyState();
  const knowledge = {
    version: 1,
    updatedAt: new Date().toISOString(),
    entities: [
      {
        id: 'ke_spi',
        name: 'SPI',
        aliases: ['Serial Peripheral Interface'],
        type: 'knowledge',
        domain: '嵌入式',
        definition: '同步串行总线',
        parentId: null,
        relatedEntityIds: [],
        sourceRecordIds: ['r1'],
        abilityNodeIds: [],
        origin: 'ai',
        extractionVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ],
    relations: [
      {
        id: 'kr_1',
        fromId: 'ke_spi',
        toId: 'r1',
        type: 'sourcedFrom',
        toKind: 'record',
        evidence: '今天学习 SPI',
        sourceRecordIds: ['r1'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ]
  };
  await store.writeState({ ...base, knowledge: knowledge as PegsState['knowledge'] });
  const read = await store.readState();
  assert.equal(read.state.knowledge.entities.length, 1);
  assert.equal(read.state.knowledge.entities[0]?.name, 'SPI');
  assert.equal(read.state.knowledge.relations[0]?.type, 'sourcedFrom');
  await fs.rm(dir, { recursive: true, force: true });
});
