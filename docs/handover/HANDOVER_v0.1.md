# 项目交接文档 — HANDOVER v0.1（初版完整基线）

- **项目名称**：法枢 · 国内诉讼律师智能体工作台（自研 Harness）
- **版本**：`v0.1`
- **日期**：2026-11-27
- **代码仓库路径**：`/Volumes/external 4t/定制Harness项目`
- **默认案卷与运行态存储路径**：`/Volumes/external 4t/自研harness`
- **默认访问地址**：`http://127.0.0.1:3090`（单端口生产模式；开发模式前端 `5173` 代理至 `3090`）

---

## 一、产品背景与核心开发思路（为什么这样设计）

### 1.1 目标用户与产品形态
本项目面向**国内诉讼律师**的真实办案场景：管理多案件、整理混乱的异构案卷材料（扫描件 PDF、微信聊天长截图、拍照件、Word / 旧版 `.doc`/`.wps`、法院传票）、跨卷宗精准溯源问答、以及复用/扩展法律专业技能。

### 1.2 五大核心架构决策

1. **「全自研极简律师 UI + 复用开源 DeepSeek Harness (`dsh`) 微内核」**
   - **为什么不直接魔改开源 Coding Agent 的前端？** Coding Agent（如 ZCode / 通用 IDE）耦合了大量 Git Diff、Terminal、代码 LSP 逻辑，做减法成本远高于从零画一套干净的三栏法律工作台，且难以消除开源套壳痕迹。
   - **实际做法**：前端 100% 自研 React + Vite + Tailwind v4（零开源痕迹，易迭代、易做商业化包装）；底层通过 `@deepseek-ai/dsh-sdk-client` 驱动官方 `DeepSeek Harness (dsh)` 作为 Agent 执行内核，只替换人设并挂载独立法律 MCP 工具。

2. **「真实磁盘文件夹 + SQLite 影子索引」双轨制（绝不锁定律师数据）**
   - 国内律师非常重视案卷隐私和本地可控性。因此所有案卷文件**真实落盘**在 `/Volumes/external 4t/自研harness/<案件目录>/` 下的标准 6 大诉讼子目录中，并同步写入 `01_基础信息与代理手续/case_profile.json`。
   - 即使关掉软件，律师用 Finder 打开硬盘仍能看到整整齐齐的案卷文件；SQLite（`/Volumes/external 4t/自研harness/.litigation-harness.db`）仅充当元数据、逐页 OCR 文本索引、会话记录与归档撤回日志的影子库。

3. **「独立法律 MCP Server + 本地 HTTP 桥接」解耦设计**
   - `packages/legal-mcp` 是一个独立的 stdio MCP Server，由 `dsh` 通过 `@deepseek-ai/dsh-mcp-client` 拉起。
   - 它**不直接写 SQLite**，而是回调 `apps/server` 的本地 REST 接口（`http://127.0.0.1:3090/api/...`）。这样一举解决三个问题：
     1. 彻底避免多进程并发写 SQLite 的锁冲突；
     2. `dsh` 调用 MCP 移动文件或生成 Word 后，立即触发 `apps/server` 的 `caseEvents` SSE 推送，前端左栏目录树实时更新；
     3. 业务能力与底层 Harness 完全解耦——未来更换任意支持 MCP 的 Harness 都无需重写法律业务代码。

4. **「案件画像 (`case_profile.json`) + 分级置信度」防归档误判**
   - 诉讼归档最怕把“我方材料”与“对方材料”搞混。每个案件显式维护我方/对方当事人全称与别名、诉讼地位、法院、案号。
   - 拖入材料解析后，由 `deepseek-flash` 结合案件画像输出结构化 JSON（目标目录严格限定在标准枚举内）。高置信度（默认 `>= 0.85`）自动移动归位并记录可撤销历史；中低置信度自动留在 `06_待确认收件箱/待人工复核归档` 等待律师在确认卡上一键纠偏。
   - 跨案投递时，采用 **「确定性案号精确匹配（兼容中英文括号） → 当事人/别名组合匹配 → LLM 综合研判」** 的三级策略，未命中已有案件时支持提取传票要素**一键新建案件并归档**。

