# v0.177 模块 7 民间借贷第五轮规则试填

2026-12-26 · 本地 main · [SPEC v0.3](../architecture/MODULE7_DRAFTING_SPEC_v0.3.md) · [第五轮验收与复现](../acceptance/2026-12-26/module7-element-complaint-virtual-test/ROUND5.md) · 未推送

## 范围及入口

前两种试填不能独立切换计息和抵扣口径。在「文书起草 → 民间借贷 · 虚拟试填 → 第五轮 · 规则试填」用固定虚拟合同调整暂计日、减本、还本抵扣顺序、首尾日、固定年季月日利率或虚拟一年期 LPR、倍数及生效日、360/365 天和取分方法。核对金额、代理、保证、目录及特殊选项，输出带「虚拟测试，禁止提交」的 Word。保持模板原提示，完整集中列诉请，计息明细与可选的模拟证据目录另附。

## 版本整合

- 本轮以原本地 `2dd3bb5` 为起点。并行提交包括计息 `45e5720`、前端 `3ef2f9a` 和 Word `f7d6014`。开发期间远端增加了模型设置的 [v0.175](HANDOVER_v0.175.md) 和 [v0.176](HANDOVER_v0.176.md)。开发提交原有的 v0.176 前缀保留，正式编号以远端标签为准。
- `f3059be` 以远端 `dcb6f51` 为第一父提交，合入本地 `f7d6014`。独立复核相对共同基线 `b61cc23` 的 4 个远端和 38 个本地提交。远端独有 12 个、本地独有 58 个变更文件的对象及权限与各自父提交相同。5 个重叠文件均为文档。原本地 [v0.175 交接](MODULE7_LOCAL_v0.175.md)逐字节保留，原注释标签对象存于 `refs/archive/module7-local/v0.175`，指向 `2dd3bb5`。旧 v0.169、v0.170 的对应关系见该交接。打本地新标签前，远端 161 个标签与本地对象逐一相同。
- `f646500` 精简正文与计息表。集成分支通过构建和全测后快进合入本地 main。此后仅改文档。旧试填仍可从第五轮返回。若需代码回退，应在新的本地分支上单独还原本轮模块 7 增量，保留模型设置和旧试填，重做构建、全测和 3090 验收。未新增数据库迁移。

## 文件与接口

| 范围 | 主要变更文件 |
|---|---|
| 共享输入、结果、标记检查 | `packages/shared/src/{index,lendingRules}.ts` |
| 服务端 | `apps/server/src/routes/drafting.ts`，`apps/server/src/modules/drafting/` 下的 `lendingTrial.ts`、`lendingRuleCalc.ts`、`lendingRulePlan.ts`、`lendingRuleWord.ts`、`lendingRuleVersions.ts` |
| 界面与下载 | `apps/web/src/api/templateCenter.ts`，`apps/web/src/` 下的 `lendingRules.ts`、`lendingRuleVersions.ts`，`components/drafting/` 下的 `LendingTrial.tsx`、`LendingRules.tsx`、`LendingRuleHistory.tsx`、`WordCopy.tsx`、`lendingRules.css` 和 `lendingRuleHistory.css` |
| 测试 | `apps/server/src/tests/lendingRule{Calc,Daily,Routes,Versions,Word}.test.ts`，`apps/web/src/{lendingRules,lendingRuleVersions}.test.ts` |
| 文档 | `e40f6db` 更新验收目录 README、ROUND5、SPEC v0.3、开发计划及记录设计。整合和发布另涉及 AGENTS、README、CHANGELOG、交接索引、原本地 v0.175 归档及本文件 |

新增 `POST /api/drafting/lending-rules/preview` 和 `POST /api/drafting/lending-rules`。两者只接受[虚拟参数](../../packages/shared/src/lendingRules.ts)，请求体最多 1024 字节。界面独立主张总额用元，接口用整数分。预览有问题时展示受影响栏目，不输出诉请。下载端从输入重新计算并核对，不采信客户端预览。非法字段返回 400，业务问题阻断下载返回 422，成功结果禁用缓存。原第二轮及第四轮接口不变。

## 验收及限制

- 合并前全测 1,422 项通过。合并后直接跑定向测试时旧共享包缺少模型设置导出，重建共享包后两项路由测试恢复。最终 `pnpm build` 和 `pnpm test:all` 退出 0，服务端 919、前端 332、协作 29、法律 MCP 4、Python 委托 141、执行计算 1，共 1,426 项通过，模块 7 独立回归 PASS。保留 Vite 大分块提示。
- 3090 原保活任务重新启动 `pnpm start`，监听 PID 60651 变为 95904，健康检查通过。首页、JS 和 CSS 与构建结果逐字节一致。复核 4 份第五轮文书、10 组问题、8 次非法输入及第二轮和第四轮回归。隔离 Chrome 实测下载、重取、排版另存。WPS 含目录样张 7 页，LibreOffice 中文替代字体 8 页。未测 Microsoft Word 与打印。
- 第五轮仅在当前页面保留版本，刷新或离开后清空页面状态，浏览器下载件仍在用户所选位置。私有目录保存、冲突和失败处理只在离线测试中验证，未启用真实版本库。旧页面、上游名册、案件、模型配置及线上服务未由试填写入。
- 仍属第 0 步。使用真实案件前需要核定模板版本、来源、适用范围及许可，准备获准的脱敏输入和律师参考 Word，确定目录缺项、特殊并选与内部稿留存条件，再对接模块 6 已核验事实、模块 5 名册和本机私有记录。未做真实起草、正式签章、立案或线上发布。
