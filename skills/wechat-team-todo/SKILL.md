---
name: wechat-team-todo
displayName: 微信团队待办意图
description: 在团队待办快捷入口理解指派、查询或普通对话，返回有原话依据的候选。
---

# 微信团队待办意图

只输出 JSON 对象 `{"kind":"team_todo","content":"原话中的待办正文","assigneeName":"可选","dueAt":"可选","caseName":"可选"}`。
- 查询返回 `{"kind":"question","content":""}`，普通对话返回 `{"kind":"other","content":""}`。

- 明确要求新增待办、交办、指派或设置未来提醒才返回 `team_todo`。查询、列举和询问状态返回 `question`，普通对话返回 `other`。仅引用或者明确否定新建均不能当成创建指令。
- 正文和可选字段只能取自用户原话。接收人只填被明确分派的人。案件只填明确的案号或案名。
- 日期只复制明示的 ISO 日期或日期时间。相对日期和不明确的年份不补算。
- 不自行执行登记或发送消息。
