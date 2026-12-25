# 独立子智能体复审与 bug 修复记录（2026-12-24）

- 复审对象：`integration/b-side-on-v0.147` 在合并 main v0.155 与入口候选调整后的 `cb37efd`（工作树干净）。
- 方式：3 个独立只读子智能体并行复审（`merge-reviewer`、`b-feature-reviewer`、`requirements-auditor`）；均未改仓库/未提交/未 push。Lead 逐项复核后修复并复测。
- 结论：合并本身无 Critical / Important 回归；复审另发现 **2 个 Important**（模块 5 草稿恢复丢二审阶段律师费；B 默认数据库回退仓库树）与若干 Minor，**均已修复并回归**。

## 1. 发现与处置

| 级别 | 复审发现 | 状态 / 修复 |
|---|---|---|
| **Important** | **模块 5 二审阶段律师费在向导保存/恢复草稿后丢失**：`applyDraft` 硬编码 `secondInstanceFee: ''`，`currentDraft` 未序列化该字段，`FilingDraft` 无此字段。只影响保存/进度恢复后的二次生成，单次生成 E2E 捕不到。 | 已修复 `42f335e`：`FilingDraft.secondInstanceFeeCents: number \| null`；`makeFilingDraft` 解析分（空为 null、非法/零拒绝并带字段名）；`parseFilingDraft`（金助理结构化准备单）校验并回传；`currentDraft` 序列化、`applyDraft` 回填；新增 shared/server 草稿往返测试与向导接线断言 |
| **Important** | **B 默认数据目录在仓库工作树内**：`DEFAULT_DATABASE_PATH = PROJECT_ROOT/var/workbench.sqlite3`；未设 `WORKBENCH_DATA_DIR` 时真实数据可能写进代码仓库（`.gitignore` 只能防入库不能防写入）。 | 已修复 `03187c9`：默认改为用户本机私有目录 `~/.litigation-harness/case-fact-workbench/`（两库同目录，不回退仓库树）；新增 `test_default_data_root_is_outside_repo_tree`；文档/契约同步 |
| Minor | **服务地址归一化把 `/` 拼到 query/fragment 末尾**：`?theme=light` 变 `?theme=light/`、`#frag` 变 `#frag/`。 | 已修复 `ef85ae1`：仅规范 `url.pathname` 尾斜杠；补 query-only / fragment-only / query+caseId 断言 |
| Minor | **非民事固定收费请求静默接受并留痕 `secondInstanceFee`，但模板忽略**。 | 已修复 `42f335e`：`feeDescForRequest` 要求 `caseType==='civil'` 且 `feeType==='fixed'` 才允许；新增刑事、常年顾问拒绝测试；现有刑事/常法成功用例显式清空该字段 |
| Minor | **将来启用「更多工具」入口后，`case-fact-entry-hint` 仍无条件显示**，会与已显示入口矛盾。 | 已修复 `ef85ae1`：提示改为 `{!onOpenCaseFactWorkbench && (...)}`；定向断言门控 |
| Minor | **说明宣称「只补一行回调」，但现有 `doesNotMatch(app, /onOpenCaseFactWorkbench=/)` 在启用时会失败**。 | 属预期测试锁定当前默认隐藏状态；已在预配置说明 §3.4 明确：启用时同步将该断言改为「已传入」正向断言并复跑 |
| Minor | **`caseId` 命名空间歧义**：文档示例直接传 A 的 `currentCaseId/item.id`，但 B 需要 `workbench_case_id`（fixture `WB-K17`…；A 侧是 `case_…`）。 | 已更新入口预配置与 A 侧接手说明：参数语义明确为映射后的 B `workbench_case_id`；D18 映射未做前传 A 原始 ID 只会得到「案件不存在」 |
| Minor | **陈旧状态/文档**：根 `README.md` 仍写 v0.147 合并前状态与旧计数；`docs/handover/README.md` 旧段仍称未合并 main；评估文档仍以未合并为当前状态；提示位置描述不准确；交接「本轮未改收费/授权模板」措辞不准（仅审阅提交未改）。 | 已更新当前入口/根 README/评估后记/交接说明；评估正文明确标为合并前快照，保留历史；措辞改为「审阅提交未改模板/样例」 |
| Minor | **旧许可/测试路径**：根 README 仍把 `skills/legal-fact-chronology` 当旧无再分发许可素材，旧 `VENDORED.md` 实际在 vendor；vendor INTEGRATION 测试命令仍指旧 skills 路径。 | 已更新 root README 许可边界为 vendor v1 记录 + 新 `case-fact-reader` 另行确认；`INTEGRATION.md` 测试路径改为 `apps/server/vendor/legal-fact-chronology-v1/tests` |

