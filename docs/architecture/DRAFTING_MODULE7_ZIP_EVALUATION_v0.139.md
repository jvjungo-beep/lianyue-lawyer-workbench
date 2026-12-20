# 写文书项目.zip 评估与借鉴建议（2026-12-18）

> **v0.143 后续状态（2026-12-19）**：用户明确模块 7 使用 `element-complaint-pipeline 1.12.0` 并要求 macOS 兼容；已作为隔离 vendor 参考副本落库 `apps/server/vendor/element-complaint-pipeline/`，修复反斜杠模板载体/Windows 测试路径/源根配置并使回归 9/9。仍未接入业务、真实三源未安装、许可仍待确认。详见 B 侧旧交接 [HANDOVER_v0.143.md](../handover/b-side-wip/HANDOVER_v0.143.md) 与 [VENDORED.md](../../apps/server/vendor/element-complaint-pipeline/VENDORED.md)。

- 评估对象：`/Users/zhou/Downloads/ds workstation/lianyue workstation/写文书项目.zip`（88.6 MB；3,988 个条目，解压约 134 MB）
- 工作副本：`skill/element-complaint-pipeline`，技能版本 **1.12.0**，项目 VERSION 1.12.0；另有 17 份 handover（001–017）、TODO（105 项已勾完）、tests、validation。
- 临时解压位置：`/tmp/wenshu-extract`（不含 rollback-snapshots 与 tests/_work；未写入仓库）。原 zip 的 skill 部分可独立取出；很多验证/测试/快照不需要随产品带入仓库。
- 定位：不是通用“写任何法律文书”的模型，而是一套**要素式文书流水线 + 模板/语言/证据门禁工程**。

## 一、里面有什么

### 1. 主技能：element-complaint-pipeline 1.12.0
三层来源串联，只经 `handoff.json` 单向交接：

`KAI 5.9.4（法律判断/事实/诉请/引用，唯一内容源，只读外部依赖）`
→ `element-complaint-filler 1.4.4（67 类官方要素式模板保真填充）`
→ `humanizer 1.0.0（受限语言清洗：不改变事实/金额/法条/日期）`
→ 终检 gate-receipt。

7 个阶段模块（`modules/00_preflight.md … 06_final_verify.md`）与核心脚本：
- `preflight.py`、`init_pack.py`、`route_template.py`、`dump_template_map.py`
- `adapter.py` / `adapter_builder.py`（高频六类模板适配器：02 民间借贷、04 买卖、14 租赁、05 劳动、15 建设工程、06 交通事故）
- `evidence_gate.py`（证据化质量门禁：引用→法条凭证、证据编号→证据目录、金额→amount_ledger、日期→date_ledger；按 delivery_level=internal/review/filing 分级）
- `humanizer_diff.py`、`token_guard.py`、`legal_terms.py`、`semantic_review.py`、`write_back.py`（三段式原文/改后/改动点，法律术语锁，语义不变确认）
- `apply_fill_plan.py`、`postfill_audit.py`、`validate_pack.py`、`run_pipeline.py`（声明式填充计划、受保护符号零变化、填充后独立核验、S6 原子 finalize + 回执）
- `case_pack.py`（案件级多文书包）、`traditional_output.py`（传统式模式转换 + 审计）、`redact_export.py`（脱敏导出）、`rollback_write.py`
- `retainer_render.py`：35 份经内容审查的 retainer 模板离线占位符渲染（13 份委托材料 + 22 份程序性文书；从 38 份中排除 A3/C4/C6），与 S0–S6 独立，不进 humanizer。

### 2. 模板与证据资产
- `assets/`：67 份官方要素式模板（民事起诉状、执行/行政/刑事自诉/国家赔偿/知识产权/海事等）。
- `retainer-templates/`：个人/公司/刑事委托材料、会见信；程序性文书含 **A1 财产保全申请书、A7 延期举证、A8 延期开庭、A2 律师调查令、A4 证据保全、A5 先予执行、A6 鉴定、B1–B7 撤诉/变更/追加、C 保全配套与执行、D1 管辖异议、D2 回避** 等。
- `references/legal-verification/`：37 份法条核验凭证 + 43 文件 manifest（017 轮补入安装副本）。
- `references/` 规则：`pipeline-contract.md`、`quality-gates.md`、`handoff-package.schema.json`、`humanizer-legal-override.md`、`retainer-review.md`、`template-routing-and-mapping.md` 等。
- 6 个高频模板适配器：02/04/14/05/15/06，共 ~193 个字段覆盖说明；其中 02 有 29 字段、04 有 38 字段。

