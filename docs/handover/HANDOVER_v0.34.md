# v0.34 轻量 SuperDoc 替换完整 Office 引擎

2026-11-29，以 v0.33 为基线。本轮根据“主要用于格式微调，复杂排版转到外部软件”的实际需求，以轻量 SuperDoc 替换 ONLYOFFICE Document Server，并完成真实 DOCX 编辑、备份、回写、外部读取和空间清理。

## 一、改动背景与思路

1. ONLYOFFICE 能提供完整 Office 工具栏，但稳定版镜像约 4.86 GB，与律师只需要字体、字号、加粗、对齐、行距和简单表格微调的需求不匹配。
2. 改用浏览器内运行的 SuperDoc 2.36.0：不启动文档服务器，直接读取 DOCX、导出 Blob，由工作台后端完成保存。
3. 复杂样式重做仍明确引导到 WPS／Word，不把轻量编辑器包装成完整 Office。
4. 保留默认收起右侧、按需预览、正文级后备编辑、原件备份和索引更新，不增加新的案件概念或操作层级。

## 二、修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 轻量编辑器 | `apps/web/src/components/SuperDocEditor.tsx` | 浏览器加载 DOCX、精简格式工具栏、固定 70% 缩放、未保存状态、导出并上传；遥测明确关闭 |
| 布局修复 | `apps/web/src/components/SuperDocEditor.css` | 允许 flex 层收缩，修复页面宽度持续增大 |
| 右侧接入 | `apps/web/src/components/PreviewPane.tsx` | 按需加载轻量编辑器，打开方式更名为“轻量 Word 格式微调” |
| 共用保存 | `apps/server/src/docxEdit.ts` | DOCX 来源解析、ZIP 校验、80 MiB 上限、自动备份、原子回写、索引刷新 |
| 轻量保存入口 | `apps/server/src/superdocEditor.ts` | 共用读取与保存函数 |
| 服务端路由 | `apps/server/src/index.ts` | 删除 ONLYOFFICE 四组接口；新增 SuperDoc GET／PUT 文件接口及 DOCX Buffer 解析 |
| 前端接口 | `apps/web/src/api.ts` | 新增 SuperDoc 文件 URL 和保存请求，删除旧编辑器 URL |
| 自动化测试 | `apps/server/src/tests/superdocEditor.test.ts` | 验证备份回写、表格正文索引及非 DOCX 防覆盖 |
| 依赖与启动 | `apps/web/package.json`、`pnpm-lock.yaml`、`package.json`、`.env.example` | 引入 SuperDoc，删除旧容器启动脚本和环境变量示例 |
| 删除 | `apps/server/src/onlyofficeEditor.ts`、`apps/server/src/tests/onlyofficeEditor.test.ts`、`scripts/start_onlyoffice.sh` | 旧引擎代码、测试和启动脚本全部移除 |

## 三、接口与关键约束

- `GET /api/documents/:docId/superdoc-file`：读取可编辑 DOCX，禁止缓存。
- `PUT /api/documents/:docId/superdoc-file`：接收 DOCX Buffer，先备份再回写并返回最新文档、正文页和备份路径。
- 旧 `/onlyoffice/editor`、`onlyoffice-config`、`onlyoffice-file`、`onlyoffice-callback` 均已删除。
- SuperDoc 配置固定 `telemetry: { enabled: false }`，不得恢复默认遥测。
- 固定 70% 缩放，并局部约束 `.superdoc__layers`／`.superdoc__document`／`.superdoc__sub-document`，避免 flex 固有宽度反馈放大。
- 旧 `.doc`／`.wps`／`.rtf` 仍走转换副本，不静默覆盖旧格式原件。
- SuperDoc 为 **AGPL-3.0／商业许可双轨**；后续闭源或商业分发前必须单独确认许可策略，不能把“本地运行”当作免除许可义务。

## 四、真实验收记录

### 自动化与构建

```bash
pnpm test && pnpm build
```

- **65 / 65 测试通过，0 失败**。
- shared、legal-mcp、server、web 全仓构建通过；只有包体积提示。
- 主工作台 chunk 没有并入 SuperDoc；编辑器按需加载。

### 中文格式微调与保存

隔离案卷使用 `.e2e-runtime/onlyoffice-ui`，没有修改真实案卷。

1. 生成带中文字体、居中标题、加粗、表格、图片、页眉页脚和显式分页的合成 DOCX。
2. 在真实浏览器中新增「轻量格式微调新增条款。」并保存；正文索引立即出现新增条款，生成第一份备份。
3. 选中「原告：甲公司　被告：乙公司」执行加粗，再次保存；DOCX 对应段落存在加粗属性，生成第二份备份。
4. 直接检查 DOCX OOXML：表格 1 个、图片 1 个、显式分页 1 个、页眉页脚存在，加粗、居中和 `PingFang SC` 字体设置均保留。
5. 使用有效 40×40 PNG 再次编辑保存，ZIP `testzip` 无错误，PIL 可验证图片格式与尺寸，正文新增「有效图片与格式复核。」。
6. LibreOffice 能打开编辑后的 DOCX 并转换为 **2 页 PDF**；有效图片版不再出现图片损坏警告。
7. 修复后连续编辑和保存时，`.v2-super-editor__stage` 稳定为约 690 px，不再持续放大。

### 体积与清理

- `superdoc` 包及 `@superdoc/docx-engine` 目录实测约 **137 MB**（18 MB + 119 MB），并非仅引用核心包的 14.5 MB 元数据。
- 前端 DOCX 引擎按需 chunk 约 18.88 MB，gzip 约 8.42 MB；日常不打开编辑器时不下载。
- 已删除 ONLYOFFICE 容器、关联卷、8.0.1 稳定版镜像和未使用 latest 测试镜像。两个镜像合计约 **8.03 GB**。
- 清理后 `docker system df`：Images **0B**、Containers **0B**；本机剩余 12 个无关联卷合计 27.18 kB，未做全局卷清理。
- 本地 `.env` 中旧 `ONLYOFFICE_*` 配置也已移除，未打印或提交任何密钥。

## 五、踩坑与未覆盖范围

1. 初测自动 `fit-width` 后页面持续放大；仅靠固定缩放不足够，必须同时修复 SuperDoc flex 层收缩，已做持久 CSS 和浏览器复核。
2. 测试初版 PNG 自身损坏，LibreOffice 报 `libpng error`；改用有效 PNG 后通过，未将素材问题误判为编辑器故障。
3. 合成 DOCX 经 LibreOffice 固定版式转换后，pdf.js 提取中文 ToUnicode 曾出现重复字；SuperDoc 保存后的正文索引使用 raw text 内容正常。该既有固定版式文字提取问题不属于本版已解决范围。
4. 未对全部真实案卷逐份做格式回归；复杂文本框、特殊域、嵌套表格、修订历史和特殊字体仍应先在非关键文书上试用。
5. 本轮没有实现多人协作、复杂排版重做或完整 Office 功能，这些明确交给外部 WPS／Word。

## 六、遗留建议

1. 后续优先用少量非关键真实文书检查中文字体替换、复杂表格和页眉页脚，再扩大使用范围。
2. 闭源或商业分发前确认 AGPL 合规或购买商业许可，并保留第三方许可文本。
3. 可补充离开编辑页时的未保存确认；当前编辑器显示未保存状态，保存前自动备份，但不应把状态提示当作强制拦截。
