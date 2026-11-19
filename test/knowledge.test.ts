import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KNOWLEDGE_EXTRACTION_VERSION,
  applyKnowledgeExtraction,
  createEmptyKnowledge,
  deleteKnowledgeEntity,
  knowledgeEntityById,
  knowledgeEntityId,
  knowledgeStats,
  normalizeKnowledgeName,
  pruneKnowledgeRecord,
  sanitizeKnowledgeState,
  setKnowledgeParent,
  setKnowledgeType,
  type KnowledgeExtraction
} from '../shared/knowledge.js';

function extraction(entities: KnowledgeExtraction['entities'], summary = 'SPI session'): KnowledgeExtraction {
  return { summary, entities, extractionVersion: KNOWLEDGE_EXTRACTION_VERSION };
}

const spiEntity = (overrides: Partial<KnowledgeExtraction['entities'][number]> = {}): KnowledgeExtraction['entities'][number] => ({
  name: 'SPI',
  aliases: ['Serial Peripheral Interface'],
  type: 'knowledge',
  domain: '嵌入式',
  definition: '一种同步串行通信总线。',
  parentPath: ['嵌入式', '通信协议'],
  relatedTo: [],
  prerequisites: [],
  abilities: [],
  evidenceQuote: '今天学习 SPI',
  ...overrides
});

test('extraction builds a taxonomy, links sources and never scores anything', () => {
  const result = applyKnowledgeExtraction(createEmptyKnowledge(), extraction([spiEntity()]), {
    sourceRecordId: 'r1',
    at: '2026-11-17T10:00:00.000Z'
  });
  const state = result.state;
  const spi = state.entities.find(entity => entity.name === 'SPI');
  assert.ok(spi);
  assert.equal(spi.type, 'knowledge');
  assert.deepEqual(spi.sourceRecordIds, ['r1']);
  assert.equal(spi.abilityNodeIds.length, 0, 'knowledge never creates an ability');
  assert.equal(result.created.length, 1);

  const protocol = state.entities.find(entity => entity.name === '通信协议');
  assert.ok(protocol, 'the taxonomy chain is created');
  assert.equal(spi.parentId, protocol?.id);
  const root = state.entities.find(entity => entity.name === '嵌入式');
  assert.equal(protocol?.parentId, root?.id);

  const relation = state.relations.find(item => item.type === 'sourcedFrom');
  assert.equal(relation?.toId, 'r1');
  assert.equal(relation?.toKind, 'record');
});

test('relearning the same knowledge merges sources instead of duplicating nodes', () => {
  const first = applyKnowledgeExtraction(createEmptyKnowledge(), extraction([spiEntity()]), { sourceRecordId: 'r1' });
  const second = applyKnowledgeExtraction(first.state, extraction([spiEntity({ aliases: ['SPI 总线'] })]), { sourceRecordId: 'r2' });
  assert.equal(second.created.length, 0);
  assert.equal(second.state.entities.filter(entity => entity.name === 'SPI').length, 1);
  const spi = second.state.entities.find(entity => entity.name === 'SPI');
  assert.deepEqual(spi?.sourceRecordIds, ['r1', 'r2']);
  assert.ok(spi?.aliases.includes('SPI 总线'));
  assert.equal(second.state.relations.filter(item => item.type === 'sourcedFrom').length, 2);
});

test('the same name in another field or of another type stays a separate node', () => {
  const first = applyKnowledgeExtraction(createEmptyKnowledge(), extraction([spiEntity()]), { sourceRecordId: 'r1' });
  // "Python" the language and "Python" the pet are not the same thing.
  const language = extraction([
    { ...spiEntity(), name: 'Python', type: 'knowledge', domain: '编程语言', parentPath: [] }
  ]);
  const withLanguage = applyKnowledgeExtraction(first.state, language, { sourceRecordId: 'r2' });
  const pythonKnowledge = withLanguage.state.entities.find(entity => entity.name === 'Python' && entity.domain === '编程语言');
  assert.ok(pythonKnowledge);

  const pet = extraction([{ ...spiEntity(), name: 'Python', type: 'resource', domain: '宠物', parentPath: [] }]);
  const withPet = applyKnowledgeExtraction(withLanguage.state, pet, { sourceRecordId: 'r3' });
  const pythonPet = withPet.state.entities.find(entity => entity.name === 'Python' && entity.domain === '宠物');
  assert.ok(pythonPet, 'a different type/domain is not merged into the language node');
  assert.notEqual(pythonPet?.id, pythonKnowledge?.id);
});

