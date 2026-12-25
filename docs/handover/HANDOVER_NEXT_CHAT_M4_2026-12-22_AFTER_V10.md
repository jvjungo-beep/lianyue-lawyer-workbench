# 新对话接手：模块 4 合同审查（v0.10-draft 之后，2026-12-22 23:5x）

> 给新对话的最新汇总交接。更细历史见 [HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md) §一–§十一与 [VERSION_NOTES_M4_2026-12-22.md](VERSION_NOTES_M4_2026-12-22.md)；模块规格见 [MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) **v0.10-draft**。
> **性质：WIP / v0.10-draft，未验收、未正式发布。** 分支 `integration/b-side-on-v0.147`，最新代码提交 `e0986d3`（v0.10 + 立场 select 原生 required 修复）。未 push、未合并 main、未打 tag、**未重启 3090**（3090 仍是 12-19 的旧进程，v0.3–v0.10 不在其中）。
> **23:5x 补记**：v0.10 立场必选后 A3 真 Chrome 重跑 **24/24 PASS**（2026-12-22 23:46–23:49；含修复 `required` 吞中文提示 `e0986d3`）；A2/A4/A5 状态不变。
> **12-24 补记**：A3 剩余 5 类 UI 场景已补走查 **29/29 PASS**（失败记录横幅、无修订成功态、分节报告按需加载 UI、转正二次确认、同源 attachment 下载/无 window.open；隔离 3243 + 桩 LLM 夹具，未改业务代码）。用户 2026-12-24 口径：**A2 真实模型补齐、接 dsflash 工作台 provider、A4 WPS 桌面清单、A5 律师业务验收都不需要做**。见 [A3 剩余场景走查](../acceptance/2026-12-24/M4_A3_RESIDUAL_UI_WALKTHROUGH_2026-12-24.md)。

## 0. 一句话状态

模块 4 的 LLM 主审主链路、尺度 GateResolver、长合同分段/报告分节、内部报告全文、逐项补参数重审、Markdown 导出、`delete` 真删除、审查立场必选/通用先问立场（v0.3–v0.10）都已实现并通过 A1 桩测。**真实模型只在公开/合成样本上试过（qwen3.8-flash 与 deepseek-v4.1-flash 两模型；全部 A2 未完成/未律师评阅）**；A3 真 Chrome 已在 v0.10 立场必选 UI 后重跑 **24/24 通过**（2026-12-22 23:46–23:49；另修复了立场 select 原生 required 吞掉中文提示，`e0986d3`）；A4 用户 2026-12-22 23:1x 确认「WPS 可以正常看到修改痕迹以及批注」，其余 A4 桌面逐项接受/拒绝/打印未验；A5 未做。

## 1. 用户最新口径

- **审查要“该改才改、改到位（最小必要干预）”**，不是发现越多/条款越全越好。与交易无关、模板误植的整条款应 `delete` 真正删除，不得为了有 edit 把它缩写成保留版；能写成条款的必要修改才 replace/append；金额、期限等默认方案要克制并写入 questions/assumptions 待确认。
- **不要默认替任一方站边**。UI 审查立场必须显式选择（不默认甲方）；`role=通用` = 中立双视角：先问「审查立场」（代表甲方、乙方还是中立），在立场确认前 findings 只能 advice_only/no_change、edits 为空、不得用“我方”。
- **多 part 生成不做**（用户 2026-12-22 早先决定）：模型单次输出超 `max_tokens`（finish_reason=length）只明确失败并留口子提示。
- **不做轻量模式**：用户 22:25 明确 L1 这类长借款合同（240 块、23,652 字）单次 8 分钟可接受，通常业务合同不会这么长（普通合同 qwen 105–157s / dsflash 250–303s）。
- **入口位置由 A 侧确定**：A 侧明确前保持隐藏（首页仅 `data-testid=contract-review-entry-hint` 提示），隐藏验收直链 `/?view=contract`；不要恢复顶栏按钮/首页卡片。
- **测试要一份一份跑**；不要一次压 7 份让人干等；涉及长任务可用子智能体执行。
- 删除动作须用户二次确认；不要文档/日志写 Key；不把真实客户数据发未授权通道。

## 2. v0.3–v0.10 已落地（详细见 VERSION_NOTES）

