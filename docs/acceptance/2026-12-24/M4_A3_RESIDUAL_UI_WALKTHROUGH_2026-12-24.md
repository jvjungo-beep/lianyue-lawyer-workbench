# 模块 4 · A3 剩余场景 UI 走查补齐（2026-12-24）

> 性质：WIP，隔离服务 + 真实 Chrome（playwright-core headless）的 **UI 状态走查**；**不是模型质量/律师验收**。按用户 2026-12-24 口径：A2 真实模型补齐、接 dsflash 工作台 provider、A4 WPS 桌面清单、A5 律师业务验收**本轮都不做**，只补 A3 剩余 5 项。**未改业务代码**，只新增验收脚本与文档；未 push、未打 tag、未重启 3090。
> **结果：29/29 检查 PASS、failed=0、console/pageerror=0、exit 0**（走查 2026-12-24 09:46:41–09:46:45 CST）。
> 脚本：[scripts/acceptance/ui-contract-a3-residual.mjs](../../../scripts/acceptance/ui-contract-a3-residual.mjs)

## 1. 补齐的 A3 剩余项与结论

| A3 剩余项 | 怎么验的 | 结论 |
|---|---|---|
| 失败记录横幅 | 上传坏 DOCX（rules 路径）→ 服务端留下 `status=failed` 记录；Chrome 选中该记录 | 历史表行显示「失败」；详情显示红色横幅「审查失败，未生成可交付的修订版」+ 错误原因 +「失败不会被包装成…」说明；**没有任何下载链接** |
| 无修订成功态 | 本地桩 LLM 返回合法草稿：6 条 finding 全改 `advice_only`（recommendation 以「不写回原因：」开头）、`edits=[]`、`our_role=乙方`；服务端校验通过并生成 `outcome=no_revisions` 记录（无 redline/clean） | 显示「模型主审完成 · 仅意见底稿」，无失败横幅；显示「本次未生成修订版/清洁版…审查底稿仍可下载」和「这是有效审查结论，不是审查失败」；6 项发现仍展示；不出现修订版/清洁版下载链接，底稿 JSON/Markdown 可下载 |
| 分节报告按需加载 UI | 用刚生成的无修订 LLM 记录（`report-manifest` = 5 节）；监听页面发出的 `/report-manifest`、`/report-parts/*` 请求 | 选中记录时**不发任何分节请求**；点折叠区「内部报告分节加载（按需；完整底稿仍可整份下载）」→「加载分节目录」后显示 5 个分节按钮 +「共 5 节；合并后与完整底稿一致」（只请求 manifest，不请求任何节）；点第 1 节只请求 part 1，页面 `<pre>` 文本与 `report-parts/1` API 的 `payload` **逐字符一致**（11,519 字符）且显示内容指纹；再点第 2 节只追加 part 2 请求并可切换显示 |
| 转正（二次确认） | 用 rules 成功记录走 UI：点「转正（二次确认）…」→ 弹窗 →「取消」→ 重新打开 → 选「新建 / 归入常年顾问容器」→ 填名称 →「确认转正并随案带入文件」 | 弹窗有标题/「系统不会自动建案」说明/两种归属选项；**仅打开弹窗、点取消都不建案、不改临时项目状态**；确认后案件数只 +1，`businessCategory=retainer`（不是 `non_litigation`）、`conversionMode=new_retainer`、`caseId` 回写审查记录；原件/修订版/清洁版/底稿 4 类产物已复制进案件目录且落盘存在；UI 显示「已转正 · 打开关联案件」，转正按钮消失，历史表归属显示「已转正」；重复调用转正 API 返回 `alreadyConverted=true`、同一 `caseId`、不重复建案 |
| window.open / 下载权限 | 4 个下载链接逐个用真实 Chrome 点击（`report`/`report_md` 从无修订记录、`redline`/`clean` 从 rules 记录）；全程挂 `popup` 监听；检查 `ContractReviewView.tsx` 无 `window.open(` | 4 个链接都直接触发浏览器 `download` 事件（非弹窗），落盘文件与同 URL API 响应 SHA-256 一致、响应头 `Content-Disposition: attachment`；**全程 popup=0**；源码无 `window.open` 依赖。下载走同源 `<a href>`，不依赖弹窗权限 |

