import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJsonObject, normalizeAnalysisPayload, normalizeSkillKey, resolveGrowthAiConfig } from '../server/growth-ai.js';
import { GROWTH_ANALYSIS_RESULT_VERSION } from '../shared/growth-analysis.js';

const record = '今天用 FastAPI 写了两个异步接口，并补充了 12 个 pytest 集成测试，覆盖率从 54% 提升到 78%。';

function withEnv<T>(patch: Record<string, string | undefined>, run: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('model answers wrapped in fences or prose still parse', () => {
  const fenced = extractJsonObject('```json\n{"summary":"ok","findings":[]}\n```');
  assert.deepEqual(fenced, { summary: 'ok', findings: [] });
  const chatty = extractJsonObject('Sure. Here is the JSON:\n{"summary":"ok","findings":[]}\nHope it helps.');
  assert.deepEqual(chatty, { summary: 'ok', findings: [] });
  assert.throws(() => extractJsonObject('no json here'), /not valid JSON/);
  assert.throws(() => extractJsonObject('   '), /empty response/);
});

test('skill keys map onto the existing DevTree nodes', () => {
  assert.equal(normalizeSkillKey('POSTGRES'), 'database');
  assert.equal(normalizeSkillKey('pytest'), 'testing');
  assert.equal(normalizeSkillKey('fastapi'), 'fastapi');
  assert.equal(normalizeSkillKey('javascript'), null);
  assert.equal(normalizeSkillKey(null), null);
});

test('findings are normalised, trimmed and quote-checked against the record', () => {
  const payload = normalizeAnalysisPayload(
    {
      summary: '  FastAPI testing evidence  ',
      findings: [
        {
          name: '  FastAPI 异步接口  ',
          skill: 'FastAPI',
          domain: ' Backend ',
          knowledgePoints: ['async def', 'DI', 'async def'],
          activityType: '实践',
          evidenceQuote: '补充了 12 个 pytest 集成测试',
          evidenceType: '成果',
          sufficiency: '充分',
          sufficiencyNote: '有具体数量与覆盖率变化',
          needsVerification: 'true',
          verificationHint: '查看覆盖率报告'
        },
        {
          name: '不存在的技能',
          evidenceQuote: '重构了整个微服务架构',
          activityType: 'learning'
        },
        { name: '   ' }
      ]
    },
    record,
    { model: 'test-model', provider: 'ollama' }
  );

  assert.equal(payload.resultVersion, GROWTH_ANALYSIS_RESULT_VERSION);
  assert.equal(payload.model, 'test-model');
  assert.equal(payload.summary, 'FastAPI testing evidence');
  assert.equal(payload.findings.length, 2, 'nameless findings are dropped');

  const [testing, unverified] = payload.findings;
  assert.ok(testing && unverified);
  assert.equal(testing.id, 'f1');
  assert.equal(testing.name, 'FastAPI 异步接口');
  assert.equal(testing.skillKey, 'fastapi');
  assert.equal(testing.activityType, 'practice');
  assert.equal(testing.evidenceType, 'artifact');
  assert.equal(testing.sufficiency, 'strong');
  assert.equal(testing.needsVerification, true);
  assert.equal(testing.quoteVerified, true);
  assert.deepEqual(testing.knowledgePoints, ['async def', 'DI'], 'duplicates removed');

  assert.equal(unverified.quoteVerified, false, 'fabricated quotes are flagged, not trusted');
  assert.equal(unverified.activityType, 'learning');
  assert.equal(unverified.sufficiency, 'weak', 'missing sufficiency degrades to weak');
});

test('model output without any usable finding is rejected instead of stored', () => {
  assert.throws(() => normalizeAnalysisPayload({ summary: 'x', findings: [] }, record, { model: 'm', provider: 'ollama' }), /no skill findings/);
  assert.throws(() => normalizeAnalysisPayload({ summary: 'x', findings: [{ name: '' }] }, record, { model: 'm', provider: 'ollama' }), /usable skill name/);
  assert.throws(() => normalizeAnalysisPayload('nope', record, { model: 'm', provider: 'ollama' }), /not a JSON object/);
});

test('AI configuration resolves from env, settings and reports a clear unconfigured state', () => {
  withEnv(
    {
      PEGS_AI_PROVIDER: 'ollama',
      PEGS_AI_BASE_URL: 'http://127.0.0.1:12345',
      PEGS_AI_MODEL: 'stub-model',
      PEGS_AI_API_KEY: undefined,
      OLLAMA_ENABLED: undefined,
      OLLAMA_URL: undefined
    },
    () => {
      const { config } = resolveGrowthAiConfig(null);
      assert.equal(config?.model, 'stub-model');
      assert.equal(config?.source, 'env');
      assert.equal(config?.provider, 'ollama');
    }
  );

  withEnv({ PEGS_AI_PROVIDER: 'ollama', PEGS_AI_BASE_URL: 'http://169.254.169.254/latest', PEGS_AI_MODEL: 'x' }, () => {
    const { config, reason } = resolveGrowthAiConfig(null);
    assert.equal(config, null);
    assert.match(reason ?? '', /not allowed/);
  });

  const settings = resolveGrowthAiConfig({ provider: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', apiKey: 'k' });
  assert.equal(settings.config?.source, 'settings');
  assert.equal(settings.config?.model, 'gpt-x');
});
