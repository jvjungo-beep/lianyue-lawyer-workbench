# 项目交接文档 — HANDOVER v0.13（CHANGELOG、中文版本提交规范与 GitHub 版本标签补齐）

- **版本**：`v0.13`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.12.md`
- **本轮范围**：解决用户反馈在 GitHub 页面不方便直接查看各版本改动历史的问题，补齐 `CHANGELOG.md`、`README.md` 入口、`AGENTS.md` 中文版本提交规范及 `v0.9`～`v0.13` 全部版本标签（Annotated Tags）。

## 一、改动背景与设计思路

1. 仓库在 `12ee06d`（`v0.9`）才首次建库并一次性打包入库，因此 `v0.1`～`v0.9` 在 Git 层面表现为单次初始化提交；同时前期未打 Git Tag、部分提交标题为英文且未带版本号前缀，导致用户在 GitHub 仓库首页难以快速按版本回顾改动内容。
2. 本轮通过“根目录 `CHANGELOG.md` + `README.md` 入口 + 历史与当前版本 Annotated Tags + 后续强制中文版本提交规范”三件套，在不改写历史提交哈希的前提下，让 GitHub 的首页、Commits 与 Tags/Releases 页面均清晰可读。

## 二、变更文件清单

| 文件 | 改动说明 |
| :--- | :--- |
| [CHANGELOG.md](../../CHANGELOG.md) | 新增根目录更新日志，按版本倒序汇总 `v0.13`～`v0.1` 的核心变更、对应提交与交接文档链接。 |
| [README.md](../../README.md) | 在顶部介绍下方新增 `版本历史` 入口，直达 `CHANGELOG.md` 与交接文档索引。 |
| [AGENTS.md](../../AGENTS.md) | 明确后续 Git 提交必须使用 `vX.Y <type>: <中文描述>` 格式，并在每版交接后同步更新 `CHANGELOG.md`、打 tag 与推送 `--tags`。 |
| [docs/handover/HANDOVER_v0.13.md](./HANDOVER_v0.13.md) | 新增本轮交接文档。 |
| [docs/handover/README.md](./README.md) | 登记 `v0.13` 版本记录。 |

## 三、补打的 Git 版本标签清单

| 标签 | 指向提交 | 说明摘要 |
| :--- | :--- | :--- |
| `v0.9` | `12ee06d` | 初始入库基线（涵盖 `v0.1`～`v0.9`） |
| `v0.10` | `4bfae41` | 品牌更正“连月→连越”与全量功能缺陷排查 |
| `v0.11` | `1d110f5` | MinerU 直连 REST 备用通道与 OCR 恢复 |
| `v0.12` | `b6e0292` | 分 4 批修复全部 4 项 P0 与 6 项 P1 缺陷（35/35 测试通过） |
| `v0.13` | 本次提交 | 新增 `CHANGELOG.md`、中文版本提交规范与 GitHub 版本标签 |

## 四、验证记录

* `git tag -n1` 确认 `v0.9`～`v0.13` 5 个 annotated tags 均已创建且注释完整。
* `git push origin main --tags` 推送至 GitHub 远端并核对 `git log` 与 `git status`。
* 本轮仅修改 Markdown 文档与规范文件，未修改业务代码。
