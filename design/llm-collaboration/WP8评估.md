# WP-8 与五步简化方案评估

[返回设计 SPEC](SPEC.md)　·　[下一步如何验证](试验方案.md)

**建议保留可回查的来源与正式归档能力，先改模型的阅读任务和验收方法。** 已经具备的逐页整理、身份分型、证据限度和可恢复写入，对正式工作有价值。最明显的缺口是对同一件事的多份材料缺少综合核对，而这个缺口很难从现有分数看出来。

评估对象为 Spec 1.4.0、WP-8 的 37 页样本、冻结基准 v1.1.4 和上一轮提出的五步设想。数据来自同一案件，尚未对普通纯文本执行三组盲评。不能据此断言裸模型一定更好，也无法估算可节省的模型费用。

## 1. 最值得先解决的问题

### 1.1 两个视角下的同一条押金消息

| WP-8 记录 | 能确认的内容 | 仍需回答的问题 |
|---|---|---|
| 第 1 页 F000012，L000003 | 补充协议写有 A 栋厂房押金 6 万元及缴纳期限 | 是否实际缴纳，款项对应哪个标的？ |
| 第 35 页 F000482、F000485 | 两个面板都出现“1号厂房押金6万。6月25号转你。”。R000014 确认重复，时间线合成 T000371 | “1号厂房”是否就是 A 栋？消息所述日期的年份和实际付款结果有无其他材料？ |
| 同页 L000014、L000015 | 生活底稿仍有两条相同摘要，各连一条 F | 同一次发言在底稿里算几次，能否独立印证？ |

合适的处理是保留两处截图，视作一次发言。在“押金”事项下并排核对两种标的写法、约定期限、消息所述日期和实际支付记录。仅凭金额一致不能认定同一笔，也不能把“转你”写成已经付款。**既要把相关材料放到一起，又要允许结论是“尚不能确定两者相同”。** 这项工作最需要 LLM。

### 1.2 上一轮的“17 件事”需要更正

17 是生活事件表的记录数。17 条全部为 `unverified`，每条只连一条 F，17 条映射全部为候选。其中 13 条仅说明支持不足，4 条只记录主张。没有一个 L 连到第二条 F。上例还出现了实际重叠。不能把这 17 条当成 17 件已经梳理清楚的主要事件，也不能用 567 除以 17 来证明其余记录多余。

以相同的基准、观测和独立对齐复算，结果与正式指标文件一致。然后仅在内存副本中将 `life_events` 和 `event_evidence_links` 置空，保留所有 F、来源、失败单元和对齐。**两次返回的完整指标报告相等，11 项均无变化。** 这验证了评分工具对该层的盲点。正式导入、修订和工作底稿另有结构校验，本实验没有测试删除后能否通过全部发布流程。

### 1.3 正确的结构也可能表达错误的支持关系

[状态检查函数](../../legal-fact-chronology/core/semantic_runtime.py) 的 `life_event_status_issues` 排除了已驳回链接，但仍把候选关系纳入计算。用同一摘录生成两个不同的事实 ID，分别作为候选间接支持，试填“已印证”，该函数返回零问题。去掉链接则能报错。这是函数级合成反例，未声称本案发生了错误升级。

建议把“支持哪个命题”和“是否来自独立信息源”放在复核之前。来源独立性要看原始信息的形成过程。同一人发了两次、同一聊天被两个文件引用、同一凭证被重新拍照，都不能据条数自动提高状态。

## 2. 哪些成本可以降，哪些信息必须留

| 实测或走查 | 判断与优化 |
|---|---|
| 37 页，567 项，585 个摘录，567 条 F。415 项提取，134 项待核，18 项仅来源 | 页、事项、命题、展示行各有用途。保留高风险单据逐张核对。普通文字由程序回填位置，模型只决定内容和例外。纯文本本来就不必填写 PDF 方位，不应把 WP-8 全部开销归到纯文本路径 |
| 候选报告 419 行事件，408 行只含一条 F，另 11 行各含两条。全部 F 的 `event_group` 为空 | 现有报告大多逐条平铺。先试相同动作的归组、清楚标注时间性质和逐句出处，不设每案最多几条。一个 L 下有多个不同时间点时仍应分行 |
| 41 个人物或账号，185 条角色记录。24 个主体出现重复角色文字，单一主体最多 25 条同文 | 只在展示时按同一主体、语义、时段去重，底层保留每个来源。按本案同主体角色文字完全相同模拟，报告开头至大事记标题前从 4,175 字符降至 1,605，减少 61.6%。这只是该段的文字压缩，非整份报告或耗时降幅 |
| 567 条 F 的 `cannot_infer` 只有 4 种完整写法。419 个展示事件均有证据限度提示 | 关键边界应具体，例如“受理记录未显示到账”。同一组内合并相同提示，保留每条不同的限制。四种写法本身不证明错误 |
| 日志 223 条，含 37 次模板、74 次预检、68 次草稿导入、34 次关系复核 | 这是一次运行的记录，不能当作模型调用次数或程序必需次数。先试同批合并预检、一次返回全部准确定位的错误，局部改正。正式确认仍逐项有依据 |
| 事实校验为 partial，含 1,049 条警告。341 条时间或排序待核，另有 234 条展示事实时间角色待核 | 同一事实可能重复提示。按对象和待解决问题归集，让复核人先看影响主体、金额、时间顺序及结论的事项。保留原始日志，不能把警告数当错误事实数 |

## 3. 怎样读本轮 3/11 的结果

只有人物误并、证明范围升级、人工绕行三项达到原阈值。八项仍按失败保留。以下为工作归因，不能据此改分。

