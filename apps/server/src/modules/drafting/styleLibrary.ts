import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { fail, materialExcerpt, privateDir } from './index.js';
import { atomicPublishImmutableFile } from '../../nutstoreGuard.js';
import { runtimeConfig } from '../../config.js';
import { isSafePersonalStyleText } from '@litigation/shared';
const phrase = z.string().trim().min(1).max(120);
const profile = z
  .object({
    enabled: z.boolean(),
    phrases: z.array(phrase).max(50),
    samples: z
      .array(
        z
          .object({
            topic: z.string().max(40),
            phrases: z.array(phrase).max(25),
            fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .max(300),
  })
  .strict();
const key = z.object({
  owner: z.string().uuid(),
  kind: z.string().trim().min(1).max(220),
  version: z.number().int().min(0).max(9999999).optional(),
});
export function styleLibrary(root: string, owner: string, kind: string) {
  const hash = createHash('sha256')
    .update(JSON.stringify([owner, kind]))
    .digest('hex');
  const dir = privateDir(root, 'writing-styles', hash);
  const latest = () =>
    fs
      .readdirSync(dir)
      .reduce((m, n) => (/^\d+\.json$/.test(n) ? Math.max(m, Number(n.slice(0, -5))) : m), 0);
  const file = (v: number) => path.join(dir, v + '.json');
  return {
    latest,
    read(v: number) {
      if (!Number.isSafeInteger(v) || v < 1 || !fs.existsSync(file(v)) || !fs.lstatSync(file(v)).isFile())
        fail('版本不存在', 404);
      return profile.parse(JSON.parse(fs.readFileSync(file(v), 'utf8')));
    },
    save(expected: number, value: z.infer<typeof profile>) {
      if (expected !== latest()) fail('其他窗口已更新风格，请重新打开后核对', 409);
      const parsed = profile.parse(value);
      if (
        parsed.phrases.some((text) => !isSafePersonalStyleText(text)) ||
        parsed.samples.some(
          (sample) =>
            !isSafePersonalStyleText(sample.topic) || sample.phrases.some((text) => !isSafePersonalStyleText(text)),
        )
      )
        fail('个人风格仍含专名、数字、案件信息或遮盖符，请重新核对脱敏内容');
      atomicPublishImmutableFile(file(expected + 1), JSON.stringify(parsed));
      return expected + 1;
    },
  };
}
export function registerStyles(app: FastifyInstance) {
  const prefix = '/api/drafting/styles/';
  app.post(prefix + 'read', async (req) => {
    const input = key.strict().safeParse(req.body);
    if (!input.success) return fail('作者或文种无效');
    const { owner, kind, version } = input.data;
    const store = styleLibrary(runtimeConfig.caseStorageRoot, owner, kind),
      latest = store.latest();
    return {
      latest,
      profile: latest ? store.read(version || latest) : { enabled: true, phrases: [], samples: [] },
    };
  });
  app.post(prefix + 'save', async (req) => {
    const input = key
      .extend({ profile, confirmed: z.literal(true) })
      .strict()
      .safeParse(req.body);
    if (!input.success) return fail('请核对偏好、文种、样本数量及授权');
    const { owner, kind, version = 0, profile: value } = input.data;
    return { latest: styleLibrary(runtimeConfig.caseStorageRoot, owner, kind).save(version, value) };
  });
  app.post(prefix + 'legacy', async (req) => {
    if (process.platform !== 'darwin') return fail('旧版 DOC 请另存为 DOCX');
    const part = await req.file({ limits: { fileSize: 12 * 1024 * 1024 } });
    if (!part) return fail('请选择 DOC 文件');
    const buf = await part.toBuffer();
    if (buf.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1')
      return fail('无法识别旧版 Word，请另存为 DOCX');
    return await new Promise<{ text: string }>((resolve, reject) => {
      const child = execFile(
        '/usr/bin/textutil',
        ['-convert', 'txt', '-format', 'doc', '-noload', '-stdin', '-stdout'],
        { timeout: 15000, maxBuffer: 2000000 },
        (err, out) => {
          if (err || !out.trim())
            reject(Object.assign(new Error('旧版文书读取失败，请另存为 DOCX'), { statusCode: 422 }));
          else resolve({ text: materialExcerpt(out) });
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(buf);
    });
  });
}
