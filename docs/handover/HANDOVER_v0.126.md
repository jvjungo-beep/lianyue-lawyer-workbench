# v0.126 金助理临时屏蔽、委托手续多轮验收与分支整合

日期为 2026-12-06。本轮按用户要求，因金助理立案链路仍存在问题，将金助理从当前工作台临时冻结；保留本地建案、委托手续生成、律师事务所函、下载和预览，并完成多轮真实 DOCX 与浏览器回归、缺陷修复和发布验收。

发布前发现远端 `main` 已由其他工作流推进到 v0.125，且远端已有不同的 v0.122 标签与交接。本轮未覆盖远端历史、未强推；删除的仅是本地尚未推送的临时 v0.122 标签，最终版本调整为 v0.126，并正常合并远端 v0.125 与当前分支此前的 OCR、删除二次确认及全面审计修复。

## 一、改动背景与思路

1. **金助理默认完整关闭，而不是只隐藏提交按钮**：
   - 现行申请链仍受新版官方审批页、合同文档上传/关联及 `submit_case` 同源契约适配未完成影响。本轮不继续尝试线上立案，不访问官方站点。
   - 新增启动期开关 `KINGLEX_ENABLED`，仅精确等于 `1` 时启用；未设置、`0` 或其他值均默认关闭。
   - 服务端在本机来源安全守卫之后，对整个 `/api/kinglex` / `/api/kinglex/*` 前缀统一返回 HTTP 503 和 `code=KINGLEX_DISABLED`，覆盖准备、恢复、凭据、利冲查重、官方表单、begin/execute、回查、补录及未来同前缀新增接口。
   - 前端以 `settings?.kinglexEnabled === true` 为唯一启用判断，缺省同样视为关闭；隐藏案件资料中的金助理入口和向导第三步，恢复既有案件不再请求 `filing/latest`，自动打开会话 effect 与进入第三步函数均有硬守卫。
2. **本地两步流程保持完整**：新建案件仍为“建立案件 → 委托手续”，保留返回上一步、防重复建案和结果失效；既有案件可直接生成委托手续或单份所函。金助理代码、共享类型、历史凭据、浏览器 Profile、准备单及未决台账均保留，不删除、不迁移、不改写状态。
3. **委托手续先多轮复测，再修明确缺陷**：现有正常/拒绝/并发/回滚与 Python 模板测试连续运行三轮；随后扩充六分支单双律师、多当事人、Agent 指定文书和逐份正文断言，并新增独立的真实 Chrome 闭环。
4. **修复相对保存路径边界**：此前直接 API 传相对 `targetDir` 时会按服务进程 cwd 解析，可能把业务文书误写到服务目录或仓库。现在非空相对路径在创建目录、启动生成器和登记索引前即以输入错误拒绝，要求使用绝对目录路径。
5. **合并时保留双方功能与历史**：
   - 保留远端 Agent 审批中心、Qwen low/medium/high 三档、微信沟通记录与文书改进，同时保留当前分支的 Agent 运行控制、OCR/预览约束、全面审计修复和删除二次确认。
   - 微信 dsh persona 同时包含“删除前二次确认”和“APPROVAL_REQUIRED 必须到审批中心，不得自行批准”两层约束。
   - 微信文件归档同时保留当前分支的磁盘查重、安全路径检查与远端的自定义文件名支持。
   - 远端 v0.120～v0.125 的交接、CHANGELOG、README 发布记录和标签保持原历史；当前分支早期改动由本版一并带入，不以同名旧版本文档覆盖远端。

## 二、修改文件清单