### 3. 工程过程
- `tests/`：9 组回归（adapters、party_info、scenarios、retainer、evidence_gate、humanizer_lock、closure、lint_checkbox、runner_contract）+ baseline_e2e + trial_008。
- `validation/`：17 轮验证日志（preflight、verify、full regression、trial summary、install hash 等）。
- `handover/HANDOVER-001…017` + INDEX：完整迭代记录。

## 二、我实际跑的情况

- 用 bundled Python 3.12.14 从 `/tmp/wenshu-extract` 跑 `tests/run_all_tests.py`：
  - **7/9 组通过**：test_adapters、test_party_info、test_scenarios、test_retainer、test_evidence_gate、test_humanizer_lock、test_lint_checkbox。
  - **2 组失败**：`test_closure.py`、`test_runner_contract.py`。失败原因相同：测试脚本里硬编码了原项目的 Windows 路径（`D:\work station\station2\写文书项目\skill\...\scripts\init_pack.py`），在 macOS 下拼成了 `/<tmp>/…/D:\work station\…`，文件不存在；不是业务逻辑失败。说明**测试/部分路径尚未真正跨平台**。
- zip 自带 author 记录（Windows）：017 全量 9 组 PASS、安装副本 218/218 文件 sha256 一致、安装后 trial_008 S0–S6 PASS；017 handover 同时明确仍有未做 P2 与 limitation。以上是 zip 作者的记录，不是我在 macOS 重跑的结果。
- 没有在本次验证中调用真实 KAI / humanizer 源技能；它们不在 zip 内，也不在工作台仓库。

## 三、与工作台模块 7（部分法律文书起草）的匹配度

### 可以对应上的
- 你之前要的模块 7 清单里的 **财产保全申请书、延期开庭/延期举证、异议/回避、调查令、证据保全等程序性文书**，在 zip 的 `retainer-templates/` 的已审查 35 份中有对应项（注意范围/阶段/立场限制与 warnings）。
- **67 类要素式模板**能覆盖大量民事/行政/刑事自诉/执行/国家赔偿起诉状与申请书，如果模块 7 扩到要素式文书，可直接用。
- 它关于“真实修订/受保护符号零变化/模板不可删栏/缺口显式待核/终检回执”的做法，适合作为我们写文书的质量门禁参考。

### 对不上的 / 需要补的
- **没有律师函**：35 份 retainer 模板里未见律师函；D-D6 若首批要做律师函，仍需律师给样板、字段清单并自建模板（不能拿 zip 顶替 D-D6）。
- **内容是外部依赖**：zip 不包含 KAI 5.9.4 规则正文；它的 S1“内容唯一真源”来自 KAI（只读调用）。工作台仓库现在没有 `kai-5.9.4`、`humanizer-1.0.0`、`element-complaint-filler-1.4.4` 三源；`preflight.py` 会检查三源存在与版本，不安装/不改写就无法直接过 S0。要移植只能借它的载体/门禁/模板，内容层仍须用自己的模块 6 事实底座/证据核验。
- **不是案件工作台的内嵌模块**：全部是文件目录 + CLI 脚本 + JSON 包（case dir/工作底稿/…），没有 DB、没有 Fastify 路由、没有前端 UI；接入需要 B 写服务、存储和界面。
- **有外部依赖与许可问题**：KAI 声明未经授权不得修改/改编/二次分发；humanizer MIT；element-complaint-filler MIT（保留原作者署名）。zip 里 retainer 模板来自 `retainer-offline 3.4.2`，是否可随工作台分发需先确认许可；不建议整包直接塞进工作台。
- **任务覆盖不同**：它擅长“官方要素式模板保真填充 + 受限清洗 + 证据门禁”，不是模块 6 的事实提炼，也不是模块 4 的合同审查。
- 还有若干 author 自认的遗留：P2-5 retainer 多文件渲染非原子、P2-6 list --json 未实现、P2-7 preflight 未覆盖 retainer 35 模板、P2-9 S1 门禁过弱、P2-12 macOS textutil 死代码；`party_info.element_tables` 疑点未修；KAI converter 只用 fake 测过。不要把它当成“已完美产品化”的黑盒。

## 四、建议借鉴什么（按优先级）

