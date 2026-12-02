# v0.110 收件箱输入层级与全项目文本框边框统一

2026-12-03，以 v0.109 为基线。用户指出收件箱大面积粉色落在不可输入的外层卡片，真正的短信输入框反而难以辨认；同时要求全面排查所有文本输入框，统一补齐可见边框并直接交付。后续明确：本系统仅供桌面端使用，UI 设计与验收不考虑手机竖屏。

## 一、根因与设计取舍

- Tailwind 4 Preflight 将控件默认边框宽度清零；`.field-control`、`.select-control` 原先只有阴影、过渡或下拉箭头，没有默认边框。因此，只写这两个共享类的输入框看起来完全不可输入。
- `.modal-panel input/textarea/select` 的非分层 `border-color` 又会覆盖 Tailwind 工具类，导致组件看似指定了颜色，实际仍显示为很浅的灰色。
- 收件箱短信卡片使用粉色背景和 2px 粉色边框，真正可输入的 textarea 却是白底，视觉强调与交互对象相反。
- 本轮只按桌面端设计和验收，不做手机竖屏或移动端响应式改造；排查中临时增加的窄屏适配已全部撤回。

## 二、最终改动

### 1. 收件箱输入区域

`GlobalIntakeModal` 的最终桌面状态：

- 外层短信卡片改为白底、常规中性边框；浅粉色只保留在真正可输入的短信 textarea。
- textarea 使用常驻 `1px solid #8996a8` 边框，聚焦时切换为品牌红并显示浅红光晕。
- 说明文字明确为“请在下方输入框粘贴…”，并通过 `label htmlFor` 关联输入框。
- 新建案件时“确认我方身份”裸 select 补用 `select-control`；我方/对方当事人输入框补齐宽度与内边距。

并行协作说明：上述 `GlobalIntakeModal` 修改在共享工作区中已随 v0.109 的整文件提交提前落入该提交；v0.110 不重复制造差异，负责补齐共享 CSS、完整排查、桌面验收及独立交接记录。

### 2. 全局共享边框

`apps/web/src/styles.css`：

- 新增 `--field-border: #8996a8`，对白底的非文字对比度为 3:1。
- 在 `@layer components` 中为 `.field-control`、`.select-control` 统一提供 1px 实线边框、7px 默认圆角和白色背景；Tailwind 工具类仍可按需覆盖。
- `.select-control` 与 `.field-control` 共用品牌红聚焦边框和光晕。
- 弹窗输入控件默认色移入 components 层，避免再覆盖组件自行指定的边框颜色。

### 3. 全项目静态排查

确认并修复原先缺少实际边框的 31 个控件实例，分布于 9 个文件：

- `BusinessControlSyncModal.tsx`
- `CaseLogPanel.tsx`
- `DailyCaseLog.tsx`
- `DeadlineEditorModal.tsx`
- `DeadlinesPanel.tsx`
- `GlobalIntakeModal.tsx`
- `TeamTodoSettings.tsx`
- `TeamTodoPanel.tsx`
- `WorkAuthorSettings.tsx`

最终使用 TypeScript TSX 语法树再次枚举全部 `input/textarea/select`。排除 checkbox、radio、range、file、hidden 等非文本控件后，仅剩四个有意的例外：

1. `CaseCommandBar.tsx`：外层组合输入已有边框，内部 textarea 保持透明；
2. `FolderPickerDialog.tsx`：外层新建目录输入已有边框，内部 input 保持透明；
3. `SearchableCaseSelect.tsx`：外层搜索选择器已有边框，内部 combobox 不再加双边框；
4. `PreviewPane.tsx`：打开方式 select 复用本身带边框的 `btn-secondary`。

## 三、接口与行为边界

- 无 API、数据库、环境变量或业务规则变更。
- 不修改短信下载、材料识别、归档、独立待办或案件登记逻辑。
- 不提交短信、不提交业务表单、不写入测试案件或待办。

## 四、验证记录

- `pnpm --filter @litigation/web test`：80 项通过、0 失败。
- `pnpm --filter @litigation/web build`：TypeScript 与 Vite 生产构建通过。
- 静态 TSX 语法树复核：除上述四个明确例外，无遗漏的无边框文本控件。
- 本机 3090 桌面浏览器验收（1440×900）：
  - 收件箱外层为白底灰边，短信输入框为浅粉底、1px 灰蓝实边框；
  - 首页“今天做了什么”由无边框变为 `1px solid rgb(137, 150, 168)`；
  - 短信输入框点击后 `document.activeElement` 正确，过渡结束为品牌红边框和 3px 浅红光晕；
  - 收件箱页面截图目验通过。
- `pnpm build`：shared、legal-mcp、server、web 四包全量构建通过；仅有既存的大 chunk 提示，无构建错误。
- 并行会话完成 v0.111 验收时已重启包含本轮样式的 3090；复核新进程 PID 16106，`/api/health` 返回 `ok: true`，首页加载的 `index-BoNerTDh.js`、`index-D26ruYpi.css` 与最终构建一致。
- 本轮未将并行会话开始时的半成品类型错误计入最终结果；其 v0.109 已补齐测试夹具，本轮最终全仓构建实际退出码为 0。

## 五、遗留与后续约束

- 按用户要求，后续 UI 工作只考虑桌面端，不做手机竖屏设计或验收。
- 本轮为样式统一与针对性实机验收，未逐个打开全部业务弹窗进行人工点击；全量覆盖由静态语法树审计和共享样式保证。
- 既有部分显式 `border-slate-200` 的控件保持原色；本轮修复的是“没有实际边框/视觉层级错误”，不强制所有业务状态色改成同一种颜色。
