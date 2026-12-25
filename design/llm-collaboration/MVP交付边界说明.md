# MVP 交付边界说明（合成工作台 MVP）

> **2026-12-24 后续决定（已迁入主工作台后，用户指示）**：原「不改 A 技能」边界已被用户决定取代——`skills/legal-fact-chronology` 已直接替换为 case-fact-reader（旧 v1 runtime 移至 `apps/server/vendor/legal-fact-chronology-v1/` 兼容旧 FactChronologyPanel）。**新版两表在主工作台未做入口接口位置**（只有隐藏 `/?view=case-fact` + 首页文字提示），A 侧接手见 `docs/handover/A_SIDE_HANDOFF_CASE_FACT_2026-12-24.md`。其余「合成工作台 MVP / 未联调真实 A / 独立端口 / 不写 A 案库」边界不变。

- 生效日期：2026-12-24
- 适用基线：`fix/qa-b4-boundary`（基线 `7caa31f`，批次 4 D18/D19/D20 边界固化）
- 详细决策台账：`design/llm-collaboration/quality-audit-20261224/批次4-D18D19D20-架构边界与决策台账.md`

## 必须明确告知的交付边界

1. **当前为合成工作台 MVP，未联调真实 A。**
   - 当前只验收合成工作台（`fixtures/workbench.json`）+ 确定性 `FixtureModelGateway`；真实 A 侧 `GET /api/cases`、`GET /api/cases/:id`、`GET /api/documents/:docId/pages` 等只读 API **未接入、未联调、未实现 `HttpWorkbenchProvider`**，未启动 A 服务、未发送真实 A 请求、未读取真实案卷或 `CASE_STORAGE_ROOT`。
   - 不得把合成 fixture 的验收结果表述为“已对接真实工作台/真实案卷/真实权限/真实原件页图”。
2. **默认 provider/gateway 为 synthetic/fixture，非 fixture 缺配置 fail-closed。**
   - `app.workbench.get_provider()` 默认返回 `SyntheticWorkbenchProvider`；当前没有真实 A provider 配置入口或静默回退路径。
   - `app.processing.gateway.build_gateway(settings)` 默认返回 `FixtureModelGateway`；配置 `WORKBENCH_MODEL_GATEWAY=http` 但缺 `WORKBENCH_MODEL_BASE_URL`/`WORKBENCH_MODEL_NAME` 时抛出 `ModelGatewayError(code="MODEL_CONFIG_ERROR")`，未知网关值抛出 `MODEL_GATEWAY_UNSUPPORTED`，不会静默回退 fixture；构造阶段不访问网络。
3. **独立端口部署（不同源改造）。**
   - 当前 B 是独立 FastAPI 应用，推荐以独立端口/进程部署（例如 `127.0.0.1:18090`，与 A 默认 3090 区分），不挂 A 路由树、不混合同源反向代理。
   - 本轮**不做**同源 base path/路由前缀改造；`app/static/app.js` 仍直接请求根路径 `/api/...`，`index.html` 仍引用 `/static/...`。若未来选择同源挂载，必须先按 D19 决策并另立评审。
4. **B 数据独立存储、B 的 sealed 不等同 A 确认版、不写 A 案库。**
   - B 只写自身配置的数据目录（processing SQLite + `artifacts/`），不共享 A 的 SQLite/修订目录。
   - B **不写 A 案库**：无 `.litigation_index/fact-chronology` 读写/写入引用，不写 `output/current.json`、`案件索引.json`、`work/revisions/rNNNNNN`，不调用 A `factChronologyService` 或 `runLegalFactPython`。
   - B 的 `sealed` 是 MVP“一步复核 + 布尔确认”占位，**不等同 A 侧两阶段复核封存确认版**（A 的 `expectedRevisionDigest`/8 项清单/固定确认语/finalize/`output/current.json`）；B 导出物不得作为 A confirmed JSON 或模块 7 输入。
5. **Skill 调用与 A 技能边界。**
   - B 仅通过 `SkillRunner` 调用约定的 `design/llm-collaboration/case-fact-reader/scripts/tables.py` 的 `build` / `check`；不调用 reader runtime/archive/OCR 脚本。
   - A 侧 `skills/legal-fact-chronology` 保持 `SKILL_VERSION=1.1.0`、`contract_version/schema_version=fact-chronology-1.0`（仅 v1 schema）只读不动。
   - **禁止**将本仓库 `case-fact-reader/runtime` 或根旧项目 `legal-fact-chronology` 复制、覆盖、替换到 A 侧 `skills/legal-fact-chronology`；禁止 B→A 桥接、双写、同步或自动投影。reader runtime 来源/版本/哈希见 `design/llm-collaboration/case-fact-reader/runtime/SOURCE_MANIFEST.json`。

## 验证入口（只读）

```bash
PYTHONDONTWRITEBYTECODE=1 /Users/zhou/Downloads/case\ fact/workbench-dev/venv/bin/python \
  design/llm-collaboration/case-fact-workbench/scripts/check_mvp_boundaries.py
```

该脚本只读、不写 DB/文件、不触网；外部 A-root 不存在时仅 A 目录核查项记为 `SKIP`，其余项仍须 `PASS`。
