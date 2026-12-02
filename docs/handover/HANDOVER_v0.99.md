# v0.99 记录日志支持「未委托事项」并计入团队待办

验收日期为 2026-12-02，基线为 v0.98。用户提出：记录日志未必要归入案件——有的案件还没有委托（潜在客户、洽谈中事项），此前这类日志事项只能永远挂在"需选择案件"待处理区，无法结案。用户要求给一个"未委托"选项，勾选后不归入案件、直接保存，同时计入团队待办面板（用户在两个候选中明确选择"计入团队待办面板"，而非首页待办节点或仅保存日志）。

同轮处理：用户截图反馈"我的案件"点选分类后其他分类数字归零。该修复实际已在 v0.98 提交进 main，但 3090 正式实例仍运行 v0.92 旧发布目录（`/Users/jujun/Projects/harness-release-v0.92` worktree），界面为旧行为。经用户确认，本轮做完新功能后一起上线（更新发布目录、重建、重启 3090）。

## 一、数据模型与迁移

1. `case_logs.case_id` 放宽为可空：`NULL` 表示未委托事项日志，`case_name` 固定为 `未委托事项`（共享常量 `UNENGAGED_CASE_NAME`，见 `packages/shared/src/types.ts`）。
2. `CaseLogEntry.caseId` 类型改为 `string | null`。
3. 存量库迁移（`apps/server/src/db.ts`）：SQLite 不能原地放宽 NOT NULL，检测 `PRAGMA table_info(case_logs)` 的 `notnull` 标记，为 1 时整表重建（建新表→拷贝→DROP→RENAME→重建两个索引），事务包裹、失败回滚；迁移放在 author 列补齐循环之后，保证缺 author 列的旧库也能完成。全新安装的建表语句直接是可空定义，不触发重建。旧版本服务端（如 v0.92 发布目录）读写可空表结构不受影响，可安全回退。

## 二、服务端（`apps/server/src/caseLogService.ts`）

1. `assignDailyCaseLog` 改为 async，入参 `{ batchId, itemId, caseId?, unengaged? }`：
   - `unengaged: true` 且不带 `caseId`：走未委托分支；两者同传 400；都不传 400。
   - 未委托分支先查既有日志：已记未委托→幂等返回；已归入案件→409。
   - 然后**先建团队待办、再写日志**：待办按 `operationId = daily-log-<itemId>` 幂等（团队待办存储按创建 operationId 去重），若日志写入失败，重试复用同一条待办；顺序反过来则无法在待办失败时向用户报错重试。
   - 待办字段：正文取日志事项原文（按字符截断 4000），记录人=负责人=团队待办「当前记录人」；不关联案件、不设日期；来源 `workbench`。
   - 团队待办未配置共享目录或未选当前记录人时明确 400 报错（提示去「团队待办 → 待办设置」），**不静默降级**为普通日志；待办创建失败的错误按原状态码透传（400/404/409/503）。
   - 日志写入在事务内二次检查竞态；同 itemId 的并发请求经进程内 Map 串行归并。
   - 工作台署名名册（lawyers）与团队待办成员（工作日志目录）是两套身份，互不混用：日志作者快照仍取批次作者，待办记录人只取团队待办当前记录人。
2. `toBatch` 的 logged 判定改为只看 `log_id`（未委托日志 `case_id` 为 NULL 是合法已记录状态）；`case_removed` 计算加 `case_id IS NOT NULL` 前提，未委托日志不会被误标"原案件已移出"。
3. 路由不变：`POST /api/case-logs/daily/assign` 自动继承新入参类型。

## 三、前端（`apps/web/src/components/DailyCaseLog.tsx`、`api.ts`）

1. 待处理事项卡片新增勾选项「未委托事项（不归入案件，记入团队待办）」；勾选后案件选择器替换为说明文案，按钮变为「记入待办」，无需选案件即可提交。
2. 成功提示区分：「已归入所选案件。」/「已记为未委托事项，并计入团队待办。」；记录入口提示语同步补充未委托选项。
3. 「今日已记录」中未委托日志显示"未委托事项"纯文本（无案件跳转），`caseId` 可空后跳转按钮加了非空守卫。