- **运行配置与共享契约**：`apps/server/src/config.ts`、`packages/shared/src/types.ts`、`.env.example`。
- **服务端**：`apps/server/src/index.ts`（金助理前缀熔断并合并审批路由依赖）、`apps/server/src/retainerService.ts`（绝对保存路径校验）。
- **分支冲突整合**：`apps/server/src/dshBridge.ts`、`apps/server/src/wechatChannel/fileDelivery.ts`，以及双方自动合并的服务端、MCP、微信和前端改动。
- **Web 前端**：`apps/web/src/App.tsx`、`apps/web/src/components/CaseInfoPanel.tsx`、`CaseIntakeWizard.tsx`、`CaseIntakeFeeFields.tsx`。
- **回归测试**：新增 `apps/server/src/tests/kinglexDisabled.test.ts`；更新 `kinglexSecurity.test.ts`、`retainerGeneration.test.ts`。
- **独立浏览器验收**：新增 `apps/server/scripts/test-retainer-wizard.mts`，根 `package.json` 新增 `pnpm test:retainer:e2e`；测试要求显式提供位于系统临时目录的空 `EXPECTED_CASE_ROOT`。
- **版本文档**：本交接、`docs/handover/README.md`、`CHANGELOG.md`、根 `README.md`、`AGENTS.md`。远端旧版 `HANDOVER_v0.120.md`～`HANDOVER_v0.125.md` 不改写。

## 三、新增 / 变更接口与行为

- `GET /api/settings` 新增 `kinglexEnabled: boolean`，与远端 `qwenReasoningEffort` 等设置并存。该值只来自启动环境，不开放 `PATCH /api/settings` 修改，避免运行中关闭仍有未完成的浏览器写入。
- 默认关闭时，全部金助理路由统一返回：
  ```json
  { "code": "KINGLEX_DISABLED", "error": "金助理立案功能已临时停用；本地建案与委托手续不受影响" }
  ```
  HTTP 状态为 503；缺少工作台可信来源的请求仍先返回 403。
- `POST /api/cases/:caseId/retainer/generate` 的非空 `targetDir` 现在必须是绝对路径；相对路径按输入错误返回 400，不再落盘。
- 新建案件向导默认只显示两个本地步骤；“生成委托手续”“生成律师事务所函”“完成并预览”及 Agent/MCP 文书工具保持可用。
- 恢复方法：待立案链修复后，在本机私有环境设置 `KINGLEX_ENABLED=1` 并重启。恢复前若台账存在 `inFlight`，仍必须先按原项目号/流程号独立回查，禁止盲目重试；本轮未将任何未决状态擅自改成“未执行”或“已完成”。

## 四、已实测项与未测项

### 合并前已完成的专项实测

1. **默认屏蔽回归**：`kinglexDisabled.test.ts` 对 17 个现有金助理端点及一个未来同前缀路由逐项验证均为 503；公共设置为 false；私有目录无凭据、Profile、锁或台账副作用；不可信来源仍为 403。原安全测试在显式 `KINGLEX_ENABLED=1` 下继续通过。
2. **现有委托聚焦回归连续三轮**：每轮服务端相关测试 26/26、Python 120/120、执行计算 1/1，全部通过。
3. **扩充文书内容矩阵连续三轮**：每轮 `retainerGeneration.test.ts` 14/14。六分支按一名/两名律师各生成一次，单矩阵共 46 份 DOCX；逐份用 Mammoth 回读，核对委托方、刑事被告人/罪名、常法期限、费用比例、律师姓名/电话及模板占位符。常法模板只声明 `LAWYER_TEAM`，无电话槽位，因此电话断言只适用于包含该槽位的其他分支。另验证多当事人姓名不丢失、Agent 按名册唯一律师生成单份所函、相对路径零落盘。
4. **真实 Chrome 闭环连续两轮独立通过**：每轮使用全新临时案件库、独立私有目录、随机非 3090 端口，启动前核对 `health.storageRoot`。每轮下载并回读 18 份 DOCX，共 36 份：
   - 固定个人 4 份、同输入再次生成 4 份；首批 SHA-256 不变，新批自动追加同名后缀，索引共 8 份。
   - 单份所函 1 份，免收费并使用案件办案机关；下载字节与磁盘一致，右栏实际渲染法院抬头。
   - 组织半风险 5 份，双律师姓名/电话、法定代表人及 5% 比例正确；既有案件再直接生成 4 份。
   - 返回/继续不重复建案；修改费用或律师立即作废旧结果。
   - 每轮金助理 API 请求均为 `[]`、官方站点访问为 false，私有目录保持为空。
   - 初次脚本验收曾因测试定位符 `section.docx` 不符合当前预览 DOM 而超时；截图确认实际预览已正常渲染后，改为等待 `.word-preview-host` 中真实法院正文，随后两个独立轮次均通过。这是测试定位修正，不是产品预览缺陷。
