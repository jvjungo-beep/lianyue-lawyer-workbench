# 新对话接手：2026-12-24 本轮会话交接（模块 4 / 5 / 6）

> **更新（2026-12-24 晚）**：main 已再次更新并完成增量对齐——当前最新 merge 为 `7c8b6e2`（并入 **v0.160** `7422a11`），验证与当前状态见 [HANDOVER_NEXT_CHAT_2026-12-24_V0160.md](HANDOVER_NEXT_CHAT_2026-12-24_V0160.md)。**以下为 v0.155 阶段历史快照**，其中「未 push / HEAD 03187c9 / behind 0」等状态已被新交接取代。

> 新对话先读本文件；再按需读：
> - 模块 4：[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md)、[A3 剩余场景走查](../acceptance/2026-12-24/M4_A3_RESIDUAL_UI_WALKTHROUGH_2026-12-24.md)
> - 模块 5：[HANDOVER_NEXT_CHAT_M5_2026-12-23.md](HANDOVER_NEXT_CHAT_M5_2026-12-23.md)、[收费条款重写](../acceptance/2026-12-24/M5_RETAINER_FEE_CLAUSE_REWRITE_2026-12-24.md)、[授权委托书重写](../acceptance/2026-12-24/M5_RETAINER_AUTH_PERMISSION_REWRITE_2026-12-24.md)、[新样例审阅反馈](../acceptance/2026-12-24/M5_NEW_SAMPLES_REVIEW_2026-12-24.md)
> - 模块 6：[A 侧接手提示](A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md)、[入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)、[迁入与接洽评估](../architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md)
>
> **状态：WIP。** 分支 `integration/b-side-on-v0.147`，当前 HEAD `03187c9`（本交接文档提交后 HEAD 再 +1）；**已合并 `origin/main` v0.155 `73ff3a0`（merge `56b42ca`）**，相对 origin/main **ahead 114 / behind 0**（本交接提交后 ahead 115 / behind 0）。工作树在本交接提交前只剩文档改动；提交后应干净。**未 push、未打 tag、未重启 3090**（按分支约定）。3090 仍是旧进程。

## 0. 本轮一句话

- **模块 4**：按用户 2026-12-24 口径，A2 真实模型补齐 / 接 dsflash provider / A4 WPS 桌面 / A5 律师业务验收 **都不做**；只补 A3 剩余 5 类 UI 走查，已完成 **29/29 PASS**（未改业务代码）。
- **模块 5**：按用户文本重写 3.4.2 民事委托代理合同收费条款（固定/半风险/全风险，新增固定二审阶段律师费字段）；重写个人/公司民事授权委托书权限 + 期限句 + 仲裁阶段追加；新样例已生成，等用户审阅。**2026-12-24 下午追加审阅反馈（`58e33c8`，只读审阅，未改模板/样例）**：风险条款条号从 2./3. 起、固定收费终止时点与第十条/授权期限冲突、仲裁样例仍用法院案号与诉讼措辞，另个人全风险由 2 页变 3 页且第 3 页只剩日期；明细见审阅反馈，等用户拍板。
- **模块 6**：把 `/Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration` 整棵迁入 `design/llm-collaboration/`（新版两表事实整理）；评估归 **模块 6 案卷梳理 · 事实整理子域**；主工作台只加**隐藏** `/?view=case-fact` + 首页文字提示，**入口接口位置未做**；按用户决定已把旧 `skills/legal-fact-chronology` **直接替换为 case-fact-reader**，旧 v1 runtime 移入 `apps/server/vendor/legal-fact-chronology-v1/` 仅作旧面板兼容。

## 1. 本轮提交链（从旧到新）

