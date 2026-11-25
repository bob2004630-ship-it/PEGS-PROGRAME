/**
 * PEGS · Growth Records — persistence layer (V0.1)
 *
 * V0.1 stores records in this browser's localStorage under a PEGS-specific key.
 * The public API is async and exchanges plain JSON-ready objects on purpose:
 * a PostgreSQL backed adapter only has to implement `GrowthRepository` later
 * (SELECT / INSERT / DELETE behind the same three methods) without touching the UI.
 */

import {
  getAuthoritativeRecords,
  getRecordSummary,
  isServerSyncEnabled,
  rememberOfflineRecordCreate,
  syncGrowthRecords,
  syncRecordArchive,
  syncRecordCreate,
  syncRecordDelete
} from './pegs-sync.js';

export const GROWTH_STORAGE_KEY = 'pegs.growth.records.v1';
export const GROWTH_SCHEMA_VERSION = 1;
/**
 * Storage limit only. 20,000 characters matches what one capability report could
 * hold before the two entry points were merged, so a pasted AI report is never
 * cut. The model analyses longer text in paragraph-aware chunks (see
 * `GROWTH_ANALYSIS_CHUNK_CHARS` on the server); this number is not a model limit.
 */
export const GROWTH_CONTENT_MAX_LENGTH = 20_000;
/** Hard cap allowing long-term multi-year accumulation (thousands of records). */
export const GROWTH_MAX_RECORDS = 20_000;
export const GROWTH_MAX_TAGS = 12;
export const GROWTH_MAX_TAG_LENGTH = 32;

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
  /** ISO 8601 creation timestamp. */
  createdAt: string;
  /** Optional user-facing title; older records simply have none. */
  title?: string;
  /** Auto-detected once, then editable. Missing on records saved before V0.6.2. */
  source?: GrowthRecordSource;
  /** Experience calendar day (YYYY-MM-DD); distinct from createdAt when backdated. */
  date?: string;
  /** Experience occurrence ISO 8601 timestamp. */
  occurredAt?: string;
  /** Optional user-supplied tags. */
  tags?: string[];
  /** Manual archive timestamp (ISO 8601) when archived; null/undefined when active. */
  archivedAt?: string | null;
  /** Last metadata update timestamp (e.g. archive/restore). */
  updatedAt?: string;
}

export interface GrowthRecordInput {
  content: string;
  category: GrowthCategory;
  title?: string;
  source?: GrowthRecordSource;
  date?: string;
  tags?: string[] | string;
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

function cleanIso(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const stamp = Date.parse(value);
  return Number.isFinite(stamp) ? new Date(stamp).toISOString() : undefined;
}

export function normalizeGrowthTags(value: unknown): string[] | undefined {
  const parts: string[] = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? value.split(/[,，、;；\n]+/)
      : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const cleaned = part.replace(/\s+/g, ' ').trim().slice(0, GROWTH_MAX_TAG_LENGTH);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(cleaned);
    if (tags.length >= GROWTH_MAX_TAGS) break;
  }
  return tags.length > 0 ? tags : undefined;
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
  const occurredAt = cleanIso(raw.occurredAt);
  const date = cleanDate(raw.date) ?? (occurredAt ? localDateOf(new Date(occurredAt)) : localDateOf(new Date(timestamp)));
  const tags = normalizeGrowthTags(raw.tags);
  const archivedAt = raw.archivedAt === null ? null : cleanIso(raw.archivedAt);
  const updatedAt = cleanIso(raw.updatedAt);

