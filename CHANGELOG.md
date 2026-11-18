# Changelog

All notable changes to DEVTREE are documented here.

## 0.2.2 — 2026-11-17

Typography pass: one size scale, a 11px floor, and Chinese-specific tracking.

- Added `--fs-micro / --fs-label / --fs-ui / --fs-input / --fs-body-sm /
  --fs-body / --fs-h3 / --fs-h4` (11 / 12 / 13 / 14 / 15 / 16 / 18 / 20) and
  replaced 172 hard-coded sizes across the five stylesheets with them. Nothing
  below 11px remains; display sizes (19–89px) are untouched.
- Chinese now resolves through `PingFang SC / Microsoft YaHei / Noto Sans SC`
  instead of falling back to an unknown default, headings included.
- Chinese labels drop the wide uppercase tracking (`.18em → .02em`) and every
  Chinese label sits at 12px minimum; Chinese body copy runs at 1.85 line-height.
- Growth records 13 → 15px, AI summary and next steps 16px, module headings
  17/22 → 18/20px, form inputs 14px (16px on mobile).
- Fixed `applyTranslations()` to set `<html lang>` on first paint, so the Chinese
  typography rules and assistive tech see the right language before any toggle.
- Fixed `.modal p` overriding the eyebrow size (14px → eyebrow now 12px).

## 0.2.1 — 2026-11-17

Cross-record AI growth insight (incremental on top of 0.2; skill tree, timeline,
single-record extraction and scoring are untouched).

- New `POST /api/growth/insight`: one reading across several dated records, the
  confirmed skill decisions and the user's growth goal. Uses the existing
  DeepSeek / Ollama configuration, endpoint allowlist and error codes.
- Insight contract (`shared/growth-insight.ts`): growthSummary, learnedTopics,
  practicedSkills (learned / practiced / artifact / unverified), growthDirection,
  strengths, knowledgeGaps, trends, nextActions, goalAlignment, referencedRecordIds.
- Honesty guards enforced server-side: trends are dropped unless there are 3+
  records over 7+ days, invented record ids are filtered, and a goal the model
  invents is discarded when the user has not set one.
- Growth goal: stored locally (`pegs.growth.goal.v1`), editable, passed as context
  only when set.
- Insight history: append-only (`pegs.growth.insights.v1`, last 20 runs) with the
  input record range, model, version and cited ids kept for audit.
- UI: insight is the primary AI surface (summary, skills, direction, gaps, next
  steps, goal); the single-record evidence layer moved into a collapsed
  "SINGLE-RECORD ANALYSIS" detail with per-finding evidence folded away.
- Tests: 13 new cases for context selection, sufficiency thresholds, goal handling
  and invalid model output (30 total, all passing).

## 0.1.0-alpha.1 — 2026-08-29

- GitHub OAuth and encrypted server-side sessions.
- Evidence V2 scoring with commit-pinned repository and file citations.
- Local Ollama and account-level OpenAI-compatible AI review settings.
- English and Chinese interfaces.
- Fog-of-war skill graph and inspectable evidence drawer.
- Persistent Quests with signed, idempotent GitHub push verification and XP rewards.
- Private-by-default public Developer Passports.
- Career Boss role/JD gap analysis and 4/8/12-week roadmaps.
- PostgreSQL, Redis, Docker Compose, strict TypeScript, and CI verification.

This is an alpha release. Scoring rules and database schemas may change before 1.0.
