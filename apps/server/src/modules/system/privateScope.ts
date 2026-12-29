import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { verifyWorkbenchSessionRequest } from '../../workbenchSession.js';

export function privateScopeForRequest(req: Pick<FastifyRequest, 'headers'>): { scopeId: string; sessionId: string } | null {
  const verified = verifyWorkbenchSessionRequest(req);
  if (!verified.ok) return null;
  const author = typeof req.headers['x-litigation-work-author'] === 'string' ? req.headers['x-litigation-work-author'].trim() : '';
  return { scopeId: `session-${crypto.createHash('sha256').update(`${verified.sessionId}|${author}`).digest('hex').slice(0, 24)}`, sessionId: verified.sessionId };
}
