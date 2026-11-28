# v0.19 全盘 AI 扫描

2026-11-28，以 v0.18 为基线。目标：一键扫描本地案件支持「全盘扫描」——无需选择目录，自动排查本机所有用户目录与外挂磁盘。

## 设计与取舍

- **多根顺序扫描**：全盘起始根 = `/Users` 下全部用户目录 + `/Volumes` 下全部外挂磁盘（跳过 `Macintosh HD*`、`Recovery`、`vm`）；逐根复用既有 BFS + AI 分批判定，共享 casesMap / visited / 计数器，结束统一做空容器复核，单 SSE 流持续输出。
- **系统目录硬跳过**：新增 `FULL_DISK_EXTRA_IGNORED`（Library、Applications、System、bin、usr 等），仅 fullDisk 模式生效，指定目录扫描行为不变。代价：若律所把案件放在某位用户 `Library` 下（极少见）将扫不到。
- **隐藏同步目录只穿透不上送**：坚果云等网盘的 `.symlinks` 目录在 fullDisk 下以 `passThrough` 标记穿透展开（不消耗 AI 排查数、目录名不送模型），否则用户现存案件库将被隐藏目录规则整体跳过。
- **软链解析**：fullDisk 下目录软链（如 `.symlinks/坚果云`）解析 realpath 后作为正常目录参与 AI 判定；`realVisited` 集合防软链循环（含自环）。
- **预算**：fullDisk 强制 maxDepth=8、maxDirs 上限 3000（超出标记 truncated）；隐私模式拦截沿用 modelProvider 既有逻辑，自动生效。

## 踩坑记录

- 第一版把 `isTechnicalIgnoredDir(basename(realpath))` 用于穿透分支，隐藏目录 realpath 的 basename 仍以 `.` 开头，被自己人拦死——穿透链断、分类器零调用。改为只按 `IGNORED_DIR_NAMES` + `.app` 判断真实目标。
- 子根未 realpath 时，跨卷软链的 relPath 会退化成 `../../../../private/...` 绝对逃逸形式，影响展示与 AI 判定的 relPath 一致性；`scanRootForCases` 入口即 realpath 根。
- 前端主扫描按钮 `onClick={handleStartScan}` 在函数加参后 TS 报错——把点击事件当 fullDisk 传入会是真 bug，必须包一层 `() => handleStartScan(false)`。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 扫描核心 | apps/server/src/localCaseScanner.ts（FULL_DISK_* 常量、collectChildSnapshots mode、scanRootForCases 重构、fullDisk 选项） |
| 路由 | apps/server/src/index.ts（/api/scan/local-cases 接受 fullDisk） |
| 前端 | apps/web/src/components/LocalScanModal.tsx（全盘扫描按钮、handleStartScan 参数化）、apps/web/src/api.ts（payload fullDisk） |
| 测试 | apps/server/src/tests/fullDiskScan.test.ts（穿透/软链/跳过 Library/防循环/普通模式回归） |

## 接口变更

- `POST /api/scan/local-cases` 请求体新增 `fullDisk?: boolean`；fullDisk 时 rootPath 可省略，summary.rootPath 返回标签 `本机全盘（所有用户目录与外挂磁盘）`。

## 验证记录

- 服务端 53/53 测试通过（含 2 项新全盘用例）；服务端与 Web 构建通过。
- 真实环境 curl 实测：识别出 3 个起始位置并逐根 SSE 输出；客户端断开后服务端通过 `reply.raw close → abort` 停止，无残留。
- 未在真实浏览器点击「全盘扫描」跑完整轮（耗时长、消耗模型额度），真实 Nutstore 案件库的识别质量待用户实测。

## 遗留与建议

- relPath 对跨卷软链后代仍可能较长（不影响 absPath 登记与访达定位）。
- 若全盘扫描在超大磁盘上 truncated，可考虑分卷按钮或提高 maxDirs 上限。
- 后续可把「全盘扫描」与定时任务结合，做定期新案件发现。
