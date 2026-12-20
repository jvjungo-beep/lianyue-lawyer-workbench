# WIP 阶段 1 合成 UI 走查记录（2026-12-20）

> 性质：**WIP 分支上的合成/隔离走查**，用于验证 UI 主流程与引用跳转；不是真实合同/真实 37 页/律师验收，不构成发布验收。基线：`wip/b-side-v0.139-v0.147`（从 `4b4d4e3` 起的修复提交；本地 `main` = `origin/main` = `688e352`，未推送）。

## 1. 自动门禁（本机 macOS，官方 Node 24.22.3 + pnpm 11.28.5）

- `pnpm build`：exit 0（shared / legal-mcp / server / web 全部通过）。
- `pnpm test:all`：exit 0
  - 服务端 **610/610**（基线 611：删除 4 条只测已移除死代码的 OCR 路由单测，新增 1 条锚点边界测试 + 2 条治理常量一致性测试）
  - Web **117/117**（未新增 UI 组件测试）
  - Legal MCP **4/4**
  - 委托生成器 Python **140/140** + 执行计算 Node **1/1**
  - 模块 7 vendor 回归 **RESULT: PASS**（9 组）

## 2. 合同审查 UI 走查（合成合同、隔离服务）

- 隔离服务：独立临时 `CASE_STORAGE_ROOT`，端口 `3199`；未触碰默认库/真实案卷。
- 合成夹具：`/private/tmp/lianyue-contract-acceptance/复杂格式合成合同.docx`（v0.141 合成夹具，SHA-256 `d8e65631…f93d55`，非真实合同）。
- 执行脚本：`scripts/acceptance/ui-contract-flow.mjs`（本轮从 `.test-tmp` 参数化入库；`BASE_URL=… LINK_CASE_ID=… CONTRACT_FIXTURE=… RUN_ID=wiptest1`）。
- 结果：**出口 0，`contract-ui-report.json` 全部 9 项通过**（浏览器 console/pageerror = 0）：
  1. 顶栏进入「合同审查」独立板块并加载历史；
  2. 失败历史横幅：本次隔离库无历史失败记录，**该分支按脚本逻辑跳过**（未验证）；
  3. 浏览器真实下载修订版（41,411B）、清洁版（40,038B）、审查底稿 JSON（54,048B）；
  4. 转正弹窗打开且默认提供关联已有案件；
  5. 关联已有案件转正：二次确认后成功，界面显示已转正；
  6. 刷新页面后转正状态仍保持；
  7. 浏览器真实上传合成合同、调用本地审查技能（`contract-review-3.4.1`）成功并展示下载入口（服务端记录 `applied=1, appended=4, skipped=3, risks=8`）；
  8. 新建/归入常年顾问容器：确认后成功并在 UI 打开新案件；
  9. 服务端复核：新案件分类 `retainer`，关联已有案件与新常法案件均关联到审查记录。
- 沙箱证据：`contract-ui-report.json`（已移除本机 `outDir` 绝对路径；截图/下载文件只在 `/private/tmp/lianyue-wip-walkthrough-2026-12-20/out/`，不入库）。

## 3. 事实梳理 UI 走查（合成事实、注入 OCR/模型、隔离服务）

- 隔离服务：独立临时 `CASE_STORAGE_ROOT`，端口 `3201`；首次启动经 `LEDGER_ROOT` 初始化隔离台账目录。
- 数据：合成案件「合成事实梳理WIP验收」，2 页合成 PDF（占位 PDF + 注入 OCR 文本）+ 注入模型输出（无真实 OCR/模型调用）；产出 `status=ready`、2 事实/2 摘录/2 人物/0 warnings/0 errors、`reviewStatus=pending_lawyer`、`exportAvailable=false`。
- 执行脚本：`scripts/acceptance/ui-facts-flow.mjs`（通用模式 + `JUMP_CITATION=1`）。
- 结果：**出口 0，`facts-ui-report.json` 全部 4 项通过**（console/pageerror = 0）：
  1. 从案件进入工作区出现「事实梳理」页签；
  2. 事实梳理面板正常加载（存在批次状态）；
  3. 点击「打开原件核对 · P1」后右侧 PreviewPane 打开已登记原件，并显示 `真实页码 1 / …`；
  4. 点击「刷新」后仍停留在同一案件/页签，URL 未变。
- 未执行：`EXPECT_SNAPSHOT_37=1` 的真实 37 页快照断言（该数据集不在当前隔离库）；v0.142 后的 review/finalize/export 真实律师流程（需 MAT-03/04）。

## 4. 发现的问题

- 本轮合成走查**未发现新的功能性缺陷**；失败历史横幅分支未覆盖（跳过），真实材料/真实律师路径仍未验证（见工作区《后续需办事项_2026-12-19》的 00 总清单与 09 实施路线阶段 3；那些文档在仓库外，不纳入本提交）。

## 5. 脱敏口径

- 没有真实案卷内容、API Key、数据库/WAL 或本机个人路径进入本目录；报告中的 ID 均为临时隔离库生成的 `case_*`/`crev_*`；`outDir` 已删除。截图仅保存在系统临时目录，不作为仓库证据。

## 6. G-08 只读核查（技能发现范围）

- 见 [g08-skill-discovery-audit.md](g08-skill-discovery-audit.md)：静态核对已安装 DSH `skill-filesystem` 与 `dshBridge.ts`，并用隔离临时目录跑提供方探针；结论为常规案内 Agent 的默认技能根不包含仓库 `skills/`（17 个技能），只有微信主 Agent 显式注入 `customSkillDirs`。核查当时未改代码/权限/配置；DEC-04 后续已拍板选 B 并在 WIP `93842fa` 落地白名单（见第 8 节）。

## 7. P0-5 补制：《诉讼风险告知书》固定模板

- 见 [p05-litigation-risk-notice-template.md](p05-litigation-risk-notice-template.md)：用户确认最终条款/律所历史文件/签章与日期不自动填充；模板 `06诉讼风险告知书.docx` 以 `litigation_risk_notice` 加入四个民事分支（注册表 23→27 条）。WIP 代码变更，未在 WPS/Word 目视验收，未合并/未推送。

## 8. 阶段 2/3 口径拍板落地（DEC-01/04/05/11/12/31/32/33/34/36）

- 见 [decisions-2026-12-20.md](decisions-2026-12-20.md)：用户批准后，完成 DEC-04 微信三个专用技能白名单、DEC-31 导出 JSON/Markdown 本机自署声明、DEC-12 skipped 主区域提示/持久化断言、DEC-32 partial 封存导出保 warnings 测试、DEC-11 文案/历史模式标注，以及 DEC-01/05/33/34/36 文档口径固化。WIP 分支改动，未合并/未推送；真实微信/合同/37 页/律师验收仍未做。
