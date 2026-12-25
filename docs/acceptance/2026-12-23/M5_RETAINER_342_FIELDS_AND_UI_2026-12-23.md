# 模块 5 · 3.4.2 字段映射（名册/当事人/案号/补充）与模块内向导接入（2026-12-23）

> 依据用户 2026-12-23 确认：「按你的建议走」——律师名册占位符、单一/多委托方支持、案号占位符、《诉讼风险告知书》与常年顾问保留为 3.4.2 补充；B 侧只做模块内闭环与模块自身界面，不动主工作台入口。

## 1. 3.4.2 模板改造（`assets/templates-342`）

### 1.1 律师名册占位符（12 份模板）

- 新增/使用占位符：`{{LAWYER_1_NAME}}`、`{{LAWYER_1_TITLE}}`、`{{LAWYER_1_PHONE}}`、`{{LAWYER_2_*}}`、`{{LAWYER_TEAM}}`，以及条件块 `{{LAWYER_2_AUTH_ROW1/ROW2}}`、`{{LAWYER_2_CONTACT_LETTER/SEMI/LINE}}`。
- 12 份模板（个人 4、公司 4、刑事 4）中固定周海沺/郭宇航/居君/张文刚姓名、电话全部替换为名册占位符；唯一无律师信息的 `公司委托/3 法定代表人身份证明` 不涉及。
- 单人律师时 `LAWYER_2_*` 为空：授权书第二受委托人两行、两处经办/联系人第二段自动无残留；双律师时按勾选顺序出现。
- `周律师微信` 改为 `承办律师微信`（旧 27 份同口径）；姓名+职务显示避免重复“律师”后缀；名册手机号缺失时值留 `______` 并写入 `pendingItems`（生成结果照常提示待补）。
- 服务端 `lawyerIds` 必填 1–2 人、去重、按顺序调用 `resolveLawyersByIds`；`inputsSnapshot.schemaVersion` 升 4，记录 `lawyerIds` 与 `lawyers` 快照。

### 1.2 案号与逐人当事人

- 新增 `{{CASE_NO}}`：个人/公司合同的“一案（案号：…）”、授权书、所函、刑事合同、刑事授权书；缺失留 `______`，不编造；来源 `request.caseNo` 或案件资料 `caseNumber`（沿用 `resolveCaseNo`）。
- `{{PARTY_DETAILS}}` 替换两份民事授权书首部：逐人显示“委托人（n）：姓名（自然人/组织；身份证号 / 统一社会信用代码、法定代表人、职务、与委托人关系）”，未填项留 `______`。
- 公司法定代表人身份证明：`{{ORG_PARTY_NAME}}`（首位组织当事人名称）与 `{{CREDIT_CODE}}`；混合主体按组织分支渲染；多组织当事人时本轮仍只生成一份证明（取首位组织），为已知限制。
- 刑事授权书补回旧字段 `{{CLIENT_ID_NO}}`、`{{CLIENT_PHONE}}`、`{{CLIENT_RELATIONSHIP_CLAUSE}}`。

### 1.3 补充内容

- 复制 `06诉讼风险告知书.docx` 到 `个人委托` 与 `公司委托` 两组，`kind=litigation_risk_notice`，民事默认随组生成。
- 复制 `常年法律顾问/01常年法律顾问服务合同.docx` 到新组 `常年法律顾问`，`kind=legal_counsel_contract`；3.4.2 路径支持 `caseType:'legal_counsel'`（固定收费；需顾问起止日期与期限）。
- `manifest.json` 更新为：个人委托 5、公司委托 6、刑事 4、常年法律顾问 1（共 16 份 DOCX，含风险告知书 2 份/顾问合同 1 份）+ 程序性 25 份。

## 2. 服务端（retainer342Service + generate_342.py）

- `POST /api/cases/:caseId/retainer/generate`，`contentVersion:'342'`：
  - `lawyerIds` 1–2 人必填；`caseNo` 可选；`parties` 可选（民事：与 `plaintiff` 一致时合并为顿号名单，矛盾拒绝）；
  - 收费：固定/半风险/全风险（刑事与常年顾问仅固定）；`feeDesc` 可由结构化字段构造或直接传；
  - `proceduralTemplateIds` 仅民事；`documentKinds` 可筛选本组 kind（含 `litigation_risk_notice`；常年顾问 `legal_counsel_contract`）；
  - `caseType:'civil'` 且仅 `law_firm_letter` 且无费用字段时，允许无收费信息生成所函（与旧路径一致）；
  - `inputsSnapshot` 记录 `lawyerIds/lawyers/parties/caseNo/client*/counsel*/letterOnly` 等。
- 新增 `GET /api/retainer-templates/342`：返回 3.4.2 模板目录（groups + 25 份程序性 id/文件名/类别/角色），供向导读取。
- Python `generate_342.py`：扩展上述占位符与 `legal_counsel`/`letter_only`/pendingItems 处理；无残留校验保留。

## 3. 模块 5 交互界面（沿用现有 CaseIntakeWizard 外壳/样式）