| 提交 | 内容 |
|---|---|
| `6b0dd99` | 模块 4：补齐 A3 剩余 5 类 UI 场景 Chrome 走查（29/29；脚本+验收；未改业务代码） |
| `7a3519e` | 模块 5：按用户文本重写民事委托合同收费条款 + `secondInstanceFee` + UI/测试/样例 |
| `a7aa4d2` | 模块 5：按用户文本重写民事授权委托书权限并追加仲裁阶段条款（manifest/测试/样例） |
| `fe4b9d4` | 模块 6：迁入案件事实整理新版两表模块（源 quality/skill-audit-20261224 快照，133 文件） |
| `5e482c3` | 模块 6：补齐迁入 reader runtime（`-text` 保留 CRLF 原始字节、manifest 锁定） |
| `68a68ed` | 模块 6：主工作台预留隐藏接洽界面 + 模块归属评估 + 首页 hint |
| `7c15807` | 模块 6：按用户决定以 case-fact-reader 直接替换 `skills/legal-fact-chronology`；旧 v1 移 vendor 兼容；新增 3 项替换测试 |
| `3019be3` | 模块 6：记录 D20 替换决定与 A 侧接手提示（入口接口位置未做）；文档/边界脚本适配 |
| `6c8e1e4` | 三模块汇总新对话接手文档（上一轮收尾） |
| `58e33c8` | 模块 5：2026-12-24 新样例审阅反馈（只读审阅，给出待确认问题，未改代码/模板/样例） |
| `000b5bb` | 模块 6：B 侧预配置 A 侧入口（隐藏 caseId 深链、可传 caseId 的嵌入视图、App 单一打开钩子、候选文案；仍无可见入口） |
| `f00d195` | main v0.155 拉取评估（trial merge 验证，未实际合并；已完成其评估结论） |
| `56b42ca` | **v0.155 merge**：将 main v0.155 接入 B 侧整合分支（4 处冲突解决，B 模块保留） |
| `8832fef` | v0.155：按新首页追加 `home-more-tools` 第四候选与默认隐藏的可选菜单项 |
| `42f335e` | v0.155 fix(module5)：草稿保留二审阶段律师费（`FilingDraft.secondInstanceFeeCents`）、非民事固定收费拒绝该字段 |
| `ef85ae1` | v0.155 fix(module6)：入口 URL 只规范化 pathname（保住 query/hash）；启用回调后自动隐藏 case-fact hint |
| `03187c9` | v0.155 fix(module6)：B 默认数据目录改为用户私有目录，不再回退仓库 `var/` |

## 2. 模块 4（合同审查）

**已完成**：
- A3 剩余 5 类：失败记录横幅、无修订成功态、分节报告按需加载 UI、转正二次确认、同源 attachment 下载/无 window.open —— 隔离 3243 + 真 Chrome **29/29 PASS**，console/pageerror=0。
- 脚本 `scripts/acceptance/ui-contract-a3-residual.mjs`；报告 `/private/tmp/lianyue-m4-a3-residual-2026-12-24/out/a3-residual-ui-report.json`；9 张截图/下载同目录。验收 doc 见上。

**未做（用户明确不做）**：A2 真实模型补齐、接 dsflash4.1 工作台 provider、A4 WPS 桌面清单、A5 律师业务验收。来源：用户原话「这些内容都不需要做」。
**尚待**：入口位置/命名由 A 侧；合并 main / 发布 / 重启 3090 未做。转正 `link_case` 分支、Chrome 企业下载策略未单独走查（见验收 §5）。

## 3. 模块 5（3.4.2 委托手续）

### 3.1 收费条款（`7a3519e`）

- `assets/templates-342/fee-clauses.json` 按用户原文重写（`config.json` 的 feeClauses 同步）：
  - 固定 → 「六、…固定收费模式。」+ 用户第 1 条；半风险 → 标题 + 第 2 条 + 第 4 条；全风险 → 标题 + 第 3 条 + 第 4 条；第 4 条只在风险收费注入。
  - 金额用 `{{UPFRONT_FEE_SHORT}}`（数字，如 `25000元`）；新增 `{{SECOND_INSTANCE_FEE_SHORT}}`；比例用 `{{RISK_RATE_NUM}}`（如 `12.5%`）；旧 60% / 三个工作日 / 前期费仅一审等文案已去。
