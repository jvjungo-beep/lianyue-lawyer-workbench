# 更新日志（CHANGELOG）

本项目按版本号递增记录每次功能迭代、缺陷修复与架构调整。

> 说明：`v0.1`～`v0.9` 在本地完成研发后于 **2026-11-28** 首次打包入库（对应初始提交 `12ee06d`，标签 `v0.9`），未拆分为逐版 Git 提交，其完整过程见各版交接文档；从 `v0.10` 起每次改动均保留独立 Git 提交与版本标签。

---

## v0.15（2026-11-28）— 设置 Key 置顶与 OCR 自动沿用、大号拖入区及扫描 PDF 视觉前两页归档
* 交接文档：[HANDOVER_v0.15.md](docs/handover/HANDOVER_v0.15.md) | 对应标签：`v0.15`
* **设置体验升级**：将“第一步：填写 API Key”醒目置顶在设置页最上方；填好大模型 Key 后，除非单独指定，视觉模型与扫描件 OCR 自动沿用同一把 Key（OCR 页支持一键恢复沿用）。
* **总览大拖入窗口 & 轻量化归档**：放大案件总览页拖入材料窗口并支持点击直选；扫描版 PDF 在收件归档阶段默认渲染前 2 页交由视觉模型快速识读以生成归档建议，无需强制整份 OCR（需要全文 OCR 时仍可在预览区按需触发 MinerU）。
* **自动化测试**：补充 Key 沿用与 3 页扫描 PDF 仅视觉识读前 2 页的单测，服务端测试增至 **39 / 39** 全通过。

## v0.14（2026-11-28）— 主页全量 Release 展示与自动发布工作流
* 交接文档：[HANDOVER_v0.14.md](docs/handover/HANDOVER_v0.14.md)
* 在仓库首页 `README.md` 顶部新增 **发布记录（Releases）** 板块，直接展示 `v0.1`～`v0.14` 全部 14 个版本的日期、变更摘要及 Release / 交接文档直达链接。
* 新增 GitHub Actions 工作流 `.github/workflows/auto-release.yml`：每次推送 `v*` 标签（或手动触发）时自动为缺失 Release 的版本创建正式 GitHub Release（含历史 `v0.9`～`v0.14`），让仓库右侧边栏 **Releases** 面板实时显示。

## v0.13（2026-11-28）— GitHub 版本可观测性与发布规范完善
* 提交规范与文档：[HANDOVER_v0.13.md](docs/handover/HANDOVER_v0.13.md)
* 新增根目录 `CHANGELOG.md` 并在 `README.md` 顶部挂载入口，在 GitHub 首页即可直接查看全部版本演进。
* 在 `AGENTS.md` 约定统一使用中文 + 版本号前缀的提交格式（如 `v0.13 feat: ...`、`v0.13 fix: ...`），并要求发版后同步更新 `CHANGELOG.md`、打 annotated tag 并推送标签。
* 为历史关键节点补打并推送 `v0.9`、`v0.10`、`v0.11`、`v0.12`、`v0.13` 五个带中文说明的 Git 标签。

## v0.12（2026-11-28）— 全量 P0 + P1 缺陷分批修复与单测补齐
* 交接文档：[HANDOVER_v0.12.md](docs/handover/HANDOVER_v0.12.md) | 对应标签：`v0.12`（`b6e0292`）
* **AI 隐私与运行时（`96dff84`）**：关闭云端许可后在服务端硬拦截 `dsh`（DeepSeek）与远程 MinerU 连通测试；为通用工具运行时补充多轮对话历史记忆与 `get_case_profile` 工具（对齐 7 大法律工具）。
* **日期解析、路由与 Word 缓存（`a3ba3e8`）**：修复“下周X”少算 7 天问题并支持无年份月日与中文时间；防止分析类提问被统一指令栏误劫持；Word 版式与预览缓存改按文件内容 SHA-256 分桶隔离。
* **预览渲染与设置重置（`1a047bf`）**：修复 1 页 PDF 首次打开及同页数 PDF 切换画布空白；Word 预览支持按页码角标与翻页自动滚动定位；设置页从律所预设切回 DeepSeek/兼容模型时自动重置模型名与地址。
* **收件箱防误建与总控跳转（`8901ca9`）**：未匹配或歧义材料不再默认选中“新建案件”；搜索框选中新建项后聚焦可正常检索已有案件；今日总控待确认材料、待办节点与处理记录精准跳转对应筛选与页签。
* 服务端自动化测试增至 **35 / 35** 全通过，全仓前后端编译构建通过。

