# 新对话接手：模块 4 合同审查 LLM 主审重构（2026-12-22 00:xx）

> 直接给新窗口即可。性质：**未验收 WIP，不是正式版本**。分支 `integration/b-side-on-v0.147`，本轮变更均为本地提交（`git log -1` 为准），**未推送、未合并 main、未打 tag、未重启 3090、远端锁定不动、未删除任何临时目录或样本**。入口仍按用户指示隐藏，只保留首页非可点提示与 `/?view=contract` 隐藏验收直链。

## 一、这轮为什么改

用户反馈：①「合同审查这个模块过于机械化了，哪些是 LLM 可以自主完成的，哪些是 skill 配合 LLM 完成的，需要区分清楚」；②「skill 应该引导 LLM 去完成读懂交易、实质审查、法律分析、起草修订、自我复核与追问」。

核验确认原产品链路只 `spawn risk_engine.py`，没有任何模型调用；`clause_reviews.py` 仍是正则/计数启发式，不能称独立法律审查。旧 rules 路径及验收证据保留为历史/辅助，不再是默认主审。

## 二、必须看懂的新职责边界

全文见 [CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)。摘要：

- **LLM 自主完成**：读懂合同类型/法律关系/我方立场/主体/标的/履行结构/条款引用；实质审查（齐备、定义、矛盾、权利义务对等/可履行、每项义务六问、违约责任可操作性/救济真空、交易自洽与谈判风险）；法律分析（争点、约定后果+可能的法定后果、候选法条与适用前提、缺失事实依赖；均待律师核验）；起草替换/新增/备选/谈判要点；自我复核与追问。
- **Skill 确定性完成**：DOCX 解析为真实正文块与指纹；引文/替换目标逐字唯一与完整句段校验；计划冲突/占位符/锚点校验；真实 `w:ins/w:del`/批注、清洁版、回读、原件保护、原子发布；报告渲染。**不评价条款好坏、不产生法律结论。**
- **协作**：LLM 选证据/写修订/提问题，工具定位、校验并把具体错误反馈模型修正；法条只做候选与待核验标注。
- **只能律师/用户**：真实事实与商务参数、授权/附件、谈判底线、风险接受、最终法律意见、法条现行性/适用、Word/WPS 桌面接受拒绝/版式。

## 三、本轮落地（实现）

1. **技能引导协议**：`skills/contract-review-3.4.1/references/llm_review_protocol.md` 五阶段主审协议+严格 JSON schema；`SKILL.md` 改为 LLM 主审第一能力并详述各阶段；旧 `risk_engine.py/clause_reviews.py` 降为可选辅助/规则筛查。
2. **`scripts/llm_review.py`**：
   - `prompt --file F --role R --mode full-fix [--type 线索]`：输出 system=协议全文、user=参数+全部真实正文块（block_id、位置、是否表格、原文、hash）的消息，无任何规则命中结论。
   - `review --file F --role R --mode full-fix --draft D --out report.json --emit-docx --reviewer-label L`：校验模型草案（顶层/字段/角色、逐字唯一引文、可编辑完整句段替换目标、不重叠、无占位符、action-finding-edit 一致、问题引用等）；错误逐条返回（退出码 1、stdout JSON `{success:false,stage:'validation',errors:[...]}`）；通过则形成结果/计划，确有可执行修订时用原 `revision_plan/docx_redliner` 写回并回读；无修订/仅意见时只写审查底稿，不伪造 DOCX。