5. **合并前全量验证**：`pnpm test:all` 为服务端 488/488、Web 84/84、Legal MCP 3/3、Python 120/120、执行计算 1/1；四包构建通过。当时的 3090 已重启，首页加载 `/assets/index-zmBu4_ZJ.js`，设置返回 `kinglexEnabled=false`，金助理会话接口实测 503。

### 合并远端 v0.125 后的最终复测

- **全量测试**：`pnpm test:all` 退出码 0，服务端 **494/494**、Web **84/84**、Legal MCP **3/3**、Python **120/120**、执行计算 **1/1**。远端审批中心、Qwen 档位与本轮回归同时通过。
- **四包构建**：`pnpm build` 全部通过，Vite 生产打包完成。
- **合并后真实 Chrome 复测**：再次使用全新临时案件库完成一轮 18 份 DOCX 的生成、真实下载、SHA-256 对照、正文回读及右栏预览，结果与合并前两轮一致；三个成功独立轮次累计下载并回读 **54 份** DOCX。合并后金助理 API 请求仍为 `[]`、官方站点访问为 false。
- **合并版 3090 已重启**：`/api/health` 返回 `ok=true`、`engine=dsh`、`model=qwen3.8-flash`，存储根保持 `/Volumes/external 4t/自研harness`；首页 HTTP 200 并加载 `/assets/index-MCD6CCDR.js` 与 `/assets/index-j9WArjcJ.css`；`/api/settings` 同时返回 `kinglexEnabled=false` 和 `qwenReasoningEffort=low`；`POST /api/kinglex/session/open` 实测 HTTP 503 / `KINGLEX_DISABLED`。

### 未测项与边界

- 本轮刻意未访问真实金助理官方站点，未执行保存项目、申请立案、清理历史测试项目或修改既有未决台账。
- 所有生成测试均使用虚构数据和系统临时案卷；未向正式 3090 数据库或真实案卷写入测试案件/文书。
- 未在 Microsoft Word/WPS 中逐份人工检查分页和打印版式。Mammoth 正文回读、DOCX ZIP 校验及 Chrome 右栏渲染不能替代该项验收。
- 原 `test-filing-wizard.mts` 包含金助理第三步的历史验收，不作为本轮默认关闭后的本地文书验收入口；本轮使用新的 `test-retainer-wizard.mts`。

## 五、遗留问题与下一步建议

1. 金助理保持默认冻结，待新版审批链、合同上传/关联、必填控件及 `submit_case` 契约全部修复并完成官方隔离验收后，再通过 `KINGLEX_ENABLED=1` 恢复；不要仅为运行旧 E2E 而在正式工作台提前开启。
2. 委托文书案号动态入模板、多当事人逐人结构化、混合主体类型及常法期限文字与日期语义互核仍属于后续产品契约扩展，本轮未擅自改变模板或事实结构。
3. 后续可继续在 Microsoft Word/WPS 对六类模板做分页、签字区和打印检查；自动化回归固定使用 `pnpm test:retainer:e2e` 与 `pnpm test:all`，不得改指向真实案卷或正式 3090。
4. 多会话并行开发已在同一远端产生同号不同内容的历史版本。后续开始迭代前应先 fetch 并读取远端最新交接，再以 `origin/main` 的实际最高版本递增，减少重复整合成本。