- 新增 `RetainerGenerateRequest.secondInstanceFee?: string`（固定收费二审阶段律师费，仅 civil+fixed 有效；风险收费传入会拒绝）。
  - `generate_342.py` 新增 `second_instance_fee` input / `second_instance_fee_short`；缺省填 `______` 并加入 pendingItems「二审阶段律师费未填写，已在文书中留空待补」。
  - `CaseIntakeFeeFields` 新增「一审阶段律师费（元）」「二审阶段律师费（元，可留空）」；`CaseIntakeWizard` 指纹/payload 接线；`inputsSnapshot.secondInstanceFee`。
- 测试：`retainer342.test.ts` + web `retainerFeeFieldWiring.test.ts`。样例目录 `模块5_3.4.2_最新样例_2026-12-24/` 已生成（固定：个人 25000/18000、公司 50000/30000；半风险 20000+12.5%；全风险 15%）。

### 3.2 民事授权委托书（`a7aa4d2`）

- 两份 3.4.2 模板（`个人委托/2 授权委托书.docx`、`公司委托/2 民事授权委托书.docx`）替换为用户给的默认权限句 + 期限句；删掉了原「代理权限：」小标题与旧的长句。
- 加入占位符 `{{ARBITRATION_AUTH_CLAUSE}}`：`stage` 包含「仲裁」时追加：
  「如本案涉及仲裁阶段，上列受托人另有权代为提起仲裁、反仲裁；代为选定仲裁庭组成方式；代为选定仲裁庭组庭人员与选定仲裁员；代为承认、放弃、变更仲裁请求；代为撤回仲裁申请；代为处理撤销仲裁裁决；代为申请执行仲裁裁决。」
  **这段仲裁文字是我按旧模板措辞整理（用户未逐字给），需要用户核对。**
- `stage` 判定来自请求 `stage`（向导取案件「当前阶段」）；向导里的「代理审级范围」`scopeStages` 只用于金助理立案，**不参与**这个判定。若要按审级多选判断/新增勾选，需再说。
- 更新 manifest 两份模板 sha256；`generate_342.py` 替换 `ARBITRATION_AUTH_CLAUSE`；测试 `retainer342.test.ts` 现在 **8/8**。
- 样例目录同 `模块5_3.4.2_最新样例_2026-12-24/`：6 份授权书替换；新增 `仲裁阶段授权样例/` 2 份，现共 **41 份 DOCX**（旧 2026-12-23 目录未动）。

### 3.3 待用户反馈 / 未做

- 用户尚未看 2026-12-24 新样例；应等其 WPS/Word 目视与条款反馈。**B 侧已出审阅反馈**（`docs/acceptance/2026-12-24/M5_NEW_SAMPLES_REVIEW_2026-12-24.md`，LibreOffice 替代字体渲染 + 文本抽取对照 2026-12-23 旧样例）：需要用户先拍板风险条款编号（半风险从 2. 起、全风险从 3. 起）、固定收费「执行立案即全部终止」与第十条/授权期限「至第一次终本」冲突、仲裁样例的法院案号/诉讼措辞/追加文案；排班问题：个人全风险新版 2→3 页、第 3 页仅签署日期（个人半风险旧版已如此）。**本次审阅提交（`58e33c8`）未改收费/授权模板或样例**；同轮早前 `7a3519e`/`a7aa4d2` 的模板改写见 §3。
- 其余 24 份程序性模板是否按 A1 简化：待用户；多组织/多对方结构化：未做；纯风险 UI 全链路 E2E：未做完整；旧 27 份 legacy 未改（其中收费条款仍是旧文案）；入口/按钮名仍由 A 侧（`生成委托手续`）；未 push/tag/重启。
- 收费样例的「二审阶段金额」是示例值（个人 18000/公司 30000），**不是产品自动推算**。

## 4. 模块 6（案件事实整理，新版两表）——重点

### 4.1 迁入

