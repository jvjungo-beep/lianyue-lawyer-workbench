# v0.29 Word 右侧预览编辑与误收录软排除

2026-11-29，以 v0.28 为基线。本轮修复左栏 Word 默认跳 WPS、右侧缺少原件编辑的问题，并新增误收录项目的一键排除与恢复。

## 改动背景与思路

1. v0.28 的真实文件管理器让未登记 Word 直接调用本机默认应用，未进入右侧 `docx-preview`。同时既有 OCR 校对只改索引，不能回写 Word 原件。
2. 新增未登记文件索引注册：左栏 Word 优先解析并进入右侧预览，不再默认跳 WPS；右侧新增「编辑 Word」页签，读取 DOCX 正文、编辑后回写并自动备份。
3. 误收录的资料目录、模板目录或重复父目录采用软排除：从在办、分类、材料与待复核统计中隐藏，但不删除或移动原文件，也不删除索引，可从「已排除」恢复。

## 修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| Word 服务 | `apps/server/src/wordEditor.ts` | 新增真实文件注册、DOCX 正文读取、备份、回写、重新解析与索引更新 |
| 接口 | `apps/server/src/index.ts` | 新增 `register-file`、`GET/PUT word-content`、`exclude` |
| 右侧预览 | `apps/web/src/components/PreviewPane.tsx` | 新增「编辑 Word」页签、正文加载、保存、备份和预览刷新 |
| 左栏 | `FolderTree.tsx`、`App.tsx`、`api.ts` | 未登记 Word 先注册并选择到右侧，不再默认本地打开 |
| 软排除 | `CasesOverview.tsx`、`caseSummary.ts`、`db.ts`、`types.ts` | `excluded` 字段、已排除筛选、统计隐藏、恢复按钮及摘要 `是否排除` |
| 测试 | `wordEditorAndExclusion.test.ts` | 未登记 DOCX 注册、正文编辑备份、索引回写、排除恢复与目录保留 |

## 新增接口

- `POST /api/cases/:caseId/register-file`
- `GET /api/documents/:docId/word-content`
- `PUT /api/documents/:docId/word-content`
- `POST /api/cases/:caseId/exclude`

## Word 编辑边界

- 保存前将当前 DOCX 复制到 `.litigation_index/word-backups/`，再原子替换编辑后的 DOCX。
- 正文级编辑保留文字和基本段落；复杂表格、文本框、批注及特殊排版可能简化，不冒充完整 WPS 排版编辑。
- 旧版 `.doc/.wps/.rtf` 只编辑转换后的 DOCX，不改旧版原件。
- 保存后的索引直接使用 DOCX 真实正文，引用标为文档结构位置，避免 LibreOffice PDF 字体提取错误污染中文正文；右侧仍由 `docx-preview` 显示。
- WPS/Word 本地打开保留为辅助入口，不再作为左栏默认动作。

## 软排除边界

- `excluded` 独立于在办／结案待归档／已归档三态，不触发目录移动。
- 被排除案件从默认列表、在办数量、分类卡片、材料与待复核统计中隐藏。
- 摘要写入 `是否排除: true/false`，保留原目录、案件 ID、SQLite 索引和全部原件。
- 「已排除」卡片可查看并恢复，不另设永久删除动作。

## 验证记录

### 构建与自动化

```bash
pnpm build && pnpm test
```

- 全仓构建通过；只有既有 Vite 包体积提示。
- **62 / 62 测试通过，0 失败**。
- 端到端测试验证：未登记 DOCX 注册成功、原文读取、编辑后新增条款、备份存在、索引更新、排除与恢复、摘要和原目录保留。

### 隔离浏览器验收

- 点击左栏未登记 `测试合同.docx` 后，右侧直接出现 Word 预览及「编辑 Word」，未调用 WPS。
- 正文修改为两个新条款并保存，随后切回原件预览，可看到新增条款。
- 点击误收录目录的一键排除，在办案件数由 2 降为 1，排除数为 1，原目录未删除。
- 进入「已排除」点击恢复，在办数量恢复为 2，排除数恢复为 0。
- 未对真实案卷执行排除、编辑或归档操作。

## 遗留问题与边界

1. 当前是正文级 DOCX 编辑，不支持完整 Word 排版、表格结构、批注或修订模式；复杂排版请使用保留的 WPS 辅助入口。
2. 软排除只影响当前工作台展示与统计，不会阻止后续一键扫描再次发现同一目录；后续可增加扫描路径级排除名单。
3. 本地 API 鉴权与 CORS 安全专项继续按业主要求暂缓。
