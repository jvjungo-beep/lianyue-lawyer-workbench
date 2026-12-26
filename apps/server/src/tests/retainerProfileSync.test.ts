import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-profile-')));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-profile-private-')));

const { createNewCase, closeAllCaseWatchers, updateCaseProfile } = await import('../caseManager.js');
const { createLawyer } = await import('../lawyerService.js');
const { generateRetainer342Documents } = await import('../retainer342Service.js');
const { listDocuments } = await import('../db.js');
const { syncRetainerProfile, RetainerProfileSyncError, assertPartyRemovalConfirmed } = await import('../retainerProfileSync.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');

const lawyer = createLawyer({ name: '同步测试律师', phone: '13800000999', title: '律师', isDefault: true });
let seq = 0;

function newCase() {
  seq += 1;
  return createNewCase({
    caseName: `R15合成委托案件${seq}`,
    caseNumber: `（2099）测民初${800 + seq}号`,
    businessCategory: 'civil',
    causeOfAction: '买卖合同纠纷',
    stage: '一审',
    attorney: '原承办律师',
    court: '原合成法院',
    ourParties: [{ name: '合成甲方', aliases: ['甲方别名'] }, { name: '合成丙方', aliases: [] }],
    opponentParties: [{ name: '合成乙方', aliases: [] }]
  });
}

function generationRequest(caseId: string, overrides: Record<string, unknown> = {}) {
  return {
    contentVersion: '342' as const,
    caseId,
    lawyerIds: [lawyer.id],
    caseType: 'civil' as const,
    partyType: 'individual' as const,
    plaintiff: '合成甲方、合成丙方',
    defendant: '合成乙方',
    cause: '买卖合同纠纷',
    stage: '一审、二审',
    court: '临时代理法院',
    feeType: 'fixed' as const,
    feeAmount: '25000',
    secondInstanceFee: '18000',
    feeDesc: '25000元',
    ...overrides
  };
}

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
});

test('R15/N15 生成文书默认只落文件与留痕：成功与失败均不写档案，单函临时抬头不覆盖原法院', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const before = created.profile;
  // 失败请求（律师空缺）不写档案。
  await assert.rejects(() => generateRetainer342Documents(generationRequest(caseId, { lawyerIds: [] })));
  assert.deepEqual((await import('../db.js')).getCaseRow(caseId)?.profile.court, before.court);
  assert.deepEqual((await import('../db.js')).getCaseRow(caseId)?.profile.attorney, before.attorney);

  // 成功生成委托手续：请求里带不同阶段和临时法院，档案原值仍保持不变。
  const result = await generateRetainer342Documents(generationRequest(caseId, {
    firstName: 'x',
    documentKinds: ['civil_contract']
  } as any));
  assert.equal(result.success, true);
  assert.ok(result.recordId);
  const row = (await import('../db.js')).getCaseRow(caseId);
  assert.equal(row?.profile.court, '原合成法院');
  assert.equal(row?.profile.stage, '一审');
  assert.equal(row?.profile.attorney, '原承办律师');
  assert.equal(listDocuments(caseId).length, result.files.length);
  assert.equal(listTemplateGenerationRecords(caseId, root).length, 1);

  // 单独生成律所函（单函入口）同样只生成本次文件，不改档案。
  const letter = await generateRetainer342Documents(generationRequest(caseId, {
    documentKinds: ['law_firm_letter'],
    court: '单函专用临时法院'
  }));
  assert.equal(letter.success, true);
  const afterLetter = (await import('../db.js')).getCaseRow(caseId);
  assert.equal(afterLetter?.profile.court, '原合成法院');
});

test('R15 档案同步必须明确授权、字段严格白名单，并可按原操作号核实重放；不重新生成文书', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const original = created.profile;
  const docsBefore = listDocuments(caseId).length;
  const operationId = 'profile-sync-r15-1';
  const request = {
    operationId,
    expectedUpdatedAt: original.updatedAt,
    authorized: true,
    fields: ['court', 'attorney'],
    patch: { court: '修改后法院', attorney: '新承办律师' },
    generatedRecordId: 'retainer-record-fixture'
  };

  await assert.rejects(() => syncRetainerProfile(caseId, { ...request, authorized: false }), (error: unknown) => {
    assert.ok(error instanceof RetainerProfileSyncError);
    assert.equal(error.statusCode, 403);
    assert.equal(error.code, 'PROFILE_SYNC_NOT_AUTHORIZED');
    return true;
  });
  await assert.rejects(() => syncRetainerProfile(caseId, { ...request, fields: ['court'], patch: { court: '夹带法院', attorney: '夹带律师' } }), /严格一致/);
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.court, original.court);

  const applied = await syncRetainerProfile(caseId, request);
  assert.equal(applied.ok, true);
  assert.equal(applied.status, 'applied');
  assert.deepEqual(applied.fields, ['court', 'attorney']);
  const updated = (await import('../db.js')).getCaseRow(caseId)!;
  assert.equal(updated.profile.court, '修改后法院');
  assert.equal(updated.profile.attorney, '新承办律师');
  assert.deepEqual(updated.profile.ourParties, original.ourParties, '未选字段不得变化');
  assert.equal(listDocuments(caseId).length, docsBefore, '档案同步不得重新生成或新增文书');

  // 原操作号同参重放：只返回核实回执，不再次写入（版本与内容不变）。
  const replayed = await syncRetainerProfile(caseId, request);
  assert.equal(replayed.status, 'replayed');
  assert.equal(replayed.message.includes('未重复写入'), true);
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.updatedAt, updated.profile.updatedAt);

  // 同一操作号夹带不同内容必须 409。
  await assert.rejects(() => syncRetainerProfile(caseId, {
    ...request,
    patch: { court: '另一个法院', attorney: '新承办律师' }
  }), (error: unknown) => {
    assert.ok(error instanceof RetainerProfileSyncError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.code, 'OPERATION_CONFLICT');
    return true;
  });
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.court, '修改后法院');
});

