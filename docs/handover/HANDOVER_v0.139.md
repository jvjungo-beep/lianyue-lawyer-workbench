# HANDOVER v0.139（2026-12-19）— 模块 1 微信法院文书整批多维案件召回、编号确认、上下文联动与同批待办去重

> **性质**：功能修复版本 / 发布；针对微信通道归档法院短信 PDF 时「未匹配案号即放弃搜索、无候选建议、与主 Agent 上下文割裂、同批传票重复待办」的真实痛点完成闭环改造。
> **基线**：`main` @ `688e352`（v0.138）；功能提交为 `647a3bd`（分支 `fix/mod1-wechat-court-archive` fast-forward 合并），随后并入本文档提交并打 annotated tag `v0.139`。

## 一、背景与日志复盘

2026-12-19 21:09–21:15 真实微信归档法院短信（广东高院二审《传票（梁建忠）.pdf》与《传票（深圳市恒丰润房地产开发有限公司）.pdf》，案号 `（2026）粤民终83号`，案由 `股权转让纠纷`）时暴露出 4 个核心问题：

1. **案件检索过浅且无候选建议**：`documentIntake.ts` 的 `matchUniqueCase` 在案号未命中后仅用最长当事人全称匹配案名；企业全称无法命中简称案名，同名多案直接报 `ambiguous` 并丢弃全部候选，导致仅提示「未匹配到案件号」。
2. **待归档状态机与 `dsh` 主 Agent 割裂**：用户回复自然语言找案（如「你自己找找，就是梁建忠vs山湖海案件」）或直接回复案件名（未带「归档到」前缀）时漏给 `dsh`，而 `dsh` 缺失当前待归档文书上下文，误判为「查案卷字段」。
3. **不支持指代消解与口语尾缀**：上一轮刚锁定案件后，用户回复「你把刚才收到的传票放到这个项目文件夹里去」无法解析「这个项目」，被迫重复完整案名。
4. **同批传票重复待办**：两份同案号传票因空格差异（`粤民终 83 号` vs `粤民终83号`）且按单文件生成 `operationId`，产生了 4 条重复待办。

## 二、本轮完成内容（仅限模块 1：`wechatChannel`）

1. **新增多维案件召回与评分器** `apps/server/src/wechatChannel/courtCaseMatcher.ts`：
   - 特征提取：`cleanCaseNumberDisplay`（去除案号多余空白）、`extractCompanyShortName`（剥离行政区划前缀与企业后缀提取核心字号，过滤纯泛行业词与行政区划名）、`extractPartyTokenGroups`、`extractCausesOfAction`。
   - 两级检索漏斗 `recallCasesForCourtBatch`（严格只读、零 OCR/视觉、保留非精确案号不自动直写红线）：
     - **L1 精确核验**：台账案号精确命中，或对当事人召回 Top 5 候选调用 `caseNumberIndex.ts:verifyCaseNumbersOnDisk`（本地 `'preview'` 策略）核验卷内已有文书案号。
     - **L2 整批多维打分**：合并同批所有 PDF 的当事人全称/企业字号简称、案由、法院与路径目录，按多维加权评分（含跨当事人协同加分与案由精确/相近加分）输出 Top 5 候选案件与可读命中理由。
