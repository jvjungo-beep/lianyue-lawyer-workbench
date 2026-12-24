# 新对话接手：模块 5 程序性材料生成（retainer 3.4.2 内容 + 模块内向导，2026-12-23 15:xx）

> 给新对话的最新接手文档。先读本文件 + [模块 4 最新交接](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md)（以及 [VERSION_NOTES_M4_2026-12-22.md](VERSION_NOTES_M4_2026-12-22.md)）；模块 5 细节证据见 [字段映射与 UI 记录](../acceptance/2026-12-23/M5_RETAINER_342_FIELDS_AND_UI_2026-12-23.md) 与 [服务端小闭环记录](../acceptance/2026-12-23/M5_RETAINER_342_SERVER_LOOP_2026-12-23.md)。
> **2026-12-24 补记**：按用户文本重写 3.4.2 民事委托代理合同收费条款（固定→1；半风险→2+4；全风险→3+4，按 `feeType` 注入对应段）；新增可选请求字段 `secondInstanceFee`（固定收费二审阶段律师费；`CaseIntakeFeeFields` 新增「二审阶段律师费（元，可留空）」）；同步 `fee-clauses.json`、`generate_342.py`、`retainer342Service.ts`、`packages/shared/src/types.ts`、`CaseIntakeWizard.tsx`、`CaseIntakeFeeFields.tsx`。`retainer342.test.ts` 7/7、Web 128/128、隔离 Chrome UI E2E 4/4。新样例目录 `模块5_3.4.2_最新样例_2026-12-24/`（39 份 DOCX；6 份民事合同收费条款更新）。见 [收费条款重写记录](../acceptance/2026-12-24/M5_RETAINER_FEE_CLAUSE_REWRITE_2026-12-24.md)。旧 27 份 legacy 未改。
>
> **2026-12-24 补记（授权委托书）**：3.4.2 个人/公司民事授权委托书权限文本改为用户给定默认句（上列受托人代理权限为特别授权：即代为收集…退费款项事宜。）+ 权限期限句（…人民法院第一次终结本次执行程序之日止。）；`stage` 含「仲裁」时自动追加仲裁阶段权限（`ARBITRATION_AUTH_CLAUSE`，文案据旧模板措辞整理）；重算 manifest 两个 sha256；`retainer342.test.ts` 8/8、服务端 656/656、Web 128/128、隔离 Chrome UI E2E 4/4。2026-12-24 样例目录已补 6 份新授权书 + `仲裁阶段授权样例/` 2 份（共 41 份 DOCX）。见 [授权委托书重写记录](../acceptance/2026-12-24/M5_RETAINER_AUTH_PERMISSION_REWRITE_2026-12-24.md)。未改刑事授权与旧 27 份 legacy。
>
> **状态：WIP / 未验收、未推送、未打 tag、未重启 3090。** 分支 `integration/b-side-on-v0.147`；本文件写前最新代码提交 `597b387`（本交接随后单独提交），工作树干净。

## 0. 一句话状态

模块 5 已按用户 2026-12-23 口径从旧 27 份模板为主切到 **retainer-offline 3.4.2 为主**：13 份委托类（按主体 3 组，含名册律师占位符）+ 25 份程序性模板；《诉讼风险告知书》与常年法律顾问合同保留为补充。服务端 `contentVersion:'342'` 已跑通「输入 → 生成 → 回读 → 文档登记 → `template_generation_records` 留痕」；现有 `CaseIntakeWizard` 第 2 步已切到 3.4.2（收费含全风险、可选程序性文书、留痕展示）。**入口/主工作台布局未动，归 A 侧。**

## 1. 用户最新口径（务必遵守）

