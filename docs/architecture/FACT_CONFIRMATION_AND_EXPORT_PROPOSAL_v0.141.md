# 模块 6 事实确认 / 封存 / 导出流程建议（v0.141 建议；v0.142 已实施单批最小版本）

> **实施状态（v0.142，2026-12-19）**：按用户“按建议顺序处理”的要求，已按本提案推荐的最小单批方案实现：不建 `0003_case_facts`；复核人本机自署（不是身份认证）；单批优先、不做全案跨批归并；确认语沿用 skill 固定文本，工作台额外要求 8 项清单全选；允许 `partial` 封存并保留全部 warnings。`review` 只写 `content_review.json`，独立 `finalize` 由技能校验后封存并生成 `output/current.json`，仅封存且摘要一致可导出确认版 JSON/Markdown。实现、接口和测试见 B 侧旧交接 [HANDOVER_v0.142.md](../handover/b-side-wip/HANDOVER_v0.142.md)。
> **v0.141 原始状态（历史）**：`factChronologyService.ts` 当时只产出候选修订并调用 `render`，不调用 `review`/`finalize`，不生成 `content_review.json` 或 `output/current.json`，UI 固定“待律师复核/未确认”，没有确认版导出。v0.142 后该现状已改变；禁止自动复核/自动确认的红线仍然有效。

## 一、为什么不能现在自动确认

`legal-fact-chronology` 的机器校验只验证结构、引用逐字命中、来源摘要和覆盖账闭合；语义复核（人物误并、陈述归属、事实升级、不利事实遗漏、法律越界、来源措辞）必须由实际复核人完成。`record_content_review` 也仅校验复核人字符串、固定确认语和摘要绑定，**不等于律师身份认证或事实真实性的证明**。因此不能由 worker、冒烟脚本或 UI 定时任务自动写入“已复核/已确认”。

## 二、推荐的最小流程（先做单批确认，不先建 `case_facts`）

### 1. 候选阅读与复核（律师主动触发）

- 在现有「事实梳理」页签选择某个批次候选，只展示候选修订；继续显式区分 `text_read` 与 `original_checked`，前者不得显示成原件已核读。
- 增加“复核并封存…”入口，打开复核抽屉/弹窗，展示：
  - 修订号、文件摘要/哈希、OCR 页锚点数量、覆盖账计数、校验 errors/warnings、Q/P/F/R 计数；
  - 逐项复核清单（人物误并、陈述归属、事实升级、不利/冲突事实遗漏、关系、覆盖账、来源措辞、法律越界）；
  - 当前复核人姓名输入（默认取本机署名，但明确标注“本机自署，不是账户/执业身份认证”）；
  - 必须由律师本人填写固定确认语（沿用 skill 的 `REVIEW_CONFIRMATION`），并勾选“我已逐项复核”；
  - 所有复选框默认不勾选、不复用上次结果。
- 服务端收到的是 `batchFolder + revisionId + expectedRevisionDigest + reviewer + confirmation + checklist`：
  - 校验 revision 是最新候选修订且当前 Q/P/F/R、覆盖账、报告仍未变化（摘要等于页面展示值），否则 409 `FACT_REVISION_STALE`，要求重新阅读；
  - 调用 `stage_runner.py review` 写入 `content_review.json`（真实复核记录），不自动填充 reviewer/确认语；
  - **不**在这次操作里生成事实或修改 Q/P/F/R。

### 2. 封存

- 独立动作“确认封存此修订”：再次确认操作对象（批次/修订/复核人），服务端重新跑只读 `validate_facts.py`、核对 `content_review.json` 完整性，再调用 `stage_runner.py finalize`。
- 成功才生成 `output/current.json`、封存 manifest digest，状态可为 `ready` / `partial`；`partial` 仍可封存，但 UI 继续显示警告，不显示“全部核实”。
- 任何 Q/P/F/R 或报告变动使复核摘要失效；封存后的修订只读，后续修订必须新开候选，不得原地补写。失败的新修订不得覆盖上一可用修订（skill 已有此契约）。
- 所有封存/复核操作写本机审计记录（操作者自署、时间、revision digest、动作、结果），**不进坚果云团队目录**。

### 3. 导出

- 仅当某批次存在已封存 revision，且页面选择的 revision digest 与 `output/current.json` 一致时，提供：
  - 确认版 `chronology.json` / Markdown 大事件；
  - 结构化 Q/P/F/R 包（JSON/JSONL），每条强制带来源 material ID、物理页锚点/块、readability/verification 状态；不导出内部绝对路径、密钥或未核读标记为已确认的字段。
