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
  return direct && (
    (method === 'DELETE' && /^\/api\/(?:deadlines|documents|standalone-todos)\/[^/]+$/.test(path))
    || (method === 'POST' && /^\/api\/cases\/[^/]+\/todos-logs\/delete$/.test(path))
  );
}