  const sanitized: GrowthRecord = {
    id,
    content,
    category: raw.category,
    createdAt: iso,
    title,
    // Older records predate the field; infer once so the timeline filter works.
    source: isGrowthSource(raw.source) ? raw.source : detectGrowthSource(content),
    date
  };
  if (occurredAt) sanitized.occurredAt = occurredAt;
  if (tags) sanitized.tags = tags;
  if (archivedAt !== undefined) sanitized.archivedAt = archivedAt;
  if (updatedAt) sanitized.updatedAt = updatedAt;
  return sanitized;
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
 * Experience occurrence timestamp: uses the chosen calendar day (preserving local
 * clock time) while `createdAt` keeps the actual creation instant.
 */
function occurredAtFor(date?: string, now = new Date()): string {
  const day = cleanDate(date);
  if (!day) return now.toISOString();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const chosen = new Date(`${day}T${hours}:${minutes}:${seconds}`);
  return Number.isFinite(chosen.getTime()) ? chosen.toISOString() : now.toISOString();
}

function localDateOf(now = new Date()): string {
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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
  private memoryRecords: GrowthRecord[] | null = null;

  constructor(key: string = GROWTH_STORAGE_KEY) {
    this.key = key;
  }

  async load(): Promise<GrowthLoadResult> {
    return this.read();
  }

  async create(input: GrowthRecordInput, now = new Date()): Promise<GrowthRecord> {
    const content = normalizeGrowthContent(input.content);
    const check = validateGrowthContent(content);
    if (!check.ok) throw new GrowthStorageError('invalid', `Growth content rejected: ${check.reason}`);
    if (!isGrowthCategory(input.category)) throw new GrowthStorageError('invalid', 'Unknown growth category');

    const createdAt = now.toISOString();
    const occurredAt = occurredAtFor(input.date, now);
    const date = cleanDate(input.date) ?? localDateOf(now);
    const tags = normalizeGrowthTags(input.tags);
    const record: GrowthRecord = {
      id: newId(),
      content,
      category: input.category,
      createdAt,
      title: cleanTitle(input.title),
      source: isGrowthSource(input.source) ? input.source : detectGrowthSource(content),
      date,
      occurredAt
    };
    if (tags) record.tags = tags;

    if (this.key === GROWTH_STORAGE_KEY && isServerSyncEnabled()) {
      const saved = await syncRecordCreate(record);
      return saved;
    }

    const current = this.read();
    if (current.status === 'unavailable') {
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }

    const next = [record, ...current.records].slice(0, GROWTH_MAX_RECORDS);
    this.write(next);
    if (this.key === GROWTH_STORAGE_KEY) rememberOfflineRecordCreate(record);
    syncGrowthRecords(next);
    return record;
  }

  async setArchive(id: string, archived: boolean, now = new Date()): Promise<GrowthRecord[]> {
    if (this.key === GROWTH_STORAGE_KEY && isServerSyncEnabled()) {
      await syncRecordArchive(id, archived);
      return getAuthoritativeRecords() ?? getRecordSummary().recent;
    }

    const current = this.read();
    if (current.status === 'unavailable') {
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }
    const index = current.records.findIndex(record => record.id === id);
    if (index < 0) return current.records;
    const existing = current.records[index]!;
    const isArchived = Boolean(existing.archivedAt);
    if (isArchived === archived) return current.records;

    const nowIso = now.toISOString();
    const updated: GrowthRecord = {
      ...existing,
      archivedAt: archived ? nowIso : null,
      updatedAt: nowIso
    };
    const next = [...current.records];
    next[index] = updated;
    this.write(next);
    syncGrowthRecords(next);
    return next;
  }

  async remove(id: string): Promise<GrowthRecord[]> {
    if (this.key === GROWTH_STORAGE_KEY && isServerSyncEnabled()) {
      await syncRecordDelete(id);
      return getAuthoritativeRecords() ?? getRecordSummary().recent;
    }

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
    let records = this.read().records;
    if (this.key === GROWTH_STORAGE_KEY && isServerSyncEnabled() && getRecordSummary().omitted) {
      try {
        const res = await fetch('/api/pegs/records', { cache: 'no-store' });
        if (res.ok) {
          const payload = (await res.json()) as { records?: GrowthRecord[] };
          if (Array.isArray(payload.records)) records = payload.records;
        }
      } catch {
        /* fallback cleanly to available records */
      }
    }
    return JSON.stringify(
      {
        app: 'PEGS',
        schemaVersion: GROWTH_SCHEMA_VERSION,
        storageKey: this.key,
        exportedAt: new Date().toISOString(),
        count: records.length,
        records
      },
      null,
      2
    );
  }

  /** Validates whatever is in storage; never throws. */
  private read(): GrowthLoadResult {
    const serverRecords = this.key === GROWTH_STORAGE_KEY ? getAuthoritativeRecords() : null;
    if (serverRecords) {
      const records: GrowthRecord[] = [];
      const seen = new Set<string>();
      let dropped = 0;
      for (const item of serverRecords) {
        const record = sanitizeGrowthRecord(item);
        if (!record || seen.has(record.id)) {
          dropped += 1;
          continue;
        }
        seen.add(record.id);
        records.push(record);
      }
      records.sort(newestFirst);
      this.memoryRecords = records;
      return { records, status: records.length > 0 ? 'ok' : 'empty', dropped };
    }

    const target = storage();
    if (!target) {
      if (this.memoryRecords) return { records: this.memoryRecords, status: this.memoryRecords.length > 0 ? 'ok' : 'empty', dropped: 0 };
      return { records: [], status: 'unavailable', dropped: 0 };
    }

    let raw: string | null;
    try {
      raw = target.getItem(this.key);
    } catch {
      if (this.memoryRecords) return { records: this.memoryRecords, status: this.memoryRecords.length > 0 ? 'ok' : 'empty', dropped: 0 };
      return { records: [], status: 'unavailable', dropped: 0 };
    }
    if (raw === null || raw.trim() === '') {
      if (this.memoryRecords) return { records: this.memoryRecords, status: this.memoryRecords.length > 0 ? 'ok' : 'empty', dropped: 0 };
      return { records: [], status: 'empty', dropped: 0 };
    }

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
    this.memoryRecords = records;
    return { records, status: records.length > 0 ? 'ok' : 'empty', dropped };
  }

  private write(records: GrowthRecord[]): void {
    this.memoryRecords = records;
    const target = storage();
    if (!target) {
      if (this.key === GROWTH_STORAGE_KEY && getAuthoritativeRecords() !== null) return;
      throw new GrowthStorageError('unavailable', 'localStorage is not available in this browser');
    }
    const payload = JSON.stringify({
      version: GROWTH_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      records
    });
    try {
      target.setItem(this.key, payload);
    } catch (error) {
      if (this.key === GROWTH_STORAGE_KEY && getAuthoritativeRecords() !== null) return;
      throw new GrowthStorageError(
        isQuotaError(error) ? 'quota' : 'unavailable',
        'Growth records could not be written to localStorage'
      );
    }
  }
}