5. **异构材料分层解析 + Pro 4000 MinerU 工程兜底**
   - `.docx`：原生 `mammoth` 提取文本，前端 `docx-preview` 高保真渲染；
   - `.doc` / `.wps` / `.rtf`：调用本机 `/Applications/LibreOffice.app/Contents/MacOS/soffice --headless` 静默转换为 `.docx` 供提取与预览；
   - 电子版 PDF：`pdfjs-dist` 直接提页码文字层（速度极快，零 OCR 成本）；
   - 扫描版 PDF（每页平均有效字符 `< 45` 或用户勾选强制 OCR）：路由至律所部署在 **Pro 4000 上的 MinerU 4.2.3（阿里云 MCP 网关）**，内置 **FIFO 并发=1 串行队列** 和 **>20 页 / 19MiB 自动 `pdf-lib` 分片合并**；
   - 图片 / 微信长截图：优先走 `deepseek-flash` 原生多模态视觉识别（同时识别说话人、红章、手写签字与模糊度），亦可切换封装为 PDF 走 MinerU。

---

## 二、代码架构与功能模块全景

### 2.1 Monorepo 目录结构

```text
/Volumes/external 4t/定制Harness项目/
├── AGENTS.md                        # 新接手 Agent 入口规范
├── README.md                        # 项目启动说明
├── 启动工作台.command                 # macOS 双击启动脚本（自动打开浏览器）
├── package.json                     # pnpm workspace 根配置（dev / build / start）
├── pnpm-workspace.yaml              # workspaces + pnpm v12 allowBuilds 白名单
├── .env / .env.example              # 本地密钥与环境配置（.env 已 gitignore）
├── docs/handover/                   # 增量交接文档目录（每轮迭代新增一版）
├── skills/                          # V1 内置 4 个诉讼核心 SKILL.md
│   ├── case-archive/SKILL.md        # 材料智能归档
│   ├── doc-deep-read/SKILL.md       # 扫描件/截图精读
│   ├── evidence-list/SKILL.md       # 证据目录生成（调用 Word 导出）
│   └── case-qa/SKILL.md             # 全案卷溯源问答（强制输出证据角标）
├── packages/
│   ├── shared/                      # @litigation/shared：共享类型与诉讼目录模板
│   │   └── src/
│   │       ├── litigationSchema.ts  # 标准 6 大一级目录 / 16 个二级子目录模板
│   │       ├── types.ts             # CaseProfile / CaseDocument / IntakeStagedItem 等类型
│   │       └── index.ts
│   └── legal-mcp/                   # @litigation/legal-mcp：挂载到 dsh 的 stdio MCP 服务
│       └── src/index.ts             # 暴露 7 个法律工具（桥接本地 Fastify API）
└── apps/
    ├── server/                      # @litigation/server：本地 Fastify BFF + 引擎层
    │   └── src/
    │       ├── config.ts            # .env 加载 + 持久化设置读写 + 本机 LibreOffice/WPS 探测
    │       ├── db.ts                # Node 22 原生 node:sqlite 数据层与中文全文检索
    │       ├── caseManager.ts       # 本地目录创建、SHA-256 去重、移动/重命名、chokidar 监听、OS 打开、示例案卷生成
    │       ├── mineruClient.ts      # Pro 4000 MinerU 4.2.3 客户端（HTTP PUT + Streamable HTTP MCP + 串行队列 + 20页分片）
    │       ├── docParser.ts         # 多格式分层解析编排（Word/LibreOffice/PDF/MinerU/DeepSeek Vision）
    │       ├── archiveEngine.ts     # 单案智能归档引擎（支持律师拖入指定目录 forcedTargetFolderPath）
    │       ├── intakeEngine.ts      # 跨案智能投递引擎（暂存隔离、案号/当事人匹配、跨案分发与一键建案）
    │       ├── docxExporter.ts      # 按国内法院标准版式生成《证据清单》.docx
    │       ├── skillLoader.ts       # 扫描内置 skills/ + 本机 ~/.claude/skills & ~/.agents/skills
    │       ├── dshBridge.ts         # DeepSeek Harness SDK 桥接（含 Cordis Patch 生成与直连回退机制）
    │       └── index.ts             # Fastify 路由、Multipart 上传、SSE 推送、静态前端托管
    └── web/                         # @litigation/web：全自研 React 19 + Vite + Tailwind v4 前端
        └── src/
            ├── api.ts               # 强类型 REST + SSE 流式客户端
            ├── App.tsx              # 顶层状态与路由（overview 总览态 <-> case 单案三栏态）
            ├── styles.css           # 法律纸面感样式、docx-preview 适配、Markdown 与角标高亮动画
            └── components/
                ├── TopBar.tsx       # 返回总览、案件下拉、智能投递按钮、案件画像弹窗、设置与 MinerU 连通测试弹窗
                ├── CasesOverview.tsx# 全部案件总览页（搜索/筛选/卡片拖拽直投/建案/访达定位/移除）
                ├── FolderTree.tsx   # 左栏 6 大诉讼目录树（树内拖拽移动 + 支持桌面外部文件直接拖入指定子目录）
                ├── ChatWorkspace.tsx# 中栏（拖入归档条、归档确认卡与撤回、Markdown+可点击证据角标、Skill 栏与本机导入抽屉）
                ├── PreviewPane.tsx  # 右栏（docx-preview / PDF.js 分页缩放 / 图片旋转 / OCR 在线校对回写 / 本地 WPS 打开 / 外部修改热提醒）
                └── GlobalIntakeModal.tsx # 跨案智能投递弹窗（自动匹配案号/当事人、手动指定案件、未命中一键建案）
```

