# 模块 4 · A3 真实 Chrome UI 走查（v0.10 立场必选后重跑，2026-12-22）

> 性质：隔离服务 + 真实 Chrome（playwright-core headless）+ 真实模型的一次主链路走查；**不是律师质量验收**。基线 `208cdf3`（v0.10-draft），本轮修复提交 `e0986d3`；WIP，未 push、未打 tag、未重启 3090。
> 环境：`PORT=3241`；`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a3-v010-2026-12-22/storage`；`LEDGER_ROOT=/private/tmp/lianyue-m4-a3-v010-2026-12-22/ledger`；`CHROME_PATH=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；样本 `S1_测试填充版_二手物品买卖合同.docx`（合成）；模型 律所模型－外网 / `qwen3.8-flash`。
> 脚本：`scripts/acceptance/ui-contract-llm-flow.mjs`（v0.10 已新增 3 项立场检查）。**结果：24/24 检查通过，console/pageerror=0**；走查时间 23:46:06–23:49:44（CST）。

## 1. 首跑暴露并修复的问题：原生 required 吞掉中文错误提示

- 首跑（`out-attempt1-failed/a3-ui-report.json`）：审查立场初始为空、未选提交后确实未发起审查（记录数 0→0），但脚本等待自定义中文提示「请先选择审查立场（必选）…」5 秒超时失败。
- 根因：v0.10 给审查立场 `<select>` 同时加了 HTML 原生 `required`。浏览器原生约束校验先于表单 `onSubmit` 触发，submit 事件不进入 React 处理函数，所以 `if (!role)` 的中文错误分支永远不显示，只剩浏览器/语言环境相关的原生气泡。
- 修复 `e0986d3`：`apps/web/src/components/ContractReviewView.tsx` 将 `required` 改为 `aria-required="true"`（保留可访问性语义，不再拦截 submit）；`apps/web/src/contractReviewStanceWiring.test.ts` 加源码级回归断言，防止再给立场 select 加原生 `required`。
- 修复后 `pnpm build` exit 0，重跑通过；`02-upload-filled.png` 可见自定义中文提示与已选「乙方（代表乙方）」。

## 2. 走查内容与结果（24/24 PASS）

1. 首页 `/`：`data-testid=contract-review-entry-hint` 存在并写明「入口展示位置由 A 侧确定」；**无顶栏「合同审查」按钮**（入口仍隐藏）。
2. 直接打开隐藏验收直链 `/?view=contract`：合同审查页加载；审查立场下拉初始值为空（不默认甲方）；未选立场点提交被拦截、不发起审查（记录数 0→0）；显式选「乙方」后提交；`reviewScale` 默认 `auto`。
3. 上传合成 DOCX 到成功提示：**72 秒**（上轮 141 秒）；新记录 `crev_b519cc4e8e0c4dcd`，`succeeded`、`reviewEngine=llm`、`effectiveScale=standard`、`role=乙方`；底稿 5 findings（replace 3 / delete 1 / append 1；high 3 / medium 1 / low 1），`applied=4`、`appended=1`；UI 显示「审查尺度：标准」。
4. 点「查看内部审查报告全文（待核验）」：`role=dialog aria-label=内部审查报告全文` 加载（约 8,246 字符），含八轴定性/四大功能/履约链/实质审查发现；可正常关闭。
5. 4 个下载链接逐个点击，浏览器下载文件与同一 URL 的 API 响应 **SHA-256 完全一致**：
   - redline：39,799 bytes，sha256 `ea596fbf3207891cf3974996f667c71e3c7c87db6b5e4e2846475195d750acee`
   - clean：38,171 bytes，sha256 `966972b17e8ecb81a37df456e28c6d1b1b71daa3be154343c46bc344d45cd7d7`
   - report：60,204 bytes，sha256 `76f25b5a6652d1bd022f5bfc9f3f7258623c6eb0e8637d9a58e8163ea6e06ece`
   - report_md：26,661 bytes，sha256 `2eec257341202906ef98501bd3b3ea6bf1e16e865957fb9bbb573ef4ad20921c`
   - 解包核验：redline `w:ins=4`、`w:del=4`、`commentRangeStart=5`、存在 `word/comments.xml`；clean `w:ins=0`、`w:del=0`、无 comments part。
6. 点「补参数重审…」：弹层读取原审查 4 个 questions；给第一项填确认值 → 生成预览（**未确认预览不改记录数**：before=1、after=1）→ 点「确认计划并写回（新登记审查记录）」→ 新记录 `crev_bcaa3ded6e014b75` succeeded（0 秒），原记录仍在。
7. DB 核验新记录 `report_json.supplement.source_review_id = crev_b519cc4e8e0c4dcd`、`preview_id=prev_121e416b3831`、answers=1；新记录底稿 4 findings（replace 2 / delete 1 / append 1），questions=3；下载的报告文件本身没有 supplement 字段（属正常：supplement 只入 DB `report_json`）。
8. 全程 `console/pageerror=0`；截图 6 张在输出目录。

## 3. 产物与未覆盖

- 通过报告/截图/下载：`/private/tmp/lianyue-m4-a3-v010-2026-12-22/out/`（`a3-ui-report.json`、`01-home-entry-hidden.png` … `06-supplement-confirmed.png`、`downloads/`）。
- 首跑失败证据：`/private/tmp/lianyue-m4-a3-v010-2026-12-22/out-attempt1-failed/`；构建日志 `build.log`、全量测试 `testall.log`、Web 定向 `web-test.log`、走查日志 `run-a3-attempt2.log` 同目录。
- 未覆盖：真实长合同（A2 的 token 上限问题）、`转正（二次确认）`、失败记录横幅、无修订成功态、分节报告按需加载 UI 按钮细验、浏览器在 `window.open`/下载目录缺省权限下的行为。A2 质量结论不变（未通过/未律师评阅），A4 全量、A5 未做。
- **本轮是 v0.10 UI 的 A3 重跑，不改变「WIP/未验收」性质。**

## 4. 运行方式

```
PORT=3241 CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a3-v010-2026-12-22/storage \
  LAW_FIRM_QWEN_API_KEY=<从本机 settings 取，勿落文档> KINGLEX_DATA_ROOT=... \
  node apps/server/dist/index.js

BASE_URL=http://127.0.0.1:3241 OUT_DIR=... \
  CONTRACT_FIXTURE=/.../S1_测试填充版_二手物品买卖合同.docx \
  LEDGER_ROOT=/private/tmp/lianyue-m4-a3-v010-2026-12-22/ledger \
  CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  node scripts/acceptance/ui-contract-llm-flow.mjs
```

脚本从 `LEDGER_ROOT/.litigation-harness.db` 读 `contract_reviews.report_json` 以核验 supplement（可用 `CONTRACT_REVIEW_DB` 覆盖）；需要 `python3` 在 PATH。
