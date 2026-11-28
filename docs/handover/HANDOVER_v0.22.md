# v0.22 内置目录选择窗口（多选勾选）

2026-11-28，以 v0.21 为基线。律师反馈：①「选择文件夹」走 macOS 原生访达弹窗（AppleScript），点击后长时间无响应；②添加多个协作律师的坚果云同步目录要重复弹窗七八次，流程痛苦。

## 改动与取舍

- **弃用原生访达弹窗**，扫描弹窗的选目录改为**工作台内置目录选择窗口**（`FolderPickerDialog`）：React 组件秒开，目录列表走既有 `POST /api/scan/folders`（纯 readdir，毫秒级），从根上消除 AppleScript 冷启动卡顿。
- **两种模式复用同一组件**：
  - `single`（「选择文件夹」）：单选，勾选后确定回填扫描根路径；提供「选用当前目录」快捷按钮；
  - `multi`（「添加文件夹」）：复选框跨目录浏览勾选，右侧"已勾选 N 个"列表可单独移除，确定后一次性并入 extraRoots chips（与既有追加文件夹机制完全复用，服务端零改动）。
- 勾选状态跨目录导航保留；`preselected` 回显已追加的文件夹。
- 移除 `LocalScanModal` 中的原生弹窗调用、内嵌浏览面板与 `pickingFolder` 状态；删除 `api.ts` 中死代码 `pickLocalFolder`（服务端 `/api/scan/pick-folder` 端点保留）。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 新组件 | apps/web/src/components/FolderPickerDialog.tsx（单/多选目录选择窗口） |
| 扫描弹窗 | apps/web/src/components/LocalScanModal.tsx（接线两种模式、清理旧逻辑） |
| 前端 API | apps/web/src/api.ts（移除 pickLocalFolder） |

## 验证记录

- Web 构建通过；服务端未改动（55/55 既有测试不受影响）。
- 实测 `browseFolders` 对中文路径目录返回 200；线上引用新包 `index-BKR1B9-q.js`。
- 未做真实浏览器点击验收（用户当前未停留在工作台页面）。

## 遗留与建议

- 若个别目录无权限（如某些系统目录），窗口内会提示并可返回上级，不会卡死。
- 目录下子文件夹极多（数千）时列表一次性渲染可能偏慢，后续可加虚拟滚动或分页。
