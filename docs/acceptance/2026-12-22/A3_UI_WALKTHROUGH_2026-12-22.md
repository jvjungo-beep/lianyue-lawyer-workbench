# 模块 4 · A3 真实 Chrome UI 走查（2026-12-22）

> **v0.10 后补记**：v0.10 立场必选 UI 后已重跑（2026-12-22 23:46–23:49，24/24 PASS，含修复原生 `required` 吞提示），见 [A3_UI_WALKTHROUGH_V010_2026-12-22.md](A3_UI_WALKTHROUGH_V010_2026-12-22.md)。本文保留 v0.9 的 21/21 记录。

> 性质：隔离服务 + 真实 Chrome（playwright-core headless）+ 真实模型的一次主链路走查；**不是律师质量验收**。HEAD `0bee9a6`（v0.9-draft）；未 push/未打 tag/未重启 3090。
> 环境：`PORT=3241`；`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a3-2026-12-22/storage`；台账 `LEDGER_ROOT=/private/tmp/lianyue-m4-a3-2026-12-22/ledger`（经 `/api/ledger/initialize` 初始化）；`CHROME_PATH=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；样本 `S1_测试填充版_二手物品买卖合同.docx`（合成）；模型 `律所模型－外网 / qwen3.8-flash`。
> 脚本：`scripts/acceptance/ui-contract-llm-flow.mjs`（新增；旧 `ui-contract-flow.mjs` 的顶栏入口/旧文案假设不适用，未改旧脚本）。**结果：21/21 检查通过，console/pageerror=0**（第一次运行因脚本里 `审查尺度` select 的定位器写法失败，修正选择器后重跑通过；首次未上传任何文件/无记录）。

## 1. 走查内容（一条真实主链 + 一条补参数链）

1. 首页 `/`：`data-testid=contract-review-entry-hint` 存在并写明“入口展示位置由 A 侧确定”；**无顶栏「合同审查」按钮**（入口仍隐藏）。
2. 直接打开隐藏验收直链 `/?view=contract`：合同审查页加载。
3. 上传合成 DOCX → 默认 `reviewScale=auto` → 点「开始模型审查并按需生成修订版」→ 141 秒后出现成功提示。
4. 结果记录：`crev_44f12710a7884c90`；`succeeded`、`reviewEngine=llm`、`effectiveScale=standard`；UI 显示「审查尺度：标准」。该次上传的底稿 5 findings（yellow 3 / orange 2；replace 3 / delete 1 / append 1），`applied=4、appended=1`。
5. 点「查看内部审查报告全文（待核验）」：`role=dialog aria-label=内部审查报告全文` 加载（约 8,975 字符），含八轴定性/四大功能/履约链/实质审查发现；关闭正常。
6. 4 个下载链接逐个点击：浏览器下载文件与同一 URL 的 API 响应 **SHA-256 完全一致**：
   - redline：40,004 bytes，sha256 `a3abb98accf3abd5cc97d7a644556ea6c06b20e39d781a402c14ec6d3d7450c6`
   - clean：38,262 bytes，sha256 `e483367c0f7699d36664a963fed648588e992ccc9ff8a334794016eea4ca019a`
   - report：63,290 bytes，sha256 `c9e66a9d5b289af2c47409dc3ff8ccec0e1082e98b223c1608944eb12db4830d`
   - report_md：28,604 bytes，sha256 `a402c8a771ec85af63129ebddd817d2b5a3f81fe1671006cd0d975ba2e036b13`
   - 解包核验：redline `w:ins=4、w:del=4、commentRangeStart=5`、存在 `word/comments.xml`；clean `w:ins=0、w:del=0`、无 comments part。
7. 点「补参数重审…」：弹层正确读取原审查 4 个 questions；给第一项填确认值 → 「生成补参数重审预览」→ 预览出现（**此步未改记录数**，before=3、after=3）→ 「确认计划并写回（新登记审查记录）」→ 新记录 `crev_1ca5dfc06c504ea2` succeeded，原记录仍在；未确认预览不登记。
8. DB 核验新记录 `report_json.supplement.source_review_id = crev_44f12710a7884c90`、`preview_id=prev_76b3ab9f4a31`、answers=1；下载的报告文件（预览底稿）本身没有 supplement 字段（属正常：supplement 只入 DB `report_json`）。
9. 全程 `console/pageerror=0`；截图 6 张在输出目录。

## 2. 产物与未覆盖

- 报告/截图/下载：`/private/tmp/lianyue-m4-a3-2026-12-22/out/`（`a3-ui-report.json`、`01-home-entry-hidden.png` … `06-supplement-confirmed.png`、`downloads/`）。
- 未覆盖：真实长合同（A2 的 token 上限问题）、`转正（二次确认）` 流程、失败记录横幅、无修订成功态、分节报告按需加载 UI 按钮细验、浏览器在 `window.open`/下载目录缺省权限下的行为。这些不在本次「主要链路」范围。
- **A2 的阻塞结论不变**：本轮 UI 机制通过不代表 7 份样本的质量通过；A3 只是一条合成样本真实模型走查。

## 3. 运行方式

```
PORT=3241 CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a3-2026-12-22/storage \
  LAW_FIRM_QWEN_API_KEY=<从本机 settings 取，勿落文档> KINGLEX_DATA_ROOT=... \
  node apps/server/dist/index.js

BASE_URL=http://127.0.0.1:3241 OUT_DIR=... \
  CONTRACT_FIXTURE=/.../S1_测试填充版_二手物品买卖合同.docx \
  LEDGER_ROOT=/private/tmp/lianyue-m4-a3-2026-12-22/ledger \
  CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node scripts/acceptance/ui-contract-llm-flow.mjs
```

脚本从 `LEDGER_ROOT/.litigation-harness.db` 读 `contract_reviews.report_json` 以核验 supplement（可用 `CONTRACT_REVIEW_DB` 覆盖）；需要 `python3` 在 PATH。
