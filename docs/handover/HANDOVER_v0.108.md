# v0.108 添加案件支持勾选文件夹直接登记（跳过 AI）

验收日期为 2026-12-03，基线为 v0.107。用户反馈：AI 扫描报"模型扫描响应必须完整唯一覆盖本批 relPath"后，右下角"将勾选的 1 个案件登记到工作台"按不动；并且添加案件应先勾选文件夹直接登记，不需要先让 AI 扫描再挑选。

## 一、根因

1. AI 扫描的 `onError` 会把 `registrationBlocked` 置为 true；`scanRegistrationBlockReason()` 明确禁止在扫描未完成/报错时登记，按钮因此禁用。这是防止半批次结果被直接登记的既有安全策略。
2. 添加案件只有"导入已有卷宗（AI 扫描）"和"空白新建案件"两条路，没有"直接勾选文件夹登记"的入口；用户只想把已知案件文件夹加进来时，被迫先跑 AI。

## 二、实现

### 1. 新增“勾选文件夹直接登记”

- 添加案件下拉新增 **勾选文件夹直接登记**。
- 打开共享 `FolderPickerDialog` 多选模式：
  - 复用 v0.106 的坚果云快速入口 / 本机根目录 / 最近使用；
  - 直接浏览并勾选要作为案件的文件夹；
  - 确认后进入登记确认页，列出全部选中路径，可逐个移除或返回重选。
- 确认页可选择“这批案件类型”（民事/刑事/常年顾问/专项非诉，默认民事），点击“登记到工作台”后直接调用既有 `POST /api/scan/register`。
- 不调用任何 AI：案件名默认取文件夹名，类型取所选批次类型；已登记目录由服务端 `registerExistingCaseFolder` 去重并返回 skipped。
- 新增 `apps/web/src/manualCaseRegister.ts`：纯函数 `buildManualRegistrationItems()`，负责路径归一化、去重、案件名和 reason；附单元测试。

### 2. AI 扫描禁用提示

`LocalScanModal`：

- 当 `registrationBlocked` 时，右下按钮文案改为 **“扫描结果不完整，不能直接登记”**，并保留 hover title 说明原因；
- `scanRegistrationBlockReason()` 提示补充：可重新扫描，或改用「添加案件 → 勾选文件夹直接登记」跳过 AI。
- 扫描报错时仍禁止登记半批次结果，安全策略不变。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/web/src/components/ManualCaseRegisterModal.tsx`（新增） | 多选文件夹 → 确认页 → 直接登记 |
| `apps/web/src/manualCaseRegister.ts`（新增） | 路径归一化、去重、登记 item 构造 |
| `apps/web/src/manualCaseRegister.test.ts`（新增） | 案件名、去重、分类、reason 单测 |
| `apps/web/src/components/CaseCardGrid.tsx` | 添加案件菜单新增“勾选文件夹直接登记” |
| `apps/web/src/components/TodayDashboard.tsx` | 透传 `onOpenManualRegister` |
| `apps/web/src/App.tsx` | 新模态状态、刷新案件列表 |
| `apps/web/src/components/LocalScanModal.tsx` | 禁用按钮文案与原因提示 |

## 四、已验证

- Web 测试：**79 项通过、0 失败**。
- Web 构建通过。
- Playwright 实测（3090 生产页面）：
  - “添加案件”菜单出现“勾选文件夹直接登记”；
  - 多选选择器显示 24 个快速入口（23 坚果云 + 1 本机）；
  - 勾选文件夹后“下一步：确认登记”可用；
  - 确认页显示“确认直接登记 1 个案件”、路径、批次类型下拉和“登记到工作台”按钮；
  - 本次验证点击“取消”，未向真实库写入测试案件。
- 3090 已按新纪律自动构建并重启，健康检查通过，首页资源更新。

## 五、未测项与边界

1. 未在真实库执行最终“登记到工作台”（避免测试数据）；底层 `POST /api/scan/register` 与 `registerExistingCaseFolder` 已有既有测试覆盖。
2. 手动模式不读取 AI 分类，批次内所有案件使用同一个类型；如需逐案不同分类，可在登记后到案件详情修改，或继续使用 AI 扫描。
3. AI 扫描的“结果不完整禁止登记”策略保留；本次只是让按钮原因更明确并提供跳过 AI 的手动入口。
4. 多选选择器仍会列出普通子文件夹，需要律师自行勾选真正的案件目录；不会自动判断哪个是案件。