### 2.2 标准 6 大诉讼目录架构（`litigationSchema.ts`）
1. `01_基础信息与代理手续`（`01_委托合同与授权委托书`、`02_当事人主体资格`、`case_profile.json`）
2. `02_我方提交材料`（`01_诉状与核心文书`、`02_我方证据材料`、`03_代理词与质证意见`、`04_程序性申请`）
3. `03_对方提交材料`（`01_对方诉状与答辩意见`、`02_对方证据材料`、`03_对方代理词与质证意见`）
4. `04_法院程序文件`（`01_立案与传票通知`、`02_庭审笔录与谈话笔录`、`03_裁定书与判决书`、`04_送达回证与缴费凭证`）
5. `05_办案工作底稿`（`01_证据目录与清单`、`02_案情时间线与事实表`、`03_争议焦点与类案检索`）
6. `06_待确认收件箱`（`待人工复核归档`）

### 2.3 核心后端 API 一览（`apps/server/src/index.ts`）
- **系统与设置**：`GET /api/health`、`GET/PATCH /api/settings`、`POST /api/settings/test-mineru`
- **案件管理**：`GET/POST /api/cases`、`POST /api/cases/demo`、`GET/DELETE /api/cases/:caseId`、`PATCH /api/cases/:caseId/profile`、`POST /api/cases/:caseId/reveal`、`GET /api/cases/:caseId/events`（SSE）
- **单案材料与归档**：`GET /api/cases/:caseId/documents`、`GET /api/cases/:caseId/search`、`POST /api/cases/:caseId/upload`（支持可选 `targetFolderPath`）、`POST /api/cases/:caseId/archive/confirm`、`POST /api/cases/:caseId/archive/revert`、`POST /api/cases/:caseId/export/evidence-list`
- **单文档预览与操作**：`GET /api/documents/:docId/pages`、`PATCH /api/documents/:docId/pages/:pageNumber`（OCR 校对回写）、`POST /api/documents/:docId/move`、`POST /api/documents/:docId/reparse`、`DELETE /api/documents/:docId`、`POST /api/documents/:docId/open-local`、`GET /api/documents/:docId/raw`、`GET /api/documents/:docId/docx-preview`
- **全局跨案智能投递**：`POST /api/intake/analyze`、`POST /api/intake/commit`、`DELETE /api/intake/:intakeId`
- **Skill 与对话**：`GET /api/skills`、`PATCH /api/skills/:skillId`、`GET/DELETE /api/cases/:caseId/messages`、`POST /api/cases/:caseId/chat`（SSE）

### 2.4 法律 MCP 工具清单（`packages/legal-mcp/src/index.ts`）
暴露给 `dsh` 的工具命名空间为 `mcp__litigation_mcp__*`：
1. `get_case_profile`
2. `list_case_tree`
3. `search_case_evidence`
4. `read_document_pages`
5. `classify_and_move_file`
6. `update_case_profile`
7. `generate_evidence_list_docx`

