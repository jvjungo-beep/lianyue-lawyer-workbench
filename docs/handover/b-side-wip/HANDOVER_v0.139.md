# HANDOVER v0.139（2026-12-18）— B 端下一阶段实施计划、D-D3/D-D4 口径确认与写文书项目 zip 评估

> **性质**：工作规划与交接（**仅文档**，未改生产代码/数据库/API；无运行时变更，未重启 3090）。本轮按用户「同意，按你的建议走。先做 md 计划，然后按照惯例形成 handover 文档」执行。
> **基线**：`main @ 688e352`（v0.138；origin/main 同步）；本版新增计划/评估文档与交接文档，并打 annotated tag `v0.139`。

## 一、背景与决定

1. **工作台 OCR 验证结论（2026-12-18 本机验证，资产不入库）**：
   - 用工作区 Excel 中密钥接通工作台内置 PRO 4000 OCR 网关（协议同 `apps/server/src/mineruClient.ts`；逐页提交、mineruQueue 并发 1；密钥不写入仓库/日志）。
   - 固邦包装材料案证据 PDF（37 页，SHA-256 `ad3e5742…ab7dc41b`）旧文本层严重乱码：旧层仅 9/37 页可用、41 个 unreadable 块；经工作台 OCR 后 37/37 页可用（175 个内容块）。导入 `legal-fact-chronology` 后重新提取，最终 54 条事实、46 条原文摘录、9 个人物（其中 4 个微信相关候选）、0 errors、7 warnings（3 时间待核 + 4 候选人物身份待核），状态 `partial`（门禁 exit 0）。
   - 关键路径：用现有 `parsePdfWithMineru` 协议出逐页 Markdown → 拼成带 `<!-- ===== PDF页序 Pn ===== -->` 锚点的 `effective_text` → `stage_runner.py import-text` 覆盖旧文本层 → skill `validate/render/review/finalize` → 全案归并。skill 自身没有模型抽取代码：Q/F/P/R 由 AI 按规则生成，机器门禁只校验结构/来源/摘要，不证明阅读正确；仍需律师复核。
   - 详细报告：`/Users/zhou/Downloads/legal-fact-validation-20261218/VALIDATION_REPORT_WORKBENCH_OCR_FULL.md`（工作区外本机验证资产；不进仓库）。

2. **用户确认的口径**：
   - **OCR**：事实提炼与低质量文本层重识别**全部走工作台已内置 PRO 4000**，不新增 OCR 供应商、不接 skill 自带 PaddleOCR。复用 `mineruClient.parsePdfWithMineru()` / `docParser.parseDocumentFile`；`preview/register/reparsePreview` 仍保持零 OCR/视觉红线。
   - **D-D3 合同审查**：**必须有真实修订痕迹**（Word Track Changes `w:ins`/`w:del` + 批注），只给清洁版/意见表不算完成。工作台已有 `skills/contract-review-3.4.1`，先验证其输出再接线。
   - **D-D4 临时项目转正规则（采纳推荐规则）**：临时项目 = 正式立案/建案件档案前，承载一次合同审查的工作容器，不写 `cases` 表；“转正” = 该审查后续进入正式案件流程时如何接上正式案件。规则：**不自动建案**；弹二次确认，律师选择「关联已有案件」或「新建/归入常年顾问容器」，审查记录与文件随案件带过去。`temp_projects` 表、转正接口与 UI 可按此口径实施。
   - 仍待律师/用户：D-D6（模块 7 样板与字段清单，尤其律师函）、P0-5（模块 5 模板缺口）、可选刑事阅卷 pause、绿色包/清理/历史 tag 补打。

3. **写文书项目 zip 评估结论（仅评估，未引入代码/模板）**：
   - 对象 `写文书项目.zip` 内 `element-complaint-pipeline` **1.12.0**（element-complaint-filler 1.4.4 / humanizer 1.0.0 / KAI 5.9.4 只读源；67 份官方要素式模板 + 35 份 retainer 模板 + 6 个高频适配器；9 组测试；17 份 handover）。
   - 值得借鉴：三源单向交接 `handoff.json`、模板保真填充（不删栏、不覆盖原模板）、受保护符号零变化、证据化质量门禁（引用/证据编号/金额/日期）、法律术语锁与语义不变复核、最终原子回执、case-pack 多文书与回滚。
   - 不能直接整包接入：强依赖 zip 外/工作台没有的 KAI/humanizer/element-filler 三源；无律师函模板（不能替代 D-D6）；无 DB/API/UI；模板/来源许可待确认；本机 macOS 试跑 9 组测试 7 组 PASS、2 组因测试硬编码 Windows 路径失败（业务逻辑未失败）；017 handover 自述还有若干 P2 未做。建议只借模式与适配器/模板资产（律师确认后），以已有模板（如 A1 财产保全申请书）做模块 7 单条垂直 MVP。

## 二、本轮完成内容

