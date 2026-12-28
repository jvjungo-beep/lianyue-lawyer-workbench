# 模块 7 本地验证记录 · 原 v0.169 模块 7 民间借贷离线试填与 SPEC v0.2 评审稿

2026-12-26，基线 v0.168（8811bf1）。本轮六个独立 Codex 子会话使用 gpt-6.3-astra、中等思考强度。用户要求并行推进 A–F，候选原件仍限离线测试。用户明确要求每次推送到 GitHub 前必须手动确认，本轮仅本地交付。

## 成果与改动文件

- A · docs/acceptance/2026-12-26/module7-element-complaint-virtual-test/ 新增 [ROUND3.md](../acceptance/2026-12-26/module7-element-complaint-virtual-test/ROUND3.md)、03_第三轮虚拟填表.docx，更新 README.md。按虚拟合同分段复算 300 + 248 + 160 元，余额 80000 元，总额 80708 元，6 月 11 日起续计。日期和利率只用于本例。
- B · apps/server/src/modules/drafting/lendingReview.ts、apps/server/src/tests/lendingReview.test.ts。独立纯函数 reviewLending 覆盖条号、份数、代理未知与明确无、单笔放款和还本变动、多来源冲突等。保留原诉请，未接入用户界面。
- C · [执行申请书共用要素](../architecture/MODULE7_EXECUTION_ELEMENTS_v0.1.md)，核对 A/B 原件，32 项内容及 7 个待决问题，未选择正式版本。
- D · [输入和版本记录](../architecture/MODULE7_RECORDS_v0.1.md)，仅设计。E · [SPEC v0.2 评审稿](../architecture/MODULE7_DRAFTING_SPEC_v0.2.md)，保留现行模块契约，未批准、未冻结。
- F · apps/server/src/ 下的 modules/drafting/lendingTrial.ts、routes/drafting.ts、tests/lendingTrial.test.ts、tests/draftingRoutes.test.ts。apps/web/src/ 下的 api/templateCenter.ts、components/drafting/TemplateCenter.tsx、components/drafting/LendingTrial.tsx、components/drafting/lendingTrial.css、lendingTrial.ts、lendingTrial.test.ts。
- 规则和版本记录涉及 AGENTS.md、docs/AI_WORK_DISCIPLINE.md、README.md、CHANGELOG.md、docs/handover/README.md 和本交接。

## 接口与使用

文书起草 → 民间借贷 · 虚拟试填 → 下载虚拟样张 Word。新增 POST `/api/drafting/lending-trial`，仅接受 JSON 整数元 `{"secondPayment":80000,"repaid":50000}`，第二笔为 1 至 80000，已还为 1 至 120000。额外字段或越界返回 400。返回带虚拟测试标记的 DOCX 附件并禁止缓存。固定第一笔 12 万元，约定金额、实付和诉请随虚拟输入联动。与 B 中保留独立原诉请的差异检测分开验证。

模板按 SHA-256 核验。仅在内存生成第二轮无息、两被告样例，不访问真实案卷、模型或 OCR，未改数据库或存储设置。第三轮 Word 是独立人工设定的测试样张，暂不支持在工作台切换或据此进行真实案件起草。

## 验收记录

- pnpm build 最终通过。Vite 有既有大分块及 JSZip 混合导入提示。pnpm test:all 退出 0，服务端 816、前端 285、协同 29、法律 MCP 4、委托 Python 141、执行计算 1，共 1276 项，另有模块 7 全量回归 PASS。首轮生成器测试以全局次数判断相同数字出现位置不准确，已改逐格断言并复测。
- 默认输出重复生成一致，86 格文字与第二轮参考稿一致。第三轮 Word 及实际下载文件均通过 LibreOffice 替代字体六页预览。未验收 Word/WPS 实际分页、法律适用和模板有效性。
- 本机原无 3090 监听。首次 nohup 启动随会话结束退出，改用 macOS 会话任务 local.zhou.module7-169 执行 pnpm start。健康、首页、JS、CSS 均为 HTTP 200。Chrome 实测入口、越界禁用、调整金额、下载、恢复和返回。下载样例 120000 + 70000 − 60000 = 130000 元，核对总述、明细与事实一致。
- 未改首轮临时文件。尚未做持久化、真实案件接入或正式模板生成。后续先评审 v0.2、确认模板版本和许可、处理剩余 12 个问题，正式接入前落实模块 6 已核验事实和模块 5 名册约束。
