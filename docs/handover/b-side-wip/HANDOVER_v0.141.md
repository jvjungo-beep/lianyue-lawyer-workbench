# HANDOVER v0.141（2026-12-18）— B 侧 P0/P1 全量验收：真实 37 页案卷、合同真修订、浏览器走查与两道实测修复

> **性质**：验收 + 两处实测缺陷修复发布；9 项 P0/P1 逐项执行，其中可通过本机程序化验收的项目均实际跑通，需要律师决策、Word/WPS 桌面、Windows 主机或 GitHub 凭据的项目明确记为受阻，未虚报完成。
> **基线**：`main @ c399cdc`（v0.140）；本轮分支 `fix/p0-p1-acceptance-v0.141`，代码修复提交 **`7cfbb56`**；本文档/证据/版本记录单独 docs 提交并打 annotated tag `v0.141`。

## 一、一页结论

| 项目 | 状态 | 证据/结论 |
| :--- | :--- | :--- |
| P0-1 模块 6 真实 37 页端到端（真实 PRO 4000 + 真实模型） | **技术候选验收通过；律师语义复核未完成** | 37/37 页 OCR 与锚点；175/175 覆盖账；**75 F / 90 Q / 24 P / 6 R**；0 errors、48 warnings、`partial`；`validate_report.py PASS`；候选未自动封存。见 §2.1 |
| P0-2 合同真实修订 Word/WPS 验收 | **程序化通过；WPS 界面逐项验收受阻** | 复杂合成合同真实跑技能：1 applied + 4 appended、8 risks、3 skipped、5 ins / 1 del / 5 comments；表格/页眉页脚保留；修订版与清洁版最终文本一致；29 项技能测试全过。**WPS 12.1.29182 已安装，但本机桌面 `sessionLocked=true`，未做窗口接受/拒绝验收**。见 §2.2 |
| P0-3 新 UI 浏览器走查 | **通过** | 真实 Chrome 157 headless：合同审查全流程（上传→失败明确→下载→D-D4 二次确认→关联已有/建常法容器→刷新持久化）与事实梳理真实 37 页候选页面均通过，控制台 0 error。见 §2.3 |
| P0-4 真机库迁移与模板治理 | **通过（当前默认库为空可验部分）** | 默认真库迁移已为 0001/0002/0004，dry-run `pending=[]`；隔离真服务生成常法合同后 API/SQLite/文件三处一致；旧 JSON 经真实 GET 回填且原文件未改；注册表 23 份校验 ok。见 §2.4 |
| P0-5 Windows 回归 + 远端推送 | **受阻** | 本机 macOS/arm64、无 Docker/QEMU/远程主机，Windows 未实跑；远端 GitHub 可达但 `git push` 认证失败（无凭据/SSH key），远期为 `688e352`。见 §2.5 |
| P1-6 事实确认/封存/导出 | **现状验证 + 方案产出；未实现** | 真实候选仍 `manifest.finalized=false`、无 `content_review.json`、无 `output/current.json`、无确认导出；新增[确认流程建议](../../architecture/FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md)，待产品/律师拍板，未做假复核。见 §3.1 |
| P1-7 D-D6 / 模块 7 | **受阻（待律师材料/确认）** | 再次清点 zip：218 files、67 官方模板、35 retainer 模板、无律师函；重跑 9 组测试 7 PASS / 2 FAIL（均为 Windows 硬编码路径）；模块 7 仍骨架，无新模板/业务字段。见 §3.2 |
| P1-8 P0-5 模板缺口 | **受阻（待律师确认）** | 现有注册表 23 份且 `verification.ok=true`；关键词清点未含风险告知书/电子送达确认书/常法配套等缺口类型；不擅自补制。见 §3.3 |
| P1-9 许可核查 | **已核查；对外分发受限待确认** | legal-fact 源 zip 与仓内副本均无 LICENSE 文件/许可标识；来源 23 文件哈希一致，移除了 23 个 `scripts/ocr` 文件，3 文件因工作台接入修改；模块 7 zip 有 KAI“不经授权不得……”声明。仅内部验收使用。见 §3.4 |

