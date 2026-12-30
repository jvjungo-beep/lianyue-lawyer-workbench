# 连越律师工作台 UI 整改独立评审报告与实施 Spec（面向 v0.196 / ZCode）

- **评审角色**：独立评审员（Antigravity）
- **评审基线**：`/Volumes/external 4t/定制Harness项目` · 分支 `main` · `v0.195`（commit `bbf8508`）
- **运行中服务核对**：`http://127.0.0.1:3090`（`GET /api/health` 200，已核实正在提供 v0.194 产物 `assets/index-CTm9F27E.js` 与 `assets/index-Bgfz_5bw.css`）
- **评审约束遵守**：本轮全程只读，未修改仓库任何代码/配置/数据库，未启动/重启 3090，未调用真实模型/OCR/坚果云，未读取真实业务案卷与数据库正文；仅写入本评审文件。
- **适用边界**：严格遵循 `AGENTS.md` / `docs/AI_WORK_DISCIPLINE.md` / `docs/architecture/modules.md`——仅桌面端（不考虑手机竖屏）、浅色主题与品牌红（`#b42343` / `#17243a`）、不绕过 HttpOnly Cookie + CSRF 安全边界、保留全部删除二次确认、不引入新依赖、不发散为整站重构。

---

## 一、四项用户不满的真实根因核查（A）

> **核心发现总览**：用户同时遇到的问题 1（审批无内容）、问题 2（任务记录无内容）与问题 3（“任务记录”右边写着“状态未更新 · 立即刷新”却不知道在哪里刷新），**第一触发源是同一个底层机制冲突**：v0.194 重启 3090 后，进程内 `workbenchSession` 内存会话清空，用户若直接刷新或打开 `http://127.0.0.1:3090`（而非重新通过 `启动工作台.command` 的一次性 `#wb_bootstrap=` 票据打开），首页 95% 的普通业务接口（案件/看板/日历/日志）仍返回 200，**唯独 `/api/tasks/overview` 与 `/api/agent-approvals` 返回 403 `WORKBENCH_SESSION_REQUIRED`**。
> 但**绝不止 403 这一个原因**——即使会话有效，这 4 个问题各自都存在独立的业务逻辑、过滤口径或样式缺陷，必须分层根治。

### 问题 1：右上角“审批”一栏里面没有内容

- **对应组件与链路**：`apps/web/src/components/TopBar.tsx:378` → `apps/web/src/components/AgentApprovalCenter.tsx` → `GET /api/agent-approvals`（`apps/server/src/routes/system.ts:391-400`）→ `apps/server/src/localApiGuard.ts:74-83` + `apps/server/src/modules/system/approvalTargets.ts:212-219`。
- **已核实的三层根因**：
  1. **根因 1A（403 会话失效导致读取失败，但 UI 呈现极差且无恢复指引）**：
     - `packages/shared/src/workbenchAccess.ts:5` 将 `/api/agent-approvals` 纳入 `requiresWorkbenchSession`，要求 HttpOnly `litigation_workbench_session` Cookie + `X-Litigation-CSRF-Token`；`apps/server/src/workbenchSession.ts:27` 将会话保存在进程内存 `sessions = new Map()` 中，服务重启即失效（本机 3090 经只读实测：无会话 Cookie 访问 `GET /api/agent-approvals?status=pending` 返回 `403 {"code":"WORKBENCH_SESSION_REQUIRED","error":"该接口仅允许持有桌面票据绑定的工作台会话 Cookie 与 CSRF 令牌的页面访问"}`）。
     - 顶栏按钮（`AgentApprovalCenter.tsx:111-124`）：`countError === true` 时仅在“审批”右侧渲染一个毫无警示样式的破折号 `—`（L120 `<span title="审批计数读取失败">—</span>`），不提示异常。
     - 弹窗错误态（`AgentApprovalCenter.tsx:153-155`）：`readError` 直接输出一行**零样式的裸文本和裸 `<button>`**：`<p role="alert">{readError} <button type="button" onClick={() => void load(tab)}>重新读取</button></p>`，下方 768px 弹窗（`max-w-3xl`）是大片空白；且文案直接暴露后端实现词“Cookie / CSRF / 桌面票据”，点击“重新读取”在 403 下永远无效。
     - 无效轮询（`AgentApprovalCenter.tsx:54`）：`setInterval(() => void refreshCount(), 20000)` 在 403 下每 20 秒继续发失败请求，持续污染浏览器控制台。
  2. **根因 1B（会话正常时：业务语义偏窄 + 正常为 0 条 + 命名与空态未解释）**：
     - `apps/server/src/agentApprovals.ts:191-196`：律师在网页 UI 手动点击删除/操作携带 `X-Litigation-Direct-User: 1`（`userDirect: true`），直接走前端二次确认而不进入 `agent_approvals`；**只有 AI 助手 / MCP / 微信代理尝试执行高危操作（删除文件/待办/日志、移出案件等）才会在此生成待审批单**。
     - 顶栏仅写泛化的“审批”（`AgentApprovalCenter.tsx:119`），容易被律师理解为律所立案/用印/业务流程审批；且 `pendingCount === 0` 时按钮不显示 `0` 或状态说明，点开大弹窗后只看到一行极淡的 `没有待审批的高危操作`（L156），没有解释“什么操作会出现在这里”，也没有引导查看“已处理”，给用户“坏了/没内容”的观感。
  3. **根因 1C（跨服务重启的隐蔽可见性过滤——代码已核实）**：
     - `approvalTargets.ts:212-219`（`approvalVisible`）：若待审批单通过 `ux_task_approvals` 关联了带非空 `scope_id` 的 `ux_task_context`，而 `privateScope.ts:9` 将 `scopeId` 派生自当次启动随机生成的内存 `sessionId`（`session-${sha256(sessionId|author).slice(0,24)}`），则服务重启或重新打开启动器换了新 `sessionId` 后，**旧会话 AI 任务触发的待审批单会被 `approvalVisible` 判定不可见而隐藏**（未关联任务或 `scope_id IS NULL` 的如微信独立审批单仍可见）。

---

### 问题 2：左上角“任务记录”里面没有内容

- **对应组件与链路**：`apps/web/src/components/TopBar.tsx:232-243` → `apps/web/src/components/TaskCenter.tsx` → `apps/web/src/taskStore.ts` → `GET /api/tasks/overview?bucket=all`（`apps/server/src/routes/system.ts:581-587`）→ `apps/server/src/modules/system/taskOverview.ts` + `apps/server/src/modules/system/taskAccess.ts`。
- **`bucket='all'` 参数核查**：`TaskCenter.tsx:29` 默认 `bucket = 'all'`，`taskOverview.ts:61, 86` 正确识别 `'all'` 映射到 `rows`，**参数链路本身无拼写错误**。
- **已核实的四层根因**：
  1. **根因 2A（403 会话失效导致主内容区纯白空白）**：
     - `/api/tasks/overview` 受 `requiresWorkbenchSession` 保护（`workbenchAccess.ts:4`，本机 3090 实测无 Cookie 返回 403 `WORKBENCH_SESSION_REQUIRED`）。
     - `TaskCenter.tsx:91-94` 在 `read?.error` 时只在顶部显示一条细长的技术错误条；而空态渲染条件（L133）写死为 `read?.phase === 'ready' && !error && visibleTasks.length === 0`，**因此 403 / 5xx 时列表容器下方一整块完全空白**，没有任何引导卡片或恢复步骤。
  2. **根因 2B（即使会话有效：`taskOverview.ts:67` 的 `chatOnly: true` 过滤掉了全部 v0.194 前历史任务与非网页对话任务）**：
     - `taskOverview.ts:67` 调用 `visibleTaskRows(input.scopeId, { chatOnly: true, overview: true })`；
     - `taskAccess.ts:36` 对 `chatOnly` 追加 `c.task_id IS NOT NULL`，把 `LEFT JOIN ux_task_context c` 实质变成 `INNER JOIN`。
     - 结果：凡是 **v0.194 新建 `ux_task_context` 表之前产生的历史 `task_runs`**，以及**微信通道通过 `createTaskRun` 创建的办案任务**（`apps/server/src/wechatChannel/commandAdapter.ts:527`，不写 `ux_task_context`），在 `/api/tasks/overview?bucket=all` 中**被全部隐藏**！
     - 值得注意的是，`TaskCenter.tsx:100, 118` 与 `workflowService.ts:539-572`（`projectTask`）原本已完整设计了无 `ux_task_context` 旧任务的只读态（`locationState: 'legacy_readonly'` / `"旧任务缺定位，仅只读"`），且 `taskAccess.ts:34` 本身已放行 `c.scope_id IS NULL`，唯独 `taskOverview.ts:67` 的 `chatOnly: true` 把它们挡在门外。
  3. **根因 2C（即使在 v0.194 跑了新任务：重启服务或重开启动器后 `scope_id` 变更导致历史新任务全部消失）**：
     - `chatRunService.ts:231` 将 `privateScopeForRequest(req)?.scopeId` 写入 `ux_task_context.scope_id`；
     - `privateScope.ts:9` 用内存随机 `verified.sessionId` 参与哈希生成 `scopeId`；
     - `taskAccess.ts:34` 过滤 `(c.scope_id IS NULL OR c.scope_id = ?)`。
     - 结果：律师上午在网页对话中运行的 AI 任务绑定了 `session-AAA`；重启 3090 或超过 12 小时（`SESSION_TTL_MS`）重新双击 `启动工作台.command` 获得新 `sessionId`（`session-BBB`）后，**上午的全部 AI 任务在“任务记录”中蒸发不可见**（同时 `taskAccess.ts:64-68` `privateMessageIds` 也会在同案对话里隐藏这些消息——属于重大架构副作用，需在分歧点中提请决策）。
  4. **根因 2D（正常确实无任务时：空态无说明，且页头/筛选/刷新按钮样式未打磨）**：
     - `TaskCenter.tsx:133` 空态仅一行 `暂无任务记录`，未说明“在任意案件内发起 AI 对话或批量处理时会自动记录在此”。
     - `TaskCenter.tsx:83-90` 顶栏直接放 3 个子元素配 `justify-between`，把**无任何 `className` 的原生 `<select>`** 孤零零悬空在正中间；右侧刷新按钮缺 `inline-flex items-center gap-1.5`，导致文字 `立即刷新` 与 `<RefreshCw>` 图标垂直换行错位。

