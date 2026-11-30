# v0.47 交接文档：一键生成委托手续（律师名册+职务模板扩展）与金助理一键立案（准备单+台账+托管浏览器自动登录）

> **基准版本**：`v0.46`
> **完成时间**：2026-11-29（同日完成既有案件只读联调与两处归档结构修复；当事人信息已在 v0.48 工作树中脱敏）

---

## 一、本轮改动目标与设计思路

用户需求：三步立案向导——① 建立案件（含目录骨架）→ ② 勾选律师一键生成委托手续 → ③ 金助理一键立案。核心约束与决策：

1. **委托手续生成采用 skill 确定性引擎**（vendor 引入 `litigation-retainer-generator` v8），`python-docx` 模板变量替换 + JSON 契约（`--quiet --result-file`），不走 LLM 编排，版式 100% 保真。
2. **律师职务扩展**：v8 模板律师槽位只有姓名/手机号，硬编码「律 师」。经逐份核实，10 份文书的职务必须支持「律师/实习律师」两选项——用 run 感知脚本（段落拼接 + 偏射映射回写 + OOXML 结构指纹校验）把硬编码「律 师」替换为 `{{LAWYER_1_TITLE}}/{{LAWYER_2_TITLE}}`，`generate.py` 增加 `--lawyer-1-title/--lawyer-2-title`（三处 params 装配点 + argparse + 采集表别名）。**工作单位是模板常量「广东连越（深圳）律师事务所」，名册不存该字段**。
3. **金助理提交通道**（kinglex-api-connect skill 实测铁律唯一确定）：阿里云 WAF 只认真实浏览器会话（Cookie 外调必被拦）+ 证书需忽略 + Vue2/ElementUI SPA 与旧版 `.action` 页面 iframe 并行。**方案 = 服务端 playwright-core 驱动本机 Chrome 长驻托管浏览器**，写操作走真实页面，读操作走页面上下文内 `fetch`（只读契约见 skill 第 5 节）。
4. **合规纪律**（用户确认红线归属后仍保留的工程闸门）：准备单 → 预检（真实利益冲突检索/查重）→ 集中确认卡（「确认不是群体性案件」须承办人本人勾选）→ 批准指纹 → save_case → confirm-final-form → confirm-route → submit_case → verify，全程 `application_channel.py` 本地台账（run_dir 在 caseStorageRoot `.kinglex-runs/`，不入仓库不入日志）。
5. **自动登录架构**（联调中根治「反复要人工登录」）：账号密码存 `~/.kinglex-workbench/credentials.json`（0600、本机非同步目录，绝不入仓库/坚果云/日志），会话 301 时自动填表重登；**单一长驻浏览器开放 CDP 端口（默认 9223）**，外部自动化脚本一律 `connectOverCDP` 复用同一实例，绝不另开窗口。曾出现 profile 落在 repo 与坚果云的残留，已删除并补 `.gitignore`。
6. **归档结构（第二轮修复，用户指出两处错误）**：
   - 取消自创的 `01_基础信息与代理手续/委托手续/批次X/` 嵌套；默认归档进骨架既有 **`01_基础信息与代理手续/01_委托合同与授权委托书/`**（其职责即委托代理合同、授权委托书、律所公函），文件平铺，同名自动加 `（2）` 后缀绝不覆盖；
   - **保存位置必须可选拍板**：向导步骤① 增加案件文件夹位置选择（跟不同律师合作放不同坚果云同步文件夹），步骤② 增加委托手续保存位置选择（可换任意文件夹；案卷外不登记进索引）。

## 二、修改/新增文件清单

| 模块 | 文件 | 说明 |
| :--- | :--- | :--- |
| vendor | `apps/server/vendor/litigation-retainer-generator/`（generate.py + 23 份模板 + scripts + tests） | 委托手续生成器（含 v0.47 的职务占位符模板与脚本 `scripts/add_title_placeholders.py`） |
| vendor | `apps/server/vendor/kinglex/`（application_channel.py + case-filing/seal/risk-review 模板） | 金助理本地台账脚本（无网络能力）与准备单模板 |
| 共享类型 | `packages/shared/src/types.ts` | `LawyerProfile/LawyerTitle`、`RetainerGenerateRequest/Result`（含 `targetDir`）、金助理准备单/闸门/回执/会话类型 |
| 服务端 | `lawyerService.ts`（新增）、`db.ts`（lawyers 表）、`retainerService.ts`（新增）、`kinglexService.ts`（新增）、`kinglexBrowser.ts`（新增）、`caseManager.ts`（createNewCase 支持 `parentDir`）、`index.ts`（16 个新路由） | 名册 CRUD、生成编排（临时目录生成→验收→拷入→索引登记）、准备单映射+台账驱动、托管浏览器会话+自动登录+冲突检索+查重+hook 捕获 |
| 前端 | `CaseIntakeWizard.tsx`（新增，三步向导）、`LawyerRosterPanel.tsx`（新增）、`SettingsModal.tsx`（新增「委托手续档案」Tab）、`App.tsx`/`api.ts`/`CaseCardGrid` 接线 | 概况区入口 → 向导；名册管理；位置选择器复用 FolderPickerDialog |
| 测试 | `apps/server/src/tests/retainerLawyersKinglex.test.ts`（新增 3 项） | 名册 CRUD+默认主办唯一性；生成平铺进骨架子目录+自选目录+红线断言；金助理准备单→批准→回执全链路（无网络） |
| 依赖 | `apps/server/package.json`（playwright-core 1.58.2）、pnpm-lock.yaml | 连接本机 Chrome，不下载 Chromium |
| 探测脚本 | `apps/server/scripts/kg-form-probe.mts`、`kg-dump-cat.mts`、`kg-fetch-case.mts` | CDP 只读探测/取数工具（无密钥） |