## 二、P0 逐项结果

### 2.1 P0-1 模块 6 真实 37 页端到端（隔离临时库）

**输入**：用户文档中的原始 PDF `2-2 证据材料(OCR)_副本.pdf`，SHA-256 `ad3e5742309ddb071fd9b96c98661e7eaf5f1feeeefd30981c6a03e7ab7dc41b`，37 页，24,252,717 字节。仅在临时 `CASE_STORAGE_ROOT` 中复制该文件，源文件前后 SHA 一致；真实案卷文本、临时库、全量候选报告均未入库，验收后已删除临时案卷副本。

**真实调用链**：`runFactChronologyForDocument` → `parseDocumentForFactExtraction()`（`forceMineru=true`、`allowVision=false`）→ 工作台 PRO 4000（当前 OCR，一页一任务，`mineruQueue`）→ 37 个页锚点 → skill prepare/import-text → 真实 chat 模型（`law-firm-extranet / qwen3.8-flash`）→ Q/P/F/R/覆盖账 → `validate_facts.py` → `stage_runner.py render`。

**结果**（完整脱敏指标见 [module6-real37-acceptance.json](../v0.141-evidence/module6-real37-acceptance.json)）：

- OCR 方法 `mineru_ocr`，37 页 / 37 锚点，有效文本摘要 `7ff0c5549ad3…53f57`；原 PDF SHA 前后一致。
- 1 个材料、**175 个块**；覆盖账 **175/175 resolved**；**75 条事实、90 条原文摘录、24 个人物、6 条关系、75 个事件投影**。
- `validate_facts.py` exit 0：**0 errors / 48 warnings / partial**；`validate_report.py PASS`。
- 48 条 warnings 分类：时间或排序待核 27、人物身份/角色待核 11、主体待核 10；`partial` 正确保留，未展示为全部核实。
- Q/F 全部 `text_read`；人物 `active=13 / candidate=11`。没有自动生成 `original_checked`。
- **候选发布状态**：`reviewStatus=pending_lawyer`、`confirmedExportAvailable=false`；`manifest.finalized=false`、无 `content_review.json`、无 `output/current.json`（`output/` 下没有起效的 current）。UI/API 均保持未确认状态。
- 实际执行耗时约 599s（含真实 OCR 约 2 分半 + 7 组真实模型调用 + 首次重跑修复）；实际验收命令与过程日志保留在本机 /tmp（不入库）。

**本轮真实验收发现并修复的缺陷**：

1. 首次真实 37 页运行，模型在单个约 2.6 万字符的密集内容块组上输出被 token 上限截断，返回非法 JSON，整个 attempt 作废并最终 failed（本轮另一 2 页合成冒烟无此问题）。
2. `factChronologyWorker.ts` 增加**自适应二分**：仅当解析 JSON 失败且组内块数 >1 时，把失败组二分后重试，不丢弃已成功的其它块；最深 6 层，最终仍失败则保留错误不 render/不标完成。添加 `factChronologyService.test.ts` 的 2 块截断回归（首调非法 JSON，随后两块各一调，结果 2 facts 成功，调用数=3）。
3. 修复后第二次真实 37 页重跑全链路通过（7 组均返回合法 JSON，本次未触发二分；回归测试证明截断触发路径）。**一次真实失败是必要的验收证据，不应抹去。**

**语义质量观察（重要，不等于机器验收失败）**：

- 24 个 P 记录只对应 14 个不同显示名，有 7 组跨内容块同名重复（例如同一公司/同一自然人/同一微信标识分别成 P）；本实现不按姓名、昵称或相似度自动合并人物，候选必须由律师合并/确认。
- 75 条事实中有 8 条陈述以“附言为／回复／表示／涉及”等未完成措辞结尾（多为聊天/回单截取），机器结构校验不会识别这种语义不完整。
- 因此本项只能称“**技术候选验收通过**”，不能称事实已核实、可对外使用或可自动导出；也再次说明 P1-6 的律师确认门禁不可绕过。

