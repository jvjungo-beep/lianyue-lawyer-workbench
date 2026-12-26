# v0.170　律师工作台第一批 01–08 项改进

2026-12-26 · 基于 v0.169（`2f2bb08`）· 功能分支 `feat/workbench-usability-batch1`

## 背景与思路

按 [产品体验与可靠性改进 Spec](WORKBENCH_USABILITY_IMPROVEMENT_SPEC.md) 第一批「保护现有工作」实施 01–08 八项要求：先阻断误发、误移出、重复记日志、丢稿，再统一日程投影与逐项回执，最后收紧客户版导出入口。所有改动遵守模块边界（老 Service 路径保留、路由仍在所属模块、db.ts 仅增量补列建表），全量测试未回落。

## 改动摘要

### 01 微信摘要与原件只回可核实原会话
- `WechatDownloadedFile` 增加来源状态、原消息 ID、绑定代次、文件指纹与 `pendingDelivery`；接收时记录证据，`legacy_` 补登记不再写入最近来信人。
- 新增一次性回发计划 `POST /api/wechat/files/:id/delivery-preview`；`/summary`、`/send` 必须携带 `planId`、`operationId` 与本人 `confirmed: true`，否则 409 零发送。
- 发送前先登记操作号；成功只称通道已受理，回包中断记 `unknown`，重启再点只核对不重发；异步识别结果只落待预览，不直发联系人。
- 换绑/内容变化/来源不明/群聊形态一律阻断；前端卡片改为「预览后回发」并展示来源会话、接收时间与实际将发送内容。

### 02 检查案卷目录只读核对与重定位
- `reconcileCaseFolders` 改为只读：`removed` 恒为空，逐案返回正常/位置变化/上级失联/无权限/多个候选/待手工定位与候选位置。
- 新增 `POST /api/cases/:caseId/relocate`：核对可移植标识与案号，无标识旧案需本人明确指认；拒绝一址多案与标识冲突，保留原本机 ID 与引用。
- 移出改为独立入口：先取影响清单（案名、案号、目录、关联数量、是否更名），带摘要二次确认；Agent 执行器同样校验。
- 前端「核对同步」改为「检查案卷目录」，展示降级原因、最后可用数据、重新定位与稍后核对。

### 03 同日庭期与任务全数展开
- 新增 `scheduleProjection`：来源 + 稳定 ID 标识、纯日期与带时区时刻按业务时区归日、日期/时间/类型/稳定 ID 排序；成员按稳定身份精确匹配，同名歧义与未匹配进「待核对」。
- 迷你月历与团队排期共用该投影：每格显示两条并提示「另有 N 项」，点击日期/余量或键盘回车展开当天全部；无时刻列「时间待定」，无日期列「日期待核实」。
- 首页与团队排期在来源缺口时显示缺哪一类及最后更新时间，不再宣称「今天没有安排」；同日多场与已知时间相同分别提示。

### 04 待办转日志只记一次
- 首次请求必须带 `operationId`、`expectedUpdatedAt`、日期、正文、署名与 `completeDeadline`；默认转换按主体+来源+待办协调并发只记一次，明确 `intent: 'new'` 才另记一条，不同作者合法新增均保留。
- 本机同库失败全回滚；共享总控零写并提示人工核对；原号回放先查两步回执再判待办版本。
- `GET /api/team-collab/operations/:operationId` 可同时返回日志与办结两步回执；MCP 工具必填操作号与版本。
- 前端新增 `ToLogConfirmDialog`：首次确认日期/内容/署名/来源/是否同时办结，结果未知只给「核对结果」，成功可查看日志，已转记录可「另记一条」。

### 05 粘贴材料先存本机
- 新增 `POST /api/intake/stage`：只按原字节落盘并回读校验，返回 `intakeId/operationId/contentDigest`，不触发模型、OCR、自动归档或日志。
- `/api/intake/analyze` 支持按 `intakeId` 复用同一份原件分析；解析失败保留原件与错误记录，不再连同文件一起删除。
- 收件箱展示原始名称、时间、来源、分析状态，可先查看原件再分析；移除仍需二次确认。
- 「作为材料收件」先显示「正在保存…」「已存本机，待分析」，只清空仍等于提交原文的输入，等待期间新输入保留。

