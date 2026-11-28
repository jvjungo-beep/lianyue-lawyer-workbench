# 项目交接文档 — HANDOVER v0.15（设置 Key 置顶与 OCR 自动沿用、总览大拖入区及扫描 PDF 视觉前两页归档）

- **版本**：`v0.15`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.14.md`
- **本轮范围**：围绕首次上手体验与收件速度完成四项改造——设置页 API Key 醒目置顶、大模型 Key 自动沿用于视觉与 OCR、案件总览页放大拖入材料区、扫描版 PDF 默认用视觉模型识读前两页给出归档建议（不强制整份 OCR）。

## 一、改动内容与文件清单

### 1. 大模型 Key 自动沿用至视觉与扫描件 OCR
- [packages/shared/src/types.ts](../../packages/shared/src/types.ts)：`RuntimeSettingsPublic` 新增 `hasSeparateMineruKey` 字段，便于界面准确区分“自动沿用大模型 Key”与“已单独配置 OCR Key”。
- [apps/server/src/config.ts](../../apps/server/src/config.ts)：
  - 新增 `getEffectiveChatApiKey()`，并将 `getEffectiveMineruApiKey()` 升级为 `mineruApiKey || getEffectiveChatApiKey()`，使 DeepSeek、OpenAI 兼容及律所 Qwen 等任意大模型 Key 均可在未单独填写 OCR Key 时自动沿用到 MinerU OCR；
  - `updateRuntimeSettings()` 支持传入空字符串 `mineruApiKey: ''` 清除独立 OCR 覆盖并恢复自动沿用，且更新大模型 Key 时同步沿用而不固化旧值。
- [apps/server/src/modelProvider.ts](../../apps/server/src/modelProvider.ts)：`resolveVisionModel()` 在非律所预设下同步支持沿用 `chatApiKey`。

### 2. 扫描 PDF 默认用视觉模型识读前两页给出归档建议（不强制 OCR）
- [apps/server/src/docParser.ts](../../apps/server/src/docParser.ts)：
  - 新增 `renderPdfFirstPagesToPngs()`，优先通过 `pdftoppm`（兼容 PyMuPDF `fitz` 与 macOS `sips` 兜底）将扫描 PDF 前 2 页渲染为 PNG；
  - 调整 `parseDocumentFile()` 对扫描 PDF 的默认策略：当 `forceMineru` 未强制开启且视觉模型可用时，默认仅用视觉模型识读前 2 页以提取案号、当事人与目录归档建议（第 3 页起保留真实物理页占位提示，如需全文 OCR 可在预览区点击「MinerU OCR」按需触发）；视觉不可用或失败时再按需回退到 MinerU。

### 3. 设置界面置顶 Key 框与案件总览大号拖入窗口
- [apps/web/src/components/SettingsModal.tsx](../../apps/web/src/components/SettingsModal.tsx)：
  - 在「模型与隐私」最顶部置顶醒目的 **“第一步：填写 API Key”** 卡片（带状态标签与即时提示），无需向下滚动即可配置；
  - 在「扫描件 OCR」页签明确展示“当前自动沿用大模型 Key / 使用独立 OCR Key”，支持一键“恢复沿用大模型 Key”。
- [apps/web/src/components/CasesOverview.tsx](../../apps/web/src/components/CasesOverview.tsx)：将单行细条拖入区放大为 `min-h-[156px]` 大号虚线拖放卡片，支持拖拽与点击直接选文件识别，并明确告知默认视觉识读前 2 页、无需强制整份 OCR。
- [apps/web/src/components/GlobalIntakeModal.tsx](../../apps/web/src/components/GlobalIntakeModal.tsx)、[apps/web/src/components/ChatWorkspace.tsx](../../apps/web/src/components/ChatWorkspace.tsx)：同步更新扫描件前 2 页视觉提示文案，并在收件确认清单中展示识读说明。

## 二、验证记录

* `packages/shared`、`packages/legal-mcp`、`apps/server` `tsc` 编译全通过。
* `apps/web` `tsc -b && vite build`（`1657 modules transformed`）全通过。
* `apps/server` 单元测试 **39 / 39 全部通过**（含新增 4 项：大模型 Key 自动沿用至 OCR 与覆盖/恢复、`renderPdfFirstPagesToPngs` 仅渲染前 2 页、3 页扫描 PDF 默认 2 页视觉识读不触发强制 OCR）。

## 三、未覆盖项与后续建议

* 本次新增的前端视觉卡片与大号拖入区已通过 TS/Vite 编译与代码核查，建议在浏览器界面中实际拖入多页扫描 PDF 与点击设置弹窗做一次交互复核。
