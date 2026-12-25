# 最新 main（v0.155）拉取与 B 侧接入评估

- 日期：2026-12-24
- **评估时快照（已被后记覆盖）**：当时分支 `integration/b-side-on-v0.147` HEAD `3758837`（WIP，工作树干净）；已 `git fetch origin main --tags`，只更新远端引用，未合并、未改动工作树；当时 `origin/main` 为 `73ff3a0`（tag v0.155），相对它 ahead 107 / behind 150；trial merge 在 `/private/tmp/lianyue-main-merge-eval-2026-12-24` 进行并已清理。

> **2026-12-24 17:xx 后记（已执行，覆盖上面「未合并」的评估时状态）**：用户批准后已实际合并 main v0.155，merge commit **`56b42ca`**（第一父 `f00d195`，第二父 `73ff3a0`）；4 处冲突按 §3.2 方案解决。合并后按新首页追加 B 侧入口预配置：`CASE_FACT_WORKBENCH_ENTRY_OPTIONS` 增加 `home-more-tools`，`TodayDashboard` 增加默认不生效的可选 `onOpenCaseFactWorkbench?` 菜单项（`8832fef`）；App 仍未传入，默认无可见入口。实际合并后复跑：`pnpm build` exit 0；`pnpm test:all` exit 0（Server **751/751**、Web **266/266**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）；B 侧 **174 tests OK**；真 Chrome 首页/「更多工具」默认无案件事实项/隐藏 `caseId=WB-K17` 通过；模块 4 A3 残留 E2E **29/29**、模块 5 向导 E2E **4/4** 通过。实际合并后日志 `/private/tmp/b-merge-v0155-2026-12-24-logs/`、UI 证据 `/private/tmp/b-merge-v0155-ui-2026-12-24b/`、`/private/tmp/b-merge-v0155-ui-m5-2026-12-24/`、`/private/tmp/b-merge-v0155-ui-m4-2026-12-24/`。未 push、未打 tag、未重启 3090。**后续独立复审修复（`42f335e`、`ef85ae1`、`03187c9`）：Server 752/752、Web 267/267、B 175 tests OK；本评估中 751/266/174 为修复前合并实测数字。** 详细复核见交接。

## 1. 一句话结论

**可以接，风险低，建议用一次 merge（不要 rebase 107 个 B 侧提交）把 `origin/main`（v0.155）并入 B 侧整合分支。** Trial merge 只有 4 个文件冲突（2 个文档索引、1 个 shared 类型末尾追加、1 个首页组件导入/状态），均为可机械合并的「双方新增」；解决后试用构建、全量测试与真 Chrome 冒烟全部通过。main v0.148–v0.155 没有模块 4/5/6 的替代实现，B 侧工作不会被覆盖。

## 2. main 从 v0.147 到 v0.155 发生了什么

| 版本 | 主题 | 对 B 侧模块 4/5/6 的影响 |
|---|---|---|
| v0.148 | 模块 7 模板中心/风格库、DOCX 安全与生成代际加固；TopBar 统一为「文书起草」 | 不改 B 的合同审查/委托手续/事实整理；App/TopBar 有改动，auto-merge |
| v0.149 | 模块 3 团队日志与多用户任务整合、同步生命周期加固 | 主要在模块 3 文件；与 B 模块 4/5/6 无直接交集 |
| v0.150 | 对话线程一致性、流式生命周期、取消语义与归档归属 | App/聊天组件改动；与 B 视图状态 auto-merge，合并后测试通过 |
| v0.151 | 首页万能输入兼容法院短信与收件箱；右栏待办完成/延期/二次删除；未立项接口 | App/TodayDashboard 改动；与 B 首页卡片/hint 有文件重叠 |
| v0.152 | 微信法院 PDF 原件发送、DSH present 消费、附件回执 | dshBridge/wechat 测试有重叠；auto-merge，合并后测试通过 |
| v0.153 | 首页迷你月历连接提醒待办与日志；`GET /api/case-logs/daily?date=` | TodayDashboard/日程组件改动 |
| v0.154 | 解除月历撑大首页万能输入框 | TodayDashboard 布局修复 |
| v0.155 | 首页均衡重构：上层「万能工作入口 + 本月关键日程」，下层全宽「日程与待办」；新增「更多工具」菜单 | TodayDashboard 较大重构；B 的两个隐藏提示仍需放在新布局中并确认不退化 |