---

### 问题 3：“任务记录”右边写着“状态未更新 · 立即刷新”，不知道在哪里刷新

- **对应组件与链路**：`apps/web/src/components/TopBar.tsx:245-246` → `apps/web/src/components/TaskStatusMenu.tsx` + `apps/web/src/taskStore.ts` + `apps/web/src/readState.ts`。
- **已核实的根因**：
  1. **视觉完全不像按钮（误导用户）**：
     - `TaskStatusMenu.tsx:114-120` 在无法读取计数时，紧邻“任务记录”右侧同时输出两段杂乱信息：
       - 灰色纯文本：`尚未读到任务`（L114）
       - 紧挨着的 `<button>`（L117-119）：`className="flex items-center gap-1 rounded bg-rose-50 px-1.5 py-1 text-[10px] text-rose-700 cursor-pointer"`，内部是 `<CircleAlert className="h-3 w-3" />状态未更新 · 立即刷新`。
     - 该按钮**无边框、无 hover 变化、无刷新图标 `<RefreshCw>`、字号仅 10px、前缀是警告感叹号图标**，把“状态陈述”与“操作指令”混写在同一块静态浅粉胶囊里，普通用户完全看不出它是可点击按钮！
     - 下拉弹层内部更严重：`TaskStatusMenu.tsx:74`（`<button role="alert" onClick={...}>状态未更新 · 立即刷新</button>`）与 `TaskStatusMenu.tsx:110`（`<button onClick={...}>加载更多</button>`）**完全没有写 `className`**，直接渲染浏览器默认裸文字。
  2. **把 403 会话失效与临时故障混为一谈，且点击刷新毫无意义**：
     - `TaskStatusMenu.tsx:26`：`const stale = state.readState.phase === 'stale' || state.readState.phase === 'error' || state.readState.phase === 'forbidden';`。
     - 当 `phase === 'forbidden'`（403 `WORKBENCH_SESSION_REQUIRED`）时，点击该按钮仅调用 `store.refresh()` → `ensureWorkbenchCsrfToken()` 调 `/api/workbench/session/csrf` 仍 403 → `/api/tasks/overview` 仍 403，**页面纹丝不动、无任何恢复指引**。
     - `taskStore.ts:79-91` 在 `forbidden` 分支虽然清空了快照，但 `finally` 中仍无条件调用 `scheduleNext()`，导致 403 后仍按 5s/10s/20s/30s 退避永久轮询 `/api/tasks/overview`！
  3. **附带发现的定位与交互缺陷**：
     - `TaskStatusMenu.tsx:68` 下拉面板用 `right-0 top-8`，但 `TaskStatusMenu` 位于顶栏**左侧**；在 1280/1366px 宽桌面下，384px（`w-96`）弹层向左展开容易被视口左缘裁切，应改为 `left-0 top-9`。
     - 下拉面板缺少点击外部关闭与 `Escape` 键关闭，只能点右上角 12px 灰色“关闭”字样。
     - `TaskStatusMenu.tsx:52-66` 正常空闲（全 0）时，`<1400px` 仍用警告感很强的琥珀色（`text-amber-700`）常驻显示 `AI 工作中 0 · 另有 0 类状态`，`>=1400px` 则横铺 4 个 `0` 按钮，且“待确认”与右侧“审批”重复。

---

### 问题 4：“日程与待办”里“红色的底、黑色的勾”非常难看，与整体不协调

- **精确代码定位**：
  - 入口：`apps/web/src/components/TodayDashboard.tsx:101, 134, 933`（`DashboardDeadlineRow` 调用 `useDeadlineItemActions`）与 `apps/web/src/components/DeadlinesPanel.tsx:629`（案件内待办共用同一 Hook）。
  - 缺陷按钮：`apps/web/src/components/DeadlineItemActions.tsx:440-449`：
    ```tsx
    <button
      ...
      data-deadline-action="complete"
      className="brand-primary inline-flex h-7 w-7 items-center justify-center cursor-pointer disabled:cursor-not-allowed"
    >
      {busy === 'complete' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
    </button>
    ```
  - 样式底座：`apps/web/src/styles.css:115-120`（已对照运行中 3090 编译产物 `apps/web/dist/assets/index-Bgfz_5bw.css` 核实完全一致）：
    ```css
    .brand-primary {
      border: 1px solid var(--brand-red); /* #b42343 */
      border-radius: 7px;
      background: var(--brand-red);
      box-shadow: 0 1px 2px rgba(180, 35, 67, 0.14);
      /* 缺失 color: #ffffff; */
    }
    ```
- **双重根因**：
  1. **直接颜色 Bug（红底黑勾）**：`.brand-primary` 未设置前景色 `color`，组件 L447 漏加 `text-white`，`<Check />` 继承 `:root` 文字色 `#17243a`（近黑）。`#17243a` 在 `#b42343` 背景上的对比度仅约 **2.55:1**（不达 WCAG 3:1 非文本对比度最低标准），观感极差。
  2. **深层视觉与语义失调（即便仅改红底白勾仍显突兀）**：
     - 同行其余 5 个微操作图标按钮（记为日志/改期/更多/编辑/删除）均为浅底细边框（`bg-white`/`bg-[#fdf7f8]`）；
     - 同一卡片「未立项」Tab 的办结按钮（`StandaloneTodoActions.tsx:59`）采用的是柔和语义绿 `border-emerald-200 bg-emerald-50 text-emerald-700`；
     - 在浅色主题工作台中，实心品牌红（`#b42343`）应保留给页面主 CTA（如“收材料”“识别并记录”“保存并办结”），行级“办结/打勾”若在 5 条待办行里反复出现 5 个实心红方块，既抢夺页面焦点，又与同行的红底“逾期”日期块/角标视觉冲突，更与「未立项」Tab 里的绿勾割裂。
- **全站同类颜色失配排查结果（已通过脚本扫描 `apps/web/src` 全部源码，排除测试文件）**：
  - 全站共 **76 处** `brand-primary`：其中 **75 处**显式写了 `text-white`，**仅 `DeadlineItemActions.tsx:447` 这 1 处遗漏**；但 `.brand-primary` 样式本身缺 `color: #ffffff;`，属于底座隐患，需同步修复。
  - 全站其余实心深色/高饱和彩色背景（`bg-rose/red/emerald/amber/sky/slate-[6-9]00` 及品牌十六进制背景）漏配浅色文字：**0 处**。
  - 顺带检出的 3 处无 `className` 裸按钮：`TaskStatusMenu.tsx:74`、`TaskStatusMenu.tsx:110`、`AgentApprovalCenter.tsx:154`。
  - 顺带检出的 2 处全站遗留深色底元素（有 `text-white`，非对比度缺陷，但与浅色风格略偏离，列为 P2）：`apps/web/src/App.tsx:1965`（`readyFile` 底部浮条 `bg-slate-800`）、`apps/web/src/components/TeamCollabSettings.tsx:93`（设置图标徽章 `bg-slate-800`）。

---

### 运行时 JS 报错与接口 4xx/5xx 核查

