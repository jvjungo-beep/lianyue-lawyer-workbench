import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { removeTempDir } from './helpers/winCompat.js';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-routes-')));
process.env.CASE_STORAGE_ROOT = path.join(tmp, 'cases');
process.env.KINGLEX_DATA_ROOT = path.join(tmp, 'private');
const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { closeDb, listDocuments } = await import('../db.js');
const { createLawyer, listLawyers } = await import('../lawyerService.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');
const { registerRetainerRoutes } = await import('../routes/retainer.js');
const { registerTemplateRoutes } = await import('../routes/templates.js');

const app = Fastify();
registerRetainerRoutes(app);
registerTemplateRoutes(app);
const lawyer = createLawyer({ name: '合成甲', phone: '13800000001', isDefault: true });
const colleague = createLawyer({ name: '合成乙', phone: '13800000002' });
const letter = {
  lawyerIds: [lawyer.id], caseType: 'civil', partyType: 'individual',
  plaintiff: '合成丙', defendant: '合成丁', cause: '买卖合同纠纷', stage: '一审',
  court: '合成区人民法院', documentKinds: ['law_firm_letter']
};
let serial = 0;
function fixture() {
  const { profile, rootPath } = createNewCase({
    caseName: '合成委托路由' + ++serial, causeOfAction: letter.cause, court: letter.court
  });
  const { caseId } = profile;
  const url = '/api/cases/' + caseId + '/retainer/';
  const records = () => listTemplateGenerationRecords(caseId, rootPath);
  const initialDocs = listDocuments(caseId).length;
  return {
    generate: (payload: object) => app.inject({ method: 'POST', url: url + 'generate', payload }),
    validate: (payload: object) => app.inject({ method: 'POST', url: url + 'validate', payload }),
    records,
    untouched() {
      assert.equal(records().length, 0);
      assert.equal(listDocuments(caseId).length, initialDocs);
      assert.equal(fs.readdirSync(rootPath, { recursive: true }).some((item) => String(item).endsWith('.docx')), false);
    }
  };
}

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  closeDb();
  await removeTempDir(tmp);
});

test('默认主办仅接受布尔值，错误创建和更新都保留原名册，合法切换仍唯一', async () => {
  const before = listLawyers();
  for (const isDefault of ['false', 1, null]) {
    const create = await app.inject({ method: 'POST', url: '/api/lawyers', payload: { name: '合成肖', isDefault } });
    const update = await app.inject({ method: 'PATCH', url: '/api/lawyers/' + colleague.id, payload: { isDefault } });
    assert.equal(create.statusCode, 400);
    assert.equal(update.statusCode, 400);
    assert.deepEqual(listLawyers(), before);
  }
  const patch = (id: string, isDefault: boolean) =>
    app.inject({ method: 'PATCH', url: '/api/lawyers/' + id, payload: { isDefault } });
  assert.equal((await patch(colleague.id, true)).statusCode, 200);
  assert.deepEqual(listLawyers().filter((item) => item.isDefault).map((item) => item.id), [colleague.id]);
  assert.equal((await patch(lawyer.id, false)).statusCode, 200);
  assert.deepEqual(listLawyers().filter((item) => item.isDefault).map((item) => item.id), [colleague.id]);
});

test('版本、目录和选择非法时两版统一在出件前返回 400 并定位字段，缺省版本仍走旧版', async () => {
  const ctx = fixture();
  const invalid: Array<[string, unknown]> = [
    ['contentVersion', '3.4.2'], ['contentVersion', null], ['targetDir', []], ['targetDir', 'relative'],
    ['lawyerIds', lawyer.id], ['lawyerIds', [lawyer.id, ' ']], ['lawyerIds', [lawyer.id, ' ' + lawyer.id]],
    ['documentKinds', 'law_firm_letter'], ['documentKinds', [['law_firm_letter']]],
    ['proceduralTemplateIds', 'A8'], ['proceduralTemplateIds', [' ']], ['proceduralTemplateIds', [1]]
  ];
  for (const contentVersion of ['legacy', '342']) {
    for (const [field, value] of invalid) {
      const input = { ...letter, contentVersion, [field]: value };
      const check = await ctx.validate(input);
      assert.equal(check.json().issues[0].field, field);
      const result = await ctx.generate(input);
      assert.equal(result.statusCode, 400, result.body);
      assert.equal(result.json().fieldPaths[0].field, field);
    }
  }
  assert.equal((await ctx.generate({ ...letter, proceduralTemplateIds: ['A8'] })).statusCode, 400);
  ctx.untouched();
  const valid = await ctx.generate(letter);
  assert.equal(valid.statusCode, 200, valid.body);
  assert.equal(valid.json().files.length, 1);
  assert.equal(ctx.records().length, 1);
});

test('按选中顺序核对预期姓名，名册改名或顺序错误不出件，旧调用和新姓名均可生成', async () => {
  const ctx = fixture();
  const changed = createLawyer({ name: '合成戊' });
  const update = await app.inject({ method: 'PATCH', url: '/api/lawyers/' + changed.id, payload: { name: '合成己' } });
  assert.equal(update.statusCode, 200);
  const input = { ...letter, lawyerIds: [changed.id, lawyer.id] };
  for (const contentVersion of ['legacy', '342']) {
    for (const expectedLawyerNames of [['合成戊', lawyer.name], [lawyer.name, '合成己'], ['合成己']]) {
      const result = await ctx.generate({ ...input, contentVersion, expectedLawyerNames });
      assert.equal(result.statusCode, 400);
      assert.equal(result.json().fieldPaths[0].field, 'lawyerIds');
    }
  }
  ctx.untouched();
  for (const expectedLawyerNames of [undefined, ['合成己', lawyer.name]]) {
    const result = await ctx.generate({ ...input, contentVersion: '342', expectedLawyerNames });
    assert.equal(result.statusCode, 200, result.body);
  }
  assert.equal(ctx.records().length, 2);
});
