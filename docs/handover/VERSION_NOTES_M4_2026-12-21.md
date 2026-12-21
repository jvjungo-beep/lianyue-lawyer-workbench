# 模块 4 合同审查 WIP 版本说明（2026-12-21）

> 性质：**未验收 WIP 草稿，不是正式版本**；无正式版本号、未打 tag、未推送、未合并 main、未重启 3090。
> 分支：integration/b-side-on-v0.147；本文生成时 HEAD 为 487f5c2（本交接/版本说明是随后文档提交，最新 HEAD 以 git log -1 为准）。
> 最新状态（2026-12-21 16:29）：用户复核指出**未审查权利义务条款、未审查违约责任条款的可操作性、追加内容位置错误**，这三项**尚未返工**；本轮 6 份审查结果不能称为已验收。

## 一、版本定位

- 这是模块 4（合同审查）的一轮 WIP 加固续作：在 integration/b-side-on-v0.147 上完成了清洁版“接受全部修订”的口径修正与加固、6 份真实公开合同范本的隔离库实跑、以及“合同审查入口”的一次试做（已按用户要求隐藏）。
- 基于远端 v0.147（b566914）的 B 侧整合分支继续开发；**本轮没有拉取、合并、修改远端，没有 push、没有动 tag、没有重启 3090**，只改模块 4。本地 main 仍 688e352；origin/main 引用可能被其它会话推进，不能作为本轮依据。
- 正式版本号、合并 main、tag、3090 重启、是否发布均待用户验收后决定。
- 相关文档：[HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md)；验收材料 docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md、MODULE4_REAL_SAMPLES_REVIEW_BASIS.md 等。

## 二、本版包含的变更（按提交）

