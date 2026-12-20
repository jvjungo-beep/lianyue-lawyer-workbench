# 整合说明（INTEGRATION-NOTES）

> 本说明回答三个问题：三个源技能各自保留什么、借鉴什么、放弃什么；流转图；四类轮次。完整技术约定见 `references/pipeline-contract.md`。

## 1. 一句话架构

KAI 负责“写什么、为什么”（唯一内容真源）→ 交接包 → element-complaint-filler 负责“按官方模板怎么落格”（保真载体）→ 中间的 humanizer 负责“输出前的受限语言清洗”（强制门），三层之间只经 `handoff.json` 交接，单向流转。

## 2. 三个源技能的保留 / 借鉴 / 放弃

### 2.1 KAI 5.9.4

**保留**：KAI 02 的要件攻防、关键事实基准、请求权基础分析；KAI 03（及 04–08）的文书内容与证据/引用对应；八个一致、反自认、引用核验、办案记录与单文件演化；KAI 的六要素/要件事实/时间金额双端校验等质量要求。
**借鉴**：把 KAI 的“先检查、后出稿”流程固化为本技能的 S0–S3 门禁；把 KAI 的“待核实/不得编造”规则改为交接包里的显式 gap；把 KAI 的“回写与版本记录”用于 humanizer 回写和轮次记录。
**放弃/调整**：不再把 KAI 03 的简要版/详尽版传统版式当作要素式最终版式；KAI 的“证据清单不写入正文”在官方模板有该栏时必须让位于模板栏目；不复制 KAI 规则正文（版权声明），仅运行时只读引用。

### 2.2 element-complaint-filler 1.4.4

**保留**：67 类官方模板与索引；`find_template` 确定性匹配；67 份官方模板实查；`discover_template_style` 自动样式发现；A/B/C 三种勾选机制与示例预勾清理；`copy_template` 安全拷贝；`validate_output`；MIT 许可下的脚本（保留原作者陆凌燕律师署名）。
**借鉴**：模板优先与“不臆造、不适用填 `/`”；“不修改原件、先拷贝后填充”；“不得删除栏目/改格式”；“模板实查先于动手”；“填充后校验”。
**放弃/调整**：`parse_parties`/`parse_claims`/`parse_facts`/`detect_case_type` 不再作为权威（统一以 KAI 02/03 结构化内容为准，正则仅兜底）；“事实原文粘贴、不做 AI 改写”调整为“事实内容不变，但叙述文字必须先经 humanizer 清洗”；原先“证据清单/调解意愿留空”改为“有值 / 不适用 `/` / 待核实”三态，不得静默留白；不再要求每个案件临时写 fill 脚本，改为声明式 `fill-plan.json` + `apply_fill_plan.py`；含真实数据的旧版强制执行模板及其余旧版模板均不纳入（本技能只保留 67 类官方模板；隐私红线）。

### 2.3 humanizer 1.0.0

**保留**：24 类 AI 写作痕迹检测清单；原文/风格对照的改写思路；提示词与方法论。
**借鉴**：把检测结果固化为可机器校验的 `clean_records`（原文/改后/改动点）；把“先识别、再改写”变成强制阶段与确认流程。
**放弃/调整**：法律场景不采用“注入人格、第一人称、幽默、留一点乱”；不采用英文专属规则（Title Case、把弯引号改直引号）；不机械合并三段式/否定对仗/加粗/分项列举；不做同义替换；新增 24 类逐条的法律判定表（`references/humanizer-legal-override.md`），并规定受保护符号零变化。

## 3. 流转图

