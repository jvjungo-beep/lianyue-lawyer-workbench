# HANDOVER WIP（2026-12-20）— B 侧 v0.139–v0.147 修复、阶段 2/3 口径落地与 P0-5 风险告知书

> **⚠️ 已整合（2026-12-21）**：本文档是**整合前** WIP 分支的快照。现已合并到 `integration/b-side-on-v0.147` @ `f3a8e06`（第一父为远端 v0.147 `b566914`，第二父为 `113290b`）；冲突解决、整合后验证见 [HANDOVER_INTEGRATION_2026-12-21.md](HANDOVER_INTEGRATION_2026-12-21.md)，B 侧旧 v0.139–v0.147 交接存档见 [b-side-wip/README.md](b-side-wip/README.md)。下文的分支/HEAD/未合并等描述均为整合前状态。

> **性质：未验收 WIP 草稿交接，不是正式发布版本。** 当前分支 `wip/b-side-v0.139-v0.147`，代码/验证基线提交 **`30c652e`**（其后仅有本交接/版本说明纯文档提交，最新提交见 `git log`）；本地 `main` = `688e352`（v0.138），**2026-12-20 23:1x fetch 实测远端 `origin/main` 已前进到 `b566914`（较 688e352 +24 个提交，见 §十一）**。**未合并 main、未推送、未打正式 tag、未删除任何 tag/分支/数据、未重启 3090、未触碰默认库/真实案卷/API Key。**
> 正式版本号、草稿 tag（v0.139–v0.147）处置、合并/推送与 3090 重启，全部留待用户明确“验收通过、可以发布”后按阶段 4 执行。
> 日期：2026-12-20（Asia/Hong_Kong，最后核对 22:4x）。本文件在 WIP 分支，供下一位接手者不依赖聊天记录即可继续。

## 一、背景与用户决定

- 用户指出 B 侧 v0.139–v0.147 尚未修改好、未经验收，不能先推送；已按用户确认将全部草稿隔离到本地 WIP 分支，本地 `main` 回到 `origin/main`（v0.138），并做本地 bundle 备份（未上传/未推送）。
- 用户决定：**外部网上 skill 暂不套用，先修 B 侧问题**；不引入 `legal-writing`、`retainer-offline (3)`、`lawyer-archiving` 等外部/所内素材，不新增功能/字段/路由/迁移/依赖（DEC-01 A）。
- 用户已拍板 **DEC-01/04/05/11/12/31/32/33/34/36 全部按推荐**（DEC-04 B，其余 A）；用户已确认 P0-5《诉讼风险告知书》：认可的最终条款、来源为律所历史文件、委托人姓名/签署日期不需自动填充。P0-5 其他缺口模板仍仅保留提示（不补制、不催、不用外部模板）。
- 阶段 0（基线）、阶段 1（不依赖拍板的修复与合成走查）、G-08 只读核查、P0-5 风险告知书模板、10 项 DEC 落地与复核补丁均已完成；真实验收（阶段 3）仍缺真实材料/律师时间。

## 二、分支与提交清单（自 `4b4d4e3` 起 12 个实现/口径 WIP 提交）