- **已只读实测（运行中 `http://127.0.0.1:3090`，零写入、零真实业务数据读取）**：
  - `GET /api/health` → `200 OK`（`{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`）
  - `GET /` → `200 OK`（加载 `assets/index-CTm9F27E.js` 与 `assets/index-Bgfz_5bw.css`）
  - `HEAD /assets/index-CTm9F27E.js`、`HEAD /assets/index-Bgfz_5bw.css`、`HEAD /assets/images/lianyue-mark.png` → 全部 `200 OK`，无静态资源 404。
  - `GET /api/workbench/session/csrf`（无会话 Cookie）→ **`403 Forbidden`**（`code: WORKBENCH_SESSION_REQUIRED`）
  - `GET /api/tasks/overview?bucket=all`（无会话 Cookie）→ **`403 Forbidden`**（`code: WORKBENCH_SESSION_REQUIRED`）
  - `GET /api/agent-approvals?status=pending`（无会话 Cookie）→ **`403 Forbidden`**（`code: WORKBENCH_SESSION_REQUIRED`）
- **未核实项（明确边界）**：
  - 未用浏览器打开真实运行中的 3090 页面，未调用 `/api/cases`、`/api/dashboard`、`/api/team-todos`、`/api/case-logs/daily`，也未打开真实 SQLite 库（严格遵守“不碰真实数据、不调用坚果云、不干扰运行中服务”）。因此真实浏览器会话下的 JS `pageerror`/Console 输出及其他业务接口的实时状态标注为**未验证**，须由 ZCode 在隔离临时环境（临时数据根 + 随机端口 + 全新 Chrome Profile）跑完 Playwright 冒烟确认零 `pageerror` 与零预期外 4xx/5xx。

---

## 二、整体界面整洁度评审（B）

聚焦 **首页顶栏 + 首页「日程与待办」+ 任务记录页 + 审批中心弹窗**，在不重构应用、不增新依赖的前提下识别以下整洁度痛点：

| 区域 | 发现的问题（含位置） | 视觉/交互影响 | 建议收敛方向 |
| :--- | :--- | :--- | :--- |
| **顶栏高度与基线** | `TopBar.tsx:207-410` 在 52px（`h-13`）顶栏里混用 `h-8`（32px，工作台/任务记录）、`h-9`（36px，合同审查/审批/设置/预览）、`h-10`（40px，文书起草/收材料）**三种按钮高度** | 同排按钮高矮错落，右侧“收材料”偏大压迫顶栏边线 | 全顶栏操作按钮统一 **`h-8`（32px）**（主 CTA“收材料”亦用 `h-8` 配 `px-3.5 font-medium`，靠品牌红实底区分主次而非靠突兀加高），视觉立刻整齐 |
| **顶栏导航与状态噪音** | `TopBar.tsx:221` 导航用了 `hidden lg:flex`，小于 1024px 分屏时隐藏主导航却保留 `TaskStatusMenu`；`TaskStatusMenu.tsx:52-66` 全 0 时在 `>=1400px` 横排 4 个 `0`、在 `<1400px` 用琥珀警告色常驻 `AI 工作中 0 · 另有 0 类状态`；且“待确认”与右侧“审批”重复 | 顶栏拥挤，进入案件详情后在 1280/1366px 窄桌面严重挤压案件名；空闲态呈琥珀告警色造成焦虑 | 桌面端始终显示 `<nav className="flex ...">`；`TaskStatusMenu` 在全 0 空闲态收拢为极安静中性胶囊（或轻量单点状态），有活动/异常时才高亮展开；下拉定位改为 `left-0 top-9` 并支持点外部/`Escape` 关闭 |
| **日程与待办行操作对齐** | `TodayDashboard.tsx:134`（`DeadlineItemActions.tsx:424` 内部 `justify-end`）在标题下方靠右显示，右侧又独立挂一个类型角标；同卡片「未立项」Tab 的 `StandaloneTodoActions.tsx:58` 却左对齐、缺 `hover:` 态、尺寸用 `p-1.5`（圆角 `rounded`）且删除按钮常态红框 | 同一张“日程与待办”卡片切 Tab 时按钮左右跳动、圆角/悬停/配色两套体系，显得拼凑 | 统一两套行级图标按钮规格为 `h-7 w-7 inline-flex items-center justify-center rounded-md border transition-colors`；首页「日程与待办」双列行中，把类型角标放进标题行右侧、图标栏统一左对齐紧跟案名/备注下方（案件内 `DeadlinesPanel` 保持靠右不变） |
| **日程与待办局部错误/计数细节** | ① `TodayDashboard.tsx:861` 初始读取失败写“请在「更多工具」中刷新重试”，没给就地重试按钮；② `TodayDashboard.tsx:829` 切 `future` Tab 时误用 `recentScheduleTotal > 5` 判断，当 `recent > 5` 而 `future <= 5` 时会显示“摘要显示前 2 项，另有 0 项” | 报错让用户绕路找菜单；“另有 0 项”显得粗糙 | 初始失败态就地提供 `重新读取` 次按钮；摘要条数改按当前 Tab 实际总数 `activeTotal > 5` 判断 |
| **任务记录页布局** | `TaskCenter.tsx:83-90` 顶栏 3 个直接子元素配 `justify-between`，把无样式原生 `<select>` 悬在中间；刷新按钮文字+图标纵向错行；错误/空态不统一；列表行 `ACTION_LABELS` 徽标与按钮层级混杂 | 看起来像未完成的调试页面，与首页浅色精致卡片割裂 | 右侧筛选 `<select className="select-control h-8 text-xs">` 与刷新按钮编组右对齐；所有状态（加载/403/5xx/局部缺口/空态）统一规范卡片内排版 |
| **审批中心弹窗** | `AgentApprovalCenter.tsx:126-158` 报错是裸 `<p>`+裸 `<button>`，空态无解释无引导，弹窗不能按 `Escape` 或点遮罩关闭 | 像半成品报错页，且律师看不懂为何常为空 | 区分 403 会话失效与一般错误给出结构化提示卡；空态补清晰中文业务说明与“查看已处理”切换；支持 `Escape` 与点击遮罩关闭 |

---

## 三、四项问题的明确最终形态规范（可直接对照实现）

### 1. 右上角「审批」入口与弹窗（`AgentApprovalCenter.tsx`）

| 状态 | 顶栏按钮视觉 | 弹窗内呈现 | 轮询策略 |
| :--- | :--- | :--- | :--- |
| **正常 · 0 条待审批** | `topbar-glass h-8`，浅灰铃铛 + `审批` + 低调中性计数 `0`（或无红点，仅 hover tooltip 说明“AI 高危操作审批中心：当前 0 条待审批”）——**推荐：0 条时不挂红徽标，显示低调灰字 `0` 或纯 `审批` + 清晰 title；有待批时显示品牌红胶囊计数**（见下方分歧点 4） | 居中轻量空态卡（淡灰盾牌图标）：主文 `当前没有待审批的 AI 高危操作`；副文 `仅当 AI 助手或微信代理请求删除文件、待办、日志或移出案件等高危动作时，才会在此等待您逐项核对确认；您在工作台的常规手动操作无需审批。`；下方附轻按钮 `查看已处理记录` | 正常每 20s 轮询 |
| **正常 · N 条待审批（N > 0）** | `topbar-glass h-8 border-[#e7c9d2] bg-[#fdf6f8] text-[#9f1e3a]`，品牌红铃铛 + `审批` + 实心品牌红圆角胶囊 `{N}`（`bg-[#b42343] text-white`） | 保持现有逐项对象核对（`ApprovalTargetReview`）与二次确认契约不变，优化头部标签与间距 | 正常每 20s 轮询 |
| **403 会话失效（`WORKBENCH_SESSION_REQUIRED`）** | `h-8 border-amber-200 bg-amber-50/80 text-amber-800`，琥珀色提示图标/铃铛 + `审批` + 徽标 `需重开`（或 `!`）+ title `工作台会话已失效，请点击查看恢复方法` | 结构化琥珀色引导卡（**不再暴露 Cookie/CSRF 原词**）：标题 `当前页面未建立工作台会话`；说明 `本地服务可能已重启，或本页是直接输入网址打开的。为保护高危审批安全，请关闭此页并重新双击「启动工作台.command」（或在终端执行 pnpm start 后使用一次性启动地址打开）。`；附次按钮 `重新检测` | **立即停止 20s 自动轮询**，避免持续 403；用户点“重新检测”或浏览器 `focus` 后如手动触发才重查 |
| **5xx / 网络等可重试错误** | `h-8 border-rose-200 bg-rose-50 text-rose-700`，`审批` + `!` + title `审批状态读取失败，点击重试` | 结构化浅红提示卡：标题 `读取审批列表失败`，展示简洁错误原因，右侧/下方配清晰 `btn-secondary` 按钮（带 `<RefreshCw>`）`重新读取` | 保持低频重试或允许手动重试 |

### 2. 左上角「任务记录」入口与页面（`TopBar.tsx` + `TaskCenter.tsx`）

