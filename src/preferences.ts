/**
 * PEGS V0.7.2 · Data & Preferences Studio View
 *
 * Consolidates local persistence diagnostics, sync state, per-domain JSON
 * exports, task JSON import, AI connectivity status, backup/restore CLI notes,
 * and UI reading preferences (locale + reduced motion).
 */

import { getLocale, setLocale, type Locale } from './i18n.js';
import { getSyncStatus, subscribeSyncStatus } from './pegs-sync.js';
import { PEGS_STATE_VERSION, type PegsState } from '../shared/pegs-state.js';
import { LocalGrowthRepository } from './growth-store.js';
import { LocalTasksRepository } from './tasks-store.js';
import { LocalKnowledgeRepository } from './knowledge-store.js';
import { LocalSkillTreeRepository } from './skill-tree-store.js';
import { localDateKey } from '../shared/tasks.js';
import { getReducedMotion, setReducedMotion } from './studio.js';

const copyEn = {
  eyebrow: 'DATA & PREFERENCES / LOCAL-FIRST',
  title: 'Data, backups & studio preferences',
  intro:
    'Inspect your local PEGS persistence status, export clean JSON backups by domain or full state, import tasks safely without duplicates, and adjust reading preferences.',
  storageTitle: 'Local Persistence & Sync',
  dataDir: 'DATA DIRECTORY',
  syncState: 'SYNC STATUS',
  revision: 'REVISION',
  schemaVersion: 'STATE SCHEMA',
  countsLabel: 'STORED COUNTS',
  refreshBtn: 'REFRESH STATUS',
  aiTitle: 'AI Analysis Service',
  aiStatus: 'STATUS',
  aiProvider: 'PROVIDER',
  aiModel: 'MODEL',
  aiCheckBtn: 'RECHECK AI',
  aiConfigured: 'Ready',
  aiUnconfigured: 'Not configured',
  aiNote: 'AI runs only when triggered manually by you (never automatically on tasks or passive browsing).',
  exportTitle: 'Export, Import & Local Backups',
  exportFull: 'EXPORT FULL STATE JSON',
  exportRecords: 'EXPORT GROWTH LOG',
  exportTasks: 'EXPORT TASKS JSON',
  importTasks: 'IMPORT TASKS JSON',
  exportKnowledge: 'EXPORT KNOWLEDGE',
  exportSkills: 'EXPORT SKILL TREE',
  backupHint: 'Server writes atomic state.json with rolling, 30-day daily, 24-month monthly, and permanent yearly snapshots. For manual CLI backup / restore:',
  prefsTitle: 'Studio Interface Preferences',
  langTitle: 'Display Language',
  langDesc: 'Switch between Chinese and English across all Studio modules.',
  motionTitle: 'Reduce Motion',
  motionDesc: 'Disable transitions and view-switch animations for calmer reading.',
  motionOn: 'Enabled',
  motionOff: 'Off',
  toastRefreshed: 'Local storage status refreshed.',
  toastExported: 'Exported {label}.',
  toastImported: 'Tasks imported: {added} added, {updated} updated, {skipped} skipped.',
  toastImportFailed: 'Import failed: {detail}',
  offlineDir: 'Browser cache only (local API offline)'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  eyebrow: '数据与偏好 / 本机优先存储',
  title: '数据存储、备份与偏好设置',
  intro: '查看本机 state.json 持久化与并发 revision 状态，按模块或全量导出 JSON 备份，安全去重导入任务，并管理界面语言与动态效果偏好。',
  storageTitle: '本机存储与同步状态',
  dataDir: '数据目录',
  syncState: '同步状态',
  revision: '当前 REVISION',
  schemaVersion: '数据结构版本',
  countsLabel: '已存储数据量',
  refreshBtn: '刷新状态',
  aiTitle: 'AI 分析服务状态',
  aiStatus: '连接状态',
  aiProvider: '服务类型',
  aiModel: '当前模型',
  aiCheckBtn: '重新检测',
  aiConfigured: '已就绪',
  aiUnconfigured: '未配置',
  aiNote: 'AI 仅在你手动点击「分析 / 洞察 / 提取」时调用，不会在后台静默上传或干预任务。',
  exportTitle: '导出、导入与本机备份指南',
  exportFull: '导出全量 state.json',
  exportRecords: '导出成长记录',
  exportTasks: '导出任务 JSON',
  importTasks: '导入任务 JSON',
  exportKnowledge: '导出知识图谱',
  exportSkills: '导出能力树',
  backupHint: '服务端每次写入均原子落盘，并自动保留滚动备份、近 30 天每日快照、24 个月月度快照及永久年度恢复点。命令行手动备份 / 恢复参考：',
  prefsTitle: '界面与阅读偏好',
  langTitle: '界面语言',
  langDesc: '在中文与英文界面之间即时切换（所有模块同步生效）。',
  motionTitle: '减少动态效果',
  motionDesc: '关闭视图切换和交互过渡动画，提供更安静的阅读体验。',
  motionOn: '已开启',
  motionOff: '已关闭',
  toastRefreshed: '已刷新本机存储状态。',
  toastExported: '已导出：{label}。',
  toastImported: '任务导入完成：新增 {added}，更新 {updated}，跳过重复 {skipped}。',
  toastImportFailed: '导入失败：{detail}',
  offlineDir: '仅浏览器缓存（本机 API 未连接）'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  content?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function toast(msg: string): void {
  document.dispatchEvent(new CustomEvent<string>('pegs:toast', { detail: msg }));
}

function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

interface ServerSnapshotInfo {
  available: boolean;
  dataDir: string;
  revision: number;
  version: number;
  records: number;
  tasks: number;
  knowledge: number;
  skills: number;
  insights: number;
  state: PegsState | null;
}

interface AiStatusInfo {
  configured: boolean;
  provider?: string;
  model?: string;
  reason?: string;
}

class PreferencesView {
  private readonly section: HTMLElement;
  private readonly growthRepo = new LocalGrowthRepository();
  private readonly tasksRepo = new LocalTasksRepository();
  private readonly knowledgeRepo = new LocalKnowledgeRepository();
  private readonly treeRepo = new LocalSkillTreeRepository();

  private serverInfo: ServerSnapshotInfo = {
    available: false,
    dataDir: text('offlineDir'),
    revision: 0,
    version: PEGS_STATE_VERSION,
    records: 0,
    tasks: 0,
    knowledge: 0,
    skills: 0,
    insights: 0,
    state: null
  };
  private aiInfo: AiStatusInfo = { configured: false };

  constructor(section: HTMLElement) {
    this.section = section;
    this.bind();
    this.render();
    void this.refreshAll();
  }

  private bind(): void {
    subscribeSyncStatus(() => {
      if (!this.section.hidden) this.render();
    });
    document.addEventListener('devtree:localechange', () => this.render());
    document.addEventListener('pegs:studio-view-changed', event => {
      if ((event as CustomEvent<string>).detail === 'preferences') {
        void this.refreshAll();
      }
    });
  }

  private async refreshAll(notify = false): Promise<void> {
    await Promise.all([this.loadServerInfo(), this.loadAiStatus()]);
    this.render();
    if (notify) toast(text('toastRefreshed'));
  }

  private async loadServerInfo(): Promise<void> {
    try {
      const res = await fetch('/api/pegs/state?summary=1', { cache: 'no-store' });
      if (!res.ok) throw new Error('offline');
      const data = (await res.json()) as {
        state?: PegsState;
        dataDir?: string;
        counts?: { records?: number; tasks?: number; knowledgeEntities?: number; treeNodes?: number; insights?: number };
      };
      if (data.state) {
        this.serverInfo = {
          available: true,
          dataDir: data.dataDir || 'PEGS/data',
          revision: data.state.revision,
          version: data.state.version,
          records: data.counts?.records ?? data.state.records.length,
          tasks: data.counts?.tasks ?? data.state.tasks?.tasks.length ?? 0,
          knowledge: data.counts?.knowledgeEntities ?? data.state.knowledge?.entities.length ?? 0,
          skills: data.counts?.treeNodes ?? data.state.skills?.tree?.nodes.length ?? 0,
          insights: data.counts?.insights ?? data.state.insights.length,
          state: data.state
        };
        return;
      }
    } catch {
      /* fallback to local repos */
    }
    const [records, tasks, knowledge, tree] = await Promise.all([
      this.growthRepo.load(),
      this.tasksRepo.load(),
      this.knowledgeRepo.load(),
      this.treeRepo.loadTree()
    ]);
    this.serverInfo = {
      available: false,
      dataDir: text('offlineDir'),
      revision: 0,
      version: PEGS_STATE_VERSION,
      records: records.records.length,
      tasks: tasks.state.tasks.length,
      knowledge: knowledge.state.entities.length,
      skills: tree.tree.nodes.length,
      insights: 0,
      state: null
    };
  }

  private async loadAiStatus(): Promise<void> {
    try {
      const res = await fetch('/api/growth/ai-status', { cache: 'no-store' });
      if (!res.ok) throw new Error('offline');
      this.aiInfo = (await res.json()) as AiStatusInfo;
    } catch {
      this.aiInfo = { configured: false };
    }
  }

  private render(): void {
    const sync = getSyncStatus();
    const head = el('div', 'pr-head');
    const headCopy = el('div');
    headCopy.append(el('p', 'eyebrow', text('eyebrow')), el('h2', undefined, text('title')), el('p', 'pr-intro', text('intro')));
    head.append(headCopy);

    const grid = el('div', 'pr-grid');

    // Card 1: Storage & Sync
    const storageCard = el('section', 'pr-card');
    storageCard.append(el('h3', undefined, text('storageTitle')));
    const dl = el('dl', 'pr-kv');
    const row = (label: string, val: string) => {
      const wrap = el('div');
      wrap.append(el('dt', undefined, label), el('dd', undefined, val));
      dl.append(wrap);
    };
    row(text('dataDir'), this.serverInfo.dataDir);
    row(text('syncState'), sync.state.toUpperCase());
    row(text('revision'), String(this.serverInfo.revision));
    row(text('schemaVersion'), `v${this.serverInfo.version}`);
    row(
      text('countsLabel'),
      `${this.serverInfo.records} records · ${this.serverInfo.tasks} tasks · ${this.serverInfo.knowledge} knowledge · ${this.serverInfo.skills} skills`
    );
    const refreshBtn = el('button', 'pr-btn', text('refreshBtn'));
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => void this.refreshAll(true));
    storageCard.append(dl, el('div', 'pr-actions', undefined));
    storageCard.lastElementChild!.append(refreshBtn);

    // Card 2: AI Status
    const aiCard = el('section', 'pr-card');
    aiCard.append(el('h3', undefined, text('aiTitle')));
    const aiDl = el('dl', 'pr-kv');
    const aiRow = (label: string, val: string) => {
      const wrap = el('div');
      wrap.append(el('dt', undefined, label), el('dd', undefined, val));
      aiDl.append(wrap);
    };
    aiRow(text('aiStatus'), this.aiInfo.configured ? text('aiConfigured') : text('aiUnconfigured'));
    aiRow(text('aiProvider'), this.aiInfo.provider || '—');
    aiRow(text('aiModel'), this.aiInfo.model || '—');
    const aiNote = el('p', 'pr-intro', text('aiNote'));
    const aiBtn = el('button', 'pr-btn', text('aiCheckBtn'));
    aiBtn.type = 'button';
    aiBtn.addEventListener('click', () => void this.refreshAll(true));
    const aiActions = el('div', 'pr-actions');
    aiActions.append(aiBtn);
    aiCard.append(aiDl, aiNote, aiActions);

    // Card 3: Export / Import & Backups
    const exportCard = el('section', 'pr-card wide');
    exportCard.append(el('h3', undefined, text('exportTitle')));
    const exportActions = el('div', 'pr-actions');

    const fullBtn = el('button', 'pr-btn primary', text('exportFull'));
    fullBtn.type = 'button';
    fullBtn.addEventListener('click', async () => {
      await this.loadServerInfo();
      if (!this.serverInfo.state) return;
      downloadJson(`pegs-state-${localDateKey(new Date())}.json`, this.serverInfo.state);
      toast(fill(text('toastExported'), { label: 'state.json' }));
    });

    const recordsBtn = el('button', 'pr-btn', text('exportRecords'));
    recordsBtn.type = 'button';
    recordsBtn.addEventListener('click', async () => {
      const raw = await this.growthRepo.exportBackup();
      downloadJson(`pegs-growth-records-${localDateKey(new Date())}.json`, JSON.parse(raw));
      toast(fill(text('toastExported'), { label: text('exportRecords') }));
    });

    const tasksBtn = el('button', 'pr-btn', text('exportTasks'));
    tasksBtn.type = 'button';
    tasksBtn.addEventListener('click', async () => {
      const doc = await this.tasksRepo.exportJson();
      downloadJson(`pegs-tasks-${localDateKey(new Date())}.json`, doc);
      toast(fill(text('toastExported'), { label: `${doc.count} tasks` }));
    });

    const importLbl = el('label', 'pr-btn');
    importLbl.append(document.createTextNode(text('importTasks')));
    const importInput = el('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.className = 'sr-only';
    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      importInput.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text()) as unknown;
        const result = await this.tasksRepo.importJson(parsed);
        await this.loadServerInfo();
        this.render();
        toast(
          fill(text('toastImported'), {
            added: result.importedCount,
            updated: result.updatedCount,
            skipped: result.skippedCount
          })
        );
      } catch (error) {
        toast(fill(text('toastImportFailed'), { detail: error instanceof Error ? error.message : 'Invalid JSON' }));
      }
    });
    importLbl.append(importInput);

    const knowBtn = el('button', 'pr-btn', text('exportKnowledge'));
    knowBtn.type = 'button';
    knowBtn.addEventListener('click', async () => {
      const loaded = await this.knowledgeRepo.load();
      downloadJson(`pegs-knowledge-${localDateKey(new Date())}.json`, loaded.state);
      toast(fill(text('toastExported'), { label: text('exportKnowledge') }));
    });

    const skillBtn = el('button', 'pr-btn', text('exportSkills'));
    skillBtn.type = 'button';
    skillBtn.addEventListener('click', async () => {
      const loaded = await this.treeRepo.loadTree();
      downloadJson(`pegs-skills-${localDateKey(new Date())}.json`, loaded.tree);
      toast(fill(text('toastExported'), { label: text('exportSkills') }));
    });

    exportActions.append(fullBtn, recordsBtn, tasksBtn, importLbl, knowBtn, skillBtn);
    const hint = el('p', 'pr-intro', text('backupHint'));
    const cli = el(
      'pre',
      'pr-code',
      'powershell -File .\\.pegs-worktrees\\dev\\scripts\\pegs-backup.ps1 -Mode dev -Label manual\npowershell -File .\\.pegs-worktrees\\dev\\scripts\\pegs-restore.ps1 -Mode dev -BackupPath "<backup-dir>" -Confirm'
    );
    exportCard.append(exportActions, hint, cli);

    // Card 4: Studio UI Preferences
    const prefsCard = el('section', 'pr-card wide');
    prefsCard.append(el('h3', undefined, text('prefsTitle')));

    const langRow = el('div', 'pr-toggle-row');
    const langCopy = el('div');
    langCopy.append(el('b', undefined, text('langTitle')), el('small', undefined, text('langDesc')));
    const langBtn = el('button', 'pr-btn', getLocale() === 'zh' ? '当前：中文 → 切换英文' : 'Current: EN → Switch to 中文');
    langBtn.type = 'button';
    langBtn.addEventListener('click', () => setLocale(getLocale() === 'zh' ? 'en' : 'zh'));
    langRow.append(langCopy, langBtn);

    const motionRow = el('div', 'pr-toggle-row');
    const motionCopy = el('div');
    motionCopy.append(el('b', undefined, text('motionTitle')), el('small', undefined, text('motionDesc')));
    const reduced = getReducedMotion();
    const motionBtn = el('button', 'pr-btn', reduced ? text('motionOn') : text('motionOff'));
    motionBtn.type = 'button';
    motionBtn.addEventListener('click', () => {
      setReducedMotion(!getReducedMotion());
      this.render();
    });
    motionRow.append(motionCopy, motionBtn);

    prefsCard.append(langRow, motionRow);
    grid.append(storageCard, aiCard, exportCard, prefsCard);
    this.section.replaceChildren(head, grid);
  }
}

let mounted = false;

export function initPreferences(): void {
  if (mounted) return;
  const section = document.querySelector<HTMLElement>('#preferences');
  if (!section) return;
  mounted = true;
  new PreferencesView(section);
}
