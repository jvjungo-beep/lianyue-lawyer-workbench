# v0.190 本地集成：对接远端 v0.189（未发布/未打标签）

2026-12-28 · 本地集成树分支 `fix/b-systematic-1227-v190` · 最终代码点 `be291b5de6f1ab140ea3a138ab2253fa94d947bc` · **仅本地集成与隔离验证，未推送、未合主线、未打标签、未发布、未重启 3090**

## 背景与范围

B 侧第三轮 31 项根因修复与 22 项保护在合并前代码点 `1775b72`（文档点 `fb5c96e3`）已完成落账；同期远端主线推进至 v0.189（`88aa4419`），新增自动案卷梳理、母文件夹状态继承、法院短信 PDF 原件直发、R 系列整改（合同转正白名单/冻结计划、正式归档/重开、retainerProfileSync、V2 设备/加密/个人日志与工作台 session/CSRF、collab migrations 0015–0017 等）。

本次在独立集成树分支 `fix/b-systematic-1227-v190` 以保留双亲的合并提交对接远端 `origin/main` v0.189（不 rebase、不改写历史），并在合并后完成语义适配与独立复验，形成本地集成点 `be291b5d`。限定边界：仅本机 macOS 隔离合成材料与本地集成；未改 `package.json`/版本文件/迁移/锁；未触真实案件、真实主库、日常 3090、外联、模型、OCR、MinerU；金助理保持停用；原 `fix/b-systematic-1227` 与全部历史证据树未改。

## 父链与提交

| 节点 | 提交 | 说明 |
|---|---|---|
| B 最终文档点（合并第一父） | `fb5c96e3a0edcacb90701a1fd8bdb64262ce7df8` | 第三轮 31 项/22 项保护落账；其前代码点 `1775b72f2ce36f938881bdd2ea74331879f8cc70`。 |
| 远端 `origin/main` v0.189（合并第二父） | `88aa441993713a04c2b3d833851846894982e910` | 41 commits、232 files、+32322/-1019。 |
| 共同祖先 | `84a81c96c386979aa31126feda122115e45a16dc` | v0.177。 |
| 合并提交 | `a352787500ac1ec989d8a2f5acd669bf5d96811d` | `v0.190 merge: 对接远端 v0.189 并保留 B 侧第三轮修复`（`fb5c96e3` + `88aa4419`）。`fb5c96e3..a3527875` 233 files +32531/-1074；`88aa4419..a3527875` 251 files +35555/-2921。 |
| I2 提交 1 | `6e280fb95e9180a7bb02d72ae31a23f515b47e22` | `v0.190 fix: 适配远端合同转正白名单并保留B侧原子发布与撤回保护`。 |
| I2 提交 2 | `4097c0befa75647c6c4835e941a5c3f31bd43d24` | `v0.190 fix: 同步自动梳理目录登记并完善归档与档案同步保护`。 |
| I2 提交 3 / 最终代码点 | `be291b5de6f1ab140ea3a138ab2253fa94d947bc` | `v0.190 test: 补充自动梳理/归档/会话与迁移集成回归`。`a3527875..be291b5d` 11 files +817/-179，仅服务端源码/测试（`caseArchiveService.ts`、`caseFolderMarkers.ts`、`caseManager.ts`、`caseSummary.ts`、`db.ts`、`autoReconcileService.ts`、`contractReviewService.ts`、`retainerProfileSync.ts`、`contractReviewLlm.test.ts`、`contractReviewService.test.ts`、`v190Integration.test.ts`）。 |

**同名版本说明**：本地标签 `v0.181` 指向本地 `fb59c8f`，远端另有独立 `v0.181`（`8b8abd65`）及 `v0.182`–`v0.189`；本次未新增、移动或删除任何标签，未改本地/远端主线。`docs/handover/HANDOVER_v0.181.md` 的 add/add 冲突取远端标准交接（法院短信 PDF 原件直发微信窗口），B 本地模块 7 交接逐字节另存为 `docs/handover/HANDOVER_LOCAL_B_v0.181.md` 并在索引登记，内容未丢。

## 19 个冲突解决与 20 个自动合并重叠文件复核