| 提交 | 版本内容 |
| :--- | :--- |
| 7330df5 | 清洁版“接受全部修订”复核加固：_word_xml_roots 覆盖所有 WordprocessingML XML part（含 generic Part 的脚注/尾注/glossary），_w_local 命名空间限定，显式移除 delText/delInstrText，补全范围标记与所有 word/*.xml 的批注/修订残留校验；修掉被跟踪删除表格行/单元格时清洁版 F03 误报。技能 tests：test_wps 12/12、test_docx_redliner 22/22。 |
| 7102f6c | 曾按 B 侧设计文档“方案 B”补首页合同审查快捷拖入卡片（TopBar 普通过按钮 + TodayDashboard 卡片 + App initialFile + contractReviewEntry 校验 + 单测）；新增 scripts/acceptance/ui-contract-real-samples.mjs。**此入口随后按用户 15:40 指示隐藏，见 08fd841**。 |
| 41f90af | 记录 6 份公开合同样本实跑与入口验收证据：MODULE4_REAL_SAMPLES_REPORT.md、ui-report、manifest、5 张截图。 |
| 5542d8d | 更正报告远端操作表述。 |
| 08fd841 | 按用户“合同审查的位置暂时不显示出来，这个不是 b 侧定的”纠正：隐藏首页快捷卡片与 TopBar 合同审查按钮；首页只留非可点提示“合同审查功能已就绪；展示入口位置待统一确认，暂不显示。”；保留隐藏验收直链 /?view=contract（App 读 URL query）。新增 hidden check JSON、05/06 截图；报告 §3 更正。 |
| 487f5c2 | 审查思路/16 类判断标准/6 份×52 项命中与写回状态的逐项披露（MODULE4_REAL_SAMPLES_REVIEW_BASIS.md）。 |

具体文件清单：skills/contract-review-3.4.1/scripts/docx_redliner.py、wps_compat.py 与技能测试；apps/web/src/App.tsx、components/TodayDashboard.tsx、components/TopBar.tsx、components/ContractReviewView.tsx、contractReviewEntry.ts/.test.ts；scripts/acceptance/ui-contract-real-samples.mjs、scripts/acceptance/README.md；docs/acceptance/2026-12-21/ 新增报告/清单/截图；docs/handover/ 与 CHANGELOG.md。无新依赖、无新迁移、未改模块 5/6/7。

## 三、当前已实现/已验证（但用户 16:29 复核前）

- **6 份公开范本实跑**：3 份买卖（法律快车 HTML 范本转 DOCX）+ 3 份借款（人民银行公开 PDF 页转 DOCX）；在隔离库（3215，全新 CASE_STORAGE_ROOT）用 Chrome 完成上传 → 修订版/清洁版/底稿 → 下载解包 → 转正。6/6 HTTP 201 succeeded、applied≥1、w:ins≥1/w:del≥1/批注≥1；6/6 清洁版无修订无批注、trackRevisions=0；前 5 份 link 常法案件，L3 new_retainer 新案 businessCategory=retainer。证据见 MODULE4_REAL_SAMPLES_REPORT.md 与 module4-real-samples-ui-report.json。
- **清洁版语义**：修订版继续保留真实 w:ins/w:del、批注和修订跟踪；清洁版在移除批注后接受全部修订（正文/页眉/页脚/脚注/尾注等所有 WordprocessingML XML part），无修订残留。
- **入口**：按用户 15:40 指示已隐藏（contractReviewEntryVisible=false），首页只留提示；/?view=contract 仅作隐藏验收直链。**不要恢复入口，等用户确定位置。**
- **验证（最后一次改代码后）**：pnpm build exit 0；pnpm test:all exit 0：服务端 635/635、Web 124/124（新增 contractReviewEntry 1 条）、MCP 4/4、Python 141、执行计算 1/1、module7 PASS；技能定向 test_wps 12/12、test_docx_redliner 22/22。
- **浏览器**：入口显示版 55/55 检查、console/pageerror=0（旧状态）；入口隐藏后另验提示、入口计数=0、?view=contract 显示 6 条记录、console/pageerror=0（module4-real-samples-entry-hidden-check.json）。6 份均无失败/报错。

## 四、未闭缺陷（16:29 用户复核，必须在下一轮优先修；当前不能算验收通过）

用户原话：**「未审查权利、义务条款，违约责任条款的可操作性，而且填入内容的位置也有问题」**。

1. **权利义务条款没有单独审查**：risk_engine 只有 unilateral_rights 的「甲方/乙方的 有权/可以 出现次数差≥2」人工线索；6 份里只有 L3 触发（manual），S1 明明有「第四条 权利义务」却只碰巧命中其中的免责句，其余 5 份没有权利义务审查结论。需新增独立的权利义务审查项（完整性、对等性、义务可履行性），不能再用关键词替代。
2. **违约责任可操作性没有系统审查**：breach_vague 只按「违约责任」字样+无明确金额等命中 S1/L1/L2/L3，且命中后仍因占位符被 skipped，未形成可操作修订；S2/S3 无「违约责任」条款时也没有“缺失”规则。需按「违约情形 → 责任主体 → 责任方式 → 金额/计算公式 → 起算日 → 上限 → 催告/解除/举证」逐项检查可操作性。
3. **追加内容位置错误（代码 bug）**：docx_redliner.py:448-449 追加条款用 doc.add_paragraph()，无锚点，全部落文末；S1/S2/L3 在签名之后、L1 在签名之后、L2/S3 在文档收尾文字之后。应锚定到“正文最后一条实质条款之后、签名/签署日期/‘以下为签约’之前”。revision_plan append 目前没有 anchor 字段，需要一并补。
4. 其它未决但不阻断：D-D3 append-only 门禁（青岛仲裁委 public docx 模板 sale_06_面料买卖合同.docx 因 w:del=0 HTTP 422 CONTRACT_REDLINE_MISSING，w:ins=2/批注=2）；excessive_exemption 误报「一切责任由甲方承担」；自动判型 4/6=其他协议；6 份合计 34 项 skipped；6 份转存件没有表格/页眉/页脚（结构保留未在本批验证）；Word/WPS 人工验收未做（MAT-02/04）。
5. **样本清理未执行**：见 docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md；/private/tmp/lianyue-m4-real-samples-2026-12-21 与 /private/tmp/lianyue-m4-real-accept-2026-12-21 未删（AGENTS 要求二次确认）；3215 验收临时服务曾重启，验收后需停。已把 6 份带修订痕迹的 DOCX 复制到工作区 合同审查验收_2026-12-21_带修订痕迹/ 供用户查看（不是最终验收件）。

## 五、下一轮接手顺序（建议）

1. 先修 16:29 的三项：新增权利义务审查、违约责任可操作性审查、追加条款插入签名前锚点；补测试。
2. 用同一 6 份样本重跑（隔离库，避免默认库/3090），重新出 redline/clean/report，并更新报告、截图、manifest。
3. 不要把上一轮 6 份修订版当验收件；重跑后再给用户逐项披露。
4. 等用户拍板：入口位置（当前隐藏）、D-D3 是否允许 append-only、excessive_exemption 误报、自动判型。
5. 不可做：push / 合并 main / 动 tag / 重启 3090 / 改动远端；删除待用户二次确认；不能宣称 Word/WPS 验收通过。

## 六、关键文件

- 交接：docs/handover/HANDOVER_M4_2026-12-21.md（§七清洁版加固、§八真实样本实跑、15:40 入口隐藏、§九 16:29 反馈）
- 版本说明：本文件
- 证据：docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md、MODULE4_REAL_SAMPLES_REVIEW_BASIS.md、module4-real-samples-ui-report.json、module4-real-samples-manifest.json、module4-real-samples-entry-hidden-check.json、module4-real-samples-ui/*.png
- 待删清单：docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md
- 走查脚本：scripts/acceptance/ui-contract-real-samples.mjs（入口可见版；当前隐藏入口需改读 /?view=contract）
- 工作区交接：新对话交接_2026-12-20.md 第 20 节及 16:29 反馈补记（如已写）

## 七、方法论检索（2026-12-21 17:23）

- 按用户要求检索并汇总：docs/architecture/CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md（全国律协操作指引、民法典/合同编通则/买卖合同/民间借贷/建工/房屋租赁司法解释、劳动合同法、内控16号指引、实务五标准与合同审核七步曲等，含来源 URL）。
- 该文件是下一轮补“权利义务审查、违约责任可操作性、追加位置”的方法依据，未改代码；不得把清单当作已经执行。
