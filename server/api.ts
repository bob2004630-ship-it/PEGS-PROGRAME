import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { assertSafeAiEndpoint, ollamaStatus, testAiProvider } from './ollama.js';
import { acceptedQuestsForRepository, consumeState, createScan, createSession, dbHealth, deleteSession, getAiRuntimeSettings, getAiSettings, getCareerTarget, getCurrentQuest, getLatestScan, getPassportSettings, getPublicPassport, getScan, getSession, registerWebhookDelivery, saveAiSettings, saveCareerTarget, saveQuest, saveState, saveUser, setPassportPublic } from './db.js';
import { enqueueScan, queueHealth } from './queue.js';
import { recommendQuest } from './quests.js';
import { generateCareerTarget } from './career.js';
import { buildPublicPassport } from './passport.js';
import { analyzeGrowthInsight, analyzeGrowthRecord, GrowthAiError, resolveGrowthAiConfig, type GrowthAiRuntimeSettings } from './growth-ai.js';
import { GROWTH_SKILL_KEYS } from '../shared/growth-analysis.js';
import { extractSkills, SKILL_EXTRACTION_MAX_TEXT, type KnownSkillHint } from './skill-extraction.js';
import { extractKnowledge, KNOWLEDGE_EXTRACTION_MAX_CHARS, type KnownEntityHint } from './knowledge-extraction.js';
import { pegsStore, stateCounts } from './pegs-store.js';
import { isPegsStateEmpty, type PegsCategory, type PegsState } from '../shared/pegs-state.js';
import { sanitizeGrowthRecord } from '../src/growth-store.js';
import {
  getGrowthRecordDetail,
  normalizeArchiveScope,
  normalizeDateField,
  normalizePageSize,
  queryGrowthArchive,
  type GrowthSourceFilter
} from '../shared/growth-archive.js';
import { exportTasksPayload, importTasksPayload, TaskValidationError } from '../shared/tasks.js';
import {
  GROWTH_GOAL_MAX_LENGTH,
  GROWTH_INSIGHT_MAX_CHARS,
  GROWTH_INSIGHT_MAX_RECORDS,
  normalizeGoalText,
  type ConfirmedSkill,
  type InsightSourceRecord
} from '../shared/growth-insight.js';
import type { AiProvider, AnalysisResult, SkillKey } from '../shared/types.js';

const COOKIE = 'devtree_session';
/**
 * Same value as `GROWTH_CONTENT_MAX_LENGTH`: a report that fits in storage must be
 * analysable. The model call itself is chunked in server/growth-ai.ts.
 */
const GROWTH_CONTENT_LIMIT = 20_000;
const GROWTH_CATEGORIES = new Set(['learning', 'work', 'project', 'other']);
const growthRateWindow = new Map<string, number[]>();

function clientKey(req: IncomingMessage): string {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0]?.trim();
  return forwarded || req.socket.remoteAddress || 'local';
}

/** Small in-process guard so a stray double click cannot fan out into repeated paid calls. */
function growthRateLimited(req: IncomingMessage, limit = 8, windowMs = 60_000, bucket = 'analyze'): boolean {
  const key = `${bucket}:${clientKey(req)}`;
  const now = Date.now();
  if (growthRateWindow.size > 5000) growthRateWindow.clear();
  const recent = (growthRateWindow.get(key) || []).filter(stamp => now - stamp < windowMs);
  if (recent.length >= limit) {
    growthRateWindow.set(key, recent);
    return true;
  }
  recent.push(now);
  growthRateWindow.set(key, recent);
  return false;
}

/** Normalises optional knowledge hints so the model can reuse existing names. */
function knownEntityHints(value: unknown): KnownEntityHint[] {
  if (!Array.isArray(value)) return [];
  const hints: KnownEntityHint[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.name !== 'string') continue;
    const name = raw.name.trim().slice(0, 80);
    if (!name) continue;
    hints.push({
      name,
      type: typeof raw.type === 'string' ? raw.type.trim().slice(0, 20) : '',
      domain: typeof raw.domain === 'string' ? raw.domain.trim().slice(0, 40) : ''
    });
    if (hints.length >= 200) break;
  }
  return hints;
}

/** Normalises optional tree hints so the model can reuse existing skill names. */
function knownSkillHints(value: unknown): KnownSkillHint[] {
  if (!Array.isArray(value)) return [];
  const hints: KnownSkillHint[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.name !== 'string') continue;
    const name = raw.name.trim().slice(0, 60);
    if (!name) continue;
    const aliases = Array.isArray(raw.aliases)
      ? raw.aliases.filter((alias): alias is string => typeof alias === 'string').map(alias => alias.trim().slice(0, 40)).filter(Boolean).slice(0, 6)
      : [];
    const score = Number(raw.score);
    hints.push({
      name,
      aliases,
      domain: typeof raw.domain === 'string' ? raw.domain.trim().slice(0, 40) : '',
      score: Number.isFinite(score) ? score : null
    });
    if (hints.length >= 120) break;
  }
  return hints;
}

/** Saved account settings win; a missing session or database falls back to environment config. */
async function growthAiSettings(req: IncomingMessage): Promise<GrowthAiRuntimeSettings | null> {
  try {
    const current = await session(req);
    if (!current) return null;
    const saved = await getAiRuntimeSettings(current.githubId);
    return { provider: saved.provider, baseUrl: saved.baseUrl, model: saved.model, apiKey: saved.apiKey };
  } catch {
    return null;
  }
}

