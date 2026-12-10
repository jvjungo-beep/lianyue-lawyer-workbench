# v0.128 工作日志候选案件推荐增强与历史待选补算

日期为 2026-12-10。针对今日工作日志（`DailyCaseLog`）记录「蓝冬卫案件」「吴晓宇vs贾永鹏再审案件」等片段时未能推荐对应案件归口的问题，排查真实库数据并修复本地案件匹配与待选列表补算逻辑。

## 一、问题根因

1. 真实库中 611 个未排除案件里，仅有 7 个填写了 `profile_json.ourParties`、6 个填写了 `opponentParties`，包括蓝冬卫、贾永鹏在内的绝大多数案件当事人结构化字段均为 `[]`。
2. `apps/server/src/caseLogService.ts` 原先仅在 `directMatches` 中匹配**完整案名**或**完整案号**，在 `pairMatches` 中读取 `ourParties` / `opponentParties`。当律师在日志中写当事人简称、单方姓名或 `A vs B`（如「蓝冬卫案件」「吴晓宇vs贾永鹏再审案件」「鹏新瑞案件」）时，两条路径均无法命中，`candidates` 返回空数组。

## 二、改动内容

- **修改 [apps/server/src/caseLogService.ts](../../apps/server/src/caseLogService.ts)**：
  - 新增 `extractCaseNameEntities`、`cleanEntitySegment`、`addEntityToken`：从案件名称（含括号内补充说明）中自动提取双方当事人组合（`A诉B`、`A与B`、`A vs B`、`A控告B`、`A举报B`、`A对B`）及主体关键词（并剥离常见案由/诉讼阶段/机构后缀，过滤泛化法律词汇）。
  - 新增 `scoreCandidate`：在 `matchFragment` 中按「完整案号/案名（100）> 显式双方当事人（90）> 案名提取双方匹配（80）> 单方/主体关键词命中（40+）」对候选案件评分排序，仅增强 `candidates` 手选推荐，**保持自动归档（`target`）的严格阈值不变**。
  - 在 `listPendingDailyCaseLogs` 中对历史仍处于 `pending` 且 `candidates` 为空的条目动态补算候选案件，使已提交待归类的「蓝冬卫」「吴晓宇vs贾永鹏」等条目无需重录即可直接展示候选案件。
- **补充测试 [apps/server/src/tests/caseLogService.test.ts](../../apps/server/src/tests/caseLogService.test.ts)**：
  - 新增用例验证无 `ourParties`/`opponentParties` 时按案名提取当事人与关键词推荐候选案件、双方命中排序优先于单方命中、不放宽自动归档，以及 `listPendingDailyCaseLogs` 对历史 `candidates_json = []` 条目的自动补算。

## 三、已实测项

- **四包生产构建**：`pnpm build`（`@litigation/shared`、`@litigation/legal-mcp`、`@litigation/server`、`@litigation/web`）全部编译通过。
- **全量回归测试**：`pnpm test:all` 退出码 0：
  - 服务端：**500/500** 通过（含 `caseLogService.test.ts` 11/11）；
  - Web 前端：**84/84** 通过；
  - Legal MCP：**4/4** 通过；
  - Python 委托生成器：**120/120** 通过；执行计算：**1/1** 通过。
- **3090 服务重启与接口验证**：重启本地 3090 服务后核对 `/api/health`、首页资源与 `/api/daily-case-logs`，确认今日「蓝冬卫」「吴晓宇vs贾永鹏」两条待归类日志已实时推荐出对应候选案件。

## 四、遗留问题与下一步建议

- 若后续需进一步提升简称（如客户内部代号）推荐命中率，可在案件资料中补充 `ourParties` / `opponentParties` 或在 `extractCaseNameEntities` 中按实际命名习惯增量补充停用词。
