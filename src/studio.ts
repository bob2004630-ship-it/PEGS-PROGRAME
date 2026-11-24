/**
 * PEGS V0.7.2 · Growth Studio Navigation & View Router
 *
 * Coordinates the 7 core Studio views (`overview`, `growth`, `tasks`,
 * `knowledge`, `skills`, `memory`, `preferences`) with hash URL sync,
 * locale-reactive labels, and reduced-motion preference persistence.
 */

import { getLocale, type Locale } from './i18n.js';

export type StudioViewId =
  | 'overview'
  | 'growth'
  | 'tasks'
  | 'knowledge'
  | 'skills'
  | 'memory'
  | 'preferences';

const REDUCED_MOTION_KEY = 'pegs.studio.reducedMotion';

const navCopy: Record<Locale, Record<StudioViewId, string>> = {
  en: {
    overview: 'Overview',
    growth: 'Journal',
    tasks: 'Tasks',
    knowledge: 'Knowledge',
    skills: 'Skill Tree',
    memory: 'Memory',
    preferences: 'Data & Prefs'
  },
  zh: {
    overview: '成长总览',
    growth: '成长记录',
    tasks: '我的任务',
    knowledge: '知识图谱',
    skills: '能力树',
    memory: '长期记忆',
    preferences: '数据与偏好'
  }
};

const heroCopy: Record<
  Locale,
  {
    badge: string;
    eyebrow: string;
    line1: string;
    line2: string;
    lede1: string;
    lede2: string;
    taskCta: string;
  }
> = {
  en: {
    badge: 'Growth Studio',
    eyebrow: 'PEGS · PERSONAL GROWTH STUDIO',
    line1: 'Turn daily practice into',
    line2: 'a living body of growth',
    lede1: 'Write freely, track long-term tasks, and curate your knowledge graph.',
    lede2: 'Every record stays on your machine — calm, traceable, and yours.',
    taskCta: 'MY TASKS'
  },
  zh: {
    badge: '成长工作室',
    eyebrow: 'PEGS · 个人成长工作室',
    line1: '把每一次思考与行动，',
    line2: '沉淀为可追溯的成长脉络',
    lede1: '在暖纸感的空间里安心写下记录、推进长期任务、梳理知识图谱。',
    lede2: '所有数据稳妥保存在本机，AI 分析只在你主动点击时运行。',
    taskCta: '管理任务'
  }
};

const HASH_TO_VIEW: Record<string, StudioViewId> = {
  overview: 'overview',
  growth: 'growth',
  tasks: 'tasks',
  knowledge: 'knowledge',
  skills: 'skills',
  'skills-studio': 'skills',
  tree: 'skills',
  memory: 'memory',
  preferences: 'preferences'
};

let activeView: StudioViewId = 'overview';

export function getActiveStudioView(): StudioViewId {
  return activeView;
}

export function getReducedMotion(): boolean {
  try {
    return localStorage.getItem(REDUCED_MOTION_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setReducedMotion(enabled: boolean): void {
  try {
    localStorage.setItem(REDUCED_MOTION_KEY, enabled ? 'true' : 'false');
  } catch {
    /* best effort */
  }
  if (enabled) {
    document.documentElement.setAttribute('data-reduced-motion', 'true');
  } else {
    document.documentElement.removeAttribute('data-reduced-motion');
  }
}

export function resolveStudioViewFromHash(hash: string): StudioViewId {
  const raw = decodeURIComponent(hash.replace(/^#/, '')).trim().toLowerCase();
  return HASH_TO_VIEW[raw] ?? 'overview';
}

export function navigateStudio(view: StudioViewId, options: { updateHash?: boolean; scrollTop?: boolean } = {}): void {
  if (document.body.classList.contains('public-passport')) return;
  activeView = view;

  document.querySelectorAll<HTMLElement>('[data-studio-view]').forEach(section => {
    const matches = section.dataset.studioView === view;
    section.hidden = !matches;
  });

  document.querySelectorAll<HTMLElement>('[data-studio-nav]').forEach(link => {
    const matches = link.dataset.studioNav === view;
    if (matches) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });

  if (options.updateHash !== false) {
    const targetHash = view === 'skills' ? '#skills-studio' : `#${view}`;
    if (location.hash !== targetHash) {
      history.replaceState(null, '', targetHash);
    }
  }

  if (options.scrollTop !== false) {
    window.scrollTo({ top: 0, behavior: getReducedMotion() ? 'auto' : 'smooth' });
  }

  document.dispatchEvent(new CustomEvent<StudioViewId>('pegs:studio-view-changed', { detail: view }));
  if (view === 'skills') {
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
  }
}

function applyStudioLocale(): void {
  const locale = getLocale();
  const navLabels = navCopy[locale];
  document.querySelectorAll<HTMLElement>('[data-studio-nav]').forEach(link => {
    const id = link.dataset.studioNav as StudioViewId | undefined;
    if (!id || !(id in navLabels)) return;
    const labelSpan = link.querySelector<HTMLElement>('[data-studio-label]');
    if (labelSpan) labelSpan.textContent = navLabels[id];
    else link.textContent = navLabels[id];
  });

  const copy = heroCopy[locale];
  const badge = document.querySelector<HTMLElement>('#studioBadge');
  if (badge) badge.textContent = copy.badge;
  const eyebrow = document.querySelector<HTMLElement>('#studioEyebrow');
  if (eyebrow) eyebrow.textContent = copy.eyebrow;
  const line1 = document.querySelector<HTMLElement>('#studioLine1');
  if (line1) line1.textContent = copy.line1;
  const line2 = document.querySelector<HTMLElement>('#studioLine2');
  if (line2) line2.textContent = copy.line2;
  const lede1 = document.querySelector<HTMLElement>('#studioLede1');
  if (lede1) lede1.textContent = copy.lede1;
  const lede2 = document.querySelector<HTMLElement>('#studioLede2');
  if (lede2) lede2.textContent = copy.lede2;
  const heroTaskLabel = document.querySelector<HTMLElement>('#heroTaskLabel');
  if (heroTaskLabel) heroTaskLabel.textContent = copy.taskCta;
}

let initialized = false;

export function initStudio(): void {
  if (initialized) return;
  initialized = true;

  if (getReducedMotion()) {
    document.documentElement.setAttribute('data-reduced-motion', 'true');
  }

  applyStudioLocale();
  document.addEventListener('devtree:localechange', applyStudioLocale);

  if (document.body.classList.contains('public-passport') || /^\/p\//.test(location.pathname)) {
    return;
  }

  const initial = resolveStudioViewFromHash(location.hash);
  navigateStudio(initial, { updateHash: false, scrollTop: false });

  window.addEventListener('hashchange', () => {
    navigateStudio(resolveStudioViewFromHash(location.hash), { updateHash: false });
  });

  document.addEventListener('click', event => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    if (!link) return;
    const href = link.getAttribute('href') ?? '';
    const view = resolveStudioViewFromHash(href);
    const raw = href.replace(/^#/, '').toLowerCase();
    if (!raw || raw in HASH_TO_VIEW) {
      event.preventDefault();
      navigateStudio(raw ? view : 'overview');
    }
  });
}