2. **升级整批归档决策与上下文联动** `apps/server/src/wechatChannel/courtArchive.ts`、`store.ts`、`agentRuntime.ts`、`service.ts`：
   - `finalizeCourtIntakeBatch` 在未精确命中案号时自动执行整批多维召回，将 Top 5 候选存入 `batch.candidateCases`，并在微信询问中输出编号候选清单与命中依据。
   - `handlePendingCourtIntakeReply` 新增：
     - **编号快捷归档**：回复 `1` / `归档到1` / `选1` / `第1个` 直接归档对应候选案；
     - **直接回复案件名/案号**：唯一命中台账案件时无需强制输入「归档到」前缀；
     - **指代消解**：通过 `rememberWechatFocusedCase` / `getRecentWechatFocusedCase`（15 分钟有效，仅存本机私有状态 `wechat-channel.json`）解析「放到这个项目文件夹里去」「归档到这个案子」等指代；
     - **口语尾缀清洗**：`caseKeywordOf` 支持句中前缀与自动剥离「这个文件夹」「文件夹里去」等尾缀。
   - `formatPendingCourtContextForAgent` + `agentRuntime.ts`：将当前待归档法院文书（文件名、案号、当事人、候选案件）注入 `dsh` 主 Agent 提示，避免主 Agent 误判为「查单一字段」；`service.ts` 在主 Agent/指令锁定唯一案件后自动写入 `lastFocusedCases`（解绑时清空）。
3. **同批传票待办幂等去重与案号归一化** `apps/server/src/wechatChannel/documentIntake.ts`、`courtArchive.ts`：
   - 抽取结果统一执行 `cleanCaseNumberDisplay`；
   - 带 `batchId` 的同批文书按 `wechat-batch:${batchId}:${normalizedCaseNo || docType}` 生成 `operationId`（含未立项待办与归档转案件待办），同批多份同案号传票幂等去重为 1 条开庭待办 + 1 条处理待办。

## 三、修改文件清单

**生产代码**：
- `apps/server/src/wechatChannel/courtCaseMatcher.ts`（新增）
- `apps/server/src/wechatChannel/store.ts`
- `apps/server/src/wechatChannel/documentIntake.ts`
- `apps/server/src/wechatChannel/courtArchive.ts`
- `apps/server/src/wechatChannel/agentRuntime.ts`
- `apps/server/src/wechatChannel/service.ts`

**测试**：
- `apps/server/src/tests/wechatCourtCaseRecall.test.ts`（新增 5 项测试，覆盖特征提取、多维召回排序、编号快捷归档、主 Agent 上下文注入、直接回复案名/指代消解/口语尾缀及同批传票待办去重）

**文档**：
- 新增本文件；同步更新 `docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 四、新增/变更接口与数据边界

- `WechatChannelState` 新增可选字段 `lastFocusedCases`；`PendingCourtIntakeBatch` 新增可选字段 `candidateCases`；`PendingCourtIntakeItem` 新增可选字段 `parties`/`court`/`causeOfAction`；全部仅存本机私有目录 `~/.litigation-harness/wechat-channel.json`（权限 `0600`），严禁写入坚果云。
- 卷内案号核验复用 `caseNumberIndex.ts` 的只读 `'preview'` 策略，零 OCR/视觉外呼，符合 C1 与坚果云防冲突红线。
- 无数据库表结构变更，无共享类型破坏性修改。

## 五、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 四包构建 `pnpm build` | **exit 0**（shared / legal-mcp / server / web） |
| 服务端全量（macOS） | **589/589 pass / 0 fail / 0 skipped**（含新增 5 项 + 既有 43 项微信测试全绿） |
| Web 全量 | **117/117 pass / 0 fail** |
| Legal MCP | **4/4 pass / 0 fail** |
| Python 委托生成器 + 执行计算表 | **140/140 OK + 1/1 pass** |
| 本地 3090 服务重启核验 | 见本次发布交付核验结果 |

**未测项**：
- 未在真实手机微信 iLink 长轮询端到端发真实短信实测（均以离线夹具与真实日志场景复现单测覆盖）；
- 未在 Windows 实跑（本次改动均为跨平台纯 Node/TS 逻辑，未新增平台特有系统调用）。

## 六、遗留与下一步

- `feat/mod3-team-work-logs` 分支保留原状未改动；如需在双机工作日志分支中同步本次微信归档改进，可在该分支执行 `git merge main`。
- 后续若需在微信候选归档时一并展示目标案件下的建议子目录预览，可在 `finalizeCourtIntakeBatch` 中按需对 Top 1 候选补充只读目录提示。
