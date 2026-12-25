# P0-5 补制：《诉讼风险告知书》固定模板（2026-12-20，WIP）

> 性质：WIP 分支上的模块 5 模板补制；依据用户 2026-12-20 在会话中的明确确认。**不是正式发布，不合并 main、不推送、不打正式 tag。**
> 基线：`wip/b-side-v0.139-v0.147`（本批之前 HEAD `f776496`；本地 `main` = `origin/main` = `688e352`）。

## 1. 用户确认（2026-12-20）

- 用户在工作区粘贴提供了《诉讼风险告知书》全文，并确认：
  1. **是认可的最终条款**；
  2. **来源为律所的历史文件**；
  3. **委托人姓名、签署日期不需要自动填充**。
- 同日前一条口径：P0-5 其他缺口模板（电子送达地址确认书、常法配套材料等）先只留提示，不补制、不催材料、不用外部模板。本批只落地这一份已确认的《诉讼风险告知书》。

## 2. 落地内容

- 新增固定模板 `06诉讼风险告知书.docx`，原文逐字保留（标题、引言、7 项风险、`（以下无正文）`、`委托人确认（签章）：`、`签署时间：202   年      月      日`）；不做任何 `{{...}}` 占位符/自动填充，签署栏留给线下手签。
- 版式：A4；页边距上下 2.54cm、左右 3.18cm；标题居中加粗 22pt；正文仿宋 12pt、1.5 倍行距、首行缩进 2 字符；签章行与签署时间行独立成段。
- 放置分支：**四个民事分支** `个人-固定`、`个人-半风险`、`公司-固定`、`公司-半风险`（与现有民事整套生成一致，各一份、同一份字节）；不放入 `刑事`、`常年法律顾问`。
  - 如后续需要只保留部分分支或也用于其他分支，请再明确。
- 模板 sha256：`73bcd82fb1a49e1a77fb281b859c2288cf435b0717b8efc35877bb94e2c0508a`；byteSize：`38178`。
- 注册表：`apps/server/assets/templates/registry.json` 由 23 条增至 27 条；新条目 `kind: litigation_risk_notice`、`role: 诉讼风险告知书`、`requiredSlots: []`、`fieldSchema.required` 仅保留通用必填 `lawyerIds/caseType/plaintiff`；`registryVersion` 仍为 `retainer-templates-v1`。
- 代码/文档同步：
  - `packages/shared/src/types.ts`：`RETAINER_DOCUMENT_KINDS` 增加 `litigation_risk_notice`（Agent 工具/校验/UI 共用类型）。
  - `apps/server/vendor/litigation-retainer-generator/generate.py`：`FILE_KINDS`、`FILE_ROLES`、`TEMPLATE_MANIFEST`、`TEMPLATE_KIND_MANIFEST` 增加该模板；`REQUIRED_PLACEHOLDERS['litigation_risk_notice'] = ()`。
  - `apps/server/vendor/litigation-retainer-generator/SKILL.md`：交付清单/类型说明同步。

## 3. 验证（自动化，隔离临时库）

- `pnpm build`：exit 0。
- `pnpm test:all`：exit 0（见工作区 `后续需办事项_2026-12-19/阶段3_日志/p05-*.log`）：服务端 612/612、Web 117/117、MCP 4/4、Python 141 + Node 1/1、module7 PASS。
- 新增/更新断言：
  - 模板注册表 27 份、hash 一一对应、无未登记文件、必需槽位齐全；`litigation_risk_notice` 仅出现在四个民事分支且 sha256 相同。
  - 四类民事分支整套生成的文件数分别更新为 5/5/6/6，含 `06诉讼风险告知书.docx`；刑事与常法不含；生成后回读无 `{{...}}` 占位符，条款标题/末尾条款/签章行/签署时间行存在。
  - 单独指定 `documentKinds: ['litigation_risk_notice']` 可只生成 1 份并写入模板快照；留痕失败告警/旧 JSON 回填等既有测试继续通过（相关数量断言同步）。

## 4. 未做 / 限制

- **未在 WPS/Word 中打开目视核对版式**（需桌面/律师时间，属阶段 3 真实验收）；当前仅有 DOCX 结构/文本回读自动证据。
- 未用真实案卷生成、未触碰默认库/真实数据；测试均为隔离临时目录。
- 未合并 `main`、未推送、未重启 3090、未改任何迁移/依赖。
- 其他 P0-5 缺口模板（电子送达地址确认书、常法配套材料等）仍只保留提示，未补制。
