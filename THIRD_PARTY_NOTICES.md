# Third-Party Notices

PEGS (Personal Engineer Growth System) is an independent derivative work built on
the open-source DEVTREE project. This file records the upstream project, the
license it is used under, and the scope of PEGS modifications.

## Upstream project

- **Name:** DEVTREE
- **Repository:** https://github.com/LimaCxu/devtree
- **Copyright:** Copyright (c) 2026 DEVTREE contributors
- **License:** MIT
- **License text:** see [LICENSE](LICENSE)

DEVTREE turns repository evidence into an explainable developer skill graph,
with an evidence drawer, quests, a career-target view and a public developer
passport.

## Relationship and modifications

PEGS keeps the upstream codebase and license. Since 2026-11-17 it has been
extended incrementally into a personal growth system:

- Growth records: local-first logging, categories, timeline, deletion with
  confirmation and JSON export.
- Single-record AI review: structured analysis of one record with verbatim
  evidence quotes, confirmation and correction.
- Cross-record insight: one reading across dated records, skills and a growth
  goal, with server-side honesty guards.
- Skill extraction and scoring: a fixed five-level rubric (40 / 60 / 75 / 85 / 95)
  shared by the model prompt and the client.
- Dynamic skill tree: pure-function tree building, report import, merge, manual
  score correction, undo and snapshots.
- Personal skill map and growth overview: live data from the skill tree replaces
  the demo graph.
- Desktop launcher scripts for Windows.

Upstream modules (GitHub OAuth, repository scans, quests, career target and the
public passport) remain in the codebase but are hidden from the default PEGS
interface, so they can be restored without reimplementation. No upstream source
file was deleted.

These modifications are distributed under the same MIT license as the upstream
project. The upstream copyright notice and permission notice are retained in
[LICENSE](LICENSE), as required by the MIT license.

## Dependencies

Direct runtime dependencies are PostgreSQL client `pg` and Redis client `redis`.
Development dependencies include TypeScript, Vite and `@types/pg`. The exact
versions are pinned in [package-lock.json](package-lock.json); each dependency is
distributed under its own license.

Interface fonts (DM Mono, Manrope, Syne) are loaded from Google Fonts and are
distributed under the SIL Open Font License.

## Scope

This file documents attribution only. It does not modify or replace the MIT
license in [LICENSE](LICENSE).