- **B 侧只负责模块内部小闭环 + 模块自身交互界面；不掺合主工作台入口与跨模块衔接**；入口位置/命名/是否展示由 A 侧统一决定。不要改 `App.tsx` 入口、`TopBar.tsx`、`CaseContextBar.tsx`、`CaseInfoPanel.tsx` 的位置/标题（目前按钮仍叫「生成委托手续」是 A 侧待定）。
- 内容优先：先把模块内容与小闭环定好，再做界面；不能只做 UI 壳。
- 模块 5 内容以用户移过来的 `retainer-offline (3).zip` **按 3.4.2 版本口径**为主（zip 内 `_meta.json` 自报 3.4.1，用户 2026-12-23 定版本口径记 3.4.2；不要把自报 3.4.1 当版本争议再问）。
- 律师名册：原则上改为占位符接工作台名册（已做）。
- 多当事人：已确认按建议支持逐人委托方明细（parties）及刑事委托人补位字段（见下）；对方仍是文本名单；多组织限制见 §7。
- 案号：加占位符（已做）。
- 保留《诉讼风险告知书》和常年法律顾问合同为补充（已做）。
- 财产保全申请书 A1：用户指出原模板过长，通常只需简单版；又指出不可遗漏申请人/被申请人信息。已按用户给文本重写（§4.3）；其余 24 份程序性模板**尚未**按此口径简化的决定未下，后询用户。
- 删除/覆盖类操作用户二次确认；不自动删 `/private/tmp/lianyue-m4-*`、`/private/tmp/m5-*`。所有限制（不 push/不打 tag/不重启 3090）继续按分支约定。

## 2. 本会话提交链（从旧到新）

| 提交 | 内容 |
|---|---|
| `fbb3d64` | 3.4.2 内容清单与小闭环（隔离 JS selftest 21/21 + 样例） |
| `41d78b2` | 模块 5 模板地址统一：3.4.2 6 份模板 7 处 + 旧 27 份 10 份 12 处；含页脚 PAGE/NUMPAGES 同行、公司合同页脚英文 Add 行；registry 哈希、测试期望同步 |
| `7f6fc90` | 空白民事委托合同第六条收费锚点中性化：「以下收费模式」；具体条款生成时注入 |
| `ed8547c` | 3.4.2 服务端内容小闭环：`templates-342`/`generate_342.py`/`retainer342Service.ts`/路由 `contentVersion:'342'`/新测试 3/3 |
| `3aecb0b` | 名册占位符/逐人当事人/案号/风险告知书/常年顾问补充映射；`GET /api/retainer-templates/342`；`CaseIntakeWizard` 第 2 步固定走 342 + 纯风险 + 程序性勾选；新测试 6/6；UI E2E 4/4 |
| `6e6abdf` | A1 简化（12 段，删除法条全文/线索清单/附件等） |
| `597b387` | A1 补回申请人/被申请人身份信息两行 + 样例/测试同步（当前最新代码提交） |

（更早模块 4 提交 `e0986d3`/`381d12c` 见模块 4 交接；本会话未改模块 4。）

## 3. 3.4.2 模板与内容（仓库内权威位置）

### 3.1 路径与数量

- 仓库模板目录：`apps/server/vendor/litigation-retainer-generator/assets/templates-342/`
  - `个人委托/`：5 份 = 4 份委托材料 + `06诉讼风险告知书.docx`
  - `公司委托/`：6 份 = 5 份委托材料 + `06诉讼风险告知书.docx`
  - `刑事/`：4 份 = 刑事辩护委托合同/授权书/材料清单/会见信
  - `常年法律顾问/`：1 份（`01常年法律顾问服务合同.docx`，复制旧 27 份中的补充模板）
  - `procedural-templates/`：25 份（A 9 / B 7 / C 7 / D 2；**除 A1 外其余 24 份未简化**，具体待用户后续口径）
  - `manifest.json`（16 核心 + 25 程序性，含 SHA-256）、`fee-clauses.json`、`config.json`
- **原始 zip 和 `模块5_3.4.2_查看/` 是早期审阅副本**（`查看/` 有地址/收费锚点更新但**没有**后续名册/当事人/案号占位符改造），不要作为最新；最新看仓库 `templates-342` 与 **`模块5_3.4.2_最新样例_2026-12-24/`**（2026-12-24 收费条款更新后最新；`2026-12-23` 是上一版样例）。
- 旧 27 份仍在 `apps/server/vendor/litigation-retainer-generator/assets/templates/` + `apps/server/assets/templates/registry.json`，只做了地址与哈希更新，路径仍 legacy。

### 3.2 占位符/内容口径

