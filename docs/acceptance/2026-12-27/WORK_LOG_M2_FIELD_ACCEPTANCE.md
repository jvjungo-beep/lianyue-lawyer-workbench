# 工作日志体系 M2 第一阶段现场验收清单与证据记录（v0.183）

> 依据：`docs/architecture/WORK_LOG_SYSTEM_FRAMEWORK_v0.1.md` §11.7（M5.2）。本表只记录**本轮实际完成**的自动化证据；需要真实双机、真实桌面、真实 PostgreSQL 备机、真实身份服务或真实人员参与的门禁保持“未测/缺环境”，不得代填成绩。所有测试使用隔离 PostgreSQL/临时私有目录/合成数据，未发起真实外发或模型请求，未开启任何默认功能开关。

## 一、功能开关默认状态（M5.2）

| 开关 | 默认值 | 控制方 | 本轮实现 | 验证 |
| --- | --- | --- | --- | --- |
| `personalSync` | **关闭** | 中央 PostgreSQL `workspace_feature_flags`，按工作区灰度 | 未开启时 V2 身份/同步/写入/导出全部由服务端返回 `403 FEATURE_DISABLED`；本机侧同样拒绝对外请求 | `CT/logIdentityV2.test.ts`（默认全关闭 → 仅开 personalSync → 其余仍拒）；`ST/logSyncV2.test.ts`（关闭开关后同步 403） |
| `teamLogs` | **关闭** | 同上 | 即使开启也返回 `403 FORBIDDEN / TEAM_NOT_IMPLEMENTED` | `CT/logIdentityV2.test.ts`；`CT/logPolicyV2.test.ts` |
| `caseChannels` | **关闭** | 同上 | 即使开启也返回 `CHANNEL_NOT_IMPLEMENTED` | `CT/logIdentityV2.test.ts` |
| `importEnabled` | **关闭** | 同上 | 即使开启也返回 `IMPORT_NOT_IMPLEMENTED` | `CT/logIdentityV2.test.ts` |

服务端灰度命令（隔离库）：

```sh
pnpm --filter @litigation/collab-server flag <workspaceId> personalSync=on
pnpm --filter @litigation/collab-server flag <workspaceId> personalSync=off
```

## 二、自动化验收证据（本轮实际执行）

环境：macOS darwin 25.3.0 arm64，Node/tsx，协作测试使用一次性 `embedded-postgres` 临时实例或 `COLLAB_TEST_DATABASE_URL`（须含 `test`），本机测试使用临时 SQLite 与 `mkdtemp` 私有目录；未接触真实案卷。

| 验证命令 | 实际结果 | 环境/说明 |
| --- | --- | --- |
| `pnpm --filter @litigation/shared build` | 通过 | 共享 V2 协议与类型构建 |
| `pnpm --filter @litigation/collab-server typecheck` | 通过 | 主代码 + 测试类型检查 |
| `pnpm test:collab` | **58 / 58 通过**（含真实隔离 PostgreSQL 迁移 0001–0017；原有 29 项不回归 + 新增 29 项） | `CT/logIdentityV2.test.ts` 6、`CT/logDurability.test.ts` 4、`CT/logPolicyV2.test.ts` 7、`CT/logSyncV2.test.ts` 6、`CT/logWriteV2.test.ts` 6 |
| `pnpm --filter @litigation/server test` | **934 / 934 通过**（原 910 + 新增 24） | `ST/logPartitionV2.test.ts` 5、`ST/logSyncV2.test.ts` 5、`ST/logOutboxV2.test.ts` 6、`ST/logHistoryV2.test.ts` 4；扩展 `ST/clientExportManifest.test.ts`（7）、`ST/logBackupInventorySelect.test.ts`（3）、`ST/teamCollabRoutes.test.ts`（17）、`ST/collabRemoteReviewFixes.test.ts`（11） |
| `pnpm --filter @litigation/web test` | **341 / 341 通过**（原 334 + 新增 7） | 新增 `W/logPersonalV2.test.ts` 5；扩展 `W/caseLogCollab.test.ts`（13）、`W/clientExportManifest.test.ts`（4） |
| `pnpm test:mcp` | **5 / 5 通过**（原 4 + 新增 1） | `MCP/index.test.ts` 新增 V2 个人空间 Agent/MCP 导出拒绝与内部标记零命中 |
| `pnpm test:vendor` | Python **141 / 141** 通过；执行计算 **1 / 1** 通过 | 既有 vendor 回归 |
| `pnpm test:module7` | `RESULT: PASS` | 既有 module7 回归 |
| `pnpm build` | 通过（shared/legal-mcp/collab-server/server/web 全部构建） | 产物仅本地，不入库 |
| `pnpm test:all` | 通过，合计 **1,480 项**（934 + 341 + 58 + 5 + 141 + 1），module7 PASS | 未包含任何真实双机/生产演练 |