## 2. 复审确认无问题 / 不需修复项

- 合并 56b42ca 两个父提交、B 107 个提交与 main v0.148–v0.155 的改动均保留；双方共同修改 10 文件；main 无 B 模块 4/5/6 替代实现，无文件丢失/冲突标记残留。
- 默认首页无可见「案件事实整理」：TopBar/CaseContextBar 无入口，App 未传 `onOpenCaseFactWorkbench`，「更多工具」菜单条件项不渲染；隐藏深链与 `#case=` caseId 编码/解码/XSS 检查正常。
- `openCaseFactWorkbench` 单一钩子、`CaseFactWorkbenchView` iframe/新窗口同 URL、B fixture 对未知真实 A id 显示「案件不存在」不伪装成功。
- 合并后用户要求的「模块 6 只提醒 A 侧决定入口；B 只预配置、不启用可见入口」「模块 5 新样例审阅未改模板/样例」均满足；模板 manifest 41 项哈希匹配。
- 复审另提到「若未来允许 `workbench_case_id` 含 `/`，B 的 FastAPI path 路由会路由级 404」：当前 fixture/契约 ID 无 `/`，不计为当前 bug，保留为未来 ID 契约假设。

## 3. 修复后实测（本轮）

- `pnpm build` exit 0。
- `pnpm test:all` exit 0：Server **752/752**、Web **267/267**、MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**。
- B 侧 `case-fact-workbench`：**175 tests OK**（含新增默认数据目录守卫）。
- 模块 5 向导真实浏览器 E2E：**4/4 PASS**、consoleErrors=[]（`/private/tmp/b-review-fixes-ui-m5-2026-12-24/out/wizard-report.json`）。
- 模块 4 A3 剩余场景真实 Chrome：**29/29 PASS**、console/pageerror=0（`/private/tmp/b-review-fixes-ui-m4-2026-12-24/out/a3-residual-ui-report.json`）。
- 修复后真 Chrome 冒烟（隔离 3248 + 18090）：首页 v0.155 布局/提示正常；打开「更多工具」菜单 `case-fact-more-tools-entry` count=0；`/?view=case-fact&caseId=WB-K17` iframe 进入 fixture 详情；pageerror=0；首页无 4xx，详情仅预期 tables 404。
- 日志：`/private/tmp/b-review-fixes-2026-12-24-logs/`。
- 复审中 3 个子智能体均以 worktree 临时目录验证，未在真实分支修改代码；本修复提交前工作树干净（另含本次文档提交）。

## 4. 残余未验证 / 下一步

- 未做真实 A/B 联调（D18/D19/D08/D15 等），B 仍为合成工作台 MVP；入口仍无可见入口，A 侧决定后仅需启用预配置钩子（并同步更新「默认未传」测试断言）。
- 未在 WPS/Word 目视复核模块 5 模板/样例；收费条款编号、固定收费终止时点、仲裁样案例号/措辞、个人风险合同页分页等仍待用户拍板，未擅改。
- main 的完整浏览器回归脚本（线程生命周期、万能输入、微信附件、月历/首页）本轮未逐一重跑；本轮仅做 Home 新布局/入口默认隐藏/隐藏 case-fact 冒烟 + 模块 4/5 既有 E2E。
- 未 push、未打 tag、未重启 3090；本地 v0.139–v0.147 tag 与远端同名不一致仍留待对账（不可 force）。
