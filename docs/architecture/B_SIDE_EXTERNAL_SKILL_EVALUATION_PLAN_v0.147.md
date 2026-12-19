# B 侧外部技能评估与许可安全复用计划（v0.147，2026-12-19）

> **性质**：实施计划（非发布交接）。依据 2026-12-19 对 GitHub / skillhub.cn 的检索结果，对模块 4/5/6/7 的高相关外部技能做**隔离下载、许可与同源性审计、静态安全检查、合成夹具可复现基准**，再只对证据充分、许可兼容且不越界的低风险项做小步落地。真实验收（真实合同/WPS/真实 37 页/生产库）继续登记不执行；真实案卷、密钥、数据库、第三方源码不进入仓库或坚果云。
> **基线**：`main @ d354c15`（v0.146）。本轮目标版本：`v0.147`。

## 一、背景与目标

2026-12-19 调研结论：

- 模块 4：`contract-master`（SkillHub，MIT-0）、`contract-review-pro`（GitHub，README 宣 MIT 但仓库 API 未识别 LICENSE）、`contract-review-checklist`（GitHub/PyPI，MIT，确定性离线）最值得实测；其余多为 CC BY-NC、纯提示词或外部计费 API。
- 模块 5：没有可直接替代现有生成器的公开整体方案；最接近的是 `law-firm-document-filler`、`client-material-incubator`（均未标许可）及陆凌燕 MIT 文书系列中的委托材料/律师函/保全等模板。`retainer-offline` 公共平台不存在。
- 模块 6：`new-litigation-visualization`（AGPL-3.0-only；≤v2.5.0 为 MIT）是最接近的可视化/案件看板竞品；`case-file-review`（MIT）、`criminal-case-review-skill`（MIT）可离线评估；KAI 明确要求作者书面许可。
- 模块 7：`element-complaint-filler` v1.4.4（MIT）与仓内 vendor 依赖同名同版本；陆凌燕 MIT 系列是公开平台最成体系的一组文书技能；`legal-writing-deai`（Apache-2.0）的确定性核验门可作模块 7 成稿质量门参考。

**目标**：

1. 把上述候选从“网页/清单调研”推进到**可复核的许可与工程评估**（文件哈希、LICENSE、清单、静态扫描、可运行测试/基准）；
2. 对模块 4 做**同一合成复杂合同**下的确定性基准/对照（我们的 `contract-review-3.4.1` vs 外部 MIT 候选）；
3. 核实模块 5/7 陆凌燕 MIT 系列与仓内 vendor 资产的**同源/重合度**及可作为 P0-5 候选素材的清单（仅登记，不直接并入注册表）；
4. 对模块 6 候选做**离线可运行性/许可边界评估**，明确与我们的 Q/P/F/R + 单批复核/封存/导出闭环的差异；
5. 仅实施经证据证明低风险、许可兼容且无需新增产品拍板的改进；其余形成书面结论与后续拍板项。

## 二、边界与红线

- **不触碰真实数据**：只使用合成夹具（如 `/private/tmp/lianyue-contract-acceptance/复杂格式合成合同.docx`，SHA-256 `d8e6563111b2c854e26a83778e008a89cb950bba2d2852801732e98bb9f93d55`）或自造合成材料；不读取/复制真实案卷、不写默认库、不调用真实 OCR/模型/付费服务。
- **隔离下载**：所有第三方包/仓库只落到 `/private/tmp/lianyue-external-eval-20261219/`（仓库外），固定版本/commits 并记录 SHA-256；不把第三方代码整体/模板/二进制提交入库，除非许可明确且任务确需（本轮默认不 vendor 新第三方代码）。
- **执行安全**：不运行来历不明的安装脚本；不在带凭据的环境执行；优先静态读取 `SKILL.md`/脚本/测试；只运行无网络或显式隔离的确定性测试；Python 依赖只装到临时 venv，不全局安装、不改仓库锁文件。
- **许可红线**：AGPL-3.0-only、CC BY-NC、CC BY-NC-ND、Proprietary、无 LICENSE 或“须作者书面许可”的代码/模板**不复制进生产代码或模板注册表**，仅作参考/评估；README 宣称 MIT 但缺少 LICENSE 文件的按“待核实”处理，不先使用。
- **业务红线**：不新增/改写 D-D6、P0-5 模板注册表，不把外部律所标识模板直接当本所模板，不改 OCR/队列/预览/坚果云/金助理策略，不新增 SQL 迁移，不引入生产运行时依赖（npm/Python）。
- **真实验收继续不执行**：真实合同/WPS/Word 桌面、真实 37 页 PRO 4000+模型重跑、真实默认库/生产迁移仍登记待补。
- **交付纪律**：本计划先单独本地提交；之后每个独立改动分别提交；最终补 `HANDOVER_v0.147.md`、README/CHANGELOG/索引/tag `v0.147`，按授权尝试推送（无凭据则如实报告）；若改动影响运行时则构建通过后重启 3090 并核对健康。