### 2.2 P0-2 合同真实修订：程序化验收通过，WPS 桌面验收受阻

输入为合成复杂合同 `复杂格式合成合同.docx`（38KB，标题、中文竖排样式之外的正文粗体 run、1 个付款表、页眉/页脚、多个条款、8 项风险触发），SHA-256 `d8e65631…f93d55`，非真实合同。通过隔离 3190 真服务 `POST /api/contract-reviews` multipart 提交，实际调用 `skills/contract-review-3.4.1/scripts/risk_engine.py --emit-docx`：

- 状态 succeeded；`甲方 / full-fix / 其他协议`；**applied=1、appended=4、risks=8、skipped=3**。
- 解包 redline：`w:ins=5`、`w:del=1`、`w:comment=5`，`trackRevisions` 开启；表格仍为 1 个、页眉/页脚引用均保留；`readback_verified=true`；兼容报告 `wps-word-transitional-v1` package_verified=true。
- clean：同 5 ins / 1 del，无 comments；用技能 `file_parser.parse_any_file` 读取 redline 与 clean **最终可见文本完全一致**（1022 字符），原视图仍保留原句（初视 701 字符），仅被替换的免责条款产生正文差异；原件 SHA 不变。
- 技能自带 `tests.test_wps` + `tests.test_docx_redliner`：**29 tests OK**（本机 bundled Python）。
- 先验失败案例：一次真实 `/tmp` 存储根提交时，由于 Python `Path.resolve()` 把 `/tmp` 展开为 `/private/tmp`，原实现输出边界校验误报 `CONTRACT_OUTPUT_ESCAPE` 422。已修 `contractReviewService.ts` 用 `fs.realpathSync` 比较真实路径；新增路径经符号链接/目录连接的回归测试，修复后上述提交通过。

**未完成项**：本机 WPS Office 12.1.29182 已安装，但 `cua.getCapabilities()` 返回 `sessionLocked=true`、`screenRecording=false`、`systemInput=false`。按桌面使用纪律不能取得或操作 WPS 界面，故**未做**人工打开修订版逐项接受/拒绝、批注面板目视确认；技能自报 `desktop_verified=false` 也如实保留。需要在桌面解锁后才能补做该项。完整记录见 [contract-review-acceptance.json](../v0.141-evidence/contract-review-acceptance.json)。

### 2.3 P0-3 新 UI 浏览器走查（通过）

使用真实 Google Chrome 157 headless + Playwright core，对**隔离服务**（3190 合同临时存储、3191 真实 37 页临时存储）实际点击，不触碰正式案卷；证据 JSON 不含案卷内容：

- **合同审查（3190）**：
  1. TopBar「合同审查」进入独立板块并加载历史；失败记录显示“审查失败，未生成可交付的修订版”，不伪装可交付；
  2. 实际点击下载：修订版 41,412B、清洁版 40,039B、审查底稿 54,018B，建议文件名与 UTF-8 中文名正确；
  3. 点「转正（二次确认）…」打开 `dialog`；选择合成已有案件 `case_d5dcca02`，按钮「确认转正并随案带入文件」后成功显示“已转正”；`page.reload()` 后读取服务端仍显示已转正；
  4. 在文件输入实际选择复杂合成 DOCX，填临时项目名/客户名，点「开始审查并生成真修订版」：真实技能返回成功并显示风险/未执行项/下载入口；
  5. 再打开转正弹窗，明确切到「新建 / 归入常年顾问容器」，填 `合成客户常年法律顾问`，确认后成功；点“已转正 · 打开关联案件”可进入新案；
  6. 服务端复核：case 总数 2（刚建关联目标 + 新常法容器），新容器 `businessCategory='retainer'`；关联已有案件与新常法案件均能通过 `/api/contract-reviews?caseId=…` 查到对应审查记录；浏览器 console/pageerror=0。
