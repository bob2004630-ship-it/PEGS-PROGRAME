/**
 * PEGS · Knowledge storage (V0.6)
 *
 * localStorage stays the fast cache, exactly like the growth records and the
 * skill tree. Three PEGS-owned keys:
 *
 *   pegs.knowledge.v1             the graph (entities + relations)
 *   pegs.knowledge.settings.v1    automatic analysis on/off
 *   pegs.knowledge.extractions.v1 per-record content hash, so an unchanged record
 *                                 is never sent to the model twice by accident
 *
 * Every write also mirrors to `/api/pegs/knowledge`, which is the durable copy.
 */

import {
  KNOWLEDGE_VERSION,
  createEmptyKnowledge,
  sanitizeKnowledgeState,
  type KnowledgeState
} from '../shared/knowledge.js';
import { syncKnowledge } from './pegs-sync.js';

export const KNOWLEDGE_STORAGE_KEY = 'pegs.knowledge.v1';
export const KNOWLEDGE_SETTINGS_KEY = 'pegs.knowledge.settings.v1';
export const KNOWLEDGE_EXTRACTIONS_KEY = 'pegs.knowledge.extractions.v1';

export type KnowledgeStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface KnowledgeSettings {
  /** Off by default: nothing is sent to a model unless the owner asked for it. */
  autoAnalyze: boolean;
  updatedAt: string;
}

export interface KnowledgeMemoEntry {
  hash: string;
  at: string;
  entities: number;
}

export interface KnowledgeLoadResult {
  state: KnowledgeState;
  status: KnowledgeStorageStatus;
  dropped: number;
}

export const DEFAULT_KNOWLEDGE_SETTINGS: KnowledgeSettings = { autoAnalyze: false, updatedAt: '' };

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function hashContent(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function quarantine(target: Storage, key: string, raw: string): void {
  try {
    target.setItem(`${key}.corrupt`, JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw }));
  } catch {
    /* best effort */
  }
}

export class LocalKnowledgeRepository {
  load(): KnowledgeLoadResult {
    const target = storage();
    if (!target) return { state: createEmptyKnowledge(), status: 'unavailable', dropped: 0 };
    let raw: string | null;
    try {
      raw = target.getItem(KNOWLEDGE_STORAGE_KEY);
    } catch {
      return { state: createEmptyKnowledge(), status: 'unavailable', dropped: 0 };
    }
    if (!raw || !raw.trim()) return { state: createEmptyKnowledge(), status: 'empty', dropped: 0 };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      quarantine(target, KNOWLEDGE_STORAGE_KEY, raw);
      return { state: createEmptyKnowledge(), status: 'corrupt', dropped: 0 };
    }
    const normalized = sanitizeKnowledgeState(parsed);
    return {
      state: normalized.state,
      status: normalized.state.entities.length > 0 ? 'ok' : 'empty',
      dropped: normalized.dropped
    };
  }

  save(state: KnowledgeState): KnowledgeState {
    const target = storage();
    const next: KnowledgeState = { ...state, version: KNOWLEDGE_VERSION, updatedAt: new Date().toISOString() };
    if (!target) return next;
    try {
      target.setItem(KNOWLEDGE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* The server copy is authoritative; a full cache must not break the save. */
    }
    syncKnowledge(next);
    return next;
  }

  loadSettings(): KnowledgeSettings {
    const target = storage();
    if (!target) return { ...DEFAULT_KNOWLEDGE_SETTINGS };
    try {
      const raw = target.getItem(KNOWLEDGE_SETTINGS_KEY);
      if (!raw) return { ...DEFAULT_KNOWLEDGE_SETTINGS };
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return {
        autoAnalyze: parsed.autoAnalyze === true,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : ''
      };
    } catch {
      return { ...DEFAULT_KNOWLEDGE_SETTINGS };
    }
  }

  saveSettings(settings: KnowledgeSettings): KnowledgeSettings {
    const next = { ...settings, updatedAt: new Date().toISOString() };
    const target = storage();
    if (target) {
      try {
        target.setItem(KNOWLEDGE_SETTINGS_KEY, JSON.stringify(next));
      } catch {
        /* best effort */
      }
    }
    return next;
  }

  private readMemo(): Record<string, KnowledgeMemoEntry> {
    const target = storage();
    if (!target) return {};
    try {
      const raw = target.getItem(KNOWLEDGE_EXTRACTIONS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const output: Record<string, KnowledgeMemoEntry> = {};
      for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!value || typeof value !== 'object') continue;
        const entry = value as Record<string, unknown>;
        if (typeof entry.hash !== 'string') continue;
        output[id] = {
          hash: entry.hash,
          at: typeof entry.at === 'string' ? entry.at : '',
          entities: Number.isFinite(Number(entry.entities)) ? Number(entry.entities) : 0
        };
      }
      return output;
    } catch {
      return {};
    }
  }

  /** True when this exact content was already analysed for this record. */
  isFresh(recordId: string, content: string): boolean {
    const entry = this.readMemo()[recordId];
    return Boolean(entry && entry.hash === hashContent(content));
  }

  markExtracted(recordId: string, content: string, entities: number): void {
    const target = storage();
    if (!target) return;
    const memo = this.readMemo();
    memo[recordId] = { hash: hashContent(content), at: new Date().toISOString(), entities };
    const ids = Object.keys(memo);
    if (ids.length > 800) {
      for (const id of ids.slice(0, ids.length - 800)) delete memo[id];
    }
    try {
      target.setItem(KNOWLEDGE_EXTRACTIONS_KEY, JSON.stringify(memo));
    } catch {
      /* best effort */
    }
  }

  forgetRecord(recordId: string): void {
    const target = storage();
    if (!target) return;
    const memo = this.readMemo();
    if (!(recordId in memo)) return;
    delete memo[recordId];
    try {
      target.setItem(KNOWLEDGE_EXTRACTIONS_KEY, JSON.stringify(memo));
    } catch {
      /* best effort */
    }
  }
}
