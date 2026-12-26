# v0.173　按 Antigravity v0.172 复审清理 Demo 试用阻断项并修正回归

2026-12-26 · 基线 v0.172（`1273b8d`）· 整改分支 `fix/demo-trial-blockers`

## 背景与思路

v0.172 提交后，Antigravity 在当前「定制Harness项目」窗口复跑构建/全量测试并做只读复审。结论：底层可靠性明显收口，但 v0.172 收紧前端确认时引入 **2 个 UI 阻断回归**，另有一个客户版 Word 特殊字符回归与微信法院短信演示断头，当前版本不能直接交给核心客户试用。

同时明确产品当前阶段为 **Demo 试用**：本地部署、本地模型为主、较少材料外发，安全需求不高；应保留「原件零误删、SQLite/密钥不进坚果云、输入防丢稿、提醒失败不静默」这些轻薄底线，停止继续堆叠过重安全仪式。本轮只做试用前必须项与小而确定的顺手修复，不扩大安全架构。

## 改动内容

### A. 试用前阻断项

1. **首页全屏遮罩锁死（新回归）**  
   `BulkCaseActionModal.tsx` 在 Hook 之后恢复 `if (!open || !action) return null;`。该组件无条件挂在首页案卷列表，之前因删掉判空导致打开首页即被「确认移出平台（0 个案件）」全屏遮罩盖死。新增 SSR 渲染测试断言未打开时输出空字符串；真机 headless Chrome 打开首页确认正常无遮罩。
2. **合同审查子项清理本机 UI 必报 409（新回归，轻薄化）**  
   `ContractReviewCleanupCard` 改为只发 `{ dryRun: false, confirmed: true }`；服务端对本机直连用户（`x-litigation-direct-user: 1`）在点击时按当前清单生成冻结摘要后直接执行，不再要求前端并发拉摘要；Agent/MCP 非直连仍保持逐案 `confirmations` + 审批校验。该动作只删平台登记、不动任何硬盘文件且可恢复。
3. **案名含双引号/单引号时客户版 Word 回读失败（新回归）**  
   `caseLogExporter.verifyDocxBuffer` 补齐 `&quot;` / `&apos;` 转义；新增含 `"`、`'` 案名的客户版导出回归测试。
4. **微信法院短信演示链路断头并可能拦截普通聊天**  
   - `service.ts` 新建 `analyzing` 批次显式 `promptDelivered: false`；`reconcileStaleCourtIntakes` 对重启恢复批次也显式保持 `promptDelivered: false`，识别期间与重启后不会拦截普通微信消息。
   - `WechatChannelStatus` 增量返回脱敏的 `pendingCourtIntakes`（批次、识别状态、匹配/候选案件、开庭/保全/上诉摘要，不含本机绝对路径）。
   - 新增 `POST /api/wechat/court-intakes/:batchId/archive`（需本机直连标识）：律师在工作台点击「确认归档到匹配案件/候选案件」后，直接归档并冻结识别结果补建开庭、保全到期与上诉提醒。
   - `WechatAssistantCard` 新增「后台识别的法院文书（待工作台确认）」区块；扫描件待识别/识别中的提示不再误显示为「找不到原会话，已停止回发」。
5. **两处远程/内部日志顺手修复**  
   - 命令卡「核实」直接按操作号调用 `getTaskByOperation`，不再先走团队协作操作查询而在远程模式 403。
   - collab-server 编辑/恢复日志的 `basePayload` 补齐 `clientVisible: current.client_visible !== false`，避免内部日志编辑一次后泄露进客户版。

### B. 试用中优先项与小修

- **保全逗号切分**：后段仅在新保全动作开头时拆逗号，并排除「期限/期间/到期/止」误拆；支持「并/同时/另/继续」前缀，修复逗号后同一动作期限说明丢失财产对象及“并查封”漏提。
- **归档回包重放与并发补办**：`commitIntakeAssignments` 在判断暂存目录存在前先返回原操作号已有成功回执，成功归档后重放不再误报“暂存过期”；`retryIntakeCommitStep` 锁键改为 `operationId`，同一操作不同步骤不再并发覆盖 `record_json`。
- **法院短信转交残留草稿**：`DailyCaseLog` 2 秒自动保存回调复检 `handedOffCourtSmsRef` 与 `actionLockRef`；`GlobalIntakeModal` 手动点重试也触发受理回调。
- **UI 收尾**：重定位成功后即时从异常列表移除并计入正常；人员视图筛选「仅看开庭/保全」时计数与待分配池不再混入团队任务；初载读取团队待办期间不闪现“缺少团队任务来源”；ToLog 核实日志已保存后主按钮不可再点，重开未决弹窗回填原日期/内容/选项。
- **小后端缺口**：微信识别临时目录复制前做坚果云真实路径校验；坚果云兜底段检测同时检查 canonical 路径；客户版补图失败不再删除既有已登记时间轴文档行。

## 新增 / 变更接口与存储

- 新增：`POST /api/wechat/court-intakes/:batchId/archive`（本机直连确认归档微信法院文书批次）。
- 扩展：`GET /api/wechat/status` 增量返回 `pendingCourtIntakes` 脱敏摘要；`POST /api/cases/contract-review/cleanup` 本机直连接受 `{ dryRun:false, confirmed:true }`。
- 共享类型增量：`WechatPendingCourtItem`、`WechatPendingCourtBatch`、`WechatChannelStatus.pendingCourtIntakes`；无破坏性变更。
- 文档：`docs/handover/HANDOVER_v0.173.md`、索引与版本记录。

## 验证记录

- `pnpm build`：通过（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：服务端 **852/852**、前端 **309/309**、协作服务 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**、module7 PASS。
- 新增回归：Bulk 弹窗未打开 SSR 为空（首页遮罩）、合同审查直连清理 HTTP 路由、含引号案名 Word 导出、微信待确认批次状态暴露与工作台确认归档（补建开庭提醒）、保全逗号期限/并查封、归档成功后同号重放、命令卡核实直接查任务。
- 服务已重启本地 3090，`/api/health` 正常；使用 headless Chrome 渲染 `http://127.0.0.1:3090/` 截图确认首页正常加载、无全屏遮罩。

## 未测项与后续

- Antigravity 建议的完整 6 步真实浏览器点击路径（首页、建案/目录核对、粘贴判决书入卷与提醒、排期、AI 对话失败重试、转日志与导出客户版）本轮只完成了首页渲染冒烟与自动化集成测试，未做完整人工点击。
- 真实微信小号收法院短信→后台识别→工作台确认归档的端到端链路仍待真机验证。
- 远程 PostgreSQL 协作、双机并发、撤权与断电恢复仍不在 Demo 试用验收范围。
- 可继续在试用中补齐的轻薄项：日志面板显式「不可对客」勾选、自然语言导出直接把预览计划带到日志页展开、命令栏失败重试合并等。