### 2.5 证据溯源协议
- 所有模型提示词（含 `dsh` Patch 与内置 Skill）统一要求输出：`[[ref:<docId>#page=<页码>|<简短标签>]]`。
- 前端 [ChatWorkspace.tsx](../../apps/web/src/components/ChatWorkspace.tsx) 在 Markdown 渲染前将其转为带 `data-cite-doc` / `data-cite-page` 的交互胶囊按钮，点击后联动右侧 [PreviewPane.tsx](../../apps/web/src/components/PreviewPane.tsx) 切文件、跳页码并触发 `cite-highlight-flash` 高亮动画。

---

## 三、关键避坑记录与环境约束（后来 Agent 必看！）

1. **`DeepSeek Harness (dsh)` 集成的 4 个实测关键点**：
   - **Peer Dependency 必装**：`@deepseek-ai/dsh-sdk-client` 依赖 `@deepseek-ai/dsh-sdk-protocol`，在 pnpm 严格模式下必须显式声明在 `apps/server/package.json` 中（已添加 `^0.2.2-rc.5`）。
   - **Cordis Patch 语法**：使用 `dsh --profile sdk --patch <file>` 追加新插件（如 `@deepseek-ai/dsh-mcp-client`）时，**必须放在 `- insert:` 列表下**；直接写顶层 `- id: ...` 会被 Cordis 当作“修改已有条目”而静默跳过。
   - **严禁给 `dsh` 子进程传 `DEEPSEEK_BASE_URL`**：官方 `@deepseek-ai/dsh-llm-deepseek-api-key` 内部走原生 `deepseek-messages` 协议端点；若子进程环境变量里带了 OpenAI 风格的 `DEEPSEEK_BASE_URL=https://api.deepseek.com`，会导致 LLM 请求异常或返回空响应。`dshBridge.ts` 已显式 `delete childEnv.DEEPSEEK_BASE_URL`。
   - **隔离 `DSH_HOME` 且不要在仓库根 `.env` 目录下启动 `dsh`**：`dsh` 禁止仓库 `.env` 覆盖网络类变量，且应避免污染用户原有 `DeepSeek Harness.app`（`~/.dsh`）。目前 `DSH_HOME` 严格隔离在 `/Volumes/external 4t/自研harness/.dsh-runtime`，`dsh` 的 `cwd` 设为具体案件根目录。

2. **Pro 4000 MinerU 4.2.3 阿里云 MCP 网关约束**：
   - 接入地址：`https://47.107.140.75:9443/mineru/mcp`（Streamable HTTP MCP），上传接口：`PUT https://47.107.140.75:9443/mineru/api/uploads`（原始 PDF 二进制，非 multipart，必须带精确 `Content-Length`、`Content-Type: application/pdf`、百分号编码 `X-Filename` 和 `Authorization: Bearer <个人key>`，正常校验证书）。
   - **硬限制**：单文件 ≤20MiB、≤20 页、**同一把 Key 同时只能有 1 个进行中/排队任务**。`mineruClient.ts` 已用全局 `SerialQueue`（并发=1）与 `pdf-lib` 自动按 20 页分片串行解析拼接。
   - `upstream_contract_verified` 在当前网关版本恒为 `false`，切勿将其作为报错依据；以 `mineru_get_status` 终态与下载结果为准。
   - **待用户配置**：`.env` 中 `MINERU_API_KEY` 当前为空，用户需在网页右上角「设置」填入律所个人 Key 并点击「测试 Pro 4000 MinerU MCP 连通性」。

3. **运行环境与构建注意点**：
   - 本机环境：macOS arm64，Node `v22.22.2`（`dsh` 会有 `wanted node >= 24.9.0` 警告但实测运行正常），`pnpm 12.23.0`（`pnpm-workspace.yaml` 已配置 `allowBuilds` 白名单）。
   - 本机已安装 `WPS Office` 与 `LibreOffice`（`/Applications/LibreOffice.app/Contents/MacOS/soffice`），`config.ts` 自动探测。
   - 数据层使用 Node 22 内置 `node:sqlite`，无 C++ 原生编译负担。
   - 持久化设置优先级：`~/.litigation-harness-settings.json`（实际位于 `/Volumes/external 4t/自研harness/.litigation-harness-settings.json`）覆盖 `.env`。

