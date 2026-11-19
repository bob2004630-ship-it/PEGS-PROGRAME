# PEGS 隔离验收记录

- 日期：2026-11-19
- 代码基线：`e730164`（`refs/pegs/v0.6.2`）
- 测试方式：临时数据目录 + 5301/5302 测试端口 + `-NoBrowser -NoPrompt` 启动器参数
- 真实数据：`C:\Users\ZhouZK\PEGS\data\state.json`，测试前后 `LastWriteTimeUtc` 均为 `2026-11-18T10:39:36.1382023Z`，未被触碰。

## 1. 隔离矩阵（默认配置）

| 维度 | Stable | Dev |
|---|---|---|
| 工作树 | `.pegs-worktrees\stable` | `.pegs-worktrees\dev` |
| 端口 | 4173 | 5174 |
| 数据 | `%USERPROFILE%\PEGS\data` | `%USERPROFILE%\PEGS-dev\data` |
| 进程 / 日志 | `%LOCALAPPDATA%\PEGS\stable` | `%LOCALAPPDATA%\PEGS-dev\dev` |
| 浏览器 profile | `%LOCALAPPDATA%\PEGS\browser-stable` | `%LOCALAPPDATA%\PEGS-dev\browser-dev` |

测试覆盖配置：Stable 5301 + `%TEMP%\pegs-eng-stable`；Dev 5302 + `%TEMP%\pegs-eng-dev`。

## 2. 验收结果

| 检查 | 结果 | 证据 |
|---|---|---|
| 两个实例同时启动 | 通过 | 5301/5302 同时响应，`dataDir` 分别为两个临时目录 |
| 数据目录不同 | 通过 | API 返回的 `dataDir` 不同；磁盘文件分别存在 |
| 写入不串数据 | 通过 | Stable 只有 `gr_iso_stable`，Dev 只有 `gr_iso_dev` |
| 停止 Dev 不影响 Stable | 通过 | Dev 停止后 Stable 仍返回 revision 1 / 1 条记录 |
| 开发版故障不碰真实数据 | 通过 | 真实 `state.json` 时间戳前后一致 |
| 备份可验证 | 通过 | 生成 `manifest.json`，记录数 1，含 `state.json` SHA-256 |
| 恢复可用 | 通过 | 恢复后记录 `gr_iso_dev` 仍在；旧目录保留为 `.restore-old-*` |
| 升级/回滚 dry-run | 通过 | 只打印计划并以非零退出，不修改工作树 |

## 3. 关键过程

1. 启动 stable：生产构建 + 临时数据目录 + 5301。
2. 启动 dev：Vite + 临时数据目录 + 5302。
3. 分别向 `PUT /api/pegs/state` 写入一条不同记录。
4. 读取两边状态，确认记录 ID 不交叉。
5. 停止 dev，确认 stable 仍健康且记录数不变。
6. 对 dev 临时数据执行备份、恢复，确认备份清单和恢复结果。
7. 计算真实数据时间戳，确认全程未变化。

## 4. 备注

- 自动化验收使用 `-NoPrompt`，失败时写错误而不是弹出阻塞的 MessageBox。
- 桌面启动器默认不带 `-NoPrompt`，失败时会弹窗说明原因。
- 旧 5173 服务不属于新隔离矩阵；未停止、未修改。
- 本记录不包含任何真实成长数据内容，只包含路径、计数和时间戳。