- 源：`/Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration`（分支 `quality/skill-audit-20261224`，HEAD `a273b56`，已质量收口）。
- 目标：本仓库 `design/llm-collaboration/`（200 文件，3.9MB）：`case-fact-workbench/`（FastAPI 独立 B 应用 + fixtures + 173 tests）、`case-fact-reader/`（新两表 skill + runtime + 14 tests）、源规格/审计台账（含 `WORKBENCH_UI_SPEC.md`、`WORKBENCH_MVP_CONTRACT.md`、`MVP交付边界说明.md`、`quality-audit-20261224/`）。
- 不能误以为已接真实 A：**仍是合成工作台 MVP**：默认 `SyntheticWorkbenchProvider` + fixture 模型网关；无 `HttpWorkbenchProvider`；无真实案卷/权限/模型联调；隐藏页顶部已明示。
- 未迁入：源 .git / venv / chrome profile / sqlite / logs / validation；**未动旧 `factChronology*.ts` 业务实现**（只改 bridge 常量）。
- 迁入适配：`check_mvp_boundaries.py` / `test_architecture_boundary.py` 的源库专项检查按实际 SKIP；当前 `PASS=6 SKIP=3 FAIL=0`（2 项因源库根旧项目/基线提交缺失，1 项 `negative_replacement_contract` 因 D20 替换已决定而退役）；`external_a_skill_readonly` 改为核对新 skill 替换 + vendor 旧 v1 兼容。
- `.gitattributes`：`design/llm-collaboration/** -text`、`skills/legal-fact-chronology/** -text`（保留 runtime 的 CRLF，避免 `SOURCE_MANIFEST` SHA 失效）；`.gitignore` 对设计树 `var/` 与 reader runtime 例外处理（确保 runtime 入库）。

### 4.2 归属评估（推荐）

- **模块 6 案卷梳理 → 事实整理（新版两表）子域**；不新增第 9 模块。详见 `docs/architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md`。
- 旧事实线 `FactChronologyPanel` / `factChronology*.ts` 仍走旧 v1 流程（见 4.3）；不是新两表入口。

### 4.3 技能替换（用户 2026-12-24 决定，已执行 `7c15807`）

- `skills/legal-fact-chronology/` 现在 = **case-fact-reader 83 文件逐字节副本**（`SKILL.md` name=case-fact-reader，`scripts/tables.py`、`runtime/` v2 等）；与 `design/llm-collaboration/case-fact-reader` 完全一致（有测试比对）。
- 旧 v1.1.0 / fact-chronology-1.0 运行时（28 文件）**移到 `apps/server/vendor/legal-fact-chronology-v1/`**；`factChronologyBridge.ts` 的 `LEGAL_FACT_CHRONOLOGY_ROOT` 改指 vendor。目的：旧 `FactChronologyPanel`/旧 API 仍可用（旧 v1 流程），旧技能不再放 skills 根暴露；**旧面板未迁移到新两表**。
- 新增 `apps/server/src/tests/caseFactSkillReplacement.test.ts` 3 项（skill 替换 / vendor v1 / 副本逐字节一致）。
- 源交付台账原「不得替换 A 技能」的条目保留为历史审计，顶部已加「2026-12-24 后续决定」。

### 4.4 主工作台隐藏接洽界面（`68a68ed`；`000b5bb` 预配置；`8832fef` 补 main v0.155 候选）