| 状态 | 列表区与页头呈现 |
| :--- | :--- |
| **页头结构** | 左侧标题 `任务记录` + 副标题（精简为：`汇总案件内 AI 对话与后台处理的运行记录，支持定位回原会话。`）；右侧操作组（`flex items-center gap-2`）：① 统一 `select-control h-8 text-xs` 筛选（`全部记录` / `AI 工作中` / `已完成未查看` / `失败`）；② 统一 `btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-xs` 刷新按钮（`<RefreshCw className="h-3.5 w-3.5" />` + `刷新`，加载时旋转并 `disabled`）。 |
| **403 会话失效** | 不再留大片白板！居中渲染与审批弹窗同款的**会话恢复指引卡**（清晰说明需要通过 `启动工作台.command` 重新打开，附 `重新检测` 次按钮，顶部不再重复叠第二条技术红条）。 |
| **5xx / 网络错误（无缓存）** | 居中渲染错误卡：明确说明读取失败原因 + 醒目 `重新读取` 按钮（带 `<RefreshCw>`）。有旧缓存时顶部保留琥珀色标旧条（含上次成功时间 + 右侧 `立即刷新` 按钮），下方继续展示旧行。 |
| **正常 · 全部记录为 0** | 居中轻量空态卡（淡灰时钟/任务图标）：主文 `暂无 AI 任务记录`；副文 `在任意案件内使用 AI 办案、待办/日志 AI 助手发起处理后，运行状态、产物与定位会自动汇总于此。`；如当前选了非 `all` 筛选（如 `失败` 为 0）则显示 `当前筛选「失败」下暂无记录` + 一键 `查看全部记录` 按钮；如在全部下为空且有返回工作台回调，可提供 `返回工作台` 按钮。 |
| **正常 · 有数据** | 保留原线程/操作号定位、`legacy_readonly` 徽标、取消任务与审批跳转；将 `查看审批` 改为规范 `btn-secondary` 小按钮，移除列表行内只读展示的冗余 `ACTION_LABELS` 静态框（避免用户以为灰色小框能点，真正可点的动作直接渲染成明确小按钮）。 |

### 3. 「任务记录」右侧状态与刷新入口（`TaskStatusMenu.tsx` + `taskStore.ts`）

| 状态 | 顶栏最终形态 | 点击行为 |
| :--- | :--- | :--- |
| **初次加载中（无 counts）** | 轻量中性指示：`<Loader2 className="h-3 w-3 animate-spin text-slate-400" />` + `同步状态…`（避免与失败提示混出） | 不可点击或点击展开只读状态 |
| **403 会话失效（`phase === 'forbidden'`）** | **彻底移除 `尚未读到任务` + `状态未更新 · 立即刷新`！** 改为一个一眼可点的琥珀色带边框胶囊按钮：`inline-flex h-7 items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer`，文案：**`会话已失效 · 查看恢复方法`**（配 `<CircleAlert>`） | 点击**不是空刷 403**，而是打开 `left-0 top-9` 恢复指引浮层（说明需重新双击 `启动工作台.command` 或用终端一次性地址打开），浮层底部提供 `重新检测` 次按钮；同时 `taskStore` 在 `forbidden` 时**暂停后台自动轮询** |
| **可重试错误（`phase === 'error' \| 'stale'`）** | **不再把状态和刷新塞进无边框 10px 粉条，也不再重复输出 `尚未读到任务`！** 改为清晰的**状态 + 显式刷新按钮**组合：`inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50/70 pl-2 pr-1 py-0.5 text-[11px] text-rose-700`，左侧是 `<CircleAlert>` + `状态未更新`（tooltip 含上次成功时间与错误详情），右侧嵌一个**独立高辨识度白底按钮**（`inline-flex h-6 items-center gap-1 rounded border border-rose-300 bg-white px-2 text-[11px] font-medium text-rose-700 hover:bg-rose-100 cursor-pointer`）：**`<RefreshCw /> 刷新`**（刷新中变 `刷新中…` + 旋转动画 + `disabled`） | 点击立即执行 `store.refresh(state.activeBucket)`，图标真实旋转反馈，用户一眼知道“点这里刷新” |
| **更新较慢（`state.slow`）** | 同款组合样式（琥珀色）：`更新较慢` + 独立白底 `<RefreshCw /> 刷新` 按钮 | 立即手动抢占重读 |
| **正常已读取 · 全 0（空闲）** | 收敛为极安静的低调中性小胶囊（`inline-flex h-7 items-center gap-1.5 rounded-md border border-slate-200/80 bg-slate-50/70 px-2 text-[11px] text-slate-500 hover:bg-slate-100 hover:text-slate-700 cursor-pointer`）：绿/灰小圆点 + `AI 空闲`（点击可展开查看 4 类 0 计数与手动刷新按钮） | 点击展开 `left-0 top-9` 状态面板，右上角带显式 `<RefreshCw /> 刷新` 与关闭按钮；支持点击外部 & `Escape` 关闭 |
| **正常已读取 · 有非 0 项** | 仅展示**非 0 的状态胶囊**（或在 `>=1400px` 紧凑展示非 0 项 + 其余收进下拉；`<1400px` 展示 `AI 工作中 N` / `N 项待关注` 紧凑按钮），用语义色区分：运行中=琥珀、未查看完成=翠绿、失败=玫红；**不再在顶栏重复渲染“待确认”胶囊**（或在面板内保留跳转审批中心入口，避免与右上角「审批」撞车） | 点击展开 `left-0 top-9` 对应桶列表，支持直接回原任务、前往审批中心、打开任务记录、手动刷新 |

### 4. 「日程与待办」办结按钮最终形态（`DeadlineItemActions.tsx` + `StandaloneTodoActions.tsx` + `styles.css`）

1. **样式底座兜底（`apps/web/src/styles.css:115`）**：
   - 在 `.brand-primary` 中显式补充 **`color: #ffffff;`**（`.brand-primary:disabled` 已声明 `color: #8f6471;`，保持不变），从根本上杜绝全站任何 `brand-primary` 按钮再出现深色文字/图标。
2. **行级「办结」图标按钮最终视觉（`DeadlineItemActions.tsx:440-449` 与 `StandaloneTodoActions.tsx:59` 完全统一）**：
   - **不再使用实心红底 `brand-primary`**，改为与全站浅色卡片和 `StandaloneTodoActions` 高度协调的**柔和语义绿图标按钮**：
     - **常态**：`inline-flex h-7 w-7 items-center justify-center rounded-md border border-emerald-200 bg-emerald-50 text-emerald-700 transition-colors cursor-pointer`（对比度 `#047857` on `#ecfdf5` ≈ **5.3:1**，清晰柔和、一眼辨识为“完成/办结”）。
     - **有未提交办结草稿（`hasCompletionDraft`）**：`border-amber-300 bg-amber-50 text-amber-700 hover:border-amber-400 hover:bg-amber-100 hover:text-amber-800`（明确区分“有草稿需核对”与“一键直接办结”）。
     - **悬停（Hover）**：`hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`（克制浅色系反馈，不出现刺眼黑/暗闪）。
     - **按下（Active）**：复用全局 `button:active:not(:disabled) { transform: scale(0.98); }`。
     - **加载中（`busy === 'complete'`）**：图标切换为 `<Loader2 className="h-3.5 w-3.5 animate-spin" />`，按钮 `disabled`、`opacity-60 cursor-wait`（或沿用 `disabled:cursor-not-allowed disabled:opacity-45`）。
     - **禁用（其他动作 `busy !== null`）**：`disabled:cursor-not-allowed disabled:opacity-45`。
     - **成功后**：首页待办行随清单刷新移出“近期/未来”待办列表并弹出柔和绿 `operationMessage`（如 `已办结`）；案件内 `DeadlinesPanel` 该行状态徽标切换为 `已办结`（`bg-emerald-100 text-emerald-800`），办结按钮隐藏并切换为 `RotateCcw`（恢复为待办）按钮。
   - **同组其余图标按钮统一规范（`DeadlineItemActions.tsx` + `StandaloneTodoActions.tsx`）**：
     - 统一尺寸：`h-7 w-7 inline-flex items-center justify-center rounded-md border transition-colors`；
     - 统一删除按钮常态中性灰 + 悬停柔和红：`border-slate-200 bg-white text-slate-500 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700`（激活二次确认条时保持 `border-rose-300 bg-rose-50 text-rose-700`）；
     - `StandaloneTodoActions` 的改期/查看原件补齐 `hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`，删除二次确认逻辑 100% 保留。
   - **弹窗/展开面板内的主确认按钮**（如 `DeadlineItemActions.tsx:542` 确认改期、`L599` 保存并办结、`L611` 确认恢复为待办）：仍保留 `brand-primary text-white`，符合“品牌红用于明确提交 CTA、柔和绿用于行内快捷打勾”的清晰层级。

---

## 四、交给 ZCode 执行的整改 Spec（按 P0 / P1 / P2 排序）

