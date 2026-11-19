# PEGS 交接文档

> 先读这里。本文件描述当前工程状态、隔离方式、启动方法、备份恢复流程和已知风险。

## 1. 当前状态

- 产品版本：**V0.6.3**（版本基线归档；功能与 V0.6.2 相同：统一成长记录入口 + 长报告 + 统一时间线 + 新字体）。
- 工程化提交：`15166b4`（stable / dev 隔离、启动器、备份恢复、升级回滚）+ `c411c98`（桌面快捷方式与交接文档）+ `b6d87c9`（交接文档校正）+ `b2e51b5`（桌面入口精简为单一 `PEGS`）。
- 代码基线：`tag v0.6.3` = `3fb902d`；`stable` 与 `dev` 当前都在 `b2e51b5`（该标签之后只有文档与启动入口调整，业务代码与标签一致）。
- 远程备份：`pegs` = 私有仓库 `bob2004630-ship-it/PEGS-PROGRAME`，已推送 `stable`、`dev`、`v0.6.3`。`origin`（DevTree 原库）未推送、未改动。详见第 9 节。
- 分支：
  - `stable`：可运行版本，生产构建，真实数据。
  - `dev`：活跃开发，隔离数据。
  - `main`：原有工作分支，仍保留未提交的 V0.6.2 修改；**不要清理或覆盖**。
  - `archive/pegs-deliverables-2026-11-19`：产品报告与离线渲染目录的归档分支，只读，不参与晋级。
- 历史恢复点：`refs/pegs/v0.6.0` … `refs/pegs/v0.6.2` 全部保留，未覆盖。
- 工作树：
  - `C:\Users\ZhouZK\devtree`（main，控制台，含 `.pegs-worktrees`）
  - `C:\Users\ZhouZK\devtree\.pegs-worktrees\stable`
  - `C:\Users\ZhouZK\devtree\.pegs-worktrees\dev`
- 基线验证：`npm test` = **102 通过 / 0 失败**；`npm run typecheck`、`npm run build` 通过。
- 注意：旧的 5173 相关 node 进程（如 PID 27756）可能仍在后台，但不监听 5173。新稳定版使用 4173，开发版使用 5174，不会与之冲突。

## 2. 运行矩阵

| 项目 | 稳定版 Stable | 开发版 Dev |
|---|---|---|
| 代码 | `.pegs-worktrees\stable` (`stable`) | `.pegs-worktrees\dev` (`dev`) |
| 端口 | 4173 | 5174 |
| 服务 | 生产构建 `node dist-server/server/index.js` | Vite 开发服务器 |
| 数据 | `%USERPROFILE%\PEGS\data` | `%USERPROFILE%\PEGS-dev\data` |
| 进程 / 日志 | `%LOCALAPPDATA%\PEGS\stable` | `%LOCALAPPDATA%\PEGS-dev\dev` |
| 浏览器缓存 | `%LOCALAPPDATA%\PEGS\browser-stable` | `%LOCALAPPDATA%\PEGS-dev\browser-dev` |
| 备份 | `%USERPROFILE%\PEGS\manual-backups` | `%USERPROFILE%\PEGS-dev\manual-backups` |

隔离是五层同时生效：工作树、进程、端口、数据目录、浏览器 profile。任何一个开发版故障都不会碰到稳定版的数据目录。

## 3. 启动与停止

桌面只有一个入口：**`PEGS`**，指向稳定版（真实数据，4173）。重复双击会复用已运行的稳定版服务，不会启动第二份。

开发和停止入口不在桌面，统一放在项目工具目录：

