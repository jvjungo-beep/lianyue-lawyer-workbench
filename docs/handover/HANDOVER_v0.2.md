# 项目交接文档 — HANDOVER v0.2（工作台整改与品牌 UI 整合）

- **项目名称**：法枢 · 国内诉讼律师智能体工作台
- **版本**：`v0.2`
- **日期**：2026-11-27
- **基线**：`HANDOVER_v0.1.md`
- **代码仓库**：`/Volumes/external 4t/定制Harness项目`
- **默认案卷与运行态**：`/Volumes/external 4t/自研harness`

---

## 一、本轮整改目标与设计取舍

本轮把 v0.1 的“案卷管理＋归档＋溯源问答 MVP”向真正的律师工作台推进，重点不是增加 Skill 数量，而是建立业务正确性与状态闭环。

### 业主明确调整

1. 不增加“法律检索”一级入口。
2. “模型与隐私”放入设置页的二级菜单，不作为一级业务导航。
3. 本地接口鉴权、CORS 与相关安全专项暂缓，本轮没有宣称完成安全加固。
4. MinerU 是 Pro 4000 上的远程 OCR 通道，不是本地视觉模型；图片视觉识别使用配置的 DeepSeek 视觉通道，后续可接远程千问 3.8 Flash Next 的 OpenAI 兼容接口。
5. 本机试验只读执行，不把全盘正文上传云端，不修改原始文件。

### 核心设计决策

- **DSH 降为可选运行时**：DeepSeek 官方文本模型可以继续走 DSH；其他 OpenAI 兼容文本模型走通用工具循环，不再强行修改 DSH 环境。
- **证据定位分级**：真实物理页、文档结构位置、行号范围、图片原件分别标识，不能把估算页码伪装成纸张页码。
- **业务错误优先于自动化速度**：重复案号、同分当事人、未分配材料均失败关闭，不选择“最像”或第一条案件。
- **节点与任务进入统一 SQLite 影子库**：本地文件仍是案卷事实源；节点、任务和索引是工作台结构化状态。
- **本机盘点只读**：只读元数据；另以极少量 PDF 做离线解析探针，不保留正文。

### 同期品牌 UI 变更的合并说明

本轮开发期间，工作区同时并入了连越品牌 UI：正式 Logo、深海军蓝与连越红、暖白背景、品牌栏、案件总览和三栏办案界面的样式统一，以及桌面预览启动链路调整。交接索引曾出现两个 `v0.2` 条目，本版已合并为同一份文档，避免相互覆盖。

本轮端到端浏览器验证实际看到的是带连越品牌的工作台；全量构建也覆盖这些同期前端样式。本文不把品牌设计过程冒充为本轮功能整改的实现记录，后续若要拆分版本，应另补独立的视觉设计决策与验证记录。

---

## 二、已实现功能

### 2.1 模型适配与设置页

- 新增 `modelProvider.ts`，分别解析文本与视觉模型配置，识别本地／云端地址，创建统一 OpenAI 客户端。
- 新增隐私开关 `allowCloudModels`。关闭后，云端文本、视觉与远程 MinerU 均在服务端拒绝执行。
- `dshBridge.ts` 仅在文本提供商为 DeepSeek 且选择 DSH 时启动 DSH；其他提供商自动走通用工具运行时。
- 图片识别记录实际模型、接口归属与本地／云端通道。
- 新增 `SettingsModal.tsx`，二级菜单为：
  - 模型与隐私；
  - 扫描件 OCR；
  - 运行环境。
- 文本与视觉可分别设置提供商、接口地址、模型 ID 和 Key。千问不在代码里猜模型 ID，等待实际配置。
- 对话消息新增 `metadata.modelLabel`，避免通用运行时结果仍显示为 DeepSeek-Flash。

### 2.2 可信证据定位

`DocumentPage` 新增：

```ts
locatorType?: 'physical_page' | 'document_structure' | 'line_range' | 'image';
startLine?: number;
endLine?: number;
```

具体行为：

- 原生 PDF：逐页提取，`physical_page` 对应真实 PDF 页码。
- 扫描 PDF：MinerU 改为**真实物理页逐页处理**，不再把合并 Markdown 按字数平均拆成假页码。
- Word：优先用本机 LibreOffice 转固定版式 PDF，再读取真实物理页；失败时退回 `document_structure` 并明确提示“非纸张页码”。
- TXT／MD／CSV／JSON：按真实行号范围分块，`line_range`。
- 图片：`image`。
- 扫描件未配置 MinerU、未知格式未阅读时，`parseStatus=failed`，不能冒充已读，也不能被高置信自动归档。
- 右侧预览页脚与 OCR 区显示真实页码／行号／结构位置／图片原件。
- SQLite `document_pages` 通过可重复执行的增量列迁移保存定位信息，旧数据默认按历史物理页读取；若需严格可信引用，应对旧材料重新解析。

### 2.3 跨案投递与案卷防错

