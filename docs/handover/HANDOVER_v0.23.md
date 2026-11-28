# v0.23 GitHub Releases 发布链路修复与收尾清理

2026-11-28，以 v0.22 为基线。本轮对全仓做了一次接手复核，修复了 GitHub 自动发布链路、补提交遗留锁文件，并清理监听释放、品牌与日期时区等收尾问题。

## 改动背景与思路

复核发现三个层面的问题：

1. **GitHub Releases 实际全部没有发出去**。`v0.14` 引入的 `auto-release.yml` 中，发布说明拼接段落里有一行顶格的 `---`，YAML 把它解析为第二个文档分隔符，`run` 脚本在 `notes="${notes}` 处被截断。Actions 报 `unexpected EOF while looking for matching '"'`，`v0.18`～`v0.22` 每次运行都在 6～12 秒内失败；`gh release list` 为空，README 中的 Releases 链接均为 404。
2. **v0.21 的 fsevents 依赖只改在 package.json，锁文件未提交**，工作区长期挂着一个 `pnpm-lock.yaml` 改动，违反仓库提交纪律。
3. **案卷监听只在进程启动时注册，删除案件不释放**；删除接口只删数据库行，watcher 仍占用 fsevents 流。服务退出时也只关闭 DSH，没有统一关闭案件监听。

此外顺带清理了两处历史遗留：启动脚本仍打印旧品牌“法枢”；证据清单编号用 UTC 日期，北京时间 0:00～8:00 生成会少一天。

## 变更模块与文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 发布工作流 | `.github/workflows/auto-release.yml` | 发布说明 footer 改用 `printf` 拼接，消除顶格 `---`；交接文档与 CHANGELOG 链接改为仓库绝对 URL；已用 YAML 单文档解析与 `bash -n` 校验 |
| 依赖锁文件 | `pnpm-lock.yaml` | 补提交 v0.21 的 `fsevents@2.3.3` 显式依赖（optional → 普通依赖） |
| 监听释放 | `apps/server/src/caseManager.ts` | 新增 `closeCaseWatcher(caseId)` |
| 监听释放 | `apps/server/src/index.ts` | 删除案件前先关闭该案 watcher；新增 Fastify `onClose` 钩子统一 `closeAllCaseWatchers()` |
| 品牌 | `启动工作台.command` | 启动横幅“法枢”更正为“连越” |
| 日期时区 | `apps/server/src/docxExporter.ts` | 证据清单编号改用本地年月日，避免 UTC 跨日 |
| 文档 | `AGENTS.md`、`docs/handover/README.md`、`README.md`、`CHANGELOG.md` | 最新交接版本更新为 v0.23；删除交接索引中重复且摘要错误的 v0.13 行；补充 v0.23 发布记录 |

## 接口 / 数据结构 / 配置变更

- 无新增 HTTP 接口，无数据库表结构变更。
- `caseManager` 新增导出 `closeCaseWatcher(caseId: string): Promise<void>`，供删除案件与服务关闭复用。
- 发布工作流行为：推送 `v*` 标签后，为所有尚不存在的版本标签补建 GitHub Release；已存在的自动跳过。

## 验证记录

- `pnpm build`：shared / legal-mcp / server / web 全部构建通过。
- `pnpm test`：**55 / 55 通过**，0 失败。
- 工作流：Python `yaml.safe_load` 解析为**单一文档**，`run` 脚本 27 行完整；`bash -n` 语法检查通过。
- GitHub：已用 `gh release create` 手动回填 `v0.9`～`v0.22` 共 14 个 Releases，README 中的历史发布链接恢复可用。
- 代码：服务端 TypeScript 编译通过；删除案件与 `onClose` 路径均已接通 watcher 释放。
- 未实测：真实删除案件后 fsevents 句柄归零（需在运行中的服务上删除一个真实案件并用 `lsof` 核对）；修复后的工作流待 `workflow` 权限授权后推送并触发一次真实运行验证。

## 新发现的坑或约束

- **GitHub OAuth App 权限限制**：`gh` 当前 token 只有 `gist`、`read:org`、`repo` 三个作用域，推送包含 `.github/workflows/*` 的提交会被远端拒绝（`refusing to allow an OAuth App to create or update workflow ... without workflow scope`）。需要执行一次交互式 `gh auth refresh -h github.com -s workflow` 并完成浏览器授权；授权前工作流修复无法推送，标签也不能推。
- 本机 SSH 22 端口被网络代理拦截（`Connection closed by 198.18.0.251 port 22`），不能作为 HTTPS 的替代推送通道。
- 发布工作流的补建逻辑会一次性为 `v0.9`～`v0.23` 全部缺失标签创建 Releases，这是 v0.14 设计时的预期行为。

## 遗留问题与下一步建议

1. **案件数据口径待确认**：v0.21 记录批量登记 942 个案件，但当前运行库 `cases` 表只有 1 个演示案件，存储根下也只有该演示目录。需确认是否为 EMFILE 事故后的主动重置；若不是，应优先排查数据丢失。
2. `GET /api/intake` 仍不存在，浏览器刷新后服务端 `.intake_staging` 中的暂存材料无法在界面恢复（v0.12 曾声称补过，当前代码无此路由）。
3. 本地 API 仍无鉴权、CORS 为 `origin: true`，除 `/api/scan/folders` 外无同源校验；按业主此前要求留待专项处理。
4. 前端主包约 1.1 MB（gzip 323 KB），可考虑按需拆包；`apps/server/src/index.ts` 已超 1000 行，后续路由可拆分。