| 问题 | 依据与优先动作 |
|---|---|
| 覆盖、来源、人物、归属、字段、时间 | 分清原始问题与派生报错。账号备注未单列自然人，另有姓名形近字冲突，影响主体及两张回单的对齐。7 个关键字段失败中 6 个因父事实未对齐，另 1 个是 5048670 的 2 元差额。先查原图、金额算式和具体发言，不能按 7 笔金额错误整改 |
| 重复关系 0/7 | 5265845 同号但照片背景、印章状态有差异。还存在六组基准外确认。需独立区分同照、异照、同一票据、同一发言重现，基准外关系逐项复核，不一律放行 |
| 来源追溯 430/440 | 10 条报错属于五组全待核重复成员。逐条查得待核披露中保留了事实 ID、原文定位和原因。[渲染逻辑](../../legal-fact-chronology/core/fact_runtime.py) 允许全待核组分流到披露区，[指标工具](../../legal-fact-chronology/tests/fixtures/semantic/semantic_metrics.py) 只按是否进入展示事件检查。修正时分别检测缺成员、缺来源、缺理由、错误展示与重复计数 |

另有三个可以单独处理的维护问题。

- [正式契约说明](../../legal-fact-chronology/references/output-contract.md)和[草稿模板](../../legal-fact-chronology/references/draft-templates.md)的根字段白名单漏写 `line_review`，但代码和入口已要求部分材料填写。应从同一份字段定义生成说明或加一致性测试。
- 现行 Spec §9.4 表内写 26 条归属样本，冻结版实际为 28 条。应以版本化样本清单列示分母并全量执行。当前实测为 26/28。
- “万元”误判为大写零已有[隔离实验](../../validation/phase-5/wp8-release/amount-unit-check.json)，尚未合入候选。另有陈述校验依赖一组固定动词。优先检查主体、原文和语义是否可辨，避免要求模型为过检查而补词。

## 4. 上一版五步构想的取舍

| 原设想 | 建议 |
|---|---|
| 通读案卷 | 保留。长卷先看全貌和缺失范围，再分段读原文，末尾反查未被主线解释的内容 |
| 先完成人物表 | 改为随读随修。人物、账号、角色可先分列，发现独立身份依据再确认 |
| 先还原完整生活事实，再找证据 | 改为可往返。先听叙述可以提出问题，先读证据也可以发现问题。必须主动寻找相反版本 |
| 给每条经过附证据 | 细化到分别可核实的内容。约定、履行、结果、用途不能共用一个笼统的“有证据” |
| 最后一次总检查 | 关键数字、指代和反证出现时就回看，最后双向抽查。不要让同一个模型的自检冒充独立验收 |

最先值得试的变化是一个简短的阅读任务、一次跨材料核对、一次反向查漏。保留正式来源、稳定引用、部分可用状态、事务、修订和封存。是否需要扩展草稿接口，取决于这一小步能否改善实际阅读结果。

## 5. 复核依据

工作区内可用 [独立验收记录](../../validation/phase-5/wp8-independent-rerun/WP8_独立复跑验收记录.md)、[复核报告](../../validation/phase-5/wp8-independent-rerun/reviewer/语义复核报告.md)、[来源抽查](../../validation/phase-5/wp8-release/pending-trace-check.json) 和 [生产抽查](../../validation/phase-5/wp8-release/生产证据抽查.md) 复查。真实材料只保留在本地 `validation/`。本次未重做原件鉴定或第二案泛化验证。

以下是本次只读实验的复现片段。从仓库根目录使用 Python 运行，需有本地 WP-8 数据。源文件和正式观测不写回。

```python
from pathlib import Path
import json, sys
from collections import Counter

base = Path("validation/phase-5")
run = base / "wp8-independent-rerun"
def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))

sys.dont_write_bytecode = True
sys.path[:0] = ["legal-fact-chronology", "legal-fact-chronology/tests/fixtures/semantic"]
import semantic_metrics as metrics
from core.semantic_runtime import life_event_status_issues

obs = read(run / "observation-formal.json")
bench = read(base / "wp8-benchmark-v1.1.4/benchmark-v1.1.4.json")
alignment = read(run / "reviewer/semantic-alignment.json")
report = read(run / "reviewer/metrics-report.json")
assert metrics.evaluate(bench, obs, alignment) == report
copy = dict(obs, life_events=[], event_evidence_links=[])
assert metrics.evaluate(bench, copy, alignment) == report
links = obs["event_evidence_links"]
assert Counter(x["event_id"] for x in links) == {x["event_id"]: 1 for x in obs["life_events"]}
print(Counter(x["relation"] for x in links))
print(Counter(len(x["fact_ids"]) for x in obs["chronology"]["events"]))

rev = run / obs["provenance"]["revision"]
doc = next(rev.glob("*-案情大事记.md")).read_text(encoding="utf-8-sig")
head = doc.split("## 二、案情大事记", 1)[0]
roles = [[x["value"] for x in p["roles"]] for p in obs["persons"]]
saved = sum(len("；".join(v)) - len("；".join(dict.fromkeys(v))) for v in roles)
print(len(head), len(head) - saved)

event = dict(event_id="L000001", claim_status="corroborated")
facts = {k: dict(fact_id=k, proof_scope="content_recorded", reading_status="text_read",
                 source_excerpt_ids=["Q000001"]) for k in ("F000001", "F000002")}
same = [dict(event_id=event["event_id"], fact_id=k, relation="indirect_support",
             inference_basis="同一原文片段", review_status="candidate",
             source_excerpt_ids=["Q000001"]) for k in facts]
print(life_event_status_issues(event, same, facts))
print(life_event_status_issues(event, [], facts))
```
