/**
 * PEGS · Growth Records Long-Term Archive, Search & Pagination Engine
 *
 * Pure query functions shared between the local HTTP API (`server/api.ts`) for
 * server-side pagination and the browser fallback (`src/growth.ts`) when offline.
 * Designed to filter, search, and paginate thousands of cross-year records in
 * milliseconds while keeping only the active page in the DOM.
 */

import type { GrowthAnalysis } from './growth-analysis.js';
import type { PegsCategory, PegsRecord, PegsSkillReport, PegsSkillReportStatus, PegsState } from './pegs-state.js';

export type GrowthArchiveScope = 'recent' | 'archived' | 'all';
export type GrowthDateField = 'occurred' | 'created';
export type GrowthSourceFilter = 'all' | 'learning' | 'ai-report' | 'other';
export type GrowthPageSize = 20 | 50;

export interface GrowthArchiveQuery {
  archive?: GrowthArchiveScope;
  source?: GrowthSourceFilter;
  category?: 'all' | PegsCategory;
  dateField?: GrowthDateField;
  year?: string;
  month?: string;
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  pageSize?: GrowthPageSize;
}

export interface GrowthAnalysisDigest {
  analysisId: string;
  findings: number;
  confirmed: number;
  rejected: number;
  pending: number;
  model: string;
}

export interface GrowthReportStatusDigest {
  status: PegsSkillReportStatus;
  createdNodes?: number;
  updatedNodes?: number;
  skillCount?: number;
}

export interface GrowthArchiveItem {
  kind: 'record' | 'report';
  id: string;
  recordId: string;
  occurredDate: string;
  occurredAt: string;
  createdAt: string;
  archivedAt: string | null;
  source: 'learning' | 'ai-report' | 'other';
  category?: PegsCategory;
  title?: string;
  content: string;
  tags: string[];
  record?: PegsRecord;
  report?: PegsSkillReport;
  analysisSummary?: GrowthAnalysisDigest;
  knowledgeCount: number;
  knowledgePreview: string[];
  skillCount: number;
  skillPreview: string[];
  reportStatus?: GrowthReportStatusDigest;
}

export interface GrowthArchivePageResult {
  items: GrowthArchiveItem[];
  total: number;
  page: number;
  pageSize: GrowthPageSize;
  totalPages: number;
  overallTotal: number;
  archiveCounts: { recent: number; archived: number; all: number };
  sourceCounts: { all: number; learning: number; 'ai-report': number; other: number };
  availableYears: string[];
}

export interface LinkedKnowledgeSummary {
  id: string;
  name: string;
  type: string;
  domain: string;
  definition: string;
  aliases: string[];
}

export interface LinkedSkillSummary {
  id: string;
  name: string;
  domain: string;
  score: number | null;
  kind: string;
}

export interface GrowthRecordDetail {
  item: GrowthArchiveItem;
  linkedKnowledge: LinkedKnowledgeSummary[];
  linkedSkills: LinkedSkillSummary[];
  analysis: GrowthAnalysis | null;
}

const CATEGORY_ALIASES: Record<PegsCategory, string> = {
  learning: 'learning 学习',
  work: 'work 工作',
  project: 'project 项目实践',
  other: 'other 其他'
};

const SOURCE_ALIASES: Record<'learning' | 'ai-report' | 'other', string> = {
  learning: 'learning 普通学习记录 learning record',
  'ai-report': 'ai-report ai 能力报告 capability report',
  other: 'other 其他记录 other record'
};

const AI_REPORT_HINTS = [
  '能力报告', '能力评估', '技能评估', '综合评分', '能力矩阵',
  'capability report', 'skill assessment', 'skill evaluation', 'overall score'
];