- 名册律师（12 份模板）：`{{LAWYER_1_NAME}}`、`{{LAWYER_1_TITLE}}`、`{{LAWYER_1_PHONE}}`、`{{LAWYER_2_*}}`、`{{LAWYER_TEAM}}`，条件块 `{{LAWYER_2_AUTH_ROW1/ROW2}}`、`{{LAWYER_2_CONTACT_LETTER/SEMI/LINE}}`。
  - 单人律师时第二受委托人两行、第二经办/联系人分句自动为空；双律师按勾选顺序。
  - `周律师微信` → `承办律师微信`；姓名+职务显示避免重复“律师”后缀；名册手机号为空 → 留 `______` 并输出 `pendingItems`。
- 案号：`{{CASE_NO}}` 已加在个人/公司合同、授权书、所函、刑事合同、刑事授权书（合同/授权/所函）；缺失值 `______`，来源 `request.caseNo` 或案件资料 `caseNumber`（`resolveCaseNo`）。
- 逐人当事人：`{{PARTY_DETAILS}}` 在个人/公司民事授权书首部；格式 `委托人（n）：姓名（自然人；身份证号：…）` 或 `组织；统一社会信用代码：…；法定代表人：…；法定代表人职务：…`（有 relationship 则追加）。
- 公司法定代表人身份证明：`单位全称（盖章）：{{ORG_PARTY_NAME}}    统一社会信用代码：{{CREDIT_CODE}}`；`{{ORG_PARTY_NAME}}` 取首位组织当事人名，无组织时取委托人。
- 刑事授权书补回 `{{CLIENT_ID_NO}}`、`{{CLIENT_PHONE}}`、`{{CLIENT_RELATIONSHIP_CLAUSE}}`（与旧字段一致；‘本人’时关系分句为空，缺省留 `______`）。
- 收费：民事合同第六条由 `fee-clauses.json` 在生成时整段注入固定 / 半风险 / 全风险（**2026-12-24 按用户文本重写**：固定→`六、...固定收费模式。` + `1.甲方应在本合同签订后三日内支付一审阶段律师费{{UPFRONT_FEE_SHORT}}元…二审阶段律师费{{SECOND_INSTANCE_FEE_SHORT}}元…`；半风险→`2.` + `4.` 非现金受偿与告知确认；全风险→`3.` + `4.`；固定不注入第 4 条）；固定收费新增可选请求字段 `secondInstanceFee`（二审阶段律师费，缺省留 `______` 并列入 pendingItems，风险收费传此字段会被拒绝）；刑事、常年顾问只固定收费；空白模板第六条为中性「以下收费模式」。
- 地址（所有模块 5 模板）：`广东省深圳市福田区诺德中心主楼 3 层 3a 连越律所`（注意实际文本中有空格、`3a` 小写，用户原串；末尾句号未写入正文）。公司合同页脚英文：`Add：3A, 3/F, Main Building, Nord Center, Futian District, Shenzhen, Guangdong Province`。若用户要给官方英文写法再改。

### 3.3 A1 财产保全申请书（用户两次反馈后最终版）

路径：`assets/templates-342/procedural-templates/A-程序启动与推进/A1 财产保全申请书.docx`
- 共 14 段：标题 → 申请人行 → 被申请人行 → `请求事项：` 两条 → `事实与理由：` 单段 → `此致` → `{{COURT}}` → 空段 → `申请人：{{PLAINTIFF}}` → `{{YEAR}}年   月   日`。
- 申请人/被申请人行：`申请人：{{PLAINTIFF}}，身份证号/统一社会信用代码：________，住址：________，联系电话：________。`（被申请人同结构用 `{{DEFENDANT}}`）。
- 请求 1 为 `1.请求依法查封、冻结、扣押各被申请人名下价值人民币________元的财产；`，请求 2 为 `2.保全费由各被申请人承担。`；事实与理由为用户给的简洁单段。
- **不要写死**用户例子中的 `188528.84`；金额留 `________`。用户粘贴里重复的「此致」只保留一处。
- 其余 24 份程序性模板仍为原详版（A2–D2）；用户可能继续逐份提简化要求，尚未统一改。

## 4. 服务端实现

