# 版本说明书 WIP（2026-12-20）

> **⚠️ 已整合（2026-12-21）**：本文档是**整合前** WIP 版本说明的快照。整合后基线为 `integration/b-side-on-v0.147` @ `f3a8e06`（基于远端 v0.147 `b566914`）；冲突、验证与后续见 [HANDOVER_INTEGRATION_2026-12-21.md](HANDOVER_INTEGRATION_2026-12-21.md)。下文仍保留当时的版本定位与测试数（整合后实测为 633/123/4/141+1/module7 PASS）。

## 一、版本定位

- **版本号**：无正式版本号（WIP 未验收草稿）。当前分支 `wip/b-side-v0.139-v0.147` 包含原 v0.139–v0.147 草稿全部内容 + 本轮修复/拍板落地；正式版本号与本地草稿 tag v0.139–v0.147 的处置待用户验收后决定。
- **类型**：本地 WIP 修复与口径落地，不是正式发布；**未合并 main、未推送、未打正式 tag、未重启 3090**。
- **日期**：2026-12-20（Asia/Hong_Kong）。
- **基准**：本地 `main` = `688e352`（v0.138）；**2026-12-20 23:1x fetch 实测远端 `origin/main` 已前进到 `b566914`（较 688e352 +24 个提交，见交接 §十一）**；WIP 起点 `4b4d4e3`（v0.147 草稿），代码/验证基线 **`30c652e`**（12 个实现/口径 WIP 提交；本交接与版本说明为随后纯文档提交，最新见 `git log`）。
- **依据**：用户批准 DEC-01/04/05/11/12/31/32/33/34/36 按推荐；用户确认《诉讼风险告知书》最终条款/律所历史文件/不需自动填充；用户要求“外部 skill 暂不套用，先修 B 侧问题”。
- **相关文档**：[HANDOVER_WIP_2026-12-20.md](HANDOVER_WIP_2026-12-20.md)；仓内验收记录 `docs/acceptance/2026-12-20/`；工作区总清单 `后续需办事项_2026-12-19/`。

## 二、本版包含的变更

### 2.1 阶段 0/1：基线、死代码与文档口径

- 建立基线并完成 5 个 WIP 提交（`3f78953`、`6233238`、`15f5e84`、`26ddd3f`、`dc9a9b5`）：
  - **M6-T07**：事实复核清单 key 改为由 shared 派生，新增 TS/Python 常量一致性测试（确认语、来源摘要文件集合、清单 key 不重不漏）。
  - **M6-T10（核心）**：删除生产 0 调用的 OCR 质量路由函数/类型/4 条死测试与 `normalizeUnexpected`；`ocrQuality.ts` 只保留 `buildAnchoredOcrText` 并加 1 条页号边界测试；不改事实提炼强制 PRO 4000 OCR 行为。
  - **G-04**：更正 `INTEGRATION.md`、`SKILL_MECHANISM_REUSE_v0.145.md`、`scripts/external-eval/README.md` 口径（质量路由未启用；skill merge 已有代码但工作台未接线；benchmark 是手工快照；module7 vendor 未接入）。
  - **G-03**：`scripts/acceptance/` 入库参数化 UI 走查脚本/夹具生成器/真实 37 页助手/README；支持 `LEDGER_ROOT` 初始化隔离服务；脱敏 evidence 入 `docs/acceptance/2026-12-20/`。
  - 合成 UI 走查（隔离服务）：合同 9 项、事实 4 项通过，console 0 error；真实材料/律师验收不在其中。

### 2.2 G-08 技能发现范围只读核查（`f776496`）

- 核查 DSH `skill-filesystem` 与 `dshBridge.ts`：常规案内 Agent 默认技能根不包含仓库 `skills/`；只有微信主 Agent `buildWechatPatchYaml` 显式注入。隔离探针：默认 0 个、仓库 `skills/` 17 个；作为 DEC-04 白名单改造依据。

### 2.3 P0-5《诉讼风险告知书》固定模板（`958e6b8`）

- 新增模板 `06诉讼风险告知书.docx`（原文逐字保留、静态无 `{{...}}` 占位符、sha256 `73bcd82f…2c0508a`、38,178 B）到四个民事分支 `个人-固定`、`个人-半风险`、`公司-固定`、`公司-半风险`；不含刑事/常年法律顾问。
- 注册表 23→27 条；新 kind `litigation_risk_notice`（`@litigation/shared` `RETAINER_DOCUMENT_KINDS` + Python `FILE_KINDS`/`FILE_ROLES`/`TEMPLATE_MANIFEST`/`TEMPLATE_KIND_MANIFEST`）；`SKILL.md` 同步。
- 无自动填充槽位（`requiredSlots: []`）；委托人签章、签署日期线下填写。其他 P0-5 缺口模板仍只保留提示。

### 2.4 10 项 DEC 口径落地（`93842fa`、`3eabde7`、`0b8b591`、`67a278b`）

