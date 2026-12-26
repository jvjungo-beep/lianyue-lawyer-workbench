# 模块 7 本地验证记录 · 原 v0.170 模块 7 民间借贷多人有息试填与分段计息附表

2026-12-26 · 基线 [本地试填 v0.169](MODULE7_LOCAL_v0.169.md)（7d05c17） · 本地合入 `main` · 仅限固定虚拟样例，禁止提交

## 目标与结果

此前手工调整过诉请位置、编号、字体和换页，工作台只能下载无息样张。本轮把这些要求写进生成程序，并用两名原告、两名共同借款人、一名保证人、两笔放款和两次还本验证。入口为「文书起草」→「民间借贷 · 虚拟试填」→「第四轮 · 多人有息」。[第四轮核对记录](../acceptance/2026-12-26/module7-element-complaint-virtual-test/ROUND4.md)列出默认输入、逐段复算、文件指纹和 WPS 页码。

六项请求在原提示下方通栏编号列明，总述、明细、事实及附表共用核算结果。默认截至 2026 年 4 月 20 日，本金 140,000 元、借期利息 1,397 元、逾期利息 580 元、律师费 5,000 元，暂计 **146,977 元**。保证责任仅限同一笔本金。未定的诉讼费、保全费及未来利息不加入合计。证据栏只写「详见证据目录」。

## A～F 改动与文件

六个 Codex 子会话分两批并行，均使用 gpt-6.3-astra、中等思考强度。主会话负责共享类型、预览与下载集成、反例复验和本地交付。

| 分工 | 改动及文件 |
|---|---|
| A 排版 | `apps/server/src/modules/drafting/lendingLayout.ts` 统一宋体和双列主表，保留提示、勾选与手填线。诉请与八项明细、调解与落款分别成组换页。仅附表组另起一页 |
| B 诉请 | 同目录 `lendingClaims.ts` 生成总述、明细与合计，核对两张附表的用途、期间、利率和金额 |
| C 计算 | 同目录 `lendingSchedule.ts` 按分、年化基点和自然日逐段计算，逐段取分后累加。附表注明基数、日期、天数和费率 |
| D 当事人 | 同目录 `lendingParties.ts` 扩展自然人行，分开证件和两种地址。明确无代理时不带入律师电话 |
| E 核对与下载 | `apps/web/src/` 下 `components/drafting/LendingTrial.tsx`、`components/drafting/lendingTrial.css`、`lendingTrial.ts`、`lendingTrial.test.ts`、`api/templateCenter.ts`。切换场景恢复默认输入，输入变化立即停用旧预览下载 |
| F 独立复验 | `docs/acceptance/2026-12-26/module7-element-complaint-virtual-test/` 下 `verify_round4.py`、`ROUND4.md`、`README.md`。按默认下载件逐项复算并核对主表和附表 |

集成涉及 `packages/shared/src/{index,lendingTrial}.ts`、`apps/server/src/modules/drafting/{lendingTrial,lendingTrialPlan}.ts` 和 `apps/server/src/routes/drafting.ts`。服务端测试位于 `apps/server/src/tests/`，包括 `draftingRoutes.test.ts`、`lendingClaims.test.ts`、`lendingLayout.test.ts`、`lendingParties.test.ts`、`lendingSchedule.test.ts`、`lendingTrial.test.ts`。

仅更新 [SPEC v0.2 评审稿](../architecture/MODULE7_DRAFTING_SPEC_v0.2.md)第 2 节的试填现状，未改变审批状态。版本记录涉及根目录 `AGENTS.md`、`README.md`、`CHANGELOG.md`、`docs/handover/README.md` 和本交接。

## 接口与输入边界

- 新增 `POST /api/drafting/lending-trial/preview`。返回本金核算值和主张值（元）、诉请、合计（分）、差异及受影响位置、分段明细。业务问题返回 200 和问题列表，暂停生成诉请和附表。
- 扩展 `POST /api/drafting/lending-trial`。服务端再次核对，业务问题返回 422，成功返回 DOCX 附件。两个接口均限制请求体 1,024 字节，使用 `Cache-Control: no-store`。格式、范围或多余字段错误返回 400。
- 旧输入 `{"secondPayment":80000,"repaid":50000}` 仍为第二轮。扩展输入显式指定 `scenario` 为 `round2` 或 `round4`。第二笔放款为 1～80,000 元，第二轮已还本金为 1～120,000 元，第四轮首次还本为 1～100,000 元，另固定逾期还本 10,000 元。金额均为整数元。可选 `claimed` 为 0～200,000 元，省略时联动，手填后独立核对。
- 仅第二轮允许 `variant` 为 `missingClause`、`missingCount`、`unknownAgency`、`noAgent`、`conflict` 或 `doubleTotal`。明确无代理可以生成，其他五种演示均阻断。未开放任意事实、利率、文件或案件标识。

## 验证、反例和交付

- 最终运行代码为 `3884dc5`。该版 `pnpm build` 通过，Vite 仍提示大分块和 JSZip 混合导入。`pnpm test:all` 通过服务端 839、前端 291、协同 29、法律 MCP 4、委托 141、执行计算 1，合计 1,305 项。模块 7 独立回归另行通过。合入本地 `main` 后核对运行代码无差异，后续仅改文档，沿用该次构建和全测。
- 内部函数曾接受两张相同的逾期表，造成重复计息。补测后拒绝重复、期间重叠、断档和末段本金错接。另修复预览缺少部分诉请或附表仍可下载、零元主张掩盖重复计价提示、无代理时残留电话等问题。独立检查覆盖 1,400 组输入与 10,000 组金额复算。
- 旧启动任务退出后，同名任务重启失败。改用本机 launchd 任务 `local.zhou.module7-170-final` 执行 `pnpm start`。3090 健康、首页、JS 和 CSS 均返回 200，静态资源与构建一致。Chrome 实测来源冲突禁用下载及第四轮下载。重启后复查两轮和旧入口、七组 422、四种非法输入在两个接口的 400，均符合预期。
- 最终第四轮 Word 的 319 个文字片段均指定「宋体」。WPS 实测 6 页，抽查字体栏显示「宋体」，全选时字体栏为空，补齐段落标记的对照副本亦然。修复了右括号独占一行和附表数字紧贴边框的问题。LibreOffice 替代字体预览第二轮 5 页、第四轮 7 页。未核验每个字形对应的字体文件、Microsoft Word 或打印效果。

## 后续边界

只在内存生成带虚拟标记的样张，未修改候选原件，未访问真实案卷、律师名册、模型或 OCR，未增加数据库、历史记录或自动归档。违约金和逾期付款损失有通用计算测试，工作台仅开放两轮民间借贷样例。第三轮仍是独立参考稿。

真实起草前仍需审定模板版本和许可、核验来源与名册引用、记录方案和剩余待决项。第 0 步的计息及保证设定不作为真实案件的默认值。本轮仅本地提交和标签，未经用户手动确认不得推送。
