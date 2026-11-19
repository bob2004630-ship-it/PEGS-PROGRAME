import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGrowthInsight, normalizeInsightPayload } from '../server/growth-ai.js';
import {
  GROWTH_INSIGHT_MAX_CHARS,
  assessInsightSufficiency,
  normalizeGoalText,
  resolveInsightRecords,
  selectInsightContext,
  type InsightSourceRecord
} from '../shared/growth-insight.js';

const DAY = 86_400_000;
const now = new Date('2026-11-17T12:00:00.000Z');

function record(id: string, daysAgo: number, content: string): InsightSourceRecord {
  return { id, createdAt: new Date(now.getTime() - daysAgo * DAY).toISOString(), category: 'learning', content };
}

const three: InsightSourceRecord[] = [
  record('r1', 1, '跟着文档学习了 PostgreSQL 的索引原理，做了笔记。'),
  record('r2', 6, '给项目里的 FastAPI 服务补充了 12 个 pytest 集成测试，覆盖率从 54% 到 78%。'),
  record('r3', 12, '用 Python 重写了数据同步脚本，跑通了本地任务，还没上线。')
];

const meta = { model: 'stub-model', provider: 'ollama' as const };

/* ---------------- context selection ---------------- */

test('recent records inside the window are selected newest first', () => {
  const context = selectInsightContext(three, { now });
  assert.equal(context.selected.length, 3);
  assert.deepEqual(context.selected.map(item => item.id), ['r1', 'r2', 'r3']);
  assert.equal(context.scope.recordCount, 3);
  assert.equal(context.scope.windowDays, 30);
  assert.equal(context.spanDays, 11);
  assert.equal(context.sufficiency, 'limited', '3 records over 11 days is limited, not sufficient');
  assert.ok(context.scope.totalChars > 0);
});

test('records older than the window still produce a context when fewer than three are recent', () => {
  const old = [record('o1', 61, '旧记录一'), record('o2', 95, '旧记录二'), record('o3', 140, '旧记录三')];
  const context = selectInsightContext(old, { now });
  assert.equal(context.selected.length, 3, 'the window widens instead of returning an empty insight');
  assert.equal(context.sufficiency, 'limited', 'count and span both clear the floor, so trends are allowed');
});

test('a recent record keeps the older ones as comparable context', () => {
  const mixed = [record('new', 2, '最近一条'), record('a', 61, '旧一'), record('b', 70, '旧二'), record('c', 80, '旧三')];
  const context = selectInsightContext(mixed, { now });
  assert.deepEqual(context.selected.map(item => item.id), ['new', 'a', 'b', 'c'], 'newest first, never an isolated single record');
  assert.equal(context.spanDays, 78);
});

test('the character budget stops the selection instead of truncating a record', () => {
  const long = [
    record('a', 1, 'x'.repeat(600)),
    record('b', 2, 'y'.repeat(600)),
    record('c', 3, 'z'.repeat(600))
  ];
  const context = selectInsightContext(long, { now, maxChars: 1300 });
  assert.equal(context.selected.length, 2);
  assert.ok(context.scope.totalChars <= 1300);
  assert.equal(context.selected[0]?.content.length, 600, 'records are never cut in half');
});

test('sufficiency thresholds are explicit', () => {
  assert.equal(assessInsightSufficiency(three.slice(0, 1), 0), 'insufficient');
  assert.equal(assessInsightSufficiency(three, 6), 'insufficient', 'seven days of history is the floor for trends');
  assert.equal(assessInsightSufficiency(three, 7), 'limited');
  const six = Array.from({ length: 6 }, (_, index) => record(`s${index}`, index * 4, '记录'));
  assert.equal(assessInsightSufficiency(six, 20), 'limited', 'volume alone is not enough');
  const eight = Array.from({ length: 8 }, (_, index) => record(`m${index}`, index * 3, '记录'));
  assert.equal(assessInsightSufficiency(eight, 21), 'sufficient');
  assert.equal(assessInsightSufficiency(eight, 3), 'insufficient', 'eight records in three days still cannot show a trend');
});

test('goal text is trimmed and capped', () => {
  assert.equal(normalizeGoalText('  成为   后端工程师 '), '成为 后端工程师');
  assert.equal(normalizeGoalText(null), '');
  assert.equal(normalizeGoalText('a'.repeat(400)).length, 300);
});

/* ---------------- insight normalisation ---------------- */

const goodAnswer = {
  growthSummary: '这半个月你主要在补测试与数据库基础，脚本已经能跑但没有上线证据。',
  learnedTopics: [
    { name: 'PostgreSQL 索引', note: '按文档做了笔记，没有实际调优记录', recordIds: ['r1', 'ghost-record'] }
  ],
  practicedSkills: [
    { name: 'FastAPI 集成测试', skillKey: 'pytest', domain: '后端测试', basis: '产出', note: '12 个用例，覆盖率 54%→78%', recordIds: ['r2'] }
  ],
  growthDirection: ['后端工程质量', '数据库基础'],
  strengths: ['愿意补测试'],
  knowledgeGaps: ['缺少线上运行与观测证据'],
  trends: ['测试意识在增强'],
  nextActions: [
    { action: '把同步脚本部署到测试环境并记录一次真实运行', reason: 'r3 显示脚本只在本机跑过' },
    '为同步脚本补一个失败重试用例'
  ],
  goalAlignment: { goal: '成为架构师', alignment: '记录还不足以支撑这个判断', suggestions: ['先补齐部署与观测'] },
  referencedRecordIds: ['r2', 'r3', 'invented']
};

