# 模块 4 · 真实模型 A2 首跑与 v0.8 full-fix 修复复跑（2026-12-22）

> 性质：**1 份合成 S1 样本的隔离真实模型冒烟**（非律师业务验收）。隔离 `CASE_STORAGE_ROOT`，未触碰默认库/真实案卷；模型通道为工作台已配置的`律所模型－外网 / qwen3.8-flash / 云端`，API key 只存本机工作台设置（0600），不入库、不写入文档。

## 1. 首跑（v0.7 prompt，2026-12-22 15:11–15:13）

- 样本：`docs/acceptance/2026-12-21/s1-test-fill/S1_测试填充版_二手物品买卖合同.docx`（合成；24 个正文块）；SHA-256 前后未变。
- 调用：隔离端口 3234，`POST /api/contract-reviews`（默认 `reviewEngine=llm`、`reviewScale=auto`、`mode=full-fix`、role=通用）。
- 结果：201 → `succeeded`，**105 秒**；`effective_scale=standard`（模型建议 concise，产出含 orange 自动升 standard）。
- 5 findings：orange 1（违约金金额空白）、yellow 3（付款/交付要素缺失、第八条异常、风险转移歧义）、blue 1（第四条第三款语句不通顺）。
- 动作：**`replace` 1、`advice_only` 4；`applied=1, appended=0`**。修订版 `w:ins=1, w:del=1, 批注=1`；清洁版无修订；报告 JSON/Markdown、report-data、report-manifest 均可取。
- 缺点：4 项实质问题没有进入修订版（其中 F2/F4 的 `options` 已有完整改法文本，F3 要删除条款但没有 delete 动作）。

## 2. 根因（用户 15:49 指出“发现 5 个问题只改 1 处”）

- prompt 只说 full-fix “可以”给 replace/append，`advice_only` 一直是合法选项；模型按保守倾向把 4 项标为 advice_only。
- 缺 `delete` 动作：第八条只能建议删除，无法写回，模型退成 advice_only。
- 无校验要求 `advice_only` 说明为什么不能写成条款；模型把可落条款的改法留在 `options` 里而没有生成 edit。

## 3. v0.8 修复（“能改就改”）

- `references/llm_review_protocol.md` + `references/review_methodology.md`：full-fix 写回优先；能写成合同条款文字的必须 replace/append 给无占位符 revised；需选定金额/期限等参数时可起草以合同现有要素为锚的默认可执行方案并在 questions/assumptions 请律师确认；只有确需当事人事实、纯商业选择或客观不可写回才 advice_only，且 recommendation 必须以「不写回原因：…」开头。
- `scripts/llm_review.py`：build_prompt 的 full-fix 说明改为“能改就改”，segment/synthesis prompt 同步；`compile_draft` 新增校验：full-fix 下 `advice_only` 而 `recommendation` 不以「不写回原因」开头 → errors（进入原有 3 次重答反馈）；未改协议版本号（数据结构未增字段）。
- 测试：`test_llm_review.py` 新增 1 项原因前缀校验；base_draft 的两条 advice_only 补前缀；Node `contractReviewLlm.test.ts` 的 F4 桩补前缀。

## 4. 复跑（同一合成样本，同一模型与参数，2026-12-22 15:56–15:58）

- 隔离端口 3235；201 → `succeeded`，**106 秒**；`effective_scale=standard`。
- **6 findings → 6 edits（`replace` 5 + `append` 1，`applied=5, appended=1, skipped=0`）**；未再出现 advice_only。
- 6 findings：F1 违约金空白（orange/replace，填 20%＝2,400 元并改为“实际损失”）、F2 交付与风险转移缺失（orange/append 第十一条）、F3 付款时间缺失（orange/replace “签约当日”）、F4 第八条公安协助义务过宽（yellow/replace 限缩）、F5 第七条“提起补偿或赔偿”措辞（yellow/replace）、F6 第四条“法律制裁”等非合同表述（blue/replace）。
- 修订版：`w:ins=6, w:del=5, 批注=6`；清洁版无修订无批注；回读校验通过；原件 SHA 未变。4 个 questions 要求确认 20% 违约金、签约即交付付款、物品已知缺陷、甲方住所地。
- 解析：修复后模型把 `advice_only` 全部转为可执行修订，但其中“20% 违约金、签约当日交付/付款、交付地点甲方住所地”是模型按现有要素写的**默认方案**，必须由律师/当事人确认（已写进 questions）；不是模型编造的既成事实，也不是终稿。F4 的 revised 也出现“由乙方不承担责任”等语言瑕疵，仍需律师校核。

## 5. 边界

- 只有 1 份合成样本、3 次真实模型复跑；未做律师盲评、未做 A3 真 Chrome、A4 Word/WPS、A5 律师验收；不能称验收通过。
- 未记录 token 用量/尝试次数（当前实现不落库）；v0.8 时没有 delete 动作，v0.9 已补（见 §6）。
- 证据目录（临时、未入库）：`/private/tmp/lianyue-m4-a2-real-2026-12-22/out/`（首跑）、`/private/tmp/lianyue-m4-a2-real2-2026-12-22/out/`（v0.8 复跑）与 `/private/tmp/lianyue-m4-a2-real3-2026-12-22/out/`（v0.9 复跑）。

## 6. v0.9 修正（用户 17:14 指出“民事领域为什么有公安配合条款、不是越全越好”）

- 反馈：民事二手物品买卖不应约定“协助公安机关追讨/追诉”条款；条款不是越多越全越好。v0.8 的“能改就改”矫枉过正——模型把第八条这个车辆模板残留**缩窄改写成保留版**，还在原句后保留“公安配合”义务，制造了本不存在的场景。
- 修正：新增 `delete` 动作（`block_id`+`target_quote` 定位，不填 revised；redliner 生成真实 `w:del`，清洁版中对应文字消失；仅删除时允许无 w:ins）；协议/方法手册/prompt 改为**“该改才改、改到位（最小必要干预，不是越全越好）”**：与交易无关/自相矛盾/模板误植的整条用 delete 真正删除，不得为“有 edit”改写成保留版或补出不存在的场景；确需改才 replace/append，需要选定金额/期限等参数时只给克制的默认方案并写入 questions/assumptions；确无需修改用 no_change。
- 同一份合成 S1 样本复跑（隔离端口 3236，117 秒，201→succeeded）：6 findings → **delete 1（第八条公安协助条款，reason：车辆买卖合同模板残留，与二手物品买卖无关）+ replace 4 + append 1**；`applied=5, appended=1, skipped=0`；`w:ins=5, w:del=5, 批注=6`；清洁版无第八条、无“公安”字样；回读通过、原件 SHA 未变。
- 仍有默认方案需确认：违约金 20%=2,400 元、签订之日银行转账付款、当面交付并支付日交付/风险转移等（3 questions / 4 assumptions）；其中付款方式、交付日等用词是模型按现有要素拟的，律师/当事人须确认后才算最终安排。
- 仍未律师评阅，未做 A3/A4/A5 验收。
