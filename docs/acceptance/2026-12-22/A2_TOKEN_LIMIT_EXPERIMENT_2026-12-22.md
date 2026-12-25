# 模块 4 · A2 token 上限实验（maxOutputTokens 16,384 → 32,768）（2026-12-22 20:20–20:33）

> 用户 20:17 指示“调用本机线上模型试试”。**实验只在 /tmp 的运行时 preload 中把共享预设 `LAW_FIRM_MODEL_PRESETS[].maxOutputTokens` 改为 32768，未改仓库源码/预设**；隔离环境，PORT 3242，`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-a2-token-test-2026-12-22/storage`，`LAW_FIRM_QWEN_API_KEY` 从本机 settings 读取，模型 `律所模型－外网 / qwen3.8-flash`；被跑样本为 A2 批跑中 3 个 16,384 token 上限失败样本 S2/L1/L2。

## 0. 直接探测

- 用 `modelProvider.resolveChatModel()` + `createModelClient()` 对当前线上 `qwen3.8-flash` 发一个最小 JSON 请求，覆盖 `max_tokens`：
  - `max_tokens=32768` → 200 `finish_reason=stop`，327ms。
  - `max_tokens=65536` → 200 `finish_reason=stop`，267ms。
- 结论：**网关接受这两个更大的 max_tokens**（真实长输出行为另见下）。

## 1. 复跑结果（32768 运行时预载）

| 样本 | 先前（16,384） | 本次（32,768） | 结果 |
|---|---|---|---|
| S2 笔记本电脑购买 | 502 failed，115s，finish_reason=length | **201 succeeded，121s** | standard、8 findings（advice_only 3、append 3、replace 1、no_change 1）、applied 1、appended 3、skipped 0；输出四个下载件齐备（report 92,380 bytes / report_md 45,654 bytes） |
| L1 兴业银行借款 | 502 failed，548s，finish_reason=length（global synthesis） | **422 failed，224s** | `长合同分段 seg-02 输出经 3 次仍未通过分段校验`；`validate_segment_draft` 复核：findings[2].quote、findings[3].quote 不是本段 block_ids 所指原文的逐字摘录（不得跨段伪造引文）；5 段只完成 seg-01 |
| L2 宁波银行借款 | 502 failed，313s，finish_reason=length（global synthesis） | **502 failed，581s** | `调用文本模型失败（分段 seg-04）：模型输出达到 token 上限（finish_reason=length）`；4 段完成 3 段（seg-01~03） |

## 2. 解读

- **提高 maxOutputTokens 对 S2 有效**（小/中合同完整审查通过，findings 8 / edit 4 全部落盘），证明 16,384 是真实瓶颈之一。
- 但只调到 32,768 **不能解决长合同**：L1 从“global synthesis 超限”变成“段内引文校验三次失败”，L2 仍在 segment map 的 seg-04 撞 32,768 上限（同一合同此前在 16,384 时 4 段全完成、仅 synthesis 超限，说明模型输出长度有较大波动/非确定性）。
- 因此“只改 maxOutputTokens 一个数”不够：需要 (a) 试更大上限 65,536，或 (b) 处理长输出（压缩冗余字段、全局合议/分段输出多 part）或 (c) 降级提示用户缩小范围——这是产品决策，先不擅自改。
- 另外 L1 的新失败是逐字引文/跨段引用问题（不是 token 上限）：应看分段 prompt 是否提供足够目标或重试后仍不稳定；这与 UI 回归/A3 不是同一层问题。

## 3. 证据

- 运行目录/汇总：`/private/tmp/lianyue-m4-a2-token-test-2026-12-22/summary.json`、`out/S2|L1|L2/`（post-response、result.json、S2 的底稿与 DOCX 等）、`server.log`；隔离 DB：`.../storage/.litigation-harness.db`。
- 预载脚本 `/tmp/lianyue_max_tokens_preload.mjs`（只在本次进程生效；**无仓库代码变更**）；直接探测 `/tmp/lianyue_model_max_tokens_probe.mjs`。
- 仓库当前 HEAD 仍为 `0fa84e3`（本轮实验结果随后可写文档提交）；未 push/未打 tag/未重启 3090。