| 提交 | 任务 | 内容 |
| :--- | :--- | :--- |
| `3f78953` | M6-T07 | 事实复核清单 key 由 `@litigation/shared` 派生；新增 TS/Python 治理常量一致性测试 |
| `6233238` | M6-T10（核心） | 移除未启用的 OCR 质量路由函数/类型及相关死测试；`ocrQuality.ts` 只保留 `buildAnchoredOcrText`；删 `normalizeUnexpected` |
| `15f5e84` | G-04 | 更正 `INTEGRATION.md`、`SKILL_MECHANISM_REUSE_v0.145.md`、`scripts/external-eval/README.md` 口径（质量路由未启用/固定强制 OCR；merge 未接线；benchmark 是快照等） |
| `26ddd3f` | G-03 | 新增 `scripts/acceptance/`：参数化 `ui-contract-flow.mjs`、`ui-facts-flow.mjs`、`mod6-real-37-acceptance.ts`、夹具生成器与 README |
| `dc9a9b5` | G-03/证据 | 两个 UI 脚本支持 `LEDGER_ROOT` 初始化隔离服务；新增 `docs/acceptance/2026-12-20/` 脱敏走查报告 |
| `f776496` | G-08 | 常规案内 Agent 技能发现范围只读核查：默认根不含仓库 `skills/`，仅微信主 Agent 显式注入（见 `docs/acceptance/2026-12-20/g08-skill-discovery-audit.md`） |
| `958e6b8` | P0-5 部分 | 落地用户确认的 `06诉讼风险告知书.docx` 固定模板：四个民事分支、无占位符、注册表 23→27、新 kind `litigation_risk_notice`、shared/generate.py/SKILL/测试同步 |
| `93842fa` | DEC-04 B | 微信主 Agent 技能白名单：只注入 `wechat-case-evidence`、`wechat-court-document`、`wechat-team-todo` 三个目录 + `localSkillDirs`，不再注入整个 `skills/`；补测试 |
| `3eabde7` | DEC-31/32 A | 事实确认版 JSON `review` 增加自署字段、Markdown 开头加复核声明；新增 partial 复核/封存/导出保留 warnings 的回归测试 |
| `0b8b591` | DEC-11/12 A | 合同审查界面固定 full-fix 唯一提交/partial 仅历史回读文案；skipped 主区域提示“需律师逐条人工处理”；测试断言 `skipped`/`skipped_json` 持久化 |
| `67a278b` | DEC-01/05/33/34/36 | 文档口径：冻结规则、VENDORED 内部使用/不分发、事实接入说明（单批/不建 0003/每次新 OCR）、落地记录 |
| `30c652e` | 复核补丁 | README 补 DEC-05 内部使用边界；G-08/验收 README/复用台账去除滞后“待拍板”表述 |

- 本地 `main` = `688e352`，未改动；**fetch 实测远端 `origin/main` = `b566914`（+24 个提交，见 §十一更正）**。本地草稿 tag v0.139–v0.147 未移动/删除；**远端已有同名 v0.139–v0.147 正式 tag，对象与本地不同（见 §十一）**。
- 备份：现有 `未验收草稿本地备份_2026-12-20/lianyue-workbench-wip-stage1-2026-12-20.bundle`（SHA-256 `43667f89…7b4bc265c`）只到 `dc9a9b5`，**不含 `f776496`、`958e6b8` 及之后的 5 个提交**；旧 bundle 未覆盖。2026-12-20 23:05 已新生成完整 WIP bundle `lianyue-workbench-wip-full-2026-12-20.bundle`（含 `90bfdc4` 及本次备份补记的文档提交；refs/SHA-256 见工作区 `后续需办事项_2026-12-19/08_执行记录_2026-12-20.md` 第七节），旧包均未覆盖。仍需用户复制到第二存储（MAT-01 剩余）。

## 三、已完成工作与决策落地

### 3.1 阶段 0/1（基线 + 无依赖修复）

- 阶段 0 基线：`pnpm build` exit 0；`pnpm test:all` 611/117/4/140+1/module7 PASS（原始日志在工作区 `后续需办事项_2026-12-19/阶段0_基线日志/`）。
- 阶段 1：M6-T07、M6-T10 核心、G-04、G-03 及合成 UI 走查证据。合同审查合成走查 9 项通过（三件下载、转正二次确认、刷新保持、重新上传成功、新建常法、控制台 0 error）；事实梳理合成走查 4 项通过（页签、面板加载、打开原件核对 P1 跳转真实页码、刷新保持，控制台 0 error）。详见 [docs/acceptance/2026-12-20/README.md](../../docs/acceptance/2026-12-20/README.md)（仓内）。
- 阶段 1 未做清理项（留以后，不与修复混做）：重复 `raw-ocr` 文件合并、常量元数据/DTO 冗余字段、`report_json` 列（**不为删列开迁移**）、`test:module7` 去留、`raw` 等外部低价值清理。

### 3.2 G-08 核查（`f776496`）

- 已安装 DSH 0.2.2-rc.5 的 `skill-filesystem` 默认根：项目根 `.dsh/skills`、`.agents/skills` + 用户 `<DSH_HOME>/skills`、`<DSH_AGENTS_HOME 或 ~/.agents>/skills` + 可选 bundled；**不包含仓库顶层 `skills/`**。
- `buildLegalPatchYaml`/`buildMinimalDshPatch`/`buildTodosLogsPatchYaml` 未配置 `customSkillDirs`；`buildWechatPatchYaml` 是唯一注入仓库 `skills/` 的地方。隔离探针：默认根发现 0 个，整仓 `skills/` 发现 17 个；结论与后续 DEC-04 白名单一致。详见 [g08-skill-discovery-audit.md](../../docs/acceptance/2026-12-20/g08-skill-discovery-audit.md)。

