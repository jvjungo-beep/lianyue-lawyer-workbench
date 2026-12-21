# S1 合成参数补全与 6 项写回测试（2026-12-21）

> **性质：仅合成测试，不是真实交易，不构成法律意见或正式验收。** 原公开样本未改；测试副本、当事人、证件号、标的、价款、日期和条款值均为虚构的 `TEST-*` 数据。
>
> 目标：验证此前 S1 页面“未执行/转人工 6”的 6 项，在得到测试商务参数后可以形成经人工核对的修订计划并实际写回，而不是长期停在 skipped。运行环境：DSH Python 3.12 / python-docx 1.2.0；输出目录 `/private/tmp/lianyue-m4-s1-fill-final2-2026-12-21`（临时，未删除）；本报告与产物已复制入仓。

## 一、输入与测试参数

原公开样本：`S1_二手物品买卖合同.docx`，SHA-256 `43ec7f4d03ba5a0c92cacc30bc534112ba0eb85f8475c06d0c21e04ae88053e4`，运行前后未变。

合成填充稿 `S1_测试填充版_二手物品买卖合同.docx` 将原合同空白填为下列测试值，并在正文保留“测试数据/虚构主体/非真实交易”字样：

| 项目 | 测试值 |
| :--- | :--- |
| 售方/购方 | 测试卖方甲（虚构主体）/ 测试买方乙（虚构主体） |
| 证件号码 | TEST-SELLER-0001 / TEST-BUYER-0002 |
| 标的 | TEST-MODEL-01，测试黑，九成新 |
| 购买日期 | 2025-06-01 |
| 转让价 | 人民币 12,000.00 元（大写壹万贰仟元整） |
| 签署日期 | 2026-12-22 |
| 交付日 | 2026-12-22 |
| 付款 | 验收合格后 3 个工作日内一次性付清 12,000 元；甲方收款后 3 个工作日内开具等额发票 |
| 逾期责任 | 按逾期部分对应金额每日 0.05%，累计不超过对应基数的 10% |
| 责任范围 | 赔偿上限为合同总价款 12,000 元，排除间接损失/预期利润；人身损害、故意或重大过失、违反保密或知识产权义务除外 |
| 保密 | 合同内容及履约中知悉的商业秘密、交易信息，至合同终止后 3 年 |
| 转让限制 | 未经对方书面同意不得转让合同权利义务，法定承继及依法债权转让除外 |

## 二、6 项逐项处理结果

原 S1 在未补参数时为 `applied=1 / appended=4 / skipped=6`（另有新增独立审查发现）。测试填充后，经核对计划处理如下：

| 原 skipped 项 | 测试处理 | 写入方式 |
| :--- | :--- | :--- |
| `breach_vague` 违约责任不明确 | 替换原违约金空白句，加入迟延交付/迟延付款的 0.05%/日、10% 上限、其他违约实际损失及合理费用 | replacement |
| `unlimited_liability` 无限/过宽责任 | 替换原“一切损失”句，写入 12,000 元上限、排除间接损失及例外 | replacement（与上项分别针对同一段的两句，区间不重叠） |
| `payment_vague` 付款条件模糊 | 重写第五条为验收后 3 个工作日付款、12,000 元及发票安排 | replacement |
| `confidentiality_missing` 保密缺失 | 新增保密范围、3 年存续和法定/公开/独立取得例外 | append |
| `duration_missing` 期限缺失 | 新增签字生效、履行完毕终止及 2026-12-22 交付期限 | append |
| `assignment_restriction` 转让限制缺失 | 不修改原买卖物品“转让”句；另行新增合同权利义务转让限制 | append |

同时原已有的 `excessive_exemption` 替换，以及 `notice_delivery`、`dispute_cost`、`modification_rule`、`force_majeure` 四条标准缺失条款仍按原计划写回。

**说明 1（`duration_missing`）**：直接运行识别时，填入 2026-12-22 的签字/购买日期会触发旧规则的日期模式，导致 `duration_missing` 不再被报出；但此时合同仍没有交付/履行期限。测试脚本在 `test_fill.restored_review_gaps` 中明确记录并用原先缺失的期限条款恢复了这个审查缺口。这只发生在测试脚本中，未改生产规则；同时也暴露旧 `duration_missing` 规则把单纯日期当作期限的弱点，留待后续修正。