- **文档/版本（5 + 另存 1）**：`AGENTS.md` 取远端 v0.189 最新交接链接并保留 B 推送须手动确认规则；`README.md`、`CHANGELOG.md`、`docs/handover/README.md` 完整保留远端 v0.178–v0.189 记录及本地模块 7 v0.181/0.177/0.175 记录；`HANDOVER_v0.181.md` 取远端标准版；新增 `HANDOVER_LOCAL_B_v0.181.md`（逐字节来自 `fb5c96e3`）。
- **共享类型（1）**：`packages/shared/src/types.ts` 双方字段并存（B `CaseProfileWriteCondition`、`CriminalReviewRunFile.sourceInvalidated`、`ContractReviewConversionRequest.expectedDirectory`；远端归档类型、`CaseProfile.archiveNo/archivedAt`、`IntakeGuidance*`、`AutoReconcile*`、`TeamTodo*`、`retainerProfileSync` 等）；相对两亲本无缺失导出/字段。
- **服务端（5 + 1 测试 = 6）**：`caseManager.ts`（B 条件写入/目录登记/对象守卫 + 远端母文件夹继承/归档字段）；`factChronologyService.ts`（B 候选状态/来源 mtime/legacy citation + 远端 attempts/OCR 进度）；`modules/contractReview/contractReviewService.ts`（远端 R13/N13 artifacts 白名单/禁 report/冻结计划/断点补缺 + B 目录身份/`transferBatch` 原子发布与撤回）；`routes/casesAndDashboard.ts`（B 条件 PATCH 400/409 + 远端当事人移除二次确认/正式归档/自动梳理/目录路由）；`routes/drafting.ts`（B 摘录/落款/字数/试填/规则/虚拟来源 + 远端 sourceExcerpt/范围/SHA）；`tests/dshBridge.test.ts`（B M6-50 与远端 P1-B 子进程环境剥离并存）。
- **前端（7）**：`api/casesAndDashboard.ts`（B `getCaseDirectory`/条件 PATCH + 远端 formal-archive 四接口）；`CaseIntakeWizard.tsx`（B 选案 token/过期守卫/expectedDirectory/expectedTarget/expectedProfile/下载读回/预检 + 远端 profile-sync 字段选择/计划/回执/双方二次确认）；`ContractReviewView.tsx`（远端 artifacts 逐件白名单/冻结计划/operationId/只补缺件 + B 目录 token/expectedTransfer/transferSummary）；`CriminalReviewPanel.tsx`（远端覆盖账 + B 失败阶段稿保留/sourceInvalidated）；`FactChronologyPanel.tsx`（B latestLoad/citation 重读/caseId 守卫 + 远端 attempts/loadError）；`drafting/LetterWorkspace.tsx`（远端 409 冲突另存新稿/readback/sourceExcerpt + B 字数/署名/冲突失败文案）；`templateEvidence.ts`（B 角色/案别/字段冲突保护 + 远端 `DraftingSourceMeta`）。
- **自动合并 20 文件复核**：`apps/server/src/` 下 `casePortableMetadata.ts`、`caseSummary.ts`、`criminalReviewExporter.ts`、`db.ts`、`dshBridge.ts`、`routes/contractReview.ts`、`routes/retainer.ts`、`routes/system.ts`、`tests/contractReviewService.test.ts`、`tests/dbMigrationsAndManualEdits.test.ts`、`tests/factChronologyService.test.ts`；`apps/web/src/` 下 `App.tsx`、`api/retainer.ts`、`api/system.ts`、`caseProfileAutoSave.ts`、`components/CaseInfoPanel.tsx`、`components/drafting/EvidencePanel.tsx`、`components/drafting/TemplateCenter.tsx`、`drafting.ts`；`packages/shared/src/index.ts`。I1 逐文件双向 diff 与 I3 声明名/导出比对确认双方能力保留（如 `db.ts` B 目录登记 + 远端 `ensureLogLocalSchemaV2`/`ensureCollabLocalSchema`；`routes/retainer.ts` B 409 fields/`isDefault` 三态 + 远端 `syncRetainerProfile`；`routes/contractReview.ts` B `expectedDirectory` + 远端 `conversionPlan`；`dshBridge.ts` 远端 `buildDshChildEnv` 剥离 `DEEPSEEK_BASE_URL` + B 证据清单守卫；`criminalReviewExporter.ts` B 442 行保护 + 远端覆盖账）。`localApiGuard.ts`/`workbenchSession.ts` 相对远端父本零改动；两亲本文件全集均为 HEAD 子集，无测试删除或保护弱化（B 测试仅按计划改名/适配 3 项 M4 转正用例与 3 项契约/定向变更）。

