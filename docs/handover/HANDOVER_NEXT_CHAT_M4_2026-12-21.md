# 新对话接手：模块 4 合同审查（2026-12-21 23:xx）

> **历史状态说明（2026-12-22）**：本文件记录的是 LLM 主审重构前的状态，已被 [HANDOVER_NEXT_CHAT_M4_2026-12-22.md](HANDOVER_NEXT_CHAT_M4_2026-12-22.md) 取代；其中“规则/独立审查为主链路”的口径不再适用。
>
> 直接把本文给新窗口即可接手。性质：**未验收 WIP**，不是正式版本。当前分支 `integration/b-side-on-v0.147`，HEAD `baf28e7`，工作树干净；**未推送、未合并 `main`、未打 tag、未重启 3090**。远端基线继续按用户指示锁住不动。

## 一、先读什么

1. `AGENTS.md`、`docs/AI_WORK_DISCIPLINE.md`、`docs/architecture/modules.md`（红线、模块边界、构建/测试/提交纪律）。
2. 本目录 [HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) 的 §九至§十三（16:29 复核 → 三项返工 → 方法论 → 范本写法 → S1 测试）。
3. [VERSION_NOTES_M4_2026-12-21.md](VERSION_NOTES_M4_2026-12-21.md)（WIP 状态与证据索引）。
4. 方法论与新参考：
   - [CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md](../architecture/CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md)
   - [CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md](../architecture/CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md)
5. 最近三份验收记录：
   - [MODULE4_THREE_GAPS_REPORT_2026-12-21.md](../acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md)（6 份样本返工重跑）
   - [S1_TEST_FILL_REPORT_2026-12-21.md](../acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md)（合成参数 6 项写回测试）
   - [MODULE4_REAL_SAMPLES_CLEANUP.md](../acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md)（未执行删除）

## 二、一句话状态

用户 16:29 指出的三项阻断（权利义务无独立审查、违约责任可操作性未系统审查、追加条款落文末）**已落地并隔离重跑**；随后补充了条款范本/写法检索；又按用户“目前是做测试、原合同空白只是测试数据”的确认，用合成参数验证 **S1 原来的 6 项 skipped 全部实际写回**（测试输出 `skipped=6→0`）。**仍未做真实已签合同和 Word/WPS 桌面验收，不能称完整验收/法律质量验收。**

## 三、本轮完成的提交

| 提交 | 内容 |
| :--- | :--- |
| `a444272` | 新增 `skills/contract-review-3.4.1/scripts/clause_reviews.py`：`rights_obligations`（6 检查点）与 `breach_operability`（8 检查点）独立审查，含证据位置/原文/指纹、标准、分级、缺口、建议、不可自动写回、**法定后果**（法定引用标待核验）；`risk_engine` 始终返回 `clause_reviews`/`review_scope`；报告单列“审查范围与未审项”“独立审查项”；`revision_plan` append 带锚点，`docx_redliner` 锚定签名/日期/“以下为签约”/“以上为标准条款…以下附属条款”前，支持正文+签名同段先拆再写，锚点指纹不符拒绝；新增 `tests/test_clause_reviews.py` 7 项和 4 项锚点回归。 |
| `f426484` | 用真实 Chrome 在全新隔离库（3222，`RUN_ID=m4gap3`）重跑原 6 份公开样本：**72/72、console/pageerror=0**、6/6 HTTP 201 succeeded、6/6 转正（前 5 联 `case_78bafb3e`，L3 新建 `case_9b413958` retainer）；6/6 底稿有两项独立审查清单及 `legal_consequence`；6/6 追加 edit 有锚点，成功追加均在签名/说明前；清洁版无修订无批注且与修订版可见文本一致（1760 等）。入口仍隐藏（首页只留提示，隐藏验收直链 `/?view=contract`）。证据 `docs/acceptance/2026-12-21/module4-three-gaps-*`、14 张截图，报告见 §一。 |
| `a5c2e38` | 仅文档：检索官方范本/法院白皮/最高法解释/银行公式，形成 `CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md`（义务卡、交付验收/付款/违约/通知骨架、8 问自测、对模块 4 的下一步启发）；未改代码/评分/写回。 |
| `baf28e7` | 仅测试助手与证据：`scripts/acceptance/m4_test_fill_s1.py` 用 TEST-* 合成数据（测试卖方/买方、TEST-MODEL-01、12,000 元、2026-12-22、验收后 3 工作日付款、日 0.05%/上限 10%、保密 3 年、责任上限/例外等）填充 S1 测试副本，人工核对计划将原 6 项落地。测试修订版 `applied=4/appended=7/skipped=0`（w:ins=11/w:del=4/批注=11）；清洁版无修订/批注/待填空格、与修订版文本一致；追加均在签名前；原 S1 SHA 未变。产出在 `docs/acceptance/2026-12-21/s1-test-fill/`。 |

