---
name: retainer-documents
displayName: 委托手续 Word
description: 按本案已核实的委托事实调用法律 MCP，生成并交付用户指定的委托手续 Word。
---

# 委托手续 Word

- 只在律师明确要求生成 Word 时调用法律 MCP 的 `generate_retainer_docx`（在 dsh 中显示为 `mcp__litigation_mcp__generate_retainer_docx`）。需要资料时通过本案画像核对，缺少必填事实、律师或收费约定就先询问。律师姓名用名册或案件画像中的完整姓名，不自行简称。
- 用户指定单份或若干份时传 `documentKinds`，例如个人授权委托书 `civil_authorization`、组织授权委托书 `civil_authorization_org`、刑事会见信 `meeting_letter`、律师事务所函 `law_firm_letter`。只有要求整套时才省略。
- 依据工具返回的 `files` 和 `downloadUrl` 逐份交付 Markdown 下载链接，说明保存位置及 `pendingItems`。工具失败就说明实际原因，不另写脚本制造假文件，不声称已经生成或提交。
