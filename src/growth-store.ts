/**
 * PEGS · Growth Records — persistence layer (V0.1)
 *
 * V0.1 stores records in this browser's localStorage under a PEGS-specific key.
 * The public API is async and exchanges plain JSON-ready objects on purpose:
 * a PostgreSQL backed adapter only has to implement `GrowthRepository` later
 * (SELECT / INSERT / DELETE behind the same three methods) without touching the UI.
 */

export const GROWTH_STORAGE_KEY = 'pegs.growth.records.v1';
export const GROWTH_SCHEMA_VERSION = 1;
export const GROWTH_CONTENT_MAX_LENGTH = 3000;
/** Hard cap so a single browser profile cannot exhaust the storage quota. */
export const GROWTH_MAX_RECORDS = 1000;

export const GROWTH_CATEGORIES = ['learning', 'work', 'project', 'other'] as const;
export type GrowthCategory = (typeof GROWTH_CATEGORIES)[number];

export interface GrowthRecord {
  /** Stable id — becomes the primary key when records move to PostgreSQL. */
  id: string;
  content: string;
  category: GrowthCategory;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

export interface GrowthRecordInput {
  content: string;
  category: GrowthCategory;
}

export type GrowthStorageStatus = 'ok' | 'empty' | 'corrupt' | 'unavailable';

export interface GrowthLoadResult {
  records: GrowthRecord[];
  status: GrowthStorageStatus;
  /** Records that failed validation or duplicated an id and were skipped. */
  dropped: number;
}

export type GrowthStorageFailure = 'invalid' | 'quota' | 'unavailable';

export class GrowthStorageError extends Error {
  readonly reason: GrowthStorageFailure;

  constructor(reason: GrowthStorageFailure, message: string) {
    super(message);
    this.name = 'GrowthStorageError';
    this.reason = reason;
  }
}

export interface GrowthRepository {
  load(): Promise<GrowthLoadResult>;
  create(input: GrowthRecordInput): Promise<GrowthRecord>;
  remove(id: string): Promise<GrowthRecord[]>;
  exportBackup(): Promise<string>;
}

export type GrowthContentProblem = 'empty' | 'too-long';

export function validateGrowthContent(value: string): { ok: true } | { ok: false; reason: GrowthContentProblem } {
  const length = value.trim().length;
  if (length === 0) return { ok: false, reason: 'empty' };
  if (length > GROWTH_CONTENT_MAX_LENGTH) return { ok: false, reason: 'too-long' };
  return { ok: true };
}

export function normalizeGrowthContent(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
}

export function isGrowthCategory(value: unknown): value is GrowthCategory {
  return typeof value === 'string' && (GROWTH_CATEGORIES as readonly string[]).includes(value);
}

/** Reads a record of unknown shape and returns a clean copy, or null if unusable. */
function sanitizeRecord(value: unknown): GrowthRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > 128) return null;
  if (typeof raw.content !== 'string') return null;
  const content = normalizeGrowthContent(raw.content);
  if (!content || content.length > GROWTH_CONTENT_MAX_LENGTH) return null;
  if (!isGrowthCategory(raw.category)) return null;
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) return null;
  return { id, content, category: raw.category, createdAt: new Date(timestamp).toISOString() };
}

function newestFirst(left: GrowthRecord, right: GrowthRecord): number {
  const delta = Date.parse(right.createdAt) - Date.parse(left.createdAt);
  return delta !== 0 ? delta : right.id.localeCompare(left.id);
}

function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidate = window.localStorage;
    const probe = '__pegs_growth_probe__';
    candidate.setItem(probe, '1');
    candidate.removeItem(probe);
    return candidate;
  } catch {
    return null;
  }
}

function isQuotaError(error: unknown): boolean {
  if (!(error instanceof DOMException)) return false;
  return (
    error.name === 'QuotaExceededError' ||
    error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    error.code === 22 ||
    error.code === 1014
  );
}

function newId(): string {
  const cryptoApi: Crypto | undefined = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return `gr_${cryptoApi.randomUUID()}`;
  return `gr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Turns an unreadable payload into a quarantined copy so a later save never
 * silently destroys data the user might still want to recover by hand.
 */
function quarantine(target: Storage, raw: string): void {
  try {
    target.setItem(
      `${GROWTH_STORAGE_KEY}.corrupt`,
      JSON.stringify({ detectedAt: new Date().toISOString(), payload: raw })
    );
  } catch {
    /* Best effort only — the record list still loads as empty. */
  }
}

export class LocalGrowthRepository implements GrowthRepository {
  private readonly key: string;

  constructor(key: string = GROWTH_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<GrowthLoadResult> {
    return this.read();
  }

  async create(input: GrowthRecordInput): Promise<GrowthRecord> {
    const content = normalizeGrowthContent(input.content);
    const check = validateGrowthContent(content);
    if (!check.ok) throw new GrowthStorageError('invalid', `Growth content rejected: ${check.reason}`);
    if (!isGrowthCategory(input.category)) throw new GrowthStorageError('invalid', 'Unknown growth category');

    const current = this.read();
    if (current.status === 'unavailable') {
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }

    const record: GrowthRecord = {
      id: newId(),
      content,
      category: input.category,
      createdAt: new Date().toISOString()
    };
    const next = [record, ...current.records].slice(0, GROWTH_MAX_RECORDS);
    this.write(next);
    return record;
  }

  async remove(id: string): Promise<GrowthRecord[]> {
    const current = this.read();
    if (current.status === 'unavailable') {
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }
    const next = current.records.filter(record => record.id !== id);
    this.write(next);
    return next;
  }

  async exportBackup(): Promise<string> {
    const current = this.read();
    return JSON.stringify(
      {
        app: 'PEGS',
        schemaVersion: GROWTH_SCHEMA_VERSION,
        storageKey: this.key,
        exportedAt: new Date().toISOString(),
        count: current.records.length,
        records: current.records
      },
      null,
      2
    );
  }

  /** Validates whatever is in storage; never throws. */
  private read(): GrowthLoadResult {
    const target = storage();
    if (!target) return { records: [], status: 'unavailable', dropped: 0 };

    let raw: string | null;
    try {
      raw = target.getItem(this.key);
    } catch {
      return { records: [], status: 'unavailable', dropped: 0 };
    }
    if (raw === null || raw.trim() === '') return { records: [], status: 'empty', dropped: 0 };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      quarantine(target, raw);
      return { records: [], status: 'corrupt', dropped: 0 };
    }

    let list: unknown[];
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { records?: unknown }).records)) {
      list = (parsed as { records: unknown[] }).records;
    } else {
      quarantine(target, raw);
      return { records: [], status: 'corrupt', dropped: 0 };
    }

    const records: GrowthRecord[] = [];
    const seen = new Set<string>();
    let dropped = 0;
    for (const item of list) {
      const record = sanitizeRecord(item);
      if (!record || seen.has(record.id)) {
        dropped += 1;
        continue;
      }
      seen.add(record.id);
      records.push(record);
    }
    records.sort(newestFirst);
    return { records, status: records.length > 0 ? 'ok' : 'empty', dropped };
  }

  private write(records: GrowthRecord[]): void {
    const target = storage();
    if (!target) throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    const payload = JSON.stringify({
      version: GROWTH_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      records
    });
    try {
      target.setItem(this.key, payload);
    } catch (error) {
      throw new GrowthStorageError(
        isQuotaError(error) ? 'quota' : 'unavailable',
        'Growth records could not be written to localStorage'
      );
    }
  }
}
