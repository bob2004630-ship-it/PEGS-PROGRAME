import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { handleApiRequest } from '../server/api.js';
import { PegsFileStore } from '../server/pegs-store.js';
import { getGrowthRecordDetail, queryGrowthArchive } from '../shared/growth-archive.js';
import { mergePegsState } from '../shared/pegs-merge.js';
import { sanitizeGrowthRecord } from '../src/growth-store.js';
import { GROWTH_ANALYSIS_RESULT_VERSION, type GrowthAnalysis } from '../shared/growth-analysis.js';
import { KNOWLEDGE_EXTRACTION_VERSION, createEmptyKnowledge } from '../shared/knowledge.js';
import { createEmptyState, type PegsRecord, type PegsState } from '../shared/pegs-state.js';
import { SKILL_RUBRIC_VERSION } from '../shared/skill-rubric.js';
import { SKILL_TREE_VERSION } from '../shared/skill-tree.js';

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pegs-growth-archive-'));
}

async function invokeApi(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []) as unknown as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = { host: '127.0.0.1:5174', ...headers };
  (req as unknown as { socket: { remoteAddress: string } }).socket = { remoteAddress: '127.0.0.1' };

  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    setHeader() {},
    end(chunk?: string | Buffer) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return this;
    }
  } as unknown as ServerResponse;

  await handleApiRequest(req, res);
  const text = Buffer.concat(chunks).toString('utf8');
  return { status, json: text ? JSON.parse(text) : null };
}

