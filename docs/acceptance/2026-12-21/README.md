# B 侧 WIP × 远端 v0.147 整合验收记录（2026-12-21）

> 性质：**整合分支上的自动门禁 + 隔离合成 UI 走查**，不是真实验收，不构成发布验收。
> **后续（2026-12-22 重要）**：模块 4 已改为 LLM 主审 + Skill 校验写回；本目录的 6 份公开样本 72/72、旧 UI 55/55/9-9、S1 合成写回等均是**旧规则/写回路径的历史证据**，不适用于或不得声称为 LLM 主审验收。见 [职责边界与实现](../../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md) 与 [新接手交接](../../handover/HANDOVER_NEXT_CHAT_M4_2026-12-22.md)。
> 后续（2026-12-21 晚补）：真实公开合同样本 6 份实跑与首页合同审查快捷入口见 [MODULE4_REAL_SAMPLES_REPORT.md](./MODULE4_REAL_SAMPLES_REPORT.md)；当前全量测试 Web 124/124。
> 最新（2026-12-21 17:xx）：16:29 三项阻断缺口返工及同一 6 份隔离重跑（72/72、6/6 底稿含两项独立审查与法定后果、6/6 成功追加均在签名/附件说明前）见 [MODULE4_THREE_GAPS_REPORT_2026-12-21.md](./MODULE4_THREE_GAPS_REPORT_2026-12-21.md)；仍未做 Word/WPS 与真实已签合同验收。
> 合成参数测试（2026-12-21 23:xx）：S1 使用测试当事人/标的/价款/日期与测试修订计划，原 6 项 skipped 全部落地（3 replace + 3 append），`skipped=6→0`、清洁版无待填空格；仅本地技能写回测试，不改生产 UI/规则，不是真实交易或正式验收。见 [S1_TEST_FILL_REPORT_2026-12-21.md](./S1_TEST_FILL_REPORT_2026-12-21.md)。
> 基线：`integration/b-side-on-v0.147` @ `f3a8e06`（合并提交；第一父 `b566914` = 远端 `origin/main`，第二父 `113290b` = 原 B 侧 WIP）。未合并 `main`、未推送、未打 tag。

## 1. 冲突解决口径（15 个冲突文件）

- 9 份 `docs/handover/HANDOVER_v0.139.md`–`v0.147.md` 为 add/add：保留**远端官方**版本在原名位置；B 侧旧交接原样移到 [`docs/handover/b-side-wip/`](../handover/b-side-wip/README.md)，并修正相对链接。
- `docs/handover/README.md`：保留远端官方索引，在顶部加入 B 侧 WIP 整合入口和存档入口。
- `README.md` / `CHANGELOG.md`：保留远端 v0.139–v0.147 正式发布记录，不将 B 侧改动冒充已发布版本；在顶部加入「未发布（WIP）」说明；README 的「已知边界」补回 DEC-05 内部使用边界。
- `apps/web/src/App.tsx`：以远端 V5 工作区壳为基础，保留本地新增的 `contract` 独立视图/`ContractReviewView`、`fact-chronology` 页签/`FactChronologyPanel`、`handleJumpCitation` 等；并给 `readPanelPrefs` 补 `fact-chronology` 的默认/回退布局。
- `apps/web/src/caseWorkspace.ts` / `.test.ts`：远端四页签 + 本地事实梳理 = **五页签**（`assistant, fact-chronology, todos, logs, info`）；`fact-chronology` 默认布局 `{ showTree: true, showPreview: false }`；旧 `todos-logs` 映射保持到 `todos`。
- 自动合并后抽查：`dshBridge.ts`（微信技能白名单 + 多线程 `threadId` 共存）、`packages/shared/src/types.ts`（事实类型 + `ChatThreadRecord/threadId` 共存）、`api.ts`（`factChronologyApi` + `draftingApi` 共存）、`TopBar.tsx`（合同审查入口 + V5 导航/律师函起草共存，见 UI 走查截图确认可点）、`AGENTS.md`（两边相同改动）。

## 2. 自动门禁（官方 Node 24.22.3 + pnpm 11.28.5 + DSH Python）

| 命令 | 结果 |
| :--- | :--- |
| `pnpm build` | **exit 0**（shared / legal-mcp / server / web） |
| `pnpm test:all` | **exit 0**：服务端 **633/633**、Web **123/123**、Legal MCP **4/4**、Python 委托生成器 **141** + 执行计算 Node **1/1**、module7 **RESULT: PASS** |

- 合并前两套基线分别是 613/117/4/141+1/module7（B 侧 WIP）与 600/118/4/140+1（远端）；合并后为 **633/123/4/141+1/module7**，不是简单相加，后续以本次实测为准。
- 日志在主机临时目录 `/tmp/integration-test-all.log`（未入库；不含密钥/真实案卷）。

## 3. 隔离合成 UI 走查（合并后重跑）

基础设施沿用此前在 `/private/tmp/` 的**隔离** `CASE_STORAGE_ROOT`（不是默认库/真实案卷）；端口 3208/3209；Chrome headless。

### 3.1 合同审查流程（V5 顶栏 + 独立合同审查视图）

- 脚本：`scripts/acceptance/ui-contract-flow.mjs`；报告：[contract-ui-report.json](contract-ui-report.json)。
- 结果：**9/9 项通过，console/pageerror = 0**：顶栏进入合同审查并加载历史；失败历史明确失败；浏览器真实下载修订版/清洁版/底稿；转正弹窗；关联已有案件二次确认成功；刷新保持；重新上传合成复杂合同调用本地技能成功；新建常法容器成功且分类 `retainer`；服务端复核两条转正均关联。
- 说明：第一次在**复用旧隔离库**上执行时，页内仅剩“已转正”历史（脚本原先默认第一条可转正成功记录），流程在 `转正（二次确认）` 处超时；这不是合并回归。向隔离库重新播种一条未转正成功记录后重跑，9/9 通过。脚本可选改进见后续待办（先选未转正成功记录/前置条件写明）。

### 3.2 事实梳理流程（V5 五页签之一）

- 脚本：`scripts/acceptance/ui-facts-flow.mjs`（通用模式 + `JUMP_CITATION=1`）；报告：[facts-ui-report.json](facts-ui-report.json)。
- 结果：**4/4 项通过，console/pageerror = 0**：进入案件显示「事实梳理」页签；面板正常加载；点击「打开原件核对 · P1」后右侧 PreviewPane 打开并定位 `真实页码 1 / …`；刷新后仍在同一页签。V5 默认左右栏设置下引用跳转仍会展开右侧预览。

## 4. 未做 / 边界

- **未做真实验收**：MAT-02 真实/脱敏复杂合同在 Word/WPS 逐项接受/拒绝、MAT-03 真实 37 页新门禁重跑、MAT-04 律师真实 `review→finalize→export`、真实微信会话、Windows 真机。
- 未覆盖 V5 全部页签的视觉/交互回归（本次重点为合同审查与事实梳理两条 B 侧入口）；`EXPECT_SNAPSHOT_37=1` 真实快照断言未跑。
- 未跑：远端 PR #9 的律师函起草（模块 7）UI 流程（不在本次 B 侧脚本内）。
- 未触碰：默认库/真实案卷/API Key/坚果云/3090；未 `git push`、未合并 `main`、未移动/删除 tag。截图与下载文件只在系统临时目录，不入库；报告已移除 `outDir` 绝对路径。