> **模块边界声明（按 `docs/architecture/modules.md`）**：
> 本轮改造范围严格限定在 **Layer 0 前端共享外壳与状态（`styles.css`、`readState.ts`、`taskStore.ts`、`taskStatusMenuModel.ts`、`TopBar.tsx`、`TaskStatusMenu.tsx`、`TaskCenter.tsx`、`AgentApprovalCenter.tsx`）** + **模块 2 首页看板待办行（`TodayDashboard.tsx`、`DeadlineItemActions.tsx`、`StandaloneTodoActions.tsx`）**；若产品确认 P1-4（`taskOverview.ts` 旧任务可见性），才小范围触及 Layer 0 `apps/server/src/modules/system/taskOverview.ts`。严禁改动 `db.ts`、鉴权守卫 `localApiGuard.ts`、`workbenchSession.ts`、`nutstoreGuard.ts`、OCR、SuperDoc 或其他无关模块。

---

### 【P0 · 必须修复】

#### P0-1：修复“红底黑勾”与全站 `.brand-primary` 文字色底座，统一待办行「办结」按钮为浅色语义绿
- **问题与根因**：
  - `apps/web/src/styles.css:115-120` `.brand-primary` 缺少 `color: #ffffff;`；
  - `apps/web/src/components/DeadlineItemActions.tsx:447` 办结按钮使用 `brand-primary` 且遗漏 `text-white`，导致 `<Check />` 继承 `#17243a` 呈“红底黑勾”（对比度 ~2.55:1），且实心红方块在首页双列待办行与案件待办列表中视觉突兀，并与同卡片 `StandaloneTodoActions.tsx:59` 的柔和绿办结按钮冲突。
- **具体改法**：
  1. `apps/web/src/styles.css:115-120`：在 `.brand-primary` 中增加 `color: #ffffff;`（保留 `.brand-primary:disabled` 的 `color: #8f6471;`）。
  2. `apps/web/src/components/DeadlineItemActions.tsx:413-450`：
     - 定义语义绿办结按钮样式常量：
       - 默认：`const completeButton = `${iconButton} border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`;`
       - 有未提交草稿时：`const completeDraftButton = `${iconButton} border-amber-300 bg-amber-50 text-amber-700 hover:border-amber-400 hover:bg-amber-100 hover:text-amber-800`;`
     - 将 L447 `data-deadline-action="complete"` 按钮 `className` 改为 `hasCompletionDraft ? completeDraftButton : completeButton`，保持 `data-deadline-action="complete"`、`aria-label`、`<Check className="h-3.5 w-3.5" />`、`<Loader2 className="h-3.5 w-3.5 animate-spin" />` 与点击逻辑不变。
     - 为 `useDeadlineItemActions` 增加可选排版参数 `toolbarAlign?: 'start' | 'end'`（默认 `'end'` 保持案件内 `DeadlinesPanel` 不变；`TodayDashboard.tsx:101` 传 `'start'`，与同卡片「未立项」Tab 按钮左对齐统一）。
  3. `apps/web/src/components/StandaloneTodoActions.tsx:58-63`：
     - 将 4 个图标按钮统一为 `inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45`；
     - 办结按钮复用与 `DeadlineItemActions` 一致的 `border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800`；
     - 改期/查看原件补 `hover:border-slate-300 hover:bg-slate-50 hover:text-[#17243a]`；
     - 删除按钮改为常态中性灰、悬停/确认态柔和红，与 `DeadlineItemActions.tsx:485-496` 完全一致（保留二次确认条不变）。
- **验收标准**：
  - 首页「日程与待办」及案件内「待办事项」中，办结按钮呈现浅绿底（`#ecfdf5`）+ 翠绿边框（`#a7f3d0`）+ 翠绿勾（`#047857`），对比度 ≥ 4.5:1，彻底消除“红底黑勾”和成排实心红块；
  - 悬停、禁用、加载旋转、草稿态、办结成功后恢复按钮切换均清晰无抖动；
  - 全站任何 `.brand-primary` 按钮即使未写 `text-white` 也默认白字/白图标，禁用态仍为 `#8f6471`；
  - 首页「日程与待办」在「近期」「未来事项」「未立项」三个 Tab 间切换时，图标按钮尺寸（28×28）、圆角、对齐与配色完全统一；
  - 1280/1366/1440px 桌面宽度下双列卡片无折行错位。
- **测试建议**：
  - 核对现有 `apps/web/src/deadlineActions.test.ts` 与 `apps/web/src/standaloneTodoActions.test.ts` 保持全绿；
  - 新增静态/样式断言（可放 `apps/web/src/auditRound2Fixes.test.ts` 或新 `uiRectificationV196.test.ts`）：① `styles.css` `.brand-primary` 包含 `color: #ffffff`（或 `#fff`）；② `DeadlineItemActions.tsx` 中 `data-deadline-action="complete"` 不再使用 `brand-primary` 且包含 `text-emerald-700`；③ 全站扫描无缺失 `color` 保护的 `brand-primary`；
  - 隔离 Chrome 冒烟：在首页「日程与待办」与案件「待办事项」检查 `getComputedStyle(btn).backgroundColor`、`getComputedStyle(svg).color`，确认不再出现红底黑勾，并验证悬停/点击办结后状态流转正常。

---

#### P0-2：重构「任务状态与刷新」交互，严格区分 403 会话失效 / 可重试错误 / 正常态
- **问题与根因**：
  - `apps/web/src/readState.ts:27-32` 未记录 `errorCode`，无法区分 403 `WORKBENCH_SESSION_REQUIRED` 与其他 403；
  - `apps/web/src/taskStore.ts:79-91` 在 `phase === 'forbidden'` 后仍在 `finally` 中调用 `scheduleNext()` 无限轮询 403；
  - `apps/web/src/components/TaskStatusMenu.tsx:26, 68, 74, 110, 114-120` 把 `forbidden` 混入 `stale`，用无边框 10px 浅粉标签写 `状态未更新 · 立即刷新` 导致用户找不到刷新按钮，并同时输出冗余 `尚未读到任务`；下拉面板用 `right-0` 在顶栏左侧会被裁切且无点击外部/`Escape` 关闭，L74/L110 为无样式裸按钮。
- **具体改法**：
  1. `apps/web/src/readState.ts`：
     - 在 `ReadState<T>` 增加可选字段 `errorCode?: string`、`errorStatus?: number`；
     - `failRead` 提取 `(error as { status?: number; code?: string })`，写入 `errorStatus`、`errorCode`；`succeedRead` 清空二者。
     - 新增轻量辅助判断函数（可抽到 `apps/web/src/workbenchSessionNotice.ts`，供 `TaskStatusMenu`、`TaskCenter`、`AgentApprovalCenter` 共用）：
       - `isWorkbenchSessionRequiredError(errOrState)`：判断 `status === 403 && code === 'WORKBENCH_SESSION_REQUIRED'` 或 `phase === 'forbidden'`；
       - 统一输出人话文案常量：`SESSION_EXPIRED_TITLE`、`SESSION_EXPIRED_GUIDE`（明确指引“关闭当前页并重新双击 `启动工作台.command`，或在终端 `pnpm start` 后使用一次性启动地址重新打开”），**严禁把“Cookie / CSRF 令牌”等实现术语直接甩给律师**。
  2. `apps/web/src/taskStore.ts`：
     - 在 `finally` 中：仅当 `state.readState.phase !== 'forbidden'` 时才调用 `scheduleNext()`；403 会话失效后停止后台自动轮询（不停止用户手动调用 `store.refresh()`；手动刷新成功恢复 `ready` 后自动重新 `scheduleNext()`）。
  3. `apps/web/src/taskStatusMenuModel.ts`：
     - 保留并扩展 `compactTaskStatus(counts)`，补充 `idle: boolean`（`active === 0 && otherBuckets === 0`）与 `attentionTotal`，并在 `apps/web/src/taskStatusMenu.test.ts` 同步更新/补充断言。
  4. `apps/web/src/components/TaskStatusMenu.tsx`：
     - 拆清 4 个互斥主分支，**严禁同时显示 `尚未读到任务` + `状态未更新`**：
       1. **`forbidden`（会话失效）**：渲染带边框可点击的琥珀色胶囊按钮（`inline-flex h-7 items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 cursor-pointer`），显示 `<CircleAlert className="h-3.5 w-3.5" /> 会话已失效 · 查看恢复方法`。点击切换说明弹层（`left-0 top-9`），展示人话恢复指引 + `重新检测` 按钮（`<RefreshCw />`）。
       2. **`error` / `stale`（可重试故障）**：渲染带边框状态容器 + **右侧一眼可点的独立白底刷新按钮**（`border-rose-300 bg-white text-rose-700 hover:bg-rose-100`，内含 `<RefreshCw className={...} />` + `刷新`，刷新中禁用并旋转）。
       3. **`loading` 且尚无 `counts`**：低调中性 `<Loader2 className="h-3 w-3 animate-spin" /> 同步任务状态…`。
       4. **`ready` / `partial`（有 `counts`）**：
          - 全 0 空闲态：渲染一个低调中性胶囊（`h-7 rounded-md border border-slate-200/80 bg-slate-50 px-2 text-[11px] text-slate-500 hover:bg-slate-100`），显示 `AI 空闲`（点击打开总览下拉，内有 4 类计数与 `<RefreshCw /> 刷新` 按钮）。
          - 有非 0 项：仅高亮展示非 0 类别（避免 4 个 0 铺满顶栏），点击打开对应桶；若 `state.slow`，同样展示独立的 `<RefreshCw /> 刷新` 按钮。
     - 修复下拉弹层：
       - 定位从 `right-0 top-8` 改为 **`left-0 top-9`**；
       - 增加 `useEffect` 监听 `Escape` 键与点击外部容器关闭弹层；
       - 给下拉内部 L74 错误重试按钮、L110 `加载更多` 按钮全部补上规范的 `btn-secondary` / 浅红提示条样式（消灭裸按钮）。
