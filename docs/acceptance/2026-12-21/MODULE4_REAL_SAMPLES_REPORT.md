# 模块 4 合同审查：公开合同样本实跑、入口补齐与验收（2026-12-21）

> 性质：**隔离库 + 公开合同范本转存样本 + headless Chrome 真浏览器实跑**，不是真实已签合同，不是 Word/WPS 目视与逐项接受/拒绝验收，不是发布验收。
> 入口提交 `7102f6c`（曾加入首页快捷入口 + 真实样本走查脚本）；**15:40 用户纠正后入口已隐藏，位置待定**（见 §3）。前序清洁版加固 `7330df5`。
> 分支：`integration/b-side-on-v0.147`（WIP；未合 `main`）。本轮没有拉取、合并或改动远端，没有推送，没有改 tag，没有重启 3090；只做模块 4。
> **2026-12-21 15:40 用户纠正：合同审查入口位置暂不显示（不是 B 侧定的，待用户决定）。** 入口已隐藏，首页仅留“入口位置待统一确认”提示；隐藏验收直链为 `http://127.0.0.1:3215/?view=contract`。详见 §3。
> 隔离环境：`PORT=3215`，`CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-real-accept-2026-12-21/storage`，独立台账 `/private/tmp/lianyue-m4-real-accept-2026-12-21/ledger`，`KINGLEX_DATA_ROOT=/private/tmp/lianyue-m4-real-accept-2026-12-21/private`；未触碰默认 3090、默认库、真实案卷、API Key、坚果云。隔离服务已停；15:40 后为方便用户验收，临时在 3215 重新拉起（只读查看，验收后停）。

> **2026-12-21 16:29 用户复核（阻断验收）**：用户指出「未审查权利、义务条款，违约责任条款的可操作性，而且填入内容的位置也有问题」；三项尚未返工（详见 docs/handover/HANDOVER_M4_2026-12-21.md §九、VERSION_NOTES_M4_2026-12-21.md）。本报告的 6/6、55/55 只是过程验证，不是法律质量验收。
>
> **2026-12-21 17:xx 后续（当前状态）**：三项已在同一 WIP 分支返工并隔离重跑同一 6 份；新的 72/72 走查、逐份独立审查发现、锚点位置与证据见 [MODULE4_THREE_GAPS_REPORT_2026-12-21.md](./MODULE4_THREE_GAPS_REPORT_2026-12-21.md)。本报告的 6/6、55/55 是修复前过程记录，且入口可见版检查已作废；修复后仍然只是文本/结构/浏览器过程验证，**Word/WPS 桌面与真实已签合同仍未验收，不能称完整验收/法律质量验收**。

## 1. 样本清单表

选取口径：公开可合法获取的中文合同范本，3 份买卖 + 3 份借款；都含「概不负责」「不承担任何责任」等**可审查、可落成真实整句替换**的免责条款（规则命中 `excessive_exemption`，且 `applied≥1`）；原页面只有空下划线/占位符，没有真实个人敏感信息。

**来源与转存（如实说明）**：
- 3 份买卖：法律快车公开合同范本页面。页面没有可直接下载的 `.docx` 链接，按页面可见正文用 lxml 提取、python-docx 转存为 `.docx`。
- 3 份借款：中国人民银行官网公开的金融科技创新应用材料所附 PDF，用 pypdf 提取借款合同对应页文本、python-docx 转存为 `.docx`（PDF 原版式未保留）。
- 因此 6 份都是「公开范本转存的 DOCX」，不是已签署的真实合同；不含真实签名、证件号、银行账户真值。
- 样本存放目录（待删）：`/private/tmp/lianyue-m4-real-samples-2026-12-21/final`；每份 SHA-256、来源页和理由见 [module4-real-samples-manifest.json](./module4-real-samples-manifest.json)。

