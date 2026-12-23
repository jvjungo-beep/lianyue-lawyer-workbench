# 模块 5 · retainer-offline 3.4.2 服务端内容小闭环（2026-12-23）

> 目标：按用户口径「先内容小闭环，再做模块内交互界面；入口由 A 侧定」。本轮把 3.4.2 的 13 份委托类 + 25 份程序性模板接入模块 5 服务端，跑通「输入 → 生成 → 回读 → 文档登记 → SQLite 留痕 → 可查」。**尚未做 UI，未改任何入口。**

## 1. 新增 / 修改文件

- `apps/server/vendor/litigation-retainer-generator/assets/templates-342/`：3.4.2 模板集（13 份委托类，按 个人委托/公司委托/刑事 3 组；25 份程序性 A/B/C/D）；`manifest.json`（kind/role/sha256）、`fee-clauses.json`、`config.json`。
- `apps/server/vendor/litigation-retainer-generator/generate_342.py`：3.4.2 内容生成器（占位符跨 run 替换、收费条款第六条注入、程序性模板附加生成、无残留占位符校验）。
- `apps/server/src/retainer342Service.ts`：新服务 `generateRetainer342Documents`（字段校验、目标目录校验、生成、`registerGeneratedDocs`、`template_generation_records` 留痕）。
- `apps/server/src/routes/retainer.ts`：`POST /api/cases/:caseId/retainer/generate` 在 body `contentVersion === '342'` 时分发到新服务；缺省仍走旧 27 份 legacy 路径。
- `apps/server/src/retainerService.ts`：导出 `sanitizedPythonEnv` / `registerGeneratedDocs`；旧路径遇到 `pure-risk` 明确拒绝（全风险只走 342）。
- `packages/shared/src/types.ts`：`RetainerGenerateRequest` 增加 `contentVersion?: 'legacy' | '342'`、`proceduralTemplateIds?: string[]`，`feeType` 增加 `'pure-risk'`。
- `apps/server/src/tests/retainer342.test.ts`：新增 3 项服务端测试（内容小闭环 + 留痕、公司 3 收费/刑事/程序性、输入校验）。

## 2. 3.4.2 服务端小闭环用法

```
POST /api/cases/:caseId/retainer/generate
{
  "contentVersion": "342",
  "caseType": "civil",              // civil | criminal
  "partyType": "individual",        // civil: individual | organization；criminal 忽略（个人）
  "plaintiff": "…", "defendant": "…",
  "cause": "买卖合同纠纷",           // criminal 时传罪名（如 诈骗罪；也兼容 crime 字段）
  "stage": "一审、二审", "court": "…", "detention": "…",
  "legalRep": "…", "legalRepPosition": "…",
  "feeType": "fixed",               // fixed | semi-risk | pure-risk（刑事只能 fixed）
  "feeAmount": "25000",             // fixed
  "upfrontFee": "20000", "riskRate": "12.5",  // semi-risk
  "riskRate": "15",                  // pure-risk（不填 feeAmount/upfrontFee）
  "documentKinds": ["civil_contract"], // 可选；省略=本组全部 13 份委托类
  "proceduralTemplateIds": ["A1"],   // 可选；25 份程序性模板 id（A1…D2）
  "targetDir": "…"                    // 可选；默认案内 01_基础信息与代理手续/01_委托合同与授权委托书
}
```

- 收费条款：`fixed` / `semi-risk` / `pure-risk` 由 `fee-clauses.json` 注入民事委托合同第六条；刑事不注入、只按固定收费。`feeDesc` 也支持直接传 3.4.2 收费描述（如 `前期2万+12.5%`、`15%`）。
- 产出：委托类按主体组生成（个人 4 / 公司 5 / 刑事 4）；`proceduralTemplateIds` 附加生成（如 `A1 财产保全申请书.docx`），kind 记为 `procedural`。
- 回读：Python 端逐个 word/*.xml 做跨 run 占位符替换，生成后断言无 `{{…}}`；与服务端 3.4.2 JS 引擎同输入的文本对照一致（本轮对照 个人委托固定 4 份 + A1）。

## 3. 留痕（SQLite `template_generation_records`）

- `templateRegistryVersion`: `retainer-offline-342-v1`
- `templateSnapshot`: 所选模板的 `key`（如 `342/个人委托/1 民事委托代理合同.docx`、`342/procedural/A1`）、`profile`、`fileName`、`kind`、`role`、`version: 3.4.2`、`sha256`。
- `inputsSnapshot`: `schemaVersion: 3`、`contentVersion: '342'`、`templateSetVersion: '3.4.2'`、`caseType/partyType/plaintiff/defendant/cause/stage/court/legalRep/...`、`feeType/feeDesc`、`documentKinds`、`proceduralTemplateIds`。
- `outputFiles`: 文件名/kind/role/relPath/sha256。旧 `template_generation_records` 兼容未改。
- 留痕失败沿用显式 `traceWarning`，不伪报 recordId。

## 4. 验证

- `pnpm build` exit 0。
- 新测试 `apps/server/src/tests/retainer342.test.ts`：**3/3 pass**（个人委托固定 4 份 + A1、文档登记 + 留痕；公司 3 收费/刑事固定；输入校验）。
- `pnpm test:all` exit 0：服务端 **651/651**（648 + 新增 3）、Web 127/127、MCP 4/4、Python retainer 141/141、执行计算 1/1、module7 PASS。
- 3.4.2 Python 生成结果与 3.4.2 JS 引擎（`Retainer.generate`）同输入文本一致：个人委托固定 4 份 + A1 对照 SAME。

## 5. 边界 / 尚未做

- **未做 UI**：现有 `CaseIntakeWizard` 第 2 步尚未切到 `contentVersion: '342'`；现有入口/布局未动（入口由 A 侧统一决定）。
- 旧 27 份 legacy 路径保留、未删除；`contentVersion` 缺省仍走旧路径。
- 3.4.2 的 12 个字段只接本轮这些：未接 lawyerIds/律师名册（3.4.2 模板内为固定律师信息）、多当事人、案号、常年法律顾问等旧字段；这些需下一步内容/口径确认。
- 未跑律师实体审阅；未跑 WPS/Word 目视验收；未跑真实 37 页 PDF（模块 6）。