- **⚠️ 入口接口位置未做**（重点提醒 A 侧）；**A 侧只需决定放哪里，B 侧已预配置好，默认仍全部不可见**：
  - `CASE_FACT_WORKBENCH_ENTRY_OPTIONS` **四候选文案**（仅数据）：原三候选 + v0.155 新候选 `home-more-tools`（首页「更多工具」菜单）；隐藏深链 `/?view=case-fact` 及 `&caseId=<id>`（`buildCaseFactWorkbenchHref` / `readCaseFactWorkbenchRequest`）。
  - `CaseFactWorkbenchView` 新增 `caseId?: string | null`，用 `buildCaseFactWorkbenchEmbedUrl` 把 ID 拼成 B 已支持的 `#case=<id>`；iframe 与新窗口共用；页面提示合成 fixture 无真实案。
  - `App.tsx` 新增 `openCaseFactWorkbench(caseId?)` 单一钩子（设置 caseId + 切 view，离开脏预览先确认），**尚无任何可见 UI 调用**；首页 hint 已改为提醒 A 侧决定位置 + B 侧预配置就绪。
  - `TodayDashboard.tsx` 新增可选 `onOpenCaseFactWorkbench?: () => void` 与「更多工具」菜单条件项（`data-testid="case-fact-more-tools-entry"`）；**App 当前未传入回调，默认菜单无此项**。A 选此项时只需传一行回调。
  - 拍板后接法/四候选示意、未做边界、实测见 `docs/architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md`。
  - 无主导航按钮、无案件详情页签、无案件列表动作；`TopBar.tsx` 只扩 viewMode 类型，没有按钮。
  - 只有隐藏验收直链 `/?view=case-fact`（`App.tsx` 的 `case-fact` view 分支渲染 `CaseFactWorkbenchView`）。
  - 首页 `TodayDashboard.tsx` 有**非可点**提示 `data-testid="case-fact-entry-hint"`，说明入口由 A 侧定。
  - `CaseFactWorkbenchView` 用 iframe 嵌独立 B 应用，默认 `http://127.0.0.1:18090/`；页面可改服务地址（localStorage `litigation.caseFactWorkbenchUrl`）、可新窗口打开；页面文本提示未接真实工作台数据。
  - `apps/web/src/caseFactWorkbench.ts`：常量/URL 归一化/`isCaseFactWorkbenchView`；`apps/web/src/caseFactWorkbenchEntry.test.ts`（2 项）。
- **A 侧接手先看** `docs/handover/A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md`，首段即「入口接口位置未做」。README 顶部也有。
- A 侧还需决定：入口位置（主导航 / 案件页签 / 案件列表动作 / **v0.155 首页「更多工具」**）、部署形态（独立端口 18090 vs 同源，D19）、真实 A 数据适配 `HttpWorkbenchProvider`（D18，未实现）、权限（D08）、真实模型网关（D15）、旧 FactChronologyPanel 的去留/改接、同案 A/B 互斥（D20 余项）。

### 4.5 最新 main（v0.155）接入结果（2026-12-24，已合并）

