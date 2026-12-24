# HANDOVER v0.159 — Node 22 验包测试环境兼容

- 日期：2026-12-24
- 基线：v0.158（`b469f8b`）
- 修复提交：`c447ba7`
- 范围：Web 验包范围测试；不改变生产代码。

## 1. 背景与修复

v0.158 的内存回退已生效，但 Ubuntu CI 的测试自身仍直接读取未定义的 `sessionStorage`，因此报 `ReferenceError`。本轮仅把测试读取改为显式 `typeof sessionStorage === 'undefined'` 环境判断，保留正文、路径、凭据不得入库及双身份匹配的全部断言。

## 2. 修改文件

- `apps/web/src/caseLogCollab.test.ts`：测试环境无 sessionStorage 时使用空字符串做存储内容检查，不读取不存在的全局对象。

## 3. 已实测项

- Web 273/273。
- `pnpm build` 与 `pnpm test:all`：Server 739、Web 273、中央 28、MCP 4、Python 140、执行计算 1，合计 **1185/1185，0 失败**。
- 远程复测以本次推送对应的 Actions run 为准，不提前宣称通过。

## 4. 未测项与边界

无新增接口或业务数据；不改变此前版本的云部署、真实迁移、生产容灾和 Go/No-Go 未验收边界。本地 3090 继续 `COLLAB_MODE=local`。
