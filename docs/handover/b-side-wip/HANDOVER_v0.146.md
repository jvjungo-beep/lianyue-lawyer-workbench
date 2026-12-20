# HANDOVER v0.146（2026-12-19）— 模块 6 引用角标接入原件右侧预览跳转

> **性质**：沿用既有 `handleJumpCitation(docId,page)`（原用于全案问答/庭前角标）的小步 UI 接线；模块 6 复用仓内 `case-qa`/`hearing-preparation` 的可点击溯源真正可用。无数据库/协议变更；真实文档/WPS/案卷验收未执行。
> **基线**：`main @ 55fdad9`（v0.145）。

## 一、实现

- `apps/web/src/components/FactChronologyPanel.tsx`
  - Props 新增可选 `onJumpCitation(docId,pageNumber)`。
  - 每个 excerpt 的来源定位区：在统一 `[[ref:...]]` 角标下，当 `source_citation.document_id` 与 `page` 存在且由上层提供跳转回调时显示「打开原件核对 · Pn」按钮。
  - 回调参数只取服务端派生 citation 的已登记文档 ID 与物理页；不拼文件路径、不创建新的网络/OCR/视觉调用。
- `apps/web/src/App.tsx`
  - 挂载 `FactChronologyPanel` 时传入既有 `handleJumpCitation`。
  - 跳转沿用其保护：若有未保存预览编辑先 `confirmLeaveDirtyPreview()`；成功时设置 `selectedDocId`、`previewPage=page||1`、`showPreview=true` 并递增 `highlightToken`，由现有右侧 PDF 预览定位与高亮。
  - 未改全局聊天、预览、OCR/登记策略；`source_citation.ref=null` 时无跳转按钮。
- 对旧批次 `source_citation.document_id` 仍来自 v0.144 的唯一 SHA 回退，无唯一命中则只显示普通来源信息，不给跳转按钮。

## 二、修改文件

- `apps/web/src/components/FactChronologyPanel.tsx`
- `apps/web/src/App.tsx`
- `docs/architecture/SKILL_MECHANISM_REUSE_v0.145.md`（更新状态）
- README/CHANGELOG/AGENTS/交接索引、本交接

## 三、验证

- 四包 `pnpm build`：见本轮实际执行结果（exit 0）；全量 `pnpm test:all`：服务端 **611/611**、Web **117/117**、MCP **4/4**、委托器 Python **140/140**+Node **1/1**、模块 7 **PASS**。
- 现有 Web 单测不含 FactChronologyPanel 的 DOM 点击测试；本轮未执行真实浏览器走查（按用户要求真实验收留待补），跳转路径为类型检查+既有 `handleJumpCitation` 契约复用，不能把自动测试等同于真实 PDF 预览目视验收。

## 四、仍待

- `retainer-offline` 原始 ZIP 实体路径仍缺，本轮再次检查常见位置仍未找到。
- 模块 7 真实三源、许可与业务接入仍待，真实合同/WPS/37 页验收继续登记不执行。
- 模块 6 `doc-deep-read` 扩展结构化字段、proof-target 适配与断点续跑仍待。

## 五、提交

- 本地代码提交与 annotated tag `v0.146` 由本轮后续 Git 操作记录；推送仍待凭据。