1. 新增 `docs/architecture/B_NEXT_WORK_PLAN_v0.139.md`：B 端下一阶段实施计划（P0-A B1 验收、P0-B 模块 6 事实提炼接入 PRO 4000 OCR / skill / worker / API UI、P0-C 模块 4 真实修订痕迹、P1 模块 5 模板留痕迁 SQLite；D-D4 已确认口径），每项写明改哪里/怎么改/验收。
2. 新增 `docs/architecture/DRAFTING_MODULE7_ZIP_EVALUATION_v0.139.md`：写文书项目 zip 的结构、实测、与模块 7 的匹配度、可借鉴点、风险和建议路线。
3. 本交接文档 + 版本记录（`docs/handover/README.md`、`README.md`、`CHANGELOG.md`、`AGENTS.md` 最新入口）同步到 v0.139。

**本轮不改**：任何 `apps/`、`packages/`、`skills/` 生产代码，无新接口/新迁移/新依赖，无数据库或 3090 服务变更。计划中的代码实施留待后续按计划逐项提交。

## 三、修改文件清单

- 新增：`docs/architecture/B_NEXT_WORK_PLAN_v0.139.md`
- 新增：`docs/architecture/DRAFTING_MODULE7_ZIP_EVALUATION_v0.139.md`
- 新增：`docs/handover/HANDOVER_v0.139.md`（本文档）
- 更新：`docs/handover/README.md`、`README.md`、`CHANGELOG.md`、`AGENTS.md`
- 未改：`apps/`、`packages/`、`skills/`、`apps/server/migrations/`、`package.json`。

## 四、新增/变更接口与数据边界

- 无新增/变更接口、数据表或迁移；无新依赖。
- 仅确认后续口径：OCR 全走工作台 PRO 4000（复用 `mineruClient`）；D-D3 真修订痕迹；D-D4 不自动建案、二次确认选关联已有案件或新建/归入常年顾问容器。
- 事实底稿的临时验证资产（含真实案卷 OCR 文本、54 条事实）仅保留在 `/Users/zhou/Downloads/legal-fact-validation-*` 本机验证目录，**未入库、未写入坚果云**；工作区 Excel 中密钥未写进报告/日志/仓库。

## 五、验证与测试（本轮）

- 本轮仅文档变更，无生产代码构建/测试/3090 重启；`pnpm build` 与 3090 未运行（无运行时改动）。
- 评估 zip 实际测试：解压至 `/tmp/wenshu-extract`，用 bundled Python 3.12.14 运行 `tests/run_all_tests.py`：7/9 组 PASS；`test_closure.py`、`test_runner_contract.py` 因测试硬编码 `D:\work station\station2\写文书项目\...` 在 macOS 路径不存在而失败（非业务逻辑断言失败）。
- 前序验证（外部本机记录，非本轮）：`legal-fact-chronology` + 工作台 OCR 的最终批 54 事实/46 摘录/9 人物/175 块，0 errors、7 warnings、`partial`、门禁 exit 0；详见上文报告路径。

## 六、遗留问题与下一步

- **立即按计划执行顺序**：
  1. **B1-1/B1-2**：B1 真实模型手工冒烟 + macOS 门禁（v0.138 唯一明确遗留）。
  2. **B-2.1 → B-2.2 → B-2.3 → B-2.4 → B-2.5**：skill 入库 → PRO 4000 OCR 强制入口/质量判定 → OCR → skill 适配服务 → 抽取 worker → 最小 API/UI；存储先建议 skill JSON/JSONL 修订目录为真源，0003 `case_facts` 暂缓。
  3. **M4-1 → M4-5**：先验证 `contract-review-3.4.1` 输出确含 `w:ins/w:del`/批注，再服务层、路由、0004 `contract_reviews` 表（`temp_projects`/转正按已确认 D-D4 口径一并做）、最小 UI。
  4. **M5-1..3**：`0002_template_governance.sql` 模板留痕迁 SQLite。
  5. 等 D-D6 / P0-5 的律师样板/确认后做模块 7 模板与模块 5 补模板；模块 7 借鉴写文书项目 zip 的 handoff/门禁/适配器思想，不整包引入。
- 未做/未决：D-D6、P0-5、刑事阅卷 pause、绿色包重建、`dist-portable/0.133` 清理（需用户二次确认）、历史 tag v0.131–v0.136 补打；工作区 Excel 中密钥不随交付物保存。
- 共享层文件（`docParser.ts`/`documentAccess.ts`/`packages/shared`/`index.ts`/`api.ts`）按最小增量先与 A 对齐。

## 七、提交与入口

- 本版提交：`v0.139 docs: B 端下一阶段实施计划与写文书项目评估` + 本文档/版本记录提交；annotated tag `v0.139`；推送 `origin main --tags`（若网络失败见提交记录，不将本地提交表述为已同步）。
- 入口：[docs/handover/README.md](README.md) · [B 端下一阶段实施计划](../../architecture/B_NEXT_WORK_PLAN_v0.139.md) · [写文书项目 zip 评估](../../architecture/DRAFTING_MODULE7_ZIP_EVALUATION_v0.139.md) · [v0.138 交接](../HANDOVER_v0.138.md)

