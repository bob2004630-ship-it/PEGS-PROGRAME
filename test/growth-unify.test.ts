/**
 * PEGS V0.6.2 · unified intake tests
 *
 * The growth log is now the only place a report is submitted. These tests pin the
 * storage contract (long text is kept, never silently cut), source detection and
 * the server-side chunker that lets a long report reach the model in full.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GROWTH_CONTENT_MAX_LENGTH,
  detectGrowthSource,
  normalizeGrowthContent,
  sanitizeGrowthRecord,
  validateGrowthContent
} from '../src/growth-store.js';
import {
  splitAnalysisChunks,
  normalizeAnalysisPayload,
  GROWTH_ANALYSIS_CHUNK_CHARS
} from '../server/growth-ai.js';
import { SKILL_REPORT_MAX_CHARS } from '../src/skill-tree-store.js';

test('growth storage accepts a full-length AI report and rejects only past the limit', () => {
  assert.equal(GROWTH_CONTENT_MAX_LENGTH, 20_000);
  assert.equal(SKILL_REPORT_MAX_CHARS, 20_000);

  const long = `# 能力评估报告\n\n${'SPI 时序与状态机实践。'.repeat(1200)}`;
  assert.ok(long.length > 12_000 && long.length < GROWTH_CONTENT_MAX_LENGTH);
  assert.deepEqual(validateGrowthContent(long), { ok: true });

  const tooLong = '字'.repeat(GROWTH_CONTENT_MAX_LENGTH + 1);
  assert.deepEqual(validateGrowthContent(tooLong), { ok: false, reason: 'too-long' });
});

test('sanitize keeps long content, title, date and source verbatim', () => {
  const content = `${'长报告内容。'.repeat(1500)}`;
  const record = sanitizeGrowthRecord({
    id: 'gr_long',
    content,
    category: 'learning',
    createdAt: '2026-11-19T08:30:00.000Z',
    title: 'DeepSeek 能力评估',
    source: 'ai-report',
    date: '2026-11-18'
  });
  assert.ok(record);
  assert.equal(record.content.length, normalizeGrowthContent(content).length);
  assert.equal(record.title, 'DeepSeek 能力评估');
  assert.equal(record.source, 'ai-report');
  assert.equal(record.date, '2026-11-18');
});

test('legacy records gain an inferred source but keep their id and content', () => {
  const record = sanitizeGrowthRecord({
    id: 'gr_legacy',
    content: '今天学习了 SPI 的 CPOL 和 CPHA，并写了驱动。',
    category: 'learning',
    createdAt: '2026-06-01T02:00:00.000Z'
  });
  assert.ok(record);
  assert.equal(record.id, 'gr_legacy');
  assert.equal(record.source, 'learning');
  assert.equal(record.date, '2026-06-01');
  assert.equal(record.title, undefined);
});

test('source detection separates AI reports from notes and prose', () => {
  const aiReport = [
    '综合能力评估报告',
    '总分：82 / 100',
    '优势：嵌入式驱动开发、调试',
    '待提升：英语听力',
    '技能等级：SPI 75，C 语言 85'
  ].join('\n');
  assert.equal(detectGrowthSource(aiReport), 'ai-report');

  const note = ['# SPI 学习笔记', '', '- CPOL 决定空闲电平', '- CPHA 决定采样边沿', '- 需要配置时钟', '- 注意片选'].join('\n');
  assert.equal(detectGrowthSource(note), 'other');
  assert.equal(detectGrowthSource('随便写点', 'notes.md'), 'other');

  assert.equal(detectGrowthSource('今天复习了指针和状态机，写了一个小例子。'), 'learning');
});

test('the analysis chunker covers a long report without dropping the tail', () => {
  const paragraph = '这一段描述了 SPI 模式配置与调试过程，包含 CPOL、CPHA、时钟分频和示波器验证。';
  const content = Array.from({ length: 900 }, () => paragraph).join('\n\n');
  assert.ok(content.length > GROWTH_ANALYSIS_CHUNK_CHARS * 2);

  const chunks = splitAnalysisChunks(content);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0);
    assert.ok(chunk.length <= GROWTH_ANALYSIS_CHUNK_CHARS);
  }
  assert.ok(chunks.join('').includes('示波器验证'));
  const coverage = chunks.join('').length;
  assert.ok(coverage >= content.replace(/\s+/g, '').length * 0.9);
});

test('a report that already fits is a single chunk', () => {
  const content = '短记录：今天学习了 SPI。';
  assert.deepEqual(splitAnalysisChunks(content), [content]);
});

test('a quiet chunk is allowed while a whole single-call answer must still have findings', () => {
  const meta = { model: 'test', provider: 'test' };
  const empty = normalizeAnalysisPayload({ summary: '纯知识段落', findings: [] }, '内容', meta, { allowEmpty: true });
  assert.equal(empty.findings.length, 0);
  assert.equal(empty.summary, '纯知识段落');
  assert.throws(() => normalizeAnalysisPayload({ findings: [] }, '内容', meta));
});
