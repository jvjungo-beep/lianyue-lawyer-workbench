# v0.68 交接文档：旧版 .doc 纳入磁盘检索 + 微信实机验证

日期 2026-12-01。基于 v0.67（`3b501d3`）。

## 背景与用户要求

用户要求：继续做实机验证；**旧版 `.doc` 一定要纳入**；PDF 不强求，留到以后处理。

此前 `.doc` 未纳入磁盘检索的 `READ_EXT`，且案卷目录里确实有 3 个 `.doc`（`追加财产线索清单.doc`、`附件2：《财产线索清单》…doc`、`诉讼文书（电子）送达地址确认书…doc`）。

## 改动

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/diskSearch.ts` | `READ_EXT` 加入 `.doc`/`.wps`/`.rtf`；新增导出 `readLegacyWord`：优先 macOS `/usr/bin/textutil -convert txt -stdout`（只读、快），兜底 LibreOffice `--headless --convert-to txt:Text (encoded):UTF8` 转 **`/tmp` 独立临时目录**（用完 `rmSync` 清理，**绝不写案卷目录**，守坚果云红线）；每目录片段上限 12 → 18，避免前几个 docx 填满上限把 `.doc` 挤掉。 |
| `apps/server/src/tests/wechatChannel.test.ts` | 新增回归「旧版 .doc 也能读出正文」（用 textutil 生成 fixture，非 darwin 跳过）。 |

`/api/wechat/*` 端点与前端无变更。

## 验证记录

- `npx pnpm build` 四包全量构建通过；`npx pnpm test` 服务端 **153/153**、Web **20/20**。
- **`.doc` 真实读取**：`追加财产线索清单.doc` 经 `readLegacyWord` 读出 **662 字**。
- **`.doc` 针对性问答**：问「黄伟俊案件的财产线索清单里写了哪些保全措施」→ 检索命中 `保全材料/追加财产线索清单.doc` 与 `保全材料/附件2：《财产线索清单》（2024供申请人）.doc`，模型读出保全措施（`☑查封、冻结` 已勾选）、保全金额、案号并注明出处。
- **身份证号问答仍正常**：`【3份】民事起诉状（黄伟俊vs王路）.docx` → 给出号码与出处，无门禁文案。
- **实机出站验证**：用本机 `~/.litigation-harness/wechat-channel.json` 的绑定凭据与最近会话 ID，调 `sendText` 把一条**由模型基于起诉状生成的回答**发到微信助理，`已发送: true`；3090 重启后 `bound: true` 保留。

## 新发现的坑或约束

1. `.doc` 是 OLE 二进制，`mammoth` 读不了；macOS `textutil` 可直接输出文本，LibreOffice 转换必须落在 `/tmp` 临时目录并清理，不能写案卷目录。
2. 片段总上限若被前几个高分 docx 填满，`.doc` 即使纳入候选也不会被读到 → 每目录限额要留足（18）。
3. `.doc` 文件不含检索词时 `snippets()` 返回空、不进材料，这是正确行为（没相关信息不塞给模型）；要证明纳入需用文件里真有的内容做针对性提问。

## 未测项与遗留待办

1. **入站实机**：服务重启后 `getupdates` 长轮询需约 35s 才返回，状态会从 `bound` 变 `online`；请用户在微信里回一句，由 `/api/wechat/status` 的 `recentResults` 确认入站与回答。出站已实机验证。
2. **PDF 按用户要求留到以后**：扫描件无文本层，需接 MinerU OCR（严守并发=1、≤20 页 / ≤20MiB 红线）或 pdfjs 文本层。
3. **目录定位依赖检索词命中目录名**：若用户问题不含案件名/当事人名（例如只问「财产线索清单写了什么」），`candidateRoots` 可能定位不到文件夹。下一轮可考虑按最近修改或全部案件目录兜底。
4. 其余 P1/P2（起草真正生成、归档正式入卷、长任务后台化、顶栏状态点等）同 v0.67 交接。

## 实机复测步骤

用户已在微信里收到一条【实机验证】消息（模型基于起诉状的身份证号回答）。请再在微信里发一句自然语言问题，例如「黄伟俊案件的财产线索清单里写了哪些保全措施」，预期先收到受理提示，随后收到基于 `.doc` 材料的回答；再用 `/api/wechat/status` 的 `recentResults` 核对入站记录。

## 版本与发布状态核对（并发竞态遗留）

2026-12-01 只读诊断，未改写任何已推送历史：

- 交接索引、CHANGELOG、README 发布记录三处版本号均为 `v0.68`→`v0.60` 严格降序，完全一致、无重复无缺失；本地 tag `v0.9`–`v0.68` 齐全（`v0.1`–`v0.8` 为历史惯例无 tag），全部 annotated，无重复指向、无孤立 Release。
- **提交历史里 `v0.65` 的两个提交排在 `v0.64` 之前**（版本号小的反而更晚），是并行会话竞态的固化痕迹；这段已推到公开远端，重写需 force push 并协调所有协作者，**不建议改动**，仅在此备注。`HANDOVER_v0.64.md` 已有「版本竞态说明」。
- **发布侧遗留**：`v0.63`–`v0.67` 五个 tag 已推到远端，但 GitHub Releases 最新停在 `v0.62`，`auto-release` workflow（状态 `active`）最近一次 run 也停在 `v0.62` —— 批量推 tag 未触发任何 run。workflow 本身逻辑正确且支持 `workflow_dispatch`；本机无 `gh`、无 `GH_TOKEN`/`GITHUB_TOKEN`，手动 dispatch 暂不可行。
- **本地待推**：`v0.68` 的 2 个提交与 tag 仍在本地（`ahead 2`）。按纪律未擅自推送。
- **本轮清理动作**：给 `auto-release.yml` 加固定 `concurrency` 组（`cancel-in-progress: false`），让批量 tag 触发的多个 run 串行排队，避免并发全量刷新 Release 互相覆盖。
- **后续**：待用户明确指示推送 `v0.68`；单个新 tag 推送预计触发一次 workflow，全量补齐 `v0.63`–`v0.68` 的 Release；推完需核对 GitHub Releases 列表，未触发则如实报告，不谎称已补齐。
