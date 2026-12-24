# HANDOVER v0.157 — Linux CI 与 Python 测试依赖修复

- 日期：2026-12-24
- 基线：v0.156（`5722960`）
- 修复提交：`bf1ca1d`
- 范围：Layer 0 CI 与模块 3 跨平台成员目录发现；不改变中央业务协议或真实协作模式。

## 1. 背景

v0.156 推送后，新增 GitHub Actions `Build and isolated contract tests` 首次运行在 Ubuntu 全量测试失败：Server 739 项中 13 项失败、3 项既有跳过。本地 macOS 全绿不能替代 Linux 证据。

日志分类：

1. 12 项委托/模板真实生成测试因 runner 缺少 `python-docx` 而失败，错误为 `ModuleNotFoundError: No module named 'docx'`。
2. `teamTodo.test.ts` 的异构目录/NFC 用例失败：Linux 保留分解 Unicode 目录名，旧代码却把实际文件路径先转 NFC，随后无法 `lstat`，导致成员发现为空。

## 2. 修改文件

- `.github/workflows/ci.yml`
  - 使用 `actions/setup-python@v5` 配置 Python 3.12。
  - 安装 `python-docx==1.2.0` 与 `lxml`，不再依赖 runner 偶然已有系统包。
- `apps/server/src/teamTodoService.ts`
  - `normalizedPersonPath` 保留真实文件系统路径，不再对 I/O 路径强制 NFC。
  - 成员姓名/身份语义仍由 `normalizedPersonName` 和稳定 `memberUuid` 统一，不放宽同名合并。

## 3. 接口与数据变化

无 API、数据库结构、坚果云文件协议或云端资源变化。默认仍为 `COLLAB_MODE=local`。

## 4. 已实测项

- `teamTodo.test.ts`：23/23 通过，包含异构目录、NFC、首次改派和同步中断。
- v0.157 最新代码真实执行 `pnpm build` 与 `pnpm test:all`：Server 739、Web 273、中央 28、MCP 4、Python 140、执行计算 1，合计 **1185/1185，0 失败**。
- 首次 Ubuntu CI 失败日志已按 `python-docx` 与 NFC 两类原因逐项核对；修复后的远程复测记录见本次推送对应的 Actions run。

## 5. 未测项与边界

- 本机没有 Linux 主机，Linux 原生路径行为通过 GitHub Actions 验证；不以 macOS 结果代替。
- 不改变 v0.156 的生产未验收边界：云部署、真实迁移、异机容灾、真实 35 天覆盖和正式 Go/No-Go 仍需后续独立授权。

## 6. 下一步

远程复测若仍有失败，按新日志修复并递增版本，禁止移动/强推既有标签。成功后重启本地 3090 并核验健康与最新首页资源。
