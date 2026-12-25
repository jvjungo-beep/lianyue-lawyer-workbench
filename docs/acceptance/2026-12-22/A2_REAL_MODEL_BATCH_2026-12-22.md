# 模块 4 · A2 真实模型多样本评估（2026-12-22 19:14–19:38）

> 性质：**隔离真实模型批跑，7 份公开/合成样本各 1 次**；非律师质量验收，非 A3/A4/A5。当前 HEAD `0bee9a6`（v0.9-draft），未 push/未打 tag/未重启 3090。
> 环境：`PORT=3240`；`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a2-batch-2026-12-23/storage`；`KINGLEX_DATA_ROOT=/private/tmp/lianyue-m4-a2-batch-2026-12-23/kinglex-private`；模型 `律所模型－外网 / qwen3.8-flash`；`reviewEngine=llm`、`reviewScale=auto`、`mode=full-fix`、`role=通用`；API key 从本机 settings 读取，不入文档。
> 样本：`S1fill` 合成测试填充版；6 份 2026-12-21 公开范本转存（S1–S3 买卖，L1–L3 借款）。公开样本来源/转存说明见 `docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md`。

## 1. 批量结果

| 样本 | 正文块/字数 | HTTP / 最终状态 | 服务端耗时 | effectiveScale | findings | actions | applied / appended / skipped |
|---|---|---|---|---:|---:|---|---|
| S1fill（合成） | 24 / 923 | 201 / succeeded | 121s | standard | 6 | delete 1、replace 4、append 1 | 5 / 1 / 0 |
| S1（二手物品买卖） | 24 / 944 | 201 / succeeded | 156s | standard | 8 | replace 4、delete 1、advice_only 3 | 5 / 0 / 0 |
| S2（笔记本电脑购买） | 38 / 1,873 | **502 / failed** | 115s | — | — | — | 模型输出达 token 上限（finish_reason=length） |
| S3（商品贸易范本） | 4 / HTML 转存坏样本 | **422 / failed** | 129s | — | — | — | 3 次尝试后 contract_understanding 字段缺失（样本不合格） |
| L1（兴业银行借款） | 240 / 23,652；5 段 | **502 / failed** | 548s | — | — | — | 5 段都完成，**global_synthesis 时 token 上限** |
| L2（宁波银行借款） | 203 / 16,837；4 段 | **502 / failed** | 313s | — | — | — | 4 段都完成，**global_synthesis 时 token 上限** |
| L3（建设银行借款） | 170 / 17,059；4 段 | **未取得结局**（客户端 300s 超时，随后隔离服务被停） | >300s | — | — | — | 3/4 段完成，状态仍 running，不计入结论 |

说明：
- L1/L2 的 HTTP 客户端在 300s 超时，之后由隔离 DB 的 `contract_reviews` 确认两者均为 `failed` 且 `finish_reason=length`；上表耗时取 DB `created_at → updated_at` 的服务端时间。L1 在超时仍继续运行、L2 在其后并跑；未确定并发是否影响耗时。
- 失败记录均未生成可下载的修订版/清洁版；`contract_reviews.status=failed`，没有伪装成功。
- 批跑脚本在成功样本下载后解析 detail 时有一次 `Body has already been used` 的记录异常（纯脚本 bug）；4 个下载文件与 SHA/回读数据都已落盘并另行核验，不影响审查结果。

## 2. 两份成功样本的具体结果

### S1fill（合成）
- 6 findings：orange 2、yellow 2、blue 2；actions delete 1（第八条公安条款模板残留）、replace 4（违约金空白、付款时间、第四条第1款用语、第七条用语）、append 1（交付与风险转移）。
- `applied=5、appended=1、skipped=0`；`w:ins=5、w:del=5、批注=6`；清洁版无修订无批注；回读通过。questions=3、assumptions=4；`recommendedNextStep=negotiate`。
- 仍有默认方案需确认：违约金 20%＝2,400 元、签约当日交付/付款等（进入 questions/assumptions，不是既定事实）。

### S1（公开二手物品买卖）
- 8 findings：orange 1、yellow 5、blue 2；actions replace 4、delete 1（第八条公安条款）、advice_only 3。
- `applied=5、appended=0、skipped=0`；`w:ins=4、w:del=5、批注=5`；清洁版无修订无批注；回读通过。questions=4、assumptions=3；`recommendedNextStep=fix_before_signing`。
- 3 条 advice_only 都是该句含原模板的空白下划线（`____`），模型给出的不写回原因是“整句替换后 revised 仍含下划线会被校验器拒绝”；对应都是小的措辞/称谓问题（双逗号、`提起补偿或赔偿`、`买受人`称谓）。这是可解释的门禁限制，但说明“含空白的句子”目前不能做整句润色。
- 抓到的主要点：`电脑`字样与通用二手物品不符、第八条公安条款删除、`本人证件`指代、`一次性付给`缺付款时间、`法律制裁`用语。

### 质量初评（AI 初评，非律师评阅）
- 两份的引文/目标定位/字段/等级均由 `compile_draft` 通过；所有法条候选均标“待核验”；未发现编造引文或把内部分析写进 `revised` 的情况。
- 阅读报告后未发现明显低级误报；核心明显缺陷（违约金空白/付款期限缺失/公安模板条款等）被识别并给出具体修订。**不能代替律师对法律结论、优先级和商业合理性的评阅。**
- 仍存的“默认参数需确认”“含空白的句子无法写回”观察记录见上。

## 3. 主要阻塞结论

**A2 未通过：7 份里只有 2 份成功出成果，3 份明确死于 16,384 的模型单次输出上限，1 份未跑完，1 份样本本身坏掉。**
- `packages/shared/src/modelPresets.ts` 中 `law-firm-extranet` 预设 `maxOutputTokens: 16384`（contextWindowTokens 262,144）。S2（仅 1,873 字）单次就超过；L1/L2 的 4–5 段 map 全部完成，是在最终全局合议输出时超限。
- 这直接决定“律师日常拿到合同能不能出报告”，优先级高于任何新功能。与用户此前“不做多 part 生成”的决定出现新证据冲突——先不改决定，但需要重新拍板或改输出上限。

## 4. 下一步建议

1. **先做最小实验**：把 full-fix/L1 的 `maxOutputTokens` 从 16,384 调到 32,768（或网关支持的上限）后只复跑 S2/L1；若成功，评估是否可只改预设即可解决。
2. 若网关不支持更大输出：在“缩输出体积（压缩字段/减少无谓分析）”与“全局合议分 part 生成”之间选一项；后者需重新征得用户同意。
3. S3 是 HTML 转存坏样本（正文被并进含 lawtime 网站导航/“下载：TXT DOC”的单一 block），用人工清洗后的 DOCX 重做该类型，不把这次的 422 归罪模型。
4. 修复后重跑 L1/L2/L3/S2，再决定是否进入 A4/A5。A3 仅验证 UI 机制、不改变本结论。

## 5. 证据位置

- 批跑输出（7 个样本目录、post-response、底稿 JSON/MD、DOCX 下载、report-data/manifest）：`/private/tmp/lianyue-m4-a2-batch-2026-12-23/out/`
- 汇总：`/private/tmp/lianyue-m4-a2-batch-2026-12-23/summary.json`；隔离 DB（含 failed 记录与 `L3 running`）：`/private/tmp/lianyue-m4-a2-batch-2026-12-23/storage/.litigation-harness.db`；server.log 同目录。
