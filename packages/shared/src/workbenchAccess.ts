/** 浏览器与 Fastify 共用。代理可以提议混合端点的动作，但不能声明自己是桌面用户。 */
export function requiresWorkbenchSession(method: string, url: string, direct: boolean): boolean {
  const path = url.split('?')[0];
  if (path.startsWith('/api/team-collab/v2/') || /^\/api\/workbench\/drafts(?:\/|$)/.test(path)
    || /^\/api\/tasks\/(?:overview|[^/]+\/(?:seen|progress|cancel))$/.test(path)
    || /^\/api\/agent-approvals(?:\/|$)/.test(path)
    || /^\/api\/deadlines\/[^/]+\/(?:delete-preview|completions\/[^/]+)$/.test(path)
    || /^\/api\/cases\/[^/]+\/export\/evidence-list\/operations\/[^/]+$/.test(path)
    || /^\/api\/cases\/create-operations\/[^/]+$/.test(path)
    || /^\/api\/cases\/[^/]+\/logs\/export-v2(?:\/timeline)?$/.test(path)) return true;
  if (!direct) return false;
  // 与 withAgentApproval 的所有人工分支对应，包括旧版日志、移出和身份变更入口。
  if (method === 'DELETE') return /^\/api\/(?:deadlines|documents|standalone-todos|cases)\/[^/]+$/.test(path)
    || /^\/api\/cases\/[^/]+\/logs\/[^/]+$/.test(path)
    || /^\/api\/case-logs\/daily\/[^/]+\/items\/[^/]+$/.test(path);
  return method === 'POST' && (
    /^\/api\/cases\/[^/]+\/(?:todos-logs\/delete|dismiss|exclude|export\/evidence-list)$/.test(path)
    || /^\/api\/case-dismissals\/(?:restore|remove)$/.test(path)
    || ['/api/cases/contract-review/cleanup', '/api/case-audit/bulk-dismiss', '/api/cases/identity/resolve-duplicate'].includes(path)
  );
}