3. **`scripts/llm_report_writer.py` + `report_writer` 分派**：LLM 底稿区分模型理解/发现/约定与法定分析/候选法条（未核实）/拟修订/追问/自述假设与未审/工具核验与实际写回；无规则评分。`docx_redliner._comment_body` 对模型修订写“LLM审查建议”“模型建议稿”，规则路径旧文案仅用于规则风险。
4. **服务端 `llmReviewer.ts`**：复用 `resolveChatModel/createModelClient/getModelRequestDefaults`；`resolveContractReviewCompletion` 受现有隐私门禁；`runContractReviewModel` 最多 **3 次**尝试：模型输出→Python 校验；失败把上一轮原文和具体错误反馈给模型重答；三次失败 `CONTRACT_LLM_OUTPUT_INVALID`(422)，不发布、不退回规则。调用模型前若通道不可用返回 503 `CONTRACT_LLM_UNAVAILABLE` 且不建临时项目。
5. **`contractReviewService.ts`**：默认 `reviewEngine='llm'`，显式 `'rules'` 为旧兼容/辅助。LLM 成功登记口径：
   - `outcome=revisions_emitted`：必须真实修订+清洁版、回读均 true、原件 SHA 未变、实际 applied+appended=计划数且 skipped=0；含 replace 时必须 `w:ins+w:del+批注`；append-only 时 `w:ins+批注` 即可，不要求 `w:del`。
   - `outcome=no_revisions`（advice_only/no_change/仅追问）：成功、仅报告；`redlineAvailable=false/cleanAvailable=false`，不生成任何修订 DOCX。
   - `rules` 路径保留旧硬门禁与旧原始报告格式；`mapReviewRow` 对无 `review_engine` 历史记录兼容为 rules。
6. **路由/共享/前端**：multipart 可传 `reviewEngine`（缺省 llm）；API 客户端默认发送 llm；`ContractReviewEngine`、`reviewEngine/reviewerLabel`、风险 `title/action/origin` 入共享类型；`ContractReviewView.tsx` 显式展示“LLM 主审 · 模型标注”/旧规则筛查，统计改为写回替换/新增/发现/写回失败；仅意见成功单独提示不是失败；隐私说明从“只本地、不发云端”更正为当前配置模型通道受隐私模式约束。`TodayDashboard` 提示更新。
7. **旧测试兼容**：`apps/server/src/tests/contractReviewService.test.ts` 全部请求显式 `reviewEngine:'rules'`，仍验证旧路径；新 `contractReviewLlm.test.ts` 7 项用注入模型桩（不联网）验证默认 HTTP 上传、校验反馈重试、三次失败、append-only、纯意见、不可用/无效引擎、显式 rules 标注。

## 四、验证结果（本轮实测）

- `pnpm build` exit 0（shared/legal-mcp/server/web）。
- `pnpm test:all` 分项：服务端 **642/642**（原 635+新 7）、Web **124/124**、Legal MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**。注：整条 test:all 外层工具超时，但日志显示前面分项均完成通过；module7 随后单独后台运行 `RESULT: PASS`、exit 0。
- 技能定向：`test_llm_review` 11/11、`test_clause_reviews` 7/7、`test_docx_redliner` 26/26、`test_wps` 12/12，合 **56/56 OK**；`scripts/skill_selftest.py` success true/errors 0。既有 `test_rules` 34 项中 33 过，唯一失败仍是 handover 已记的 macOS `/var` vs `/private/var` 路径断言（未改）。
- 新 Python 测试实际生成 DOCX 并解包验证（测试桩响应，模型未真实调用）：替换+追加后 `applied=2/appended=1`、w:ins≥3/w:del≥2/批注=3、清洁版无修订批注且可见文本一致、新增在签名前；append-only `applied=0/appended=1`、w:ins=1/w:del=0/批注=1 成功；仅意见无 DOCX 只报告；伪造/歧义引文、半句目标、未知 block、占位符、重叠、错立场等被拒。

## 五、未做 / 不得虚报