### 4.1 API

- `POST /api/cases/:caseId/retainer/generate`：body 带 `contentVersion:'342'` → `retainer342Service.generateRetainer342Documents`；缺省不带 → 旧 legacy `generateRetainerDocuments`（27 份，不要当作已废弃）。
- `GET /api/retainer-templates/342`：返回 3.4.2 目录（groups 的 fileName/kind/role + procedural id/fileName/category/role）；前端用它显示 25 份勾选。
- `GET /api/cases/:caseId/template-generations`：读留痕（现有）。
- `apps/server/src/retainer342Service.ts`：字段校验、目标目录 realpath 校验、调用 Python、`registerGeneratedDocs`（登记案件文档）、`writeTemplateGenerationRecord`。
- `apps/server/vendor/litigation-retainer-generator/generate_342.py`：3.4.2 内容生成器（跨 run 占位符替换、fee 注入、程序性附加、无残留校验）。
- `apps/server/src/retainerService.ts`：导出 `sanitizedPythonEnv`/`registerGeneratedDocs`/`normalizeRetainerParties`/`resolveCaseNo`；旧路径对 `pure-risk` 明确拒绝。
- `packages/shared/src/types.ts`：`RetainerGenerateRequest` 增加 `contentVersion?: 'legacy'|'342'`、`proceduralTemplateIds?: string[]`，`feeType` 增加 `'pure-risk'`。

### 4.2 请求字段与行为

- `lawyerIds`：必填 1–2 名、去重、按顺序 `resolveLawyersByIds`；`inputsSnapshot` 记录 `lawyerIds` + `lawyers` 快照。
- `caseType`: `civil|criminal|legal_counsel`（342 服务接受；`legal_counsel` 仅固定收费 + 需 `counselStartDate/EndDate/Term`）。
- 收费：`feeType` 现在可 `fixed|semi-risk|pure-risk`（服务内部归一化 `semi_risk/pure_risk`）；`feeAmount` / `upfrontFee` / `riskRate` / `feeDesc` 组合校验；只生成所函（`documentKinds:['law_firm_letter']`）且无费用字段时允许无费用（`letter_only`）。
- `documentKinds`：本组 kind 子集（个人：civil_contract/civil_authorization/law_firm_letter/client_checklist/litigation_risk_notice；公司对应 `_org`/legal_rep_certificate/law_firm_letter/client_checklist_org/litigation_risk_notice；刑事 4 种；常年顾问 `legal_counsel_contract`）。省略=本组全部。
- `proceduralTemplateIds`: 仅 civil 可用；A1…D2（25 份）。
- `parties`: 仅 civil；提供时须与 `plaintiff` 顿号合并一致；含组织当事人 → 自动按公司委托分支；`legalRep/legalRepPosition` 可回退首位组织当事人。
- `caseNo`、`legalRep`、`legalRepPosition`、`detention`、`clientIdNo/Phone/Relationship`、`counselStart/End/Term`、`targetDir`。
- 目标目录默认 `01_基础信息与代理手续/01_委托合同与授权委托书`；支持指定绝对目录；含符号链接/案外逃逸防护（同旧服务逻辑）。
- 留痕：`registryVersion='retainer-offline-342-v1'`；`templateSnapshot` key `342/...` 或 `342/procedural/<id>`，`version:'3.4.2'`；`inputsSnapshot.schemaVersion=4`，含 `contentVersion:'342'`, `templateSetVersion:'3.4.2'`, `lawyerIds/lawyers/parties/caseNo/client*/counsel*/feeType/feeDesc/documentKinds/proceduralTemplateIds/letterOnly/targetDir`。`outputFiles` 带 sha256；留痕失败带 `traceWarning`，不伪报 recordId。

### 4.3 旧 27 份与地址

- 旧 27 份模板地址已改：10 份模板 12 处，含 `常年法律顾问/01常年法律顾问服务合同.docx` 正文+页脚；`apps/server/assets/templates/registry.json` 10 条 sha/byteSize 重算；`tests/test_generate.py` 与 `scripts/replace_legacy_attorney_data.py` 期望/目标同步。`pnpm test:vendor` exit0。
- 模块 7 的 `element-complaint-pipeline` 未动（已交别人）；`_deprecated-templates/` 归档未改。

