# v0.119 对话统一接入 dsh 与技能驱动复审

审查和验收日期为 2026-12-04，基线为 `cc67cd7`。生产检查为只读和服务重启。真实 Qwen 请求只使用隔离储存根上的虚构案件、文书、账户标识和庭期。

## 审查范围与改动

| 路径 | 查到的问题和本版处理 |
| --- | --- |
| 案件对话、庭前准备 | 正式 3090 原配置走直连；庭前准备原先为限制工具而使用直连。案件对话改为 dsh 标准 SDK，沿用案件级持久会话及法律 MCP。庭前准备改到独立的 dsh 轻量配置，只公布四个只读案卷工具，关闭通用文件和命令工具。标准与轻量会话分开存储，避免压缩格式冲突。 |
| 收件指导、微信 | 收件对话、微信显式团队待办的语义分类统一用隔离的 dsh 轻量运行时和内置 Skill；按本轮暂存材料、案件目录和最近对话组织输入，模型输出先校验。收件只改暂存建议，回写时按本轮目标案件核验真实目录。微信自由对话继续用原有发送人级 dsh 会话。 |
| 案内指令、待办 | 删除主界面日志、证据目录、改期等分流关键词串。由 `case-command` Skill 按原意选择流程。节点和意图可一次返回，校验日期、时间及原话依据。改期必须唯一定位原节点并确认。模型不可用时可手动登记，未识别的意图不会凭关键词触发写入。 |
| 委托 Word、证据清单、工作日志 | 委托规则落到 `retainer-documents` Skill，使用实际法律 MCP 的返回值交付指定 Word；确定性排版、落盘、下载仍用既有生成器。明确证据目录快捷指令可直接执行；自然语言要求先由技能判别。 |
| 运行状态、资料、同步、预览及外部办理 | 清空工作台案内聊天后轮换 dsh 会话，后续对话不会继续读取原会话；旧 dsh 日志按运行时规则留存。复核了资料、同步、Word 原件预览、OCR 队列以及金助理的流程边界；这些受控业务操作沿用原程序验证与用户确认。 |

## 修改文件与接口

- 运行时和会话由 `apps/server/src/dshBridge.ts`、`config.ts`、`db.ts`、`index.ts` 管理，`packages/legal-mcp/src/index.ts` 支持只读模式，Web 配置界面不再保存旧引擎选择。SQLite 新增 `chat_session_revisions`，仅记录工作台对话轮换编号。
- 四份技能在 `skills/case-command/SKILL.md`、`skills/intake-guidance/SKILL.md`、`skills/retainer-documents/SKILL.md`、`skills/wechat-team-todo/SKILL.md`。内置流程技能与启用后的对话技能由 `skillLoader.ts` 读取。
- 分流和待办改动涉及 `commandRouter.ts`、`workflowService.ts`、`packages/shared/src/types.ts` 及 Web 的 `App.tsx`、`CaseCommandBar.tsx`、`DeadlinesPanel.tsx`。既有 `POST /api/cases/:caseId/route-command` 可返回显式 `action` 和待办候选；`/deadlines/parse` 可返回新建、改期、取消、查看和澄清类型。
- 收件及微信改动涉及 `intakeEngine.ts`、`wechatChannel/commandAdapter.ts`、`wechatChannel/teamTodoIntent.ts`、`GlobalIntakeModal.tsx`。既有接口和暂存目录继续使用。轻量结构化请求共享独立进程，新请求各起短会话，最多复用 24 轮后回收内核，会话不持久化。
- 回归覆盖 `chatCancellationRoute.test.ts`、`commandRouter.test.ts`、`criminalReviewCommandRouter.test.ts`、`intakeGuidance.test.ts` 和 `teamTodoIntent.test.ts`。

## 实测与剩余事项

- 用真实 `qwen3.8-flash` 与本机 dsh 验证了否定导出、庭前准备、指定 Word、改期、一次提取两条待办和取消。Chrome 复测了两条待办候选由一次分流返回、明确确认后才写入、原节点唯一改期以及手工登记。
- 实际 stdio MCP 验证只读配置只公布四项工具。已实测普通案件 dsh 工具调用、庭前准备只读 MCP、收件暂存意见修改、微信主 dsh 和团队待办结构化识别。单独生成了仿真个人授权委托书，下载并回读正文核对角色字段。
- 四包构建通过。全量回归共 673 项通过（服务端 468、Web 81、法律 MCP 3、Python 120、执行计算 1）。正式 3090 已重启，`/api/health` 确认为 `dsh / qwen3.8-flash`，首页和静态资源可用。正式库只读核对 494 个案件，SQLite `quick_check` 正常。
- 本机（jujun 的 MacBook）部署补记（2026-12-04）：拉取远端 v0.116～v0.119 时发现本机 3090 进程已不在（疑似隔夜机器重启），随即将刚拉取的 v0.119 从 annotated tag（提交 `d5314c7`）创建 worktree `/Users/jujun/Projects/harness-release-v0.119`，安装构建后启动；存储根配置无漂移，609 案件与 12-23 开庭待办完好，首页资源与 v0.119 构建哈希一致（`index-HgBtrOCL.js`）。`harness-release-v0.115` 保留作回退。
- OCR、批处理分类、案号匹配、Word 版式生成和业务同步继续用原有专用流程。真实微信收发、真实 OCR 和金助理线上提交未操作。后续可用更长的仿真会话测量首次启动、会话压缩、超时和恢复表现。