### M0–M2 定向覆盖清单

- **M0.1 旧入口冻结**：`ST/teamCollabRoutes.test.ts`、`ST/collabRemoteReviewFixes.test.ts`、`W/caseLogCollab.test.ts`、`MCP/index.test.ts` 增加旧本机/旧远程来源、授权（版本/操作号/确认）、零外发断言；开关关闭时旧行为保持。
- **M0.2 合成样本与五项差异门禁**：`CT/logBoundaryFixtures.ts` 提供两服务实例、同名异人、同人两设备、A–F 六人、甲乙丙三案、51 条/200+ 事件、同事务隐藏对象、删除/冲突副本构造；`CT/logSyncV2.test.ts`/`CT/logWriteV2.test.ts`/`ST/logPartitionV2.test.ts`/`CT/logDurability.test.ts` 逐项验证 V2 已修正：续页 `snapshotId+pageToken` + 原 H、K 含服务实例、默认不对客、旧入口接管后 426、`pg_stat_replication` 围栏。
- **M1.1**：`CT/logIdentityV2.test.ts` 覆盖同人两设备分令牌与单设备吊销、同名异人隔离、P 拒绝第二成员/成员管理越权、伪造署名与无效断言、nonce 重放、初始严格空间 V1 全量 426 与 legacy V1 保留、开关默认关闭。
- **M1.2**：`ST/logPartitionV2.test.ts` 覆盖同工作区/成员/事件 ID 不同实例零串读、换令牌不换设备分区、错误密钥 `KEY_MISMATCH`、SQLite 明文禁止、重开数据库恢复、坚果云父路径/符号链接拒绝、冲突副本不触碰、换号迟到响应隔离。
- **M1.3**：`CT/logDurability.test.ts` 覆盖 isolated 回执不可升级、未达 `remote_apply`/无同步备机 `503 DURABILITY_NOT_READY`、连续 H 缺口停写、回执末序号超过保护水位返回待核实；`ST/logDurability` 单元断言缺口函数。
- **M1.4**：`CT/logPolicyV2.test.ts` 覆盖 P 所有者动作矩阵、显式拒绝优先、团队永远拒绝、过期特权、他人/过期确认、修改后旧审批、审计不可写回滚零写、审计行零正文/零令牌、删除→410→恢复链路；`ST/logHistoryV2.test.ts` 覆盖错回执、删除确认取消零写、409 冲突与已删恢复。
- **M2.1**：`CT/logSyncV2.test.ts`（51 条跨页 + 第 52 条、隐藏对象同事务、整笔大事务、快照过期/篡改/撤权续页 410、游标换代、伪造 ack、空授权页推进、关闭开关拒同步）；`ST/logSyncV2.test.ts`（本机 51 条跨页、续页双参数、第 52 条增量、页失败不启用半套投影、版本链缺失游标不动、重复事件幂等与异内容拒绝、续页/游标/ack 410 锁定后重建、断网保留投影与离线可读）。
- **M2.2**：`CT/logWriteV2.test.ts`（同号十重重试一版、异文 409、并改一胜一败、同内容保存不增版、PATCH 禁止改范围/受众/作者、长度/字段校验、离线旧稿撞删除不复活、恢复默认不对客、来源去重、操作回查、V1/V2 默认对客差异）；`ST/logOutboxV2.test.ts`（同号重试十次一版一事件、双设备独立新增保留与冲突意图、断网离线保存重启恢复、时钟回拨锁定零请求、未知状态零盲重发/权威 not_found 同号重发、离线旧稿撞删除不复活）。
- **M2.3**：`ST/logHistoryV2.test.ts`（换号冻结、统一读视图来源并列、旧入口 426 零写、错回执待核实、删除取消零写、同历史版本两机恢复只成功一次、空列表可读）；`W/logPersonalV2.test.ts`（换号冻结旧稿、三方对照不自动合并/已删不复活、回执分类与错回执、删除二次确认、两机恢复唯一成功、读者范围选择器默认不对客/团队关闭、面板与历史接线）；`CaseLogPanel` 自动发现已启用 V2 分区并挂载编辑器、`CaseLogHistory` 支持三方对照展示。
- **M2.4**：`ST/clientExportManifest.test.ts`（V2 个人空间预览不含内部正文、Word 内部测试标记零命中、旧导出入口对 V2 案件 403 `V2_AGENT_DISABLED`、目标置换 409、改不可对客后旧计划失效、补图撤权拦截不重复 Word/JPG）；`W/clientExportManifest.test.ts`（V2 预览/生成/补图 API 分开、界面边界文案）；`MCP/index.test.ts`（V2 个人空间 Agent/MCP 导出被拒且响应零内部标记）；`ST/logBackupInventorySelect.test.ts`（V2 备份权限 read+history+view_deleted+log_backup 门禁、洁净清单禁凭据/草稿/未决、固定快照预览不含草稿/令牌、旧备份入口对 V2 案件封闭）；`dshBridge`/`agentApprovals`/`agentApprovalExecutors` 默认不把 V2 投影交给 Agent，删除 V2 日志被拒绝。

