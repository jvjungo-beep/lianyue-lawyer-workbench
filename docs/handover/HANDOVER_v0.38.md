# v0.38 业务总控开庭节点去重同步

2026-11-29，以 v0.37 为基线。本轮把当前“⭐️业务总控”目录中的开庭信息同步进律师工作台，保留日期、时间、地点、备注和来源，并完成实际页面验收。

## 一、背景与同步边界

1. 当前 `deadlines.json` 中有 **3 条 pending 开庭记录**，没有其他类型的诉讼节点；本交接不虚构更多节点数量。
2. 同步前先把源文件复制到 `.tmp/business-control-import/`，只读取复制件，不改写总控源文件。
3. 先按唯一卷宗目录匹配，案号只作唯一匹配兜底；案号重复时不能简单取第一条。
4. 未登记但真实存在的卷宗可以建立索引，不复制材料；歧义或无法匹配的记录只跳过，不擅自建案。
5. 本次采用文件同步，不走 `sharedLedger` 的 8788 登录绑定流程。

## 二、修改文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/businessControlImport.ts` | 总控记录解析、目录／案号匹配、现有卷宗登记、去重创建、原导入节点更新 |
| `scripts/import_business_control.ts` | dry-run 与 `--apply` 命令行入口，兼容 pnpm 的 INIT_CWD |
| `apps/server/src/tests/businessControlImport.test.ts` | 覆盖目录优先、唯一案号、重复同步、改期更新、卷宗登记与跳过 |

## 三、去重与来源规则

- `operationId = business-control:<外部case_id>:<记录id>`，全局稳定且唯一。
- 相同 operationId 且内容相同：不重复导入。
- 相同 operationId 但总控时间或备注变化：更新原导入节点，不新建。
- 没有 operationId 的本地相同庭期：视为已存在，不重复创建。
- 节点备注保留原备注、我方信息和“来源＋外部记录号”；创建时间保留总控 `added_at` 的本地时间（+08:00）。
- dry-run 不写案件或节点；正式执行前使用 SQLite `.backup` 备份数据库到 `.tmp`，备份不入库。

## 四、实际同步结果

- 1 条按唯一卷宗目录匹配并创建开庭节点。
- 2 条先登记已存在的卷宗目录，再创建开庭节点。
- 没有跳过或歧义记录需要人工处理。
- 今日总控「节点与期限」实际显示全部 3 条，日期、时间和审判庭与源文件一致。
- 未复制案卷材料，未修改总控源文件，未把真实案卷、数据库或导入报告提交 Git。

## 五、验证记录

```bash
pnpm test && pnpm build
pnpm --filter @litigation/server exec tsx ../../scripts/import_business_control.ts .tmp/business-control-import/deadlines.json
pnpm --filter @litigation/server exec tsx ../../scripts/import_business_control.ts .tmp/business-control-import/deadlines.json --apply
```

- **71 / 71 测试通过，0 失败**，全仓构建通过。
- 测试证明 dry-run 不写入、目录优先于重复案号、唯一案号可匹配、重复同步不重复、总控改期可更新、真实卷宗可先登记、不可匹配仅跳过。
- 实际 API 验证三个案件的节点均为 `pending`，`operationId` 均带 `business-control:` 前缀；`upcomingDeadlines` 和 `hearingSchedule` 均包含 3 条。
- 浏览器实际打开今日总控，三条开庭均显示。

## 六、遗留与后续

1. 当前没有自动定时同步；后续再次同步时先复制最新 `deadlines.json`，先 dry-run 再 `--apply`。
2. 当前 3 条均为 pending 开庭，其他状态或事件类型尚未用真实数据验收，不应据此宣称全类型同步完成。
3. 导入脚本登记卷宗后会启动目录监听，命令完成后由 Agent 结束监听；正式同步命令耗时信息以实际返回结果为准。