- **事实梳理（3191）**：
  1. 进入真实 37 页验收案，点「事实梳理」页签；显示 `partial`、`待律师复核`、`未确认 · 不可导出已确认事实`、`PRO 4000 OCR 37 页 / 37 个物理页锚点`；
  2. 75 事实、90 摘录、24 人物（含候选）、175/175 覆盖账、48 警告均显示；75 个 `仅读有效文本（text_read）` 徽标可见；
  3. 来源定位按页/块/原文显示（`Q... · P27 ... · 块 B...`）；页面无“已确认事实导出”按钮；
  4. 点「刷新」后仍为同一批候选/partial，控制台 0 error。
- 复现脚本在 `.test-tmp/`（本轮验收临时脚本，`.gitignore`，未入库）；截图在本机 `/tmp/lianyue-ui-acceptance/`（仅合成/临时验收数据，不含正式库）。结果见 [contract-review-acceptance.json](../v0.141-evidence/contract-review-acceptance.json) 与 [facts-ui-acceptance.json](../v0.141-evidence/facts-ui-acceptance.json)。

### 2.4 P0-4 真机库迁移与模板治理验收

- 本机正式默认库 `~/LitigationHarnessData/.litigation-harness.db`（3090 服务）已自动应用 **0001 / 0002 / 0004**；`pnpm db:migrate:dry-run` 实际输出 `pending: []`、`applied: []`。默认库当前 `cases=0`，因此没有存量案卷/旧 JSON 可在正式库回填（不造真实数据）。
- 隔离 3190 真服务（临时 CASE_STORAGE_ROOT）：
  - 创建合成律师、对 `case_8539a62c`（`businessCategory='retainer'`）调用真实 `/retainer/generate`（`legal_counsel`）成功；生成 1 个 `01常年法律顾问服务合同.docx`（46,506B）；返回 `recordId=tplgen_1797599903329_4096ea81`；`GET /api/cases/:id/template-generations` 按 id 查回，含模板快照、输入快照、输出文件和 SHA；`.litigation_index/template-generations` **无新 JSON**；SQLite 有 1 行。
  - 再在隔离案卷写入一条旧版 JSON 留痕，重新 `GET`：返回 2 条（旧 id + 新 id），SQLite 自动多出旧行，旧 JSON **字节未改**。
  - 现场 `GET /api/retainer-templates`：registryVersion `retainer-templates-v1`、**23 份**、`verification.ok=true`（无 missing/hashMismatch/unregistered/missingRequiredSlots）。
- 结果见 [template-governance-acceptance.json](../v0.141-evidence/template-governance-acceptance.json)。限制：本机正式库为空，无法替代真实生产库的存量备份/迁移演练；迁移引擎的 VACUUM INTO 备份、失败回滚、幂等由现有测试覆盖，本轮全量测试通过。

### 2.5 P0-5 Windows 回归与远端推送

- 当前主机：`Darwin 27.3.0 arm64`（macOS），无 Docker/QEMU/VirtualBox 等 VM，`remote_list_hosts` 返回空；本轮无法在 Windows 主机执行 `pnpm build`、服务端/Web 测试或 3090 启动。Windows 端状态保持 v0.140 未实跑，不声称通过。需提供 Windows 部署机或远程主机后执行。
- 远端可达（`git ls-remote origin main` 返回 `688e352`），但 `GIT_TERMINAL_PROMPT=0 git push --dry-run origin main` 返回 `fatal: could not read Username for 'https://github.com': terminal prompts disabled`；本机无可用 GitHub 凭据/SSH key。**本地 main 保留提交，远端仍为 `688e352`；具备凭据后执行 `git push origin main --tags`。**
- 本机 3090 已从 v0.141 新构建重启：`/api/health` 返回 `{"ok":true,"storageRoot":"/Users/zhou/LitigationHarnessData","engine":"dsh","model":"qwen3.8-flash"}`；首页资源 `index-Oeq7peDi.js` / `index-Bz_YK_iN.css` 与本机构建一致；`GET /api/contract-reviews`、`GET /api/temp-projects` 200 空列表；默认存储当前 0 案卷，未写入真实验收数据。

## 三、P1 逐项结果

### 3.1 P1-6 事实确认 / 封存 / 导出（方案已出，未实现）

