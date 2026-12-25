# 模块 6 · A 侧入口预配置说明（B 侧已完成，A 侧只需决定位置）

> 日期：2026-12-24；WIP；未 push、未打 tag、未重启 3090。
>
> **2026-12-24 17:xx 更新：已合并 main v0.155（`73ff3a0` / merge `56b42ca`）；新增第四候选 `home-more-tools`（首页「更多工具」菜单），B 侧已预置可选回调与条件菜单项，默认不传、不显示。**
> **入口具体放在哪里仍未决定，也没有启用任何可见入口。B 侧只做提醒与预配置，不替 A 侧选位置。**

## 1. 一句话

A 侧只需要决定入口放哪里：原三候选为「主导航／应用入口、案件详情页签、案件列表动作」，合并 main v0.155 后追加第四候选「首页右上『更多工具』菜单」（`home-more-tools`）。B 侧已经把隐藏深链、`workbench_case_id` 透传、iframe 地址拼装、单一打开钩子、候选文案以及「更多工具」的可选菜单项预置好，选定后只接一个回调/按钮/页签/动作即可。

**ID 命名空间提醒（D18 未做）**：组件/回调的 `caseId` 参数语义是 **B 的 `workbench_case_id`**（当前合成 fixture 为 `WB-K17`…`WB-K21`），**不是 A 侧 `CaseProfile.caseId`（通常是 `case_…`）**。真实接通前必须由适配层完成 `A caseId → workbench_case_id` 映射；未映射前把 A 原始 ID 传进来只会得到「案件不存在」，不能视为已接通。

## 2. B 侧已预配置什么

| 能力 | 位置 | 说明 |
|---|---|---|
| 候选入口菜单（仅数据，不渲染） | `apps/web/src/caseFactWorkbench.ts` `CASE_FACT_WORKBENCH_ENTRY_OPTIONS` | 四项：`main-nav` →「案件事实整理」进搜索；`case-detail-tab` →「事实整理」带 caseId；`case-list-action` →「整理事实」带 caseId；`home-more-tools` → 首页「更多工具」菜单（v0.155 新候选，进搜索）。默认全部不显示。 |
| 更多工具可选菜单项（默认不渲染） | `apps/web/src/components/TodayDashboard.tsx` | 新增可选 prop `onOpenCaseFactWorkbench?: () => void`；只有传入时才在「更多工具」下拉显示「案件事实整理」（`data-testid="case-fact-more-tools-entry"`）。`App.tsx` 当前未传，默认菜单里没有此项。 |
| 隐藏验收直链（带/不带案件） | 同文件 `buildCaseFactWorkbenchHref(caseId?)` | 无案件：`/?view=case-fact`；带案件：`/?view=case-fact&caseId=<encodeURIComponent(id)>`。 |
| 主工作台查询解析 | 同文件 `readCaseFactWorkbenchRequest(search)`；`apps/web/src/App.tsx` | 初始化时解析 `view=case-fact` 与可选 `caseId`；不是该 view 返回 `null`。 |
| 可传案件的嵌入视图 | `apps/web/src/components/CaseFactWorkbenchView.tsx` | 新增可选 prop `caseId?: string \| null`；`buildCaseFactWorkbenchEmbedUrl(url, caseId)` 把 caseId 写入 B 侧已支持的 `#case=<编码值>`；iframe、`新窗口打开` 同用该地址；页面会显示「已传入案例 ID」并提醒合成 fixture 无真实案。 |
| 单一打开钩子 | `apps/web/src/App.tsx` `openCaseFactWorkbench(caseId?: string \| null)` | 已写好切到 `case-fact` view、设置请求 caseId、离开脏预览前确认、刷新列表；**当前没有任何按钮/页签/列表动作/菜单项实际显示或调用它**，留待 A 侧拍板后接。 |
| B 应用深链接收 | `design/llm-collaboration/case-fact-workbench/app/static/app.js`（原有能力） | 启动读取 `location.hash` 的 `#case=<workbench_case_id>` → `loadDetail(caseId, {updateHash:false})`；支持 `hashchange` 与中文编码。 |
| 首页文字提醒 | `apps/web/src/components/TodayDashboard.tsx` `data-testid="case-fact-entry-hint"` | 非可点；写明入口位置由 A 侧决定、B 侧已预配置 caseId 深链与单一钩子、默认保持隐藏。 |
| 服务地址配置（原有） | `normalizeCaseFactWorkbenchUrl`、localStorage `litigation.caseFactWorkbenchUrl` | 默认 `http://127.0.0.1:18090/`；页面可改，只接 http/https。 |

