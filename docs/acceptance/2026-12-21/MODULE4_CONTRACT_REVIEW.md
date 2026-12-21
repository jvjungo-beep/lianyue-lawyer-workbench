# 模块 4 合同审查加固与验收记录（2026-12-21）

> 性质：**隔离合成材料 + 自动测试 + 真实浏览器下载/解包核验**；不是真实合同、不是 Word/WPS 目视验收，不构成发布验收。
> 基线：`integration/b-side-on-v0.147`（整合分支，远端 v0.147 `b566914` 已并入；本地 `main` 仍 `688e352`，未推送、未动 tag）。本轮只做模块 4，远端基线保持锁定，没有再拉取/修改远端或主线。

## 1. 本轮实现改动

- `apps/server/src/modules/contractReview/contractReviewService.ts`
  - 新增 `failInterruptedContractReviews()`：服务启动/路由注册时把上个进程遗留的 `running` 审查置为 `failed` 并写明中断原因，避免永久停在“审查中”。
  - `convertTempProject()`：拒绝对**没有任何成功审查成果**的临时项目转正（`409 TEMP_PROJECT_NO_SUCCESSFUL_REVIEW`）；拒绝把已按 `new_retainer` 转正的临时项目再按另一个常法容器名称转正（`409 TEMP_PROJECT_ALREADY_CONVERTED`）。
- `apps/server/src/routes/contractReview.ts`：路由注册时调用一次启动恢复。
- `apps/server/src/tests/contractReviewService.test.ts`：新增 2 个测试（启动恢复；失败审查不可转正且不提前复制/建案）并扩展现有 new_retainer 测试（同名幂等 + 异名拒绝），共 **11/11** 通过（原有 9 项 + 新增 2 项）。
- `apps/web/src/components/ContractReviewView.tsx`
  - 点历史记录直接使用列表记录，不再二次请求详情（避免多余往返和旧响应覆盖新选择）。
  - 上传成功后清空原生文件输入框（避免显示旧文件名/误重复提交）。
  - 上传失败且错误体没有审查记录时不再尝试塞入空对象；提示单个 `.docx ≤ 30 MiB`；“清洁版”加 `title` 说明它是**无批注版、仍保留修订痕迹**。
  - 转正成功后只刷新一次审查列表，并在刷新案件列表失败时不把已成功的转正显示为失败。
- `scripts/acceptance/ui-contract-flow.mjs`
  - 不再盲取表格第一行：选**“真修订版已生成 + 临时项目 · 未建案”**的记录做下载与转正；没有这样的记录时秒级给出“前置条件缺失”错误；刷新后按临时项目名回到同一行验证“已转正”。
  - 上传成功后校验文件输入已清空。
  - 下载后独立解包 OOXML：必须有真实 `w:ins`/`w:del` 与批注；清洁版不得带 `comments.xml` 且修订与修订版同源；原夹具若含表格/页眉/页脚，修订版不得丢失（本轮实测 `ins=5, del=1, comments=5, tables=1, headers=1, footers=1`）。
- `scripts/acceptance/README.md`：写明前置条件、复用旧隔离库的播种方式、清洁版=无批注版语义。

未新增依赖、未新增/修改迁移（0004 未改）、未触碰默认库/真实案卷/API Key/坚果云/3090。

## 2. 自动测试（官方 Node 24.22.3 + pnpm 11.28.5 + DSH Python 3.12.14）

| 项目 | 结果 |
| :--- | :--- |
| `pnpm build` | **exit 0**（shared / legal-mcp / server / web） |
| `pnpm test:all` | **exit 0**：服务端 **635/635**、Web **123/123**、Legal MCP **4/4**、Python 委托生成器 **141** + 执行计算 Node **1/1**、module7 **PASS** |
| 定向 `contractReviewService.test.ts` | **11/11** 通过（约 2.5 秒） |

## 3. 隔离 UI 走查（本轮全新隔离库）

- 隔离服务：`PORT=3210`，全新 `CASE_STORAGE_ROOT=/private/tmp/lianyue-m4-accept-2026-12-21/storage`（不是默认库/真实案卷）；已停止。
- 合成夹具：用 `scripts/acceptance/fixtures/make_complex_contract.py` 新生成 `复杂格式合成合同.docx`（39,333 B，SHA-256 `06ae46fe193226de985739e8bbf3ddcd06615573afda94b3ed0c34e009331ad0`；合成、含表格/页眉/页脚、粗体行等）。另生成 `not-fixable.docx` 用于失败记录。
- 初始数据：预置两条成功且未转正的合同审查、一条只有人工待核项的失败审查；把其中较新的一条成功记录先转正到目标案件，**让表格首条成功记录是“已转正”**，验证脚本不会误点已转正行。
- 执行：`node scripts/acceptance/ui-contract-flow.mjs`（`RUN_ID=m4check4`）。结果：**exit 0，11/11 项通过，console/pageerror = 0**；脱敏报告见 [module4-contract-ui-report.json](module4-contract-ui-report.json)。
  1. 顶栏进入合同审查并加载历史；
  2. 失败记录明确显示失败原因、不伪报可交付（本轮有真实失败种子，不再跳过）；
  3. 浏览器真实下载修订版 41,413 B、清洁版 40,040 B、审查底稿 JSON 54,036 B；
  4. 下载 DOCX 独立解包核验通过（见上）；
  5. 转正弹窗可打开且默认提供关联已有案件；
  6. 关联已有案件二次确认后成功、显示已转正；
  7. 刷新后转正状态保持（按临时项目名定位同一行）；
  8. 浏览器重新上传复杂合同并调用真实本地技能成功（服务端 `applied=1, appended=4, skipped=3, risks=8`）；
  9. 上传成功后文件输入已清空；
  10. 新建/归入常年顾问容器成功并在 UI 打开新案件；
  11. 服务端复核新容器 `businessCategory=retainer`，关联案件与新建容器均能查到审查记录。
- 脚本前置条件负例也实测：把隔离库所有成功记录都转正后再跑，脚本在进入列表后**秒级失败**并明确提示“前置条件缺失…请先播种一条成功且未转正的记录”（exit 1，不再等 30 秒转正按钮超时）。
- 原始截图/下载文件仅在 `/private/tmp/lianyue-m4-accept-2026-12-21/`（不入库）；报告已移除 `outDir` 本机绝对路径。

## 4. 未完成 / 仍需人工

- **真实 Word/WPS 目视与接受/拒绝验收未做**（MAT-02 真实/脱敏复杂合同 + MAT-04 律师时间/桌面）。本轮只做了 OOXML 结构/文本回读和浏览器下载核验；**不能表述为已在 Word/WPS 验收通过**。WPS 应用当时正在运行，未去占用用户窗口。
- 没有用真实案卷/真实合同；没有重启 3090；没有合并 `main` 或推送。
- 合并前旧交接里的真实合同验收要求（Word/WPS 中逐项接受/拒绝、保存、打印版式）保持不变，见工作区《16_B侧整合后待改清单》M4-T01。