## 2. 隔离环境与测试数据

- 隔离服务：`PORT=3243`；`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a3-residual-2026-12-24/storage`；`KINGLEX_DATA_ROOT=.../private`；模型显示 `stub-a3-no-revisions`（本地 `127.0.0.1:3299` 的 OpenAI 兼容桩；**本轮没有调用任何外部模型**）。
- storage 先复制自 `/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/storage`（含 2 条旧 L1 记录）并改写 DB 中旧绝对路径，随后 `POST /api/ledger/initialize` 初始化隔离 ledger。**未动原 storage、未动 3090。**
- 桩 LLM 草稿：`/private/tmp/lianyue-m4-a3-residual-2026-12-24/stub/s1fill-norev.draft.json`（由 S1fill 真实模型草稿改写；6 条 finding 全部 `advice_only`、`edits=[]`、`our_role=乙方`），已单独用技能 `llm_review.py review` 预校验得到 `outcome=no_revisions`（`stub/validate-stdout.txt`）；该记录由服务端正常走完 LLM 路径并生成 5 节 `report_parts`。这是 **UI 状态夹具**，不能作为「真实模型会给出无修订结论」的能力证据。
- 脚本每轮经 API 自建 3 份夹具（名字带 RUN_ID，均在隔离台账）：
  - rules 成功（供转正）：`crev_d8d254539fff4fb6` / `tproj_dffb561df271424c`，`applied=1、appended=4`；
  - 坏 DOCX 失败：`crev_e3eec9aa53aa443c`；
  - 桩 LLM 无修订成功：`crev_2a81b4048a37487d`（6 risks、`redlineAvailable=false`、`cleanAvailable=false`、`reportAvailable=true`、5 节）；
  - 转正新建的常年顾问容器：`case_ebe502a0`，名称 `A3剩余走查转正案-residual2-20261224`。
- 测试样本：`docs/acceptance/2026-12-21/s1-test-fill/S1_测试填充版_二手物品买卖合同.docx`（合成），坏 DOCX 为脚本内临时生成的文本字节。
- 首跑因**脚本变量名笔误**（`casesBeforeConfirm` 未定义，22 项 PASS 后中断；转正动作当时已发生）失败，修好脚本并换 RUN_ID 重跑得到最终 29/29；首跑证据保留在 `attempt1/` 下，未删。

## 3. 检查分组（29/29 PASS）

1. **测试夹具 4 项**：rules 成功记录（供转正）/ 坏 DOCX 留下 `failed` 记录（HTTP 500 且带 `review`，不回滚成无记录）/ 桩 LLM 无修订成功记录（`llm+succeeded+无 redline/clean+report`，6 risks 全 `advice_only`）/ 无修订记录也生成 5 节 manifest。
2. **失败记录横幅 3 项**：历史表显示「失败」；横幅标题+错误原因+说明；无任何下载链接。
3. **无修订成功态 4 项**：仅意见底稿徽标且无失败横幅；「本次未生成修订版/清洁版…」+「不是审查失败」；6 项发现展示；无 redline/clean 链接、仅有底稿 JSON/Markdown 链接。
4. **分节报告按需加载 6 项**：未点击前 0 请求；加载目录后 5 个分节按钮各 1 个；加载目录只请求 manifest 未请求分节；点第 1 节内容与 API 逐字符一致 + 指纹显示；只请求第 1 节；切到第 2 节再请求 part 2。
5. **转正二次确认 8 项**：可转正按钮 + 初始 active；弹窗内容与两个归属选项；打开不建案；取消不建案；确认后只 +1 案且 `businessCategory=retainer`；临时项目/记录/4 类产物复制落盘；UI 已转正态；重复转正幂等。
6. **下载与零错误 4 项**：4 类下载触发浏览器 download、落盘与 API 同 SHA 且为 attachment；popup=0；源码无 `window.open`；全程 console/pageerror=0。

## 4. 产物