### 3.3 P0-5《诉讼风险告知书》模板（`958e6b8`）

- 用户提供全文并确认最终条款/律所历史文件/签章与日期不自动填充；逐字保留为静态模板 `06诉讼风险告知书.docx`（sha256 `73bcd82f…2c0508a`，38,178 B），A4 版式；`requiredSlots: []`，无 `{{...}}` 占位符，签署栏/日期线下手签。
- 放入四个民事分支 `个人-固定`、`个人-半风险`、`公司-固定`、`公司-半风险`（各一份同一字节）；`刑事`/`常年法律顾问` 不含。注册表 23→27 条；新 kind `litigation_risk_notice`、role `诉讼风险告知书`；shared 类型、Python 生成器、SKILL.md 与服务端/Python 测试同步。
- 未做：WPS/Word 目视版式验收（待桌面/律师时间）；真实案卷未用；其他 P0-5 缺口仍只留提示。详见 [p05-litigation-risk-notice-template.md](../../docs/acceptance/2026-12-20/p05-litigation-risk-notice-template.md)。

### 3.4 阶段 2/3 拍板落地（`93842fa`、`3eabde7`、`0b8b591`、`67a278b`）

| 决策 | 批准 | 已落地内容 |
| :--- | :--- | :--- |
| DEC-01 | A | 冻结新增功能直到真实验收；本批无新功能/路由/迁移/依赖；仅测试/文案/文档与用户明确确认的模板补制 |
| DEC-04 | B | `dshBridge.ts` 新增 `WECHAT_VERIFIED_SKILL_NAMES`（`wechat-case-evidence`、`wechat-court-document`、`wechat-team-todo`）；`buildWechatPatchYaml` 只注入这三个技能目录 + `localSkillDirs`；测试断言未验收技能不注入。**实际补丁经隔离 DSH 发现探针只发现这 3 个技能**。未做真实微信模型会话冒烟 |
| DEC-05 | A | `skills/legal-fact-chronology/VENDORED.md`、module7 vendor `VENDORED.md` 与根 `README.md` 明确仅内部使用/参考、不对外分发，保留上游署名；未改许可文本、未删文件 |
| DEC-11 | A | 行为保持只允许 full-fix（partial 提交 400 且不建临时项目原测试保留）；界面文案标明 partial 仅历史回读、full-fix 唯一可提交 |
| DEC-12 | A | 界面主结果区新增 skipped amber 提示与展开标题“需律师逐条人工处理”；测试断言 skipped 数组与 `skipped_json` 持久化；不改 D-D3 门禁 |
| DEC-31 | A | 导出 JSON `review` 增加 `attestation: 'self_attested_local'`、`identityVerified: false`；Markdown 开头加复核声明（复核人/时间/非身份认证）；UI 原已有自署提示；测试覆盖；不建账号体系 |
| DEC-32 | A | 行为保持允许 partial 复核/封存/导出；新增测试构造 partial 候选→复核→封存→导出，断言仍为 partial、JSON 保留 warnings/空 errors、Markdown 保留待核提示 |
| DEC-33 | A | 文档明确首版单批、`merge_case_facts.py` 未接线、不提供 API/界面，多批人工对照 |
| DEC-34 | A | 文档明确不建 `0003 case_facts`、0003 保留不挪用、模块 7 以后只读已封存确认版 JSON（摘要一致） |
| DEC-36 | A | 文档明确每次提炼重新 PRO 4000 OCR、`.ocr-cache` 未用于 PDF OCR 缓存、记录 37 页耗时量级 |

详见 [docs/acceptance/2026-12-20/decisions-2026-12-20.md](../../docs/acceptance/2026-12-20/decisions-2026-12-20.md)。

## 四、修改文件与接口清单

