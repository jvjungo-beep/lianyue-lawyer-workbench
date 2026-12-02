# v0.107 个人委托材料清单与办案机关所函

2026-12-03，以 v0.106 为基线。用户从新生成的民间借贷案件材料发现身份证复印件遗漏、所函抬头下划线叠加，并要求案件详情录入办案机关后可以直接出函。

## 改动

- 民事个人固定和半风险两套清单及刑事个人委托清单加入「委托人身份证正反面复印件」独立行。
- 四个民事所函模板的收件机关字段只保留一层字符下划线；缺机关的整套草稿用单层空线并提示补填。正文按法院、仲裁委员会或其他办案机关调整称谓。调整原模板的行距与空段，仿真双律师所函的抬头、正文、落款及经办信息在同一页。
- 案件工作区「案件资料 → 办案机关」继续使用案件画像的 `court`，增加「生成律师事务所函」入口。复用委托手续向导的单份模式，带入当前输入，确认主体及承办律师后写回案件资料并生成案内 Word，可以直接下载或预览。建案向导的常规委托手续步骤也能补录办案机关。
- 通过现有 `POST /api/cases/:id/retainer/generate` 或 Agent 定向生成 `documentKinds: ["law_firm_letter"]` 时，允许省略与所函无关的收费信息，但此时必须填写办案机关。未显式传机关时复用已保存的 `court`。CLI 对应单份所函分支支持空收费描述；整套文书仍校验收费。

## 文件

- Web：`apps/web/src/App.tsx`、`components/CaseInfoPanel.tsx`、`components/CaseIntakeWizard.tsx`。
- 服务与 Agent 参数：`apps/server/src/retainerService.ts`、`packages/shared/src/retainerAgentTool.ts`。
- 生成器：`apps/server/vendor/litigation-retainer-generator/generate.py`、三份材料清单模板、四份所函模板。
- 回归：`apps/server/src/tests/retainerGeneration.test.ts`、生成器 `tests/test_generate.py`。

## 验收

- 四包构建通过，自动化 632 项通过（服务端 430、Web 78、MCP 3、Python 120、执行计算 1）。本机 3090 已重启，核对健康接口、首页资源与案件列表。

- 隔离 Chrome 实测从案件资料输入机关、打开出函入口、免填律师费生成单份、下载回读，并验证案件画像写回及金助理请求数为零。
- 隔离接口覆盖个人/组织四套、刑事、常法及定向生成等 31 份文件；另验证工具调用和浏览器下载。
- 使用中文字体回退的 LibreOffice 逐页核对三份材料清单和四份双律师所函，所函覆盖法院、仲裁、其他办案机关及空抬头草稿，均是一页。
- 本轮使用虚构案件验收；真实案件旧文书由用户按需重新生成。未验收 Microsoft Word/WPS 的分页。