## 三、未测项与缺环境清单（不得宣称通过）

| 门禁 | 状态 | 需要的环境与复现入口 |
| --- | --- | --- |
| 真实桌面 1366×768 与 1440×900 键鼠验收（首页、案页、换号、失联、恢复、错版、导出） | **未测/缺环境** | 真实 macOS/Windows 桌面 + 双尺寸显示；启动 `pnpm build && pnpm start` 后按本文 §二 场景逐项手工操作；本轮仅有 React SSR 与逻辑自动化。 |
| 真实双设备（两台独立设备 + 一台空白环境；断网/丢包/重启/权限变化/旧令牌/错密码；100 笔延迟采集、95% ≤20 秒） | **未测/缺环境** | 两台独立物理设备 + 隔离空白设备；按 `docs/architecture/WORK_LOG_SYSTEM_FRAMEWORK_v0.1.md` §11.7 记录次数、最慢值。当前无真实双机，不得以单机模拟器结果代填。 |
| 持久化与灾备（真实异机主备、`remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 演练、35 天覆盖） | **未测/缺环境** | 隔离异机 PostgreSQL 主备 + 同步复制配置；本轮只验证围栏函数与缺失备机 503 行为，未做真实复制中断/备机晋升演练；真实部署迁移 0016/0017 需维护窗口。 |
| 真实受信身份服务（OAuth/OIDC PKCE、账号核验、访客接受、恢复凭据） | **未测/缺环境** | 指定身份提供方；本轮会话交换使用隔离 HMAC 断言（`COLLAB_IDENTITY_SECRET`/`COLLAB_IDENTITY_ISSUER`），生产需替换验签器并完成渗透测试。 |
| 团队互读（M3）与单案外协（M4）现场验收 | **未实施/未测** | 下一轮按设计文档 §11.5/§11.6；本轮团队与协作组全部拒绝。 |
| 选择性迁移（M5.1） | **未实施** | 下一轮；`importEnabled` 默认关闭且即使开启也拒绝。 |
| 真实模型/外发/微信/OCR/星链 | **未测** | 本轮未发起任何真实外发或模型请求。 |
| V2 备份新格式 `.lhb` 实际打包/验包与保留期限自动处置 | **未实施（本切片仅完成备份清单预览/权限门禁/洁净清单）** | 需下一轮在既有 `.lhb` 基础上升级格式版本并实现到期处置；当前旧备份入口对 V2 案件已封闭，避免绕过策略。 |
| 中央信封加密/KMS、中央明文静态加密、系统钥匙串存储本地凭据 | **未实施（本轮本机侧用 AES-256-GCM + 0600 私有文件，中央沿用现有 PostgreSQL 明文模型）** | 需按设计 §9.2 接入 KMS/钥匙串；注意本轮假设律所批准受控服务端可解密。 |

## 四、v0.184 审计整改补充证据（真实中央+本机集成）

Antigravity v0.183 REQUEST_CHANGES 整改后新增：

- 真实中央 collab-server（隔离嵌入式 PostgreSQL）+ 本机 server 联合集成：`ST/logRealCentralV2.test.ts` **9 / 9 通过**（P0-1 分页并发编辑 verify、P0-2 删除后 410 重建、P0-3 本机代理丢机吊销、P0-4 工作台会话/预览凭证、P1-1 隐藏尾事件、P1-4 恢复权限、P1-5/P1-6 操作回查与已删分页、P1-7 同步探针、P1-8 字段归一化）。
- 旧入口与陷阱守卫：`ST/logGuardsV2.test.ts` **4 / 4 通过**（P1-2/P1-3 仅 `log_case_links_v2` 映射的旧写/恢复/删除确认/导出执行/备份启动/Agent 批量删除拒绝、P1-5 错 epoch 不重发、P1-8 冲突 current 加密保存、P2-3 坚果云目的地拒绝）。
- 中央补充回归：`CT/logSyncV2.test.ts` 新增 1000 行跨边界事务补齐；`CT/logPolicyV2.test.ts` 新增 frozen/archived 仅禁写；`CT/logDurability.test.ts` 新增 fsync 校验；`CT/logIdentityV2.test.ts` 新增非法 URI 400；设备吊销测试改用会话令牌哈希签名，不再依赖 `TEST_CONFIRMATION_SECRET`。
- 全量结果：`pnpm test:all` 合计 **1,497 项**（服务端 947、前端 341、协作 62、MCP 5、vendor 141、执行计算 1），module7 PASS；`pnpm build` 通过。
- 仍未测/缺环境：真实双设备与 100 笔延迟采集、真实桌面 1366×768/1440×900 与真实 Word/JPG 目检、真实异机 PostgreSQL 主备与故障切换演练、真实受信 IdP；V2 `.lhb` 新格式打包与到期处置、中央 KMS/钥匙串仍未实施，均不得宣称通过。

## 五、v0.185 审计整改补充证据（真实中央+本机集成）

Antigravity v0.184 REQUEST_CHANGES 复审整改后新增：

- 中央隔离 PostgreSQL 回归：`CT/logSyncV2.test.ts` **10 / 10 通过**（P0-A REPRO_1A 水位落后内部→对客零泄密、REPRO_1B 分页并发删除 verify 200 + 增量 410、P1-A 2,001 行超限 410 `OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT`）；`CT/logPolicyV2.test.ts` **9 / 9 通过**（P2-B 已删列表跨拒绝条目补齐 limit 与最后扫描行令牌）。
- 真实中央+本机与守卫回归：`ST/logRealCentralV2.test.ts` **11 / 11 通过**（含 P1-B 伪造 Origin/Referer 无法取得会话/CSRF、无法删除/吊销，P1-A 真实 2,001 行 410 后本机重建，P1-C versions `logDate→date`，P2-C 自吊销锁定清游标）；`ST/logGuardsV2.test.ts` **5 / 5 通过**（含 P1-B 预览凭证跨会话拒绝、P2-A 补图坚果云目的地拒绝）；`ST/logSyncV2.test.ts` **6 / 6**（含 P1-A 零进展拒绝并停止循环）；`ST/dshBridge.test.ts` **10 / 10**（含子进程环境剥离工作台票据/Cookie/CSRF）。
- 前端：`W` **341 / 341 通过**（P1-C 导出按钮启用条件与 `X-Litigation-CSRF-Token` 断言）。
- 全量结果：`pnpm build` 通过；`pnpm test:all` 合计 **1,506 项**（服务端 952、前端 341、协作 66、MCP 5、vendor 141、执行计算 1），module7 PASS。
- 仍未测/缺环境：真实桌面启动器一次性票据人工目检与 1366×768/1440×900 键鼠/Word/JPG 目检、真实 dsh 子进程回环访问现场抓包/渗透、真实双设备与 100 笔延迟采集、真实异机 PostgreSQL 主备与故障切换、真实受信 IdP；V2 `.lhb` 新格式打包与到期处置、中央 KMS/钥匙串仍未实施，均不得宣称通过。

## 六、v0.186 安全复审与任务安排 UX 补充证据

- 安全隔离 PostgreSQL 回归：`CT/logPolicyV2.test.ts` **10 / 10 通过**（P1-1 案件级 log_denies 覆盖详情/编辑/删除/历史/确认/回查/watermarkPinned 零泄露）；`CT/logSyncV2.test.ts` **12 / 12 通过**（P1-1 `/events` 410 零正文、P2-1 client_report 续页撤回 410 零旧切片）。
- 本机回归：`ST/logSyncV2.test.ts` **7 / 7**（P2-2 未同步分区首轮 401 锁定）；`ST/logRealCentralV2.test.ts` **12 / 12**（P2-2 真实未同步分区自吊销锁定）；`ST/workbenchLauncher.test.ts` **2 / 2**（P2-3 open 参数无票据、0600 跳转页与 stdout 警告）。
- 前端与浏览器冒烟：`W` **347 / 347**；`scripts/smoke-task-assignment-v0186.mjs` 隔离 Chrome **20 / 20 检查通过**（创建→卡片待接手→快速切换操作人→卡片直接确认接手→已接手徽标→显式改派→代为办结确认→周/月视图切换→设置高级项折叠），截图位于 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0186-*.png`。
- 全量结果：`pnpm build` 通过（首页资源 `assets/index-jlvMxLE2.js`）；`pnpm test:all` 合计 **1,519 项**（服务端 956、前端 347、协作 69、MCP 5、vendor 141、执行计算 1），module7 PASS。
- 仍未测/缺环境：真实桌面双击启动器人工目检、真实双设备/100 笔延迟、真实桌面全页面与 Word/JPG 目检、真实 dsh 回环现场渗透、真实异机 PostgreSQL 主备与故障切换、真实受信 IdP；V2 `.lhb` 新格式打包与到期处置、中央 KMS/钥匙串仍未实施，均不得宣称通过。

