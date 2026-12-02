# v0.98 修复点击案件分类后其他分类数字变 0

验收日期为 2026-12-02，基线为 v0.97。用户截图反馈：我的案件页点击"民事/行政案件"后，刑事案件、常年法律顾问项目、非诉讼专项案件三个数字全部变成 0，无法再切换分类。

## 一、根因

`CaseCardGrid` 的分类卡数字直接使用当前列表的 `filtered`：

```ts
const filtered = ... // 已包含 category 筛选
const categorySummary = summarizeCaseCategories(filtered);
```

当 `category = 'civil'` 时，`filtered` 只剩民事案件，其他三类自然统计为 0。v0.87 的"分类数字跟随筛选结果"把分类筛选也算了进去，导致切换入口消失。

## 二、修复

1. 抽出搜索/承办人筛选：新增 `apps/web/src/caseListFilters.ts`
   - `splitAttorneys`
   - `UNASSIGNED_ATTORNEY`
   - `matchesCaseListFilters`
2. `mainCaseList.ts` 新增 `filterMainCaseListForCategoryCounts(cases, { status, search, attorneyQuery })`
   - 跟随状态、搜索、承办人；
   - **不跟随当前选中的分类**。
3. `CaseCardGrid`：
   - `filtered` 仍按"分类 + 状态 + 搜索 + 承办人"生成实际列表；
   - `categorySummary` 改用 `filterMainCaseListForCategoryCounts`，四类数字保持完整；
   - 顶部"当前筛选 N 个"改用 `filtered.length`；
   - 提示文案改为"分类数字随状态、搜索、承办人筛选实时更新"。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/web/src/caseListFilters.ts`（新增） | 搜索、承办人筛选与承办人拆分 |
| `apps/web/src/mainCaseList.ts` | 新增分类卡统计口径函数 |
| `apps/web/src/components/CaseCardGrid.tsx` | 分类卡数字与列表筛选分离；提示文案 |
| `apps/web/src/mainCaseList.test.ts` | 回归测试：点民事后其他分类数字不变；搜索/承办人仍生效 |

## 四、已验证

- Web 测试：**78 项通过、0 失败**。
- Web 构建通过。
- 浏览器实测（Playwright + 本机 Chrome，3090 生产页面）：
  - 点击前：民事/行政 265、刑事 26、常年法律顾问 32、非诉讼专项 80；
  - 点击"民事/行政案件"后：四个数字保持 **265 / 26 / 32 / 80**；
  - 当前筛选显示 265 个，列表只剩民事案件。
- 服务端未改，沿用 v0.97 的 423/423 结果。

## 五、边界

- 分类数字仍跟随状态（在办/准备立案/结案待归档）、搜索、承办人，符合 v0.87 的业务口径。
- 分类数字不再跟随当前分类本身；点击分类只影响下方列表与"当前筛选"数量。
- 再次点击当前分类可恢复全部类型。
