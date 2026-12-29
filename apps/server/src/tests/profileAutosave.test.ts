import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-profile-autosave-'));
process.env.CASE_STORAGE_ROOT = root;

const { createApp } = await import('../index.js');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { getCaseRow } = await import('../db.js');
const app = await createApp();

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

test('案件资料自动保存只接受资料字段，专用状态不能经 profile PATCH 改写', async () => {
  const { profile } = createNewCase({ caseName: '自动保存测试案' });
  const response = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' },
    url: `/api/cases/${profile.caseId}/profile`,
    payload: {
      caseNumber: '（2026）自动保存测试号',
      notes: '失焦后自动保存的备注',
      workStatus: 'archived',
      excluded: true,
      workingRootPath: '/tmp/不应允许修改'
    }
  });
  assert.equal(response.statusCode, 200);
  const saved = getCaseRow(profile.caseId)?.profile;
  assert.equal(saved?.caseNumber, '（2026）自动保存测试号');
  assert.equal(saved?.notes, '失焦后自动保存的备注');
  assert.equal(saved?.workStatus, 'active');
  assert.notEqual(saved?.excluded, true);
  assert.notEqual(saved?.workingRootPath, '/tmp/不应允许修改');
});

test('条件资料写入同时校验版本与所见原值，409 不覆盖另一窗修改', async () => {
  const { profile } = createNewCase({ caseName: '双窗条件写测试案', causeOfAction: '原案由', notes: '原备注' });
  const first = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' }, url: `/api/cases/${profile.caseId}/profile`,
    payload: { causeOfAction: '第一窗新案由', expectedUpdatedAt: profile.updatedAt, expectedValues: { causeOfAction: '原案由' } }
  });
  assert.equal(first.statusCode, 200);
  const second = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' }, url: `/api/cases/${profile.caseId}/profile`,
    payload: { causeOfAction: '第二窗覆盖案由', expectedUpdatedAt: profile.updatedAt, expectedValues: { causeOfAction: '原案由' } }
  });
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().code, 'PROFILE_CONFLICT');
  assert.deepEqual(second.json().conflictFields, ['causeOfAction']);
  assert.equal(getCaseRow(profile.caseId)?.profile.causeOfAction, '第一窗新案由');
  const sameVersionDifferentValue = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' }, url: `/api/cases/${profile.caseId}/profile`,
    payload: { notes: '仍不应写入', expectedUpdatedAt: first.json().profile.updatedAt, expectedValues: { notes: '错误原值' } }
  });
  assert.equal(sameVersionDifferentValue.statusCode, 409);
  assert.equal(getCaseRow(profile.caseId)?.profile.notes, '原备注');
});

test('案件名称为空时自动保存被拒绝，原名称保持不变', async () => {
  const { profile } = createNewCase({ caseName: '名称保护测试案' });
  const response = await app.inject({
    method: 'PATCH', headers: { 'x-litigation-workbench': '1' },
    url: `/api/cases/${profile.caseId}/profile`,
    payload: { caseName: '   ' }
  });
  assert.equal(response.statusCode, 400);
  assert.equal(getCaseRow(profile.caseId)?.profile.caseName, '名称保护测试案');
});