- 通过真实 37 页候选与 API/文件状态核验：本轮候选**没有自动复核/封存/导出**，`manifest.finalized=false`、无 `content_review.json`、无 output current、`confirmedExportAvailable=false`；UI 无已确认导出入口。符合 v0.140 的设计红线。
- 新增 [FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md](../../architecture/FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md)：建议先做“单批律师尽职复核记录+确认封存+确认版导出”，**暂不建 0003 case_facts**，不为确认流程做双真源；列明 API、摘要防陈旧、自署身份边界、审计、partial 导出口径及验收标准。
- **未实现任何确认/封存/导出代码或迁移**，等待是否批准最小版本、复核人身份/自署、单批/全案范围、确认语等拍板。没有伪造 `content_review.json` 或“已确认”事实。

### 3.2 P1-7 D-D6 / 模块 7

- 本机工作区与仓库再次检索：无律师确认的 D-D6 样板/字段清单；`routes/drafting.ts` / `modules/drafting` 仍是骨架 no-op；未新增模块 7 业务代码、模板或 0005 迁移。
- zip 重跑 `tests/run_all_tests.py`：**7/9 组 PASS**；`test_closure.py`、`test_runner_contract.py` 仍因硬编码 Windows 路径 `D:\work station\station2\写文书项目\...` 失败（不是业务断言失败）。
- zip 清点：**218 files；67 官方要素式模板；35 retainer 模板；无律师函命名模板**；程序性文书含 A1 财产保全申请书、A7/A8 延期、D1 管辖异议等候选，但许可/律师确认未完成，不导入为已批准模板。
- 结论：D-D6 仍受阻，不能跑“律师确认后的模块 7 垂直 MVP”；可做的仅是清点/技术可行性（已完成）。详见 [materials-and-licensing-inventory.json](../v0.141-evidence/materials-and-licensing-inventory.json)。

### 3.3 P1-8 P0-5 模板缺口

- 现场注册表 23 份校验通过；对附件/角色/文件名检索未出现风险告知书、电子送达/地址确认、常法配套、公司委托补充、刑事被害人代理等缺口的匹配模板（见现场报告）。
- `DECISION_BRIEF_v0.135` 明确 P0-5 清单/优先级/样板需律师确认；本轮未擅自新增模板、未改冻结模板注册表、未降低校验。
- 结论：P0-5 受阻待律师材料，不能跑“补齐后模板生成”；现有 23 模板真实生成/查询/留痕验收已通过（§2.4）。

### 3.4 P1-9 许可与来源

- `legal-fact-chronology` 源 zip/仓库副本：**未发现 LICENSE/COPYING/NOTICE 文件、SPDX 标识或授权声明**。对源 49 文件与仓内 28 文件做哈希：**23 文件一致**；23 个 `scripts/ocr/*` 文件移除；3 个文件按工作台适配修改（`SKILL.md`、`references/ocr-workflow.md`、`tests/test_workflow.py`）；新增 `INTEGRATION.md`、`VENDORED.md`；无 `__pycache__`/`.pyc`。
- 模块 7 zip：无独立 license 文件；`SKILL.md` 在 KAI 运行时依赖处明确“未经授权不得修改、改编或二次分发”。
- 结论：内部验收可用；**对外再分发/商业发布前需权利人确认**，本轮不改变许可、不整包引入模块 7 zip。

## 四、本轮代码/测试改动

1. `apps/server/src/modules/contractReview/contractReviewService.ts`：输出边界校验用 `fs.realpathSync` 比较真实路径（修复 macOS `/tmp` 符号链接导致合法修订版误报 `CONTRACT_OUTPUT_ESCAPE`）。
2. `apps/server/src/factChronologyWorker.ts`：新增 JSON 解析失败的自适应二分块重试，保留已成功块，最深 6 层；不放松 JSON 合法性、不降低校验标准。
3. 测试：
   - `contractReviewService.test.ts` 新增真实路径经目录连接/符号链接的回归（修复前会误拒，现过）；
   - `factChronologyService.test.ts` 新增 2 块模型首调非法 JSON、随后各调一次成功、模型调用数=3 的回归。
