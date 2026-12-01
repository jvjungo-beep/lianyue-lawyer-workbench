# v0.60 交接文档：单案「这不是案件」移出平台（只删登记、物理文件夹零改动、扫描不再收回）

> **基准版本**：`v0.59`（`07f1fa0`）
> **完成时间**：2026-12-01

---

## 一、背景与设计决策

**问题**：AI 扫描把「案件里的参考文件夹」也登记成了案件，平台 945 件而真实在办不超过 300 件；用户需要逐案人工纠错。既有「并非案件项目」机制不满足需求：它只打标记、案件仍留在平台，且会往用户文件夹写入 `_并非案件项目.md`。

**用户拍板的三项决策**：
1. **只记排除清单，不碰文件夹**——移出时在平台数据库记排除记录，物理目录零改动；
2. **本轮只做单案手动纠错**（批量治理后续再做）；
3. **替换旧机制**——状态下拉中的「并非案件项目」改为新的「移出平台」动作。

**关键事实（实施前只读核查）**：945 件登记中，329 件嵌套在另一已登记案件目录内；126 件路径含「不纳入看板」；0 件曾使用旧「并非案件项目」；所有 case 关联表（documents/document_pages/deadlines/task_runs/chat_messages/archive_history/ledger_bindings/deadline_local_overrides）均为 `ON DELETE CASCADE`，删 cases 行即可清干净平台数据，物理文件不受影响。

## 二、修改/新增文件清单

| 模块 | 文件 | 说明 |
| :--- | :--- | :--- |
| 共享类型 | `packages/shared/src/types.ts` | 新增 `CaseDismissal`（路径、名称、资料快照、材料数、时间、来源） |
| 数据库 | `apps/server/src/db.ts` | 新增 `case_dismissals` 表（root_path 唯一）+ `listCaseDismissals/getCaseDismissalPaths/upsertCaseDismissal/deleteCaseDismissal` |
| 排除服务 | `apps/server/src/caseDismissalService.ts` *(新增)* | `dismissCase`（事务：写排除清单→删 cases 行→关监听→同步台账）、`restoreDismissal`（按快照无侵入重登记）、`removeDismissal`（仅解除排除） |
| 服务端路由 | `apps/server/src/index.ts` | `POST /api/cases/:caseId/dismiss`、`GET /api/case-dismissals`、`POST /api/case-dismissals/restore|remove` |
| 扫描器 | `apps/server/src/localCaseScanner.ts` | 载入排除清单（含 realpath 形式，兼容 macOS `/var`↔`/private/var`），所有子目录收集、seedPaths、全盘复判统一过滤；直接选中已排除目录时不识别并提示原因 |
| 前端调用 | `apps/web/src/api.ts` | 新增 dismiss/list/restore/remove 方法 |
| 单案页面 | `apps/web/src/components/CaseInfoPanel.tsx` | 移除「并非案件项目」下拉项；新增「这不是案件？」区块 + 二次确认弹窗（明示将删除的平台数据与「完全不动」的物理文件） |
| 页面接线 | `apps/web/src/App.tsx` | `onDismissCase`：调用接口→清空当前案件→刷新列表→提示「文件夹与文件未做任何改动」 |
| 案件卡片 | `apps/web/src/components/CaseCardGrid.tsx` | 移除旧的「并非案件项目」筛选与徽标分支 |
| 设置页 | `apps/web/src/components/SettingsModal.tsx` + `CaseDismissalPanel.tsx` *(新增)* | 新增「已排除目录」Tab：列表、恢复登记、解除排除（不登记） |
| 测试 | `apps/server/src/tests/caseDismissal.test.ts` *(新增 6 项)* | 见下 |

## 三、行为说明

- **移出平台**：删除平台登记（案件行），材料索引、待办/开庭节点、日志、办案会话、台账索引条目随外键级联清理；**不删除、不移动、不写入**物理文件夹中任何内容（无任何标记文件）。
- **排除清单**：以规范化绝对路径记录；扫描时既不送 AI、也不出现在结果；仅跳过该目录本身，不连带跳过其子目录；直接选中被排除目录时提示「已在排除清单中」并返回空结果。
- **恢复登记**：按移出前的案件资料快照（名称/类别/案号/法院/阶段/备注）无侵入重新登记；若目录已不存在则明确报错。
- **解除排除**：只删排除记录、不登记，下次扫描可重新发现该目录。
- 恢复/解除均不触碰物理文件。

## 四、验证记录

1. **自动化测试 146 / 146 通过**（新增 6 项）：
   - 移出后平台登记消失、材料索引清空，**物理目录条目与文件内容逐字节不变**，且未生成 `_并非案件项目.md`；
   - 同一路径重复移出只保留一条排除记录；
   - 扫描跳过排除目录（不送 AI、不出结果），其他目录照常识别，且不连带跳过其子目录；
   - 直接选中已排除目录时结果为 0 并提示原因；
   - 恢复登记按快照回填且移除排除记录；解除排除不登记案件。
2. **真实 3090 线上冒烟**（合成测试案，不涉及真实案件）：建案→移出→接口返回 `physicalFilesUntouched:true`、案件 404、物理文件仍在；排除清单出现记录→恢复登记成功→清理全部冒烟产物（案件数回到 945、排除清单为空、测试文件夹已删除）。
3. 服务端 `tsc` 与前端 `tsc -b`、`vite build` 全部通过；3090 已用新构建重启。

## 五、新发现的坑与约束

1. **路径软链**：macOS 上 `/var` 与 `/private/var` 是不同字符串，排除清单比对必须同时登记 realpath，否则临时目录/软链路径会漏判（生产 `/Users` 路径不受影响，但测试与本机 tmp 会命中）。
2. **不要连带排除子树**：只跳过被排除目录本身；若连带跳过子目录，会误伤"参考资料文件夹里另有一个真实案件"的情况。
3. **旧接口保留**：`POST /api/cases/:caseId/exclude`（写 `_并非案件项目.md`）后端仍在、暂无 UI 入口，仅作数据兼容；新流程完全不写文件。
4. **恢复不还原待办/日志**：快照只保存案件资料；被级联清理的待办、日志、会话不会随恢复回来（确认弹窗已明示）。

## 六、遗留待办与下一步建议

1. **批量治理（下一轮，用户已确认后续再做）**：提供「疑似误扫」视图（嵌套在别的案件内 329 件／路径含「不纳入看板」126 件／路径含「已结案」258 件），多选批量移出（同一套 dismiss 逻辑 + 预览确认）。
2. 可选：案件卡片 hover 快捷「移出平台」，减少进入单案页的操作成本。
3. 本轮为线下本地提交，按约定**未 push**；线上发布待用户指令。