## 3. A 侧拍板后怎么接（仅示意，本轮均未落地到可见 UI）

### 3.1 若选「工作台主导航／应用入口『案件事实整理』」

- 在 `TopBar.tsx` 主导航增加一个按钮（文案可用 `CASE_FACT_WORKBENCH_ENTRY_OPTIONS[0].label`），回调调用 `openCaseFactWorkbench()`；不需要带 caseId，进入 B 侧搜索页。
- 或者直接导航到 `buildCaseFactWorkbenchHref()`（隐藏直链同一套）。

### 3.2 若选「案件详情页签『事实整理』」

- 在案件页签增加一项；选中时渲染 `<CaseFactWorkbenchView caseId={workbenchCaseId} />`，或点击动作调用 `openCaseFactWorkbench(workbenchCaseId)` 切独立 view（`workbenchCaseId` 是 D18 适配层映射后的 B 案件 ID，不是 A 的 `CaseProfile.caseId` 原值）。
- 旧 `FactChronologyPanel` 仍走 vendor v1 旧流程，**不是**新两表入口，不要误接。

### 3.3 若选「案件列表动作『整理事实』」

- 在案件卡/列表行动作中调用 `openCaseFactWorkbench(workbenchCaseId)`（或 `<a href={buildCaseFactWorkbenchHref(workbenchCaseId)}>`）。`workbenchCaseId` 需由 D18 适配层映射得到；B 侧收到 `#case=<id>` 后按 workbench_case_id `loadDetail`。

### 3.4 若选「工作台首页右上『更多工具』菜单」（v0.155 新候选）

- 菜单项与点击逻辑已预置：`TodayDashboard` 的 `onOpenCaseFactWorkbench?: () => void` 传入时，在「更多工具」下拉顶部显示「案件事实整理」，点击即关闭菜单并调用回调。
- A 侧决定采用时，只需在 `App.tsx` 的 `<TodayDashboard ... />` 上补一行 `onOpenCaseFactWorkbench={() => openCaseFactWorkbench()}`（如需固定带某案，传 `() => openCaseFactWorkbench(workbenchCaseId ?? undefined)`，需先完成 D18 映射）。**当前未传，因此菜单中不显示。** 同时：① `case-fact-entry-hint` 已门控 `{!onOpenCaseFactWorkbench && ...}`，传入回调后自动隐藏，避免与已显示入口矛盾；② `caseFactWorkbenchEntry.test.ts` 中 `assert.doesNotMatch(app, /onOpenCaseFactWorkbench=/)` 是锁定“默认未传”的断言，启用回调时应同步改为“已传入”的正向断言并复跑（这是上线启用步骤的一部分，不是代码 bug）。

## 4. 仍未做 / 限制（不得宣称为已接入）

- **未添加任何可见入口**：TopBar 没有「案件事实整理」按钮；CaseContextBar 没有「事实整理」新页签；案件列表没有「整理事实」动作；首页「更多工具」菜单没有「案件事实整理」项（`App` 未传 `onOpenCaseFactWorkbench`）。默认只能隐藏直链进入。提示 `case-fact-entry-hint` 仅在未传入回调时显示。
- **未接真实 A 数据**：B 侧仍只跑 `SyntheticWorkbenchProvider`（fixture 案件 ID：`WB-K17`…`WB-K21`）。从 A 侧传真实案件 ID 时，B 会按契约尝试 `#case=<id>`，但合成数据查不到该案，会显示「案件不存在」——这是预期，不代表真实联调。待 D18 `HttpWorkbenchProvider`、权限、真实模型网关、部署（D19）决定后才可宣称真实可用。
- 未改旧 `FactChronologyPanel` / `factChronology*.ts`，未改 B 的写作接口、未改数据库。

## 5. 本轮验证

### 5.1 2026-12-24 合并 main v0.155 后复跑（含独立复审修复后的最新结果）