function cookies(req: IncomingMessage): Record<string,string> { return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map(part => part.trim().split('=').map(decodeURIComponent) as [string,string])); }
function json(res: ServerResponse, status: number, data: unknown) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); }
function redirect(res: ServerResponse, location: string, cookie?: string) { const headers: Record<string,string> = { location }; if (cookie) headers['set-cookie'] = cookie; res.writeHead(302, headers); res.end(); }
export function resolveAppUrl(req:IncomingMessage,configured=process.env.APP_URL){
  if(configured?.trim()){
    const value=new URL(configured.trim());
    if(!['http:','https:'].includes(value.protocol)||value.username||value.password||value.pathname!=='/'||value.search||value.hash)throw new Error('APP_URL must be a valid HTTP(S) origin without credentials, path, query, or fragment.');
    return value.origin;
  }
  const host=String(req.headers.host||'');
  let hostname='';try{hostname=new URL(`http://${host}`).hostname.toLowerCase()}catch{throw new Error('APP_URL is required.')}
  if(!['localhost','127.0.0.1','[::1]','::1'].includes(hostname))throw new Error('APP_URL must be configured for non-local requests.');
  return `http://${host}`;
}
function appUrl(req:IncomingMessage){return resolveAppUrl(req)}
function session(req: IncomingMessage) { return getSession(cookies(req)[COOKIE]); }
async function rawBody(req:IncomingMessage,limit=2_000_000):Promise<Buffer>{const chunks:Buffer[]=[];let size=0;for await(const chunk of req){const value=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=value.length;if(size>limit)throw new Error(`Request body exceeds the ${Math.round(limit/1_000_000)} MB limit.`);chunks.push(value)}return Buffer.concat(chunks)}
async function jsonBody<T>(req:IncomingMessage):Promise<T>{const body=await rawBody(req);return JSON.parse(body.toString('utf8')||'{}') as T}
async function pegsJsonBody<T>(req:IncomingMessage):Promise<T>{const body=await rawBody(req,32_000_000);return JSON.parse(body.toString('utf8')||'{}') as T}

/**
 * PEGS is a single-user local application: its data endpoints only answer a
 * browser running on this machine. The socket address check blocks a LAN client;
 * the Host check blocks DNS-rebinding tricks that reach 127.0.0.1 with a foreign
 * Host header.
 */
function isLoopbackRequest(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress || '';
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false;
  const host = String(req.headers.host || '');
  let hostname = '';
  try {
    hostname = new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}
export function verifyWebhookSignature(body:Buffer,signature:string|undefined,secret=process.env.GITHUB_WEBHOOK_SECRET):boolean{if(!secret||!signature)return false;const expected=`sha256=${crypto.createHmac('sha256',secret).update(body).digest('hex')}`;return expected.length===signature.length&&crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(signature))}
function aiInput(body:{provider?:unknown;baseUrl?:unknown;model?:unknown;apiKey?:unknown}){if(body.provider!=='ollama'&&body.provider!=='openai-compatible')throw new Error('Choose a supported AI provider.');if(typeof body.baseUrl!=='string'||typeof body.model!=='string'||typeof body.apiKey!=='string')throw new Error('AI settings are incomplete.');if(body.baseUrl.length>500||!body.model.trim()||body.model.length>200||body.apiKey.length>1000)throw new Error('AI settings contain an invalid URL, model, or key.');return{provider:body.provider as AiProvider,baseUrl:assertSafeAiEndpoint(body.provider,body.baseUrl),model:body.model.trim(),apiKey:body.apiKey.trim()||undefined}}

