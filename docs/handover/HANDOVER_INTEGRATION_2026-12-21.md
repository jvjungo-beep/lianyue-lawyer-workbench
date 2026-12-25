# 交接：B 侧 WIP 与远端 v0.147 主线整合（2026-12-21）

> **性质：未验收 WIP 整合记录，不是正式发布版本。** 分支 `integration/b-side-on-v0.147`；合并提交 **`f3a8e06`**（随后另有整合交接/验收/说明的纯文档提交，最新见 `git log`；第一父 `b566914` = 远端官方 v0.147 / `origin/main`，第二父 `113290b` = 原 B 侧 `wip/b-side-v0.139-v0.147`）。**未合并 `main`（`688e352`）、未推送、未打 tag、未删除任何 tag/数据、未重启 3090、未触碰默认库/真实案卷/API Key。**
>
> 触发：用户 2026-12-20 认可“先对比远端最新版本再整合”的建议，要求“按你的建议执行。执行后，还需要再看 B 侧有哪些要改的，按模块说清楚，具体怎么补、怎么改说清楚”。

## 一、背景

- 2026-12-20 只读核对发现远端 `main` 实际已到 `b566914`（自 `688e352` 起另一条官方 v0.139–v0.147 发布线，+24 提交），本地 WIP `113290b`（+38 提交）与之从 `688e352` 分叉；同名 tag 也指向不同对象。
- 对比得到：20 个重叠文件，`git merge-tree` 预演 15 个冲突（6 个内容冲突 + 9 个文档 add/add），5 个可自动合并。
- 本次按用户同意的方案：以 `origin/main` 为基线另开集成分支，合并原 WIP，解决冲突后重跑构建/测试与隔离 UI 走查；不改 `main`、不推送、不动 tag。

## 二、分支与提交

| 项 | 值 |
| :--- | :--- |
| 整合分支 | `integration/b-side-on-v0.147`（tracking `origin/main`，目前 ahead 39 + 后续文档提交） |
| 合并提交 | `f3a8e06` `wip(b-side): 合并远端 v0.147 主线，整合 B 侧模块 4/5/6/7` |
| 第一父 | `b566914cb1db25366318d1512e43d8a3a9d01680`（远端官方 v0.147） |
| 第二父 | `113290b49e615dabd38e3c0d7059af38c102e516`（原 B 侧 WIP） |
| 本地 `main` | `688e352`（未动） |
| 本地 `wip/b-side-v0.139-v0.147` | `113290b`（未动，保留原始 WIP 分支） |
| 草稿 tag | 未移动、未删除；远端已有同名官方 tag，**仍不可直接推送本地草稿 tag** |

## 三、冲突解决（15 个）

- **9 份 B 侧旧交接**（`docs/handover/HANDOVER_v0.139.md`–`v0.147.md`，add/add）：保留**远端官方**版本在原名；B 侧旧交接移到 [`docs/handover/b-side-wip/`](b-side-wip/README.md)，补了索引并修正相对链接（指向官方 v0.138 的链接改为 `../HANDOVER_v0.138.md`、architecture/evidence 路径下移一层）。
- **`docs/handover/README.md`**：保留远端官方索引；顶部加入 B 侧 WIP 整合/存档入口。
- **`README.md` / `CHANGELOG.md`**：保留远端正式发布历史（v0.139–v0.147 官方）；顶部加“未发布（WIP）— B 侧模块 4/5/6/7 整合”说明；README 的“已知边界”保留 DEC-05 内部使用边界条目。**没有把 B 侧 WIP 写成正式版本。**
- **`apps/web/src/App.tsx`**：以远端 V5 工作区为主干，保留并重新接线本地：合同审查独立视图（`viewMode='contract'` / `ContractReviewView` / `onOpenContractReview`）、`fact-chronology` 页签与 `FactChronologyPanel`、`handleJumpCitation`；`readPanelPrefs` 增加 `fact-chronology` 默认布局与旧 localStorage 回退。
- **`apps/web/src/caseWorkspace.ts` / `.test.ts`**：远端四页签 + 事实梳理 = **五个页签**（`assistant, fact-chronology, todos, logs, info`）；`DEFAULT_TAB_PANEL_LAYOUT['fact-chronology'] = { showTree: true, showPreview: false }`；`todos-logs`/`deadlines` 仍映射到 `todos`，`logs` 映射到 `logs`。
- 自动合并 5 个文件已抽查：`dshBridge.ts`（微信技能白名单 + `threadId` 多会话并存）、`packages/shared/src/types.ts`（B 侧事实类型 + `ChatThreadRecord`/`threadId` 并存）、`apps/web/src/api.ts`（`factChronologyApi` + `draftingApi` 并存）、`TopBar.tsx`（合同审查按钮 + V5 导航 + 律师函起草共存，UI 走查可点）、`AGENTS.md`（两边相同改动）。

