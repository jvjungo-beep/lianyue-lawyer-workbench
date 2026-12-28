import test from 'node:test';
import assert from 'node:assert/strict';
import { RevisionOperationGuard, runRevisionOperation } from './revision';
import * as revisionModel from './revision';
import {
  blankLetter, isDraftingDirty, letterConflictDetails, letterLawyerMatches, saveLetterCopy, saveLetterSession,
  type Letter, type LetterSaveSession,
} from './drafting';
import * as draftingModel from './drafting';

test('律师函只接受同一名册 ID 的原署名，改名后不能误选沿用旧名的他人', () => {
  const original = { id: 'a', name: '示例甲', phone: '111' };
  const renamed = { ...original, name: '更名甲' };
  const other = { id: 'b', name: original.name };
  const draft = { ...blankLetter(), lawyer: original.name, lawyerId: original.id };
  assert.equal(letterLawyerMatches(draft, []), false);
  assert.equal(letterLawyerMatches(draft, [renamed]), false);
  assert.equal(letterLawyerMatches(draft, [other]), false);
  assert.equal(letterLawyerMatches(draft, [renamed, other]), false);
  assert.equal(letterLawyerMatches({ ...draft, lawyerId: '' }, [original]), false);
  const phoneChanged = { ...original, phone: '222' };
  assert.equal(letterLawyerMatches(draft, [other, phoneChanged]), true);
  assert.equal(letterLawyerMatches({ ...draft, lawyer: renamed.name }, [renamed, other]), true);
  assert.equal(letterLawyerMatches({ ...draft, lawyerId: other.id }, [renamed, other]), true);
});

test('Letter inFlightRef 同步拒绝重入，旧 finally 不得解锁新请求', () => {
  const Lock = (revisionModel as unknown as { LatestOperationLock?: new () => {
    busy: boolean;
    begin: () => number | null;
    finish: (token: number) => boolean;
    invalidate: () => void;
  } }).LatestOperationLock;
  assert.equal(typeof Lock, 'function');
  const lock = new Lock!();
  const first = lock.begin();
  assert.notEqual(first, null);
  assert.equal(lock.begin(), null, '同一 tick 第二次 run 必须被拒绝');
  lock.invalidate();
  const second = lock.begin();
  assert.notEqual(second, null);
  assert.equal(lock.finish(first!), false);
  assert.equal(lock.busy, true, '旧 finally 后新请求仍应锁定');
  assert.equal(lock.finish(second!), true);
  assert.equal(lock.busy, false);
});

test('deferred 保存途中 reset 后旧正文只写原 ID，旧响应不更新新 session', async () => {
  type Session = { id: string; version: number; last: Letter };
  const persist = (draftingModel as unknown as {
    saveLetterSession?: (
      session: Session,
      value: Letter,
      scope: string,
      write: (scope: string, id: string, version: number, value: Letter) => Promise<{ version: number }>,
    ) => Promise<void>;
  }).saveLetterSession;
  assert.equal(typeof persist, 'function');

  const oldSession: Session = { id: '旧稿-ID', version: 7, last: blankLetter() };
  let resolve!: (value: { version: number }) => void;
  const response = new Promise<{ version: number }>((done) => {
    resolve = done;
  });
  const calls: { scope: string; id: string; version: number; body: string }[] = [];
  const oldValue = { ...blankLetter(), body: '旧稿正文' };
  const pending = persist!(oldSession, oldValue, '案件甲', async (scope, id, version, value) => {
    calls.push({ scope, id, version, body: value.body });
    return response;
  });
  const currentSession: Session = { id: '新稿-ID', version: 0, last: blankLetter() };
  resolve({ version: 8 });
  await pending;

  assert.deepEqual(calls, [{ scope: '案件甲', id: '旧稿-ID', version: 7, body: '旧稿正文' }]);
  assert.equal(oldSession.id, '旧稿-ID');
  assert.equal(oldSession.version, 8);
  assert.equal(oldSession.last, oldValue);
  assert.deepEqual(currentSession, { id: '新稿-ID', version: 0, last: blankLetter() });
});

test('草稿冲突会阻止排队的过期写入，另存失败不改旧会话，成功后仅写新稿', async () => {
  const original = { ...blankLetter(), body: '初稿' };
  const session: LetterSaveSession = { id: '旧稿', version: 1, last: original };
  const edited = { ...original, body: '手改', protectedLines: ['手改'], facts: '虚构', confirmed: true };
  const calls: [string, string, number][] = [];
  const write = async (scope: string, id: string, version: number) => {
    calls.push([scope, id, version]);
    if (id === session.id) throw Object.assign(Error('旧版本'), { status: 409 });
    return { version: version + 1 };
  };
  await assert.rejects(saveLetterSession(session, edited, '甲', write), /旧版本/);
  await assert.rejects(saveLetterSession(session, { ...edited }, '甲', write), /旧版本/);
  assert.deepEqual(calls, [['甲', '旧稿', 1]]);
  await assert.rejects(saveLetterCopy(edited, '甲', async () => { throw Error('暂时不可写'); }), /不可写/);
  assert.equal(session.last, original);
  assert.equal(session.version, 1);
  assert.equal(edited.confirmed, true);
  const copy = await saveLetterCopy(edited, '甲', write);
  assert.notEqual(copy.id, session.id);
  assert.deepEqual(copy.last, { ...edited, confirmed: false });
  await saveLetterSession(copy, { ...edited, body: '新稿续写' }, '甲', write);
  assert.deepEqual(calls.slice(1), [['甲', copy.id, 0], ['甲', copy.id, 1]]);
  assert.equal(copy.version, 2);
});

