# HANDOVER v0.143（2026-12-19）— 模块 7 写文书流水线 macOS 兼容落库；模块 5 retainer-offline 归档查找；技能借鉴决策登记

> **性质**：工程兼容与资产清点，模块 7 仍为 **vendor 参考包，未接入业务服务/路由/UI**。真实合同、WPS/Word、真实 37 页/模型、生产库验收仍按用户要求只登记待补，见 [v0.142 §六](HANDOVER_v0.142.md)。
> **基线**：`main @ e4eb986`（v0.142）；本轮代码提交 `df0e26e`，文档提交与 annotated tag `v0.143` 单独记录。

## 一、用户决定

1. `fazhi-law` 的 `legal-drafting` 及其中模板：**先不做**；未复制、未启用、未修改该市场缓存。
2. 同意将写文书项目的质量门禁/取证机制作为模块 7 的借鉴方向。
3. 同意模块 6 复用仓内 `doc-deep-read`、`case-qa`、`hearing-preparation`、`build-evidence-bundle` 等的字段/引用/覆盖机制；本轮仅登记为后续实施约束，不改模块 6 业务代码。
4. 同意模块 4 保持现有 `contract-review-3.4.1` 为主，模块 5 保持现有生成器/MCP skill 为主，不引入市场远程连接器。
5. 用户提示模块 5 有 `retainer-offline` ZIP、模块 7 有 `element-complaint-pipeline 1.12.0`，这些内容需做 macOS 兼容。

## 二、模块 5：retainer-offline ZIP 查找结果

- 本轮搜索了仓库历史/忽略文件、工作区及 Downloads、Desktop、Documents、`Nutstore Files/律所网站建设专项/Skill归集`、WorkBuddy 本机技能/插件缓存、`/tmp`、废纸篓及 Spotlight 文件名索引；**未找到名为 `retainer-offline` / `ratainer-offline` 的 ZIP 或已解压副本**。
- `写文书项目.zip` 入口共 3,988 项，根仅含 `DISCIPLINE.md/README.md/TODO.md/VERSION/handover/rollback-snapshots/skill/tests/validation`，**没有嵌套 ZIP 或 retainer-offline 目录**；其内只有 `element-complaint-pipeline` 一个 SKILL。
- 仅找到上游文档提到的来源 `retainer-offline 3.4.2` 与历史 Windows 路径 `D:\workbuddy测试文件夹\retainer-offline (2)`；当前 macOS 模块 5 [`litigation-retainer-generator`](../../../apps/server/vendor/litigation-retainer-generator/SKILL.md) 与 140 项 Python 测试已在用，可能来自其既有整理移植，但不能据此声称已打开该 ZIP。
- 写文书项目包内已内嵌 **35 份**由 `retainer-offline` 衍生/审查的模板和 `scripts/retainer_render.py`。本次 macOS 测试实际跑通 `test_retainer.py`（35 模板 hash/白名单、个人/公司/刑事/全风险/程序性渲染、D1 角色与 35 份资产 hash 不变）；这证明的是**模块 7 包内衍生资产**，不等于模块 5 原 ZIP 已取得或完整模块 5 已验收。
- 请提供 `retainer-offline` ZIP 在 macOS 上的实际路径（或重新放入工作区）后才能打开原包做逐文件来源、许可与差异审计。

## 三、模块 7：element-complaint-pipeline 1.12.0 macOS 兼容

### 3.1 落库位置与边界

- 新增 vendor 参考副本：[apps/server/vendor/element-complaint-pipeline](../../../apps/server/vendor/element-complaint-pipeline/VENDORED.md)。
- 来源为现有 [写文书项目.zip](../../../../写文书项目.zip) 的 `/tmp/wenshu-extract` 工作副本；commit 仅带入上游 `VERSION/DISCIPLINE/README`、`skill/element-complaint-pipeline/`（67 官方模板、35 retainer 模板、references/scripts）与运行回归所需 `tests/`；不带 `rollback-snapshots`、历史 validation/handover、Windows 生成 `_work`、人工 trial。上游原 zip 未修改，复制件不含 `__pycache__`/`.pyc`。
- **未授权/未完成的边界**：没有独立 LICENSE；KAI 只读内容源、element filler/humanizer 需要另行安装/确认，当前本机未见真实三源目录；本轮使用测试占位夹具验证 runner 路径契约，**没有运行真实 KAI/humanizer/filler 生成正文，也没有接入模块 7 服务/路由/UI 或 DSH 技能目录**。对外分发前仍需许可确认。详见 `VENDORED.md`。

### 3.2 修复的 macOS 不兼容

