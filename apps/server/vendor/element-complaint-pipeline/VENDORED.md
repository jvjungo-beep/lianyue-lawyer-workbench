# 模块 7 vendored 参考包：element-complaint-pipeline 1.12.0（macOS 兼容工作副本）

- **来源**：[写文书项目.zip](../../../../../写文书项目.zip) 内的 `skill/element-complaint-pipeline/` 与 `tests/`。原包为本机工作区资产，不是本仓库自研；原归档未修改。
- **用途**：仅为模块 7 的 macOS 兼容适配、规则/门禁借鉴和内部验收参考。**尚未接入工作台模块 7 服务/路由/UI，也未启用为 DSH 用户技能。**
- **许可边界**：本目录没有独立 LICENSE；上游部分来自 MIT 的 `element-complaint-filler`、`humanizer`（保留原作者署名），KAI 5.9.4 内容源不在包内且有“未经授权不得修改/改编/二次分发”声明；`.docx` 官方模板与来自 `retainer-offline 3.4.2` 的模板同样需在对外再分发前确认权属。禁止把本目录直接当作可对外分发的生产技能包。
- **分发边界（DEC-05 A，2026-12-20 用户拍板）**：**仅本所内部参考使用，不对外分发**；当前 `scripts/build-portable.ps1` 会整体复制 `apps/server/vendor`，因此不得把含本目录的便携包发给所外；如需对外发布便携包，先确认许可并按 SPEC 从打包清单排除本目录（或取得授权），并保留上游 MIT 署名/NOTICE。

## 纳入内容

- `VERSION`、`DISCIPLINE.md`、上游 `README.md`（历史 Windows 记录，原样保留）。
- `skill/element-complaint-pipeline/`：SKILL.md、assets、references、retainer-templates、scripts、测试用法律核验凭证等（去除 `__pycache__`/`.pyc`）。
- `tests/`：`run_all_tests.py`、`baseline_e2e.py`、9 组回归及 2 个输入 JSON 夹具；未带 Windows 生成的 `_work`、回滚快照、项目历史 validation/handover、人工 trial 文件。
- `tests/fixtures/source-skills/`：仅含版本 manifest 和空占位文件，用于验证默认 `--skills-root` 路径；**不是 KAI/humanizer/filler 的真实实现，不包含法律内容**。

## macOS 兼容修复（本轮）

1. 上游 `templates-b64.json` 的 67 个键在 Windows 生成时使用反斜杠。`preflight.py` 校验与 `restore_templates.py` 的 unpack/check 未规范化，macOS 会把 `assets\*.docx` 当成字面文件名而误报 67 份模板全部缺失。现统一将载体相对路径 `\` 转 `/`，`pack` 则固定输出 POSIX 相对路径。
2. `preflight.py` / `run_pipeline.py` 默认 skill 根硬编码 `~/.dsh/skills`，工作副本放在 vendor 时找不到源技能。保留 `--skills-root` 显式参数与旧默认，并增加 `ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT` 环境变量覆盖；仅用于配置路径，不改变版本/内容/证据校验。
3. 测试去掉 `D:\work station\...`、`C:\Users\52913\...`：按 `PROJECT` 相对路径定位工作副本；通过环境变量把默认根指向测试夹具；`run_all_tests.py` 默认报告改写到 `tests/_work/full_regression.txt`。
4. 工作台上的 `fill_helpers.py` 已使用 macOS `textutil`；其余脚本由 bundled Python 3.12.14 + python-docx/lxml 运行。不修改上游正式法的核验结论或 67 份官方模板 hash。
5. 根 `.gitattributes` 对本目录标记 `-text`，禁止 Git 自动改行尾：上游 `references/legal-verification/manifest.json` 的 43 个文本文件 SHA-256 与 CRLF 原字节绑定（仓库索引实测 43/43 一致），`templates-b64.json` 的 DOCX base64/MD5 也不得受 EOL 转换影响。否则工作树 macOS 通过但新鲜 clone 会完整性失败。

## 验证（2026-12-19，本机 macOS）

- 基线：`python3 -B tests/run_all_tests.py` → **FAIL 7/9**：`test_closure.py`、`test_runner_contract.py`，因 Windows 路径在 macOS 拼接为 `.../D:\...`。
- 修复后：**PASS 9/9 组**，包含真实脚本本地填充/回读、受保护符号、证据门禁、humanizer 锁、case pack、S0–S6 runner contract 及 35 份 retainer 渲染。
- `restore_templates.py check`：**67/67 模板就位且 md5 一致**。
- `preflight.py --skills-root <fixture>`：`pass=true`，deps docx/lxml=true、67 官方模板、37 份凭证；**三源是测试空夹具，不是实际 KAI/humanizer/filler 已安装或真实 AI 起草验证**。
- 执行运行时：bundled Python 3.12.14；所有测试输出写 `tests/_work/`（gitignore）及 `/tmp`，未写工作台正式数据库/案卷。