test('R15 竞争版本只给差异零写入；重新选择后只更新所选字段；移除当事人需二次确认', async () => {
  const created = newCase();
  const caseId = created.profile.caseId;
  const original = created.profile;
  await new Promise((resolve) => setTimeout(resolve, 3));
  const rival = updateCaseProfile(caseId, { court: '乙窗口修改法院', stage: '二审' })!;
  const expectedOld = original.updatedAt;
  assert.notEqual(rival.updatedAt, expectedOld);

  const conflictRequest = {
    operationId: 'profile-sync-r15-conflict',
    expectedUpdatedAt: expectedOld,
    authorized: true,
    fields: ['court', 'attorney'] as const,
    patch: { court: '甲窗口拟写法院', attorney: '甲窗口律师' }
  };
  const conflict = await syncRetainerProfile(caseId, {
    ...conflictRequest,
    fields: [...conflictRequest.fields],
    patch: { ...conflictRequest.patch }
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.changes.length, 2);
  assert.equal(conflict.changes.find((change) => change.field === 'court')?.before, '乙窗口修改法院');
  assert.equal(conflict.changes.find((change) => change.field === 'court')?.after, '甲窗口拟写法院');
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.court, '乙窗口修改法院');
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.attorney, original.attorney);
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.stage, '二审');

  // 重新选择只同步 attorney，使用最新版本。
  const applied = await syncRetainerProfile(caseId, {
    operationId: 'profile-sync-r15-conflict-retry',
    expectedUpdatedAt: conflict.currentUpdatedAt!,
    authorized: true,
    fields: ['attorney'],
    patch: { attorney: '仅同步律师' }
  });
  assert.equal(applied.ok, true);
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.attorney, '仅同步律师');
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.court, '乙窗口修改法院');

  // 移除当事人必须列出姓名并二次确认；未给出确认零写入。
  const removalPatch = {
    ourParties: [{ name: '合成甲方', aliases: ['甲方别名'] }],
    opponentParties: [{ name: '合成乙方', aliases: [] }]
  };
  const beforeRemoval = (await import('../db.js')).getCaseRow(caseId)!;
  await assert.rejects(() => syncRetainerProfile(caseId, {
    operationId: 'profile-sync-r15-removal-missing',
    expectedUpdatedAt: beforeRemoval.profile.updatedAt,
    authorized: true,
    fields: ['ourParties', 'opponentParties'],
    patch: removalPatch
  }), (error: unknown) => {
    assert.ok(error instanceof RetainerProfileSyncError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.code, 'PARTY_REMOVAL_CONFIRMATION_REQUIRED');
    assert.deepEqual(error.details.removedParties, [{ field: 'ourParties', name: '合成丙方' }]);
    return true;
  });
  assert.equal((await import('../db.js')).getCaseRow(caseId)?.profile.ourParties.length, 2);

  const removalApplied = await syncRetainerProfile(caseId, {
    operationId: 'profile-sync-r15-removal-confirmed',
    expectedUpdatedAt: (await import('../db.js')).getCaseRow(caseId)!.profile.updatedAt,
    authorized: true,
    fields: ['ourParties', 'opponentParties'],
    patch: removalPatch,
    removedPartiesConfirmed: ['合成丙方']
  });
  assert.equal(removalApplied.ok, true);
  assert.deepEqual(removalApplied.removedParties, [{ field: 'ourParties', name: '合成丙方' }]);
  assert.deepEqual((await import('../db.js')).getCaseRow(caseId)?.profile.ourParties.map((party) => party.name), ['合成甲方']);

  // 直接 PATCH 路由复用的移除校验同样阻断未确认移除。
  const afterRemoval = (await import('../db.js')).getCaseRow(caseId)!;
  assert.throws(
    () => assertPartyRemovalConfirmed(afterRemoval.profile, { ourParties: [] }, undefined),
    /二次确认/
  );
});