- **已实际合并**：用户 2026-12-24 批准后执行 `git merge --no-ff origin/main`，merge commit **`56b42ca`**（第一父 `f00d195`，第二父 `73ff3a0` / tag v0.155）；origin/main 现为 HEAD 祖先；当前无 behind。未 push、未打 tag、未重启 3090。
- **解决 4 文件冲突**：`CHANGELOG.md`、`docs/handover/README.md`（两边新增都保留）；`packages/shared/src/types.ts`（B 类型块后补结束大括号再接 main TeamLog 类型）；`apps/web/src/components/TodayDashboard.tsx`（导入与状态并集：main 新 icons/hooks + B 合同拖入状态）。`App.tsx/api.ts/TopBar.tsx/dshBridge.ts/wechatAgentRuntime.test.ts` auto-merge。
- **main 内容**：v0.148–v0.155 新增模块 7 加固、模块 3 团队协作、线程一致性、万能输入与待办操作、微信 PDF 原件、迷你月历、首页均衡布局；main 不含 B 模块 4/5/6 实现，未覆盖 B。TopBar 现为「文书起草」。
- **依据新首页追加 B 预配置（`8832fef`）**：`CASE_FACT_WORKBENCH_ENTRY_OPTIONS` 增第四候选 `home-more-tools`；`TodayDashboard` 新增可选 `onOpenCaseFactWorkbench?` 与「更多工具」条件菜单项，**App 未传、默认不显示**；`openCaseFactWorkbench` 钩子仍空置。A 侧决定入口仍只有此前的三候选 + 此新候选，B 不代选。
- **合并后初测（独立复审修复前）**：`pnpm build` exit 0；`pnpm test:all` exit 0（Server **751/751**、Web **266/266**、MCP **4/4**、Python retainer **141/141**、执行计算 **1/1**、module7 **PASS**）；B 侧 `case-fact-workbench` **174 tests OK**。修复后的最终数字见 §4.7。
- **合并后真 Chrome（隔离 3248 + 18090，实际合并构建）**：首页 v0.155 新布局与两条隐藏 hint 正常；打开「更多工具」菜单有同步总控/同步管理/微信 Bot/刷新，但 **`case-fact-more-tools-entry` count=0**；`/?view=case-fact&caseId=WB-K17` iframe=`http://127.0.0.1:18090/#case=WB-K17`，fixture 详情成功；pageerror=0；首页无 4xx，详情仅预期 tables 404。
- **B 侧 UI 回归（合并后构建）**：模块 4 A3 剩余场景真实 Chrome **29/29 PASS**（console/pageerror=0；`/private/tmp/b-merge-v0155-ui-m4-2026-12-24/out/a3-residual-ui-report.json`）；模块 5 委托手续向导 E2E **4/4 PASS**（consoleErrors=[]；`/private/tmp/b-merge-v0155-ui-m5-2026-12-24/out/wizard-report.json`）。注：模块 5 首次因 PATH 未带 bundled Python 缺 lxml 失败，补正后通过；不是功能回归。
- 日志/证据：`/private/tmp/b-merge-v0155-2026-12-24-logs/{build.log,testall.log,b-workbench-tests.log,m4-a3-residual-ui.log,m5-ui-e2e.log}`、`/private/tmp/b-merge-v0155-ui-2026-12-24b/`、`/private/tmp/b-merge-v0155-ui-m5-2026-12-24/out/wizard-report.json`、`/private/tmp/b-merge-v0155-ui-m4-2026-12-24/out/a3-residual-ui-report.json`。
- **未做/注意**：main 的完整浏览器回归脚本（dashboard/chat/universal input/wechat）未全部重跑；未 WPS/Word；未 push/tag/3090；本地 tag v0.139–v0.147 与远端同名不一致未处理，push/tag 前需单独对账（不可 force）。评估：`docs/architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md`。

### 4.6 独立子智能体复审与 bug 修复（2026-12-24 晚）

- 3 个只读独立子智能体：`merge-reviewer`（合并整合）、`b-feature-reviewer`（B 模块/入口）、`requirements-auditor`（验收口径/文档）。合并本身无 Critical/Important 回归；共确认 2 Important + 若干 Minor，已修复并复测。详见 [INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md](../acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)。
- **Important 已修**：① 模块 5 向导保存/恢复草稿丢失 `secondInstanceFee` → `FilingDraft.secondInstanceFeeCents` 贯通 shared 构造/服务端 parse/向导 currentDraft/applyDraft，并补草稿往返测试（`42f335e`）；② B 默认库在仓库 `var/` → 默认改到 `~/.litigation-harness/case-fact-workbench/`，新增仓库外路径断言（`03187c9`）。
- **Minor 已修**：① 非民事固定收费带 `secondInstanceFee` 曾静默接受 → 服务端 `caseType='civil'` 校验 + 刑事/常法拒绝测试（`42f335e`）；② 服务地址归一化把 `/` 加到 query/hash 末尾 → 只改 pathname + query/hash 回归用例（`ef85ae1`）；③ 启用「更多工具」后 hint 仍显示 → `!onOpenCaseFactWorkbench` 门控 + 断言（`ef85ae1`）；④ `workbench_case_id` 与 A `caseId` 命名空间歧义、旧 README 许可/vendor 路径、评估文档位置/时间线、A 启用时需同步更新默认未传断言等文档问题已更新。
- **修复后最终验证**：`pnpm build` exit 0；`pnpm test:all` exit 0（Server **752/752**、Web **267/267**、MCP **4/4**、Python 141/141、执行计算 **1/1**、module7 PASS）；B 侧 **175 tests OK**；模块 5 向导 E2E **4/4**（`/private/tmp/b-review-fixes-ui-m5-2026-12-24/out/wizard-report.json`）；模块 4 A3 真实 Chrome **29/29**（`/private/tmp/b-review-fixes-ui-m4-2026-12-24/out/a3-residual-ui-report.json`）；日志 `/private/tmp/b-review-fixes-2026-12-24-logs/`。
- **残余**：未做真实 A/B 数据联调、未 WPS/Word、未重跑 main 全部浏览器脚本；`workbench_case_id` 若含 `/` 的 FastAPI 路由边界仅记为未来契约假设（当前 ID 无 `/`）；未 push/tag/重启 3090；tag 对账未做。