| 版本 | 要点 |
|---|---|
| v0.3 | 尺度 GateResolver（`review_scale.py`）、`applicability`、`reviewScale`、`effective_scale`、`gate_profile`、concise/deep 门禁、自动升级 `--accepted-scale`；协议 `llm-review/1.3`；三处复核修复（隐私文案/缺失 DOCX 422/输入校验先于模型预检）。 |
| v0.4 | 长合同 `long_contract.py` document_manifest、逐段 map→全局合议、segments 状态、报告分节 `report_parts.py` + report-manifest/report-parts API/UI。 |
| v0.5 | `GET /report-data` + `InternalReportView.tsx` 人类可读内部报告全文；多 part 生成按用户决定不做，仅 `finish_reason=length` 提示。 |
| v0.6 | 逐项补参数→重审预览→确认写回：`supplement-preview` / `supplement-confirm`、`applySupplementContext`、`SupplementReviewModal.tsx`。 |
| v0.7 | 内部报告 Markdown 导出（`审查底稿.md`、`download?kind=report_md`、DTO `reportMarkdownAvailable`、UI 下载）；入口位置改由 A 侧定。 |
| v0.8 | 真实模型首跑暴露 only 1/5 edit；full-fix 能改就改：可写回的必须 replace/append；`advice_only` 的 recommendation 必须「不写回原因：…」前缀（compile_draft 校验）。 |
| v0.9 | 用户指出民事二手买卖不应保留“公安配合”模板条款：新增 `delete` 动作（真 `w:del`，clean 消失，不填 revised）；改口径为“该改才改/最小必要干预”。 |
| v0.10 | 用户指出 L1 通用审查没问立场却按借款人视角改：UI 立场必选无默认；role=通用=中立双视角（只 advice_only、必须先问立场、双视角、不得“我方”，compile_draft 门禁）；L1 用 dsflash4.1 乙方 198s/12 findings vs 甲方 399s/16 findings 对照。 |
| v0.10 后补丁 | `e0986d3`：立场 `<select>` 原生 `required` 先拦截 submit，中文错误提示不显示 → 改 `aria-required="true"` + 回归断言；v0.10 后 A3 真 Chrome 重跑 **24/24 PASS**（qwen 72s、role=乙方、5 findings replace3/delete1/append1；补参数确认新记录）。 |

最近相关提交：`3f757ca`(v0.8)、`0bee9a6`(v0.9)、`0fa84e3`(A2批跑/A3)、`09aedca`(token 实验)、`208cdf3`(v0.10)、`e0986d3`(立场 required 修复；v0.10 A3 重跑)。A2/A3/对照证据 docs 在 `docs/acceptance/2026-12-22/`。

## 3. 当前功能面 / API 速查

- 主链路：`POST /api/contract-reviews`（multipart，role 必须显式、mode=full-fix、reviewEngine 默认 llm、reviewScale auto）→ LLM 预检 → `llm-review/1.3` 提示 → compile 校验（最多 3 次反馈）→ `review_contract` 写底稿 JSON/MD+报告分节+DOCX，G-15/G-16 门禁 → succeeded。默认模型 qwen3.8-flash（外网），本机已配 key；模型不可用 503 不退回 rules；仅显式 `reviewEngine='rules'` 走旧规则。
- 新增/关键 API：`GET /api/contract-reviews`（`{reviews}`）、`:id`、`:id/download?kind=redline|clean|report|report_md`、`:id/report-data`、`:id/report-manifest`、`:id/report-parts/:index`、`POST :id/supplement-preview` / `supplement-confirm`。DB 仍 `0004` 无新迁移。
- `delete`：findings `action=delete`，edits 只用 `block_id`+`target_quote`（完整句段，不填 revised）；redliner `_wrap_del_only` 生成 `w:del`，clean 接受后文字消失，仅 delete 时允许无 w:ins。
- 立场门禁（v0.10）：`ContractReviewView.tsx` 的 role 初始 `''`，未选不提交；协议有《审查立场（强制，role）》；`compile_draft` 对 role=通用 有三个校验（缺「审查立场」问题 / 有 replace|append|delete / 含“我方”→错误反馈）。通用稿只能出底稿（advice_only），不能出可编辑修订；要修订必须选甲方或乙方重提。
- 新增脚本：`scripts/acceptance/ui-contract-llm-flow.mjs`（A3 走查；已加“立场必选→选乙方”检查，v0.10 后已重跑 24/24）。

## 4. 测试与验证（最新）

