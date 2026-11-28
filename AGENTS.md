# 项目 Agent 接手指南（AGENTS.md）

本项目是面向国内诉讼律师的定制智能体工作台（自研三栏 Web 前端 + DeepSeek Harness `dsh` 内核 + 独立法律 MCP + Pro 4000 MinerU 4.2.3 远程 OCR）。

## 接手必读
1. **先读最新交接文档**：打开 [docs/handover/README.md](docs/handover/README.md) 查看版本索引，并完整阅读最新一版 `HANDOVER_v*.md`（当前最新：[HANDOVER_v0.1.md](docs/handover/HANDOVER_v0.1.md)）。
2. **数据与安全红线**：
   - 案件文件真实存放在外置硬盘 `/Volumes/external 4t/自研harness`（不要把业务案卷写进代码仓库目录）。
   - 严禁将 `.env` 中的任何 API Key（DeepSeek / MinerU）提交到文档、代码或日志中。
   - 隔离的 `dsh` 运行时目录位于 `/Volumes/external 4t/自研harness/.dsh-runtime`，严禁修改用户本机 `~/.dsh` 下的个人配置。
3. **关键技术约束（详见 Handover）**：
   - 启动 `dsh --profile sdk` 子进程时，Cordis Patch 新增插件必须使用 `- insert:` 语法，且子进程 `env` 中**必须删除 `DEEPSEEK_BASE_URL`**。
   - Pro 4000 MinerU 阿里云 MCP 网关严格限制 **同 Key 并发=1**、单 PDF **≤20 页 / ≤20MiB**，严禁绕过 `mineruQueue` 串行队列和自动分片逻辑。

## 强制交接纪律
**每一次功能迭代或架构改动完成后，必须在 `docs/handover/` 下新增一份递增版本的交接文档（如 `HANDOVER_v0.2.md`），并同步更新 `docs/handover/README.md` 的版本索引表。** 交接文档必须写明：改动背景与思路、修改文件清单、新增/变更接口、已实测项与未测项、遗留问题及下一步建议。
