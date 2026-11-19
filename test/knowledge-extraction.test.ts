import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KNOWLEDGE_EXTRACTION_MAX_CHARS,
  normalizeKnowledgeExtraction,
  splitKnowledgeChunks
} from '../server/knowledge-extraction.js';
import { KNOWLEDGE_EXTRACTION_VERSION } from '../shared/knowledge.js';

test('a model answer is normalised into typed entities', () => {
  const result = normalizeKnowledgeExtraction({
    summary: '  SPI 学习  ',
    entities: [
      {
        name: ' SPI ',
        aliases: ['Serial Peripheral Interface', 'spi', ''],
        type: '知识点',
        domain: ' 嵌入式 ',
        definition: '一种同步串行总线。',
        parentPath: ['嵌入式', 'SPI', '通信协议'],
        relatedTo: ['I2C'],
        prerequisites: [],
        abilities: ['SPI 驱动开发'],
        evidenceQuote: '今天学习 SPI'
      },
      { name: 'CPOL', type: '概念', domain: '嵌入式', parentPath: ['嵌入式', '通信协议', 'SPI'] },
      { name: '' },
      'not an object'
    ]
  });

  assert.equal(result.extractionVersion, KNOWLEDGE_EXTRACTION_VERSION);
  assert.equal(result.summary, 'SPI 学习');
  assert.equal(result.entities.length, 2);
  const [spi, cpol] = result.entities;
  assert.ok(spi && cpol);
  assert.equal(spi.name, 'SPI');
  assert.equal(spi.type, 'knowledge');
  assert.deepEqual(spi.aliases, ['Serial Peripheral Interface'], 'duplicate and self aliases are removed');
  assert.equal(spi.domain, '嵌入式');
  assert.deepEqual(spi.parentPath, ['嵌入式', '通信协议'], 'the entity never parents itself');
  assert.deepEqual(spi.abilities, ['SPI 驱动开发']);
  assert.equal(cpol.type, 'concept');
});

test('zero entities is a valid answer, a missing array is not', () => {
  const empty = normalizeKnowledgeExtraction({ summary: '一段读书感想', entities: [] });
  assert.equal(empty.entities.length, 0);
  assert.equal(empty.summary, '一段读书感想');

  assert.throws(() => normalizeKnowledgeExtraction({ summary: 'x' }), /entities array/i);
  assert.throws(() => normalizeKnowledgeExtraction('nope'), /not a JSON object/i);
});

test('entities are de-duplicated inside one answer', () => {
  const result = normalizeKnowledgeExtraction({
    entities: [
      { name: 'SPI', type: 'knowledge', domain: '嵌入式', parentPath: [], aliases: ['SPI 总线'] },
      { name: 'spi', type: 'knowledge', domain: '嵌入式', parentPath: [], aliases: ['串行外设接口'], relatedTo: ['I2C'] }
    ]
  });
  assert.equal(result.entities.length, 1);
  assert.ok(result.entities[0]?.aliases.includes('SPI 总线'));
  assert.ok(result.entities[0]?.aliases.includes('串行外设接口'));
  assert.deepEqual(result.entities[0]?.relatedTo, ['I2C']);
});

test('long text is chunked by paragraph and no paragraph is dropped', () => {
  const paragraph = '嵌入式通信协议学习记录。'.repeat(120); // ~1,320 chars
  const text = Array.from({ length: 8 }, (_, index) => `P${index}${paragraph}`).join('\n\n');
  const chunks = splitKnowledgeChunks(text);
  assert.ok(chunks.length > 1, 'a long record is analysed in several passes');
  const joined = chunks.join('\n\n');
  for (let index = 0; index < 8; index += 1) {
    assert.ok(joined.includes(`P${index}`), `paragraph ${index} survives chunking`);
  }
});

test('one oversized paragraph is split instead of truncated', () => {
  const paragraph = 'a'.repeat(KNOWLEDGE_EXTRACTION_MAX_CHARS - 5);
  const chunks = splitKnowledgeChunks(paragraph);
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join('').length, paragraph.length);
});

test('chunking is bounded so one record cannot fan out into endless calls', () => {
  const text = 'x'.repeat(KNOWLEDGE_EXTRACTION_MAX_CHARS);
  const chunks = splitKnowledgeChunks(text, 1_000, 4);
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0]?.length, 1_000);
});
