# 项目交接文档 — HANDOVER v0.14（主页全量 Release 展示与 GitHub 自动发布工作流）

- **版本**：`v0.14`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.13.md`
- **本轮范围**：让用户在 GitHub 仓库主页不仅能在正文直接看到全部 14 个版本的发布记录，还能在推送 `v*` 标签后通过 GitHub Actions 自动生成正式的 GitHub Releases 展示在首页右侧栏。

## 一、变更文件清单

| 文件 | 改动说明 |
| :--- | :--- |
| [.github/workflows/auto-release.yml](../../.github/workflows/auto-release.yml) | 新增 GitHub Actions 工作流：监听 `v*` 标签推送及手动触发，按版本号升序为尚未创建 Release 的 tag 自动调用 `gh release create` 发布正式 Release（同时补全 `v0.9`～`v0.14`）。 |
| [README.md](../../README.md) | 顶部新增“发布记录（Releases）”板块，直接列出 `v0.14`～`v0.1` 全部 14 个版本的日期、摘要及直达链接。 |
| [CHANGELOG.md](../../CHANGELOG.md) | 新增 `v0.14` 记录。 |
| [AGENTS.md](../../AGENTS.md) | 更新最新交接文档指向 `HANDOVER_v0.14.md`，并要求发版时同步更新 `README.md` 的发布记录表。 |
| [docs/handover/HANDOVER_v0.14.md](./HANDOVER_v0.14.md) | 新增本轮交接文档。 |
| [docs/handover/README.md](./README.md) | 登记 `v0.14` 版本记录。 |

## 二、验证记录

* 确认 6 个文件改动完整，未包含任何敏感信息或 `design/*` 未追踪截图目录。
* 提交 `v0.14`、打标 `git tag -a v0.14` 并执行 `git push origin main --tags`。
* GitHub Actions `Auto Publish GitHub Releases` 将在推送 `v0.14` 标签后自动运行，为 `v0.9`～`v0.14` 创建正式 GitHub Releases。