- **共享类型**：`packages/shared/src/types.ts` 的 `RETAINER_DOCUMENT_KINDS` 新增 `litigation_risk_notice`（无其他接口变更）。
- **服务端**：
  - `apps/server/src/dshBridge.ts`：新增导出常量 `WECHAT_VERIFIED_SKILL_NAMES`；`buildWechatPatchYaml` 白名单注入。
  - `apps/server/src/factChronologyReviewService.ts`：确认版 JSON review 自署字段；Markdown 复核声明头。
  - `apps/server/assets/templates/registry.json`：23→27 条，新增 4 条风险告知书；`apps/server/vendor/litigation-retainer-generator/assets/templates/{个人-固定,个人-半风险,公司-固定,公司-半风险}/06诉讼风险告知书.docx`；`generate.py`、`SKILL.md`、相关测试同步。
  - 测试：`apps/server/src/tests/` 下 `factChronologyService.test.ts`、`wechatAgentRuntime.test.ts`、`contractReviewService.test.ts`、`templateGovernance.test.ts`、`retainerGeneration.test.ts`、`retainerLawyersKinglex.test.ts`；vendor Python `tests/test_generate.py`、`tests/test_contract_extension.py`。
- **前端**：`apps/web/src/components/ContractReviewView.tsx` 仅文案/提示调整，无新接口/依赖。
- **文档**：`README.md`、`docs/acceptance/2026-12-20/{README.md,g08-skill-discovery-audit.md,p05-litigation-risk-notice-template.md,decisions-2026-12-20.md}`、`docs/architecture/SKILL_MECHANISM_REUSE_v0.145.md`、`skills/legal-fact-chronology/{INTEGRATION.md,VENDORED.md}`、`apps/server/vendor/element-complaint-pipeline/VENDORED.md`、本交接与版本说明。
- **未改**：无新迁移/新表/新依赖、无迁移编辑、无默认库/真实案卷/API Key、无新外部技能入库、无 3090 重启。

## 五、验证与门禁

- 环境：官方 Node `v24.22.3`（`/private/tmp/ly-node/node-v24.22.3-darwin-arm64/bin/node`）、pnpm 11.28.5（`/tmp/dsh-bin/pnpm` wrapper，缺失时按下方命令重建）、DSH Python 3.12.14；不可用 DSH bundled Node 构建（Rollup 签名问题，环境问题未改依赖）。
- 最终 WIP HEAD `30c652e` 重跑：`pnpm build` **exit 0**；`pnpm test:all` **exit 0**：服务端 **613/613**、Web **117/117**、MCP **4/4**、Python **141 tests OK** + 执行计算 Node **1/1**、module7 **RESULT: PASS**。日志：工作区 `后续需办事项_2026-12-19/DEC落地_日志/decisions-audit-{build,test-all}.log`。
- 定向/探针证据：最终 `factChronologyService.test.ts` partial 用例通过；`wechatAgentRuntime.test.ts` 白名单断言通过；实际 `buildWechatPatchYaml` 输出的 `customSkillDirs` 经隔离 `FileSystemSkillProvider.list()` 只发现 3 个白名单技能，无 `legal-fact-chronology`；P0-5 注册表 hash/文本/生成测试通过。
- 合成 UI 走查证据（阶段 1，隔离服务/合成夹具）：合同 9 项、事实 4 项全过、console 0 error；新加的 skipped amber 提示未重新做浏览器级走查（无 Web DOM 测试框架，仅构建+服务端断言）。
- 环境重建命令：
  ```sh
  mkdir -p /tmp/dsh-bin
  printf '#!/bin/sh\nexec /private/tmp/ly-node/node-v24.22.3-darwin-arm64/bin/node /Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs "$@"\n' > /tmp/dsh-bin/pnpm
  chmod +x /tmp/dsh-bin/pnpm
  export PATH="/tmp/dsh-bin:/private/tmp/ly-node/node-v24.22.3-darwin-arm64/bin:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH"
  pnpm build && pnpm test:all
  ```

## 六、未完成 / 未验证 / 风险