- `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **648/648**、Web **127/127**、Legal MCP 4/4、Python 委托生成器 141/141、执行计算 1/1、module7 PASS。
- 技能定向 **74/74**（`test_llm_review` 29/29 + `test_clause_reviews` 7 + `test_docx_redliner` 26 + `test_wps` 12）；`skill_selftest.py` errors=0；Node `contractReviewLlm.test.ts` 13/13。
- 新增测试：v0.9 delete 真删除（Python+Node）、v0.10 role=通用 立场门禁（Python）、`contractReviewStanceWiring.test.ts`（Web，立场必选/无默认）。

### A2 真实模型（未完成/未律师评阅）

- 7 份 qwen3.8-flash 批跑（2026-12-22 19:14–19:38，隔离 3240）：**仅 S1fill/S1 成功**（121s/156s，standard，6/8 findings）；S2、L1、L2 因 16,384 `maxOutputTokens` → `finish_reason=length`；S3 是 HTML 转存坏样本（4 block，含 lawtime 网站导航）3 次缺字段 422；L3 客户端 300s 超时后服务被停，DB 仍 running（不计结论）。**qwen A2 未通过**。证据 `docs/acceptance/2026-12-22/A2_REAL_MODEL_BATCH_2026-12-22.md`，原始 `/private/tmp/lianyue-m4-a2-batch-2026-12-23/`。
- qwen 32768 token 实验：直接探测 32768/65536 均 200；运行时 preload 32768 复跑 S2 成功（121s，8 findings，applied1/appended3），L1 变为 seg-02 引文校验 3 次失败（422），L2 仍在 seg-04 token 上限（581s）。仅这是临时实验，**未改仓库 maxOutputTokens（仍16,384）**；`docs/acceptance/2026-12-22/A2_TOKEN_LIMIT_EXPERIMENT_2026-12-22.md`。
- **deepseek-v4.1-flash**（opencode-go，经本地代理注入 x-opencode-session；未改仓库 provider；隔离 server settings 临时 PATCH）：S1fill 273s/7 findings（replace6+delete1，applied7）、S1 250s/13、S2 303s/13、L1 用单次整份 prompt（环境变量 `CONTRACT_REVIEW_SEGMENT_MAX_CHARS=1000000`、`_BLOCKS=10000` 绕过切段；无 manifest/segments）478s/12 findings/effective deep。**L1 甲乙对照**：乙方 198s/12 findings（red1 orange8 yellow3，replace10+append2，applied10/appended2，6 questions）；甲方 399s/16 findings（red1 orange11 yellow4，replace12+advice_only3+append1，applied12/appended1，8 questions）。同模型同合同只换立场，red 与修订方向不同。证据 `docs/acceptance/2026-12-22/M4_STANCE_AND_L1_ROLE_COMPARE_2026-12-22.md`，`/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/`。
- **没跑的**：dsflash4.1 的 L2/L3（S3 坏样本）；所有未用律师评阅；dsflash 没有接成工作台 provider（只是测试时本地代理），3090 默认仍是 qwen3.8-flash 且旧进程。

### A3 Chrome UI

- 2026-12-22 21:xx 用 `scripts/acceptance/ui-contract-llm-flow.mjs` 对隔离 3241 + S1fill 真模型走查：**21/21 PASS、console/pageerror=0、上传 141s**；review `crev_44f12710a7884c90` succeeded standard，5 findings（replace3/delete1/append1，applied4/appended1）；report-data 弹层可开；4 个下载与 API 同 SHA；redline ins4/del4/comment5，clean 无修订；补参数预览不改记录，确认后新记录 `crev_1ca5dfc06c504ea2` succeeded 且 DB supplement.source 指原记录、原记录保留。证据 `docs/acceptance/2026-12-22/A3_UI_WALKTHROUGH_2026-12-22.md`、`/private/tmp/lianyue-m4-a3-2026-12-22/out/`。（v0.9 结果；v0.10 UI 重跑见下条）。
- **v0.10 后重跑（2026-12-22 23:46–23:49）**：真 Chrome **24/24 PASS**、console/pageerror=0；首跑暴露立场 select 原生 `required` 先拦截 submit、自定义中文提示不显示 → `e0986d3` 改 `aria-required="true"` 并加回归断言；重跑 role 初始空→未选被拦（0→0）→选乙方→72s→`crev_b519cc4e8e0c4dcd` succeeded standard（5 findings：replace3/delete1/append1；applied4/appended1）；报告全文 8,246 字符；4 下载同 SHA；redline ins4/del4/comment5、clean 0/0；补参数确认 `crev_bcaa3ded6e014b75` succeeded、原记录保留、DB supplement 指原记录。详见 [A3_UI_WALKTHROUGH_V010_2026-12-22.md](../acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md)。
- **A3 剩余 5 类场景已于 2026-12-24 补走查 29/29 PASS**（转正二次确认、失败记录横幅、无修订成功态、分节报告按需加载 UI、window.open/下载权限）；见 `docs/acceptance/2026-12-24/M4_A3_RESIDUAL_UI_WALKTHROUGH_2026-12-24.md`。转正 `link_case` 分支与浏览器下载权限的环境差异未单独走查（详见该文档 §5）。

### A4 WPS / 桌面

- 用户 2026-12-22 23:1x 反馈：**「wps 可以正常看到修改痕迹以及批注」**（看的是 L1 甲方视角的修订版 DOCX，路径 `/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/out/L1-甲方/审查修订版.docx` 或呈现的那份）。本机有 `/Applications/wpsoffice.app`、无 Microsoft Word。
- 还没做完整 A4 清单：逐项接受/拒绝、清洁版检查、另存/重开、打印/版式。此前因 `cua.getCapabilities()` `sessionLocked:true` 未启 UI；用户手动打开确认了痕迹/批注可见这一项。

### 未做 / 下一步

1. dsflash4.1 逐份跑完剩余 A2（L2、L3；S3 换清洗后样本）——用户要求一份一份跑；不要一次批量压所有。
2. A3 剩余未覆盖（转正/失败记录横幅/无修订成功态/分节报告 UI 按钮）按需补；v0.10 立场必选后主链已重跑 24/24（见 §4）。
3. 完整 A4（WPS 逐项接受/拒绝/另存/打印；Word 另找环境）；A5 律师业务验收。
4. 入口位置仍等 A 侧；独立 HTML 导出、独立 JSON Schema、尝试/耗时/token 审计字段、草稿保留周期 依旧后置；分段按需重读未做（待定）；多 part 生成不做。
5. 需要接 dsflash4.1 到工作台 provider 还是继续 qwen? 未定（qwen 16384 token 上限真实失败；dsflash 需 opencode-go/x-opencode-session 代理，未进产品配置）。

## 5. 接手注意（重要）

- **所有行为以 SPEC v0.10-draft 为准**（如 §5.4/§5.5/§7.1/§13/§14）；本文件是摘要，冲突看 SPEC + 代码。
- 工作树当前应干净；继续本地 `wip(module4): ...` 提交、build、test:all、技能 74 项 + selftest；**按本分支约定不 push/不 tag/不重启 3090**（要重启需用户明确）。
- 本机 3090 设置里存有 `lawFirmApiKey`(外网 qwen3.8-flash)，在 `~/LitigationHarnessData/.litigation-harness-settings.json`（0600，不在仓库）；不要写进文档/日志。dsflash4.1 的 key 在 `~/.dsh/.credentials.yaml` 的 `DSH_OPENCODE_GO_ACCOUNT_…` ref，读它但不打印。opencode-go 请求必须带 `x-opencode-session`（我们的测试用本地 proxy 加）。
- 已有临时隔离目录（/private/tmp/lianyue-m4-* 等）不要自动删除；删除需用户二次确认。
- 常用运行：先 export PATH 加 `/private/tmp/lianyue-m4-tools` 与 bundled python，再 `pnpm ...` / python。
- UI「审查立场」默认空是 v0.10 的核心约定：不要改回默认甲方；`role=通用` 要的是中立双视角 + 先问立场，不是借款人视角。
- 立场 `<select>` 不要加原生 `required`（会先拦截 submit，React 中文错误提示永远不显示）；用 `aria-required="true"` + `if (!role)` 守卫，`contractReviewStanceWiring.test.ts` 有回归断言（`e0986d3`）。

## 6. 关键文件

- Skill：`skills/contract-review-3.4.1/scripts/{llm_review.py,review_scale.py,long_contract.py,report_parts.py,llm_report_writer.py,docx_redliner.py,revision_plan.py}`、`references/{llm_review_protocol.md,review_methodology.md}`、`tests/test_llm_review.py`。
- Server：`apps/server/src/modules/contractReview/{llmReviewer.ts,contractReviewService.ts}`、`apps/server/src/routes/contractReview.ts`。
- Web：`apps/web/src/components/{ContractReviewView.tsx,InternalReportView.tsx,SupplementReviewModal.tsx,TodayDashboard.tsx}`、`apps/web/src/{api/contractReview.ts,contractReviewStanceWiring.test.ts,contractReviewPrivacyWiring.test.ts,internalReportView.test.ts}`。
- Shared：`packages/shared/src/types.ts`；`packages/shared/src/modelPresets.ts`（`maxOutputTokens: 16384` 仍是原值）。
- 证据/文档：SPEC v0.10；`docs/acceptance/2026-12-22/{M4_A2_REAL_MODEL_2026-12-22.md,A2_REAL_MODEL_BATCH_2026-12-22.md,A2_TOKEN_LIMIT_EXPERIMENT_2026-12-22.md,A3_UI_WALKTHROUGH_2026-12-22.md,A3_UI_WALKTHROUGH_V010_2026-12-22.md,M4_STANCE_AND_L1_ROLE_COMPARE_2026-12-22.md}`；本目录 `VERSION_NOTES_M4_2026-12-22.md`；旧汇总 `HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md` §8–§11。

---

（本文件由 2026-12-22 23:2x 会话创建；23:5x 补记 v0.10 后 A3 重跑与立场 required 修复；之前详细上下文见 AFTER_V07 与 VERSION_NOTES。）