test('a usable answer is normalised, Chinese bases mapped and invented ids dropped', () => {
  const payload = normalizeInsightPayload(goodAnswer, { records: three, goal: '成为能独立交付的 Python 后端工程师' }, {
    ...meta,
    sufficiency: 'limited',
    spanDays: 11
  });

  assert.equal(payload.insight.practicedSkills[0]?.basis, 'artifact');
  assert.equal(payload.insight.practicedSkills[0]?.skillKey, 'testing', 'pytest maps onto the existing node');
  assert.deepEqual(payload.insight.learnedTopics[0]?.recordIds, ['r1'], 'unknown record ids are filtered');
  assert.deepEqual(payload.insight.referencedRecordIds, ['r2', 'r3']);
  assert.deepEqual(payload.inputRecordIds, ['r1', 'r2', 'r3']);
  assert.equal(payload.insight.nextActions.length, 2);
  assert.equal(payload.insight.nextActions[1]?.reason, '', 'a bare string action keeps an empty reason');
  assert.equal(payload.goalUsed, '成为能独立交付的 Python 后端工程师', 'the stored goal wins over the model echo');
  assert.equal(payload.insight.goalAlignment.goal, '成为能独立交付的 Python 后端工程师');
});

test('a goal the model invents is discarded when the user has none', () => {
  const payload = normalizeInsightPayload(goodAnswer, { records: three }, { ...meta, sufficiency: 'limited', spanDays: 11 });
  assert.equal(payload.goalUsed, null);
  assert.equal(payload.insight.goalAlignment.goal, null);
  assert.equal(payload.insight.goalAlignment.alignment.length > 0, true, 'the exploratory reading is still shown');
});

test('an answer that cites no record keeps an empty citation list', () => {
  const payload = normalizeInsightPayload(
    { ...goodAnswer, referencedRecordIds: ['ghost', 'other-ghost'] },
    { records: three },
    { ...meta, sufficiency: 'limited', spanDays: 11 }
  );
  assert.deepEqual(payload.insight.referencedRecordIds, [], 'input ids are not turned into fake citations');
  assert.deepEqual(payload.inputRecordIds, ['r1', 'r2', 'r3'], 'the audit trail still records what was sent');
});

test('trends are dropped when the history cannot support them', () => {
  const payload = normalizeInsightPayload(goodAnswer, { records: three, goal: '' }, {
    ...meta,
    sufficiency: 'insufficient',
    spanDays: 2
  });
  assert.deepEqual(payload.insight.trends, []);
  assert.equal(payload.sufficiency, 'insufficient');
});

test('an answer without a summary or without skills is rejected instead of stored', () => {
  assert.throws(
    () => normalizeInsightPayload({ ...goodAnswer, growthSummary: '   ' }, { records: three }, { ...meta, sufficiency: 'limited', spanDays: 11 }),
    /no growth summary/
  );
  assert.throws(
    () =>
      normalizeInsightPayload(
        { ...goodAnswer, learnedTopics: [], practicedSkills: [] },
        { records: three },
        { ...meta, sufficiency: 'limited', spanDays: 11 }
      ),
    /no topics or skills/
  );
  assert.throws(() => normalizeInsightPayload(null, { records: three }, { ...meta, sufficiency: 'limited', spanDays: 11 }), /not a JSON object/);
});

test('oversized lists are clamped and duplicates removed', () => {
  const payload = normalizeInsightPayload(
    {
      ...goodAnswer,
      practicedSkills: Array.from({ length: 14 }, (_, index) => ({ name: `skill-${index}`, basis: 'practiced' })),
      nextActions: [{ action: '同一件事' }, { action: '同一件事' }],
      knowledgeGaps: Array.from({ length: 12 }, (_, index) => `gap-${index}`)
    },
    { records: three },
    { ...meta, sufficiency: 'limited', spanDays: 11 }
  );
  assert.equal(payload.insight.practicedSkills.length, 8);
  assert.equal(payload.insight.nextActions.length, 1);
  assert.equal(payload.insight.knowledgeGaps.length, 5);
});

/* ---------------- guards ---------------- */

test('an insight run without records fails before any model call', async () => {
  await assert.rejects(
    () => analyzeGrowthInsight({ records: [] }, {
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'stub',
      timeoutMs: 1000,
      source: 'env'
    }),
    /No growth records/
  );
});

test('the shared character budget matches the server limit', () => {
  assert.equal(GROWTH_INSIGHT_MAX_CHARS, 12000);
});

/**
 * V0.6 regression: "saved a 5th record, pressed insight, only 4 were analysed".
 * The in-memory list could be one render behind the server/localStorage copy, so
 * the run must use the union of both lists, newest first.
 */
test('a record saved just before an insight run is never dropped', () => {
  const staleLocal = [record('r1', 1, 'one'), record('r2', 2, 'two'), record('r3', 3, 'three'), record('r4', 4, 'four')];
  const freshServer = [{ ...record('r5', 0, 'five — just saved') }, ...staleLocal];
  const merged = resolveInsightRecords(staleLocal, freshServer);
  assert.equal(merged.length, 5);
  assert.equal(merged[0]?.id, 'r5', 'the newest record leads the list');
  const context = selectInsightContext(merged, { now });
  assert.equal(context.scope.recordCount, 5);
  assert.ok(context.selected.some(item => item.id === 'r5'));
});

test('merging record lists removes duplicates and keeps the local text', () => {
  const local = [record('r1', 1, 'edited locally')];
  const remote = [record('r1', 1, 'older server copy'), record('r2', 2, 'server only')];
  const merged = resolveInsightRecords(local, remote);
  assert.equal(merged.length, 2);
  assert.equal(merged.find(item => item.id === 'r1')?.content, 'edited locally');
  assert.equal(merged.find(item => item.id === 'r2')?.content, 'server only');
});