1. **借契约与门禁，不借整套依赖**：
   - 借 `handoff.json` 的“内容 → 模板 → 语言”单向交接、字段契约（`handoff-package.schema.json`）。
   - 借“每一步只读产物、不可绕过的门禁、finalize 原子提交、失败 blocked + gate-receipt.failed.json”的模式；尤其适合模块 7 的多步骤写文书。
   - 借 `evidence_gate` 的思路：**引用必须有凭证/收据；金额/日期/证据编号必须能回溯到 ledger；不允许把模型记忆当法条**。可和模块 6 的 Q/F 来源、模块 4 的证据目录共用一套 source ledger。
2. **借模板适配器和保真填充机制**：
   - 若模块 7 做要素式文书（或后续扩展），直接复用 `template-adapter-*.json`、`fill-plan`、`apply_fill_plan`、`postfill_audit` 的“声明式、可审计、不覆盖模板”做法；6 个高频适配器能省不少映射工作。
   - 若只做首批律师函/保全/延期，只需借**模板清单 + 字段映射 + 保真填充验证**，不用搬整个 S0–S6。
3. **借 retainer 模板资产（需先律所/许可确认）**：
   - 35 份已审查的委托材料/程序性文书可作为模块 5/7 的候选模板库；其中程序性文书已做法条核验（37 凭证）和内容审查。先让律师确认适用性/律所格式，再决定是否入库。要与现有 `retainer-documents` 和模块 5 生成器去重，避免两套委托文书来源。
4. **借 humanizer 的法律术语锁与语义不变复核**：
   - `legal_terms` + token 保护 + 三段式 diff + 人工确认；不要采用其“注入人格”等改写。对模块 7 如果需要“去 AI 味”，这部分可直接参考；但 D-D6 模板未定前，先不接。
5. **借 case-pack / 多文书轮次机制**：
   - 模块 7 初期就按“多份文书共享案件/事实/证据，但每份各有独立门禁”的 case-pack 结构设计，比单文档结构更省后期改造。
6. **借测试与验收脚本的写法**：
   - 用合成 fixture 覆盖：门禁拒绝（未核验引用、金额不一致、日期冲突、缺证据、缺口未确认、AI 残痕）、替换/回滚、模板 hash 不变。
   - 把“真实修订痕迹 / 模板结构 / 受保护符号”做成可回归断言。

## 五、建议怎么做（模块 7 的路线，不必整包照搬）

- **M7-0（已完成）**：评估 zip，确定“借鉴而非原样引入”为默认；输出本报告。
- **M7-1（等 D-D6 + 律师样板）**：确定首批文书类型（律师函？保全申请书？延期？）和样板/字段清单；不要用 zip 代替律师确认。
- **M7-2（可先设计，不依赖 D-D6 编码）**：写 `docs/architecture/DRAFTING_MODULE_PLAN.md`：输入（模块 6 confirmed facts + 证据/引用 ledger + 模块 5 律师名册）→ 内容 drafts → 模板映射/渲染 → 审阅 → 门禁 receipt；输出实体接口。
- **M7-3（先做 1 个最小闭环）**：先用 **A1 财产保全申请书**（zip 已有模板）或律师函的律师样板做一条垂直切片：模板 + 字段映射 + 输出 + 后检 + 律师确认；验证通过再扩到下一类。
- **M7-4（可选）**：如后续要做“真实修订/清洁版并存的正式文书”，可参考 zip 的 fill-plan/postfill_audit/evidence_gate，而不是重造轮子。
- 不要现在直接把 35+67 份模板、KAI/humanizer 脚本整包搬进仓库：会增加外部技能源依赖、许可不清、维护面大，且与我们现有 `retainer-documents` / 合同审查 skills 重叠；先借模式、后按需收编资产。

## 六、结论

这个 zip **质量高于一般 skill 演示**：它有 1.12.0 的完整工程记录、67 官方模板 + 35 retainer 模板、9 组回归、较严的机器门禁，是非常好的“写文书质量工程”参考/模板资产来源。但它**不是 workbench 可以直接挂上的成品模块 7**：

- 缺 D-D6 的律师函等样板，且没有律师函模板；
- 强依赖不在 zip 内的 KAI/humanizer/element-filler 三源；
- 无 DB/API/UI，Windows 测试路径硬编码，迁移到 macOS/工作台需适配；
- 许可/模板来源需确认。

建议路径：**先用其门禁 + handoff + 模板适配思路给模块 7 做设计；以单项程序性文书（如 A1 财产保全申请书）做垂直 MVP；模板资产和 retainer 渲染在律师/许可是前提下再引入。** 模块 6 事实底座仍是第一优先，不要被模块 7 评估分散。