- 导出文件名记录批次/修订/digest；响应头记录 digest。没有封存修订时 409 `FACT_NOT_FINALIZED`，不提供“下载候选”的已确认名义。
- 本机离线生成；不自动发外部模型或云盘。默认按案件/批次导出，暂不做跨案聚合。

### 4. 跨批归并（可后置）

- 若用户需要全案事件/人物合并，再在前述单批封存后用 `merge_case_facts.py` 的 `prepare/render/review/finalize` 做 `案件汇总`；人物映射与关系候选必须由律师确认，不能因昵称相同自动确认。
- 第一步可以不开放跨批归并 UI，避免把身份合并风险与单批确认一次性引入。

## 三、关于 `0003_case_facts` 的取舍

**建议暂不建表，先不并行双写。** 事实真源继续是 skill 修订目录 JSON/JSONL；确认版可确定性从封存修订导出。如果后续确有 SQL 查询/看板/模块 7 读取性能需求，再新增 `0003_case_facts.sql` 仅作**投影缓存**：

- 主键建议 `(case_id, batch_folder, revision_id, fact_id)`，并保存 `revision_digest`、`sealed_at`、`statement`、`time_text`、`sort_time`、`time_precision`、`content_nature`、`proof_scope`、`reading_status`、`lifecycle_status` 及来源 Q/material/block ID 的 JSON；
- 只能从已封存 revision 幂等重建；禁止直接编辑投影表，禁止候选阶段写入，禁止把 `confirmed` 反写成真源；旧 revision 保留以便追溯；
- 任何投影失败都不影响 skill 封存真源；导出校验以修订文件摘要为准。

在没有实际查询/跨模块读取需求前，0003 只会增加双真源一致性成本，不建议本轮或下一轮顺手建表。

## 四、拟新增/变更的最小 API（若拍板实施）

- `POST /api/cases/:caseId/fact-chronology/:batchFolder/review`：记录真实复核；body 含 reviewer、confirmation、checklist、expectedRevisionDigest；只写 `content_review.json`；
- `POST /api/cases/:caseId/fact-chronology/:batchFolder/finalize`：显式确认封存；body 含 revisionId、expectedRevisionDigest、confirm=true；调用 skill finalize；
- `GET /api/cases/:caseId/fact-chronology/:batchFolder/export?format=json|markdown`：仅封存 revision；
- `GET .../fact-chronology` 扩展返回 `reviewed/finalized/finalizedRevision/exportAvailable/exportDigest`，仍不得暴露密钥和绝对路径；
- UI 增加“复核并封存…”与“导出确认版…”，不改变现有候选浏览与“不提供已确认导出”的默认；未封存时按钮禁用。
- 所有写操作沿用 local API guard，不绕过本机令牌/来源校验；无多用户身份服务时，复核人自署应明确标识为自署。

## 五、验收标准（若实施）

1. 未执行 review 时调用 finalize/export 明确 409，不生成 `output/current.json`；UI `exportAvailable=false`。
2. 仅当真实复核动作写入绑定当前摘要的 `content_review.json` 后，finalize 才成功；自动 worker、导入/重试、页面刷新不能产生 `content_review.json`。
3. 复核后若 Q/F/R、覆盖账或报告任意一项变更，expected digest 不匹配，review/finalize 被拒并要求重新复核。
4. finalize 后 `run_gates.py --case-root … --batch …` 为 PASS/partial 且 exit 0；没有事实/有 errors 的候选始终 blocked/failed，不发布。
5. export 响应携带 revision digest，内容与封存 revision/chronology/report 逐字/结构一致；未封存、旧 digest 或路径穿越均拒绝。
6. 缺 0003 时不影响导出；若未来建 0003，重建投影与封存 revision 字节级一致且不反向覆盖真源。
7. 复核、封存、导出、冲突失败均有审计与测试；测试夹具仅合成数据，真实案卷不入库。

## 六、需要拍板

- 是否批准先做“单批复核 + 封存 + 导出（不建 0003）”的最小版本？
- 复核人是否接受本机自署（没有账号/执业身份认证）？是否要求双人复核/第二签名？
- 是否开放候选多批次/全案归并 UI 到本轮，还是单批优先？
- 律师确认语是否沿用 skill 固定文本，或由律师给出面向工作台的中文确认文案？
- 在 `confirmed` 事实的导出范围上，是否允许导出 `partial` 封存修订（仍保留 warnings），还是一律只允许 `ready`？

## 七、参考

- [v0.140 交接（B 侧，存档）](../handover/b-side-wip/HANDOVER_v0.140.md)
- [legal-fact-chronology 接入说明](../../skills/legal-fact-chronology/INTEGRATION.md)
- `skills/legal-fact-chronology/SKILL.md` 的“生成候选投影、独立语义复核、封存发布”及 `references/output-contract.md`