- **没有调用任何真实模型**（测试全部注入桩）；真实模型是否遵循协议、判型质量、法条候选准确性、追问质量、输出被校验拒绝率、延迟与 token 成本均未测；不称完成验收或法律质量验收。
- 未在真实 Chrome 重跑 UI；仅构建/类型检查和后端测试。旧 `scripts/acceptance/ui-contract-flow.mjs`（9/9 历史）与 `ui-contract-real-samples.mjs`（55/55 历史）硬编码旧规则/独立审查文案，**尚未适配 LLM 主审，不应直接运行并当当前验收**；旧 `docs/acceptance/2026-12-21/` 中 72/72、55/55、S1 合成写回等是规则/写回历史证据。
- 未做 Word/WPS 桌面逐项接受拒绝与版式、未做真实/脱敏已签合同、未做律师复核；未做长合同分段/上下文溢出处理、未做 UI 参数补充录入流程。
- 未重新执行 D-D3 旧 rules 口径的决策：rules 仍强制替换删除型痕迹；LLM 路径已按“仅追加不强迫删除、无修改不伪造修订”实现。此口径变更需用户验收确认。
- 未 push/合并/tag/重启 3090/删临时目录。默认库、真实案卷未触碰。

## 六、接下来建议

1. **真实模型隔离试跑**：最优先，用合成合同或公开样本（不直接上真实客户合同），经现有模型配置跑 `prompt→模型→review`，记录模型/通道、尝试次数、校验错误分布、是否只意见/修订、耗时；用真实输出调协议提示，不以加关键词规则规避校验反馈。
2. **评估样本质量**：按“读懂交易、实质审查、约定/法定后果、可操作修订、追问、自我披露”由用户/律师评阅；不要用 skipped/规则命中数当质量指标。
3. 之后再做长合同分块综合、逐项补充参数交互（LLM 从用户事实抽取，未知追问，不能编造）、UI 意见详情与修订计划预览；最后才谈 Word/WPS/真实合同验收与入口位置。
4. 若要恢复浏览器验收：重写 `ui-contract-flow.mjs`/`ui-contract-real-samples.mjs` 对 LLM 输出的匹配（不再要求每份都有 w:del/applied≥1；根据实际 outcome 验证 DOCX 或仅底稿、标注、下载），并保留独立 OOXML 解包核验。

## 七、本机运行提示与关键文件

- 运行 pnpm：`export PATH="/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH"`；当前 wrapper/pnpm 可用；3090 仍是旧进程（本轮未重启，也无权重启），3215 旧临时服务仍在监听（未动），3222 已停。
- 模型配置由运行环境/工作台设置提供（`modelProvider.ts`），不要读取/写入任何 API Key，不要把密钥写进报告/日志/提交。测试桩通过 `__setContractReviewCompletionForTests` 仅测试使用。
- 关键实现：技能 `skills/contract-review-3.4.1/{SKILL.md,references/llm_review_protocol.md,references/revision_contract.md,scripts/llm_review.py,scripts/llm_report_writer.py,scripts/docx_redliner.py,scripts/report_writer.py,tests/test_llm_review.py}`；服务 `apps/server/src/modules/contractReview/{llmReviewer.ts,contractReviewService.ts}`、`apps/server/src/routes/contractReview.ts`、`apps/server/src/tests/{contractReviewLlm.test.ts,contractReviewService.test.ts}`；前端 `apps/web/src/api/contractReview.ts`、`apps/web/src/components/{ContractReviewView.tsx,TodayDashboard.tsx}`、`packages/shared/src/types.ts`。
- 文档：本轮 [职责边界与实现](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)；[HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) §十四；[VERSION_NOTES_M4_2026-12-21.md](VERSION_NOTES_M4_2026-12-21.md) §十一。历史证据仍见 `docs/acceptance/2026-12-21/` 与旧 `HANDOVER_NEXT_CHAT_M4_2026-12-21.md`（历史状态，已被本文件取代）。
- 日志（未入库）：`/private/tmp/lianyue-m4-llm-build2.log`、`/private/tmp/lianyue-m4-llm-testall.log`、`/private/tmp/lianyue-m4-llm-module7.log`、`/private/tmp/lianyue-m4-llm-server-test.log`、`/private/tmp/lianyue-m4-legacy-service-test.log`；调试临时文件 `/private/tmp/m4_dbg_llm_review.py`。
