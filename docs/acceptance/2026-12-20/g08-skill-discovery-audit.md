# G-08 核查：常规案内 Agent 的技能发现范围（2026-12-20）

> 性质：**WIP 分支上的只读核查**（静态代码/已安装 DSH 包核对 + 临时隔离目录探针）。未改产品代码、权限、配置或技能目录；未启动/触碰 3090；未触碰默认库、真实案卷或 API Key；未提交任何外部 skill。
> 基线：`wip/b-side-v0.139-v0.147` @ `dc9a9b5`（本地 `main` = `origin/main` = `688e352`，未推送）。
> 关联：DEC-04、X-02（微信主 Agent 的 `skills/` 可见范围）；G-08 本身不改行为。**后续更新（2026-12-20 22:05）**：用户已拍板 DEC-04 选 B，微信白名单已落地于 WIP `93842fa`（只注入 `wechat-case-evidence`、`wechat-court-document`、`wechat-team-todo`），见 [decisions-2026-12-20.md](decisions-2026-12-20.md)。本页其余“待拍板”表述是核查当时状态。

## 1. 结论（一句话）

**常规案内 Agent 不会通过默认技能发现看到仓库 `skills/` 下的 17 个技能。** 目前只有微信主 Agent 的 `buildWechatPatchYaml` 把仓库 `skills/` 显式写入 `customSkillDirs`。因此 DEC-04 的 allowlist 改造（若选 B）针对的是微信主 Agent 的 `dshBridge.ts` 注入；本核查没有发现常规案内 Agent 也需同步改 allowlist 的证据。

## 2. 核查依据（已安装版本 0.2.2-rc.5）

1. **DSH 本地技能提供方的默认根**（`node_modules/.pnpm/@deepseek-ai+dsh-skill-filesystem@0.2.2-rc.5.../src/index.ts`）：
   - `Config` 默认 `includeDefaultRoots: true`、`customSkillDirs: []`（`Config` 定义）。
   - `roots()` 只产生：项目根 `.dsh/skills`（rank 100）、项目根 `.agents/skills`（rank 200）；`customSkillDirs`；`<dshHome>/skills`；`<agentsHome>/skills`；以及仅在配置/环境 `DSH_BUNDLED_SKILL_DIR` 存在时的 bundled 根。**没有任何默认根指向仓库顶层 `skills/`。**
   - 项目根是 cwd 向上最近的含 `.git` 的目录；找不到时退回 cwd（`findProjectRoot`）。
   - `dsh-base@0.2.2-rc.5` 的 `cordis.patch.yml` 只声明 `skill-filesystem` 行、不带 config（即使用上述默认值）。
2. **常规案内 Agent 的启动方式**（`apps/server/src/dshBridge.ts`）：
   - `buildLegalPatchYaml()`（约 199–231 行）只替换 `system-prompt` 人设、insert `litigation-legal-mcp`，**不配置 `skill-filesystem`，不注入 `customSkillDirs`**。只读模式走 `buildMinimalDshPatch()`，同样不配置技能目录；待办日志走 `buildTodosLogsPatchYaml()`，也不配置。
   - 启动环境（约 429–456 行）：`DSH_HOME = <CASE_STORAGE_ROOT>/.dsh-runtime`（隔离目录，不是用户 `~/.dsh`），`cwd` 为案件行 `rootPath`；`childEnv` 继承服务进程环境，未显式设置 `DSH_AGENTS_HOME` 或 `DSH_BUNDLED_SKILL_DIR`。
   - `runAgentTurn()`（约 1285、1306–1314 行）用 `caseRow.rootPath` 作为 `cwd`，补丁名为 `legal-<caseId>` 等。
3. **微信主 Agent**（`dshBridge.ts:275–301`）：`buildWechatPatchYaml` 显式设置 `includeDefaultRoots: true` 与 `customSkillDirs = [<WORKSPACE_ROOT>/skills, ...runtimeConfig.localSkillDirs]`，`cwd` 为 `process.cwd()`。这是仓库 `skills/` 进入 Agent 技能目录的唯一显式注入点。
4. **本机现状（只读查看）**：仓库 `skills/` 有 17 项；仓库内无 `.dsh/skills`、无 `.agents/skills`；本机 `~/.agents`（含 `~/.agents/skills`）不存在，`~/.dsh/skills` 不存在。未检查任何真实案卷目录。

## 3. 隔离探针结果

用已安装的 `@deepseek-ai/dsh-skill-filesystem` 导出 `FileSystemSkillProvider` 在 `/tmp` 临时目录（`DSH_HOME`、`DSH_AGENTS_HOME`、案件 cwd 均为临时目录；清空相关环境变量；`watch: false`；无任何仓库/默认库写入）跑 `list()`：

| 场景 | 发现技能数 | 说明 |
| :--- | :--- | :--- |
| A 隔离案件 cwd，无自定义根 | 0 | 常规案内 Agent 的默认形态 |
| B 以仓库根为 cwd，无自定义根 | 0 | 即使 cwd 在仓库内，也只找 `.dsh/skills` / `.agents/skills`，不找顶层 `skills/` |
| C 以 `repo/apps` 为 cwd，无自定义根 | 0 | 向上找到仓库 `.git` 后仍只扫这两个项目目录 |
| D 隔离 cwd + `customSkillDirs=[repo/skills]` | **17** | 等价于微信主 Agent 当前的显式注入（含 `legal-fact-chronology`、`contract-review` 等） |
| E 在仓库子目录内模拟案件根 | 0 | 同上，无 `.dsh/skills`/`.agents/skills` 时为空 |

场景 D 发现的 17 个名称：`build-evidence-bundle, case-archive, case-command, case-qa, case-work-log-export, contract-review, criminal-review, daily-case-log, doc-deep-read, evidence-list, hearing-preparation, intake-guidance, legal-fact-chronology, retainer-documents, wechat-case-evidence, wechat-court-document, wechat-team-todo`。

## 4. 限制与未验证项（不要外推）

- 本核查只回答**技能发现目录/catalog 范围**；不等于常规案内 Agent 无法通过其他文件工具读取仓库文件，工具权限边界不在 G-08 范围。
- **环境变量前提**：`childEnv` 继承服务进程环境。如果启动工作台服务的进程环境显式设置了 `DSH_AGENTS_HOME` 或 `DSH_BUNDLED_SKILL_DIR` 指向仓库 `skills/` 或其他自定义目录，相应根会被纳入；仓库代码本身没有设置这两个变量。未逐一检查所有外部启动脚本/用户 shell 环境。
- 若某个案件根目录下实际存在 `.dsh/skills` 或 `.agents/skills`（或用户目录 `~/.agents/skills` 存在技能），这些本地 skill 会被发现；这是 DSH 默认项目/用户根行为，并非仓库 `skills/`。未检查真实案卷目录。
- 未启动真实模型/真实案内 Agent 对话冒烟（仅静态 + 提供方级探针）；若 DEC-04 选 B，仍建议按 SPEC 在隔离环境对微信 Agent 做一次发现冒烟，并补 `buildWechatPatchYaml` 的单元断言。

## 5. 对 DEC-04 的含义

- 现状证据与 DEC-04 原文判断一致：需要限制的是微信主 Agent 的 `buildWechatPatchYaml` 注入（X-02）。
- 本核查不构成对 DEC-04 的拍板，也未改动任何技能可见范围；是否按 B 做 allowlist 等用户确认。
