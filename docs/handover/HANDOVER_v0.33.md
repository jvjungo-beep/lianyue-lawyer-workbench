# v0.33 工作台浅色视觉统一与黑色色块清理

2026-11-29，以 v0.32 为基线。本轮针对“黑色背景色块与整体 UI 风格冲突”的反馈，统一工作台的颜色、按钮、选中态、消息与弹窗样式，不改动业务流程和数据结构。

## 一、改动背景与思路

1. 原界面同时存在深 navy 聊天气泡、近黑按钮、黑色设置选中项和深色预览页签，与白灰底、连越红的轻量风格割裂。
2. 保留连越红作为唯一主强调色：主操作使用品牌红，选中态使用浅红底与红色文字，普通操作使用白底灰边。
3. 不通过全局强行覆盖所有 Tailwind 深色类来“遮丑”，而是逐个组件调整；仅对嵌入式编辑器的保存按钮保留局部主题覆盖。
4. 同步优化顶栏不换行、页签不换行、禁用按钮可读性、弹窗遮罩、表单焦点及 Markdown 内容样式。

## 二、修改文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/web/src/styles.css` | 建立浅色 surface、品牌红与浅红选中态变量；移除 `brand-surface` 和 `btn-navy`；统一主／次按钮、弹窗、滚动与 Markdown 样式；改善禁用态和顶栏换行 |
| `apps/web/src/App.tsx` | 单案页签禁止换行；Toast 改为浅红白底提示，不再使用深色块 |
| `apps/web/src/components/ChatWorkspace.tsx` | 用户消息、空状态图标改为浅色；常用工作选中态改浅红；归档按钮统一品牌红 |
| `apps/web/src/components/TopBar.tsx` | 新建、保存等主按钮统一品牌红；顶栏文字恢复可读灰色；状态点降低亮度；输入焦点与滑块使用品牌色 |
| `apps/web/src/components/SettingsModal.tsx` | 设置菜单改浅红选中态；保存按钮、云端许可复选框与弹窗遮罩统一 |
| `apps/web/src/components/PreviewPane.tsx` | 原件／OCR／编辑页签改浅红选中态且不换行；打开方式改次按钮；保存按钮与输入焦点统一；外部修改刷新按钮改浅色 |
| `apps/web/src/components/GlobalIntakeModal.tsx` | 收件箱图标与进入案件按钮改为浅色／品牌红体系 |
| `apps/web/src/components/LocalScanModal.tsx` | 扫描停止按钮改浅红警示底色；弹窗统一使用浅色遮罩类 |
| `apps/web/src/components/FolderPickerDialog.tsx` | 文件夹选择弹窗统一使用共享遮罩样式 |
| `apps/web/src/components/CaseCommandBar.tsx` | 办理按钮统一品牌红；输入区聚焦改品牌色并提亮底色 |
| `apps/web/src/components/DeadlinesPanel.tsx` | 节点候选、确认写入、办结按钮统一品牌红；输入焦点统一 |
| `apps/web/src/components/ArtifactsPanel.tsx` | 生成证据清单按钮统一品牌红 |
| `apps/web/src/components/FolderTree.tsx` | 文件重命名悬浮底色由半透明黑改为浅灰 |

## 三、接口 / 数据结构 / 配置变更

- 无 API、数据库、环境变量、文件存储或交互流程变更。
- 右侧预览仍保持 v0.32 的默认收起逻辑，本轮只调整视觉样式。
- 本轮版本提交不包含工作区中另一项正在进行、尚未独立验收的 SuperDoc 功能改动；该项仍留在工作区，不能视为本版已交付能力。

## 四、验证记录

```bash
pnpm test && pnpm build
```

- **64 / 64 测试通过，0 失败**，shared、legal-mcp、server、web 全仓构建通过。
- 仅有既有 Vite 大包提示；本轮未新增媒体、字体或前端依赖。
- 使用 `.e2e-runtime/ui-theme-v033` 隔离案卷和独立端口 `3091` 验收，不写入真实案卷。
- 实际打开并检查今日总控、案件总览、单案概况／办案、设置弹窗、DOCX 原件预览；浅红选中态、主按钮、禁用按钮和文件打开方式显示正常。
- 对最终今日页面执行可见元素背景检查，未检出大面积近黑背景；浏览器验收结束后已关闭标签页和隔离服务。

## 五、约束与注意事项

1. 品牌红只用于主操作和重点提示；筛选、菜单、页签等选中状态使用浅红底，不再恢复近黑底。
2. 新增弹窗应优先复用 `modal-backdrop`、`modal-panel`、`brand-primary`、`btn-secondary`，避免重新引入另一套深色按钮。
3. 若后续调整嵌入式编辑器，请保留 `.superdoc-editor-shell` 的局部主题适配，并实际检查其保存按钮与禁用态。
4. 本轮开始和构建期间，工作区存在并行编辑器功能修改；UI 提交需按差异拆分，不能把未验收功能随样式一起发布。

## 六、遗留问题与下一步建议

1. 极窄窗口同时展开左栏和右侧预览时，空间仍然紧张；后续可单独做响应式预览抽屉，不在本轮改布局逻辑。
2. 前端与编辑器仍有既有大包提示，可按需拆分 Word／PDF 编辑器 chunk。
3. 并行编辑器功能应独立完成保存、格式、回写和备份验收后，再单独提交与发布。