## v0.11（2026-11-28）— MinerU 直连备用通道与 OCR 恢复
* 交接文档：[HANDOVER_v0.11.md](docs/handover/HANDOVER_v0.11.md) | 对应标签：`v0.11`（`1d110f5`）
* 针对 MinerU MCP Worker 返回 `upstream_invalid_api_key` 的上游鉴权问题，保留默认 MCP 路径并新增仅在上游鉴权失败时触发的 `/ocr` 直连 REST 备用通道与 ZIP Markdown 提取。
* 维持并发=1 串行队列、逐页拆分与真实物理页码映射；新增 4 项 MinerU 单元测试并通过合成 PDF 全链路 OCR 实测。

## v0.10（2026-11-28）— 品牌更正“连月 → 连越”与全量缺陷排查
* 交接文档：[HANDOVER_v0.10.md](docs/handover/HANDOVER_v0.10.md) | 对应标签：`v0.10`（`4bfae41`）
* 将活动代码与界面中的“连月专属律师工作台”统一更正为“连越专属律师工作台”（`TopBar.tsx`、`index.html`、`README.md` 及前端重构建）。
* 完成前后端全量代码缺陷排查，梳理出 P0（4 项）、P1（6 项）、P2（若干）分级整改清单。

---

## v0.1 ～ v0.9（初始入库基线 · 标签 `v0.9` · 提交 `12ee06d`）

| 版本 | 日期 | 核心交付内容 | 交接文档 |
| :--- | :--- | :--- | :--- |
| **v0.9** | 2026-11-28 | 复核 MinerU HTTP MCP URL、Bearer 请求头与个人 Key 配置；合成 PDF 上传提交成功、定位 `upstream_invalid_api_key` 为上游 Worker 权限/配置问题。 | [HANDOVER_v0.9.md](docs/handover/HANDOVER_v0.9.md) |
| **v0.8** | 2026-11-28 | 定位千问多模态丢图根因，律所视觉切换至 Responses `input_image` + `detail: auto`；真实图片正文验收通过，23 项测试通过。 | [HANDOVER_v0.8.md](docs/handover/HANDOVER_v0.8.md) |
| **v0.7** | 2026-11-28 | 启用 Qwen 外网完成 705 个现存案卷全量审计；修复视觉假成功、熔断、断点去重与超时并发。 | [HANDOVER_v0.7.md](docs/handover/HANDOVER_v0.7.md) |
| **v0.6** | 2026-11-28 | 自然语言事务办理：收件箱一键清空、案件关键词搜索、节点候选确认、统一指令自动区分节点/成果/办案。 | [HANDOVER_v0.6.md](docs/handover/HANDOVER_v0.6.md) |
| **v0.5** | 2026-11-28 | 新增律所 Qwen 内网／外网预设（`qwen3.8-flash`）与独立个人 Key，显式 `medium` 思考与 `16384` 最大输出。 | [HANDOVER_v0.5.md](docs/handover/HANDOVER_v0.5.md) |
| **v0.4** | 2026-11-28 | 轻量极简桌面 UI 与品牌视觉统一，调整顶栏白底与轻量数据栏。 | [HANDOVER_v0.4.md](docs/handover/HANDOVER_v0.4.md) |
| **v0.3** | 2026-11-27 | 减法式整改：一级导航收敛为今日/案件/收件箱，单案改为概况/办案/节点/成果，隐藏底层模型术语。 | [HANDOVER_v0.3.md](docs/handover/HANDOVER_v0.3.md) |
| **v0.2** | 2026-11-27 | 模型与隐私二级设置、真实证据定位（物理页/结构位置/行号）、跨案投递防错与节点事务闭环。 | [HANDOVER_v0.2.md](docs/handover/HANDOVER_v0.2.md) |
| **v0.1** | 2026-11-27 | 初版 MVP 交付：6 大诉讼目录双轨存储、`dsh` 内核 + 独立法律 MCP、Pro 4000 MinerU OCR、三栏工作台与跨案智能投递。 | [HANDOVER_v0.1.md](docs/handover/HANDOVER_v0.1.md) |