- **真实业务验收仍未做**（阶段 3）：MAT-02 真实/脱敏复杂合同 `.docx` 在 Word/WPS 逐项接受/拒绝与版式；MAT-03 真实 37 页 PDF 在 v0.142 新门禁下重跑；MAT-04 律师真实 `review→finalize→export` 复核/封存/导出；MAT-05/06 D-D6/P0-5 其他缺口样板；MAT-07 `retainer-offline 3.4.1` 版本差/许可/律师审阅；MAT-08 真实库副本；MAT-09 Windows 真机。
- **真实微信发现/对话冒烟未做**：白名单按当前微信运行时 prompt/调用点确定为 3 个专用技能，未验证真实微信模型会话；若还需其他已验证技能，需补入 `WECHAT_VERIFIED_SKILL_NAMES` 再测试。白名单只限制 DSH 技能发现，不改变微信 Agent `danger-full-access` 工具权限。
- **新 skipped UI 提示未浏览器走查**；风险告知书模板未在 WPS/Word 目视验收（只有 DOCX 结构/文本回读）。
- **外部素材仅参考未入库**：`legal-writing.zip`（无许可、测试不自洽）、`retainer-offline (3).zip`（3.4.1、与旧记录 3.4.2 有版本差、无顶层许可）、`lawyer-archiving`（A 侧/模块 8 参考）均未复制/执行/入库；继续等待许可/决策。
- **未拍板事项**：DEC-13/21/22/35/41/42/43 等；P0-5 其他缺口模板仍只留提示；`test:module7` 去留等 G-07 未定。
- **备份状态**：2026-12-20 23:05 已新生成完整 WIP bundle（含 `90bfdc4` 与本次备份补记的文档提交），旧 stage1/初始包均未覆盖；**仍缺**：把最新完整 bundle 复制到第二存储（MAT-01 剩余）。
- 草稿 tag v0.139–v0.147 仍本地指向 WIP 链草稿提交；正式发布前需用户定正式版本号/草稿 tag 处置（删除/重打需用户确认）。

## 七、下一步（接手顺序）

1. **先核对仓库状态**：`git status -sb`、`git rev-parse HEAD main origin/main`，确认仍在 `wip/b-side-v0.139-v0.147`（代码基线 `30c652e`，最新提交见 `git log`）；本地 `main` = `688e352`。**`origin/main` 已 fetch 为 `b566914`，不再是 688e352——先读 §十一。**
2. **不要推送/合并/打正式 tag/删 tag/分支/数据**，除非用户明确说“验收通过，可以发布”。
3. **需要用户提供**：MAT-02/03/04 等真实材料与律师时间；MAT-01 剩余把最新 `lianyue-workbench-wip-full-2026-12-20.bundle` 复制到第二存储（无需重新生成；旧包不覆盖）。
4. **需要用户拍板**：DEC-13/21/22/35/41/42/43 等（按 `06_待用户拍板事项与SPEC.md`）；P0-5 其他缺口是否补制（当前仍只提示）；正式版本号与草稿 tag 处置。
5. **真实/人工验收建议**：
   - 在隔离 `CASE_STORAGE_ROOT` 环境用真实/脱敏合同走 M4-T01 Word/WPS；
   - 用真实 37 页 PDF 走 M6-T01 新门禁重跑并在 UI/律师实际 `review→finalize→export` 检查 self-attested 声明/partial warnings；
   - 打开 `06诉讼风险告知书.docx` 在 WPS/Word 目视版式并确认本所最终使用；
   - 真实微信会话确认 3 个白名单技能可发现、未验收技能不暴露；
   - 若发现缺陷，先在 WIP 小复现/测试再修，修后 `pnpm build` + `pnpm test:all` 并小步提交（官方 Node）。
6. **阶段 4（只有验收通过后）**：合并 WIP 到本地 main → 用户定正式版本号与草稿 tag 处置 → 更新 README/CHANGELOG/AGENTS/交接/版本说明 → annotated tag → 按授权推送 → 如代码改动重启 3090 并核对 `/api/health` 与首页资源。

## 八、关键入口