### 06 对话迟到结果不清空新输入
- 命令栏按 用户 + 案件 + 会话 保存本机草稿（`commandDraft.ts`），递增 `draftRevision`，切案/切会话/刷新恢复各自草稿。
- 提交前冻结正文、引用、思考档位与操作号；旧结果只在输入仍等于提交版本且版本一致时清空；失败以卡片呈现展开/复制/核实/重试，不写回输入框。
- 对话请求携带 `draftId/draftRevision/operationId`；`task_runs` 增列 `thread_id/operation_id`，同操作号重试先找原任务返回 409，不重复执行。

### 07 文件落地与每项提醒各有回执
- 分析时为开庭、保全、上诉候选持久化稳定候选 ID；同日不同对象保全分别登记不合并。
- 归档提交按操作号固定目标与计划，目标文件回读校验；结果分列已入卷/复用原件/未写入与每项提醒状态，保存操作记录后才结束暂存流程。
- 缺实际送达日的上诉提醒标 `dateStatus: needs_review`，不以落款日代填；旧键命中多项转人工核对。
- 新增 `GET /api/intake/operations/pending` 与 `POST /api/intake/operations/:operationId/steps/:stepId/retry`：只重做已证实未生效的一步，共享总控结果不明仅提示核对；收件箱重开仍可见未决步骤并逐项补办。

### 08 客户版预览实际清单
- 客户版预览返回案名案号、来源、日期范围、逐条实际对客文本、排除项、疑似同源/同内容重复项、格式、落点与共享范围。
- 导出执行必须带 `planId`、`operationId` 与 `confirmedManifestDigest`；清单变化、日志内容变化、跨案计划、目录变化一律停止且不产文件；关闭无计划直出旧路径。
- 自然语言、MCP（`export_case_work_logs` / 新增 `preview_case_work_logs`）与技能脚本均改为仅预览，须律师在工作台确认后生成。
- Word/JPG/登记分列回执；新增 `POST /api/cases/:caseId/logs/export/timeline` 只补时间轴，复用原快照与原 Word，不重复生成 Word。

## 新增 / 变更接口

- `POST /api/wechat/files/:id/delivery-preview`、`GET /api/wechat/deliveries/:operationId`
- `POST /api/cases/reconcile`（只读扩展返回 `items`）、`POST /api/cases/:caseId/relocate`、`GET /api/cases/:caseId/dismiss-impact`
- `POST /api/intake/stage`、`POST /api/intake/analyze`（JSON `intakeIds`）、`GET /api/intake/operations/pending`、`POST /api/intake/operations/:operationId/steps/:stepId/retry`
- `POST /api/cases/:caseId/logs/export/timeline`
- 共享类型增量：微信回发计划/回执、核对项、提交步骤、预览清单字段、导出分步回执等；`case_logs` 增 `to_log_intent`，`task_runs` 增 `thread_id/operation_id`（均可空增量）。

## 验证记录

- `pnpm build`：全工作区构建通过（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：服务端 **822/822**、前端 **301/301**、协作服务 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**、module7 PASS。
- 新增专项自动化用例：`wechatDeliveryPlan`、`caseReconcileReadOnly`、`scheduleProjection`、`toLogIdempotency`、`intakeStaging`、`intakeCommitSteps`、`commandOperation`、`clientExportManifest` 及对应前端测试。
- 已重启本地 3090 并核对 `/api/health` 与首页资源（见交付记录）。

## 未测项与限制

- `docs/WORKBENCH_USABILITY_ACCEPTANCE.md` 中的 63 个专项用例仍为待测模板：本轮只完成自动化和代码级验证，未做真实桌面端逐条点击、双机协作、云恢复、断电/撤权演练和五人试用；不得把自动化结果当作人工验收通过。
- 微信外发、OCR 与共享总控写入链路在测试中使用替身/注入，未向真实联系人发送，未验收真实云端恢复。
- 08 的客户版仍沿用现有 Word/JPG 生成器；预览不展示未授权案件内容（沿用现有权限边界）。
- 历史同源多条日志只作疑似重复预览提示，不自动删改；历史已复制内部底稿仍留待人工核实。

## 遗留与下一步

- 按 Spec 推进第二批 09–16 与第三批 17–21，并以验收表逐项补人工/双机/演练证据。
- 共享总控仍缺同写条件校验与权威回查协议，本轮按规格做到零写提示人工核对；后续需总控侧联调后再开放。
- 05 暂存粘贴材料尚未自动清理 DailyCaseLog 中同名日志草稿，刷新后可能出现草稿恢复与收件箱并存，建议下一轮按暂存回执联动清理。