export async function handleApiRequest(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url||'/', appUrl(req));
  if(url.pathname==='/api/webhooks/github'&&req.method==='POST'){
    const body=await rawBody(req);if(!verifyWebhookSignature(body,req.headers['x-hub-signature-256'] as string|undefined))return json(res,401,{error:'Invalid webhook signature.'});
    const event=String(req.headers['x-github-event']||'unknown');const delivery=String(req.headers['x-github-delivery']||'');if(!delivery)return json(res,400,{error:'GitHub delivery ID is missing.'});if(!await registerWebhookDelivery(delivery,event))return json(res,202,{ok:true,duplicate:true});if(event!=='push')return json(res,202,{ok:true,ignored:true});
    const payload=JSON.parse(body.toString('utf8')) as {repository?:{full_name?:string}};const repository=payload.repository?.full_name;if(!repository)return json(res,400,{error:'Repository is missing.'});
    const quests=await acceptedQuestsForRepository(repository);let scans=0;for(const githubId of new Set(quests.map(quest=>quest.githubId))){const scan=await createScan(githubId);if(scan.created){await enqueueScan(scan.id);scans++}}return json(res,202,{ok:true,scans});
  }
  if (url.pathname.startsWith('/api/pegs/')) {
    if (!isLoopbackRequest(req)) return json(res, 403, { error: 'PEGS local data is only available from this computer.' });
    const body = async <T>(): Promise<T | null> => {
      try {
        return await pegsJsonBody<T>(req);
      } catch {
        return null;
      }
    };

    /**
     * V0.6.1: every write must name the revision it read. A missing header is a
     * 428 (the V0.6.0 client), a stale number is a 409, and the newest state is
     * always returned so the caller can merge and retry once.
     */
    const expectedRevision = (): number | null => {
      const raw = req.headers['x-pegs-revision'];
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (value === undefined || value === '') return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
    };
    type CheckedOutcome =
      | { ok: true; state: PegsState; revision: number }
      | { ok: false; status: number; body: Record<string, unknown> };
    const checkedPatch = async (patch: (current: PegsState) => Partial<PegsState>): Promise<CheckedOutcome> => {
      const expected = expectedRevision();
      if (expected === null) {
        const current = await pegsStore.readState();
        return {
          ok: false,
          status: 428,
          body: {
            code: 'revision_required',
            error: 'This client did not send the revision it read; reload before saving.',
            revision: current.state.revision,
            state: current.state
          }
        };
      }
      const result = await pegsStore.patchStateChecked(patch, expected);
      if (result.conflict) {
        return {
          ok: false,
          status: 409,
          body: {
            code: 'revision_conflict',
            error: 'This browser tab was behind. Reload and merge the newest state.',
            revision: result.revision,
            state: result.state
          }
        };
      }
      return { ok: true, state: result.state, revision: result.revision };
    };
    const conflict = (outcome: CheckedOutcome) =>
      outcome.ok ? null : json(res, outcome.status, outcome.body);

    if (url.pathname === '/api/pegs/state' && req.method === 'GET') {
      const read = await pegsStore.readState();
      if (url.searchParams.get('summary') === '1' && !isPegsStateEmpty(read.state)) {
        const omitted = read.state.records.length > 20;
        return json(res, 200, {
          ...read,
          counts: stateCounts(read.state),
          recordsOmitted: omitted,
          state: omitted ? { ...read.state, records: read.state.records.slice(0, 20) } : read.state
        });
      }
      return json(res, 200, read);
    }
    if (url.pathname === '/api/pegs/state' && req.method === 'PUT') {
      const payload = await body<unknown>();
      if (payload === null) return json(res, 400, { error: 'The state payload must be valid JSON.' });
      const outcome = await checkedPatch(() => payload as Partial<PegsState>);
      const refused = conflict(outcome);
      if (refused) return refused;
      if (!outcome.ok) return;
      return json(res, 200, {
        state: outcome.state,
        counts: stateCounts(outcome.state),
        revision: outcome.revision,
        dataDir: pegsStore.dataDir
      });
    }
    if (url.pathname === '/api/pegs/import' && req.method === 'POST') {
      const payload = await body<Record<string, unknown>>();
      if (!payload) return json(res, 400, { error: 'The import payload must be valid JSON.' });
      const result = await pegsStore.importState(payload, { force: payload.force === true });
      return json(res, result.imported ? 201 : 409, result);
    }

    if (url.pathname === '/api/pegs/records') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        if (url.searchParams.get('paged') === '1') {
          const sourceParam = url.searchParams.get('source') ?? 'all';
          const source: GrowthSourceFilter =
            sourceParam === 'learning' || sourceParam === 'ai-report' || sourceParam === 'other'
              ? sourceParam
              : 'all';
          const categoryParam = url.searchParams.get('category') ?? 'all';
          const category: 'all' | PegsCategory =
            categoryParam === 'learning' || categoryParam === 'work' || categoryParam === 'project' || categoryParam === 'other'
              ? categoryParam
              : 'all';
          const result = queryGrowthArchive(state, {
            archive: normalizeArchiveScope(url.searchParams.get('archive')),
            source,
            category,
            dateField: normalizeDateField(url.searchParams.get('dateField')),
            year: url.searchParams.get('year') ?? 'all',
            month: url.searchParams.get('month') ?? 'all',
            from: url.searchParams.get('from') ?? '',
            to: url.searchParams.get('to') ?? '',
            q: url.searchParams.get('q') ?? '',
            page: Number(url.searchParams.get('page') ?? '1'),
            pageSize: normalizePageSize(url.searchParams.get('pageSize'))
          });
          return json(res, 200, { ...result, updatedAt: state.updatedAt, revision: state.revision });
        }
        return json(res, 200, { records: state.records, updatedAt: state.updatedAt, revision: state.revision });
      }
      if (req.method === 'PUT') {
        const payload = await body<{ records?: unknown } | unknown[]>();
        const list = Array.isArray(payload) ? payload : payload?.records;
        if (!Array.isArray(list)) return json(res, 400, { error: 'records must be an array.' });
        const outcome = await checkedPatch(() => ({ records: list as PegsState['records'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          records: outcome.state.records,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/records/detail' && req.method === 'GET') {
      const id = url.searchParams.get('id')?.trim();
      if (!id) return json(res, 400, { error: 'Record id is required.' });
      const { state } = await pegsStore.readState();
      const detail = getGrowthRecordDetail(state, id);
      if (!detail) return json(res, 404, { error: 'Growth record not found.' });
      return json(res, 200, { ...detail, revision: state.revision });
    }
    if (url.pathname === '/api/pegs/records/archive' && req.method === 'POST') {
      const payload = await body<{ id?: unknown; archived?: unknown }>();
      const id = typeof payload?.id === 'string' ? payload.id.trim() : '';
      if (!id || typeof payload?.archived !== 'boolean') {
        return json(res, 400, { error: 'id and archived (boolean) are required.' });
      }
      const archivedFlag = payload.archived;
      let targetRecord: PegsState['records'][number] | null = null;
      const outcome = await checkedPatch(current => {
        const idx = current.records.findIndex(r => r.id === id);
        if (idx < 0) return {};
        const currentRec = current.records[idx]!;
        const nowIso = new Date().toISOString();
        const updated = {
          ...currentRec,
          archivedAt: archivedFlag ? (currentRec.archivedAt || nowIso) : null,
          updatedAt: nowIso
        };
        targetRecord = updated;
        const nextRecords = [...current.records];
        nextRecords[idx] = updated;
        return { records: nextRecords };
      });
      const refused = conflict(outcome);
      if (refused) return refused;
      if (!outcome.ok) return;
      if (!targetRecord) return json(res, 404, { error: 'Growth record not found.' });
      return json(res, 200, {
        record: targetRecord,
        counts: stateCounts(outcome.state),
        revision: outcome.revision
      });
    }
    if (url.pathname === '/api/pegs/records/create' && req.method === 'POST') {
      const payload = await body<{ record?: unknown }>();
      const candidate = sanitizeGrowthRecord(payload?.record ?? payload);
      if (!candidate) {
        return json(res, 400, { error: 'Valid growth record is required.' });
      }
      let storedRecord: PegsState['records'][number] = candidate;
      let duplicate = false;
      const outcome = await checkedPatch(current => {
        const existing = current.records.find(r => r.id === candidate.id);
        if (existing) {
          storedRecord = existing;
          duplicate = true;
          return {};
        }
        return { records: [candidate, ...current.records] };
      });
      const refused = conflict(outcome);
      if (refused) return refused;
      if (!outcome.ok) return;
      return json(res, duplicate ? 200 : 201, {
        record: storedRecord,
        duplicate,
        counts: stateCounts(outcome.state),
        revision: outcome.revision
      });
    }
    if (url.pathname === '/api/pegs/records/delete' && req.method === 'POST') {
      const payload = await body<{ id?: unknown }>();
      const id = typeof payload?.id === 'string' ? payload.id.trim() : '';
      if (!id) return json(res, 400, { error: 'Record id is required.' });
      let found = false;
      const outcome = await checkedPatch(current => {
        if (!current.records.some(r => r.id === id)) return {};
        found = true;
        return { records: current.records.filter(r => r.id !== id) };
      });
      const refused = conflict(outcome);
      if (refused) return refused;
      if (!outcome.ok) return;
      if (!found) return json(res, 404, { error: 'Growth record not found.' });
      return json(res, 200, {
        deleted: true,
        id,
        counts: stateCounts(outcome.state),
        revision: outcome.revision
      });
    }
    if (url.pathname === '/api/pegs/analyses') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { analyses: state.analyses, updatedAt: state.updatedAt });
      }
      if (req.method === 'PUT') {
        const payload = await body<{ analyses?: unknown } | unknown[]>();
        const list = Array.isArray(payload) ? payload : payload?.analyses;
        if (!Array.isArray(list)) return json(res, 400, { error: 'analyses must be an array.' });
        const outcome = await checkedPatch(() => ({ analyses: list as PegsState['analyses'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          analyses: outcome.state.analyses,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/insights') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { insights: state.insights, updatedAt: state.updatedAt });
      }
      if (req.method === 'PUT') {
        const payload = await body<{ insights?: unknown } | unknown[]>();
        const list = Array.isArray(payload) ? payload : payload?.insights;
        if (!Array.isArray(list)) return json(res, 400, { error: 'insights must be an array.' });
        const outcome = await checkedPatch(() => ({ insights: list as PegsState['insights'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          insights: outcome.state.insights,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/goal') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { goal: state.goal, updatedAt: state.updatedAt });
      }
      if (req.method === 'PUT') {
        const payload = await body<{ goal?: unknown } | unknown>();
        const goal = payload && typeof payload === 'object' && !Array.isArray(payload) && 'goal' in payload ? payload.goal : payload;
        const outcome = await checkedPatch(() => ({ goal: (goal ?? null) as PegsState['goal'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          goal: outcome.state.goal,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/skills') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { skills: state.skills, updatedAt: state.updatedAt });
      }
      if (req.method === 'PUT') {
        const payload = await body<Record<string, unknown>>();
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return json(res, 400, { error: 'skills must be an object.' });
        }
        const patch: Partial<PegsState['skills']> = {};
        if ('tree' in payload) patch.tree = payload.tree as PegsState['skills']['tree'];
        if (Array.isArray(payload.reports)) patch.reports = payload.reports as PegsState['skills']['reports'];
        if (Array.isArray(payload.snapshots)) patch.snapshots = payload.snapshots as PegsState['skills']['snapshots'];
        const outcome = await checkedPatch(current => ({ skills: { ...current.skills, ...patch } }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          skills: outcome.state.skills,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/knowledge') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { knowledge: state.knowledge, updatedAt: state.updatedAt });
      }
      if (req.method === 'PUT') {
        const payload = await body<Record<string, unknown>>();
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return json(res, 400, { error: 'knowledge must be an object.' });
        }
        const knowledge = 'knowledge' in payload ? payload.knowledge : payload;
        if (!knowledge || typeof knowledge !== 'object' || Array.isArray(knowledge)) {
          return json(res, 400, { error: 'knowledge must be an object.' });
        }
        const outcome = await checkedPatch(() => ({ knowledge: knowledge as PegsState['knowledge'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          knowledge: outcome.state.knowledge,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/tasks') {
      if (req.method === 'GET') {
        const { state } = await pegsStore.readState();
        return json(res, 200, { tasks: state.tasks, updatedAt: state.updatedAt, revision: state.revision });
      }
      if (req.method === 'PUT') {
        const payload = await body<Record<string, unknown>>();
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          return json(res, 400, { error: 'tasks must be an object.' });
        }
        const tasks = 'tasks' in payload && !Array.isArray(payload.tasks) ? payload.tasks : payload;
        if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks)) {
          return json(res, 400, { error: 'tasks must be an object.' });
        }
        const outcome = await checkedPatch(() => ({ tasks: tasks as PegsState['tasks'] }));
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          tasks: outcome.state.tasks,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      }
    }
    if (url.pathname === '/api/pegs/tasks/export' && req.method === 'GET') {
      const { state } = await pegsStore.readState();
      return json(res, 200, exportTasksPayload(state.tasks));
    }
    if (url.pathname === '/api/pegs/tasks/import' && req.method === 'POST') {
      const payload = await body<unknown>();
      if (payload === null) return json(res, 400, { error: 'The tasks import payload must be valid JSON.' });
      try {
        let importStats: {
          importedCount: number;
          updatedCount: number;
          skippedCount: number;
          invalidCount: number;
          eventsAdded: number;
        } = { importedCount: 0, updatedCount: 0, skippedCount: 0, invalidCount: 0, eventsAdded: 0 };
        const outcome = await checkedPatch(current => {
          const result = importTasksPayload(current.tasks, payload);
          importStats = {
            importedCount: result.importedCount,
            updatedCount: result.updatedCount,
            skippedCount: result.skippedCount,
            invalidCount: result.invalidCount,
            eventsAdded: result.eventsAdded
          };
          return { tasks: result.state };
        });
        const refused = conflict(outcome);
        if (refused) return refused;
        if (!outcome.ok) return;
        return json(res, 200, {
          tasks: outcome.state.tasks,
          ...importStats,
          counts: stateCounts(outcome.state),
          revision: outcome.revision
        });
      } catch (error) {
        if (error instanceof TaskValidationError) {
          return json(res, 400, { error: error.message });
        }
        throw error;
      }
    }
    if (url.pathname === '/api/pegs/memory' && req.method === 'GET') {
      return json(res, 200, await pegsStore.readMemory());
    }
    if (url.pathname === '/api/pegs/memory' && req.method === 'PUT') {
      const payload = await body<{ memory?: unknown } | unknown>();
      if (payload === null) return json(res, 400, { error: 'The memory payload must be valid JSON.' });
      const value = payload && typeof payload === 'object' && !Array.isArray(payload) && 'memory' in payload ? payload.memory : payload;
      const memory = await pegsStore.saveMemory(value);
      return json(res, 200, { memory, dataDir: pegsStore.dataDir });
    }
    if (url.pathname === '/api/pegs/memory/rebuild' && req.method === 'POST') {
      const archived = await pegsStore.archiveMemory('rebuild');
      return json(res, 200, { ok: true, ...archived, dataDir: pegsStore.dataDir });
    }
    return json(res, 404, { error: 'Not found' });
  }
  if (url.pathname === '/api/health') { const [database,queue,ollama]=await Promise.all([dbHealth(),queueHealth(),ollamaStatus()]); return json(res, database&&queue?200:503, { ok: database&&queue, database, queue, oauthConfigured: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET), ollama }); }
  if (url.pathname === '/api/auth/status') {
    const current = await session(req);
    return json(res, 200, { connected: Boolean(current), user: current?.user || null, oauthConfigured: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET) });
  }
  const publicPassportMatch=url.pathname.match(/^\/api\/passports\/([A-Za-z0-9-]+)$/);
  if(publicPassportMatch&&req.method==='GET'){
    const row=await getPublicPassport(publicPassportMatch[1]);if(!row)return json(res,404,{error:'This Developer Passport is private or unavailable.'});
    return json(res,200,buildPublicPassport(row.result as AnalysisResult,row.xp));
  }
  if (url.pathname === '/api/auth/github') {
    console.log(`[auth] GitHub authorization started at ${new Date().toISOString()}`);
    if (!process.env.GITHUB_CLIENT_ID) return redirect(res, '/?demo=1');
    const state = crypto.randomBytes(24).toString('hex'); await saveState(state);
    const params = new URLSearchParams({ client_id: process.env.GITHUB_CLIENT_ID, redirect_uri: `${appUrl(req)}/api/auth/callback`, scope: process.env.GITHUB_OAUTH_SCOPE || 'read:user', state });
    return redirect(res, `https://github.com/login/oauth/authorize?${params}`);
  }
  if (url.pathname === '/api/auth/callback') {
    const state = url.searchParams.get('state');
    if (!state || !await consumeState(state)) return redirect(res, '/?error=oauth_state');
    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code: url.searchParams.get('code'), redirect_uri: `${appUrl(req)}/api/auth/callback` }) });
    const tokenData = await tokenResponse.json(); if (!tokenData.access_token) return redirect(res, '/?error=oauth_token');
    const userResponse = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${tokenData.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'DEVTREE' } });
    const user = await userResponse.json(); await saveUser(user, tokenData); const id = await createSession(user.id);
    return redirect(res, '/?connected=1', `${COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${appUrl(req).startsWith('https') ? '; Secure' : ''}`);
  }
  if (url.pathname === '/api/auth/logout' && req.method === 'POST') { const id = cookies(req)[COOKIE]; await deleteSession(id); res.setHeader('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`); return json(res, 200, { ok: true }); }
  if (url.pathname === '/api/analyze' && req.method === 'POST') {
    const current = await session(req); if (!current) return json(res, 401, { error: 'Connect GitHub before scanning repositories.' });
    const scan=await createScan(current.githubId,10);if(scan.rateLimited)return json(res,429,{error:'Please wait 10 seconds before starting another scan.'});if(scan.created)await enqueueScan(scan.id);const record=await getScan(scan.id,current.githubId);return json(res,202,record);
  }
  if (url.pathname === '/api/scans/latest' && req.method === 'GET') { const current=await session(req); if(!current)return json(res,401,{error:'Authentication required.'}); return json(res,200,await getLatestScan(current.githubId)); }
  if(url.pathname==='/api/passport/settings'&&req.method==='GET'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});return json(res,200,{...await getPassportSettings(current.githubId),login:current.user.login})}
  if(url.pathname==='/api/passport/settings'&&req.method==='PUT'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});const body=await jsonBody<{isPublic?:unknown}>(req);if(typeof body.isPublic!=='boolean')return json(res,400,{error:'isPublic must be a boolean.'});return json(res,200,{...await setPassportPublic(current.githubId,body.isPublic),login:current.user.login})}
  if(url.pathname==='/api/ai-settings'&&req.method==='GET'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});return json(res,200,await getAiSettings(current.githubId))}
  if(url.pathname==='/api/ai-settings'&&req.method==='PUT'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});try{return json(res,200,await saveAiSettings(current.githubId,aiInput(await jsonBody(req))))}catch(error){return json(res,400,{error:error instanceof Error?error.message:'Invalid AI settings.'})}}
  if(url.pathname==='/api/ai-settings/test'&&req.method==='POST'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});try{const input=aiInput(await jsonBody(req));const saved=await getAiRuntimeSettings(current.githubId);return json(res,200,await testAiProvider({...input,apiKey:input.apiKey||saved.apiKey}))}catch(error){return json(res,400,{error:error instanceof Error?error.message:'Invalid AI settings.'})}}
  if(url.pathname==='/api/career-target'&&req.method==='GET'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});return json(res,200,await getCareerTarget(current.githubId))}
  if(url.pathname==='/api/career-target'&&req.method==='POST'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});const body=await jsonBody<{role?:string;jobDescription?:string}>(req);if(!body.role?.trim()||body.role.length>100||Number(body.jobDescription?.length||0)>8000)return json(res,400,{error:'Enter a role (max 100 characters) and a job description under 8,000 characters.'});const scan=await getLatestScan(current.githubId);if(!scan?.result)return json(res,409,{error:'Complete a code scan before generating a career target.'});return json(res,201,await saveCareerTarget(current.githubId,generateCareerTarget(scan.result as AnalysisResult,body.role,body.jobDescription||'')))}
  if(url.pathname==='/api/quests/current'&&req.method==='GET'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});return json(res,200,await getCurrentQuest(current.githubId))}
  if(url.pathname==='/api/quests/recommended'&&req.method==='GET'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});const scan=await getLatestScan(current.githubId);if(!scan?.result)return json(res,409,{error:'Complete a code scan before generating a quest.'});return json(res,200,recommendQuest(scan.result as AnalysisResult))}
  if(url.pathname==='/api/quests/accept'&&req.method==='POST'){const current=await session(req);if(!current)return json(res,401,{error:'Authentication required.'});const existing=await getCurrentQuest(current.githubId);if(existing?.status==='accepted')return json(res,200,existing);const scan=await getLatestScan(current.githubId);if(!scan?.result)return json(res,409,{error:'Complete a code scan before accepting a quest.'});const quest=recommendQuest(scan.result as AnalysisResult);if(!quest.baselineSha)return json(res,409,{error:'Run a fresh Evidence V2 scan before accepting this quest.'});return json(res,201,await saveQuest(current.githubId,quest))}
  if (url.pathname === '/api/growth/ai-status' && req.method === 'GET') {
    const { config, reason } = resolveGrowthAiConfig(await growthAiSettings(req));
    return json(res, 200, {
      configured: Boolean(config),
      provider: config?.provider,
      model: config?.model,
      source: config?.source,
      reason: config ? undefined : reason || 'AI is not configured.'
    });
  }
  if (url.pathname === '/api/growth/analyze' && req.method === 'POST') {
    let payload: { content?: unknown; category?: unknown };
    try {
      payload = await jsonBody<{ content?: unknown; category?: unknown }>(req);
    } catch {
      return json(res, 400, { error: 'The request body must be valid JSON.', code: 'invalid_input' });
    }
    if (typeof payload.content !== 'string') return json(res, 400, { error: 'A growth record is required.', code: 'invalid_input' });
    const content = payload.content.trim();
    if (content.length === 0 || content.length > GROWTH_CONTENT_LIMIT) {
      return json(res, 400, { error: `The growth record must contain 1–${GROWTH_CONTENT_LIMIT} characters.`, code: 'invalid_input' });
    }
    if (growthRateLimited(req)) return json(res, 429, { error: 'Too many analyses. Wait a minute before trying again.', code: 'rate_limited' });
    const category = typeof payload.category === 'string' && GROWTH_CATEGORIES.has(payload.category) ? payload.category : 'other';
    const { config, reason } = resolveGrowthAiConfig(await growthAiSettings(req));
    if (!config) return json(res, 503, { error: reason || 'AI is not configured.', code: 'ai_not_configured' });
    try {
      const { analysis, latencyMs } = await analyzeGrowthRecord({ content, category }, config);
      return json(res, 200, { analysis, latencyMs });
    } catch (error) {
      if (error instanceof GrowthAiError) return json(res, error.status, { error: error.message, code: error.code });
      return json(res, 502, { error: error instanceof Error ? error.message : 'Growth analysis failed.', code: 'ai_request_failed' });
    }
  }
  if (url.pathname === '/api/growth/insight' && req.method === 'POST') {
    let payload: { records?: unknown; goal?: unknown; confirmedSkills?: unknown; previousSummary?: unknown; memoryMode?: unknown };
    try {
      payload = await jsonBody<{ records?: unknown; goal?: unknown; confirmedSkills?: unknown; previousSummary?: unknown; memoryMode?: unknown }>(req);
    } catch {
      return json(res, 400, { error: 'The request body must be valid JSON.', code: 'invalid_input' });
    }
    if (!Array.isArray(payload.records) || payload.records.length === 0) {
      return json(res, 400, { error: 'At least one growth record is required for an insight.', code: 'invalid_input' });
    }
    if (payload.records.length > GROWTH_INSIGHT_MAX_RECORDS) {
      return json(res, 400, { error: `An insight can use at most ${GROWTH_INSIGHT_MAX_RECORDS} records.`, code: 'invalid_input' });
    }

    const records: InsightSourceRecord[] = [];
    const seen = new Set<string>();
    let totalChars = 0;
    for (const item of payload.records) {
      if (typeof item !== 'object' || item === null) {
        return json(res, 400, { error: 'Every record must be an object with id, content and createdAt.', code: 'invalid_input' });
      }
      const raw = item as Record<string, unknown>;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id || id.length > 128 || seen.has(id)) {
        return json(res, 400, { error: 'Record ids must be unique strings of at most 128 characters.', code: 'invalid_input' });
      }
      const content = typeof raw.content === 'string' ? raw.content.trim() : '';
      if (content.length === 0 || content.length > GROWTH_CONTENT_LIMIT) {
        return json(res, 400, { error: `Each record must contain 1–${GROWTH_CONTENT_LIMIT} characters.`, code: 'invalid_input' });
      }
      const stamp = typeof raw.createdAt === 'string' ? Date.parse(raw.createdAt) : Number.NaN;
      if (!Number.isFinite(stamp)) {
        return json(res, 400, { error: 'Each record needs a valid ISO createdAt timestamp.', code: 'invalid_input' });
      }
      seen.add(id);
      records.push({
        id,
        content,
        createdAt: new Date(stamp).toISOString(),
        category: typeof raw.category === 'string' && GROWTH_CATEGORIES.has(raw.category) ? raw.category : 'other'
      });
      totalChars += content.length;
    }
    if (totalChars > GROWTH_INSIGHT_MAX_CHARS) {
      return json(res, 400, { error: `The selected records exceed the ${GROWTH_INSIGHT_MAX_CHARS} character insight limit.`, code: 'invalid_input' });
    }
    if (typeof payload.goal === 'string' && payload.goal.trim().length > GROWTH_GOAL_MAX_LENGTH) {
      return json(res, 400, { error: `The growth goal must stay under ${GROWTH_GOAL_MAX_LENGTH} characters.`, code: 'invalid_input' });
    }
    const goal = normalizeGoalText(payload.goal);

    const confirmedSkills: ConfirmedSkill[] = [];
    if (Array.isArray(payload.confirmedSkills)) {
      for (const item of payload.confirmedSkills.slice(0, 20)) {
        if (typeof item !== 'object' || item === null) continue;
        const raw = item as Record<string, unknown>;
        const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
        if (!name) continue;
        const key = typeof raw.skillKey === 'string' ? raw.skillKey.trim() : '';
        confirmedSkills.push({
          name,
          skillKey: (GROWTH_SKILL_KEYS as readonly string[]).includes(key) ? (key as SkillKey) : null,
          recordId: typeof raw.recordId === 'string' ? raw.recordId.trim().slice(0, 128) : ''
        });
      }
    }

    if (growthRateLimited(req, 4, 60_000, 'insight')) {
      return json(res, 429, { error: 'Too many insight runs. Wait a minute before trying again.', code: 'rate_limited' });
    }
    const { config, reason } = resolveGrowthAiConfig(await growthAiSettings(req));
    if (!config) return json(res, 503, { error: reason || 'AI is not configured.', code: 'ai_not_configured' });
    try {
      const { insight, latencyMs } = await analyzeGrowthInsight(
        {
          records,
          goal,
          confirmedSkills,
          previousSummary: typeof payload.previousSummary === 'string' ? payload.previousSummary.slice(0, 1800) : '',
          memoryMode: payload.memoryMode === true
        },
        config
      );
      return json(res, 200, { insight, latencyMs });
    } catch (error) {
      if (error instanceof GrowthAiError) return json(res, error.status, { error: error.message, code: error.code });
      return json(res, 502, { error: error instanceof Error ? error.message : 'Growth insight failed.', code: 'ai_request_failed' });
    }
  }
  if (url.pathname === '/api/skills/extract' && req.method === 'POST') {
    let payload: { text?: unknown; sourceType?: unknown; knownSkills?: unknown };
    try {
      payload = await jsonBody<{ text?: unknown; sourceType?: unknown; knownSkills?: unknown }>(req);
    } catch {
      return json(res, 400, { error: 'The request body must be valid JSON.', code: 'invalid_input' });
    }
    if (typeof payload.text !== 'string') return json(res, 400, { error: 'A report is required.', code: 'invalid_input' });
    const text = payload.text.trim();
    if (text.length === 0 || text.length > SKILL_EXTRACTION_MAX_TEXT) {
      return json(res, 400, { error: `The report must contain 1–${SKILL_EXTRACTION_MAX_TEXT} characters.`, code: 'invalid_input' });
    }
    if (growthRateLimited(req, 10, 60_000, 'skills')) {
      return json(res, 429, { error: 'Too many skill extractions. Wait a minute before trying again.', code: 'rate_limited' });
    }
    const sourceType = typeof payload.sourceType === 'string' && payload.sourceType.trim() ? payload.sourceType.trim().slice(0, 40) : 'text-report';
    const { config, reason } = resolveGrowthAiConfig(await growthAiSettings(req));
    if (!config) return json(res, 503, { error: reason || 'AI is not configured.', code: 'ai_not_configured' });
    try {
      const result = await extractSkills({ text, sourceType, knownSkills: knownSkillHints(payload.knownSkills) }, config);
      return json(res, 200, result);
    } catch (error) {
      if (error instanceof GrowthAiError) return json(res, error.status, { error: error.message, code: error.code });
      return json(res, 502, { error: error instanceof Error ? error.message : 'Skill extraction failed.', code: 'ai_request_failed' });
    }
  }
  if (url.pathname === '/api/knowledge/extract' && req.method === 'POST') {
    let payload: { text?: unknown; sourceType?: unknown; sourceRecordId?: unknown; knownEntities?: unknown };
    try {
      payload = await jsonBody<{ text?: unknown; sourceType?: unknown; sourceRecordId?: unknown; knownEntities?: unknown }>(req);
    } catch {
      return json(res, 400, { error: 'The request body must be valid JSON.', code: 'invalid_input' });
    }
    if (typeof payload.text !== 'string') return json(res, 400, { error: 'A record is required.', code: 'invalid_input' });
    const text = payload.text.trim();
    if (text.length === 0 || text.length > KNOWLEDGE_EXTRACTION_MAX_CHARS) {
      return json(res, 400, { error: `The record must contain 1–${KNOWLEDGE_EXTRACTION_MAX_CHARS} characters.`, code: 'invalid_input' });
    }
    if (growthRateLimited(req, 10, 60_000, 'knowledge')) {
      return json(res, 429, { error: 'Too many knowledge extractions. Wait a minute before trying again.', code: 'rate_limited' });
    }
    const sourceType = typeof payload.sourceType === 'string' && payload.sourceType.trim() ? payload.sourceType.trim().slice(0, 40) : 'growth-record';
    const sourceRecordId = typeof payload.sourceRecordId === 'string' ? payload.sourceRecordId.trim().slice(0, 128) : undefined;
    const { config, reason } = resolveGrowthAiConfig(await growthAiSettings(req));
    if (!config) return json(res, 503, { error: reason || 'AI is not configured.', code: 'ai_not_configured' });
    try {
      const result = await extractKnowledge(
        { text, sourceType, sourceRecordId, knownEntities: knownEntityHints(payload.knownEntities) },
        config
      );
      return json(res, 200, result);
    } catch (error) {
      if (error instanceof GrowthAiError) return json(res, error.status, { error: error.message, code: error.code });
      return json(res, 502, { error: error instanceof Error ? error.message : 'Knowledge extraction failed.', code: 'ai_request_failed' });
    }
  }
  const scanMatch = url.pathname.match(/^\/api\/scans\/([0-9a-f-]+)$/);  if (scanMatch && req.method === 'GET') { const current=await session(req); if(!current)return json(res,401,{error:'Authentication required.'}); const scan=await getScan(scanMatch[1],current.githubId); return scan?json(res,200,scan):json(res,404,{error:'Scan not found.'}); }
  return json(res, 404, { error: 'Not found' });
}