- 修复跨案弹窗未命中时默认选择 `cases[0]` 的问题；现在为空白未分配，未选择时禁止提交。
- 案号精确命中多个案件时返回歧义，不再采用遍历到的第一案。
- 多个当事人匹配候选置信度相同时返回歧义，不再采用第一案。
- 服务端 `assertValidTargetFolder` 按当前案件模板校验目标目录；单案移动、MCP 移动和跨案提交共用。
- 跨案提交重新读取暂存原件并核对 SHA-256，变化即中止。
- 跨案提交保留解析状态，不再把未读材料统一写成 `ready`。
- 删除文件从永久 `unlink` 改为案件 `.litigation_index/trash/` 回收站移动。
- 归档命名提示示例去除字面方括号。
- 指定目录拖入但解析不完整时，仍保留待复核，不再因人工指定目录绕过阅读状态。

### 2.4 节点台账与任务记录

新增 SQLite 表：

- `deadlines`：案件、节点类型、标题、日期、时间、地点、负责人、来源文件、状态、实际结果、幂等键、时间戳。
- `task_runs`：案件、任务标题、Skill、状态、输入摘要、输出摘要、错误、实际模型与时间戳。

节点支持：

- 新增与列表；
- 办结必须填写实际结果；
- 取消；
- `operation_id` 幂等；
- 办结原节点与派生下一节点在一个 SQLite 事务中完成；
- 派生节点使用固定幂等键，重复提交不重复生成。

任务支持：

- 每次 AI 对话创建运行记录；
- 成功保存输出摘要，失败保存错误；
- 保存本次实际模型；
- 全局与单案任务列表。

### 2.5 今日总控与单案工作区

新增全局导航：

- 今日总控；
- 案件与项目；
- 总收件箱；
- 任务中心。

没有新增法律检索入口。

今日总控显示：

- 在册案件；
- 待确认材料；
- 逾期／待回填；
- 同日开庭冲突；
- 近期节点与逾期节点；
- 最近任务及实际模型。

单案新增四个页签：

- 办案助手；
- 节点台账；
- 任务记录；
- 案件信息。

左侧案卷树、右侧原件预览和证据角标继续保留。

---

## 三、接口与配置变更

