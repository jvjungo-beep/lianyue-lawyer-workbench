# v0.42 Word 快速预览兼容与编辑器体验改造

2026-11-29，以 v0.41 为基线。本轮参考用户提供的 AutoClaw DOCX 预览移植方案，改造右侧 Word 快速预览和轻量编辑器。保留现有 SuperDoc 编辑、备份写回和索引刷新能力，不把编辑器降级为只读。

## 一、方案取舍

移植材料指出 AutoClaw 的优势主要来自 `docx-preview@0.3.7`、ZIP 魔数校验、异常嵌套 run 展平及简洁纸张样式，并非浏览器内 DOCX 写回。项目已有 `docx-preview` 与 SuperDoc 两条路径，因此本轮分别增强：

- **快速预览**：补完整性格式校验、异常嵌套 run 兼容、图片内联、懒加载与页面样式。
- **轻量编辑**：保留 SuperDoc 真实编辑、仿宋、备份、写回与索引更新，优化工具栏、画布、文件名与保存状态。
- 未新增 LibreOffice→PDF 第三条渲染通道，也未改变 `.doc` 老格式现有转换逻辑。

## 二、快速预览改造

新增 `apps/web/src/docxPreview.ts`：

1. `validateDocxPreviewBlob`：检查空文件和 ZIP `PK 03 04` 魔数，半截文件给出明确错误而不是白屏。
2. `normalizeDocxNestedPageBreakRuns`：使用 JSZip 读取 `word/document.xml`，展平非法嵌套 `<w:r>`，保留外层 `w:rPr` 格式；失败时返回原 Blob，不因预处理导致预览失败。
3. 原方案的快速探测无法识别外层带 `w:rPr` 的嵌套 run，本轮改为真实层级探测，避免格式节点导致的漏检。
4. `renderAsync` 使用 `className: 'docx-preview-document'`、真实分页、`useBase64URL: true`。

`PreviewPane.tsx` 改为并行发起文件读取与动态 `import('docx-preview')`，JSZip 仅在需要规范化时动态加载。构建产物出现独立 chunk：

- `docx-preview`：76.40 kB；
- `jszip.min`：97.69 kB；
- 主 `index` chunk 从上一版约 1,117.51 kB 降至 944.65 kB（不同构建内容会影响绝对比较，此处仅记录本次实际产物）。

快速预览样式统一为白底、纸张居中、透明 wrapper、18px 页间距、无厚重阴影。

## 三、轻量编辑器改造

`SuperDocEditor.tsx` 与 `SuperDocEditor.css` 调整：

- 顶栏显示真实文件名和未保存状态，绿色为已同步、 amber 为有修改。
- 保存按钮统一连越红，禁用态使用浅灰，不再使用近黑色块。
- 工具栏采用紧凑 42px 区域与轻量 hover 反馈。
- 浅灰画布、纸张细边、无厚阴影，保留标尺和复杂排版提示。
- `telemetry: { enabled: false }`、仿宋字体映射、导出 DOCX、自动备份、写回和索引刷新全部保持不变。

## 四、依赖与测试入口

- `apps/web` 新增直接依赖 `jszip@^3.10.1`；锁文件实际安装 3.10.2。
- `apps/web` 新增 `tsx` 测试运行器与 `pnpm --filter @litigation/web test`。
- 根 `pnpm test` 现在依次运行服务端与 Web 测试。

新增 `apps/web/src/docxPreview.test.ts` 三项测试：

1. ZIP 魔数、空文件、非 DOCX 与错误分类。
2. 带格式节点的嵌套 run 展平及格式继承。
3. 仅异常文件重写、普通文件零改写、损坏文件失败开放。

## 五、实际验证

### 自动化

```bash
pnpm test && pnpm build && git diff --check
```

- 服务端 **77 / 77** 通过；Web **3 / 3** 通过，合计 **80 项**。
- 全仓构建与差异检查通过，独立 DOCX 渲染 chunk 已确认。

### 真实 DOCX 隔离验收

构造并登记包含以下内容的 DOCX：

- 中文仿宋、加粗标题、两行两列表格；
- 页眉、两个分页、第二页代理意见；
- 外层带 `w:rPr` 的异常嵌套 run。

实际结果：

- 快速预览显示中文、表格、两页、重复页眉与嵌套文本，无白屏或格式报错。
- SuperDoc 工具栏、标尺、纸张与保存状态正常。
- 真实鼠标输入“（已微调）”后，未保存状态出现；点击保存后提示原件备份与索引同步完成。
- 保存后的 `word/document.xml` 含新增文字。
- `.litigation_index/word-backups/` 中实际生成备份 DOCX。
- 切回快速预览后，新增文字立即显示。

本轮未做 P50／P95 首开性能计时，因此不宣称所有文档均达到材料中的“秒开”指标；超大、超复杂 DOCX 的版式与性能边界仍需按真实文件逐案核对。

## 六、兼容边界

- 快速预览仍是只读，修改必须在“轻量 Word 格式微调”中完成。
- `docx-preview` 对特殊艺术字、极复杂嵌套表格和罕见 section 的还原仍可能与 Word/WPS 不同。
- 未为预览调用视觉模型或 OCR，未修改真实案卷做试验；隔离案卷和服务已清理／停止。
- 正式服务已升级，健康检查与本地台账状态正常。