- **验收标准**：
  - 无会话 Cookie（403）时：顶栏明确显示可点击的 `会话已失效 · 查看恢复方法`，点击弹出清晰恢复指引（含 `启动工作台.command` 说明与 `重新检测`），且后台停止 30s 无限 403 轮询；
  - 模拟 503/断网时：顶栏明确区分“状态未更新”文字与右侧独立白底带图标的 `刷新` 按钮，点击后图标旋转并真正重发请求，成功后恢复正常态；
  - 有数据态（全 0 与非 0）：全 0 时顶栏清爽无琥珀色告警，非 0 时精准高亮，点击下拉在 1280/1366/1440px 桌面宽度下完整落在视口内、不被左侧裁切，点外部或按 `Escape` 可关闭。
- **测试建议**：
  - 更新 `apps/web/src/readState.test.ts`（断言 `errorStatus` / `errorCode` 保留与恢复清空）；
  - 更新 `apps/web/src/taskStore.test.ts`（新增断言：`forbidden` 403 后不安排下一次自动定时轮询，手动 `refresh()` 恢复后重新恢复轮询）；
  - 更新 `apps/web/src/taskStatusMenu.test.ts`（覆盖 `idle` / 非 0 / 缺失计数）；
  - 隔离 Chrome 冒烟：覆盖 ① 无 Cookie 首开（403 引导浮层 + 无持续 403 轮询）、② 路由拦截 503（显式刷新按钮可见、点击后发新请求并恢复）、③ 正常已登录全 0 态与运行中态 + 1280px 下拉不越界。

---

#### P0-3：修复「审批中心」弹窗 403 / 5xx 错误态与空态说明，停止 403 无效轮询
- **问题与根因**：
  - `apps/web/src/components/AgentApprovalCenter.tsx:54` 在 403 下持续每 20s 轮询；
  - L120 顶栏在 `countError` 时只显示无警示色的 `—`；
  - L153-155 错误态是无样式裸 `<p role="alert">` + 裸 `<button>重新读取</button>`，且直接暴露 Cookie/CSRF 技术文案；
  - L156 空态仅一行 `没有待审批的高危操作`，缺少业务边界解释与已处理切换引导；
  - 弹窗未支持 `Escape` 与点击遮罩关闭。
- **具体改法**：
  1. 在 `AgentApprovalCenter.tsx` 中引入统一的 `isWorkbenchSessionRequiredError` 判断，把 `countError` 细分为 `countState: 'ok' | 'session_required' | 'error'`，把 `readError` 细分为 `{ kind: 'session_required' | 'error'; message: string } | null`。
  2. 20s 定时轮询：当 `countState === 'session_required'` 时跳过自动定时请求（避免持续 403 刷屏）；用户点开弹窗或点击 `重新检测` 时执行单次探测，成功后自动恢复定时刷新。
  3. 顶栏按钮（统一 `h-8`）：
     - `pendingCount > 0`：柔和红框底 + 实心红计数徽标 `{pendingCount}`；
     - `countState === 'session_required'`：柔和琥珀框底 + 明确提示角标 `!` + tooltip `工作台会话已失效，点击查看恢复方法`；
     - `countState === 'error'`：柔和玫红框底 + `!` + tooltip `审批状态读取失败，点击重试`；
     - 正常 `pendingCount === 0`：干净 `topbar-glass h-8`，铃铛 + `审批`（悬停 tooltip：`AI 高危操作审批中心：当前 0 条待审批`；是否显示灰字 `0` 见分歧点 4）。
  4. 弹窗内部（`AgentApprovalCenter.tsx:148-158`）：
     - **`session_required` 态**：渲染统一的琥珀色引导卡（复用 `workbenchSessionNotice.ts` 的人话说明 + `重新检测` 次按钮）；
     - **一般错误态**：渲染规范浅红提示卡（`rounded-lg border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800`）+ 带 `<RefreshCw>` 的 `btn-secondary` `重新读取` 按钮；
     - **空态（`pending` 且无 `focusedId`）**：居中渲染淡灰 `<ShieldCheck>` 图标 + 主文案 `当前没有待审批的 AI 高危操作` + 副说明 `仅当 AI 助手或微信代理申请删除案卷文件、待办、日志或移出案件等高危操作时，才会在此等待您的确认；您的常规手动操作无需经过此处。` + 轻按钮 `查看已处理记录`（切换到 `history` Tab）；
     - **空态（`history`）**：居中提示 `暂无已处理的审批记录`。
     - 弹窗支持点击遮罩与按 `Escape` 关闭（不影响内部 `ApprovalTargetReview` 自身对 `Escape` 的 `stopPropagation` 处理）。
  5. 保持 `apps/web/src/auditRound2Fixes.test.ts:88-93` 所有断言（`setTab('pending')`、`approvalFocusFromEvent(e)`、`request.current`、`activeCaseId`）与 `ApprovalTargetReview` 二次确认契约完全不变。
- **验收标准**：
  - 403 会话失效时：顶栏按钮有温和警示态且不再 20s 刷 403；点开弹窗见到清晰人话恢复指引（无裸文本、无 Cookie/CSRF 技术词）；
  - 5xx 错误时：显示规范提示卡与清晰可点的 `重新读取` 按钮；
  - 正常 0 条待审时：弹窗整洁饱满，明确说明触发条件并可一键切到“已处理”；
  - 有待审批数据时：计数、聚焦高亮、逐项对象核对、批准/拒绝回执与原 v0.194 完全一致；
  - `Escape` 与点击遮罩可关闭弹窗。
- **测试建议**：
  - 保持 `apps/web/src/approvalReview.test.ts` 与 `apps/web/src/auditRound2Fixes.test.ts` 全绿；
  - 新增静态/逻辑测试覆盖 `session_required` 识别与错误态/空态文案；
  - 隔离 Chrome 冒烟：覆盖无 Cookie 点「审批」（403 引导卡）、503 错误态重读、正常 0 条空态与「查看已处理记录」切换、以及已有 `D1-approval` 待审批全链路回归。

---

#### P0-4：修复「任务记录」页空白错误态、头部控件排版与空态说明
- **问题与根因**：
  - `apps/web/src/components/TaskCenter.tsx:83-90`：顶栏 3 个子元素 `justify-between` 导致无样式原生 `<select>` 悬在中间；刷新按钮文字和图标错行；
  - L91-97 & L133：403 或 5xx 无缓存时，列表区完全空白；`partial` 提示无样式；`加载更多` 仅 `p-3`；
  - L133 空态仅 `暂无任务记录`，无筛选提示和来源解释。
- **具体改法**：
  1. 重排页头（`TaskCenter.tsx:83-90`）：
     - 左侧标题区（`h2` + 精简副文案）；
     - 右侧操作组 `<div className="flex shrink-0 items-center gap-2">`：
       - `<select value={bucket} onChange={...} aria-label="筛选任务" className="select-control h-8 text-xs text-slate-700">`；
       - `<button type="button" aria-label="刷新任务记录" disabled={loading} onClick={() => void store.refresh(bucket)} className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-xs font-medium cursor-pointer disabled:opacity-50"><RefreshCw className={...} />{loading ? '刷新中…' : '刷新'}</button>`。
  2. 列表区状态全覆盖（不再出现纯白空画布）：
     - `read?.phase === 'forbidden'`：居中渲染与审批中心同款的**工作台会话恢复指引卡**（含 `启动工作台.command` 说明与 `重新检测` 按钮），不再在顶部额外叠一条技术报错横幅；
     - `read?.phase === 'error'`（无旧数据）：居中渲染错误卡 + `<RefreshCw /> 重新读取` 按钮；
     - `read?.phase === 'stale'`（有旧数据）：顶部渲染柔和琥珀色标旧条（显示上次成功时间 + 右侧 `立即刷新` 按钮），下方照常渲染旧列表；
     - `read?.phase === 'partial'`：规范琥珀色提示条（`bg-amber-50 border-b border-amber-100 px-4 py-2.5 text-xs text-amber-800`）；
     - `loading && visibleTasks.length === 0`：居中加载态（`<Loader2 className="h-4 w-4 animate-spin" /> 正在读取任务记录…`）；
     - `visibleTasks.length === 0`（正常空态）：居中轻量空态卡——区分 `bucket === 'all'`（说明“在案件内发起 AI 对话或批量处理时会自动记录在此”）与子筛选桶（如 `失败` 为空时提示“当前筛选下暂无记录”并提供 `查看全部记录` 按钮）。
  3. 列表项交互收敛：
     - `加载更多` 改为居中 `btn-secondary px-4 py-1.5 text-xs`；
     - `查看审批` 改为 `btn-secondary px-2 py-1 text-[11px]`（替代裸 `underline text-xs`）；
     - 去掉每行堆叠在最底部的只读 `ACTION_LABELS` 灰色伪按钮标签（保留 `旧任务缺定位，仅只读` 与 `原案件不可见/已移出` 两个真实状态徽标），视觉立刻清爽。
