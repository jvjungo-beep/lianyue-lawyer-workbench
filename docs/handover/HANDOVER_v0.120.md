# v0.120 当前 OCR、预览隔离与四处登记缺陷

日期为 2026-12-06。本轮只改代码和文档，没有重启 3090，也没有对 PRO 4000 发起真实识别任务。

## 改动

1. 右栏登记、刷新预览和 `POST /api/documents/:docId/reparse` 固定 `skipVision`，不再因刷新预览调用视觉模型或远程 OCR。全文 OCR 仍走左栏「PDF转MD」、收件里明确要求的识别，以及微信扫描件。
2. `parsePdfWithMineru()` 不再调用 MinerU MCP，也不再提交 `tier`、`ocr_mode`、`model` 或 `engine`。它按 `~/.config/lianyue-ocr/endpoints` 选择认证网关，没有该文件时先试局域网 `http://192.168.8.77:18021`，再试公网 `/ocr`。健康检查只判断服务是否可用，并记录当前返回的模型或引擎名称。密钥依次取 `LIANYUE_OCR_API_KEY`、`~/.config/lianyue-ocr/api-key`、旧 `mineru-key`，最后才用工作台里的个人 Key。串行队列、逐页分片和 19MiB 上限不变。
3. 法院文书目录打分不再把任意含「法院」的文件夹当成法院目录。「与法院沟通记录」和「非法院材料」会建议新建「法院文件」。真实存在的「法院文件」「法院程序文件」「court-docs」仍优先。
4. 新建案件时，类别为非诉且名称属于合同审查的，改为常年顾问。扫描登记遇到独立合同审查目录直接失败，并说明应归入常年顾问项目。名称里同时有诉讼、仲裁或纠纷的，仍按案件登记，非诉类别会改成常年顾问。已经明确选择民事的合同审核不会被改掉。
5. 业务总控导入未登记卷宗时，从案号判断民事/行政或刑事后再登记。案号看不出来就跳过，并要求先登记、选择业务类型。不再一律写成民事。
6. 原件下载和 Word 预览改为 `O_NOFOLLOW` 打开。旧版 Word 转换先读入已打开的文件描述符，再交给 LibreOffice，避免转换时重新跟着符号链接走。

微信自由对话的本机权限、发送人范围，以及金助理 `begin` / 执行提交流程，本轮没有改。

## 修改文件

- OCR：`apps/server/src/mineruClient.ts`、`caseOcrService.ts`、`docParser.ts`、`skills/wechat-court-document/SKILL.md`，以及设置、转换窗口和预览上的说明文字。
- 预览：`apps/server/src/index.ts`、`wordEditor.ts`、`apps/web/src/components/PreviewPane.tsx`。
- 归档：`packages/shared/src/archiveFolderSuggestion.ts`。
- 分类：`apps/server/src/businessCategoryRules.ts`、`localCaseScanner.ts`、`caseManager.ts`。
- 总控：`apps/server/src/businessControlImport.ts`。
- 读取：`apps/server/src/caseFiles.ts`。

## 已测与未测

- 服务端、Web、共享包和法律 MCP 的类型检查通过。
- 服务端测试 476 项、Web 测试 81 项通过。覆盖 OCR 请求体、健康检查、法院目录、合同审查登记、总控分类、事务回滚和符号链接打开。
- 没有调用真实 OCR 网关，没有重启 3090，没有操作真实案卷、真实微信或金助理。

## 使用时注意

全文 OCR 现在依赖认证网关和本机 OCR 密钥。设置里的「测试 OCR」会探测当前端点并显示网关返回的模型或引擎名，但不会上传文件。3090 仍在跑旧代码，合并并重启后这些修复才会在正式服务里生效。