## 语义适配清单

- **(a) 自动梳理/改名移动同步目录登记**：`updateCaseRootPath` 自动同步 `case_directory_registration`（`syncCaseDirectoryRegistrationFromPath`），`autoReconcileService`、`registerExistingCaseFolder`、`relocateCaseFolder`、`folderTagService` 统一走该路径；同卷改名保留实体 identity、旧 token 失效；跨卷复制新 inode/birthtime 更新登记并通过 `verifyCaseDirectory`；外置目录失联保留登记进入 `pendingReview` 并移回恢复。保留换主拒绝与有效异案号拒绝；仅当 `_案件标识.md` 已核回本机绑定且磁盘 `caseId` 为旧机损坏/非规范旧号时受控纠正同案旧元数据（修复 `autoReconcile.test.ts` 原失败）。
- **(b) 正式归档/重开与便携/条件写/目录守卫**：新增 `updateCaseProfileGuarded`（目录身份 + 目录令牌 + 条件旧值保存）；归档确认/重开走 guarded 写入并保留事务回滚与预览可重试；条件标签补充 `workStatus`/`workStatusManuallySet`/`archiveNo`/`archivedAt`；正式归档（编号+时间齐全）不被已结案母文件夹或普通结案路径降级；便携读写与合并兼容 `archiveNo`/`archivedAt`；重开回待归档并清当前编号/时间，旧归档记录 `reopened` 保留快照；确认前换主 409 零写且预览未消费；预览后清单变化按 `ARCHIVE_CHECKLIST_STALE` 重新预览（预期行为）。
- **(c) `retainerProfileSync`/profile-sync**：改走 `updateCaseProfileGuarded`，先校验 `expectedUpdatedAt` 版本冲突/重放，写入经过目录守卫、目录令牌与字段旧值条件保存；保留 B 费率/白名单校验与 UI 校验，错误映射保留 409 与目录冲突码。实测未选字段/外部磁盘改动保留；缺当事人移除确认 409 零写、未授权 403、夹带未选/非法字段 400 零写、目录换主 409 零写；M5-40 费率、M5-38 条件保存、M5-27/33 旧链接/旧号/坏摘要/空身份/只读回归通过。过期版本返回 HTTP 200 `{ok:false,status:'conflict'}` 零写（远端 R15 契约，非 HTTP 409）。
- **(d) 合同转正 R13/N13 与 B 原子发布/撤回**：保留 artifacts 逐件白名单（original/redline/clean；report 禁止 `TEMP_PROJECT_ARTIFACT_KIND_FORBIDDEN`，缺省 `TEMP_PROJECT_ARTIFACTS_REQUIRED`）、冻结计划/`operationId`/换目标或换清单 409 零写；`executeConversionPlan` 使用 B `transferBatch` 并经 `expectedDirectory`/目录身份核对防换主。单件发布失败（如 EIO）保留已完成件与 `completed` 计划、待补件 `pending`，原号恢复只补缺件且重试幂等；登记/关联 DB 失败走 B 原子撤回（仅撤本批新发布且未变化文件/新建空目录，预存同摘要件不撤）；登记失败遇同名接手稿保留两稿并返回 `CONTRACT_TRANSFER_VERIFY_REQUIRED`；发布阶段不确定或目录换主返回 409 `CONTRACT_TRANSFER_VERIFY_REQUIRED`。B 目录守卫、遮蔽文件名、长文件名 NFC 等保留。
- **(e) V2 会话/CSRF、脚本/smoke 与迁移联合**：`localApiGuard`/`workbenchSession` 保护未放宽；一次性启动票据换 `HttpOnly; SameSite=Strict` 会话 Cookie + 页面 CSRF，旧 `/api/workbench/session` 404，票据不可重用，V2 无 Cookie/无 CSRF/错 CSRF 403、正确 Cookie+CSRF V2/export-v2 200；非 V2 写接口缺 `X-Litigation-Workbench` 仍 403，B 旧头兼容，跨站 Origin 403。`ui-docx-preview-lifecycle.mjs`、`smoke-team-member-folders-v0189.mjs`、`smoke-task-assignment-v0186.mjs` 均 exit 0。迁移方面 `db.ts` 启动 `0001/0002/0004/0005` + `ensureCollabLocalSchema` + `ensureLogLocalSchemaV2` 共存；新库建齐 `case_directory_registration`、`retainer_download_evidence`、`local_log_drafts`、`collab_cross_system_operations`、`log_profiles_v2`、`log_case_links_v2`、`log_outbox_v2`；旧库升级应用 0005 前自动 `VACUUM INTO` 备份、旧数据保留、备份恢复再升级且幂等；collab-server 真实嵌入 PostgreSQL 18.4 上迁移 0001–0017（含 0015–0017）通过。