## 三、候选与处置矩阵

| 模块 | 候选（版本/来源） | 声明许可 | 本轮处置 | 重点核验 |
| :--- | :--- | :--- | :--- | :--- |
| 4 | SkillHub `contract-master` v1.6.14（@user_7df67fc2） | MIT-0 | **优先实测/审计** | LICENSE、文件 SHA、网络/执行/遥测静态扫描、可用测试、Track Changes 组件/脚本是否可离线跑 |
| 4 | GitHub `CSlawyer1985/contract-review-pro`（v4.0.0，pin commit） | README 宣 MIT；API 无 LICENSE | **优先审计 + 可运行部分对照** | 仓库是否真有 LICENSE 文件；OOXML 引擎/测试；不得把 README 当许可证 |
| 4 | GitHub/PyPI `liujunchao-nju/contract-review-checklist`（pin commit） | MIT | **优先实测** | 99 项测试复跑；同一合成合同 `crc audit`；与现有引擎输出对照 |
| 4 | 现有 `skills/contract-review-3.4.1` | 仓内既有 | **基准基线** | 同一合成合同：`w:ins/w:del/comments`、风险/跳过项、原件 SHA、输出合法性 |
| 4 | `contract-copilot`、`contract-modify-plus`（CC BY-NC）；`workbuddy-contract-review`（付费服务端）；`audit-new`（纯提示词） | 见左 | 不接入，仅记录排除理由 | — |
| 5/7 | SkillHub/Lu `element-complaint-filler` v1.4.4、`litigation-docs-generator` v2.8.0、`execution-docs-generator` v3.6.2、`case-timeline` 等 | MIT（需核 LICENSE/版权头） | **审计 + 同源比对** | 与仓内 vendor 67 官方模板/35 衍生模板的 SHA 重合；委托材料模板清单、占位符、外部律所标识；P0-5 覆盖映射 |
| 5 | `law-firm-document-filler`、`client-material-incubator`；`lawyer-letter`（MIT） | 前二未标；后一 MIT | 仅文档级参考 | 无许可者不入代码/模板；记录方法可借鉴点 |
| 6 | GitHub `MiaoQichuan/new-litigation-visualization` v3.1.0；SkillHub 单模块 | AGPL-3.0-only；≤v2.5.0 MIT | **仅离线评估** | 许可证文本、MIT 最后版本、离线测试/运行方式；明确不复制 AGPL 代码 |
| 6 | SkillHub `case-file-review` v2.26.1 | MIT | **审计 + 可运行部分评估** | 文件清单/SHA、脚本/测试、离线入口、引用/页码校验能力；是否补我们缺口 |
| 6 | GitHub `gaochuan189/criminal-case-review-skill` | MIT | **审计 + 测试/脚本检查** | 许可、依赖、离线测试可行性；与既有刑事阅卷关系 |
| 6 | GitHub `CSlawyer1985/claude-for-legal-ZH`、`ai-legal-case-workflow`、`KAI` | Apache-2.0 / CC BY-NC 4.0 / 需书面许可 | 元数据/文档级参考 | 仅记录可借鉴流程/许可红线，不复制 |
| 7 | `legal-writing-deai` | Apache-2.0 | **审计 + 测试/规则提取** | 确定性核验门规则、Word 修订脚本；形成模块 7 成稿质量门建议，不提前接业务 |
| 7 | `baozheng`、`civil-case-jiubufa`、`cue-litigation-drafting` | MIT / MIT+内容许可 / MIT+SaaS | 仅记录；cue 排除（外呼） | 版权/内容限制、维护/安全风险；不接入 |

