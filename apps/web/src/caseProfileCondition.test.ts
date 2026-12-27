import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError } from './api';

test('M5-38 选案到条件 PATCH 透传原值和目录快照，普通编辑不带条件，冲突可定位字段', async () => {
  const requests: { url: string; method: string; body?: unknown }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url: String(input), method: init?.method || 'GET', body });
    if (!body) return Response.json({ directoryToken: '所选案卷', profile: { court: '初始值' } });
    if (!body.expectedProfile) return Response.json({ profile: body });
    return Response.json({ error: '办案机关已变化', code: 'CASE_PROFILE_CONFLICT', fields: ['court'] }, { status: 409 });
  };
  try {
    const { directoryToken, profile } = await api.getCaseDirectory('case_test');
    await api.updateCaseProfile('case_test', { court: '普通编辑' });
    const condition = {
      expectedProfile: { court: profile.court }, expectedDirectory: directoryToken,
      targetDir: '/virtual/test', expectedTarget: '保存位置'
    };
    await assert.rejects(api.updateCaseProfile('case_test', { court: '另一窗口' }, condition), error => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.deepEqual(error.details.fields, ['court']);
      assert.match(error.message, /办案机关/);
      return true;
    });
    assert.deepEqual(requests, [
      { method: 'GET', url: '/api/cases/case_test/directory', body: undefined },
      { method: 'PATCH', url: '/api/cases/case_test/profile', body: { court: '普通编辑' } },
      { method: 'PATCH', url: '/api/cases/case_test/profile', body: { court: '另一窗口', ...condition } }
    ]);
  } finally {
    globalThis.fetch = original;
  }
});
