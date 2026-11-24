/**
 * PEGS · Personal skill map (V0.4)
 *
 * Takes over the original DevTree skill-graph component: same panel, dashed links,
 * node rings, hover scaling and side drawer — but every node now comes from
 * `pegs.skilltree.v1`. No demo skill is ever rendered here.
 */

import { getLocale, type Locale } from './i18n.js';
import {
  RUBRIC_LEVELS,
  SKILL_RUBRIC_VERSION,
  rubricLabel,
  rubricLevel,
  type SkillScore
} from '../shared/skill-rubric.js';
import type { SkillTree, SkillTreeNode } from '../shared/skill-tree.js';
import { isAbilityNode } from '../shared/skill-tree.js';
import { tidyLayout, type LayoutResult } from '../shared/skill-layout.js';
import { LocalSkillTreeRepository, type SkillReport } from './skill-tree-store.js';

const copyEn = {
  all: 'ALL DOMAINS',
  skills: '{count} SKILLS',
  skillsDomains: '{count} SKILLS · {domains} DOMAINS',
  sources: '{count} sources',
  placeholder: 'STRUCTURAL',
  unscored: 'Not scored yet',
  structuralNote: 'This is a structural ancestor created from an AI skill path. It has no score until a report mentions it.',
  whyScored: 'Why {score}?',
  whyUnscored: 'Why no score?',
  scoreLabel: 'SCORE',
  rubricVersion: 'RUBRIC V{version}',
  rubricLine: 'RUBRIC V{version} · {count} sources',
  noSources: 'No report linked yet.',
  aliases: 'ALIASES',
  noAliases: 'No aliases',
  next: 'To reach {score} ({label}): {hint}',
  top: 'Already at 95 — keep adding evidence from different projects.',
  report: 'Report',
  short40: 'LEARN',
  short60: 'MASTER',
  short75: 'SOLO',
  short85: 'SHIP',
  short95: 'DEEP',
  legendStructural: 'STRUCTURAL',
  kindPlatform: 'PLATFORM',
  kindProject: 'PROJECT',
  related: 'RELATED'
} as const;

type CopyKey = keyof typeof copyEn;

const copyZh: Record<CopyKey, string> = {
  all: '全部领域',
  skills: '{count} 个技能',
  skillsDomains: '{count} 个技能 · {domains} 个领域',
  sources: '{count} 份报告',
  placeholder: '结构节点',
  unscored: '尚未评分',
  structuralNote: '这是由 AI 技能路径生成的结构节点，还没有任何报告为它评分。',
  whyScored: '为什么是 {score} 分？',
  whyUnscored: '为什么没有评分？',
  scoreLabel: '评分',
  rubricVersion: '评分标准 V{version}',
  rubricLine: '评分标准 V{version} · {count} 份报告',
  noSources: '还没有关联报告。',
  aliases: '别名',
  noAliases: '暂无别名',
  next: '升到 {score}（{label}）：{hint}',
  top: '已是最高档，继续积累不同项目的证据即可。',
  report: '报告',
  short40: '学习',
  short60: '掌握',
  short75: '独立',
  short85: '项目',
  short95: '深入',
  legendStructural: '结构节点',
  kindPlatform: '平台',
  kindProject: '项目',
  related: '相关'
};

const dictionaries: Record<Locale, Record<CopyKey, string>> = { en: copyEn, zh: copyZh };
const text = (key: CopyKey): string => dictionaries[getLocale()][key];
const sourceText = (count: number): string =>
  getLocale() === 'en' && count === 1 ? '1 source' : fill(text('sources'), { count });
const fill = (template: string, params: Record<string, string | number>): string => {
  let output = template;
  for (const [name, value] of Object.entries(params)) output = output.replaceAll(`{${name}}`, String(value));
  return output;
};

