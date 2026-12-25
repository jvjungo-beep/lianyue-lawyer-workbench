# 新对话接手：main v0.160 增量对齐与复验（2026-12-24）

> **更新（2026-12-25）**：main 已继续前进到 v0.162（`a87f653`），本分支已完成增量对齐，最新 merge 为 `1055c13`；最新交接见 [HANDOVER_NEXT_CHAT_2026-12-25_V0162.md](HANDOVER_NEXT_CHAT_2026-12-25_V0162.md)。**以下为 v0.160 阶段历史快照。**
>
> 本文件覆盖此前 [HANDOVER_NEXT_CHAT_2026-12-24.md](HANDOVER_NEXT_CHAT_2026-12-24.md) 的合并状态；旧文件保留为 v0.155 阶段快照。新对话先读本文件，再看旧文件中的模块 4/5/6 细节。

## 0. 当前一句话

- **状态：WIP，未验收、未发布。** 分支 `integration/b-side-on-v0.147`，在 v0.155 合并（`56b42ca`）基础上已增量并入 `origin/main` **v0.160**，merge **`7c8b6e2`**（第一父 `ce74d9e`，第二父 `7422a11`）。
- 本轮仅合入 main v0.156–v0.160 并复验，未改 B 侧业务实现，未写真实 A 数据。
- 已普通推送 `origin/integration/b-side-on-v0.147`；**未推 main、未打 tag、未重启 3090**。未把分支合并回 main，也未开 PR。

## 1. 合并背景与结果

- v0.155 合并之后远端 main 又前进到 `7422a11`（v0.160）；相对上次基线 `73ff3a0`（v0.155）共接入 v0.156–v0.160。
- **v0.156**：阿里云团队协作底座、中央 PostgreSQL 事务、日志版本/草稿/恢复、加密备份、固定计划导出与合成数据隔离验收（未部署云端、未迁移真实数据）。
- **v0.157**：Ubuntu CI 的 Python 文档依赖与 Linux NFC 实际路径修复；**v0.158–v0.159**：无 `sessionStorage` 环境与 Node 22 测试兼容；**v0.160**：明确公共 CI 与私有 Codex 运行时测试边界。
- 合并方式：`git merge --no-ff origin/main -m 'v0.160 merge: 将 main v0.160 接入 B 侧整合分支'`。相对第一父变更 **135 files, +19,381 / -715**。
- **冲突仅 2 个文档**：`CHANGELOG.md` 与 `docs/handover/README.md`；按双方新增并存解决。`README.md`、`package.json`、`packages/shared/src/types.ts` 自动合并（main 新增团队日志类型与 B 类型并存）。
- 合并后补齐新 `apps/collab-server` 的依赖：`pnpm install --frozen-lockfile` exit 0（新增/更新 17 个包，含 `embedded-postgres` darwin-arm64 运行时）。

## 2. 验证结果（全绿）

- `pnpm build`：exit 0（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：exit 0
  - Server **795/795**
  - Web **282/282**
  - Collab **28/28**（真实嵌入式 PostgreSQL）
  - Legal MCP **4/4**
  - Python 委托生成器 **141/141**
  - 执行计算 **1/1**
  - module7 **PASS**
- B 侧 `design/llm-collaboration/case-fact-workbench`：**175 tests OK**。
- B 侧边界脚本：**PASS=6 SKIP=3 FAIL=0**；`case-fact-reader`：**14 tests OK**。
- 模块 4 A3 剩余场景真实 Chrome E2E：**29/29 PASS**，console/pageerror=0。
- 模块 5 委托手续向导真实 Chrome E2E：**4/4 PASS**，consoleErrors=[]。
- 隔离 Chrome 冒烟：首页「更多工具」可见且默认无「案件事实整理」菜单项；隐藏 `/?view=case-fact&caseId=WB-K17` 正常，iframe=`http://127.0.0.1:18090/#case=WB-K17`，fixture 详情可见；pageErrors=0。B 应用详情出现已知的 `/api/cases/WB-K17/tables?revision=latest` 404（合成 fixture 的既有表现，不影响详情显示）。
- 全部运行在隔离端口/隔离台账/临时存储上；3090 未动。

## 3. 修改文件

- 合并提交 `7c8b6e2`：带入 main v0.156–v0.160 的 135 个文件（团队协作服务、数据库迁移、日志/备份/恢复、CI、交接文档等）；冲突解决仅改 `CHANGELOG.md`、`docs/handover/README.md`。
- 本轮收尾文档：本文件、`docs/handover/README.md`、`docs/handover/HANDOVER_NEXT_CHAT_2026-12-24.md`（顶部快照提示）、`CHANGELOG.md`、`README.md`。
- **无 B 侧业务代码改动**；无新增/变更 API 契约。

## 4. 复跑命令（隔离）

```bash
# 主仓（本机可用工具目录；勿用系统 PATH 裸 node）
export PATH='/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin':"$PATH"
pnpm install --frozen-lockfile
pnpm build
pnpm test:all

# B 侧（需源 venv 3.9.6，装有 fastapi/uvicorn/httpx）
cd design/llm-collaboration/case-fact-workbench
PYTHONDONTWRITEBYTECODE=1 '/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python' -m unittest discover -s tests -p 'test*.py'
PYTHONDONTWRITEBYTECODE=1 '/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python' scripts/check_mvp_boundaries.py
```

本轮 Chrome 证据与脚本在 `/private/tmp/b-v0160-ui-2026-12-24/`、`/private/tmp/b-v0160-ui-m5-2026-12-24.mjs`、`/private/tmp/b-v0160-ui-m4-2026-12-24/`；所有隔离服务已停（3243、3250、3261、18090、3299 已释放）。

## 5. 日志与证据

- 日志目录：`/private/tmp/b-v0160-2026-12-24-logs/`
  - `install.log`（exit 0）、`build.log`（exit 0）、`testall.log`（exit 0，Server 795 / Web 282 / Collab 28 / MCP 4 / Python 141 / 执行计算 1 / module7 PASS）
  - `b-workbench-tests.log`（175 tests OK）、`b-boundary.log`（PASS=6 SKIP=3 FAIL=0）、`b-reader-tests.log`（14 tests OK）
  - `chrome-smoke.log`、`m5-ui-e2e.log`、`m4-a3-residual-ui.log`
- 截图/报告：`/private/tmp/b-v0160-ui-2026-12-24/01-home-more-tools-no-fact.png`、`02-casefact-WB-K17.png`；`/private/tmp/b-v0160-ui-m4-2026-12-24/out/a3-residual-ui-report.json`（29/29）；`/private/tmp/b-v0160-ui-m5-2026-12-24/out/wizard-report.json`（4/4）。

## 6. 未做 / 边界与建议

- 未做真实 A/B 数据联调、真实模型网关、真实登录权限、同源部署；B 应用仍为合成 fixture MVP。
- 未做 Word/WPS 桌面目视；未重跑 main 全部浏览器脚本；仅本次合并相关全量单元/集成测试与 B 模块 4/5 Chrome 回归。
- main v0.156 的云端部署、真实迁移或数据切换均未做，默认仍为 `COLLAB_MODE=local`。
- 未打 tag、未推 main、未重启 3090；后续若继续更新 main，先 `git fetch origin main`，再评估差异后增量 merge，不 rebase、不 force。
- 本地旧 tag v0.139–v0.147 与远端同名不一致问题仍未处理；不要 force 或覆盖历史 tag。
- 模块 5 新样例的律师审阅反馈与模块 6 的 A 侧入口决定仍待用户拍板，不代选。