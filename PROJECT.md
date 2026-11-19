# PEGS 项目管理

## 当前状态

- 产品版本：**V0.6.3**（工程隔离 + 版本基线归档；功能与 V0.6.2 相同）
- 产品定位：单用户、本地优先的个人成长系统。记录 → AI 提取 → 知识图谱 / 能力树 / 长期记忆。
- 代码主线：`dev` 分支（活跃开发）；`stable` 分支（可运行、可回滚）。
- 远程备份：`pegs` = 私有仓库 `bob2004630-ship-it/PEGS-PROGRAME`，已备份 `stable` / `dev` / `v0.6.3`；`origin`（DevTree）不动。
- 数据事实来源：本机 `PEGS/data` 下的 `state.json`；浏览器 localStorage 只是缓存。
- 不新增业务功能，不改变产品定位，不删除已有知识、技能、历史或长期记忆。

## 分支与工作树

| 角色 | 分支 | 工作树 | 用途 |
|---|---|---|---|
| 控制台 | `main` | `C:\Users\ZhouZK\devtree` | 现有未提交工作，保持原样；只放启动器和文档 |
| 稳定版 | `stable` | `.pegs-worktrees\stable` | 生产构建、真实数据、只接受从 dev 晋级 |
| 开发版 | `dev` | `.pegs-worktrees\dev` | 日常开发、隔离数据、可随时失败 |

规则：

1. 不在 `stable` 上直接写代码；只通过 `scripts\pegs-upgrade.ps1` 从 `dev` 快进合并。
2. `dev` 可以失败，但必须通过 `npm test`、`npm run typecheck`、`npm run build` 才能晋级。
3. 根目录 `main` 的未提交修改不属于本次工程化改造，不要 reset、checkout 或提交它们。

归档与恢复点（只读，不参与日常晋级）：

| 引用 | 指向 | 用途 |
|---|---|---|
| `tag v0.6.3` | `3fb902d`（`stable` / `dev` 在此之后仅追加文档与启动入口调整） | 正式版本基线 |
| `archive/pegs-deliverables-2026-11-19` | 基于 `v0.6.3` 的独立分支 | 产品报告与离线渲染目录 |
| `refs/pegs/v0.6.0` … `refs/pegs/v0.6.2` | 历史快照 | 既有恢复点，永久保留 |

## 运行矩阵

| | 稳定版 | 开发版 |
|---|---|---|
| 启动器 | 桌面 `PEGS`（唯一入口）/ `PEGS Stable.cmd` | `scripts\launchers\PEGS Dev.cmd` / `PEGS Dev.cmd` |
| 服务 | 生产构建 `dist-server/server/index.js` | Vite 开发服务器 |
| 端口 | 4173 | 5174 |
| 数据目录 | `%USERPROFILE%\PEGS\data` | `%USERPROFILE%\PEGS-dev\data` |
| 进程 / 日志 | `%LOCALAPPDATA%\PEGS\stable` | `%LOCALAPPDATA%\PEGS-dev\dev` |
| 浏览器缓存 | `%LOCALAPPDATA%\PEGS\browser-stable` | `%LOCALAPPDATA%\PEGS-dev\browser-dev` |
| 备份目录 | `%USERPROFILE%\PEGS\manual-backups` | `%USERPROFILE%\PEGS-dev\manual-backups` |

## 日常流程

1. 在 `.pegs-worktrees\dev` 中开发，运行 `scripts\pegs-launch.ps1 -Mode dev`（或 `scripts\launchers\PEGS Dev.cmd`）。
2. 运行 `npm test`、`npm run typecheck`、`npm run build`。
3. 在 dev 中验证功能；确认真实数据没有变化。
4. 运行 `scripts\launchers\PEGS Stable Stop.cmd` 停止稳定版，在 dev 工作树运行 `scripts\pegs-upgrade.ps1 -Confirm`。
5. 双击桌面 `PEGS`，确认数据版本和记录数正常。
6. 如失败：代码用 `scripts\pegs-rollback.ps1`，数据用 `scripts\pegs-restore.ps1`。

## Definition of Done

- 功能在 dev 工作树可运行。
- `npm test` 全部通过。
- `npm run typecheck` 与 `npm run build` 通过。
- 没有修改真实数据目录；或修改前已有可验证备份。
- `HANDOFF.md` 已更新。
- 不引入 PostgreSQL、Docker、云同步或第二套分析算法。

## 变更边界

- 不删除用户已有知识、技能、历史或长期记忆。
- 不把 `PEGS/data`、`.env`、API Key 提交到 Git。
- 不在未确认时执行 restore、rollback 或真实数据迁移。
- 不把稳定版和开发版指向同一个端口或同一个数据目录。

## 待办

产品层面的下一步记录在根目录 `pegs-product-report\pegs-product-report.html`：
语义去重、能力证据面板、周/月回顾、长文技能提取分段、完整导出、模型配置向导。
