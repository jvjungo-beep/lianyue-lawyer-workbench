# HANDOVER v0.160 — 公共 CI 与私有 Codex 运行时测试边界

- 日期：2026-12-24
- 基线：v0.159（`2cc58a2`）
- 修复提交：`49a7fba`
- 范围：仅 CI 测试编排，不改变生产代码、法律生成逻辑或业务数据。

## 1. 背景

v0.159 Ubuntu 复测中，Server、Web、中央真实 PostgreSQL 与 MCP 均已通过；剩余失败来自 vendor 测试环境：缺 `pypdf`，以及公共仓库无法安装的私有 Codex `@oai/artifact-tool`。

该私有运行时提供 Excel 导入、公式重算、渲染与检查。不伪造同名 shim，也不把缺少计算表的交付标为成功。

## 2. 修改文件

- `.github/workflows/ci.yml`
  - 安装 `pypdf`，修复 PDF 提取测试依赖。
  - `pnpm test && pnpm test:mcp` 独立覆盖 Server/Web/中央真实 PostgreSQL/MCP。
  - vendor 公共部分分别运行 contract_extension、generate、skill_contract、execution_extract。
  - 日志明确列出 execution_application/execution_calculation 及对应 .mjs 需要私有 Codex 运行时；不在公共 CI 宣称执行。

## 3. 已实测项

- 公共 CI 可用 Python：19 + 63 + 8 + 17 = **107/107 通过**。
- 本机完整 `pnpm test:all` 在 v0.159 代码上仍为 **1185/1185**，其中 Python 140、执行计算 1；本机完整门禁未被削弱。
- v0.159 远程日志已确认 Server 739、Web 273、中央 28、MCP 4 均零失败；v0.160 将这些测试保留在独立步骤。

## 4. 未测项与边界

公共 CI 不覆盖需要私有 Codex 运行时的 33 个 vendor Python 文件内测试及执行计算 .mjs；这些仍由具备运行时的本机 `pnpm test:all` 验收，不计入公共 CI 通过数。

不改变此前版本的云部署、真实迁移、生产容灾和 Go/No-Go 未验收边界。

## 5. 后续建议

如未来获得合法、可复现的公共执行计算运行时，再把排除文件加入 CI；不得以同名假包替代。任何实际失败继续新增修复版本，禁止强推移动标签。
