import test from 'node:test';
import assert from 'node:assert/strict';
import type { CaseProfile } from '@litigation/shared';
import {
  AutoSaveRequestGuard,
  buildProfilePatch,
  isProfileFieldDirty,
  makeCaseProfileDraft,
  mergeProfileIntoDraft
} from './caseProfileAutoSave';

function profileFixture(): CaseProfile {
  return {
    caseId: 'case_a', caseName: '甲诉乙合同纠纷', caseNumber: '（2026）粤01民初1号',
    court: '测试法院', causeOfAction: '合同纠纷', stage: '一审', ourPosition: 'plaintiff',
    attorney: '张律师', ourParties: [{ name: '甲公司', aliases: ['甲方'] }],
    opponentParties: [{ name: '乙公司', aliases: [] }], thirdParties: [],
    templateKey: 'civil_first', autoArchiveThreshold: 0.85, notes: '原备注', updatedAt: '2026-12-01T00:00:00.000Z'
  };
}

test('自动保存只提交显式请求且真正变化的 dirty fields，并保留当事人别名', () => {
  const profile = profileFixture();
  const draft = makeCaseProfileDraft(profile);
  draft.caseNumber = '  （2026）粤01民初2号  ';
  draft.court = '测试法院';
  draft.notes = '新备注';
  draft.ourParties = '甲公司、丙公司';
  const patch = buildProfilePatch(['caseNumber', 'court', 'notes', 'ourParties'], draft, profile);
  assert.deepEqual(Object.keys(patch).sort(), ['caseNumber', 'notes', 'ourParties']);
  assert.equal(patch.caseNumber, '（2026）粤01民初2号');
  assert.equal(patch.notes, '新备注');
  assert.equal('court' in patch, false);
  assert.deepEqual(patch.ourParties, [{ name: '甲公司', aliases: ['甲方'] }, { name: '丙公司', aliases: [] }]);
  assert.equal('caseName' in patch, false, '不得整表回传未修改字段');
});

test('空白可选字段与未填写基线等价，不产生伪 dirty', () => {
  const profile = { ...profileFixture(), attorney: undefined, notes: undefined, closedDate: undefined };
  const draft = makeCaseProfileDraft(profile);
  assert.equal(isProfileFieldDirty('attorney', draft, profile), false);
  assert.equal(isProfileFieldDirty('notes', draft, profile), false);
  assert.equal(isProfileFieldDirty('closedDate', draft, profile), false);
  assert.deepEqual(buildProfilePatch(['attorney', 'notes', 'closedDate'], draft, profile), {});
});

test('profile.updatedAt 外部刷新只合并非脏字段，连续输入和失败保留内容不被重置', () => {
  const original = profileFixture();
  const current = makeCaseProfileDraft(original);
  current.notes = '尚未保存的连续输入';
  current.court = '保存失败的新法院';
  const dirty = new Set(['notes', 'court'] as const);
  const external: CaseProfile = {
    ...original,
    caseName: '外部同步的新案件名', caseNumber: '外部新案号', court: '外部法院', notes: '外部备注',
    updatedAt: '2026-12-01T00:01:00.000Z'
  };
  const merged = mergeProfileIntoDraft(external, current, dirty);
  assert.equal(merged.caseName, '外部同步的新案件名');
  assert.equal(merged.caseNumber, '外部新案号');
  assert.equal(merged.court, '保存失败的新法院');
  assert.equal(merged.notes, '尚未保存的连续输入');
  assert.equal('updatedAt' in merged, false, 'draft 不混入服务端元数据');
});

test('请求序号守卫丢弃同案乱序慢响应，切案后旧响应也一律无效', () => {
  const guard = new AutoSaveRequestGuard();
  guard.activateCase('case_a');
  const slow = guard.begin('case_a');
  const fast = guard.begin('case_a');
  const applied: string[] = [];
  const resolve = (token: { caseId: string; sequence: number }, value: string) => {
    if (guard.isCurrent(token)) applied.push(value);
  };
  resolve(fast, '新值');
  resolve(slow, '旧值');
  assert.deepEqual(applied, ['新值'], '旧响应不得覆盖新值');

  guard.activateCase('case_b');
  const currentB = guard.begin('case_b');
  resolve(fast, 'A 案迟到响应');
  assert.equal(guard.isCurrent(currentB), true);
  resolve(fast, '再次迟到');
  assert.deepEqual(applied, ['新值']);
  guard.invalidate();
  assert.equal(guard.isCurrent(currentB), false, '卸载后响应同样无效');
});

test('M5-28/38 双方人员原文回输不改档，调整名单只保留仍在场的原人身份', () => {
  const org = { name: '虚构星环（器件、配套〔集成、测试〕）有限公司', aliases: ['星环合成别名'], roleLabel: '申请人' };
  const other = { name: '甲、乙有限公司', aliases: ['甲乙'], roleLabel: '单位' };
  const first = { name: '合成李甲', aliases: ['小李'], roleLabel: '本人' };
  const second = { name: '合成李甲', aliases: ['大李'], roleLabel: '代理人' };
  const renamed = { name: '虚构新星（原料、组件）公司', aliases: [] };
  for (const field of ['ourParties', 'opponentParties'] as const) {
    for (const rows of [[org], [other], [org, first, second, other]]) {
      const profile = { ...profileFixture(), [field]: rows };
      const draft = makeCaseProfileDraft(profile);
      const patch = (value: string) => buildProfilePatch([field], { ...draft, [field]: value }, profile);
      assert.deepEqual(patch(draft[field]), {});
      assert.deepEqual(patch(' ' + draft[field] + ' '), {});
      assert.deepEqual(patch('  '), { [field]: [] });
      assert.deepEqual(patch(renamed.name), { [field]: [renamed] });
      if (rows.length > 1) {
        assert.deepEqual(patch([other, first, org, second].map(p => p.name).join('、')),
          { [field]: [other, first, org, second] });
        assert.deepEqual(patch([first, renamed, second].map(p => p.name).join('、')),
          { [field]: [first, renamed, second] });
      }
    }
  }
});

test('M5-28/38 顿号外的分隔符沿用面板约定，新增同名不复制原别名', () => {
  const profile = profileFixture();
  const draft = makeCaseProfileDraft(profile);
  draft.ourParties = '甲公司、甲公司、乙;丙, Inc.、虚构[原料、成品]厂';
  assert.deepEqual(buildProfilePatch(['ourParties'], draft, profile).ourParties,
    [profile.ourParties[0], { name: '甲公司', aliases: [] }, { name: '乙;丙, Inc.', aliases: [] },
      { name: '虚构[原料、成品]厂', aliases: [] }]);
});
