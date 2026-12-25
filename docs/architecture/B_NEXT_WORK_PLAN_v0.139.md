# B 端下一阶段实施计划（v0.139，2026-12-18）

> 基线：`main @ 688e352`（v0.138，origin/main 同步）；仓库工作树显示的 666 个 modified 仅为 CRLF 换行差异，无实质未提交改动。
> 本清单只列**现在不等决定就能动**的 B 端工作（模块 4/5/6/7）；每项写清「改哪里 → 怎么改 → 怎么验收」。共享文件（`docParser.ts`、`documentAccess.ts`、`packages/shared` 等）按最小增量先与 A 对齐。

## 0. 口径（已由用户确认 / 仍待确认）

- [x] **OCR 全部走工作台已内置 PRO 4000**：不新增 OCR 供应商、不采用 skill 自带 PaddleOCR。事实提炼与“低质量文本层重识别”共用 `mineruClient.parsePdfWithMineru()`（网关 /v1/tasks；一页一任务；mineruQueue 并发 1；单任务 20 页/20MiB；现有 `getOcrGatewayApiKey()` 与 `allowCloudModels`）。
- [x] **D-D3：合同审查必须有真实修订痕迹**（Word Track Changes + 批注），不接受只给“清洁修订版/意见表”。工作台已内置 `skills/contract-review-3.4.1`，其描述支持生成“带修订痕迹的 Word 副本”；先验证其输出再接线。
- [x] **D-D4（临时项目转正规则，已确认采用推荐规则）**：不自动建案；转正时二次确认，让律师选择「关联已有案件」或「新建/归入常年顾问容器」，审查记录与文件随案件带过去。口径说明见 §5；`temp_projects`/转正接口和 UI 可按此口径实施。
- [ ] D-D6（模块 7 样板/字段清单）、P0-5（模块 5 模板缺口）仍待律师提供；本轮评估的写文书 zip 只能作为**借鉴/评估**，不能替代 D-D6 确认。

---

## 1. P0-A｜B1 画像候选收尾验收（小，先做）

- [ ] **B1-1 真实环境冒烟**：用临时 `CASE_STORAGE_ROOT` + 合成/脱敏案卷（禁止真实案卷入库；可复用验证工作台 OCR 输出文本作为案卷文本），跑一次：
  `真实模型抽取 → 候选列表 → 采纳 / 驳回 / 恢复 → 手填冲突 409 → 重启后 fieldManualEdits 仍在`。
  验收：每步有记录/截图，手填字段未被自动覆盖；无 key、真实案卷、DB 文件进入 repo。
- [ ] **B1-2 macOS 门禁**：在 macOS 跑 `pnpm build`、服务端全量测试、Web 全量测试；记录结果与 v0.138（Windows 584 tests）差异，修复由 macOS/CRLF 引起的问题。
- 涉及文件：无功能改动（只测试/记录）；如需补冒烟脚本，放 `scripts/` 或测试目录，不碰生产逻辑。
- 说明：v0.138 的门禁只在 Windows 实跑；B1 的“真实模型手工冒烟”是 v0.138 交接里明确留的 B 端唯一 B1 收尾项。

---

## 2. P0-B｜模块 6：事实提炼接入工作台（本次验证过的路径）

> 参照：`legal-fact-chronology` zip（已验证 37 页 -> 175 块 -> 54 事实；见 `/Users/zhou/Downloads/legal-fact-validation-20261218/VALIDATION_REPORT_WORKBENCH_OCR_FULL.md`）。
> 已定路线：**先采用 skill 的 Q/F/P/R + 覆盖账 + 修订封存契约作为模块 6 事实底稿**；不要先重写一套 CaseFactSheet 数据层。