1. **模板载体反斜杠路径**：上游 `references/templates-b64.json` 的 67 个键是 Windows 风格 `assets\*.docx`，macOS 上 `Path / rel` 把反斜杠当字符字面量，`preflight.py` 误报 67 份模板全缺失；`restore_templates.py unpack/check` 同样失效。修复为读取载体时将反斜杠规范化为 `/`，`pack` 固定 `.as_posix()`。不改模板二进制/hash/JSON 内容。
2. **可配置来源技能根**：`preflight.py` 与 `run_pipeline.py` 支持显式环境变量 `ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT`，未设置时保留原工作副本/`~/.dsh/skills` 查找；不放松版本、必备文件、证据、模板校验。
3. **测试路径可移植**：`baseline_e2e.py`、`test_closure.py`、`test_runner_contract.py` 去除 `D:\work station\...`、`C:\Users\52913\...`；由 `PROJECT` 相对定位，测试通过环境变量将默认源根指向 `tests/fixtures/source-skills`。`run_all_tests.py` 报告写入忽略目录 `tests/_work/`。
4. **测试夹具非真实技能**：`tests/fixtures/source-skills/{kai-5.9.4,element-complaint-filler-1.4.4,humanizer-1.0.0}` 只有固定版本 manifest 与空占位文件，README 明示无真实实现/法律内容；仅仅避免外部源缺失导致 runner 契约测试不可跑，不伪报真实 AI 生成。
5. **Git 行尾保护**：根 `.gitattributes` 对 vendor 目录 `-text`，保留上游字节；实测 Git 索引中证据 manifest 的 43/43 文本 SHA-256 一致、DOCX 二进制不被 EOL 处理。否则工作树 macOS 通过但全新 clone 会因 CRLF→LF 校验失败。

### 3.3 实际验证

| 项目 | 结果 |
| :--- | :--- |
| 修复前基线（bundled Python 3.12.14，`python3 -B tests/run_all_tests.py`） | **7/9 组 PASS**；`test_closure.py`、`test_runner_contract.py` 因硬编码 Windows 根失败，实际报找不到 `.../D:\work station\...` |
| 修复后同一套测试 | **9/9 组 PASS**：adapters、party_info、scenarios、retainer、evidence_gate、humanizer_lock、closure（含 S0–S6 runner finalize）、lint_checkbox、runner_contract（GBK legacy env、S5 注册、S6 原子失败/恢复等） |
| `restore_templates.py check` | **67/67 模板就位且 md5 一致** |
| `preflight.py --skills-root tests/fixtures/source-skills` | `pass=true`，errors/warnings=[]；deps python-docx/lxml true；67 assets+carrier；37 receipts/43 files；**三源只是夹具** |
| 既有工作台全量构建与测试 | 四包 `pnpm build` exit 0；`pnpm test:all` 服务端 **609/609**、Web **117/117**、MCP **4/4**、委托器 Python **140 OK**+执行计算 Node **1/1**（vendor 新增不改变 TS 运行代码） |

## 四、修改文件

- 新增：`apps/server/vendor/element-complaint-pipeline/`（上游包+测试+`VENDORED.md`）、`.gitattributes`、本交接。
- 修改：`.gitignore`（仅忽略 vendor `tests/_work/`）；上游 vendor 内 `scripts/preflight.py`、`restore_templates.py`、`run_pipeline.py`、`tests/baseline_e2e.py`、`test_closure.py`、`test_runner_contract.py`、`run_all_tests.py` 与本轮新增测试夹具；根文档同步。
- 未改：工作台 apps/web/apps/server 业务源码、数据库/迁移、模块 4–6 v0.142 行为、35/67 份模板与证据 manifest 字节、外部 `/tmp/wenshu-extract` 原副本、市场缓存 `legal-drafting`。

## 五、下一步（按顺序）

1. 获取 `retainer-offline` ZIP 实际路径；若不存在则明确由律师/用户提供，或确认只以 module7 包内 35 份衍生模板继续评估（仍待许可）。
2. 模块 7：真实三源（KAI/filler/humanizer）可用并许可清晰后，跑一次真实正文生成 S0–S6；现仅 runner/模板/渲染门禁验证。再设计 workbench service/API/UI 接线（confirmed-only facts + 律师名册），不直接全包上线。
3. 模块 6：按已同意方向做小步实现：统一 citation/sourceRef 输出、将 `doc-deep-read` 字段作为提示补充、借鉴 `build-evidence-bundle` 的 proof target/claim 消费契约；保持当前已封存导出不改写。
4. 真实合同/WPS/Word/37 页等验收仍待外部条件，不因 vendor macOS 测试通过而替代。
