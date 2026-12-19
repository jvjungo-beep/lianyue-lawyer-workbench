# 写文书项目

> 根目录：`D:\work station\station2\写文书项目`。本项目承接并实施上一轮确定的四类改造，所有任务清单、脚本、测试、验证记录与 handover 均在本目录内。

## 1. 项目目标

以 `skill/element-complaint-pipeline` 为工作副本，在三个源技能只读的前提下，完成：

1. 为高频模板制作模板适配器（02 民间借贷、04 买卖、14 租赁、05 劳动、15 建设工程、06 交通事故）；
2. 质量门禁可证据化：引用、证据编号、金额、日期由机器校验，按交付级别分级，回执区分机器证据与律师判断；
3. humanizer 增加法律术语锁与语义不变复核；
4. 工程闭环：`write_back` 回写前快照与 rollback、传统式模式转换校验包装器、脱敏导出与留存、case-level pack、S0–S6 runner。

## 2. 目录

```text
写文书项目\
├── README.md              # 本文件
├── DISCIPLINE.md          # 开发/修改纪律（含 handover 规则）
├── TODO.md                # 完整待办清单（随实施更新）
├── VERSION                # 项目版本
├── handover\              # 只增不改的版本交接说明书
│   ├── README.md          # handover 命名规则与模板
│   ├── INDEX.md           # 逐次 handover 索引
│   └── HANDOVER-<NNN>_<YYYYMMDD-HHMMSS>.md
├── skill\
│   └── element-complaint-pipeline\   # 被改造的整合技能（工作副本）
├── validation\            # 每轮验证/测试原始记录
├── tests\                 # 可重复运行的测试脚本（含 _work/ 临时产物）
└── rollback-snapshots\    # 实施前技能快照（如 005/ 为第 005 轮回滚基线）
```

## 3. 只读源技能

- `C:\Users\52913\.dsh\skills\kai-5.9.4`
- `C:\Users\52913\.dsh\skills\element-complaint-filler-1.4.4`
- `C:\Users\52913\.dsh\skills\humanizer-1.0.0`

本项目的任何修改不得写入上述目录，也不得修改 `C:\Users\52913\.dsh\skills\element-complaint-pipeline`（上一轮安装副本）；改造只在 `skill/element-complaint-pipeline` 工作副本内进行。

## 4. 当前状态

