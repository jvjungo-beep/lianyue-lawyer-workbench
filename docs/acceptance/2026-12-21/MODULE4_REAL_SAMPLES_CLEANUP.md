# 模块 4 真实公开样本 · 清理方式与待删清单

> 日期：2026-12-21。状态：**未执行删除，等待用户二次确认**（遵守 `AGENTS.md`：所有删除动作必须先向用户明确告知删除对象并取得二次确认）。
> 隔离服务（端口 3215）：2026-12-21 15:40 后为方便用户验收已**临时重启**（只读查看）；验收完成后停掉。默认 3090 未触碰。

## 待删对象（共 4 项）

| # | 绝对路径 | 体量 | 内容 | 删除依据 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `/private/tmp/lianyue-m4-real-samples-2026-12-21` | 约 75 MB · 181 个文件 | 6 份选中的公开合同样本（`final/`）、转存前的候选来源（`candidates/`、`qdac_all/`、外部下载件）、试跑输出（`trials/`）、来源与哈希元数据（`samples_metadata.json`、`candidates_manifest.json`） | 用户「样本合同用后清理」；这些是公开范本，但不再保留本地副本 |
| 2 | `/private/tmp/lianyue-m4-real-accept-2026-12-21` | 约 11 MB · 109 个文件 | 隔离 `CASE_STORAGE_ROOT`（SQLite、临时项目、原件副本、转正后案卷副本）、隔离台账、浏览器下载件（18 个）、17 张截图、服务器/走查日志（`server.log`、`ui-script.log`）、`linked_case.json` | 同上；隔离运行数据用完待清 |
| 3 | `/private/tmp/lianyue-m4-gap-accept-2026-12-21` | 本轮隔离 3222 库；约含 3 次 6 份走查输出（`out/`、`out2/`、`out3/`）、下载件、14+14+14 张截图、隔离台账/SQLite、服务/脚本日志 | 16:29 三项缺口返工对应的隔离复验环境（`m4gap1`/`m4gap2`/`m4gap3`）；其中 `out3/` 是最终证据来源，已复制脱敏报告/截图入仓；原始下载件/隔离库用完待清 |
| 4 | `/private/tmp/lianyue-m4-s1-filled-test-2026-12-21`、`/private/tmp/lianyue-m4-s1-fill-run*-2026-12-21`、`/private/tmp/lianyue-m4-s1-fill-final*-2026-12-21`、`/private/tmp/lianyue-m4-gap-check`、`/private/tmp/lianyue-m4-pbc-loan.pdf`、`/private/tmp/lianyue-m4-*log` 与 `/private/tmp/lianyue-m4-tools` | 合成参数写回测试过程中生成的临时输入/中间输出、旧版本测试副本、日志和本机 pnpm/node wrapper | 正式证据已复制到 `docs/acceptance/2026-12-21/s1-test-fill/`；这些临时件不影响仓库，可连同前 3 项一并清理，但须用户二次确认 |

另有少量本轮临时探测文件（可选一并删）：`/tmp/m4health.json`、`/tmp/m4_qdac_probe_response.json`、`/tmp/m4_reviews_after_probe.json`、`/tmp/qdac_sale.html`、`/tmp/qdac_loan.html`、`/tmp/qdac_sfht.html`、`/tmp/lawtime_*.html`、`/tmp/110ask_loan.html`、`/tmp/loan_cq2_text.txt` 等；不属于合同数据主目录，可留可删。

## 已保留的脱敏证据（不删，随仓库）

- `docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md`（本报告）
- `docs/acceptance/2026-12-21/module4-real-samples-ui-report.json`（55 项检查、逐份计数、console=0、错误数组为空；含 reviewId/tempProjectId 但无合同正文、无本机绝对路径）
- `docs/acceptance/2026-12-21/module4-real-samples-manifest.json`（标题/来源 URL/理由/SHA-256/大小）
- `docs/acceptance/2026-12-21/module4-real-samples-ui/*.png`（7 张入口/成功/转正/入口隐藏截图）
- 既有 `module4-contract-ui-report.json`、`MODULE4_CONTRACT_REVIEW.md` 不变。

## 清理方式（待你确认后执行）

1. 确认隔离服务已停：先停掉 3215 的验收临时服务（`curl http://127.0.0.1:3215/api/health` 应不可达）。
2. 执行前 3 项（均为本次在 `/private/tmp` 新建的隔离目录）：

```bash
rm -rf -- /private/tmp/lianyue-m4-real-samples-2026-12-21
rm -rf -- /private/tmp/lianyue-m4-real-accept-2026-12-21
rm -rf -- /private/tmp/lianyue-m4-gap-accept-2026-12-21
```

   第 4 项为一组合成测试临时目录与日志/wrapper；确认后我会按具体路径逐项清理，不用未列明的通配符。`/private/tmp/lianyue-m4-gap-check` 是本轮技能直跑临时目录，也包含在该组。

3. 复核：`test ! -e /private/tmp/lianyue-m4-real-samples-2026-12-21 && test ! -e /private/tmp/lianyue-m4-real-accept-2026-12-21 && test ! -e /private/tmp/lianyue-m4-gap-accept-2026-12-21 && echo CLEANED`，再逐项检查第 4 项。
4. 不动仓库内脱敏报告；不动默认库 `~/LitigationHarnessData`；不动 3090 进程；不动其它 `/private/tmp` 下的历史验收数据。

## 确认请求

请回复「确认删除以上四项」，我再执行清理并回核；未确认前保持原样。本轮验收新增的 3222 隔离服务在验收完成后已停；旧的 3215 临时进程未擅动。
