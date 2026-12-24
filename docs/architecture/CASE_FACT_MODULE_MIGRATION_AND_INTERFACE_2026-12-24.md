# 案件事实整理（新版两表）迁入与主工作台接洽预留 · 模块归属评估（2026-12-24）

> **任务**：「`/Users/zhou/Downloads/case fact` 工作夹内的事实模块已经做好了，把它拉入本工作区内；评估作为工作台中哪个模块，顺带把与主工作台的预留接口界面的代码写好，供 A 侧决定如何选择入口、接洽模块。」
> **迁入源**：`/Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration`（源工作树 `workbench-dev/integration`，分支 `quality/skill-audit-20261224`，HEAD `a273b56`，源验收标签 `workbench-qa-close-20261224`）。
> **2026-12-24 追加决定（用户）**：**直接替换旧 `skills/legal-fact-chronology`（v1.1.0 / fact-chronology-1.0）**。已执行：`skills/legal-fact-chronology` 换成 case-fact-reader（83 文件、逐字节副本，`SKILL.md` 的 name=case-fact-reader）；旧 v1 runtime 移至 `apps/server/vendor/legal-fact-chronology-v1/`，仅供尚未迁移的旧 FactChronologyPanel/factChronology*.ts 兼容。**给 A 侧接手的特别提示：新版两表模块还没有在主工作台做入口接口位置**——只有隐藏 `/?view=case-fact` + 首页文字提示；无顶栏按钮、无案件页签、无案件列表入口。详见 [A 侧接手提示](../handover/A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md)。下文旧版“不得替换/未动旧技能”的表述以本条为准。
> **性质**：WIP；模块 B 侧为**合成工作台 MVP**（未接真实 A 数据、默认 fixture 模型网关）；本轮做了**迁入 + 评估 + 隐藏的预留接洽界面 + skill 替换**，不改主导航/案件页签/案件列表入口。未 push、未打 tag、未重启 3090。 2026-12-24 当日后续已补 B 侧入口预配置，见 §七（仍无可见入口）。

## 一、模块归属评估（建议）

**建议归入：模块 6「案卷梳理」→「事实整理」（新版两表）子域；不新增第 9 个模块。**

- 该模块的输入是本案案卷（扫描/OCR/文本/图片），输出是**人物关系表 + 案情大事记**（每条重要事实带原件/页段/短引出处）。这正是 `docs/architecture/modules.md` 中模块 6 「案卷梳理」的职责范围：事实时间轴、法律主体与法律关系、单案结构化事实底座（`CaseFactSheet`）。
- 它**不是**模块 7（不写律师函/申请书等法律文书）、不是模块 3（不是团队协同）、也不是模块 5（不是委托手续）。它会对**模块 2 的案件搜索/案卷读取**有只读依赖，但数据入口是适配层，不取得模块 2 的案件台账所有权。
- 模块 6 现有旧事实线：`apps/server/src/factChronology*.ts` + `apps/web/src/components/FactChronologyPanel.tsx` + 旧 `legal-fact-chronology`（v1.1.0 / `fact-chronology-1.0`；2026-12-24 已从 skills 移入 `apps/server/vendor/legal-fact-chronology-v1/` 兼容副本）。新模块使用 **`case-fact-reader`（直出两表：`scripts/tables.py build/check`）**，runtime 自报 `2.0.0-dev / fact-chronology-2.0`。
- **2026-12-24 用户决定：直接替换 `skills/legal-fact-chronology` 为 case-fact-reader（83 文件逐字节副本）。** 已执行；`factChronologyBridge.ts` 的 `LEGAL_FACT_CHRONOLOGY_ROOT` 改指 vendor 的旧 v1 兼容副本，旧「事实梳理」面板/服务仍走旧 v1 流程且**不是新两表入口**。源交付 D20 原「不得替换」边界被此决定取代；旧面板迁移/去留、同案 A/B 互斥、reader runtime 分发范围等仍由 A 侧接手决定。**A 侧注意：新版两表在主工作台未做入口接口位置（只有隐藏 `/?view=case-fact`）。**
- 待 A 侧决定后，比较自然的归位方式是：模块 6 下增加「案件事实整理（两表）」子视图/子域（可对应现有「事实梳理」页签的后续替换或并列），**不是现在直接占位**。

## 二、已迁入本仓库的内容

迁入位置保持源目录相对布局，使 `case-fact-workbench/app/settings.py` 的默认路径（`case-fact-workbench` 与 `case-fact-reader` 同级）成立：

