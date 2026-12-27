import type { FastifyInstance } from 'fastify';
import { AppError } from './errors.js';
import type { CollabConfig } from './config.js';

interface Bucket { startedAt: number; count: number }

export function registerRateLimit(app: FastifyInstance, config: CollabConfig): void {
  const buckets = new Map<string, Bucket>();
  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/v1/') && !request.url.startsWith('/v2/')) return;
    const key = request.collabAuth
      ? `${request.collabAuth.workspaceId}:${request.collabAuth.memberUuid}`
      : request.ip;
    const now = Date.now();
    const current = buckets.get(key);
    if (!current || now - current.startedAt >= config.rateLimitWindowMs) {
      buckets.set(key, { startedAt: now, count: 1 });
    } else {
      current.count += 1;
      if (current.count > config.rateLimitMax) {
        throw new AppError(429, 'RATE_LIMITED', 'Too many requests; retry with exponential backoff and jitter.', {
          retryAfterMs: Math.max(1, config.rateLimitWindowMs - (now - current.startedAt))
        });
      }
    }
    if (buckets.size > 10_000) {
      for (const [bucketKey, bucket] of buckets) {
        if (now - bucket.startedAt >= config.rateLimitWindowMs) buckets.delete(bucketKey);
      }
    }
  });
}