## 验证结果与证据索引

证据根 `E = /private/tmp/b31-v190-1228`：`E/assessment.md`、`E/I1/results.md`（合并/首轮构建）、`E/I2/results.md`（语义适配与实现回归）、`E/I3/results.md`（独立复验）、`E/I4/results.md`（本轮文档落账），各目录保留原始日志与失败记录。旧证据根 `/private/tmp/b31-1227.MBcnJmIm` 只读保留（旧 `accept3` 仅对 `1775b72` 有效，未在合并后重跑替代验收）。入库内容不含个人目录、真实案卷、凭据或真实业务数据。

| 验证项 | 结果 | 证据 |
|---|---|---|
| `pnpm build` | exit 0，5 包全过 | `E/I1/build-5.log`（中间失败保留）、`E/I2/build-3.log`、`E/I3/build-1.log`（Vite 1951 modules 22.88s） |
| `pnpm test:all` | exit 0，全绿 | `E/I2/test-all-3.log`、`E/I3/test-all-2.log`（I3 首跑 `test-all-1.log` 仅 hydrate cwd 环境失败并保留） |
| ├ server | 1335 / 1335（0 fail 0 skip） | `E/I2/server-all-1.log`、`E/I3/test-all-2.log`（含 `v190Integration.test.ts` 6 项、`logRealCentralV2` 12 项） |
| ├ web | 494 / 494 | 同上 |
| ├ collab-server | 69 / 69（9 suites，迁移 0001–0017） | 同上（真实嵌入 PostgreSQL 18.4） |
| ├ mcp | 5 / 5 | 同上 |
| ├ vendor Python / Node | 143 / 143；1 / 1 | `E/I2/vendor-1.log`、`E/I3/test-all-2.log` |
| └ module7 | PASS（9 组） | `E/I2/module7-1.log`、`E/I3/test-all-2.log` |
| 合同 Python | 147 / 147（发现 148，仅排除既定暂缓 F16 Windows 启动器） | `E/I2/contract.log`、`E/I3/contract.log`（exit 0） |
| 工作台 Python | 222 总 / 221 pass / 1 设计性 skip（外部 A-root 不可用） | `E/I2/workbench.log`、`E/I3/workbench-2.log`（exit 0） |
| reader1 / reader2 / 净额 | 各 17 / 17；6 / 6 | `E/I2/reader1.log`、`reader2.log`、`net.log`；`E/I3/reader1.log`、`reader2.log`、`net.log` |
| 真实构建服务 smoke | 127.0.0.1 随机端口，exit 0：health 200 且隔离 storageRoot；首页/资产 200 且资产字节 SHA-256 与 `apps/web/dist` 一致；B 旧头建案 200；无头/跨站 403；旧 session 404；坏/重放票据 401；一次性票据 bootstrap 后 Cookie+CSRF 访问 V2 403→200 | `E/I2/smoke-result.json`（端口 61590）、`E/I3/smoke-result.json`（端口 62502）、`E/I3/smoke.log`、`E/I3/smoke-server.log` |
| B 31 项/22 保护定向回归 | I2：server 109 + 160、web 96；I3：server 239 / 239（17 文件）、web 130 / 130（14 文件） | `E/I2/b-targeted-1.log`、`b-targeted-2.log`、`b-web-targeted.log`；`E/I3/b-targeted-server.log`、`b-targeted-web.log` |
| I3 独立探针 A–F | 全过（`probe-*-result.json` 均 exit 0）：A 自动梳理/跨卷/外置失联/同案坏号/异案拒绝/换主；B 归档/重开/便携/条件写/换主回滚；C profile-sync 字段/确认/换主/版本冲突零写；D 合同 R13/N13/原子撤回/两稿/换主；E Server+Collab 新库/旧库升级/备份恢复/幂等/0015–0017；F M5-40 费率 | `E/I3/probe-a/b/c/d/e-db/e-collab/f-result.json` 及 `probe-a.log` 等 |
| 浏览器/生命周期脚本 | I2：`ui-docx-preview-lifecycle`、`smoke-team-member-folders-v0189`、`smoke-task-assignment-v0186` 均 exit 0 | `E/I2/ui-docx-preview-lifecycle.log`、`smoke-team-member-folders.log`、`smoke-task-assignment.log`；I3 未重跑，沿用 I2 记录并由真实构建服务 smoke + 全量/定向覆盖 |

