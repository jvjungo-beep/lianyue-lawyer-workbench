import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const API_BASE = (process.env.LITIGATION_API_BASE || 'http://127.0.0.1:3090').replace(/\/+$/, '');
const AGENT_TOKEN = process.env.LITIGATION_WECHAT_AGENT_TOKEN || '';

async function callChannelTool(toolName: string, args: unknown): Promise<unknown> {
  if (!AGENT_TOKEN) throw new Error('缺少微信通道工具上下文，已拒绝执行');
  const resp = await fetch(`${API_BASE}/api/wechat/agent/tools/${encodeURIComponent(toolName)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Litigation-Workbench': '1'
    },
    body: JSON.stringify({ token: AGENT_TOKEN, args })
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`微信工具 ${toolName} 返回 ${resp.status}: ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

function content(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

export const channelServer = new McpServer({
  name: 'litigation-wechat-channel-mcp',
  version: '0.1.0'
});

channelServer.tool(
  'search_case_materials',
  '跨案件只读检索案卷磁盘材料，返回案件名、相对路径与正文片段',
  { terms: z.array(z.string().min(1).max(100)).min(1).max(10) },
  async ({ terms }) => content(await callChannelTool('search_case_materials', { terms }))
);

channelServer.tool(
  'get_today_overview',
  '读取今日待办、逾期节点、在办案件与近期节点概览',
  {},
  async () => content(await callChannelTool('get_today_overview', {}))
);

channelServer.tool(
  'search_cases',
  '按案件名、案号或 ID 搜索案件并返回后续工具可用的 caseId',
  { query: z.string().max(300).optional() },
  async ({ query }) => content(await callChannelTool('search_cases', query === undefined ? {} : { query }))
);

channelServer.tool(
  'list_case_deadlines',
  '读取指定 caseId 的未完成案件节点，caseId 必须来自 search_cases 的唯一匹配',
  { caseId: z.string().min(1).max(256) },
  async ({ caseId }) => content(await callChannelTool('list_case_deadlines', { caseId }))
);

channelServer.tool(
  'list_tasks',
  '读取最近后台任务状态',
  {},
  async () => content(await callChannelTool('list_tasks', {}))
);

channelServer.tool(
  'get_team_todo_overview',
  '读取真实团队待办成员、当前待办与历史',
  {},
  async () => content(await callChannelTool('get_team_todo_overview', {}))
);

channelServer.tool(
  'download_court_delivery',
  '用户明确要求下载法院送达文书时，通过全国法院专用 API 下载并暂存真实 PDF，返回 fileId',
  { url: z.string().url().max(4000) },
  async ({ url }) => content(await callChannelTool('download_court_delivery', { url }))
);

channelServer.tool(
  'download_file',
  '用户明确要求下载或归档普通文件链接时下载到微信私有暂存区；解释链接或不要下载时禁止调用',
  { url: z.string().url().max(4000) },
  async ({ url }) => content(await callChannelTool('download_file', { url }))
);

channelServer.tool(
  'create_team_todo',
  '用户明确要求新建团队待办或派活时创建并读回；查询待办使用 get_team_todo_overview',
  {
    content: z.string().min(1).max(4000),
    assigneeName: z.string().max(100).optional(),
    dueAt: z.string().max(64).optional(),
    caseName: z.string().max(300).optional()
  },
  async (args) => content(await callChannelTool('create_team_todo', args))
);

channelServer.tool(
  'create_case_task',
  '将用户明确要求的案件起草或分析受理为待工作台确认任务，不直接生成成果',
  {
    caseId: z.string().min(1).max(256),
    instruction: z.string().min(1).max(4000),
    title: z.string().max(200).optional(),
    skillId: z.string().max(200).optional()
  },
  async (args) => content(await callChannelTool('create_case_task', args))
);

async function main() {
  const transport = new StdioServerTransport();
  await channelServer.connect(transport);
}

const isDirectExecution = Boolean(
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
);
if (isDirectExecution) {
  main().catch((err) => {
    console.error('[litigation-wechat-channel-mcp] fatal error:', err);
    process.exit(1);
  });
}
