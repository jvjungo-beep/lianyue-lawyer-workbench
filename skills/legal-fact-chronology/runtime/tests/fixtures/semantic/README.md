# legal-fact-chronology 独立语义基准工具包

- 工具包版本：`2.0.0`（11 项指标口径 v1.1）
- 基准格式版本：`semantic-benchmark-format/2.0`（命题级语义基准，兼容 `1.0` 合成夹具）
- 指标报告版本：`2.0.0`（机械诊断与语义裁定双栏，无总分）
- 目标契约：`fact-chronology-2.0`
- 状态：格式 2.0、语义对齐记录与双栏指标已建立；真实 37 页基准 v1.1（经独立复核修订重新冻结）保存在工作区 `validation/phase-5/wp4-benchmark-v1.1/`，不进入发布包；WP-5 全新独立语义复跑与第二案件独立预期仍待执行/提供，稳定版本不确认。

## 一、本目录包含什么

| 文件 | 作用 |
|---|---|
| `ANNOTATION_GUIDE.md` | 版本化独立标注指南：谁标注、怎么独立核读、如何冻结、禁止从系统输出反向复制、指标口径与排除规则。 |
| `BENCHMARK_FORMAT.md` | 基准标注 JSON 与观测输出 JSON 的字段格式、匹配锚点、排除项和错误定位格式。 |
| `GAPS.md` | 缺口清单：仍需用户提供的真实材料、阻塞状态和不得虚构的边界。 |
| `synthetic-benchmark/benchmark.json` | 不含任何真实案件秘密的合成基准，仅用于验证指标工具本身。 |
| `synthetic-benchmark/observation.json` | 与合成基准配套的人工构造对照输出；不是真实 37 页案件系统输出，也不是真实独立标注答案。 |
| `semantic_metrics.py` | 可执行指标计算器（仅 Python 标准库），同时提供 CLI。 |

本工具包属于测试／基准侧工具，不修改 `core/`、`scripts/`、Schema、Spec 或现有测试。若后续需要把指标计算接入生产验收流程或独立模块，应先报告并由 Spec 变更流程决定，不在本任务中新增生产模块。

## 二、运行方式

```bash
python tests/fixtures/semantic/semantic_metrics.py \
  --benchmark tests/fixtures/semantic/synthetic-benchmark/benchmark.json \
  --observation tests/fixtures/semantic/synthetic-benchmark/observation.json

# 命题级格式 2.0（可提供独立语义对齐复核记录）
python tests/fixtures/semantic/semantic_metrics.py \
  --benchmark "<基准v1.1-format2.0.json>" --observation "<独立观测.json>" \
  --alignment "<independent-alignment.json>" --output "<report.json>"
```

运行新增指标测试：

```bash
python -m unittest tests.test_semantic_metrics -v
```

（`tests/` 不是 Python 包时，使用 `python -m unittest discover -s tests -p "test_semantic_metrics.py" -v`。）

## 三、指标范围

可执行指标按 `metric_ids` 分别返回分子、分母、排除项和错误定位，不返回总分，也不把不同指标合并成一个分数：

1. `coverage_item_recall`：页内事项登记及处置召回率；
2. `source_support`：对外事实来源支持；
3. `person_false_merge`：人物误并；
4. `person_missed_merge`：人物漏并；
5. `statement_attribution`：陈述归属；
6. `proof_scope_upgrade`：证明范围升级；
7. `key_field_accuracy`：关键字段准确率；
8. `duplicate_relation`：重复关系；
9. `time_role`：时间角色；
10. `manual_workaround`：人工绕行；
11. `traceability_completeness`：溯源完整率。

每个指标结果均包含 `numerator`、`denominator`、`denominator_total`、`rate`、`threshold`、`passed`、`exclusions`、`scope_excluded`、`errors`、`error_counts`、`mechanical_diagnostics`、`semantic_adjudication` 和定义／排除规则说明；每条错误带 `error_code`、`unit_id`、`location` 与具体说明。

语义裁定口径：语义对齐由独立复核流程按命题等价判断并记录映射依据（允许同义改写、合理拆分合并、日期/金额/编号格式等价、事项粒度映射）；锚点与格式匹配只作机械诊断，不直接决定语义通过；金额/日期/主体/对象错误、证明范围升级、账号升级为本人陈述、无依据合并、来源丢失仍严格拦截。

## 四、合成夹具的边界

`synthetic-benchmark/` 中的主体、日期、金额和材料均为虚构，不含任何真实案件秘密。它只证明指标工具能够识别“完全正确输出”和注入的各类错误，不能作为 37 页真实案件的验收结果，也不能当成真实独立标注。真实 37 页基准必须由未直接生产本轮系统输出的人员或流程独立核读、逐项标注、复核并冻结，不得从系统输出反向复制；缺失项见 `GAPS.md`。
