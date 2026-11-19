/**
 * PEGS · Growth overview (V0.4)
 *
 * Replaces the DevTree developer passport (LV / XP / GitHub) with a real summary of
 * the user's own growth data: scored skills, average rubric score, records, domains
 * and the strongest skill. Everything is read from local PEGS storage.
 */

import { getLocale, type Locale } from './i18n.js';
import { SKILL_RUBRIC_VERSION, averageScore, rubricLabel, type SkillScore } from '../shared/skill-rubric.js';
import type { SkillTree } from '../shared/skill-tree.js';
import { isAbilityNode } from '../shared/skill-tree.js';
import { LocalSkillTreeRepository } from './skill-tree-store.js';
import { LocalGrowthRepository } from './growth-store.js';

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
  cta: 'LOG A RECORD'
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
  cta: '记录一条成长'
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

interface OverviewRefs {
  card: HTMLElement;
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
  private stats = { skills: 0, average: null as number | null, records: 0, domains: 0, top: null as { name: string; score: SkillScore } | null };

  constructor(card: HTMLElement) {
    this.refs = this.build(card);
    this.bind();
    this.render();
    void this.refresh();
  }

  private build(card: HTMLElement): OverviewRefs {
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
    document.addEventListener('devtree:localechange', () => {
      this.render();
      this.renderRubric();
    });
    window.addEventListener('storage', event => {
      if (event.key === null || event.key.startsWith('pegs.')) void this.refresh();
    });
  }

  private async refresh(): Promise<void> {
    const [treeResult, records] = await Promise.all([this.treeRepository.loadTree(), this.growthRepository.load()]);
    const tree: SkillTree = treeResult.tree;
    // V0.6: tools, platforms and projects are context, not abilities.
    const scored = tree.nodes.filter(isAbilityNode);
    const top = [...scored].sort((left, right) => (right.score ?? 0) - (left.score ?? 0))[0];
    this.stats = {
      skills: scored.length,
      average: averageScore(scored.map(node => node.score)),
      records: records.records.length,
      domains: new Set(scored.map(node => node.domain).filter(Boolean)).size,
      top: top && top.score !== null ? { name: top.name, score: top.score } : null
    };
    this.renderValues();
  }

  private render(): void {
    const dictionary = dictionaries[getLocale()];
    this.refs.eyebrow.textContent = dictionary.eyebrow;
    this.refs.title.replaceChildren(...dictionary.title.split('\n').flatMap((line, index) => (index ? [element('br'), document.createTextNode(line)] : [document.createTextNode(line)])));
    this.refs.role.textContent = fill(dictionary.roles, { version: SKILL_RUBRIC_VERSION });
    this.refs.foot.textContent = dictionary.foot;
    this.refs.card.querySelectorAll<HTMLElement>('[data-ov]').forEach(node => {
      const key = node.dataset.ov as CopyKey | undefined;
      if (key && key in dictionary) node.textContent = dictionary[key];
    });
    if (this.refs.cta) this.refs.cta.textContent = dictionary.cta;
    this.renderValues();
    this.renderRubric();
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
}

let mounted = false;

export function initOverview(): void {
  if (mounted) return;
  const card = document.querySelector<HTMLElement>('#overviewCard');
  if (!card) return;
  mounted = true;
  new OverviewView(card);
}