### B-2.1 把 skill 纳入仓库（可独立做）
- [ ] 将 `legal-fact-chronology` 放入 `skills/legal-fact-chronology/`（仅保留运行所需：SKILL.md、references、schemas、core、scripts；tests 可按需带；**不要带 cache/pyc**；先确认来源/许可能随仓库分发）。
- [ ] 为它补一份工作台接入说明（放 `docs/architecture/` 或 `skills/legal-fact-chronology/INTEGRATION.md`）：调用入口、案件目录、数据不出本机、不写坚果云、不写 repo、不要求用户手工写 schema。
- 验收：不依赖该 zip 的临时路径即可运行；`python3 scripts/validate_facts.py --revision ...` 可从仓库路径执行。

### B-2.2 OCR：复用 PRO 4000，补“低质量文本层 → 强制 OCR”的显式入口
- [ ] 不改 OCR 协议/队列；新增一个事实提炼专用 OCR 调用：`parseDocumentForUse('ocr', { … , forceMineru: true })`（或等价 helper）调用现有 `docParser.parseDocumentFile` → `parsePdfWithMineru()`。
- [ ] 在 `documentAccess.ts` 增加/使用一个明确用途（如 `forceOcrForExtraction` 或直接沿用 `'ocr'`）：**仅事实提炼/显式 OCR 按钮可触发外呼**；`preview`/`register`/`reparsePreview` 仍保持零 OCR/视觉红线，不受影响。
- [ ] 在 `docParser.ts` 增加/调用质量判定 helper（或独立 `ocrQuality.ts`），至少能识别：
  - 像本次旧 OCR 层这种“可打印字符很多但语义乱码/日期格式碎裂”的文本层；
  - 无文字层 / `avgChars < 45` 已有逻辑保持；
  - 规则无法确定时，**事实提炼入口默认强制 PRO 4000 OCR**（用户已确认该通道）。
- [ ] 该 helper 输出逐页 Markdown，拼成带 `<!-- ===== PDF页序 Pn ===== -->` 锚点的 `effective_text.md`（不要直接用 PDF 旧文本层做事实输入）。大文件沿用 `parsePdfWithMineru` 的逐页切分/限制；不要绕过 `mineruQueue` 并发 1。
- 验收：以本次真实 PDF 跑：旧文本层不再直接进入事实输入；得到 37 页带锚点 OCR；失败/超时/密钥缺失有明确错误且不写伪成功；`preview`/`register` 的外呼计数仍为 0（加单测）。
- 共享文件：`docParser.ts`/`documentAccess.ts` 是共享层，需 A 复核最小增量；`mineruClient.ts` 预计无需改协议。

### B-2.3 OCR → skill 适配器（先做可测的 server-side 服务，不做 UI）
- [ ] 新建 `apps/server/src/factChronologyService.ts`（模块 6 专属，B 写域）：
  - 建/选 skill case、batch（每份原件/每次补充独立 batch）；
  - 调用 B-2.2 得到 OCR 文本 → 写临时 `effective_text.md` → 调 skill 的 `stage_runner.py import-text`（Python 进程用现有 `pythonRuntime.ts` 的既有运行时，注意 Windows/macOS 路径与 UTF-8 输出）；
  - 把 skill 案件目录放**本机非坚果云**目录（建议 `CASE_STORAGE_ROOT/.litigation_index/fact-chronology/<caseId>/`，不得写进保险库同步目录）。
- [ ] 替换我们验证时用的 `workbench_ocr_bridge.py`：生产路径直接用 TS 的 `parsePdfWithMineru`（同一 key/队列/代理策略），Python 只负责 skill 的 prepare/import/validate/render/finalize；不要再造第二套 HTTP 客户端。
- [ ] 新增测试 `apps/server/src/tests/factChronologyService.test.ts`：mock OCR 1–2 页短文本，断言页锚点、material/effective_text 摘要、`validate_facts.py` 退出 0（用合成数据，不真实案卷）。
- 验收：从一条输入 PDF 到产生合法 `work/revisions/r000001/{materials,blocks,coverage}` 全本地可重跑；原 PDF 只读不变。

