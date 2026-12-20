# HANDOVER v0.147（2026-12-19）— B 侧外部技能隔离评估：计划、许可/同源审计与合成合同基准

> **性质**：外部技能评估与评估工具落地；**无生产业务代码/数据库/路由/UI/模板注册表变更**，无真实合同/WPS/Word/真实 37 页/生产库验收。所有第三方下载均在仓库外 `/private/tmp/lianyue-external-eval-20261219`，仓库只保存脱敏证据与评估脚本。
> **基线**：`main @ d354c15`（v0.146）。本轮提交：计划 `d2fe280`、评估脚本/证据/报告 `97d786a`，最终文档提交与 annotated tag `v0.147` 随后记录。

## 一、背景与决策

2026-12-19 对 GitHub / skillhub.cn 的调研找到模块 4/5/6/7 的一批候选。用户同意按建议下一步执行，并要求**先拟计划 MD 再实施**。本轮依次完成：

1. 提交计划 [`B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md`](../../architecture/B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md)（先于实施）；
2. 落地隔离评估脚本 [`scripts/external-eval/`](../../../scripts/external-eval/) 与 5 份证据 JSON；
3. 完成对比与审计报告 [`EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md`](../../architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md)；
4. 依据证据**不改生产业务逻辑**（未发现现有引擎需修复/替换的确定性缺陷，也未出现许可清晰且可直接落地的整体替代），不改模板注册表、不引入第三方代码/模板。

## 二、执行结果摘要

### 2.1 模块 4（同一合成复杂合同 `d8e65631…f93d55`）

| 候选 | 隔离运行结果 | 处置 |
| :--- | :--- | :--- |
| 现有 `contract-review-3.4.1` | 8 风险（高3/中3/低2）；`applied=1, appended=4, skipped=3`；修订版 41,412B `5 w:ins / 1 w:del / 5 comments`、`trackRevisions=true`、表格1/页眉页脚保留；清洁版 40,039B `5 ins/1 del、0批注`；`readback_verified=true`；原件 SHA 不变 | **保持主引擎基线** |
| `contract-review-checklist`（GitHub `505955d9`，MIT，LICENSE 文件存在） | 自带 **99/99 pytest** 通过；显式 `--type sales --party 甲方` 审计 10 条款/覆盖 60%/缺 4 必备/2 red flags/1 blocking，生成 40,305B `redline.docx`（`6 w:ins / 2 w:del`、0 comments、表格/页眉页脚保留、未检出 `w:trackRevisions`）；自动分类误判为 NDA | MIT，可作离线补充清单/规则参考；本轮不接入生产 |
| `contract-review-pro`（GitHub `74c0a615`，README 宣 MIT，**无 LICENSE 文件**） | 完整 `ContractReviewSession` 可出 2 DOCX+HTML，但本机缺 HanLP：`clauses=0`、`riskTotal=0`、评分1.0，同时效力审查报格式条款 blocking；审核修订版 **0 ins/0 del/0 comments**，不能通过 D-D3 | 不复制、不接入；待作者补 LICENSE/真实 Agent 能力再谈 |
| `contract-master` v1.6.14（SkillHub，SKILL+README 声明 MIT-0，无独立 LICENSE 文件） | 117 文件/31 Python；自带测试：分类全过、法天使来源 16 通过/0 失败、格式红线 2 通过/3 失败（仅缺外部 officecli）；静态未检出遥测/密钥 env，网络命中集中在可选 `web_search.py` | 仅评估；端到端依赖 Agent/LLM 未跑，不直接替换/接入 |

### 2.2 模块 5/7 模板同源

- `element-complaint-filler` v1.4.4（SkillHub，SKILL 声明 MIT）内嵌 69 份 DOCX；**67/67 与仓内 vendor 官方 67 模板 SHA-256 完全一致**；额外 2 份变体（`建设工程-要素式起诉状.docx`、`民间借贷-要素式起诉状.docx`）仓内未收录；与仓内 35 份 retainer 模板 **0 命中**、与 retainerGenerator 22 份 DOCX **0 命中**。
- 结论：公开 `element-complaint-filler` 是仓内 67 官方模板的上游同源副本；**不包含 `retainer-offline` 35 份衍生模板**。
- 陆凌燕 MIT 系列 `litigation-docs-generator` v2.8.0 / `execution-docs-generator` v3.6.2 共 10 份 DOCX（委托代理合同标准模板、风险告知书、律师工作反馈卡、授权委托书附件、查询人口信息申请表、执行/失信/限消申请书等）；含“德恒/无锡/律师事务所/账号”等外部标识，与仓内模板均不重合（仅登记，不入注册表、不得直接当本所模板）。
- `law-firm-document-filler` README 为“内部使用”非开放许可；`client-material-incubator` 无许可声明 → 均只记录方法，不复制。

### 2.3 模块 6/7 与许可边界