function makeRichArchiveState(): PegsState {
  const state = createEmptyState();
  const r1: PegsRecord = {
    id: 'rec_dma_2024',
    title: 'STM32 DMA 环形缓冲实验',
    content: '在 STM32H743 上配置 SPI DMA 环形接收缓冲并排查 Cache 一致性。',
    category: 'project',
    source: 'learning',
    date: '2024-03-15',
    occurredAt: '2024-03-15T10:00:00.000Z',
    createdAt: '2026-11-20T09:00:00.000Z',
    tags: ['STM32', 'DMA', '嵌入式']
  };
  const r2: PegsRecord = {
    id: 'rec_pg_2025',
    title: 'PostgreSQL 索引调优笔记',
    content: '分析复合 B-Tree 索引列顺序对慢查询执行计划的影响。',
    category: 'learning',
    source: 'learning',
    date: '2025-07-08',
    occurredAt: '2025-07-08T08:00:00.000Z',
    createdAt: '2025-07-08T12:30:00.000Z',
    tags: ['PostgreSQL', '数据库']
  };
  const r3: PegsRecord = {
    id: 'rec_old_archived',
    title: '2023 年度学习复盘',
    content: '整理 2023 年在英语听力训练与异步 Python 方面的阶段性产出。',
    category: 'work',
    source: 'other',
    date: '2023-12-20',
    occurredAt: '2023-12-20T14:00:00.000Z',
    createdAt: '2023-12-21T08:00:00.000Z',
    archivedAt: '2024-01-05T00:00:00.000Z',
    updatedAt: '2024-01-05T00:00:00.000Z',
    tags: ['复盘']
  };

  const analysis1: GrowthAnalysis = {
    id: 'anl_dma_1',
    recordId: r1.id,
    resultVersion: GROWTH_ANALYSIS_RESULT_VERSION,
    model: 'test-model',
    provider: 'test',
    analyzedAt: '2026-11-20T09:05:00.000Z',
    summary: '掌握 DMA 环形接收与 DCache 清理流程',
    findings: [
      {
        id: 'f_dma_confirmed',
        name: 'DMA 双缓冲与 Cache 对齐',
        skillKey: null,
        domain: '嵌入式',
        knowledgePoints: ['DCache Clean/Invalidate', 'SPI DMA'],
        activityType: 'practice',
        evidenceQuote: 'SPI DMA 环形接收缓冲',
        evidenceType: 'practice',
        sufficiency: 'strong',
        sufficiencyNote: '包含具体外设与异常排查过程',
        needsVerification: false,
        verificationHint: '',
        quoteVerified: true
      },
      {
        id: 'f_dma_rejected',
        name: '未确认干扰项XYZ',
        skillKey: null,
        domain: '其他',
        knowledgePoints: ['UnconfirmedTokenOnly'],
        activityType: 'other',
        evidenceQuote: '排查 Cache 一致性',
        evidenceType: 'other',
        sufficiency: 'weak',
        sufficiencyNote: '测试驳回项',
        needsVerification: true,
        verificationHint: '',
        quoteVerified: true
      }
    ],
    decisions: [
      {
        findingId: 'f_dma_confirmed',
        decision: 'confirmed',
        editedName: 'DMA 环形缓冲与内存一致性',
        decidedAt: '2026-11-20T09:06:00.000Z'
      },
      {
        findingId: 'f_dma_rejected',
        decision: 'rejected',
        decidedAt: '2026-11-20T09:06:30.000Z'
      }
    ],
    recordSnapshot: {
      content: r1.content,
      category: r1.category,
      createdAt: r1.createdAt
    }
  };

  const knowledge = createEmptyKnowledge();
  knowledge.entities.push({
    id: 'ke_dcache',
    name: 'Cache 一致性维护',
    aliases: ['DCache Clean'],
    type: 'concept',
    domain: '嵌入式',
    definition: 'DMA 与 CPU 共享内存时的缓存维护机制',
    parentId: null,
    relatedEntityIds: [],
    sourceRecordIds: [r1.id],
    abilityNodeIds: ['sk_embedded_driver'],
    origin: 'ai',
    extractionVersion: KNOWLEDGE_EXTRACTION_VERSION,
    createdAt: '2026-11-20T09:06:00.000Z',
    updatedAt: '2026-11-20T09:06:00.000Z'
  });

  state.records = [r1, r2, r3];
  state.analyses = [analysis1];
  state.knowledge = knowledge;
  state.skills = {
    tree: {
      version: SKILL_TREE_VERSION,
      rubricVersion: SKILL_RUBRIC_VERSION,
      nodes: [
        {
          id: 'sk_embedded_driver',
          name: '外设驱动与内存排查',
          aliases: [],
          domain: '嵌入式',
          parentId: null,
          score: 60,
          placeholder: false,
          rubricVersion: SKILL_RUBRIC_VERSION,
          sources: ['rep_for_r1'],
          origin: 'ai',
          kind: 'skill',
          createdAt: '2026-11-20T09:06:00.000Z',
          updatedAt: '2026-11-20T09:06:00.000Z'
        }
      ],
      events: [],
      updatedAt: '2026-11-20T09:06:00.000Z'
    },
    reports: [
      {
        id: 'rep_for_r1',
        kind: 'growth-record',
        title: r1.title ?? '',
        content: r1.content,
        createdAt: r1.createdAt,
        status: 'analyzed',
        sourceRef: r1.id,
        skillCount: 1,
        createdNodes: 1,
        updatedNodes: 0,
        rubricVersion: SKILL_RUBRIC_VERSION
      }
    ],
    snapshots: []
  };
  return state;
}

test('empty state returns safe empty page result and null detail', () => {
  const empty = createEmptyState();
  const page = queryGrowthArchive(empty, { archive: 'recent', page: 1, pageSize: 20 });
  assert.equal(page.items.length, 0);
  assert.equal(page.total, 0);
  assert.equal(page.page, 1);
  assert.equal(page.totalPages, 1);
  assert.deepEqual(page.archiveCounts, { recent: 0, archived: 0, all: 0 });
  assert.deepEqual(page.availableYears, []);
  assert.equal(getGrowthRecordDetail(empty, 'missing'), null);
});