- **验收标准**：
  - 403 / 5xx / 加载中 / 空筛选 / 全空 / 有数据 6 种状态下页面均无纯白空白、无原生丑下拉框、无文字图标错行；
  - 保留 `exactTask` 只读保护、取消任务、标为已查看、审批跳转全部现有行为；
  - 1280/1366/1440px 桌面宽度下页头不换行错位。
- **测试建议**：
  - 隔离 Chrome 冒烟：覆盖无 Cookie 打开「任务记录」（看到恢复指引卡）、有 Cookie 0 条空态与切桶提示、以及 `A2` 有运行中/已完成任务回到原任务回归。

---

### 【P1 · 建议本轮同步落实】

#### P1-1：统一首页顶栏高度基线与桌面导航可见性
- **问题与根因**：`apps/web/src/components/TopBar.tsx:221-410` 中按钮混用 `h-8`（32px）、`h-9`（36px）、`h-10`（40px）三种高度；`<nav>` 使用 `hidden lg:flex`，在桌面半屏分屏（<1024px）时主导航消失。
- **具体改法**：
  - `TopBar.tsx:207` 保持 `h-13`（52px），`gap-3`；
  - `TopBar.tsx:221` 改为 `<nav className="flex shrink-0 items-center gap-1" aria-label="主导航">`（桌面端永不隐藏主导航），保留按钮 `aria-label`/文本精确为 `工作台`、`任务记录`（兼容 `test-workbench-ux-remediation.mts:152` `exact: true`）；
  - 右侧所有按钮（「合同审查」「审批」「设置」「预览切换」「文书起草」「收材料」）统一改为 **`h-8`（32px）**，文字 `text-xs`，间距 `gap-1.5`；
  - 「收材料」保持 `brand-primary h-8 px-3.5 text-xs font-medium text-white`，靠实心品牌红突出主 CTA，而非靠 `h-10` 高出其他按钮一截。
- **验收标准**：
  - 首页与案件详情页顶栏所有可点击按钮垂直中心对齐、高度一致（32px）；
  - 1280px、1366px、1440px 下无换行、无横向溢出、进入案件页后案件名仍有充足可读空间。
- **测试建议**：隔离 Chrome 在 1280×800 与 1440×900 分别校验顶栏所有 button 的 `boundingBox().height` 一致且 `header.scrollWidth <= header.clientWidth`。

#### P1-2：首页「日程与待办」双列行整洁度与两处小 Bug 修复
- **问题与根因**：
  1. `apps/web/src/components/TodayDashboard.tsx:114-142`：类型标签（`开庭`/`逾期`/`文书`）孤立在整行最右，操作工具栏在标题下方 `justify-end` 造成视觉悬空；与同卡片「未立项」Tab 的左对齐操作栏不一致；
  2. `TodayDashboard.tsx:829`：`scheduleTab !== 'standalone' && recentScheduleTotal > 5` 未区分 `future` Tab 总数，导致“摘要显示前 2 项，另有 0 项”；
  3. `TodayDashboard.tsx:861`：看板初始读取失败仅提示“请在「更多工具」中刷新重试”，无就地重试按钮。
- **具体改法**：
  1. `DashboardDeadlineRow`（`TodayDashboard.tsx:114-142`）：把类型标签移至标题行末尾（`<div className="flex items-center justify-between gap-2">` 内放标题 + 标签），图标工具栏移至案名下方并传 `toolbarAlign: 'start'`，与「未立项」Tab 的 `StandaloneTodoActions` 保持同一左对齐网格基线；
  2. `TodayDashboard.tsx:829`：改为按当前 Tab 总数计算 `const currentTabTotal = scheduleTab === 'future' ? futureItems.length : recentScheduleTotal;` 且仅在 `currentTabTotal > 5` 时显示摘要提示条；
  3. `TodayDashboard.tsx:861`：改为结构化错误提示 + 就地 `<button type="button" onClick={() => void load()} className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"><RefreshCw className="h-3.5 w-3.5" />重新读取</button>`。
- **验收标准**：
  - 「日程与待办」三个 Tab 行高、标题+标签位置、底部图标栏对齐一致；
  - 绝不出现“另有 0 项”；
  - 模拟 `/api/dashboard` 初始 503 时可直接在卡片内点击「重新读取」恢复。
- **测试建议**：复用 `apps/web/src/deadlineActions.test.ts`、`apps/web/src/auditRound2Fixes.test.ts`，新增单测或 Chrome 用例覆盖 `future` Tab 摘要计数与初始 503 就地重试。

#### P1-3（待产品/用户确认后再落代码）：评估放宽 `taskOverview` 的 `chatOnly: true` 以展示历史/微信任务
- **问题与根因**：`apps/server/src/modules/system/taskOverview.ts:67` 传 `{ chatOnly: true, overview: true }`，过滤掉了所有 v0.194 之前创建的历史 `task_runs` 与微信通道（`wechatChannel/commandAdapter.ts:527`）创建的任务，即使 `TaskCenter.tsx` 与 `projectTask` 已支持它们作为 `legacy_readonly` 只读显示。
- **具体改法（如确认放宽）**：
  - 仅在 `taskOverview.ts` 中区分：**计数与未读完成仍维持既有严谨口径**（或将无 `ux_task_context` 的历史/微信任务仅纳入 `bucket === 'all'` 列表、标 `legacy_readonly` 只读，不误计入需 `assistant_id` 才能标记已读的 `unseenDone`）；
  - 注意：`apps/server/src/tests/taskOverview.test.ts` 与 `apps/server/src/tests/chatRunRecovery.test.ts` 均须全绿，确保不破坏异署名隔离（`c.scope_id IS NULL OR c.scope_id = ?` 仍严格隔离带 `scope_id` 的他方会话任务）。
- **验收标准**：升级自老版本的真实数据库在有合法会话时，打开「任务记录」（全部记录）能看到历史任务（标“旧任务缺定位，仅只读”），而不再一上来就是空列表。

#### P1-4（架构级待决策，本轮不擅自改）：`privateScope.ts:9` 绑定随机内存 `sessionId` 导致服务重启后前一次会话的新任务与关联待审单不可见
- **问题与根因**：
  - `apps/server/src/modules/system/privateScope.ts:9`：`scopeId` 由 `verified.sessionId`（重启即清空并重新随机生成）与 `author` 拼接哈希；
  - `chatRunService.ts:231` 将此临时 `scopeId` 持久化写入 `ux_task_context.scope_id`；
  - 导致重启 3090 或隔天重开 `启动工作台.command` 后，前一天同一律师在同一台电脑跑的新任务在 `/api/tasks/overview`（`taskAccess.ts:34`）、关联待审批单在 `/api/agent-approvals`（`approvalTargets.ts:212-219`）甚至对应聊天消息在 `visibleMessages`（`taskAccess.ts:64-68`）都会被当作“其他分区”而隐藏！
- **建议方向（需架构/安全评审拍板）**：
  - 区分**传输认证会话**（`sessionId`，每次启动随机，保 Cookie + CSRF 防重放，绝不弱化）与**本机业务数据分区**（仅由已通过会话认证后的本机工作台安装 ID + 署名 `author` 派生，保证不同署名 `lawyer-a` vs `lawyer-b` 严格隔离，同时重启 3090 后同一律师依然能看到自己昨天的任务记录、草稿与待审批单）。
  - 因为这会改变 `privateScope.test.ts`、`chatRunRecovery.test.ts`、`privateDrafts.test.ts` 的跨重启契约，**强烈建议作为独立专题确认后再动服务端代码**，本轮 UI 整改不擅自修改。

---

### 【P2 · 可选打磨】

