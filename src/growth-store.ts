/**
 * PEGS · Growth Records — persistence layer (V0.1)
 *
 * V0.1 stores records in this browser's localStorage under a PEGS-specific key.
 * The public API is async and exchanges plain JSON-ready objects on purpose:
 * a PostgreSQL backed adapter only has to implement `GrowthRepository` later
 * (SELECT / INSERT / DELETE behind the same three methods) without touching the UI.
 */

import { syncGrowthRecords } from './pegs-sync.js';

export const GROWTH_STORAGE_KEY = 'pegs.growth.records.v1';
export const GROWTH_SCHEMA_VERSION = 1;
/**
 * Storage limit only. 20,000 characters matches what one capability report could
 * hold before the two entry points were merged, so a pasted AI report is never
 * cut. The model analyses longer text in paragraph-aware chunks (see
 * `GROWTH_ANALYSIS_CHUNK_CHARS` on the server); this number is not a model limit.
 */
export const GROWTH_CONTENT_MAX_LENGTH = 20_000;
/** Hard cap so a single browser profile cannot exhaust the storage quota. */
export const GROWTH_MAX_RECORDS = 1000;

export const GROWTH_CATEGORIES = ['learning', 'work', 'project', 'other'] as const;
export type GrowthCategory = (typeof GROWTH_CATEGORIES)[number];

/** What kind of material the entry is; used for the timeline filter. */
export const GROWTH_SOURCES = ['learning', 'ai-report', 'other'] as const;
export type GrowthRecordSource = (typeof GROWTH_SOURCES)[number];

export interface GrowthRecord {
  /** Stable id — becomes the primary key when records move to PostgreSQL. */
  id: string;
  content: string;
  category: GrowthCategory;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Optional user-facing title; older records simply have none. */
  title?: string;
  /** Auto-detected once, then editable. Missing on records saved before V0.6.2. */
  source?: GrowthRecordSource;
  /** Calendar day (YYYY-MM-DD) shown in the timeline; createdAt keeps the clock time. */
  date?: string;
}

export interface GrowthRecordInput {
  content: string;
  category: GrowthCategory;
  title?: string;
  source?: GrowthRecordSource;
  date?: string;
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

export function isGrowthSource(value: unknown): value is GrowthRecordSource {
  return typeof value === 'string' && (GROWTH_SOURCES as readonly string[]).includes(value);
}

const AI_REPORT_MARKERS = [
  '能力报告', '能力评估', '技能评估', '综合评分', '能力矩阵', '能力等级', '技能等级',
  '评分标准', '总分', '综合能力', '优势', '待提升', '不足之处',
  'capability report', 'skill assessment', 'skill evaluation', 'overall score',
  'proficiency', 'strengths', 'weaknesses', 'rating'
] as const;

const NOTE_MARKERS = ['笔记', '语法', '课程小结', '学习记录', '总结如下', '代码片段', '示例代码'] as const;

/**
 * Best-effort source detection. It only needs to be right often enough to save
 * the user a click: an explicit choice always wins over this guess.
 */
export function detectGrowthSource(content: string, fileName?: string): GrowthRecordSource {
  const text = content.trim();
  if (!text) return 'learning';
  const lower = text.toLowerCase();
  if (/\.md$/i.test(fileName ?? '')) return 'other';

  let score = 0;
  for (const marker of AI_REPORT_MARKERS) if (lower.includes(marker)) score += 1;
  if (/(能力|技能).{0,8}(报告|评估|评价)/u.test(text.slice(0, 200))) score += 2;
  if (score >= 2) return 'ai-report';

  const heading = /^#{1,3}\s+\S/m.test(text);
  const fence = /```/.test(text);
  const bullets = (text.match(/^\s*[-*•]\s+\S/gm) ?? []).length;
  if (heading || fence || bullets >= 4) return 'other';
  for (const marker of NOTE_MARKERS) if (text.slice(0, 400).includes(marker)) return 'other';
  return 'learning';
}

function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const title = value.replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 120) : undefined;
}

function cleanDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : undefined;
}

/** Reads a record of unknown shape and returns a clean copy, or null if unusable. */
export function sanitizeGrowthRecord(value: unknown): GrowthRecord | null {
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
  const iso = new Date(timestamp).toISOString();
  const title = cleanTitle(raw.title);
  const date = cleanDate(raw.date) ?? iso.slice(0, 10);
  return {
    id,
    content,
    category: raw.category,
    createdAt: iso,
    title,
    // Older records predate the field; infer once so the timeline filter works.
    source: isGrowthSource(raw.source) ? raw.source : detectGrowthSource(content),
    date
  };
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

/**
 * A chosen calendar day keeps today's clock time so the record lands in the right
 * place in the timeline; without a valid date the current instant is used.
 */
function createdAtFor(date?: string): string {
  const day = cleanDate(date);
  if (!day) return new Date().toISOString();
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const chosen = new Date(`${day}T${hours}:${minutes}:${seconds}`);
  return Number.isFinite(chosen.getTime()) ? chosen.toISOString() : new Date().toISOString();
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

    const createdAt = createdAtFor(input.date);
    const record: GrowthRecord = {
      id: newId(),
      content,
      category: input.category,
      createdAt,
      title: cleanTitle(input.title),
      source: isGrowthSource(input.source) ? input.source : detectGrowthSource(content),
      date: cleanDate(input.date) ?? createdAt.slice(0, 10)
    };
    const next = [record, ...current.records].slice(0, GROWTH_MAX_RECORDS);
    this.write(next);
    syncGrowthRecords(next);
    return record;
  }

  async remove(id: string): Promise<GrowthRecord[]> {
    const current = this.read();
    if (current.status === 'unavailable') {
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }
    const next = current.records.filter(record => record.id !== id);
    this.write(next);
    syncGrowthRecords(next);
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
      const record = sanitizeGrowthRecord(item);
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
