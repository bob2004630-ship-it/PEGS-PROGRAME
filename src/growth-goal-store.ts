/**
 * PEGS · Growth goal storage (V0.2.1)
 *
 * One goal per browser, intentionally tiny: the goal is context for AI insight,
 * not a profile field the server needs to own yet. Stored as
 *   { version, goal: { text, updatedAt } }
 * so a future `growth_goals(github_id, text, updated_at)` table maps 1:1.
 */

import { GROWTH_GOAL_MAX_LENGTH, GROWTH_GOAL_STORAGE_KEY, normalizeGoalText, type GrowthGoal } from '../shared/growth-insight.js';
import { syncGrowthGoal } from './pegs-sync.js';

export const GROWTH_GOAL_SCHEMA_VERSION = 1;
export type GrowthGoalStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface GrowthGoalLoadResult {
  goal: GrowthGoal | null;
  status: GrowthGoalStorageStatus;
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_goal_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : null;
}

function sanitizeGoal(value: unknown): GrowthGoal | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const text = normalizeGoalText(raw.text ?? raw.goal ?? raw.content);
  if (!text) return null;
  return { text, updatedAt: isoOrNull(raw.updatedAt ?? raw.updated_at) ?? new Date().toISOString() };
}

export class LocalGrowthGoalRepository {
  private readonly key: string;

  constructor(key: string = GROWTH_GOAL_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<GrowthGoalLoadResult> {
    const target = storage();
    if (!target) return { goal: null, status: 'unavailable' };
    let raw: string | null;
    try {
      raw = target.getItem(this.key);
    } catch {
      return { goal: null, status: 'unavailable' };
    }
    if (raw === null || raw.trim() === '') return { goal: null, status: 'empty' };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.quarantine(target, raw);
      return { goal: null, status: 'corrupt' };
    }
    const container = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
    const goal = sanitizeGoal(container && 'goal' in container ? container.goal : parsed);
    if (!goal) {
      this.quarantine(target, raw);
      return { goal: null, status: 'corrupt' };
    }
    return { goal, status: 'ok' };
  }

  async save(text: string): Promise<GrowthGoal> {
    const goal: GrowthGoal = { text: normalizeGoalText(text), updatedAt: new Date().toISOString() };
    if (!goal.text) throw new Error('The growth goal cannot be empty.');
    if (goal.text.length > GROWTH_GOAL_MAX_LENGTH) throw new Error(`Keep the goal under ${GROWTH_GOAL_MAX_LENGTH} characters.`);

    const target = storage();
    if (!target) throw new Error('This browser blocks local storage, so the goal cannot be saved.');
    try {
      target.setItem(this.key, JSON.stringify({ version: GROWTH_GOAL_SCHEMA_VERSION, goal }));
    } catch {
      throw new Error('Browser storage is full; the goal could not be saved.');
    }
    syncGrowthGoal(goal);
    return goal;
  }

  async clear(): Promise<void> {
    const target = storage();
    if (!target) return;
    try {
      target.removeItem(this.key);
    } catch {
      /* nothing useful to do */
    }
    syncGrowthGoal(null);
  }

  private quarantine(target: Storage, raw: string): void {
    try {
      target.setItem(`${this.key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
    } catch {
      /* best effort */
    }
  }
}
