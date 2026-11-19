# Changelog

All notable changes to PEGS are documented here. PEGS is an independent
derivative of DEVTREE; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## 0.6.3 — 2026-11-19

版本基线归档。本次只做 Git 版本管理，不改动业务功能、产品设计与真实数据。

- 正式基线：`stable` 与 `dev` 快进到同一提交并打 `v0.6.3` 标签。此前 V0.6.0 / V0.6.1
  仅以 `refs/pegs/v0.6.0`、`refs/pegs/v0.6.1` 快照引用形式存在，V0.6.2 为 `e730164`
  已在分支历史内；三者全部保留，未覆盖。
- `.gitignore` 加固：纳入 `.pegs-worktrees`、`.pegs-runtime`，避免把 worktree 的
  `.git` 指针与运行时目录误入库；`PEGS Stable.cmd`、`PEGS Dev.cmd` 仍按工作树内
  相对路径解析，未改动。
- 根目录遗留成果审计：30 个「已修改」文件与 `dev` 内容逐字节一致（根目录检出的是
  落后 4 个提交的 `main`），20 个未跟踪文件已存在于 `dev`，均属重复，不重复提交。
- 归档分支 `archive/pegs-deliverables-2026-11-19`：收录产品报告
  `PEGS_产品报告.html` 与离线渲染目录 `pegs-product-report/`。
- 未纳入版本库并已加忽略规则：`pegs-ux-eval-assets/`、`pegs-v06-assets/`、
  `PEGS-UX-Evaluation-2026-11-18.html` 含真实成长记录截图与引文；
  `.trae-html-share-packages/` 为分享包构建产物。文件全部保留在磁盘。
- 验收：`npm test` 102/102 通过，`npm run typecheck`、`npm run build` 通过；
  `%USERPROFILE%\PEGS\data\state.json` 未改动。

## 0.5.0 — 2026-11-18

Single-user, local-first persistence with incremental long-term AI memory.

- Added `server/pegs-store.ts`: atomic JSON state under `%USERPROFILE%\PEGS\data`
  (`PEGS_DATA_DIR` override), rolling backups, corrupt-file quarantine and
  newest-backup recovery, plus a Markdown mirror of the long-term memory.
- Added `/api/pegs/*` endpoints for state, records, analyses, goal, insights,
  skills, one-time import and memory. Every PEGS data endpoint is loopback-only
  and rejects a foreign `Host` header.
- The browser hydrates localStorage from the local file store before any PEGS
  module mounts and mirrors each successful write back to it. Existing data is
  imported once with a verbatim on-disk backup and count verification; the
  original localStorage payload is never deleted.
- Added incremental long-term growth memory: insights carry accumulated memory
  into the next run, records newer than `coveredUntil` extend it, and a rebuild
  archives the old summary and re-reads every raw record.
- Server and dev/preview scripts now bind `127.0.0.1` only.
- No PostgreSQL, Docker, GitHub login or device-cookie identity is required.
- Verified with 62/62 unit tests, typecheck and production build.

## 0.4.0 — 2026-11-18

DevTree removal from the default interface, real data on the skill map, and a
PEGS visual identity.

- Brand, page title and footer now read PEGS; the scoring modal describes the
  five-level rubric instead of the legacy level protocol.
- Legacy modules are hidden (DOM and code retained): GitHub connect, connection
  status, developer passport, quest section, career boss, scan overlay and the
  AI settings button.
- New growth overview card (skills, average score, record count, domains, top
  skill) replaces the passport card.
- `src/skill-map.ts` renders the live skill tree with layered layout, parent
  links, domain filters, score legend and an empty state; `src/overview.ts`
  feeds the overview card from the same data.
- The nine static demo skill nodes and static links were removed from
  `index.html`.
- No legacy request runs on load when the GitHub entry is hidden.

## 0.3.2 — 2026-11-18

Windows desktop launcher.

- Added `scripts/install-pegs-launcher.ps1`, `scripts/pegs-launch.ps1` and
  `scripts/pegs-stop.ps1`, plus `assets/pegs.ico`.
