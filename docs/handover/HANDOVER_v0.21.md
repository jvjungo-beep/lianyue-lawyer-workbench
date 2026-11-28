# v0.21 案件目录监听 EMFILE 事故修复（fsevents 原生监听）

2026-11-28，以 v0.20 为基线。修复工作台服务因文件监听耗尽文件描述符而崩溃/挂死的事故。

## 事故经过与根因

用户完成全盘扫描并批量登记后，登记案件达 **942 个**。每个案件目录注册一个 chokidar watcher，而 pnpm 隔离安装**没有把 chokidar 的可选依赖 fsevents 链接到其同层目录**（`node_modules/.pnpm/chokidar@4.0.3/node_modules/` 下只有 chokidar 与 readdirp），chokidar v4 静默降级为逐子目录 `fs.watch`：942 棵案件树 × 每棵数十个子目录 → 数万 fd 需求 → EMFILE。第一表现为进程直接崩溃（`Emitted 'error' event on FSWatcher` 未捕获）；加错误捕获后变为每子目录重试的 EMFILE 日志风暴，事件循环被拖死，HTTP 全面超时。

## 修复措施

1. **darwin 下改用 fsevents 原生递归事件流**（`watchCaseDirectory`）：每个案件根一条 FSEventStream，942 案整机 fd 占用仅 36；按 `kFSEventStreamEventFlag` 变更位过滤后走原 `case_update` 逻辑。fsevents 缺失时保留 chokidar 降级路径（已带错误捕获，不会再崩溃）。
2. **watcher 统一封装为 `{ close() }` 句柄**，`closeAllCaseWatchers` 语义不变。
3. **启动脚本 `ulimit -n 65536`**：即使回退到 chokidar 也有充足的 fd 预算。
4. **`fsevents` 显式写入 apps/server 依赖**；本机已手工软链 `.pnpm/fsevents@2.3.3` 到 `apps/server/node_modules/fsevents`（node_modules 不入库）。

## 踩坑记录

- pnpm 严格隔离布局下，chokidar 的动态 `require('fsevents')` 从 `.pnpm/chokidar.../esm` 向上解析，**业务包 node_modules 里的 fsevents 不在其解析路径上**——给 apps/server 装 fsevents 后 chokidar 依然找不到；这就是为什么必须绕开 chokidar 直接用 fsevents。
- 本环境（Agent 会话 shell）无 pnpm/corepack，`npm install` 因 workspace: 协议直接失败；软链是可行的临时手段，**下次在老板机器上执行 `pnpm install` 刷新锁文件与链接**。
- 每个 Bash 工具调用都是独立 shell，`cd` 不延续——本轮两次相对路径软链/脚本误写到仓库根目录，已清理。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 监听核心 | apps/server/src/caseManager.ts（fsevents 优先、CaseWatcherHandle、FSE_CHANGE_FLAGS） |
| 启动脚本 | 启动工作台.command（ulimit -n 65536） |
| 依赖 | apps/server/package.json（fsevents ^2.3.3） |

## 验证记录

- 服务端 55/55 测试通过，构建通过。
- 重启后实测：首页与总控 API 均 200（9ms），日志零 EMFILE；**942 个登记案件整机 fd 占用 36**（修复前等价场景为数千并持续报错）。
- 未做文件变更端到端推送验证（需真实案件文档改动，建议在真实使用中确认"外部修改文件后工作台自动刷新"正常）。

## 遗留与建议

- 老板机器上跑一次 `pnpm install`（刷新 pnpm-lock.yaml 中的 fsevents 条目与软链）。
- 若未来案件破万，fsevents 单进程流数量也可考虑合并为按卷监听 + 路径前缀匹配。
