# 已有 SKILL 机制借鉴台账（v0.145，2026-12-19）

> 依据：用户同意按模块复用仓内已有技能机制，并明确暂不引入 `legal-drafting` 模板。本台账区分“已落代码”“仅可用参考/待接入”“明确不自动做”，避免把借鉴写成已实现。

## 模块 4：合同审查

| 来源 | 可借鉴 | 状态/边界 |
| :--- | :--- | :--- |
| `skills/contract-review-3.4.1` | 真实 D-D3 修订痕迹、规则/证据位置、修订计划、WPS 兼容检查、回读指纹 | **仍为唯一主引擎**；v0.142 已禁止无效 partial 入口并加固转正；真实 WPS/Word 验收未做 |
| WorkBuddy 内置 `legal-contract` | 合同类型必备条款、CT 自检、金额大写、版式生成 | **仅参考**；非真实修订稿、许可证/分发权未确认；未复制代码/模板 |
| `fazhi-law/legal-drafting` | 合同/律师函样板 | **用户明确先不做**，未采用 |

## 模块 5：程序性材料

| 来源 | 可借鉴 | 状态/边界 |
| :--- | :--- | :--- |
| `apps/server/vendor/litigation-retainer-generator` + `skills/retainer-documents` | 固定模板、字段化校验、清单/费用期限、档本留痕 | **仍为唯一主引擎**；140 tests macOS 通过 |
| 写文书项目 `retainer-templates/` + `retainer_render.py` | 来自 retainer-offline 3.4.2 的 35 份衍生模板/占位符渲染、角色/阶段 gating | 在模块 7 vendor 包内，`test_retainer.py` macOS 通过；与现有模板两套来源，许可与律师确认未完成，**未并入模块 5** |
| `retainer-offline` 原始 ZIP | 审计来源、许可、变体与 text fallback | **本机未找到归档，待用户路径**；不把衍生模板当作原 ZIP |

## 模块 6：事实梳理

| 来源 | 借鉴点 | 已落地 | 未落地/边界 |
| :--- | :--- | :--- | :--- |
| `legal-fact-chronology` | Q/P/F/R + 覆盖账 + 摘要绑定 + `review/finalize` | 唯一候选真源；v0.142 已接单批复核/封存/导出 | **跨批/全案归并：skill 已自带 `merge_case_facts.py` 与 `core/fact_runtime.py` case_merge 实现及自带测试，但工作台服务/API/UI 尚未接线**；时间规范化、幂等/后台、真实律师复核验收未完成/未做 |
| `case-qa` / `hearing-preparation` | 可点击物理页角标 `[[ref:docId#page=n|简称·Pn]]` | v0.144：`FactSourceCitation`、候选视图显示、确认版 JSON `sourceCitationContract/clickableRefs`；缺唯一文档/页 `ref=null`。v0.146：复用 `handleJumpCitation`，来源区按钮打开右侧原件并定位/高亮对应物理页，保留未保存编辑确认 | 真实 PDF 预览 DOM 走查未跑；不把 ref 当事实真实性 |
| `doc-deep-read` | 精读基础要素（形成日期、主体、金额、签章/形式要件）与风险提示、逐条来源 | 复用其角标格式与“每项须能回原文”的约束；现有 P/F/R 已覆盖人物、时间、原文 | 尚未把“签章状态/形式瑕疵/补强建议”变成独立结构化字段；需扩 skill schema/验证/UI 后再做，不能用模型自由文本冒充已提取 |
| `build-evidence-bundle` | 请求/抗辩→要件→待证事实→证据作用→材料位置的覆盖矩阵、证明对象/边界、来源缺失阻断 | 原则借鉴：确认版仅导出已封存材料，引用不能悬空；`noRefPolicy`、block/material 原链路保留 | **不自动把事实映射为诉讼主张/证明目的**；这要律师确认的 `proof_targets`/`proof_claims`，不能凭模型生成证明力结论；适配器留后续 |
| `criminal-review` | 冻结范围、`sourceRefs`、断点/进度 | 仅方向参考 | M6 目前同步单批、无断点续跑/幂等键；未宣称复用到位 |

## 模块 7：部分法律文书起草

| 来源 | 可借鉴 | 当前状态 |
| :--- | :--- | :--- |
| `element-complaint-pipeline 1.12.0` | 67 官方模板保真填充、handoff schema、fill plan/postfill audit、token guard、evidence gate、failed receipt、humanizer lock | v0.143 vendor 参考包；macOS 回归 9/9；v0.145 纳入根 `pnpm test:module7` 与 `test:all` 门禁。**未接入业务、真实三源/许可未具备** |
| `build-evidence-bundle` | 证据引用凭证、金额/日期台账、充分性由律师判断 | 作为模块 7 后续输入门禁参考；禁止把机器 gate 回执说成法律结论 |
| `fazhi-law/legal-drafting` | 律师函/保全申请本地模板 | 用户明确先不做；未引入 |

> **v0.147 外部候选评估更新（2026-12-19）**：已对 GitHub / skillhub.cn 高相关候选完成隔离许可与静态审计、模块 4 同一合成夹具基准、模块 5/7 模板同源比对；详见 [EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md](EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md) 与 `docs/handover/v0.147-evidence/`。要点：公开 `element-complaint-filler 1.4.4` 的 67 份官方模板与仓内 vendor 67 模板字节一致，但不含 35 份 retainer 衍生模板；`new-litigation-visualization` 现版 AGPL-3.0-only（仅 ≤v2.5.0 MIT）；陆凌燕 MIT 系列 10 份委托/执行配套模板含外所标识，仅登记不入注册表；**本轮未将任何外部代码/模板并入生产**。

## 后续实施顺序

1. 等待 `retainer-offline` 真实 ZIP 路径；在此之前不合并模块 7 包内 35 份模板。
2. 模块 6：v0.144 来源引用与 v0.146 预览跳转已接（真实浏览器走查仍待）；跨批/全案归并：DEC-33 A 已于 2026-12-20 拍板首版保持单批（skill 已有实现，工作台尚未接线，后续若要接再做）；评估 `doc-deep-read` 的结构化扩展 schema，只有可验证字段才进 Q/P/F/R 投影；恒保 text_read 与非自动事实。
3. 模块 6→7 `build-evidence-bundle` 适配：只读已封存确认版导出 + 律师确认的 proof targets；没有确认不得自动生成 purpose/证明力。
4. 模块 7 真实三源可用后再做真实 S0–S6 与 workbench service/API/UI。