| 仓库路径 | 内容 |
|---|---|
| `design/llm-collaboration/case-fact-workbench/` | 独立 FastAPI 应用：`app/`（workbench 适配层、processing、static UI）、`fixtures/`（合成工作台 5 案）、`tests/`（迁入时 173 项；预配置追加深链契约 1 项后 174 项）、`pyproject.toml`、`requirements.lock.txt`、`scripts/check_mvp_boundaries.py` |
| `design/llm-collaboration/case-fact-reader/` | 新版两表 skill：`SKILL.md`、`scripts/tables.py`、`assets/`、`references/`、`runtime/`（v2）、`tests/`（14 项） |
| `design/llm-collaboration/*.md` | `WORKBENCH_UI_SPEC.md`、`WORKBENCH_MVP_CONTRACT.md`、`MVP交付边界说明.md`、`HANDOVER.md`、`RELEASE_NOTES.md`、`SPEC*.md` 等源设计与交接文档 |
| `design/llm-collaboration/quality-audit-20261224/` | 源交付 D01–D20 质量体检/决策台账/独立复核记录 |

**未迁入**：源仓库的 `.git`/worktree、`workbench-dev/venv`、chrome profile、runtime `*.sqlite3`、logs、`validation/`（真实案卷）、`workbench-dev/integration/legal-fact-chronology/` 根旧项目。**`skills/legal-fact-chronology` 已替换为新版 case-fact-reader**；旧 v1 runtime 移至 `apps/server/vendor/legal-fact-chronology-v1/`；现有 `factChronology*` 旧代码本轮仅改 bridge 常量指向 vendor legacy（未迁移到新契约）。
**迁入适配**：`design/llm-collaboration/case-fact-workbench/scripts/check_mvp_boundaries.py` 与 `tests/test_architecture_boundary.py`：源库根旧项目 `legal-fact-chronology/` 和基线提交 `7caa31f` 不在迁入仓库中 → 2 项源库专项检查明确 **SKIP**；D20 决定替换后「external_a_skill_readonly」改为检查新 skill 已替换/旧 v1 在 vendor 兼容副本，原「替换负向契约」检查退役为 SKIP。当前 **PASS=6 SKIP=3 FAIL=0**（不伪造 PASS）；测试相应接受 PASS/SKIP。其他产品代码、fixture、测试不变（源件仅在前一步已适配 2 项，另加本次边界适配）。

## 三、主工作台预留接洽界面（本轮新增）

> 入口位置**未定**（由 A 侧决定）。因此只做隐藏验收直链 + 非可点提示，**不加主导航项、不设案件页签、不设案件列表按钮、不改 `FactChronologyPanel`**。

- `apps/web/src/caseFactWorkbench.ts`（新）：隐藏直链常量 `/?view=case-fact`、默认独立服务地址 `http://127.0.0.1:18090/`、localStorage key、URL 归一化（只接受 http/https，非法回退默认）、`isCaseFactWorkbenchView()`。
- `apps/web/src/components/CaseFactWorkbenchView.tsx`（新）：「模块 6 · 预留嵌入视图（入口由 A 侧决定）」。顶部可改「服务地址」并「应用并刷新」/「新窗口打开」；主体 `<iframe title="案件事实整理工作台" src="…">` 嵌入独立事实整理工作台；页面明确标注它仍是合成工作台 MVP、尚未接入真实工作台案件/案卷/权限数据、入口/同源挂载/真实数据适配由 A 侧决定。
- `apps/web/src/App.tsx`：`viewMode` 联合类型加 `case-fact`；仅当 `?view=case-fact` 时进入隐藏分支（与 `?view=contract` 同一模式），默认仍 `today`。
- `apps/web/src/components/TopBar.tsx`：仅把 `viewMode` 联合类型加 `case-fact`，**没有**增加按钮/导航项。
- `apps/web/src/components/TodayDashboard.tsx`：新增与合同审查同样的首页隐藏提示 `data-testid="case-fact-entry-hint"`（非可点、不触发入口）：说明模块已迁入、B 侧 MVP 独立进程、入口与数据接洽由 A 侧确定、当前隐藏验收直链 `/?view=case-fact`。
- `apps/web/src/caseFactWorkbenchEntry.test.ts`（新）：URL 归一化/隐藏 view 判定 + 源码接线断言（App 隐藏分支、首页 hint、TopBar 无入口按钮）。

**本轮没有做的（留给 A 侧决定后再做）**：真实工作台数据适配 `HttpWorkbenchProvider`、真实案件/材料/页图映射、鉴权/角色权限、同源路由前缀改造、是否将新模块设为顶栏/案件页签/列表动作入口、旧 `FactChronologyPanel` 的替换或并存。**没有读取或写入真实案卷，没有改任何数据库/迁移，没有改主服务 API。**

