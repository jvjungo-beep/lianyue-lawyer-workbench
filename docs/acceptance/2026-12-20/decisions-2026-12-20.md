# 阶段 2/3 口径拍板落地记录（DEC-01/04/05/11/12/31/32/33/34/36，2026-12-20 WIP）

> 依据：用户在会话中回复“按你的建议做”，批准以下 10 项的推荐口径（DEC-04 选 B，其余选 A）。全部只改本地 WIP 分支 `wip/b-side-v0.139-v0.147`；**未合并 main、未推送、未打正式 tag、未重启 3090**。
> 前置：阶段 1 产物 `dc9a9b5`、G-08 `f776496`、P0-5《诉讼风险告知书》模板 `958e6b8`；本批在其上继续提交。

## 逐项落实

| 决策 | 批准口径 | 本批实际改动 |
| :--- | :--- | :--- |
| **DEC-01** | A 冻结新增功能直到真实验收 | 仅流程记录，无代码；继续只做缺陷/测试/文档/获批口径落地；不新增功能、路由、迁移、依赖或外部技能。此前用户明确确认的《诉讼风险告知书》模板已单独落地，不视为新增功能扩张。 |
| **DEC-04** | B 微信主 Agent 技能改白名单 | `apps/server/src/dshBridge.ts`：新增 `WECHAT_VERIFIED_SKILL_NAMES = ['wechat-case-evidence','wechat-court-document','wechat-team-todo']`（当前微信运行时实际引用的三个专用技能）；`buildWechatPatchYaml` 改为只把这些技能目录 + `localSkillDirs` 写入 `customSkillDirs`，不再注入整个 `skills/`；`legal-fact-chronology`、`contract-review` 等未列入不暴露。`wechatAgentRuntime.test.ts` 断言白名单在、未验收/非微信技能不在。**未做真实微信模型冒烟/发现测试**。 |
| **DEC-05** | A 仅内部使用，不对外分发 | `skills/legal-fact-chronology/VENDORED.md` 与 `apps/server/vendor/element-complaint-pipeline/VENDORED.md` 明确“仅本所内部使用/参考、不对外分发；便携包/对外镜像/客户交付不得包含，需另行授权或剔除”；保留上游署名/NOTICE，不删文件。未对外发送任何包。 |
| **DEC-11** | A 永久只做 full-fix，partial 仅历史回读 | 行为无变化（原 400 `CONTRACT_PARTIAL_MODE_UNAVAILABLE` 与“不建临时项目”测试保留）；`ContractReviewView.tsx` 将写回模式说明固定为唯一 full-fix 并要求律师人工处理 skipped；历史 `partial` 显示为“partial（历史模式，仅回读）”。 |
| **DEC-12** | A full-fix 下 skipped 明确展示 + 律师人工处理 | `ContractReviewView.tsx` 在结果主区域新增 amber 提示“有 N 项未自动执行或转人工，需律师逐条人工处理，不代表全部修订已完成”，展开标题加同样说明；`contractReviewService.test.ts` 增加断言：响应保留 `skipped` 数组、`skipped_json` 持久化。不改 D-D3 门禁、不要求 0 skipped。 |
| **DEC-31** | A 本机自署，明确标注非身份认证 | `factChronologyReviewService.ts`：确认版 JSON `review` 增加 `attestation: 'self_attested_local'`、`identityVerified: false`；Markdown 导出在封存报告原文前加“复核声明”（复核人/时间/本机自署、不等同账号/执业身份/电子签章认证）；`factChronologyService.test.ts` 断言字段与声明，报告原文保持不变。原复核门槛不变、不建账号体系；UI 原已有自署提示。 |
| **DEC-32** | A 允许 partial 封存/导出，warnings 全程保留 | 行为无变化；新增 `factChronologyService.test.ts` 用例：把候选置为 partial（带待核警告）→ 复核→封存→导出 JSON/Markdown，断言封存状态仍为 partial、导出 JSON 保留非空 `validation.warnings` 且 errors 为空、Markdown 声明保留待核提示；`INTEGRATION.md` 写清口径。UI 原已有 partial/待核提示。 |
| **DEC-33** | A 首版保持单批，不接跨批归并 | 无代码；`skills/legal-fact-chronology/INTEGRATION.md` 更新为 DEC-33 A：仅单批复核/封存/导出，`merge_case_facts.py` 未接线、不提供 API/界面，多批需律师人工对照。 |
| **DEC-34** | A 不建 `0003 case_facts` 投影，用封存确认版 JSON 契约 | 无代码/无迁移；`INTEGRATION.md` 明确 0003 保留、不建 `case_facts`，模块 7 以后只读已封存确认版 JSON（摘要一致）。 |
| **DEC-36** | A 每次重新 OCR，不复用旧 OCR 文本 | 无代码；`INTEGRATION.md` 明确每次提炼重新走 PRO 4000 OCR、`.ocr-cache` 未用于 PDF OCR 缓存、记录 37 页耗时量级。 |

## 验证（自动门禁，隔离临时库）

- `pnpm build`：exit 0（shared / legal-mcp / server / web）。
- `pnpm test:all`：exit 0：服务端 **613/613**、Web **117/117**、MCP **4/4**、Python **141** + Node 1/1、module7 PASS。
- 定向新增/修改测试：`wechatAgentRuntime.test.ts`（白名单）、`factChronologyService.test.ts`（自署声明 + partial 封存导出保 warnings）、`contractReviewService.test.ts`（partial 拒绝与 skipped 持久化）。
- 日志：工作区 `后续需办事项_2026-12-19/DEC落地_日志/decisions-build.log` 与 `decisions-test-all.log`（仓库外）。

## 未做 / 边界

- 未做真实微信模型会话冒烟（DEC-04 白名单是按当前微信运行时 prompt/调用点列出的最小清单；如你/A 还需要给微信额外已验证技能，补入 `WECHAT_VERIFIED_SKILL_NAMES` 即可）。
- 未做真实合同 WPS/Word、真实 37 页新门禁、律师真实复核/封存/导出人工验收（仍需 MAT-02/03/04）。
- 未处理 DEC-13/21/22/35/41/42/43 等后置事项；P0-5 其他缺口仍仅提示。
- 未合并 main、未推送、未打 tag、未重启 3090、未触碰默认库/真实案卷/API Key。