## 四、工作流与任务

### WS0 基线与评估脚手架

- 记录 `git status`、HEAD、基线测试/构建结果；在临时目录建立 `manifests/` 与 `downloads/`。
- 新增可复跑评估脚本（放 `scripts/external-eval/`，仅用仓库现有运行时/Python 标准库；不新增依赖），负责：固定候选清单、下载/解压到临时根、SHA-256 清单、许可文件探测、文件类型/脚本统计、静态危险模式扫描、输出 JSON 证据。
- 验收：同一命令可在干净临时目录重建清单/哈希/审计报告；脚本不联网泄漏、不写仓库内临时文件；脚本自身有合成自检或与证据一致。

### WS1 模块 4 合成合同基准

1. 获取并固定 `contract-master` v1.6.14、`contract-review-pro`（pin commit）、`contract-review-checklist`（pin commit/PyPI），记录来源 URL、版本/commit、压缩包/仓库内关键文件 SHA-256。
2. 许可检查：逐项保存 LICENSE/版权头证据；`contract-review-pro` 若仓库无 LICENSE 文件则结论为“未核实，不接入，待作者补证”。
3. 静态安全扫描：外部 URL/网络调用、`subprocess/eval/exec`、遥测、收集凭据、写入用户目录/启动项等模式；标记需人工复核项，不执行可疑代码。
4. 离线运行：执行各候选自带且不依赖真实模型/网络的测试；`contract-review-checklist` 用临时 venv 安装其依赖并跑 pytest 与 `crc audit`。`contract-master` / `contract-review-pro` 若主审阅依赖 Agent/LLM 或需密钥，则仅跑其确定性脚本/测试并如实记 `not_run`，不伪造端到端结果。
5. 用同一 `复杂格式合成合同.docx` 运行我们的 `contract-review-3.4.1`（`full-fix` 等既有参数），统计 `w:ins/w:del/comments`、表格/页眉页脚、原件/清洁版 SHA、风险数、跳过项、输出可解包性，并对照外部结果/能力。
6. 产出 `docs/handover/v0.147-evidence/module4-external-benchmark.json` 与评估报告章节；给出是否继续深挖/是否可复用结论。

### WS2 模块 5/7 同源与模板审计

1. 获取 `element-complaint-filler` v1.4.4、`litigation-docs-generator` v2.8.0、`execution-docs-generator` v3.6.2 等 MIT 候选（SkillHub API 固定版本），记录清单、哈希、许可证据。
2. 模板同源比对：将外部 ZIP 内 `.docx` 与仓内 `apps/server/vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/*.docx`、`retainer-templates/**/*.docx` 逐文件 SHA-256 对比；统计完全相同/不同/仅外部有/仅仓内有；核验 `element-complaint-filler` 是否就是仓内 67 模板上游、35 份 retainer 模板是否不在公开包中。
3. 模板候选清单：列出 `litigation-docs-generator` / `execution-docs-generator` 中可用于委托手续（委托代理合同、授权委托书、所函、风险告知书、律师接待笔录、工作反馈卡、法定代表人身份证明等）的模板路径/文件名/大小/SHA，检测是否含外部律所文本/固定署名/固定账户等（只记命中类型，不把敏感/真实信息复制进报告）；映射到 P0-5 缺口，仅作为“候选素材/参考”，不改注册表。
4. 检查陆凌燕系列脚本依赖（python-docx、MCP 调用、外部 API）与许可边界；明确哪些可被模块 5/7 参考，哪些需律师确认内容。
5. 产出 `module5-7-template-homology.json` 与评估报告章节。

### WS3 模块 6 与质量门候选离线评估

