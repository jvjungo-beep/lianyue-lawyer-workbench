import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  rehearsalScenarios,
  type RehearsalInput, type RehearsalRecord,
} from '@litigation/shared';
import { fail } from './index.js';
import { lendingTemplateFingerprint } from './lendingTrial.js';
import { lendingRuleSchema } from './lendingRulePlan.js';
import { generateLendingRuleWord } from './lendingRuleWord.js';
import { reviewRehearsal } from './lendingRehearsalReview.js';
import { documentHashes, type rehearsalStore } from './lendingRehearsalStore.js';

export const rehearsalInputSchema = z.object({
  // JSON 落盘把 -0 写作 0，校验后统一两项可为零的金额/利率，以免原样重试误报冲突。
  rules: lendingRuleSchema.transform(rules => ({
    ...rules, rate: Math.abs(rules.rate),
    ...(rules.claimedFen === undefined ? {} : { claimedFen: Math.abs(rules.claimedFen) }),
  })),
  scenario: z.enum(rehearsalScenarios),
  decision: z.object({
    candidateId: z.enum(['receipt', 'manual']), revision: z.enum(['r1', 'r2']),
  }).strict().optional(),
}).strict() satisfies z.ZodType<RehearsalInput>;

// 虚拟样例只有一套可用版本。升级任一部分须更改相应版本号，不用新版本替换旧记录。
const versions: RehearsalRecord['versions'] = Object.freeze({
  template: lendingTemplateFingerprint, schema: 'virtual-input-1', mapping: 'virtual-sources-1',
  rules: 'virtual-lending-5.1', renderer: 'virtual-word-5.1', dependencies: 'fflate-0.8.3',
});
type Store = ReturnType<typeof rehearsalStore>;
type Action = { operationId: string } & ({ input: RehearsalInput } | { id: string });

function existing(store: Store, action: Action) {
  let record: RehearsalRecord;
  try {
    record = store.read(action.operationId).record;
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 404) return;
    throw error;
  }
  const same = 'id' in action ? record.parent === action.id :
    record.parent === null && isDeepStrictEqual(record.input, action.input);
  if (!same) fail('操作编号已用于其他输入或来源版本，请刷新本机版本。', 409);
  return record;
}

export function runRehearsal(store: Store, action: Action): RehearsalRecord {
  const prior = existing(store, action);
  if (prior) return prior;
  const source = 'id' in action ? store.read(action.id).record : null;
  if (source && (source.status !== 'generated' || !source.result)) {
    fail('该版本没有已生成的原稿，不能重放。', 422);
  }
  const input = 'input' in action ? action.input : source!.input;
  // 服务端从固定虚拟数据重建来源和规则核对。客户端没有传入预览或替换旧快照的入口。
  const review = reviewRehearsal(input);
  const record: RehearsalRecord = {
    id: action.operationId, parent: source?.id ?? null, created: new Date().toISOString(),
    input, review, versions, status: 'blocked', result: null,
  };
  let bytes: Buffer | null = null;
  function reject(code: string, message: string) {
    record.status = 'failed';
    review.issues.push({ code, message, rowId: 'document', slots: ['CLM-00', 'FCT-00'] });
  }
  if (source && (!isDeepStrictEqual(source.versions, versions) || !isDeepStrictEqual(source.review, review))) {
    reject('SNAPSHOT_CHANGED', '原模板、规则版本或来源核对结果已变化，无法按原版重放。');
  } else if (!review.issues.length && !review.preview.issues.length) {
    try {
      const word = generateLendingRuleWord(input.rules, review.preview);
      const result = documentHashes(word);
      if (source && result.visibleSha256 !== source.result!.visibleSha256) {
        reject('OUTPUT_CHANGED', '重放结果与原稿的正文、样式或附属部件不一致，已停止提供新稿。');
      } else {
        record.result = result;
        record.status = 'generated';
        bytes = word;
      }
    } catch {
      reject('WORD_FAILED', '原模板不可用或 Word 生成、复查失败，未提供附件。');
    }
  }
  if (!bytes) {
    review.preview.claims = [];
    review.preview.summary = '';
  }
  try {
    return store.save(record, bytes).record;
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) {
      const winner = existing(store, action);
      if (winner) return winner;
    }
    throw error;
  }
}

export function readRehearsalWord(store: Store, id: string) {
  const { record, bytes } = store.read(id);
  if (record.status !== 'generated' || !record.result || !bytes) fail('该记录没有可用的 Word 原稿。', 422);
  return bytes;
}
