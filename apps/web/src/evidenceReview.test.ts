import test from 'node:test';
import assert from 'node:assert/strict';
import { category, review } from './evidenceReview';
import * as evidenceModel from './templateEvidence';
import type { EvidenceReviewState } from './templateEvidence';

test('按文件名分类，混合或未知类型留待确认', () => {
  assert.equal(category('合同/付款回单.pdf'), '付款凭证');
  assert.equal(category('合同及判决书.doc'), '待分类');
  assert.equal(category('附件.pdf'), '待分类');
  assert.equal(category('营业执照.png'), '身份证明');
});
const hit = (index: number, value: string, source = 0) => ({
  index,
  value,
  source,
  quote: value,
  location: '材料',
});
test('按位置分隔角色，同值保留来源和原始索引，差异优先', () => {
  const rows = review(
    ['', '9', '', ''],
    [hit(0, '甲'), hit(1, '8'), hit(0, '甲', 1), hit(2, '乙')],
    () => false,
  );
  assert.deepEqual(
    rows.map((r) => r.state),
    ['有差异', '待补充', '待核对', '待核对'],
  );
  assert.deepEqual(rows[2].options, [['甲', [0, 2]]]);
});
test('多人和摘录不误报，单值字段提示差异', () => {
  const hits = [0, 1, 2].flatMap((i) => [hit(i, '甲'), hit(i, '乙')]);
  assert.deepEqual(
    review(['', ''], hits, (i) => i === 0).map((r) => r.state),
    ['有差异', '待核对', '事实摘录'],
  );
});
test('空结果区分已有内容和缺项', () => {
  assert.deepEqual(
    review(['原值', ''], [], () => false).map((r) => r.state),
    ['待补充', '已有填写'],
  );
});
test('整段身份不逐字段误报差异', () => {
  assert.equal(review(['甲、乙'], [hit(0, '甲'), hit(0, '乙')], () => true, [true])[0].state, '整段核对');
});

test('迟到的理由不得写入新材料、新提取结果或新勾选，只有同一次请求可提交', () => {
  const base: EvidenceReviewState = {
    materialKey: '材料甲',
    sources: [{ name: '甲', text: '原文甲' }],
    hits: [hit(0, '甲')],
    picks: [0],
    reason: '旧理由',
    picksRevision: 2,
  };
  const changedPicks = evidenceModel.evidenceReviewReducer(base, { type: 'picks/changed', picks: [] });
  assert.equal(
    evidenceModel.evidenceReviewReducer(changedPicks, {
      type: 'reason/succeeded',
      materialKey: '材料甲',
      picksRevision: 2,
      reason: '迟到理由',
    }),
    changedPicks,
  );

  const changedMaterials = evidenceModel.evidenceReviewReducer(base, {
    type: 'materials/changed',
    materialKey: '材料乙',
    sources: [{ name: '乙', text: '原文乙' }],
  });
  assert.equal(
    evidenceModel.evidenceReviewReducer(changedMaterials, {
      type: 'reason/succeeded',
      materialKey: '材料甲',
      picksRevision: 2,
      reason: '跨材料理由',
    }),
    changedMaterials,
  );

  const current = evidenceModel.evidenceReviewReducer(base, {
    type: 'reason/succeeded',
    materialKey: '材料甲',
    picksRevision: 2,
    reason: '当前理由',
  });
  assert.equal(current.reason, '当前理由');
});

test('styles 变化清除理由并递增修订，迟到旧 styleKey 理由不得提交', () => {
  const base: EvidenceReviewState = {
    materialKey: '材料甲',
    sources: [{ name: '甲', text: '原文甲' }],
    hits: [hit(0, '甲')],
    picks: [0],
    reason: '旧风格理由',
    picksRevision: 2,
    styleKey: '["旧风格"]',
  };
  const changed = evidenceModel.evidenceReviewReducer(base, {
    type: 'styles/changed',
    styleKey: '["新风格"]',
  });
  assert.ok(changed);
  assert.equal(changed.reason, '');
  assert.equal(changed.picksRevision, 3);
  assert.deepEqual(changed.picks, [0]);
  assert.equal(
    evidenceModel.evidenceReviewReducer(changed, {
      type: 'reason/succeeded',
      materialKey: '材料甲',
      picksRevision: 2,
      styleKey: '["旧风格"]',
      reason: '迟到旧风格理由',
    }),
    changed,
  );
  const current = evidenceModel.evidenceReviewReducer(changed, {
    type: 'reason/succeeded',
    materialKey: '材料甲',
    picksRevision: 3,
    styleKey: '["新风格"]',
    reason: '当前风格理由',
  });
  assert.equal(current.reason, '当前风格理由');
});

test('提取失败保留命中、勾选和理由，成功才替换并递增请求修订', () => {
  const base: EvidenceReviewState = {
    materialKey: '材料甲',
    sources: [{ name: '甲', text: '原文甲' }],
    hits: [hit(0, '甲')],
    picks: [0],
    reason: '保留理由',
    picksRevision: 4,
  };
  assert.equal(evidenceModel.evidenceReviewReducer(base, { type: 'extract/failed' }), base);
  const next = evidenceModel.evidenceReviewReducer(base, {
    type: 'extract/succeeded',
    materialKey: '材料甲',
    hits: [],
  });
  assert.deepEqual(next, { ...base, hits: [], picks: [], reason: '', picksRevision: 5 });
});

test('materialKey 包含实际 sources 正文而不是数量，证据 dirty 排除仅自动列出的本案文件', () => {
  const keyOf = (evidenceModel as unknown as {
    evidenceMaterialKey?: (sources: { name: string; text: string; docId?: string }[]) => string;
  }).evidenceMaterialKey;
  assert.equal(typeof keyOf, 'function');
  assert.notEqual(keyOf!([{ name: '材料', text: '甲正文' }]), keyOf!([{ name: '材料', text: '乙正文' }]));
  assert.equal(keyOf!([{ name: '材料', text: '同正文' }]), keyOf!([{ name: '材料', text: '同正文' }]));

  const dirty = (evidenceModel as unknown as {
    isEvidencePanelDirty?: (input: {
      manual?: string;
      materials?: { autoListed?: boolean; selected?: boolean; classified?: boolean }[];
      sources?: unknown[];
      candidateCount?: number;
      reason?: string;
    }) => boolean;
  }).isEvidencePanelDirty;
  assert.equal(typeof dirty, 'function');
  assert.equal(dirty!({ materials: [{ autoListed: true, selected: false }] }), false);
  assert.equal(dirty!({ materials: [{ autoListed: true, selected: true }] }), true);
  assert.equal(dirty!({ materials: [{ autoListed: false, selected: false }] }), true);
  assert.equal(dirty!({ manual: '律师摘录' }), true);
  assert.equal(dirty!({ sources: [{ name: '材料', text: '正文' }] }), true);
  assert.equal(dirty!({ candidateCount: 1 }), true);
  assert.equal(dirty!({ reason: '待核理由' }), true);
});