| 入口 | 路径 |
|---|---|
| 开发版启动 | `.pegs-worktrees\dev\scripts\launchers\PEGS Dev.cmd`（`scripts\launchers\` 下有同步副本） |
| 停止稳定版 | `.pegs-worktrees\stable\scripts\launchers\PEGS Stable Stop.cmd`（同上） |
| 停止开发版 | `.pegs-worktrees\dev\scripts\launchers\PEGS Dev Stop.cmd`（同上） |
| 旧快捷方式 | `scripts\launchers\archive\`（从桌面移出，未删除，仍可双击） |

Agent 开发时直接在工作树内启动，不依赖桌面图标：

```powershell
.\.pegs-worktrees\dev\scripts\pegs-launch.ps1 -Mode dev
.\.pegs-worktrees\dev\scripts\pegs-stop.ps1 -Mode dev -ShowResult
```

控制台根目录的 `PEGS Stable.cmd` / `PEGS Dev.cmd` 仍可双击，作为备选入口。

重新创建桌面入口（例如换机器后）：

```powershell
powershell -ExecutionPolicy Bypass -File .pegs-worktrees\dev\scripts\install-pegs-launcher.ps1
```

安装脚本幂等：只写同一个 `PEGS.lnk`，并把桌面上其他 `PEGS*.lnk` 移入归档目录，不会重新生成多个图标。启动器会做四件事：检查端口、必要时构建稳定版、启动对应工作树、用独立浏览器 profile 打开页面。

## 4. 备份、恢复、升级、回滚

### 手动备份

```powershell
powershell -File .pegs-worktrees\dev\scripts\pegs-backup.ps1 -Mode stable -Label manual
```

输出备份目录、记录数、知识数、技能数和 revision。备份包含 `manifest.json` 与 `state.json` 的 SHA-256。

### 恢复（破坏性，必须确认）

```powershell
powershell -File .pegs-worktrees\dev\scripts\pegs-restore.ps1 -Mode stable -BackupPath "C:\Users\ZhouZK\PEGS\manual-backups\..." -Confirm
```

恢复会先停止对应服务，做一次 `pre-restore` 安全备份，把当前数据目录移到 `<dataDir>.restore-old-<时间>`，再复制备份并校验记录数。旧目录不会删除。

### 晋级 dev → stable

```powershell
powershell -File .pegs-worktrees\dev\scripts\pegs-upgrade.ps1 -Confirm
```

顺序：备份真实数据 → `stable` 干净检查 → `git merge --ff-only dev` → lockfile 变化时 `npm ci` → `npm test` → `npm run build` → 打 `stable-YYYYMMDD-HHmm` 标签。任一步失败会把代码 reset 回升级前的 commit，数据备份保留。

### 代码回滚

```powershell
powershell -File .pegs-worktrees\dev\scripts\pegs-rollback.ps1 -Mode stable -Commit <sha> -Confirm
```

数据回滚用 `pegs-restore.ps1`，两者独立。

## 5. 数据与缓存说明

- 真实数据只在 `%USERPROFILE%\PEGS\data`；开发数据只在 `%USERPROFILE%\PEGS-dev\data`。
- 稳定版从 4173 首次打开时，浏览器 localStorage 是新的，但页面会从服务端 `state.json` 水合已有记录、知识、技能和历史。
- 旧 5173 的 localStorage 不会被迁移或删除；如仍需要旧缓存，可继续用旧服务，但它不属于新稳定版流程。
- 服务端已有原子写入、滚动备份、损坏隔离和 revision 冲突合并；手动备份是额外的人类可读保险层。

## 6. 验收记录

隔离验收使用临时数据目录和 5301/5302 端口，未触碰真实数据。结果见：
`docs\engineering\ISOLATION-TEST.md`（在 dev 工作树和根目录各保留一份）。

V0.6.3 基线验收（2026-11-19，dev 工作树）：`npm test` 102/102 通过，
`npm run typecheck`、`npm run build` 通过；`%USERPROFILE%\PEGS\data\state.json`
的 SHA-256 在提交前后一致。根目录的归档扫描确认：30 个「已修改」文件与 `dev`
内容逐字节相同，20 个未跟踪文件已存在于 `dev`，均未重复提交。

验收项：

- 稳定版与开发版同时启动，端口和数据目录互不相同。
- 向两边各写入不同记录，互不出现。
- 停止开发版后，稳定版仍可访问且记录数不变。
- 开发版构建/启动失败不影响稳定版进程和真实数据。

### 单一桌面入口验收（2026-11-20）

| 检查 | 结果 | 证据 |
|---|---|---|
| 桌面 PEGS 图标数量 | 通过 | `PEGS.lnk` 1 个；Dev / Stop 等 5 个旧图标移入 `scripts\launchers\archive` |
| 快捷方式指向 | 通过 | `pegs-launch.ps1 -Mode stable`，工作目录 `C:\Users\ZhouZK\devtree` |
| 首次启动 | 通过 | 6.1 秒就绪，`url=http://127.0.0.1:4173/`，`dataDir=C:\Users\ZhouZK\PEGS\data` |
| 重复双击幂等 | 通过 | 第二次 0.45 秒返回，PID 不变，`dist-server` 进程数为 1 |
| 读取真实数据 | 通过 | API 返回 `records=2`、`treeNodes=2`，`dataDir` 指向真实目录 |
| 停止后数据未变 | 通过 | 停止后 4173 无响应；`state.json` 修改时间与 SHA-256 前后一致 |