test('distinguishes occurredAt vs createdAt, supports combined search and knowledge/AI indexing', () => {
  const state = makeRichArchiveState();

  // r1 occurred in 2024-03-15, created in 2026-11-20
  const byOccurred2024 = queryGrowthArchive(state, {
    archive: 'recent',
    dateField: 'occurred',
    year: '2024',
    month: '03'
  });
  assert.equal(byOccurred2024.items.length, 1);
  assert.equal(byOccurred2024.items[0]?.recordId, 'rec_dma_2024');

  const byCreated2024 = queryGrowthArchive(state, {
    archive: 'recent',
    dateField: 'created',
    year: '2024'
  });
  assert.equal(byCreated2024.items.length, 0);

  const byCreated2026 = queryGrowthArchive(state, {
    archive: 'recent',
    dateField: 'created',
    from: '2026-11-01',
    to: '2026-11-30'
  });
  assert.equal(byCreated2026.items.length, 1);
  assert.equal(byCreated2026.items[0]?.recordId, 'rec_dma_2024');

  // Keyword search matches confirmed knowledge point ("DCache Clean/Invalidate") & edited confirmed name & linked entity alias
  const byConfirmedPoint = queryGrowthArchive(state, { archive: 'all', q: 'DCache Clean/Invalidate' });
  assert.equal(byConfirmedPoint.items.length, 1);
  assert.equal(byConfirmedPoint.items[0]?.recordId, 'rec_dma_2024');

  // Rejected finding tokens are NOT indexed as confirmed knowledge points
  const byRejectedPoint = queryGrowthArchive(state, { archive: 'all', q: 'UnconfirmedTokenOnly' });
  assert.equal(byRejectedPoint.items.length, 0);

  // Archive scope filtering + custom range
  const archivedOnly = queryGrowthArchive(state, { archive: 'archived', year: '2023' });
  assert.equal(archivedOnly.items.length, 1);
  assert.equal(archivedOnly.items[0]?.recordId, 'rec_old_archived');

  // Detail modal data returns linked knowledge, linked skills, and original AI analysis
  const detail = getGrowthRecordDetail(state, 'rec_dma_2024');
  assert.ok(detail);
  assert.equal(detail.linkedKnowledge.length, 1);
  assert.equal(detail.linkedKnowledge[0]?.id, 'ke_dcache');
  assert.equal(detail.linkedSkills.length, 1);
  assert.equal(detail.linkedSkills[0]?.id, 'sk_embedded_driver');
  assert.equal(detail.analysis?.decisions.length, 2);
});

test('supports 3,200+ cross-year records, pagination boundaries, and fast query + disk persistence', async () => {
  const dir = await tempDir();
  const store = new PegsFileStore(dir);
  const state = createEmptyState();
  const totalCount = 3200;
  const years = [2023, 2024, 2025, 2026] as const;

  for (let i = 0; i < totalCount; i += 1) {
    const year = years[i % years.length]!;
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    const date = `${year}-${month}-${day}`;
    const archivedAt = i % 5 === 0 ? `${year}-12-31T00:00:00.000Z` : null;
    const isDmaTarget = i % 40 === 2 || i % 101 === 0;
    state.records.push({
      id: `rec_perf_${i}`,
      title: isDmaTarget ? `DMA 性能基准记录 #${i}` : `常规成长日志 #${i}`,
      content: isDmaTarget ? `第 ${i} 条跨年度 SPI DMA 调试与吞吐验证笔记。` : `日常学习打卡条目 ${i}。`,
      category: i % 2 === 0 ? 'learning' : 'project',
      source: 'learning',
      date,
      occurredAt: `${date}T10:00:00.000Z`,
      createdAt: `2026-11-${String((i % 20) + 1).padStart(2, '0')}T12:00:00.000Z`,
      tags: isDmaTarget ? ['DMA', '基准测试'] : ['日志'],
      archivedAt,
      updatedAt: archivedAt ?? undefined
    });
  }

  const startedWrite = performance.now();
  await store.writeState(state);
  const loaded = await store.readState();
  const ioMs = performance.now() - startedWrite;
  assert.equal(loaded.status, 'ok');
  assert.equal(loaded.state.records.length, totalCount);

  const startedQuery = performance.now();
  const page1 = queryGrowthArchive(loaded.state, {
    archive: 'recent',
    page: 1,
    pageSize: 20
  });
  const queryMs = performance.now() - startedQuery;

  // 3200 * 4/5 = 2560 active recent records; 3200 * 1/5 = 640 archived
  assert.equal(page1.archiveCounts.all, 3200);
  assert.equal(page1.archiveCounts.recent, 2560);
  assert.equal(page1.archiveCounts.archived, 640);
  assert.equal(page1.items.length, 20);
  assert.equal(page1.pageSize, 20);
  assert.equal(page1.totalPages, 128);
  assert.deepEqual(page1.availableYears, ['2026', '2025', '2024', '2023']);
  assert.ok(queryMs < 500, `Expected query across 3200 records to be fast (<500ms), got ${queryMs.toFixed(1)}ms`);

  // Switching to 50/page and requesting an out-of-range page clamps cleanly
  const pageClamped = queryGrowthArchive(loaded.state, {
    archive: 'recent',
    page: 999,
    pageSize: 50
  });
  assert.equal(pageClamped.pageSize, 50);
  assert.equal(pageClamped.totalPages, 52);
  assert.equal(pageClamped.page, 52);
  assert.equal(pageClamped.items.length, 10); // 2560 - 51*50 = 10

  // Combined filter across archived + year + keyword
  const archivedHit = queryGrowthArchive(loaded.state, {
    archive: 'archived',
    year: '2025',
    q: 'SPI DMA 吞吐'
  });
  assert.ok(archivedHit.total > 0);
  assert.ok(archivedHit.items.every(item => item.archivedAt !== null && item.occurredDate.startsWith('2025-')));

  // Clean up temp store; also sanity check IO stayed bounded
  assert.ok(ioMs < 10_000, `Disk write/read roundtrip took ${ioMs.toFixed(1)}ms`);
  await fs.rm(dir, { recursive: true, force: true });
});