## 5. 模块内交互界面（CaseIntakeWizard 第 2 步已切 342）

- 修改 `apps/web/src/components/CaseIntakeWizard.tsx`：
  - 生成 payload 固定 `contentVersion:'342'`；**不再调旧 `/api/cases/:caseId/retainer/validate` 预检**（342 服务端校验+字段错误显示）。
  - 顶部新增 `3.4.2 · 委托手续与程序性文书` 摘要（案件类型/模板组/收费方式）。
  - 新增折叠区「附加程序性文书（可选，25 份）」：按 A/B/C/D 分类、已选计数；提示只自动填 6 个占位符、其余下划线手填。
  - 收费类型支持 固定 / 半风险 / 全风险（`allowPureRisk={!filingAvailable}`：**金助理立案可用时隐藏全风险**；纯本地案件详情生成可以使用全风险）。
  - 生成指纹加 `proceduralTemplateIds`/`contentVersion`；生成成功通知改「已生成 N 份文书」。
- `apps/web/src/components/CaseIntakeFeeFields.tsx`：`CaseIntakeFeeType` 加 `'pure-risk'`；全风险只显示「执行回款比例（%）」；半风险/固定保持原字段；不再用 `resolveFilingFee` 处理全风险预览。
- `apps/web/src/api/retainer.ts`：新增 `getRetainer342TemplateCatalog()` 与 `Retainer342TemplateCatalog` 类型。
- 入口/标题/主工作台布局**未改**：`CaseInfoPanel` 按钮仍「生成委托手续」，`CaseIntakeWizard` 标题仍「生成委托手续」；A 侧可后续定稿改名/位置。
- 注意：`CaseIntakeWizard` 同时承担新建案件向导、金助理立案步骤；本轮只保证第 2 步 342 生成与案件详情流程，**Kinglex 启用 + 全风险 + 纯风险** 未端到端验证（纯风险在 `filingAvailable` 时隐藏；step3 立案费用模型仍是旧 fixed/risk）。

## 6. 验证与证据（最新）

- `pnpm build` exit 0（最后一次全量 build 在 `3aecb0b` 后；之后仅模板/测试/文档改动，`pnpm test:all` 全绿）。
- `apps/server/src/tests/retainer342.test.ts` **6/6 pass**：单人/双人律师、缺手机 pending、多委托方/案号、公司 3 收费/刑事+常年顾问、无费用所函、输入拒绝。
- `pnpm test:all` exit 0：服务端 **654/654**、Web 127/127、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS。
- 隔离真实 Chrome UI 走查（最新代码+模板）：`/private/tmp/m5-342-ui-e2e-2026-12-23.mjs`，port 3251，**4/4 PASS、console/pageerror=0**；在案件详情→「生成委托手续」→第 2 步查看 3.4.2 摘要/全风险选项（全风险只检查 option）→ 选名册甲/个人/固定 25000/A1 → 生成 6 份文书 → 留痕 1 条。最近一次重跑（含 A1 补回当事人信息）`UI_E2E_DONE failed=0`、consoleErrors 0。
- UI 走查产物：`/private/tmp/m5-342-ui-e2e-2026-12-23/out/`（01–04 png、`wizard-report.json`、`wizard-result.txt`）；实际生成文档：`/private/tmp/m5-342-ui-e2e-2026-12-23/ledger/2026_UI342合成案/01_基础信息与代理手续/01_委托合同与授权委托书/`。
- 全分支合成样例（39 份 DOCX，2026-12-23 最新样例；A1 已更新为补回身份信息版）：
  `/Users/zhou/Downloads/ds workstation/lianyue workstation/模块5_3.4.2_最新样例_2026-12-24/`（2026-12-24 收费条款更新后最新；`2026-12-23` 为上一版）
  子目录：个人委托-固定-双律师 / 个人委托-半风险-单律师 / 个人委托-全风险-单律师 / 公司委托-固定 / 公司委托-半风险 / 公司委托-全风险 / 刑事-固定 / 常年法律顾问-固定。