- **DEC-04 B（微信技能白名单）**：`apps/server/src/dshBridge.ts` 新增 `WECHAT_VERIFIED_SKILL_NAMES = ['wechat-case-evidence','wechat-court-document','wechat-team-todo']`；`buildWechatPatchYaml` 只注入这三个技能目录 + `localSkillDirs`，不再注入整个 `skills/`；`legal-fact-chronology`、`contract-review` 等未列入不暴露。实际补丁经 DSH `FileSystemSkillProvider.list()` 隔离探针只发现这 3 个技能。未做真实微信模型会话冒烟；白名单仅限制技能发现，不改变微信 `danger-full-access` 文件权限。
- **DEC-31 A（本机自署声明）**：事实确认版 JSON 的 `review` 新增 `attestation: 'self_attested_local'`、`identityVerified: false`；Markdown 导出开头加“复核声明”（复核人/时间/非账号/执业身份/电子签章认证），partial 时附加“封存不等于全部事实已核实、残余 warnings 保留”。复核门槛不变。
- **DEC-32 A（partial 保留 warnings）**：行为不变；新增测试覆盖 partial 候选复核→封存→导出，断言封存/导出仍为 partial、JSON warnings 非空/errors 为空、Markdown 保留待核说明。
- **DEC-11 A（永久只 full-fix）**：`ContractReviewView.tsx` 标明 full-fix 唯一可提交模式、partial 仅历史只读；既有 partial 400 不建临时项目测试保留。
- **DEC-12 A（skipped 人工处理）**：界面 `ContractReviewView.tsx` 在结果区新增 amber 提示“有 N 项未自动执行或转人工，需律师逐条人工处理，不代表全部修订已完成”，展开标题同步；`contractReviewService.test.ts` 断言 `skipped` 数组与 DB `skipped_json` 持久化；不改 D-D3 门禁/不要求 0 skipped。
- **DEC-01 A**：冻结新增功能口径记录（本版无新功能/路由/迁移/依赖；用户确认的模板补制除外）。
- **DEC-05 A**：`README.md`（已知边界）、`skills/legal-fact-chronology/VENDORED.md`、`apps/server/vendor/element-complaint-pipeline/VENDORED.md` 写明仅本所内部使用/参考、不对外分发、保留上游署名；对外便携包/镜像不得含未授权目录，需先授权或剔除。
- **DEC-33/34/36 A**：`INTEGRATION.md` 写明首版单批未接跨批/全案归并、不建 `0003 case_facts`/模块 7 只读已封存确认版 JSON、每次重新 PRO 4000 OCR 且 `.ocr-cache` 未用于 PDF OCR 缓存。

### 2.5 复核补丁（`30c652e`）

- 复核发现 DEC-05 README 边界缺失、G-08/验收 README/复用台账仍有滞后“待拍板”表述；已补齐，不改代码逻辑。最终 HEAD 重跑全量门禁通过。

## 三、接口、行为与数据影响

- **数据库**：无新迁移、无表/列变更；已应用 0001/0002/0004 未改；0003 继续预留未用。
- **依赖/构建**：无新增 npm/Python 依赖；继续要求官方 Node 24.22.3 构建、DSH Python 3.12.14（说明见交接）。
- **共享类型**：`RetainerDocumentKind` 新增 `'litigation_risk_notice'`；模板注册表 `registryVersion` 仍 `retainer-templates-v1`（条目 27）。
- **模板生成**：四个民事分支整套生成数量由 4/4/5/5 变为 5/5/6/6（新增 `06诉讼风险告知书.docx`）；指定 `documentKinds: ['litigation_risk_notice']` 可单独生成 1 份；刑事/常年法律顾问生成数量与内容不变。
- **微信 Agent 技能发现**：从整个 `skills/`（17 个）收窄到 3 个已验证专用技能 + 用户配置的 `localSkillDirs`；常规案内 Agent 不受影响。
- **事实确认版导出**：JSON `review` 新增字段为**增量**（旧消费方忽略即可）；Markdown 在封存报告原文前增加声明头（原报告内容完整保留在后）；partial 保留 warnings/errors 规则未变。
- **合同审查**：仅界面提示文案/历史模式标注；服务端行为、表结构、D-D3 门禁、partial 400 行为未变。
- **数据/安全**：未触碰默认库/真实案卷/API Key/坚果云/3090；所有测试使用隔离临时目录；未引入外部 skill/模板。

## 四、验证结果

| 项目 | 结果 |
| :--- | :--- |
| `pnpm build`（HEAD `30c652e`） | **exit 0**（shared / legal-mcp / server / web 全通过） |
| `pnpm test:all`（HEAD `30c652e`） | **exit 0**：服务端 **613/613**、Web **117/117**、MCP **4/4**、Python **141** + 执行计算 Node **1/1**、module7 **PASS** |
| 定向/探针 | 微信白名单：实际 patch `customSkillDirs` 经 DSH 发现仅 3 个技能（无 `legal-fact-chronology`）；partial 封存/导出测试通过；P0-5 模板注册表/hash/文本/生成测试通过；合规性文档/README 更新 |
| 合成 UI 走查（阶段 1） | 合同 9 项 + 事实 4 项通过、console 0 error（隔离临时库，非真实） |
| 日志 | 工作区 `后续需办事项_2026-12-19/DEC落地_日志/decisions-audit-{build,test-all}.log`；阶段日志 `阶段0_基线日志/`、`阶段1_日志/`、`阶段3_日志/` |