### B-2.4 抽取 worker（skill 没有自动模型抽取；B 必须补）
- [ ] 用现有模型通道（同 `modelProvider.ts`，不新增 provider）做一个模块 6 抽取 worker：输入 `blocks.jsonl`（+材料类型/页定位），按 `legal-fact-chronology` 契约产出 `excerpts.jsonl/persons.json/facts.jsonl/relations.jsonl/coverage.json`；先跑 `validate_facts.py`，错误反馈重试。
- [ ] 关键约束：仍遵守 `skills/legal-fact-chronology/references/extraction-rules.md` 的分类/归属；`statement_made` 必须保留陈述者；不按昵称合并人物；不得把聊天/收据的断言升级为底层事实。可继续用“AI 整理者 + 律师复核”模式，但 UI 必须标出 `text_read` 与 `original_checked` 区别。
- [ ] 模型不可用/隐私模式关闭时不发起外呼，返回 `blocked`；不把部分结果标 verified。
- 验收：用工作台 OCR 后的那 37 页（脱敏/临时库）跑一次端到端；产出 54 条级别的 Q/F/P/R；`validate_facts.py` 0 errors；保留 `partial` 警告供复核。

### B-2.5 存储与 API/UI 最小面
- [ ] 先定最小读取 API（B 写 `routes/caseAnalysis.ts` 或新建 `routes/facts.ts`，A 在 `index.ts` 注册按现有 seam）：`GET /api/cases/:caseId/fact-chronology` 返回 `chronology.json`（events/persons/status/warnings）与 revision 元数据；不暴露密钥/内部路径。
- [ ] **存储建议（先不改 DB）**：skill 的 JSON/JSONL 修订目录作为事实底稿真源，`chronology.json` 作为确定性投影；是否再把 confirmed 事实投影进 `case_facts` SQLite（0003）等 UI 需要时再讨论。如决定建表，再按 NOW-2 设计另开 0003 迁移，不要两套真源并行写。
- [ ] UI（后续）：事实列表/时间轴/人物候选/“待核事项”标签/来源定位（按页+block）；明确显示 `partial`，在律师确认前不提供“已确认事实”导出。

---

## 3. P0-C｜模块 4 合同审查：D-D3 已明确（真修订痕迹）

> 不再做 D-D3 方案选择；MVP 必须包含 Word 真实修订痕迹；清洁版可以作为附带件，不能替代真修订版。D-D4 已确认（不自动建案，转正二次确认后关联已有案件或新建/归入常年顾问容器），`temp_projects` 与转正接口/UI 按该口径一并做。

- [ ] **M4-1 先验证现有 skill 输出**（无新表、最快）：
  - 用 `skills/contract-review-3.4.1` 对一份合成合同生成“带修订痕迹的 DOCX”，解包 XML 断言存在 `w:ins`/`w:del` / 批注 `comments`；再用 Word/兼容方式确认修订可接受/拒绝，确认输出不是只有“清洁版”或 Markdown 建议。
  - 记入测试目录（合成合同 fixture），不要把真实合同入库。
- [ ] **M4-2 合同审查服务层**：在 `apps/server/src/modules/contractReview/` + 新 `contractReviewService.ts` 封装 skill 调用与结果登记：记录原件 hash、审查立场（甲方/乙方）、模式、输出路径（原始只读、修订版、清洁版）、`docx_redliner` 写回/跳过项；禁止覆盖原合同。
- [ ] **M4-3 路由**：填充 `apps/server/src/routes/contractReview.ts` 的注册入口（B 写域）；接口至少：发起审查/获取结果/下载修订版和清洁版/列出历史；非 GET 沿用现有 local API guard。
- [ ] **M4-4 数据层**：新增迁移 `0004_contract_review.sql`：`contract_reviews`（id、原/修订文件元数据、状态、时间）与按已确认 D-D4 规则的 `temp_projects`（临时项目，不写 `cases` 表）+ 转正关联字段/接口。
- [ ] **M4-5 前端最小 UI**：合同审查独立板块（模块 4 的 B 写域）→ 选合同/立场 → 调 skill → 展示审查意见 + 下载带修订痕迹的 DOCX（必要时附清洁版）；校验无法生成真修订版时明确失败，不能静默降级为意见表。
- 验收：合成合同的真实修订 DOCX 内含 w:ins/w:del/批注；原件 sha256 不变；源 skill 只读；`pnpm build` + 新测试绿。
- 需 A 确认：`routes/contractReview.ts` 注册入口与 `api.ts` 聚合的最小接线（若已允许 B 按模块写域直改则无需新增）。