- Launch reuses a healthy server (idempotent), stop terminates it and removes
  the PID file.
- Verified end to end in an isolated state directory: first launch `pid=35036`,
  one process, API `200`; second launch keeps the same PID and process count;
  stop removes the PID file, leaves zero processes and the API returns `000`.
- Remaining manual check: browser auto-open on a real desktop double-click.

## 0.3.1 — 2026-11-18

Skill taxonomy and tidy-tree layout.

- `shared/skill-layout.ts`: tidy-tree placement (leaf slots, parents centred over
  their subtree, per-subtree horizontal bands) with bezier links.
- Skill tree v2: nodes gain `kind` (domain / skill / platform / project) and
  cross-domain `related` links; platforms and projects can no longer act as
  parents.
- `reclassifyTree()` migrates existing trees in place: only `parentId` and `kind`
  change, with a `reclassified` event; ids, scores, sources and history are kept.
- Server prompt adds taxonomy rules and a `taxonomyPath()` normalizer (max depth
  3, platforms/projects removed, domain anchored).
- Verified with 55/55 unit tests, typecheck and build, plus 25/25 real DeepSeek
  end-to-end assertions.

## 0.3.0 — 2026-11-18

AI skill extraction, one fixed rubric, and a dynamic skill tree.

- `shared/skill-rubric.ts`: single rubric — 40 learning / 60 mastered (default) /
  75 independent / 85 in production / 95 deep mastery — with `snapToRubric`.
- `shared/skill-tree.ts`: stable name-hash ids, name/alias de-duplication, higher
  evidence raises a score, `correctsPrevious` allows a lower one, structural
  placeholder parents, merge, manual score correction and deletion.
- `server/skill-extraction.ts` and `POST /api/skills/extract`: report text up to
  20,000 characters, 12 skills per report, 10 requests per minute per IP; allows
  `api.deepseek.com` as a cloud host.
- `src/skill-tree.ts`: skill archive section with report import (text, AI report,
  `.md` / `.txt`), score history, undo snapshots, export and bilingual UI.
- Fixed an init race: writes now await the initial load so an early report cannot
  overwrite an existing tree.
- Verified with 43/43 unit tests, 33/33 end-to-end checks and 21/21 real DeepSeek
  assertions (nine entities, no rubric corrections).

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

## 0.2.0 — 2026-11-17

Single-record AI growth analysis on top of the growth record module.

- New `GET /api/growth/ai-status` and `POST /api/growth/analyze` (1–3,000
  characters, 8 requests per minute per IP, account AI settings first, then
  `PEGS_AI_*` / `OLLAMA_*`).
- `shared/growth-analysis.ts`: analysis contract with skill key, knowledge
  points, evidence quote, sufficiency and quote verification.
- `server/growth-ai.ts`: provider resolution, anti-invention prompt, JSON schema,
  timeout handling, field normalisation (including Chinese enum aliases) and a
  verbatim-quote check that rejects invented evidence.
- `src/growth-ai.ts`: per-record analysis panel with confirm, correct and reject
  decisions, re-analysis confirmation and JSON export.
- Verified with 17/17 unit tests and end-to-end checks including the
  unconfigured path and Chinese UI.

## 0.1.0 — 2026-11-17

PEGS growth records — the first increment on top of the upstream DevTree release.

- `src/growth-store.ts`: versioned `localStorage` envelope
  (`pegs.growth.records.v1`), per-record validation, newest-first ordering,
  corrupt-data quarantine and an async repository interface.
- `src/growth.ts`: record composer, categories, timeline, inline delete
  confirmation, JSON export, storage warnings and bilingual copy; rendered with
  DOM APIs only.
- `src/growth.css` and a `#growth` section with a topbar entry.
- Verified with 36/36 end-to-end assertions, typecheck and build.

## 0.1.0-alpha.1 — 2026-08-29

Upstream DEVTREE release; PEGS builds on this codebase.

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