### 4.5.1 迁入 / 预配置验证（本轮）

- `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **659/659**、Web **130/130**、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS（日志 `/private/tmp/m6-skillreplace-2026-12-24-logs/testall.log`）。
- 迁入 `case-fact-workbench`：**173 tests OK**；`case-fact-reader` 根 tests：**14 tests OK**（用源 Python 3.9.6 venv：`/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python`；`PYTHONDONTWRITEBYTECODE=1`）。
- `check_mvp_boundaries.py`：**PASS=6 SKIP=3 FAIL=0**（不伪造）。
- 真 Chrome 隐藏页实测：隔离 3245 主服务 + 18090 迁入 B 应用；打开 `/?view=case-fact` iframe 成功载入「案件事实整理 · 人物关系表与案情大事记」；首页 `case-fact-entry-hint` 存在、无「案件事实整理」按钮；console/pageerror=0。截图 `/private/tmp/m6-casefact-ui-2026-12-24/`（已停隔离进程）。
- 未做：真实 A/B 联调、真实模型、最新 B 前端完整点击回归等（源交付也明示）。
- **2026-12-24 入口预配置追加验证（`000b5bb`）**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **659/659**、Web **131/131**、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS；B 侧 **174 tests OK**（新增 `#case=` 深链契约 1 项）；真 Chrome 隔离 3246+18090：`/?view=case-fact` 搜索页正常、主页无「案件事实整理」按钮、`&caseId=WB-K17` iframe src=`...#case=WB-K17` 且 fixture 详情成功；不存在的「真实案件-X」显示「案件不存在」（预期，未接真实 A 数据）；截图 `/private/tmp/m6-entry-preconfig-ui-2026-12-24/`，日志 `/private/tmp/m6-entry-preconfig-2026-12-24-logs/`；隔离进程已停。

## 5. 新对话先做什么

1. 先 `git status -sb` / `git log -5`；本文件写前工作树应干净（本交接提交后）；**main v0.155 已合并（merge `56b42ca`，origin/main 为 HEAD 祖先；本交接提交后 ahead 115 / behind 0）**，不要再重复合并旧 origin/main。
2. 等用户：模块 5 新样例（2026-12-24）的 WPS/Word 目视与条款反馈（B 侧审阅反馈已给，重点等对风险编号、固定收费终期、仲裁措辞/样式的拍板）；模块 6 由 A 侧决定入口放哪里（B 侧已预配置，不要代选）。
3. 不要擅自 push/tag/重启 3090；不要删除 `/private/tmp/*` 证据与旧样例目录；在 A 侧拍板前不要改主导航/案件页签/案件列表去加可见入口。
4. 如继续模块 6：先读 `docs/architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md` 与 A 侧接手提示；未获 A 侧决定前不要实现真实 provider / 同源 / 改造旧 FactChronologyPanel。
5. main v0.155 已合并，后续如 origin/main 再有更新：先 `git fetch origin main`、评估差异/冲突后按需 `git merge --no-ff origin/main`（不 rebase 历史），复跑 `pnpm build`、`pnpm test:all`、B 侧 174 项与定向 Chrome；不触碰 3090。
6. 如按用户拍板改模块 5 模板/样例：先改 fee-clauses/generate_342/相关测试，重算 manifest sha256、同步测试与样例；旧 27 份 legacy 仍保留未改；分页问题需 WPS/Word 复核。
7. 如 A 侧决定入口：三个原候选按 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)；若选 v0.155「更多工具」，只需给 `TodayDashboard` 传 `onOpenCaseFactWorkbench={() => openCaseFactWorkbench()}`，条件菜单项已预置。默认保持不传、不显示。

