# HANDOVER v0.144（2026-12-19）— 模块 6 统一案卷引用契约：候选与确认版导出复用 case-qa 角标

> **性质**：按用户已同意的第 3 项实施的小步增量。只在模块 6 视图/导出派生标准来源引用，不修改 skill 修订真源、不重建 OCR、不重新封存、不执行真实模型/案卷/WPS 验收。模块 5 `retainer-offline` 原 ZIP 仍未找到，等待用户提供实际路径；模块 7 vendor 参考包保持 v0.143。
> **基线**：`main @ 3bf1d1c`（v0.143）；本轮代码提交见文末，文档提交与 annotated tag `v0.144` 单独记录。

## 一、改动背景

v0.143 用户同意方向 3：模块 6 复用仓内 `doc-deep-read`、`case-qa`、`hearing-preparation`、`build-evidence-bundle` 的来源/覆盖机制，统一来源格式和后续确认事实消费契约。先实施最小且可验证的一环：把 `FactChronologyExcerpt` 的物理页来源统一为 `case-qa`/`hearing-preparation` 使用的可点击角标形式，并透传到确认版导出。

## 二、实现

### 2.1 共享类型

`packages/shared/src/types.ts` 新增 `FactSourceCitation`：

```ts
{
  schema_version: 1,
  document_id: string | null,
  material_id: string,
  page: number | null,          // 来自 PDF 物理页 locator，1-based
  locator: string,              // 原 skill 定位（如 PDF页序 P12）
  block_ids: string[],          // 去重，不新增/改写来源关系
  quote: string,
  verification_status: string,  // 保持 text_read / unresolved 等原口径
  label: string,                // 材料名·P12；去除竖线/换行/方括号防破坏角标
  ref: string | null
}
```

`FactChronologyExcerpt` 增可选 `source_citation?: FactSourceCitation`；它是视图/导出的派生定位，不回写 `excerpts.jsonl` 或已封存修订，不改变 revisionDigest。

### 2.2 纯构造器与防伪规则

新增 `apps/server/src/factSourceCitation.ts`：

- `factPhysicalPage(locator)` 仅识别 `PDF页序 P<n>`，其他形态返回 `null`。
- `buildFactSourceCitation(input)` 仅当存在唯一登记文档 ID 且 locator 可确定物理页时生成：
  `[[ref:<docId>#page=<n>|<材料名>·P<n>]]`
- 缺文档 ID、文档歧义或没有物理页时仍保留 `material_id/locator/block_ids/quote` 等事实，`ref=null`；不编造可点击定位。
- 不更改技能抽取的 Q 原文、人物、事实、关系、reading/verification 状态或证据充分性。

### 2.3 服务接线

- `factChronologyService.ts`：
  - `WorkbenchMeta` 新批次记录 `sourceDocumentId`（取自已登记 `doc.id`，不暴露绝对路径）；
  - 旧批次没有该字段时，按本案 + `sourceSha256` 调用 `listDocumentsWithSha`，仅唯一命中时回填文档 ID；歧义/缺失不生成 ref；
  - `normalizeBatchView` 把派生 `source_citation` 挂到每一条视图 excerpt；`factChronologyGovernance`/签名摘要仍以磁盘原文件计算，不受派生字段影响。
- `factChronologyReviewService.ts` 的确认版 JSON 导出：
  - `excerpts[]` 使用视图同源引用；
  - 新增 `sourceCitationContract`：`schemaVersion=1`、`refSyntax`、`totalExcerpts`、`clickableRefs`、`noRefPolicy`；
  - 仅在已封存且摘要/报告/复核校验通过后导出，Markdown 原文与技能封存报告逐字一致。
- `FactChronologyPanel.tsx`：来源定位区在原文下显示 `案卷引用：[[ref:...]]`，供后续点击联动/复制；未改变待复核、自署复核、封存 gate。

## 三、修改文件

- 修改：`packages/shared/src/types.ts`、`apps/server/src/factChronologyService.ts`、`apps/server/src/factChronologyReviewService.ts`、`apps/web/src/components/FactChronologyPanel.tsx`、`apps/server/src/tests/factChronologyService.test.ts`、`skills/legal-fact-chronology/INTEGRATION.md`。
- 新增：`apps/server/src/factSourceCitation.ts`、`apps/server/src/tests/factSourceCitation.test.ts`、本交接。
- 未改：`factChronologyWorker.ts`、抽取 prompt/验证门禁/数据库迁移、已封存 revision 文件、模块 4/5 代码、vendor 包、上游源技能或市场缓存。

## 四、验证

- 定向：`factSourceCitation.test.ts` 2/2；`factChronologyService.test.ts` 7/7；`factChronologyGovernanceHttp.test.ts` 1/1 → 共 9/9 pass。覆盖：
  - 物理页解析、标签清洗、块 ID 去重；
  - 缺文档/缺物理页 `ref=null`；
  - 候选两摘录分别按 P1/P2 生成文档引用；复核→封存→确认版导出包含同形 `source_citation` 与 `clickableRefs=2`；
  - 既有清单、正文过期、封存完整性、HTTP guard 回归保持。
- 全量：四包 `pnpm build` exit 0；`pnpm test:all` 服务端 **611/611**（新增 2 条纯单测）、Web **117/117**、MCP **4/4**、Python 委托器 **140 OK**、执行计算 **1/1**。
- 未执行：真实 OCR/模型/37 页/律师复核/WPS 等，按既有 v0.142 §六继续留待。

## 五、后续

1. 模块 5 `retainer-offline` ZIP 仍缺实际路径；不将写文书项目包内 35 份衍生模板冒充原 ZIP。
2. 模块 6 下一步可把 `doc-deep-read` 的时间/主体/金额/签章/举证风险作为候选提示字段（须同步 schema/验证/UI），并评估断点续跑；本轮只先统一引用，不虚报已借完所有机制。
3. 模块 7 真实三源与接入仍待安装/许可/设计，vendor 参考包保持不改授权边界。
4. 远端推送需 GitHub 凭据；本地 tag 保留。

## 六、提交入口

- 前序：[v0.143 交接](HANDOVER_v0.143.md) · [v0.142 交接与待补验收](HANDOVER_v0.142.md)
- 本轮代码提交由本地 `git log --oneline` 查 `v0.144 feat`；文档提交含本文件与 annotated tag `v0.144`。
