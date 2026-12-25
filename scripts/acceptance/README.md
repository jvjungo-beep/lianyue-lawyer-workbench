# UI / 验收辅助脚本（scripts/acceptance）

这些脚本来自 v0.141 的一次性验收（原先放在被 `.gitignore` 忽略的 `.test-tmp/`），2026-12-20 整理入库、参数化本机路径，供在**隔离服务**上复用。

> **2026-12-22 注意**：模块 4 已改为 LLM 主审 + Skill 校验写回，界面/记录默认 `reviewEngine=llm`；但下方两份浏览器脚本仍硬编码旧规则/独立审查文案与“每份都有修订”假设，**尚未适配，不要直接拿旧的 9/9、55/55 作为当前验收**。重跑前须按 [职责边界与实现](../../docs/architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md) 重写断言并配置好受隐私门禁约束的模型通道；`m4_test_fill_s1.py` 仍是旧规则写回层的合成测试。它们不进入 `pnpm test:all`，不是 CI 门禁；默认不会触碰默认库，但会按你给的 `BASE_URL` 操作该服务的数据，**只对隔离 `CASE_STORAGE_ROOT` 的测试服务运行**。

## 环境准备

- Node 24（可用仓库构建同一 Node）、`playwright-core` 已是 `apps/server` 依赖（脚本按相对路径加载，无需额外安装）。
- Chrome/Chromium 可执行文件；默认取 macOS 的 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，可用 `CHROME_PATH` 覆盖。
- 一个隔离服务（临时 `CASE_STORAGE_ROOT`，不要指向真实案卷/默认库），端口由你指定。
- 如果隔离服务是全新库、首启停在「先确定本地台账目录」：设置 `LEDGER_ROOT` 为该隔离台账目录，脚本会先调用 `/api/ledger/initialize` 完成初始化（不要指到默认库）。
- 输出目录不要放仓库内；默认写系统临时目录。

## 1. 合同审查 UI 走查：`ui-contract-flow.mjs`

前置（须已准备好隔离服务）：

1. 服务中存在可关联的正式案件 → 设置 `LINK_CASE_ID`；
2. **至少一条“真修订版已生成 + 临时项目 · 未建案”的成功审查历史**（脚本会选它下载三件产物并执行 D-D4 转正；可用同一夹具通过 `POST /api/contract-reviews` 先提交一次，或先手动上传一次）。只复用已有隔离库时，若历史里只剩已转正记录，脚本会明确报“前置条件缺失”而不是误点第一行；此时用同一夹具再提交一条成功记录即可。失败历史可选：有则额外核验失败横幅，无则跳过该步；
3. 夹具为 `.docx` 测试合同（可用 `fixtures/make_complex_contract.py` 生成一个合成复杂合同；需要 python-docx）。本机 v0.141 合成夹具在 `/private/tmp/lianyue-contract-acceptance/复杂格式合成合同.docx`（SHA-256 `d8e65631…f93d55`），仅示例、不在仓库。

```bash
BASE_URL=http://127.0.0.1:3190 \
LINK_CASE_ID=<已存在的正式案件 id> \
CONTRACT_FIXTURE=/path/to/复杂格式合成合同.docx \
LEDGER_ROOT=<隔离 CASE_STORAGE_ROOT> \
OUT_DIR=/tmp/lianyue-ui-contract-acceptance \
node scripts/acceptance/ui-contract-flow.mjs
```

可选：`OUT_DIR`（默认 `os.tmpdir()/lianyue-ui-contract-acceptance`）、`CHROME_PATH`、`RUN_ID`（缺省为时间戳；用于生成唯一的临时项目名/新常法容器名，避免重复运行重名）。

核验：顶栏进入合同审查、失败横幅（若有）、真实浏览器下载 redline/clean/report、转正二次确认（关联已有案件）、刷新后状态保持、重新上传并调用技能成功、新建常年顾问容器（`businessCategory=retainer`）且两条审查记录关联、浏览器 console/pageerror 为 0。输出 `contract-ui-report.json` 与截图到 `OUT_DIR`（脱敏）。
说明：下载的“清洁版”是**最终稿**——在修订版基础上接受全部修订并去除所有批注，不含 `w:ins` / `w:del` 修订痕迹与批注锚点，修订跟踪已关闭；需要逐项比对时下载修订版。脚本会独立解包核验两者差异。

## 1.1 真实公开合同样本走查：`ui-contract-real-samples.mjs`

用于 2026-12-21 的「3 份买卖 + 3 份借款公开范本」隔离实跑（仅对给定 `BASE_URL` 的隔离服务操作）。前置：`SAMPLES_DIR` 里 6 个 .docx、`SAMPLES_METADATA`（含 id/kind/file/title/sourceUrl/sha256 等）、已存在可关联的 `LINK_CASE_ID`，可选 `LEDGER_ROOT` 用于全新隔离台账初始化。需要 DSH Python（`PYTHON_BIN`）带 python-docx，用于修订版最终视图 vs 清洁版文本比较。

