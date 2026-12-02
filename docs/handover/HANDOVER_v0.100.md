# v0.100 修复团队待办设置页刷新不重新发现成员

验收日期为 2026-12-02，基线为 v0.99。用户反馈：团队待办设置里想选「居君」为当前记录人，成员列表没有；在工作日志目录新建「居君」文件夹后，点设置页的「刷新」仍然看不到。

## 一、根因

成员发现（`discoverMembersInternal`，读取工作日志目录第一层子文件夹并写回私有配置）只挂在这些路径上：保存配置（`updateTeamTodoConfig`）、待办面板总览（`getTeamTodoOverview`，面板「刷新」走这里）、微信绑定、创建/追加待办。

而设置页的「刷新」按钮调用的是 `GET /api/team-todos/config` → `getTeamTodoConfig()`，它**只读缓存的配置文件，不做成员发现**。所以在设置页无论点多少次刷新，看到的都是上次发现的结果；只有点「保存目录与记录人」或打开待办面板才能触发重新发现——与用户直觉（刷新=重新识别）相悖。

排查时先排除了数据问题：用户新建的 `居君` 文件夹确实已在工作日志根目录；手动调一次 `POST /api/team-todos/sync` 后成员立即出现，证明发现逻辑本身正常，缺口只在设置页刷新链路。

## 二、修复

1. `teamTodoService.getTeamTodoConfig()` 改为先 `await discoverMembersInternal()` 再读配置返回：读取配置即完成一次成员发现，与待办面板总览行为一致。发现结果有变化时写回私有配置（沿用既有逻辑），无变化时纯读。
2. 设置页「刷新」按钮补 title 说明「重新读取配置并重新发现工作日志目录中的成员」。

影响面：`getTeamTodoConfig` 仅被 `GET /api/team-todos/config` 与 v0.99 未委托日志的 `requireTeamTodoOperator` 调用；后者因此获得实时成员可用性，行为更准确。发现只是读一层目录 + 名册匹配，开销可忽略。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/teamTodoService.ts` | `getTeamTodoConfig` 读取前先成员发现 |
| `apps/server/src/tests/teamTodo.test.ts` | 回归测试：保存配置后新建成员文件夹，读取配置即可见且已写回私有配置 |
| `apps/web/src/components/TeamTodoSettings.tsx` | 刷新按钮 title 说明 |

## 四、已验证

- 新增回归测试「读取配置即重新发现成员：工作日志目录新建文件夹后刷新可见，无需先保存」；teamTodo 17 项 + caseLogService 10 项全绿。
- 全量服务端 **425/425**、Web **78/78**、四包构建通过。
- 真实 3090 验证：修复前 `GET /api/team-todos/config` 不含「居君」、`POST /api/team-todos/sync` 后含「居君」，复现并确认了根因。
- 3090 上线：从 annotated tag `v0.100`（提交 `b20622e`）创建 worktree `/Users/jujun/Projects/harness-release-v0.100`，安装构建后替换 v0.99 进程；存储根配置无漂移，`GET /api/team-todos/config` 返回含「居君」的实时成员列表，部署产物确认含修复。`harness-release-v0.99` 保留作回退。

## 五、边界

- 工作日志根目录不可用（坚果云未挂载等）时，读取配置仍返回历史成员并标 `available: false`，不会误删，与总览行为一致。
- 成员发现仍只看第一层普通目录，忽略规则（`.`/`~` 开头、tmp/temp、临时/暂存/缓存/成果、符号链接等）不变。
- 用户操作路径：新建成员文件夹 → 设置页点「刷新」（或直接保存）→ 在下拉框选择记录人 → 保存目录与记录人。