## 七、v0.187 最终复审整改补充证据

- 启动器 P1-1/P2-3：`bash -n 启动工作台.command` 通过；`ST/workbenchLauncher.test.ts` **3 / 3 通过**（含真实执行脚本片段：0700 临时目录、0600 `bootstrap.html`、路径以 .html 结尾、HTML 本地跳转地址与 `bash -n`）。
- 前端 P2-1/2/4：`W` **350 / 350 通过**（新增快速切换操作人事件广播、失败动作精确映射、改派弹窗内 `operationError`、TeamLogControls 术语统一与未分配任务卡显式改派断言）。
- 隔离 Chrome 冒烟：`scripts/smoke-task-assignment-v0186.mjs` **20 / 20 检查通过**（截图同 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0186-*.png`，本轮重新运行覆盖）。
- 全量结果：`pnpm build` 通过（首页资源 `assets/index-CpRcjBxR.js`）；`pnpm test:all` 合计 **1,523 项**（服务端 957、前端 350、协作 69、MCP 5、vendor 141、执行计算 1），module7 PASS。
- 仍未测/缺环境：真实桌面人工双击启动器目检、真实双设备/100 笔延迟、真实桌面全页面与 Word/JPG 目检、真实 dsh 回环现场渗透、真实异机 PostgreSQL 主备与故障切换、真实受信 IdP；V2 `.lhb` 新格式打包与到期处置、中央 KMS/钥匙串仍未实施，均不得宣称通过。

## 八、v0.188 收尾整改补充证据

- 启动器 P2-C：`bash -n 启动工作台.command` 通过；`ST/workbenchLauncher.test.ts` **6 / 6 通过**（含实际执行 .html 路径/0700 目录/0600 文件、mktemp 失败/空/非目录三分支、open 失败提示与清理、后台清理子 shell 运行与 fd 重定向断言）。
- 前端 P2-A/P2-B：`W` **352 / 352 通过**（新增 `TeamSchedulePage` 设置事件订阅/事件投递/卸载清理与防重入断言、创建弹窗内联错误与重试断言、TeamTodoPanel 创建错误断言）。
- 隔离 Chrome 冒烟：`scripts/smoke-task-assignment-v0186.mjs` **22 / 22 检查通过**（新增 P2-A 设置事件自动刷新排期页操作人断言；截图同 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0186-*.png`，本轮重新运行覆盖）。
- 全量结果：`pnpm build` 通过（首页资源 `assets/index-Dlouv7kN.js`）；`pnpm test:all` 合计 **1,528 项**（服务端 960、前端 352、协作 69、MCP 5、vendor 141、执行计算 1），module7 PASS。
- 仍未测/缺环境：真实桌面人工双击启动器目检、真实双设备/100 笔延迟、真实桌面全页面与 Word/JPG 目检、真实 dsh 回环现场渗透、真实异机 PostgreSQL 主备与故障切换、真实受信 IdP；V2 `.lhb` 新格式打包与到期处置、中央 KMS/钥匙串仍未实施，均不得宣称通过。

## 九、证据记录空白表

见同目录 `WORK_LOG_M2_FIELD_ACCEPTANCE_BLANK.csv`。真实双机/桌面/灾备/人员验收由验收人现场填写环境、版本、操作者、次数、失败、修复与复测证据。
