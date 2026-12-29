import { getDb, withDocumentTransaction } from '../../db.js';

/** 只处理本次工具回调携带的 JSON 回执。MCP 的 text 块必须整体是 JSON，不扫描答复或参数。 */
export function bindTaskReceipt(taskId: string, caseId: string, receipt: unknown): void {
  const db = getDb();
  const artifacts = new Set<string>();
  const approvals = new Set<string>();
  let budget = 200;
  function visit(value: unknown, depth = 0): void {
    if (!value || depth > 7 || --budget < 0) return;
    if (typeof value === 'string') {
      if (value.length > 256_000) return;
      try { visit(JSON.parse(value), depth + 1); } catch { /* 普通工具摘要 */ }
      return;
    }
    if (Array.isArray(value)) {
      for (const child of value.slice(0, 100)) visit(child, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    const row = value as Record<string, unknown>;
    if (row.caseId !== undefined && row.caseId !== caseId) return;
    if (row.type === 'text') { visit(row.text, depth + 1); return; }
    if (typeof row.approvalId === 'string') approvals.add(row.approvalId);
    for (const key of ['documentId', 'artifactId', 'docId', 'evidenceDocId', 'timelineDocumentId']) {
      if (typeof row[key] === 'string') artifacts.add(row[key]);
    }
    const document = row.document as { id?: unknown; caseId?: unknown } | undefined;
    if (typeof document?.id === 'string' && (!document.caseId || document.caseId === caseId)) artifacts.add(document.id);
    for (const key of ['result', 'results', 'receipt', 'error', 'structuredContent', 'content', 'details', 'output']) {
      visit(row[key], depth + 1);
    }
  }
  visit(receipt);
  if (!artifacts.size && !approvals.size) return;
  withDocumentTransaction(() => {
    const context = db.prepare('SELECT scope_id,artifact_ids_json FROM ux_task_context WHERE task_id=? AND case_id=?')
      .get(taskId, caseId);
    if (!context) return;
    const link = db.prepare(`INSERT OR IGNORE INTO ux_task_approvals(task_id,approval_id)
      SELECT ?,a.id FROM agent_approvals a LEFT JOIN ux_approval_targets t ON t.approval_id=a.id
      WHERE a.id=? AND a.session_key=? AND (t.scope_id IS NULL OR t.scope_id=?)`);
    for (const id of approvals) link.run(taskId, id, caseId, context.scope_id);
    if (!artifacts.size) return;
    const ids = new Set<string>(JSON.parse(String(context.artifact_ids_json || '[]')));
    const doc = db.prepare('SELECT 1 FROM documents WHERE id=? AND case_id=?');
    for (const id of artifacts) if (ids.size < 50 && doc.get(id, caseId)) ids.add(id);
    if (ids.size) db.prepare('UPDATE ux_task_context SET artifact_ids_json=? WHERE task_id=?').run(JSON.stringify([...ids]), taskId);
  });
}
