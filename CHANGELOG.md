# 更新日志（CHANGELOG）

本项目按版本号递增记录每次功能迭代、缺陷修复与架构调整。

> 说明：`v0.1`～`v0.9` 在本地完成研发后于 **2026-11-28** 首次打包入库（对应初始提交 `12ee06d`，标签 `v0.9`），未拆分为逐版 Git 提交，其完整过程见各版交接文档；从 `v0.10` 起每次改动均保留独立 Git 提交与版本标签。

---

## 未发布（WIP）— B 侧模块 4/5/6/7 整合（待验收，不属正式版本）

- **2026-12-25 增量接入 main v0.162（merge `1055c13`，第一父 `7bc2868`，第二父 `a87f653`）**：在 v0.160 基础上并入 main v0.161–v0.162（48 文件，+4,703/-115；v0.161 五类文件夹标记/`_案件标识.md`/反向安全改名/能力凭证协作，v0.162 阿里云 10443 试点/pro6000d 纯哈希鉴权/单次填 Key 联动）。冲突仅 `CHANGELOG.md`、`docs/handover/README.md`，按双方新增并存解决；`README.md`、`apps/server/src/kinglexService.ts`、`apps/web/src/components/CaseIntakeWizard.tsx`、`packages/shared/src/types.ts` 自动合并。`pnpm build` exit 0；`pnpm test:all` exit 0（Server **801/801**、Web **282/282**、Collab **29/29**、MCP **4/4**、Python 141/141、执行计算 1/1、module7 PASS）；B `case-fact-workbench` **175 tests OK**、边界 **PASS=6 SKIP=3 FAIL=0**、reader **14 tests OK**；模块 4 A3 Chrome **29/29**、模块 5 向导 Chrome **4/4**、隐藏入口/深链冒烟 **PASS**（pageerror=0）。已普通推送 `origin/integration/b-side-on-v0.147` 更新 PR #11，未推 main、未打 tag、未重启 3090。详见 [交接](docs/handover/HANDOVER_NEXT_CHAT_2026-12-25_V0162.md)。

- **2026-12-24 晚增量接入 main v0.160（merge `7c8b6e2`，第一父 `ce74d9e`，第二父 `7422a11`）**：在 v0.155 基础上并入 main v0.156–v0.160（135 文件，+19,381/-715；v0.156 阿里云团队协作/日志备份基础，v0.157 Linux/NFC 与 Python 依赖，v0.158–v0.159 sessionStorage/Node 22 测试兼容，v0.160 公共 CI 边界）。冲突仅 `CHANGELOG.md`、`docs/handover/README.md`，按双方新增并存解决；`README.md`、`package.json`、`packages/shared/src/types.ts` 自动合并。`pnpm install --frozen-lockfile`（补齐 collab-server 与 embedded-postgres）exit 0；`pnpm build` exit 0；`pnpm test:all` exit 0（Server **795/795**、Web **282/282**、Collab **28/28**、MCP **4/4**、Python 141/141、执行计算 1/1、module7 PASS）；B `case-fact-workbench` **175 tests OK**、边界 **PASS=6 SKIP=3 FAIL=0**、reader **14 tests OK**；模块 4 A3 Chrome **29/29**、模块 5 向导 Chrome **4/4**、隐藏入口/深链冒烟 **PASS**（pageerror=0）。已普通推送 `origin/integration/b-side-on-v0.147`，未推 main、未打 tag、未重启 3090。详见 [交接](docs/handover/HANDOVER_NEXT_CHAT_2026-12-24_V0160.md)。

