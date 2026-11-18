/**
 * PEGS · Unified skill rubric (V1)
 *
 * One standard for every model and every input source. The same five levels, the
 * same defaults and the same wording are used by the extraction prompt, the server
 * validator and the UI, so swapping models cannot change what a score means.
 *
 * rubricVersion must be stored with every skill and every report.
 */

export const SKILL_RUBRIC_VERSION = 1;

export const SKILL_SCORES = [40, 60, 75, 85, 95] as const;
export type SkillScore = (typeof SKILL_SCORES)[number];

/** A skill the user is said to possess starts here unless the text proves more. */
export const DEFAULT_SKILL_SCORE: SkillScore = 60;

export interface RubricLevel {
  score: SkillScore;
  level: number;
  en: string;
  zh: string;
  hintEn: string;
  hintZh: string;
}

export const RUBRIC_LEVELS: readonly RubricLevel[] = [
  {
    score: 40,
    level: 1,
    en: 'Learning',
    zh: '初步学习',
    hintEn: 'Explicitly still learning, planned, or not yet able to use it alone.',
    hintZh: '明确表示正在学习、计划学习，或尚不能独立使用。'
  },
  {
    score: 60,
    level: 2,
    en: 'Mastered',
    zh: '已掌握',
    hintEn: 'The record or report states the skill is possessed. This is the default when no depth is stated.',
    hintZh: '记录或报告表明已具备该技能。没有更明确深度描述时的默认档位。'
  },
  {
    score: 75,
    level: 3,
    en: 'Independent',
    zh: '独立应用',
    hintEn: 'Completed real tasks alone, without guidance or supervision.',
    hintZh: '能够独立完成相关任务，不需要他人指导。'
  },
  {
    score: 85,
    level: 4,
    en: 'In production',
    zh: '项目应用',
    hintEn: 'Actually used inside a real project, product, delivery or production system.',
    hintZh: '曾在真实项目、产品或交付中实际使用。'
  },
  {
    score: 95,
    level: 5,
    en: 'Deep mastery',
    zh: '深入掌握',
    hintEn: 'Solved complex problems, optimised the approach, or taught and reviewed others.',
    hintZh: '解决过复杂问题、优化过方案，或指导、评审过他人。'
  }
];

export const RUBRIC_RULES_EN = [
  'Score every skill with exactly one of 40 / 60 / 75 / 85 / 95. No other values.',
  'If the text states a skill is possessed but gives no depth, use 60. Never guess higher.',
  'Use 40 when the text says the skill is being learned, is planned, or is not yet usable alone.',
  'Use 75 only when the text shows the work was done independently.',
  'Use 85 only when the text places the skill in a real project or delivery.',
  'Use 95 only for solving complex problems, optimising, or guiding/ reviewing others.',
  'Repeating a skill many times must never raise its score. Frequency is not depth.',
  'Planned or future skills are 40 at most, never mastered.'
].join('\n');

export const RUBRIC_RULES_ZH = [
  '每个技能只能取 40 / 60 / 75 / 85 / 95，不允许其他分值。',
  '仅说明“已具备/会/掌握”但没有深度信息时，一律 60 分，不要猜测更高。',
  '明确“正在学习、计划学习、还不能独立使用”时给 40 分。',
  '只有明确“独立完成、自己搞定”才给 75 分。',
  '只有明确“在真实项目中用过、上线、交付”才给 85 分。',
  '只有“解决复杂问题、优化方案、指导或评审他人”才给 95 分。',
  '同一技能出现次数多不能提高评分，重复不等于深度。',
  '计划中的技能最高 40 分，不能当作已掌握。'
].join('\n');

export function isSkillScore(value: unknown): value is SkillScore {
  return typeof value === 'number' && (SKILL_SCORES as readonly number[]).includes(value);
}

/** Snaps any number onto the rubric. Ties round down, because the rubric is conservative. */
export function snapToRubric(value: number): SkillScore {
  if (!Number.isFinite(value)) return DEFAULT_SKILL_SCORE;
  let best: SkillScore = SKILL_SCORES[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const score of SKILL_SCORES) {
    const distance = Math.abs(score - value);
    if (distance < bestDistance) {
      best = score;
      bestDistance = distance;
    }
  }
  return best;
}

export function rubricLevel(score: SkillScore): RubricLevel {
  return RUBRIC_LEVELS.find(item => item.score === score) ?? (RUBRIC_LEVELS[1] as RubricLevel);
}

export function rubricLabel(score: SkillScore, locale: 'en' | 'zh'): string {
  const level = rubricLevel(score);
  return locale === 'zh' ? level.zh : level.en;
}

/** 0–1 brightness used by the tree visuals. 40 is visible, 95 is full. */
export function scoreIntensity(score: SkillScore): number {
  return Math.max(0.18, Math.min(1, score / 95));
}

export function averageScore(scores: Array<SkillScore | null>): number | null {
  const values = scores.filter((score): score is SkillScore => score !== null);
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, score) => sum + score, 0) / values.length);
}