### 新增 API

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/dashboard` | 今日总控聚合 |
| GET | `/api/cases/:caseId/deadlines` | 单案节点列表 |
| POST | `/api/cases/:caseId/deadlines` | 新增节点，支持幂等键 |
| PATCH | `/api/deadlines/:deadlineId` | 节点状态／取消 |
| POST | `/api/deadlines/:deadlineId/complete` | 结果回填与可选下一节点派生 |
| GET | `/api/tasks?caseId=&limit=` | 全局或单案任务记录 |

### 新增公开设置字段

- `chatProvider / chatModel / chatBaseUrl / hasChatKey`
- `visionProvider / visionModel / visionBaseUrl / hasVisionKey`
- `allowCloudModels`

保留 `deepseekModel / deepseekBaseUrl / hasDeepseekKey` 兼容原界面和 DSH。

### `.env.example`

新增：

```dotenv
VISION_BASE_URL=https://api.deepseek.com
VISION_MODEL=deepseek-flash
```

实际本地或千问配置优先在设置页完成。不得把真实 Key 写入文档、代码或日志。

---

## 四、主要文件清单

### 后端

- `apps/server/src/modelProvider.ts`：新增，模型解析、客户端、隐私边界与 DSH 适用性。
- `apps/server/src/config.ts`：扩展文本／视觉配置与持久化。
- `apps/server/src/docParser.ts`：真实页码、行号、Word 固定版式、未读状态和实际视觉通道。
- `apps/server/src/mineruClient.ts`：真实物理页逐页 OCR、云端隐私阻断、真实页面结果数组。
- `apps/server/src/caseManager.ts`：目录白名单、回收站删除、测试 watcher 清理。
- `apps/server/src/intakeEngine.ts`：案号／当事人歧义、指纹复核、目标目录与解析状态。
- `apps/server/src/archiveEngine.ts`：模型适配、未读禁止自动归档、命名示例。
- `apps/server/src/dshBridge.ts`：可选 DSH、通用模型与实际模型标签。
- `apps/server/src/workflowService.ts`：新增，节点、任务、结果闭环与总控聚合。
- `apps/server/src/db.ts`：定位列迁移、`deadlines`、`task_runs`。
- `apps/server/src/index.ts`：新增 API 与 AI 任务落账。

### 前端

- `apps/web/src/components/SettingsModal.tsx`
- `apps/web/src/components/GlobalNav.tsx`
- `apps/web/src/components/TodayDashboard.tsx`
- `apps/web/src/components/TaskCenter.tsx`
- `apps/web/src/components/DeadlinesPanel.tsx`
- `apps/web/src/components/CaseInfoPanel.tsx`
- `apps/web/src/App.tsx`
- `apps/web/src/api.ts`
- `apps/web/src/components/TopBar.tsx`
- `apps/web/src/components/GlobalIntakeModal.tsx`
- `apps/web/src/components/PreviewPane.tsx`
- `apps/web/src/components/ChatWorkspace.tsx`

### 共享与测试

- `packages/shared/src/types.ts`
- `apps/server/src/tests/evidence.test.ts`
- `apps/server/src/tests/intake.test.ts`
- `apps/server/src/tests/workflow.test.ts`
- `apps/server/package.json`
- 根 `package.json`
- `.env.example`
- `.gitignore`
- 根 `README.md`

### 本机试验脚本

- `scripts/local_file_inventory.py`
- `scripts/probe_local_pdfs.ts`

---

## 五、实际验证记录

### 5.1 全量构建

执行：

```bash
pnpm build
```

结果：shared、legal-mcp、server、web 全部通过。Vite 仍有单包大于 500 kB 的非阻断警告，后续可做按页面拆包。

### 5.2 自动化测试

执行：

```bash
pnpm test
```

结果：**11 / 11 通过，0 失败**。

覆盖：

1. 文本行号范围；
2. Word 非固定版式时明确结构定位；
3. 两页真实 PDF 的物理页码与逐页文字；
4. 案号全半角括号归一；
5. 唯一案号命中；
6. 同案号双案失败关闭；
7. 同分当事人双案失败关闭；
8. 唯一双方匹配保留为候选；
9. 节点 `operation_id` 幂等；
10. 结果必填与下一节点派生；
11. 任务完成状态、实际模型与总控聚合。

PDF 测试显式清空 MinerU Key，保证测试离线，不会使用本机真实凭据。

### 5.3 隔离端到端验证

使用独立端口 `3190` 和独立存储根 `<项目>/.e2e-runtime`：

- 创建“端到端验证案件”；
- 创建开庭节点；
- 相同 `operation_id` 重复 POST 返回同一节点；
- `/api/dashboard` 正确聚合；
- 浏览器打开今日总控并显示案件和节点；
- 设置页三个二级菜单正常打开；
- 单案页签正常切换；
- 页面填写实际结果并办结节点，显示“已办结”和回填文本；
- 验证结束后关闭浏览器标签、停止临时服务并删除隔离案卷目录。

### 5.4 本机只读盘点

执行：

```bash
python scripts/local_file_inventory.py --out ".scan-output/2026-11-27"
```

范围：`/Users/jujun` 与 `/Volumes/external 4t` 的用户文件范围；排除系统目录、应用包、依赖缓存、隐藏配置、密钥和凭据，不跟随符号链接。

结果：

- 文件：**859,544 个**；
- 总大小：约 **3,629.63 GiB**；
- 路径关键词与格式规则得到的法律候选：**191,852 个**，这不是已确认案件数量；
- 跳过目录 1,150 个、敏感文件 76 个；
- 1 项 macOS 照片库权限错误；
- 用时 23.81 秒；
- 未读取正文、未上传、未移动或修改原文件。

聚合报告：`.scan-output/2026-11-27/report.md`。

另从候选中抽取 3 份 PDF 做离线解析：

- 3 / 3 成功；
- 页数分别为 1、1、4；
- 全部为 `native_pdf + physical_page`；
- 未上传、未保存正文到探针报告。

---

## 六、明确未实测或未交付项

1. **远程千问 3.8 Flash Next 未实际联调**：代码提供 OpenAI 兼容配置，不声称该远端已经可用。
2. **本地 DeepSeek 模型未实际联调**：适配层与隐私规则已实现，仍待真实端点验收工具调用、视觉、JSON 和长上下文能力。
3. **真实 MinerU 扫描件未在本轮联调**：逐页逻辑、串行队列和大小限制已改代码，但本轮未使用真实 Key 跑扫描件。
4. **安全专项暂缓**：本地 API 鉴权、CORS 收敛、Markdown HTML 清洗等没有宣称完成。
5. **旧 Word／旧扫描件引用**：旧数据需要重新解析才能取得新定位信息；历史默认定位不应直接视为已验证真实页码。
6. **通用直连历史上下文仍需专门复核**：当前消息持久化和 DSH 会话存在，但直连模式的长期对话压缩与历史一致性尚未做专项验收。
7. **DSH 失败回放的幂等治理仍需深化**：本轮有任务记录和归档幂等基础，但没有完整覆盖所有模型工具副作用的断点补偿。
8. **事实证据矩阵、争议焦点工作表、完整文书中心、受控多 Agent 编排未交付**。
9. **本机盘点没有自动批量建案**：路径候选不是案件事实，不得据此自动创建或合并案件。

---

## 七、下一轮建议顺序

1. 用真实本地模型完成文本工具调用、视觉图片和结构化 JSON 三项冒烟；记录实际模型。
2. 接入千问 3.8 Flash Next 后做同样测试，失败时明确标记能力缺失，不伪装支持。
3. 用一份真实扫描 PDF 验证 MinerU 逐页 OCR、队列与原件页码预览。
4. 完成事实证据矩阵与争议焦点工作表，并把证据引用升级为原文片段高亮。
5. 把 Skill 从提示词片段升级为带输入 Schema、工具权限、输出契约和验证器的业务能力包。
6. 最后单独实施本地服务与渲染安全专项。
