# 新对话接手：模块 4 合同审查（v0.7-draft 之后，2026-12-22 14:3x）

> 给新对话框的第二版接手指南。此前更细的历史（含 1.1–1.4 协议演进、2026-12-21 旧规则证据等）见 [HANDOVER_NEXT_CHAT_M4_2026-12-22.md](HANDOVER_NEXT_CHAT_M4_2026-12-22.md) §一–§十四；模块规格见 [MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.7-draft。
>
> **性质：WIP / v0.7-draft，未验收、未正式发布。** 当前分支 `integration/b-side-on-v0.147`，HEAD `737181d`，工作树干净；当前分支相对 origin/main ahead 78 / behind 125（**未 push/未合并 main/未打 tag/未重启 3090**）。本轮全是本地提交，下一步仍按 WIP 口径。

## 0. 一句话状态

模块 4 的 LLM 主审主链路在 v0.3–v0.7 已补：复核修复、审查尺度/GateResolver、长合同分段/报告分节、人类可读报告全文、逐项补参数重审、内部报告 Markdown 导出、入口 A 侧提示。
**所有验证均为测试桩/合成（A1）**；真实模型 A2 仍 blocked（工作台 `chatApiKey` 未配置）；A3 浏览器、A4 Word/WPS、A5 律师业务验收未做（用户 2026-12-22 明确 A2/A3/A4 先放着，继续补功能）。SPEC 为 **v0.7-draft**。

## 1. 用户最新口径（2026-12-22）

- 模型单次输出超上限的“多 part 生成”：**不做**，只在 `finish_reason=length` 的错误信息留口子提示并明确失败（SPEC §5.10/§13.3）。
- **A2 先不用管；A3、A4 也先放着**（功能都没做完，先补功能）。
- 内部报告 **Markdown 导出：可以**（v0.7 已做）。
- **入口位置交由 A 侧确定**：首页隐藏提示必须具体、明确告知“入口展示位置由 A 侧确定（请 A 侧明确是否展示及放置位置）；A 侧明确前保持隐藏，不恢复顶栏快捷按钮/首页卡片；隐藏验收直链 `/?view=contract`”。
- “分段按需重读原文交互”：**尚未做，待定**；建议以真实长合同样本（A2/后续）是否出现跨段核验不足/误判来决定，不作为当前阻塞项。
- 入口在 A 侧明确前仍隐藏；旧隔离临时目录不自动删除（删除必须用户二次确认）；不把真实客户数据发给未授权通道。

## 2. 本轮（v0.3→v0.7）提交与改动

| 提交 | 内容 |
|---|---|
| `edf4122` | 修三处缺陷：UI 隐私文案“仅本地处理”→“正文发往当前配置的文本模型通道…”；缺失 redline/clean DOCX→422 `CONTRACT_REDLINE_MISSING`/`CONTRACT_CLEAN_INVALID`（原 ENOENT→500）；G-01 输入校验先于 G-02 模型预检 |
| `5c138f0` / `d385014` / `9e73dae` | v0.3：新增 `review_scale.py` GateResolver + `reviewScale`/`applicability`/`effective_scale`/`gate_profile`/concise/deep 门禁/自动升级重验（`--accepted-scale`）；协议 `llm-review/1.3`；SPEC v0.3 |
| `262c8ad` / `3a4a3d4` | v0.4 情况 C：`long_contract.py` document_manifest、逐段 map→全局合议、`segments` 状态、`report_parts.py` 报告分节 + report-manifest/report-parts API + UI 按需加载；SPEC v0.4 |
| `42e405e` / `824788f` | v0.5 情况 E 首项：`GET /report-data` + `InternalReportView.tsx` 人类可读内部报告全文；多 part 生成按用户决定仅留口子提示；SPEC v0.5 |
| `7af5db7` / `28f16df` | v0.6 情况 E 另一项：`supplement-preview` / `supplement-confirm` API、`llmReviewer.applySupplementContext`、`SupplementReviewModal.tsx`、补参数重审按钮；确认后新登记同 temp_project 的 succeeded 记录，原记录保留；SPEC v0.6 |
| `00d566c` / `737181d` | v0.7：内部报告 Markdown 导出（`审查底稿.md`、`download?kind=report_md`、DTO `reportMarkdownAvailable`、UI 下载链接）；入口位置交 A 侧，TodayDashboard 提示已明确告知；SPEC v0.7 |

此前基础：`70b8c63`（v0.2）、`36a4526`（v0.1）、`238fd43`（通道分离/协议 1.2）等。

## 3. 现在功能面（必看）

### 3.1 主链路（未变的大框架）
- `POST /api/contract-reviews`（multipart）→ 校验 → LLM 预检 → 临时项目/审查跑 → `模型原始输出.draft.json` → Python `compile_draft` 校验（可反馈最多 3 次）→ `review_contract` 写 `审查底稿.json` + 报告分节 + `审查底稿.md` + 有可执行修订时 redline/clean → 服务端 G-15/G-16 等门禁（真修订/回读/原件 SHA/写回完整）→ `succeeded`。
- 只读规则路径：**只在显式 `reviewEngine='rules'`** 才走旧规则；不是主审、不参与 LLM 验收。
- `outcome=no_revisions` 时只底稿、不生成 DOCX；`advice_only/no_change` 不产生 edit。
- 主要错误码与实现见 SPEC §11.4；**注意** PREPARE_FAILED/TOOL_FAILED 是 500（v0.3 已修正 SPEC）；列表 API 返回 `{reviews:[...]}` 而非裸数组。

### 3.2 尺度与 GateResolver（v0.3）
- [review_scale.py](skills/contract-review-3.4.1/scripts/review_scale.py)：`GATE_DEFINITIONS`（G-01..G-20、G-04b、S-DEEP-01/02/03；scope=always/when/scale）、`SCALE_FLOOR_CONFIG`、`compute_structure_facts`、`resolve_gate_profile`。
- 顶层 `applicability` 必填（`proposed_scale/basis/characteristics`）；`reviewScale` 请求字段/UI；`effective_scale = max(请求, 结构地板, 模型建议, 产出特征)`；产出 red/orange→至少 standard；deep 追加：red/orange 必须同时有 fallback+bottom_line、files_and_precedence≥1、assumptions≥1。
- 生效尺度 > 模型建议时：`compile_draft` 返回带 `effective_scale` 的校验失败，Node 下一轮 `--accepted-scale` 重验（计入 3 次尝试上限）。`scale_triggers`、`gate_profile` 入底稿；UI 显示生效尺度徽标。

### 3.3 长合同分段 / 报告分节（v0.4 情况 C）
- [long_contract.py](skills/contract-review-3.4.1/scripts/long_contract.py)：按原正文块边界贪心切分（不拆块/句），`document_manifest`（source sha、segment_count、segments[`segment_id/index/block_ids/block_count/text_sha256/id_prefix/previous_segment_id/next_segment_id`]、block_to_segment）。默认阈值 `max_chars=6000`、`max_blocks=60`（环境变量 `CONTRACT_REVIEW_SEGMENT_MAX_CHARS/BLOCKS`）。
- 触发分段（`segment_count>1`）时 Node：逐段 `segment-prompt` → complete（每段最多 3 次校验反馈）→ `segments/<seg>.draft.json/.result.json` + `segments/state.json`（私有，可重试）→ `segments/segment_results.json` → `synthesis-prompt`（manifest+全部段结果）→ 原 3 次 `review` 校验循环（带 `--manifest`）。短合同走原单 prompt 路径。
- `llm_review.py` 新 CLI：`manifest`、`segment-prompt`、`synthesis-prompt`、`segment-validate`；`review --manifest` 成功时底稿附 `document_manifest`/`segmentation`。错误码 `CONTRACT_LLM_SEGMENT_INVALID`（422）。
- [report_parts.py](skills/contract-review-3.4.1/scripts/report_parts.py)：完整底稿另分 `report_parts/part-XX.json` + `internal_report_manifest.json`（part 的 index/scope/title/block_ids/content_sha256；`full_report_sha256` 合并校验）→ `GET /api/contract-reviews/:id/report-manifest` 与 `.../report-parts/:index`；UI“内部报告分节加载”。完整 `审查底稿.json` 仍保留。
- **用户已决定：模型单次输出超限的多 part 生成不做**（`finish_reason=length` 错误信息留口子提示）；**分段按需重读原文交互未做**（见 §1）。

### 3.4 人类可读内部报告全文（v0.5）
- `GET /api/contract-reviews/:id/report-data` → `{data, sha256}`（与 report 下载同文件、同 SHA）；`InternalReportView.tsx` 只读弹层展示合同地图/八轴/履约链、findings + A-B-C、拟写入条款、复核/追问/假设/未审、总体意见、尺度/门禁画像。`ContractReviewView` 按钮“查看内部审查报告全文（待核验）”。

### 3.5 逐项补参数重审（v0.6，情况 E 另一项）
- `POST /api/contract-reviews/:id/supplement-preview` body `{answers:[{question_id,answer}]}`：仅 LLM succeeded 且有 questions；question_id 属原 questions；answer 非空≤4000；原件 SHA 未变；同一原合同用原 requested_scale 重新跑 `runContractReviewModel`（`supplementPath` → `applySupplementContext` 把已确认事实追加到首条 user 消息）。预览写 `reviews/<orig>/supplement_previews/<previewId>/`（`审查底稿.json`、预览 DOCX、报告分节、`preview_meta.json`），**不登记、不改原记录**。返回 `{previewId,outcome,applied,appended,skipped,reportData,reportSha256,questionsAnswered}`。
- `POST /api/contract-reviews/:id/supplement-confirm` body `{preview_id}`：再次校验 SHA/预览/真修订 → 在同一 temp_project 新登记一条 `succeeded` `contract_reviews`（report/redline/clean 指向预览目录），`report_json.supplement={source_review_id,preview_id,answers,confirmed_at}`；原记录保留；同 preview 重复确认幂等返回同记录。
- UI：`SupplementReviewModal.tsx`（按 questions 填答案 → 生成预览 → 看拟写入条款 → 确认并写回）；`ContractReviewView` 按钮“补参数重审…”。错误码 `CONTRACT_SUPPLEMENT_UNAVAILABLE`(409)、`CONTRACT_SUPPLEMENT_INVALID`(400)。

### 3.6 Markdown 导出（v0.7）
- `llm_review.review_contract` 在两条分支均写脱敏 `审查底稿.md`（`llm_report_writer.render_markdown`），与其他产物同批 staged/publish。
- `GET /api/contract-reviews/:id/download?kind=report_md`（text/markdown; charset=utf-8，`<stem>_审查底稿.md`，SHA 头，no-store）；旧记录无 md → 404 `CONTRACT_ARTIFACT_MISSING`；DTO `reportMarkdownAvailable?`；UI 链接“下载内部审查报告 Markdown（待核验）”。
- 已知：尚未做独立 HTML 导出。

### 3.7 入口
- 仍隐藏，唯一验收直链 `/?view=contract`；`TodayDashboard` 有 `data-testid="contract-review-entry-hint"` 的非可点提示，明确告知：入口展示位置由 **A 侧**确定（请 A 侧明确是否展示及放置位置）；A 侧明确前保持隐藏，不恢复顶栏快捷按钮/首页卡片。
- SPEC O-03、FR-4-06-06、§13.2、§16.1 已同步为 A 侧定；不要再写成“待用户定”。

## 4. 关键文件 / 数据 / API 速查

- 技能：`skills/contract-review-3.4.1/scripts/`：`llm_review.py`（主协议/校验/写回）、`review_scale.py`、`long_contract.py`、`report_parts.py`、`llm_report_writer.py`、`docx_redliner.py`、`revision_plan.py`、`safe_io.py`；`references/llm_review_protocol.md` = llm-review/1.3；`review_methodology.md`；`SKILL.md`；`references/registry.md`。
- 服务：`apps/server/src/modules/contractReview/{llmReviewer.ts,contractReviewService.ts}`；`apps/server/src/routes/contractReview.ts`。
- Web：`apps/web/src/api/contractReview.ts`、`components/{ContractReviewView.tsx, InternalReportView.tsx, SupplementReviewModal.tsx, TodayDashboard.tsx}`；测试 `internalReportView.test.ts`、`contractReviewPrivacyWiring.test.ts`。
- Shared：`packages/shared/src/types.ts`：`ContractReviewScale`、`ContractReviewEffectiveScale`、`ContractReviewRecord.reviewScale? / effectiveScale? / reportMarkdownAvailable?`。
- DB：无新迁移，仍 `0004_contract_review.sql`。文件成果都在 `<CASE_STORAGE_ROOT>/.litigation_index/temp-projects/<id>/reviews/<reviewId>/`（`审查底稿.json`、`审查底稿.md`、`report_parts/`、`internal_report_manifest.json`、`document_manifest.json`（分段时）、`segments/`（分段时）、`supplement_previews/<previewId>/`（补参数时））。`
- 新 API 汇总：`report-data`、`report-manifest`、`report-parts/:index`、`supplement-preview`、`supplement-confirm`、`download?kind=report_md`；旧 `download?kind=redline|clean|report` 保留。列表返回 `{reviews}`，temp-projects 返回 `{tempProjects}`。
- 错误码新增：`CONTRACT_REVIEW_SCALE_INVALID`（400）、`CONTRACT_LLM_SEGMENT_INVALID`（422）、`CONTRACT_SUPPLEMENT_UNAVAILABLE`（409）、`CONTRACT_SUPPLEMENT_INVALID`（400）。

## 5. 验证现状（本机实测，全部桩/合成）

- `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **647/647**、Web **126/126**、Legal MCP 4/4、Python 委托生成器 141/141、执行计算 1/1、module7 PASS。
- 技能定向 **71/71**：`test_llm_review` 26（含 5 项 long/报告分节测试）+ `test_clause_reviews` 7 + `test_docx_redliner` 26 + `test_wps` 12；`skill_selftest.py` errors=0。
- Node `contractReviewLlm.test.ts` **12/12**：基础、重试、失败、append-only、无修订、不可用/无效 engine、rules、缺失 DOCX 422、scale 升级、concise、长合同分段+报告分节 API、情况 E 补参数；另 web `contractReviewPrivacyWiring.test.ts` 1、`internalReportView.test.ts` 1。
- 运行提示：`export PATH="/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH"` 后再 `pnpm ...` / `python3 ...`。
- 全部是桩/合成，**没有真实模型、没有真实 Chrome 走查、没有 Word/WPS 桌面验收、没有律师业务验收**；历史 72/72、55/55、61/61 等旧规则/旧协议证据不能当当前验收。

## 6. 仍未做 / 下一步

1. **A2 真实模型评估**：用户说先不用管。客观 blocked：`resolveContractReviewCompletion()` 返回“未配置文本模型密钥”（provider 律所模型－外网、qwen3.8-flash、apiKey 空）。设置工作台文本模型 Key/本地端点后可做（隔离 CASE_STORAGE_ROOT、合成/公开脱敏样本；记录拒绝/重试/耗时/token/律师评阅）。**2026-12-22 15:5x 补充：已按用户指示暗文加载 key 并完成 1 份合成样本真实模型首跑与 v0.8 复跑，见 §8。**
2. **A3 浏览器自动化**：旧 `ui-contract-flow.mjs`、`ui-contract-real-samples.mjs` 未适配 LLM 新流程；v0.3–v0.7 新 UI 只有源码/渲染断言，无真实 Chrome 走查。用户说先放着。
3. **A4 Word/WPS 桌面验收**：用户说先放着。修订版/清洁版逐项接受拒绝、批注、版式、打印/另存未验（A5 律师验收也未做）。
4. **分段按需重读原文交互**：未做、待定（见 §1 判定建议）。
5. **其他**：独立 HTML 报告导出未做（Markdown 已做）；入口位置等 A 侧明确；旧隔离临时目录清理/删除必须用户二次确认；A2/A3/A4/A5 不能拿桩测替代。
6. **当前不需要做**：模型单次输出超限多 part 生成（用户 2026-12-22 明确不做，仅口子提示）。

## 7. 接手模板 & 注意

- 先读本文件 → [SPEC v0.7](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) 的 §5.9–§5.11、§7、§8.5、§11–§14 → 需要历史再看 [HANDOVER_NEXT_CHAT_M4_2026-12-22.md](HANDOVER_NEXT_CHAT_M4_2026-12-22.md) §八–§十四。
- 任何代码改动：`pnpm build`、`pnpm test:all`、技能 72 项 + selftest；全部通过后本地 commit（`wip(module4): ...`），继续此 WIP 分支**不 push/不 tag/不重启 3090**（按本分支本轮约定）；不要在 docs/日志写 Key；删除动作需用户二次确认。
- 不要用未配置 Key 的真实模型测试假装 A2；不要把桩测说成验收；不要把旧 UI 证据当当前证据。
- 入口提示已改：不要再改回“待统一确认/待用户定”；A 侧出结论后再改展示位置。

---

## 8. v0.8 增补（2026-12-22 16:0x，WIP，未验收）

- **用户 15:49 否决点**：真实模型首跑 5 findings 只有 1 条 replace，4 条 advice_only 只交意见不改合同，“ full-fix 名不副实”。
- **根因**：full-fix prompt 只说“可以”replace/append；`advice_only` 一直是合法选项；模型把 4 项实质问题都标 advice_only（其中 F2/F4 的 options 已含完整改法文字却没有 edit；F3 要删除条款但系统没有 delete 动作）；`compile_draft` 没有要求 advice_only 说明为何不可写回。
- **v0.8 落地（尚未验收）**：协议/方法手册/prompt 改为“full-fix 写回优先/能改就改”——能写成合同条款文字的 finding 必须 `replace`/`append` 并在 `edits` 给出无占位符 `revised`（可用合同现有要素如总价、签订日起草明确默认方案，并在 `questions`/`assumptions` 请律师确认）；只有确需当事人事实、纯商业选择或客观不可写回才 `advice_only`，且 `recommendation` 必须以「不写回原因：…」开头。`compile_draft` 新增 full-fix advice_only 缺原因前缀即校验失败（进入最多 3 次反馈重答）。协议版本号仍 `llm-review/1.3`（数据结构未变）。
- 改动文件：`skills/contract-review-3.4.1/references/{llm_review_protocol.md,review_methodology.md}`、`scripts/llm_review.py`、`tests/test_llm_review.py`、`apps/server/src/tests/contractReviewLlm.test.ts`、SPEC 升 v0.8-draft、新增 `docs/acceptance/2026-12-22/M4_A2_REAL_MODEL_2026-12-22.md` 与索引指针。
- **Key 加载**：按用户指示从 `本地AI工作台key分发表.xlsx` 的周海沺行静默读取 api-key，经 `PATCH /api/settings` 写入本机工作台设置（`~/LitigationHarnessData/.litigation-harness-settings.json`，0600，不在仓库）；不在文档/日志回显 Key。加载后最小连通性探测成功。
- **真实模型 A2 记录**：同一合成 S1 样本、隔离新存储根与端口。首跑（v0.7 prompt，端口 3234）105s → 201 succeeded，5 findings，`replace 1/advice_only 4`，`applied=1/appended=0`。复跑（v0.8 prompt，端口 3235）106s → 201 succeeded，6 findings，`5 replace+1 append`，`applied=5/appended=1/skipped=0`，`w:ins=6/w:del=5/批注=6`，清洁版无修订无批注，回读通过，原件 SHA 未变；4 个 questions 要求确认默认方案（20% 违约金=2,400 元、签约当日交付付款、已知缺陷、甲方住所地）。
- **边界**：仍只是 1 份合成样本；自动修订含模型草拟的默认商业/法律安排，须律师/当事人确认后才可采用（不等于终稿）；F4 revised 仍有“由乙方不承担责任”等语言瑕疵待律师核对；无 delete 动作（只能删除的条款用 replace 限缩改写）；token 用量/尝试次数未记录；A3/A4/A5 未做；3090 未重启（仍运行 12-19 旧进程，v0.3–v0.8 未在其内存）；本轮未 push/未 tag。
- **验证**：`pnpm build` exit 0、`pnpm test:all` exit 0（服务端 647/647、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）、技能定向 72/72、`skill_selftest.py` errors=0、Node `contractReviewLlm.test.ts` 12/12。
- **下一步**：先在 1–2 份公开/脱敏长合同或含空白参数样本上核对 v0.8 的默认方案是否过度/是否乱填参数，再决定是否给律师试用；delete 动作、A3 Chrome、A4 Word/WPS、A5 律师验收仍未做；需要 3090 生效时须用户明确同意重启。

---

（本文件由 2026-12-22 14:3x 会话创建；v0.8 增补于 16:0x 会话，v0.9 增补于 17:2x 会话，A2/A3/A4 结果增补于 20:0x 会话。之前详细上下文见同名旧文件。）

## 10. A2 批跑 / A3 UI 走查 / A4 状态（2026-12-22 20:0x）

- **A2 真实模型批跑（7 份公开/合成各 1 次，隔离 PORT 3240）**：`docs/acceptance/2026-12-22/A2_REAL_MODEL_BATCH_2026-12-22.md`。结果：**仅 S1fill/S1 两份成功**（121s/156s，standard；6/8 findings；各 applied 5）；**S2（115s）、L1（548s）、L2（313s）`finish_reason=length`**（`maxOutputTokens=16384`；L1/L2 分段 map 全完成，死于 global_synthesis）；S3 是 HTML 转存坏样本（4 block，含 lawtime 网站导航/下载字样）3 次缺 contract_understanding 字段 422，不计产品结论；L3 客户端 300s 超时后服务被停，DB 仍 running，未取得结局。**A2 未通过**。下一步先做最小实验：`maxOutputTokens` 16384→32768 复跑 S2/L1；不行再议缩输出或全局合议分 part（会推翻此前“多 part 不做”的决定，需用户拍板）。
- **A3 真实 Chrome UI 走查**：`docs/acceptance/2026-12-22/A3_UI_WALKTHROUGH_2026-12-22.md`；新脚本 `scripts/acceptance/ui-contract-llm-flow.mjs`。隔离 PORT 3241、LEDGER_ROOT=...、S1fill 真模型：21/21 PASS、console/pageerror=0、upload 141s；review `crev_44f12710a7884c90` succeeded standard（5 findings, replace3/delete1/append1, applied4/appended1）；两份 DOCX 浏览器下载与 API SHA 一致，解包 redline ins4/del4/comment5、clean 无修订；report-data 弹层可开；补参数预览不改记录，确认后新记录 `crev_1ca5dfc06c504ea2` succeeded，DB report_json.supplement source 指向原记录；原记录保留。
- **A4 Word/WPS 未做（阻塞）**：`cua.getCapabilities()` 显示 `sessionLocked: true`（同时 screenRecording:false）。按照 computer-use 规则不能发送 UI 操作；本机有 `/Applications/wpsoffice.app`、没有 Microsoft Word。**需要用户解锁桌面会话后再跑 WPS 桌面验收**。
- 本轮新增/修改：`scripts/acceptance/ui-contract-llm-flow.mjs`（新增）、两份 `docs/acceptance/2026-12-22/` 报告、SPEC 报表状态/修订记录更新。生产代码未改。Dirty? 见 git log；未 push/未打 tag/未重启 3090。
- A2 批跑证据：`/private/tmp/lianyue-m4-a2-batch-2026-12-23/{out,summary.json,storage/.litigation-harness.db,server.log}`；A3 证据：`/private/tmp/lianyue-m4-a3-2026-12-22/out/`（6 张截图、a3-ui-report.json、downloads/）、`ledger/.litigation-harness.db`。
- 提醒：A2 未通过前不要称“主要功能可用/验收”；A4 桌面会话解锁后按 A2 报告后约定继续。

## 9. v0.9 增补（2026-12-22 17:2x，WIP，未验收）

- **用户 17:14 再次纠正**：民事二手物品买卖中为什么会有“协助公安机关追讨/追诉”条款？有些条款不是越全越好。v0.8 “能改就改”被推成强制策略后，模型把第八条公安条款从模板残留缩窄改写成保留版（并加“合理费用由甲方承担”），这是矫枉过正。
- **v0.9 修正**：①新增 `delete` 业务动作（skill ACTIONS/EDIT_ACTIONS、compile_draft、revision_plan、docx_redliner 的 `_wrap_del_only`、llm_report_writer、TS `hasRangeEdit`、`assertRealTrackedChanges` 允许 delete-only 无 w:ins、UI 标签“已写回替换/删除修订”）；`delete` 不填 revised，按 target_quote 整句删除，生成真 `w:del`，清洁版接受后文字消失。②协议/方法手册/prompt 改为“该改才改、改到位（最小必要干预，不是越全越好）”：与交易无关/模板误植的整条应 delete，不得为有 edit 保留改写版、不得补虚无场景；确需改才 replace/append，默认参数方案要克制并进 questions/assumptions。③补测试：Python `test_delete_action_removes_target_sentence_with_real_tracked_deletion`（73/73），Node `delete 动作` 集成测试（13/13）。
- **验证**：`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 **648/648**、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；技能 73/73；selftest errors=0。
- **真实模型 v0.9 复跑**（同一 S1 合成样本，隔离端口 3236）：117s → succeeded；6 findings → **delete 1（第八条公安条款）+ replace 4 + append 1**；applied 5 / appended 1 / skipped 0；w:ins=5, w:del=5, comments=6；清洁版无第八条、无“公安”字样；仍有 3 questions/4 assumptions 要求确认 20% 违约金、银行转账、当面交付等默认方案。详见 `docs/acceptance/2026-12-22/M4_A2_REAL_MODEL_2026-12-22.md` §6。
- 仍未律师评阅、未 A3 Chrome、未 A4 Word/WPS、未 A5 验收；3090 仍未重启（12-19 旧进程）；本轮未 push/未 tag。
- **提醒后续**：`full-fix` 不是“每条 finding 都变 edit”。先判断该不该改；能删的模板残留就 delete；没有实际必要的提示不要制造条款。
## 11. v0.10：审查立场必选 + 通用先问立场；L1 甲/乙对照（2026-12-22 22:5x）

- **用户指出**：L1 的 `role=通用` 审查没有问“你代表哪一方”，却按“借款人相对弱势”视角给 9 条削减贷款人权利的修订。
- **已改（v0.10-draft）**：UI `ContractReviewView` 的 role 初始为空（不再默认甲方），下拉首项「请选择审查立场（必选）」；未选时 submit 报错且不发 POST。协议新增《审查立场（强制）》：role=甲方/乙方按该方；**role=通用=中立双视角**——findings 只能 advice_only/no_change、edits 空、questions 必含「审查立场」确认、发现同时说明对甲乙双方的影响、不得用“我方”；用户选定一方后重新提交才生成可执行修订。`compile_draft` 加门禁：role=通用 缺立场问题 / 有 replace|append|delete / 含“我方” → 校验失败反馈重答。重新 build 已做；`pnpm test:all` 648/127/4/141/1/module7 PASS；技能 74/74；Node 13/13；selftest errors=0。
- **L1 对照（deepseek-v4.1-flash，opencode-go，单次整份不切段；两边都 201 succeeded、effectiveScale=deep、无 document_manifest/segments）**：乙方 198s、12 findings（red1/orange8/yellow3；replace10+append2，applied10/appended2），top red=核心要素空白；甲方 399s、16 findings（red1/orange11/yellow4；replace12+advice_only3+append1，applied12/appended1），top red=“贷款人可自行扣押/留置借款人任何财产超越法定权利”。同模型同合同只换立场，findings 数与修订方向明显不同。详见 `docs/acceptance/2026-12-22/M4_STANCE_AND_L1_ROLE_COMPARE_2026-12-22.md`；证据 `/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/`。
- 之前 L1 通用（478s、12 findings，/private/tmp/lianyue-m4-a2-dsflash4-single-...）是 v0.10 前的结果，按新规则不再允许生成可执行修订。A3 脚本同步加“立场必选+选乙方”检查但**本轮未重跑**（旧 21/21 是旧 UI）；A4 WPS 仍因 `sessionLocked:true` 未做。
- 未改 3090/默认库/仓库预设；dsflash4.1 走隔离实例的本地代理 + settings PATCH。未 push/未 tag。