## 五、升级 / 使用说明

- **本版本不要部署/推送正式环境**；仅用于本地 WIP 审查与隔离验收。
- 需先按交接文档设置官方 Node/pnpm/Python 环境后运行 `pnpm build`；升级测试只用隔离 `CASE_STORAGE_ROOT`，不碰默认库/真实案卷/3090。
- 生成风险告知书：在隔离库选择民事分支（个人/公司 × 固定/半风险）整套生成，或指定 `documentKinds: ['litigation_risk_notice']`；输出 `06诉讼风险告知书.docx`，为固定条款、无需自动填充。
- 事实确认版导出：JSON 的 `review.attestation='self_attested_local'`、`identityVerified=false`；Markdown 顶部有复核声明；partial 批次仍允许封存/导出但 warnings 保留，不能当作全部事实已核实。
- 若后续取得正式验收：合并 WIP 到 `main` 前确认最新完整 WIP bundle 已生成并复制到第二存储（2026-12-20 23:05 已新生成 `lianyue-workbench-wip-full-2026-12-20.bundle`），再由用户确定正式版本号与草稿 tag 处置；不要 force push/删数据。

## 六、已知限制与未验证项

- 未做真实合同 Word/WPS 逐项接受/拒绝、真实 37 页 PDF 在 v0.142 新门禁下重跑、律师真实 `review→finalize→export`、真实微信发现/对话冒烟、Windows 真机回归。
- 新增 skipped amber 提示未做浏览器级走查；风险告知书模板未在 WPS/Word 目视验收。
- 外部素材 `legal-writing`、`retainer-offline (3)`（3.4.1 与旧记录 3.4.2 版本差）、`lawyer-archiving` 未入库/未执行，许可/审阅仍待用户/律师确认。
- P0-5 其他缺口模板仍只保留提示；DEC-13/21/22/35/41/42/43 等后置事项未拍板；G-07 `test:module7` 去留未定。
- 备份状态：2026-12-20 23:05 已新生成完整 WIP bundle `未验收草稿本地备份_2026-12-20/lianyue-workbench-wip-full-2026-12-20.bundle`（含 `dc9a9b5` 之后的全部提交与本次 backup 文档更新；SHA-256 见工作区 `08_执行记录_2026-12-20.md` 第七节）；旧 stage1/初始包未覆盖。仍需复制到第二存储（MAT-01 剩余）。
- 草稿 tag v0.139–v0.147 仍仅本地指向 WIP 链旧草稿提交，未推送未处理；正式版本号/Release/推送凭据待验收后。
- **远端分叉（2026-12-20 23:1x 实测）**：远端 `origin/main` 实际为 `b566914`（自 `688e352` 起 24 个官方发布提交，含 v0.139–v0.147 首页/待办/微信文书/PR #9 模块 7 律师函），与本地 WIP 在 20 个文件重叠；**阶段 4 不能直接合并/推送，必须先合并或变基解决冲突并重跑门禁**。远端已有同名正式 tag v0.139–v0.147（对象与本地草稿 tag 不同），正式版本号需重新确定（建议 ≥ v0.148），不得 force 推 tag。

## 七、下一步

1. 用户/律师做阶段 3 真实验收并给材料/时间；2. 决定剩余 DEC 与 P0-5 其他缺口；3. 验收通过后阶段 4：合并 WIP、定正式版本号/处理草稿 tag、更新 CHANGELOG/README/AGENTS/正式交接与版本说明、打 annotated tag、推送、按需重启 3090 并核对健康。

## 八、WIP 提交清单

| 提交 | 说明 |
| :--- | :--- |
| `3f78953` | M6-T07 治理常量一致性与测试 |
| `6233238` | M6-T10 移除 OCR 质量路由死代码与死测试 |
| `15f5e84` | G-04 文档口径更正 |
| `26ddd3f` | G-03 验收脚本/夹具入库 |
| `dc9a9b5` | G-03 走查证据与隔离台账初始化 |
| `f776496` | G-08 技能发现范围只读核查 |
| `958e6b8` | P0-5 诉讼风险告知书固定模板（用户确认） |
| `93842fa` | DEC-04 微信 Agent 技能白名单 |
| `3eabde7` | DEC-31/32 事实自署声明与 partial 警告保留测试 |
| `0b8b591` | DEC-11/12 合同审查 full-fix/skipped 文案与断言 |
| `67a278b` | DEC-01/05/33/34/36 口径与内部使用边界文档 |
| `30c652e` | 复核补齐 README 边界/清除滞后待拍板表述 |