## 四、相对远端主线的改动

- `b566914..f3a8e06`：**373 个文件，+50,577 / −84**（342 新增、31 修改）。主要是原 B 侧 WIP 的模块 4/5/6/7 代码、vendor 参考包、测试、验收脚本与文档；旧 B 侧 23 提交 + 今日 15 提交全部保留在合并历史中。
- 新增/保留的 B 侧入口：`contract` 视图（TopBar「合同审查」）；`fact-chronology` 第五页签（`CaseContextBar`/`App`/`FactChronologyPanel`）；模块 5 的注册表/风险告知书；模块 6 的 API/worker/引用跳转；`scripts/acceptance/` 脚本与 `docs/acceptance/2026-12-20`；`scripts/external-eval/` 与 `docs/architecture/*` B 侧文档。
- 远端 PR #9 的模块 7 律师函起草（`routes/drafting.ts`、`LetterWorkspace.tsx` 等）原样保留；B 侧 vendor `element-complaint-pipeline` 仍未接入。
- 新增本整合验收证据：`docs/acceptance/2026-12-21/`。

## 五、验证

- `pnpm build`：**exit 0**。
- `pnpm test:all`：**exit 0** —— 服务端 **633/633**、Web **123/123**、Legal MCP **4/4**、Python 委托生成器 **141** + 执行计算 Node **1/1**、module7 **PASS**。
- 合并后隔离合成 UI 走查（非真实验收；详见 [docs/acceptance/2026-12-21/README.md](../acceptance/2026-12-21/README.md)）：
  - 合同审查：**9/9** 项通过，console/pageerror 0（含失败横幅、下载三件、转正二次确认、刷新保持、重新上传、新建常法容器、服务端关联）；首次复用旧隔离库因仅剩“已转正”历史而在转正步骤超时，重新播种一条未转正成功后重跑通过（脚本前置条件问题，见后续待办）。
  - 事实梳理（V5 五页签）：**4/4** 项通过，console/pageerror 0；引用跳转右侧 PreviewPane 打开并定位物理页；刷新保持页签。
- 日志：`/tmp/integration-test-all.log`（本机临时，未入库）；UI 证据 JSON 已脱敏入 `docs/acceptance/2026-12-21/`。
- **未做**：真实合同 Word/WPS、真实 37 页新门禁重跑、律师真实 review/finalize/export、真实微信会话、Windows 真机、V5 其余页签的完整视觉回归、远端模块 7 律师函 UI 流程。

## 六、未验证/风险

- 整合分支仍为**未验收 WIP**；真实材料/律师时间（MAT-02/03/04）仍未提供，不能宣称可发布。
- 远端模块 7 律师函起草（PR #9）未纳入本次 B 侧 UI 走查；其与 B 侧 `element-complaint-pipeline` vendor 参考包、D-D6/DEC-42 的关系仍需用户/律师确定（见后续待办）。
- 模块 5 在 V5 `案情资料` 页签下的生成/留痕/traceWarning 未做浏览器走查。
- `ui-contract-flow.mjs` 默认取列表第一条成功记录；复用已有隔离库时可能选到已转正记录而失败（本次已遇到，重播种后通过）。待改进为优先选未转正成功记录或明确前置条件。
- 远端已有同名正式 tag v0.139–v0.147；正式版本号/草稿 tag 处置仍需用户定（建议 ≥ v0.148，不得 force push）。
- 最新完整整合 bundle 已生成：`未验收草稿本地备份_2026-12-20/lianyue-workbench-integration-2026-12-21.bundle`（15,483,717 B，SHA-256 `9cde167f1450a8eeb6bef46048f10d5f8dfc7e377413aef9f96ffda2f6d8198f`，`bundle verify` 通过、162 refs，含整合分支 `6f2ae02`，旧包未覆盖）。本文件之后仅追加了备份记录说明，不改代码/验证。

## 七、下一步（按优先级）

1. 见工作区《后续需办事项_2026-12-19/16_B侧整合后待改清单_2026-12-21.md》的按模块清单（M4/M5/M6/M7/跨模块）。
2. 用户/律师给 MAT-02/03/04 真实验收材料与时间；在此之前只做不依赖材料的验证/文档小修。
3. 若决定正式发布：先处理正式版本号与同名 tag；`main` 仍 688e352，不要直接推整合分支/tag；不要 force push。