test('a platform-like part number is never turned into a category', () => {
  const result = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([spiEntity({ parentPath: ['STM32', '嵌入式'] })]),
    { sourceRecordId: 'r1' }
  );
  const spi = result.state.entities.find(entity => entity.name === 'SPI');
  const stm32 = result.state.entities.find(entity => entity.name === 'STM32');
  const embedded = result.state.entities.find(entity => entity.name === '嵌入式');
  assert.ok(spi);
  assert.equal(stm32, undefined, 'the part number is skipped, not invented as a category');
  assert.equal(spi?.parentId, embedded?.id, 'the real field anchors the path');
  assert.equal(embedded?.parentId, null);
});

test('related links are symmetric and cross-domain relations are allowed', () => {
  const result = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([
      spiEntity({ relatedTo: ['I2C'] }),
      spiEntity({ name: 'I2C', aliases: [], domain: '嵌入式', parentPath: ['嵌入式', '通信协议'] })
    ]),
    { sourceRecordId: 'r1' }
  );
  const spi = result.state.entities.find(entity => entity.name === 'SPI');
  const i2c = result.state.entities.find(entity => entity.name === 'I2C');
  assert.ok(spi && i2c);
  assert.ok(spi?.relatedEntityIds.includes(i2c.id));
  assert.ok(i2c?.relatedEntityIds.includes(spi.id));
  assert.ok(result.state.relations.some(item => item.type === 'related' && item.fromId === spi?.id));
});

test('an ability link only uses an existing skill node and never creates a score', () => {
  const index = new Map([[normalizeKnowledgeName('SPI 驱动开发'), 'sk_spi']]);
  const result = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([spiEntity({ abilities: ['SPI 驱动开发', '不存在的技能'] })]),
    { sourceRecordId: 'r1', abilityIndex: index }
  );
  const spi = result.state.entities.find(entity => entity.name === 'SPI');
  assert.deepEqual(spi?.abilityNodeIds, ['sk_spi'], 'unknown ability names are not invented');
  assert.ok(result.state.relations.some(item => item.type === 'appliedIn' && item.toId === 'sk_spi'));
});

test('manual reclassification cannot create a cycle or use a non-category parent', () => {
  const base = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([
      spiEntity(),
      spiEntity({ name: 'CPOL', aliases: [], type: 'concept', parentPath: ['嵌入式', '通信协议', 'SPI'] }),
      spiEntity({ name: 'STM32', aliases: [], type: 'platform', parentPath: [] })
    ]),
    { sourceRecordId: 'r1' }
  ).state;
  const spi = base.entities.find(entity => entity.name === 'SPI');
  const cpol = base.entities.find(entity => entity.name === 'CPOL');
  const platform = base.entities.find(entity => entity.name === 'STM32');
  assert.ok(spi && cpol && platform);

  assert.equal(setKnowledgeParent(base, spi.id, cpol.id), base, 'a cycle is refused');
  assert.equal(setKnowledgeParent(base, spi.id, platform.id), base, 'a platform cannot own children');
  assert.equal(setKnowledgeType(base, cpol.id, 'concept'), base, 'a no-op reclassification returns the same state');
});