1. `new-litigation-visualization`：浅克隆/固定 commit；读取 LICENSE 与历史标签确认 MIT 截止版本；在临时 venv/标准库下尝试运行其仓库自带的离线检查/测试（不联网、不写仓库）；记录结果与依赖；结论中明确 AGPL 不复制。
2. `case-file-review`：解包 v2.26.1；列出脚本/测试/许可；运行可离线确定性测试/doctor（不调用真实 OCR/外部 MCP）；评估 `check_citations.py` 等可借鉴/可复用能力与集成成本。
3. `criminal-case-review-skill`：浅克隆；静态清单/许可/依赖/测试检查；如有可离线单元测试则运行。
4. `legal-writing-deai`：浅克隆；阅读 LICENSE、`verify_deai.py`/测试；运行其确定性测试（若可行）；提取可落地到模块 7 成稿后质量门的规则清单（数字/案号/金额/法条/引文不丢失/不改写等）与限制。
5. 与现有模块 6 能力对照：我们已有 Q/P/F/R+覆盖账+封存+复核+审计+引用契约；外部候选主要强在可视化/证据清单/阅卷/去 AI 味；产出 `module6-external-eval.json` / `module7-quality-gate-eval.json`。

### WS4 低风险落地（依据 WS1–WS3 证据）

只选择同时满足“许可清晰 + 不新增生产运行时依赖 + 不需要新业务口径 + 验证可复现”的事项，优先顺序：

1. **评估/审计资产入库**：`scripts/external-eval/` 脚手架 + 证据 JSON + 报告；这是本轮确定性交付。
2. **模块 4**：若基准发现现有 D-D3/OOXML 门禁的明确可验证缺陷或可吸收的确定性校验，则做最小 TS 修复/单元测试；否则不为了改代码而改，保持基线结果。
3. **模块 6**：仅当外部评估显示我们缺失的确定性只读校验/输出一致性检查时，在现有 `factChronology*` 路径做最小增量（不改封存字节、不改 OCR/模型、不新增迁移）；否则不强行改业务。
4. **模块 7**：只交付基于 `legal-writing-deai` 的成稿质量门设计建议，不接入业务/D-D6，不复制其代码。
5. 任何第三方模板均不进入生产模板注册表；如需把 MIT 模板转为候选素材，只输出候选清单并等律师/用户确认。

### WS5 测试、文档与交付

- 若触及 TS/业务代码：`pnpm build`、`pnpm test:all` 全部实跑；评估脚本自带检查；记录真实计数。
- 新增 `docs/architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md`（汇总方法、每候选结果、同源结论、许可决策、建议）；
- 新增 `docs/handover/HANDOVER_v0.147.md`，同步 `docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`（如需要）与 `docs/architecture/SKILL_MECHANISM_REUSE_v0.145.md` 状态（如引用）；
- 提交序列：① 本计划 MD；② 评估脚本/证据/报告；③ 如有的最小代码改动；④ 发布文档与 tag `v0.147`；按授权尝试 `git push origin main --tags`，无凭据则如实记录；若有运行时改动则重启 3090 并核对 `/api/health` 与首页资源。

## 五、验收标准

- [ ] 计划 MD 已先提交；后续每个独立改动有本地提交；最终 tag `v0.147`（若本轮完成）。
- [ ] 每个纳入实测的候选有：来源 URL、版本/commit、SHA-256、许可证据、文件/脚本统计、测试运行结果或明确 `not_run` 原因。
- [ ] 模块 4 同一合成合同存在可复现对照指标；外部结果与我们的基线不混淆；原件 SHA 前后一致。
- [ ] 模块 5/7 给出外部 `.docx` 与仓内 vendor 模板的匹配计数与清单，不把未命中说成同源；不把外部律所模板默认当可交付模板。
- [ ] 模块 6 给出 AGPL/MIT 边界、离线测试结果与“不复制”结论；模块 7 给出质量门建议。
- [ ] 不引入任何禁止许可的第三方代码/模板进入生产路径；不改动真实案卷/默认库/密钥。
- [ ] 所有测试/构建实际执行结果如实记录；未做的真实验收不宣称完成；推送/重启状态如实报告。

## 六、明确不做

- 不做真实合同/真实 37 页/真实 WPS 或 Word 桌面/真实默认库验收；
- 不向任何外部作者申请或假设授权、不购买付费服务、不调用外部付费 API；
- 不将 AGPL/CC-BY-NC(-ND)/无许可/须书面许可的候选代码或模板引入生产；
- 不制作/接入 D-D6 律师函模板或 P0-5 新模板，不修改模板注册表；
- 不新增生产 npm/Python 依赖、不改 `pnpm-lock.yaml`、不加 SQL 迁移；
- 不清理 `dist-portable/0.133`、不重建绿色包、不补打历史 tag。
