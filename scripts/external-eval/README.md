# 外部技能隔离评估脚本（v0.147）

配合 `docs/architecture/B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md` 与
`docs/architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md` 使用。

> 适用范围（2026-12-20 澄清）：本脚本是 v0.147 一次性隔离评估的可复跑脚手架，不是产品运行时，也不在 `pnpm test:all` 门禁内（`selftest` 需手动执行）。证据是 2026-12-19 的固定版本快照，不随代码自动更新。

## 原则

- 只用 Python 标准库做下载、清单、许可探测、静态扫描和模板同源比对；**不执行第三方候选代码**。
- 所有第三方内容落在 `--root`（建议 `/private/tmp/lianyue-external-eval-20261219`），仓库内只保存脱敏后的证据 JSON。
- 固定候选版本/仓库/分支；`source-lock.json` 记录 GitHub 解析到的 commit、SkillHub ZIP 的 SHA-256 与 `_meta.json`。
- `m6-new-litigation-visualization` 在本机 GitHub 带宽下完整 clone 会超时，脚本改用 **GitHub REST API 固定 main commit + tags + 许可/关键文件** 的选择性审计路径（`SELECTIVE-AUDIT.json` 标记 `partial: true`、`testsRun: not_run`）。

## 用法

```bash
# 1) 脚本自检（zip 中文名还原、路径穿越拒绝、静态扫描与树哈希确定性）
python3 scripts/external-eval/run_eval.py selftest

# 2) 下载 + 解包到仓库外隔离目录（约 20MB，不运行候选代码）
ROOT=/private/tmp/lianyue-external-eval-20261219
python3 scripts/external-eval/run_eval.py fetch --root "$ROOT"

# 只补某一个候选：--only m6-new-litigation-visualization

# 3) 许可/文件清单/静态安全扫描 → 证据 JSON
python3 scripts/external-eval/run_eval.py audit --root "$ROOT" --out "$ROOT/audit.json"

# 4) 模块 5/7 模板同源比对（含 templates-b64.json 内嵌 DOCX）
python3 scripts/external-eval/run_eval.py templates --root "$ROOT" --out "$ROOT/templates-homology.json"
```

脚本输出不含任何真实案卷/密钥；`audit.json` 的 `root` 与夹具路径为占位符，便于脱敏入库。

## 可复跑范围（请勿扩大表述）

- **可由本脚本重新生成**：`fetch`（候选下载/固定版本/锁文件）、`audit`（许可/文件清单/静态扫描）、`templates`（模板同源 SHA 比对）；`selftest` 为脚本自检。对应证据：`external-skills-audit.json`、`external-skills-source-lock.json`、`module5-7-template-homology.json`。
- **不能由本脚本一键生成**：`docs/handover/v0.147-evidence/module4-synthetic-benchmark.json`（同一合成复杂合同下的模块 4 对照基准）是人工按下方命令/隔离脚本执行后整理的**一次性快照**；`external-skills-test-runs.json` 也是人工在临时 venv 运行候选测试的记录。`run_eval.py` 没有 benchmark/test-run 子命令。
- 上述证据不构成持续门禁；不得把“可复跑 fetch/audit/templates”表述成“整套评估/基准可一键复跑”。

## 确定性测试（脚本不自动执行，需隔离临时目录）

以下命令在临时 venv 中执行，**不修改仓库依赖/锁文件**；结果见
`docs/handover/v0.147-evidence/external-skills-test-runs.json`：

```bash
# 临时 venv（例如使用 DSH bundled Python 3.12）
python3.12 -m venv --system-site-packages "$ROOT/venv"
"$ROOT/venv/bin/python" -m pip install -q PyYAML pytest

# 模块 4：liujunchao-nju/contract-review-checklist（MIT）
(cd "$ROOT/github/m4-contract-review-checklist" && \
  PYTHONDONTWRITEBYTECODE=1 "$ROOT/venv/bin/python" -m pytest -q -p no:cacheprovider)

# 模块 7：qwertyzhu/legal-writing-deai（Apache-2.0）
(cd "$ROOT/github/m7-legal-writing-deai" && \
  PYTHONDONTWRITEBYTECODE=1 "$ROOT/venv/bin/python" -m pytest -p no:cacheprovider --disable-warnings -o addopts='' -q)

# 模块 4：合同智囊自带脚本（脚本内有独立统计输出；test_format_redline 依赖外部 officecli）
(cd "$ROOT/skillhub/m4-contract-master" && for f in test_classify_equity.py test_fatian_template_source.py test_format_redline.py; do \
  PYTHONDONTWRITEBYTECODE=1 "$ROOT/venv/bin/python" "scripts/tests/$f"; echo "exit=$?"; done)

# 合成夹具基准（复杂格式合成合同.docx，SHA-256 d8e656…f93d55；副本放临时目录）
# 现有引擎：见 evidence/module4-synthetic-benchmark.json → currentEngine
# checklist：显式 --type sales --party 甲方，--redline-docx 输出到临时目录
# contract-review-pro：用从 DOCX 提取的纯文本调 ContractReviewSession；无 HanLP 时 0 条款/0 风险
```

## 证据

- `docs/handover/v0.147-evidence/external-skills-audit.json`
- `docs/handover/v0.147-evidence/external-skills-source-lock.json`
- `docs/handover/v0.147-evidence/external-skills-test-runs.json`
- `docs/handover/v0.147-evidence/module4-synthetic-benchmark.json`
- `docs/handover/v0.147-evidence/module5-7-template-homology.json`

评估结论、许可处置与后续建议见 `docs/architecture/EXTERNAL_SKILL_EVALUATION_REPORT_v0.147.md`。