## 四、A 侧待决定 / 接洽清单

1. **入口**（`WORKBENCH_UI_SPEC.md` §5.1 给出三种候选）：主导航/应用入口「案件事实整理」、案件详情页签「事实整理」、案件列表动作「整理事实」。当前一律未做，只有 `/?view=case-fact` 隐藏验收直链 + 首页 hint。决定后：`App.tsx` 已有 `case-fact` 分支可直接由入口 `setViewMode('case-fact')` 进入；若要直接嵌以单案/`caseId` 进入，需要 B 侧/适配层决定 `workbench_case_id` 传递方式。
2. **部署形态（D19）**：源交付推荐**独立端口/进程**（`127.0.0.1:18090`，与主工作台 3090 不同源），不做同源 base path；若 A 侧要同源挂载，必须先定非 `/api` 前缀、统一 base path、A/B 路由命名空间与 CSRF/Origin 安全边界。当前隐藏界面按独立端口 iframe 预留；地址可在页面里改（localStorage `litigation.caseFactWorkbenchUrl`）。
3. **真实数据适配（D18）**：B 侧当前唯一 provider 是 `SyntheticWorkbenchProvider`（fixtures 合成工作台），**没有** `HttpWorkbenchProvider`。要接真实工作台，A 侧需确认并提供的只读接口/字段：案件搜索分页、案件详情、已扫描案卷清单（文件版本/摘要/页数/扫描/OCR 状态）、页文本/预览、`can_edit` 权限；以及是否接受 N+1/watcher 等实现细节和脱敏/隔离验收。未决定前不得冒充已读取真实案卷。
4. **权限/审计（D08）**：真实登录/角色/细粒度 `can_view/can_review/can_export` 未定；当前只有 `get_case().can_edit` 占位门禁、actor 自报。
5. **真实模型网关（D15）**：默认 `fixture`；`http` 网关的真实协议/鉴权/计费/限流/密钥未联调。
6. **真源与旧模块 6 关系（D20）**：**已按用户 2026-12-24 决定直接替换 `skills/legal-fact-chronology` 为 case-fact-reader 2.0**（旧 v1 runtime 在 vendor 作旧面板兼容）。但旧 `FactChronologyPanel`/`factChronology*.ts` 仍走旧 v1、**没有改接新两表**；旧面板迁移/下线、同案 A/B 互斥、reader runtime 分发范围、真实模型/权限仍待 A 侧接手。**新版两表主工作台入口接口位置未做。**
7. **其它已记在源交付台账的待定项**（不改本轮结论）：D02 暂停候选发布、D07 两阶段复核/摘要/finalize、D11/D12 真模型幂等与预算、D13 pending 排队、D16 数据目录与多 worker、D17 打包/Python 3.12、D10 品牌文案等。详见 `design/llm-collaboration/quality-audit-20261224/批次4-D18D19D20-架构边界与决策台账.md`。

## 五、验证记录

