# v0.31 完整 Word 实时编辑器与保存回写

2026-11-29，以 v0.30 为基线。本轮将 ONLYOFFICE 从实现分析推进到本机真实部署与端到端保存验收，解决“右侧只能预览或编辑纯文本，不能直接编辑 Word”的问题。

## 一、改动背景与思路

1. `docx-preview` 只负责版式预览，v0.29 的 textarea 只能编辑正文，不能保留 Word 的完整排版、表格、样式及工具栏，均不等于完整 Word 编辑器。
2. 本机部署 **ONLYOFFICE Document Server 8.0.1 稳定版容器**，右侧通过本地 iframe 加载真正的文档编辑器，不再跳转到 WPS 才能修改。
3. 编辑器必须形成完整闭环：读取真实 DOCX、签发编辑配置、保存回调、下载修改后的 DOCX、备份原件、原子回写、重新解析正文及页码并更新索引。
4. 保留「正文级编辑」作为快速改文字的后备方式；常用「编辑 Word」按钮现在直接进入完整编辑器。完整编辑区域铺满右侧，不显示无关的页码底栏；切回预览时自动重新解析并刷新。

## 二、修改文件清单

| 范围 | 文件 | 改动 |
| --- | --- | --- |
| 编辑器服务 | `apps/server/src/onlyofficeEditor.ts` | 新增编辑配置、JWT 签署、文件 URL、版本化 documentKey、保存回调、备份与索引回写 |
| 服务端路由 | `apps/server/src/index.ts` | 新增编辑器 HTML、配置、文件读取和保存回调四组接口 |
| 右侧工作区 | `apps/web/src/components/PreviewPane.tsx` | 接入完整 Word 编辑器、铺满编辑区、同步菜单状态、切回预览自动刷新 |
| 前端接口 | `apps/web/src/api.ts` | 新增编辑器 URL |
| 启动脚本 | `scripts/start_onlyoffice.sh` | 幂等启动本地稳定版容器、首次生成随机 JWT 密钥、等待健康检查，不打印密钥 |
| 启动入口 | `package.json` | 新增 `pnpm onlyoffice:start` |
| 配置示例 | `.env.example` | 增加本地编辑器 URL 与 JWT 占位说明 |
| 自动化测试 | `apps/server/src/tests/onlyofficeEditor.test.ts` | 验证 JWT、编辑配置、备份、DOCX 回写及索引刷新 |

## 三、接口与配置变更

### 新增接口

- `GET /onlyoffice/editor?docId=<文档ID>`：输出编辑器页面。
- `GET /api/documents/:docId/onlyoffice-config`：输出已签署的编辑配置。
- `GET /api/documents/:docId/onlyoffice-file`：供 Document Server 读取源 DOCX。
- `POST /api/documents/:docId/onlyoffice-callback`：处理 status 2／6 的保存通知，返回 `{ error: 0 }` 或 `{ error: 1, message }`。

### 关键实现

- `documentKey`：对“文件绝对路径＋文件大小＋修改时间”计算 SHA-256，避免不同文档或不同版本共用缓存。
- JWT：HMAC-SHA256，配置顶层携带 `token`；真实密钥只存本地 `.env` 的 `ONLYOFFICE_JWT_SECRET`，不入库、不打印。
- 容器内读取与回调：使用 `http://host.docker.internal:<工作台端口>`，已实测容器可以访问工作台健康接口。
- 保存：先复制到案件目录 `.litigation_index/onlyoffice-backups/`，再写临时文件并以 rename 替换 DOCX，随后更新文档 SHA-256、页数、解析状态与正文索引。
- 默认编辑器地址：`http://localhost:8080`，可用 `ONLYOFFICE_DOCUMENT_SERVER_URL` 覆盖。

### 启动方式

```bash
pnpm onlyoffice:start
pnpm build
pnpm start
```

首次启动脚本会检查 Docker、启动 `onlyoffice/documentserver:8.0.1`、生成本地随机 JWT 密钥并等待健康检查。容器配置为 `unless-stopped`，工作台服务本身仍需照常启动。

## 四、验证记录

### 自动化与脚本

```bash
pnpm build && pnpm test
pnpm onlyoffice:start
bash -n scripts/start_onlyoffice.sh
git diff --check
```

- 全仓构建通过；仅保留既有 Vite 包体积提示。
- **64 / 64 测试通过，0 失败**。
- 启动脚本语法通过，已运行容器健康检查成功。

### 合成 DOCX 真实编辑保存

隔离环境使用 `CASE_STORAGE_ROOT=.e2e-runtime/onlyoffice-ui`、端口 `3190`，不触碰真实案卷。

1. 打开 `实时编辑测试.docx`，完整工具栏与原文「初始条款：双方应当履约。」正常显示。
2. 在编辑器正文新增「第二条：新增验收条款。」，点击保存，底部显示「所有更改已保存」，无“连接失败”。
3. `GET /api/documents/doc_c8cd4904/pages` 返回的正文同时包含初始条款和新增条款，`parseStatus=ready`。
4. 实际生成 `.litigation_index/onlyoffice-backups/doc_c8cd4904-1795917794627.docx`，证明备份不是仅有代码而未经执行。
5. 从工作台左栏选择同一 DOCX，点击「编辑 Word」，右侧完整工具栏与已保存正文正常显示；再点「原件预览」，菜单同步回到预览，预览正文出现新增条款，编辑器 iframe 正常退出。

## 五、踩坑与约束

1. 最新 `10.0.0` 容器曾出现保存连接失败，稳定版 `8.0.1` 完成真实保存验收，因此启动脚本固定使用 8.0.1，不随 latest 自动升级。
2. 仅嵌入 iframe 不足以完成保存；必须具备版本化 documentKey、源文件 URL、JWT、保存回调及备份回写。
3. 自动化点击能看到光标不等于输入成功；本轮以页面真实新增文字、服务端保存回调、磁盘正文索引和备份四重证据验收。
4. 旧 `.doc`／`.wps`／`.rtf` 通过 LibreOffice 转换副本进入编辑器；保存回写的是转换后的 DOCX 副本，**不会自动覆盖旧格式原件**。本轮真实 UI 保存验收对象是 DOCX。
5. 本地 API 鉴权、CORS、保存回调鉴权与结果 URL 限制仍按业主要求留待安全专项；在专项完成前不要把当前服务直接暴露到公网。

## 六、遗留问题与下一步建议

1. 安全专项增加回调 JWT 校验、保存结果地址白名单、并发版本冲突保护及备份恢复入口。
2. 后续可在编辑器关闭时给出未保存提醒；目前切回预览会重新读取磁盘，不能替代编辑器内的保存操作。
3. 旧格式如需直接覆盖原件，应另做“DOCX 保存后转回原格式”的显式流程，避免静默替换。
4. 真实案卷未被本轮修改；下一步由律师自行选择一份非关键文书试用完整编辑、表格与格式保存。