**独立复验结论**：I3 在独立 review 树（同 `be291b5d`）实跑上述构建、全量套件、Python、smoke 与探针后未发现阻塞性反例；19 冲突/20 自动合并/文档与计划完整性/测试未弱化审核通过，建议可作为对接远端 v0.189 的集成点交由协调人决定（保留意见与未测边界如下）。

## 保留意见与未测边界

- **R15 过期 profile-sync**：返回 HTTP 200 `{ok:false,status:'conflict'}` 且零写，为远端 R15 契约口径，不是 HTTP 409；若协调人口径要求 stale 返回 HTTP 409 需另行统一说明。
- **`resolveDuplicateCaseIdentity(relocate_existing)`**：未被现网 HTTP/Agent 路径调用；因 `updateCaseRootPath` 现会自动同步目录登记，未来若启用建议补充身份断言。
- **合同转正边缘**：`transferBatch.publish` 末尾 `verifyFiles-after-publish` 若在发布循环后抛错，`uncertain` 可能仍为 false，返回底层 409 冲突码而非统一 `CONTRACT_TRANSFER_VERIFY_REQUIRED`（文件保留、无危险清理，未观察到保护退化）；B 原“审查记录数量/关联条数”检查被显式逐件白名单 + 冻结计划替代（静态看新轮次不会自动复制但会 DB 关联，未观察到数据错投）。
- **环境 hydrate cwd 注记（非产品问题）**：离线 `pnpm install --ignore-scripts` 后须先 `cd` 到 `@embedded-postgres/darwin-arm64` 包目录再执行 `node scripts/hydrate-symlinks.js`；从仓库根执行会静默 exit 0 但缺 libicu 符号链接，导致 `logRealCentralV2` 12 项失败（`E/I3/test-all-1.log` 保留）。仅保留为复现/运行证据，不作为产品问题。
- **未测/未跑**：Windows/Linux 实机、真实外置卷挂载/卸载/断电/ACL、真实案件/真实主库/日常 3090、真实模型/OCR/MinerU/金助理（保持停用）、桌面人工/浏览器人工验收、真实外联/坚果云同步；未运行 `ui-contract-flow.mjs`/`ui-contract-real-samples.mjs`（真实模型隐私通道 + 旧规则文案过时）。跨卷以复制新 inode/birthtime 与移出扫描根模拟，未挂第二物理卷。旧 `accept3` 仅对 `1775b72` 有效，未逐条重放旧树脚本/产物。
- **状态**：一切仅本地集成；未 push、未合主线、未打 tag、未发布、未重启 3090；未修改 `package.json`/版本文件/迁移/锁。

## 回退方式

- 本轮文档落账可仅 `git revert` 对应 `v0.190 docs` 提交；不影响代码点 `be291b5d`。
- 代码回退按依赖逆序：先撤 I2 三个提交 `be291b5d` → `4097c0be` → `6e280fb9`，再以 `git revert -m 1 a3527875` 保留第一父内容回到 B 文档基线 `fb5c96e3`（代码 `1775b72`）。先停受影响写入并保全案卷、旧 JSON、SQLite 与备份；禁止重置共享树或用代码回退覆盖案卷/业务数据；不改写远端历史。
- 回退会重新暴露合并前的行为与边界（如自动梳理不更新目录登记、合同转正旧/新契约差异等），相关路径应保持暂停放行；旧证据与旧 `accept3` 仅作历史参照。

## 后续发布

本地集成点已通过 I2 实现回归与 I3 独立复验，但**是否发布、推送到远端、打标签、合入 `main` 或创建 Release 均需用户明确确认**；本次均未执行。发布前建议按需补齐 Windows/Linux 实机、真实外置卷与相关暂缓验收，并先确认保留意见的处理口径。

