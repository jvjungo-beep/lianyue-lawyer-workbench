# 给 A 侧接手：案件事实整理（新版两表）——⚠️ 入口接口位置未做

> **特别提示（A 侧接手先看）**：新版「案件事实整理」（模块 6 · 事实整理两表）**在主工作台还没有做入口接口位置**：没有主导航按钮、没有案件详情页签、没有案件列表动作。当前只有隐藏验收直链 `/?view=case-fact`（iframe 嵌独立 B 应用）与首页一条**非可点**文字提示 `case-fact-entry-hint`。**不要把它当作已经接入的入口，也不要宣称已接真实工作台数据。**
>
> **2026-12-24 B 侧预配置已补；当日已合并 main v0.155**：A 侧只需决定入口位置；B 侧已把带 `caseId` 的隐藏深链、可传 `caseId` 的 `CaseFactWorkbenchView`、单一 `openCaseFactWorkbench(caseId?)` 钩子与四个候选文案（新增 v0.155 首页「更多工具」）预置好。拍板后接一个按钮/页签/动作/回调即可，详见 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。默认仍全部不可见。
>
> 日期：2026-12-24；WIP；未 push、未打 tag、未重启 3090。

## 1. 本轮已经做什么

- 已将 `/Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration`（源 `quality/skill-audit-20261224`）整棵迁入本仓库 `design/llm-collaboration/`：
  - `case-fact-workbench/`：独立 FastAPI B 应用到 `app/`、fixtures、tests（迁入时 173；2026-12-24 预配置追加深链契约 1 项后 174）；
  - `case-fact-reader/`：新版两表 reader skill（`SKILL.md`、`scripts/tables.py`、`runtime/`）；
  - 源 UI/MVP 契约/边界说明/质量 audit 记录原样保留。
- **按用户 2026-12-24 决定直接替换旧技能** `skills/legal-fact-chronology`：
  - 现 `skills/legal-fact-chronology/` 是 **`case-fact-reader` 的逐字节副本**（83 个文件：`SKILL.md` 的 `name: case-fact-reader`、`scripts/tables.py`、`assets/`、`references/`、`runtime/`、`tests/`、requirements）。
  - 旧 v1.1.0 / `fact-chronology-1.0` 运行时**没有删除**，移到了 `apps/server/vendor/legal-fact-chronology-v1/`，仅供**尚未迁移的旧「事实梳理」面板/`factChronology*.ts` 旧流程**继续运行（`factChronologyBridge.ts` 的 `LEGAL_FACT_CHRONOLOGY_ROOT` 指向该兼容副本）。
  - 因此：**旧「事实梳理」页签仍是旧 v1 流程，不是新两表模块的入口**；本轮没有把旧面板改接新模块。
- 主工作台**仅预留**隐藏接洽界面：
  - `apps/web/src/caseFactWorkbench.ts`、`apps/web/src/components/CaseFactWorkbenchView.tsx`；
  - `App.tsx` 仅 `?view=case-fact` 进入 `CaseFactWorkbenchView`；
  - `TodayDashboard.tsx` 仅有 `data-testid="case-fact-entry-hint"` 非可点提示；
  - `TopBar.tsx` 只扩 viewMode 类型，**没有**加按钮；没有改案件页签和案件列表。
  - 默认嵌入地址 `http://127.0.0.1:18090/`；页面可改服务地址（localStorage `litigation.caseFactWorkbenchUrl`），也可新窗口打开。
  - **A 侧入口预配置（2026-12-24 同日追加，无可见入口）**：`CASE_FACT_WORKBENCH_ENTRY_OPTIONS`（四候选菜单，仅数据：原三候选 + v0.155 `home-more-tools`）；`/?view=case-fact&caseId=<id>` 隐藏深链解析；`CaseFactWorkbenchView` 新增 `caseId?` prop，嵌入地址自动拼 B 已支持的 `#case=<id>`；`App.tsx` 备好 `openCaseFactWorkbench(caseId?)` 唯一钩子但未接任何可见按钮/页签/动作；`TodayDashboard` 新增可选 `onOpenCaseFactWorkbench?`，传入时才在「更多工具」显示「案件事实整理」，**当前 App 未传，默认菜单无此项**。详见 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。

## 2. ⚠️ 没有做 / 等 A 侧决定

1. **入口接口位置（最重要）**：没有决定/实现正式入口。可选项见 `design/llm-collaboration/WORKBENCH_UI_SPEC.md` §5.1：
   - 主导航/应用入口「案件事实整理」；
   - 案件详情页签「事实整理」；
   - 案件列表动作「整理事实」；
   - **v0.155 新候选：首页右上「更多工具」菜单 →「案件事实整理」**。
   目前只有隐藏 `/?view=case-fact`（及 `&caseId=` 隐藏深链）。**B 侧已预配置**：A 侧拍板后，主导航可调用 `openCaseFactWorkbench()`；案件页签/列表动作可调用 `openCaseFactWorkbench(workbenchCaseId)` 或渲染 `<CaseFactWorkbenchView caseId={workbenchCaseId}/>`；若选「更多工具」，给 `TodayDashboard` 传 `onOpenCaseFactWorkbench={() => openCaseFactWorkbench()}`（可选菜单项已预置，默认不传不显示；传入后隐藏 hint 会自动隐藏）。**注意 `workbenchCaseId` 是 B 的 `workbench_case_id`（fixture `WB-K17`…），不是 A 的 `CaseProfile.caseId` 原值（`case_…`）；真实 A 数据映射（D18）未做，须由适配层转换。** 接口位置仍由 A 侧决定，B 侧没有添加任何可见入口；详见 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。