**主树检索结果**：`origin/main` 中没有 `case-fact` / `caseFact` / `案件事实整理` / `ContractReviewView` / `FactChronology` / `retainer342` 等 B 侧模块符号；main 只有旧 `retainerService` 与合同审查清理残留。也就是说：**模块 4/5/6 WIP 仍是 B 分支独有，main 没抢先实现入口，也没覆盖 B 模块。**

### 2.1 A 侧新增的可讨论入口位置（不改 B 方案）

main v0.155 首页右上新增「更多工具」下拉（现有：同步总控排期、同步管理、微信 Bot 记录、刷新工作台数据；团队待办在其左侧）。这是一个**新的低频入口候选位**，可加入给 A 侧的入口备选清单，例如「工作台 → 更多工具 → 案件事实整理」。是否采用仍由 A 侧决定；评估时 B 侧的 `CASE_FACT_WORKBENCH_ENTRY_OPTIONS` 还是原三候选；**随后实际合并时已追加第四候选 `home-more-tools`（见后记）**，等 A 侧拍板后再启用。

## 3. 重叠与冲突评估（基于 trial merge）

### 3.1 双方都修改的文件：仅 10 个

`CHANGELOG.md`、`README.md`、`apps/server/src/dshBridge.ts`、`apps/server/src/tests/wechatAgentRuntime.test.ts`、`apps/web/src/App.tsx`、`apps/web/src/api.ts`、`apps/web/src/components/TodayDashboard.tsx`、`apps/web/src/components/TopBar.tsx`、`docs/handover/README.md`、`packages/shared/src/types.ts`。

### 3.2 实际冲突：4 个文件，均为双方新增叠加

| 文件 | 冲突原因 | 建议解法 |
|---|---|---|
| `CHANGELOG.md` | 双方都在顶部新增更新块（B 侧 WIP 块 + main v0.148–v0.155 正式块） | 两块都保留（B 侧 WIP 块在前或在版本块前，均可；trial 用 WIP 在前） |
| `docs/handover/README.md` | 双方都改顶部交接索引与「版本历史」表 | 两边条目都保留；顶部 B 侧 WIP 条目 + main v0.155–v0.148 条目；表中 main 新行与 B 的 WIP-M4 行都保留 |
| `packages/shared/src/types.ts` | 双方都在文件末尾追加类型块：B 侧事实/合同审查类型，main 模块 3 TeamLogStatus/TeamLogAction | 保留 B 侧块，补上 `ContractReviewConversionResponse` 的结束大括号 `}`，再接 main 的 TeamLog 类型 |
| `apps/web/src/components/TodayDashboard.tsx` | 导入与组件状态都被双方新增 | 合并导入（React `useRef`、main 新 icon/type/ApiError + B 的 `FilePenLine` 与 `contractReviewFileError`）；状态同时保留 B 的合同拖入状态与 main 的编辑/删除/待办延期/操作消息状态 |

### 3.3 auto-merge 但需关注的文件

- `apps/web/src/App.tsx`：auto-merge 同时保留 main 的线程生命周期、universal intake、新 `TodayDashboard` props，以及 B 的 `case-fact` / `contract` 隐藏视图、`openCaseFactWorkbench` 钩子。trial build 通过，smoke 正常。
- `apps/web/src/components/TopBar.tsx`：auto-merge 保留 main 的 v0.148「文书起草」等更新，以及 B 的 `viewMode` 类型；**没有新增可见案件事实整理入口**。
- `apps/web/src/api.ts`：auto-merge 保留 main 新 API 与 B 的合同/委托手续 API。
- `apps/server/src/dshBridge.ts` + `wechatAgentRuntime.test.ts`：auto-merge；trial 全部相关测试通过。
- `TodayDashboard` 的新旧布局：B 的 `contract-review-drop` 卡片与两条隐藏提示（`contract-review-entry-hint`、`case-fact-entry-hint`）保留在 v0.155 新页头/错误/提醒区之后、上层主视觉双栏之前。截图确认仍在且不破坏页头/月历/全宽日程/案件区。

