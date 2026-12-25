# 开发与修改纪律

> 本文件是本项目必须长期遵守的开发/修改规则。后续任何一次实施都不得绕过。

## 1. 作用域与只读边界

1. 所有交付物（任务清单、脚本、适配器、schema、测试、验证记录、handover）必须放在 `D:\work station\station2\写文书项目` 内，不得散落到项目外。
2. 三个源技能目录为只读：`kai-5.9.4`、`element-complaint-filler-1.4.4`、`humanizer-1.0.0`。不得修改、删除、移动其中任何文件。
3. 上一轮安装的 `C:\Users\52913\.dsh\skills\element-complaint-pipeline` 也作为只读基线，不在其中修改；本项目改造只在 `skill/element-complaint-pipeline` 工作副本内进行。
4. 如需读取源技能，只读引用；KAI 规则正文不复制进本项目的新技能文件。

## 2. handover 纪律（强制）

1. **每次实施完成必须生成一份新的 handover 文档**；不得覆盖、重命名或删除任何旧 handover。
2. handover 存放于 `handover/`，文件名为：

   `HANDOVER-<NNN>_<YYYYMMDD-HHMMSS>.md`

   - `<NNN>`：三位实施序号，从 `001` 起逐次 +1；
   - `<YYYYMMDD-HHMMSS>`：本次实施完成时间，本地时间（UTC+8），24 小时制；
   - 例：`HANDOVER-001_20261217-150745.md`。
3. 文件按序号与时间双可追溯；每份 handover 至少包含以下五节，且标题固定：
   - `## 1. 本次改动内容`
   - `## 2. 涉及文件清单`
   - `## 3. 验证与测试结果`
   - `## 4. 遗留问题与下一步`
   - `## 5. 回滚方式`
4. 每份 handover 头部记录：实施序号、完成时间、项目版本、技能版本、对应验证记录路径。
5. 每份 handover 必须引用 `validation/` 下的真实记录；不得只写“已测试”。
6. 每次新增 handover 后，在 `handover/INDEX.md` 追加一行；INDEX 允许追加与修正，但不得删除旧行。
7. 一次实施对应一份 handover；不得把多个实施合并成一份，也不得一份实施拆成多份。

## 3. 实施与验证纪律

1. 每轮实施前先更新 `TODO.md`；完成后勾选并写明实际结果。
2. 每轮实施后至少执行：相关测试/夹具、`preflight.py`、`skill-craft-verify.exe verify <技能目录>`；结果保存到 `validation/<NNN>_*.json|txt|md`。
3. 修改技能文件后必须重新执行 `skill-craft stamp`，再执行 verify；`_craft_meta.json` 不得手工编辑。
4. 版本四同步：`SKILL.md` frontmatter、`_meta.json`、`CHANGELOG.md`、目录名（沿用既有不版本化策略）保持一致；版本号按语义化递增。
5. 回归必须覆盖：正常路径、门禁拒绝路径（未清洗、模板覆盖、token 变化、缺口未确认等）、不同交付级别。
6. 验证脚本若因环境无法执行，须在 handover 中写明原因并给出替代验证，不得伪造 PASS。

## 4. 回滚纪律

1. 每轮 handover 第 5 节必须写明可执行的回滚步骤与影响范围。
2. 回滚以“恢复本轮修改前的文件快照/基线”为准；不得借回滚删除旧 handover 与验证记录。
3. 建议每轮实施前对将被修改的技能文件制作快照，放在 `rollback-snapshots/<NNN>/`（项目内），handover 记录快照位置。

## 5. 变更控制

1. 任何对“不删官方模板栏目、必须 humanizer 清洗、不得覆盖原模板、不得编造待核实”的修改，须有用户明确指示并写入 handover。
2. 不得借“优化”弱化既有硬门禁。
3. 交付前对照 `TODO.md` 与用户原始要求逐项核对；未完成项转入下一份 handover 的“遗留问题与下一步”。