function inferSource(content: string): 'learning' | 'ai-report' | 'other' {
  const lower = content.trim().toLowerCase();
  if (!lower) return 'learning';
  let hits = 0;
  for (const hint of AI_REPORT_HINTS) {
    if (lower.includes(hint)) hits += 1;
  }
  if (hits >= 2) return 'ai-report';
  if (/^#{1,3}\s+\S/m.test(content) || /```/.test(content)) return 'other';
  return 'learning';
}

function reportSource(report: PegsSkillReport): 'learning' | 'ai-report' | 'other' {
  if (report.kind === 'ai-report') return 'ai-report';
  if (report.kind === 'growth-record') return 'learning';
  return 'other';
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function localDateKey(isoOrDate: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate;
  const date = new Date(isoOrDate);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function normalizePageSize(value: unknown): GrowthPageSize {
  return Number(value) === 50 ? 50 : 20;
}

export function normalizeArchiveScope(value: unknown): GrowthArchiveScope {
  if (value === 'archived' || value === 'all') return value;
  return 'recent';
}

export function normalizeDateField(value: unknown): GrowthDateField {
  return value === 'created' ? 'created' : 'occurred';
}

interface StateIndexes {
  analysisByRecord: Map<string, GrowthAnalysis>;
  analysisDigestByRecord: Map<string, GrowthAnalysisDigest>;
  confirmedKeywordsByRecord: Map<string, string[]>;
  knowledgeByRecord: Map<string, LinkedKnowledgeSummary[]>;
  skillsByRecord: Map<string, LinkedSkillSummary[]>;
  latestReportByRecord: Map<string, PegsSkillReport>;
}

function buildIndexes(state: PegsState): StateIndexes {
  const analysisByRecord = new Map<string, GrowthAnalysis>();
  const analysisDigestByRecord = new Map<string, GrowthAnalysisDigest>();
  const confirmedKeywordsByRecord = new Map<string, string[]>();

  for (const analysis of state.analyses) {
    const existing = analysisByRecord.get(analysis.recordId);
    if (existing && Date.parse(existing.analyzedAt) >= Date.parse(analysis.analyzedAt)) continue;
    analysisByRecord.set(analysis.recordId, analysis);

    const decisionByFinding = new Map(analysis.decisions.map(d => [d.findingId, d]));
    let confirmed = 0;
    let rejected = 0;
    let pending = 0;
    const confirmedWords: string[] = [];

    for (const finding of analysis.findings) {
      const decision = decisionByFinding.get(finding.id);
      const status = decision?.decision ?? 'pending';
      if (status === 'confirmed') {
        confirmed += 1;
        const effectiveName = decision?.editedName || finding.name;
        const effectiveDomain = decision?.editedDomain || finding.domain;
        if (effectiveName) confirmedWords.push(effectiveName);
        if (effectiveDomain) confirmedWords.push(effectiveDomain);
        for (const kp of finding.knowledgePoints) confirmedWords.push(kp);
        if (finding.evidenceQuote) confirmedWords.push(finding.evidenceQuote);
      } else if (status === 'rejected') {
        rejected += 1;
      } else {
        pending += 1;
      }
    }

    analysisDigestByRecord.set(analysis.recordId, {
      analysisId: analysis.id,
      findings: analysis.findings.length,
      confirmed,
      rejected,
      pending,
      model: analysis.model
    });
    if (confirmedWords.length > 0) {
      confirmedKeywordsByRecord.set(analysis.recordId, confirmedWords);
    }
  }

  const reportToRecord = new Map<string, string>();
  const latestReportByRecord = new Map<string, PegsSkillReport>();
  for (const report of state.skills?.reports ?? []) {
    if (!report.sourceRef) continue;
    reportToRecord.set(report.id, report.sourceRef);
    const prev = latestReportByRecord.get(report.sourceRef);
    if (!prev || Date.parse(report.createdAt) > Date.parse(prev.createdAt)) {
      latestReportByRecord.set(report.sourceRef, report);
    }
  }

  const skillSummaryById = new Map<string, LinkedSkillSummary>();
  const skillsByRecord = new Map<string, LinkedSkillSummary[]>();
  const skillSeenByRecord = new Map<string, Set<string>>();
  const pushSkillLink = (recordId: string, summary: LinkedSkillSummary): void => {
    let seen = skillSeenByRecord.get(recordId);
    if (!seen) {
      seen = new Set<string>();
      skillSeenByRecord.set(recordId, seen);
    }
    if (seen.has(summary.id)) return;
    seen.add(summary.id);
    let list = skillsByRecord.get(recordId);
    if (!list) {
      list = [];
      skillsByRecord.set(recordId, list);
    }
    list.push(summary);
  };

  for (const node of state.skills?.tree?.nodes ?? []) {
    const summary: LinkedSkillSummary = {
      id: node.id,
      name: node.name,
      domain: node.domain,
      score: node.score,
      kind: node.kind ?? 'skill'
    };
    skillSummaryById.set(node.id, summary);
    for (const sourceId of node.sources) {
      pushSkillLink(sourceId, summary);
      const mappedRecordId = reportToRecord.get(sourceId);
      if (mappedRecordId) {
        pushSkillLink(mappedRecordId, summary);
      }
    }
  }

  const knowledgeByRecord = new Map<string, LinkedKnowledgeSummary[]>();
  for (const entity of state.knowledge?.entities ?? []) {
    const summary: LinkedKnowledgeSummary = {
      id: entity.id,
      name: entity.name,
      type: entity.type,
      domain: entity.domain,
      definition: entity.definition,
      aliases: entity.aliases
    };
    for (const recordId of entity.sourceRecordIds) {
      let list = knowledgeByRecord.get(recordId);
      if (!list) {
        list = [];
        knowledgeByRecord.set(recordId, list);
      }
      list.push(summary);
      for (const abilityId of entity.abilityNodeIds ?? []) {
        const skillSummary = skillSummaryById.get(abilityId);
        if (skillSummary) {
          pushSkillLink(recordId, skillSummary);
        }
      }
    }
  }

  return {
    analysisByRecord,
    analysisDigestByRecord,
    confirmedKeywordsByRecord,
    knowledgeByRecord,
    skillsByRecord,
    latestReportByRecord
  };
}

function buildItems(state: PegsState, indexes: StateIndexes): GrowthArchiveItem[] {
  const items: GrowthArchiveItem[] = [];
  const linkedRecordIds = new Set<string>();

  for (const record of state.records) {
    linkedRecordIds.add(record.id);
    const occurredAt = record.occurredAt ?? record.createdAt;
    const occurredDate = record.date ?? localDateKey(occurredAt);
    const source = record.source ?? inferSource(record.content);
    const linkedKn = indexes.knowledgeByRecord.get(record.id) ?? [];
    const linkedSk = indexes.skillsByRecord.get(record.id) ?? [];
    const report = indexes.latestReportByRecord.get(record.id);

    items.push({
      kind: 'record',
      id: `record:${record.id}`,
      recordId: record.id,
      occurredDate,
      occurredAt,
      createdAt: record.createdAt,
      archivedAt: record.archivedAt ?? null,
      source,
      category: record.category,
      title: record.title,
      content: record.content,
      tags: record.tags ?? [],
      record,
      analysisSummary: indexes.analysisDigestByRecord.get(record.id),
      knowledgeCount: linkedKn.length,
      knowledgePreview: linkedKn.slice(0, 4).map(k => k.name),
      skillCount: linkedSk.length,
      skillPreview: linkedSk.slice(0, 4).map(s => s.name),
      reportStatus: report
        ? {
            status: report.status,
            createdNodes: report.createdNodes,
            updatedNodes: report.updatedNodes,
            skillCount: report.skillCount
          }
        : undefined
    });
  }

  for (const report of state.skills?.reports ?? []) {
    if (report.sourceRef && linkedRecordIds.has(report.sourceRef)) continue;
    const reportKey = `report:${report.id}`;
    const linkedKn = indexes.knowledgeByRecord.get(reportKey) ?? indexes.knowledgeByRecord.get(report.id) ?? [];
    const linkedSk = indexes.skillsByRecord.get(reportKey) ?? indexes.skillsByRecord.get(report.id) ?? [];
    items.push({
      kind: 'report',
      id: reportKey,
      recordId: report.id,
      occurredDate: localDateKey(report.createdAt),
      occurredAt: report.createdAt,
      createdAt: report.createdAt,
      archivedAt: null,
      source: reportSource(report),
      title: report.title,
      content: report.content,
      tags: [],
      report,
      knowledgeCount: linkedKn.length,
      knowledgePreview: linkedKn.slice(0, 4).map(k => k.name),
      skillCount: linkedSk.length,
      skillPreview: linkedSk.slice(0, 4).map(s => s.name),
      reportStatus: {
        status: report.status,
        createdNodes: report.createdNodes,
        updatedNodes: report.updatedNodes,
        skillCount: report.skillCount
      }
    });
  }

  return items;
}

function targetDateFor(item: GrowthArchiveItem, field: GrowthDateField): string {
  return field === 'created' ? localDateKey(item.createdAt) : item.occurredDate;
}

function itemMatchesTokens(
  item: GrowthArchiveItem,
  tokens: readonly string[],
  indexes: StateIndexes
): boolean {
  if (tokens.length === 0) return true;
  const parts: string[] = [
    item.title ?? '',
    item.content,
    item.tags.join(' '),
    item.category ? CATEGORY_ALIASES[item.category] : '',
    SOURCE_ALIASES[item.source]
  ];

  const confirmed = indexes.confirmedKeywordsByRecord.get(item.recordId);
  if (confirmed) parts.push(confirmed.join(' '));

  const linkedKn = indexes.knowledgeByRecord.get(item.recordId);
  if (linkedKn) {
    for (const k of linkedKn) {
      parts.push(k.name, k.domain, k.definition, k.aliases.join(' '));
    }
  }

  const linkedSk = indexes.skillsByRecord.get(item.recordId);
  if (linkedSk) {
    for (const s of linkedSk) parts.push(s.name, s.domain);
  }

  const haystack = parts.join('\n').toLowerCase();
  for (const token of tokens) {
    if (!haystack.includes(token)) return false;
  }
  return true;
}

export function queryGrowthArchive(
  state: PegsState,
  query: GrowthArchiveQuery = {}
): GrowthArchivePageResult {
  const indexes = buildIndexes(state);
  const allItems = buildItems(state, indexes);

  const archiveScope = normalizeArchiveScope(query.archive);
  const sourceFilter: GrowthSourceFilter =
    query.source === 'learning' || query.source === 'ai-report' || query.source === 'other'
      ? query.source
      : 'all';
  const categoryFilter = query.category && query.category !== 'all' ? query.category : 'all';
  const dateField = normalizeDateField(query.dateField);
  const yearFilter = query.year && /^\d{4}$/.test(query.year.trim()) ? query.year.trim() : 'all';
  const monthFilter = query.month && /^(0[1-9]|1[0-2])$/.test(query.month.trim()) ? query.month.trim() : 'all';
  const fromDate = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from.trim()) ? query.from.trim() : '';
  const toDate = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to.trim()) ? query.to.trim() : '';
  const tokens = (query.q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const pageSize = normalizePageSize(query.pageSize);

  const archiveCounts = { recent: 0, archived: 0, all: allItems.length };
  const yearsSet = new Set<string>();
  const sourceCounts = { all: 0, learning: 0, 'ai-report': 0, other: 0 };

  const matched: GrowthArchiveItem[] = [];

  for (const item of allItems) {
    if (item.archivedAt) archiveCounts.archived += 1;
    else archiveCounts.recent += 1;

    const itemDate = targetDateFor(item, dateField);
    if (itemDate && itemDate.length >= 4) {
      yearsSet.add(itemDate.slice(0, 4));
    }

    if (archiveScope === 'recent' && item.archivedAt) continue;
    if (archiveScope === 'archived' && !item.archivedAt) continue;
    if (categoryFilter !== 'all' && item.category !== categoryFilter) continue;

    if (yearFilter !== 'all' && (!itemDate || itemDate.slice(0, 4) !== yearFilter)) continue;
    if (monthFilter !== 'all' && (!itemDate || itemDate.slice(5, 7) !== monthFilter)) continue;
    if (fromDate && (!itemDate || itemDate < fromDate)) continue;
    if (toDate && (!itemDate || itemDate > toDate)) continue;

    if (!itemMatchesTokens(item, tokens, indexes)) continue;

    sourceCounts.all += 1;
    sourceCounts[item.source] += 1;

    if (sourceFilter !== 'all' && item.source !== sourceFilter) continue;
    matched.push(item);
  }

  matched.sort((left, right) => {
    const leftAt = dateField === 'created' ? left.createdAt : left.occurredAt;
    const rightAt = dateField === 'created' ? right.createdAt : right.occurredAt;
    const delta = Date.parse(rightAt) - Date.parse(leftAt);
    return delta !== 0 ? delta : right.id.localeCompare(left.id);
  });

  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = Number.isFinite(Number(query.page)) ? Math.floor(Number(query.page)) : 1;
  const page = Math.min(totalPages, Math.max(1, requestedPage));
  const start = (page - 1) * pageSize;

  return {
    items: matched.slice(start, start + pageSize),
    total,
    page,
    pageSize,
    totalPages,
    overallTotal: allItems.length,
    archiveCounts,
    sourceCounts,
    availableYears: [...yearsSet].sort((a, b) => b.localeCompare(a))
  };
}

export function getGrowthRecordDetail(state: PegsState, idOrKey: string): GrowthRecordDetail | null {
  const indexes = buildIndexes(state);
  const allItems = buildItems(state, indexes);
  const cleanId = idOrKey.replace(/^record:/, '');
  const item = allItems.find(entry => entry.id === idOrKey || entry.recordId === cleanId);
  if (!item) return null;

  return {
    item,
    linkedKnowledge: indexes.knowledgeByRecord.get(item.recordId) ?? [],
    linkedSkills: indexes.skillsByRecord.get(item.recordId) ?? [],
    analysis: indexes.analysisByRecord.get(item.recordId) ?? null
  };
}