| ID | 类型 | 来源 URL | 为何需要修改 | 审查结果摘要 |
| :--- | :--- | :--- | :--- | :--- |
| S1 | 买卖 | [fanben.lawtime.cn/contract/75513.html](https://fanben.lawtime.cn/contract/75513.html) | 「因甲方自身原因引起的一切纠纷等，乙方概不负责」绝对免责；另有违约金/付款节点空白、保密与期限缺失。 | 成功；applied 1 / appended 4 / skipped 6；风险 11（risk_score 100）；w:ins 5 / w:del 1 / 批注 5；转正成功。 |
| S2 | 买卖 | [fanben.lawtime.cn/contract/286052.html](https://fanben.lawtime.cn/contract/286052.html) | 「乙方对于文件的丢失概不负责」「在以下情况下…乙方不承担任何责任」；另有空白价款/期限、单方保修限定。 | 成功；applied 2 / appended 3 / skipped 5；风险 9（97）；w:ins 5 / w:del 2 / 批注 5；转正成功。 |
| S3 | 买卖 | [fanben.lawtime.cn/myqita/2010020243352.html](https://fanben.lawtime.cn/myqita/2010020243352.html) | 「买方对此概不负责」绝对免责；付款、保密、期限等约定缺失。 | 成功；applied 1 / appended 3 / skipped 3；风险 7（81）；w:ins 4 / w:del 1 / 批注 4；转正成功。 |
| L1 | 借款 | [人民银行重庆市分行公开 PDF·第33–64页](http://chongqing.pbc.gov.cn/chongqing/107662/5918831/2025120211415639818.pdf) | 5 处「贷款人不承担任何责任」等绝对免责/风险转移；另有借款用途、付款、个人信息等高风险提示。 | 成功；applied 5 / appended 0 / skipped 7；风险 8（100）；w:ins 5 / w:del 5 / 批注 5；转正成功。 |
| L2 | 借款 | [人民银行杭州辖区公开 PDF·第8–34页](http://hangzhou.pbc.gov.cn/hangzhou/125248/5877438/2025102316222258883.pdf) | 2 处「贷款人也不承担任何法律责任」；另有格式条款/单方调整/个人信息等提示。 | 成功；applied 2 / appended 1 / skipped 6；风险 8（100）；w:ins 3 / w:del 2 / 批注 3；转正成功。 |
| L3 | 借款 | [人民银行重庆市分行公开 PDF·第12–49页](https://chongqing.pbc.gov.cn/chongqing/107662/2025120916070636232/2025120915462448743.pdf) | 2 处「乙方不承担任何责任」；另有管辖、责任范围、单方权利等高风险提示。 | 成功；applied 2 / appended 1 / skipped 7；风险 9（100）；w:ins 3 / w:del 2 / 批注 3；转正成功（新建常法容器）。 |

说明：risk_score 是规则筛查指标，不是法律结论；6 份各仍有 3–7 项 skipped（未自动执行/转人工），必须在报告中如实标注，不代表所有风险已修订。

## 2. 流程实跑记录与问题清单

### 2.1 实跑方式与总览

- 独立隔离库从零启动（初始化台账 → 新建 1 个 `businessCategory=retainer` 的关联案件 `M4真实合同样本审查案-2026-12-21` = `case_5b7e2096`）。
- Playwright + 系统 Chrome（headless）加载 `http://127.0.0.1:3215/`；逐份通过界面「合同文件（.docx）」上传，审查立场保留默认「甲方」，写回模式 full-fix，合同类型留「自动判型」。第 1 份由首页快捷卡片**真实 DataTransfer 拖入**带入，其余 5 份用真实文件输入上传。
- 每份：点击「开始审查并生成真修订版」→ 等 `POST /api/contract-reviews` 响应并计时 → 通过浏览器真实下载链接下载修订版/清洁版/底稿 → 独立解包 OOXML 计数 → 在转正弹窗选择归属并二次确认 → 检查转正状态。前 5 份关联已有常法案件 `case_5b7e2096`；第 6 份 L3 走「新建 / 归入常年顾问容器」→ 新案件 `M4真实样本常年顾问-m4real1` = `case_04e976d0`（`businessCategory=retainer`）。
- 脚本：`scripts/acceptance/ui-contract-real-samples.mjs`；脱敏结果：[module4-real-samples-ui-report.json](./module4-real-samples-ui-report.json)。原始输出（下载件、15 张截图、逐份修订版/清洁版）在 `/private/tmp/lianyue-m4-real-accept-2026-12-21/out/`，待删。

| ID | HTTP / 耗时 | 自动判型 | applied / appended | skipped | 风险 | w:ins / w:del / 批注 | 修订版 / 清洁版 / 底稿（B） | 转正 |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- | :--- | :--- |
| S1 | 201 / 380 ms | 买卖与担保类 | 1 / 4 | 6 | 11 | 5 / 1 / 5 | 40,015 / 38,452 / 66,545 | link_case → case_5b7e2096 |
| S2 | 201 / 258 ms | 其他协议 | 2 / 3 | 5 | 9 | 5 / 2 / 5 | 40,786 / 39,215 / 55,941 | link_case → case_5b7e2096 |
| S3 | 201 / 261 ms | 其他协议 | 1 / 3 | 3 | 7 | 4 / 1 / 4 | 39,837 / 38,390 / 40,633 | link_case → case_5b7e2096 |
| L1 | 201 / 291 ms | 借贷与债权债务类 | 5 / 0 | 7 | 8 | 5 / 5 / 5 | 60,353 / 58,679 / 139,466 | link_case → case_5b7e2096 |
| L2 | 201 / 272 ms | 其他协议 | 2 / 1 | 6 | 8 | 3 / 2 / 3 | 54,886 / 53,294 / 96,743 | link_case → case_5b7e2096 |
| L3 | 201 / 276 ms | 其他协议 | 2 / 1 | 7 | 9 | 3 / 2 / 3 | 54,615 / 52,977 / 139,157 | new_retainer → case_04e976d0（retainer） |

- 耗时口径：从点击提交到收到 `POST /api/contract-reviews` 响应（含本机 Python 技能执行），6 份合计 1,738 ms，平均约 290 ms，区间 258–380 ms。全部 HTTP 201 / `status=succeeded`，**无失败、无报错信息**。
- 6/6 通过 D-D3 真修订硬门禁（`w:ins≥1`、`w:del≥1`、批注≥1）。6/6 下载三件成功，18 个下载件非空。
- 6/6 清洁版独立解包：无 `comments.xml`，`w:ins=0`、`w:del=0`、`w:delText=0`，全部 `word/*.xml` 的残余修订标记计数 0，`trackRevisions w:val="0"`；修订版最终视图与清洁版 `file_parser` 可见文本一致（S1 1277、S2 2156、S3 1359、L1 23802、L2 17122、L3 17182 字）。
- 6/6 原件 SHA-256 未变且与上传记录一致。每份转正复制 4 件（original / redline / clean / report），案卷目录 `05_办案工作底稿/04_合同审查/` 有底稿；服务端复核 6 条 succeeded、6 条 tempProjectStatus=converted、均 applied≥1；已有案收到前 5 条，新建常法容器收到第 6 条且 `businessCategory=retainer`。
- **结构保留边界**：这 6 份转存样本的原件 `tables=0, headers=0, footers=0`，修订版/清洁版也都是 0；本批无法验证表格/页眉/页脚保留（不是丢失）。上轮合成复杂合同 UI 走查（fixture 有表格1/页眉1/页脚1，见 `module4-contract-ui-report.json`）已覆盖结构保留，本轮未重跑该合成脚本。

### 2.2 逐份现象、影响、能否修、是否已修

| ID | 现象（实测证据） | 影响 | 能否修 | 是否已修及修复内容 |
| :--- | :--- | :--- | :--- | :--- |
| S1 | HTTP 201/380 ms；applied 1、appended 4、skipped 6、风险 11；ins/del/comments=5/1/5；三件大小 40015/38452/66545；可见文本 1277 一致；link_case 转正。判型=买卖与担保类 | 全部核心通过；6 项 skipped 需律师逐条人工复核，不能当全自动完成 | 无阻断故障；skipped 属规则有意转人工，不改代码 | 该份无缺陷，无需修；通用入口缺失见第 3 节 |
| S2 | HTTP 201/258 ms；applied 2、appended 3、skipped 5、风险 9；ins/del/comments=5/2/5；40015→40786/39215/55941；文本 2156 一致；link_case 成功。**判型=其他协议** | 成功可用；自动判型未命中「买卖与担保类」，专属条款库覆盖可能变弱（本轮仍成功） | 可修：界面「合同类型」手选「买卖与担保类」即可；或扩展判型词表 | 未修规则，未复跑指定类型——列为需确认项 |
| S3 | HTTP 201/261 ms；applied 1、appended 3、skipped 3、风险 7；ins/del/comments=4/1/4；39837/38390/40633；文本 1359 一致；link_case 成功。**判型=其他协议** | 同 S2，类型判型偏弱 | 同 S2：手选类型或改规则 | 未修，列待确认 |
| L1 | HTTP 201/291 ms；applied 5、appended 0、skipped 7、风险 8；ins/del/comments=5/5/5；60353/58679/139466；文本 23802 一致；link_case 成功；判型=借贷与债权债务类 | 5 处替换均成功；7 项 skipped 需人工 | 无阻断故障；skipped 属规则转人工 | 该份无缺陷，无需修 |
| L2 | HTTP 201/272 ms；applied 2、appended 1、skipped 6、风险 8；ins/del/comments=3/2/3；54886/53294/96743；文本 17122 一致；link_case 成功。**判型=其他协议** | 成功可用；判型偏弱 | 同 S2 | 未修，列待确认 |
| L3 | HTTP 201/276 ms；applied 2、appended 1、skipped 7、风险 9；ins/del/comments=3/2/3；54615/52977/139157；文本 17182 一致；判型=其他协议；new_retainer 成功建 `case_04e976d0` 且 retainer | 成功可用；判型偏弱；新建常法容器已核验 | 同 S2 | 未修，列待确认 |

### 2.3 本轮问题清单（含探索性发现，与 6 份主样本区分）

| # | 问题/现象 | 证据 | 影响 | 能否修 | 是否已修及修复内容 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | 基线要求「首页快捷拖入卡片」，但改动前 TodayDashboard 无合同审查入口（只有 TopBar 独立按钮） | `docs/architecture/modules.md:18`、`HANDOVER_v0.129.md:9,57`；改动前 grep TodayDashboard 无「合同审查」 | 首页看不到入口，无法满足基线方案 B 的第二个入口 | 可修，已修：新增可点可拖卡片 | **已修**：见第 3 节；浏览器 4/4 入口检查通过 |
| 2 | 6 份中 4 份自动判型=其他协议（S2/S3/L2/L3） | 上表 contractType；界面留空「自动判型」；S1/L1 正确 | 可能错过买卖/借贷专属标准条款覆盖；本轮仍能产生真修订 | 可修：UI 手选合同类型即可，或扩规则判型词 | **未修**（未改风险判型规则；本轮未用指定类型复跑）→ 列待确认 |
| 3 | 6 份各有 3–7 项 skipped，共 34 项 | UI 显示「未执行/转人工」不是 0；下载 JSON 的 skipped 字段；报告 6/6 通过但非全自动 | 律师必须逐条复核，不能宣称所有风险已处理 | 属于设计上的「待人工」不是故障；若要扩自动写回需规则与合同类型填实，属另一决策 | **未修，不视为本轮阻断**；已在结果/报告保留 skipped |
| 4 | 探索性：青岛仲裁委公开 `.docx` 模板（`sale_06_面料买卖合同.docx`）只有 `w:ins`、没有 `w:del`，被 D-D3 硬门禁 422 拒绝 | HTTP 422，code `CONTRACT_REDLINE_MISSING`，原话：`D-D3 要求真实 Word 修订痕迹（w:ins=2、w:del=0、批注=2）；当前结果不足，已明确失败`。另预检 40 份该站模板仅 1 份有可自动替换条目 | 真实常见范本多为空白 placeholder/表格 → 替换项 needs_review，只能 append → w:del=0 → 整条审查失败（不落盘 outputs） | 需你拍板：D-D3 是否允许「仅插入」的真实修订，或要求律师给有替换标的样本/手选适配；本轮未改门禁 | **未修**；这是探索性 1 例，未计入 6 份样本 |
| 5 | 探索性：规则把「一切责任由甲方承担」误判为「免责条款过宽」并生成替换，可能把卖方责任条款改成免责口径 | 青岛仲裁委 `sale_16_农村宅基地房屋买卖合同.docx`：`excessive_exemption` 命中该句，applied=1；替换文本为「本合同的免责或责任限制约定，不适用于…」；未纳入本批 6 份 | 若真用它，会把有利买方的责任承担条款改坏 | 可修：收窄 `excessive_exemption` 的「一切责任由…」pattern 并加反例回归；但需先确认规则口径 | **未修**，列为需确认 |
| 6 | 本轮 6 份转存样本无表格/页眉/页脚，结构保留维度不适用 | shape 原/修/洁均 `0/0/0`；完整 shape 见结果 JSON | 不能以本轮样本宣称已验证结构保留 | 可后续选带表格/页眉页脚的官方 .docx；上轮复杂合成 fixture 1/1/1 已走查（未重跑本轮） | 本轮未改；如实披露 |
| 7 | Word/WPS 桌面逐项接受/拒绝、版式/保存/打印未做（MAT-02/04 仍未提供） | 本轮仅 headless Chrome + OOXML/程序化校验 | 不能宣称「Word/WPS 验收通过」 | 需你/律师在桌面环境确认 | 未做，非本轮可替代 |

> 第 4/5 项是选取样本时对青岛仲裁委公开模板的**额外预检**，不计入 6 份主样本，也未改动规则/门禁。6 份主样本本身没出现失败或错误。

## 3. 工作台入口：按用户 15:40 指示暂不显示（位置待定）

### 3.1 更正：不能把 B 侧设计文档当作已确认的布局依据

用户 2026-12-21 15:40 明确：**「合同审查的位置暂时不显示出来，这个不是 b 侧定的，到时候决定放具体哪个位置，有提示就好了。我主要是看一下审查合同的情况。」**

因此本报告此前「基线已明确预留 → 按预留补齐首页快捷卡片」的结论**作废**。`docs/architecture/modules.md:18`、`HANDOVER_v0.129.md:9,57`、`HANDOVER_v0.140.md:101`、`HANDOVER_INTEGRATION_2026-12-21.md:37` 只是 B 侧设计/历史记录，**不能当作用户确认的布局依据**；具体位置由用户之后决定。

### 3.2 最终状态（15:40 更正后）

- `apps/web/src/App.tsx`：`contractReviewEntryVisible = false`，不再向 TopBar / TodayDashboard 传 contract 入口回调（原 `7102f6c` 的入口代码保留，待位置确定后可恢复）。
- `apps/web/src/components/TopBar.tsx`：原「合同审查」按钮改为仅在传入 `onOpenContractReview` 时渲染；当前不显示。
- `apps/web/src/components/TodayDashboard.tsx`：首页快捷卡片 `data-testid="contract-review-quick-entry"` 当前不渲染；原位置只显示一条不可点击提示：`合同审查功能已就绪；展示入口位置待统一确认，暂不显示。`（`data-testid="contract-review-entry-hint"`）。
- 保留**隐藏验收直链** `/?view=contract`：`App.tsx` 读取 URL query 初始化 `viewMode`；仅用于本轮查看 6 份审查记录，不是用户入口、不出现在页面上。
- 15:40 后的真实浏览器复核（3215）：提示可见；首页快捷卡片 count=0；TopBar exact「合同审查」button count=0；`/?view=contract` 可达合同审查标题并展示 6 条 `M4真实样本-…-m4real1` 记录；console/pageerror=0。截图：[05-entry-hidden-hint.png](./module4-real-samples-ui/05-entry-hidden-hint.png)、[06-contract-review-direct-url.png](./module4-real-samples-ui/06-contract-review-direct-url.png)。
- 此前 55/55 浏览器走查来自「入口仍显示」的版本：其中 4 项入口检查不再适用于当前显示状态（已作废，不计为当前通过）；6 份上传/下载/转正结果不受影响。隐藏入口后已重新 `pnpm build` + `pnpm test:all`（见 §4）。
- 待用户决定位置后再接回；本轮不再提「按基线预留位置」。

## 4. 验证结果

| 项目 | 结果 |
| :--- | :--- |
| `pnpm build` | **exit 0**（shared / legal-mcp / server / web；15:40 隐藏入口后重跑，Web built in 23.13 s） |
| `pnpm test:all` | **exit 0**（15:40 后重跑）：服务端 **635/635**、Web **124/124**（新增 contractReviewEntry 1 条）、Legal MCP **4/4**、Python 委托生成器 **141**、执行计算 Node **1/1**、module7 **PASS** |
| 技能定向 | `tests/test_wps.py` **12/12**、`tests/test_docx_redliner.py` **22/22**（保持上轮加固结果；本轮未改技能） |
| 隔离库真实浏览器走查 `ui-contract-real-samples.mjs` | **（15:40 前入口仍可见时）exit 0；55/55 检查通过；console/pageerror = 0 / 0**；6/6 HTTP 201 succeeded；6/6 下载三件、独立 OOXML 拆包通过；6/6 转正；15 张截图、18 个下载件（在临时 OUT_DIR）；另有 2 张 15:40 后截图 |
| 服务端复核 | 6 条 succeeded / 6 条 converted / 6 条 applied≥1；link case 收到 5 条，新建常法容器 `case_04e976d0`（`businessCategory=retainer`）收到 1 条；每份转正复制 4 件 |
| 探索性追加 | 1 条额外失败（http 422，`CONTRACT_REDLINE_MISSING`，w:ins=2/w:del=0/批注=2）不属于 6 份主样本；用于说明 D-D3 append-only 门禁问题（见 2.3 第 4 项） |
| 15:40 后入口隐藏复核 | 首页只显示“入口位置待统一确认”提示；快捷卡片 count=0；TopBar「合同审查」button count=0；`/?view=contract` 仍显示 6 条样本记录；console/pageerror=0。证据：module4-real-samples-entry-hidden-check.json、05/06 两张截图 |

浏览器报告完整 55 项见 [module4-real-samples-ui-report.json](./module4-real-samples-ui-report.json)（15:40 前入口可见版本）；其中 checks 全部 `ok:true`，`errors: []`（console 与 pageerror 合并计数 0）。15:40 隐藏入口后的复核见 [module4-real-samples-entry-hidden-check.json](./module4-real-samples-entry-hidden-check.json)。

## 5. 未完成或需你确认的事项

1. **Word/WPS 桌面验收仍未做**（MAT-02/04 由你或律师提供）：需在 Word/WPS 逐份打开修订版做接受/拒绝、确认批注可见，并打开清洁版确认终稿/保存/打印版式。本轮只有公开范本转存 + OOXML/程序化 + headless Chrome 验证，**不能表述成已在 Word/WPS 验收通过**。
2. **清理尚未执行（等二次确认）**（3215 为验收临时重启中，验收后停）：按 AGENTS.md，「所有删除动作必须用户二次确认」。待删对象和命令已写入 [MODULE4_REAL_SAMPLES_CLEANUP.md](./MODULE4_REAL_SAMPLES_CLEANUP.md)：`/private/tmp/lianyue-m4-real-samples-2026-12-21`（约 75M，181 文件）与 `/private/tmp/lianyue-m4-real-accept-2026-12-21`（约 11M，109 文件）。确认后执行 `rm -rf` 两项即可。仓库内已保留脱敏报告/证据，不依赖这两个目录；只保留的原始下载件/截图在临时目录中待你确认删除。
3. **请你拍板 D-D3 的 append-only 口径**：探索性提交青岛仲裁委 public `.docx` 模板 `面料买卖合同` http 422（`w:ins=2 / w:del=0 / 批注=2`）。常见真实模板因为 placeholder/表格只产生 append，没有 `w:del` 就被硬门禁拒绝。是继续坚持「同时 w:ins+w:del」并让律师提供有替换标的的样本，还是放宽到「真实 w:ins 或 w:del+批注 即可」？本轮未改门禁。
4. **请你确认规则误报处理**：探索性 `sale_16_农村宅基地房屋买卖合同.docx` 把「一切责任由甲方承担」命中「免责条款过宽」并拟替换，可能改坏责任条款；本轮未改 `excessive_exemption` rule。
5. **自动判型 4/6 为其他协议**（S2/S3/L2/L3）：当前用户可在界面手选正确合同类型规避；是否扩判型规则/词表，请确认。未改。
6. **结构保留未在本批样本验证**：6 份转存件 original/redline/clean 均 tables=0、headers=0、footers=0；上轮合成复杂 fixture（1/1/1）已走查，但本轮未重跑。若必须用本轮样本证明，需另换带表格/页眉页脚的公开 `.docx` 样本。
7. 未推送、未合并 `main`、未动 tag、未重启 3090；本轮没有拉取、改动或执行任何远端命令。


---

附：审查思路、16 类判断标准与逐份逐项披露见 [MODULE4_REAL_SAMPLES_REVIEW_BASIS.md](./MODULE4_REAL_SAMPLES_REVIEW_BASIS.md)（从 6 份实际底稿 JSON 生成）。
