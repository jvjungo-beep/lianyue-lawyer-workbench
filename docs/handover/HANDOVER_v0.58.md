# v0.58 交接文档：工作日志本机署名与客户版 Word／JPG 导出

日期 2026-12-01。基于 v0.57（提交 `ec79fb5`，标签 `v0.57`）。

## 背景与设计

本轮把案件工作日志从“只保存记录”补齐为“明确登记人、可向客户交付”的闭环，同时坚持两条边界：

1. 工作台只记录律师主动登记的人工业务工作，不收集 OCR、AI、上传或系统运行过程。
2. 客户文件不显示律师姓名；`authorId / authorName` 仅用于内部登记和作者快照，不进入客户 Word、JPG 或文件属性。

同仓库还发布了《刑事阅卷功能详细实施规格》v2.0，但**刑事阅卷功能尚未实施**，本轮没有新增刑事阅卷按钮、接口或成果生成能力。

## 主要改动

### 1. 本机署名与作者快照

- 设置页新增「我的工作署名」，从既有律师名册中选择，不需要账号、密码或权限系统。
- 当前选择仅保存于浏览器 `localStorage`，不写入坚果云总控或案卷同步目录。
- 手工日志与首页日志登记时提交 `authorId`；服务端校验律师必须仍在名册中。
- 数据库保存 `authorId + authorName` 快照；以后律师改名、删除或跨案待分配日志归案，均不改变登记时作者。
- 历史日志允许无作者；作者失效时要求重新选择，不静默冒用其他律师。

### 2. 客户版 Word 与 JPG

- 单案「日志」页新增「导出工作日志」，仅导出当前案件已保存的人工业务日志。
- Word 使用两列表格「时间／工作内容」，按工作日期正序，同日合并，保留全文和换行，不显示作者。
- Word 设置中文正文／标题字体、`eastAsia` 和 `zh-CN` 语言标记，减少 macOS／Word 中文回退导致的乱码或方框；文档日期使用本机日历日，避免 UTC 偏移。
- JPG 由 MQC 专用时间轴渲染器确定性绘制，使用原文短摘要、连越标识，不调用模型改写。
- 两份成果保存到 `05_办案工作底稿/02_客户工作日志`，唯一文件名防覆盖，登记后可在工作台打开。
- JPG 失败但 Word 已成功时返回 `warning` 并保留 Word，不伪报两份都成功；空日志不创建目录或成果。

### 3. 接口与技能

- 新增 `POST /api/cases/:caseId/logs/export`，返回 `CaseWorkLogExportResult`。
- 单案对话框可识别“导出工作日志／生成工作时间轴”等自然语言，直接调用同一导出服务并打开成果。
- 法律 MCP 新增 `export_case_work_logs`，缺省使用当前案件；本机 API 请求携带工作台来源标识。
- 本机／跨站保护扩展到该导出路径，与既有日志接口一致。
- 新增 `case-work-log-export` skill 和本机调用脚本；脚本只调用工作台本机 API，不直接读写数据库。
- `MQC_WORK_LOG_RENDERER` 可指定 MQC 渲染脚本；默认使用本机 `~/.agents/skills/mqc-litigation-visual-redraw/scripts/render_work_log_timeline.py`。
- JPG 渲染需要本机 `python3 + Pillow`；Word 使用项目现有 `docx` 依赖。

### 4. 刑事阅卷设计文档（未实施）

`docs/CRIMINAL_REVIEW_SPEC.md` v2.0 已明确：左栏勾选一个／多个文件夹、父子目录半选、范围 chips、本次范围快照、运行锁定、切案隔离、OCR 单独确认和四份纯 MD 成果。该文档只是后续实施依据，**不代表上述 UI 或阅卷能力已上线**。