## I5 独立复跑与边界回归补丁（2026-12-28，仅文档追加，未发布）

- **背景与提交**：I4 本地交付后，I5 在当前分支 `fix/b-systematic-1227-v190` 的 `7f5d8120` 之上追加 3 个本地提交：`1fce0d49870b2754616ec7779cdef8c6e69834c4`（`v0.190 docs: 修正系统性修改计划本地v0.181交接链接`）、`8bb46aaa4ad7d871202b39ebc229f140685552fe`（`v0.190 fix: 重复案件重绑拒绝异案身份并补充回归`）、`064dea61e895e0c5491a1e9d27fe982f7011a8f1`（`v0.190 fix: 发布后最终核验失败纳入转正不确定语义并补充回归`）。**最终代码点 `064dea61`**；本文档仅追加 I5 补丁记录，上方 I2/I3/I4 记录与 `be291b5d`/`7f5d8120` 保留为历史节点，不删改。
- **文档链接修复**：`系统性修改计划.md` 第 24 行“本地 v0.181 交接”由远端标准 `docs/handover/HANDOVER_v0.181.md` 改指本地另存 `docs/handover/HANDOVER_LOCAL_B_v0.181.md`（仅改该链接，历史原文保留）；全仓核对本地 v0.181 其他链接均已指向另存文档，其余 `HANDOVER_v0.181.md` 引用均为远端标准 v0.181，无其他同类误指。
- **边界 A（`resolveDuplicateCaseIdentity(relocate_existing)` 身份断言）**：在 `folderTagService.ts` 任何写入前校验目标有效身份；目标标识无效拒绝 `IDENTITY_MARKER_INVALID`，标识与元数据冲突、有效身份属于其他案件或与原案件不一致拒绝 409 `IDENTITY_MISMATCH`，零写（原 root/绑定/登记/缓存与目标元数据字节不变）；同案标识与无标识旧案卷（沿用本机绑定）兼容。`folderTagAndIdentity.test.ts` 新增 1 项覆盖反例（属乙案标识、未绑定异身份）与正例（同案、旧案无标识）。
- **边界 B（`transferBatch.publish` 末尾 `verifyFiles` 失败统一不确定语义）**：在 `contractReviewService.ts` 将发布循环后的 `verifyFiles` 失败置 `uncertain=true`，由 `executeConversionPlan` 统一返回 409 `CONTRACT_TRANSFER_VERIFY_REQUIRED`（保留 `conversionPlan` 详情与人工核对提示）；未改原子发布/撤回/换主/两稿/遮蔽保护。`contractReviewService.test.ts` 新增 1 项覆盖发布后文件缺失（重试只补缺恢复成功）与文件被异内容替换（重试 409 `CONTRACT_CONVERT_CONFLICT`、保留接手稿不覆盖不删除），断言计划 `failed`/`completed`、文件与临时项目/审查关联状态。
- **验证计数**：首次 `pnpm test:all`（`7f5d8120`，exit 0）server 1335/1335、web 494/494、collab 69/69、mcp 5/5、vendor Python 143/143 + Node 1/1、module7 PASS（2,047 项）；改动后受影响定向 32/32、`pnpm build` exit 0、最终 `pnpm test:all`（exit 0）server **1337/1337**（+2 新回归）、web **494/494**、collab **69/69**、mcp **5/5**、vendor Python **143/143** + Node **1/1**、module7 **PASS**（2,049 项）。证据根 `/private/tmp/b31-v190-1228/I5`（`I5/results.md`、`I5/progress.md` 及 `test-all-1/2.log`、`targeted-1.log`、`build.log`）。
- **保留边界**：直接函数仍未被现网 HTTP/Agent 路径调用（Agent 走自带身份校验的 `relocateCaseFolder`）；发布后最终核验失败按不确定语义保留已发布文件待人工核对，缺失可断点恢复、换主/异内容 fail-closed；未新增迁移/依赖；未做 Windows/Linux 实机、真实外置卷/坚果云/断电、真实模型/OCR/金助理、真实 3090 或桌面人工验收；**仍仅本地，未 push、未合主线、未打 tag、未发布、未重启 3090**。

## I6 旧状态入口正式归档保护封堵与回归（2026-12-28，仅本地，未发布）