**说明 2（`assignment_restriction`）**：原规则因“转让物品/转让价”命中，属于把履行标的的转让误读为合同权利义务转让。本次测试没有拿转让限制去覆盖买卖条款，而是保留合理买卖表述并另加一条通用的权利义义务转让限制；真实业务中也可以选择将该意见判为不适用而不是新增条款，产品上尚未加入“已复核不适用”按钮。

## 三、实际产物与校验

| 校验 | 结果 |
| :--- | :--- |
| 原公开样本 SHA-256 | 未变，`43ec7f4d…0ae88053e4` |
| 集成写回（修订版） | `applied=4`、`appended=7`、`skipped=0`；`w:ins=11`、`w:del=4`、批注=11（`new_comments=11`），`readback_verified=true` |
| 清洁版 | `applied=4`、`appended=7`、`skipped=0`；`w:ins=0`、`w:del=0`、无 `comments.xml`、`trackRevisions=0`，与修订版最终可见文本一致（1760 字符） |
| 空白占位检查 | 清洁版全文无 `【】`、`____` 或类似待填空白；6 条测试修订文本全部出现 |
| 追加位置 | 7 条成功追加条款（本次保密/期限/转让新增 3 条 + 原有通知送达/争议成本/变更规则/不可抗力 4 条）均在“甲方：测试卖方甲（签名）”之前 |
| 文件指纹 | 见 `S1_测试写回摘要.json` 的 `sha256`；提交版本与清单校验一致 |
| 产品边界 | 仅本地技能/修订计划层验证，不走 Web UI、不写生产/默认库；`desktop_verified=false`，未做 Word/WPS 人工目视或接受/拒绝 |
| 工程回归（新增脚本后） | `pnpm build` exit 0；`pnpm test:all` exit 0（服务端 635/635、Web 124/124、Legal MCP 4/4、Python 141、执行计算 Node 1/1、module7 PASS）；技能定向 `test_clause_reviews` + `test_docx_redliner` 33/33 |

> 注：`appended=7` 包含本次补全的保密、期限、转让 3 条，以及既有标准条款 `notice_delivery`、`dispute_cost`、`modification_rule`、`force_majeure` 4 条；不含 `excessive_exemption`（它是 1 条 replacement）。修订版新增批注 11 条与 4 处替换 + 7 条追加一一对应。

## 四、产物文件

均在 `docs/acceptance/2026-12-21/s1-test-fill/`：

- [测试填充稿](s1-test-fill/S1_测试填充版_二手物品买卖合同.docx)
- [修订版 DOCX](s1-test-fill/S1_测试填充版_二手物品买卖合同_审查修订版.docx)
- [清洁版 DOCX](s1-test-fill/S1_测试填充版_二手物品买卖合同_审查清洁版.docx)
- [已核对修订计划（脱敏）](s1-test-fill/S1_测试已核对修订计划_脱敏.json)
- [写回摘要与校验](s1-test-fill/S1_测试写回摘要.json)
- [测试修订报告](s1-test-fill/S1_测试修订报告.md)

复现脚本：[scripts/acceptance/m4_test_fill_s1.py](../../../scripts/acceptance/m4_test_fill_s1.py)（输出目录须不存在；不会修改原公开样本；原样本哈希不匹配即拒绝）。

## 五、结论与边界

- **能解决的层面**：只要给出测试/实际商务参数，原来的 6 条 skipped 可以经人工核对形成真实可执行的替换/追加修订：测试中 `skipped=6 → 0`，原 6 项全部落地为 3 条替换（breach_vague、unlimited_liability、payment_vague）和 3 条追加（confidentiality_missing、duration_missing、assignment_restriction）。加上原有的 excessive_exemption 1 条替换与 A1/A3/A4/A5 4 条追加，最终 `applied=4 / appended=7`；清洁版无待填空格、修订版有真实修订与批注、回读通过。无需修改写回引擎或绕过验证。
- **还不能自动化的层面**：当前是测试脚本为 S1 配置参数并人工核对计划；产品 UI 尚无“逐项补参数 → 预览 → 确认写回”的交互，也未把这套参数表接入其他 5 份或真实客户合同。真实合同不能编造这些值，仍应由律师/委托人确认。
- **未做**：Word/WPS 桌面逐项接受/拒绝与目视、真实已签合同、生产服务/默认库。本轮未推送、未合并 main、未动 tag、未重启 3090。