const shortLabels: Record<Locale, Record<SkillScore, CopyKey>> = {
  en: { 40: 'short40', 60: 'short60', 75: 'short75', 85: 'short85', 95: 'short95' },
  zh: { 40: 'short40', 60: 'short60', 75: 'short75', 85: 'short85', 95: 'short95' }
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, content?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function formatStamp(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface SkillMapRefs {
  section: HTMLElement;
  legend: HTMLElement;
  filters: HTMLElement;
  count: HTMLElement;
  map: HTMLElement;
  canvas: HTMLElement;
  links: SVGSVGElement;
  empty: HTMLElement;
  hint: HTMLElement;
  drawer: HTMLElement;
  backdrop: HTMLElement;
  drawerTitle: HTMLElement;
  drawerMeta: HTMLElement;
  drawerLevel: HTMLElement;
  levelLabel: HTMLElement;
  drawerRubric: HTMLElement;
  bar: HTMLElement;
  why: HTMLElement;
  reason: HTMLElement;
  chips: HTMLElement;
  evidenceCount: HTMLElement;
  evidenceList: HTMLElement;
  next: HTMLElement;
  history: HTMLElement;
}

class SkillMapView {
  private readonly refs: SkillMapRefs;
  private readonly repository = new LocalSkillTreeRepository();
  private tree: SkillTree | null = null;
  private reports: SkillReport[] = [];
  private domain = 'all';

  constructor(section: HTMLElement) {
    this.refs = this.resolve(section);
    this.bind();
    void this.load();
  }

  private resolve(section: HTMLElement): SkillMapRefs {
    const find = <T extends Element>(selector: string): T => {
      const node = section.querySelector<T>(selector);
      if (!node) throw new Error(`Missing skill map element: ${selector}`);
      return node;
    };
    return {
      section,
      legend: find('#treeLegend'),
      filters: find('#treeFilters'),
      count: find('#treeCount'),
      map: find('#skillMap'),
      canvas: find('#skillCanvas'),
      links: find<SVGSVGElement>('#skillLinks'),
      empty: find('#treeEmpty'),
      hint: find('#treeHint'),
      drawer: document.querySelector<HTMLElement>('#evidenceDrawer') as HTMLElement,
      backdrop: document.querySelector<HTMLElement>('#drawerBackdrop') as HTMLElement,
      drawerTitle: document.querySelector<HTMLElement>('#skillTitle') as HTMLElement,
      drawerMeta: document.querySelector<HTMLElement>('#skillMeta') as HTMLElement,
      drawerLevel: document.querySelector<HTMLElement>('#skillLevel') as HTMLElement,
      levelLabel: document.querySelector<HTMLElement>('#evidenceDrawer .level span') as HTMLElement,
      drawerRubric: document.querySelector<HTMLElement>('#skillConfidence') as HTMLElement,
      bar: document.querySelector<HTMLElement>('#confidenceBar') as HTMLElement,
      why: document.querySelector<HTMLElement>('#whyHeading') as HTMLElement,
      reason: document.querySelector<HTMLElement>('#skillReason') as HTMLElement,
      chips: document.querySelector<HTMLElement>('#capabilities') as HTMLElement,
      evidenceCount: document.querySelector<HTMLElement>('#evidenceCount') as HTMLElement,
      evidenceList: document.querySelector<HTMLElement>('#evidenceList') as HTMLElement,
      next: document.querySelector<HTMLElement>('#nextLevel') as HTMLElement,
      history: document.querySelector<HTMLElement>('#skillHistory') as HTMLElement
    };
  }

  private bind(): void {
    this.refs.filters.addEventListener('click', event => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-domain-filter]');
      if (!button) return;
      this.domain = button.dataset.domainFilter || 'all';
      this.renderFilters();
      this.applyFilter();
    });
    this.refs.map.addEventListener('click', event => {
      const button = (event.target as Element | null)?.closest<HTMLElement>('[data-node-id]');
      if (!button) return;
      const node = this.tree?.nodes.find(item => item.id === button.dataset.nodeId);
      if (node) this.openDetail(node);
    });
    document.addEventListener('pegs:skilltree-changed', () => void this.load());
    document.addEventListener('pegs:studio-view-changed', event => {
      if ((event as CustomEvent<string>).detail === 'skills') {
        requestAnimationFrame(() => this.renderNodes());
      }
    });
    document.addEventListener('devtree:localechange', () => {
      this.renderLegend();
      this.renderFilters();
      this.renderNodes();
      this.renderCount();
      if (this.refs.drawer.classList.contains('open') && this.tree) {
        const current = this.tree.nodes.find(node => node.id === this.currentNodeId);
        if (current) this.openDetail(current);
      }
    });
    window.addEventListener('storage', event => {
      if (event.key === null || event.key.startsWith('pegs.skill')) void this.load();
    });
  }

  private currentNodeId: string | null = null;

  private async load(): Promise<void> {
    const result = await this.repository.loadTree();
    this.tree = result.tree;
    this.reports = await this.repository.loadReports();
    this.render();
  }

  private render(): void {
    this.renderLegend();
    this.renderFilters();
    this.renderCount();
    const nodes = this.tree?.nodes ?? [];
    const isEmpty = nodes.length === 0;
    this.refs.empty.hidden = !isEmpty;
    this.refs.map.hidden = isEmpty;
    this.refs.hint.hidden = isEmpty;
    this.renderNodes();
  }

  private renderLegend(): void {
    const legend = element('div', 'legend-inner');
    for (const level of RUBRIC_LEVELS) {
      const item = element('span', 'legend-item');
      item.dataset.band = String(level.score);
      const dot = element('i', 'dot');
      dot.dataset.band = String(level.score);
      item.title = `${level.score} · ${getLocale() === 'zh' ? level.zh : level.en}`;
      item.append(dot, document.createTextNode(String(level.score)));
      legend.append(item);
    }
    const structural = element('span', 'legend-item legend-structural');
    structural.append(element('i', 'dot dot-structural'), document.createTextNode(text('legendStructural')));
    legend.append(structural);
    this.refs.legend.replaceChildren(legend);
  }

  /**
   * V0.6: draw ability nodes plus the categories above them. Concepts, tools,
   * platforms, resources and outcomes stay in the knowledge system, so learning
   * about STM32 can never look like an ability.
   */
  private visibleNodes(): SkillTreeNode[] {
    const nodes = this.tree?.nodes ?? [];
    const abilityIds = new Set(nodes.filter(isAbilityNode).map(node => node.id));
    if (abilityIds.size === 0) return [];
    const keep = new Set<string>();
    for (const id of abilityIds) {
      let current = nodes.find(node => node.id === id);
      const guard = new Set<string>();
      while (current && !guard.has(current.id)) {
        guard.add(current.id);
        keep.add(current.id);
        current = current.parentId ? nodes.find(node => node.id === current?.parentId) : undefined;
      }
    }
    return nodes.filter(node => keep.has(node.id));
  }

  private domainList(): string[] {
    const domains = this.visibleNodes().map(node => node.domain).filter(Boolean);
    return Array.from(new Set(domains)).sort((left, right) => left.localeCompare(right));
  }

  private renderFilters(): void {
    const domains = this.domainList();
    if (this.domain !== 'all' && !domains.includes(this.domain)) this.domain = 'all';
    const buttons: HTMLButtonElement[] = [];
    const make = (value: string, label: string): HTMLButtonElement => {
      const button = element('button', 'tree-filter', label);
      button.type = 'button';
      button.dataset.domainFilter = value;
      if (this.domain === value) button.classList.add('active');
      return button;
    };
    buttons.push(make('all', text('all')));
    for (const domain of domains) buttons.push(make(domain, domain.toUpperCase()));
    this.refs.filters.replaceChildren(...buttons);
  }

  private renderCount(): void {
    const nodes = this.visibleNodes();
    const scored = nodes.filter(node => isAbilityNode(node)).length;
    const domains = this.domainList().length;
    this.refs.count.textContent = domains ? fill(text('skillsDomains'), { count: scored, domains }) : fill(text('skills'), { count: scored });
  }

  /**
   * Tidy-tree layout: every subtree owns a contiguous span of leaves, so siblings
   * stay together and a connector never has to cross another branch.
   */
  private layout(): LayoutResult {
    const nodes = this.visibleNodes();
    const narrow = window.matchMedia('(max-width: 620px)').matches;
    return tidyLayout(
      nodes.map(node => ({
        id: node.id,
        parentId: node.parentId,
        name: node.name,
        kind: node.kind ?? 'skill',
        score: node.score,
        domain: node.domain
      })),
      {
        slotWidth: narrow ? 104 : 124,
        rowHeight: narrow ? 168 : 178,
        paddingX: 24,
        paddingY: 72,
        minWidth: this.refs.map.clientWidth || 1240,
        minHeight: 520
      }
    );
  }

  private renderNodes(): void {
    const nodes = this.visibleNodes();
    if (nodes.length === 0) {
      this.refs.links.replaceChildren();
      this.refs.canvas.replaceChildren(this.refs.links);
      return;
    }
    const result = this.layout();
    const scale = 1;
    this.refs.canvas.style.width = `${result.width}px`;
    this.refs.canvas.style.height = `${result.height}px`;
    this.refs.map.style.height = `${result.height}px`;
    this.refs.links.setAttribute('viewBox', `0 0 ${result.width} ${result.height}`);

    const byId = new Map(nodes.map(node => [node.id, node]));
    const buttons: HTMLButtonElement[] = [];
    for (const position of result.positions.values()) {
      const node = byId.get(position.id);
      if (node) buttons.push(this.nodeButton(node, position, scale));
    }
    this.refs.canvas.replaceChildren(this.refs.links, ...buttons);
    this.renderLinks(result, scale);
    this.applyFilter();
  }

  private nodeButton(node: SkillTreeNode, position: { x: number; y: number }, scale: number): HTMLButtonElement {
    const button = element('button', 'skill-node');
    button.type = 'button';
    button.dataset.nodeId = node.id;
    button.dataset.domain = node.domain;
    button.dataset.kind = node.kind ?? 'skill';
    button.style.setProperty('--x', `${position.x}px`);
    button.style.setProperty('--y', `${position.y}px`);
    button.style.setProperty('--nscale', String(scale));

    const ring = element('span', 'node-ring');
    if (node.score === null) {
      ring.classList.add('empty');
      ring.append(element('b', undefined, '—'));
      button.classList.add('placeholder');
    } else {
      ring.append(element('b', undefined, String(node.score)), element('small', undefined, text(shortLabels[getLocale()][node.score])));
      button.title = `${node.name} · ${node.score} · ${rubricLabel(node.score, getLocale())}`;
    }
    const kind = node.kind ?? 'skill';
    const kindLabel = kind === 'platform' ? text('kindPlatform') : kind === 'project' ? text('kindProject') : '';
    const nameLine = element('strong', undefined, node.name);
    if (kindLabel) {
      const tag = element('i', 'kind-tag', kindLabel);
      button.append(ring, nameLine, tag);
    } else {
      button.append(ring, nameLine);
    }
    button.append(element('small', undefined, sourceText(node.sources.length)));
    return button;
  }

  private renderLinks(result: LayoutResult, scale: number): void {
    const paths: SVGPathElement[] = [];
    const nodes = new Map(this.visibleNodes().map(node => [node.id, node]));
    for (const position of result.positions.values()) {
      const node = nodes.get(position.id);
      const parent = node?.parentId ? result.positions.get(node.parentId) : undefined;
      if (!parent) continue;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const from = parent.y + 78 * scale;
      const to = position.y - 52 * scale;
      const mid = from + (to - from) * 0.5;
      if (Math.abs(parent.x - position.x) < 1) {
        path.setAttribute('d', `M ${parent.x} ${from} L ${position.x} ${to}`);
      } else {
        // A branch curve instead of a shared horizontal bus: siblings no longer look
        // like one long line running under the whole row.
        path.setAttribute('d', `M ${parent.x} ${from} C ${parent.x} ${mid} ${position.x} ${mid} ${position.x} ${to}`);
      }
      paths.push(path);
    }
    this.refs.links.replaceChildren(...paths);
  }

  private applyFilter(): void {
    this.refs.map.querySelectorAll<HTMLElement>('[data-node-id]').forEach(node => {
      const matches = this.domain === 'all' || node.dataset.domain === this.domain;
      node.classList.toggle('hidden', !matches);
    });
  }

  private nextStep(score: SkillScore): string {
    const index = RUBRIC_LEVELS.findIndex(level => level.score === score);
    const next = RUBRIC_LEVELS[index + 1];
    if (!next) return text('top');
    return fill(text('next'), {
      score: next.score,
      label: getLocale() === 'zh' ? next.zh : next.en,
      hint: getLocale() === 'zh' ? next.hintZh : next.hintEn
    });
  }

  private openDetail(node: SkillTreeNode): void {
    this.currentNodeId = node.id;
    const score = node.score;
    this.refs.drawerTitle.textContent = node.name;
    this.refs.drawerMeta.textContent = fill(text('rubricLine'), { version: SKILL_RUBRIC_VERSION, count: node.sources.length });
    this.refs.levelLabel.textContent = text('scoreLabel');
    this.refs.drawerLevel.textContent = score === null ? '—' : String(score);
    this.refs.drawerRubric.textContent = score === null ? text('unscored') : rubricLabel(score, getLocale());
    this.refs.bar.style.width = score === null ? '0%' : `${score}%`;

    if (score === null) {
      this.refs.why.textContent = text('whyUnscored');
      this.refs.reason.textContent = text('structuralNote');
      this.refs.next.textContent = text('next').replace('{score}', '60').replace('{label}', rubricLabel(60, getLocale())).replace('{hint}', getLocale() === 'zh' ? rubricLevel(60).hintZh : rubricLevel(60).hintEn);
    } else {
      const level = rubricLevel(score);
      const last = this.tree?.events.filter(event => event.nodeId === node.id).slice(-1)[0];
      this.refs.why.textContent = fill(text('whyScored'), { score });
      this.refs.reason.textContent = `${getLocale() === 'zh' ? level.hintZh : level.hintEn}${last?.reason ? ` ${last.reason}` : ''}`;
      this.refs.next.textContent = this.nextStep(score);
    }

    const label = element('span', 'alias-label', text('aliases'));
    const chips = node.aliases.length
      ? node.aliases.map(alias => element('span', undefined, alias))
      : [element('span', 'missing', text('noAliases'))];
    const related = (node.related ?? []).filter(Boolean);
    if (related.length > 0) {
      const relatedLabel = element('span', 'alias-label alias-label-related', text('related'));
      const relatedChips = related.map(item => element('span', 'related-chip', item));
      this.refs.chips.replaceChildren(label, ...chips, relatedLabel, ...relatedChips);
    } else {
      this.refs.chips.replaceChildren(label, ...chips);
    }

    const linked = node.sources.map(id => this.reports.find(report => report.id === id)).filter((report): report is SkillReport => Boolean(report));
    this.refs.evidenceCount.textContent = sourceText(linked.length);
    if (linked.length === 0) {
      this.refs.evidenceList.replaceChildren(element('article', 'evidence-item', text('noSources')));
    } else {
      this.refs.evidenceList.replaceChildren(...linked.slice(0, 6).map(report => {
        const item = element('article', 'evidence-item');
        const label = element('span', undefined, `◆ ${report.title}`);
        const meta = element('p', undefined, `${formatStamp(report.createdAt)}${report.model ? ` · ${report.model}` : ''}`);
        item.append(label, meta);
        return item;
      }));
    }

    const events = (this.tree?.events ?? []).filter(event => event.nodeId === node.id).slice(-4).reverse();
    if (this.refs.history) {
      const rows = events.map(event => {
        const row = element('div', 'dh-row');
        const delta = element('b', undefined, `${event.from ?? '—'} → ${event.to ?? '—'}`);
        const meta = element('span', undefined, `${formatStamp(event.at)} · ${event.reason}`);
        row.append(delta, meta);
        return row;
      });
      this.refs.history.replaceChildren(element('h4', 'dh-title', getLocale() === 'zh' ? '评分历史' : 'SCORE HISTORY'), ...(rows.length ? rows : [element('p', 'dh-empty', getLocale() === 'zh' ? '还没有评分变化记录。' : 'No score change recorded yet.')]));
    }

    this.refs.drawer.classList.add('open');
    this.refs.drawer.setAttribute('aria-hidden', 'false');
    this.refs.backdrop.classList.add('open');
  }
}

let mounted = false;

export function initSkillMap(): void {
  if (mounted) return;
  const section = document.querySelector<HTMLElement>('#tree');
  if (!section) return;
  mounted = true;
  new SkillMapView(section);
}
