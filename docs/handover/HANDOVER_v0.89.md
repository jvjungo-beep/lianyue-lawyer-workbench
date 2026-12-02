# v0.89 结案仅写案件 JSON，结案与归档彻底分离

验收日期为 2026-12-02，基线为 v0.88。用户指出：真实归档需要整理 PDF、形成整合材料并提交律所，目前尚未上线；旧按钮“结案并归档”却把案件直接设为 `archived` 并从主界面隐藏，状态语义错误。本轮将动作改为单纯“做结案处理”，结案后仍可通过“结案待归档”筛选找到。

## 一、业务口径与实现原则

1. **结案不等于归档**：新动作只产生 `pending_archive`，不再产生 `archived`。
2. **只写文件夹 JSON**：结案仅更新 `01_基础信息与代理手续/case_profile.json` 的 `workStatus`、人工状态标记和更新时间；不写 SQLite、不改 `_案件摘要.md`、不刷新台账。
3. **不做归档动作**：不整理、合并、移动或重命名 PDF，不生成归档材料，不提交律所，不伪造归档回执。
4. **结案后仍可办理**：案件会从当前“在办”筛选结果移出，但仍可从“结案待归档”进入详情，刷新后保持。
5. **归档尚未上线**：新的人工 `archived` 写入被拒绝，单案下拉不再提供“已归档”。共享枚举暂时保留，供旧数据兼容和未来真实归档使用。

## 二、关键根因与修复

此前 `case_profile.json` 只有写入，没有生产读取；列表与详情实际只读 SQLite。若只改写文件而不补读取，刷新后仍会显示旧状态，后续资料保存还可能把旧状态写回文件。

本版新增统一的状态读取合并：

```text
SQLite profile
  → 叠加文件夹 case_profile.json 的合法 workStatus / workStatusManuallySet
  → 套用目录默认规则
  → 旧 archived 误标只读恢复为 pending_archive
```

- 文件状态优先于 SQLite 镜像，文件缺失、不可读或 JSON 损坏时回退 SQLite。
- `listCases()` 和 `getCaseRow()` 都走同一逻辑，因此列表刷新、单案详情和后续资料保存一致。
- 真实归档从未上线，现存 `archived` 只能来自旧按钮误标；本版读取时按“结案待归档”恢复显示，**不批量迁移数据库或改写案卷文件**。
- 前端仍保留对未来真实 `archived` 记录的防御性排除；待归档功能上线时应以真实归档凭据和独立流程重新启用。

## 三、修改文件

| 模块 | 文件 | 内容 |
| --- | --- | --- |
| 结案写入 | `apps/server/src/caseStatus.ts` | `pending_archive` 只调用 `writeCaseProfileFile`；批量结果改待归档；移除批量台账同步；拒绝新归档写入 |
| 状态读取 | `apps/server/src/caseSummary.ts`、`apps/server/src/db.ts` | 文件状态优先、SQLite 回退、旧误标只读恢复；摘要“是否结案”语义修正 |
| API | `apps/server/src/index.ts` | 批量默认/请求状态改 `pending_archive`；单案结案不触发台账同步 |
| 批量界面 | `CaseCardGrid.tsx`、`BulkCaseActionModal.tsx` | “做结案处理／确认结案处理”；说明只写 JSON、不处理 PDF、不提交律所；结果提示待另行归档 |
| 前端接线 | `App.tsx`、`TodayDashboard.tsx`、`api.ts`、`bulkCaseActions.ts` | 回调和 API 改为结案语义，请求状态改待归档 |
| 单案状态 | `CaseInfoPanel.tsx` | 移除未上线的“已归档”选项；结案提示不再声称摘要与索引已同步 |
| 服务端测试 | `caseFilesAndStatus.test.ts`、`bulkCaseStatus.test.ts` | JSON-only、SQLite/摘要/台账不变、后续保存不覆盖、旧误标恢复、坏文件回退、归档拒绝 |
| 隔离 E2E | `apps/server/scripts/test-v086-case-list.mts` | 实际点击结案按钮，验证请求、文件写入、筛选、打开及刷新保持 |

## 四、接口与数据结构

- 无新增数据库列、无数据库迁移、无环境变量变化。
- `POST /api/cases/bulk-status` 路径保留，但请求和响应的 `workStatus` 均为 `pending_archive`；旧 `archived` 批量请求会被拒绝。
- `PATCH /api/cases/:caseId/status` 的结案分支只写案件 JSON；归档分支返回“归档功能尚未上线”。
- `CaseProfile.workStatusManuallySet` 沿用 v0.86 的可选字段，无新增共享类型。

## 五、已实测项

- 定向服务端与 Web 回归通过；测试案名使用中性名称，避免“结案”目录默认规则提前干扰动作验证。
- `npx pnpm test:all`：**575 项通过、0 失败**（服务端 386、Web 77、法律 MCP 3、Python 108、执行金额计算表 1）。
- `npx pnpm build` 四包构建通过；仅有既有大 chunk 提示。
- 隔离真实后端＋构建前端＋Chrome 验收通过：
  - 页面存在“做结案处理”，不存在“结案并归档”；
  - 确认框明确只写 `case_profile.json`，不处理 PDF、不提交律所；
  - 实际请求体和响应均为 `pending_archive`；
  - 结案前后 `_案件摘要.md` 与 `deadlines.json` 字节不变，JSON 状态正确；
  - 当前在办清单从 3 减为 2，切到“结案待归档”后目标案件与旧误标案件均可见；
  - 刷新后仍能筛选并打开目标案件，控制台零错误；四张截图已目验。

## 六、未测项与下一步

- 验收阶段未访问真实案卷或正式数据库，未调用真实模型/微信/外部服务。上线后的正式接口仅做只读健康与状态汇总核对。
- 真正归档功能仍是独立后续工作：PDF 整理与整合、归档案卷生成、律师核对、律所提交及回执登记完成后，才可产生真实 `archived`。
- 并行会话的 v0.88 微信修复已先行提交；本轮功能提交仅包含结案相关文件，没有混入并行界面改动。

## 七、上线记录（2026-12-02）

- 从标签 `v0.89` 创建独立干净工作树 `/Users/jujun/Projects/harness-release-v0.89`，离线复用 pnpm store 安装依赖并完成四包构建；主工作区的并行未提交改动未进入发布构建。
- 远端 `main` 与 annotated tag `v0.89` 已推送，发布提交为 `bc8ebd6`。
- 正式 3090 已优雅停止旧 v0.88 进程并切换至新发布目录；新服务 PID 86056，工作目录与发布目录一致。
- `GET /api/health` 正常，存储位置和引擎保持原配置；线上首页 JS 与发布构建 `index-CxZbWgkY.js` 完全一致。
- 正式案件接口只读汇总正常：总计 609，在办 584、准备立案 3、结案待归档 22；未执行任何真实案件结案或归档写操作。
- 主工作区其他并行会话的未提交界面改动及测试脚本仍未纳入本版。