## 文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/web/src/workAuthor.ts` | 本机署名读写、校验与跨组件变更通知 |
| `apps/web/src/components/WorkAuthorSettings.tsx` | 设置页从名册选择／清除本机署名 |
| `apps/web/src/components/SettingsModal.tsx` | 接入署名设置卡片 |
| `apps/server/src/caseLogService.ts` | 作者校验、日志与待分配批次作者快照 |
| `apps/server/src/db.ts` | 日志作者字段与兼容迁移 |
| `apps/web/src/components/DailyCaseLog.tsx` | 首页登记携带本机署名 |
| `apps/server/src/caseLogExporter.ts` | Word／JPG 生成、唯一命名、登记、部分失败提示 |
| `apps/server/src/index.ts` | 新增日志导出端点与文档刷新事件 |
| `apps/server/src/localApiGuard.ts` | 导出端点纳入本机来源保护 |
| `packages/legal-mcp/src/index.ts` | 新增 `export_case_work_logs`，复用本机导出端点 |
| `apps/web/src/components/CaseLogPanel.tsx` | 导出按钮、结果提示、Word／JPG 打开入口 |
| `apps/web/src/App.tsx` / `api.ts` | 导出状态、文档刷新与右栏预览连接 |
| `packages/shared/src/types.ts` | 作者快照和导出结果类型 |
| `skills/case-work-log-export/**` | 技能说明、调用脚本、版式契约、依赖与连越标识 |
| 本机 `~/.agents/skills/mqc-litigation-visual-redraw/**`（非主仓 Git） | 新增 `render_work_log_timeline.py`、专用 fixture 与 1 个独立守卫；旧 `render.py` 和五格式管线未改，README／SKILL／STANDARDS 已登记 JPG-only＋Logo 例外 |
| `docs/CRIMINAL_REVIEW_SPEC.md` | 刑事阅卷详细 UI spec v2.0，仅文档 |

## 验证记录

- `npx pnpm test`：服务端 **137/137**、Web **18/18** 全部通过。
- `npx pnpm build`：shared、legal-mcp、server、web 全量生产构建通过；仅保留既有大 chunk 警告。
- 导出测试覆盖：Word 是有效 DOCX、同日合并、时间正序、全文保留、双律师作者及作者字段均不进入客户文件；Word／JPG 登记、空日志拒绝、JPG 部分失败如实返回。
- 署名测试覆盖：本机值校验、手工与跨案日志作者快照、待分配后作者保留。
- 最终 macOS 中文字体与本机日期修正后，重新执行完整测试和构建均通过。
- **真实 MQC 复测**：本机 `python3 + Pillow` 已实际生成带连越 Logo 的 JPG，中文、同日合并、长文本换行和卡片文字整体垂直居中均正常；MQC 新增专专项通过。完整 MQC 回归为 **94/150**，其余 56 项均因本机缺 Graphviz `dot` 失败；修改前基线为 **93/149**，没有旧通过项回退。
- **Word 实际渲染**：macOS QuickLook 已确认中文、两列布局、日期正序和正文完整。LibreOffice 26.8 在本机 `C.UTF-8` 环境下对简单 HTML 也丢失中文，属于其字体回退环境问题，未把该失败误判为 DOCX 结构错误。
- **隔离 GUI 端到端验收（7107，虚构案卷）**：实际完成“设置 → 我的署名 → 选择张律师 → 单案日志保存 → 导出 9 条记录 → 打开 Word → 打开 JPG”；案卷文件从 2 份增至 4 份，两个成品均可预览。随后从办案输入框发送“导出工作日志”，不调用模型即再次导出成功，文件从 4 份增至 6 份。独立 skill 命令行也返回 `entryCount: 9`、`warning: null`。正式 3090 未重启，未写真实案件。
- `git diff --check` 通过；发布前检查无 API Key、案卷、数据库或运行时文件入库。

## 未测项与边界

1. 正式 3090 未重启，未在正式服务上点击按钮；全部 GUI 验收均在独立 7107 与虚构案卷中完成。
2. 未向真实案件写入或导出客户日志，验证均使用隔离临时目录与虚构记录。
3. MQC 旧流程的 Graphviz 相关检查仍受本机缺少 `dot` 限制；本轮专用 JPG 不依赖 Graphviz，专专项及所有不依赖该组件的旧检查保持通过。
4. 刑事阅卷仍只有 spec；不得根据本版发布记录声称该功能已经可用。

## 后续建议

1. 用户在自己的浏览器中按真实名册选择署名后，再用于正式案件；历史未署名日志不批量补认作者。
2. 若其他电脑启用 JPG 导出，先安装 Python 3 + Pillow 并配置 `MQC_WORK_LOG_RENDERER`；缺环境时按 warning 处理，不重试覆盖已有 Word。
3. 刑事阅卷须待用户确认 spec 后另行实施，且首版只生成 MD，不增加 Word 导出。

## 本地提交

- `6c22aab v0.58 feat: 增加本机署名并保留工作日志作者快照`
- `8a3c2e9 v0.58 feat: 增加客户工作日志Word与JPG导出`
- `50d06c8 v0.58 fix: 优化客户日志中文字体与本地日期`
- `95e03fa v0.58 fix: 统一客户日志Word兼容字体`
- `4046c6a v0.58 feat: 接通自然语言与MCP工作日志导出`
- 本交接与发布记录另作 `v0.58 docs` 提交，并据此创建 annotated tag `v0.58`。
- 后续另以本地 docs 提交补记真实 MQC、QuickLook 与隔离 GUI 验收；不移动既有标签、不推送。