## 6. 常用环境

- 仓库：`/Users/zhou/Downloads/ds workstation/lianyue workstation/lianyue-lawyer-workbench-git`（cwd 的上一级工作区含 `模块5_3.4.2_最新样例_2026-12-24/`）。
- Node/pnpm：`export PATH=/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH`（node v24.22.3 / pnpm 11.28.5；bundled python3 3.12.14 有 python-docx）。
- Python 事实 workbench 测试需源 venv（3.9.6，fastapi 等）；不要用 bundled python 跑它（无 fastapi）。
- 证据目录：模块 4 `/private/tmp/lianyue-m4-a3-residual-2026-12-24/`；模块 5 `/private/tmp/m5-fee-2026-12-24-logs/`、`/private/tmp/m5-auth-2026-12-24-logs/`、`/private/tmp/m5-342-ui-e2e-2026-12-24*`（本次审阅临时抽取脚本 `/private/tmp/m5-review-extract.py`）；模块 6 `/private/tmp/m6-casefact-2026-12-24-logs/`、`/private/tmp/m6-skillreplace-2026-12-24-logs/`、`/private/tmp/m6-casefact-ui-2026-12-24/`、`/private/tmp/m6-entry-preconfig-2026-12-24-logs/`、`/private/tmp/m6-entry-preconfig-ui-2026-12-24/`；main v0.155 评估 `/private/tmp/main-eval-2026-12-24/`（trial 证据）；合并后初测日志 `/private/tmp/b-merge-v0155-2026-12-24-logs/`、Chrome `/private/tmp/b-merge-v0155-ui-2026-12-24b/`、模块5/4初测报告 `/private/tmp/b-merge-v0155-ui-m5-2026-12-24/out/wizard-report.json`、`/private/tmp/b-merge-v0155-ui-m4-2026-12-24/out/a3-residual-ui-report.json`；**独立复审修复后最终日志/报告** `/private/tmp/b-review-fixes-2026-12-24-logs/`、`/private/tmp/b-review-fixes-ui-m5-2026-12-24/out/wizard-report.json`、`/private/tmp/b-review-fixes-ui-m4-2026-12-24/out/a3-residual-ui-report.json`。
- 样例：`/Users/zhou/Downloads/ds workstation/lianyue workstation/模块5_3.4.2_最新样例_2026-12-24/`（41 DOCX，包括 2 份仲裁阶段授权样例）。

## 7. 关键文件目录

- 模块 4：`apps/web/src/components/ContractReviewView.tsx`、`scripts/acceptance/ui-contract-a3-residual.mjs`、`docs/acceptance/2026-12-24/M4_A3_RESIDUAL_UI_WALKTHROUGH_2026-12-24.md`
- 模块 5：`apps/server/vendor/litigation-retainer-generator/{generate_342.py,assets/templates-342/{fee-clauses.json,config.json,manifest.json,个人委托/2 授权委托书.docx,公司委托/2 民事授权委托书.docx}}`、`apps/server/src/retainer342Service.ts`、`apps/web/src/components/{CaseIntakeWizard.tsx,CaseIntakeFeeFields.tsx}`、`packages/shared/src/types.ts`、`apps/server/src/tests/retainer342.test.ts`；审阅反馈 `docs/acceptance/2026-12-24/M5_NEW_SAMPLES_REVIEW_2026-12-24.md`
- 模块 6：`design/llm-collaboration/`（app/skill/docs/audit）、`skills/legal-fact-chronology/`（新版）、`apps/server/vendor/legal-fact-chronology-v1/`（旧兼容）、`apps/web/src/caseFactWorkbench.ts`、`apps/web/src/components/CaseFactWorkbenchView.tsx`、`apps/web/src/caseFactWorkbenchEntry.test.ts`、`apps/web/src/components/TodayDashboard.tsx`（`case-fact-entry-hint`）、`docs/handover/A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md`、`docs/architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md`、`docs/architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md`、`docs/architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md`、`docs/acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md`
