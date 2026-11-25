/**
 * PEGS · Growth Studio Overview (V0.7.2)
 *
 * Renders the `#overviewCard` metrics AND the `#studioHomeStreams` live feeds
 * (recent growth clues, latest insight summary, and a concise list of active
 * in-progress/todo tasks). Strictly driven by real persisted data; never renders
 * synthetic demo items.
 */

import { getLocale, type Locale } from './i18n.js';
import { SKILL_RUBRIC_VERSION, averageScore, rubricLabel, type SkillScore } from '../shared/skill-rubric.js';
import type { SkillTree } from '../shared/skill-tree.js';
import { isAbilityNode } from '../shared/skill-tree.js';
import { LocalSkillTreeRepository } from './skill-tree-store.js';
import { LocalGrowthRepository, type GrowthRecord } from './growth-store.js';
import { LocalGrowthInsightRepository } from './growth-insight-store.js';
import { LocalTasksRepository } from './tasks-store.js';
import type { Task } from '../shared/tasks.js';
import { navigateStudio } from './studio.js';
import { getRecordSummary, isServerSyncEnabled } from './pegs-sync.js';

const copyEn = {
  eyebrow: 'PEGS / GROWTH OVERVIEW',
  title: 'MY\nGROWTH',
  roles: 'RUBRIC V{version} · 40–95',
  skills: 'SKILLS',
  records: 'RECORDS',
  domains: 'DOMAINS',
  top: 'TOP SKILL',
  none: '—',
  foot: '◆ RECORDS IN · SKILLS OUT',
  cta: 'LOG A RECORD',
  cluesTitle: 'Recent growth clues',
  cluesAll: 'Open Journal →',
  cluesEmpty: 'No growth records yet. Capture your first learning note or reflection in Journal.',
  tasksTitle: 'Active focus tasks',
  tasksAll: 'Open Tasks →',
  tasksEmpty: 'No active tasks right now. Add a task in My Tasks whenever you are ready.',
  statusInProgress: 'IN PROGRESS',
  statusTodo: 'TODO',
  insightBannerLabel: 'LATEST CROSS-RECORD INSIGHT'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  eyebrow: 'PEGS / 成长总览',
  title: '我的\n成长',
  roles: '评分标准 V{version} · 40–95',
  skills: '技能',
  records: '记录',
  domains: '领域',
  top: '最高技能',
  none: '—',
  foot: '◆ 记录进去 · 技能长出来',
  cta: '记录一条成长',
  cluesTitle: '近期成长线索',
  cluesAll: '进入成长记录 →',
  cluesEmpty: '还没有成长记录。去「成长记录」写下第一条学习体会或项目复盘吧。',
  tasksTitle: '正在处理的任务',
  tasksAll: '进入我的任务 →',
  tasksEmpty: '当前没有待办或进行中的任务。可以在「我的任务」随时新建计划。',
  statusInProgress: '进行中',
  statusTodo: '待办',
  insightBannerLabel: '近期跨记录洞察'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

interface OverviewRefs {
  card: HTMLElement;
  streams: HTMLElement | null;
  eyebrow: HTMLElement;
  title: HTMLElement;
  role: HTMLElement;
  skills: HTMLElement;
  records: HTMLElement;
  domains: HTMLElement;
  top: HTMLElement;
  rubric: HTMLElement;
  foot: HTMLElement;
  cta: HTMLElement;
}

class OverviewView {
  private readonly refs: OverviewRefs;
  private readonly treeRepository = new LocalSkillTreeRepository();
  private readonly growthRepository = new LocalGrowthRepository();
  private readonly insightRepository = new LocalGrowthInsightRepository();
  private readonly tasksRepository = new LocalTasksRepository();

  private stats = {
    skills: 0,
    average: null as number | null,
    records: 0,
    domains: 0,
    top: null as { name: string; score: SkillScore } | null
  };
  private recentRecords: GrowthRecord[] = [];
  private activeTasks: Task[] = [];
  private latestInsightSummary: string | null = null;

  constructor(card: HTMLElement, streams: HTMLElement | null) {
    this.refs = this.build(card, streams);
    this.bind();
    this.render();
    void this.refresh();
  }

  private build(card: HTMLElement, streams: HTMLElement | null): OverviewRefs {
    const head = element('div', 'ov-head');
    const headCopy = element('div');
    const eyebrow = element('span', 'ov-tiny');
    const title = element('strong');
    headCopy.append(eyebrow, title);
    const seal = element('div', 'ov-seal');
    const average = element('b', undefined, '—');
    seal.append(average, element('span', undefined, 'AVG'));
    head.append(headCopy, seal);

    const role = element('p', 'ov-role');

    const grid = element('div', 'ov-stats');
    const cell = (labelKey: CopyKey): { wrap: HTMLElement; value: HTMLElement } => {
      const wrap = element('div');
      const label = element('span');
      label.dataset.ov = labelKey;
      const value = element('b', undefined, '0');
      wrap.append(label, value);
      return { wrap, value };
    };
    const skillsCell = cell('skills');
    const recordsCell = cell('records');
    const domainsCell = cell('domains');
    grid.append(skillsCell.wrap, recordsCell.wrap, domainsCell.wrap);

    const top = element('div', 'ov-top');
    const topLabel = element('span');
    topLabel.dataset.ov = 'top';
    const topValue = element('b', undefined, '—');
    top.append(topLabel, topValue);

    const rubric = element('div', 'ov-rubric');
    for (const score of [40, 60, 75, 85, 95] as SkillScore[]) {
      const chip = element('span', 'ov-chip');
      chip.dataset.band = String(score);
      chip.append(element('b', undefined, String(score)), element('small', undefined, rubricLabel(score, getLocale())));
      rubric.append(chip);
    }

    const foot = element('p', 'ov-foot');
    card.replaceChildren(head, role, grid, top, rubric, foot);

    return {
      card,
      streams,
      eyebrow,
      title,
      role,
      skills: skillsCell.value,
      records: recordsCell.value,
      domains: domainsCell.value,
      top: topValue,
      rubric,
      foot,
      cta: document.querySelector<HTMLElement>('#heroLogLabel') ?? element('span')
    };
  }

  private bind(): void {
    document.addEventListener('pegs:skilltree-changed', () => void this.refresh());
    document.addEventListener('pegs:growth-changed', () => void this.refresh());
    document.addEventListener('pegs:tasks-changed', () => void this.refresh());
    document.addEventListener('devtree:localechange', () => {
      this.render();
      this.renderRubric();
      this.renderStreams();
    });
    window.addEventListener('storage', event => {
      if (event.key === null || event.key.startsWith('pegs.')) void this.refresh();
    });
  }

  private async refresh(): Promise<void> {
    const summary = getRecordSummary();
    const useSummary = isServerSyncEnabled() && summary.omitted;
    const [treeResult, records, insights, tasksResult] = await Promise.all([
      this.treeRepository.loadTree(),
      useSummary
        ? Promise.resolve({ records: summary.recent, status: 'ok' as const, dropped: 0 })
        : this.growthRepository.load(),
      this.insightRepository.load(),
      this.tasksRepository.load()
    ]);
    const tree: SkillTree = treeResult.tree;
    const scored = tree.nodes.filter(isAbilityNode);
    const top = [...scored].sort((left, right) => (right.score ?? 0) - (left.score ?? 0))[0];

    this.stats = {
      skills: scored.length,
      average: averageScore(scored.map(node => node.score)),
      records: useSummary ? summary.total : records.records.length,
      domains: new Set(scored.map(node => node.domain).filter(Boolean)).size,
      top: top && top.score !== null ? { name: top.name, score: top.score } : null
    };

    this.recentRecords = records.records.slice(0, 3);
    const latestInsight = insights.insights[0];
    this.latestInsightSummary = latestInsight?.insight.growthSummary?.trim() || null;

    const liveTasks = tasksResult.state.tasks
      .filter(task => task.deletedAt === null && task.archivedAt === null && (task.status === 'in_progress' || task.status === 'todo'))
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'in_progress' ? -1 : 1;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
    this.activeTasks = liveTasks.slice(0, 4);

    this.renderValues();
    this.renderStreams();
  }

  private render(): void {
    const dictionary = dictionaries[getLocale()];
    this.refs.eyebrow.textContent = dictionary.eyebrow;
    this.refs.title.replaceChildren(
      ...dictionary.title.split('\n').flatMap((line, index) => (index ? [element('br'), document.createTextNode(line)] : [document.createTextNode(line)]))
    );
    this.refs.role.textContent = fill(dictionary.roles, { version: SKILL_RUBRIC_VERSION });
    this.refs.foot.textContent = dictionary.foot;
    this.refs.card.querySelectorAll<HTMLElement>('[data-ov]').forEach(node => {
      const key = node.dataset.ov as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    if (this.refs.cta) this.refs.cta.textContent = dictionary.cta;
    this.renderValues();
    this.renderRubric();
    this.renderStreams();
  }

  private renderValues(): void {
    this.refs.card.querySelector('.ov-seal b')!.textContent = this.stats.average === null ? text('none') : String(this.stats.average);
    this.refs.skills.textContent = String(this.stats.skills);
    this.refs.records.textContent = String(this.stats.records);
    this.refs.domains.textContent = String(this.stats.domains);
    this.refs.top.textContent = this.stats.top ? `${this.stats.top.name} · ${this.stats.top.score}` : text('none');
  }

  private renderRubric(): void {
    this.refs.rubric.replaceChildren(
      ...[40, 60, 75, 85, 95].map(score => {
        const chip = element('span', 'ov-chip');
        chip.dataset.band = String(score);
        chip.append(element('b', undefined, String(score)), element('small', undefined, rubricLabel(score as SkillScore, getLocale())));
        return chip;
      })
    );
  }

  private renderStreams(): void {
    if (!this.refs.streams) return;
    const container = element('div');

    if (this.latestInsightSummary) {
      const banner = element('div', 'studio-insight-banner');
      banner.append(
        element('strong', undefined, text('insightBannerLabel')),
        element('p', undefined, this.latestInsightSummary)
      );
      container.append(banner);
    }

    const grid = element('div', 'studio-home-streams');

    // Card 1: Recent growth clues
    const cluesCard = element('section', 'studio-feed-card');
    const cluesHead = element('div', 'studio-feed-head');
    cluesHead.append(element('h3', undefined, text('cluesTitle')));
    const cluesBtn = element('button', 'studio-feed-link', text('cluesAll'));
    cluesBtn.type = 'button';
    cluesBtn.addEventListener('click', () => navigateStudio('growth'));
    cluesHead.append(cluesBtn);
    cluesCard.append(cluesHead);

    if (this.recentRecords.length === 0) {
      cluesCard.append(element('p', 'studio-feed-empty', text('cluesEmpty')));
    } else {
      const ul = element('ul', 'studio-clue-list');
      for (const rec of this.recentRecords) {
        const li = element('li', 'studio-clue-item');
        const meta = element('div', 'studio-clue-meta');
        meta.append(
          element('span', undefined, rec.date ?? formatDay(rec.createdAt)),
          element('span', undefined, rec.category.toUpperCase())
        );
        li.append(meta);
        if (rec.title) li.append(element('div', 'studio-clue-title', rec.title));
        li.append(element('div', 'studio-clue-body', rec.content));
        ul.append(li);
      }
      cluesCard.append(ul);
    }

    // Card 2: Active tasks snippet
    const tasksCard = element('section', 'studio-feed-card');
    const tasksHead = element('div', 'studio-feed-head');
    tasksHead.append(element('h3', undefined, text('tasksTitle')));
    const tasksBtn = element('button', 'studio-feed-link', text('tasksAll'));
    tasksBtn.type = 'button';
    tasksBtn.addEventListener('click', () => navigateStudio('tasks'));
    tasksHead.append(tasksBtn);
    tasksCard.append(tasksHead);

    if (this.activeTasks.length === 0) {
      tasksCard.append(element('p', 'studio-feed-empty', text('tasksEmpty')));
    } else {
      const ul = element('ul', 'studio-task-mini-list');
      for (const task of this.activeTasks) {
        const li = element('li', 'studio-task-mini');
        const dot = element('span', 'studio-task-dot');
        dot.dataset.status = task.status;
        const title = element('span', 'studio-task-mini-title', task.title);
        const badge = element(
          'span',
          'studio-task-mini-badge',
          task.status === 'in_progress' ? text('statusInProgress') : text('statusTodo')
        );
        li.append(dot, title, badge);
        ul.append(li);
      }
      tasksCard.append(ul);
    }

    grid.append(cluesCard, tasksCard);
    container.append(grid);
    this.refs.streams.replaceChildren(container);
  }
}

let mounted = false;

export function initOverview(): void {
  if (mounted) return;
  const card = document.querySelector<HTMLElement>('#overviewCard');
  if (!card) return;
  const streams = document.querySelector<HTMLElement>('#studioHomeStreams');
  mounted = true;
  new OverviewView(card, streams);
}