## 7. 禁止事项

- 不要在 `stable` 工作树直接改代码或提交。
- 不要在未备份、未确认时执行 restore 或 rollback。
- 不要把 `PEGS/data`、`.env`、API Key 加入 Git。
- 不要删除 `%USERPROFILE%\PEGS` 下的 `manual-backups` 或 `.restore-old-*` 目录。
- 不要切换或重置根目录 `main` 的未提交工作。
- 不要把 `pegs-ux-eval-assets/`、`pegs-v06-assets/`、`PEGS-UX-Evaluation-*.html`
  纳入 Git：里面是真实成长记录截图和引文。需要入库时先做脱敏副本。
- 不要向 `origin`（DevTree 原库）推送 PEGS 代码；PEGS 只推 `pegs`。
- 不要对 `pegs` 使用 `--force`、`--mirror` 或 `--all`。

## 8. 下一步

按产品报告中的优先级推进：语义去重、能力证据面板、周/月回顾、长文技能提取分段、完整导出、模型配置向导。每项先在 `dev` 完成并验证，再晋级 `stable`。

## 9. 远程备份（pegs）

| 项目 | 值 |
|---|---|
| 远程地址 | `https://github.com/bob2004630-ship-it/PEGS-PROGRAME.git` |
| 可见性 | **私有**（匿名 API 返回 404，匿名 clone 被拒） |
| 已推送引用 | `stable`、`dev` → `3ca3969`（2026-11-20 同步桌面入口精简）；`main` → `4ce7577`；`v0.6.3` → `3fb902d`（annotated，tag 对象 `6c7e14b`） |
| 未推送引用 | `archive/pegs-deliverables-2026-11-19`、`docs/pegs-independence`；本地 `stable` / `dev` 与远程已对齐 |
| 远程默认分支 | 仍是 `main`（`4ce7577`），需在 GitHub 设置里改成 `stable`，尚未执行 |
| origin | DevTree 原库 `LimaCxu/devtree`，未推送、未改动 |

推送方式：显式引用推送 `git push pegs stable:stable dev:dev v0.6.3:v0.6.3`，
未使用 `--all`、`--mirror`、`--tags` 或强制推送；远程 `main` 未被覆盖。

推送前做了全历史审计（26 个提交、126 个历史路径）：

- 无 API Key、Token、私钥、JWT、云厂商密钥。
- 无个人成长记录原文、无截图、无压缩包、无数据库文件。
- 唯一命中项：文档中的本机绝对路径 `C:\Users\ZhouZK\...`（HANDOFF / PROJECT /
  ISOLATION-TEST），属本机环境描述，不含凭据。历史已推送，如需消除须改写历史，
  不在当前授权范围。

日常备份推送（不含强制）：

```powershell
git -C .pegs-worktrees\dev push pegs stable:stable dev:dev
git push pegs v0.6.3:v0.6.3
```