- `new-litigation-visualization`：v3.1.0/v3.0.0 LICENSE 为 **AGPL-3.0-only**，v2.5.0 LICENSE 为 **MIT**；tags 含 v3.1.0/v3.0.0/v2.5.0（共 12 个）；README 说明 V8 案件看板等 8 模块与 v3.0.0 起改 AGPL。完整 clone 在本机带宽下超时，**只通过 GitHub REST API 做固定 commit/tags + 7 文件选择性审计，未运行其测试、未复制代码**。
- `case-file-review` v2.26.1（SKILL 声明 MIT，无独立 LICENSE）：47 文件/5 脚本/无自带测试；`check_citations.py`/`generate_evidence_list.py --help` 通过；完整 OCR→证据清单流程未跑。
- `criminal-case-review-skill`（LICENSE=MIT）：11 文件；`analysis.py`/`qc_pages.py --help` 通过；无自带测试；完整流程未跑。
- `case-timeline` v1.6.0（SKILL 声明 MIT）：自带样例渲染/自检通过（11 事件、12,460B HTML）。
- `legal-writing-deai`（Apache-2.0 + NOTICE）：临时 venv 实测 **60 passed / 10 skipped**；其“改前扫雷 + 改后确定性核验 + Word 原生修订/批注”只作为 D-D6 之后模块 7 成稿质量门设计建议，本轮不复制代码、不接业务。
- 其他候选（`claude-for-legal-ZH`、`ai-legal-case-workflow`、KAI、`baozheng`、`civil-case-jiubufa`、`cue-litigation-drafting` 等）维持调研报告中的参考/排除结论，不纳入生产。

## 三、修改文件

- 新增：`docs/architecture/B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md`、`docs/architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md`、`scripts/external-eval/run_eval.py`、`scripts/external-eval/README.md`、`docs/handover/v0.147-evidence/*.json`（5 份）、本交接。
- 修改：`docs/architecture/SKILL_MECHANISM_REUSE_v0.145.md`（追加 v0.147 评估更新）、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。
- **未改**：任何 `apps/server`、`apps/web`、`packages/shared`、`skills/`、`apps/server/vendor`、迁移 SQL、模板注册表、`package.json`、`pnpm-lock.yaml`；无新增生产依赖；无临时文件/第三方下载入库。

## 四、验证（本轮实际执行）

| 项目 | 实际结果 |
| :--- | :--- |
| 四包 `pnpm build` | **exit 0**（官方 Node 24.22.3 + pnpm 11.28.5；Web 构建完成） |
| `pnpm test:all` | **exit 0**：服务端 **611/611**、Web **117/117**、MCP **4/4**、委托器 Python **140 tests OK** + Node **1/1**、模块 7 **RESULT: PASS** |
| `run_eval.py selftest` | PASS（bundled Python 3.12 与系统 Python 3.9 均通过） |
| `run_eval.py fetch/audit/templates` | 13 个候选审计、5 份证据 JSON；模块 4/5/6/7 测试/基准结果见证据 |
| `contract-review-checklist` | 99 passed in 0.31s |
| `legal-writing-deai` | 60 passed, 10 skipped in 0.79s |
| `contract-master` 自带脚本 | 分类全过；法天使来源 16 通过/0 失败；格式红线 2 通过/3 失败（缺外部 officecli，rc=2） |
| 现有合同审查基线（同一合成夹具） | 见 §2.1；匹配 v0.141 合成合同验收的 `5 ins/1 del/5 comments`、`applied=1/appended=4/skipped=3` |

**未执行/未测**：真实合同/WPS/Word 桌面、真实 37 页 PRO 4000+模型重跑、真实默认库/生产迁移、真实 Chrome 走查仍按用户要求留待；`new-litigation-visualization` 仓库测试未跑（完整 clone 超时/选择性审计）；`contract-master` 端到端未跑；`contract-review-pro` 在本机缺 HanLP 的确定性结果不代表其 Agent 全流程；本次不改运行时业务代码，**不触发 3090 重启**（仅按纪律核对现有本地服务健康/首页状态）。

## 五、仍待用户/律师拍板与下一步

- [ ] 模块 4：`contract-master` 是否进入下一轮隔离完整流程验证；`contract-review-checklist` 是否接受作为离线补充质检原型（需评估额外 Python 运行依赖）；主引擎保持 `contract-review-3.4.1`。
- [ ] 模块 6/5/7：`new-litigation-visualization` 是否向作者谈商业授权或限定用 ≤v2.5.0 MIT；是否评估引入 `case-file-review`/`case-timeline`/`criminal-case-review-skill`（MIT 声明/许可文件）纯只读组件。
- [ ] P0-5：律师是否审阅陆凌燕系列 10 份候选模板、去外所标识后作为本所候选；本轮未并表。
- [ ] 模块 7：D-D6 样板/字段清单仍待；是否采用 `legal-writing-deai` 的确定性核验规则作为未来成稿质量门设计基线（不复制代码）。
- [ ] `retainer-offline` 原 ZIP 仍在 WPS 云盘且本机桌面锁定，继续待用户解锁/提供；真实合同/WPS/37 页/生产库验收继续待补；GitHub 推送凭据缺失（推送状态见 §六/最终命令结果）。

## 六、提交与入口

- 计划提交：`d2fe280 v0.147 docs: 拟B侧外部技能评估与许可安全复用计划`
- 评估脚本/证据/报告：`97d786a v0.147 test: 落地B侧外部技能隔离评估脚本与同源审计证据`
- 本交接文档/版本记录与 annotated tag `v0.147`：本地 docs 提交随后创建；推送按授权尝试，若认证失败则保留本地提交并如实报告，不宣称远端已同步。
- 入口：[报告](../../architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md) · [计划](../../architecture/B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md) · [评估脚本](../../../scripts/external-eval/README.md) · [证据目录](../v0.147-evidence/) · [交接总索引](README.md)
