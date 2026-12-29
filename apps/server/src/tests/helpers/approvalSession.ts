import type { FastifyInstance } from 'fastify';
import { resetWorkbenchSessionForTest } from '../../workbenchSession.js';

export async function bootstrapTestWorkbenchSession(app: FastifyInstance): Promise<Record<string, string>> {
  const ticket = resetWorkbenchSessionForTest(`approval-test-ticket-${Math.random().toString(36).slice(2)}-123456`);
  const response = await app.inject({ method: 'POST', url: '/api/workbench/session/bootstrap', payload: { ticket } });
  if (response.statusCode !== 200) throw new Error('测试工作台会话创建失败');
  return {
    cookie: String(response.headers['set-cookie'] || '').split(';')[0],
    'x-litigation-csrf-token': response.json().csrfToken,
    'x-litigation-workbench': '1'
  };
}

export async function approveWithReview(app: FastifyInstance, approvalId: string, decidedBy = '测试律师') {
  const headers = await bootstrapTestWorkbenchSession(app);
  const review = await app.inject({ method: 'GET', url: `/api/agent-approvals/${approvalId}`, headers });
  if (review.statusCode !== 200) return review;
  const body = review.json();
  if (!body.canApprove) return app.inject({ method: 'POST', url: `/api/agent-approvals/${approvalId}/approve`, headers, payload: { decidedBy } });
  return app.inject({
    method: 'POST', url: `/api/agent-approvals/${approvalId}/approve`, headers,
    payload: { decidedBy, confirmed: true, targetDigest: body.targetDigest, confirmationToken: body.confirmationToken }
  });
}