4. **已知轻微瑕疵（留待 v0.2 顺手清理）**：
   - `archiveEngine.ts` 和 `intakeEngine.ts` 的系统提示词里命名示例写了 `[YYYYMMDD]_[文书类型]_[摘要]`，导致 `deepseek-flash` 有时会把中括号 `[` `]` 字面量放进建议文件名里；改为无括号示例 `20260501_开庭传票_徐汇法院` 即可彻底消除。

---

## 四、当前运行与验证状态

### 已端到端实测通过
- [x] 全量构建 `pnpm build`（`@litigation/shared` + `@litigation/legal-mcp` + `@litigation/server` + `@litigation/web` 均 0 错误）
- [x] `/api/health`、`/api/settings`、`/api/skills`（成功加载 4 个内置诉讼 Skill + 自动扫描本机 49 个 `~/.claude/skills` 与 `~/.agents/skills`，合计 53 个）
- [x] 单案自动归档（官方 `deepseek-flash` 实测：上传测试传票 → 识别为 `开庭传票` 置信度 `0.96` → 自动归入 `04_法院程序文件/01_立案与传票通知`）
- [x] `DeepSeek Harness (dsh)` 真机对话 + `litigation_mcp` 工具调用（实测 `engineUsed: "dsh"`，自动调用法律 MCP 检索卷宗并输出可点击 `[[ref:docId#page=1|...]]` 角标与庭前风险提示）
- [x] 左侧指定子目录直接拖入外部文件（实测 `targetFolderPath=02_我方提交材料/02_我方证据材料` 精准直存）
- [x] 全局跨案智能投递（实测传票含半角括号案号 `(2026)沪0104民初8888号` 精确命中全角括号已有案件 `（2026）沪0104民初8888号`，`matchMethod: "case_number"`、`matchConfidence: 0.99`，`commit` 后真实落盘）

### 尚未真机验证项
- [ ] **Pro 4000 MinerU 4.2.3 真实扫描 PDF 联调**：需待用户在设置页填入律所个人 `MINERU_API_KEY` 后，实测 1 份 ≤20 页和 1 份 >20 页（触发自动分片）的真实中文扫描件 PDF。
- [ ] **旧版 `.doc` / `.wps` 文件通过 LibreOffice 转换预览**：代码路径已打通且探测到本机 `soffice`，待用真实 `.doc` 案件材料实测排版还原效果。

---

## 五、下一阶段迭代路线（v0.2 建议优先级）

1. **P0 — Skill 栏产品化包装（用户已明确列入下一步）**
   - 隐藏底层赤裸的 `SKILL.md` 和英文 Skill 名到「高级设置 / 技能管理」；
   - 在对话框上方改造成律师秒懂的**诉讼业务功能入口**（如：`合同审查`、`起诉状/答辩状起草`、`质证意见`、`证据目录生成`、`案情时间线`、`争议焦点与发问`、`卷宗问答`），每个业务功能可绑定一个或多个底层 Skill、预设快捷表单/参数、并自动选择对应本地已有高质量法律 Skill（如 `contract-copilot`、`litigation-analysis`、`defense-brief-writer`）。
2. **P1 — 归档与预览体验精修**
   - 修复规范文件名 Prompt 去掉多余 `[` `]` 方括号；
   - 支持批量上传时在跨案投递弹窗里查看实时逐文件解析进度（目前单案上传有 SSE 进度，跨案弹窗可补同样进度流）；
   - 右侧 PDF 预览增加关键词文本层检索高亮（不仅闪动页面边框，还能精准标黄命中句）。
3. **P2 — 深度 Word 协同与桌面封装**
   - 评估接入 `SuperDoc` / `OnlyOffice` 实现右侧浏览器内直接修订留痕（Redline）；
   - 封装 Electron / Tauri 独立安装包供律所同事分发使用。

---

## 六、快速接手命令

```bash
cd "/Volumes/external 4t/定制Harness项目"

# 全量构建
pnpm build

# 生产单端口运行（http://127.0.0.1:3090）
pnpm start

# 开发热更新模式（前端 5173 + 后端 3090）
pnpm dev
```
