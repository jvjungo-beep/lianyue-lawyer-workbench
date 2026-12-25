# 新对话接手：main v0.162 增量对齐与复验（2026-12-25）

> 本文件覆盖此前 [HANDOVER_NEXT_CHAT_2026-12-24_V0160.md](HANDOVER_NEXT_CHAT_2026-12-24_V0160.md) 的合并状态；旧文件保留为 v0.160 阶段快照。新对话先读本文件，再看旧文件中的模块 4/5/6 细节。

## 0. 当前一句话

- **状态：WIP，未验收、未发布。** 分支 `integration/b-side-on-v0.147`，PR #11（https://github.com/jvjungo-beep/lianyue-lawyer-workbench/pull/11）等待审查。
- 在 v0.160 合并（`7c8b6e2`）基础上，已增量并入 `origin/main` **v0.162**，merge **`1055c13`**（第一父 `7bc2868`，第二父 `a87f653`）；上一轮文档提交为 `7bc2868`。
- 本轮仅合入 main v0.161–v0.162（含 v0.160 docs 后续）并复验，未改 B 侧业务实现。
- 已普通推送 `origin/integration/b-side-on-v0.147` 以更新 PR #11；**未推 main、未打 tag、未重启 3090**，未合并 PR。

## 1. 合并背景与结果

- `origin/main` 从 `7422a11` 前进到 `a87f653`，新增 6 个提交；相对上次合并变更 **48 files, +4,703 / -115**。
- **v0.161**：五类文件夹标记（`【民事】【刑事】【法顾】【专项】【破产】`）、`_案件标识.md`、反向安全改名、文件夹能力凭证云端授权与管理接口。
- **v0.162**：阿里云 `10443` 单机试点、`pro6000d` 91 名同事纯哈希鉴权同步、设置页单次填 Key 联动。
- 合并方式：`git merge --no-ff origin/main -m 'v0.162 merge: 将 main v0.162 接入 B 侧整合分支'`。
- **文本冲突仅 2 个文档**：`CHANGELOG.md`、`docs/handover/README.md`；均按「保留 B 侧 WIP 记录 + 保留主线 v0.161/v0.162 发布记录」解决。
- **自动合并**：`README.md`、`apps/server/src/kinglexService.ts`、`apps/web/src/components/CaseIntakeWizard.tsx`、`packages/shared/src/types.ts`。无代码文本冲突。
- 本轮未新增依赖（main 该区间未改 `package.json`/`pnpm-lock.yaml`），沿用上一轮已安装的依赖。

## 2. 验证结果（全绿）

- `pnpm build`：exit 0（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：exit 0；合计 **1,258** 项通过 + module7 PASS：
  - Server **801/801**
  - Web **282/282**
  - Collab **29/29**（真实嵌入式 PostgreSQL）
  - Legal MCP **4/4**
  - Python 委托生成器 **141/141**
  - 执行计算 **1/1**
  - module7 **PASS**
- B 侧 `case-fact-workbench`：**175 tests OK**；边界 **PASS=6 SKIP=3 FAIL=0**；`case-fact-reader` **14 tests OK**。
- 模块 4 A3 剩余场景真实 Chrome E2E：**29/29 PASS**，console/pageerror=0。
- 模块 5 委托手续向导真实 Chrome E2E：**4/4 PASS**，consoleErrors=[]。
- 隔离 Chrome 冒烟：首页「更多工具」可见且默认无「案件事实整理」菜单项；隐藏 `/?view=case-fact&caseId=WB-K17` 正常，iframe=`http://127.0.0.1:18090/#case=WB-K17`，fixture 详情可见；pageErrors=0。B 详情仍有已知的 `/api/cases/WB-K17/tables?revision=latest` 404（合成 fixture 既有表现，不影响详情显示）。
- 主线 v0.161 的五类文件夹标记在隔离回归中实际生效：新案根路径带 `【民事】` / `【法顾】`，B 模块 5 向导与模块 4 转正均正常通过。全部隔离服务已停（3243、3250、3262、18090、3299 已释放）。

## 3. 修改文件

- 合并提交 `1055c13`：带入 main 的 48 个文件（folderTagService、caseIdentityMarker、capability 路由/迁移、CaseIntakeWizard/SettingsModal 等 UI、团队协作接口、v0.161/v0.162 交接等）；冲突解决仅 `CHANGELOG.md`、`docs/handover/README.md`。
- 本轮收尾文档：本文件、`docs/handover/README.md`、`docs/handover/HANDOVER_NEXT_CHAT_2026-12-24_V0160.md`（顶部快照提示）、`CHANGELOG.md`、`README.md`。
- **无 B 侧业务代码改动**；无新增/变更 B API 契约。

## 4. 日志与证据

- 日志目录：`/tmp/b-v0162-2026-12-25-logs/`（`build.log`、`testall.log`、`b-workbench-tests.log`、`b-boundary.log`、`b-reader-tests.log`、`chrome-smoke.log`、`m5-ui-e2e.log`、`m4-a3-residual-ui.log`）。
- 截图/报告：`/private/tmp/b-v0162-ui-2026-12-25/`（`01-home-more-tools-no-fact.png`、`02-casefact-WB-K17.png`）；`/private/tmp/b-v0162-ui-m4-2026-12-25/out/a3-residual-ui-report.json`（29/29）；`/private/tmp/b-v0162-ui-m5-2026-12-25/out/wizard-report.json`（4/4）。

## 5. 未做 / 边界与建议

- 未做真实 A/B 数据联调、真实模型网关、真实登录权限、同源部署；B 应用仍为合成 fixture MVP；未做 Word/WPS 桌面目视或 main 全部浏览器脚本。
- main 的云端试点/迁移未由本分支执行；默认仍为 `COLLAB_MODE=local`。
- 未打 tag、未推 main、未重启 3090；PR #11 待审查，不自动合并。后续若 main 再更新：先 fetch，评估冲突后再增量 merge。
- 本地旧 tag v0.139–v0.147 与远端同名不一致问题仍未处理；不要 force 或覆盖历史 tag。
- 模块 5 新样例审阅反馈与模块 6 的 A 侧入口决定仍待用户拍板，不代选。