4. 文档：本文档、新增确认流程建议、`v0.141-evidence/` 四份脱敏 JSON；随后同步交接索引、README、CHANGELOG、AGENTS 至 v0.141。
5. 未改：生产业务契约/迁移编号/来源红线和安全策略；真实案卷/密钥/临时库不入库；未新增依赖。

## 五、测试与构建（v0.141）

| 项目 | 结果 |
| :--- | :--- |
| 四包构建 `pnpm build` | **exit 0**（本轮代码修复后实际执行；Web 构建资产与 v0.140 同名构建） |
| 服务端全量（macOS） | **601 / 601 pass**（新增 2 条回归；0 fail / 0 skip） |
| Web 全量 | **117 / 117 pass** |
| Legal MCP | **4 / 4 pass** |
| Python 委托生成器 + 执行计算 | **140 tests OK** + Node 执行计算 **1/1 pass**（与 v0.140 同，本机重跑） |
| 合同技能 `tests.test_wps` + `tests.test_docx_redliner` | **29 tests OK** |
| 模块 7 zip 回归 | 7/9 groups PASS；2 组因 Windows 路径（非业务）失败 |
| 真实 37 页模块 6 | 见 §2.1：候选结构通过，0 errors / partial，律师语义复核未完成 |
| 依赖/锁文件 | 未改 `pnpm-lock.yaml`，未新增依赖 |
| 正式默认库迁移 dry-run | pending=[]；已应用 0001/0002/0004 |

与 v0.140 的差异/更正：v0.140 写“未在真实 37 页上跑”，本轮已补跑并取得上述真实结果；v0.140 记录测试 599/599，本轮因新增 2 条回归为 601/601。v0.140 报告里的“界面验收未做”仅部分推进：Chrome headless 通过，WPS 桌面仍因会话锁定未做。

## 六、受阻与下一步（按可解除顺序）

1. **解除本机桌面锁定**（目前 `sessionLocked=true`）：在 WPS 中打开本机隔离验收的修订版/清洁版，逐项接受/拒绝并确认批注可见；或由律师在其 Word/WPS 环境确认。当前所有自动化能做的包级/回读检查已完成，剩余是界面级验收。
2. **提供 GitHub 凭据**：执行 `git push origin main --tags`；本地 main 当前将包含新 commit 与 tag v0.141（远端仍 `688e352`）。
3. **提供 Windows 主机/远程或确认可由 Windows 同事执行**：跑 v0.141 Windows `pnpm build`、`pnpm test:all`、3090 健康；本机无法替代。
4. **律师复核真实候选**：确认/处理 24 P 的 7 组同名重复、8 条不完整陈述和 48 项 warnings；决定 P1-6 是否按建议实现“单批复核+封存+导出”（不建 0003），确认 partial 导出与自署身份口径。
5. **D-D6 / P0-5 材料**：律师确认首批模块 7 文书样板/字段、P0-5 缺哪些模板及样板后才制作；对外再分发前完成 provenance 许可确认。

## 七、证据与入口

- 脱敏证据：[模块6真实37页](../v0.141-evidence/module6-real37-acceptance.json) · [合同真修订/OOXML](../v0.141-evidence/contract-review-acceptance.json) · [事实 UI](../v0.141-evidence/facts-ui-acceptance.json) · [模板治理](../v0.141-evidence/template-governance-acceptance.json) · [D-D6/P0-5/许可](../v0.141-evidence/materials-and-licensing-inventory.json)
- 方案：[事实确认/封存/导出建议](../../architecture/FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md)
- 前序：[v0.140 交接](HANDOVER_v0.140.md) · [v0.139 B 端计划](../../architecture/B_NEXT_WORK_PLAN_v0.139.md) · [legal-fact 接入说明](../../../skills/legal-fact-chronology/INTEGRATION.md)
- 本轮代码提交：`7cfbb56`（`v0.141 fix: 修复真实路径合同输出误判与事实长输出JSON截断`）。本地 docs/tag v0.141；远端推送状态见 §2.5。
