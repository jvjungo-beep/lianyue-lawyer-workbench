---
name: case-work-log-export
displayName: 客户工作日志导出
description: 将当前案件已经保存的工作日志导出为客户可直接阅读的 Word 两列表格和带连越标识的 JPG 工作时间轴。用户提到“导出工作日志”“给客户看工作记录”“生成工作时间轴”时使用；只处理业务日志，不收集 OCR、AI、上传等内部操作。
icon: 📤
placeholder: 导出本案工作日志，生成客户版 Word 和 JPG 时间轴...
---

# 客户工作日志导出

使用工作台内已经保存的案件工作日志，不补写工作事实，不调用模型改写，不读取 OCR、AI、上传或系统运行记录。

## 调用方式

在工作台 Agent 已挂载法律 MCP 时，调用 `export_case_work_logs` 或 `preview_case_work_logs` 只返回客户版实际清单预览（案名案号、日期范围、逐条对客文本、排除项、疑似重复项），不会直接生成文件；必须由律师在工作台日志页核对清单并确认后生成，AI 不得代为确认。`caseId` 缺省使用当前案件。不得让模型自行编写工作事实或另外生成一份不同版式的文档。

作为本机命令行备用方式，在当前案件 ID 已明确时运行：

```bash
node skills/case-work-log-export/scripts/export-work-logs.mjs <caseId>
```

本地服务不是 `http://127.0.0.1:3090` 时，通过 `LITIGATION_API_BASE` 指定地址。脚本只调用本机工作台预览接口，不直接生成、读取或修改数据库；生成仍需律师在工作台确认。

## 交付规则

- 返回同一次日志快照生成的 `.docx` 和 `.jpg`，保存到 `05_办案工作底稿/02_客户工作日志`。
- Word 保留全文，按工作日期正序，同日合并；表格只有“时间／工作内容”两列。
- JPG 是摘要时间轴，使用原文短摘要，不显示律师姓名；连越标识只出现在 JPG 顶部。
- 导出数据中不包含 `authorId`、`authorName`、内部时间戳或技术状态。
- 若 JPG 失败但 Word 已生成，明确报告部分成功及 `warning`，可单独补生成时间轴（复用同一快照与原 Word），不得声称两份都已生成。
- 空日志不导出。具体版式见 [references/TEMPLATE.md](references/TEMPLATE.md)。
