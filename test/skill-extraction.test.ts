import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSkillExtraction } from '../server/skill-extraction.js';
import { SKILL_RUBRIC_VERSION } from '../shared/skill-rubric.js';

test('extraction is normalised and scores snap onto the rubric', () => {
  const result = normalizeSkillExtraction({
    summary: '  Embedded firmware work  ',
    skills: [
      {
        name: ' Protothreads ',
        aliases: ['PT', 'protothreads', ''],
        domain: ' Embedded ',
        parentPath: ['Software', 'Embedded', 'Protothreads'],
        score: 70,
        reason: 'Shipped a cooperative scheduler.',
        evidenceQuote: '用 Protothreads 写了状态机',
        correctsPrevious: false
      },
      { name: 'FreeRTOS', parent: 'Embedded', score: 60, reason: 'Knows the API.' },
      { name: '' },
      'not an object'
    ]
  });

  assert.equal(result.rubricVersion, SKILL_RUBRIC_VERSION);
  assert.equal(result.summary, 'Embedded firmware work');
  assert.equal(result.skills.length, 2);
  assert.equal(result.adjustedScores, 1, '70 is not a rubric level and is recorded as adjusted');

  const [first, second] = result.skills;
  assert.ok(first && second);
  assert.equal(first.name, 'Protothreads');
  assert.equal(first.score, 75);
  assert.deepEqual(first.aliases, ['PT'], 'duplicate alias removed');
  assert.deepEqual(first.parentPath, ['Software', 'Embedded'], 'parent path never contains the skill itself');
  assert.equal(second.parentPath[0], 'Embedded');
});

test('the same skill returned twice never inflates the score twice', () => {
  const result = normalizeSkillExtraction({
    skills: [
      { name: 'RTOS', score: 60, reason: 'known' },
      { name: 'rtos', score: 85, reason: 'used in production', aliases: ['Real Time OS'] }
    ]
  });
  assert.equal(result.skills.length, 1);
  assert.equal(result.skills[0]?.score, 85);
  assert.deepEqual(result.skills[0]?.aliases, ['Real Time OS']);
});

test('a valid zero-skill answer is accepted; malformed answers are rejected', () => {
  // V0.6: a reading note may contain knowledge but no scorable ability.
  const empty = normalizeSkillExtraction({ summary: '读书笔记', skills: [] });
  assert.equal(empty.skills.length, 0);
  assert.equal(empty.summary, '读书笔记');
  assert.throws(() => normalizeSkillExtraction({ skills: [{ name: '  ' }] }), /no skill/i);
  assert.throws(() => normalizeSkillExtraction({ summary: 'x' }), /skills array/i);
  assert.throws(() => normalizeSkillExtraction('nope'), /not a JSON object/i);
});

test('at most twelve skills are kept, strongest first', () => {
  const skills = Array.from({ length: 20 }, (_, index) => ({ name: `Skill ${index}`, score: 60, reason: 'r' }));
  const result = normalizeSkillExtraction({ skills });
  assert.equal(result.skills.length, 12);
  assert.equal(result.skills[0]?.name, 'Skill 0');
});

test('a report naming nine distinct entities keeps all nine', () => {
  const names = ['C 语言', 'switch-case', '状态机', 'CH571F', 'DataFlash', 'CRC32', 'Protothreads', 'PT_WAIT_UNTIL', 'PT_YIELD'];
  const result = normalizeSkillExtraction({
    skills: names.map(name => ({ name, aliases: [], domain: '嵌入式', parentPath: [], score: 60, reason: 'r' }))
  });
  assert.equal(result.skills.length, 9);
  assert.deepEqual(result.skills.map(skill => skill.name), names);
});