- 仓内决策/落地记录：[docs/acceptance/2026-12-20/decisions-2026-12-20.md](../../docs/acceptance/2026-12-20/decisions-2026-12-20.md)、[p05-litigation-risk-notice-template.md](../../docs/acceptance/2026-12-20/p05-litigation-risk-notice-template.md)、[g08-skill-discovery-audit.md](../../docs/acceptance/2026-12-20/g08-skill-discovery-audit.md)。
- 版本说明：[VERSION_NOTES_WIP_2026-12-20.md](VERSION_NOTES_WIP_2026-12-20.md)。
- 工作区文档（仓库外）：`后续需办事项_2026-12-19/`（00 总清单、06 DEC/SPEC、07 材料、09 路线、10 阶段0-1记录、11 G08、13 P0-5、14 DEC 落地记录、阶段日志）；`新对话交接_2026-12-20.md`。
- 技能接入/边界：[skills/legal-fact-chronology/INTEGRATION.md](../../skills/legal-fact-chronology/INTEGRATION.md)、[skills/legal-fact-chronology/VENDORED.md](../../skills/legal-fact-chronology/VENDORED.md)、[apps/server/vendor/element-complaint-pipeline/VENDORED.md](../../apps/server/vendor/element-complaint-pipeline/VENDORED.md)。
- 本地备份目录：`/Users/zhou/Downloads/ds workstation/lianyue workstation/未验收草稿本地备份_2026-12-20/`。

## 九、红线（务必保持）

- 未获用户明确“验收通过”前：不 `git push`、不合并 `main`、不打正式 tag/版本、不删 tag/分支/数据。
- 不套用/不复制外部技能与所内模板；不碰坚果云、默认库/真实案卷/API Key；测试只用隔离 `CASE_STORAGE_ROOT`。
- 不新增功能/依赖/迁移，不修改已应用迁移 0001/0002/0004，`0003` 仍预留；如用户要新功能另开阶段并经拍板。
- 删除/覆盖类动作必须用户二次确认；`present`/报告如实区分合成测试与真实验收。

## 十、2026-12-20 23:05 备份补记

- 为补齐此前“stage1 bundle 只到 `dc9a9b5`”的缺口，已从当时的 WIP HEAD（`173ac08`）另存完整 bundle：`未验收草稿本地备份_2026-12-20/lianyue-workbench-wip-full-2026-12-20.bundle`；`git bundle verify` 通过、含 `refs/heads/wip/b-side-v0.139-v0.147` 与 `refs/heads/main`=688e352。SHA-256 与 refs 明细见工作区 `后续需办事项_2026-12-19/08_执行记录_2026-12-20.md` 第七节。
- 旧 bundle（初始、stage1）全部保留、未覆盖；本次只新增备份文件与更新本交接/版本说明/工作区记录，不改代码、不推送、不合并 main、不动 tag、不重启 3090。

## 十一、远端实测更正（2026-12-20 23:1x）

- `git ls-remote origin` 显示远端 `refs/heads/main` = `b566914cb1db25366318d1512e43d8a3a9d01680`，远端 `refs/tags/v0.147` = `ed7cffc…`（annotated tag，peeled `2a30523…`）；此前记录的 `origin/main = 688e352` 只是**未 fetch 的旧 remote-tracking 值**，不是远端实际状态。
- 只读执行 `git fetch --no-tags origin refs/heads/main` 后：`origin/main` = `b566914`；`merge-base(HEAD, origin/main)` = `688e352`；`HEAD...origin/main` 当时（`173ac08`）= **37 / 24**。远端 24 个提交是另一条 v0.139–v0.147 正式发布链（首页 V3/V5 重构、待办聊天与上诉期提醒、微信法院文书召回等，及 PR #9 模块 7 律师函起草），**不包含在本地 WIP 分支**；本地 B 侧 WIP 也不在远端。
- 本地 WIP 与远端两侧改动的文件有 **20 个重叠**（含 `apps/server/src/dshBridge.ts`、`packages/shared/src/types.ts`、`apps/web/src/App.tsx`、`README.md`、`docs/handover/*` 等）。阶段 4 前必须先把 WIP 与最新远端 `main` 合并/变基并逐项解决冲突、重跑全量门禁；**不能直接 fast-forward，也严禁 force push**。
- **远端已有同名正式 tag `v0.139`–`v0.147`**，与本地草稿 tag 指向不同对象；本地同名草稿 tag 不能 `git push --tags`（会被拒绝/需 force，禁止）。验收通过后正式版本号需用户重新确定（建议新版本号 ≥ v0.148）；删除/移动本地草稿 tag 仍需用户二次确认。
- 本轮未推送、未合并、未移动/删除任何 tag；`git fetch` 只更新本地 remote-tracking ref 与对象库，不改工作树、不改本地 `main`/WIP 分支。最新完整 bundle 与 SHA-256 见工作区 `08_执行记录_2026-12-20.md`。