```bash
BASE_URL=http://127.0.0.1:3215 \
OUT_DIR=/tmp/lianyue-m4-real-out \
SAMPLES_DIR=/tmp/lianyue-m4-real-samples/final \
SAMPLES_METADATA=/tmp/lianyue-m4-real-samples/samples_metadata.json \
LINK_CASE_ID=case_xxx LEDGER_ROOT=/tmp/lianyue-m4-real-accept/ledger RUN_ID=m4real1 \
PYTHON_BIN=<带 python-docx 的 python> \
node scripts/acceptance/ui-contract-real-samples.mjs
```

核验：首页只显示“入口位置待统一确认”的不可点击提示、快捷卡片与顶栏合同审查按钮均不显示；通过隐藏验收直链 `/?view=contract` 进入。逐份 6 个样本通过真实文件输入提交，等 POST 201，真实浏览器下载修订版/清洁版/底稿，独立解包 `w:ins`/`w:del`/批注/清洁版无残留/可见文本一致；底稿含 `clause_reviews` 两项独立审查（含法定后果）且追加 edit 均有锚点、成功追加的条款位于签名/附件说明之前；逐份转正（前 5 份 link_case，末份 new_retainer 并核验 retainer），服务端真相复核，console+pageerror 数为 0。输出 `OUT_DIR/contract-real-samples-report.json` 与截图。**只用隔离服务**，不要指向默认 3090。

> 注意（2026-12-21 15:40 用户纠正）：用户明确合同审查入口位置暂不确定、暂不显示。脚本已按当前状态改为核验“首页只留提示、入口计数为 0、隐藏验收直链可用”；旧的入口可见版 55 项证据仅保留作历史记录，不再是当前状态。

## 1.2 合成参数补全写回测试：`m4_test_fill_s1.py`

用于验证“带测试参数/人工核对修订计划时，S1 原来的 6 条 skipped 可实际写回”的场景；**不是产品自动填充，不是真实交易**。脚本只在指定的新临时目录生成，校验原公开样本 SHA-256 后不修改原文件，输出一份标注“测试填充稿”的副本、修订版、清洁版、测试修订报告、脱敏已核对计划和写回摘要。

```bash
<带 python-docx 的 python> scripts/acceptance/m4_test_fill_s1.py \
  --source /path/to/S1_二手物品买卖合同.docx \
  --out-dir /tmp/new-s1-test-fill
```

所有当事人、证件号、标的、价款（12,000 元）、日期（2026-12-22）、违约金（日 0.05%、上限 10%）、保密（3 年）等均为合成参数；`--out-dir` 须为新目录。证据与结果见 `docs/acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md`。

## 2. 事实梳理 UI 走查：`ui-facts-flow.mjs`

前置：隔离服务中已有某案件及至少一个事实梳理批次；设置 `CASE_NAME` 为 UI 中显示的案件名（不是 id）。

```bash
BASE_URL=http://127.0.0.1:3190 \
CASE_NAME='模块6真实案卷验收（临时库）' \
LEDGER_ROOT=<隔离 CASE_STORAGE_ROOT> \
OUT_DIR=/tmp/lianyue-ui-facts-acceptance \
node scripts/acceptance/ui-facts-flow.mjs
```

可选环境：

- `EXPECT_SNAPSHOT_37=1`：对 v0.141 的真实 37 页验收库做快照断言（partial、75 事实/90 摘录/24 人物/175 覆盖账/48 警告、无已确认导出按钮等）。普通合成/新数据不要设置；默认是通用检查（打开页签、面板加载、无 console error、刷新稳定）。
- `JUMP_CITATION=1`：点击第一条「打开原件核对 · Pn」按钮，核验右侧 PreviewPane 打开并显示 `真实页码 n / …`。需要一个带 `source_citation` 且编号文档唯一命中的批次；若没有按钮会失败。
- `CHROME_PATH`、`RUN_ID`。

输出：`OUT_DIR/facts-ui-report.json` 与截图。不写数据库/不改候选/不确认或封存任何事实。

## 3. 真实 37 页验收助手：`mod6-real-37-acceptance.ts`

用于**真实**模块 6 验收（会调用本机已配置的 PRO 4000 与模型；仅在隔离环境/临时 `CASE_STORAGE_ROOT` 中复制 PDF，不碰默认库，不用于常规 CI）：

```bash
MOD6_ACCEPTANCE_PDF=/path/to/37页.pdf pnpm --filter @litigation/server exec tsx ../../scripts/acceptance/mod6-real-37-acceptance.ts
```

脚本创建临时 `CASE_STORAGE_ROOT` 与临时案件，复制 PDF 后走真实解析/OCR/模型/校验，并把脱敏摘要写到系统临时目录。需自行确认 PDF 可用与隐私要求；完成后临时目录按需清理（删除前确认）。

## 4. 合成夹具生成：`fixtures/make_complex_contract.py`

```bash
python3 scripts/acceptance/fixtures/make_complex_contract.py /tmp/复杂格式合成合同.docx
```

需要 python-docx；生成的 DOCX 仅用于合成测试，不含真实数据。

## 注意

- 所有脚本里的 `BASE_URL` 指向哪个服务，就操作哪个服务的数据；**不要把 BASE_URL 指向默认 3090 生产库**。用隔离端口+隔离 `CASE_STORAGE_ROOT`。
- 报告/截图默认写临时目录；如需入库，请只保留脱敏结果，不含真实案卷/密钥/本机绝对路径。
- 本目录不是产品功能；不要为它们新增 production 依赖。