- 证据文档：`docs/acceptance/2026-12-23/{M5_RETAINER_OFFLINE_342_CONTENT_LOOP_2026-12-23.md,M5_RETAINER_342_SERVER_LOOP_2026-12-23.md,M5_RETAINER_342_FIELDS_AND_UI_2026-12-23.md}`。
- 历史副本（勿当最新）：`模块5_3.4.2_查看/` 是早期审阅副本（尚未名册占位符化）；`模块5_3.4.2_文书索引_2026-12-23.html` 是该早期副本索引。

## 7. 已知限制 / 未做

- **未做 WPS/Word 目视验收、律师评阅、A5 真实业务验收**；样例全是合成数据（测试张三/李四、名册甲/乙），不包含真实客户合同。真实 37 页 PDF (`2-2 证据材料(OCR)_副本.pdf`) 属于模块 6，尚未用于模块 5。
- 多组织当事人：目前 `ORG_PARTY_NAME/CREDIT_CODE/LEGAL_REP` 只取**首位组织**，只生成一份法定代表人身份证明；若“每个组织各一份”需要扩展（未做）。对手方仍是单个文本名单，未逐人结构化。
- 律师名册：`CaseIntakeWizard` 旧流程默认恢复默认律师；342 服务端强制 1–2 人；`LAWYER_2_*` 已处理单人行；姓名自身以“律师”结尾的显示规则已防止重复“律师”，但真实名册名若含其他称谓需核对。
- 旧 27 份 legacy 路径仍保留，未决定删除/保留策略；旧 27 份与 3.4.2 的并存清理未做。
- 其余 24 份程序性模板未按 A1 的简洁口径精简；用户可能继续逐份反馈。
- 纯风险收费通过 UI 选择、服务端测试已验证，但 UI E2E 只实际生成固定收费样稿；`CaseIntakeWizard` Kinglex 启用时纯风险被隐藏，未走 342 全链路（相关收费映射仍是旧规则）。
- 未改主工作台入口/布局/A 侧模块衔接；A 侧入口建议（仅建议，不是已实施）在工作区 `后续需办事项_2026-12-19/18_给A侧_模块5入口与位置建议_2026-12-23.md`。
- 未 push、未打 tag、未合并 main、未重启 3090（3090 仍是旧进程）。

## 8. 下一步建议（新对话接手）

1. 先读本文件与模块 4 交接；核对 `git status -sb`、`git log -5`。
2. 等用户对最新样例/WPS/Word 版式与 A1 的反馈；如用户要求，再逐份简化其余 24 份程序性模板并更新 manifest/测试/样例（一处模板改后必须重算 manifest sha256）。
3. 若用户提出多组织/多对方逐人需求，再扩展模板占位符 + Python/服务端字段（当前按已知限制保留）。
4. 入口与正式发布由 A 侧/用户决定；没有明确授权不 push/tag/重启 3090、不删旧模板/临时目录。
5. 模块 4（A2/A4/A5 等）、模块 6 新版本合并、模块 7 已交他人，另按各自交接/用户指令处理。

## 9. 本机常用运行/环境提示

- 仓路径：`/Users/zhou/Downloads/ds workstation/lianyue workstation/lianyue-lawyer-workbench-git`。
- Node/pnpm：`export PATH=/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH`（或系统已有 runtime；本会话用 `/private/tmp/lianyue-m4-tools/node` v24.22.3 + bundled Python 3.12.14）。
- 账户密钥：不要写进文档/日志；qwen key 在 `~/.LitigationHarnessData/.litigation-harness-settings.json`（0600），dsflash key 在 `~/.dsh/.credentials.yaml` 的 `DSH_OPENCODE_GO_ACCOUNT_…` ref；不要打印。
- 本轮 E2E 脚本 `/private/tmp/m5-342-ui-e2e-2026-12-23.mjs` 会 `rmSync` 自己的 `/private/tmp/m5-342-ui-e2e-2026-12-23` 后重建（不要随意跑以免清掉当前证据；要复跑先另存）。
- 临时/审阅目录（`/private/tmp/lianyue-m4-*`、`/private/tmp/m5-*`、`模块5_*`）不要自动删除；删除需用户二次确认。
