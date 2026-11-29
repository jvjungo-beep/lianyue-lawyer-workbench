# v0.30 PDF 右侧预览与 AutoClaw 打开方式对齐

2026-11-29，以 v0.29 为基线。本轮修复未登记 PDF 仍调用系统默认阅读器的问题，并分析 AutoClaw 完整 Word 编辑器的真实实现，统一文件打开方式。

## 改动背景与思路

1. v0.29 只对未登记 Word 做了右侧注册，未登记 PDF 仍走本地默认阅读器。现扩展同一注册链，PDF、图片、TXT／MD／CSV／JSON 均先进入右侧预览。
2. 右侧新增「打开方式」菜单，不再由文件类型或左栏点击行为强制决定外部应用：默认右侧预览；可主动选择默认应用或所在文件夹；Word 还可选择正文编辑。
3. 对 AutoClaw 截图中的应用包进行只读分析，确认完整编辑器是 **ONLYOFFICE Document Server**，并非 `docx-preview` 或自研工具栏。

## AutoClaw 编辑器实现证据

从 `/Applications/AutoClaw.app/Contents/Resources/app.asar` 提取前端与主进程代码后确认：

- `buildOnlyOfficeConfig` 默认文档服务器为 `http://localhost:8080`。
- 配置包含 `documentServerUrl`、`documentUrl`、`callbackUrl`、`key`、`fileType` 和 `mode: "edit"`。
- `documentKey` 由文件绝对路径、文件大小和修改时间计算 SHA-256，确保文档版本身份。
- 另有 `OFFICE_WORKSPACE_ONLYOFFICE_CONFIG` IPC，用于向编辑器提供配置。
- AutoClaw 的 `docx-preview` 与 ONLYOFFICE 编辑器是两套不同组件：前者负责预览，后者负责完整 Word 编辑和保存回调。

当前本机实测：localhost:8080 无 ONLYOFFICE 服务，Docker 未安装，因此本版不宣称已接入同款完整编辑器，也不伪造工具栏。后续部署需先准备 ONLYOFFICE Document Server 与保存回调。

## 修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 左侧文件管理器 | `apps/web/src/components/FolderTree.tsx` | 未登记 PDF、图片和常见文本文件统一先注册到右侧预览 |
| 右侧打开方式 | `apps/web/src/components/PreviewPane.tsx` | 新增预览／编辑 Word／默认应用／所在文件夹菜单 |
| 测试 | `apps/server/src/tests/wordEditorAndExclusion.test.ts` | 新增未登记 PDF 注册、解析、真实物理页与正文验证 |
| 分析工具 | `scripts/inspect_autoclaw_asar.py` | 只读解析 ASAR 文件树并提取前后端实现供核对 |

## 打开方式行为

- `preview`：默认右侧预览，PDF 使用 pdf.js 实际画布渲染。
- `editor`：仅 Word 显示，进入 v0.29 的正文级编辑与备份回写。
- `local`：主动调用系统默认应用（WPS／Word／默认 PDF 阅读器）。
- `folder`：主动在文件夹中定位原件。

左栏不再因为文件是 PDF 就直接调用外部阅读器。

## 验证记录

### 构建与自动化

```bash
pnpm build && pnpm test
```

- 全仓构建通过；只有既有 Vite 包体积提示。
- **63 / 63 测试通过，0 失败**。
- 新增测试验证未登记 PDF 注册成功、`parseStatus=ready`、真实物理页及唯一正文内容。

### 隔离浏览器验收

- 点击未登记 `测试预览.pdf` 后，右侧生成实际 PDF 画布，尺寸为 554×792。
- 「打开方式」菜单存在，默认值为右侧预览。
- 未调用系统默认 PDF 阅读器。
- 未使用真实案卷进行预览或编辑。

## 遗留问题与 ONLYOFFICE 接入建议

1. 完整 Word 编辑器仍需部署 ONLYOFFICE Document Server，当前机器没有可用服务和 Docker。
2. 后续接入时需同时实现：文件 URL、版本化 `documentKey`、编辑器配置、保存回调、权限校验和备份，不能只嵌入一个 iframe。
3. 建议部署后先用合成 DOCX 验证完整打开、编辑、保存和版本回退，再接入真实案卷。
4. 本地 API 鉴权与 CORS 安全专项继续按业主要求暂缓。
