# v0.97 合同审查/修改不再作为独立案件

验收日期为 2026-12-02，基线为 v0.96。用户明确：但凡是修改合同、审查合同的事项，都不是一个"专项项目"，一般属于常年法律顾问，或某个项目/案件下的子项，不应作为单独案件跟进；要求定一条规则，把这种单独审查合同的给去掉。

## 一、规则口径

### 1. 什么算"合同审查/修改事项"

沿用 v0.93 的识别词，并补上"修改合同"语序：

```text
合同/协议 + 审查/审核/审阅/修订/修改
审查/审核/审阅/修订 + 合同/协议
修改合同/修改协议
审合同
```

"合同起草""合同专项""合同纠纷诉讼"不属于审查/修改，不适用本规则。

### 2. 哪些保留为独立案件

满足以下任一条件，仍按独立案件/项目处理：

- **已进入诉讼、仲裁、执行**：名称含诉讼/仲裁/纠纷/执行/起诉/应诉/判决/裁定/调解/案号/民初/民终/执保/执恢/刑初/行初等。
- **本身就是常年顾问/项目容器**：名称含常年法律顾问、常年顾问、法律顾问服务、常法服务、常顾事务、年度常顾、常顾服务、常顾项目、顾问项目。
  - 例：`某公司常年法律顾问（含日常合同审查）`、`祥祺酒店2023年度常顾事务（KTV承包合同审核）`、`张前进个人合同审核常顾服务` 保留。

### 3. 哪些不再登记为独立案件

其余"XX合同审查/审核/审阅/修订/修改"目录，扫描时直接跳过，不进入候选、不建案：

- 例：`岩羊工贸采购及销售合同审查`、`安徽康富公司合同审阅及归档专项`、`三荷佳田航展场地租赁及合同审核事务`、`杨利群合同审核事务`、`赵磊合伙人投资合作协议审查`、`峻山抗原合同修订` 等。
- 它们应挂在上级常年顾问/项目/案件下；上级目录才是需要跟进的对象。

### 4. 视觉/文案

- AI 分类提示词已改为：合同审查/修改不得判 `case`；上级容器才判 `case`；子目录返回 `ignore`/由外层 `expand` 覆盖。
- 扫描完成提示新增"已跳过 N 个合同审查/修改子项"。

## 二、实现

### 1. 扫描硬规则

`apps/server/src/localCaseScanner.ts`：

- 新增 `isStandaloneContractReviewMatter(texts)`：
  - 命中合同审查/修改词；
  - 排除诉讼/仲裁/执行等争议程序；
  - 排除常年顾问/项目容器；
  - 其余返回 true。
- `applyDecision` 和"空容器二次判定"两处，在 `decision === 'case'` 时先做该判断；命中则 `skippedContractReviewCount += 1` 并跳过，不写候选、不展开子目录。
- `LocalScanSummary` 新增 `skippedContractReviewCount`；扫描完成消息展示。

### 2. 存量清理

新增 `apps/server/src/contractReviewCleanup.ts`：

- `listStandaloneContractReviewCases()`：遍历本机案件，按同一规则筛出历史遗留的独立合同审查案件。
- `cleanupStandaloneContractReviewCases({ dryRun })`：
  - dryRun 只返回候选；
  - 执行时复用既有 `dismissCase()`（"这不是案件，移出平台"）：
    - 清理平台登记、材料索引、待办与开庭节点、办案会话；
    - 保留历史工作日志；
    - **不删除、不移动、不改写任何案卷文件**；
    - 写入本机排除清单，后续扫描不再收回。

### 3. API 与设置页

- `GET /api/cases/contract-review/candidates` → 候选清单
- `POST /api/cases/contract-review/cleanup` `{ dryRun?: boolean }` → 清理结果
- 设置 → 本机环境 → **合同审查子项清理**：
  - “检查当前登记”列出历史遗留案件；
  - “移出 N 个”二次确认后执行；
  - 明确说明只清理平台索引、保留日志、不动案卷文件。

## 三、修改文件