- 迁入的 `case-fact-workbench` 全套 unittest（用源 Python 3.9.6 venv：`/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python`，`PYTHONDONTWRITEBYTECODE=1`）：**Ran 173 tests, OK**。
- 迁入的 `case-fact-reader` 根测试：**Ran 14 tests, OK**。
- `check_mvp_boundaries.py`：**SUMMARY PASS=6 SKIP=3 FAIL=0**（SKIP = `reader_runtime_manifest_hashes`、`branch_untouched_a_and_old_project`（迁入仓库无源库根旧项目/基线提交）、以及 D20 决定替换后退役的 `negative_replacement_contract`；`external_a_skill_readonly` 已改为检查 `skills/legal-fact-chronology` 已是 case-fact-reader 且旧 v1 在 vendor 兼容副本；`boundary_docs`、`product_no_http_provider_or_a_bridge` 等 PASS）。
- **D20 技能替换后主仓定向 `server` tests：659/659 pass**（新增 `caseFactSkillReplacement.test.ts` 3 项：新 skill 已替换、旧 v1 在 vendor 兼容副本、skills 副本与 design 源逐字节一致；旧 factChronology 测试通过 vendor v1 兼容路径继续通过）；旧面板与新两表关系待 A 侧决定。
- 主仓 `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **659/659**（`caseFactWorkbenchEntry.test.ts` 2 项 + `caseFactSkillReplacement.test.ts` 3 项）、Web **130/130**、Legal MCP **4/4**、Python 委托生成器 141/141、执行计算 1/1、module7 PASS（日志 `/private/tmp/m6-casefact-2026-12-24-logs/testall.log` 为迁入时；替换后日志 `/private/tmp/m6-skillreplace-2026-12-24-logs/testall.log`）。
- 真 Chrome 隐藏接洽面实测（隔离主服务 3245 + 迁入后的 B 应用 18090；临时目录 `/private/tmp/m6-casefact-ui-2026-12-24/`）：
  - 打开 `/?view=case-fact`：出现「案件事实整理」「模块 6 · 预留嵌入视图（入口由 A 侧决定）」；
  - 页面 iframe 成功载入迁入的 B 应用标题「案件事实整理 · 人物关系表与案情大事记」（合成工作台列表可见）；
  - `/` 首页出现 `case-fact-entry-hint` 提示，**无**名为「案件事实整理」的按钮；console/pageerror=0；
  - 截图：`/private/tmp/m6-casefact-ui-2026-12-24/01-case-fact-hidden-view.png`、`02-case-fact-home-hint.png`。
- **未验证/未做**：真实 A 数据适配、真实模型网关、真实登录权限、同源部署、B 侧最新前端的完整点击回归（源交付已注明其 173 项为 HTTP/静态测试，非最新浏览器回归）；WPS/Word 目视无关。B 的 `sealed` 不等同 A 确认版，不写 A 案库。

## 六、复跑命令（迁入后）

```
# B 侧（用源 venv 或任何装有 fastapi/uvicorn/httpx 的 Python 3.9）
cd design/llm-collaboration/case-fact-workbench
PYTHONDONTWRITEBYTECODE=1 <venv>/bin/python -m unittest discover -s tests -p 'test*.py'
PYTHONDONTWRITEBYTECODE=1 <venv>/bin/python scripts/check_mvp_boundaries.py
cd ../case-fact-reader
PYTHONDONTWRITEBYTECODE=1 <venv>/bin/python -m unittest discover -s tests -p 'test*.py'

# 独立起 B 应用（勿把 WORKBENCH_DATA_DIR 写到仓库内）
cd design/llm-collaboration/case-fact-workbench
WORKBENCH_DATA_DIR=/private/tmp/<隔离目录>/b-data <venv>/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 18090

# 主工作台起在 3245（隔离），初始化 ledger 后打开
#   http://127.0.0.1:3245/?view=case-fact
```

> 源交付的独立边界说明与决策台账随子树完整保留：`design/llm-collaboration/MVP交付边界说明.md`、`design/llm-collaboration/quality-audit-20261224/批次4-D18D19D20-架构边界与决策台账.md`。本轮是迁入 + 接洽预留，**不改变源交付「合成工作台 MVP / 未联调真实 A」的结论**。

## 七、2026-12-24 后续：A 侧入口预配置（B 侧，默认仍不可见）

> 用户当日口径：模块 6 的 A 侧入口**只做提醒 A 侧决定入口具体放哪里；B 侧负责预先配置好，方便 A 侧决定后快速对接**。

- **仍未决定/未启用任何可见入口**：无顶栏按钮、无案件页签、无案件列表动作；`TodayDashboard` 仅非可点 hint。
- B 侧已预置：`CASE_FACT_WORKBENCH_ENTRY_OPTIONS` **四候选文案**（原三候选 + 合并 main v0.155 后新增 `home-more-tools` 首页「更多工具」）；隐藏深链 `/?view=case-fact` 与 `&caseId=<id>`；`CaseFactWorkbenchView` 可选 `caseId` prop 并拼 B 已支持的 `#case=<id>`；`App.tsx` 预置 `openCaseFactWorkbench(caseId?)` 单一钩子（尚无可见 UI 调用）；`TodayDashboard` 预置可选 `onOpenCaseFactWorkbench?` 与条件菜单项（**App 未传，默认不显示**）。
- **2026-12-24 已合并 main v0.155**：merge `56b42ca`（第二父 `73ff3a0`）；随后 `8832fef` 增加第四候选默认隐藏项。真实合并后 build/test:all 全绿（Server 751/751、Web 266/266、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；模块 4 A3 E2E 29/29、模块 5 向导 E2E 4/4、隐藏 case-fact/caseId 真 Chrome 通过。详见 [main v0.155 评估](MAIN_V0.155_INTEGRATION_ASSESSMENT_2026-12-24.md)。
- B 侧合成数据限制不变：fixture 仅 `WB-K17`…`WB-K21`；A 侧真实案件 ID 需待 D18 真实适配后才可打开，不能宣称已联调。
- 完整对接说明：[CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md](CASE_FACT_ENTRY_PRECONFIG_2026-12-24.md)。
