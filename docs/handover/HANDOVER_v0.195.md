# v0.195　多 Agent 调度与额度回退接力规则（用户明确制定）

2026-12-29 · 基线 v0.194（`5327414`） · 纯规则/文档改动，无运行时变更

## 改动背景与思路

用户明确新增一条协作规则：**当 Codex 额度满/不可用时，立即改用 Antigravity 继续；Antigravity 额度满/不可用时，立即改用 Kimi 3.1 Pro 继续，不能卡在原地等待**。同时延续用户此前约束：同一时刻最多只运行 1 个 Codex 子代理，严禁并发多个 Codex 消耗 20 美元额度。

本次将该规则写入根目录 `AGENTS.md` 与 `docs/AI_WORK_DISCIPLINE.md`，作为所有 Agent 接手与调度时的强制纪律。

## 修改文件清单

- `AGENTS.md`：新增“多 Agent 调度与额度回退规则（用户明确制定，必守）”章节，明确 `Codex → Antigravity → Kimi 3.1 Pro` 回退顺序、禁止等待额度恢复、最多 1 个 Codex、切换需保留检查点/说明原因、防长时间无收敛、复审/整改同样适用。
- `docs/AI_WORK_DISCIPLINE.md`：新增第六章“多 Agent 协作与额度回退铁律（不得卡死等待）”，与 AGENTS 规则一致并强调产出仍须独立验证后才能合并提交推送。
- `docs/handover/HANDOVER_v0.195.md`、`docs/handover/README.md`、`AGENTS.md`（最新交接链接）、`CHANGELOG.md`、`README.md` 版本记录同步更新。

## 新增/变更接口

- 无接口、无数据库、无代码/测试/配置/运行时变更；3090 无需重启。

## 已实测项

- 纯文档/规则改动，未执行 `pnpm build`/`pnpm test:all`（不涉及代码）；已核对 Git 变更清单仅规则与版本文档，无敏感信息或运行时产物。

## 未测项与遗留风险

- 规则依赖后续调度者执行；如未来引入新的 Agent 或额度机制，可在本规则基础上补充相应回退顺序。