2. **真实数据适配（D18）未做**：B 应用当前唯一 provider 是 `SyntheticWorkbenchProvider`（fixtures 合成工作台 5 案），**没有** `HttpWorkbenchProvider`、没有接真实 A 案件搜索/材料/页图/权限。隐藏页顶部已写明“未接入真实工作台案件、案卷或权限数据”。
3. **部署形态（D19）**：当前按独立 FastAPI 进程/端口 18090（不同源 iframe）预留；同源路由前缀/反向代理/CSRF 等未做。
4. **旧面板迁移**：旧 `FactChronologyPanel` + `factChronology*.ts` 仍走 `apps/server/vendor/legal-fact-chronology-v1/` 的旧 v1 契约，与新 `skills/legal-fact-chronology`（case-fact-reader 2.0）不是同一条流程。旧面板是保留、改接新两表还是下线，由 A 侧定；不要误把它当新入口。
5. 真实登录/角色/细粒度权限（D08）、真实模型网关（D15）、两阶段复核/摘要/发布对齐（D07）、同案 A/B 互斥（D20 余项）等仍未做/待定。
6. **不要把 B 的 `sealed` 当作 A 确认版**；B 不写 A 案库，B 数据在自身 `WORKBENCH_DATA_DIR`（**2026-12-24 起默认在用户本机私有目录 `~/.litigation-harness/case-fact-workbench/`，不再回退仓库 `var/`**；仍请显式指定 `WORKBENCH_DATA_DIR`，勿写进仓库或共享/同步目录）。

## 3. 怎么在本机看当前隐藏验收

```
# 1) B 应用（独立端口；数据放隔离 dir，不写仓库）
cd design/llm-collaboration/case-fact-workbench
WORKBENCH_DATA_DIR=/private/tmp/<dir>/b-data \
  "/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python" -m uvicorn app.main:app --host 127.0.0.1 --port 18090

# 2) 主工作台（3090 或隔离端口如 3245）启动并初始化 ledger 后打开
http://127.0.0.1:<port>/?view=case-fact
```
主页 `/` 只出现一条 `case-fact-entry-hint` 文字，没有按钮。真 Chrome 验证：隐藏 `/?view=case-fact` 的 iframe 能载入迁入的 B 应用搜索页；console/pageerror=0。截图 `/private/tmp/m6-casefact-ui-2026-12-24/`。

## 4. 验证记录（2026-12-24）

- 迁入时主工作台 `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **659/659**、Web 130/130、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS（新增 2 个 caseFactWorkbench entry 测试 + 3 个 caseFactSkillReplacement 测试）。
- **2026-12-24 独立复审修复后最终复跑**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **752/752**、Web **267/267**、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS；B 侧 **175 tests OK**；模块 4 A3 Chrome **29/29**、模块 5 向导 E2E **4/4**；草稿恢复保留 `secondInstanceFee`、非民事固定收费拒绝该字段、URL 查询参数归一化/提示门控修复均已测试。见 [独立复审记录](../acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)。
- **2026-12-24 合并 main v0.155 后复跑（修复前）**：merge `56b42ca` + 入口候选 `8832fef`；`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **751/751**、Web **266/266**、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS；B 侧 174 tests OK；真 Chrome 真实合并构建：首页 v0.155 新布局、打开「更多工具」菜单无「案件事实整理」项（count=0）、`&caseId=WB-K17` 仍进入 fixture 详情；模块 4 A3 29/29、模块 5 向导 E2E 4/4 通过。详见 [main v0.155 评估](../architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md) 与 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。
- **2026-12-24 入口预配置追加后复跑（合并 main 前）**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 659/659、Web **131/131**、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS；B 侧 **174 tests OK**；真 Chrome 验证隐藏 `&caseId=WB-K17` iframe 进入 fixture 详情；详见 [入口预配置说明](../architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。
- 迁入 `case-fact-workbench`：**173 tests OK**（使用源 venv Python 3.9.6；其中源交付期只读边界检查已按本仓/新决定适配：部分如实 SKIP）；预配置追加 1 项后 **174 tests OK**。
- 迁入 `case-fact-reader` 根 tests：**14 tests OK**。
- `check_mvp_boundaries.py`（当前）：**PASS=6 SKIP=3 FAIL=0**（SKIP 为源库根旧项目/基线缺失相关 2 项 + 原「替换负向契约」因 D20 已决定替换而退役；`external_a_skill_readonly` 已改为检查新 skill 已替换、旧 v1 在 vendor 兼容副本）。
- 迁入前后的全部差异/决定见 [CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md](../architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md) 与 `design/llm-collaboration/quality-audit-20261224/批次4-D18D19D20-架构边界与决策台账.md` 顶部后续决定补记。
- **未做**：真实 A/B 联调、真实模型、真实浏览器完整点击回归（源交付也仅最新静态/HTTP 测试）、WPS/Word 无关。

## 5. 相关文件

- 评估：`docs/architecture/CASE_FACT_MODULE_MIGRATION_AND_INTERFACE_2026-12-24.md`
- **A 侧入口预配置（B 侧，默认不可见）**：`docs/architecture/CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md`
- main v0.155 合并评估：`docs/architecture/MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md`
- 隐藏界面：`apps/web/src/components/CaseFactWorkbenchView.tsx`、`apps/web/src/caseFactWorkbench.ts`
- B 应用 / skill：`design/llm-collaboration/case-fact-workbench/`、`design/llm-collaboration/case-fact-reader/`
- 替换后的 builtin skill：`skills/legal-fact-chronology/`（case-fact-reader）
- 旧 v1 兼容：`apps/server/vendor/legal-fact-chronology-v1/` + `apps/server/src/factChronologyBridge.ts`
- 源决定台账：`design/llm-collaboration/quality-audit-20261224/批次4-D18D19D20-架构边界与决策台账.md`
