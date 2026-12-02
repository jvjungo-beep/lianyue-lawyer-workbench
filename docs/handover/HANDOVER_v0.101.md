# v0.101 修复传票庭期未自动登记与收件箱对话输入框锁死

验收日期为 2026-12-02，基线为 v0.100。用户从法院短信下载梁建忠案二审传票并归档后反馈两个 bug：①「法庭调查」没有登记到首页待办，自动工作流没有贯彻；②归档完成后点收件箱的「对话指导 AI 分拣」输入框无法聚焦、不闪光标。

## 一、Bug 1：传票庭期未登记（两个叠加原因）

真实件复核：两份广东高院传票（案号（2026）粤民终83号，传唤事由「法庭调查」，应到时间 2026 年 12 月 23 日 14:30，第九法庭）归档到康德公司诉梁建忠案后，deadlines 表无任何记录。

1. **抽取规则不认识广东高院传票版式**（主因）：`extractHearing` 的关键词表只有「开庭/庭审时间/到庭时间/传唤时间」，没有传票实际使用的「应到时间」；且日期正则 `20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}` 不容忍 PDF 排版空白（「2026 年 12 月 23 日」数字与年月日之间有空格）。两个条件都不满足 → `hearing=undefined` → 确认清单根本不显示「同时登记开庭」勾选框。用真实传票 PDF 实测复现：`extractHearing` 返回 undefined。
2. **手动确认路径默认不登记**：即使抽出了庭期，手动确认的勾选框默认不勾（`confirmHearing` 初始 undefined），而案号精准自动归档路径默认 `confirmHearing: Boolean(item.hearing)`（v0.50 起的设计：文书明示日期+幂等 operationId 自动登记）。两条路径口径不一致，手动路径"自动工作流"断档。

修复：

- `hearingCandidate.ts`：关键词增加「应到时间/应到日期」；日期计数正则容忍 `\s*` 空白。
- `commandRouter.ts parseDeadlineByRules`：绝对日期与月日正则同步容忍空白（与 v0.83 微信链路"日期校验兼容 PDF 排版空白且仍禁止推算"口径一致；聊天输入不受影响）。
- `GlobalIntakeModal.tsx`：手动确认清单的「同时登记开庭」「同时登记保全到期提醒」默认勾选（有抽取结果时），与自动归档路径同口径；律师手动取消的选择在 AI 调整建议后仍保留（`old?.confirmHearing ?? Boolean(it.hearing)`）。

真实传票验证：修复后两份 PDF 均抽出 `2026-12-23 14:30 开庭`（quote「应到时间 2026 年 12 月 23 日 14:30」）。

**存量补登记**：用户已归档的这条庭期不会自动回补。已通过运行中服务器的 `POST /api/cases/:caseId/deadlines` 补登记：康德公司诉梁建忠案 2026-12-23 14:30 开庭（第九法庭），operationId 沿用自动流幂等格式 `intake-hearing:<caseId>:<文件sha256>`（重复拖入同一份传票会去重），sourceDocId 指向已归档传票；`/api/dashboard` 的 upcomingDeadlines 已可见（首页「未来事项」）。该案件未绑定业务总控，走本地登记。

## 二、Bug 2：对话输入框锁死

根因：收件箱「对话指导 AI 分拣」输入框与发送按钮在 `stagedItems.length === 0` 时 `disabled`。全部材料归档完成后暂存清单清空，输入框变成点不进去的死框，且无任何说明。

修复：输入框与发送按钮不再因无暂存材料禁用（`chatBusy` 时仍禁用）；`handleSendGuidance` 去掉空清单拦截。服务端 `applyIntakeGuidance` 本就对空清单有兜底回复（「当前收件箱没有可指导的暂存材料，请先拖入文件或粘贴法院短信完成识别。」），空清单发送只会得到这句说明，不会误操作。空态 placeholder 改为「可直接提问；拖入材料或识别短信后，还能对话指导 AI 分拣」。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/hearingCandidate.ts` | 关键词加「应到时间/应到日期」；日期正则容忍 PDF 空白 |
| `apps/server/src/commandRouter.ts` | `parseDeadlineByRules` 绝对/月日日期正则容忍空白 |
| `apps/web/src/components/GlobalIntakeModal.tsx` | 开庭/保全登记默认勾选（保留手动取消）；对话输入框不再因空清单禁用；空态 placeholder |
| `apps/server/src/tests/dailyFlow.test.ts` | 回归测试：广东高院传票版式抽取、改期排除、无关键词日期不登记 |

## 四、已验证

- 真实传票 PDF 探针：修复前 `extractHearing` 返回 undefined，修复后两份均抽出 2026-12-23 14:30。
- 新增回归测试通过；dailyFlow + commandRouter 16/16。
- 全量服务端 **426/426**、Web **78/78**、四包构建通过。
- 补登记后 `/api/dashboard` upcomingDeadlines 已含该庭期。
- 3090 上线：从 annotated tag `v0.101`（提交 `96751a1`）创建 worktree `/Users/jujun/Projects/harness-release-v0.101`，安装构建后替换 v0.100 进程；存储根配置无漂移，部署产物确认含两处修复，`/api/dashboard` 未来事项可见 12-23 开庭。`harness-release-v0.100` 保留作回退。
- 浏览器实测（Playwright + 本机 Chrome，隔离实例同版本构建）：完整复现用户场景——暂存材料→发指导→移除全部暂存项（stagedItems=0、对话消息保留）→ 输入框 `disabled=false`、点击聚焦（activeElement 即输入框）、可输入、发送后收到服务端兜底回复「当前收件箱没有可指导的暂存材料…」。注意验证时的一个坑：无链接短信文本会被 `processSmsIntake` 当作文字材料暂存（`asTextMaterial`），不能用它构造"空暂存"场景。

## 五、边界

- 「应到时间」句只含日期时间；「应到处所」（第九法庭）在另一句，自动抽取不携带地点（补登记的那条手工带了地点）。后续如需地点可再扩展。
- 默认勾选只影响新识别的材料；已在清单中的旧暂存项保持原状态。
- 对话输入框空清单时可发送，但服务端只回说明文字，不会执行任何归档动作；归档仍需逐条确认。
- 同一庭期两份传票（恒丰润、梁建忠各一份）只应登记一次：`createDeadline` 的 `findMatchingHearing` 按同案同庭期去重，重复拖入不会产生第二条。
