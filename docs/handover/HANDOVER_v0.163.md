# HANDOVER v0.163 — 合并 PR #11（B 侧模块 4/5/6/7 整合）与主线收口修复

- 日期：2026-12-25
- 基线：v0.162（`a87f653`） + PR #11 合并提交（`09f4808`，来自 `integration/b-side-on-v0.147`）
- 范围：正式合并同事 B 侧模块 4/5/6/7 整合分支至 `main`，按人工审查意见完成主线 UI/技能范围收口、修复 macOS Python 3.9 兼容性缺陷并清理各文档顶部 WIP 声明。

## 1. 背景与改动

1. **合并 PR #11（`09f4808`）**
   - 接入 B 侧模块 4（合同审查 LLM 主审 + Skill 校验写回、修订版/清洁版/内部报告、补参数重审、临时项目转正二次确认）、模块 5（3.4.2 委托类与程序性文书、收费/授权条款重写、SQLite 留痕迁移 `0002_template_governance.sql` 与向导 UI）、模块 6（案件事实整理新版两表迁入与 `case-fact-reader` 技能替换、旧 v1 vendor 兼容、隐藏深链 `/?view=case-fact`）及模块 7（`element-complaint-pipeline` 参考包与测试门禁）。
   - 保留 `v0.161` 五类文件夹标记／`_案件标识.md`／能力凭证协作与 `v0.162` 阿里云 `10443` 试点／单次填 Key 联动，零代码文本冲突。
   - 完整 B 侧历次演进细节存档见 [HANDOVER_NEXT_CHAT_2026-12-25_V0162.md](HANDOVER_NEXT_CHAT_2026-12-25_V0162.md) 与 [INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md](../acceptance/2026-12-24/INDEPENDENT_REVIEW_AND_BUGFIX_2026-12-24.md)。

2. **按审查决定完成 4 项主线收口**
   - **移除首页顶部常驻开发提示框**：删除 `apps/web/src/components/TodayDashboard.tsx` 中默认渲染的 `contract-review-entry-hint` 与 `case-fact-entry-hint` 两条虚线提示框，保持首页干净；同时保留 `onOpenContractReview` / `onOpenCaseFactWorkbench` 可选回调及隐藏直链 `/?view=contract`、`/?view=case-fact`，同步更新 `apps/web/src/caseFactWorkbenchEntry.test.ts`。
   - **恢复微信 Agent 全量 `skills/` 技能注入**：在 `apps/server/src/dshBridge.ts` 中撤销 `WECHAT_VERIFIED_SKILL_NAMES` 白名单收窄，恢复 `buildWechatPatchYaml` 注入仓库完整 `skills/` 目录与 `localSkillDirs`，同步更新 `apps/server/src/tests/wechatAgentRuntime.test.ts`。
   - **修复 macOS Python 3.9 兼容性问题**：本机实测全量测试暴露 `skills/contract-review-3.4.1/scripts/document_model.py` 使用了 Python 3.11+ 新增的 `hashlib.file_digest`，导致 macOS 系统自带 Python 3.9.6 下合同审查 19 项服务端测试全部失败；已改为跨版本兼容的分块 `hashlib.sha256()` 读取。
   - **文档去 WIP 化与第三方素材许可保留**：清理 `README.md`、`CHANGELOG.md`、`docs/handover/README.md` 顶部大段「未发布 WIP」横幅，统一登记为正式版本 `v0.163`；保留 `README.md` 底部关于 `apps/server/vendor/element-complaint-pipeline` 与 `apps/server/vendor/legal-fact-chronology-v1` 仅限内部使用、不得对外分发的许可边界说明。

## 2. 本轮主线收口修改文件清单

- `apps/web/src/components/TodayDashboard.tsx`
- `apps/web/src/caseFactWorkbenchEntry.test.ts`
- `apps/server/src/dshBridge.ts`
- `apps/server/src/tests/wechatAgentRuntime.test.ts`
- `skills/contract-review-3.4.1/scripts/document_model.py`
- `docs/handover/HANDOVER_v0.163.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

（另含合并提交 `09f4808` 引入的 PR #11 全部 843 个文件变更。）

## 3. 已实测项（本机 macOS + Python 3.9.6）

- `pnpm build`：exit 0（`shared` / `legal-mcp` / `collab-server` / `server` / `web`，产物 `index-DxB9x9Ji.js` / `index-nCHe1apV.css`）
- `pnpm test:all`：exit 0，合计 **1,258 / 1,258 通过 + module7 PASS（0 失败）**：
  - Server：**801 / 801**
  - Web：**282 / 282**
  - Collab Server（真实嵌入式 PostgreSQL）：**29 / 29**
  - Legal MCP：**4 / 4**
  - Python 委托生成器：**141 / 141**
  - 执行计算：**1 / 1**
  - Module 7 (`element-complaint-pipeline`)：**PASS**
- 本地 3090 服务重启与健康校验：构建后重启 `pnpm start`，核对 `/api/health` 与首页静态资源哈希匹配。

## 4. 未测项、遗留边界与下一步建议

1. **B 侧新模块业务验收仍待安排**：模块 4 合同审查（真实模型网关、Word/WPS 桌面目视、真实合同）、模块 5 新样例条款拍板、模块 6 新版两表工作台（当前仍为独立 18090 进程 + 合成 fixture，未接真实 A 侧案件/权限）均尚未做生产级律师业务验收。
2. **模块 4 / 模块 6 正式入口待定**：当前仍通过隐藏直链 `/?view=contract` 与 `/?view=case-fact` 访问，首页不展示入口或提示框；待产品拍板入口位置后再挂接 `onOpenContractReview` / `onOpenCaseFactWorkbench`。
3. **第三方内部使用素材边界**：`apps/server/vendor/element-complaint-pipeline` 与 `apps/server/vendor/legal-fact-chronology-v1` 仅供内部使用与参考，不得纳入对外分发产物。
4. **验收脚本提示**：`scripts/acceptance/ui-contract-llm-flow.mjs` 与 `scripts/acceptance/ui-contract-real-samples.mjs` 仍引用已移除的 `contract-review-entry-hint`，后续如重跑旧模块 4 Chrome 脚本需同步调整该断言。