```
              ┌──────────────────────────────┐
              │ KAI 5.9.4（只读内容源）        │
              │ 01 建档 / 02 要件 / 03 起诉状  │
              └──────────────┬───────────────┘
                             │ 内容、要件、诉请、引用、证据
                             ▼
                   handoff.json（draft）
                             │
        ┌────────────────────┼─────────────────────┐
        ▼                    ▼                     ▼
   S2 模板路由/映射      S3 质量前置门禁       S4 humanizer 清洗
   find_template         八个一致/反自认/引用   24 类逐条覆写
   template-map.json     缺口→待核实            原文/改后/改动点
   element_map/coverage  validate precheck       用户确认→回写 KAI
        │                    │                     │
        └────────────────────┴─────────────────────┘
                             ▼
                   S5 载体输出（element-complaint-filler）
                   安全拷贝 → 样式发现 → 勾选探测 → 填充 → 校验
                             │
                             ▼
                   S6 终检：独立单元格核验 + 受保护符号零变化
                       + AI 残痕复查 + gate-receipt.json
```

传统式模式（KAI 04–08 或 67 类外）：S1 后同样经 S3、S4，S5 改为 KAI 排版输出，S6 不变；humanizer 不做例外。

## 4. 轮次约定

| 轮次 | 触发 | 重跑 | 不得做 |
|---|---|---|---|
| 起草轮 | 新案件/新文书 | S0→S6 全部 | 用记忆里的模板、法条、旧案事实 |
| 措辞修订轮 | 只改文字，事实/主张/金额/日期/证据/模板不变 | S4→S5（重填充）→S6 | 在 Word 里手改绕过 humanizer；改受保护符号 |
| 事实修订轮 | 当事人/事实/诉请/金额/日期/证据/引用变化 | 回 KAI 02/03 → S1 重建包 → S2→S6 | 只改 element_map 不改 KAI；沿用旧清洗记录 |
| 模板变化轮 | 案由/模板/用户换模板 | S2→S3（栏目变化）→S4（新增/变化字段）→S5→S6 | 沿用旧坐标/旧 hash；删新模板栏目 |

每轮在 `revision` 记录 `round`/`round_no`/`trigger`/`parent_package_id`。

## 5. 本次整合依据（实查）

- 67 份全部为官方 67 类模板（旧版 2 份已按要求移除）；官方索引 67 条，实查确认。
- 勾选机制：67 份中 A 65 份、B 1 份（07 号）、A+C 1 份（10 号）；09/13/46/48 号含示例性预勾。详见 `references/template-inventory.md`。
- 官方索引只能当索引：02 号实际模板有“当事人信息”块，索引未列；映射必须以 `template-map.json` 的实际结构为准。
- 模板资产原本未随安装副本落盘，已从 `references/templates-b64.json` 还原到本技能 `assets/`（67 份，3.29 MB）；未改动源技能目录。
- 本机 PATH 无 python，使用 DSH 自带运行时（Python 3.12.14，已装 python-docx/lxml）。
- 版本漂移记录：element-complaint-filler 的 `SKILL.md` 标 1.4.3，目录/`_meta.json` 为 1.4.4；humanizer 的 `SKILL.md` 标 2.1.1，目录/`_meta.json` 为 1.0.0；本技能以目录/`_meta.json` 固定版本，预检只告警、不改源文件。

## 6. 验收对照

| 验收要求 | 实现位置 |
|---|---|
| 新 SKILL 可独立触发 | 技能名 `element-complaint-pipeline`；SKILL.md 触发条件、触发词与 description |
| 任何文书产物无法绕过 humanizer | S4 强制；每个 prose 字段/传统 section 必须有已确认 clean record；`validate_pack --stage clean/fill_pre/filled/final` 门禁；未清洗不能回写/填充/交付 |
| 不得为套用传统格式删官方模板栏目 | S2 实际模板实查 + coverage；`apply_fill_plan` 只允许声明单元变化、表/行/列结构不变；`postfill_audit` 回读 |
| 法律内容准确 | KAI 为唯一内容源；S3 八个一致/反自认/引用核验；缺口显式化 |
| 格式保真 | 官方模板安全拷贝；样式发现；三种勾选机制；受保护符号零变化 |
| 清洗过程可追溯 | `clean-record-*.json/.md` 原文/改后/改动点 + 用户确认 + token_guard 前后比对 |
| 交付物完整 | 最终 docx/传统文件 + handoff.json + clean-record(s) + fill-plan/fill-report + audit-report + gate-receipt.json |