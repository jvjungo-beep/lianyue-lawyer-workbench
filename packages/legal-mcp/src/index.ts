import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { RETAINER_AGENT_TOOL_DESCRIPTION, RETAINER_AGENT_TOOL_NAME, RETAINER_AGENT_TOOL_PARAMETERS } from '@litigation/shared';

const API_BASE = (process.env.LITIGATION_API_BASE || 'http://127.0.0.1:3090').replace(/\/+$/, '');
const DEFAULT_CASE_ID = process.env.LITIGATION_CASE_ID || '';

async function callLocalApi(path: string, init?: RequestInit): Promise<unknown> {
  const signal = init?.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(45_000)])
    : AbortSignal.timeout(45_000);
  const resp = await fetch(`${API_BASE}${path}`, {
    ...init,
    signal,
    headers: {
      'Content-Type': 'application/json',
      'X-Litigation-Workbench': '1',
      ...(init?.headers || {})
    }
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`API ${resp.status}: ${text.slice(0, 400)}`);
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`API 返回非 JSON 响应: ${text.slice(0, 200)}`);
  }
}

export const server = new McpServer({
  name: 'litigation-legal-mcp',
  version: '0.1.0'
});

export function resolveCaseId(caseId?: string): string {
  const fixed = DEFAULT_CASE_ID.trim();
  if (!fixed) throw new Error('缺少固定的 LITIGATION_CASE_ID，已拒绝访问案卷');
  if (caseId?.trim() && caseId.trim() !== fixed) {
    throw new Error('工具只能访问启动时绑定的 LITIGATION_CASE_ID，不能切换案件');
  }
  return fixed;
}

async function assertDocumentInFixedCase(docId: string): Promise<string> {
  const cid = resolveCaseId();
  const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/documents`) as {
    documents?: Array<{ id?: unknown; docId?: unknown }>;
  };
  const documents = Array.isArray(data.documents) ? data.documents : [];
  const bound = documents.some((doc) => doc.id === docId || doc.docId === docId);
  if (!bound) throw new Error('目标 docId 不属于固定的 LITIGATION_CASE_ID，已拒绝读取或修改');
  return cid;
}

server.tool(
  'get_case_profile',
  '获取当前诉讼案件的案件画像（案号、管辖法院、审级、我方与对方当事人名称及别名、自动归档阈值）',
  {
    caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
  },
  async ({ caseId }) => {
    const cid = resolveCaseId(caseId);
    const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}`);
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
    };
  }
);

server.tool(
  'list_case_tree',
  '列出当前案件的诉讼标准目录树以及所有材料（含 docId、目录、文件名、页数、解析状态、置信度、摘要）',
  {
    caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
  },
  async ({ caseId }) => {
    const cid = resolveCaseId(caseId);
    const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/documents`);
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
    };
  }
);

server.tool(
  'search_case_evidence',
  '按关键词全文检索本案全部已解析材料（含 OCR 识别结果），返回命中的 docId、文件名、页码与原文片段，用于精准引用溯源',
  {
    query: z.string().describe('检索关键词（多个词用空格分隔，例如：结算 1865万 违约金）'),
    limit: z.number().int().min(1).max(30).optional().describe('最多返回命中条数，默认 12'),
    caseId: z.string().optional()
  },
  async ({ query, limit, caseId }) => {
    const cid = resolveCaseId(caseId);
    const qs = new URLSearchParams({ q: query, limit: String(limit ?? 12) });
    const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/search?${qs.toString()}`);
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
    };
  }
);

server.tool(
  'read_document_pages',
  '按 docId 读取指定案卷材料的逐页正文（含 MinerU OCR 与视觉转写结果），支持按页码范围分段读取',
  {
    docId: z.string().describe('文档 ID（可从 list_case_tree 或 search_case_evidence 获取）'),
    startPage: z.number().int().min(1).optional().describe('起始页码（从 1 开始）'),
    endPage: z.number().int().min(1).optional().describe('结束页码（含）')
  },
  async ({ docId, startPage, endPage }) => {
    await assertDocumentInFixedCase(docId);
    const qs = new URLSearchParams();
    if (startPage) qs.set('startPage', String(startPage));
    if (endPage) qs.set('endPage', String(endPage));
    const data = await callLocalApi(`/api/documents/${encodeURIComponent(docId)}/pages?${qs.toString()}`);
    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
    };
  }
);

