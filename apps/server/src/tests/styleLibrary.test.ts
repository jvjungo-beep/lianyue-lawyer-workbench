import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { styleLibrary } from '../modules/drafting/styleLibrary.js';

const fingerprint = 'a'.repeat(64);
const status400 = (error: unknown) => {
  assert.equal((error as { statusCode?: number })?.statusCode, 400);
  return true;
};
test('style snapshots isolate author and type, append and reject stale saves', () => {
  const root = mkdtempSync(join(tmpdir(), 'ly-style-')),
    author = randomUUID();
  const store = styleLibrary(root, author, '函件');
  store.save(0, { enabled: true, phrases: ['据此，特函告如下'], samples: [] });
  assert.throws(() => store.save(0, { enabled: false, phrases: [], samples: [] }));
  assert.equal(styleLibrary(root, randomUUID(), '函件').latest(), 0);
  assert.equal(styleLibrary(root, author, '申请书').latest(), 0);
  store.save(1, { enabled: false, phrases: [], samples: [] });
  assert.equal(store.read(1).enabled, true);
  assert.equal(store.latest(), 2);
});

test('个人风格服务端拒绝未脱敏的顶层措辞且不发布版本', () => {
  const store = styleLibrary(mkdtempSync(join(tmpdir(), 'ly-style-top-')), randomUUID(), '函件');
  assert.throws(
    () => store.save(0, { enabled: true, phrases: ['示例公司应支付123元'], samples: [] }),
    status400,
  );
  assert.equal(store.latest(), 0);
});

test('个人风格服务端拒绝未脱敏的样本主题且不发布版本', () => {
  const store = styleLibrary(mkdtempSync(join(tmpdir(), 'ly-style-topic-')), randomUUID(), '函件');
  assert.throws(
    () =>
      store.save(0, {
        enabled: true,
        phrases: ['恳请贵院依法审查'],
        samples: [{ topic: '示例公司123', phrases: ['恳请贵院依法审查'], fingerprint }],
      }),
    status400,
  );
  assert.equal(store.latest(), 0);
});

test('个人风格服务端拒绝未脱敏的嵌套措辞且不发布版本', () => {
  const store = styleLibrary(mkdtempSync(join(tmpdir(), 'ly-style-nested-')), randomUUID(), '函件');
  store.save(0, { enabled: true, phrases: ['恳请贵院依法审查'], samples: [] });
  assert.throws(
    () =>
      store.save(1, {
        enabled: true,
        phrases: ['恳请贵院依法审查'],
        samples: [{ topic: '合同、履行', phrases: ['联系人：张小明'], fingerprint }],
      }),
    status400,
  );
  assert.equal(store.latest(), 1);
  assert.deepEqual(store.read(1).samples, []);
});

test('人工确认的通用措辞和结构偏好仍可保存', () => {
  const store = styleLibrary(mkdtempSync(join(tmpdir(), 'ly-style-safe-')), randomUUID(), '函件');
  const version = store.save(0, {
    enabled: true,
    phrases: [
      '在语境合适时使用“根据现有材料”',
      '用“首先、其次”递进论证',
      '恳请人民法院依法审查',
      '根据公司章程约定',
    ],
    samples: [{ topic: '合同、履行', phrases: ['用“首先、其次”递进论证'], fingerprint }],
  });
  assert.equal(version, 1);
  assert.equal(store.read(1).samples[0].topic, '合同、履行');
});

test('当事人标签、具体检察院和明显事实动作均由服务端拒绝且不发布', () => {
  const store = styleLibrary(mkdtempSync(join(tmpdir(), 'ly-style-facts-')), randomUUID(), '申请书');
  for (const phrase of ['当事人：张小明', '北京市朝阳区人民检察院', '张小明应当偿还借款'])
    assert.throws(() => store.save(0, { enabled: true, phrases: [phrase], samples: [] }), status400, phrase);
  assert.equal(store.latest(), 0);
});