- 基线：整合技能 v1.0.1（67 份官方模板，已移除旧版模板）已导入 `skill/element-complaint-pipeline`。
- 已按 HANDOVER-002～005 完成四类改造：模板适配器（6 类）、机器证据门禁与交付级别、法律术语锁与语义不变复核、工程闭环（快照回滚/传统式包装器/脱敏导出/case-level pack/S0–S6 runner）。当前工作副本版本 **1.12.0**。
- 已安装：2026-12-18 工作副本 **1.12.0**（218 文件，逐文件 sha256 一致）已安装到 `C:\Users\52913\.dsh\skills\element-complaint-pipeline`（1.0.1 备份 `_backup_element-complaint-pipeline_1.0.1_20261217-173318`，1.4.0 备份 `_backup_element-complaint-pipeline_1.4.0_20261217-175011`，1.4.1 备份 `_backup_element-complaint-pipeline_1.4.1_20261217-180820`，1.5.0 备份 `_backup_element-complaint-pipeline_1.5.0_20261217-192438`，1.6.0 备份 `_backup_element-complaint-pipeline_1.6.0_20261217-213337`，1.7.0 备份 `_backup_element-complaint-pipeline_1.7.0_20261217-223036`，1.8.0 备份 `_backup_element-complaint-pipeline_1.8.0_20261217-231630`，1.9.0 备份 `_backup_element-complaint-pipeline_1.9.0_20261218-005439`，1.10.0 备份 `_backup_element-complaint-pipeline_1.10.0_20261218-012118`，1.11.0 备份 `_backup_element-complaint-pipeline_1.11.0_20261218-173500`，项目内快照 `rollback-snapshots/007/`～`rollback-snapshots/017/`）；见 HANDOVER-007～017。
- 017 轮（v1.12.0）：按 HANDOVER-016 只读诊断修复 P0-1（pyproc 统一 UTF-8 子进程）、P0-2（`adapter.py fill-plan --update-pack` 登记 fill.plan_file）、P1-1/P1-2（S6 --finalize 候选验证后原子提交，失败 blocked 只写 gate-receipt.failed.json）、P1-3（references/legal-verification 37 凭证随技能打包）、P1-4（非法 party_info 硬失败），以及同版 P2 项；新增第 9 组 `tests/test_runner_contract.py`；`skill-craft stamp` 刷新 217 文件 checksum、verify 6/6、九组回归 PASS、安装 218/218 hash 一致、已安装 trial S0–S6 PASS。见 HANDOVER-017。
- 当事人/代理人信息块预填（v1.5.0 起，v1.6.0 支持多代理人）：交接包可选 `party_info`（`init_pack.py --party-info` 或 `party_info.py set ... --update-pack`）；`adapter.py fill-plan` 自动为识别到的当事人/代理人信息块生成 `replace_para` 动作（保留官方标签，勾选项自动 `☑`）；多个代理人时生成 `clone_row` 动作克隆代理人信息行；`postfill_audit.py` 按输出实际行核对每个代理人/当事人字段、空标签与未匹配项；见 `references/party-info.md`、HANDOVER-009、HANDOVER-010。
- 试跑与场景：已完成 02 民间借贷纠纷 S0–S6 真实案件脱敏素材试跑（S0–S6 PASS，status=verified，delivery_level=review，evidence_checks=warn 7 项；v1.4.1 修复 ai_tell_lint 勾选符号误判 emoji、validate_pack final 输出缺失 TypeError）；v1.5.0 带 `party_info` 复跑 PASS（35 动作=29 要素+6 手动块）；v1.6.0 带**两个代理人**的完整 S0–S6 模拟试跑 PASS（40 动作=29 要素+1 个 `clone_row`+10 个手动块填充，audit pass、party_info pass、warning 5；第二个代理人为模拟数据）；`tests/test_scenarios.py` 覆盖六模板 2 代理人、02 三代理人、`agents: []`、无 agents 键、部分信息、同角色+类型多当事人克隆与受限表格警告；见 HANDOVER-008～010、015、`validation/010_*`、`validation/015_*`。
- retainer 模板审查与接入（v1.7.0 接入 → v1.8.0 内容审查筛选）：对 `retainer-offline` 3.4.2 的 38 份模板逐份评估内容适用性（委托方立场、地域/阶段、自然人样式、与官方 67 类重叠、律所内嵌信息、条款缺陷、风险收费/法条适配），**纳入 35 份**（13 委托材料 + 22 程序性文书；A 8 / B 7 / C 5 / D 2），**不纳入 3 份**（A3 律师调查令使用承诺书、C4 强制执行申请书、C6 执行行为异议申请书），D1 管辖异议申请书修正占位符方向。`retainer-templates/` 存审查后模板；`scripts/retainer_render.py`（`verify`/`list`/`render`，程序性文书必须 `--docs`/`--category` 显式选择，报告含 review/warnings，风险代理禁类案由拦截，收费条款注入）；审查表与待律师确认事项见 `references/retainer-review.md`；渲染件不进入 S0–S6/humanizer（不得借此规避 humanizer）；来源模板内嵌律所/律师/账户信息原样保留。v1.9.0 按审查意见修订 6 份委托材料模板内容（ret-001/005 补齐条款编号、收窄利益冲突豁免、明确有效期、公司合同补风险告知；ret-006 笔误；ret-009 公司材料清单收件人/地址/电话；ret-010 刑事合同仲裁机构与过宽条款；ret-013 会见信引用），来源目录未改、manifest 哈希与 `review.status=revised` 同步；程序性文书新增 `client_role`（委托方诉讼地位）与 `procedure_stage`（程序阶段）必填字段及 manifest `client_roles`/`allowed_stages` 硬校验（缺失或错配即拒绝生成）。v1.10.0（014）完成程序性文书与 ret-013 法条引用 legal-verification 双源核验（37 份凭证）、B3/C1/A9/A1/ret-013 引用修订与多阶段模板 `stage_roles` 组合校验；v1.11.0（015）完成多当事人：`party_info` 同角色+类型多项克隆（无要素填写区表格）/`postfill_audit` 逐块核对，`retainer_render` 支持 `plaintiffs`/`defendants` 多行首部与 `details/address/phone`、单值拆分、`party_counts`。见 HANDOVER-011～015、`validation/012_*`～`validation/015_*`。
- 待办与进度：见 `TODO.md`；逐次交接见 `handover/INDEX.md`。
- 测试入口：统一入口 `tests/run_all_tests.py`（顺序运行下列九组并输出报告）；分组 `tests/test_adapters.py`、`tests/test_party_info.py`、`tests/test_scenarios.py`、`tests/test_retainer.py`、`tests/test_evidence_gate.py`、`tests/test_humanizer_lock.py`、`tests/test_closure.py`、`tests/test_lint_checkbox.py`、`tests/test_runner_contract.py`、`tests/baseline_e2e.py`；试跑脚本 `tests/trial_008_lending.py`（针对已安装技能，支持 `--party-info`/`--work-dir`/`--log`），示例 `tests/party-info-008.json`、`tests/party-info-010-two-agents.json`。

## 5. 常用命令（Python 使用 DSH 自带运行时）

```powershell
$PY = 'C:\Users\52913\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe'
$SKILL = 'D:\work station\station2\写文书项目\skill\element-complaint-pipeline'
& $PY "$SKILL\scripts\preflight.py" --skills-root 'C:\Users\52913\.dsh\skills'
& 'C:\Users\52913\.dsh\skills\skill-crafting\bin\skill-craft-verify.exe' verify $SKILL
```