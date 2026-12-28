import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { checkRuleMark } from '@litigation/shared';
import { strFromU8, unzipSync } from 'fflate';
import { assertSafeLocalSqliteRoot, atomicPublishImmutableFile, normalizeSyncPathNFC } from '../../nutstoreGuard.js';
import { lendingTemplateFingerprint } from './lendingTrial.js';
import { lendingRuleSchema, previewLendingRules } from './lendingRulePlan.js';
import { generateLendingRuleWord } from './lendingRuleWord.js';

// 仅用于独立的离线版本验收。工作台的预览、下载均不启用本存储。
const idSchema = z.string().uuid();
const snapshot = z.object({
  id: idSchema, parent: idSchema.nullable(), created: z.string().datetime(),
  template: z.literal(lendingTemplateFingerprint), rules: z.literal('virtual-lending-5.1'),
  input: lendingRuleSchema, status: z.enum(['virtual', 'edited-unchecked']),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), content: z.string().min(1),
}).strict();
const hash = (payload: Buffer) => createHash('sha256').update(payload).digest('hex');

/** 由调用方显式提供已存在的私有目录，不建案、不创建目录树、不降级到其他位置。 */
export function openRuleVersionCheck(directory: string) {
  const root = normalizeSyncPathNFC(directory);
  const original = lstatSync(root);
  function filePath(id: string) {
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.ino !== original.ino || stat.dev !== original.dev ||
        (process.platform !== 'win32' && (stat.mode & 0o077))) {
      throw Error('版本检查目录已变动或非独立私有目录');
    }
    assertSafeLocalSqliteRoot(root);
    const dir = realpathSync(root);
    assertSafeLocalSqliteRoot(dir);
    return join(dir, idSchema.parse(id) + '.json');
  }
  function read(id: string) {
    const path = filePath(id);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error('版本文件不可用');
    const record = snapshot.parse(JSON.parse(readFileSync(path, 'utf8')));
    const bytes = Buffer.from(record.content, 'base64');
    if (id !== record.id || hash(bytes) !== record.sha256) throw Error('文件与记录不一致');
    return { ...record, bytes };
  }
  function save(input: z.infer<typeof lendingRuleSchema>, bytes: Buffer, parent: string | null, id: string) {
    const record = snapshot.parse({
      id, parent, created: new Date().toISOString(), input, template: lendingTemplateFingerprint,
      rules: 'virtual-lending-5.1', status: parent ? 'edited-unchecked' : 'virtual',
      sha256: hash(bytes), content: bytes.toString('base64'),
    });
    const payload = JSON.stringify(record);
    if (Buffer.byteLength(payload) > 4 * 1024 * 1024) throw Error('版本文件过大');
    atomicPublishImmutableFile(filePath(id), payload);
    return read(id);
  }
  return {
    read,
    generate(value: unknown, id: string = randomUUID()) {
      const input = lendingRuleSchema.parse(value);
      const preview = previewLendingRules(input);
      if (preview.issues.length) throw Error('校验未通过，不生成版本');
      return save(input, generateLendingRuleWord(input, preview), null, id);
    },
    copy(parent: string, edited: Buffer) {
      const source = read(parent);
      const xml = unzipSync(edited, { filter: f => f.name === 'word/document.xml' && f.originalSize < 2_000_000 })['word/document.xml'];
      if (!xml) throw Error('人工副本不含 Word 正文');
      checkRuleMark(strFromU8(xml));
      return save(source.input, edited, parent, randomUUID());
    },
  };
}