## 三、新增 / 变更接口

- 律师名册：`GET/POST /api/lawyers`、`PATCH/DELETE /api/lawyers/:id`
- 委托手续：`POST /api/cases/:caseId/retainer/generate`（body 含 `lawyerIds[]`、案件六要素、`targetDir?`）
- 金助理：`POST /api/kinglex/filing/preparation-preview|prepare|approve|confirm-final-form|confirm-route|begin|record`、`GET /api/kinglex/filing/status`、`POST /api/kinglex/session/open|close|conflict-check|duplicate-check|credentials|capture-start`、`GET /api/kinglex/session/status|cdp|capture-read`
- `POST /api/cases` 新增 `parentDir`（案件文件夹父目录）

## 四、已实测项

1. **自动化**：服务端 84/84 通过（81 旧 + 3 新）；前端 tsc -b 与 vite build 通过。
2. **生成引擎**：六分支（民事个人/组织 × 固定/半风险、刑事、常法）端到端，职务「律师/实习律师」正确落进授权委托书职务栏、律所函/会见信/刑事授权委托书名后缀；合同里「{{律师}}律师团队」按设计不改（团队描述）；模板结构指纹与原始一致。
3. **金助理真机联调**（既有已立案案件，当事人及可识别字段已脱敏）：
   - 只读提取既有案件字段（当事人／法院／费用／标的额等，具体值不再写入文档）→ 工作台建案 → 4 份委托手续生成（内容逐份核验正确）→ 重复立案闸门**正确命中已立案项目**（caseStatus=3）→ 真实当事人冲突检索返回真实结果 → 准备单 14 闸门如实列出（该案已立案，保留草稿不批准不提交）。
   - 托管浏览器链路：自动登录零人工 ✓；重复项目核对契约 ✓（不存在→0，常见案由→904 条）；利益冲突检索真实页面 ✓（修复 value setter 跨类型 `Illegal invocation` bug）。
   - 金助理创建项目表单契约已捕获：弹窗内容在旧版 `.action` iframe 中；类别选择 `div.stepOne_radio[onclick=selectMyUsedType(this)]`；核心字段 `casebrief/acceptDate/sourceDesc/chargeType(1定额3风险2计时4计件5免费)/subjectMoney/subjectTitle/chargeRemark/case_submit(保存项目)`。
4. **台账全链路（无网络）**：prepare 17 闸门 → 全确认 → 二轮 0 闸门 → 批准 → save_case → confirm-final-form → confirm-route → submit_case → next_step=verify；错误指纹正确拒绝。
5. **归档结构**：该既有联调案件已迁移至骨架子目录；线上复测默认位置 + 同名 `（2）` 后缀 ✓；repo 与坚果云侧 profile 残留已删除。

## 五、新发现的坑与约束（后续必读）

1. **金助理登录互踢**：同账号在其他地方登录会踢掉当前会话；有本地凭据后自动重登兜底，无感。
2. **金助理页面分新旧架构**：新版 ElementUI SPA + 旧版 `.action` 服务端渲染页（iframe 嵌入）。创建项目弹窗在 iframe 里，DOM 操作必须对 frame 执行；旧页字段是普通 HTML（非 ElementUI）。
3. **Playwright 字符串 evaluate 的坑**：ts(x) 会对闭包注入 `__name` 导致浏览器端报错；外部脚本一律用「自调用 IIFE + JSON 内嵌常量」；跨类型 value setter 会 `Illegal invocation`，必须取目标元素自身原型。
4. **ElementUI 点击匹配**：文本匹配要选「文本最短的最紧元素」（容器 div 文本包含子项文本，会误点容器）。
5. **WAF**：任何绕过浏览器的外部 HTTP 调用都会被拦（410/HTML），接口调用必须页面上下文内 fetch。
6. **敏感边界**：凭据/Cookie/台账 run_dir 绝不入仓库、不入坚果云同步、不入日志；`.gitignore` 已补 `.kinglex-profile/`、`.kinglex-workbench/`。
7. **归档红线**：委托手续默认进 `01_基础信息与代理手续/01_委托合同与授权委托书/`；同名加 `（2）` 后缀不覆盖；保存位置必须由律师拍板（可换任意文件夹）。

## 六、遗留待办与下一轮优先级建议

1. **金助理完全自动提交**（最后两块，需在第一次真实新收案时捕获）：① 委托人/团队等 div 弹层选择器的点击流；② 旧页面 jQuery/XHR 的 save_case/submit_case 真实请求体（hook 已就位，只读观察不试写）。捕获后把提交动作升级为页面上下文内精确重放。
2. 名册可考虑增加律师执业证号等字段；文书如需打印职务扩展到更多文书类型时走 `add_title_placeholders.py` 同一套指纹校验流程。
3. TopBar 旧的「新建诉讼案件」快捷弹窗仍保留（简单路径），可考虑统一入口到三步向导。
4. 本轮按用户要求**只提交本地、暂不推送远端**；上线（push + Releases）待用户指令。