test('sanitising repairs cycles, dangling parents and unknown relation endpoints', () => {
  const state = {
    version: 1,
    updatedAt: '2026-11-17T10:00:00.000Z',
    entities: [
      { id: 'a', name: 'A', type: 'knowledge', parentId: 'b', aliases: [], relatedEntityIds: ['missing'], sourceRecordIds: [], abilityNodeIds: [] },
      { id: 'b', name: 'B', type: 'knowledge', parentId: 'a', aliases: [], relatedEntityIds: [], sourceRecordIds: [], abilityNodeIds: [] },
      { id: 'c', name: 'C', type: 'knowledge', parentId: 'ghost', aliases: [], relatedEntityIds: [], sourceRecordIds: [], abilityNodeIds: [] }
    ],
    relations: [
      { id: 'x', fromId: 'a', toId: 'missing', type: 'related', toKind: 'entity' },
      { id: 'y', fromId: 'a', toId: 'b', type: 'related', toKind: 'entity' }
    ]
  };
  const result = sanitizeKnowledgeState(state);
  assert.equal(result.state.entities.length, 3, 'no entity is lost');
  assert.equal(result.state.entities.find(entity => entity.id === 'a')?.parentId, null, 'the cycle entry becomes a root');
  assert.equal(result.state.entities.find(entity => entity.id === 'b')?.parentId, 'a', 'the remaining edge is a valid tree');
  assert.equal(result.state.entities.find(entity => entity.id === 'c')?.parentId, null);
  assert.deepEqual(result.state.entities.find(entity => entity.id === 'a')?.relatedEntityIds, []);
  assert.equal(result.state.relations.length, 1, 'the dangling relation is dropped');
});

test('deleting a record removes it as evidence without deleting learned knowledge', () => {
  const first = applyKnowledgeExtraction(createEmptyKnowledge(), extraction([spiEntity()]), { sourceRecordId: 'r1' });
  const second = applyKnowledgeExtraction(first.state, extraction([spiEntity()]), { sourceRecordId: 'r2' });
  const pruned = pruneKnowledgeRecord(second.state, 'r1');
  const spi = pruned.entities.find(entity => entity.name === 'SPI');
  assert.deepEqual(spi?.sourceRecordIds, ['r2']);
  assert.equal(pruned.relations.some(item => item.toKind === 'record' && item.toId === 'r1'), false);

  const empty = pruneKnowledgeRecord(pruned, 'r2');
  const kept = empty.entities.find(entity => entity.name === 'SPI');
  assert.ok(kept, 'the node survives because the owner still learned it');
  assert.equal(kept?.origin, 'manual');
});

test('deleting a node re-attaches children and removes its relations', () => {
  const built = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([spiEntity(), spiEntity({ name: 'CPOL', aliases: [], type: 'concept', parentPath: ['嵌入式', '通信协议', 'SPI'] })]),
    { sourceRecordId: 'r1' }
  ).state;
  const spi = built.entities.find(entity => entity.name === 'SPI');
  const cpol = built.entities.find(entity => entity.name === 'CPOL');
  assert.ok(spi && cpol);
  const next = deleteKnowledgeEntity(built, spi.id);
  const moved = next.entities.find(entity => entity.name === 'CPOL');
  assert.equal(moved?.parentId, spi.parentId, 'children move up one level');
  assert.equal(next.relations.some(item => item.fromId === spi.id || item.toId === spi.id), false);
});

test('ids are stable and statistics separate knowledge, concepts and abilities', () => {
  assert.equal(knowledgeEntityId('SPI'), knowledgeEntityId(' spi '));
  assert.notEqual(knowledgeEntityId('SPI'), knowledgeEntityId('I2C'));
  const state = applyKnowledgeExtraction(
    createEmptyKnowledge(),
    extraction([
      spiEntity(),
      spiEntity({ name: 'CPOL', aliases: [], type: 'concept', parentPath: ['嵌入式', '通信协议', 'SPI'] }),
      spiEntity({ name: 'SPI 驱动开发', aliases: [], type: 'ability', parentPath: ['嵌入式'] })
    ]),
    { sourceRecordId: 'r1' }
  ).state;
  const stats = knowledgeStats(state);
  assert.equal(stats.knowledge, 3, 'the domain and topic ancestors are knowledge nodes');
  assert.equal(stats.concepts, 1);
  assert.equal(stats.abilities, 1);
  assert.equal(stats.sources, 1);
  assert.equal(stats.domains, 1);
  assert.ok(knowledgeEntityById(state, state.entities[0]!.id));
});
