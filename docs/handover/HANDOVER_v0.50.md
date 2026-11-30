# v0.50 交接文档：待办删除、文件夹 OCR、案件详情与办案日志

- 基准为 v0.49 工作区。整理提交时，待办删除与同庭期重复导入的修复归入 v0.49 的待办提交。
- 完成日期为 2026-11-30。

## 改动背景与处理

1. 旧 3090 进程提供了新前端静态文件，但缺少 v0.49 的待办删除等路由。核对到新接口返回 404。编辑弹窗现在分别提示接口版本过旧、记录已变更、业务记录不存在以及共享台账鉴权失败。删除成功后立即从列表移除相关记录，刷新失败单独提示。共享待办编辑和删除通过上游只读查询核对身份与版本，把覆盖或隐藏标记写入工作台。庭期删除标记按明确的同案庭期保护后续导入，保留有独立时间的新事项。
2. 左栏选中具体子目录后才会出现「PDF转MD」。弹窗列出该目录及子目录中可处理的 PDF，默认空选。勾选后才开始，失败文件需允许重试后再选。服务端核验范围、源文件、输出路径以及符号链接，继续使用 MinerU 串行、分页分片和已有增量清单。其他目录的清单和产物独立保留。
3. 普通进入案件先显示委托人、对方当事人、办理机关和结案时间。结案时间可编辑和清空，空值显示「未填写」。点击「办案日志」可录入和回看。明确的庭期和材料跳转仍能定位原区块。概况补读改为用户主动触发。
4. 首页「记录日志」实际加载 `skills/daily-case-log/SKILL.md`。模型只获得此次输入，用于拆分和引用归属线索。工作台在本地核对已登记案件，仅把有唯一且充分依据的条目自动写入。归属不明、模型不可用或输出不可靠时，保留原文，等待用户选案。案内手填和首页自动或手选归档共用 SQLite 日志，保留操作标识，重复执行时复用同一结果。日志独立于待办和 AI 对话，清理失效目录时历史日志仍留在台账。

## 主要文件与接口

| 模块 | 文件与接口 |
| --- | --- |
| 待办 | `workflowService.ts`、`businessControlImport.ts`、`sharedLedger.ts`、`DeadlineEditorModal.tsx` 与 `DeadlinesPanel.tsx`。原待办编辑和删除接口增加业务错误区分，删除响应可返回 `deletedIds`。 |
| OCR | `caseOcrService.ts`、`FolderTree.tsx` 与 `CaseOcrModal.tsx`。`GET /api/cases/:caseId/ocr/status` 要求 `folderRelPath`，`POST /api/cases/:caseId/ocr/run` 要求 `folderRelPath` 和非空 `selectedPaths`，可传 `retryFailed`。 |
| 案件详情 | `App.tsx`、`CaseInfoPanel.tsx`、`caseSummary.ts`。案件资料接口增加 `closedDate`，以 `YYYY-MM-DD` 保存，空字符串用于清除。 |
| 日志 | `caseLogService.ts`、`db.ts`、`skillLoader.ts`、`CaseLogPanel.tsx`、`DailyCaseLog.tsx`。单案日志通过 `GET/POST /api/cases/:caseId/logs`，首页日志通过 `GET/POST /api/case-logs/daily`，手选归属通过 `POST /api/case-logs/daily/assign`。新增 `case_logs`、`daily_case_log_batches` 与 `daily_case_log_items` 三张表。 |
| 隔离验收 | `caseLogService.test.ts`、`caseOcrService.test.ts`、`dailyFlow.test.ts`、`businessControlImport.test.ts`、`workflow.test.ts` 与 `test-v049-workflows.mts`。可用 `WORKBENCH_WEB_DIST` 为隔离服务指定另一套网页构建产物。 |

## 验证与后续

- 全量构建通过，服务端 111 项、Web 7 项测试通过。
- 验收使用合成案件、临时台账、模拟分类模型和模拟 OCR。业务源表、真实待办和案卷原件仅维持用户已有工作流程，未用于写入验收。
- 实际模型的归类质量随用户描述和模型配置变化，误分或遗漏文字时服务转为手选。可继续在独立 skill 改进拆分提示，用合成样例评估。
- 隔离浏览器七项流程通过，含旧版路由 404、待办版本冲突、删除后刷新失败，以及真实后端加载独立 skill 后的多案拆分和待确认项恢复。
- 正式 3090 已切换到同版前后端。切换前已在本机私有目录以 `VACUUM INTO` 备份台账，`PRAGMA quick_check` 通过。切换后健康检查、首页脚本、新增接口和 9223 均通过，登记案件数仍为 944。正式核验使用只读请求。
- 正式服务切换与 Git 发布分别记录。
