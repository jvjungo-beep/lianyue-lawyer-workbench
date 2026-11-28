# v0.17 本地目录选择与律师事务工作流

2026-11-28，以 v0.16 为基线。目标是让律师从一份材料直接办理下一事项，并继续使用已有案件总控。

## 改动与入口

- 案件总览 → 一键扫描案件 → 选择文件夹：工作台内浏览本机目录，进入子目录或返回上级后选用，支持手填路径。替换原先依赖服务进程唤起 macOS 原生窗口的前端调用。扫描连接中断改为监听响应关闭。启动脚本检查过期构建，使用项目已安装的构建工具。
- 收件箱支持粘贴法院短信和逐份确认。候选庭期来自有明确完整日期及开庭语义的原文句子，展示定位与引文，律师可勾选随归档登记。相同案件及文件内容重试共用操作键。新案须选择我方地位，可填写双方名称。
- 今日页按事项直达节点，同日庭期并列核对。单案节点支持本地改期、保留变更经过、无复查日期的等待事项和原件回看；概况汇总最近办结、等待及待办，提供客户进展文案复制。
- 办案对话内引用材料后要求生成证据目录，会携带这些材料生成 Word；“导出证据目录”在案件指令栏会实际生成文件。
- 在节点页登录本机既有案件总控并选择按目录绑定。使用总控返回的唯一、现存、无身份冲突的目录匹配，保存永久案件 ID，只对尚无本地节点的案件启用。共享读取、新增、取消及办结沿用总控服务的会话和权限。共用同一份业务节点，工作台仅保存绑定关系。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 目录选择和启动 | apps/server/src/folderPicker.ts、apps/web/src/components/LocalScanModal.tsx、启动工作台.command |
| 接口及数据 | apps/server/src/index.ts、db.ts、workflowService.ts、sharedLedger.ts、commandRouter.ts、intakeEngine.ts、hearingCandidate.ts（后六项同一目录）、packages/shared/src/types.ts |
| 界面 | apps/web/src/App.tsx、api.ts、components/GlobalIntakeModal.tsx、TodayDashboard.tsx、DeadlinesPanel.tsx、CaseInfoPanel.tsx |
| 测试及记录 | apps/server/src/tests/dailyFlow.test.ts、AGENTS.md、README.md、CHANGELOG.md、docs/handover/README.md 与本文件 |

## 接口与存储

- 新增 POST /api/scan/folders，返回目录当前位置、父级和可进入的子目录；仅本机入口。
- 收件建议新增可选 hearing；归档请求可附 confirmHearing。证据目录生成可指定本案的 documentIds。
- 新增 POST /api/deadlines/:deadlineId/reschedule，以 expected 校验原记录版本。
- 新增 POST /api/cases/:caseId/bind-ledger 和 SQLite 表 ledger_bindings。共享接口固定访问本机 127.0.0.1:8788，工作台使用同一浏览器、同一主机名。总控离线或登录过期时提示错误。共享台账需要明确日期，现行共享接口也未提供日期改期操作。

## 验证、边界与后续

- 共享类型包、法律 MCP、服务端和 Web 均已构建。47 项服务端测试通过，包括 Fastify 路由注入、隔离临时卷宗短信归档、重复件、改期、办结、等待事项与共享接口模拟测试。目录用例验证中文路径、空目录与失败响应。
- 原始弹窗报错没有现场日志，本次替换其依赖路径。当前会话禁止监听本机端口，未完成真实浏览器点击、生产服务重启或真实总控账号联调。开发测试未调用真实案卷执行流程。
- 庭期抽取对明确日期的原文保守匹配。复杂跨页、多个候选日期、收件中直接识别并替换旧庭期，仍应在节点页人工核对。共享历史本地节点未自动迁移；如需合并应先核对原始记录。共享创建后刷新失败或部分归档时，保留待重试状态，按原案重试。
- 验收建议：在本机选一个中文空目录，使用模拟短信确认庭期、改期及回填；用有权限的真实总控账号验证绑定和权限提示。当前 .git 只读且 GitHub SSH 网络受限，本次交接对应本地工作区，提交、标签和推送待完成。
