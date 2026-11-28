# v0.20 多文件夹合并扫描与结案自动归类

2026-11-28，以 v0.19 为基线。律师与不同律师协作使用多个坚果云同步文件夹，案件分散；另要求目录名含"结案"的案件自动归类为已结案。

## 改动与取舍

- **追加扫描文件夹（extraRoots）**：扫描弹窗新增「添加文件夹」按钮（访达弹窗多选添加，chips 展示、可移除）。追加文件夹先按 realpath 去重、静默忽略失效路径后**先于全盘根扫描**；`POST /api/scan/local-cases` 新增 `extraRoots?: string[]`，普通目录扫描同样兼容（rootPath + extraRoots 合并扫描）。
- **结案自动归类**：`isClosedCaseName(relPath)` 确定性规则——任一路径段含"结案"即 closed（负向后行排除"未结案/待结案"），不依赖 AI 输出。命中后：扫描结果挂「已结案」徽标；登记时 `stage=已结案`（覆盖按业务类别推断的默认阶段）并写入备注；导出报告加【已结案】标注；`registerExistingCaseFolder` 新增可选 `stage` 入参。已登记案件（existed）不改动。
- 结案规则刻意做成服务端确定性逻辑而非提示词，避免模型漏判/幻觉，且零成本。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 扫描核心 | apps/server/src/localCaseScanner.ts（extraRoots 合成根、isClosedCaseName、closed 字段） |
| 登记 | apps/server/src/caseManager.ts（stage 可选入参）、apps/server/src/index.ts（extraRoots 解析、closed→stage/备注） |
| 类型 | packages/shared/src/types.ts（ScannedCaseItem.closed） |
| 前端 | apps/web/src/components/LocalScanModal.tsx（添加文件夹 chips、已结案徽标、登记/报告携带 closed）、apps/web/src/api.ts |
| 测试 | apps/server/src/tests/fullDiskScan.test.ts（+2 用例） |

## 接口变更

- `POST /api/scan/local-cases` 请求体新增 `extraRoots?: string[]`。
- `POST /api/scan/register` items 新增 `closed?: boolean`。
- `ScannedCaseItem` 新增 `closed?: boolean`。

## 验证记录

- 服务端 55/55 测试通过；共享包、服务端、Web 构建通过。
- 真实接口实测：fullDisk + 2 个追加文件夹 → SSE 显示"5 个起始位置（含 2 个追加文件夹）"，追加文件夹排前扫描；`/tmp` 下"2023年已结案/某买卖合同纠纷"返回 `closed: true`，普通案件 `closed: false`。
- 未在真实浏览器走完整登记闭环（避免写入真实案卷索引），登记路径由既有测试覆盖。

## 遗留与建议

- "结案"仅匹配字面（含已结案/结案归档），"办结/归档"等其他表述暂不识别，后续可并入规则或交给模型复核。
- 追加文件夹目前只在全盘扫描时上送；如需"仅扫这几个文件夹"可再出一个独立按钮（接口已支持）。