if (process.env.LITIGATION_MCP_READ_ONLY !== '1') {
  server.tool(
    'classify_and_move_file',
    '将指定案卷文件移动归档到合法的国内诉讼标准子目录，并可同时执行规范重命名与元数据更新',
    {
      docId: z.string().describe('目标文档 ID'),
      targetFolderPath: z.string().describe('合法目标子目录路径，例如 02_我方提交材料/02_我方证据材料'),
      newFileName: z.string().optional().describe('规范后的新文件名（可含或不含后缀）'),
      docType: z.string().optional().describe('文书/证据类型'),
      summary: z.string().optional().describe('内容摘要'),
      reason: z.string().optional().describe('归档理由')
    },
    async ({ docId, targetFolderPath, newFileName, docType, summary, reason }) => {
      await assertDocumentInFixedCase(docId);
      const data = await callLocalApi(`/api/documents/${encodeURIComponent(docId)}/move`, {
        method: 'POST',
        body: JSON.stringify({ targetFolderPath, newFileName, docType, summary, archiveReason: reason })
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'update_case_profile',
    '更新当前案件的案件画像（支持补全或更新案号、管辖法院、案由、审级与备注）',
    {
      caseId: z.string().optional(),
      caseNumber: z.string().optional(),
      court: z.string().optional(),
      causeOfAction: z.string().optional(),
      stage: z.string().optional(),
      notes: z.string().optional()
    },
    async ({ caseId, ...patch }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/profile`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'generate_evidence_list_docx',
    '按照国内法院诉讼规范生成正式排版的《证据清单》Word（.docx）文档，并自动保存至 05_办案工作底稿/01_证据目录与清单 目录',
    {
      caseId: z.string().optional(),
      title: z.string().optional().describe('标题，默认“证 据 清 单”'),
      entries: z
        .array(
          z.object({
            indexLabel: z.string().describe('证据序号，如 证据1'),
            name: z.string().describe('证据名称'),
            sourceForm: z.string().describe('来源及形式，如 复印件（核对原件）/电子数据打印件'),
            pageCount: z.number().int().min(1).describe('页数'),
            purpose: z.string().describe('证明目的')
          })
        )
        .describe('按举证逻辑排序后的证据条目列表')
    },
    async ({ caseId, title, entries }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/export/evidence-list`, {
        method: 'POST',
        body: JSON.stringify({ title, entries })
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'export_case_work_logs',
    '将当前案件已经保存的业务工作日志导出为客户版 Word 两列表格和带连越标识的 JPG 时间轴；不包含作者、OCR、AI 或文件操作记录',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
    },
    async ({ caseId }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/logs/export`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  function enumSchema(values: string[]) {
    return z.enum([values[0], ...values.slice(1)]);
  }

  const retainerFields = Object.fromEntries(Object.entries(RETAINER_AGENT_TOOL_PARAMETERS.properties).map(([key, field]) => {
    let schema: z.ZodTypeAny;
    if ('items' in field) {
      const itemSchema = 'enum' in field.items ? enumSchema(field.items.enum) : z.string();
      const list = z.array(itemSchema).min(field.minItems);
      schema = 'maxItems' in field ? list.max(field.maxItems) : list;
    } else {
      schema = 'enum' in field ? enumSchema(field.enum) : z.string();
    }
    schema = schema.describe(field.description);
    return [key, RETAINER_AGENT_TOOL_PARAMETERS.required.includes(key) ? schema : schema.optional()];
  }));

  server.registerTool(
    RETAINER_AGENT_TOOL_NAME,
    { description: RETAINER_AGENT_TOOL_DESCRIPTION, inputSchema: retainerFields },
    async (request) => {
      const cid = resolveCaseId();
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/retainer/generate-for-agent`, {
        method: 'POST', body: JSON.stringify(request)
      });
      return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
    }
  );
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isDirectExecution = Boolean(
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
);
if (isDirectExecution) {
  main().catch((err) => {
    console.error('[litigation-legal-mcp] fatal error:', err);
    process.exit(1);
  });
}
