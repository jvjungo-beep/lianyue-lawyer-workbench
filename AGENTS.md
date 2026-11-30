# 项目 Agent 接手指南（AGENTS.md）

本项目是面向国内诉讼律师的定制智能体工作台（自研三栏 Web 前端 + DeepSeek Harness `dsh` 内核 + 独立法律 MCP + Pro 4000 MinerU 4.2.3 远程 OCR）。

## 接手必读
1. **先读最新交接文档**：打开 [docs/handover/README.md](docs/handover/README.md) 查看版本索引，并完整阅读最新一版 `HANDOVER_v*.md`（当前最新：[HANDOVER_v0.49.md](docs/handover/HANDOVER_v0.49.md)）。
2. **数据与安全红线**：
   - 案件文件真实存放在 `CASE_STORAGE_ROOT`（未指定时：若外置硬盘 `/Volumes/external 4t` 已挂载则用 `/Volumes/external 4t/自研harness`，否则自动回退至 `~/LitigationHarnessData`；不要把业务案卷写进代码仓库目录）。
   - 严禁将 `.env` 中的任何 API Key（DeepSeek / Qwen / MinerU）提交到文档、代码或日志中。
   - 隔离的 `dsh` 运行时目录位于 `<caseStorageRoot>/.dsh-runtime`，严禁修改用户本机 `~/.dsh` 下的个人配置。
   - 金助理凭据、浏览器 Profile 与立案准备单／回执台账只能存本机非同步私有目录（默认 `~/.kinglex-workbench/`；可用 `KINGLEX_DATA_ROOT` 隔离），严禁写入坚果云案卷目录或代码仓库。
3. **关键技术约束（详见 Handover）**：
   - 启动 `dsh --profile sdk` 子进程时，Cordis Patch 新增插件必须使用 `- insert:` 语法，且子进程 `env` 中**必须删除 `DEEPSEEK_BASE_URL`**。
   - Pro 4000 MinerU 阿里云 MCP 网关严格限制 **同 Key 并发=1**、单 PDF **≤20 页 / ≤20MiB**，严禁绕过 `mineruQueue` 串行队列和自动分片逻辑。
   - Word 微调使用浏览器内 SuperDoc，必须保持 `telemetry: { enabled: false }`；不得恢复外部 ONLYOFFICE 服务或默认遥测。AGPL／商业许可边界见最新交接。
   - 右栏仅限原件预览与 DOCX／DOC／MD／TXT 轻量编辑，登记时必须 `previewOnly: true`，不得为预览调用视觉模型或 OCR，不得恢复 OCR／索引文本入口。
   - 业务总控同步只读复制件，先 dry-run 再备份数据库；按唯一目录／案号匹配，使用 `business-control:` operationId 去重，禁止改写总控源文件或重复建案。
   - 本地台账的 JSON／MD 由系统生成，不作为独立可编辑事实源；迁移前必须用 `VACUUM INTO` 备份并等待刷新完成，禁止覆盖目标已有数据库或推算法定保全期限。
   - 金助理写操作只在官方站点的托管浏览器内进行；线上动作前先登记 `begin`，结果不明必须先回查，只有回执或明确未执行证明才能解除未决，禁止盲目重试、导出 Cookie 外调或构造请求体重放。

## 强制交接纪律
**每一次功能迭代或架构改动完成后，必须在 `docs/handover/` 下新增一份递增版本的交接文档（如 `HANDOVER_v0.2.md`），并同步更新 `docs/handover/README.md` 的版本索引表。** 交接文档必须写明：改动背景与思路、修改文件清单、新增/变更接口、已实测项与未测项、遗留问题及下一步建议。

## 强制 Git 提交纪律
1. **每一次改动完成后都必须立即执行 `git commit`，不得只在工作区保存未提交修改。** 代码、配置、脚本、文档、交接文档及规则文件均不例外。
2. 一轮工作包含多个相互独立的改动时，应拆成多个小提交；提交信息必须统一采用**版本号 + 类型 + 中文描述**格式（例如 `v0.13 feat: ...`、`v0.13 fix: ...`、`v0.13 docs: ...`），便于在 GitHub 提交列表中直接识别版本与改动内容。
3. 每次新增版本交接文档（`HANDOVER_vX.Y.md`）后，必须同步更新根目录 `CHANGELOG.md` 与 `README.md` 的发布记录表，为对应提交打上带中文说明的 annotated tag（`git tag -a vX.Y -m "..."`），并执行 `git push origin main --tags` 将代码与标签一并推送远端。
4. 提交前必须检查待提交清单及敏感信息。案卷、`.env`、API Key、数据库、日志、扫描结果、`node_modules`、构建产物、`.dsh-runtime` 和其他运行时文件严禁入库。
5. 提交后必须核对 `HEAD` 与 `git status`；已配置远端时应同步执行 `git push`，推送失败必须明确报告，不得把本地提交宣称为远端已同步。
6. 即使本轮只修改文档或 `AGENTS.md`，也必须单独提交；不得以“没有改代码”为由跳过。
