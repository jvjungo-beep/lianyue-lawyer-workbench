# 交接文档总索引（Handover Index）

> **强制协作规则**：本项目采用增量交接制度。任何 Agent 或开发者每完成一轮有效迭代，都必须在本目录新增对应版本的 `HANDOVER_vX.Y.md`，并在下表登记，确保后续接手者无需翻看历史聊天记录即可完整理解设计思路、踩坑约束与当前状态。
>
> **2026-12-25 main v0.162 已增量接入（WIP，未验收；最新先读）**：在 v0.160 对齐（`7c8b6e2`）基础上追加 merge **`1055c13`**（第一父 `7bc2868`，第二父 `a87f653` / v0.162），并入 main v0.161–v0.162；冲突仅 `CHANGELOG.md` 与 `docs/handover/README.md`（双方新增并存）。`pnpm build` exit 0；`pnpm test:all` exit 0（Server **801/801**、Web **282/282**、Collab **29/29**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B `case-fact-workbench` **175 tests OK**、边界 PASS=6 SKIP=3 FAIL=0、reader 14 tests OK；模块 4 A3 Chrome **29/29**、模块 5 向导 **4/4**、隐藏入口/深链冒烟 pageerror=0，五类文件夹标记在隔离回归生效。已普通推送 `origin/integration/b-side-on-v0.147` 更新 PR #11，未推 main、未打 tag、未重启 3090。详见 [main v0.162 对齐交接](HANDOVER_NEXT_CHAT_2026-12-25_V0162.md)。
>
> **2026-12-24 晚 main v0.160 已增量接入（WIP，未验收；历史）**：在 v0.155 合并（`56b42ca`）基础上追加 merge **`7c8b6e2`**（第一父 `ce74d9e`，第二父 `7422a11` / v0.160），并入 main v0.156–v0.160；冲突仅 `CHANGELOG.md` 与 `docs/handover/README.md`（双方新增并存）。`pnpm build` exit 0；`pnpm test:all` exit 0（Server **795/795**、Web **282/282**、Collab **28/28**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B `case-fact-workbench` **175 tests OK**、边界 PASS=6 SKIP=3 FAIL=0、reader 14 tests OK；模块 4 A3 Chrome **29/29**、模块 5 向导 **4/4**、隐藏入口/深链冒烟 pageerror=0。已普通推送 `origin/integration/b-side-on-v0.147`，未推 main、未打 tag、未重启 3090。详见 [main v0.160 对齐交接](HANDOVER_NEXT_CHAT_2026-12-24_V0160.md)。
>
> **2026-12-24 最新 main v0.155 已接入（WIP，未验收）**：已在当前分支执行 `git merge --no-ff origin/main`（merge **`56b42ca`**，并入 `73ff3a0` / v0.155），4 个冲突（CHANGELOG、handover README、shared types、TodayDashboard）已按「双方新增并存 + TodayDashboard 导入/状态合并」解决。随后按 v0.155 新首页预配置第四入口候选 `home-more-tools`（首页「更多工具」可选菜单项，默认不传不显示；`8832fef`）。合并后经 **3 个独立只读子智能体复审**并修复 2 Important + 若干 Minor（`42f335e` 草稿二审律师费/非民事校验、`ef85ae1` URL归一化/提示门控、`03187c9` B默认库移出仓库），详见 [独立复审记录](../acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)。**修复后最终复跑**：`pnpm build` exit 0；`pnpm test:all` exit 0（Server **752/752**、Web **267/267**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B 侧 **175 tests OK**；模块 4 A3 **29/29**、模块 5 向导 **4/4** 通过。**未 push、未打 tag、未重启 3090**；未接真实 A 数据、入口仍未由 A 侧拍板。详见 [main v0.155 评估](../architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md)、[入口预配置](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md) 与 [最新交接](HANDOVER_NEXT_CHAT_2026-12-24.md)。
>
> **2026-12-24 下午追加（WIP，未验收，最新先读）**：① [模块 5 新样例审阅反馈](../acceptance/2026-12-24/M5_NEW_SAMPLES_REVIEW_2026-12-24.md)（`58e33c8`，**只读审阅、未改模板/样例**）：风险条款编号从 2./3. 起、固定收费终止时点与第十条/授权期限冲突、仲裁样例仍用法院案号/诉讼措辞、个人全风险新版由 2 页变 3 页且第 3 页仅日期；等用户拍板。② [模块 6 入口预配置](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)（`000b5bb`）：A 侧只决定入口具体位置；B 侧已预置 `&caseId=` 隐藏深链、可传 `caseId` 的 `CaseFactWorkbenchView`、`openCaseFactWorkbench(caseId?)` 单一钩子与候选文案（合并 v0.155 后为四候选，新增 `home-more-tools` 可选菜单项），**默认仍无任何可见入口，未接真实 A 数据**；合并前全量复跑 Web 131/131、B 174 OK，真 Chrome 已验 `caseId=WB-K17` 进 fixture 详情。最新交接见 [HANDOVER_NEXT_CHAT_2026-12-24.md](HANDOVER_NEXT_CHAT_2026-12-24.md)。
>
> **2026-12-24 最新新对话接手（模块 4 / 5 / 6 本轮汇总，WIP，未验收）**：[HANDOVER_NEXT_CHAT_2026-12-24.md](HANDOVER_NEXT_CHAT_2026-12-24.md) —— 本轮全部提交（6b0dd99→3019be3）、模块 4 A3 剩余 29/29、模块 5 收费/授权重写与 2026-12-24 样例、模块 6 迁入/归属评估/技能直接替换/隐藏 `/?view=case-fact`；**A 侧入口接口位置未做**；新对话先读本文件。
> **模块 6 · 按用户决定直接替换 skills/legal-fact-chronology（2026-12-24，WIP）**：`skills/legal-fact-chronology` 已从 v1.1.0/fact-chronology-1.0 **直接替换为 case-fact-reader（83 文件逐字节副本，SKILL.md name=case-fact-reader）**；旧 v1 runtime 移至 `apps/server/vendor/legal-fact-chronology-v1/`，仅供未迁移的旧 FactChronologyPanel/factChronology*.ts 兼容（`factChronologyBridge` 常量已改指 vendor）。⚠️ **给 A 侧接手：新版两表在主工作台还没有做入口接口位置**（无顶栏/案件页签/案件列表入口，只有隐藏 `/?view=case-fact` + 首页文字提示）。见 [A 侧接手提示](A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md) 与 [迁入评估](../architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md)。
> **模块 6 · 案件事实整理（新版两表）迁入与主工作台接洽预留（2026-12-24，WIP）**：源 `/Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration`（quality/skill-audit-20261224）整棵迁入 `design/llm-collaboration/`；评估建议归**模块 6 案卷梳理·事实整理子域**（不新增模块号）。后续按用户决定：**skills/legal-fact-chronology 已替换为 case-fact-reader**，旧 FactChronologyPanel 仍走 vendor v1 兼容、未迁移，见上条。新增隐藏主工作台验收直链 `/?view=case-fact` + 首页 `case-fact-entry-hint`（iframe 嵌入独立 18090 FastAPI 进程），**未改主导航/案件页签/案件列表**；B 侧合成 MVP 未接真实 A 数据。迁入后 workbench 173 tests OK、reader 14 tests OK、边界 PASS=6 SKIP=3 FAIL=0；主仓 build / test:all exit 0（服务端 659/659、Web 130/130）。见 [迁入与接洽评估](../architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md)。
> **模块 5 · 民事授权委托书权限文本重写 + 仲裁阶段追加（2026-12-24，WIP）**：个人/公司 3.4.2 授权书改为用户默认权限句 + 权限期限句；`stage` 含「仲裁」自动追加仲裁阶段权限（`ARBITRATION_AUTH_CLAUSE`）；manifest 两 sha 重算、`retainer342.test.ts` 8/8、服务端 656/656、Web 128/128、隔离 Chrome UI E2E 4/4；样例 `模块5_3.4.2_最新样例_2026-12-24/` 已补 6 份新授权书 + 仲裁阶段授权样例 2 份（41 份 DOCX）。见 [授权委托书重写记录](../acceptance/2026-12-24/M5_RETAINER_AUTH_PERMISSION_REWRITE_2026-12-24.md)。
> **模块 5 · 民事委托代理合同收费条款按用户文本重写（2026-12-24，WIP）**：`fee-clauses.json` 固定→1 / 半风险→2+4 / 全风险→3+4；新增请求字段 `secondInstanceFee` + 向导「二审阶段律师费（元，可留空）」（缺省留 `______`+pending）；`retainer342.test.ts` 7/7、Web 128/128、隔离 Chrome UI E2E 4/4；新样例 `模块5_3.4.2_最新样例_2026-12-24/`。见 [收费条款重写记录](../acceptance/2026-12-24/M5_RETAINER_FEE_CLAUSE_REWRITE_2026-12-24.md)。
> **模块 4 · A3 剩余 5 类 UI 场景补齐（2026-12-24，WIP）**：失败记录横幅、无修订成功态、分节报告按需加载 UI、转正二次确认、同源 attachment 下载/无 window.open；隔离 3243 + 真实 Chrome **29/29 PASS**（桩 LLM 无修订夹具，未调外部模型）；**本轮未改业务代码**。用户 2026-12-24 口径：A2 真实模型补齐、接 dsflash 工作台 provider、A4 WPS 桌面清单、A5 律师业务验收**暂不做**。见 [A3 剩余场景走查](../acceptance/2026-12-24/M4_A3_RESIDUAL_UI_WALKTHROUGH_2026-12-24.md)。
> **模块 5 最新接手（2026-12-23 15:xx，WIP，未验收）**：[HANDOVER_NEXT_CHAT_M5_2026-12-23.md](HANDOVER_NEXT_CHAT_M5_2026-12-23.md) —— 3.4.2 名册/当事人/案号/补充映射、A1 简化+补回申请人/被申请人信息、`CaseIntakeWizard` 第 2 步切 342、公共地址/哈希/测试/限制/下一步；新对话先读本文件。
> **模块 4 最新汇总交接（v0.10-draft 之后，2026-12-22 23:5x，WIP，未验收）**：[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md) · [VERSION_NOTES_M4_2026-12-22.md](VERSION_NOTES_M4_2026-12-22.md) —— 汇总 v0.3–v0.10 全部已落地内容、最新用户口径、A2/A3/A4（WPS 用户确认痕迹批注可见）、未做事项与接手注意；新对话先读这两份。
> **模块 5 · 3.4.2 名册/当事人/案号/补充映射 + 模块内向导接入（2026-12-23，WIP）**：12 份模板改名册占位符、单/双律师与缺失手机 pending；加案号/逐人委托方明细/信用代码；风险告知书+常年顾问保留为补充；`CaseIntakeWizard` 第2步固定 `contentVersion:'342'`，支持全风险收费与 25 份程序性文书勾选；入口/主工作台布局未动。服务端 `retainer342.test.ts` 6/6；完整 Chrome 隔离走查 4/4（6 份文书、留痕记录、console 0）；`pnpm test:all` exit0（服务端 654/654、Web 127/127）。见 [字段映射与 UI 记录](../acceptance/2026-12-23/M5_RETAINER_342_FIELDS_AND_UI_2026-12-23.md)。
> **模块 5 · 3.4.2 服务端内容小闭环已接（2026-12-23，WIP，未做 UI）**：`contentVersion:'342'` 经 `POST /api/cases/:caseId/retainer/generate` 走 3.4.2 的 13 委托类 + 25 程序性；收费条款第六条按 fixed/semi-risk/pure-risk 注入；`template_generation_records` 留痕（registryVersion `retainer-offline-342-v1`）。新测试 3/3，服务端 651/651。见 [服务端小闭环记录](../acceptance/2026-12-23/M5_RETAINER_342_SERVER_LOOP_2026-12-23.md)。
> **模块 5 · 以 retainer-offline 3.4.2 为主的内容清单与小闭环（2026-12-23，WIP，未接工作台）**：先定内容、形成小闭环，再做交互界面；入口由 A 侧统一决定。3.4.2 委托类 13 份（按主体 3 组，民事收费固定/半风险/全风险注入第六条）+ 程序性 25 份（附加文书）；隔离自检 21/21、个人/公司/刑事与 A1 生成通过；2026-12-23 已按用户指示将 3.4.2 与旧 27 份模板的律所地址统一为「广东省深圳市福田区诺德中心主楼 3 层 3a 连越律所」（含页脚页码同行处）。见 [内容清单与小闭环](../acceptance/2026-12-23/M5_RETAINER_OFFLINE_342_CONTENT_LOOP_2026-12-23.md)。
> **模块 4 v0.10 后补丁 / A3 重跑（2026-12-22 23:5x，WIP）**：A3 真 Chrome 24/24 PASS（v0.10 立场必选后，qwen 72s、role=乙方、5 findings；含补参数确认）；首跑发现 `<select required>` 原生校验吞掉中文错误提示，修复 `e0986d3`（`aria-required="true"` + 回归断言）。见 [A3 重跑记录](../acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md)。
> **模块 4 v0.10-draft（2026-12-22 22:xx，WIP，未验收）**：审查立场强制——UI 立场必选无默认（不再默认甲方）；role=通用=中立双视角，先出「审查立场确认」问题且不生成可执行修订；L1 用 dsflash4.1 按乙方/甲方各跑一次：198s/12 findings vs 399s/16 findings，red 命中方向不同。详见 [SPEC v0.10](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md)、[L1 立场对照](../acceptance/2026-12-22/M4_STANCE_AND_L1_ROLE_COMPARE_2026-12-22.md)、交接 §11。
> **模块 4 v0.9 A2/A3 结果（2026-12-22 20:xx，WIP，未验收）**：A2 真实模型 7 份批跑**未通过**（仅 2 成功，3 份 16,384 token 上限，1 坏样本，1 未完成）；A3 真实 Chrome 21/21 通过；A4 WPS 桌面因 `sessionLocked` 未做。见 [A2 批跑报告](../acceptance/2026-12-22/A2_REAL_MODEL_BATCH_2026-12-22.md)、[A3 UI 走查](../acceptance/2026-12-22/A3_UI_WALKTHROUGH_2026-12-22.md)、[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) §10。
> **模块 4 v0.9-draft（2026-12-22 17:xx，WIP，未验收）**：新增 `delete` 真删除动作 + “该改才改、改到位（最小必要干预）”——无关模板条款（如民事二手买卖的公安配合条款）应 delete，不得为有 edit 改写成保留版；真实模型复跑 6 findings → delete 1 + replace 4 + append 1，清洁版无第八条/公安字样。详见 [SPEC v0.9](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md)、[A2 真实验证记录 §6](../acceptance/2026-12-22/M4_A2_REAL_MODEL_2026-12-22.md)、[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) §9。
> **模块 4 v0.8-draft（2026-12-22 16:xx，WIP，未验收）**：full-fix「能改就改」——可写成合同条款文字的 finding 必须 `replace`/`append`，`advice_only` 须以「不写回原因：…」开头（`compile_draft` 校验）；同一样本真实模型复跑 6 findings → 6 edits（5 replace+1 append），详见 [SPEC v0.8](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md)、[A2 真实验证记录](../acceptance/2026-12-22/M4_A2_REAL_MODEL_2026-12-22.md)、[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) §8；仍未验收、未 push/未打 tag/未重启 3090。
> **模块 4 新对话接手（v0.7-draft 之后，2026-12-22 14:xx，WIP；最新 v0.8 增补见上条与 §8）**：[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) —— 汇总 v0.3–v0.7 全部已落地内容、当前用户口径（A2/A3/A4 暂缓、多 part 生成不做仅口子、入口交 A 侧、按需重读原文待定）、测试证据（647/126/71/12）与下一步；新对话先读这一份。
> **模块 4 内部报告 Markdown 导出 + 入口位置交 A 侧确定（2026-12-22，WIP，v0.7-draft）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.7-draft：`审查底稿.md` 随报告同批生成、`download?kind=report_md`、DTO reportMarkdownAvailable、UI 下载链接；入口位置由 A 侧确定，首页隐藏提示已明确告知；分段按需重读原文交互未做（待 A2/真实长样本后再定）。
> **模块 4 情况 E 另一项：逐项补参数→重审预览→确认计划→写回（2026-12-22，WIP，v0.6-draft）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.6-draft：新增 supplement-preview/supplement-confirm API、SupplementReviewModal.tsx、ContractReviewView 补参数重审按钮；确认后新登记同临时项目 succeeded 记录，原记录保留；Node 12/12、服务端 647/647。
> **模块 4 情况 E 首项：人类可读内部报告全文页面（2026-12-22，WIP，v0.5-draft）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.5-draft：新增 `GET /api/contract-reviews/:id/report-data` + `InternalReportView.tsx` 人类可读全文页面（只读、不写 DOCX），ContractReviewView 按钮/弹层；用户决定多 part 生成不做，仅 `finish_reason=length` 口子提示。build 0；test:all 服务端 646/646、Web 126/126；技能 71/71。
> **模块 4 SPEC v0.4 / 情况 C 长合同分段 + 报告分节（2026-12-22，WIP）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.4-draft：`long_contract.py` document_manifest/逐段 map→全局合议/分段校验、`report_parts.py` 分节 + internal_report_manifest + report-manifest/report-parts API/UI；协议 llm-review/1.3 未变；服务端 646/125、技能 71、Node 11 测试；模型多 part 生成仍未实现。
> **模块 4 SPEC v0.3 对照复核 + 情况 B 落地（2026-12-22，WIP）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.3-draft：复核修正；修 3 处实现缺陷（隐私文案、缺失 DOCX 422、G-01 先于 G-02）；实现尺度自适应/Gate Resolver（applicability、reviewScale、effective_scale、gate_profile、concise/deep、自动升级）。新增 review_scale.py；协议 llm-review/1.3；服务端 645/125/66/10 测试；分段加载仍未实现。
>
> **模块 4 合同审查 SPEC 草案 v0.2（2026-12-22，仅文档，评审修订稿）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.2-draft，整合目标/范围/角色/流程/FR/输出契约/双通道/G 系列门禁/DOCX/API/数据/NFR/验收/差距/风险决策/里程碑/追溯。记录用户评审：确认 D-D3 新口径；简单合同允许简写；长输出/长合同分段加载不压缩；门禁按尺度/动作/产出自动匹配（Gate Resolver，硬底线不可豁免）；范围优先级分情况；独立 JSON Schema/审计尝试耗时/草稿保留周期以后做。**v0.2 新增机制为目标设计未实现未测试，当前代码仍为 v0.1/协议1.2 静态全字段单次调用；未改代码/未重跑测试。**
>
> **模块 4 输出通道分离（2026-12-22 07:xx，同一 WIP，未验收）**：按用户指出“方法论很多是内部分析报告，不能写入合同修订稿”，协议升至 `llm-review/1.2`：交易目的/模式、八轴、四模块、履约链、推理、风险分级、约定/法定后果、候选法条、A/B-C、复核、追问、下一步、修订理由只存独立内部底稿（报告/界面标注不写入合同）；只有 `edits[].revised` 的规范条款正文进入 DOCX，fallback/bottom_line 只是内部备选。新增 `_contract_text_leaks` 拦截 revised 中报告标签/Markdown/编号/分级/方法论字段/评述式论证并反馈模型；LLM 批注最小化为定位/来源/待核验（不复制分析、法条、A-B-C），清洁版纯合同文本；报告/UI 下载标签同步。技能定向 **61/61**（`test_llm_review` 16）、Node LLM 桩测试 7/7、`pnpm build` exit0、`pnpm test:all` exit0（642/124/4/141+1/module7 PASS）。仍为桩验证，未做真实模型/Chrome/Word/WPS/真实合同验收。见 [职责边界 §九](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[HANDOVER_M4 §十六](HANDOVER_M4_2026-12-21.md)。
>
> **模块 4 方法论整合（2026-12-22 01:xx，同一 WIP，未验收）**：将《合同审查_思维体系方法与实施路径.md》内化为技能 `references/review_methodology.md` 并随 `llm-review/1.1` 协议注入系统提示；输出/报告/UI 增加八轴定性、四模块合同地图、履约链、红橙黄蓝优先级、模块/问题性质/意见类型/比对视角、主/关联证据、约定+法定后果、A-B-C 方案、三视角自检、结构化下一步。门禁新增结构必填、红/橙两档方案、红+legality 候选依据、红仅 fix_before_signing、橙无红不得 sign_as_is、红/橙不得 no_change、关联引文逐字但不作编辑目标；失败继续反馈模型重答。`pnpm build` exit0、`pnpm test:all` exit0（642/124/4/141+1/module7 PASS）、技能定向 59/59。**仍为模型桩验证，未做真实模型/Chrome/Word/WPS/真实合同/律师验收。** 见 [职责边界 §八](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[HANDOVER_M4 §十五](HANDOVER_M4_2026-12-21.md)、[新接手交接](HANDOVER_NEXT_CHAT_M4_2026-12-22.md)。
>
> **模块 4 合同审查 LLM 主审重构（2026-12-22，同一 WIP 分支，未验收）**：按用户“过于机械化，须区分 LLM 自主完成与 Skill 配合 LLM，并由 skill 引导 LLM”反馈，把主链路改为 **LLM 按技能五阶段协议读懂交易→实质审查→法律分析（约定+法定候选）→起草修订/追问→自我复核；Python 只校验逐字引文/完整句段/指纹/计划并生成真实修订与清洁版、回读**。旧规则引擎降为显式 `rules` 辅助/兼容，界面与记录标注来源；模型不可用明确 503 不退回规则；校验错误反馈模型最多 3 次；仅追加不强迫 `w:del`，无修订结论只交底稿不伪造 DOCX。`pnpm build` exit 0；`pnpm test:all` 分项服务端 642/642、Web 124/124、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能定向 56/56。**模型全部为测试桩：未调用真实模型、未重跑真实 Chrome/Word/WPS/真实合同，旧 72/72、55/55 等规则证据不适用于 LLM 路径。** 详见 [职责边界与实现](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[新接手交接](HANDOVER_NEXT_CHAT_M4_2026-12-22.md) 与 [HANDOVER_M4 §十四](HANDOVER_M4_2026-12-21.md)。
>
> **B 侧 WIP 整合（2026-12-21，`integration/b-side-on-v0.147`，合并提交 `f3a8e06`（基于远端 v0.147 `b566914`；后续文档提交见 `git log`）；未验收、未发布）**：合并 B 侧 `wip/b-side-v0.139-v0.147`（`113290b`），保留模块 4/5/6/7 WIP；B 侧旧 v0.139–v0.147 交接已存档至 [b-side-wip/README.md](b-side-wip/README.md)；整合经过/冲突口径/验证见 [HANDOVER_INTEGRATION_2026-12-21.md](HANDOVER_INTEGRATION_2026-12-21.md)、[验收证据](../acceptance/2026-12-21/README.md)、[HANDOVER_WIP_2026-12-20.md](HANDOVER_WIP_2026-12-20.md) 与 [VERSION_NOTES_WIP_2026-12-20.md](VERSION_NOTES_WIP_2026-12-20.md)。当时（2026-12-21）未合并 `main`；后续 2026-12-24 已合并 main v0.155（见顶部）；**仍未推送、未打 tag**；当时合并后 build/test:all 为 633/123/4/141+1/module7 PASS（历史快照）。
>
> **模块 4 合同审查加固（2026-12-21；同一整合分支 WIP，未验收）**：远端基线按用户指示锁定不动；本轮修合同审查的启动中断恢复、失败审查不得转正、new_retainer 异名重试拒绝、历史选择/上传清空；**清洁版修正为在修订版基础上接受全部修订并去批注的最终稿（无 w:ins/w:del、无批注，关闭修订跟踪；修订版继续保留真实修订与批注）**，技能本体与测试同步（复核加固：generic Part 的脚注/尾注/术语表接受、被跟踪删除表格行/单元格端到端、范围标记全量校验）；扩展隔离 UI 走查（11/11、独立 OOXML 解包核验与可见文本一致）。当前 `pnpm build` exit 0、`pnpm test:all` exit 0（**635/124/4/141+1/module7 PASS**），技能定向 `test_wps.py` 12/12、`test_docx_redliner.py` 22/22。**另：2026-12-21 真实公开范本 6 份实跑 6/6 成功、隔离浏览器走查 55/55、console/pageerror=0。入口位置 15:40 经用户纠正：不是 B 侧定的、暂不显示（已隐藏，仅留提示；隐藏验收直链 ?view=contract）**，见 [MODULE4_REAL_SAMPLES_REPORT.md](../acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md)。见 [HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) 与 [模块 4 验收记录](../acceptance/2026-12-21/MODULE4_CONTRACT_REVIEW.md)；真实 Word/WPS 验收仍待 MAT-02/04。
>
> **模块 4 复核反馈（2026-12-21 16:29，同一 WIP 分支，未验收）**：用户指出「未审查权利、义务条款，违约责任条款的可操作性，而且填入内容的位置也有问题」；三项未返工，阻断验收（权利义务无独立审查项、breach_vague 因占位符 skipped 且 S2/S3 无缺失规则、docx_redliner.py:448-449 doc.add_paragraph() 无锚点全落文末）。另用户 15:40 已明确入口位置暂不显示、不是 B 侧定的。详见 [HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) §九 与 [VERSION_NOTES_M4_2026-12-21.md](VERSION_NOTES_M4_2026-12-21.md)；真实样本报告/证据见 [MODULE4_REAL_SAMPLES_REPORT.md](../acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md)。
>
> **合同审查方法论检索纪要（2026-12-21 17:23）**：用户要求检索合同审查思路、原则、层次、标准。见 [CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md](../architecture/CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md)（全国律协操作指引六层、实务五标准、七步曲、民法典/司法解释/劳动合同法/内控16号指引等）。仅研究，未改代码。
>
> **模块 4 三项阻断缺口返工（2026-12-21 17:xx，同一 WIP 分支，未验收）**：16:29 的“权利义务无独立审查、违约责任可操作性未系统审查、追加条款落文末”已返工：新增 `clause_reviews.py` 两张必查清单（含**法定后果**，不把未约定等同无责任）、报告单列未审项；append 带锚点并锚到签名/附件说明前，支持同段内嵌签名拆分。`pnpm build` exit 0、`pnpm test:all` exit 0（635/124/4/141+1/module7 PASS）；技能定向 45/45；隔离库 3222 重跑同一 6 份，72/72、console/pageerror=0，6/6 底稿含两项清单、6/6 成功追加均签名前。见 [MODULE4_THREE_GAPS_REPORT_2026-12-21.md](../acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md)；仍未做 Word/WPS 桌面与真实已签合同验收，不能称完整验收。
>
> **合同条款范本与可操作性写法（2026-12-21 22:xx，仅文档）**：新增 [CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md](../architecture/CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md)，汇总市场监管总局 2024/2025 官方范本、法院白皮书、最高法合同编通则解释、银行借款公式与全国律协指引，形成义务卡、条款骨架和 8 问自测；未改代码/评分/写回。
>
> **S1 合成参数 6 项写回测试（2026-12-21 23:xx，仅测试）**：按用户确认原空白为测试数据，新增 `scripts/acceptance/m4_test_fill_s1.py`，用合成当事人/标的/12,000元/日期/费率/期限生成测试填充稿与已核对计划；原 6 项 skipped 全部落地（3替换+3追加），`skipped=6→0`，修订版 w:ins=11/w:del=4/批注=11、清洁版无修订无批注无待填空格。见 [S1_TEST_FILL_REPORT_2026-12-21.md](../acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md)。仅本地写回测试，不是生产自动填充、真实交易或正式验收。
>
> **新对话接手入口（2026-12-21 23:xx）**：先看 [HANDOVER_NEXT_CHAT_M4_2026-12-21.md](HANDOVER_NEXT_CHAT_M4_2026-12-21.md)（当前提交/已验证/未闭项/下一步/本机运行注意），再按其中顺序读 HANDOVER_M4、VERSION_NOTES、方法论和验收报告。当前 HEAD `baf28e7`，工作树干净，未推送。
>
> **v0.162 正式发布（2026-12-25；阿里云 `10443` 试点上线、`pro6000d` 91 名同事纯哈希同步与单次填 Key 联动；未切换正式事实源）**：[HANDOVER_v0.162.md](HANDOVER_v0.162.md)
>
> **v0.161 正式发布（2026-12-24；五类文件夹标记、`_案件标识.md`、反向安全改名与能力凭证协作底座，1192/1192 全测通过；未部署云端）**：[HANDOVER_v0.161.md](HANDOVER_v0.161.md)
>
> **v0.160 正式发布（2026-12-24；明确公共 CI 与私有 Codex 执行计算运行时边界，公共 Python 107 项实测通过）**：[HANDOVER_v0.160.md](HANDOVER_v0.160.md)
>
> **v0.159 正式发布（2026-12-24；Node 22 验包测试显式兼容无 sessionStorage 环境，保留全部权限与隐私断言）**：[HANDOVER_v0.159.md](HANDOVER_v0.159.md)
>
> **v0.158 正式发布（2026-12-24；兼容无 sessionStorage 的验包身份会话，以最小内存回退保持 backupId 与案件范围绑定）**：[HANDOVER_v0.158.md](HANDOVER_v0.158.md)
>
> **v0.157 正式发布（2026-12-24；修复 Ubuntu CI 的 Python 文档依赖与 Linux NFC 实际路径，保持 1185 项本地全量通过）**：[HANDOVER_v0.157.md](HANDOVER_v0.157.md)
>
> **v0.156 正式发布（2026-12-24；阿里云团队协作代码底座、中央 PostgreSQL 事务、日志版本/草稿/恢复、加密备份与真实合成数据隔离验收；未部署云端或迁移真实数据）**：[HANDOVER_v0.156.md](HANDOVER_v0.156.md)
>
> **v0.155 正式发布（2026-12-23；首页按确认 Demo 重构为固定输入区、独立月历与全宽双列日程，消除超大输入框和左侧空白）**：[HANDOVER_v0.155.md](HANDOVER_v0.155.md)
>
> **v0.154 正式发布（2026-12-23；解除首页万能输入框与迷你月历的等高拉伸，恢复紧凑输入区）**：[HANDOVER_v0.154.md](HANDOVER_v0.154.md)
>
> **v0.153 正式发布（2026-12-23；首页迷你月历连接真实提醒待办与工作日志，严格开庭/保全筛选与当天卡片联动）**：[HANDOVER_v0.153.md](HANDOVER_v0.153.md)
>
> **v0.152 正式发布（2026-12-22；微信法院 PDF 原件真实发送、DSH present 全链路消费与文字/附件回执分离）**：[HANDOVER_v0.152.md](HANDOVER_v0.152.md)
>
> **v0.151 正式发布（2026-12-21；首页万能输入兼容法院短信自动收件与普通文本待分析，右栏日程待办增加完成、延期与二次确认删除）**：[HANDOVER_v0.151.md](HANDOVER_v0.151.md)
>
> **v0.150 正式发布（2026-12-21；第一批 UI 逻辑整改：对话线程隔离、权威消息回读、流式生命周期、真实取消语义与归档消息归属）**：[HANDOVER_v0.150.md](HANDOVER_v0.150.md)
>
> **v0.149 正式发布（2026-12-21；模块 3 团队日志与多用户任务整合 V5，撤回父链、案件移除、路径身份与并发写保护修复）**：[HANDOVER_v0.149.md](HANDOVER_v0.149.md)
>
> **v0.148 正式发布（2026-12-21；模块七模板中心与风格库全量接入，DOCX 安全、稳定文种、异步生成与状态保活修复）**：[HANDOVER_v0.148.md](HANDOVER_v0.148.md)
>
> **v0.147 正式发布（2026-12-20；单案工作区 V5 重构：待办独立成签、AI 副驾驶居中、可调宽记忆三栏壳与多对话线程）**：[HANDOVER_v0.147.md](HANDOVER_v0.147.md)
>
> **v0.146 正式发布（2026-12-20；修复上诉期 6 项实测漏洞并强制确认实际收到判决书日期）**：[HANDOVER_v0.146.md](HANDOVER_v0.146.md)
>
> **v0.145 正式发布（2026-12-19；修复单案聊天新增待办静默无反馈并支持一审判决法定上诉期自动提醒）**：[HANDOVER_v0.145.md](HANDOVER_v0.145.md)
>
> **v0.144 正式发布（2026-12-19；移除首页「记录工作日志」输入框聚焦时的双层红色边框）**：[HANDOVER_v0.144.md](HANDOVER_v0.144.md)
>
> **v0.143 正式发布（2026-12-19；消除首页「记录工作日志」Hero 卡片中部留白）**：[HANDOVER_v0.143.md](HANDOVER_v0.143.md)
>
> **v0.142 正式发布（2026-12-19；工作台首页 V3 重构与独立「日程与团队任务排期」页）**：[HANDOVER_v0.142.md](HANDOVER_v0.142.md)
>
> **v0.141 正式发布（2026-12-19；修复同案双传票被误判为「庭审冲突」）**：[HANDOVER_v0.141.md](HANDOVER_v0.141.md)
>
> **v0.140 正式发布（2026-12-19；修复单案「待办与日志」双栏窄宽度下待办卡片挤压错乱与输入框裁切）**：[HANDOVER_v0.140.md](HANDOVER_v0.140.md)
>
> **v0.139 正式发布（2026-12-19；模块 1 微信法院文书整批多维案件召回、编号确认、上下文联动与同批待办去重）**：[HANDOVER_v0.139.md](HANDOVER_v0.139.md)
>
> **v0.138 正式发布（2026-12-18；模块 6 画像候选 B1 落地、A-5 Windows 测试门禁清零、A-6 C1 剩余调用点收口）**：[HANDOVER_v0.138.md](HANDOVER_v0.138.md)
>
> **v0.137 正式发布（2026-12-18；A 侧完成 A-1～A-4，B 侧可恢复开发）**：[HANDOVER_v0.137.md](HANDOVER_v0.137.md) · 修订方案：[B1_MIGRATION_AND_PROFILE_GUARD_PLAN.md](../architecture/B1_MIGRATION_AND_PROFILE_GUARD_PLAN.md)
>
> **v0.136 工作交接（2026-12-18，非发布；B 侧暂停等待 A 侧）**：[HANDOVER_v0.136.md](HANDOVER_v0.136.md) · 后续待办：[REMAINING_WORK_v0.136.md](REMAINING_WORK_v0.136.md) · 版本说明书：[VERSION_NOTES_v0.136.md](VERSION_NOTES_v0.136.md) · A 侧待实现：[A_SIDE_TODO_v0.135.md](b-side-v0.135/A_SIDE_TODO_v0.135.md)
>
> **v0.135 常规交接（2026-12-18，PR #1–#6 已合并；未打 tag）**：[HANDOVER_v0.135.md](HANDOVER_v0.135.md) · 后续待办：[REMAINING_WORK_v0.135.md](REMAINING_WORK_v0.135.md)
>
> **B1 接口契约与待拍板决策简报（2026-12-18，仅文档；待 A/律师确认）**：[B1 接口契约与评审清单](b-side-v0.135/B1_MOD6_PROFILE_CANDIDATES_CONTRACT.md) · [待拍板事项决策简报](b-side-v0.135/DECISION_BRIEF_v0.135.md)
>
> **B 侧开发暂停等待交接（2026-12-18）**：[A 侧待实现清单](b-side-v0.135/A_SIDE_TODO_v0.135.md)（A 完成后 B 恢复模块 6 画像候选及后续模块 4/5/7 工作）
>
> **v0.134 常规交接（2026-12-17，工作交接/非发布；PR #1 仍未合并）**：[HANDOVER_v0.134.md](HANDOVER_v0.134.md) · 后续待办：[REMAINING_WORK_v0.134.md](REMAINING_WORK_v0.134.md)
>
> **v0.133 常规交接（2026-12-17，工作交接/非发布；PR #1 仍未合并）**：[HANDOVER_v0.133.md](HANDOVER_v0.133.md) · 后续待办：[REMAINING_WORK_v0.133.md](REMAINING_WORK_v0.133.md)
>
> **v0.132 常规交接（2026-12-17，工作交接/非发布；PR #1 仍未合并）**：[HANDOVER_v0.132.md](HANDOVER_v0.132.md) · 后续待办：[REMAINING_WORK_v0.132.md](REMAINING_WORK_v0.132.md)
>
> **v0.131 后续待办总表（新会话入口）**：[REMAINING_WORK_v0.131.md](REMAINING_WORK_v0.131.md)
>
> **Windows 测试门禁兼容修复交接（2026-12-17，非发布版）**：[HANDOVER_WIN_TEST_COMPAT_2026-12-17.md](HANDOVER_WIN_TEST_COMPAT_2026-12-17.md)
>
> **B 侧可先行工作清单**：[B_INDEPENDENT_WORKLIST_v0.131.md](B_INDEPENDENT_WORKLIST_v0.131.md)
>
> **B 侧先行准备交付（NOW-1～NOW-7，2026-12-17）**：[b-side-v0.131/NOW-7_INTERFACE_LEDGER.md](b-side-v0.131/NOW-7_INTERFACE_LEDGER.md)
>
> **2026-12-17 分项工作交接（非发布版，按处理部分拆分）**：
> - [B 侧 NOW-1～NOW-7 先行准备](HANDOVER_B_SIDE_NOW_PREP_2026-12-17.md)
> - [WorkBuddy 技能评估与 B 模块对应筛选](HANDOVER_WORKBUDDY_SKILL_EVAL_2026-12-17.md)
> - [模块 4/6 技能迁移与自检](HANDOVER_SKILL_MIGRATION_MOD4_MOD6_2026-12-17.md)
> - [office/PDF 运行能力评估与目标软件内置运行时决定](HANDOVER_RUNTIME_TOOLS_AND_TARGET_APP_2026-12-17.md)
> - [build-evidence-bundle 目标软件内置路径适配](HANDOVER_EVIDENCE_BUNDLE_PATHS_2026-12-17.md)
>
> **技能与内置运行时后续待办（2026-12-17，新会话入口）**：[REMAINING_WORK_v0.132.md](REMAINING_WORK_v0.132.md)

## 版本历史

| 版本 | 日期 | 摘要 | 文档链接 |
| :--- | :--- | :--- | :--- |
| **v0.162** | 2026-12-25 | 阿里云 `10443` 单机试点上线、`pro6000d` 91 名同事 Key 纯 SHA-256 哈希同步（停用账号同步 401）、设置页一次填入律所 Key 自动绑定云端协作身份；默认保持 `COLLAB_MODE=local`。 | [HANDOVER_v0.162.md](HANDOVER_v0.162.md) |
| **v0.161** | 2026-12-24 | 五类文件夹标记（民事/刑事/法顾/专项/破产）、`_案件标识.md`、移出/改分类反向安全改名、能力凭证授权（`folder_capability`）、管理接口与设置页填 Key 界面；1192 项全测通过（含真实嵌入式 PG 29/29），未部署云端。 | [HANDOVER_v0.161.md](HANDOVER_v0.161.md) |
| **v0.160** | 2026-12-24 | 公共 CI 明确应用全测与可用 vendor 测试；Python 107/107，私有 Codex 执行计算仍由本机完整门禁承担，不伪造运行时。 | [HANDOVER_v0.160.md](HANDOVER_v0.160.md) |
| **v0.159** | 2026-12-24 | Node 22 验包测试显式兼容无 sessionStorage 环境，保留全部权限与隐私断言；1185 项本地全测通过，不改生产代码。 | [HANDOVER_v0.159.md](HANDOVER_v0.159.md) |
| **v0.158** | 2026-12-24 | 无 sessionStorage 时仅以当前进程内存保存验包 ID 与范围；不保存正文/路径/凭据，1185 项本地全测通过，重启仍需重新验包。 | [HANDOVER_v0.158.md](HANDOVER_v0.158.md) |
| **v0.157** | 2026-12-24 | 修复 Ubuntu CI 的 Python 文档依赖与 Linux NFC 实际路径；成员身份仍用稳定 UUID，1185 项本地全测通过，不改变 v0.156 的生产未验收边界。 | [HANDOVER_v0.157.md](HANDOVER_v0.157.md) |
| **v0.156** | 2026-12-24 | 阿里云团队协作代码底座：中央认证授权、事务事件、日志/待办/每日同步、私有草稿与版本、客户导出、加密备份及单条恢复；1185 项全测、真实中央与本机联调及隔离浏览器通过；未部署云端或迁移真实数据。 | [HANDOVER_v0.156.md](HANDOVER_v0.156.md) |
| **v0.154** | 2026-12-23 | 修复迷你月历导致首页万能输入框被等高拉伸：左右卡片改为顶部对齐、各自按内容布局；浏览器新增输入框高度与左右卡片解绑断言；`1099` 项全测和真实联动验收通过，3090 已重启。 | [HANDOVER_v0.154.md](HANDOVER_v0.154.md) |
| **v0.153** | 2026-12-23 | 首页右栏新增迷你月历：真实 Dashboard 开庭/保全到期同日单点、严格排除准备工作、点击显示当天事项与日期日志、返回保留月份；日志 GET 增加可选日期；`696+258+4+140+1` 全测与真实前后端隔离浏览器验收通过，3090 已重启核验。 | [HANDOVER_v0.153.md](HANDOVER_v0.153.md) |
| **v0.152** | 2026-12-22 | 微信法院 PDF 原件发送闭环：iLink AES/CDN 上传与 `file_item`、根/子 Agent `present` 消费、文字与附件状态分离、文字重放不重复发附件、无来源 fail-closed 与符号链接防护；新增原件补发按钮；`694+251+4+140+1` 全测通过，真实 PDF 单发及独立附件 `sent` 审计通过，3090 已重启核验。 | [HANDOVER_v0.152.md](HANDOVER_v0.152.md) |
| **v0.151** | 2026-12-21 | 首页“万能工作入口”确定性分流：法院短信等待暂存恢复后单次自动进入收件箱，普通文本可手动转待分析，工作日志保持原链路；右栏案件节点与未立项待办增加完成/延期/二次确认删除，未立项补齐版本化接口与取消墓碑，Agent 删除接审批；`679+249+4+140+1` 全测（连续两次）与隔离浏览器回归通过。 | [HANDOVER_v0.151.md](HANDOVER_v0.151.md) |
| **WIP-M4** | 2026-12-21 | 模块 4 合同审查 WIP 加固（清洁版接受全部修订、真实公开样本 6 份实跑、入口按用户令隐藏、审查依据披露）；16:29 三项缺口随后返工（权利义务/违约责任可操作性独立清单含法定后果、追加签名前锚点）并隔离重跑 72/72；仍未验收。 | [HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md)、[VERSION_NOTES_M4_2026-12-21.md](VERSION_NOTES_M4_2026-12-21.md) |
| **v0.138** | 2026-12-18 | 模块 6 画像候选 B1 闭环（服务层、六段管线、4 个候选路由、`CaseInfoPanel` 接线与 19 项服务端测试 + 2 项 Web 测试）；A-5 Windows 测试门禁清零（22 个测试文件 + `teamTodoStore.ts` + `caseManager.ts`，服务端 584/582/0/2）；A-6 C1 剩余 5 个调用点显式策略（新增 4 项零外呼守卫）；`pnpm build` exit 0、Web 117/117、MCP 4/4、Python 140/140，3090 已重启核验。 | [HANDOVER_v0.138.md](HANDOVER_v0.138.md) |
| **v0.137** | 2026-12-18 | A 侧落地 B1 数据库迁移基座（`apps/server/migrations/`、`dbMigrations.ts`、`migrateCli.ts`、`0001_case_profile_candidates.sql`）、`db.ts` 保存保留 `fieldManualEdits`、`PATCH /api/cases/:caseId/profile` 六字段手填登记及 A-4/A-7 共享写域书面确认，正式解除 B 侧阻塞；561+115+4+140+1 全测通过并重启 3090 验证。 | [HANDOVER_v0.137.md](HANDOVER_v0.137.md) |
| **v0.136** | 2026-12-18 | 工作交接（非发布；仅文档）：B 侧开发暂停等待 A；新增 B1 接口契约与候选表 DDL 草案、待拍板决策简报、A 侧待实现清单、版本说明书；同步远端 `main`（基线 `672b908`）；无代码变更、未打 tag。 | [HANDOVER_v0.136.md](HANDOVER_v0.136.md) |
| **v0.135** | 2026-12-18 | PR #1–#6 合并：模块 6 证据目录规则服务端化并对齐技能、抽取纯逻辑与共享类型、画像候选确认区独立组件与前端测试、Windows LOCAL_SKILL_DIRS 分隔符修复；Web 115/115、抽取定向 17/17、localSkillDirs 4/4；未打 tag。 | [HANDOVER_v0.135.md](HANDOVER_v0.135.md) |
| **v0.134** | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：修复模块 5 Python 生成器执行计算表在 Windows 下的默认 Node 路径（补 `node.exe` 后缀并加跨平台单元测试）；无环境变量下生成器 140 tests OK，5F+9E 清零；v0.133 已推送远端。 | [HANDOVER_v0.134.md](HANDOVER_v0.134.md) |
| **v0.133** | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：git 线发布确认；移植绿色包构建脚本/启动器；内置 Poppler 26.09.0 与完整 LibreOffice 26.8.3.1（不裁剪）、启动器环境变量与 PATH 注入；服务端 LibreOffice 探测/profile 修复、Windows DSH 启动修复、补齐 `apps\server\assets`；`contract-review`/`build-evidence-bundle` 随仓库 `skills\` 分发；工作区外绿色包构建、技能联调与本机验收通过；Windows 既有 44 项 A/共享测试失败未新增。 | [HANDOVER_v0.133.md](HANDOVER_v0.133.md) |
| **v0.132** | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：WorkBuddy 技能筛选与模块 4/6 迁移（`contract-review` 3.4.1、`build-evidence-bundle` 19.0.1）；`build-evidence-bundle` 支持 `--app-root`/环境变量动态解析目标软件内置 LibreOffice/Poppler；完整 LibreOffice（不裁剪）与 Poppler 内置目标软件的方案已定待实施；另有分项交接与后续待办。 | [HANDOVER_v0.132.md](HANDOVER_v0.132.md) |
| **v0.131** | 2026-12-16 | 统一协作基线（B 侧迁移）：以本地 v0.172 已验证快照迁移 C1 文档入口收敛与模块 5 模板治理，保留远端 v0.130 的 8+1 架构、`nutstoreGuard` 与协作文档；OCR 继续使用 PRO 4000，测试门禁在 Windows 运行并保持 macOS 兼容；Web 108/108、MCP 4/4，服务端/Python 剩余失败与 v0.130 基线一致（Windows 既有环境问题）。 | [HANDOVER_v0.131.md](HANDOVER_v0.131.md) |
| **v0.130** | 2026-12-16 | 首页「记录日志」支持逐条撤销待归口记录：页面内二次确认、原文追加回编辑框、已归口日志与团队待办保护、空批次清理及 Agent 高危审批接入；506+87+4+120+1 全测与隔离浏览器验收通过并重启 3090。 | [HANDOVER_v0.130.md](HANDOVER_v0.130.md) |
| **v0.129** | 2026-12-14 | 落地 8+1 模块化架构契约（`docs/architecture/modules.md`）、实现坚果云防冲突守卫 `nutstoreGuard.ts`，物理拆分后端 `index.ts`（9 模块路由）与前端 `api.ts` 并预建 4 个新模块骨架；单人主库经 `VACUUM INTO` 安全迁出共享坚果云至 `~/LitigationHarnessLocal`，504+84+4+120+1 全测通过并重启 3090 验证。 | [HANDOVER_v0.129.md](HANDOVER_v0.129.md) |
| **v0.128** | 2026-12-10 | 修复工作日志未能推荐对应案件归口的问题：从案名自动提取双方/单方当事人及主体关键词按匹配度推荐候选案件（保持自动归档门槛不变），并在读取 pending 列表时自动补算历史空候选条目；500+84+4+120+1 全测通过并重启 3090 验证。 | [HANDOVER_v0.128.md](HANDOVER_v0.128.md) |
| **v0.127** | 2026-12-07 | 案件「待办与日志」合为同一左右双栏页面，支持模块化拖拉待办转日志、日志原地编辑与二次确认删除、顶层仅限本案最高级 AI 批量主控对话框与内联审批确认，以及全局 AI 思考动画；服务端 499+Web 84+MCP 4+生成器 120+1 全测与隔离 Chrome 验收通过，3090 重启同步。 | [HANDOVER_v0.127.md](HANDOVER_v0.127.md) |
| **v0.126** | 2026-12-06 | 合并远端 v0.125 与当前分支审计/OCR修复；金助理默认全链路屏蔽，保留本地两步建案与委托手续；修复相对保存路径，三轮 Chrome 共 54 份下载文书、494+84+3+120+1 全测通过并重启 3090。 | [HANDOVER_v0.126.md](HANDOVER_v0.126.md) |
| **v0.125** | 2026-12-06 | 工作台新增 Qwen low/medium/high 三档设置，默认 low；直连、视觉、网页办案、工作流和微信 dsh 统一使用当前档位，切换后重建对应内核。服务端 474 项、Web 81 项、MCP 3 项、生成器 120+1 项与四包构建通过，真实 Qwen dsh low 冒烟通过。 | [HANDOVER_v0.125.md](HANDOVER_v0.125.md) |
| **v0.124** | 2026-12-06 | Agent 高危操作审批闸门（审批中心）：破坏性操作批准前只建审批单不执行、批准后按原参数执行并写回结果，指纹幂等（tool+sessionKey+规范化 args）；high 必批（含 approve_）、critical 硬拒绝、常规写 medium 留痕不批；UI 人工直连（X-Litigation-Direct-User）不挂审批、仅 agent 通道挂起；接入删除案件/移出平台/批量移出/删除文件/删除待办 5 个端点；审批 API 仅 UI；TopBar 审批铃铛+审批中心弹窗；微信主控 persona 防线。471 项服务端、81 项 Web 与四包构建通过。 | [HANDOVER_v0.124.md](HANDOVER_v0.124.md) |
| **v0.123** | 2026-12-04 | 律所外网千问的 dsh 路由使用 Responses，并声明图片输入，恢复原生读图。 | [HANDOVER_v0.123.md](HANDOVER_v0.123.md) |
| **v0.122** | 2026-12-04 | 微信案卷单字段查询先定位案件，再核对相关原件，支持限量本机 OCR。 | [HANDOVER_v0.122.md](HANDOVER_v0.122.md) |
| **v0.121** | 2026-12-04 | 未立项待办直接预览原件、确认归档并转入待办，主控页新增微信 Bot 沟通记录。 | [HANDOVER_v0.121.md](HANDOVER_v0.121.md) |
| **v0.120** | 2026-12-04 | 新增案件检查固定确认入口，轮询保留勾选和分类，登记后刷新看板，逐件显示失败原因。 | [HANDOVER_v0.120.md](HANDOVER_v0.120.md) |
| **v0.119** | 2026-12-04 | 统一网页和微信 AI 对话到 dsh，采用技能分流、结构化待办和收件指导；实测真实 Qwen、法律 MCP 与指定 Word。 | [HANDOVER_v0.119.md](HANDOVER_v0.119.md) |
| **v0.118** | 2026-12-04 | 产品流程复审，统一找案与切换；收件支持恢复暂存、原件下载和批量归档；增加已有案件直接生成委托手续及任务读取失败重试。 | [HANDOVER_v0.118.md](HANDOVER_v0.118.md) |
| **v0.117** | 2026-12-04 | 生产标准审查，覆盖台账恢复、收件与待办、委托 Word、模型隐私与外部故障、构建和重启。修复迁移、入卷、编辑及分类降级。 | [HANDOVER_v0.117.md](HANDOVER_v0.117.md) |
| **v0.116** | 2026-12-04 | 工作台功能复审：监控根离线时继续检查可用目录，新根独立建立基线，扫描统一跳过排除子树；收件先校验再建案并防并发，节点未转入时保留原待办，委托手续保留当事人别名。 | [HANDOVER_v0.116.md](HANDOVER_v0.116.md) |
| **v0.115** | 2026-12-03 | 主界面新增“同步管理”入口（无需从添加案件进入）；修复“点 X 没反应”：页面内二次确认替代原生 confirm，且“识别坚果云目录”不再把已排除根加回监控。扫描器配置归一化、目录遍历、候选列表统一跳过已排除根。服务端 450/450、Web 80/80、四包构建与应用内浏览器实测通过；3090 已自动重启。 | [HANDOVER_v0.115.md](HANDOVER_v0.115.md) |
| **v0.114** | 2026-12-03 | 同步文件夹 X 改为“排除同步文件夹”：写 `_工作台-排除同步文件夹.json` 跨机标记、停扫并从监控根移除，级联隐藏该根及子目录下已登记案件（保留登记可恢复）；扫描页新增已排除区块与恢复显示，恢复后重新加入监控。服务端 450/450、Web 80/80、四包构建通过；3090 已自动重启。 | [HANDOVER_v0.114.md](HANDOVER_v0.114.md) |
| **v0.113** | 2026-12-03 | 微信法院短信自动下载并按整批只询问一次归档方式：案号精确匹配询问是否归档到该案并自动登记待办；未匹配询问，回复「暂未归档」整批进入可配置暂存目录；庭期/到期日改用 AI 原文引句校验，不用正则抓取；暂未归档目录在初始设置询问、设置页可改并自动从案件扫描排除。服务端 447/447、Web 80/80、MCP 3/3、四包构建通过。 | [HANDOVER_v0.113.md](HANDOVER_v0.113.md) |
| **v0.112** | 2026-12-03 | 手动勾选登记优先于历史排除标记：手动登记自动清除 `_并非案件项目.md`、把 `_案件元数据.json` excluded 改为 false、删除本机同路径排除记录后正常登记，并提示「已覆盖原排除标记」；AI 扫描仍自动跳过标记目录。服务端 436/436、Web 80/80、四包构建通过。 | [HANDOVER_v0.112.md](HANDOVER_v0.112.md) |
| **v0.111** | 2026-12-03 | 移出平台改为写入跨机可同步排除标记：在案卷根目录写 `_案件元数据.json` excluded 与 `_并非案件项目.md`，另一台电脑扫描/手动登记均跳过；恢复登记自动清标记；已登记案件收到标记后从主清单隐藏。新增历史排除清单补写 API/按钮，真实库 20 条中 18 条补写成功、2 条目录缺失。服务端 435/435、Web 80/80、四包构建通过；3090 已自动重启。 | [HANDOVER_v0.111.md](HANDOVER_v0.111.md) |
| **v0.110** | 2026-12-03 | 收件箱粉色强调移至真正的短信输入框，外层恢复中性卡片；全项目排查并统一 `field-control/select-control` 常驻边框、聚焦态及弹窗样式层级，31 个漏边框实例一次性覆盖。组合输入保留单边框；后续 UI 仅按桌面端设计，不考虑手机竖屏。 | [HANDOVER_v0.110.md](HANDOVER_v0.110.md) |
| **v0.109** | 2026-12-03 | 法院短信结果拆分“归档/添加待办”两个复选框：未立项时只创建独立“未立项待办”，原件留在收件箱暂存，不建案件、不复制文件；首页未来事项新增未立项待办区块，可完成。新增 `standalone_todos` 表与收件项待办 API；正式归档后自动完成同一收件项的未立项待办。服务端 434/434、Web 79/79、四包构建与 Playwright 首页验收通过；3090 已自动重启。 | [HANDOVER_v0.109.md](HANDOVER_v0.109.md) |
| **v0.108** | 2026-12-03 | 添加案件新增“勾选文件夹直接登记”：复用坚果云快速入口的多选目录 → 确认页 → 直接调用 `/api/scan/register`，不跑 AI；支持批次类型选择与逐个移除。AI 扫描报错时按钮改为明确文案并提示改用手动入口。Web 79/79、构建与 Playwright 实测通过；3090 已自动重启。 | [HANDOVER_v0.108.md](HANDOVER_v0.108.md) |
| **v0.107** | 2026-12-03 | 个人委托材料清单增加委托人身份证正反面复印件；民事所函抬头只保留单层下划线，案件资料可录入办案机关并免填收费直接生成单份 Word。 | [HANDOVER_v0.107.md](HANDOVER_v0.107.md) |
| **v0.106** | 2026-12-03 | 文件夹选择器新增“快速进入”：自动列出所有坚果云同步根（本机 23 个）与本机案卷根，点击直接跳转；确认路径写入“最近使用”，建案向导记住上次案件父目录（localStorage）。所有使用共享选择器的入口同时生效。Web 78/78、构建与 Playwright 实测通过；3090 已自动重启。 | [HANDOVER_v0.106.md](HANDOVER_v0.106.md) |
| **v0.105** | 2026-12-03 | 修复法院短信「法庭调查」通知不生成开庭事项：`extractHearing` 新增法庭调查/庭前会议/听证/庭询关键词，并对 PDF 换行拆句做两段式重试；本次 `case_8046cd62` 的 2026-12-22 09:30 法庭调查已补登记并在 dashboard/3090 可见。服务端 429/429、构建通过；运行中 3090 需重启后新短信才用新规则。 | [HANDOVER_v0.105.md](HANDOVER_v0.105.md) |
| **v0.104** | 2026-12-03 | 12 路 CLI 并发生成各自独立的 Word 和案卷目录；修复收费数字拼接及分值精度，拒绝刑事阶段倒序、重复和委托事实占位；隔离下载与 Agent 工具回归通过。 | [HANDOVER_v0.104.md](HANDOVER_v0.104.md) |
| **v0.103** | 2026-12-03 | 案内 Agent 可只生成指定委托手续并交付 Word 下载链接。修复双律师合同漏名、个人授权书误写起诉方、刑事本人关系与阶段、收费矛盾、日期正文和会见信分页。10 个成功场景和 10 个拒绝场景，另验证并发、案外保存、MCP、直连及 Chrome 下载。 | [HANDOVER_v0.103.md](HANDOVER_v0.103.md) |
| **v0.102** | 2026-12-02 | 委托手续生成实测与三处修复：刑事本人委托凭明确「本人」关系放行（关系不明仍拒绝并给指引）；单律师时清理律师2空槽（会见信/律所函指派句「、律师」、函件联系人行尾、授权书空白第二受委托人块），只清空文字节点、非文字指纹不变量保持；输入校验错误改返 400（RetainerInputError/FilingInputError），系统错误仍 500。Python 110/110、服务端 427/427、Web 78/78、四包构建与隔离实测通过。 | [HANDOVER_v0.102.md](HANDOVER_v0.102.md) |
| **v0.101** | 2026-12-02 | 修复传票庭期未自动登记与收件箱对话输入框锁死：`extractHearing` 支持广东高院传票「应到时间」版式并容忍 PDF 空白日期（真实传票实测修复前 undefined、修复后 2026-12-23 14:30）；手动确认归档默认勾选登记开庭/保全（与自动归档同口径，可取消）；对话输入框不再因空清单禁用。梁建忠案 12-23 法庭调查已按幂等口径补登入首页未来事项。 | [HANDOVER_v0.101.md](HANDOVER_v0.101.md) |
| **v0.100** | 2026-12-02 | 修复团队待办设置页刷新不重新发现成员：设置页「刷新」调的 `GET /api/team-todos/config` 只读缓存配置不做发现，工作日志目录新建的成员文件夹在设置页不可见；改为读取配置即成员发现（与待办面板总览一致）。新增回归测试；真实 3090 复现根因（GET config 无「居君」、sync 后有）。 | [HANDOVER_v0.100.md](HANDOVER_v0.100.md) |
| **v0.99** | 2026-12-02 | 记录日志支持「未委托事项」：勾选后不归入案件直接保存（`case_logs.case_id` 可空整表重建迁移），并按 `daily-log-<itemId>` 幂等 operationId 自动生成团队待办（记录人=负责人=团队待办当前记录人），可办结/改派；待办未配置时明确报错不静默降级，与归入案件互斥。同轮将 v0.98 分类数字修复随发布目录更新上线 3090。424 项服务端、78 项 Web 与四包构建通过；真实库 `VACUUM INTO` 复制件迁移演练通过。 | [HANDOVER_v0.99.md](HANDOVER_v0.99.md) |
| **v0.98** | 2026-12-02 | 修复点击“民事/行政案件”后刑事/常年顾问/非诉分类数字变 0：分类卡数字改为只跟随状态、搜索、承办人，不跟随当前选中分类；列表与“当前筛选”仍按分类过滤。Web 78/78、构建通过；Playwright 实测点击前/后四个数字保持 265/26/32/80。 | [HANDOVER_v0.98.md](HANDOVER_v0.98.md) |
| **v0.97** | 2026-12-02 | 合同审查/修改不再作为独立案件：扫描提示词与确定性规则双保险，只有诉讼/仲裁/执行案件或常年顾问/项目容器才保留；其余“XX合同审查/审核/审阅/修订/修改”目录跳过登记。设置页新增“合同审查子项清理”，可检查并移出历史遗留案件（清理平台索引、保留日志、不动案卷文件）。真实库命中 13 个，dry-run 未执行。423 项服务端、77 项 Web、3 项 MCP 与四包构建通过。 | [HANDOVER_v0.97.md](HANDOVER_v0.97.md) |
| **v0.96** | 2026-12-02 | 自动识别坚果云同步目录：只读解析 `~/.nutstore/db/nutstore.db` 的 `sandbox_name.absPath`，本机识别 23 个同步根 + 1 个本机案卷根；新增识别/应用 API，扫描页“识别坚果云目录”和“一键扫描坚果云”，重建索引自动使用全部同步根；导出报告新增 95 个不可访问目录明细。419 项服务端、77 项 Web、3 项 MCP 与四包构建通过。 | [HANDOVER_v0.96.md](HANDOVER_v0.96.md) |
| **v0.95** | 2026-12-02 | 修复收件箱把法院文书默认推荐到「答辩意见」：根因是真实目录加载后用 `dirs[0]` 兜底；新增共享 `recommendArchiveFolder()`，法院文书优先真实「法院文件」、其次法院程序文件/court-docs 等相似目录，均无则建议新建「法院文件」；确认归档、短信自动归档、案卷内自动归档与对话指导统一复用。416 项服务端、77 项 Web、3 项 MCP 与四包构建通过。 | [HANDOVER_v0.95.md](HANDOVER_v0.95.md) |
| **v0.94** | 2026-12-02 | 跨机案卷元数据同步：每份案卷根目录新增 `_案件元数据.json`（完整资料、无绝对路径、原子写），用 `case_identity_bindings` 绑定本机 caseId 与可移植身份；扫描/更新改为磁盘优先，设置页新增“导出元数据/从案卷重建索引”dry-run 与执行入口；不共享 SQLite、索引和扫描状态。416 项服务端、77 项 Web、3 项 MCP 测试与四包构建通过；真实 503 案卷 dry-run 408 可写、95 缺失，未落盘。 | [HANDOVER_v0.94.md](HANDOVER_v0.94.md) |
| **v0.93** | 2026-12-02 | 合同审查/审核/审阅/修订一律不计入非诉专项，扫描提示词新增硬规则并加确定性兜底；存量 12 件合同审查案件由非诉专项校正为常年顾问（97→85、36→48），数据库已 `VACUUM INTO` 备份。397 项服务端测试、77 项 Web、3 项 MCP 与四包构建通过。 | [HANDOVER_v0.93.md](HANDOVER_v0.93.md) |
| **v0.92** | 2026-12-02 | 微信自然语言切换为 dsh 原生全权限主控：发送人级持久会话、全电脑工作区、原生工具与 skill 自动发现，不再维护自然语言正则路由、自研白名单或 direct 备用脚本。583 项测试、四包构建及真实 dsh 原生 write 验收通过。 | [HANDOVER_v0.92.md](HANDOVER_v0.92.md) |
| **v0.91** | 2026-12-02 | 修复微信法院短信把平台首页 HTML 下载成 zxfw.bin：全国法院链接强制走专用 PDF API，多份文书整批下载/确认/识别，通用下载与历史确认均拦截 HTML。原链接实测取得 121,085 字节真实 PDF；578 项测试与四包构建通过。 | [HANDOVER_v0.91.md](HANDOVER_v0.91.md) |
| **v0.90** | 2026-12-02 | 目录选择器固定提供新建子文件夹；单选直接进入目标目录后一次选定，不再右上预选、右下重复确认；多选保留跨目录勾选并明确“加入/确定”。覆盖全部 8 个通用入口；575 项测试、四包构建与隔离 Chrome 验收通过。 | [HANDOVER_v0.90.md](HANDOVER_v0.90.md) |
| **v0.89** | 2026-12-02 | 结案与归档彻底分离：批量按钮改“做结案处理”，仅写案件文件夹 case_profile.json，不写 SQLite/摘要/台账、不处理 PDF；结案后仍可按待归档筛选并打开。文件状态优先读取，旧归档误标只读恢复，归档上线前拒绝新 archived。575 项测试、四包构建与隔离点击验收通过。 | [HANDOVER_v0.89.md](HANDOVER_v0.89.md) |
| **v0.88** | 2026-12-02 | 取消微信发送人强制绑定的三层门禁：未绑定也可问答、查询、下载、建任务和创建团队待办；绑定改为可选署名，未绑定待办优先沿用当前记录人，否则进入“微信发送人”栏。575 项测试、四包构建与真实默认团队服务落盘读回验证通过。 | [HANDOVER_v0.88.md](HANDOVER_v0.88.md) |
| **v0.87** | 2026-12-02 | 修正“我的案件”分类统计口径：四个分类数字和当前筛选总数直接使用最终可见清单，随状态、搜索、承办人和分类条件实时联动；默认在办及最终归档隐藏保持不变。570 项测试、四包构建与隔离浏览器联动验收通过。 | [HANDOVER_v0.87.md](HANDOVER_v0.87.md) |
| **v0.86** | 2026-12-02 | 主界面清单、顶部数字和四类卡片统一只默认统计在办；准备立案/结案待归档按需筛选，最终归档从清单与快速切换彻底隐藏但保留档案；“已结案”目录按完整路径覆盖存量、新建与直接扫描后代，人工改态优先。569 项测试、四包构建与隔离浏览器验收通过。 | [HANDOVER_v0.86.md](HANDOVER_v0.86.md) |
| **v0.85** | 2026-12-02 | 收件箱新增保全到期提醒：规则提取告知书表格「实施时间+期限+明示到期日」与非表格明示日期（绝不推算），勾选或案号精准自动归档时按到期日幂等登记待办（30/15/7/1 天提醒），重复拖入可补登记；修复用户"录入待办却不在未来事项"缺口（此前收件箱只支持庭期）。563 项测试、四包构建通过。 | [HANDOVER_v0.85.md](HANDOVER_v0.85.md) |
| **v0.84** | 2026-12-02 | 收件箱交互整改：修复 Tailwind preflight 0 宽边框导致"点击才有边框"——短信卡片 border-2 常驻 + 输入框显式实边框（聊天输入框同修）；拖文件改为陆续入队、点「开始分析 N 份材料」整批统一分析（支持追加、单份移出、失败退回队列），总览/案件卡片带入文件不再自动分析。552 项测试、四包构建通过；实机目验待刷新。 | [HANDOVER_v0.84.md](HANDOVER_v0.84.md) |
| **v0.83** | 2026-12-02 | 微信法院文书实机整改：台账案号为空时以最长当事人名唯一命中兜底（仅限微信文书待办关联，不放宽短信/收件箱自动归档）；日期校验兼容 PDF 排版空白且仍禁止推算；庭期未核验明确待确认；OCR/结构化异常均回写具体原因，卡片直接展示。真实传票 dry-run 正确关联并生成庭期计划；真实 OCR 确认为上游 `upstream_invalid_api_key` + 直连 503 `task_timeout`，非未配置 Key。552 项测试、四包构建、3090 重启与状态接口验证通过。 | [HANDOVER_v0.83.md](HANDOVER_v0.83.md) |
| **v0.82** | 2026-12-02 | 修复纯磁盘案卷（案件资料案号/当事人空、文档零登记）匹配失灵：案名/目录名当事人召回 + 卷内正文案号核验，唯一命中才算 case_number 精准匹配，歧义 fails-closed；黄伟俊传票实机只读核验 474ms 命中（案号 2025粤0307民初50070）。收件箱短信入口升级为醒目卡片（自动下载徽标、规则说明、主色按钮）。552 项测试、四包构建通过。 | [HANDOVER_v0.82.md](HANDOVER_v0.82.md) |
| **v0.81** | 2026-12-02 | 收件箱法院短信自动化：粘贴短信/送达链接自动下载 zxfw 平台法院文书（API 直连、超时/限长/魔数校验）→ 解析分析 → **仅案号唯一精确命中才自动归档**（复用指纹校验、内容去重、庭期幂等），其余（无案号/查无此案/多案同号/仅当事人）保留待确认并在对话区逐条单独提问；其他平台降级手动下载指引。540 项测试、四包构建通过；真实送达链接待实机验收。 | [HANDOVER_v0.81.md](HANDOVER_v0.81.md) |
| **v0.80** | 2026-12-02 | 微信法院文书：扫描件自动提交远程 MinerU 兜底（复用串行队列/逐页分片/隐私守卫）→ 结构化抽取（skill 正文作抽取模型 system prompt）→ 案号唯一关联案件 → 仅在「文书明示日期 + 唯一案件」时自动记开庭/保全到期待办，缺失不猜、标待律师确认；后台异步不阻塞微信长轮询，结果以纯文本回执。508 项测试全绿、四包构建通过；真实 MinerU 云端与微信重发端到端待用户验证。 | [HANDOVER_v0.80.md](HANDOVER_v0.80.md) |
| **v0.79** | 2026-12-02 | 收件箱新增「对话指导 AI 分拣」聊天窗口：律师用自然语言纠正归档建议，模型返回回复 + 结构化动作，服务端校验（幻觉 intakeId/未知 caseId/非法目录整项拒绝）后写回暂存建议；只改建议不动案卷，归档确认、开庭勾选与诉讼地位保持人工。519 项测试、四包构建通过；真实模型多轮对话待实机验收。 | [HANDOVER_v0.79.md](HANDOVER_v0.79.md) |
| **v0.77** | 2026-12-02 | 金助理 API 立案通道实机跑通保存项目：官方同源端点、必填字段补齐、真实项目编号与独立回查、台账自动回执。502 项测试、四包构建通过；申请提交待合同文档与新版审批链适配。 | [HANDOVER_v0.77.md](HANDOVER_v0.77.md) |
| **v0.76** | 2026-12-02 | 微信下载文件支持信息提取与摘要回执：本地解析正文 + 对话模型抽关键字段（发票号码/日期/购销方/金额/税额/案号），纯文本 `sendText` 回微信，绕开 iLink 无媒体发送的限制；隐私模式或模型失败降级为本地正文摘录，不阻断下载；摘要持久化并展示，历史文件可按需补发。微信相关 57 项测试全绿、四包构建通过，实机对历史发票提取并发送成功。 | [HANDOVER_v0.76.md](HANDOVER_v0.76.md) |
| **v0.75** | 2026-12-02 | 修复微信下载文件的交付链路：下载按魔数与 Content-Type 补扩展名；确认后登记 `downloadedFiles` 并补登记历史无扩展名文件；新增预览/另存端点（复用收件箱守卫与 `registerCaseFile`，源文件保留、不碰已有案卷）；卡片新增「最近下载文件」可打开与另存。497 项测试、四包构建、端点自检与隔离目录另存成功路径验证通过；真实微信重发与「发文件到微信窗口」留待后续。 | [HANDOVER_v0.75.md](HANDOVER_v0.75.md) |
| **v0.74** | 2026-12-02 | 金助理保存项目与申请立案改为工作台一次 API 调用：页面内同源契约重放、自动回执与独立回查。494 项测试、四包构建通过。 | [HANDOVER_v0.74.md](HANDOVER_v0.74.md) |
| **v0.73** | 2026-12-02 | 隔离金助理凭据、浏览器资料及立案台账。488 项测试、四包构建和隔离浏览器验证通过。记录正式填表与利冲实测。 | [HANDOVER_v0.73.md](HANDOVER_v0.73.md) |
| **v0.72** | 2026-12-02 | 全功能回归，修复案件与材料隔离、编辑冲突、台账总控、刑事阅卷、委托向导与微信团队协同。487 项测试和四包构建通过。 | [HANDOVER_v0.72.md](HANDOVER_v0.72.md) |
| **v0.71** | 2026-12-01 | 新增坚果云团队待办：从工作日志目录发现成员，按负责人分栏派活，办结/历史回复/恢复/改派；逐事项与事件不可变文件、并发冲突归并、本机私有配置；微信自然语言派活、身份绑定与消息幂等。232+55 测试、四包构建和真实后端隔离 GUI 全流程通过；真实坚果云/微信未调用。 | [HANDOVER_v0.71.md](HANDOVER_v0.71.md) |
| **v0.70** | 2026-12-01 | 核心流程复审整改：委托文书统一当事人/律师/费用事实源，封堵刑事/民事假事实，原子排他复制与失败回滚，生成后直接预览；准备单自动核对并生成真实依据，逐人官方匹配，保存后状态冻结，审批观察/登记分离。203+46 测试、生成器 Python 107/107、隔离 GUI 11 类场景、QuickLook 与官方固定/半风险不保存 smoke 通过。 | [HANDOVER_v0.70.md](HANDOVER_v0.70.md) |
| **v0.69** | 2026-12-01 | 刑事阅卷正式上线：左栏精确勾选 PDF、只读预检、OCR 子集确认、分批/取消/续阅与四份 MD；办案引擎支持停止/超时/断流终态；金助理接入真实选项、风险前期金额、默认叶慧如审批人；首页待复核/逾期口径、资料自动保存与通用批量管理。179+41 测试、四包构建、虚构案卷 E2E 与官方不保存字段回读通过。 | [HANDOVER_v0.69.md](HANDOVER_v0.69.md) |
| **v0.68** | 2026-12-01 | 旧版 `.doc` 纳入磁盘检索：`READ_EXT` 加 `.doc/.wps/.rtf`，`readLegacyWord` 用 macOS `textutil`（兜底 LibreOffice 转 `/tmp` 临时目录、用完清理，绝不写案卷目录）；每目录片段上限 12→18 避免 docx 挤掉 doc。验证：`追加财产线索清单.doc` 读出 662 字、针对性问答命中两个 doc 并读出保全措施/金额/案号；153+20 测试通过；实机出站用绑定凭据把模型基于起诉状生成的回答发到微信成功。PDF 按用户要求留到以后。 | [HANDOVER_v0.68.md](HANDOVER_v0.68.md) |
| **v0.67** | 2026-12-01 | 微信助理改为纯文件系统检索：不再查 `documents`/`document_pages`、也不依赖台账案件清单，直接从存储根附近按目录名定位案卷文件夹，只读遍历所有文本类文件（起诉状/身份证类加权）并由 `mammoth` 读正文；修掉短前缀误命中「黄伟康」目录与错误目录挤占片段上限两个坑；152+20 测试、纯磁盘端到端 51ms 命中起诉状、模型 1.3s 给出号码与出处。 | [HANDOVER_v0.67.md](HANDOVER_v0.67.md) |
| **v0.66** | 2026-12-01 | 微信助理补上案卷目录磁盘检索：此前只查台账 `documents`/`document_pages`，而黄伟俊案 29 个文件（含起诉状 docx）根本没登记，必然找不到；新增只读遍历（限 3 案/300 文件/12 读取）+ `mammoth` 提取 docx 正文，合并到模型材料；真实端到端验证 149ms 命中起诉状、模型 2.3s 直接给出身份证号与出处，152+20 测试通过。 | [HANDOVER_v0.66.md](HANDOVER_v0.66.md) |
| **v0.65** | 2026-12-01 | 案件总览新增民事／行政、刑事、常年法律顾问、非诉讼专项四类全部登记统计，点击卡片与类型筛选联动；案件卡片压缩留白、补充类别徽标，桌面三/四列与窄屏布局实测通过；151+20 测试通过。 | [HANDOVER_v0.65.md](HANDOVER_v0.65.md) |
| **v0.64** | 2026-12-01 | 微信助理彻底去掉「先锁定案件再回答」门禁：自然语言直接跨案件检索材料（正文片段 + 文件名线索，含未 OCR 扫描件）并交给模型作答，不再有 caseId/候选/澄清/冲突文案；检索词补短前缀解决「身份证号」vs「身份证」漏召回；151+20 测试、真实台账+真实模型端到端验证（2s 直接作答、无门禁文案）通过。 | [HANDOVER_v0.64.md](HANDOVER_v0.64.md) |
| **v0.63** | 2026-12-01 | 微信助理自然语言改由模型判定案件：删掉规则门禁（此前「黄伟俊」被「黄伟」误命中、反复回固定冲突文案，模型一次都没跑），改为「用户原话取词宽松召回 Top20 → 对话模型判定 caseId/澄清/今日 → dsh 带案件材料真正回答」，并校验幻觉 id、失败降级给候选；152+18 测试、真实模型调用验证（黄伟俊/张谢欢 4 句均正确定位并交给 Agent）通过，真实 dsh 回答待实机。 | [HANDOVER_v0.63.md](HANDOVER_v0.63.md) |
| **v0.62** | 2026-12-01 | 修复「新增文件夹检查」无入口（配置为空时永远打不开）：案件总览新增常驻「新增检查」按钮；「重新扫描」更名「核对同步」并明确只删失效登记、不动文件；前端构建与服务端资源哈希核对通过。 | [HANDOVER_v0.62.md](HANDOVER_v0.62.md) |
| **v0.61** | 2026-12-01 | 疑似误扫批量核查：只读审计按「嵌套在案件内／不纳入看板／已结案」分组（真实台账去重 521 件），案件总览新增「批量核查」弹窗，勾选+预览后批量移出平台（与单案同一套只删登记、物理文件夹零改动逻辑，来源记 bulk）；148 项测试通过。 | [HANDOVER_v0.61.md](HANDOVER_v0.61.md) |
| **v0.60** | 2026-12-01 | 单案「这不是案件」移出平台：只删平台登记与索引（级联待办/日志/会话），物理文件夹零改动、不写标记；排除清单防扫描收回，设置页可恢复登记/解除排除；替换旧「并非案件项目」；146 项测试与 3090 冒烟通过。 | [HANDOVER_v0.60.md](HANDOVER_v0.60.md) |
| **v0.59** | 2026-12-01 | 修复「选中案件文件夹却扫描不出来」：扫描根目录本身参与 AI 判定（含容器误判保护、根案件去重、relPath 兜底匹配），真实目录「样例仲裁案」端到端验证识别为仲裁案；140 项测试通过。 | [HANDOVER_v0.59.md](HANDOVER_v0.59.md) |
| **v0.58** | 2026-12-01 | 工作日志支持本机无密码署名与作者快照；一键／自然语言／MCP 导出客户版 Word 两列表格和 MQC JPG 时间轴，不含内部技术过程或律师姓名；137+18 测试、全量构建、真实 MQC 与隔离 GUI 导出验收通过。刑事阅卷详细 UI spec v2 同仓库发布，但功能未实施。 | [HANDOVER_v0.58.md](HANDOVER_v0.58.md) |
| **v0.57** | 2026-12-01 | 实机打通：关掉手机 VPN 后扫码绑定成功（「网络错误」根因是代理拦截微信 liteapp）、消息往返全链路跑通；新增自然语言询问——从句子定位案件后复用 `runAgentTurn` 真正回答，多命中/无命中给候选提示、不设默认案件，并补受理提示与重启状态修正；133+17 测试、全量构建通过，真实 Agent 回答待复测。 | [HANDOVER_v0.57.md](HANDOVER_v0.57.md) |
| **v0.56** | 2026-12-01 | 修复微信助理扫码：定位为把轮询 token `qrcode` 误画成二维码（微信只显示一串字符），改为用官方 `qrcode_img_content`（微信 liteapp 链接）生成，并补重启后扫码轮询恢复、PNG 禁缓存与字节级回归；131+17 测试、全量构建与 3090 实证通过，真机扫码待复测。 | [HANDOVER_v0.56.md](HANDOVER_v0.56.md) |
| **v0.55** | 2026-11-30 | 落地微信助理（方案 A）：微信 ClawBot / iLink 出站长轮询内嵌 server，零依赖协议客户端 + 本机私有凭证文件；设置页「本机环境」新增扫码绑定卡片，自包含指令白名单（查询／链接归档／起草受理）、摘要回执与工作台内最近结果；130+17 测试、全量构建与 3090 重启后端点自检通过，真机扫码待用户验证。 | [HANDOVER_v0.55.md](HANDOVER_v0.55.md) |
| **v0.54** | 2026-11-30 | 单案中间工作区减法重构：默认「办案」，办案／待办／日志／案件资料改为真实互斥页签，移除主功能折叠与长页面定位；统一常用工作和发送行为，收材料与仅引用入口分明；消息、归档卡和案件资料编辑全面精简；118+17 测试、全量构建与实际页面只读验收通过。 | [HANDOVER_v0.54.md](HANDOVER_v0.54.md) |
| **v0.53** | 2026-11-30 | P0 修复：本地/内网模型经 litigation-local 路由统一接入 dsh 内核（自动压缩/会话持久化按真实 256k 窗口生效），顺带修复重启后 dsh 会话静默丢失与工具轨迹丢失两个潜伏 Bug；同版并入第二组修复：拖入对话框改为仅引用外部文件（不复制／不解析／不入库）、归档卡新增始终可见的撤销收录与完整回滚、补齐 pdfjs wasm 解码器修复扫描 PDF 预览文字层丢失；118+15 测试与独立浏览器 E2E 验收通过。 | [HANDOVER_v0.53.md](HANDOVER_v0.53.md) |
| **v0.52** | 2026-11-30 | 首页「未来事项」展示全部已登记的远期待办，按日期和时间排列。 | [HANDOVER_v0.52.md](HANDOVER_v0.52.md) |
| **v0.51** | 2026-11-30 | 单案自然语言触发庭前准备，按当前案件提炼争议、证据和补证事项。完成工作流审查和隔离性能基线。 | [HANDOVER_v0.51.md](HANDOVER_v0.51.md) |
| **v0.50** | 2026-11-30 | 修复待办删除与同庭期重导。PDF 转 MD 限定到选中文件夹和勾选文件。案件详情置顶，新增案内办案日志及首页自然语言归档 skill。 | [HANDOVER_v0.50.md](HANDOVER_v0.50.md) |
| **v0.49** | 2026-11-30 | 待办支持修改与二次确认删除，重复表格导入按同案同庭期去重且同步保留人工修改／删除；添加案件退出后清空候选、指定目录可选自动增量检查、文件夹按创建时间最新在前；96+7 测试与连续两轮隔离 GUI 验收通过。 | [HANDOVER_v0.49.md](HANDOVER_v0.49.md) |
| **v0.48** | 2026-11-30 | 金助理立案全链路稳定性修复：结构化准备单与金额分、案件断点恢复、唯一私有台账、关联回执与明确未执行恢复、利冲／查重真实结果核验、多 CDP 提示框防崩溃；92+7 测试与八类隔离场景通过，并以虚构测试当事人真实完成保存、申请和独立回查（审批中）。 | [HANDOVER_v0.48.md](HANDOVER_v0.48.md) |
| **v0.47** | 2026-11-29 | 三步立案向导：勾选律师一键生成委托手续（10份模板职务扩展：律师/实习律师；归档进骨架「01_委托合同与授权委托书」+保存位置可选拍板）与金助理立案准备单（本地台账+真实冲突检索/查重+托管浏览器自动登录与CDP长驻复用）；既有案件只读联调至草稿，未正式提交新案；84+3 项测试通过。 | [HANDOVER_v0.47.md](HANDOVER_v0.47.md) |
| **v0.46** | 2026-11-29 | 根治案件状态切换物理挪动案卷目录（破坏坚果云同步）：状态改为纯标签（数据库+根目录描述文件），全仓穷举核查确认无同类行为；81+3 项测试通过，942 案无一被挪。 | [HANDOVER_v0.46.md](HANDOVER_v0.46.md) |
| **v0.45** | 2026-11-29 | 根治 942 案 FD 过载导致的 `spawn EBADF` 报错（目录监听改按需 LRU 上限 24）并修复访达打开、确保免填办结生效、新增左栏「PDF转MD」增量 MinerU OCR（独立子目录+日志）及总控 `.json/.xlsx/.csv` 开庭与保全排期同步；81+3 项测试与 3090 实测通过。 | [HANDOVER_v0.45.md](HANDOVER_v0.45.md) |
| **v0.44** | 2026-11-29 | 7 项Bug修复与减法精简：首页新增「重新扫描」清理失效目录、修复下拉箭头贴边与单人承办人输入筛选、新增「准备立案」状态、Word 字体置左不折叠、一键免填办结、删除「登记保全到期」框与「案件成果」栏；78+3 项测试通过。 | [HANDOVER_v0.44.md](HANDOVER_v0.44.md) |
| **v0.43** | 2026-11-29 | 第一阶段减法瘦身与目录器升级：移除待回复入口及多处重复输入/弹窗，收敛设置页为 2 Tab，支持选择目录与案卷内新建文件夹、「收材料」优先归入真实子目录；77+3 项测试与全仓构建通过。 | [HANDOVER_v0.43.md](HANDOVER_v0.43.md) |
| **v0.42** | 2026-11-29 | Word 快速预览增加 ZIP 校验、嵌套 run 展平、图片内联与懒加载；编辑器纸张和工具栏美化，保留备份写回；80 项测试及真实 DOCX 保存验收通过。 | [HANDOVER_v0.42.md](HANDOVER_v0.42.md) |
| **v0.41** | 2026-11-29 | 默认工作台合并遗留／今日／30 天与自适应案件卡片，单案四页签同页化，PDF 连续滚动，名称可改，收件入口收敛；77 项测试及隔离验收通过。 | [HANDOVER_v0.41.md](HANDOVER_v0.41.md) |
| **v0.40** | 2026-11-29 | 修复 Kimi 预览重复启动后端导致的 3090 端口冲突：健康后端自动复用，7100 与正式服务共存实测通过；76 项测试通过。 | [HANDOVER_v0.40.md](HANDOVER_v0.40.md) |
| **v0.39** | 2026-11-29 | 本地台账初始化、安全备份迁移、案件索引与摘要、保全 30／15／7／1 天提醒及续封派生；界面减法，76 项测试、隔离与正式 509 案验收通过。 | [HANDOVER_v0.39.md](HANDOVER_v0.39.md) |
| **v0.38** | 2026-11-29 | 同步业务总控 3 条开庭节点：目录优先、唯一案号兜底、现有卷宗登记、稳定 operationId 去重与改期更新；71 项测试和今日总控页面验收通过。 | [HANDOVER_v0.38.md](HANDOVER_v0.38.md) |
| **v0.37** | 2026-11-29 | 右栏收敛为纯预览＋轻量编辑：取消预览视觉识读、移除 OCR 入口，支持 DOCX／DOC／MD／TXT 编辑与备份；68 项测试及约 710 ms 扫描 PDF 预览验收通过。 | [HANDOVER_v0.37.md](HANDOVER_v0.37.md) |
| **v0.36** | 2026-11-29 | 修复首次文件登记与预览无反馈：加载状态、重复点击防护、按类型报错及 DOCX／PDF 渲染提示；66 项测试和隔离画布验收通过。 | [HANDOVER_v0.36.md](HANDOVER_v0.36.md) |
| **v0.35** | 2026-11-29 | Word 下拉新增仿宋并补齐 eastAsia；案件状态新增“并非案件项目”，生成可逆 MD 标识且恢复不删材料；66 项测试及真实保存、恢复验收通过。 | [HANDOVER_v0.35.md](HANDOVER_v0.35.md) |
| **v0.34** | 2026-11-29 | 以约 137 MB 的 SuperDoc 替换 ONLYOFFICE，完成中文加粗、表格、图片、页眉页脚、分页、备份回写及 LibreOffice 验收；删除约 8.03 GB 旧镜像，65 项测试通过。 | [HANDOVER_v0.34.md](HANDOVER_v0.34.md) |
| **v0.33** | 2026-11-29 | 清理聊天、按钮、菜单、页签与提示中的近黑色块，统一连越红主操作和浅红选中态；64 项测试、全仓构建及隔离页面验收通过。 | [HANDOVER_v0.33.md](HANDOVER_v0.33.md) |
| **v0.32** | 2026-11-29 | 右侧预览默认收起，点击材料／证据／成果按需展开；中间工作区实测从约 698 px 扩至 1404 px，并完成源码、依赖和 Docker 体积核算。 | [HANDOVER_v0.32.md](HANDOVER_v0.32.md) |
| **v0.31** | 2026-11-29 | 部署 ONLYOFFICE 8.0.1 完整 Word 实时编辑器，JWT、保存回调、原件备份与索引回写全链路实测通过；64 项测试及工作台嵌入验收通过。 | [HANDOVER_v0.31.md](HANDOVER_v0.31.md) |
| **v0.30** | 2026-11-29 | 未登记 PDF 直接进入右侧画布预览，统一文件打开方式菜单；查明 AutoClaw 完整编辑器为 ONLYOFFICE Document Server，63 项测试与 PDF 画布验收通过。 | [HANDOVER_v0.30.md](HANDOVER_v0.30.md) |
| **v0.29** | 2026-11-29 | 未登记 Word 直接进入右侧预览并支持 DOCX 正文编辑、自动备份与索引回写；新增误收录软排除与恢复，62 项测试及隔离浏览器验收通过。 | [HANDOVER_v0.29.md](HANDOVER_v0.29.md) |
| **v0.28** | 2026-11-28 | 左栏改为真实磁盘文件管理器；概况编辑同步案件摘要；新增在办／结案待归档／已归档三态与安全目录移动；底部三行输入、＋及图片拖入，61 项测试与真实文件验收通过。 | [HANDOVER_v0.28.md](HANDOVER_v0.28.md) |
| **v0.27** | 2026-11-28 | 材料与待复核数字改为可点击入口；新增民事／行政、刑事、常法、专项非诉卡片及承办人筛选；参考业务总控只读 canonical 承办律师，60 项测试与隔离点击验收通过。 | [HANDOVER_v0.27.md](HANDOVER_v0.27.md) |
| **v0.26** | 2026-11-28 | 案卷目录顶部新增打开文件夹；概况从已解析材料或本地原文件自动补齐且不覆盖人工字段；概况输入框置底；修复新环境律所预设被 DeepSeek 环境变量污染，58 项测试与真实千问提取通过。 | [HANDOVER_v0.26.md](HANDOVER_v0.26.md) |
| **v0.25** | 2026-11-28 | 修复发布标题误取提交信息：工作流显式拉取注解标签对象，发布正文剥离「待发布」标记。 | [HANDOVER_v0.25.md](HANDOVER_v0.25.md) |
| **v0.24** | 2026-11-28 | Releases 发布说明升级为「本版完整正文 + 全量历史版本索引」，已存在的 Release 也会被 `gh release edit` 刷新，标题统一清洗为 `vX.Y 中文摘要`。 | [HANDOVER_v0.24.md](HANDOVER_v0.24.md) |
| **v0.23** | 2026-11-28 | 修复 GitHub Releases 自动发布工作流 YAML 截断（v0.18 起全部失败）；补提交 fsevents 锁文件、删除案件释放监听、清理启动脚本旧品牌与证据清单日期时区，并修正文档版本索引。 | [HANDOVER_v0.23.md](HANDOVER_v0.23.md) |
| **v0.22** | 2026-11-28 | 选目录改用工作台内置窗口，告别访达弹窗卡顿；「添加文件夹」支持复选框跨目录一次勾选多个同步文件夹。 | [HANDOVER_v0.22.md](HANDOVER_v0.22.md) |
| **v0.21** | 2026-11-28 | 修复 942 案件登记后 EMFILE 崩溃/挂死：改用 fsevents 原生递归监听（fd 36）、启动脚本抬高手动上限、watcher 错误捕获。 | [HANDOVER_v0.21.md](HANDOVER_v0.21.md) |
| **v0.20** | 2026-11-28 | 扫描支持添加多个文件夹合并排查（多个坚果云同步目录），目录名含"结案"自动归类已结案（徽标、登记阶段、报告标注）。 | [HANDOVER_v0.20.md](HANDOVER_v0.20.md) |
| **v0.19** | 2026-11-28 | 一键扫描新增「全盘扫描」：自动排查所有用户目录与外挂磁盘，穿透坚果云 .symlinks 隐藏目录、解析软链、跳过系统目录并防循环。 | [HANDOVER_v0.19.md](HANDOVER_v0.19.md) |
| **v0.18** | 2026-11-28 | 一键扫描「选择文件夹」点击弹 macOS 原生访达选目录窗口，取消或不可用自动降级内置浏览；修复运行中旧服务无目录接口导致的整体不可用。 | [HANDOVER_v0.18.md](HANDOVER_v0.18.md) |
| **v0.17** | 2026-11-28 | 本地目录选择、收件与庭期联办、待回复跟进、共用节点台账及证据目录生成。 | [HANDOVER_v0.17.md](HANDOVER_v0.17.md) |
| **v0.16** | 2026-11-28 | 新增「一键扫描案件」功能：纯 AI（Qwen / 对话模型）递归穿透本地子目录，识别嵌套独立子项目并精准区分民事、刑事、常年顾问、专项非诉四大类别，支持 SSE 实时统计、报告导出与无侵入登记；全仓构建及 44/44 测试通过。 | [HANDOVER_v0.16.md](HANDOVER_v0.16.md) |
| **v0.1** | 2026-11-27 | 初版 MVP 完整交付：项目开发思路、6 大诉讼目录双轨存储、DeepSeek Harness (`dsh`) + 独立法律 MCP、Pro 4000 MinerU 4.2.3 远程 OCR、三栏工作台、全部案件总览页、左侧目录直接拖入外部文件、跨案智能投递（传票案号/当事人自动匹配与一键建案）及全部已验证项与避坑指南。 | [HANDOVER_v0.1.md](HANDOVER_v0.1.md) |
| **v0.2** | 2026-11-27 | 工作台整改与同期品牌 UI 整合：连越品牌视觉、模型与隐私二级设置、文本/视觉独立适配、真实证据定位、跨案归档防错、节点与任务闭环、今日总控与单案页签、11 项自动化测试、隔离端到端验证及本机只读文件盘点。 | [HANDOVER_v0.2.md](HANDOVER_v0.2.md) |
| **v0.3** | 2026-11-27 | 第一性原理下的减法式整改：导航收敛为今日/案件/收件箱，收件统一先识别后确认，隐藏 Skill 与模型术语，单案改为概况/办案/节点/成果，新增成果页与空证据防呆，完成构建、测试及隔离浏览器验收。 | [HANDOVER_v0.3.md](HANDOVER_v0.3.md) |
| **v0.4** | 2026-11-28 | 轻量极简桌面 UI 与品牌纠正：安装项目级 ui-ux-pro-max，顶栏改白底，Logo 仅用红色图形加指定名称，今日统计与案件总览改为轻量数据栏和列表，单案目录改浅红选中态；全量构建、11 项测试与隔离桌面验收通过。 | [HANDOVER_v0.4.md](HANDOVER_v0.4.md) |
| **v0.5** | 2026-11-28 | 新增律所 Qwen 内网／外网预设与独立个人 Key，显式 medium 思考和 16384 最大输出，统一真实模型请求；全量构建、21 项测试、隔离设置验证及外网文本／流式工具调用通过，内网空响应与图片未识别列为遗留问题。 | [HANDOVER_v0.5.md](HANDOVER_v0.5.md) |
| **v0.6** | 2026-11-28 | 自然语言事务办理：收件箱一键清空、案件关键词搜索、节点候选确认、统一指令自动区分节点/成果/办案；17 项测试及隔离浏览器点击验收通过。 | [HANDOVER_v0.6.md](HANDOVER_v0.6.md) |
| **v0.7** | 2026-11-28 | 千问真实案卷全量实测：重启并启用 Qwen 外网，审计 705 个现存案件；382 成功、323 个扫描件 OCR 失败、87 个范围待核；修复视觉假成功、熔断、断点去重与超时并发，22 项测试通过。 | [HANDOVER_v0.7.md](HANDOVER_v0.7.md) |
| **v0.8** | 2026-11-28 | 千问多模态根因定位与修复：确认模型可识别图片，律所视觉切换至 Responses `input_image` + `detail: auto`；真实图片正文验收、23 项测试及正式服务重启通过，扫描 PDF 边界单独保留。 | [HANDOVER_v0.8.md](HANDOVER_v0.8.md) |
| **v0.9** | 2026-11-28 | 复核 MinerU HTTP MCP 与 Bearer 配置，确认客户端、URL 和个人 Key 均符合给定方式；合成 PDF 在 standard／flash 均上传提交成功、Worker 返回上游 Key 错误，定位至部署侧权限或上游配置。 | [HANDOVER_v0.9.md](HANDOVER_v0.9.md) |
| **v0.10** | 2026-11-28 | 品牌名称全量由“连月”更正为“连越”（`TopBar.tsx`、`index.html`、根 `README.md` 及前端重构建），并完成前后端全量功能缺陷排查与分级清单梳理（P0 4 项、P1 6 项、P2 若干）。 | [HANDOVER_v0.10.md](HANDOVER_v0.10.md) |
| **v0.11** | 2026-11-28 | MinerU 可用性修复：以同 Key 直连 `/ocr` 实测确认个人 Key 有效，客户端新增 MCP 上游鉴权失败后的 REST 自动备用通道及 ZIP Markdown 提取；27 项测试、全量构建和合成 PDF 全链路验收通过，原 MCP Worker 故障仍如实保留。 | [HANDOVER_v0.11.md](HANDOVER_v0.11.md) |
| **v0.12** | 2026-11-28 | 分 4 批完成全部 4 项 P0 与 6 项 P1 缺陷修复（DSH 隐私硬拦截与多轮记忆、日期与指令防劫持、Word 哈希缓存、1 页 PDF/Word 跳页、设置重置、收件箱防误建及总控精准跳转），补齐测试至 35/35 全通过。 | [HANDOVER_v0.12.md](HANDOVER_v0.12.md) |
| **v0.13** | 2026-11-28 | 完善 GitHub 版本可观测性：新增根目录 `CHANGELOG.md` 与 `README.md` 入口、约定 `AGENTS.md` 中文版本号提交与打标规范，并补齐推送 `v0.9`～`v0.13` 全部版本标签。 | [HANDOVER_v0.13.md](HANDOVER_v0.13.md) |
| **v0.14** | 2026-11-28 | 仓库主页直接展示全量 14 个版本的 Release 记录表，并新增 `.github/workflows/auto-release.yml` 自动为推送的 `v*` 标签生成 GitHub Releases（含回填 `v0.9`～`v0.14`）。 | [HANDOVER_v0.14.md](HANDOVER_v0.14.md) |
| **v0.15** | 2026-11-28 | 设置页 API Key 醒目置顶并自动沿用至视觉与 OCR，案件总览放大拖入材料窗口，扫描 PDF 默认由视觉模型识读前两页给出归档建议（不强制整份 OCR）；全仓构建及 39/39 测试通过。 | [HANDOVER_v0.15.md](HANDOVER_v0.15.md) |

## 新版交接文档编写模板（后续 Agent 请遵循）

新建 `HANDOVER_v0.X.md` 时，建议包含以下章节：
1. **本轮改动目标与设计思路**（为什么这么改、做了哪些取舍）
2. **变更模块与文件清单**（新增/修改/删除的核心文件及职责）
3. **接口 / 数据结构 / 配置变更**（如 DB 表、API、环境变量、Skill 协议变化）
4. **验证记录**（列出实际跑过的编译、接口、端到端验证命令与结果）
5. **新发现的坑或约束**（更新需后续注意的边界问题）
6. **遗留待办与下一轮优先级建议**
