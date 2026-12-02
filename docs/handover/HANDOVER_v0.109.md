# v0.109 法院短信支持归档/待办分离与未立项待办

验收日期为 2026-12-03，基线为 v0.108。用户提出：有些案件尚未内部登记立项，但客户先发法院短信要求下载文书；此时应把 PDF 下载到临时文件夹并提醒纳入待办，等后续再走委托手续。要求把短信结果的复选框拆成两个：

1. **归档**：把原件复制到案件目录并登记材料；
2. **添加待办**：即使未立项也先登记提醒，原件保留在收件箱暂存。

用户已确认：未立项待办进入“未来事项”新增的独立区域，不自动创建案件、不进案件清单。

## 一、最终口径

| 归档 | 添加待办 | 行为 |
| --- | --- | --- |
| ✅ | ✅ | 归档到案件目录，并在案件下登记开庭/保全待办 |
| ✅ | ❌ | 只归档，不登记开庭/保全待办 |
| ❌ | ✅ | 不复制文件、不建案件；原件留在收件箱暂存；生成“未立项待办” |
| ❌ | ❌ | 不允许提交，按钮提示至少选择一项 |

- 未立项待办进入首页“未来事项”下方的 **未立项待办** 区块，可点“完成”。
- 后续同一收件项正式归档时，系统会自动把该收件项产生的未立项待办置为完成，避免重复提醒。
- 已匹配案件默认勾选“归档”；未匹配默认不归档、有明确开庭/保全日期时默认勾选“添加待办”。

## 二、实现

### 1. 数据与后端

新增 `apps/server/src/standaloneTodoService.ts` 与表 `standalone_todos`：

- 字段：`id/title/event_date/event_time/place/notes/status/source/source_intake_id/operation_id/created_at/updated_at/completed_at`。
- `createStandaloneTodo()`：校验日期/时间，`operation_id` 唯一，重复处理幂等。
- `listStandaloneTodos('pending')`：按日期、时间排序。
- `completeStandaloneTodo()`；`completeStandaloneTodosBySourceIntakeId()` 在正式归档后清理同一收件项的未立项待办。

`intakeEngine.ts` 新增 `commitIntakeTodoOnly(intakeId)`：

- 读取 `.intake_staging/<intakeId>/bundle.json`；
- 只使用文书中**明示**的开庭/保全日期创建独立待办；
- 不复制、不移动原始 PDF，暂存目录保留；
- 没有明示日期时明确报错，不推算。

API：

- `POST /api/intake/:intakeId/todo`：未立项只加待办；
- `GET /api/standalone-todos`；
- `POST /api/standalone-todos`；
- `POST /api/standalone-todos/:id/complete`。

`getDashboardData()` 新增 `standaloneTodos`。

### 2. 收件箱 UI

`GlobalIntakeModal`：

- 每条待确认材料顶部新增两个独立复选框：**归档**、**添加待办**。
- 取消“归档”时隐藏关联案件/目录/文件名控件，并明确提示“原件暂存在收件箱，不复制到案件目录”。
- “添加待办”控制开庭/保全提醒；勾选时展示将登记的日期与来源，不再另设庭期/保全复选框。
- 提交按钮按状态显示：`归档并添加待办` / `确认归档` / `暂存并添加待办` / `已添加未立项待办` / `请选择归档或添加待办`。
- 暂存并添加待办后，条目不消失，方便后续补做归档。

### 3. 首页未来事项

`TodayDashboard` 在“未来事项”下方新增 **未立项待办** 区块：

- 显示标题、日期/时间、地点、来源说明；
- 提供“完成”按钮；
- 明确“尚未内部立案；法院文书原件仍暂存在收件箱”。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/standaloneTodoService.ts`（新增） | 未立项待办 CRUD、幂等、完成后归档联动 |
| `apps/server/src/db.ts` | `standalone_todos` 表与索引 |
| `apps/server/src/intakeEngine.ts` | `commitIntakeTodoOnly`、归档后完成未立项待办 |
| `apps/server/src/workflowService.ts` | dashboard 返回 `standaloneTodos` |
| `apps/server/src/index.ts` | 收件项待办与独立待办 API |
| `packages/shared/src/types.ts` | `StandaloneTodoRecord/Input`、DashboardData 字段 |
| `apps/web/src/components/GlobalIntakeModal.tsx` | 归档/待办两个复选框与提交分支 |
| `apps/web/src/components/TodayDashboard.tsx` | 未立项待办区块与完成操作 |
| `apps/web/src/api.ts` | 待办 API 客户端 |
| `apps/server/src/tests/standaloneTodoService.test.ts`（新增） | 创建/排序/幂等/完成/归档联动 |
| `apps/server/src/tests/intakeTodoOnly.test.ts`（新增） | 未立项只加待办、暂存保留、重复幂等 |
| `apps/server/src/tests/teamTodoIntent.test.ts` | dashboard mock 补字段 |

## 四、已验证

- 服务端：**434 项通过、0 失败**。
- Web：**79 项通过、0 失败**。
- 四包构建通过。
- API + Playwright 实测：
  - 创建独立待办后 `/api/dashboard` 返回 `standaloneTodos`；
  - 3090 首页出现“未立项待办”，显示标题/日期/地点/备注；
  - 点击“完成”后待办从区块消失；
  - 验收创建的测试待办已从数据库删除，无测试残留。
- 3090 已按纪律自动重启，健康检查通过。

## 五、未测项与边界

1. 收件箱两个复选框的完整短信实机流程未用真实短信复测（未再次下载真实法院文书）；后端 `commitIntakeTodoOnly` 与前端构建/类型已通过。
2. 未立项待办不挂案件，因此不能从待办直接进入案件工作台；后续正式归档后自动完成。
3. 若文书没有明示开庭/保全日期，只勾“添加待办”会报错，不会推算日期；此时只能先归档或人工登记。
4. “添加待办”对已匹配案件同时控制开庭与保全提醒；不再单独提供庭期/保全复选框。
5. 未立项待办不参与案件清单、统计和台账，只出现在首页未来事项。