- 机器可读报告：`/private/tmp/lianyue-m4-a3-residual-2026-12-24/out/a3-residual-ui-report.json`（`failed=0`、29 checks、popups、reportRequests、downloads sha）。
- 截图（9 张，`out/`）：`01-failed-banner.png`、`02-no-revision-success.png`、`03-report-parts-index.png`、`04-report-part-1.png`、`05-report-part-2.png`、`06-convert-dialog.png`、`07-convert-filled.png`、`08-converted-success.png`、`09-after-downloads.png`。
- 下载落盘（`out/downloads/`，与 API 同 SHA）：
  - `no-rev_report.json` 54,645 bytes `a5824f95…e583a`
  - `no-rev_report.md` 33,063 bytes `1835001c…c515f0`
  - `rules_redline.docx` 40,182 bytes `a5237f60…80d3c6`
  - `rules_clean.docx` 38,594 bytes `ff9ec8de…26d21d`
- 运行日志/脚本：`run-residual-2.log`、`build.log`、`testall.log`、`stub.log`、`stub-calls.jsonl`（本轮隔离桩收到 1 次调用/每次走查）、`stub-llm.mjs` 均在 `/private/tmp/lianyue-m4-a3-residual-2026-12-24/`。
- 首跑失败记录与截图：`/private/tmp/lianyue-m4-a3-residual-2026-12-24/attempt1/`。

## 5. 未覆盖 / 边界

- 本轮不重跑真实模型主链路（A2 未补；v0.10 的 24/24 主链路走查见 `docs/acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md`）；无修订态与分节 UI 只证明**界面状态**，不证明模型质量。
- 转正只把「新建 / 归入常年顾问容器」端到端点完；「关联已有案件」选项/下拉在弹窗中可见（`06-convert-dialog.png`）但未单独确认落地；`link_case` 的服务端分支本次未走查。
- 仅 headless Chrome（默认下载设置、`acceptDownloads:true`）；没有覆盖 Chrome 企业策略/用户设置「拦截自动下载」或同时多文件下载授权弹框等环境差异；没有 WPS/Word 目视、没有手工逐步点击。
- 未覆盖真实客户数据、未重新做 A4/A5，均按用户 2026-12-24 口径不做。
- **性质不变：WIP，未验收，未合并 main，未 push/tag，未重启 3090。**

## 6. 复跑方式（隔离）

```
# 1) 隔离副本 storage 的 settings：chatProvider=openai-compatible,
#    chatBaseUrl=http://127.0.0.1:3299/v1, chatModel=stub-a3-no-revisions；仅改副本，勿写文档/日志
# 2) node /private/tmp/lianyue-m4-a3-residual-2026-12-24/stub-llm.mjs
# 3) cd apps/server; PORT=3243 CASE_STORAGE_ROOT=<副本>/storage KINGLEX_DATA_ROOT=<副本>/private \
#      node dist/index.js
# 4) 初始化 ledger 后：
BASE_URL=http://127.0.0.1:3243 \
  OUT_DIR=/private/tmp/lianyue-m4-a3-residual-2026-12-24/out \
  CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' \
  RUN_ID=residual3-20261224 \
  node scripts/acceptance/ui-contract-a3-residual.mjs
```

脚本拒绝 `BASE_URL` 端口为 3090。该脚本需要隔离服务的 chat 通道指向 stub（或任意返回该无修订草稿的本地兼容服务）。每次运行都会在隔离 ledger 新建带 RUN_ID 的 3 条记录，不会删除旧记录。

## 7. 本轮改动与验证

- 新增：`scripts/acceptance/ui-contract-a3-residual.mjs`（A3 剩余 5 类场景；拒绝 3090）。
- 新增：本验收记录；`docs/handover/README.md` 与 `HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md` 增加 2026-12-24 补记（A3 剩余已覆盖、A2/A4/A5 按用户口径暂不做）。
- **未改业务代码 / 未改模板 / 未改依赖 / 未改数据库迁移。**
- `pnpm build` exit 0（09:41，日志 `build.log`）。
- `pnpm test:all` exit 0：服务端 **654/654**、Web **127/127**、Legal MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 PASS（日志 `testall.log`）。
- 走查：`A3_RESIDUAL_RESULT failed=0` — **29/29 PASS**，exit 0（日志 `run-residual-2.log`）。