test('HTTP archive API supports server-side pagination, detail view, archive/restore with revision check, and does not mutate knowledge/skills', async () => {
  const dir = await tempDir();
  const previousEnv = process.env.PEGS_DATA_DIR;
  process.env.PEGS_DATA_DIR = dir;

  try {
    const store = new PegsFileStore(dir);
    const seed = makeRichArchiveState();
    await store.writeState(seed);

    // Server-side paged list defaults to 20/page & recent scope
    const listRes = await invokeApi('GET', '/api/pegs/records?paged=1&archive=recent&page=1&pageSize=20');
    assert.equal(listRes.status, 200);
    const listJson = listRes.json as {
      revision: number;
      items: Array<{ recordId: string }>;
      total: number;
      archiveCounts: { recent: number; archived: number; all: number };
    };
    assert.equal(listJson.total, 2);
    assert.deepEqual(listJson.archiveCounts, { recent: 2, archived: 1, all: 3 });

    // Backwards-compatible non-paged GET /api/pegs/records still works
    const legacyRes = await invokeApi('GET', '/api/pegs/records');
    assert.equal(legacyRes.status, 200);
    const legacyJson = legacyRes.json as { records: PegsRecord[]; revision: number };
    assert.equal(legacyJson.records.length, 3);

    // Missing x-pegs-revision rejected with 428
    const noRev = await invokeApi(
      'POST',
      '/api/pegs/records/archive',
      { 'content-type': 'application/json' },
      { id: 'rec_dma_2024', archived: true }
    );
    assert.equal(noRev.status, 428);

    // Archive rec_dma_2024 with valid revision
    const archiveRes = await invokeApi(
      'POST',
      '/api/pegs/records/archive',
      { 'content-type': 'application/json', 'x-pegs-revision': String(listJson.revision) },
      { id: 'rec_dma_2024', archived: true }
    );
    assert.equal(archiveRes.status, 200);
    const archiveJson = archiveRes.json as { revision: number; record: PegsRecord };
    assert.ok(archiveJson.record.archivedAt);

    // Reloaded query reflects archive move AND preserves content/AI/knowledge/skills untouched
    const afterArchiveList = await invokeApi('GET', '/api/pegs/records?paged=1&archive=archived&q=DMA');
    assert.equal(afterArchiveList.status, 200);
    const afterJson = afterArchiveList.json as { total: number; items: Array<{ recordId: string }> };
    assert.equal(afterJson.total, 1);
    assert.equal(afterJson.items[0]?.recordId, 'rec_dma_2024');

    const detailRes = await invokeApi('GET', '/api/pegs/records/detail?id=rec_dma_2024');
    assert.equal(detailRes.status, 200);
    const detailJson = detailRes.json as {
      revision: number;
      item: { content: string; archivedAt: string | null };
      linkedKnowledge: Array<{ id: string }>;
      linkedSkills: Array<{ id: string }>;
      analysis: GrowthAnalysis | null;
    };
    assert.ok(detailJson.item.archivedAt);
    assert.equal(detailJson.linkedKnowledge[0]?.id, 'ke_dcache');
    assert.equal(detailJson.linkedSkills[0]?.id, 'sk_embedded_driver');
    assert.equal(detailJson.analysis?.decisions[0]?.decision, 'confirmed');

    // Knowledge & skill entities on disk stayed intact
    const reloaded = await store.readState();
    assert.equal(reloaded.state.knowledge.entities.length, 1);
    assert.equal(reloaded.state.skills.tree?.nodes.length, 1);
    assert.equal(reloaded.state.analyses.length, 1);

    // Restore rec_dma_2024
    const restoreRes = await invokeApi(
      'POST',
      '/api/pegs/records/archive',
      { 'content-type': 'application/json', 'x-pegs-revision': String(archiveJson.revision) },
      { id: 'rec_dma_2024', archived: false }
    );
    assert.equal(restoreRes.status, 200);
    const restoredList = await invokeApi('GET', '/api/pegs/records?paged=1&archive=recent&page=1&pageSize=20');
    const restoredJson = restoredList.json as { total: number };
    assert.equal(restoredJson.total, 2);
  } finally {
    if (previousEnv === undefined) delete process.env.PEGS_DATA_DIR;
    else process.env.PEGS_DATA_DIR = previousEnv;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('local calendar backfill, special characters, pending/rejected AI filter, and stable pagination tie-breaking', () => {
  // Backfilling missing `date` on older records uses local calendar day instead of UTC slice
  const created = new Date(2026, 10, 25, 0, 15, 0); // 2026-11-25 00:15 local
  const sanitized = sanitizeGrowthRecord({
    id: 'rec_local_tz',
    content: 'C++/DMA [SPI] 特殊符号与中文检索验证',
    category: 'learning',
    createdAt: created.toISOString()
  });
  assert.ok(sanitized);
  assert.equal(sanitized.date, '2026-11-25');

  const state = createEmptyState();
  // 25 records with identical timestamp: stable ID tie-breaker prevents duplicates/skips across page boundary
  const sharedIso = '2025-06-15T08:00:00.000Z';
  for (let i = 0; i < 25; i += 1) {
    state.records.push({
      id: `rec_tie_${String(i).padStart(2, '0')}`,
      title: i === 7 ? 'C++/DMA [SPI] 驱动核验' : `同时间戳条目 #${i}`,
      content: i === 7 ? '验证 [SPI] 总线与 C++/DMA 缓冲区边界。' : `基础内容 ${i}`,
      category: 'learning',
      source: 'learning',
      date: '2025-06-15',
      occurredAt: sharedIso,
      createdAt: sharedIso
    });
  }
  // Pending & rejected findings must NOT pollute confirmed knowledge keyword search
  state.analyses.push({
    id: 'anl_tie_0',
    recordId: 'rec_tie_00',
    resultVersion: GROWTH_ANALYSIS_RESULT_VERSION,
    model: 'test',
    provider: 'test',
    analyzedAt: sharedIso,
    summary: 'summary',
    findings: [
      {
        id: 'f_pending',
        name: 'PendingOnlyCandidate',
        skillKey: null,
        domain: '待确认域',
        knowledgePoints: ['PendingSecretToken'],
        activityType: 'learning',
        evidenceQuote: '基础内容 0',
        evidenceType: 'learning',
        sufficiency: 'moderate',
        sufficiencyNote: '',
        needsVerification: false,
        verificationHint: '',
        quoteVerified: true
      }
    ],
    decisions: [{ findingId: 'f_pending', decision: 'pending' }],
    recordSnapshot: { content: '基础内容 0', category: 'learning', createdAt: sharedIso }
  });

  const p1 = queryGrowthArchive(state, { page: 1, pageSize: 20 });
  const p2 = queryGrowthArchive(state, { page: 2, pageSize: 20 });
  assert.equal(p1.items.length, 20);
  assert.equal(p2.items.length, 5);
  const allPagedIds = [...p1.items, ...p2.items].map(item => item.recordId);
  assert.equal(new Set(allPagedIds).size, 25);

  const specialHit = queryGrowthArchive(state, { q: 'C++/DMA [SPI]' });
  assert.equal(specialHit.items.length, 1);
  assert.equal(specialHit.items[0]?.recordId, 'rec_tie_07');

  const pendingHit = queryGrowthArchive(state, { q: 'PendingSecretToken' });
  assert.equal(pendingHit.items.length, 0);
});

test('incremental create/delete, ?summary=1 startup truncation, 409 conflict, idempotency, and multi-tab merge', async () => {
  const dir = await tempDir();
  const previousEnv = process.env.PEGS_DATA_DIR;
  process.env.PEGS_DATA_DIR = dir;

  try {
    const store = new PegsFileStore(dir);
    const seed = createEmptyState();
    for (let i = 0; i < 28; i += 1) {
      seed.records.push({
        id: `rec_seed_${String(i).padStart(2, '0')}`,
        content: `Seed content #${i}`,
        category: 'learning',
        date: '2025-01-10',
        createdAt: `2025-01-${String((i % 20) + 1).padStart(2, '0')}T08:00:00.000Z`
      });
    }
    await store.writeState(seed);

    // Startup ?summary=1 omits full array (>20) while returning exact counts
    const summaryRes = await invokeApi('GET', '/api/pegs/state?summary=1');
    assert.equal(summaryRes.status, 200);
    const summaryJson = summaryRes.json as {
      recordsOmitted: boolean;
      counts: { records: number };
      state: PegsState;
    };
    assert.equal(summaryJson.recordsOmitted, true);
    assert.equal(summaryJson.counts.records, 28);
    assert.equal(summaryJson.state.records.length, 20);

    // Incremental POST /api/pegs/records/create
    const newRec: PegsRecord = {
      id: 'rec_inc_1',
      title: '增量写入验证',
      content: '单条增量接口测试，不回传全量数据。',
      category: 'project',
      date: '2026-11-24',
      createdAt: '2026-11-24T10:00:00.000Z',
      tags: ['增量']
    };
    const createRes = await invokeApi(
      'POST',
      '/api/pegs/records/create',
      { 'content-type': 'application/json', 'x-pegs-revision': String(summaryJson.state.revision) },
      { record: newRec }
    );
    assert.equal(createRes.status, 201);
    const createJson = createRes.json as { revision: number; counts: { records: number }; duplicate: boolean };
    assert.equal(createJson.counts.records, 29);
    assert.equal(createJson.duplicate, false);

    // Duplicate retry with same id + updated revision is idempotent (no duplicate record)
    const dupRes = await invokeApi(
      'POST',
      '/api/pegs/records/create',
      { 'content-type': 'application/json', 'x-pegs-revision': String(createJson.revision) },
      { record: newRec }
    );
    assert.equal(dupRes.status, 200);
    const dupJson = dupRes.json as { revision: number; counts: { records: number }; duplicate: boolean };
    assert.equal(dupJson.counts.records, 29);
    assert.equal(dupJson.duplicate, true);

    // Stale revision rejected with 409
    const staleRes = await invokeApi(
      'POST',
      '/api/pegs/records/delete',
      { 'content-type': 'application/json', 'x-pegs-revision': String(summaryJson.state.revision) },
      { id: 'rec_inc_1' }
    );
    assert.equal(staleRes.status, 409);

    // Valid incremental delete removes record & records tombstone
    const delRes = await invokeApi(
      'POST',
      '/api/pegs/records/delete',
      { 'content-type': 'application/json', 'x-pegs-revision': String(dupJson.revision) },
      { id: 'rec_inc_1' }
    );
    assert.equal(delRes.status, 200);
    const delJson = delRes.json as { deleted: boolean; counts: { records: number } };
    assert.equal(delJson.deleted, true);
    assert.equal(delJson.counts.records, 28);

    // Concurrent multi-tab merge preserves newer archivedAt
    const tabA: PegsState = {
      ...createEmptyState(),
      records: [
        {
          id: 'rec_shared',
          content: 'Shared note',
          category: 'learning',
          createdAt: '2026-01-01T00:00:00.000Z',
          archivedAt: null,
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ]
    };
    const tabB: PegsState = {
      ...createEmptyState(),
      records: [
        {
          id: 'rec_shared',
          content: 'Shared note',
          category: 'learning',
          createdAt: '2026-01-01T00:00:00.000Z',
          archivedAt: '2026-02-01T00:00:00.000Z',
          updatedAt: '2026-02-01T00:00:00.000Z'
        }
      ]
    };
    const merged = mergePegsState(tabA, tabB, new Set());
    assert.equal(merged.records.length, 1);
    assert.equal(merged.records[0]?.archivedAt, '2026-02-01T00:00:00.000Z');
  } finally {
    if (previousEnv === undefined) delete process.env.PEGS_DATA_DIR;
    else process.env.PEGS_DATA_DIR = previousEnv;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('V3 legacy state upgrades cleanly and corrupt state recovers tags, dates, and archive status from backup', async () => {
  const dir = await tempDir();
  try {
    // Seed a legacy V3 state without occurredAt/tags/archivedAt/tasks
    const legacyV3 = {
      version: 3,
      revision: 4,
      updatedAt: '2024-06-01T10:00:00.000Z',
      records: [
        {
          id: 'rec_v3_old',
          content: 'V3 时代的历史学习记录',
          category: 'learning',
          createdAt: '2024-06-01T10:00:00.000Z'
        }
      ],
      analyses: [],
      goal: null,
      insights: [],
      skills: { tree: null, reports: [], snapshots: [] }
    };
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'state.json'), JSON.stringify(legacyV3), 'utf8');

    const store = new PegsFileStore(dir);
    const loadedV3 = await store.readState();
    assert.equal(loadedV3.status, 'ok');
    assert.equal(loadedV3.state.records.length, 1);
    assert.equal(loadedV3.state.records[0]?.date, '2024-06-01');

    // Add V0.7.3 archived + tagged record and trigger backup on subsequent write
    const nextState: PegsState = {
      ...loadedV3.state,
      records: [
        ...loadedV3.state.records,
        {
          id: 'rec_v73_arch',
          title: '待恢复归档记录',
          content: '包含标签、发生日期和归档时间。',
          category: 'project',
          date: '2023-11-11',
          occurredAt: '2023-11-11T09:00:00.000Z',
          createdAt: '2026-11-25T09:00:00.000Z',
          tags: ['归档', '备份验证'],
          archivedAt: '2026-11-25T10:00:00.000Z',
          updatedAt: '2026-11-25T10:00:00.000Z'
        }
      ]
    };
    await store.writeState(nextState);
    // Second write writes `nextState` into rolling backup before updating
    await store.writeState({ ...nextState, goal: { text: 'Backup checkpoint', updatedAt: new Date().toISOString() } });

    // Corrupt primary state.json and verify automatic recovery restores tags & archive state intact
    await fs.writeFile(store.statePath, '{corrupted_json', 'utf8');
    const recovered = await store.readState();
    assert.equal(recovered.status, 'recovered');
    assert.equal(recovered.state.records.length, 2);
    const arch = recovered.state.records.find(r => r.id === 'rec_v73_arch');
    assert.ok(arch);
    assert.deepEqual(arch.tags, ['归档', '备份验证']);
    assert.equal(arch.date, '2023-11-11');
    assert.equal(arch.archivedAt, '2026-11-25T10:00:00.000Z');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