**最后验证（新增测试助手后重新跑过）**：`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 635/635、Web 124/124、Legal MCP 4/4、Python 141、执行计算 1/1、module7 PASS）；技能定向 `test_clause_reviews` + `test_docx_redliner` 33/33（此前含 `test_wps` 合 45/45）；既有 `test_rules` 33/34，唯一失败为既有 macOS `/var` vs `/private/var` 路径断言。新增测试助手是本地验收脚本，不在 `test:all`。

## 四、重要口径（不要回退）

- 合同审查入口仍按用户 15:40 指示**隐藏**，不恢复、不猜位置；首页只留非可点提示，隐藏验收直链保留。
- **未约定不等于没有责任**：报告同时给约定责任缺口与法定后果候选依据（民法典 577/582—584/563/566/585/510/511 等），所有法律适用/条号/时效 `pending_review`。不要再写“没有责任”；也不要把法定救济当作约定金额清楚。
- **独立审查是只读意见，不自动写回**；风险条目 `independent_review=true`、`fix_scope='out'`，不占 skipped 数量。`skipped` 是自动写回闸门，不是三项缺口进度。
- S1 的 6 项口径：
  - `assignment_restriction` 原规则把“转让物品/转让价”误读为合同权利义务转让；测试不覆盖买卖句，只另加正确的转让限制。真实业务中可标“不适用”而非新增。
  - `duration_missing` 在填入签字日期后旧规则会漏报（把任意日期当期限）；测试脚本在 `test_fill.restored_review_gaps` 显式恢复并记录。**这是待修的规则缺陷（未改生产规则）**。
  - `test_fill` 是合成测试，不是实际交易；不能据此做真实合同法律意见。
- 未做 Word/WPS 桌面逐项接受/拒绝/目视/版式；未做真实已签合同；未做真实客户授权/商务确认。

## 五、仍未闭 / 下一步优先级

1. **若目标是把测试能力产品化**：在模块 4 UI/API 增加“逐项补参数（待填字段标注）→预览修订→确认→`reviewed=true`计划→写回”的流程；先接 S1 验证，再接其他样本。需要配套：
   - 修 `duration_missing` 把单纯日期当期限的漏报；
   - 建立“误报/不适用”复核出口（如 assignment 原证据，“不写回但已核对”），不要为了 skipped 清零硬改；
   - 不要把真实合同参数自动编造；参数须用户/律师确认。
2. **其他 5 份样本**：S2/S3/L1/L2/L3 的 skipped 仍未参数化/重跑为写回（这 5 份与 S1 合计为原 34 项）；可按 S1 模式逐类补测试值。真实样本报告里的另一些未决：
   - D-D3 append-only 硬门禁（仅 append 无 w:del → 422，待用户拍板）
   - `excessive_exemption` 对“一切责任由甲方承担”的误报
   - 自动判型 4/6=其他协议
   - 6 份转存件本身无表格/页眉页脚（结构保留用了旧合成 fixture，不是本轮 6 份）
   - 34 项 skipped 仍需人工，不为 0
3. **真实验收**：MAT-02/04 Word/WPS 桌面；真实/脱敏合同与律师复核；法条现行性/适用/公平性/举证责任由执业律师核验。在此之前只能说“合成测试/结构/浏览器过程验证”，不能称完整验收或法律质量验收。
4. **清理未执行**（用户二次确认才能删）：原样本/隔离库/本轮合成测试临时目录见 CLEANUP 文档；不要执行删除。当前进程：3090 正常运行（本轮未重启），3215 是历史临时验收服务仍监听（未擅动），3222 本轮隔离服务已停。

## 六、本机执行提示（同一台机器，避免重走弯路）

- 系统 shell 默认没有 `pnpm`/`node`；使用 DSH bundled runtime：
  - Node：`/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node`
  - pnpm：`/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs`
  - Python（含 python-docx/lxml/pypdf）：`/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3`
- 若直接执行 bundled `node` 运行 Rollup 报 `ERR_DLOPEN_FAILED / code signature ... different Team IDs`：把 node 复制到临时位置并 `codesign --force --sign - <copy>` 后使用。当前临时 wrapper `/private/tmp/lianyue-m4-tools/pnpm` 曾可用，但重启后可能不在。
- `pnpm test:all` 前确保 bundled Python 在 PATH 前面（测试 spawn `python3`，系统 python 无 `docx` 会导致 retainer/template 用例失败）。
- 技能测试 cwd 在 `skills/contract-review-3.4.1/tests` 运行 `python -m unittest ...`；不要从仓库根直接导入测试模块。
- 修复与写回入口：
  - 独立审查：`skills/contract-review-3.4.1/scripts/clause_reviews.py`
  - 主流程：`risk_engine.py analyze()`、`report_writer.py`
  - 计划与锚点：`revision_plan.py`；写回/清洁版：`docx_redliner.py`
  - 新验收助手：`scripts/acceptance/m4_test_fill_s1.py --source <原S1> --out-dir <新目录>`
  - 浏览器走查：`scripts/acceptance/ui-contract-real-samples.mjs`（已改当前隐藏入口与锚点/独立审查断言；需要隔离服务与端口/环境变量，见 acceptance README）

## 七、关键证据路径（相对仓库根）

- `docs/acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md`、`module4-three-gaps-ui-report.json`、`module4-three-gaps-manifest.json`、`module4-three-gaps-ui/`
- `docs/acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md`、`s1-test-fill/`（测试填充稿、修订版、清洁版、脱敏计划、摘要、修订报告）
- `docs/acceptance/2026-12-21/module4-real-samples-*`、`MODULE4_REAL_SAMPLES_REPORT.md`、`REVIEW_BASIS.md`（历史记录与未决）
- `docs/architecture/CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md`、`CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md`
- 临时/未入库：`/private/tmp/lianyue-m4-real-samples-2026-12-21`、`/private/tmp/lianyue-m4-real-accept-2026-12-21`、`/private/tmp/lianyue-m4-gap-accept-2026-12-21`、`/private/tmp/lianyue-m4-s1-fill-*`（均可清理但必须先经用户二次确认）
