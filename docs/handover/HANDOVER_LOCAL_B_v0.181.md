# v0.181 模块 7 虚拟来源核对与本机版本

2026-12-26 · 本地 main · 运行提交 `120ea86` · [SPEC v0.3](../architecture/MODULE7_DRAFTING_SPEC_v0.3.md) · [验收记录](../acceptance/2026-12-26/module7-element-complaint-virtual-test/REHEARSAL.md) · 未推送

## 背景与范围

[第五轮规则试填](MODULE7_LOCAL_v0.177.md)能生成 Word，但页面刷新后无法追查选择过的来源与计算口径。现在进入「文书起草 → 民间借贷 · 虚拟试填 → 第五轮 · 规则试填 → 来源核对与本机版本」可核对固定虚拟材料、候选修订、模拟名册和授权，查看受影响的栏目及问题，再决定是否保存。保留「虚拟测试，禁止提交」标记。原第五轮直接下载不落库，排版副本仍由用户另存。

## 接口与存储

[路由](../../apps/server/src/routes/drafting.ts)新增六个 POST，前缀为 `/api/drafting/lending-rehearsal/`，请求上限 2,048 字节。输入见[共享定义](../../packages/shared/src/lendingRehearsal.ts)。服务器从固定来源重建核对结果，不采信客户端预览、外部事实或核验结论。

| 后缀 | 请求内容 | 结果 |
|---|---|---|
| `preview` | 第五轮规则、场景、可选的候选 ID 和修订 | 只核对，不写盘 |
| `save` | `operationId`、`input` | 生成并保存原稿，受阻时只存记录，生成或复查失败时不附 Word |
| `list` | 空对象 | 倒序摘要和不可读记录数 |
| `read`、`word` | `id` | 读回快照或下载校验通过的原稿 |
| `replay` | `operationId`、原稿 `id` | 生成带父版引用的新记录，版本、来源核对或正文部件变化时拒绝提供新稿 |

- 对同一操作号原样重试返回历史结果，改输入或父版返回 409。记录缺失为 404，索取受阻或失败版附件、重放无原稿的版本为 422，存储不可用或校验失败为 503。独立生成使用新操作号。
- 位置为 `<caseStorageRoot>/.letter-drafts/lending-rehearsal-v1/`。用 `nutstoreGuard` 校验本机路径，拒绝仓库和同步目录。一个私有 JSON 包含记录、摘要和可选附件，同目录临时文件同步后排他发布。在同一服务及存储根下，已观察的目录失联或被替换即拒绝读写。没有数据库迁移或自动清理。
- 模板指纹及输入、来源映射、规则、渲染器和依赖的版本均存入记录。比对整包 SHA-256 和 `word/` 下各部件的内容摘要。摘要检查不等于阅读器排版验收。当前只支持一套固定版本，不能加载已退役的规则包。

## 修改文件

| 范围 | 文件 |
|---|---|
| 共享 | `packages/shared/src/{index,lendingRehearsal}.ts` |
| 服务端 | `apps/server/src/routes/drafting.ts` 及 `modules/drafting/` 下的 `lendingRehearsal{,Review,Store}.ts`、`lendingRule{Fixture,Calc,Plan,Word}.ts` |
| 前端 | `apps/web/src/api/templateCenter.ts`、`lendingRehearsal.ts`、`components/drafting/{LendingRules,LendingRehearsal,RehearsalSnapshot}.tsx`、`components/drafting/{lendingRehearsal,rehearsalSnapshot}.css` |
| 测试 | `apps/server/src/tests/lendingRehearsal{Matrix,Review,Routes,Store}.test.ts`、`apps/web/src/lendingRehearsal.test.ts` |
| 交接与规格 | `cfb46c6` 更新 SPEC v0.3、开发计划、记录设计、验收目录 README 和 REHEARSAL。本次另更新 AGENTS、README、CHANGELOG、交接索引及本文件。 |

## 版本整合

- 上轮三个并行提交为 `f730f97`、`7d05255`、`b4dd792`，中断于 `eef3cba`。复核后 `abbb7a6` 和 `aab7d78` 修正报价核验、日利率说明、指定联系人及前端决定状态等问题。开发提交中的 v0.178 为当时的预定号。远端最新为 v0.180，本地交付顺延为 v0.181。
- `120ea86` 合入远端 `84a81c9`。相对共同基线 `dcb6f51`，本地独有 75 个文件、远端独有 3 个文件的对象与权限均同各自来源。远端代码为 `caseSummary.ts`、`modelProvider.test.ts`、`portableCaseMetadata.test.ts`。5 个重叠文件均为文档，保留推送须手动确认的本地规则。
- [原本地 v0.177 交接](MODULE7_LOCAL_v0.177.md)逐字节保留，原注释标签 `c24a317` 存于 `refs/archive/module7-local/v0.177`，指向 `c0317ce`。同号标签已对齐远端对象 `11ad598`，也保留在 `refs/archive/module7-remote/v0.177`。[远端交接](HANDOVER_v0.177.md)在当前树只保留脱敏摘要。公开仓库已有可识别案件信息，本地脱敏不消除历史或远端披露，须由仓库管理者另行处理。
- 远端 v0.178 至 v0.180 的六个提交已取回，未合入本地 main。其启动流程会自动整理真实台账，可能修改登记路径和案卷元数据，超出本轮虚拟试填范围。本地与远端已分叉。后续同步前须单独处理自动整理的启用范围、远端文档脱敏及版本冲突，合并复验后仍须手动确认推送。

## 验收、限制与回退

- `pnpm build`、`pnpm test:all` 退出 0。1,461 项通过，另有模块 7 独立回归 PASS。1,440 组来源交叉核对与 3,840 组逐日复算均通过。Chrome 验证受阻保存、断线重试、刷新下载和重放，另启进程读回同一隔离目录。详见[反例与复现步骤](../acceptance/2026-12-26/module7-element-complaint-virtual-test/REHEARSAL.md)。
- 3090 原保活任务重新执行 `pnpm start`，监听 PID 95904 变为 51637。健康检查通过，首页和两个资源均与产物逐字节一致。实际预览 4 组通过、7 组受阻、3 组错误输入被拒，原第五轮含目录文书指纹不变。
- 仍在第 0 步。未接入真实事实、名册、正式模板和人工副本持久化，未重验打印、Word/WPS 排版或 Windows 权限。真实试点前须核实模板许可、获准的脱敏样例和参考 Word，明确留存期限和特殊选项。回退时在独立分支仅还原模块 7 本轮增量，保留已存记录与远端结案规则，重新构建、全测和重启验收。