- 修改 `apps/web/src/components/CaseIntakeWizard.tsx`：
  - 生成 payload 固定 `contentVersion:'342'`，请求直接走 342 服务；
  - 第 2 步顶部加 3.4.2 摘要（案件类型/模板组/收费方式）；
  - 新增折叠区「附加程序性文书（可选，25 份）」：A/B/C/D 分类勾选、已选计数，提示 6 个占位符自动/下划线手填；
  - `CaseIntakeFeeFields` 新增「全风险收费」选项与仅比例输入；在可进入金助理立案的向导中隐藏全风险（立案不支持），案件详情本地生成可用；
  - 取消旧 `/retainer/validate` 预检（342 服务端自行校验并返回字段错误）；生成成功提示改为“已生成 N 份文书”；
  - 生成指纹加入 `proceduralTemplateIds` 与 `contentVersion`，改选后旧结果自动失效。
- `apps/web/src/api/retainer.ts` 新增 `getRetainer342TemplateCatalog` 与目录类型。
- **入口、标题、主工作台标签/布局未改**（仍由 A 侧定）。现有案件详情按钮文字仍为「生成委托手续」，此次只切其打开的向导内生成路径。

## 4. 验证

- `pnpm build` exit 0。
- `apps/server/src/tests/retainer342.test.ts` **6/6 pass**：
  1. 单人律师→个人委托固定 + 风险告知书 + A1，共 6 份；登记/留痕；案号、名册律师、无固定旧名残留；
  2. 双律师按序；空手机号留 `______` + pendingItems；
  3. 多委托方（个人+组织）/案号：授权书逐人明细、信用代码、组织法代；法定代表人证明取组织名；
  4. 公司固定/半风险/全风险 + 刑事（委托人证件/电话/亲子关系、双律师）+ 常年顾问补充；
  5. 仅生成律师事务所函（无收费字段）成功；
  6. 律师缺失/重复、全风险缺费率、未知程序性模板、跨组种类、名单不一致均拒绝。
- `pnpm test:all` exit 0：服务端 **654/654**、Web 127/127、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS。
- **真实 Chrome(隔离 3251) UI 走查**：绑定 `CASE_STORAGE_ROOT=/private/tmp/m5-342-ui-e2e-2026-12-23/storage`，通过首页案件→案情资料→生成委托手续打开向导；确认 3.4.2 摘要、收费类型含全风险；选名册甲律师、主体个人、固定 25000、附加 A1 → 生成成功，页面出现 6 份文书（合同/授权/所函/材料清单/06诉讼风险告知书/A1）；留痕记录 1 条（registryVersion `retainer-offline-342-v1`、6 文件、lawyerIds 为名册甲、proceduralTemplateIds=['A1']、templateSetVersion 3.4.2）；console/pageerror=0。截图/报告在 `/private/tmp/m5-342-ui-e2e-2026-12-23/out/`。

## 5. 尚未做 / 边界

- 未改任何主工作台入口/A 侧布局；模块内向导标题仍是旧「生成委托手续」，入口命名/位置由 A 侧定。
- 旧 27 份 legacy 路径仍保留；新界面已固定走 342。
- 多组织当事人只生成一份法定代表人身份证明（取首位组织）；未做每个组织各一份。
- 未做 WPS/Word 目视验收、真实合同/律师评阅；未跑真实 37 页 PDF（模块 6）。
- 未 push/tag/重启 3090（按分支 WIP 约定）。

## 6. A1《财产保全申请书》简化（2026-12-23，用户反馈）

- 用户指出原 A1 过长（诉前保全法条全文/三请求/财产线索清单/附件），通常只需要简单版本，并给出标准文本。
- 已按用户文本重写 `assets/templates-342/procedural-templates/A-程序启动与推进/A1 财产保全申请书.docx`：
  - `请求事项：` 两条：`1.请求依法查封、冻结、扣押各被申请人名下价值人民币________元的财产；`、`2.保全费由各被申请人承担。`
  - `事实与理由：` 单段用户原文（申请人与各被申请人产生纠纷…担保与保全不当责任）。
  - `此致` + `{{COURT}}` + `申请人：{{PLAINTIFF}}` + `{{YEAR}}年   月   日`；保留 A4/黑体标题/仿宋正文格式。
- 用户复核指出遗漏申请人/被申请人信息后，已在标题下、请求事项前补回两行（仿宋正文）：
  - `申请人：{{PLAINTIFF}}，身份证号/统一社会信用代码：________，住址：________，联系电话：________。`
  - `被申请人：{{DEFENDANT}}，身份证号/统一社会信用代码：________，住址：________，联系电话：________。`
- 示例中的 188528.84 不写死，模板留 `________元` 手填；“各被申请人”保持用户原表述；用户粘贴中重复的「此致」按标准保留一处。
- 删除原 32 段中的法条引用、财产线索清单、附件等，最终 12 段。
- 更新 `manifest.json` A1 `sha256`；重新生成 `模块5_3.4.2_最新样例_2026-12-23/个人委托-固定-双律师/A1 财产保全申请书.docx` 与 UI E2E 目录；重跑隔离 Chrome UI 走查 **4/4 pass**、console/pageerror=0；新增服务端断言 A1 简单口径（无法律条文/附件/占位符残留）。