## 4. 建议的 B 侧接法（合并前建议，已按用户批准执行）

1. 在 `integration/b-side-on-v0.147` 上执行普通 merge（保留 107 个 B 历史提交，不 rewrite）：`git merge --no-ff origin/main`。**不要 rebase**：B 历史有 107 个提交、跨大量 App/TodayDashboard/types 修改，逐提交重放会反复冲突且改写整合分支历史；一次 merge 只需解决上述 4 个点。
2. 按 §3.2 解决 4 个文件；建议顺手把 `TodayDashboard` 两个隐藏提示在 v0.155 新首页中的视觉层级确认一下（当前 trial 显示在页头下方、上层双栏之前；不算错误）。
3. 重新跑 `pnpm build`、`pnpm test:all`、B 侧 `case-fact-workbench` 174 项、以及真 Chrome 首页/隐藏 `/?view=case-fact&caseId=...` 冒烟。
4. 更新交接/README/CHANGELOG 为 v0.155 基线；分支名含 v0.147 可在以后视需要改名（不要擅自改）。
5. **仍然等 A 侧决定入口位置**；v0.155 新增的「更多工具」菜单作为新候选提交给 A 侧讨论，B 不代选、不加可见入口。
6. 不 push、不打新 tag、不重启 3090；等用户验收。**本地 tag 提醒**：本次 `git fetch origin main --tags` 成功更新 main 到 v0.155 并取到 v0.148–v0.155 新 tag，但 Git 提示本地已存在的 `v0.139`–`v0.147` 与远端同名 tag 不一致而拒绝覆盖（未强制改）；如果后续要 push tag，需先单独对账，不可直接 `--force`。

## 5. Trial merge 实测结果（临时 worktree，不代表实际分支已合并）

在 `/private/tmp/lianyue-main-merge-eval-2026-12-24` 用 `git merge --no-commit --no-ff origin/main` 并手工解决 4 处冲突后：

- `pnpm build`：**exit 0**（Shared / Legal MCP / Server / Web 全部构建通过；仅有既有 JSZip 动静混合导入与 chunk 体积提示）。
- `pnpm test:all`：**exit 0**
  - Server **751/751**
  - Web **266/266**
  - Legal MCP **4/4**
  - Python 委托生成器 **141/141**
  - 执行计算 **1/1**
  - module7 **PASS**
- 真 Chrome（隔离 3247 main + 18090 B；scratch built）：
  - 首页正常显示 v0.155 新布局「工作台 / 团队待办 / 更多工具」「万能工作入口」「本月关键日程」「日程与待办」；
  - `case-fact-entry-hint` 与 `contract-review-entry-hint` 可见；主导航无「案件事实整理」；首页按钮数 0；
  - `/?view=case-fact&caseId=WB-K17` iframe src=`http://127.0.0.1:18090/#case=WB-K17`，fixture 案件「青禾设备与明川商贸交付记录 / （2025）合测001号」正常显示；
  - pageerror=0；首页无 4xx；详情仅预期 404 `/api/cases/WB-K17/tables?revision=latest`（fixture 暂无两表）。
- 日志：`/private/tmp/main-eval-2026-12-24/logs/scratch-build.log`、`scratch-testall.log`；冒烟截图 `/private/tmp/main-eval-2026-12-24/ui/`；冲突与 diff 证据同目录。
- **未测/未做**：未在正式工作树执行 merge；未跑 main 的全部浏览器回归脚本（dashboard mini calendar / chat lifecycle / universal input / 微信）；未做 WPS/Word；未 push、未打 tag、未重启 3090。

## 6. 建议的下一步（等你点头）

1. 批准后在当前分支真正 merge `origin/main`（v0.155），按上述方案解决 4 冲突并提交 merge commit。
2. 复跑构建/全量测试/B 侧 174 项，并视需要补跑 main 的隔离浏览器回归脚本。
3. 把 A 侧入口决策说明更新到 v0.155（增加「更多工具」候选）；仍保持无可见入口，等 A 拍板。
4. 本地 tag 对账单独处理。
