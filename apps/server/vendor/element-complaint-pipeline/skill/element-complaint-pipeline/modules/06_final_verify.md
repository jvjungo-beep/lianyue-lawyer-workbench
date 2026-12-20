# S6 终检与交付

## 目的
独立确认：内容准确（KAI 门禁）、格式保真（模板结构/值/勾选）、清洗可追溯（humanizer 记录）、受保护符号零变化，然后才交付。

## 步骤

1. 重新运行独立复核：
   ```bash
   python scripts/postfill_audit.py --pack handoff.json --out audit-report.json
   ```
   确认退出码 0；确认 `fill.audit.status=pass` 与 `fill.audit.residual_ai_tells` 为空/无 strong。
2. 填写 `delivery`：
   - `ready`: true；
   - `humanizer_gate`: true（所有 prose 有已确认记录）；
   - `output_path`: 最终交付文件；
   - 按 `delivery_level` 处理未解决缺口：`internal` 允许 open gap，但须用户明示后写 `gaps_acknowledged=true` 与 `acknowledged_gaps=[全部 open gap id]`；`review`/`filing` 不允许任何 open gap；
   - `receipt_path`: gate-receipt 路径；`delivered_at`: 时间。
3. 终检门禁（先作交付声明，再由校验器验证）——二选一：
   - **推荐：自动事务** `python scripts/run_pipeline.py --pack handoff.json --stage S6 --finalize`：先 audit，再把交付声明写到同目录候选副本并跑 final；通过后原子提交 `status=verified` 与 `gate-receipt.json`；失败则真实包记 `status=blocked`、`delivery.ready=false`、`final_gate={status:'fail',…}`，只写 `gate-receipt.failed.json`，旧正式回执改名 `gate-receipt.superseded-*.json`。
   - **手动路径**：将交接包 `status` 置 `verified`（待验证声明），再运行：
     ```bash
     python scripts/validate_pack.py --pack handoff.json --stage final --out gate-receipt.json
     ```
     通过才产出有效 `gate-receipt.json`；不通过时校验器只写 `gate-receipt.failed.json`（不写正式回执；若 `--out` 路径已有旧正式回执，会改名为 `gate-receipt.superseded-*.json`），按 `errors` 修复，并把 `status` 改回 `blocked`、`delivery.ready=false`，不得保留 `verified` 或声称已验证。
   - 终检前重跑 `evidence_gate.py --pack handoff.json --update-pack --out evidence-report.json`，确保 `quality_gate.evidence_checks` 对应当前文本；filing 级别必须 `pass`。
4. 交付材料：最终 docx（或传统式文件）、`handoff.json`、`gate-receipt.json`、`clean-record-*.md`、`audit-report.json`；按 KAI 要求在对话中给出五段式审查要点（⚠️重点确认/📖法条依据/📎证据对应/📁取材来源/📌论证结构）。
   - `gate-receipt.json` 的 `receipt` 分 `machine_evidence`（evidence_checks、postfill_audit、humanizer 记录数、token 校验、模板 hash/结构/token 校验）与 `lawyer_judgment`（八个一致、反自认、引用核验人工来源/时间/签名）；两者不得混写。
5. 归档：按 KAI 归档规则把最终 PDF/Word 归入 `案件卷宗/`，工作底稿与清洗记录留在工作底稿目录；在 `办案记录.md` 记录版本与回执。

## 终检清单

- [ ] 三源版本固定且预检通过；
- [ ] KAI 质量前置门禁通过（八个一致、反自认、引用核验、缺口显式）；
- [ ] 模板路由正确、实查完成、coverage 无 pending、栏目未删；
- [ ] 每个 prose filled 字段与每个 document section 有已确认 clean record（含“无改动”记录）；
- [ ] 受保护符号机器比对零变化；
- [ ] 原模板 hash 不变、结构不变、只有声明单元格变化；
- [ ] 终检独立复核通过、AI 残痕 strong=0；
- [ ] 未解决缺口已明示确认（或全部解决）；
 - [ ] 机器证据门禁：引用/证据编号/金额/日期全部由 evidence_gate 检查；`filing` 为 pass，`review`/`filing` 无 open gap；
- [ ] `gate-receipt.json` 的 `machine_evidence` 与 `lawyer_judgment` 已分离；
- [ ] `delivery.ready=true`、`delivery.humanizer_gate=true`、`gate-receipt.json` 已生成。

## 禁止

- 不得未经 `validate_pack --stage final` 通过就声称“已验证/可交付”；
- 不得把终检 warning 当无声接受；需处理或在回执中说明；
- 不得让交付文件脱离清洗记录与模板 hash（不可追溯的成品不得交付）。