---

## 4. P1｜模块 5：模板留痕迁 SQLite（不依赖新决策）

- [ ] **M5-1 迁移 `0002_template_governance.sql`**：按已预约编号 `0002`（当前 `migrations/` 只有 0001）新增模板生成留痕/治理表；先读旧 JSON 兼容字段，保证旧读取路径能迁移。
- [ ] **M5-2 服务层改造**：`apps/server/src/templateRegistry.ts` 现在写入 `.litigation_index/template-generations/*.json`，改为 SQLite 写入（保留 JSON 只读兼容/导出可选）；`apps/server/src/routes/templates.ts` 的 GET 响应保持字段兼容。
- [ ] **M5-3 测试**：迁移空库/存量库/回滚幂等；模板生成写入→读回→旧数据回填；`dbMigrations` 的 `VACUUM INTO` 备份与 `VACUUM` 测试沿用现有测试风格。
- [ ] 之后：真机模板治理验收（生成、查询、留痕字段完整）。
- 验收：新写入只进 SQLite（本地私有库，不进坚果云）；旧 JSON 可迁移且不丢记录；服务端全量测试通过。

---

## 5. 已确认口径 / 仍待律师给材料的事项

- **D-D4 已确认口径**：模块 4 的“临时项目”是**还没有正式立案/还没有建案件档案时，先放一次合同审查的工作容器**（不算 `cases` 里的诉讼案件，也不进主案件列表）。“转正”=这份合同审查后来需要走正式案件流程（诉讼/常年顾问）时，把它接到正式案件上。已采用规则：**不自动建案**；弹二次确认，让律师在「关联已有案件」或「新建/归入常年顾问容器」二选一，审查记录与文件随案件带过去。实现范围：M4-4 的 `temp_projects` 表、转正接口与 UI 一并按此口径做。
- **D-D6**：模块 7 所需的律师函、财产保全申请书、延期/异议等格式样板/字段清单，仍待律师提供；确认后才制作模板。
- **P0-5**：模块 5 模板缺口（风险告知书、电子送达地址确认书、常法配套材料等）待律师确认。
- 可选：是否还要“刑事阅卷 pause”；绿色包/`dist-portable/0.133` 清理（需二次确认）；历史 tag v0.131–0.136 是否补打。

---

## 6. 建议执行顺序 / 每步完成定义

1. **B1-1/B1-2**（1 天内）→ 解除 v0.138 唯一明确遗留。
2. **B-2.1 + B-2.2**（skill 入库 + PRO 4000 强制 OCR 适配/质量路由）→ 这是模块 6 事实底座的地基。
3. **B-2.3 → B-2.4 → B-2.5**（适配器 → 抽取 worker → 最小读取/UI）。
4. **M4-1 → M4-2/M4-3 → M4-4/M4-5**（D-D3、D-D4 均已明确，可完整实施）。
5. **M5-1..3**（模块 5 留痕迁表）。
6. 等 D-D6 / P0-5 后再做模块 7 模板与模块 5 补模板。

> 每一步：从最新 main 开分支；功能改动按仓库规则 build、测试、更新交接与 changelog；共享文件（`docParser.ts`/`documentAccess.ts`/`index.ts`/`api.ts`/`packages/shared`）先与 A 确认最小 seam；不把真实案卷、API key、DB/WAL 入库。