- **合并后初测**：服务端 751/751、Web 266/266、B 174 OK。**独立复审修复后最终复跑**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **752/752**、Web **267/267**、MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**；B 侧 `case-fact-workbench` **175 tests OK**（含新增默认数据目录守卫）；日志 `/private/tmp/b-review-fixes-2026-12-24-logs/`。
- 真 Chrome（隔离 3248 main + 18090 B，实际合并后构建）：首页新布局（万能工作入口 / 本月关键日程 / 全宽日程与待办）正常；两条隐藏提示可见；**打开「更多工具」菜单后无「案件事实整理」项**（`data-testid=case-fact-more-tools-entry` count=0）；`/?view=case-fact&caseId=WB-K17` iframe src=`http://127.0.0.1:18090/#case=WB-K17`，fixture 详情正常；pageerror=0；首页无 4xx，详情仅预期 tables 404。截图 `/private/tmp/b-merge-v0155-ui-2026-12-24b/`。
- B 侧 UI 回归复跑：模块 5 委托手续向导 E2E **4/4 PASS**、consoleErrors=0（修复后：`/private/tmp/b-review-fixes-ui-m5-2026-12-24/out/wizard-report.json`）；模块 4 合同审查 A3 剩余场景真实 Chrome **29/29 PASS**、pageerror/console=0（修复后：`/private/tmp/b-review-fixes-ui-m4-2026-12-24/out/a3-residual-ui-report.json`）。
- 本次日志：`/private/tmp/b-merge-v0155-2026-12-24-logs/{build.log,testall.log,b-workbench-tests.log,m4-a3-residual-ui.log,m5-ui-e2e.log}`（合并后初测）、`/private/tmp/b-review-fixes-2026-12-24-logs/`（复审修复后）；隔离服务已停。
- **独立复审修复（见 [复审记录](../acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)）**：URL 归一化只改 pathname（`ef85ae1`）、提示门控 `!onOpenCaseFactWorkbench`（`ef85ae1`）、`FilingDraft` 保存二审阶段律师费（`42f335e`）、非民事固定收费拒绝该字段（`42f335e`）、B 默认数据目录移出仓库树（`03187c9`）。
- 补充说明：模块 5 E2E 首次因 PATH 未带 bundled Python 缺 lxml 失败；补正 PATH 后 4/4 通过，不是功能回归。

### 5.2 本轮前置验证（合并 main 前）

- 定向 `apps/web/src/caseFactWorkbenchEntry.test.ts`：**3/3 PASS**（原有 2 项 + 新增 1 项预配置）；源码断言确保 TopBar/主导航没有新增可见入口。
- B 侧 `tests/test_ui_static.py` 新增 1 项 `#case=` 深链契约断言；B 侧全套 **174 tests OK**（源 venv Python 3.9.6，`PYTHONDONTWRITEBYTECODE=1`）。
- 主仓 `pnpm build` **exit 0**；`pnpm test:all` **exit 0**：服务端 **659/659**、Web **131/131**、MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**。
- **真 Chrome（隔离主服务 3246 + B 应用 18090，未碰 3090）**：
  - 打开 `/?view=case-fact`：iframe src 为 `http://127.0.0.1:18090/`，B 搜索页正常载入；主导航无「案件事实整理」按钮；
  - 首页提醒含「入口具体放在哪里由 A 侧决定」「B 侧已预配置 caseId 深链与单一打开钩子」；首页无「案件事实整理」按钮；
  - 打开 `/?view=case-fact&caseId=WB-K17`：iframe src 为 `http://127.0.0.1:18090/#case=WB-K17`，B 合成 fixture 详情「青禾设备与明川商贸交付记录」成功显示；页面提醒当前仍是合成 MVP；
  - 打开 `/?view=case-fact&caseId=真实案件-X`：B 显示「案件加载失败：案件不存在: 真实案件-X」，验证真实 A 案件 ID 不能假装已接通；
  - 合法路径 pageerror=0；fixture 详情请求 `/api/cases/WB-K17/tables?revision=latest` 返回 404（该 fixture 暂无两表，页面按空成果处理），不属于脚本异常。
  - 截图：`/private/tmp/m6-entry-preconfig-ui-2026-12-24/01-hidden-search.png`、`02-home-hint.png`、`03-hidden-caseId-WB-K17.png`、`04-hidden-caseId-real-not-connected.png`；隔离进程已停。
- 日志：`/private/tmp/m6-entry-preconfig-2026-12-24-logs/{build.log,testall.log,b-workbench-tests.log}`。
- **未做**：WPS/Word 无关；真实 A 数据、真实模型、同源部署未做；未新增任何可见入口。main 的完整浏览器回归脚本未全部重跑（只做首页/隐藏页/模块 4/5 定向 E2E）；未 push、未打 tag、未重启 3090。
