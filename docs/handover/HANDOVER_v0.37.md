# v0.37 右栏收敛为纯预览与轻量编辑

2026-11-29，以 v0.36 为基线。本轮按“右边窗口只需要预览＋轻量化编辑”的定位做减法：预览不再调用视觉模型，移除 OCR／索引文本和 MinerU 入口，同时支持 DOCX／DOC／MD／TXT 编辑。

## 一、改动背景与取舍

1. 扫描 PDF 首次预览此前会识读前两页，既增加十几秒等待，也超出“只是预览”的明确需求。
2. 右栏不再承担 OCR、索引文本校对或视觉识别任务；这些能力保留在收件和其他办案流程，不在本轮删除。
3. DOCX 继续使用 SuperDoc 轻量编辑；`.doc` 通过本地 LibreOffice 转换副本编辑；MD／TXT 使用纯文本编辑器。
4. 所有编辑仍先备份再回写，并刷新对应索引。

## 二、修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 本地预览 | `apps/server/src/docParser.ts` | 新增 `skipVision`，PDF／图片只建立本地预览索引，不调用视觉模型或 OCR |
| 首次登记 | `apps/server/src/wordEditor.ts` | `registerCaseFile` 增加 `previewOnly` 选项并透传 |
| 文本编辑 | `apps/server/src/textEditor.ts` | MD／TXT 读取、500k 字符限制、备份、UTF-8 原子回写和真实行号索引 |
| 服务端接口 | `apps/server/src/index.ts` | 登记接收 `previewOnly`；新增 `GET／PUT /api/documents/:docId/text-content` |
| 右栏 | `apps/web/src/components/PreviewPane.tsx` | 删除 OCR／索引文本、MinerU 和模型备注；保留预览、Word／文本编辑、默认应用和文件夹入口 |
| 前端接口 | `apps/web/src/api.ts` | 登记固定 `previewOnly: true`；新增文本读取与保存；移除右栏 OCR 校对请求 |
| 测试 | `apps/server/src/tests/previewAndTextEditor.test.ts` | 验证扫描 PDF 零模型请求、MD／TXT 备份与真实行号 |

## 三、接口与行为变化

- `POST /api/cases/:caseId/register-file` 接收 `{ relPath, previewOnly: true }`，仅用于右栏预览登记。
- PDF 无文字层时也直接按真实页数预览，索引文本为空不代表已经完成 OCR 或内容理解。
- `GET /api/documents/:docId/text-content` 仅允许 `.md`／`.txt`。
- `PUT /api/documents/:docId/text-content` 先备份到 `.litigation_index/text-backups/`，再原子写回并更新 SHA-256、大小和行号。
- `.doc` 的 SuperDoc 文件接口继续提供转换后的有效 DOCX，不静默覆盖旧 `.doc` 原件。

## 四、验证记录

### 自动化与构建

```bash
pnpm test && pnpm build
```

- **68 / 68 测试通过，0 失败**，全仓构建通过。
- 扫描 PDF 测试中注入禁止模型请求的 fetch，实际调用次数为 0，仍建立 2 页预览索引。
- MD 测试验证原文读取、修改、备份、UTF-8 回写、SHA-256 更新与真实行号。

### 隔离界面验收

1. 无文字层双页 PDF 首次预览约 **710 ms**，生成 554×792 真实画布；没有 OCR／MinerU 入口。
2. 右栏只显示原件预览、打开方式、默认应用和文件夹入口，不再显示 OCR／索引文本及模型备注。
3. MD 从“原始内容”改为“已修改”，保存后磁盘原文和换行正确，生成 `text-backups/doc_7bcccc4c-1795925642943.txt`。
4. `.doc` 经 LibreOffice 生成后，`GET /api/documents/doc_a30934c2/superdoc-file` 返回 HTTP 200 和有效 PK 开头的 DOCX，证明旧格式可进入轻量编辑。
5. 全部使用 `.e2e-runtime` 隔离材料，没有修改真实案卷。

## 五、边界与后续

1. 本轮只取消右栏预览时的视觉识读，不改变收件归档或其他办案功能的模型配置。
2. 空白扫描 PDF 的索引为空是“仅预览”，不是识别失败，也不能据此声称已读懂文档。
3. MD／TXT 编辑保留原始字符和换行，不提供富文本排版；复杂 Word 排版仍交给 WPS／Word。