- **背景与提交**：A 侧旧入口 `updateCaseWorkStatus`/`PATCH /api/cases/:caseId/status` 与 `bulkUpdateCaseWorkStatus` 未校验正式归档状态，可将正式归档案件改为 active/preparing/pending_archive 并绕过 `formal-archive/reopen` 的二次确认/操作号/理由/归档记录状态；`CaseInfoPanel` 仅界面禁用不能保护 API/批量/AI 调用。经用户要求由 B 侧统一封堵共享保护缺口，最小代码/测试提交 `e55e1ba5ab4b3b42a53a1eba007d538ca10d0831`（`v0.190 fix: 封堵旧状态入口绕过正式归档保护并补充回归`，5 files +361/-14），文档落账另成本地 `v0.190 docs` 提交。
- **识别规则**：新增 `caseFolderMarkers.isFormallyArchivedProfile`，仅 `workStatus === 'archived' && Boolean(archiveNo && archivedAt)` 视为正式归档；旧按钮遗留的无编号/无时间 archived 读取层继续归一为 `pending_archive`，不锁定、保留旧入口恢复兼容。
- **改动与入口审计**：`caseStatus.ts` 对正式归档案件在 `updateCaseWorkStatus` 任何写入前抛 409 `CASE_ARCHIVED_USE_REOPEN`（含编号与重开指引），`bulkUpdateCaseWorkStatus` 将其记入 `skipped` 并保持零写、其余正常案件继续；`routes/casesAndDashboard.ts` 的 status 路由映射受控 409 JSON（错误路径不写台账），无 statusCode 错误沿用原路径；`autoReconcileService.ts` 同步修复审计发现的同类绕过——自动梳理不再按母文件夹标记把正式归档改写为 pending_archive/preparing 或清 `workStatusManuallySet`（保留分类/阶段/重定位与归档编号/时间）。其余 profile PATCH、dshBridge 工具白名单、画像候选/抽取、retainerProfileSync 白名单均不含 `workStatus`，`registerExistingCaseFolder` 已走 `applyInheritedFolderStatus` 保护，未发现其他需改同类绕过。
- **回归与验证**：新增 `apps/server/src/tests/archiveStatusGuard.test.ts` 3 项（真实 Fastify `createApp()` + SQLite + 文件读回）：正式归档案件 active/preparing/pending_archive 经旧接口与直接函数均 409 且案卷文件/便携 JSON/摘要/DB/归档记录/台账零写；批量混入已归档与正常案件时归档案 `skipped` 零写、正常案成功且只写便携 JSON；非归档案 active→preparing→pending_archive 均 200 正常切换；正式 `formal-archive/reopen` 200 重开为 active、旧记录 `reopened` 且重开后旧入口恢复可用；旧版无编号 archived 兼容恢复；自动梳理已结案容器正式归档案零写、移入未收案容器仅重定位且状态/归档字段保持。受影响定向测试 **34/34**（PID 90965，`I6/targeted-1.log`，exit 0）；`pnpm build` exit 0（PID 91026，5 包通过，Vite built 22.51s）；完整 `pnpm test:all` 前两次（`I6/test-all-1.log` PID 91403、`I6/test-all-2.log` PID 98295，均 exit 1）仅既有 `workbenchLauncher.test.ts` P2-C 后台清理子 shell 时序断言在并发负载下失败（server 1339/1340，失败日志保留；单跑重试 6/6 通过 `I6/workbench-launcher-retry.log`），第三次（PID 5657，`I6/test-all-3.log`，exit 0）：server **1340/1340**、web **494/494**、collab **69/69**（9 suites）、mcp **5/5**、vendor Python **143/143** + Node **1/1**、module7 **PASS**，合计 **2,052** 项（较 I5 增加 3 项新回归）。证据根 `/private/tmp/b31-v190-1228/I6`（`results.md`、`progress.md` 及日志）。
- **保留边界与回退**：未改前端禁用逻辑、迁移、依赖、共享契约或真实案卷；未触 3090/模型/OCR/外链/金助理；未做 Windows/Linux 实机、真实外置卷/坚果云/断电、桌面人工验收；**仍仅本地，未 push、未合主线、未打 tag、未发布、未重启 3090**。回退可 `git revert` 本次 docs 提交与 `e55e1ba5`（无数据格式/迁移变更）；回退代码将重新暴露旧状态入口绕过缺口，应暂停放行旧入口直至重新修复。