test('冲突时同正文仍列出实际变化的表单项，同名材料内容变化也提示', () => {
  const saved = { body: '同一正文', total: '120', facts: '事实乙', sources: [{ name: '虚构', text: '旧摘录' }] };
  const local = { ...blankLetter(), ...saved, total: '100', facts: '事实丙', sources: [{ name: '虚构', text: '新摘录' }] };
  assert.deepEqual(letterConflictDetails(saved, local), {
    changed: [
      { label: '对账余额（元）', saved: '120', local: '100' },
      { label: '事实与依据', saved: '事实乙', local: '事实丙' },
    ],
    materialsChanged: true,
  });
  assert.deepEqual(letterConflictDetails(saved, { ...blankLetter(), ...saved, body: '另一本地正文' }), {
    changed: [], materialsChanged: false,
  });
});

test('同名经办律师发生版本冲突时列出双方实存编号，不推定缺号旧稿', () => {
  const saved = { body: '同一正文', lawyer: '同名甲', lawyerId: '历史编号' };
  const local = { ...blankLetter(), ...saved, lawyerId: '本窗编号' };
  assert.deepEqual(letterConflictDetails(saved, local), {
    changed: [{ label: '经办律师名册编号', saved: '历史编号', local: '本窗编号' }],
    materialsChanged: false,
  });
  assert.deepEqual(letterConflictDetails({ ...saved, lawyer: '异名乙' }, local).changed,
    [{ label: '经办律师', saved: '异名乙', local: '同名甲' }]);
  const legacy = { body: saved.body, lawyer: saved.lawyer };
  assert.deepEqual(letterConflictDetails(legacy, local).changed, []);
  assert.deepEqual(letterConflictDetails(saved, { ...local, lawyerId: '' }).changed, []);
  assert.deepEqual(letterConflictDetails({ ...saved, lawyerId: ' ' }, local).changed, []);
  assert.deepEqual(letterConflictDetails({ ...saved, lawyerId: local.lawyerId }, local).changed, []);
  assert.deepEqual(letterConflictDetails({ ...saved, lawyer: '' }, { ...local, lawyer: '' }).changed, []);
});

test('保存失败不是版本冲突时，原会话可以重试', async () => {
  const session: LetterSaveSession = { id: '草稿', version: 1, last: blankLetter() };
  const edited = { ...blankLetter(), body: '修改' };
  await assert.rejects(saveLetterSession(session, edited, '', async () => {
    throw Object.assign(Error('临时错误'), { status: 503 });
  }), /临时错误/);
  assert.equal(session.conflict, undefined);
  await saveLetterSession(session, edited, '', async () => ({ version: 2 }));
  assert.equal(session.last, edited);
  assert.equal(session.version, 2);
});

test('独立新稿仅与完整 blankLetter 相同才 clean，其他表单字段非空均为 dirty', () => {
  const blank = (draftingModel as unknown as { isBlankLetter?: (value: Letter) => boolean }).isBlankLetter;
  assert.equal(typeof blank, 'function');
  assert.equal(blank!(blankLetter()), true);
  const changes: Partial<Letter>[] = [
    { recipient: '收函人' },
    { facts: '已填写事实' },
    { total: '100' },
    { paid: '0' },
    { term: '五个工作日' },
    { lawyer: '名册律师' },
    { firm: '律所' },
    { date: '2026年12月21日' },
    { confirmed: true },
  ];
  for (const patch of changes) assert.equal(blank!({ ...blankLetter(), ...patch }), false, JSON.stringify(patch));
});

test('compose/rewrite/extract 在正文或材料 revision 变化后均不得写回慢响应', async () => {
  for (const mode of ['compose', 'rewrite', 'extract'] as const) {
    const guard = new RevisionOperationGuard();
    let resolve!: (value: string) => void;
    const response = new Promise<string>((done) => {
      resolve = done;
    });
    const writes: string[] = [];
    let stale = 0;
    const result = runRevisionOperation(guard, () => response, (value) => writes.push(mode + value), () => {
      stale++;
    });
    guard.invalidateContent();
    resolve('旧响应');
    assert.equal(await result, 'stale', mode);
    assert.deepEqual(writes, [], mode);
    assert.equal(stale, 1, mode);
  }
});

test('Letter 离开时正文队列可保存，参考与个人风格 dirty 仍需明确确认', () => {
  assert.equal(isDraftingDirty({ values: ['待保存正文'] }), true);
  assert.equal(isDraftingDirty({ values: [], referenceOptions: ['未保存参考'] }), true);
  assert.equal(isDraftingDirty({ values: [], personalStyleDirty: true }), true);
  assert.equal(isDraftingDirty({ values: [], materials: [{ autoListed: true }] }), false);
});