## 四、修改文件

| 文件 | 内容 |
| --- | --- |
| `packages/shared/src/types.ts` | `CaseLogEntry.caseId` 可空；新增 `UNENGAGED_CASE_NAME` |
| `apps/server/src/db.ts` | `case_logs.case_id` 可空建表 + 存量库整表重建迁移 |
| `apps/server/src/caseLogService.ts` | 未委托分支、团队待办联动、logged/case_removed 判定修正 |
| `apps/server/src/tests/caseLogService.test.ts` | 既有 assign 调用改 await；新增未委托全流程测试 |
| `apps/web/src/api.ts` | assign 入参类型 |
| `apps/web/src/components/DailyCaseLog.tsx` | 未委托勾选 UI、提示语、今日已记录空值守卫 |

## 五、已验证

- 服务端测试 **424/424**、Web 测试 **78/78**、四包构建通过。
- 新增「未委托事项不归入案件且计入团队待办，重试幂等并与归入案件互斥」：覆盖未配置待办报错、未选记录人报错、成功落库+待办生成、重试幂等、双向互斥 409/400、重开库保留。
- 存量迁移演练：对真实库（坚果云 `⭐️案件平台日志文件/.litigation-harness.db`，2 条 case_logs、case_id NOT NULL）先 `VACUUM INTO` 一致性复制，再跑新迁移：2 行全保留、`case_id` 变为可空、两个索引重建、NULL 写入成功；旧 v0.92 服务端读写可空表结构不受影响，可回退。
- 构建产物确认包含新 UI 文案与 v0.98 分类统计修复。
- 3090 上线：从 annotated tag `v0.99`（提交 `d8f9bca`）创建独立 worktree `/Users/jujun/Projects/harness-release-v0.99`，离线复用 pnpm store 安装并四包构建；停掉 v0.92 旧进程后以相同方式（干净环境、cwd=发布目录）启动，存储根仍由 `~/LitigationHarnessData/.litigation-harness-settings.json` 的 `caseStorageRoot` 指向坚果云台账目录，配置无漂移。真实库启动时自动完成 `case_logs` 重建迁移（2 行保留、case_id 可空、索引齐全），API 返回 609 案件。旧发布目录 `harness-release-v0.92` 保留作回退。
- 3090 浏览器实测（Playwright + 本机 Chrome，只读）：点选「民事／行政案件」前后四类数字保持 **419 / 14 / 42 / 109**，当前筛选 419 个，再次点击恢复；提示文案为新版。
- 未委托全流程验收在一次性隔离实例（3091、全新存储与团队待办目录，已清理）完成：记录无案件匹配文本 → 待处理卡片勾选「未委托事项」→ 案件选择器替换为说明、按钮变「记入待办」→ 提交后提示「已记为未委托事项，并计入团队待办。」；API 复核日志 `caseId=null / caseName=未委托事项 / 署名居君`，团队待办 activeItems 出现同文待办（recordedBy=assignee=当前记录人，operationId=`daily-log-<itemId>`），待处理区清空。真实 3090 未写入任何测试数据。

## 六、边界与注意

- 未委托日志不进入任何案件的案内日志页与案内导出（无案件可归）；只在首页「今日已记录」与 `GET /api/case-logs/daily` 可见。
- 未委托待办计入团队待办面板当前记录人分栏，可办结/改派/回复，与手工记录的待办无差别；删除待办文件不影响已保存的日志。
- 团队待办目录不可用（坚果云未挂载等）时未委托勾选会报错失败，日志事项保持待处理，可稍后重试；已生成的待办不受后续目录不可用影响。
- 同一条待处理的日志事项，归入案件与记为未委托互斥，先成功的一方锁定归属（409）。
