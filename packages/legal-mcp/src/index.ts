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

  const previewClientWorkLogs = async (caseId?: string) => {
    const cid = resolveCaseId(caseId);
    // 与当前协作模式一致；状态查询失败必须中止，绝不静默降级为 private。
    const status = await callLocalApi('/api/team-collab/status') as { mode?: string } | null;
    if (!status || (status.mode !== 'remote' && status.mode !== 'local')) {
      throw new Error('无法确认当前协作模式（本机/团队），已停止客户版预览；请先在设置中检查协作状态');
    }
    const scope = status.mode === 'remote' ? 'team' : 'private';
    const data = await callLocalApi('/api/team-collab/log-export-preview', {
      method: 'POST',
      body: JSON.stringify({
        scope,
        purpose: 'client_report',
        caseIds: [cid],
        destinationId: `case-client-report:${cid}`
      })
    });
    const preview = data && typeof data === 'object' && !Array.isArray(data)
      ? data as Record<string, unknown>
      : { preview: data };
    return { ...preview, needsUserConfirmation: true, notice: '以上为实际对客清单预览，尚未生成文件；请律师在工作台日志页逐条核对并确认后生成，AI 不得代为确认。' };
  };

  server.tool(
    'export_case_work_logs',
    '预览当前案件客户版工作日志的实际对客清单（案名案号、日期范围、逐条文本、排除项与疑似重复项）。只做安全预览，不直接生成文件；需律师在工作台确认后生成',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
    },
    async ({ caseId }) => {
      const data = await previewClientWorkLogs(caseId);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'preview_case_work_logs',
    '预览客户版工作日志实际清单（案名案号、日期范围、逐条对客文本、排除项与疑似重复项），不生成文件',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
    },
    async ({ caseId }) => {
      const data = await previewClientWorkLogs(caseId);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'list_case_todos_and_logs',
    '获取当前案件全部待办事项与工作日志快照（严格锁定当前案件，先查后改，杜绝编造 ID）',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件')
    },
    async ({ caseId }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/todos-logs/snapshot`);
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  const todoBatchOpSchema = z.discriminatedUnion('op', [
    z.object({
      op: z.literal('create_deadline'),
      eventType: z.string().describe('类型：开庭/举证/上诉/缴费/保全到期/查封续期/其他'),
      title: z.string().describe('待办事项名称'),
      eventDate: z.string().describe('YYYY-MM-DD'),
      eventTime: z.string().optional().describe('HH:MM'),
      place: z.string().optional(),
      owner: z.string().optional(),
      notes: z.string().optional(),
      operationId: z.string().optional()
    }),
    z.object({
      op: z.literal('edit_deadline'),
      deadlineId: z.string(),
      expectedUpdatedAt: z.string().optional(),
      title: z.string().optional(),
      eventType: z.string().optional(),
      eventDate: z.string().optional(),
      eventTime: z.string().nullable().optional(),
      place: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      notes: z.string().nullable().optional()
    }),
    z.object({
      op: z.literal('reschedule_deadline'),
      deadlineId: z.string(),
      eventDate: z.string(),
      eventTime: z.string().optional(),
      expectedUpdatedAt: z.string().optional()
    }),
    z.object({
      op: z.literal('complete_deadline'),
      deadlineId: z.string(),
      result: z.string().optional(),
      expectedUpdatedAt: z.string().optional(),
      next: z
        .object({
          eventType: z.string(),
          title: z.string(),
          eventDate: z.string(),
          eventTime: z.string().optional(),
          place: z.string().optional(),
          owner: z.string().optional(),
          notes: z.string().optional()
        })
        .optional()
    }),
    z.object({
      op: z.literal('set_deadline_status'),
      deadlineId: z.string(),
      status: z.enum(['pending', 'done', 'cancelled']),
      result: z.string().optional(),
      expectedUpdatedAt: z.string().optional()
    }),
    z.object({
      op: z.literal('convert_deadline_to_log'),
      deadlineId: z.string(),
      date: z.string().optional().describe('日志日期 YYYY-MM-DD，默认当天'),
      content: z.string().optional().describe('日志正文，不传则由待办自动生成干净客户可读文本'),
      authorId: z.string().nullable().optional(),
      completeDeadline: z.boolean().optional().describe('是否同步办结原待办，默认 true'),
      expectedUpdatedAt: z.string().describe('必填：写入日志前所见待办的 updatedAt，用于条件写'),
      operationId: z.string().describe('必填：一次意图一个操作号，重试沿用同一号'),
      intent: z.enum(['default', 'new']).optional().describe('default=默认转换（同源只记一次）；new=明确另记一条')
    })
  ]);

  server.tool(
    'batch_manage_case_todos',
    '在当前案件内原子批量处理待办事项（新增、修改、改期、办结、变更状态、待办转日志）。绝不可用于其他案件。',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件'),
      operations: z.array(todoBatchOpSchema).min(1).max(100)
    },
    async ({ caseId, operations }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/todos-logs/batch`, {
        method: 'POST',
        body: JSON.stringify({ operations })
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  const logBatchOpSchema = z.discriminatedUnion('op', [
    z.object({
      op: z.literal('create_log'),
      date: z.string().describe('YYYY-MM-DD'),
      content: z.string().describe('日志正文'),
      authorId: z.string().nullable().optional(),
      operationId: z.string().optional()
    }),
    z.object({
      op: z.literal('update_log'),
      logId: z.string(),
      date: z.string().optional(),
      content: z.string().optional()
    }),
    z.object({
      op: z.literal('merge_logs'),
      targetLogId: z.string(),
      sourceLogIds: z.array(z.string()).min(1),
      date: z.string().optional(),
      content: z.string()
    })
  ]);

  server.tool(
    'batch_manage_case_logs',
    '在当前案件内原子批量处理工作日志（批量新增、修改、合并整理正文）。合并后的冗余旧日志不会直接删除，需另行发起删除确认。',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件'),
      operations: z.array(logBatchOpSchema).min(1).max(100)
    },
    async ({ caseId, operations }) => {
      const cid = resolveCaseId(caseId);
      const data = await callLocalApi(`/api/cases/${encodeURIComponent(cid)}/todos-logs/batch`, {
        method: 'POST',
        body: JSON.stringify({ operations })
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
      };
    }
  );

  server.tool(
    'request_delete_case_todos_or_logs',
    '发起当前案件待办或工作日志的删除二次确认单（批准前不会执行删除；返回确认单编号和待删清单，由律师在界面确认）。',
    {
      caseId: z.string().optional().describe('案件ID，默认使用当前打开的案件'),
      deadlineIds: z.array(z.string()).optional().describe('待删除的本案待办 ID 列表'),
      logIds: z.array(z.string()).optional().describe('待删除的本案日志 ID 列表'),
      deadlineTargets: z.array(z.object({ deadlineId: z.string().min(1), expectedUpdatedAt: z.string().min(1),
        targetDigest: z.string().optional() })).max(100).optional().describe('所见待办及版本，不接收人工确认凭证'),
      operationId: z.string().min(1).max(200).optional().describe('批次操作号；同一批次重试须复用，用于稳定去重审批单'),
      reason: z.string().optional().describe('删除原因说明')
    },
    async ({ caseId, deadlineIds, deadlineTargets, logIds, operationId, reason }) => {
      const cid = resolveCaseId(caseId);
      const resp = await fetch(`${API_BASE}/api/cases/${encodeURIComponent(cid)}/todos-logs/delete`, {
        method: 'POST',
        signal: AbortSignal.timeout(45_000),
        headers: {
          'Content-Type': 'application/json',
          'X-Litigation-Workbench': '1'
        },
        body: JSON.stringify({ deadlineIds, deadlineTargets, logIds, ...(operationId ? { operationId } : {}), reason })
      });
      const text = await resp.text();
      const parsed = text ? JSON.parse(text) : {};
      if (resp.status === 409 && parsed?.code === 'APPROVAL_REQUIRED') {
        return {
          content: [{ type: 'text', text: JSON.stringify(parsed, null, 2) }]
        };
      }
      if (!resp.ok) {
        throw new Error(`API ${resp.status}: ${text.slice(0, 400)}`);
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(parsed, null, 2) }]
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