#### P2-1：清理全站剩余 2 处遗留深色底样式
- `apps/web/src/App.tsx:1965`：`readyFile` 右下角提示按钮目前是 `bg-slate-800 text-white`，可改为浅色品牌边框浮动卡片（`border border-[#e7c9d2] bg-white text-[#17243a] shadow-lg` + 品牌红动作文字），与全站浅色风格一致。
- `apps/web/src/components/TeamCollabSettings.tsx:93`：图标小底块 `bg-slate-800 text-white` 改为柔和浅灰/品牌浅粉底（`bg-[#fdf6f8] text-[#a61e3c]`）。

#### P2-2：精简首页「万能工作入口」底部按钮文案与重复横幅去重
- `apps/web/src/components/DailyCaseLog.tsx:903`：按钮文案 `未委托日志历史／已删（空列表也可找回）` 偏长且像验收备注，若征得同意可精简为 `未委托日志历史 / 已删` 并放在「今日最近记录」同行右侧（**注意**：需同步更新 `apps/web/src/rectifyBatch3.test.ts:82` 的正则断言）。
- `apps/web/src/components/TodayDashboard.tsx:669-676, 837-853`：当看板局部读取失败且已有旧数据时，顶部来源缺口横幅与卡片内 `schedule-stale-banner` 同时出现文字重叠，可在有 `schedule-stale-banner` 时精简顶部的重复提示（保持 `data-testid="schedule-stale-banner"` 与 `重新读取` 按钮不变，兼容 `test-workbench-ux-remediation.mts:578`）。

---

## 五、需要产品/用户确认的分歧点

1. **分歧点 1（办结按钮视觉方向——推荐 A）**：
   - **方案 A（推荐）**：行级「办结」按钮改为**柔和语义绿**（`border-emerald-200 bg-emerald-50 text-emerald-700`，悬停 `bg-emerald-100`），与同卡片「未立项」Tab 的绿勾统一，整页更清爽柔和；同时 `.brand-primary` 补 `color: #ffffff;` 保护全站主 CTA。
   - **方案 B（最小改动）**：保留「办结」为实心红底，仅补白勾（`brand-primary text-white`）。缺点：首页 5 行待办中间并排 5 块鲜红实心方块依然较刺眼，且与「未立项」绿勾割裂。
2. **分歧点 2（「任务记录」是否应展示 v0.194 之前的历史任务与微信任务——推荐放宽 `bucket='all'`）**：
   - 当前 `taskOverview.ts:67` 的 `chatOnly: true` 会隐藏所有无 `ux_task_context` 的历史任务和微信任务。若希望升级后立即可在「任务记录」看到老任务（标“旧任务缺定位，仅只读”），请确认放宽 `bucket='all'`（或全桶放宽但保持 `unseenDone` 严格按 `assistant_id` 判定）。
3. **分歧点 3（重启 3090 后“自己昨天的任务/待审单/草稿”是否应继续可见——建议立项修复）**：
   - 当前 `privateScope.ts:9` 将 `scopeId` 绑定随机内存 `sessionId`，导致每次重启服务后，同一律师在上一会话跑的 v0.194 任务与关联待审单全部消失。请确认是否安排在 v0.196（或紧随其后的小版本）中将业务分区改为“认证后的本机持久身份 + 署名”，在保持 Cookie/CSRF 与跨署名隔离不变的前提下修复跨重启丢记录问题。
4. **分歧点 4（顶栏「审批」与「AI 状态」全 0 时的展示偏好——推荐极简）**：
   - 顶栏「审批」在 0 条待审时：显示纯 `审批`（悬停提示“当前 0 条待审批”，有待批时亮红徽标）还是显示 `审批 0`？
   - 顶栏 `TaskStatusMenu` 在全 0 空闲时：显示极简中性 `AI 空闲` 胶囊（推荐，点击展开明细与刷新），还是完全隐藏只留非 0 / 异常时出现？
   - 顶栏文案：保留 `审批`（兼容现有习惯与 `test-workbench-ux-remediation.mts:273`）并在 tooltip/弹窗标题写清“Agent 高危操作审批中心”，还是直接改为 `AI 审批`？

---

## 六、已核实证据与未核实项清单（D）

### 已核实证据（均来自直接阅读仓库源码、静态扫描脚本与只读 HTTP 核对）

1. **仓库基线与运行中产物一致**：
   - `git status -sb` 干净，`HEAD` 为 `bbf8508`（`v0.195`）；
   - `GET http://127.0.0.1:3090/api/health` 返回 200；`GET /` 返回 200，加载 `assets/index-CTm9F27E.js` 与 `assets/index-Bgfz_5bw.css`；JS/CSS/Logo 三个静态资源 `HEAD` 均 200。
2. **403 会话门禁实测**：
   - 无会话 Cookie 访问运行中 3090 的 `/api/workbench/session/csrf`、`/api/tasks/overview?bucket=all`、`/api/agent-approvals?status=pending` 均实测返回 `403 Forbidden` 与 `code: "WORKBENCH_SESSION_REQUIRED"`。
3. **关键源码与行号核实**：
   - `apps/web/src/styles.css:115-134` 及运行中编译产物 `apps/web/dist/assets/index-Bgfz_5bw.css`：确认 `.brand-primary` 未定义 `color`。
   - 全站 76 处 `brand-primary`（不含测试）扫描：75 处有 `text-white`，仅 `apps/web/src/components/DeadlineItemActions.tsx:447` 遗漏；全站其余实心深/彩底漏浅字 0 处；目标组件内发现 3 处无 `className` 裸按钮（`TaskStatusMenu.tsx:74,110`、`AgentApprovalCenter.tsx:154`）。
   - `apps/web/src/components/TopBar.tsx:207-410`、`TaskStatusMenu.tsx:1-129`、`TaskCenter.tsx:1-138`、`AgentApprovalCenter.tsx:1-196`、`TodayDashboard.tsx:1-1019`、`DeadlineItemActions.tsx:1-683`、`StandaloneTodoActions.tsx:1-71`、`DeadlinesPanel.tsx:600-714`、`DailyCaseLog.tsx:750-1084`、`DashboardMiniCalendar.tsx:1-290`。
   - `apps/web/src/taskStore.ts:1-116`、`readState.ts:1-33`、`taskStatusMenuModel.ts:1-12`、`api/client.ts:1-243`、`api/system.ts:1-365`、`App.tsx:1400-1620`。
   - `apps/server/src/localApiGuard.ts:1-97`、`workbenchSession.ts:1-135`、`routes/system.ts:1-701`、`modules/system/taskOverview.ts:1-116`、`taskAccess.ts:1-88`、`privateScope.ts:1-10`、`approvalTargets.ts:1-300`、`chatRunService.ts:1-251`、`agentApprovals.ts:1-340`、`workflowService.ts:1-769`、`packages/shared/src/workbenchAccess.ts:1-21`、`启动工作台.command:1-75`。
   - 现有测试契约核对：`taskStatusMenu.test.ts`、`taskStore.test.ts`、`readState.test.ts`、`approvalReview.test.ts`、`auditRound2Fixes.test.ts`、`deadlineActions.test.ts`、`workbenchSessionGuard.test.ts`、`taskOverview.test.ts`、`taskCenterR20.test.ts`、`workbenchAccess.test.ts`、`approvalTargetExecution.test.ts`、`chatRunRecovery.test.ts`、`privateDrafts.test.ts`、`privateScope.test.ts`、`workbenchLauncher.test.ts`、`rectifyBatch3.test.ts:82`、`apps/server/scripts/test-workbench-ux-remediation.mts`。

### 未核实项（明确边界，不做推测）

1. **真实业务数据库中的实际行数**：未打开/查询 `/Volumes/external 4t/自研harness` 下的真实 `.litigation-harness.db`（遵守“不碰真实数据”红线），因此无法断言用户当前真实库里 `task_runs`、`ux_task_context`、`agent_approvals` 各自的具体条数（但无论库中是 0 条还是有历史记录，上述 403 / `chatOnly` / `scope_id` / 空态根因均已在代码层 100% 证实）。
2. **用户本机浏览器标签页的真实会话态与 Console 输出**：未访问用户当前正在使用的浏览器窗口，也未用浏览器直连运行中 3090 触发 `/api/cases`、`/api/dashboard`、`/api/team-todos`、`/api/case-logs/daily`（避免触碰真实业务数据与坚果云目录），因此真实登录会话下的实时 Console 报错与上述非 403 业务接口的当前响应状态标注为**未验证**。
3. **本轮未执行构建与测试命令**：本轮为纯评审任务，未改代码，未运行 `pnpm build`、`pnpm test:all` 或隔离 Chrome 脚本。ZCode 落地实施后须完整执行 `pnpm build`、`pnpm test:all` 及扩展后的隔离 Chrome 冒烟（覆盖 1280/1366/1440px 与无 Cookie 403 / 503 / 正常空态 / 有数据态），以真实退出码和截图为准。