- 在 v0.147（`b566914`）基础上并入 B 侧未验收改动：模块 4 合同审查（真修订痕迹、full-fix、临时项目转正）、模块 5 模板留痕治理与《诉讼风险告知书》、模块 6 事实梳理/OCR/复核封存导出/来源引用、模块 7 参考包与门禁、验收脚本与口径文档。
- **2026-12-24 接入 main v0.155（merge `56b42ca`，并入 `73ff3a0`）**：解决 4 个冲突（CHANGELOG、handover README、shared types、TodayDashboard；双方新增并存）；合并 main v0.148–v0.155 的模块 7/3、线程一致性、万能输入与日程待办、微信 PDF 附件、首页月历/均衡布局。合并后 `pnpm build` exit 0；`pnpm test:all` exit 0（Server **751/751**、Web **266/266**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B 侧 `case-fact-workbench` **174 tests OK**；真 Chrome 首页新布局、隐藏 `&caseId=WB-K17` 通过；模块 4 A3 剩余场景 E2E **29/29**、模块 5 委托手续向导 E2E **4/4** 通过。新增 B 侧入口预配置候选 `home-more-tools`（首页「更多工具」可选菜单项，默认未传入、无可见入口，`8832fef`）。未 push、未打 tag、未重启 3090。详见 [main v0.155 评估](docs/architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md) 与 [入口预配置](docs/architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。
- **2026-12-24 独立子智能体复审与 bug 修复**：3 个只读独立复审确认 2 Important + 若干 Minor 并全部处置。修复：① `42f335e` 模块 5 草稿恢复保留 `secondInstanceFee`（`FilingDraft.secondInstanceFeeCents` 贯通 shared 构造/服务端 parse/向导序列化与回填，新增草稿往返测试）；非民事固定收费传入该字段时服务端拒绝（补刑事/常法拒绝测试）；② `ef85ae1` 服务地址归一化只改 `pathname`（不再污染 query/hash，补用例）；启用 `onOpenCaseFactWorkbench` 后自动隐藏 `case-fact-entry-hint`；③ `03187c9` B 默认数据目录改为 `~/.litigation-harness/case-fact-workbench/`，不再回退仓库 `var/`；④ 其余文档/测试口径修正（`workbench_case_id` 映射说明、旧 README 许可/vendor 测试路径、评估状态/位置）。复审记录 [INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md](docs/acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)。**修复后复跑**：`pnpm build` exit 0；`pnpm test:all` exit 0（Server **752/752**、Web **267/267**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B 侧 **175 tests OK**；模块 4 A3 **29/29**、模块 5 向导 **4/4**。未 push、未打 tag、未重启 3090。
- 原 WIP 交接：[HANDOVER_WIP_2026-12-20.md](docs/handover/HANDOVER_WIP_2026-12-20.md)、[VERSION_NOTES_WIP_2026-12-20.md](docs/handover/VERSION_NOTES_WIP_2026-12-20.md)；B 侧旧 v0.139–v0.147 交接存档：[docs/handover/b-side-wip/README.md](docs/handover/b-side-wip/README.md)。
- 整合提交 `f3a8e06`（第一父 `b566914`，第二父 `113290b`）：`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 633/633、Web 123/123、MCP 4/4、Python 141 + 执行计算 1/1、module7 PASS）；隔离合成 UI 走查合同 9/9、事实 4/4。详见 [整合交接](docs/handover/HANDOVER_INTEGRATION_2026-12-21.md) 与 [验收证据](docs/acceptance/2026-12-21/README.md)。
- 2026-12-21 模块 4 合同审查加固（远端基线锁定不动）：启动中断遗留的 `running` 审查明确收口为 `failed`；失败审查/无成功成果的临时项目不得转正，且不提前复制文件或建案；`new_retainer` 异名重试拒绝；历史记录点击不再二次请求、上传成功后清空文件输入。**清洁版按用户确认修正为修订版的对应终稿：在修订版基础上接受全部修订并去除全部批注，无 `w:ins`/`w:del`/批注锚点，关闭修订跟踪；修订版仍保留真实修订痕迹与批注**（技能 `docx_redliner.py`/`wps_compat.py`、测试与界面 tooltip 同步）。复核加固补上 generic Part 的脚注/尾注/术语表接受、`delText`/`delInstrText` 显式移除与 WordprocessingML 命名空间限定，并修掉源文档被跟踪删除表格行/单元格时的清洁版 F03 误报。服务端 635/635（+2）、Web 124/124（+1，新增 contractReviewEntry 单测）、MCP 4/4、Python 141+1、module7 PASS；技能定向 test_wps 12/12、test_docx_redliner 22/22（+4）；隔离合成 UI 走查 11/11：修订版 w:ins=5/w:del=1/批注=5，清洁版无修订无批注且与修订版可见文本一致，表格/页眉/页脚两版均保留。详见 [模块 4 交接](docs/handover/HANDOVER_M4_2026-12-21.md) 与 [模块 4 验收记录](docs/acceptance/2026-12-21/MODULE4_CONTRACT_REVIEW.md)。
- 2026-12-21 模块 4 真实公开合同样本实跑与入口补齐：联网取 3 份买卖 + 3 份借款公开范本（法律快车 HTML、人民银行公开 PDF 转存 DOCX，无真实个人信息），隔离库真实 Chrome 逐份上传→真修订版/清洁版/底稿→下载核验→转正，**6/6 succeeded**（既有常法案件收 5 份，新建 retainer 容器收 1 份）；浏览器走查 **55/55 项通过、console/pageerror=0**；曾按 B 侧方案 B 尝试补首页快捷拖入卡片（TopBar 主入口原有）并加 `contractReviewEntry.ts` 校验 + 单测，Web 测试 123→124；**用户 15:40 明确该位置暂不显示、不是 B 侧定的，待定位置（已隐藏入口，只留提示）**。`pnpm build` exit 0、`pnpm test:all` exit 0（**635/124/4/141+1/module7 PASS**）。详见 [真实样本验收报告](docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md) 与 [清理待确认清单](docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md)。
- 2026-12-21 16:29 用户复核：指出「未审查权利、义务条款，违约责任条款的可操作性，而且填入内容的位置也有问题」；三项未返工、阻断验收。已形成交接与版本说明：[HANDOVER_M4_2026-12-21.md](docs/handover/HANDOVER_M4_2026-12-21.md) §九、[VERSION_NOTES_M4_2026-12-21.md](docs/handover/VERSION_NOTES_M4_2026-12-21.md)；并披露审查思路/判断标准。[MODULE4_REAL_SAMPLES_REVIEW_BASIS.md](docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REVIEW_BASIS.md)
- 2026-12-21 17:xx 三项阻断缺口返工：新增独立权利义务审查与违约责任可操作性审查（`clause_reviews.py`，每项固定检查点、证据位置/引文/指纹、标准、缺口、建议、是否写回；**同时列出不履行/履行不符的法定后果，未约定不等于无责任，法条均待核验**）；报告单列审查范围/未审项和独立审查章节；append 计划带锚点，追加条款锚定签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”前，支持正文同段签名拆分与锚点指纹拒绝。`pnpm build` exit 0、`pnpm test:all` exit 0（635/124/4/141+1/module7 PASS）；技能定向 45/45（test_clause_reviews 7、test_docx_redliner 26、test_wps 12），test_rules 33/34（1 既有 macOS 路径断言）；隔离 3222 重跑同一 6 份 72/72、console/pageerror=0；6/6 底稿两项清单与法定后果齐、6/6 成功追加均在签名/说明前。证据：[MODULE4_THREE_GAPS_REPORT_2026-12-21.md](docs/acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md)、`module4-three-gaps-ui-report.json`、`module4-three-gaps-manifest.json`。仍未做 Word/WPS 桌面与真实已签合同验收，不称完整验收；未推送/未合并/未动 tag/未重启 3090。
- 2026-12-21 22:xx 补充检索合同条款范本与写法（仅文档）：新增 [CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md](docs/architecture/CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md)，汇总市场监管总局 2024/2025 官方范本、法院白皮书、最高法合同编通则解释、银行借款公式与全国律协指引，形成义务卡、交付验收/付款/违约/通知骨架和 8 问自测；未改代码/评分/写回。
- 2026-12-21 23:xx S1 合成参数写回测试：按用户说明“空白属于测试场景”，新增 [m4_test_fill_s1.py](scripts/acceptance/m4_test_fill_s1.py)，生成 TEST-* 测试填充稿和已核对计划（原公开样本 SHA 不变）。原 S1 的 6 项 skipped 全部落地为 3 条替换（违约/责任上限/付款）+3 条追加（保密/期限/转让限制）；连同原有 excessive_exemption 替换与 A1/A3/A4/A5 追加，测试输出 `applied=4/appended=7/skipped=0`，修订版 w:ins=11/w:del=4/批注=11，清洁版无修订、无批注、无待填空格且文本一致。证据：[S1_TEST_FILL_REPORT_2026-12-21.md](docs/acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md)、[s1-test-fill](docs/acceptance/2026-12-21/s1-test-fill/)。仅本地技能测试，不表示生产 UI 参数补全或真实交易；未推送/未合并/未重启3090。
- 2026-12-21 23:xx 新对话接手：新增 [HANDOVER_NEXT_CHAT_M4_2026-12-21.md](docs/handover/HANDOVER_NEXT_CHAT_M4_2026-12-21.md)，汇总当前提交、已验证结果、未闭事项、下一步建议、证据索引与本机 pnpm/Python 运行注意。
- **2026-12-22 模块 4 合同审查职责重构（LLM 主审 + Skill 校验写回，WIP）**：用户指出原模块 4 过于机械化、须区分 LLM 自主完成与 Skill 配合 LLM，并由 skill 引导 LLM。核验原服务只 spawn 规则脚本、无模型调用；`clause_reviews` 仍正则启发式。新增技能 `references/llm_review_protocol.md`（五阶段主审协议+严格 JSON）、`scripts/llm_review.py`（`prompt` 给模型真实正文块；`review` 校验逐字唯一引文、完整可编辑句段、占位符、action/edit 一致、重叠、立场、问题引用等；错误反馈模型重答；校验后复用真实修订/清洁版写回回读）、`scripts/llm_report_writer.py` 分层报告；`SKILL.md` 改以 LLM 主审为第一能力，规则降为辅助/兼容；服务端新增 `llmReviewer.ts` 复用 `modelProvider`（隐私门禁不变），默认 `reviewEngine='llm'`，最多 3 次校验反馈；模型不可用 503 不建临时项目、不退回规则；仅追加不强迫 `w:del`，无需修改/仅提示只交底稿不伪造 DOCX；显式 `rules` 保留旧路径。前端/共享新增来源标注与仅意见结论提示。`pnpm build` exit 0；`pnpm test:all` 分项服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 **PASS**；技能定向 **56/56 OK**（新 `test_llm_review` 11 + clause 7 + docx 26 + wps 12），`skill_selftest` errors=0；`test_rules` 33/34（既有 macOS 路径断言）。**模型调用均为测试桩，未做真实模型实跑、真实 Chrome 走查、Word/WPS 桌面、真实合同或律师复核；旧规则验收数字不作 LLM 路径验收。** 详见 [职责边界与实现](docs/architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[新接手交接](docs/handover/HANDOVER_NEXT_CHAT_M4_2026-12-22.md)。未推送/未合并/未动 tag/未重启 3090/未删临时目录。
- **2026-12-22 模块 4 方法论整合（WIP）**：按用户要求将《合同审查：思维体系方法与实施路径》（《完美的合同（第四版）》方法提炼）融入技能。新增技能自有 `references/review_methodology.md`（交易目的/反向诉讼/四模块/八轴/内五外五/三比对/七问/假设—处置/四项验收/修订五层/A-B-C/三换位/总体意见），`llm_review.py prompt` 将协议 `llm-review/1.1` + 方法手册 + 真实正文块一起交给模型。输出新增八轴定性、四模块、履约链、优先级红/橙/黄/蓝、模块/问题性质/意见类型/比对视角、主证据+关联条款引文、A/B/C 方案、三视角自检、结构化下一步；报告/UI 分层展示，UI 标签显示优先级/模块/性质/下一步。新增门禁：结构必填；红/橙至少两档方案；红+legality 须候选依据；红/橙不得 no_change；红仅 fix_before_signing；橙无红不得 sign_as_is；related_quotes 逐字唯一但不定编辑目标；失败反馈模型重答。`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 **PASS**）；技能整组 **59/59 OK**（`test_llm_review` 14/14、clause 7、docx 26、wps 12），skill_selftest errors=0。**全部模型调用仍为桩，真实模型输出质量/拒绝率/延迟、真实 Chrome/Word/WPS/真实合同/律师复核均未做**；不将规则或清单命中当审查结论，不称完整验收。详见 [职责边界 §八](docs/architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[HANDOVER_M4 §十五](docs/handover/HANDOVER_M4_2026-12-21.md)。未推送/合并/tag/3090 重启/删除临时目录。
- **2026-12-22 模块 4 内部报告与合同修订通道分离（WIP）**：按用户指出“方法论多为内部分析报告，不能写入合同修订稿”，协议升至 `llm-review/1.2`，明确 `contract_understanding`/八轴/四模块/推理/风险分级/约定与法定后果/候选法条/A-B-C/复核/追问/下一步/修订理由只进入独立内部底稿；只有 `edits[].revised` 的规范条款正文进入 DOCX，A/B/C 的 fallback/bottom_line 永远只是内部备选。新增 `_contract_text_leaks` 门禁拒绝 revised 中报告标签/Markdown/finding 编号/风险分级/方法论字段/评述式论证并反馈模型；LLM 修订版批注最小化为定位/来源/待核验提示（不再复制法条、建议、分级、方案），清洁版保持纯合同文本；报告各节/下载标签/UI 说明同步。技能整组 **61/61 OK**（`test_llm_review` 16 + clause 7 + docx 26 + wps 12），Node LLM 桩测试 **7/7** 增强 DOCX 正文/批注无内部分析断言；`pnpm build` exit 0、`pnpm test:all` exit 0（服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 PASS）。仍全部模型为桩，门禁只拦截明显串层，语义分离仍须真实模型实测与律师验收；未推送/合并/tag/3090 重启/删临时目录。详见 [职责边界 §九](docs/architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[HANDOVER_M4 §十六](docs/handover/HANDOVER_M4_2026-12-21.md)。
- **2026-12-22 草拟模块 4 合同审查 SPEC（仅文档）**：新增 [MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](docs/architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.1-draft，系统梳理背景/目标/非目标、范围边界、角色职责与不变量、场景与端到端流程、FR 功能需求、LLM 方法论执行规范、模型输出契约与内部/合同双通道、G 系列门禁与失败处理、DOCX 产物与批注规范、数据模型/API/错误码/NFR、当前已实现与未验证差距、分层验收策略（A1 已过，A2-A5 未做）、风险与待拍板项（D-D3 新口径、真实模型隐私通道、入口位置、长合同、报告冗长等）、里程碑与追溯矩阵。仅文档，不改代码、不改变实现状态/部署，仍为 WIP 草稿待用户评审。
- **2026-12-22 模块 4 SPEC v0.2 评审修订（仅文档）**：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](docs/architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) 升为 v0.2-draft 并加修订记录：①用户同意 LLM 路径 D-D3 新口径（有修订才要求真修订痕迹；append-only 不强制 w:del；无修订只交底稿）；②简单合同允许方法论字段简写（新增 §5.9：`applicability`/`reviewScale`、concise/standard/deep、结构地板+产出自动升级，模型只能升高不能降级）；③真实模型长输出/长合同分段加载、分段生成/交付，不压缩分析（新增 §5.10：正文块 manifest、逐段 map+全局合议、全文整体计划校验、多 part 完整性与报告按需加载）；④门禁不再人工加减，改为按尺度/动作/产出自动匹配适用，硬不变量 always 不可豁免（新增 §8.5 Gate Resolver 设计，当前代码未实现，仍为 v0.1 静态完整字段/单次调用）；⑤范围优先级分情况按条件矩阵选择（§16 情况 A–F，不设固定顺序）；⑥独立 JSON Schema、审计尝试/耗时字段、模型草稿保留周期以后做（§13.3）；更新 §7.4/§12/§13–§18，仍标明新机制未实现未验证、真实模型/浏览器/桌面/业务未验收。未改代码、未重跑测试。
- **2026-12-22 模块 4 SPEC v0.3 对照复核 + 情况 B 落地（WIP）**：① SPEC 升 v0.3-draft，修正 §7.1 judgment→assessment、数值上限、quote 合计唯一、§8.4 R-07→O-08、§16.2 A–F 等错漏；② 修三处实现缺陷：`ContractReviewView.tsx` 不再写“仅本地处理”而如实说明正文发往配置模型通道；缺失 redline/clean DOCX 映射 422 `CONTRACT_REDLINE_MISSING`/`CONTRACT_CLEAN_INVALID`（原 ENOENT→500）；G-01 输入校验移到 G-02 模型预检前；③ 实现 §16 情况 B：新增 `skills/contract-review-3.4.1/scripts/review_scale.py`（`GATE_DEFINITIONS`/`compute_structure_facts`/`resolve_gate_profile`），顶层必填 `applicability`、请求 `reviewScale`、`effective_scale=max(请求/结构地板/模型建议/产出特征)`、`scale_triggers`、`gate_profile`、concise（简写不放松硬门禁）与 deep 追加 S-DEEP-01/02/03、自动升级反馈重验（`--accepted-scale`）；协议升 `llm-review/1.3`；服务/DTO/UI 加 `reviewScale`/`effectiveScale`、表单尺度选择与生效尺度徽标；报告显示尺度与门禁画像。实测 `pnpm build` exit 0；`pnpm test:all` exit 0（服务端 645/645、Web 125/125、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；技能定向 66/66（test_llm_review 21）+ Node `contractReviewLlm.test.ts` 10/10 + web `contractReviewPrivacyWiring.test.ts` 1/1；`skill_selftest` errors=0。仍全为桩，真实模型/浏览器/Word/WPS 未验；§5.10 分段加载（情况 C）未实现。
- **2026-12-22 模块 4 情况 C：长合同分段 map→全局合议 + 报告分节按需加载（WIP，v0.4-draft）**：新增 `skills/contract-review-3.4.1/scripts/long_contract.py`（按真实块边界生成 document_manifest，不重不漏；分段结果命名空间/局部逐字引文校验）、`report_parts.py`（逻辑分节 + `internal_report_manifest.json`，content_sha256/full_report_sha256/block_ids 完整性校验，与报告同批原子发布）；`llm_review.py` 新增 CLI `manifest`/`segment-prompt`/`synthesis-prompt`/`segment-validate` 与 `review --manifest`；`llmReviewer.ts` 在 segment_count>1 时逐段 map（最多 3 次校验反馈，`segments/*.json`+state.json 私有落盘）→全局合议→全量 compile 校验；新增 `GET /api/contract-reviews/:id/report-manifest` 与 `/report-parts/:index`、UI“内部报告分节加载”。实测 `pnpm build` exit 0；`pnpm test:all` exit 0（服务端 646/646、Web 125/125、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；技能定向 71/71（test_llm_review 26）+ contractReviewLlm 11/11；skill_selftest errors=0。**未做**：模型单次输出超限多 part 生成；真实模型/浏览器/桌面未验。
- **2026-12-22 模块 4 情况 E 首项：人类可读内部报告全文页面 + 多 part 生成按用户决定后置（WIP，v0.5-draft）**：新增 `GET /api/contract-reviews/:id/report-data`（与 download 同文件/同 SHA 的完整脱敏 data）与 `apps/web/src/components/InternalReportView.tsx`、ContractReviewView “查看内部审查报告全文（待核验）”按钮/弹层（合同地图/八轴/履约链、发现与 A-B-C、拟写入条款、复核/追问/假设/未审、总体意见、尺度/门禁画像；只读、不写 DOCX）；新增 web `internalReportView.test.ts`。用户 2026-12-22 明确：模型单次输出超限的多 part 生成**不做**，只在 `finish_reason=length` 错误信息留口子提示并明确失败。实测 build 0；test:all 0：服务端 646/646、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能 71/71；Node contractReviewLlm 11/11。
- **2026-12-22 模块 4 情况 E 另一项：逐项补参数 → 重审预览 → 确认计划 → 写回（WIP，v0.6-draft）**：新增 `POST /api/contract-reviews/:id/supplement-preview`（question_id 答案须属原 questions、原件 SHA 未变；带已确认事实重审、预览写私有 `supplement_previews/<previewId>/`，不登记新记录、不改原记录）与 `POST /api/contract-reviews/:id/supplement-confirm`（确认后同一临时项目新登记 succeeded 审查记录，`report_json.supplement` 记来源/答案，幂等；原记录保留）；`llmReviewer.applySupplementContext` 将「已确认事实」附到首条 user 消息；新增 `SupplementReviewModal.tsx` + ContractReviewView“补参数重审…”按钮/计划预览。实测 `pnpm build` exit 0；`pnpm test:all` exit 0（服务端 647/647、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；Node contractReviewLlm 12/12（+情况 E 补参数 1 项）；技能 71/71。仍全为桩/合成。
- **2026-12-22 模块 4 内部报告 Markdown 导出 + 入口位置交 A 侧确定（WIP，v0.7-draft）**：`llm_review.review_contract` 同步写脱敏后的 `审查底稿.md`（render_markdown，随报告同批原子发布）；`getContractReviewDownload` 支持 `kind=report_md`（text/markdown、UTF-8 filename、SHA 头、no-store）；DTO 增 `reportMarkdownAvailable?`；UI 增“下载内部审查报告 Markdown（待核验）”链接。入口位置按用户 2026-12-22 决定**交由 A 侧确定**：TodayDashboard 隐藏提示改为明确告知“入口展示位置由 A 侧确定（请 A 侧明确是否展示及放置位置）；A 侧明确前保持隐藏”，SPEC O-03/FR-4-06-06/§13.2/§16.1 同步。`pnpm build` exit 0；Node contractReviewLlm 12/12（含 report_md 下载断言）；`pnpm test:all` 647/126/4/141+1/module7 PASS；技能 71/71。
- **2026-12-22 模块 4 新对话接手文档（v0.7 后，WIP）**：新增 [HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](docs/handover/HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) —— 新对话先读这份；汇总 v0.3–v0.7、当前用户口径（A2/A3/A4 暂缓、多 part 不做仅口子、入口交 A 侧、按需重读原文待定）、测试证据与下一步；handover README 与旧接手文档加指针。仅文档。
- **2026-12-22 模块 4 审查口径 v0.8–v0.10（WIP）**：v0.8 full-fix 能改就改 + `advice_only` 必写「不写回原因：…」；v0.9 新增 `delete` 真删除 + “该改才改/最小必要干预”（无关模板条款删除，不得改写成保留版）；v0.10 审查立场强制——UI 立场必选无默认（不再默认甲方），role=通用=中立双视角（先问「审查立场」确认、只 advice_only/no_change、edits 空、不得“我方”），`compile_draft` 门禁。L1 用 deepseek-v4.1-flash 乙方 198s/12 findings、甲方 399s/16 findings 对照。`pnpm build` exit0、`pnpm test:all` exit0（服务端 648/648、Web 127/127、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）、技能 74/74、Node 13/13。详见 [VERSION_NOTES_M4_2026-12-22.md](docs/handover/VERSION_NOTES_M4_2026-12-22.md)、[HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md](docs/handover/HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md)、[SPEC v0.10](docs/architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md)。
- **2026-12-22 模块 4 v0.10 后补丁：立场必选原生 required 修复 + A3 真 Chrome 重跑 24/24（WIP）**：v0.10 立场必选后首跑 A3 暴露 `<select required>` 原生约束校验先于 onSubmit 拦截，自定义中文提示不显示；改 `aria-required="true"` + 回归断言（`e0986d3`）。修复后 `pnpm build` exit0；A3 24/24 PASS、console/pageerror=0（qwen3.8-flash、role=乙方、72s、5 findings replace3/delete1/append1、applied4/appended1；报告全文/4 下载同 SHA/补参数确认新记录原记录保留）；`pnpm test:all` exit0（服务端 648/648、Web 127/127、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）、技能 74/74、`skill_selftest` errors=0。详见 [A3_UI_WALKTHROUGH_V010_2026-12-22.md](docs/acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md)。
- **2026-12-23 模块 5：以 retainer-offline 3.4.2 为主的内容清单与小闭环（WIP，未接工作台）**：按用户口径，模块 5 以移过来的 `retainer-offline` 3.4.2 那套为主（包内自报 3.4.1，按用户版本口径记 3.4.2）。内容基线：委托类 13 份（个人委托 4 / 公司委托 5 / 刑事 4；按主体分组，民事固定/半风险/全风险注入第六条，刑事固定）+ 程序性 25 份（A9/B7/C7/D2，作为附加文书，仅 6 个占位符自动填充、其余下划线手填）；字段 12 项、占位符 19 个。隔离 headless Chrome 跑 3.4.2 `Retainer.selftest()` **21/21 通过**；个人/公司各 3 种收费方式、刑事固定、程序性 A1 均生成成功且无 `{{…}}` 残留。未改仓库代码、未接 server/DB/UI。详见 [M5_RETAINER_OFFLINE_342_CONTENT_LOOP_2026-12-23.md](docs/acceptance/2026-12-23/M5_RETAINER_OFFLINE_342_CONTENT_LOOP_2026-12-23.md)。
- **2026-12-23 模块 5 律所地址统一（WIP）**：按用户指示，所有模块 5 模板涉及律所地址处改为 **广东省深圳市福田区诺德中心主楼 3 层 3a 连越律所**。3.4.2 的 6 份模板 7 处（含公司委托合同 footer1 与 PAGE/NUMPAGES 页码同行的中文/英文地址、`data/config.json` 默认地址与 builtin/config 重建）；现有工作台 27 份中的 10 份 12 处（含常年顾问合同正文 + 页脚 PAGE 行）并重算 registry 哈希；`tests/test_generate.py`、`replace_legacy_attorney_data.py` 同步。3.4.2 selftest 21/21 通过、重跑样例无旧地址；`pnpm test:vendor` exit0（Python 141/141 + 执行计算 1/1）。另按用户同意把两份空白民事委托合同第六条由「以下半风险代理收费模式」改为中性「以下收费模式」（收费具体条款仍生成时按收费方式注入）。详见同目录内容清单 §5。
- **2026-12-23 模块 5：3.4.2 服务端内容小闭环（WIP，未做 UI）**：新增 `assets/templates-342/`（13 委托类 + 25 程序性 + manifest/fee-clauses/config）、`generate_342.py`、`retainer342Service.ts`；`POST /api/cases/:caseId/retainer/generate` 支持 `contentVersion:'342'` 分发；共享类型加 `contentVersion`、`proceduralTemplateIds`、`feeType:'pure-risk'`。输入 → 生成（收费条款第六条注入）→ 回读无占位符 → 案件文档登记 → `template_generation_records` 留痕（registryVersion `retainer-offline-342-v1`）。新增 `retainer342.test.ts` 3/3；`pnpm build` exit0；`pnpm test:all` exit0（服务端 651/651、Web 127/127、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）。旧 27 份 legacy 路径保留，未改入口/UI。详见 [M5_RETAINER_342_SERVER_LOOP_2026-12-23.md](docs/acceptance/2026-12-23/M5_RETAINER_342_SERVER_LOOP_2026-12-23.md)。
- **2026-12-23 模块 5：3.4.2 名册/当事人/案号/补充内容映射 + CaseIntakeWizard 第2步切 342（WIP）**：3.4.2 的 12 份模板固定律师姓名/电话改 `{{LAWYER_*}}`/`{{LAWYER_TEAM}}` 占位符（单/双律师、缺手机号 pending、承办律师微信）；加 `{{CASE_NO}}`、`{{PARTY_DETAILS}}`、`{{CREDIT_CODE}}`/`{{ORG_PARTY_NAME}}`、刑事委托人证件/电话/关系；补入《诉讼风险告知书》到个人/公司组、常年顾问合同为独立补充组。服务端 `contentVersion:'342'` 接 `lawyerIds` 1–2、`parties`、`caseNo`、`client*`、`counsel*`、仅所函无费用；新增 `GET /api/retainer-templates/342`。现有 `CaseIntakeWizard` 第2步改走 342：顶部摘要、全风险收费、25 份程序性文书勾选、生成结果/留痕展示；入口/主工作台布局未动。验证：`pnpm build` exit0；新增服务端测试 `retainer342.test.ts` **6/6**；`pnpm test:all` exit0（服务端 **654/654**、Web 127/127、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；隔离真实 Chrome UI 走查 4/4（6 份文书、留痕记录、console/pageerror 0）。详见 [M5_RETAINER_342_FIELDS_AND_UI_2026-12-23.md](docs/acceptance/2026-12-23/M5_RETAINER_342_FIELDS_AND_UI_2026-12-23.md)。
- **2026-12-23 模块 5 · A1《财产保全申请书》按用户反馈简化**：删除原法条全文/财产线索清单/附件等 20 段，只留「请求事项：1.请求依法查封、冻结、扣押各被申请人名下价值人民币________元的财产；2.保全费由各被申请人承担。」与用户给的简单「事实与理由」单段，`此致 {{COURT}}`、`申请人：{{PLAINTIFF}}`、`{{YEAR}}年 月 日`；保留 A4/黑体/仿宋格式，金额不写死；复核补回申请人/被申请人两行身份信息（`{{PLAINTIFF}}`/`{{DEFENDANT}}` + 身份证号/统一社会信用代码、住址、联系电话）；manifest sha 更新、样例重生成、UI E2E 重跑 4/4、服务端 A1 断言更新。
- **2026-12-23 模块 5 新对话接手文档**：新增 [HANDOVER_NEXT_CHAT_M5_2026-12-23.md](docs/handover/HANDOVER_NEXT_CHAT_M5_2026-12-23.md) 与索引指针；汇总当前分支/提交链、3.4.2 模板与占位符、`contentVersion:'342'` 服务端/留痕、`CaseIntakeWizard` 第 2 步 UI、A1 两次调整、已知限制、验证证据与下一步。仅文档。
- **2026-12-22 模块 4 A2/A3/A4 验证（WIP，未验收）**：A2 qwen3.8-flash 7 份仅 S1fill/S1 成功（S2/L1/L2 撞 16,384 `maxOutputTokens`、S3 坏样本、L3 超时未完成）；dsflash4.1 已逐份跑通 S1fill/S1/S2/L1（L1 单 prompt 478s；乙/甲各 198s/399s），L2/L3 未跑，未律师评阅。A3 真实 Chrome 走查 21/21 PASS（v0.9）；v0.10 UI 后重跑 24/24 PASS；用户 23:1x 确认 **WPS 可正常看到修订痕迹与批注**（A4 部分；逐项接受/拒绝/打印未做）。证据：docs/acceptance/2026-12-22/ 下 A2 批跑、token 实验、A3 走查、立场对照记录。

- 本分支已于 2026-12-24 合并 `main` v0.155（`56b42ca`）；未 push、未打 tag、未发布；真实合同/37 页/律师验收仍待；剩余待办以整合交接与工作区清单为准。

---

## v0.162（2026-12-25）— 阿里云 `10443` 试点、`pro6000d` 纯哈希鉴权同步与单次填 Key 联动

- **阿里云单机试点**：`47.107.140.75:10443`（复用有效 Let's Encrypt IP 证书，零改动 `443` / `9443` / `lyjvjun.com`）运行 `postgres:16-alpine` + `lianyue-collab-api:v0.161-pilot`，实测合计约 `76 MiB` 内存，全部 13 份迁移完成。
- **同源纯哈希鉴权**：从 `pro6000d` 的 `/opt/vllm-gateway/keys.json` 仅提取 `SHA-256` 哈希（跳过 8 条测试/默认/短 Key），导入 91 名同事（90 active、1 disabled）至 `lianyue-pilot`，零明文落云；同一 Key 实测同时通过 `9443 /v1/models` 与 `10443 /whoami`。
- **一次填 Key**：设置页「模型与密钥」填入 `lawFirmApiKey` 保存时自动探活并写入本机 `0600` 云端协作配置；`COLLAB_MODE=local` 仍保持默认。详见 [v0.162 交接](docs/handover/HANDOVER_v0.162.md)。

## v0.161（2026-12-24）— 五类文件夹标记、`_案件标识.md`、反向安全改名与能力凭证协作底座

- **五类标记与 `_案件标识.md`（P1）**：新增 `packages/shared/src/caseFolderTag.ts` 支持 `【民事】【刑事】【法顾】【专项】【破产】`（正式扩展第 5 类 `bankruptcy`），新增 `_案件标识.md`（不可变 `portableCaseId` + 256 位随机 `caseShareKey`）及快速标记扫描、复制撞 ID 与冲突副本拦截。
- **反向安全改名（P2）**：移出平台/批量移出先写排除标记再自动消除文件夹名类型标记（顶层同步根禁改并降级为只写内部标记）；修改分类同步替换标记且不改变 `portableCaseId`/`caseShareKey`，内置合同审查硬规则拦截、重名/空名拦截与 `folder_rename_journal` 回滚日志。
- **能力凭证协作与配置 UI（P3）**：中央 `collab-server` 新增 `0013_folder_capability.sql`、`X-Case-Share-Key`、`register-by-folder`、`rotate-key`、`sync/pull`、`/whoami` 与管理员接口（保留 `grant_list` 原逻辑）；设置页新增「云端协作」填 Key 界面（存本机 `0600` 私有文件）。
- **验证与边界**：五包构建通过，全量 Server `745`、Web `273`、Collab Server `29`、MCP `4`、Python `140`、执行计算 `1`，合计 **1,192/1,192，0 失败**；未部署云端、未迁移真实日志，默认保持 `COLLAB_MODE=local`。详见 [v0.161 交接](docs/handover/HANDOVER_v0.161.md)。

## v0.160（2026-12-24）— 公共 CI 与私有 Codex 运行时测试边界

- **公共 CI 可复现**：补 `pypdf`；应用测试、真实 PostgreSQL、MCP 与可用 vendor 测试分步执行，公共 Python 107/107 通过。
- **不伪造私有依赖**：执行计算所需 Codex `@oai/artifact-tool` 不提供同名假包；33 个文件内 Python 测试及执行计算仍由本机完整 `test:all` 验收，不计入公共 CI 通过数。
- **验证边界**：v0.159 远程 Server/Web/中央/MCP 已零失败；本机完整 1185 项门禁保持不削弱。详见 [v0.160 交接](docs/handover/HANDOVER_v0.160.md)。

## v0.159（2026-12-24）— Node 22 验包测试环境兼容

- **测试环境修复**：显式判断无 sessionStorage 的 CI 环境，不再直接读取不存在的全局对象；保留正文/路径/凭据不得入库与双身份精确匹配的全部断言。
- **验证**：1185 项本地全量通过，未改生产代码；远程复测以 Actions 实际记录为准。详见 [v0.159 交接](docs/handover/HANDOVER_v0.159.md)。

## v0.158（2026-12-24）— 验包会话存储兼容修复

- **无 sessionStorage 兼容**：Node 22 或隐私模式不可用时，仅以当前进程内存保存验包 ID 与明确案件范围；不保存正文、文件路径或恢复凭据。
- **权限边界不变**：本机 caseId 与中央 portableCaseId 继续精确匹配；进程重启后仍须重新输入独立凭据验包，持久化记录不包含明文版本。
- **验证**：Web 273/273；全量 Server `739`、Web `273`、中央 `28`、MCP `4`、Python `140`、执行计算 `1`，合计 **1185 项通过、0 失败**。详见 [v0.158 交接](docs/handover/HANDOVER_v0.158.md)。

## v0.157（2026-12-24）— Linux CI 与 Python 测试依赖修复

- **CI 依赖补齐**：新增 Python 3.12 配置并安装 `python-docx==1.2.0`、`lxml`，消除 Ubuntu runner 因缺少系统包造成的 12 项真实 Word 生成失败。
- **Linux NFC 路径修复**：成员目录实际 I/O 不再被强制转为 NFC；姓名语义与稳定 `memberUuid` 仍规范化，避免 Linux 分解 Unicode 目录在创建后无法读取。
- **验证**：团队待办定向 23/23；最新全量 Server `739`、Web `273`、中央 `28`、MCP `4`、Python `140`、执行计算 `1`，合计 **1185 项通过、0 失败**。不改变 v0.156 的云端未部署/真实数据未迁移边界。详见 [v0.157 交接](docs/handover/HANDOVER_v0.157.md)。

## v0.156（2026-12-24）— 阿里云团队协作代码底座与合成数据隔离验收

- **中央协作服务**：新增 `apps/collab-server`、PostgreSQL 编号迁移、Token 哈希认证、工作区/案件/动作授权、事务事件与不可变回执；实现日志版本、待办、每日共享片段、固定 H 快照、增量游标和一次性确认。
- **本机 3090**：新增本地/远程适配、草稿与未决操作保全、私有日志版本/tombstone、操作回查、跨系统分步回执；remote 模式禁止旧坚果云写入口，撤权缓存立即隔离。
- **桌面与文件**：新增草稿刷新恢复、冲突三方对照、版本历史、已删恢复、客户版固定计划导出、加密本机备份与独立验包；每日原文默认不上云，仅明确选择片段归口。
- **迁移与运维**：合成 fixture dry-run、身份/冲突盘点、35 天恢复依赖和只读轮换 planner；部署模板默认 isolated，逻辑导出使用 GPG AES-256 管道加密，不写明文 dump。
- **独立审查**：13 项 Important 及复核残留全部修复，覆盖作者撤权、历史/备份权限、混合可见事务、processing 恢复、团队备份 sequence、多页与跨重启验包。
- **验证**：五包构建通过；Server `739`、Web `273`、Collab `28`、MCP `4`、Python `140`、执行计算 `1`，合计 **1185 项通过、0 失败**；真实 PostgreSQL 本机/中央联调和当前四页签隔离浏览器闭环通过。**未部署云资源、未迁移真实日志、未切换正式事实源，默认仍为 `COLLAB_MODE=local`。** 详见 [v0.156 交接](docs/handover/HANDOVER_v0.156.md)。

## v0.155（2026-12-23）— 首页独立月历与全宽日程均衡布局重构

- **按确认 Demo 重排**：上层左侧万能工作入口、右侧独立“本月关键日程”；下层全宽“日程与待办”，不再把月历和任务列表塞进同一右栏。
- **输入区固定**：Hero textarea 固定 118px，表单及内容容器取消剩余空间拉伸；今日最近记录保留在下方，待归口/提示仍可自然增长。
- **日程双列**：近期/未来/未立项移入下方全宽卡片，桌面双列、空态跨列；完成、延期、二次确认删除、查看详情与案件跳转处理器原样保留。
- **月历功能不变**：圆点、跨月、当天事项与日志、返回月份及刷新语义继续使用既有数据契约；无接口或存储变化。
- **验证**：真实实现截图人工核验，布局/联动验收通过；独立审查及提交复核无 Critical/Important；四包构建与 `1099` 项全量测试通过；3090 正常重启并核验最新首页资源。详见 [v0.155 交接](docs/handover/HANDOVER_v0.155.md)。

## v0.154（2026-12-23）— 修复月历撑大首页万能输入框

- **根因**：v0.153 右栏加入迷你月历后，外层 `items-stretch` 强制左右卡片等高，左侧表单和 textarea 的 `flex-1` 随右栏高度一起拉伸。
- **修复**：首页 Hero 分栏改为 `items-start`，左右卡片顶部对齐、各自按内容决定高度；不写死左栏高度，提示和待归口内容仍可自然增长。
- **回归门禁**：隔离真实浏览器新增 textarea 高度 110–160px 与左右卡片高度解绑断言；月历圆点、当天事项/日志、跨月、返回、详情和办结刷新保持通过。
- **验证**：四包构建与 `1099` 项全量测试通过；3090 正常重启，健康及最新首页资源 `assets/index-dsefqLdr.js` 核验通过。详见 [v0.154 交接](docs/handover/HANDOVER_v0.154.md)。

## v0.153（2026-12-23）— 首页迷你月历连接提醒待办与工作日志

- **首页小卡片**：在右栏「日程与待办」顶部加入迷你月历，格子里不放任务明细；真实开庭/明确保全到期才显示一个圆点，同日多事项仍一个点。
- **当天卡片**：点击日期在原区域滑出当天关键事项与工作日志，内容内部滚动；可定位既有案件待办/日志，返回保留月份、页签与原列表，“查看详情”入口不变。
- **真实提醒数据**：月历合并 Dashboard 全部 pending 的 `overdueItems + upcomingDeadlines`，支持历史与远未来，不使用前五条摘要或重复拼接 `hearingSchedule`；完成/取消后权威刷新。
- **严格分类**：排除法院文书、普通提醒、“准备开庭材料/核对开庭时间/提交保全申请/准备或办理续封”等工作任务，仅保留真实庭期和明确到期/届满语义。
- **日志后端**：`GET /api/case-logs/daily` 新增可选 `date=YYYY-MM-DD`，无参仍查今天；非法日期明确 400，响应结构不变，迷你卡片只读 `logs`，不混待归口批次、不改日志或团队协同存储。
- **验证**：四包构建通过；全量 Server `696/696`、Web `258/258`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 1099 项 0 失败；独立审查反例已修正；临时案卷+独立端口完成真实前后端浏览器联动、跨月、返回、办结刷新与双桌面尺寸验收；3090 重启及健康/首页资源核验通过。详见 [v0.153 交接](docs/handover/HANDOVER_v0.153.md)。

## v0.152（2026-12-22）— 微信法院 PDF 原件真实发送与附件回执修复

- **根因修复**：法院 PDF 下载与归档此前均成功，失败点是 DSH `present` 的 `deliverables/presented` 被丢弃，且 iLink 只有文本发送；文件名、本地路径或 Markdown 图片文字被误当成附件“已发送”。
- **真实文件出站**：新增 `sendFile`，按官方协议完成 AES-128-ECB 加密、`getuploadurl`、CDN 上传与 `file_item` 文件消息；严格校验 CDN 下载参数与文件消息结果，文件消息不自动重试，敏感凭据/密钥不入日志。
- **完整交付链**：根 Agent 与子 Agent 的结构化附件均进入 `AgentTurnResult.presentedFiles`，经 `CommandResult` 到微信服务逐份发送；模型不得再用文字宣称附件已送达，失败时只回权威实际结果。
- **状态与重放**：文字 `delivered` 与附件 `fileDelivered/fileDeliveryError` 分开；附件独立记录 `sending/sent/failed`；文字重放不重复执行 Agent 或发送已成功附件，附件失败不造成整批无限重试。
- **原件补发与安全**：新增 `POST /api/wechat/files/:id/send` 及“发送原件到微信”按钮；只发回登记的来源聊天，无来源 fail-closed，暂存区真实路径与符号链接均受防护，服务启动不自动补发。
- **验证**：四包构建通过；全量 Server `694/694`、Web `251/251`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 1090 项 0 失败；经授权将昨天目标 PDF 原件真实单发一次，接口成功且本机仅有 1 条附件 `sent` 记录；最终审查版 3090 重启、健康与首页资源核验通过。详见 [v0.152 交接](docs/handover/HANDOVER_v0.152.md)。

## v0.151（2026-12-21）— 首页万能输入兼容法院短信收件与右栏日程待办快捷操作

- **万能输入与确定性分流**：首页 Hero 升级为“万能工作入口”，确定性识别法院短信/电子送达/法院送达链接并转入现有收件箱；普通工作记录仍走原日志链，未设置日志署名时短信也能收件；“作为材料收件”把其他粘贴文本构造为 TXT 进入待分析队列，交接不触发解析/OCR。
- **短信自动收件与竞态修复**：`App.tsx`/`GlobalIntakeModal` 通过一次性 `requestId`、原文准备门闩和 `busy` 判定，等待暂存恢复完成后只提交一次 `/api/intake/sms`；沿用唯一案号精确匹配才自动归档、无链接/失败保留原文暂存的既有边界，成功后清理草稿。
- **右栏日程待办操作**：案件节点增加完成、延期（复用 `DeadlineEditorModal`）、删除，共享总控节点仅本地编辑/隐藏；未立项待办增加完成、明确日期延期、取消墓碑删除（不删收件箱原件，防重复导入复活）。所有删除固定对象并二次确认，第一次点击零请求；409/404 权威刷新看板，`mutationLock` 防重复提交，操作按钮不误跳案件。
- **未立项服务/接口**：新增 `rescheduleStandaloneTodo`、`cancelStandaloneTodo`，完成/延期/删除均要求 `expectedUpdatedAt`；新增 `PATCH/DELETE /api/standalone-todos/:id`，Agent 删除接入 `withAgentApproval` 并注册执行器；前端 `api` 同步契约。
- **验证**：`pnpm build` 四包通过；`pnpm test:all` 连续两次全绿（Server `679/679`、Web `249/249`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 1073 项）；新增隔离浏览器回归通过短信单次提交、文本待分析、普通日志原链路及两类待办完成/延期/二次确认删除。详见 [v0.151 交接](docs/handover/HANDOVER_v0.151.md)。

## v0.150（2026-12-21）— 对话线程、流式状态与消息归属一致性整改

- **线程隔离与回读**：新增线程选择/读取代际和统一消息协调入口，所有消息按 `caseId + channel + threadId` 过滤并权威替换；全局收件、上传、归档、onDone 和历史切换均防止逆序覆盖。活动线程 state/ref 原子同步，发送前拒绝失效 selection。
- **流式与 CRUD**：流式期间锁定冲突线程操作；重命名、清空、删除固定目标并保留二次确认；切页签完整复位流式状态，旧 `finally` 和旧 controller 不得影响新任务；待办/日志读取失败提供错误与重试。
- **真实取消语义**：无 taskId、取消请求失败及 `done/failed` 终态不再伪报“已取消”；失败不 abort 原流，独立展示可重试停止错误，旧停止请求不得中止新任务。
- **归档消息归属**：当前案件主动上传/归档显式携带 assistant `threadId`，跨案、新建案件和自动系统审计归 `default`；主聊天、上传与归档均在写入前校验线程归属，拒绝跨案或已删除线程。
- **验证**：合并后 main `pnpm build && pnpm test:all` 全绿（Server `675/675`、Web `245/245`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 1065 项）；隔离聊天生命周期浏览器回归通过，独立复审未发现遗留 Critical/Important。详见 [v0.150 交接](docs/handover/HANDOVER_v0.150.md)。

## v0.149（2026-12-21）— 模块 3 团队日志与多用户任务整合及同步生命周期加固

- **V5 团队日志**：接入可折叠坚果云协作、历史预览与人工迁移、未映射案件人工关联；本机与团队只读日志合并展示并统一角标/空态，团队记录禁止编辑删除，客户导出仍只用本机日志；暂停保留共享身份和撤回提示。
- **scope/cache/outbox**：独立成员目录纳入 scope；解除映射不混旧缓存、不阻断发送。案件单案/批量/Agent/自动移除统一事务处理，未发 create/update 留审计取消，withdraw 可撤回共享内容，回滚同步恢复。
- **撤回父链与崩溃恢复**：缺父修订重接最近已发布祖先，无根撤回 no-op，未知父链保持 pending；共享缓存修复“文件已落盘但 sent=0”，避免接收端继续展示旧日志。
- **待办与身份安全**：非 comment 强制当前 base（缺失 409、requireCurrentBase 缺失 426），排期统一 currentOperator、degraded/conflict 锁写、409 权威刷新和完整请求重试；坏事件保留权威快照并锁写，同名律师禁止按姓名自动共享。
- **路径与配置**：统一日志/待办出入站路径检查，覆盖 POSIX、UNC、`~user`、中文紧邻和 URI 终止，避免中文相对路径误报；scope 409 与业务 409 分开恢复，focus/轮询保留历史勾选和操作重试入口，映射解除需再次确认。
- **验证**：main `pnpm build && pnpm test:all` 全绿（Server `672/672`、Web `229/229`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 1046 项）；隔离浏览器验证团队只读、暂停共享、无记录人写保护和离线降级；3090 重启并核验健康与 `assets/index-IgJnDFUx.js`。详见 [v0.149 交接](docs/handover/HANDOVER_v0.149.md)。

## v0.148（2026-12-21）— 模块七模板中心与风格库、DOCX 及异步状态安全加固

- **模块七功能合并**：接入 PR #10 的模板中心、批量导入、案件材料提取与原文核对、个人写作风格学习、一案多文书协同审校及 ZIP 导出；保留律师函三栏起草、AI 审阅修改、版本管理和 Word 排版副本。
- **DOCX 与文种安全**：统一正文/故事部件/styles 检查，拒绝隐藏、修订、活动域、CDATA、非预期命名空间及可见特殊元素；非正文可见文字保守拒绝；XML 实体单遍解码与 XML 1.0 字符校验；多角色身份段禁止整段替换；`docType` 持久化并支持导入确认。
- **风格与隐私**：自动候选仅保留通用措辞和结构标签，服务端校验顶层及嵌套风格内容；作者名册容错、未保存切换确认、未知模板按 ID 隔离风格库。
- **异步与状态**：统一操作/内容/材料/风格/保存代际守卫，修复旧稿导出、旧 `finally` 解锁、旧自动保存写新 ID、旧风格理由提交等问题；失败保留旧候选与参考风格，材料和风格纳入 dirty，Word/历史覆盖层隐藏不卸载。
- **接口与错误**：`GET/POST /api/drafting/templates` 增加 `docType`；Word API 复用全部安全校验；旧 DOC 转换失败返回 422；`reqBlob` 透传服务端错误并保留 AbortError，批量逐份显示真实原因。
- **验证**：最终 `pnpm build && pnpm test:all` 全绿（服务端 `642/642`、Web `209/209`、MCP `4/4`、Python `140/140`、执行计算 `1/1`，共 996 项）；开发模式 StrictMode 合成浏览器验收 dirty、Word 保活、慢请求锁定/解锁及下载事件通过，DOCX XML 与内部稿标记有效；main 3090 已重启并核验健康与 `assets/index-gq0khLSC.js`。详见 [v0.148 交接](docs/handover/HANDOVER_v0.148.md)。

## v0.147（2026-12-20）— 单案工作区 V5 重构与多对话线程支持

- **V5 布局重构（`App.tsx`、`TopBar.tsx`、`CaseContextBar.tsx`、`CaseTodosView.tsx`、`CaseLogsView.tsx`、`CaseInfoPanel.tsx`）**：
  - 44px 单行 `CaseContextBar` 取代重复案名大标题与旧 `h-12` 页签栏，拆分 4 个独立页签：`办案`（默认，不再展示待办事项）、`待办事项`、`办案日志`、`案情资料`，并常显带文字的 `目录` / `原件预览` 开关；
  - 新增可拖拽分隔条与 `localStorage` 按页签记忆三栏开关与宽度（`FolderTree` / `PreviewPane` 支持受控宽度与一键折叠/关闭）；
  - AI 副驾驶固定居于正中 C 位：`办案` 为「目录｜AI｜预览」，`办案日志` 为「日志时间线｜AI｜预览」；`待办事项` 与 `案情资料` 默认收起右栏预览以释放宽屏空间，100% 保留 v0.146 上诉期确认计算器与跨案硬隔离审批卡。
- **单案多对话线程（`db.ts`、`dshBridge.ts`、`routes/system.ts`、`ChatThreadBar.tsx`、`ChatWorkspace.tsx`）**：
  - 增量建表 `chat_threads` 与 `chat_messages.thread_id`，向后兼容存量 `NULL` 消息聚合为 `default` 历史对话；`dsh` 按 `threadId` 独立隔离 `sessionId`；
  - AI 副驾驶头部新增无损 `+ 新对话`、`历史 (N) ▾` 下拉切换、长对话提醒条，以及收进 `⋯` 菜单且须二次确认的清空/删除。
- **验证**：`pnpm build && pnpm test:all` 全绿（服务端 `600/600`、Web `118/118`、MCP `4/4`、Python `140/140`、执行计算 `1/1`）；二次细节打磨后 `web` 构建（`assets/index-BowdF0Gt.js`）与 `118/118` 通过，3090 重启核验 `/api/health` 与 4 页签 Playwright 只读截图零报错。详见 [v0.147 交接](docs/handover/HANDOVER_v0.147.md)。

## v0.146（2026-12-20）— 修复上诉期 6 项实测漏洞并强制确认实际收到判决书日期

- **法律规则与守卫加固（`appealCandidate.ts`、`commandRouter.ts`、`workflowService.ts`、`SKILL.md`）**：
  - 案号归一化放行数字/空白法院代字（修复 `粤03民终83号` / `粤 03 民终 83 号` / `粤03民再12号` 漏拦），补充 `本院二审/二审审理/不得上诉/维持原判` 拦截；
  - 严格限定 `extractExplicitReceiptDate` 仅绑定判决书收到/送达语境，杜绝将「收到起诉状」日期或落款/宣判日误当送达日；
  - **强制确认收到判决书日期**：无明确收到/送达日时一律返回 `clarify`（微信/跨案投递改为生成当天 `【待确认送达日】` 提醒），严禁按落款日期或假定今天计算届满日；
  - `commandRouter.ts` 在 `create` 分支增加确定性终审与收到日守卫，口语「今天拿到一审判决书了」提升至待办核对，`parseDshJsonObject` 改配平提取首 JSON 对象；
  - `workflowService.ts` 区分刑事 10 日 `[7, 3, 1]`、民事/行政 15 日 `[10, 5, 3, 1]`、`待确认送达日` 为 `[]`。
- **前端体验与样式修复（`DeadlinesPanel.tsx`、`App.tsx`、`styles.css`）**：
  - 新增「实际收到/送达判决书日期（勿填落款日期）」确认计算器（民/行 +15、刑 +10、`今天收到`、实时计算预览），未选日期禁用 `确认写入`；上诉草稿卡增加核对提示；非 `clarify` 自动关闭旧表单并去重 toast；
  - `.field-control` / `.select-control` 补充默认内边距 `0.375rem 0.625rem` 并消除聚焦双层红 `outline`。
- **验证**：全量 `598+118+4+140+1` 通过，二次修复后 `server`/`web` 构建（`assets/index-DOI1sC5R.js`）与定向/Web 测试通过，3090 重启核验零解析报错；真实 `qwen3.8-flash` 探针矩阵与三栏展开 Playwright 截图（`1440×900` & `1280×800`）全部核验通过。详见 [v0.146 交接](docs/handover/HANDOVER_v0.146.md)。

## v0.145（2026-12-19）— 修复单案聊天新增待办静默无反馈并新增一审判决上诉期提醒

- **根因修复（消除“没有下文”）**：`apps/web/src/App.tsx` 在 `route.kind === 'deadline'` 切换页签时补全即时 toast 提示；`apps/web/src/components/DeadlinesPanel.tsx` 新增 `bodyRef` 自动平滑滚动至顶部，且在 `intent: 'clarify'` 时发 toast 并自动打开预填类型/标题的手动新增表单。
- **一审判决法定上诉期全链路提醒**：新增 `apps/server/src/appealCandidate.ts`，民事/行政一审判决按收到/送达日 **+15 日**（刑事一审判决 **+10 日**，二审/终审/再审排除；保全到期仍严禁推算）。已接入 `skills/case-command/SKILL.md`、`commandRouter.ts`（含否定语防护）、`workflowService.ts`（`[10, 5, 3, 1]` 提前提醒）、微信文书链路（`store.ts` / `documentIntake.ts` / `courtArchive.ts`）与跨案投递 `intakeEngine.ts`。
- **验证**：`pnpm build` exit 0（`assets/index-BdPIPLZP.js`）；服务端 597/597（全量 596/597 + 修正新测 `.intake_staging` 后 6/6）、Web 118/118、MCP 4/4、Python 140/140、执行计算表 1/1 通过；3090 已重启并实测 `POST /api/cases/case_cbf6e0d2/route-command` 返回 `eventDate: "2027-01-03"`。详见 [v0.145 交接](docs/handover/HANDOVER_v0.145.md)。

## v0.144（2026-12-19）— 移除首页「记录工作日志」输入框聚焦时的双层红色边框

- `apps/web/src/styles.css` 与 `apps/web/src/components/DailyCaseLog.tsx`：移除外层 `focus-within:border-[#b42343]`，并通过 `.hero-log-textarea` 消除全局 `:focus-visible` 的 `!important` 红色 `outline`，聚焦时仅保留柔和的浅色边框与白底过渡。
- **验证**：`pnpm --filter @litigation/web build` exit 0（`assets/index-ZC09XWeI.js`），Web 118/118 pass，Playwright 实测聚焦样式与截图通过。详见 [v0.144 交接](docs/handover/HANDOVER_v0.144.md)。

## v0.143（2026-12-19）— 消除首页「记录工作日志」Hero 卡片中部留白

- `apps/web/src/components/DailyCaseLog.tsx`：`variant="hero"` 模式下将 `justify-between` 改为 `gap-3.5`，编辑容器与 `textarea` 改为 `flex-1` 自适应高度（`min-h-[118px]`），消除当日无日志时的中部空白带，同时在有待归口/日志时自然收紧让位。
- **验证**：`pnpm --filter @litigation/web build` exit 0（`assets/index-ZJeF6RUf.js`），Web 118/118 pass，Playwright `1440×900` 与 `1280×800` 目视复核通过。详见 [v0.143 交接](docs/handover/HANDOVER_v0.143.md)。

## v0.142（2026-12-19）— 工作台首页 V3 重构与独立「日程与团队任务排期」页

- **工作台首页 V3 重构**：保留原版连越律所 Logo；将高频「记录工作日志」置顶为左上主视觉 Hero（`DailyCaseLog.tsx` 新增 `variant="hero"` 与 `⌘/Ctrl+Enter` 提交）；将原 4 块纵向待办与全宽「未来事项」收拢为右侧窄栏「日程与待办」（`近期 / 未来事项 / 未立项` Tab）；低频工具收拢至 `更多工具 ▾`。
- **案件分类数量内嵌与疏朗卡片**：`CaseCardGrid.tsx` 在标题旁以四色语义胶囊展示各分类实时数量，低频管理入口与承办人筛选收拢至 `管理 ▾`，改为 3 列宽裕卡片网格。
- **独立「日程与团队任务排期」页**：新增 `TeamSchedulePage.tsx`（首页右上角 `查看详情 →` 进入），下沉 `导入总控排期`，支持 `按人员排布`（含拖拽改派、办结、新增派活、同名去重与空列自动折叠）、`本周时间轴`、`月历视图` 及未来 30 天真实开庭/保全关键节点条。
- **修正文书角标与关键节点过滤**：`TodayDashboard.tsx` 与 `TeamSchedulePage.tsx` 复用 `isHearingScheduleItem` 排除 `处理法院文书：开庭传票` 误标「开庭」。
- **验证**：`pnpm --filter @litigation/web build` exit 0（`assets/index-2bLSWa10.js`），Web 全量 118/118 pass，真实 Playwright 双页截图核验零报错。详见 [v0.142 交接](docs/handover/HANDOVER_v0.142.md)。

## v0.141（2026-12-19）— 修复同案双传票被误判为「庭审冲突」

- **排除文书办理待办误判为庭审**：`apps/server/src/workflowService.ts` 新增 `isHearingScheduleItem`，排除 `eventType='法院文书'` 及标题以 `处理法院文书` 开头的收件待办，避免「处理法院文书：开庭传票」在收件当天进入 `hearingSchedule` 并触发假冲突。
- **按同案同时间折叠庭审场次**：服务端 `workflowService.ts`（`hearingConflictSlotKey`）与前端 `apps/web/src/dashboardReview.ts` / `TodayDashboard.tsx`（`getSameDayHearingConflicts`）将同案且同一有效 `eventTime` 的多份记录折叠为同一场庭审；不同案同日（含 `法庭调查`、`开庭`）或同案不同时间仍正常提醒冲突。
- **验证**：新增服务端与 Web 回归测试；`workflow.test.js` 8/8、Web 118/118 通过，`server`/`web` 构建 exit 0。详见 [v0.141 交接](docs/handover/HANDOVER_v0.141.md)。

## v0.140（2026-12-19）— 修复单案「待办与日志」双栏窄宽度下待办卡片挤压错乱与输入框裁切

- **修复待办卡片挤压竖排与按钮溢出**：`apps/web/src/components/DeadlinesPanel.tsx` 在紧凑双栏（`compactColumn`）模式下将待办卡片头部改为上下两行布局（标题与元数据占满全宽，操作按钮组置于下方自动换行），外层增加 `overflow-hidden`。
- **修复日志输入框占位裁切**：`apps/web/src/components/CaseLogPanel.tsx` 将办案记录 `textarea` 统一为 `rows={3}` + `leading-5`，日志卡片头部补充 `flex-wrap`。
- **验证**：`pnpm --filter @litigation/web build` exit 0（`assets/index-D9IIuA3a.js`），Web 全量 117/117 pass，重启 3090 核验通过。详见 [v0.140 交接](docs/handover/HANDOVER_v0.140.md)。

## v0.139（2026-12-19）— 模块 1 微信法院文书整批多维案件召回、编号确认、上下文联动与同批待办去重

- **整批多维案件召回与候选推荐**：新增 `apps/server/src/wechatChannel/courtCaseMatcher.ts`，合并同一法院短信批次内所有 PDF 的案号（去空白归一化）、当事人全称/企业核心字号简称、案由与法院，先做台账案号与卷内本地只读案号核验（零 OCR/视觉），未精确命中时按多维加权评分输出 Top 5 候选案件与命中理由。
- **微信交互与主 Agent 上下文闭环**：`courtArchive.ts` 支持编号快捷归档（如回复「1」）、直接回复唯一案件名（免「归档到」前缀）、口语尾缀剥离，以及基于 15 分钟 `lastFocusedCases` 的指代消解（「放到这个项目文件夹里去」）；`agentRuntime.ts` 与 `service.ts` 打通待归档批次上下文注入与锁定案件回写，避免主 Agent 误判为查询单一字段。
- **同批传票待办幂等去重**：`documentIntake.ts` 与 `courtArchive.ts` 对案号去空白归一化，并在带 `batchId` 时按批次+归一化案号生成 `operationId`，同批多份同案号传票不再重复生成 4 条待办。
- **验证**：新增 5 项回归测试；`pnpm build` exit 0；服务端 589/589、Web 117/117、Legal MCP 4/4、Python 委托生成器 140/140 + 执行计算表 1/1 全绿。详见 [v0.139 交接](docs/handover/HANDOVER_v0.139.md)。

## v0.138（2026-12-18）— 模块 6 画像候选 B1 落地、A-5 Windows 测试门禁清零、A-6 C1 剩余调用点收口

- **模块 6 画像候选 B1（服务层 / 六段管线 / 候选路由 / 面板接线）**：新增 `apps/server/src/profileCandidates.ts`（候选表读写、去重 upsert、采纳事务、手填 409 保护、驳回/恢复、驳回沉淀）；`caseProfileExtractor.ts` 升级为六段管线（本地材料加载 → 关键页 → 字段切窗 → 逐份模型抽取 → 逐字引用校验 → 案号聚类/冲突），直写只保留严格门槛，其余全部落候选并附原因；`routes/caseAnalysis.ts` 新增候选列表/采纳/驳回/恢复路由并扩展 `extract-profile` 响应；`CaseInfoPanel.tsx` 最小接线 `ProfileCandidateReview` 与恢复入口；抽取链路零 OCR/视觉外呼。
- **A-5 Windows 测试门禁清零**：`teamTodoStore.ts` 增加 Windows 目录 fsync 平台降级与 POSIX 权限位条件校验；`caseManager.ts` 补充 Windows 未挂载盘符保护；22 个 A/共享层测试文件改用 `winCompat` 的临时目录清理、junction 链接、权限/不可读目录/路径分隔符跨平台辅助；服务端 Windows 全量由 45 fail 降至 0 fail，未删除测试、未放宽业务断言。
- **A-6 C1 剩余调用点收口**：`caseNumberIndex.ts`、`intakeEngine.ts`、`routes/intake.ts`、`wechatChannel/documentIntake.ts`、`wechatChannel/fileSummary.ts` 全部切换 `parseDocumentForUse` 显式策略（OCR 只在显式 `forceMineru`/显式 OCR 兜底路径）；新增 4 项零外呼守卫测试。
- **验证**：四包 `pnpm build` exit 0；服务端 584 tests / 582 pass / 0 fail / 2 skipped（缺 PDF 渲染器的 evidence 契约显式 skip）；Web 117/117；Legal MCP 4/4；Python 委托生成器 140/140；本机 3090 服务已启动，`/api/health` ok，首页资源 `assets/index-B4-a47MR.js` 与本机构建一致。
- **文档与发布**：分支 `feat/mod6-profile-candidates-b1` 已合并；新增 [HANDOVER_v0.138.md](docs/handover/HANDOVER_v0.138.md)，同步索引/README/AGENTS，打 annotated tag `v0.138`。详见 [v0.138 交接](docs/handover/HANDOVER_v0.138.md)。

## v0.137（2026-12-18）— B1 数据库迁移基座、候选表建表与案件资料手填保护底座（解除 B 侧阻塞）

- **A-1（B1 迁移基座 + 候选表）**：新增 `apps/server/migrations/0001_case_profile_candidates.sql`、`apps/server/src/dbMigrations.ts` 与 `apps/server/src/migrateCli.ts`（`pnpm db:migrate` / `pnpm db:migrate:dry-run`），支持编号 SQL 扫描、防重复编号、SHA-256 防篡改、dry-run 零写入、存量库迁移前 `WAL checkpoint + VACUUM INTO` 非覆盖备份及单迁移事务失败回滚；接入 `db.ts:getDb()` 自动初始化并在构建时同步拷贝至 `apps/server/dist/migrations/`。
- **A-2（保留手填账本）**：`apps/server/src/db.ts:saveCaseRow()` 新增 `serializeProfileJson()`，更新案件资料时保留 `cases.profile_json.fieldManualEdits` 附加键，不改共享 `CaseProfile` 类型，不写入 `_案件元数据.json` / 坚果云，损坏 JSON 兜底不阻塞保存。
- **A-3（路由手填登记）**：新增 `apps/server/src/profileManualEdits.ts` 并接入 `PATCH /api/cases/:caseId/profile`，仅在六字段（案号/法院/案由/我方当事人/对方当事人/第三人）值真正变化时写入 `fieldManualEdits`（不改 `cases.updated_at`，`try/catch` 兜底不阻断保存）。
- **A-4 / A-7（协作口径确认）**：放行 B 侧调用 `syncLedgerFiles` / `withDocumentTransaction` / `updateCaseProfile`；授权 B 在多模块共用面板 `CaseInfoPanel.tsx` 内做最小接线；明确 Agent 写概况默认不算手填，并预约后续 B 侧迁移编号 `0002`–`0005`。
- **验证与重启**：新增 5 项回归测试；`pnpm build`、服务端 561/561、Web 115/115、MCP 4/4、Python 委托生成器 140/140、执行计算 1/1 全绿；3090 服务已重启并在真实主库完成迁移前 `VACUUM INTO` 自动备份与健康核验。详见 [v0.137 交接](docs/handover/HANDOVER_v0.137.md) 与 [修订方案](docs/architecture/B1_MIGRATION_AND_PROFILE_GUARD_PLAN.md)。

## v0.136（2026-12-18）— 工作交接：B 侧暂停、B1 接口契约/决策简报/A 侧待实现清单与远端同步

- **性质**：工作交接（非发布）；本轮仅文档与协作状态，无生产代码、测试代码、配置、数据库或构建产物变更；未打 tag、未建 Release。
- **B 侧暂停**：用户决定 B 侧开发暂停，等待 A 侧完成 B1 迁移基座、`db.ts` 保留 `fieldManualEdits`、`PATCH profile` 手填登记与共享 seam 确认（A-1～A-4）后再恢复模块 6 画像候选；A-5/A-6 为 A 侧门禁收尾。
- **新增文档**：`docs/handover/b-side-v0.135/` 下 B1 接口契约与评审清单、`case_profile_candidates.draft.sql`、待拍板决策简报（D-D3/D-D4/D-D6/P0-5、`@oai/artifact-tool` 许可发现与不内置建议、tag/Release 建议）、A 侧待实现清单；新增 `HANDOVER_v0.136.md`、`REMAINING_WORK_v0.136.md`、`VERSION_NOTES_v0.136.md`。
- **远端同步**：前置提交 `b675c31`、`672b908` 已推送到 `origin/main`；直连 GitHub 超时，经本机代理 `127.0.0.1:7890` 推送成功；远端无 B1 分支/未关闭 PR。
- **验证**：本轮未重跑构建/测试；沿用基线 `pnpm build` exit 0、Web 115/115、服务端 572/525 pass/45 fail/2 skipped、抽取定向 17/17、LOCAL_SKILL_DIRS 4/4、Python 生成器 140 tests OK；新增文档 UTF-8 与链接检查通过。
- **交接**：详见 [v0.136 交接](docs/handover/HANDOVER_v0.136.md)、[后续待办](docs/handover/REMAINING_WORK_v0.136.md)、[版本说明书](docs/handover/VERSION_NOTES_v0.136.md)、[A 侧待实现清单](docs/handover/b-side-v0.135/A_SIDE_TODO_v0.135.md)。

## v0.135（2026-12-18）— 模块 6 证据规则/抽取纯逻辑/候选确认 UI 与 Windows LOCAL_SKILL_DIRS 修复

- **GitHub**：PR #1（v0.131）、PR #2（v0.132–v0.134）、PR #3（证据目录规则）、PR #4（抽取纯逻辑）、PR #5（画像候选 UI）、PR #6（LOCAL_SKILL_DIRS）均已合并到 `main`；未打 tag。
- **证据目录规则（PR #3）**：新增 `evidenceListRules.ts`，导出路由/`docxExporter` 统一规则归一；DOCX 新增原始文件路径列与占位提示；新增 5 项测试。全量服务端 551/504 pass/45 fail/2 skipped（45 项为既有 A/共享层 Windows 失败，新增 5 项全过）。
- **抽取纯逻辑（PR #4）**：新增 shared `docKind.ts`/`extraction.ts` 与 server `extraction/{keyPages,fieldWindows,quoteVerify,conflicts}.ts`；纯函数+17 项测试全过；`pnpm build` exit 0；未接候选表/管线。
- **画像候选确认 UI（PR #5）**：新增独立组件、纯逻辑与 7 项 SSR/逻辑测试；Web 115/115 pass；服务端候选接口/工作区接线待 B1。
- **LOCAL_SKILL_DIRS（PR #6）**：Windows 按分号解析并保留盘符冒号，兼容旧默认；新增 4 项测试通过。
- **文档**：新增 `HANDOVER_v0.135.md`、`REMAINING_WORK_v0.135.md`，同步索引/README/AGENTS。详见 [v0.135 交接](docs/handover/HANDOVER_v0.135.md)。

## v0.134（2026-12-17）— 模块 5 执行计算表 Windows 默认 Node 路径修复

- **性质**：工作交接（非发布）；分支 `fix/win-test-compat`，PR #1 仍未合并。
- **根因**：`apps\server\vendor\litigation-retainer-generator\execution_calculation.py` 默认 Node 路径写死为 POSIX `.../node/bin/node`，Windows 实际为 `node.exe`；回退 `shutil.which('node')` 在测试 PATH 中找不到，导致 `test_execution_application` 5 failures + 9 errors。本机 Node 与 `@oai/artifact-tool` 均存在。
- **修复**：新增 `bundled_node_binary(home=None, windows=None)` 按平台选择 `node.exe`/`node`，`generate_calculation()` 改用它；显式 `EXECUTION_NODE_BINARY` 优先级不变；未改断言、未删测试。新增跨平台路径单元测试。
- **验证**：不设 `EXECUTION_NODE_BINARY`/`ARTIFACT_TOOL_NODE_MODULES` 时 Python 生成器 **140 tests OK**（原 139 + 新增 1）。v0.133 的 9 个本地提交已推送至 `origin/fix/win-test-compat`（远端 `1366a6a`）。
- **文档**：新增 `HANDOVER_v0.134.md`、`REMAINING_WORK_v0.134.md`，同步索引/README/AGENTS；详见 [v0.134 交接](docs/handover/HANDOVER_v0.134.md)。

## v0.133（2026-12-17）— 绿色包移植与内置 Poppler/LibreOffice 运行时

- **性质**：工作交接（非发布）；分支 `fix/win-test-compat`，PR #1 仍未合并；本地提交、未打 tag、未推送。
- **发布线确认**：以 git 线为发布线，移植 `scripts\build-portable.ps1`、`scripts\launcher\Program.cs`、`scripts\portable\启动说明.txt`；旧 main 副本未改。
- **运行时内置**：绿色包新增 `runtime\poppler`（Poppler 26.09.0-0 portable，含 pdftoppm/DLL/poppler-data 许可）与完整 `runtime\libreoffice`（26.8.3.1，不裁剪）；构建脚本新增 `-PopplerRuntimeDir`/`-LibreOfficeRuntimeDir`、assets 复制、版本与 Office→PDF→PNG 合成转换冒烟；整包实测 3207.7 MB。
- **启动器与服务端**：启动器按自身目录注入 `LIANYUE_WORKBENCH_ROOT`/`LIBREOFFICE_BIN`/`PDFTOPPM_BIN`/`CONTRACT_REVIEW_PYTHON` 并将包内 Python 前置到子进程 PATH；服务端 `detectLibreOffice` 支持环境变量、包内与 Windows 安装路径；修复 Windows profile URL（`pathToFileURL`）、旧版 Word 兜底转换 profile 隔离、Windows DSH 启动改用 node 执行 `lib/bin.js`；打包补齐 `apps\server\assets` 避免模板注册表警告。
- **技能随包**：`contract-review` 3.4.1 与 `build-evidence-bundle` 19.0.1 复制进仓库 `skills\`；包内 Python 下合同审查 68 tests OK、证据技能 8 个自带测试通过、`office_capabilities --app-root` 两项能力 bundled available。
- **验证**：服务端 546/500 pass/44 fail/2 skipped（44 项均为既有 A/共享层 Windows 环境失败，B 侧无新增失败）、Web 108/108、MCP 4/4、Python 生成器 139/5 failures/9 errors（同基线）；绿色包在工作区外 `E:\lianyue-build\0.133\连越工作台` 构建并验证启动、health 200、`hasLibreOffice=true`；复制到另一盘符中文带空格路径启动通过。
- **文档**：新增 `HANDOVER_v0.133.md`、`REMAINING_WORK_v0.133.md`，更新交接索引、README、AGENTS；详见 [v0.133 交接](docs/handover/HANDOVER_v0.133.md)。

## v0.132（2026-12-17）— 工作交接：WorkBuddy 技能迁移（模块 4/6）与目标软件内置运行时方案

- **性质**：工作交接（非发布）；PR #1 仍未合并，未改 `main`、未打 tag、未重启服务。
- **WorkBuddy 技能迁移**：按 B 模块对口筛选，仅迁移 `contract-review` 3.4.1（模块 4 合同审查）与 `build-evidence-bundle` 19.0.1（模块 6 案卷梳理/证据卷）到 DSH 用户技能库；`contract-review` 68 tests OK 且 craft verify 6 项通过；`build-evidence-bundle` 8 个自带测试 PASS。
- **目标软件内置运行能力**：调查 `office_to_pdf`/`pdf_to_png` 不可用原因；确认本机已有完整 LibreOffice 26.8.3.1（须用 `soffice.com`），Poppler 未安装；用户决定完整 LibreOffice（不裁剪）与 Poppler 均内置到目标软件 `runtime\`，不装 Windows 系统；发布线待用户确认。
- **技能路径适配**：`build-evidence-bundle` 新增 `--app-root`/环境变量 `LIANYUE_WORKBENCH_ROOT`/`LIBREOFFICE_BIN`/`PDFTOPPM_BIN` 解析，支持目标软件内置路径（`runtime/libreoffice/program/soffice.com`、`runtime/poppler/bin/pdftoppm.exe`），不写死盘符；真实 app-root junction 验证 `office_to_pdf` bundled available。
- **文档**：新增 `HANDOVER_v0.132.md`、`REMAINING_WORK_v0.132.md` 及 5 份分项交接；详见 [v0.132 交接](docs/handover/HANDOVER_v0.132.md)。

## v0.131（2026-12-16）— 协作基线统一：B 侧 C1 文档入口收敛与模块 5 模板治理迁移

- **迁移来源与边界**：以本地已验证快照 `versions/v0.172-20261215224419.zip` 为来源，只迁移成员 B 的 C1（文档入口收敛）与模块 5（程序性材料生成模板治理/逐人当事人/生成字段校验与生成留痕）；完整保留远端 v0.130 的 8+1 架构、`nutstoreGuard`、协作文档与 A 侧模块 1/2/3/8。
- **C1 文档入口收敛**：新增 `documentAccess.ts`，预览/登记/重解析显式禁止 OCR 与视觉模型；`docParser.ts` 增加显式策略与外部调用观察钩子，保留远端 PRO 4000 OCR；Word/TXT 读写与 SuperDoc 保存统一走文档访问入口；`caseProfileExtractor` 与 `criminalReviewService` 的阅读路径改用 preview 策略。
- **模块 5 模板治理**：新增 23 份模板注册表与一致性校验、生成前多字段校验、模板版本/快照/本地生成留痕、逐人结构化当事人与配套生成器/模板；新增模板注册表、生成前校验、生成留痕三个 API，并接入前端字段定位。
- **测试**：四包构建通过；Web 108/108、MCP 4/4；B 侧 C1/模板治理专项测试全通过；服务端相对 v0.130 基线修复 9 个 retainerGeneration 用例且无新增失败，剩余失败为远端 Windows 既有环境问题；Python 生成器相对基线无新增失败（执行表相关失败因缺少 `@oai/artifact-tool`/`EXECUTION_NODE_BINARY`，既有）。详见 [v0.131 交接文档](docs/handover/HANDOVER_v0.131.md)。
- **版本与路线决定**：按用户 2026-12-16 拍板，版本号由迁移初版 v0.174 改为远端下一号 **v0.131**；OCR 继续使用远端 **PRO 4000**，不迁移连越 OCR；测试门禁在 **Windows** 运行，代码与测试保持 **macOS 兼容**。

## v0.130（2026-12-16）— 记录日志支持撤销待归口记录并恢复原文

- **待归口退出闭环**：首页「记录日志」每条待归口事项新增「撤销此条」，通过页面内二次确认执行，可「保留记录」退出；撤销后原文追加回上方编辑框，避免内容丢失并可继续修改或重新识别。
- **数据保护与幂等恢复**：仅删除尚未归口的 `daily_case_log_items`，已写入 `case_logs` 或正在记入团队待办的事项返回 409；同批其他事项不受影响，最后一条撤销后清理空批次并允许同一 `operationId` 重新提交。
- **Agent 审批与测试验收**：新增 `DELETE /api/case-logs/daily/:batchId/items/:itemId` 并接入高危审批执行器；四包构建及 `pnpm test:all` 全绿（服务端 506、Web 87、MCP 4、Python 120、计算 1），3091 隔离库真实浏览器验收撤销、保留和原文恢复通过，3090 已重启且未改动正式库待归口记录。详见 [v0.130 交接文档](docs/handover/HANDOVER_v0.130.md)。

## v0.129（2026-12-14）— 8+1 模块化路由拆分、坚果云防冲突守卫与单人主库迁出

- **架构契约与双人协作地基**：新增 [docs/architecture/modules.md](docs/architecture/modules.md) 明确 8+1 模块边界（含独立的团队办案日志与多用户任务模块、主页面方案 B 合同审查板块及临时项目契约）与坚果云防冲突 8 条红线，并写入 `AGENTS.md` 接手必读。
- **坚果云防冲突守卫 `nutstoreGuard.ts`**：统一提供坚果云同步根识别、NFC 路径归一、隐藏/临时/Office 锁/冲突副本过滤、排他硬链接不可变发布与 Markdown Frontmatter 往返序列化；接入 `ledgerService.ts` 阻断 SQLite 迁入坚果云同步目录并新增 `storageInNutstore` 状态告警；迁出坚果云时 `config.ts` 不再回写含密钥的配置到旧共享目录。
- **零回归物理拆分**：将 2,526 行 `apps/server/src/index.ts` 拆分为 `apps/server/src/routes/` 下 9 个独立模块路由文件（`index.ts` 瘦身至 165 行），预建 `modules/contractReview`、`caseAnalysis`、`drafting`、`archiveAndKnowledge` 骨架；将 `apps/web/src/api.ts` 拆分为 `apps/web/src/api/*.ts` 并保留统一聚合导出。
- **验证与主库安全迁出**：修复 `workflow.test.ts` 过期硬编码日期；四包构建与 `pnpm test:all`（服务端 504、Web 84、MCP 4、Python 120、计算 1）全绿；本机 SQLite 主库经 `VACUUM INTO` 安全迁出共享坚果云目录至 `/Users/jujun/LitigationHarnessLocal` 并重启 3090 验证 611 件案件与待归口日志完整。详见 [v0.129 交接文档](docs/handover/HANDOVER_v0.129.md)。

## v0.128（2026-12-10）— 工作日志候选案件推荐增强与历史待选补算

- **案名当事人与主体关键词提取**：当案件 `ourParties` / `opponentParties` 为空时，从案件名称中自动解析双方当事人组合（`诉`/`与`/`vs`/`控告`/`举报`/`对`）及主体关键词并按命中度排序推荐候选案件，保持自动归档严格阈值不变。
- **待选列表动态补算**：读取 `listPendingDailyCaseLogs` 时对历史 `candidates` 为空的待归类记录实时补算候选案件，已提交的「蓝冬卫」「吴晓宇vs贾永鹏」等条目无需重录即可直接显示推荐归口。
- **验证与服务**：四包构建通过，`pnpm test:all`（服务端 500、Web 84、MCP 4、Python 120、计算 1）全部通过，3090 已重启验证。详见 [v0.128 交接文档](docs/handover/HANDOVER_v0.128.md)。

## v0.127（2026-12-07）— 案件「待办与日志」合并双栏、拖拽转日志、本案最高级 AI 主控与思考动画

- **「待办与日志」合并双栏页面**：单案页签收敛为「办案 / 待办与日志 / 案件资料」（兼容旧 `deadlines` / `logs` 入口跳转），左栏展示待办节点（带状态筛选），右栏展示工作日志，左右并排同看且独立滚动。
- **模块化拖拉待办转日志**：左侧待办卡片支持直接拖拉到右侧日志栏（亦附「转日志」快捷按钮），按「拖入时自动办结原待办」开关（默认开启）原子转为工作日志并保留双向溯源徽标；右侧日志补齐原地编辑与页面内二次确认删除。
- **本案最高级 AI 事务主控 + 三层硬隔离**：双栏顶部配置直连 `todos_logs` 专属通道的 AI 主控对话框，拥有本案批量新增/修改/改期/办结待办、批量转日志、批量日志增改整理与导出权限；`dsh` 沙箱禁用 bash/fs、MCP 锁死 `LITIGATION_CASE_ID`、服务端事务逐条校验归属并拒绝跨案（403 `CASE_SCOPE_VIOLATION` 整批回滚）；删除动作在对话框内直接弹出二次确认卡片一键确认。
- **AI 思考动画**：新增 `AiThinkingIndicator`（脉冲光环、三点波浪、微光进度条、实时计时与停止按钮），接入「待办与日志」主控与「办案」路由/流式等待阶段，消除提交后页面看似卡顿。
- **验证与服务**：四包构建通过，`pnpm test:all`（服务端 499、Web 84、MCP 4、Python 120、计算 1）及隔离 Chrome 端到端验收全部通过，3090 已重启上线。详见 [v0.127 交接文档](docs/handover/HANDOVER_v0.127.md)。

## v0.126（2026-12-06）— 金助理临时屏蔽、委托手续多轮验收与分支整合

- **分支整合**：正常合并远端 v0.125 与当前分支此前的 OCR、删除二次确认及全面审计修复，保留审批中心、Qwen 三档、微信沟通记录等远端更新；远端已发布的 v0.120～v0.125 文档和标签均不覆盖。
- **金助理默认完整冻结**：新增仅显式 `KINGLEX_ENABLED=1` 才开启的启动开关；默认对整个 `/api/kinglex/*` 前缀返回 503 / `KINGLEX_DISABLED`，前端隐藏入口和第三步，不再恢复线上记录或自动打开官方会话。历史代码、凭据、Profile 与未决台账不删除、不改写。
- **本地建案与文书保持独立**：新建案件保留“建立案件 → 委托手续”两步、防重复建案、返回修改、结果失效；既有案件直接生成、单份所函、真实下载及右栏预览继续可用。
- **委托手续边界修复与测试补强**：相对 `targetDir` 在落盘前直接拒绝，避免按服务进程目录误写；六分支单双律师、多当事人、Agent 指定文书逐份回读，新增隔离 Chrome 脚本 `test-retainer-wizard.mts`。
- **验证与服务**：合并前聚焦及模板测试三轮、扩充内容矩阵三轮、独立 Chrome 两轮；合并后再完成一轮 Chrome，三个成功独立轮次共下载回读 54 份 DOCX。合并后 `pnpm test:all` 全绿（服务端 494、Web 84、MCP 3、Python 120、计算 1），四包构建通过，3090 已重启并确认 Qwen 档位保留、金助理默认关闭。详见 [v0.126 交接文档](docs/handover/HANDOVER_v0.126.md)。

## v0.125（2026-12-06）— 工作台统一 Qwen 思考档位

- 设置页新增 low/medium/high 三档，默认 low，并通过工作台现有设置链路持久化；不修改用户本机 `~/.dsh`。
- 直连、视觉 Responses、网页办案、只读庭前准备、工作流和微信 dsh 统一使用当前档位；切换后后续任务重建对应内核。
- 服务端 474 项、Web 81 项、法律 MCP 3 项、生成器 120+1 项及四包构建通过；真实 Qwen dsh low 合成提示冒烟通过。详见 [v0.125 交接文档](docs/handover/HANDOVER_v0.125.md)。

## v0.124（2026-12-06）— Agent 高危操作审批闸门（审批中心）

- 借鉴法穿的高危审批模型，在服务端工具面实现审批闸门（不换 dsh 运行时）：破坏性操作批准前只建审批单不执行，批准后按原参数执行并写回结果；指纹幂等（tool+sessionKey+规范化 args），重复发起/重复批准不重复执行。
- 风险分级：high 必须审批（含 approve_ 本身），critical 硬拒绝，常规归档/生成/新建为 medium 留痕不逐笔审批；UI 人工直连（X-Litigation-Direct-User）不挂审批，仅 agent 通道（MCP/微信主控/bash）挂起。
- 接入 5 个破坏性端点：删除案件登记、移出平台、批量移出、删除案卷文件、删除本地待办节点；审批 API（列表/批准/拒绝）仅 UI 开放。
- 前端 TopBar 新增「审批」铃铛与审批中心弹窗（参数全文、风险级、批准并执行/拒绝、执行结果）；微信主控 persona 增加「不得自行批准、不得绕过审批」防线。
- 验证：新增 3 项测试（含路由集成）通过；全量服务端 471/471、Web 81/81、四包构建通过。详见 [v0.124 交接文档](docs/handover/HANDOVER_v0.124.md)。

## v0.123（2026-12-04）— 恢复外网千问的 dsh 原生读图

- 本地工作台将已验证的律所外网千问路由切到 Responses，并为 dsh 声明图片输入。
- 同一网关的合成图对照请求确认 Responses 可读取图片。详见 [v0.123 交接文档](docs/handover/HANDOVER_v0.123.md)。

## v0.122（2026-12-04）— 微信案卷字段查询提速

- dsh 查询身份证号、地址、金额等单一案卷字段时，先定位案件，按相关性核对少量原件。
- 增加本机扫描页 OCR 及单次查询时间上限。重名、目录离线、依据不足时反馈待核内容。
- 四包构建和 549 项回归通过。真实 Qwen 与 dsh 使用仿真案卷完成核查并注明来源。详见 [v0.122 交接文档](docs/handover/HANDOVER_v0.122.md)。

## v0.121（2026-12-04）— 待办原件与微信沟通记录

- 未立项待办可直接查看原件。微信文书支持选择案件、预览推荐目录和确认转入待办。
- 主控页新增「微信 Bot 记录」，可查看收发内容、处理和回执状态，支持搜索与分页。
- 补齐微信文书测试的台账隔离，备份后撤销唯一命中的历史测试样例。详见 [v0.121 交接文档](docs/handover/HANDOVER_v0.121.md)。

## v0.120（2026-12-04）— 新增案件确认纳入看板

- 固定「确认纳入看板」按钮，增量检查优先展示候选。筛选时提示仍勾选的隐藏案件数量。
- 自动刷新保留人工勾选与分类。批量登记显示逐件失败原因，成功后可直接返回已刷新的看板。
- 四包构建、549 项回归及隔离 Chrome 的登记和重试流程通过。本机 3090 已重启。详见 [v0.120 交接文档](docs/handover/HANDOVER_v0.120.md)。

## v0.119（2026-12-04）— dsh 对话与技能驱动

- 网页案件、庭前准备、收件指导和微信的 AI 对话走 dsh。庭前准备使用只读 MCP，清空案内对话后使用新会话。
- 移除网页办案的关键词分流，使用技能识别办案指令、待办候选、指定委托 Word 和收件指导。
- 修复改判材料时按旧案件核验目录、微信查询产出缺省字段导致识别失败的问题。
- 四包构建、673 项回归和真实 Qwen 与 dsh 仿真验证通过，本机 3090 已重启。详见 [v0.119 交接文档](docs/handover/HANDOVER_v0.119.md)。

## v0.118（2026-12-04）— 产品使用流程改进

- 主清单与选案共用搜索，兼容案号格式、组合关键词和键盘切换。
- 收件箱恢复暂存，未立项待办可定位材料并下载原件；批量归档逐项显示结果，当前案就地刷新。
- 案件资料可直接生成委托手续；任务记录读取失败时显示错误和重试。
- 四包构建、671 项全量回归、隔离 Chrome 全链路通过。本机 3090 已重启。详见 [v0.118 交接文档](docs/handover/HANDOVER_v0.118.md)。

## v0.117（2026-12-04）— 生产标准审查与故障修复

- 台账迁移完成刷新后再备份，目标台账完成后切换，失败可重试。设置接口要求通过专用迁移入口变更存储根。
- 归档写入失败保留暂存件和旧页索引，材料判重核验实际原件。预览和编辑按文件路径识别，支持案卷根目录文件保存。
- 分类服务不可用时继续本地收件、庭期提取和人工归档。
- 四包构建、669 项全量回归、隔离备份恢复与 Chrome Word 下载通过。本机 3090 已重启。详见 [v0.117 交接文档](docs/handover/HANDOVER_v0.117.md)。

## v0.116（2026-12-04）— 工作台功能复审修复

- 增量检查处理离线监控根、新根基线和已排除子树，候选数量与实际列表一致。
- 收件归档先确认原件指纹，并防止同一暂存项并发入卷。案件节点成功登记后才办结对应原待办。
- 委托手续与单份所函向导保留既有当事人别名。详见 [v0.116 交接文档](docs/handover/HANDOVER_v0.116.md)。

## v0.115（2026-12-03）— 主界面同步管理入口与“点 X 没反应”修复

- 工作台标题栏新增“同步管理”；可直接管理自动检查开关、监控的同步文件夹、已排除文件夹与恢复显示，不再需要从“添加案件”的扫描弹窗进入。
- 修复点 X 没反应：经查排除标记实际已写入（08:30:32 已生成），但“识别坚果云目录”会把所有发现根重新并入监控配置，导致已排除根回到监控列表；该根下 0 个案件，看板数字也不变。
- `POST /api/scan/nutstore-roots/apply` 与元数据重建自动发现均过滤已排除根；增量扫描配置归一化、目录遍历与候选列表同样跳过排除根，旧前端或旧配置无法把根写回。
- 排除确认从 `window.confirm` 改为页面内二次确认：点 X 后行内直接显示“排除后将隐藏 N 个案件，确认？”与确认/取消，不再依赖可能被应用内浏览器拦截的原生对话框。
- 运行数据清理：移除 `/tmp/sync-root-exclusion-test-14464` 监控残留；`⭐️团队日志` 保留在已排除清单（0 个案件），可在新入口恢复。
- 验证：服务端 450/450、Web 80/80、四包构建通过；应用内浏览器实测入口、行内确认、取消与“识别坚果云目录不回加”；3090 已自动重启。详见 [v0.115 交接文档](docs/handover/HANDOVER_v0.115.md)。

## v0.114（2026-12-03）— 排除同步文件夹并级联隐藏其下已登记案件

- 扫描页默认同步文件夹的 X 不再只是“停止监控”，而是“排除同步文件夹”：写同步根标记 `_工作台-排除同步文件夹.json`、从增量扫描配置移除，并级联隐藏该根及全部子目录下已登记的案件。
- 只隐藏、不清理：平台登记、材料索引、待办、日志与案卷文件全部保留；该根下未来新增子目录自动继承隐藏，恢复同步根后自动重新显示。
- 标记随坚果云同步：另一台电脑通过自己的坚果云同步根发现标记，即使本地路径前缀不同也能隐藏；本机清单 `.excluded-sync-roots.json` 兜底。
- 新增 `GET /api/scan/excluded-sync-roots` 与 `POST /api/scan/sync-roots/exclude`；`/api/cases` 与 dashboard 统计/未来事项/最近任务统一过滤隐藏案件。
- 扫描页新增“已排除的同步文件夹”区块，显示隐藏案件数并可一键恢复显示；排除/恢复后自动刷新案件看板。
- 验证：服务端 450/450、Web 80/80、四包构建通过；临时同步根 API 端到端验证登记→排除→隐藏→恢复；3090 已自动重启。详见 [v0.114 交接文档](docs/handover/HANDOVER_v0.114.md)。

## v0.113（2026-12-03）— 微信法院短信自动下载、整批询问归档与可配置暂未归档目录

- 微信收到含 zxfw 链接的法院短信后，服务端在交给 dsh agent 前确定性下载并保留整批 PDF，不再先问「确认」；整批识别完成后只发一条汇总问题，不逐份询问。
- 案号精确匹配：询问是否整批归档到该案，按文书类型建议目录；同时登记开庭/保全待办与当天「处理法院文书」待办。仅当事人疑似或未匹配：询问归入哪个案件或回复「暂未归档」，先登记未立项待办。
- 回复「归档」整批复制到案件并登记材料；「归档到X案」按案件名/案号解析；「暂未归档/暂存」整批复制到设置目录；晚归档时未立项待办自动转为案件待办；「取消」保留文件与待办。
- 庭期/保全到期日不再用正则抓取：AI 抽取新增 `hearing.quote`/`preservation.quote` 原文引句，服务端只接受「日期合法 + 引句确实在正文中 + 日期在引句里」的结果，幻觉日期一律拒绝。
- 新增运行时设置 `unarchivedFolderPath`：首次初始化台账时询问，设置页可修改；默认 `<CASE_STORAGE_ROOT>/.intake_staging/暂未归档`，本地/增量案件扫描与实际暂存目录均自动跳过；设置成案卷根目录或其上级返回 400。
- 验证：服务端 447/447、Web 80/80、MCP 3/3、四包构建通过；临时 3091 实测设置默认路径、显式配置 200、案卷根目录 400。真实微信/iLink 与真实 zxfw 短信未主动发送，需用户实机验收。详见 [v0.113 交接文档](docs/handover/HANDOVER_v0.113.md)。

## v0.112（2026-12-03）— 手动勾选登记优先于历史排除标记

- 手动勾选登记现在会覆盖旧排除标记：清除 `_并非案件项目.md`、把 `_案件元数据.json`/旧 profile 的 `excluded` 改为 false、删除本机同路径 `case_dismissals` 记录，然后正常登记，并提示「已覆盖原排除标记」。
- AI 扫描/增量检查仍自动跳过带标记目录；只有人工明确勾选登记才会覆盖，避免无人确认时重新收回。
- `registerExistingCaseFolder` 新增 `manualOverride`，`/api/scan/register` 透传并在结果返回 `overrodeExclusion`；手动登记 item 固定带该标志。
- 验证：服务端 436/436、Web 80/80、四包构建通过；回归覆盖“标记目录默认拒绝、manualOverride 登记成功且标记清除”。3090 已自动重启。详见 [v0.112 交接文档](docs/handover/HANDOVER_v0.112.md)。

## v0.111（2026-12-03）— 移出平台写入跨机可同步排除标记

- 根因：此前「不是案件，移出平台」只写本机 SQLite `case_dismissals`，案卷文件夹没有任何标记；另一台电脑扫描同一坚果云目录时看不到排除信号，会重新登记。
- 修复：单案/批量移出在删除登记前，向案卷根目录写 `_案件元数据.json` 的 `excluded: true` 与 `_并非案件项目.md`；标记写入失败则取消移出。恢复登记自动清除标记。
- 扫描器、增量候选、手动登记均跳过带标记目录；另一台电脑已登记过的案件收到标记后从主清单、分类统计中隐藏。
- 设置 → 已排除目录新增“写入跨机标记”：真实库 20 条历史排除记录中 18 条补写成功、2 条目录不存在；再次执行幂等为 0。
- 验证：服务端 435/435、Web 80/80、四包构建通过；3090 已自动重启。详见 [v0.111 交接文档](docs/handover/HANDOVER_v0.111.md)。

## v0.110（2026-12-03）— 收件箱输入层级与全局文本框边框

- 收件箱短信外层恢复白底中性卡片，浅粉色移至真正可输入的 textarea；补充明确输入提示、常驻灰蓝边框和品牌红聚焦光晕。
- 为 `.field-control`、`.select-control` 统一提供 1px 实线边框、默认圆角与聚焦态；弹窗边框颜色改入 components 层，不再覆盖组件工具类。
- 全项目 TSX 语法树复核文本 `input/textarea/select`，31 个漏边框实例随共享类一次性修复；三个组合输入的内部透明控件和 `btn-secondary` 下拉保留单边框。
- 按用户要求，后续 UI 设计与验收仅面向桌面端，不考虑手机竖屏；本轮临时窄屏适配已撤回。
- 详见 [v0.110 交接文档](docs/handover/HANDOVER_v0.110.md)。

## v0.109（2026-12-03）— 法院短信支持归档/待办分离与未立项待办

- 收件箱短信结果改为两个独立复选框：“归档”（复制到案件目录）和“添加待办”（未立项也可）；取消归档时隐藏案件/目录控件，原件继续留在收件箱暂存。
- 新增 `standalone_todos` 表与独立待办 API：未立项时只登记明示的开庭/保全日期，不建案件、不复制文件；首页“未来事项”下方新增“未立项待办”区块，可点完成。
- 正式归档后自动完成同一收件项产生的未立项待办，避免重复提醒；无明示日期时拒绝推算并提示先归档或人工登记。
- 验证：服务端 434/434、Web 79/79、四包构建通过；API + Playwright 实测未立项待办在首页显示并可完成；测试待办已从数据库删除。3090 已自动重启。详见 [v0.109 交接文档](docs/handover/HANDOVER_v0.109.md)。

## v0.108（2026-12-03）— 添加案件支持勾选文件夹直接登记

- 添加案件菜单新增“勾选文件夹直接登记”：复用坚果云快速入口的多选目录，勾选后进入确认页，直接调用 `/api/scan/register`，不调用 AI；案件名默认取文件夹名，支持批次类型（民事/刑事/常顾/非诉）与逐个移除。
- AI 扫描报“模型扫描响应必须完整唯一覆盖”等错误时，右下按钮改为“扫描结果不完整，不能直接登记”，并提示改用「添加案件 → 勾选文件夹直接登记」跳过 AI；半批次禁止登记的安全策略保持不变。
- 新增 `manualCaseRegister.ts` 纯函数与单测；Web 79/79、构建通过；Playwright 实测菜单、24 个快速入口、勾选、确认页与取消流程；未向真实库写入测试案件。3090 已自动重启。详见 [v0.108 交接文档](docs/handover/HANDOVER_v0.108.md)。

## v0.107（2026-12-03）— 个人材料清单与办案机关所函

- 民事个人、刑事个人委托清单新增委托人身份证正反面复印件。
- 修复民事所函抬头的重叠下划线和联系方式跨页。案件资料支持填办案机关并直接生成单份所函。
- [v0.107 交接文档](docs/handover/HANDOVER_v0.107.md)

## v0.106（2026-12-03）— 文件夹选择器坚果云快速入口与默认目录记忆

- 共享 `FolderPickerDialog` 新增左侧“快速进入”：打开时自动读取坚果云同步目录，本机实测列出 23 个同步根 + 1 个本机案卷根；点击直接跳转到该目录，不再从外置硬盘逐层返回。
- 确认过的路径写入 `localStorage['litigation.folderPicker.recent']`，下次显示“最近使用”；建案向导新增 `litigation.caseParentDir`，自动回填上次选择的案件父目录。
- 影响所有使用共享选择器的入口：新建案件、委托手续保存位置、扫描监控目录、团队待办、台账初始化等。
- 验证：Web 78/78、构建通过；Playwright 实测 24 个快速按钮、点击直达 `/Users/jujun/Nutstore Files/居君&蔡晓瑜`、确认后 localStorage 写入并在重新打开时回填；3090 已自动重启。详见 [v0.106 交接文档](docs/handover/HANDOVER_v0.106.md)。

## v0.105（2026-12-03）— 修复法院短信「法庭调查」未生成开庭事项

- 根因：`extractHearing()` 关键词不含“法庭调查”；PDF 又把“法庭调查定于”拆成“法庭调查定 / 于 2026 年…”，按换行切句后关键词行无日期、日期行无关键词，`item.hearing` 为空，短信自动归档不会写 deadline。
- 修复：关键词新增法庭调查/庭前会议/听证/庭询；先按原文逐行找，找不到再折叠空白按句号重试；清理中文词间 PDF 空格与地点末尾“进行/开庭/举行”；标题写“法庭调查”，eventType 仍为“开庭”。
- 存量：本次 case_8046cd62 的《法庭调查通知》（doc_3c7f70e7）已通过现有 deadline API 补登记 2026-12-22 09:30、东莞市中级人民法院第六法庭，并与短信自动归档使用同一 operationId；dashboard 与 3090 页面已可见。
- 验证：服务端 429/429、服务端构建通过；真实文档文本抽取验证通过。运行中的 3090 仍是修复前构建，重启后新短信才会自动套用新规则。详见 [v0.105 交接文档](docs/handover/HANDOVER_v0.105.md)。

## v0.104（2026-12-03）— 委托手续生成边界修复

- 并发生成原子分配独立输出目录和案件目录，避免同案不同金额的文书互相覆盖。
- 核验收费千分位、小数位和中文金额，保持整数分格式精度；拒绝阶段错序、重复和必填事实占位。
- 12 路 CLI 并发及隔离接口、MCP、直连和 Chrome 下载回归通过。详见 [v0.104 交接文档](docs/handover/HANDOVER_v0.104.md)。

## v0.103（2026-12-03）— 委托手续定向生成与 Word 下载

- 案内 Agent 和 CLI 支持只生成指定种类，向导和 Agent 均可逐份下载案内 Word。
- 修正律师团队、个人授权书案情表述与签署行、刑事身份与阶段。保留正文标点、动态填写年份、拒绝模糊或矛盾收费。调整会见信行距及落款。
- 隔离 HTTP、真实 MCP、模拟模型直连及 Chrome 下载均通过。详见 [v0.103 交接文档](docs/handover/HANDOVER_v0.103.md)。

## v0.102（2026-12-02）— 委托手续生成：本人委托放行、单律师空槽清理、校验错误 400

- 刑事「本人委托」修复：服务端与生成器此前一律拒绝犯罪嫌疑人=委托人，本人委托这一常见场景无法生成；现凭「与被告人关系」明确填写「本人」放行，关系不明仍拒绝并在错误信息中给出填写指引，防默认照搬造假意图保留。
- 单律师文书空槽清理：只选一名律师时，会见信/律所函指派句残留「、律师」、函件联系人行尾残留「；，电话」、会见信落款孤行、授权委托书残留空白第二受委托人块；生成器新增 `_strip_lawyer_2_slots()` 四层清理，只清空文字节点不删元素，模板非文字指纹安全不变量与既有指纹测试原样通过。
- 生成接口输入校验错误由 HTTP 500 改为 400：新增 `RetainerInputError`，路由层对其与共享层 `FilingInputError` 返回 400+message，生成器/磁盘等系统错误仍 500。
- 验证：生成器 Python 110/110、服务端 427/427、Web 78/78、四包构建通过；隔离环境真实生成四类案件并逐份正文核对与 QuickLook 目验。详见 [v0.102 交接文档](docs/handover/HANDOVER_v0.102.md)。

## v0.101（2026-12-02）— 修复传票庭期未自动登记与收件箱对话输入框锁死

- 传票庭期抽取：`extractHearing` 关键词增加「应到时间/应到日期」（广东高院传票版式），日期正则容忍 PDF 排版空白（「2026 年 12 月 23 日」）；`parseDeadlineByRules` 同步容忍空白。真实传票实测：修复前抽不出，修复后两份均得 2026-12-23 14:30。
- 手动确认归档的「同时登记开庭/保全到期提醒」改为默认勾选（有抽取结果时），与案号精准自动归档同口径，律师可取消；AI 调整建议后保留手动选择。
- 收件箱对话输入框不再因暂存清单为空而禁用锁死；空清单发送由服务端兜底回复说明，空态 placeholder 同步更新。
- 存量补登记：康德公司诉梁建忠案 2026-12-23 14:30 开庭（第九法庭）已按自动流幂等 operationId 补入首页「未来事项」。
- 验证：真实传票探针 + 新增回归测试；全量测试与四包构建通过。详见 [v0.101 交接文档](docs/handover/HANDOVER_v0.101.md)。

## v0.100（2026-12-02）— 修复团队待办设置页刷新不重新发现成员

- 根因：设置页「刷新」调 `GET /api/team-todos/config`，只读缓存配置不做成员发现；发现只挂在保存配置、待办面板总览等路径上，导致工作日志目录里新建的成员文件夹在设置页怎么刷新都看不到。
- 修复：`getTeamTodoConfig()` 读取前先执行成员发现（与待办面板总览一致），设置页刷新即可识别新建成员文件夹；刷新按钮补 title 说明。
- 验证：新增回归测试（保存后新建文件夹、读取配置即可见并写回私有配置）；真实 3090 复现根因（GET config 无「居君」、sync 后有）。详见 [v0.100 交接文档](docs/handover/HANDOVER_v0.100.md)。

## v0.99（2026-12-02）— 记录日志支持「未委托事项」并计入团队待办

- 记录日志的待处理事项新增「未委托事项」勾选：不归入案件直接保存（`case_logs.case_id` 放宽为可空，存量库整表重建迁移），同时按 `daily-log-<itemId>` 幂等 operationId 自动生成团队待办（记录人=负责人=团队待办当前记录人），出现在团队待办面板你的分栏，可办结、可改派。
- 团队待办未配置共享目录或未选当前记录人时明确报错，不静默降级为普通日志；归入案件与记为未委托互斥（409）；重试幂等不重复建待办。
- 「今日已记录」中未委托日志显示"未委托事项"纯文本；logged 判定与"原案件已移出"标记不再因 case_id 为 NULL 误判。
- 同轮上线 v0.98 分类数字修复：3090 正式实例此前仍运行 v0.92 旧发布目录，本次随 v0.99 一起更新发布目录并重启。
- 验证：服务端 424/424、Web 78/78、四包构建通过；真实库 `VACUUM INTO` 复制件迁移演练通过（2 行保留、可空生效、索引重建）。详见 [v0.99 交接文档](docs/handover/HANDOVER_v0.99.md)。

## v0.98（2026-12-02）— 修复点击分类后其他分类数字变 0

- 根因：分类卡数字直接统计当前 `filtered`，而 `filtered` 已包含分类筛选；点“民事”后其他三类自然为 0。
- 修复：新增 `filterMainCaseListForCategoryCounts()`，分类卡只跟随状态、搜索、承办人，不跟随当前选中分类；列表与“当前筛选 N 个”仍按分类过滤。
- 抽出 `caseListFilters.ts` 统一搜索/承办人筛选；提示文案改为“分类数字随状态、搜索、承办人筛选实时更新”。
- 验证：Web 78/78、构建通过；Playwright 打开 3090 实测点击“民事/行政”前后四类数字保持 265/26/32/80，列表收窄为 265 个。详见 [v0.98 交接文档](docs/handover/HANDOVER_v0.98.md)。

## v0.97（2026-12-02）— 合同审查/修改不再作为独立案件

- 新增硬规则：合同审查、审核、审阅、修订、修改（含“修改合同”语序）不是独立案件；目录本身是常年顾问/项目容器时才按容器保留，已进入诉讼/仲裁/执行的合同纠纷案件不受影响。
- AI 分类提示词改为“合同审查不得判 case，子目录返回 ignore/由外层 expand 覆盖”；`toScannedCaseItem` 前再做确定性跳过，扫描完成提示“已跳过 N 个合同审查/修改子项”。
- 新增 `GET /api/cases/contract-review/candidates` 与 `POST /api/cases/contract-review/cleanup`；设置 → 本机环境新增“合同审查子项清理”，可检查并移出历史遗留案件。移出复用“这不是案件”语义：清理登记、材料索引、待办与办案会话，保留工作日志，不动案卷文件。
- 真实库只读检查命中 13 个历史独立合同审查案件；dry-run 返回 `total=13, dismissed=0`，未执行实际移出。
- 验证：服务端 423/423、Web 77/77、法律 MCP 3/3 与四包构建通过；单端口 3090 已重启。详见 [v0.97 交接文档](docs/handover/HANDOVER_v0.97.md)。

## v0.96（2026-12-02）— 自动识别坚果云同步目录与一键扫描

- 只读解析坚果云本机数据库 `~/.nutstore/db/nutstore.db`：每个 `sndconfig%` 表的 `sandbox_name` JSON 提供同步文件夹真实路径；本机识别 23 个坚果云同步根 + 1 个本机案卷根，数据库缺失/损坏时回退常见目录并告警。
- 新增 `GET /api/scan/nutstore-roots` 与 `POST /api/scan/nutstore-roots/apply`；扫描页新增“识别坚果云目录”和“一键扫描坚果云”，只扫描识别出的同步根，扫描前二次确认，结果仍人工勾选登记。
- “从案卷重建本机索引”未显式指定根时自动使用已配置根 + 全部坚果云同步根 + 本机案卷根；目录发现上限 5000→20000，避免大账号截断。
- 导出元数据报告新增 `missing` 明细：真实 503 案卷 dry-run 显示 408 可写、95 个目录本机不可访问，逐条列出便于定位未下载/已移动目录。
- 验证：服务端 419/419、Web 77/77、法律 MCP 3/3、四包构建通过；真实识别 24 个可用根、apply 已写入扫描配置、重建 dry-run 1.1 秒无截断；单端口 3090 已重启。详见 [v0.96 交接文档](docs/handover/HANDOVER_v0.96.md)。

## v0.95（2026-12-02）— 法院文书归档优先「法院文件」

- 修复收件箱真实目录加载后无条件取 `dirs[0]` 的兜底：法院文书不再被默认推荐到按中文排序靠前的「答辩意见」，改为优先本案真实「法院文件」。
- 新增共享 `recommendArchiveFolder()`：法院文书依次匹配「法院文件」→「法院程序文件/法院文书/court-docs」等相似真实目录；均不存在时建议新建顶层「法院文件」；答辩意见、起诉状、证据、委托手续、工作底稿等目录被显式降权。
- 确认归档允许自动创建默认「法院文件」；短信案号唯一自动归档、案卷内自动归档、对话指导统一复用真实目录推荐，避免不同入口落到不同目录。
- 验证：服务端 416/416（含新增 9 项目录推荐与自动建目录测试）、Web 77/77、法律 MCP 3/3、四包构建通过；真实案卷目录只读核验返回「法院文件」。正式 3090 未重启、Git 未推送。详见 [v0.95 交接文档](docs/handover/HANDOVER_v0.95.md)。

## v0.94（2026-12-02）— 案卷元数据跨机同步与本地索引重建

- 每份案卷根目录新增 `_案件元数据.json`（完整案件资料、无绝对路径、原子写、坏文件安全回退）；`case_identity_bindings` 绑定本机 caseId 与可移植身份，同一案卷换坚果云挂载路径后不再重复建案。
- 登记、列表、状态、分类、承办人、排除全部改为磁盘元数据优先；结案仍只写案卷 JSON、不写 SQLite/摘要/台账；扫描登记复用案卷内 caseId，新案首次登记写出元数据。
- 设置 → 本机环境 → 跨机同步新增“检查/导出元数据”和“检查/重建本机索引”，dry-run 不写文件或绑定；核对同步对已绑定案件路径暂不可用时保留登记，交由重建重定位。
- 不共享 `.litigation-harness.db`、`case-index.json`、`deadlines.json`、扫描状态和密钥；只同步案卷文件夹。
- 验证：服务端 416/416、Web 77/77、法律 MCP 3/3、四包构建通过；真实 503 案卷 dry-run 显示 408 可写、95 个目录缺失，未写任何元数据或绑定；单端口 3090 已重启。Python 生成器仍为 107/108（既有 `python3 -I` 环境缺口）。详见 [v0.94 交接文档](docs/handover/HANDOVER_v0.94.md)。

## v0.93（2026-12-02）— 合同审查不计入非诉专项

- 按用户规则，合同审查、合同审核、合同审阅、合同修订/修改及协议审查一律归入常年顾问，不再计入非诉专项；即使单独立项、名称带“专项”也不改变。
- AI 扫描提示词新增合同审查硬规则；扫描结果再加确定性兜底，案件名或目录名命中审查/审核/审阅/修订时，`non_litigation` 强制改为 `retainer`，并在判定依据中注明规则。
- 存量 12 件合同审查案件由非诉专项校正为常年顾问：非诉专项 97→85、常年顾问 36→48；校正前已用 `VACUUM INTO` 备份数据库，案卷文件零改动。
- 验证：服务端 397/397、Web 77/77、法律 MCP 3/3 与四包构建通过；Python 生成器 107/108，唯一失败为 `python3 -I` 隔离模式读不到用户 site-packages 的 `docx`，属本机环境既有缺口。正式 3090 未重启、Git 未推送。详见 [v0.93 交接文档](docs/handover/HANDOVER_v0.93.md)。

## v0.92（2026-12-02）— 微信自然语言切换为 dsh 原生全权限主控

- 按用户最新拍板，微信自然语言直接进入发送人级 dsh 会话，由本地/内网模型和原生工具完成意图理解与执行；不再经过团队候选正则、独立意图分类、URL 抢跑或 direct 全局问答。
- 微信 dsh 使用 `danger-full-access` 和根目录工作区，`skill-filesystem` 自动发现项目及本机专用 skill；撤除中间 channel MCP、工具白名单和 direct 备用脚本，现有单案 direct 能力不变。
- 保留 iLink 幂等与回执、明确 slash 快捷指令、文件/路径/真实写入校验；真实 dsh 子进程已验证原生 `write` 工具实际生成文件，`court-sms` 出现在可用技能列表。
- 验证：54 项微信契约、25 项 dsh 生命周期、583 项全量测试与四包构建通过。正式 3090 未重启、真实微信与真实阿里模型未调用、Git 未推送。详见 [v0.92 交接文档](docs/handover/HANDOVER_v0.92.md)。

## v0.91（2026-12-02）— 法院短信专用下载 PDF，拦截网页伪附件

- 修复微信把全国法院统一送达平台首页 HTML 下载为 `zxfw.bin` 的严重问题：完整短信链接中的三参数并未缺失，根因是任意 URL 都被通用下载器截获，绕过既有法院专用 API。
- 全国法院链接现强制走 `downloadZxfwDocuments()`；原东莞法院链接实测取得 `法庭调查通知（二审诉中）.pdf`（121,085 字节、`%PDF-`），不再把网页当文书。
- 多份 PDF 支持同名去重、整批确认/取消、逐份登记和顺序后台识别；通用下载与确认保留均拦截 HTML，历史错误 `.bin` 也不能误确认入卷。
- 验证：41 项法院/微信定向测试、原链接隔离端到端、578 项全量测试与四包构建全部通过。正式 3090 未重启、真实微信未重发、Git 未推送。详见 [v0.91 交接文档](docs/handover/HANDOVER_v0.91.md)。

## v0.90（2026-12-02）— 目录选择器新建子文件夹与单选一次确认

- 全站 8 个通用目录入口固定提供“新建子文件夹”，移除共享组件可关闭新建能力的开关；继续复用本机同源、目录名和重名校验。
- 单选删除右上“选用当前目录”预选择，当前浏览路径就是待选路径，右下一次“选定此文件夹”直接提交；创建成功后进入新目录，不再额外勾选。
- 多选保留跨目录已选清单，右上“加入当前目录”与右下“确定”明确分离；扫描根目录单选不再混入追加目录预选状态。
- 验证：575 项全量测试、四包构建通过；隔离 Chrome 实际覆盖台账、团队日志/待办、扫描单选/多选、监控及建案向导全部 8 个入口，非法名、重名、取消、双击防重复与跨目录保留均通过。
- 上线：`main` 与 `v0.90` 标签已推送，GitHub Release 已生成；正式 3090 已从独立 v0.90 发布目录启动，健康配置保持一致，线上 JS 与发布构建字节一致，团队目录弹窗只读验收通过且未发出业务写请求。详见 [v0.90 交接文档](docs/handover/HANDOVER_v0.90.md)。

## v0.89（2026-12-02）— 结案仅写案件 JSON，结案与归档分离

- 旧“结案并归档”改为“做结案处理”：只写案件文件夹 `case_profile.json`，状态为结案待归档；不写 SQLite、案件摘要或台账，不整理/合并/移动 PDF，不生成归档材料或提交律所。
- 文件状态优先于 SQLite 镜像并被列表、详情读取，坏文件安全回退；结案后仍可通过“结案待归档”筛选、打开，刷新后保持。
- 旧按钮遗留的 `archived` 误标只读恢复为待归档，不批量迁移或改写案卷；真实归档上线前拒绝新归档写入并移除单案已归档选项。
- 验证：575 项全量测试、四包构建通过；隔离 Chrome 实际点击结案，验证请求、JSON 写入、摘要/台账不变、待归档筛选与刷新打开。随后已推送 `main` 与 `v0.89` 标签，并在干净发布工作树完成四包构建及正式 3090 切换，健康检查与页面资源哈希一致。详见 [v0.89 交接文档](docs/handover/HANDOVER_v0.89.md)。

## v0.88（2026-12-02）— 取消微信发送人强制绑定门禁

- 按用户要求删除消息入口、command 和团队待办创建三层“必须绑定 from_user_id”限制；未绑定发送人不再被拒绝普通问答、案件/节点/任务查询、链接下载、归档或起草受理。
- 微信身份绑定改为可选署名：创建团队待办时依次使用有效绑定、工作台当前记录人、独立“微信发送人”身份；绑定失效或查询失败自动回退，不再阻断。
- 未绑定身份只允许微信来源使用，不伪造目录成员；模型意图校验、唯一成员匹配、operationId 幂等、写后读回和真实存储错误处理保持不变。
- 验证：微信相关 66 项定向测试、真实默认团队服务无绑定落盘读回、575 项全量测试和四包构建全部通过。正式 3090 未重启、真实微信未重发、Git 未推送。详见 [v0.88 交接文档](docs/handover/HANDOVER_v0.88.md)。

## v0.87（2026-12-02）— 我的案件分类数字跟随筛选结果

- 按用户进一步明确修正 v0.86 分类卡口径：“我的案件”下方四个分类数字与当前筛选总数均直接使用最终可见清单，不再固定统计在办。
- 状态、搜索、承办人和分类条件变化后数字实时联动；默认在办、最终归档隐藏及首页顶部独立在办统计保持不变。
- 验证：570 项全量测试、四包构建通过；隔离 Chrome 验收覆盖状态切换、搜索、分类点击及清空恢复，控制台零错误。正式 3090 未重启、Git 未推送。详见 [v0.87 交接文档](docs/handover/HANDOVER_v0.87.md)。

## v0.86（2026-12-02）— 主界面在办口径与结案归档筛选

- 主界面默认清单、顶部案件数和四类分类卡统一只统计在办；准备立案与结案待归档仍可手动筛选，但不进入默认数字。
- 最终归档从案件清单、搜索/承办人/批量选择和顶栏快速切换中彻底隐藏；底层登记、详情和真实案卷保留，绝不移动或删除目录。
- “已结案”目录规则升级为完整路径继承，覆盖直接扫描根目录、后代目录、存量登记与空白建案；登记接口由服务端补判，旧前端漏传 `closed` 也能正确归为结案待归档。
- 目录规则仅提供默认状态，律师明确改态后以人工选择为准；无需批量迁移数据库。服务端 `DashboardData.totalCases` 仍保留全部登记语义，不影响台账与微信。
- 验证：`test:all` 569 项全绿、四包构建通过；临时案卷与随机端口隔离浏览器验收默认清单、状态筛选、快速切换、归档刷新隐藏均通过。正式 3090 未重启、Git 未推送。详见 [v0.86 交接文档](docs/handover/HANDOVER_v0.86.md)。

## v0.85（2026-12-02）— 收件箱保全到期提醒登记

- 修复用户实机缺口：保全文书在收件箱归档后"未来事项"没有提醒——此前收件箱只支持开庭庭期登记，没有保全到期能力（黄伟俊案 4 份告知书已正常入卷，但待办未建）。
- 新增 `preservationCandidate` 规则提取器：识别告知书表格「实施保全措施时间 + 保全期限 + 保全到期日」三元组（校验到期日晚于实施日、日期合法）与"冻结期限至…"等非表格明示日期；法条"期限不得超过一年"等一律不误判，无日期绝不推算。
- commit 新增 `confirmPreservation`：按不同到期日各建一条「保全到期」待办（30/15/7/1 天提醒、operationId 幂等）；重复拖入同一文书走 duplicate 分支也能补登记（存量补登记通道）；登记失败单独标注 `preservationError`，不影响归档。
- 前端待确认清单新增保全到期复选框与到期日列表；案号精准匹配自动归档时含明示到期日则自动登记。
- 验证：11 项新测试（真实告知书样例、幂等、dup 补登记、失败容错）全过；`test:all` 563 项全绿、四包构建通过。存量文书补提醒：重启后重新拖入告知书并勾选即可。正式 3090 未重启、Git 未推送。详见 [v0.85 交接文档](docs/handover/HANDOVER_v0.85.md)。

## v0.84（2026-12-02）— 收件箱短信卡片常驻边框与文件批量收集分析

- 修复"卡片没有边框、点击之后才有边框"：Tailwind preflight 将边框宽度置 0，既有样式只改颜色；短信卡片改为 `border-2` 常驻 + 加深底色与阴影，短信与聊天输入框补显式实边框，不再依赖 focus outline。
- 拖文件交互改为"先收集、后统一分析"：拖放/选择/总览与案件卡片带入的文件统一进入待分析队列，可陆续追加、逐份移出、清空；点击「开始分析 N 份材料」整批一次识别（同案材料一批处理）。分析中可继续追加，传输失败整批退回队列，一键清空同步清空队列。
- 验证：四包构建通过；`test:all` 552 项全绿。本轮纯前端交互，无接口变更；正式 3090 未重启、Git 未推送。详见 [v0.84 交接文档](docs/handover/HANDOVER_v0.84.md)。

## v0.83（2026-12-02）— 微信法院文书关联、庭期与失败留痕实机整改

- 微信文书关联改为「规范化案号唯一命中优先；案号为空/未命中时，最长当事人名在案件名中唯一命中兜底」。案号多命中、当事人多命中或零命中仍不猜。**该兜底只用于微信文书分析与待办，不放宽收件箱/法院短信仅案号精准命中才自动归档的规则。**
- 日期正文校验兼容「2025 年 12 月 16 日」等 PDF 排版空白，仍要求日期明示且绝不按财产类型推算；庭期缺失/未通过校验会明确标待律师确认。真实传票 dry-run 成功关联黄伟俊案并生成 2025-12-16 14:30 开庭计划，未写正式台账。
- 无正文、结构化失败与异常统一写入「识别未完成」及具体 `pendingNotes`；卡片由只显示数量改为展示真实原因。3090 重启后用真实扫描件确认状态接口可见 MinerU `upstream_invalid_api_key` 与备用通道 503 `task_timeout`，故当前阻塞是上游任务服务，不是 Key 未配置。
- 验证：微信相关 66 项、全量 552 项测试全绿，四包构建通过；测试登记与临时副本已清理。真实微信重发完整链路及上游 OCR 恢复后验收仍待做。详见 [v0.83 交接文档](docs/handover/HANDOVER_v0.83.md)。

## v0.82（2026-12-02）— 纯磁盘案卷案号匹配修复与短信入口 UI 醒目化

- 修复用户实机反馈的严重问题：黄伟俊传票被判"查无此案"。根因是案件资料的案号/当事人字段为空、卷内 29 个文件零登记，案号只在磁盘文书正文里。新增 `caseNumberIndex`：案名/目录名对峙双方解析 + 登记当事人宽松召回候选（带"行政诉讼/上诉"等非对峙案名防护、公司名截断、粘连案由短前缀），再只读核验卷内文书的规范化案号交集（兼容数字间空格）；**唯一命中才升级为 case_number 精准匹配**，多案命中或无交集 fails-closed，维持单独提问。
- 核验全程只读、纯文字层（skipVision），不调视觉模型、不走 MinerU、不改写案件资料；`normalizeCaseNumber` 迁入口径并在 intakeEngine re-export，既有引用不受影响。
- 收件箱法院短信输入区升级为醒目卡片：图标标题、「自动下载文书 / 案号精准匹配自动归档」徽标、规则说明、两行输入与主色「下载文书并识别归档」按钮。
- 验证：新增 9 项测试全过；**真实黄伟俊案卷只读核验 474ms 唯一命中**（案号 2025粤0307民初50070，证据为卷内传票），异号负面对照拒绝；`test:all` 552 项全绿、四包构建通过。正式 3090 未重启、Git 未推送。详见 [v0.82 交接文档](docs/handover/HANDOVER_v0.82.md)。

## v0.81（2026-12-02）— 法院短信自动下载文书与案号精准匹配自动归档

- 收件箱「识别短信」升级为自动化链路：粘贴法院短信或送达链接 → 自动下载全国法院统一送达平台（zxfw.court.gov.cn）的法院文书（公开 JSON API 直连，免浏览器；API 20s/下载 60s 超时、单份 20MiB、单批 10 份、PDF 魔数校验）→ 复用既有解析与模型分析 → 生成归档建议。
- **按用户拍板的规则自动归档**：仅「案号全文唯一精确命中已有案件」（`matchMethod === 'case_number'`）才自动提交归档，复用既有指纹校验、目录断言、sha256 内容去重与庭期幂等登记；无案号、案号查无此案、多案同号、仅当事人匹配、仅模型判断，一律保留待确认并在收件箱对话区逐条单独提问。无链接短信维持人工确认，不自动归档。
- 其他送达平台（广东/集约/湖北/司法送达网）本版降级为手动下载指引 + 短信文本照常识别；下载失败回退文本识别并附原链接；自动归档失败项回捞到待确认清单。
- 验证：新增 21 项测试（pdf-lib 现场生成带文字层真实 PDF + mock fetch，覆盖全链路自动归档落盘、重复送达幂等、多案同号 fails-closed 等）；`npx pnpm test:all` 540 项全绿（服务端 355、Web 73、法律 MCP 3、Python 108、执行金额表 1），四包构建通过。**真实送达链接未实机验收**，字段适配如有差异集中在 `smsDelivery.ts`。正式 3090 未重启、Git 未推送。详见 [v0.81 交接文档](docs/handover/HANDOVER_v0.81.md)。

## v0.80（2026-12-02）— 微信法院文书：远程 OCR 兜底与明示日期自动入待办

- 按用户确认的边界落地：**扫描件（本地文字层为空）自动提交远程 MinerU**（复用 `parsePdfWithMineru` 的串行队列/逐页分片/19MiB/隐私守卫，不另写队列）→ 结构化抽取文书类型、案号、开庭信息、保全标的与**明示到期日**（`skills/wechat-court-document/SKILL.md` 正文作为抽取模型 system prompt）→ 规范化案号唯一关联案件 → 汇总摘要与关联分析以纯文本发回微信。
- **待办写入红线**：开庭传票有明示庭期且案件唯一 → 记「开庭」；保全文书有**明示到期日**且案件唯一 → 记「保全到期」（记录案号、保全内容、到期日，提醒默认 [30,15,7,1]）；到期日缺失或案件歧义 → **不落待办、不推算**（银行账户1年/股权2年/不动产3年不作为推算依据），回「待律师确认」。代码层 `verifyExplicitDate` 二次校验日期确实出现在正文里，丢弃模型幻觉/推算日期。
- 下载识别改为后台异步（MinerU 最长 10 分钟，不阻塞微信长轮询）；用临时副本避免确认 rename 竞态；结果写回 `downloadedFiles[].documentAnalysis` 并在卡片展示。
- 验证：`npx pnpm test:all` **508 项全绿**（服务端 323、Web 73、法律 MCP 3、Python 108、执行金额表 1），四包构建通过；微信相关 63 项独立跑测含 6 项新回归。**真实 MinerU 云端调用与真实微信重发法院文书端到端待用户验证。** [v0.80 交接文档](docs/handover/HANDOVER_v0.80.md)

## v0.79（2026-12-02）— 收件箱对话指导 AI 分拣

- 收件箱待确认清单下方新增聊天窗口：律师用自然语言指导收件箱 AI（如「这份属于张三案，不是李四案」「把这三份都归到某某案」），模型一次调用返回中文回复 + 结构化变更动作（改判/解除关联案件、改目录、改规范文件名、修正匹配理由、补充新建案件建议），支持多轮对话与纯答疑（不变更）。
- 服务端新增 `POST /api/intake/guidance` 与 `applyIntakeGuidanceUpdates` 校验层：幻觉 intakeId、不存在的 caseId、非法目录整项拒绝且绝不部分应用；变更仅写回暂存区 `bundle.json`，最终归档仍需律师逐条确认，开庭登记与新案诉讼地位保持人工勾选；复用暂存正文缓存，不重新解析、不走 OCR。
- 前端对 AI 变更项刷新建议并保留律师已填的确认字段；AI 建议新建案件时自动选中「新建案件」并预填案名/案号/法院；对话中明示「已调整/未执行」明细；未配置模型时坦白降级为手动调整指引。
- 验证：新增 11 项指导引擎测试；`npx pnpm test:all` 519 项全绿（服务端 334、Web 73、法律 MCP 3、Python 108、执行金额表 1），四包构建通过。真实模型多轮对话待实机验收；正式 3090 未重启、Git 未推送。详见 [v0.79 交接文档](docs/handover/HANDOVER_v0.79.md)。

## v0.77（2026-12-02）— 金助理 API 立案通道实机跑通保存项目

- 用工作台 API 通道真实完成建案、利冲/查重、准备单、表单核对、批准与项目保存；确认官方保存端点，自动补齐后台校验依赖的隐藏字段，取得真实项目编号并经官方详情接口独立回查，台账自动登记回执。
- 修复逐项代点导致的表单联动清空、弹层遮挡、校验重置后向导不恢复、申请页需人工导航等问题；提交通道改为页面内官方同源请求，工作台只捕获端点与回执。
- 502 项全量测试与四包构建通过。申请立案未提交：新版申请页仍要求合同文档、敏感类型与审批人，且官方默认审批链与旧规则不一致；详见 [v0.77 交接文档](docs/handover/HANDOVER_v0.77.md)。正式 3090 未重启、Git 未推送。

## v0.76（2026-12-02）— 微信下载文件的信息提取与摘要回执

- 针对 iLink 无媒体发送能力，改为「本地解析文件正文 + 对话模型抽取关键信息，把结构化摘要当普通文本发回微信」：下载回执与确认回执都带【文件内容摘要】，并持久化到 `downloadedFiles.summary` 供工作台卡片查看。
- 隐私模式、模型不可用或超时时自动降级为本地正文摘录（不把内容额外发往云端）；解析不出正文则返回空、绝不阻断下载。新增 `POST /api/wechat/files/:id/summary` 可对历史文件按需重新提取并 `sendText` 补发；卡片加「发摘要到微信」按钮。
- 验证：四包构建通过；微信相关 57 项测试全绿（含 5 项新回归）。**实机**：对历史电子发票提取出 271 字结构化摘要（发票号码、开票日期、购买方/销售方、金额、税率、税额、价税合计、案号）并成功发到微信。
- 如实记录：`test:all` 本轮有 3 项失败，全部在 `kinglexApiWorkflow.test.ts`（`entries.filter is not a function`），来自并行会话未提交的金助理改动，与本轮无关。 [v0.76 交接文档](docs/handover/HANDOVER_v0.76.md)

## v0.75（2026-12-02）— 微信下载文件交付链路修复

- 修复发票下载链接「下载成功却看不到/拿不到」：下载按文件魔数（`%PDF-` 等）与 `Content-Type` 补正确扩展名；确认后登记到 `downloadedFiles`，服务启动时补登记历史无扩展名文件（本次那张电子发票已补为 `1796172466349-exportDzfpwjEwm.pdf`）。
- 新增 `GET /api/wechat/files/:id/preview`（暂存区白名单内联预览）与 `POST /api/wechat/files/:id/save`（复制到案件 `06_待确认收件箱/待人工复核归档` 并 `registerCaseFile` 登记台账，源文件保留、绝不改动已有案卷文件）；前端卡片新增「最近下载文件」可打开与另存到案卷。
- 验证：`npx pnpm test:all` 312 服务端 + 73 Web + 3 法律 MCP + 108 Python + 1 执行金额表全通过；四包构建通过；预览 200/PDF、参数校验 400、隔离目录另存成功（文件一致、登记 1 条）均已自检。**真实微信重发验证与把文件发回微信窗口（需 iLink 媒体发送）留待后续。** [v0.75 交接文档](docs/handover/HANDOVER_v0.75.md)

## v0.74（2026-12-02）— 金助理工作台 API 一键执行

- 新增 `POST /api/kinglex/filing/execute`：一次调用完成 `begin`、官方页面内同源 API 提交、回执自动登记；结果不明保留未决状态并回查。
- 新增官方写接口契约学习与重放，只保存端点、方法、字段名，不落业务值或凭据；请求体取自官方表单序列化，不跨浏览器调用。
- 向导主按钮改为「通过 API 保存项目／申请立案」，补录回执保留为异常恢复路径。494 项全量测试与四包构建通过。
- 正式环境本轮未保存项目、未申请立案。真实线上一键执行待用户自行验收或明确授权专用测试批次。 [v0.74 交接文档](docs/handover/HANDOVER_v0.74.md)

## v0.73（2026-12-02）— 金助理私有会话隔离

- `KINGLEX_DATA_ROOT` 同时隔离台账、凭据和浏览器资料。隔离实例使用独立浏览器，忽略全局金助理凭据。
- 官方表单不保存演练在当次隔离浏览器内登录。凭据隔离回归、488 项全量测试及四包构建通过。
- 正式站点实测登录、新建表单及双方当事人利冲检索。项目保存与审批提交受测试客户档案限制。 [v0.73 交接文档](docs/handover/HANDOVER_v0.73.md)

## v0.72（2026-12-02）— 全功能回归与缺陷修复

- 修复执行申请跨目录导入，扩展全量测试入口，纳入法律 MCP、文书生成器和执行金额计算表。
- 修复切案回写、归档归属、文件保存冲突、扫描完整性、阅卷混合页与重试。加强台账迁移排他写入和总控预演与应用一致性。
- 修复委托向导恢复当事人、金助理准备单身份和回执校验。微信敏感命令采用本机绑定，团队待办保存目录后立即发现成员并保留冲突历史。
- 四包构建及 487 项测试通过。隔离界面实测委托文书生成，隔离 HTTP 实测建案、文本保存、节点办结和团队派活。外部业务实测范围见 [v0.72 交接文档](docs/handover/HANDOVER_v0.72.md)。

## v0.71（2026-12-01）— 坚果云团队待办与微信派活

- 从工作日志目录第一层发现成员，按负责人分栏；支持派活、自己记录、办结、历史搜索、回复、恢复和改派，记录人与负责人分离。
- 每个 item/event 独立不可变文件，排他写入、原子发布、路径/大小校验；状态事件带基线，冲突不静默覆盖；本机私有配置保存目录、记录人和微信身份绑定。
- 微信支持自然语言待办/派活，模型结构化校验、发送人显式绑定、消息幂等、落盘读回后回执；处理成功后才推进游标，回执失败不重复执行。
- 首页新增团队待办入口，设置页支持目录、成员和微信绑定直达；不修改案件预览右栏。
- 最终服务端 **232/232**、Web **55/55** 测试及四包构建通过；真实后端＋隔离 GUI 已跑通发现成员→派活→办结→历史回复→恢复→改派。真实坚果云跨机和真实微信未调用，正式 3090/远端未变更。 [v0.71 交接文档](docs/handover/HANDOVER_v0.71.md)

## v0.70（2026-12-01）— 委托手续与金助理核心流程复审整改

- **委托文书纠错与闭环**：当事人、律师、罪名/案由和费用统一事实源；刑事缺被告人/罪名、民事缺案由/主体类型等不再生成假事实；金额与比例严格校验，常法期限不再一律“壹年”。保存位置一次明确确认，结果变化失效；原子排他复制、并发唯一命名、中途失败回滚，生成后直接预览。
- **准备单减法**：自动会话检查，利冲/查重一次执行并生成真实依据；当事人逐人唯一匹配并保存官方 ID/证明；人员默认失败降级人工，最终表单改系统摘要＋一次勾选，法援禁用不再误作非法援。
- **状态机与审批修复**：已有项目/流程/审批/最终确认/回查进度均冻结，禁止重新准备清空进度；已有项目审批回读提前可达，观察与登记分离并校验指纹竞态；手工审批链摘要旁路被封堵。
- 最终服务端 **203/203**、Web **46/46**、生成器 Python **107/107**、四包构建通过；隔离 GUI 11 类场景、QuickLook 固定/半风险合同及官方两轮不保存 smoke 通过。真实审批选择器和在线唯一当事人结果未实测，正式 3090/远端未变更。 [v0.70 交接文档](docs/handover/HANDOVER_v0.70.md)

## v0.69（2026-12-01）— 精确刑事阅卷、可中断办案引擎与立案效率整改

- **刑事阅卷正式上线**：左栏逐份勾选任意 PDF（不再全案或整目录），只读预检、扫描件 OCR 子集确认、冻结 SHA 快照、分批 direct 阅读、检查点、取消/续阅和四份 MD 成果；出处校验范围与真实页码/OCR 行号，原卷只读，不生成 Word。
- **办案不再永久 loading**：任务 start/heartbeat/cancelled SSE、停止按钮、总/空闲超时、断流终态和遗留 running 对账；dsh 取消关闭 runtime，运行开始后的错误或取消不再偷偷启动第二通道。
- **金助理按真实页面改选项**：143 条类别、21 项审级、公益三态、团队/人员回读；固定收费与半风险共用结构化费用，新增前期金额 `upfrontFeeCents`，默认审批人为叶慧如（风控专员），审批链和 empId 必须在申请页真实回读，删除手输摘要。
- **首页与案件管理**：案卷待复核专用队列、逾期待办明确口径；资料直接编辑自动保存；通用批量选择支持“结案并归档”和“这不是案件”，均不移动物理案卷。
- 最终服务端 **179/179**、Web **41/41** 测试与四包构建通过；虚构案卷浏览器 E2E 覆盖 3 选 2 阅卷、四份成果、停止永久任务、自动保存、待复核和两种批量操作；金助理真实控件不保存回读通过。叶慧如真实审批页、真实模型长卷质量及真实 MinerU 未测，正式 3090/远端未变更。 [v0.69 交接文档](docs/handover/HANDOVER_v0.69.md)

## v0.68（2026-12-01）— 旧版 .doc 纳入磁盘检索 + 微信实机验证

- 按用户要求「doc 一定要纳入」：`diskSearch` 的 `READ_EXT` 加入 `.doc`/`.wps`/`.rtf`；新增 `readLegacyWord`，优先 macOS `textutil -convert txt -stdout`，兜底 LibreOffice 转 `/tmp` 独立临时目录（用完清理，**绝不写案卷目录**）；每目录片段上限 12→18，避免前几个 docx 填满上限把 .doc 挤掉。
- 验证：服务端 **153/153**、Web **20/20** 测试与全量构建通过；`追加财产线索清单.doc` 读出 662 字；针对性问答「财产线索清单里写了哪些保全措施」命中两个 `.doc`，模型读出保全措施、保全金额、案号并注明出处；身份证号问答仍由起诉状 docx 正确作答。
- **实机出站**：用本机绑定凭据与最近会话 ID 调 `sendText`，把一条由模型基于起诉状生成的回答发到微信助理，发送成功；3090 重启后绑定保留。PDF 按用户要求留到以后。 [v0.68 交接文档](docs/handover/HANDOVER_v0.68.md)

## v0.67（2026-12-01）— 微信助理改为纯文件系统检索（不查数据库）

- 按用户要求「不用查数据库，不可能所有信息都入库」：作答路径删掉 `searchEvidenceGlobal`／`searchDocumentsGlobal`，`diskSearch` 也不再依赖 `listCases`，改为从 `caseStorageRoot` 及其上两级目录按目录名定位案卷文件夹（纯文件系统）。
- 只读遍历所有 `.docx`/`.txt`/`.md`（起诉状/身份证类加权优先），`mammoth` 提取正文；目录定位只用 ≥3 字长词并按分排序，修掉短前缀「黄伟」误命中「黄伟康」目录、以及错误目录先填满片段上限挤掉正确目录两个坑。
- 服务端 **152/152**、Web **20/20** 测试与全量构建通过；纯磁盘端到端：51ms 定位「黄伟俊vs王路 民间借贷纠纷」并命中起诉状 docx，模型 1.3s 给出身份证号与出处，无门禁文案。 [v0.67 交接文档](docs/handover/HANDOVER_v0.67.md)

## v0.66（2026-12-01）— 微信助理补上案卷目录磁盘检索

- 修复「起诉状 docx 里明明有身份证号却找不到」：诊断发现 `case_cbf6e0d2` 在台账 `documents` 登记 0 个文档、`document_pages` 0 页，而案卷目录实际有 29 个文件（含 `【3份】民事起诉状（黄伟俊vs王路）.docx`）；v0.64 只查数据库、没翻磁盘。
- 新增 `diskSearch.ts`：按检索词挑最多 3 个相关案件目录，**只读**递归遍历（深度 ≤6 / 300 文件 / 12 个读取，绝不改写案卷文件），`mammoth` 提取 `.docx` 正文并优先截取身份证号上下文；`globalAnswer.collectMaterials` 改为 async 合并「台账正文 + 文件名线索 + 磁盘原件」。
- 服务端 **152/152**、Web **20/20** 测试与全量构建通过；真实端到端：磁盘检索 149ms 命中起诉状，模型 2.3s 直接给出身份证号与出处，无门禁文案。3090 重启后绑定保留。 [v0.66 交接文档](docs/handover/HANDOVER_v0.66.md)

## v0.65（2026-12-01）— 案件总览四类业务统计与紧凑卡片

- 案件列表上方新增民事／行政、刑事、常年法律顾问、非诉讼专项四类统计，采用全部登记口径；未分类单独提示，不误归民事。点击分类卡可筛选，再次点击恢复全部，并与既有类型下拉框同步。
- 复用浅蓝、浅红、浅绿、浅琥珀分类色；压缩案件卡片留白、标题区和间距，桌面调整为两/三/四列响应式网格，底部信息行补充类别徽标。
- 新增分类统计纯函数与单元测试；服务端 **151/151**、Web **20/20** 测试及前端生产构建通过。3090 实测四类数字、筛选联动、390/900/1440/1600px 布局与零控制台错误。 [v0.65 交接文档](docs/handover/HANDOVER_v0.65.md)

## v0.64（2026-12-01）— 微信助理去掉「先锁定案件」门禁，直接跨案件作答

- 用户明确要求「问什么就答什么，不用先锁定案件」：删除全部案件定位前置（caseId 判定、候选召回、澄清、冲突文案），自然语言直接 `answerGlobally`：从原话取检索词（补齐短前缀，解决「身份证号」vs 材料「身份证」）→ 跨案件检索已解析正文片段与文件名线索（扫描件无正文也能命中）→ 对话模型直接回答，禁止反问／要求补充案号／编造事实。
- `apps/server/src/db.ts` 新增 `searchEvidenceGlobal` 与 `searchDocumentsGlobal`；新增 `wechatChannel/globalAnswer.ts`；斜杠快捷指令保留。
- 服务端 **151/151**、Web **20/20** 测试与全量构建通过；真实台账 + 真实模型端到端验证：问「黄伟俊的身份证号」→ 命中 3 份材料，模型 2s 内如实作答且不含任何门禁文案。3090 重启后绑定保留。 [v0.64 交接文档](docs/handover/HANDOVER_v0.64.md)

## v0.63（2026-12-01）— 微信助理自然语言改由模型判定案件

- 修复「智能体抽风」：此前自然语言被规则层「案件定位」门禁挡住，`findCaseInText` 用字符串切人名判冲突/判唯一，「黄伟俊」被「黄伟」误命中后反复回固定冲突文案，**模型一次都没被调用**；真实台账里「张谢欢案件」也定位不到。
- 改为模型全程干活：`recallCases` 只从用户原话取词做宽松召回 Top20（不再切案件名猜人名），`resolveCaseWithModel` 由对话模型判定 `caseId` / 今日概览 / 需要澄清，校验候选外 id 防幻觉，`defaultRunAgent` 把原话交给 dsh 带案件材料与法律 MCP 工具真正回答；模型失败降级给候选，绝不静默猜案件。斜杠快捷指令保留。
- 服务端 **152/152**、Web **18/18** 测试与全量构建通过；真实模型调用验证：黄伟俊 2 句 → `case_cbf6e0d2`、张谢欢 2 句 → `case_cfe1ec9b`，召回 5 个候选、判定耗时 0.9–1.6s，均交给 Agent。3090 重启后绑定保留。真实 dsh 回答待实机。 [v0.63 交接文档](docs/handover/HANDOVER_v0.63.md)

## v0.62（2026-12-01）— 修复新增文件夹检查无入口

- 案件总览工具栏常驻「新增检查」按钮（增量扫描配置/候选），不再依赖「发现 N 个新增案件」横幅（配置为空时横幅永不出现，形成死胡同）。
- 「重新扫描」更名「核对同步」，tooltip 明确：清理文件夹已删除/移走的登记，只删平台登记、不动任何文件，外置盘未挂载自动跳过保护。
- 验证：前端 `tsc -b` + `vite build` 通过，服务端返回资源哈希与新构建一致，刷新即生效。

## v0.61（2026-12-01）— 疑似误扫批量核查与批量移出

- **只读审计**：`GET /api/case-audit/suspects` 按「嵌套在另一已登记案件内／路径含不纳入看板／路径含已结案」三组计算（同一案件可多组归属，按 caseId 去重）；真实台账结果：嵌套 329、不纳入看板 126、已结案 258，去重合计 521。
- **批量移出**：`POST /api/case-audit/bulk-dismiss` 在单一事务内写入排除清单并删除平台登记（材料索引/待办/日志/会话随外键级联），逐案关监听、最后统一同步一次台账；已不存在项跳过；物理文件夹不删除、不移动、不写标记。
- **前端**：案件总览工具栏新增「批量核查」按钮，弹窗支持分组 Tab、全选当前分组、逐项命中标签与父案件名、预览确认与完成页；移出后自动刷新案件列表。
- **设置联动**：批量移出项进入「已排除目录」，可恢复登记或解除排除；扫描不会收回。
- **验证**：148/148 测试通过（新增审计分组与批量移出用例，断言物理目录逐字节不变）；真实台账只读审计与 SQL 统计一致；双端构建通过并重启 3090。未执行任何真实批量移出，等待用户在工作台确认。

## v0.60（2026-12-01）— 单案「这不是案件」移出平台（物理文件夹零改动）

- **入口**：单案 →「案件资料」页签底部新增「这不是案件？」区块，二次确认弹窗明示「将删除哪些平台数据」与「物理文件夹与文件完全不动」。
- **后端**：新增 `case_dismissals` 排除清单表与 `dismissCase`（事务内写排除记录 + 删除 cases 行，材料索引/待办/日志/会话随外键级联清理）、`restoreDismissal`（按快照无侵入重登记）、`removeDismissal`（仅解除排除）；新增 4 个接口。
- **扫描联动**：扫描前载入排除清单（含 realpath，兼容 macOS 软链），排除目录不送 AI、不出结果，且不连带跳过子目录；直接选中已排除目录时明确提示。
- **替换旧机制**：移除状态下拉中的「并非案件项目」及卡片筛选；旧接口保留仅作兼容，新流程不写 `_并非案件项目.md`。
- **设置页**：新增「已排除目录」Tab，可恢复登记或解除排除（均不碰文件）。
- **验证**：146/146 测试通过（含「物理目录条目逐字节不变」「扫描不送 AI」「恢复回填快照」）；3090 线上冒烟（合成案件）全链路通过并清理；双端构建通过。

## v0.59（2026-12-01）— 修复「选中案件文件夹却扫描不出来」

- **根因**：扫描器对用户选定的根目录只收集子目录、从不判定根目录自身，导致"文件夹本身就是案件"（如「样例仲裁案」根下直接放仲裁申请书、组庭通知）时扫描结果永远为 0。
- **修复**：根目录生成 depth=0 快照并置于队列首位参与 AI 判定；全盘模式的系统起始根仍只下钻；extraRoots 追加目录同样参与根判定。
- **保护**：根目录被判案件但无直属文件且子目录 > 8 时按容器展开（防多案合并）；根判定为案件后剔除其后代重复案件；AI 未回传 `.` 时按文件夹名兜底匹配；展示 relPath 由 `.` 改为文件夹名。
- **验证**：140/140 测试通过；本机 3090 用真实模型扫描真实目录「样例仲裁案」，识别为「样例仲裁案」（civil，置信 0.97）并正确标记已登记；原目录零改动。

## v0.58（2026-12-01）— 工作日志本机署名与客户版 Word／JPG 导出

- **本机署名**：设置页从既有律师名册选择「我的工作署名」，不需要账号或密码；选择仅保存于本浏览器，不同步到坚果云。手工日志与首页日志保存 `authorId + authorName` 快照，名册改名、删除和跨案分配均不改写登记时作者。
- **客户 Word**：单案「日志」页一键导出两列表格，按工作日期正序、同日合并、保留全文；客户文件不显示律师姓名或内部字段。补齐 macOS 中文正文字体、标题字体和本机日期。
- **JPG 时间轴**：复用 MQC 专用渲染器，使用原文短摘要和连越标识，不经过模型改写；Word／JPG 唯一命名并登记到本案「客户工作日志」目录。JPG 失败时保留 Word 并明确 warning，空日志不导出。
- **接口与技能**：新增 `POST /api/cases/:caseId/logs/export` 和 `case-work-log-export` skill；单案对话框支持自然语言直接导出，法律 MCP 新增 `export_case_work_logs`；导出端点纳入本机来源保护，JPG 渲染需要本机 Python 3 + Pillow。
- **验证**：服务端 **137/137**、Web **18/18** 测试与全量生产构建通过；真实 MQC JPG、macOS QuickLook Word 及独立 7107 虚构案卷 GUI 导出验收通过。MQC 全量回归为 94/150，其余均为本机缺 Graphviz `dot` 的既有环境失败。 [v0.58 交接文档](docs/handover/HANDOVER_v0.58.md)
- **同仓库文档**：《刑事阅卷功能详细实施规格》v2.0 已发布，明确左栏多选目录、父子半选、范围快照和四份纯 MD；**刑事阅卷功能尚未实施**。

## v0.57（2026-12-01）— 微信助理实机打通 + 自然语言询问

- **实机确认**：关掉手机 VPN 后扫码绑定成功，微信发文字能收到工作台回执，整条链路跑通。此前「网络错误，请稍后再试」的根因是 VPN/代理拦截微信 liteapp 访问腾讯 iLink，不是微信阻止或代码问题（官方 Issue #242 仍 Open）。
- **自然语言直接可用**：从句子定位案件（全名/案号/当事人名），唯一命中才交给工作台现有 `runAgentTurn` 真正回答；多命中回候选要求补充案号、无命中给友好提示并列最近案件，坚持「不设默认案件」。斜杠快捷指令保留，未知斜杠改为明确提示。
- 自然语言先回「已收到，正在处理…」受理提示（Agent 可能耗时）；真实执行落 `task_runs` 并回带任务 ID 的摘要；Agent 执行器与案件列表可注入，离线测试不拉起 dsh 内核。重启后已绑定状态不再短暂显示「未启用」。
- 服务端 **133/133**、Web **17/17** 测试与全量构建通过；3090 重启后 `bound: true` 保留、无需重新扫码。真实 Agent 回答质量/耗时待用户复测。 [v0.57 交接文档](docs/handover/HANDOVER_v0.57.md)

## v0.56（2026-12-01）— 修复微信助理扫码二维码字段

- 实机反馈「扫码只显示一串数字」定位为字段用错：腾讯官方协议中 `qrcode` 只是 `get_qrcode_status` 的轮询 token（32 位十六进制串），**展示给用户扫的是 `qrcode_img_content`**（实测为 `https://liteapp.weixin.qq.com/q/...`，HEAD 返回 `text/html`，须编码成二维码而非当图片加载）。二维码 PNG 改用该字段生成并禁缓存。
- 点「扫码绑定」改为每次重新取码；进程重启后自动恢复扫码轮询，避免二维码能扫但无人处理；前端二维码 URL 加版本参数强制刷新。
- 新增字节级回归：端点返回的 PNG 与 `qrcodeImgContent` 生成的一致、与轮询 token 生成的不一致。服务端 **131/131**、Web **17/17** 测试与全量构建通过；正式 3090 重启后状态恢复 `qr_pending`、二维码端点 200。真机绑定仍待复测。 [v0.56 交接文档](docs/handover/HANDOVER_v0.56.md)

## v0.55（2026-11-30）— 微信助理（微信 ClawBot 远程控制）落地

- 新增微信助理：微信侧复用微信 ClawBot / iLink Bot API，本机用零依赖 iLink 客户端实现取码、扫码状态轮询、`getupdates` 长轮询与文本回复；适配器内嵌 Fastify 进程，不开公网、不需域名备案或穿透。
- 设置 →「本机环境」新增「微信助理」卡片：开关局部立即生效、扫码绑定/解绑、验证码、连通性测试、结果粒度与归档确认配置、最近远程结果列表；二维码由服务端同源生成 PNG。
- 指令白名单全部自包含、不设默认案件：`/help`、`/今日`、`/案件`、`/待办`、`/任务`、`/归档 <链接>`、`/起草|/问`；查询直读既有台账，链接下载落本机暂存区并默认需回复「确认」，起草受理落 `waiting_approval` 任务。结果只回摘要，完整内容回工作台卡片查看。
- 配置与凭证统一放本机私有文件 `~/.litigation-harness/wechat-channel.json`（0o600，原子写），不写进会双写到坚果云案卷目录的 settings；可用 `WECHAT_CHANNEL_DATA_ROOT` 覆盖。
- 服务端 **130/130**、Web **17/17** 测试与全量生产构建通过；正式 3090 重启后 `/api/wechat/status`、`/api/wechat/qrcode.png` 自检通过。**真机扫码绑定与微信收发未测**（需微信 ≥8.0.70 且 ClawBot 灰度可见），协议真实字段待按实机返回校准。 [v0.55 交接文档](docs/handover/HANDOVER_v0.55.md)

## v0.54（2026-11-30）— 单案工作区四页签与办案主界面减法重构

- 单案默认进入「办案」，`办案 / 待办 / 日志 / 案件资料` 改为真实互斥页签；移除主功能折叠和长页面滚动定位，不再把全部内容堆在中间区域。
- 统一指令框只归属于办案页；常用工作收敛为一套且全部只填文字、核对后发送。右上角「收材料」负责明确收录，对话区拖入继续纯引用，当前预览文件可显式引用。
- 普通回答扁平化，工具过程改浮层；归档卡默认摘要、按需修改，确认归档与全部撤销入口保留。案件资料默认阅读、显式编辑，案件名称统一迁入资料页保存。
- 加固流式消息自动滚动和案件切换隔离：修正滚动容器引用，切案清空未发送指令与外部引用，日志按案件重新挂载。
- 服务端 **118/118**、Web **17/17** 测试及全仓生产构建通过；正式 3090 完成默认页签、四项切换、快捷填入与资料编辑／取消的只读页面验收，未对真实案卷写入。 [v0.54 交接文档](docs/handover/HANDOVER_v0.54.md)

## v0.53（2026-11-30）— 本地模型统一接入 dsh 内核（P0 修复）+ 对话框拖入/撤销收录/扫描 PDF 预览修复

- 律所内网/外网 Qwen 与 OpenAI 兼容本地模型经 `litigation-local` 路由统一接入 DeepSeek Harness 内核，自动压缩、会话持久化与工具调度对全部模型生效；设置页新增「上下文窗口」字段（默认 262144），内核按真实窗口计算压缩阈值。
- 修复服务重启后 dsh 会话静默丢失：捕获 `already exists` 后自动 `session/resume` 接管历史会话，跨重启记忆首次真正生效。
- 修复 dsh 路径工具轨迹丢失：兼容 pi-ai 事件形状（`tool/call` 与嵌套 `toolCallId`），工具 running/done 完整呈现。
- 服务端 115 项、Web 7 项测试通过；真实律所 Qwen 冒烟（隔离环境）确认 `engineUsed: dsh`、工具真实执行、零回退。 [v0.53 交接文档](docs/handover/HANDOVER_v0.53.md)
- **同版第二组修复｜拖入对话框 = 仅引用**：AI 协作区与底部指令框的拖放不再上传、复制、解析或登记外部文件，只生成带本地路径的引用 chip；显式收录入口（＋ /「选择文件收录进案卷」/「收材料」）保留并明确文案。引用随指令注入模型上下文，并禁止模型自行收录或改写。
- **同版第二组修复｜撤销反悔入口**：归档确认卡新增始终可见的「撤销本次收录」与单项「移除」，不再受识别置信度限制；后端新增 `POST /api/cases/:caseId/archive/dismiss`，把副本移入案卷内 `.litigation_index/trash`（可恢复）、清除台账与解析索引、标记卡片为已撤销，并严格校验只允许删除本卡片本案件的材料。
- **同版第二组修复｜预览修复**：扫描 PDF 的黑色正文以 1-bit CCITTFax/JBIG2 `ImageMask` 绘制，pdfjs 未配 `wasmUrl` 时解码器初始化失败、文字蒙版被整批跳过，只剩彩色印章层。补齐 3 个 wasm 解码器与 `wasmUrl` 后原件文字完整恢复，原件与案卷副本 sha256 一致、文件未损坏。
- 第二组修复验证：服务端 118 项、Web 15 项测试通过；全量构建与 `git diff --check` 通过；独立无头浏览器 E2E 确认拖入触发上传请求 0 次、撤销按钮可见、PDF 文字层恢复、控制台零错误；A/B 对照正文页黑色像素 `0.0003 → 0.0145`。正式 3090 未重启，新前端已构建，需刷新页面加载。 [v0.53 交接文档（含第二组改动）](docs/handover/HANDOVER_v0.53.md)

## v0.52（2026-11-30）— 首页展示所有未来事项

- 首页按日期和时间展示所有已登记、尚未办结的未来事项，方便提前准备远期庭审。 [v0.52 交接文档](docs/handover/HANDOVER_v0.52.md)

## v0.51（2026-11-30）— 庭前准备 Skill 与工作台审查

- 单案输入「庭前准备」「梳理争议焦点」或「列发问提纲」可生成带证据定位的庭前底稿和补证事项。
- 庭前准备使用配置的对话模型和当前案件的读取工具。明确登记或变更庭期仍进入原待办流程。
- 建立合成台账下的首页、案件列表和派生文件刷新性能基线。 [v0.51 交接文档](docs/handover/HANDOVER_v0.51.md)

## v0.50（2026-11-30）— 按目录 OCR、案件详情与独立办案日志

- 修复待办删除的版本错配提示、共享记录本地隐藏和删除后的列表更新。
- 选中具体文件夹后按勾选的 PDF 转换，案件详情首屏显示双方当事人、办理机关与结案日期。
- 首页日志按明确案件自动归档，归属不明时等待用户选择。案内可新增并回看。 [v0.50 交接文档](docs/handover/HANDOVER_v0.50.md)

## v0.49（2026-11-30）— 待办可维护、重复导入去重、案件增量发现与目录时间排序
* 交接文档：[HANDOVER_v0.49.md](docs/handover/HANDOVER_v0.49.md)。待办编辑、删除与同步补强以同一批代码提交。
* **待办编辑删除**：每条待办可修改标题／类型／日期／时间／地点／负责人／备注／提醒／保全字段，并用版本校验防并发覆盖；删除需二次确认，采用软删除保留导入墓碑。
* **重复导入**：不同来源表格产生的同案同类型同日期同时间开庭合并为一条，已删或人工修改的记录再次同步不会复活或被覆盖；总控源表仍只读，共享节点仅本地覆盖／隐藏。
* **候选清空**：添加案件／导入已有卷宗每次打开均为新会话，退出后重开不保留旧扫描候选、筛选和勾选；旧请求回调有代际防护。
* **增量发现**：可选开启指定目录自动检查，默认关闭；首次建立基线，后续仅检查新增／变化目录并提示候选，人工勾选才登记，不自动建案、不移动案卷目录。
* **目录排序**：待选文件夹按目录创建／添加时间倒序，最新目录在最前，时间来源标注为 `birthtime`，中文名稳定兜底。
* **验证**：全仓构建、服务端 **96/96**、Web **7/7**、`git diff --check` 及连续两轮隔离浏览器四项流程验收通过；正式 3090 未重启。

## v0.48（2026-11-30）— 金助理立案全链路稳定性修复与真实测试申请验证
* 交接文档：[HANDOVER_v0.48.md](docs/handover/HANDOVER_v0.48.md)｜状态：代码与测试已提交，正式 3090 已部署；公开发布采用历史匿名化。
* **准备单与金额**：完整结构化草稿贯穿预览和批准；人民币按分计算；支持分期应收、当地日期、法援禁用依据及当事人更正同步。
* **案件与台账**：返回不重复建案、关闭后按案件恢复、唯一运行目录、原子当前指针；新台账默认存本机非同步私有目录。
* **回执与恢复**：保存／提交／独立回查核对关联编号；失败可补录；新增明确未执行证明恢复，提交前必须重新核对表单。
* **真实浏览器**：严格官方来源与机构校验，串行会话；修复多 CDP 提示框竞态崩溃、异步控件、隐藏 iframe 和旧弹层遮挡。
* **真实检查**：利冲以覆盖本案当事人的实际请求和加载完成结果为准；查重展示候选，续提必须选择原项目。
* **安全**：金助理接口增加本机来源及工作台标识校验，默认关闭请求正文捕获；v0.47 工作树文档和辅助脚本脱敏，未推送提交及标签中的历史标识同步匿名化。
* **真实授权验证**：以完全虚构且醒目标注的测试当事人完成项目保存、合成合同上传、立案申请和独立回查，最终回查为审批中，未代替审批人办结；精确项目／流程编号仅保留在本机私有台账。
* **验证**：服务端 **92/92**、Web **7/7**、前后端类型检查、生产构建、八类隔离页面场景及全部 MTS 语法检查通过；正式 3090 已重启并验证健康检查、944 个案件及新恢复接口。

## v0.47（2026-11-29）— 一键生成委托手续与金助理一键立案（三步立案向导）
* 交接文档：[HANDOVER_v0.47.md](docs/handover/HANDOVER_v0.47.md) | 对应标签：`v0.47`
* **三步立案向导**：① 建立案件（含 6 大目录骨架，**案件文件夹位置可选**——跟不同律师合作放不同坚果云同步文件夹）→ ② 勾选律师一键生成委托手续 → ③ 金助理立案。
* **委托手续生成引擎**：vendor 引入 v8 生成器（python-docx 模板替换 + JSON 契约，不走 LLM，版式 100% 保真）；10 份模板职务扩展支持「律师/实习律师」（run 感知替换 + OOXML 结构指纹校验）；六分支（民事个人/组织×固定/半风险、刑事、常法）实测，`pending_items` 待补项逐条明示。
* **归档结构（第二轮修复）**：取消嵌套「委托手续/批次」；默认进骨架既有 `01_基础信息与代理手续/01_委托合同与授权委托书/` 平铺，同名自动加（2）后缀不覆盖；保存位置可自选任意文件夹。
* **律师名册**：设置页新增「委托手续档案」Tab（姓名/手机号/职务/默认主办唯一）。
* **金助理一键立案**：立案准备单（真实数据自动映射）→ 预检（真实利益冲突检索 + 综合查询查重）→ 确认卡（群体性声明须本人勾选）→ 批准指纹 → save_case/submit_case/verify 本地台账全链路（`application_channel.py`，run_dir 不入仓库不入坚果云）。
* **托管浏览器架构**：playwright-core 驱动本机 Chrome 长驻实例（CDP 9223），自动登录（凭据存 `~/.kinglex-workbench/` 0600 非同步目录，会话失效零人工重登），外部脚本一律 connectOverCDP 复用；修复 WAF/证书/iframe 旧版 `.action` 页面/ElementUI 点击匹配等实测坑。
* **既有案件只读联调（已脱敏）**：OA 只读取数 → 工作台建案 → 4 份委托手续 → 重复立案闸门命中已立案项目 → 冲突检索 → 准备单 14 闸门；保留草稿，未正式提交新案。
* **验证**：服务端 **84 / 84** 测试通过；前端构建通过；3090 实测。

## v0.46（2026-11-29）— 根治状态切换挪动案卷目录（坚果云同步红线）
* 交接文档：[HANDOVER_v0.46.md](docs/handover/HANDOVER_v0.46.md) | 对应标签：`v0.46`
* **案件状态改为纯标签**：切换「准备立案/在办/结案待归档/已归档」只写数据库与根目录描述文件（`_案件摘要.md`、`case_profile.json`），**绝不物理移动案卷目录**（旧逻辑归档会把整个目录 `renameSync` 进同级 `已归档/`，坚果云当作删除+新建）。
* **全仓穷举核查**：确认唯一挪动案卷根目录的代码就是该处，无其他同类行为；旧版 `workingRootPath` 遗留字段清除。
* **验证**：81+3 项测试通过（含「四态切换 rootPath 恒定、同级无已归档文件夹」红线断言）；只读盘点 942 案无一被实际挪动，无需迁移。

## v0.45（2026-11-29）— 修复访达打开与免填办结、本案 PDF 增量 MinerU 转 MD 及总控排期同步
* 交接文档：[HANDOVER_v0.45.md](docs/handover/HANDOVER_v0.45.md) | 对应标签：`v0.45`
* **根治「打开文件夹」报错（`spawn EBADF`）**：定位到启动时全量监听 942 个案件目录导致打开 11,088 个 FD 触发 macOS Node.js `spawn EBADF`；改为打开具体案件时按需挂载并在 `caseManager` 实施 LRU 限流（上限 24，进程 FD 降至 494），同时加固 `/usr/bin/open -a Finder` + `osascript` 双重唤起。
* **空内容一键办结加固与生效**：统一本地与共享节点空备注办结逻辑、增加前端防连点状态，并重启本机 3090 服务替换旧版进程，不填内容直接点「办结」与选填备注保存均实测可用。
* **本案 PDF 增量 MinerU OCR 转 Markdown**：在左侧案卷目录头部新增 `PDF转MD` 入口与 `CaseOcrModal`，严格复用 `parsePdfWithMineru()` 串行队列，输出存至独立子文件夹 `OCR_Markdown/`，通过 SHA-256 与清单增量比对跳过已识别 PDF，不生成重复 `.md`，并持久化 `_OCR识别日志.md` 记录初次与后续新增批次。
* **业务总控开庭 / 保全排期同步（「未来 30 天」恢复）**：扩展 `businessControlImport` 支持自动发现并只读解析 `.json` / `.xlsx` / `.csv` 开庭与财产保全表格（严格不推算法定保全期限、写入前 `VACUUM INTO` 备份、多案支持前端人工下拉消歧），并新增 `BusinessControlSyncModal` 同步工作台行程。
* **验证**：全仓 4 包编译通过，服务端 **81 / 81**、Web **3 / 3** 自动化测试全通过；本机 3090 `/reveal`（200 OK）、`/dashboard`（未来 30 天 2 条）与 `/ocr/status`（32 份 PDF）实测通过。

## v0.44（2026-11-29）— 首页重新扫描核对、筛选交互与 7 项 Bug 修复
* 交接文档：[HANDOVER_v0.44.md](docs/handover/HANDOVER_v0.44.md) | 对应标签：`v0.44`
* **首页「重新扫描」清理失效目录**：新增 `POST /api/cases/reconcile`，点击首页「重新扫描」自动清理本地已删除/移走的失效案件索引（同时保护未挂载 `/Volumes` 外置盘案件不被误删），并支持一键继续扫描新目录。
* **筛选与状态优化**：统一修复 `<select>` 下拉箭头贴边问题；承办人筛选将多人合办拆分为单人姓名且支持手动输入模糊搜索（点选任意一位律师可看其独办与合办全部案件）；新增 **「准备立案」** 案件状态。
* **降噪与减负**：删除单案待办顶部「登记保全到期」常驻框；待办卡片支持头部一键直接 **「办结」**（免填具体情况，可选备注收进「更多」）；彻底删除「案件成果」一栏；SuperDoc Word 编辑器将「字体」「字号」固定于工具栏最左且禁止折叠隐藏。
* **验证**：全仓 4 包编译通过，服务端 **78 / 78**、Web **3 / 3** 自动化测试全通过。

## v0.43（2026-11-29）— 第一阶段减法瘦身、目录器新建文件夹与真实子目录归档
* 交接文档：[HANDOVER_v0.43.md](docs/handover/HANDOVER_v0.43.md) | 对应标签：`v0.43`
* **工作台减法瘦身**：移除「记一条待回复事项」与无日期节点特例（台账严格要求明确日期，首页「遗留未处理」不再被无日期事项稀释）、顶栏「案件画像」重复弹窗（合并至单案「案件资料」并补齐诉讼地位与备注编辑）、左栏重复「访达打开」与满屏「本地」标签，以及旧 8788 总控折叠入口；待办卡片默认折叠改期与办结填报区，单案 3 个自然语言输入框收敛为底部唯一 `CaseCommandBar`，首页移出「后台处理记录」，设置页 3 Tab 收敛为 2 Tab。
* **目录器新建与真实目录归档**：新增 `/api/scan/folders/create` 与 `/api/cases/:caseId/folders` 接口；初始化选目录弹窗、左栏文件树与「收材料」弹窗全面支持直接新建文件夹；「收材料」关联已有案件时优先列出该案磁盘上的真实子目录，不再强塞 `01_~06_` 模板目录。
* **验证**：全仓 4 包编译与服务端 **77 / 77**、Web **3 / 3** 自动化测试全部通过。

## v0.42（2026-11-29，待发布）

参考 AutoClaw DOCX 预览方案改造右侧 Word 体验：快速预览新增 ZIP 魔数校验、带格式节点嵌套 run 展平、图片内联与独立懒加载 chunk；白底居中纸张和 18px 页间距替代厚重阴影。SuperDoc 保留仿宋、编辑、备份写回和索引刷新，优化文件名、未保存状态、紧凑工具栏与浅灰画布。服务端 77 项＋Web 3 项测试通过；真实中文两页 DOCX 的嵌套兼容、编辑保存、备份生成及保存后快速预览均实测通过。详见 [v0.42 交接文档](docs/handover/HANDOVER_v0.42.md)。

## v0.41（2026-11-29，待发布）

重构律师工作台信息架构：默认页分组展示遗留未处理、今天要办和完整未来 30 天，并以一／二／三列自适应卡片展示案件名称、阶段和承办律师；取消“今日／案件／收件箱”一级页签。单案“概况／办案／节点／成果”改为同页分区与滚动定位，顶部可修改真实名称且不重命名原文件夹。PDF 改为上下连续滚动、可视区域懒渲染和真实页码定位。收件仅保留“收材料”，支持 Esc 与空白遮罩关闭。77/77 测试、全仓构建、五页 PDF 和正式 509 案页面复核通过。详见 [v0.41 交接文档](docs/handover/HANDOVER_v0.41.md)。

## v0.40（2026-11-29，待发布）

修复 Kimi Work 预览启动失败：`scripts/dev.mjs` 不再无条件重复启动后端，启动前检查 `3090/api/health`，已有健康后端时仅启动 Vite 并复用 API；后端端口独立为 `DEV_BACKEND_PORT`（默认 3090），CLI host／port 继续转发给 Vite。实测 7100 预览与 3090 正式服务同时在线，页面正常显示 509 案和 3 条开庭，76/76 测试及全仓构建通过。详见 [v0.40 交接文档](docs/handover/HANDOVER_v0.40.md)。

## v0.39（2026-11-29，待发布）

建立首次本地台账初始化与安全迁移：统一生成 `case-index.json`、`deadlines.json` 和 `_工作台摘要.md`，案件与节点变更即时同步，换目录前使用 SQLite `VACUUM INTO` 备份并等待异步刷新完成。新增保全到期登记、30／15／7／1 天提醒、续封结果回填及关联下一到期节点，不自动推算法定期限。今日与案件总览删除重复入口和大拖入区，统一状态／类型／承办人筛选。76/76 测试、全仓构建、隔离端到端及正式 509 案／3 节点保留验收通过。详见 [v0.39 交接文档](docs/handover/HANDOVER_v0.39.md)。

## v0.38（2026-11-29，待发布）

新增业务总控文件同步：按唯一卷宗目录优先、唯一案号兜底匹配，真实未登记卷宗可先建立索引；以 `business-control:<case_id>:<record_id>` 去重，支持改期更新而不重复建节点。实际同步 3 条 pending 开庭记录，保留时间、地点、备注和来源，今日总控页面验收通过；71/71 测试与全仓构建通过。详见 [v0.38 交接文档](docs/handover/HANDOVER_v0.38.md)。

## v0.37（2026-11-29，待发布）

右栏收敛为纯预览＋轻量编辑：首次扫描 PDF／图片不再调用视觉模型或 OCR，移除 OCR／索引文本、MinerU 和模型备注；DOCX 继续 SuperDoc 微调，DOC 转换副本编辑，MD／TXT 新增直接编辑、备份和真实行号刷新。扫描 PDF 首次预览约 710 ms，DOC 编辑源有效，68/68 测试与全仓构建通过。详见 [v0.37 交接文档](docs/handover/HANDOVER_v0.37.md)。

## v0.36（2026-11-29，待发布）

修复首次文件登记和预览的加载反馈：目录显示读取进度并防止重复点击，DOCX／PDF 渲染显示明确状态，失败按 PDF／Word／普通文件分类提示并保留行内错误。实测扫描 PDF 首次登记约 13.5 秒，后续画布正常；隔离验证加载状态出现与消失、PDF 画布生成。66/66 测试与全仓构建通过。详见 [v0.36 交接文档](docs/handover/HANDOVER_v0.36.md)。

## v0.35（2026-11-29，待发布）

轻量 Word 字体下拉新增仿宋，保留原有字体并使用本机 STFangsong 渲染；服务端补齐 SuperDoc 漏写的 `eastAsia` 中文字体映射，真实 DOCX 三项仿宋属性验收通过。案件状态新增“并非案件项目”，在原目录生成 `_并非案件项目.md`，记录原案件信息和恢复方式，不移动或删除材料，恢复时移除标识。66/66 测试、全仓构建及浏览器保存／恢复验收通过。详见 [v0.35 交接文档](docs/handover/HANDOVER_v0.35.md)。

## v0.34（2026-11-29，待发布）

用浏览器内 SuperDoc 2.36.0 替换 ONLYOFFICE：右侧提供轻量 Word 格式微调，按需加载、固定缩放、关闭遥测，保存前自动备份并刷新索引。中文新增与加粗、表格、有效图片、页眉页脚、分页及 LibreOffice 两页转换均实测通过；修复 flex 页面持续放大。删除旧接口、容器和约 8.03 GB 镜像，65/65 测试与全仓构建通过。AGPL／商业许可注意事项及复杂排版边界见 [v0.34 交接文档](docs/handover/HANDOVER_v0.34.md)。

## v0.33（2026-11-29，待发布）

工作台浅色视觉统一：清除聊天气泡、操作按钮、设置菜单、预览页签、Toast 与扫描停止按钮中的近黑背景，保留连越红作为唯一主强调色，选中项统一为浅红底。同步优化顶栏与页签换行、禁用按钮可读性、弹窗遮罩、表单焦点、Markdown 引用／代码／表格及嵌入式编辑器按钮。无业务流程、接口或数据结构变更。64/64 测试、全仓构建和今日／案件／办案／设置／预览隔离页面验收通过。详见 [v0.33 交接文档](docs/handover/HANDOVER_v0.33.md)。

## v0.32（2026-11-29，待发布）

右侧预览改为默认收起，普通进入案件不再挤占正文；点击文件、证据页码、成果或定向复核材料时自动展开。隔离实测中间工作区由约 698 px 扩至 1404 px。同步修正 PDF 本地解析测试误入云端视觉通道的非确定性，64/64 测试与构建通过；完成源码、依赖、扫描缓存和 ONLYOFFICE 镜像体积核算。详见 [v0.32 交接文档](docs/handover/HANDOVER_v0.32.md)。

## v0.31（2026-11-29，待发布）

接入完整 Word 实时编辑器：本机部署 ONLYOFFICE Document Server 8.0.1，右侧可直接使用完整工具栏编辑 DOCX；新增 JWT 配置、版本化 documentKey、文件读取与保存回调，保存前自动备份、回写 DOCX 并刷新真实页码与正文索引。常用「编辑 Word」直达完整编辑器，切回预览自动刷新。全仓构建、64/64 测试、合成 DOCX 修改保存及工作台嵌入全链路实测通过。详见 [v0.31 交接文档](docs/handover/HANDOVER_v0.31.md)。

## v0.30（2026-11-29，待发布）

PDF 与文件打开方式改进：未登记 PDF、图片和常见文本文件统一先进入右侧预览，不再默认调用系统阅读器；新增右侧预览／编辑 Word／默认应用／所在文件夹菜单。只读分析 AutoClaw 应用包，确认完整编辑器为 ONLYOFFICE Document Server（documentKey、文件 URL 与保存回调），当前机器尚未具备该服务，未宣称接入。全仓构建、63/63 测试及 PDF 画布验收通过。详见 [v0.30 交接文档](docs/handover/HANDOVER_v0.30.md)。

## v0.29（2026-11-29，待发布）

Word 与误收录工作流修复：左栏未登记 Word 先解析并进入右侧预览，不再默认跳 WPS；右侧新增「编辑 Word」，支持正文编辑、自动备份、DOCX 回写及真实正文索引，明确复杂排版边界。新增误收录软排除，从在办与统计中隐藏但不删除文件，可从「已排除」恢复。全仓构建、62/62 测试及隔离浏览器编辑与排除验收通过。详见 [v0.29 交接文档](docs/handover/HANDOVER_v0.29.md)。

## v0.28（2026-11-28，待发布）

真实案卷文件与归档工作流改造：左栏改为读取真实磁盘文件树，未登记文件亦可本地打开，支持真实子目录上传；概况可直接编辑并同步 `case_profile.json` 与 `_案件摘要.md`；新增在办／结案待归档／已归档三态与独立筛选，归档目录移动到同级 `已归档` 且保留案件身份、支持恢复，在办数量排除后两类；底部输入区扩为三行，新增＋上传与文件／图片拖入。全仓构建、61/61 测试及隔离真实文件验收通过。详见 [v0.28 交接文档](docs/handover/HANDOVER_v0.28.md)。

## v0.27（2026-11-28，待发布）

案件总览筛选与复核入口改进：顶部材料统计与待复核统计改为可点击按钮，案件行内材料数和待确认数可直接进入对应材料；新增「全部／民事行政／刑事／常年法律顾问／专项非诉讼案件」卡片及承办人下拉筛选，支持组合搜索与未指定承办人。参考业务总控字段字典，只读复用摘要 frontmatter 的 canonical 承办律师，人工画像优先，不根据目录或普通成员猜写。全仓构建、60/60 测试及四类虚构案件真实点击验收通过。详见 [v0.27 交接文档](docs/handover/HANDOVER_v0.27.md)。

## v0.26（2026-11-28，待发布）

单案界面与概况自动化改进：案卷目录标题旁新增「打开文件夹」；新增 `POST /api/cases/:caseId/extract-profile`，优先读取已解析材料并在数据库无材料时补读本地原文件，只补空白概况字段、不覆盖人工内容，低置信度或无依据不写；概况页统一办案输入框移至底部。同步修复新环境将律所预设与 DeepSeek 环境变量错误拼接的问题。全仓构建、58/58 测试及真实千问空白案件字段提取通过。详见 [v0.26 交接文档](docs/handover/HANDOVER_v0.26.md)。

## v0.25（2026-11-28，待发布）

修复发布标题与正文取错来源的问题：`actions/checkout` 在标签触发时只带轻量引用，runner 内没有注解标签对象，`%(contents)` 退化为提交信息（导致 `v0.23`、`v0.24` 标题显示成提交摘要）。工作流新增「Fetch annotated tag objects」步骤显式拉取全量标签对象，并从发布正文中剥离标题里的「待发布」标记。详见 [v0.25 交接文档](docs/handover/HANDOVER_v0.25.md)。

## v0.24（2026-11-28）

GitHub Releases 发布说明升级为「本版完整正文 + 全量历史版本索引」：工作流从 `CHANGELOG.md` 自动抽取对应版本段落，并在每个 Release 附上截至当前的全部版本记录表（版本号、发布日期、修改内容），同时对已存在的 Release 执行 `gh release edit` 刷新，确保历史修改内容始终可见。标题也统一清洗为 `vX.Y 中文摘要`。详见 [v0.24 交接文档](docs/handover/HANDOVER_v0.24.md)。

## v0.23（2026-11-28）

修复 GitHub Releases 自动发布链路：`auto-release.yml` 中顶格的 `---` 被 YAML 当作第二个文档分隔符，导致 `run` 脚本被截断，`v0.18`～`v0.22` 的 Actions 全部失败且 Releases 为空；改用 `printf` 拼接发布说明并改为绝对链接。同时补提交 v0.21 遗留的 fsevents 锁文件、删除案件时关闭目录监听并在服务关闭时统一释放、启动脚本旧品牌“法枢”更正为“连越”、证据清单编号改用本地日期，并修正 AGENTS 与交接索引的版本漂移。服务端构建与 55/55 测试通过，详见 [v0.23 交接文档](docs/handover/HANDOVER_v0.23.md)。

## v0.22（2026-11-28）

扫描选目录体验重做：弃用 macOS 原生访达弹窗（AppleScript 冷启动卡顿），改为工作台内置目录选择窗口（秒开、复用 /api/scan/folders）；「添加文件夹」支持复选框跨目录一次勾选多个文件夹（右侧已选列表可单独移除），确定后一次性并入全盘扫描追加列表。详见 [v0.22 交接文档](docs/handover/HANDOVER_v0.22.md)。

## v0.21（2026-11-28）

修复批量登记后（942 案）服务因文件监听耗尽文件描述符而崩溃/挂死的事故：darwin 改用 fsevents 原生递归事件流（整机 fd 占用从数千降至 36）、watcher 统一封装并捕获错误、启动脚本 `ulimit -n 65536`、显式声明 fsevents 依赖。服务端 55/55 测试通过。详见 [v0.21 交接文档](docs/handover/HANDOVER_v0.21.md)。

## v0.20（2026-11-28）

一键扫描支持「添加文件夹」：多个分散的坚果云同步目录可追加进全盘扫描一并排查（realpath 去重、失效路径自动忽略、追加目录优先扫描）。目录名含"结案"（未/待结案除外）的案件自动归类为已结案：结果列表挂徽标、登记到工作台时阶段置为「已结案」并写备注、导出报告加标注。服务端 55/55 测试通过，真实接口实测确认。详见 [v0.20 交接文档](docs/handover/HANDOVER_v0.20.md)。

## v0.19（2026-11-28）

一键扫描本地案件新增「全盘扫描」：无需选择目录，自动依次排查本机所有用户目录与外挂磁盘。系统目录（Library/Applications/System 等）硬跳过；坚果云等网盘的 `.symlinks` 隐藏目录只穿透不上送 AI；目录软链解析后正常识别；带 realpath 去重防软链循环；穿透深度 8 层、排查上限 3000 目录。服务端 53/53 测试通过，真实接口 SSE 实测正常。详见 [v0.19 交接文档](docs/handover/HANDOVER_v0.19.md)。

## v0.18（2026-11-28）

一键扫描「选择文件夹」点击即弹 macOS 原生访达选目录窗口，选定后自动回填路径；用户取消或弹窗不可用时自动降级为工作台内置目录浏览，任何情况下无需手填路径。根因是运行中的旧服务进程缺少 v0.17 目录接口导致按钮整体不可用，本次同时完成前端接线、服务重启与接口回归验证，新增弹窗解析单测，服务端 51/51 通过。详见 [v0.18 交接文档](docs/handover/HANDOVER_v0.18.md)。

## v0.17（2026-11-28）

目录选择改用工作台内浏览；传票和短信可逐件归档并登记开庭，支持本地改期、庭后回填、待回复跟进、按目录绑定现有总控台账及按引用材料导出证据目录。详见 [v0.17 交接文档](docs/handover/HANDOVER_v0.17.md)。

## v0.16（2026-11-28）— AI 一键扫描本地案件与四大业务分类智能识别
* 交接文档：[HANDOVER_v0.16.md](docs/handover/HANDOVER_v0.16.md) | 对应标签：`v0.16`
* **纯 AI 递归穿透盘点**：在案件总览新增「一键扫描案件」入口，由 Qwen / 当前配置的对话模型自主理解目录层级与文件特征（不依赖硬编码脚本规则），自动下钻客户/年份分组目录并识别独立的子项目，同时避免误拆单案内部的证据/文书子文件夹；命名模糊时按需只读抽样文档前几百字由 AI 二次精准判别。
* **四大业务类别智能区分**：自动汇总并区分**民事案件**、**刑事案件**、**常年顾问案件**与**专项非诉讼法律服务案件**，支持分类筛选、人工微调、访达定位、导出 Markdown 盘点报告及批量无侵入登记到工作台（只建 SQLite 索引与目录监听，不改动原有磁盘文件结构）。
* **自动化测试**：新增 `localCaseScanner.test.ts` 5 项单测，服务端全量测试增至 **44 / 44** 全通过。

## v0.15（2026-11-28）— 设置 Key 置顶与 OCR 自动沿用、大号拖入区及扫描 PDF 视觉前两页归档
* 交接文档：[HANDOVER_v0.15.md](docs/handover/HANDOVER_v0.15.md) | 对应标签：`v0.15`
* **设置体验升级**：将“第一步：填写 API Key”醒目置顶在设置页最上方；填好大模型 Key 后，除非单独指定，视觉模型与扫描件 OCR 自动沿用同一把 Key（OCR 页支持一键恢复沿用）。
* **总览大拖入窗口 & 轻量化归档**：放大案件总览页拖入材料窗口并支持点击直选；扫描版 PDF 在收件归档阶段默认渲染前 2 页交由视觉模型快速识读以生成归档建议，无需强制整份 OCR（需要全文 OCR 时仍可在预览区按需触发 MinerU）。
* **自动化测试**：补充 Key 沿用与 3 页扫描 PDF 仅视觉识读前 2 页的单测，服务端测试增至 **39 / 39** 全通过。

## v0.14（2026-11-28）— 主页全量 Release 展示与自动发布工作流
* 交接文档：[HANDOVER_v0.14.md](docs/handover/HANDOVER_v0.14.md)
* 在仓库首页 `README.md` 顶部新增 **发布记录（Releases）** 板块，直接展示 `v0.1`～`v0.14` 全部 14 个版本的日期、变更摘要及 Release / 交接文档直达链接。
* 新增 GitHub Actions 工作流 `.github/workflows/auto-release.yml`：每次推送 `v*` 标签（或手动触发）时自动为缺失 Release 的版本创建正式 GitHub Release（含历史 `v0.9`～`v0.14`），让仓库右侧边栏 **Releases** 面板实时显示。

## v0.13（2026-11-28）— GitHub 版本可观测性与发布规范完善
* 提交规范与文档：[HANDOVER_v0.13.md](docs/handover/HANDOVER_v0.13.md)
* 新增根目录 `CHANGELOG.md` 并在 `README.md` 顶部挂载入口，在 GitHub 首页即可直接查看全部版本演进。
* 在 `AGENTS.md` 约定统一使用中文 + 版本号前缀的提交格式（如 `v0.13 feat: ...`、`v0.13 fix: ...`），并要求发版后同步更新 `CHANGELOG.md`、打 annotated tag 并推送标签。
* 为历史关键节点补打并推送 `v0.9`、`v0.10`、`v0.11`、`v0.12`、`v0.13` 五个带中文说明的 Git 标签。

## v0.12（2026-11-28）— 全量 P0 + P1 缺陷分批修复与单测补齐
* 交接文档：[HANDOVER_v0.12.md](docs/handover/HANDOVER_v0.12.md) | 对应标签：`v0.12`（`b6e0292`）
* **AI 隐私与运行时（`96dff84`）**：关闭云端许可后在服务端硬拦截 `dsh`（DeepSeek）与远程 MinerU 连通测试；为通用工具运行时补充多轮对话历史记忆与 `get_case_profile` 工具（对齐 7 大法律工具）。
* **日期解析、路由与 Word 缓存（`a3ba3e8`）**：修复“下周X”少算 7 天问题并支持无年份月日与中文时间；防止分析类提问被统一指令栏误劫持；Word 版式与预览缓存改按文件内容 SHA-256 分桶隔离。
* **预览渲染与设置重置（`1a047bf`）**：修复 1 页 PDF 首次打开及同页数 PDF 切换画布空白；Word 预览支持按页码角标与翻页自动滚动定位；设置页从律所预设切回 DeepSeek/兼容模型时自动重置模型名与地址。
* **收件箱防误建与总控跳转（`8901ca9`）**：未匹配或歧义材料不再默认选中“新建案件”；搜索框选中新建项后聚焦可正常检索已有案件；今日总控待确认材料、待办节点与处理记录精准跳转对应筛选与页签。
* 服务端自动化测试增至 **35 / 35** 全通过，全仓前后端编译构建通过。

## v0.11（2026-11-28）— MinerU 直连备用通道与 OCR 恢复
* 交接文档：[HANDOVER_v0.11.md](docs/handover/HANDOVER_v0.11.md) | 对应标签：`v0.11`（`1d110f5`）
* 针对 MinerU MCP Worker 返回 `upstream_invalid_api_key` 的上游鉴权问题，保留默认 MCP 路径并新增仅在上游鉴权失败时触发的 `/ocr` 直连 REST 备用通道与 ZIP Markdown 提取。
* 维持并发=1 串行队列、逐页拆分与真实物理页码映射；新增 4 项 MinerU 单元测试并通过合成 PDF 全链路 OCR 实测。

## v0.10（2026-11-28）— 品牌更正“连月 → 连越”与全量缺陷排查
* 交接文档：[HANDOVER_v0.10.md](docs/handover/HANDOVER_v0.10.md) | 对应标签：`v0.10`（`4bfae41`）
* 将活动代码与界面中的“连月专属律师工作台”统一更正为“连越专属律师工作台”（`TopBar.tsx`、`index.html`、`README.md` 及前端重构建）。
* 完成前后端全量代码缺陷排查，梳理出 P0（4 项）、P1（6 项）、P2（若干）分级整改清单。

---

## v0.1 ～ v0.9（初始入库基线 · 标签 `v0.9` · 提交 `12ee06d`）

| 版本 | 日期 | 核心交付内容 | 交接文档 |
| :--- | :--- | :--- | :--- |
| **v0.9** | 2026-11-28 | 复核 MinerU HTTP MCP URL、Bearer 请求头与个人 Key 配置；合成 PDF 上传提交成功、定位 `upstream_invalid_api_key` 为上游 Worker 权限/配置问题。 | [HANDOVER_v0.9.md](docs/handover/HANDOVER_v0.9.md) |
| **v0.8** | 2026-11-28 | 定位千问多模态丢图根因，律所视觉切换至 Responses `input_image` + `detail: auto`；真实图片正文验收通过，23 项测试通过。 | [HANDOVER_v0.8.md](docs/handover/HANDOVER_v0.8.md) |
| **v0.7** | 2026-11-28 | 启用 Qwen 外网完成 705 个现存案卷全量审计；修复视觉假成功、熔断、断点去重与超时并发。 | [HANDOVER_v0.7.md](docs/handover/HANDOVER_v0.7.md) |
| **v0.6** | 2026-11-28 | 自然语言事务办理：收件箱一键清空、案件关键词搜索、节点候选确认、统一指令自动区分节点/成果/办案。 | [HANDOVER_v0.6.md](docs/handover/HANDOVER_v0.6.md) |
| **v0.5** | 2026-11-28 | 新增律所 Qwen 内网／外网预设（`qwen3.8-flash`）与独立个人 Key，显式 `medium` 思考与 `16384` 最大输出。 | [HANDOVER_v0.5.md](docs/handover/HANDOVER_v0.5.md) |
| **v0.4** | 2026-11-28 | 轻量极简桌面 UI 与品牌视觉统一，调整顶栏白底与轻量数据栏。 | [HANDOVER_v0.4.md](docs/handover/HANDOVER_v0.4.md) |
| **v0.3** | 2026-11-27 | 减法式整改：一级导航收敛为今日/案件/收件箱，单案改为概况/办案/节点/成果，隐藏底层模型术语。 | [HANDOVER_v0.3.md](docs/handover/HANDOVER_v0.3.md) |
| **v0.2** | 2026-11-27 | 模型与隐私二级设置、真实证据定位（物理页/结构位置/行号）、跨案投递防错与节点事务闭环。 | [HANDOVER_v0.2.md](docs/handover/HANDOVER_v0.2.md) |
| **v0.1** | 2026-11-27 | 初版 MVP 交付：6 大诉讼目录双轨存储、`dsh` 内核 + 独立法律 MCP、Pro 4000 MinerU OCR、三栏工作台与跨案智能投递。 | [HANDOVER_v0.1.md](docs/handover/HANDOVER_v0.1.md) |