| 模块 | 文件 | 内容 |
| --- | --- | --- |
| 扫描规则 | `apps/server/src/localCaseScanner.ts` | 提示词、`isStandaloneContractReviewMatter`、两处跳过、summary 计数 |
| 存量清理 | `apps/server/src/contractReviewCleanup.ts`（新增） | 候选筛选、dryRun、调用 dismissCase |
| API | `apps/server/src/index.ts` | 候选/清理两个端点 |
| 界面 | `apps/web/src/components/ContractReviewCleanupCard.tsx`（新增） | 检查/移出、确认、结果 |
| 设置页 | `apps/web/src/components/SettingsModal.tsx` | 挂载清理卡片 |
| 扫描页 | `apps/web/src/components/LocalScanModal.tsx` | 完成提示显示跳过数量 |
| API 客户端 | `apps/web/src/api.ts` | 候选/清理请求 |
| 类型 | `packages/shared/src/types.ts` | `ContractReviewCandidate`、`ContractReviewCleanupResult`、summary 字段 |
| 测试 | `apps/server/src/tests/localCaseScanner.test.ts` | 跳过、容器保留、纠纷保留、规则单测 |
| 测试 | `apps/server/src/tests/contractReviewCleanup.test.ts`（新增） | dryRun、移出、保留、案卷文件夹不动 |

## 四、接口变化

- `GET /api/cases/contract-review/candidates`（新增）
- `POST /api/cases/contract-review/cleanup`（新增）
- `LocalScanSummary.skippedContractReviewCount`（新增，必填；旧前端忽略即可）
- 不新增数据库表、不修改案卷格式。

## 五、已实测项

- 服务端：**423 项通过、0 失败**。
- Web：**77 项通过、0 失败**。
- 法律 MCP：**3 项通过、0 失败**。
- shared / server / web 构建通过。
- 真实数据库只读检查：当前有 **13 个**历史独立合同审查案件命中新规则；`GET candidates` 返回 13 个，`POST cleanup {dryRun:true}` 返回 `total=13, dismissed=0`，未删除任何登记。
- 规则单测覆盖：
  - `岩羊工贸采购及销售合同审查`、`安徽康富公司合同审阅及归档专项`、`峻山抗原合同修订`、`杨利群合同审核事务`、`修改合同` → 跳过；
  - `甲公司与乙公司买卖合同纠纷`、`某公司常年法律顾问（含日常合同审查）`、`张前进个人合同审核常顾服务`、`祥祺酒店2023年度常顾事务（KTV承包合同审核）` → 保留。
- 单端口 3090 已重新构建并重启。

## 六、未测项与遗留问题

1. **13 个存量案件尚未真正移出**：dry-run 已确认列表，实际执行会清理其材料索引/待办/会话（保留日志、不动文件），需用户在设置页确认后执行。本轮未擅自执行。
2. **移出平台仍只在本机生效**：另一台电脑的历史登记需要各自执行一次清理；但扫描规则已在两端生效，未来不会再把合同审查目录登记为独立案件。
3. **边界判断依赖名称**：如果目录名不含审查/修改词（例如只叫"某客户事务"），但内容其实是合同审查，规则无法识别；反之，如果常年顾问容器名称不含"常年顾问/常顾"等词，可能被误跳过。可在后续把 AI 的 `reason`/parentProject 纳入更细判断。
4. **"合同起草"不在本规则内**：仍可能作为专项/案件登记；用户本轮只要求审查/修改合同。
5. **AI 仍会先分析再被确定性规则跳过**：可减少建案，但不会节省模型调用；提示词已让模型尽量直接返回 ignore。

## 七、使用方式

1. 设置 → 本机环境 → 合同审查子项清理 → 检查当前登记。
2. 核对列表后点“移出 N 个”，阅读确认框（只清理平台索引、保留日志、不动案卷文件）并确认。
3. 另一台电脑重复一次检查/移出即可。
4. 之后扫描会自动跳过新的独立合同审查/修改目录，不再产生独立案件。
