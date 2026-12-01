import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultFilingDraft, type FilingDraft } from '@litigation/shared';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-kinglex-'));
const kinglexRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kinglex-private-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = kinglexRoot;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const {
  createLawyer,
  updateLawyer,
  deleteLawyer,
  listLawyers,
  resolveLawyersByIds
} = await import('../lawyerService.js');
const { generateRetainerDocuments } = await import('../retainerService.js');
const {
  prepareFiling,
  approveFiling,
  beginStep,
  recordStep,
  latestFiling,
  confirmFinalForm,
  confirmRoute,
  reconcileAbsent,
  kinglexStorageRoot,
  parseFilingDraft
} = await import('../kinglexService.js');
const { listCaseFileTree } = await import('../caseFiles.js');
const { listDocuments } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(kinglexRoot, { recursive: true, force: true });
});

const TEST_APPROVER = { name: '叶慧如', role: '风控专员', empId: 'SYNTHETIC-EMP-001' };

type TestParty = FilingDraft['clients'][number] & { officialId: string; matchEvidence: string };
function matchedParty(name: string, officialId: string): TestParty {
  return { name, aliases: [], officialId, matchEvidence: `合成逐人唯一检索并回读 ${officialId}` };
}

function completeDraft(category: 'civil' | 'criminal' | 'retainer' | 'non_litigation'): FilingDraft {
  return {
    ...defaultFilingDraft(category), applicant: '合成承办', leadLawyer: '合成律师', team: '合成团队', acceptDate: '2026-11-30',
    categoryPath: ['民事', '合同纠纷', '服务合同纠纷'], scopeStages: ['一审'],
    clients: [matchedParty('合成甲', 'SYNTHETIC-CLIENT-A')], opponents: category === 'civil' ? [matchedParty('合成乙', 'SYNTHETIC-OPPONENT-B')] : [],
    noOpponentReason: category === 'civil' ? '' : '合成非对抗事项无对方当事人',
    clientMatch: 'matched', clientReference: '合成档案核对', businessSupervisor: '合成主管', sourceOriginator: '合成开拓人',
    allocationReview: '合成无另行分配', subjectAmountCents: 12000055, feeMode: 'fixed', feeAmountCents: 8000000, feeTerms: '固定收费：80000元',
    paymentMethod: 'one_time', feePlans: [{ category: '委托合同款', name: '律师费', amountCents: 8000000, expectedDate: '', condition: '合成约定' }],
    caseFlags: { foreign: false, publicInterest: false, publicInterestKind: 'non_public', legalAid: false, legalAidDisabledEvidence: '' },
    conflict: { reviewer: '合成承办', evidence: '合成检索无冲突', checkedAt: '2026-11-30', cleared: true },
    duplicate: { outcome: 'checked_clear', evidence: '合成查重无重复', existingProjectId: '' },
    groupCase: { confirmedNotGroup: true, confirmedBy: '合成承办', confirmedAt: '2026-11-30' },
    formReview: { reviewed: true, checkedAt: '2026-11-30' }
  };
}

test('律师名册 CRUD 与默认主办唯一性', () => {
  const a = createLawyer({ name: '张测试', phone: '13800000001', title: '律师', isDefault: true });
  const b = createLawyer({ name: '李实习', phone: '13800000002', title: '实习律师' });
  assert.equal(listLawyers().length, 2);
  assert.equal(listLawyers().find((l) => l.id === a.id)?.isDefault, true);

  const updated = updateLawyer(b.id, { isDefault: true, title: '律师' });
  assert.equal(updated.isDefault, true);
  assert.equal(listLawyers().find((l) => l.id === a.id)?.isDefault, false, '默认主办必须唯一');

  assert.throws(() => updateLawyer('lawyer_missing', { name: '不存在' }), /律师不存在/);
  deleteLawyer(b.id);
  assert.equal(listLawyers().length, 1);

  const resolved = resolveLawyersByIds([a.id]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].name, '张测试');
  assert.equal(resolved[0].phone, '13800000001');
  assert.equal(resolved[0].title, '律师');
});

test('一键生成委托手续：落批次子目录、登记索引、绝不移动案卷根目录', async () => {
  const lawyer = createLawyer({ name: '王生成', phone: '13800000003', title: '实习律师', isDefault: true });
  const created = createNewCase({ caseName: '委托手续生成测试案', causeOfAction: '买卖合同纠纷', ourParties: [{ name: '测试委托人', aliases: [] }] });
  const caseId = created.profile.caseId;
  const originalRoot = created.rootPath;

  const result = await generateRetainerDocuments({
    caseId,
    lawyerIds: [lawyer.id],
    caseType: 'civil',
    partyType: 'individual',
    feeType: 'fixed',
    plaintiff: '测试委托人',
    defendant: '测试相对方',
    cause: '买卖合同纠纷',
    feeDesc: '8万元',
    stage: '一审、二审',
    court: '深圳市福田区人民法院'
  });

  assert.equal(result.success, true, `生成应成功：${result.errors.join(';')}`);
  assert.equal(result.errors.length, 0);
  // 归档进骨架既有的「01_委托合同与授权委托书」子目录，不再有嵌套「委托手续/批次」
  const RETAINER_DIR = '01_基础信息与代理手续/01_委托合同与授权委托书';
  assert.equal(result.batchDirRelPath, RETAINER_DIR, `保存位置：${result.batchDirRelPath}`);
  assert.equal(result.files.length, 4, '个人民事固定收费应为 4 份');
  assert.ok(fs.existsSync(path.join(originalRoot, RETAINER_DIR, '01民事委托代理合同.docx')), '生成件应位于委托手续骨架子目录');
  assert.equal(fs.existsSync(path.join(originalRoot, '01_基础信息与代理手续', '委托手续')), false, '不允许再出现嵌套委托手续子目录');

  // 红线：案卷根目录绝不移动
  assert.equal(fs.existsSync(originalRoot), true);
  assert.equal(fs.existsSync(path.join(path.dirname(originalRoot), '已归档')), false, '不允许出现同级已归档目录');

  // 索引登记
  const docs = listDocuments(caseId);
  assert.equal(docs.length, 4);
  assert.ok(docs.every((d) => d.relPath.startsWith(`${RETAINER_DIR}/`)), '登记的 relPath 应指向委托手续骨架子目录');

  // 自选保存位置（如其他坚果云同步文件夹）：文件落到指定文件夹，不进案卷索引
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-target-'));
  const result2 = await generateRetainerDocuments({
    caseId,
    lawyerIds: [lawyer.id],
    caseType: 'civil',
    partyType: 'individual',
    feeType: 'fixed',
    plaintiff: '测试委托人',
    defendant: '测试相对方',
    cause: '买卖合同纠纷',
    feeDesc: '8万元',
    stage: '一审',
    court: '深圳市福田区人民法院',
    targetDir: outsideDir
  });
  assert.equal(result2.success, true, `自选目录生成应成功：${result2.errors.join(';')}`);
  assert.equal(fs.existsSync(path.join(outsideDir, '01民事委托代理合同.docx')), true, '生成件应落在自选文件夹');
  assert.equal(listDocuments(caseId).length, 4, '自选文件夹（案卷外）不登记进案卷索引');
  fs.rmSync(outsideDir, { recursive: true, force: true });

  // 目录树可见
  const tree = listCaseFileTree(caseId);
  const first = tree.find((node) => node.relPath === '01_基础信息与代理手续');
  assert.ok(first, '01_ 目录应在目录树中');

  // 实习律师职务落进生成件
  const authorization = result.files.find((f) => f.fileName.includes('授权委托书'));
  assert.ok(authorization, '应包含授权委托书');
  const abs = path.join(originalRoot, authorization.relPath);
  const { execFileSync } = await import('node:child_process');
  const xml = execFileSync('python3', ['-I', '-B', '-c', `import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read('word/document.xml').decode('utf-8'))`, abs]).toString();
  assert.match(xml, /王生成/, '授权委托书应包含律师姓名');
  assert.match(xml, /实习律师/, '授权委托书应包含实习律师职务');
  assert.doesNotMatch(xml, /\{\{LAWYER/, '不得残留占位符');
});

test('结构化立案准备单、唯一台账、断点恢复与补录回执（无网络）', async () => {
  const lawyer = createLawyer({ name: '赵主办', phone: '13800000004', title: '律师', isDefault: true });
  const created = createNewCase({
    caseName: '合成准备单测试案', causeOfAction: '服务合同纠纷',
    ourParties: [{ name: '合成甲公司', aliases: [] }], opponentParties: [{ name: '合成乙公司', aliases: [] }]
  });
  const caseId = created.profile.caseId;
  const initial = await prepareFiling({ caseId });
  assert.equal(initial.ok, true);
  assert.ok(initial.runDir?.startsWith(path.join(kinglexRoot, 'runs')));
  assert.notEqual(kinglexStorageRoot(), root);
  assert.ok((initial.gates?.length || 0) > 5);
  assert.equal(initial.preparation?.case_title, '合成准备单测试案');
  await assert.rejects(() => approveFiling(caseId, '0'.repeat(64)), /批准失败/);
  await assert.rejects(() => beginStep(caseId, 'save_case'), /开始步骤失败/);

  const draft: FilingDraft = {
    ...defaultFilingDraft('civil'), applicant: '合成承办', leadLawyer: '赵主办', team: '合成团队', acceptDate: '2026-11-30',
    categoryPath: ['民事', '合同纠纷', '服务合同纠纷'], scopeStages: ['一审'],
    clients: [matchedParty('合成甲公司', 'SYNTHETIC-CLIENT-COMPANY')], opponents: [matchedParty('合成乙公司', 'SYNTHETIC-OPPONENT-COMPANY')],
    clientMatch: 'matched', clientReference: '合成客户档案已核对', businessSupervisor: '合成主管', sourceOriginator: '合成开拓人',
    allocationReview: '已核对无另行分配', subjectAmountCents: 12000055, feeMode: 'fixed', feeAmountCents: 8000000, feeTerms: '固定收费：80000元',
    paymentMethod: 'one_time', feePlans: [{ category: '委托合同款', name: '律师费', amountCents: 8000000, expectedDate: '', condition: '合成约定' }],
    caseFlags: { foreign: false, publicInterest: false, publicInterestKind: 'non_public', legalAid: false, legalAidDisabledEvidence: '' },
    conflict: { reviewer: '合成承办', evidence: '合成检索无冲突', checkedAt: '2026-11-30', cleared: true },
    duplicate: { outcome: 'checked_clear', evidence: '合成查重无重复', existingProjectId: '' },
    groupCase: { confirmedNotGroup: true, confirmedBy: '合成承办', confirmedAt: '2026-11-30' },
    formReview: { reviewed: true, checkedAt: '2026-11-30' }
  };
  const finalPrep = await prepareFiling({ caseId, draft });
  assert.equal(finalPrep.ok, true);
  assert.deepEqual(finalPrep.gates, []);
  assert.equal((finalPrep.preparation?.fee as { amount: number }).amount, 80000);
  assert.equal(finalPrep.preparation?.subject_amount, 120000.55);
  assert.equal((finalPrep.preparation?.other_roles as { business_supervisor: string }).business_supervisor, '合成主管');
  const preparedClients = finalPrep.preparation?.clients as Array<{ official_id: string; match_status: string; reference: string }>;
  const preparedOpponents = finalPrep.preparation?.opponents as Array<{ official_id: string; match_status: string; reference: string }>;
  assert.equal(preparedClients[0].official_id, 'SYNTHETIC-CLIENT-COMPANY');
  assert.equal(preparedClients[0].reference, '合成逐人唯一检索并回读 SYNTHETIC-CLIENT-COMPANY');
  assert.equal(preparedOpponents[0].reference, '合成逐人唯一检索并回读 SYNTHETIC-OPPONENT-COMPANY');
  assert.equal(new Set([preparedClients[0].reference, preparedOpponents[0].reference]).size, 2, '不能把全局 clientReference 复制为所有人的证明');
  assert.ok(preparedClients.every((party) => party.match_status === 'matched'));
  assert.equal(fs.statSync(finalPrep.runDir!).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(finalPrep.runDir!, 'draft.json')).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(path.join(finalPrep.runDir!, 'application.json')), false, '临时输入不应额外留存');

  await approveFiling(caseId, finalPrep.fingerprint!);
  await beginStep(caseId, 'save_case');
  await beginStep(caseId, 'save_case');
  assert.equal((await latestFiling(caseId))?.inFlight, 'save_case');
  await assert.rejects(() => prepareFiling({ caseId, draft }), /待回执核对/);
  assert.deepEqual((await latestFiling(caseId))?.draft, draft, '关闭后应恢复同一份结构化草稿');

  const saved = await recordStep({ caseId, step: 'save_case', id: 'TEST_PROJECT_001', status: 'saved', relatedId: 'TEST_PROJECT_001', evidence: '合成项目回执' });
  assert.equal(saved.nextStep, 'submit_case');
  assert.equal(saved.ids.project, 'TEST_PROJECT_001');
  await confirmFinalForm(caseId, '合成正式表单已核对');
  await confirmFinalForm(caseId, '合成正式表单已核对');
  await assert.rejects(() => confirmRoute(caseId, '手输审批链不能替代真实选择'), /empId/);
  await assert.rejects(() => confirmRoute(caseId, '合成审批链', { ...TEST_APPROVER, role: '律师' }), /叶慧如/);
  const routed = await confirmRoute(caseId, '合成审批链：承办人→主管→风控', TEST_APPROVER);
  assert.deepEqual((routed.route as { approver?: unknown } | null)?.approver, TEST_APPROVER);
  await beginStep(caseId, 'submit_case');
  await assert.rejects(() => recordStep({ caseId, step: 'submit_case', id: 'TEST_FLOW_001', status: 'pending', relatedId: 'WRONG', evidence: '合成回执' }), /关联对象/);
  assert.equal((await latestFiling(caseId))?.inFlight, 'submit_case', '错误回执不应解除未决状态');
  const submitted = await recordStep({ caseId, step: 'submit_case', id: 'TEST_FLOW_001', status: 'pending', evidence: '合成流程回执' });
  assert.equal(submitted.nextStep, 'verify');
  assert.equal(submitted.inFlight, null);
  assert.equal(submitted.finalFormChecked, true);
  await assert.rejects(() => recordStep({ caseId, step: 'verify', id: 'TEST_FLOW_001', status: 'pending', relatedId: 'WRONG', evidence: '合成回查' }), /不一致/);
  const verified = await recordStep({ caseId, step: 'verify', id: 'TEST_FLOW_001', status: 'pending', relatedId: 'TEST_PROJECT_001', evidence: '合成独立回查' });
  assert.equal(verified.status, 'verified');
  assert.equal(verified.nextStep, null);
  const verifiedPointer = JSON.parse(fs.readFileSync(path.join(kinglexRoot, 'cases', `${caseId}.json`), 'utf-8')) as { runDir: string };
  const verifiedState = fs.readFileSync(path.join(verifiedPointer.runDir, 'state.json'), 'utf-8');
  await assert.rejects(() => prepareFiling({ caseId, draft: { ...draft, team: '不得重置团队' } }), /禁止重新准备/);
  assert.equal(fs.readFileSync(path.join(verifiedPointer.runDir, 'state.json'), 'utf-8'), verifiedState, '已回查申请重新 prepare 时原 state 必须逐字不变');
  deleteLawyer(lawyer.id);
});

test('同案同秒准备单使用唯一目录，非法或缺少字段不能伪造确认', async () => {
  const created = createNewCase({ caseName: '合成唯一目录测试案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }] });
  const caseId = created.profile.caseId;
  const [first, second] = await Promise.all([prepareFiling({ caseId, draft: completeDraft('civil') }), prepareFiling({ caseId, draft: { ...completeDraft('civil'), team: '合成第二团队' } })]);
  assert.equal(first.ok, true); assert.equal(second.ok, true);
  assert.notEqual(first.runDir, second.runDir);
  assert.notEqual(first.fingerprint, second.fingerprint);
  assert.equal((await latestFiling(caseId))?.status, 'ready');
  const pointer = JSON.parse(fs.readFileSync(path.join(kinglexRoot, 'cases', `${caseId}.json`), 'utf-8')) as { runDir: string };
  const selected = pointer.runDir === first.runDir ? first : second;
  assert.equal(pointer.runDir, selected.runDir);
  assert.equal((await latestFiling(caseId))?.preparation?.case_title, selected.preparation?.case_title, '当前指针和申请内容必须一致，与进程完成顺序无关');
  await approveFiling(caseId, selected.fingerprint!);
  await prepareFiling({ caseId, draft: { ...completeDraft('civil'), team: '合成第三团队' } });
  assert.equal((await latestFiling(caseId))?.preparation?.team, '合成第三团队', '已批准后的新草稿不能复用旧目录');
  await assert.rejects(() => prepareFiling({ caseId, draft: {} as FilingDraft }), /事实标记|结构化立案内容/);
});
test('民事、刑事、常法、专项非诉均可形成完整准备单', async () => {
  for (const category of ['civil', 'criminal', 'retainer', 'non_litigation'] as const) {
    const created = createNewCase({
      caseName: `合成${category}案`, businessCategory: category, causeOfAction: '合成服务事项',
      attorney: '合成承办', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: category === 'civil' ? [{ name: '合成乙', aliases: [] }] : []
    });
    const result = await prepareFiling({ caseId: created.profile.caseId, draft: completeDraft(category) });
    assert.equal(result.ok, true);
    assert.deepEqual(result.gates, [], `${category} 不应残留校验项：${result.gates.map((gate) => gate.label).join('；')}`);
    assert.equal(result.preparation?.case_type, { civil: '民事', criminal: '刑事', retainer: '法律顾问', non_litigation: '非诉' }[category]);
    assert.equal(result.preparation?.engagement_basis, category === 'criminal' ? '刑事辩护委托合同' : category === 'retainer' ? '常年法律顾问服务合同' : '委托代理合同');
  }
});

test('分期应收按计划核验，差异须说明，续提保留原项目编号', async () => {
  const created = createNewCase({ caseName: '合成分期案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: [{ name: '合成乙', aliases: [] }] });
  const caseId = created.profile.caseId;
  const base = completeDraft('civil');
  const feePlans = [
    { category: '委托合同款', name: '第一期律师费', amountCents: 5000000, expectedDate: '2026-12-01', condition: '' },
    { category: '委托合同款', name: '第二期律师费', amountCents: 3000000, expectedDate: '', condition: '合成合同约定第二期' }
  ];
  const mismatched = await prepareFiling({ caseId, draft: { ...base, paymentMethod: 'installments', feePlans: [feePlans[0], { ...feePlans[1], amountCents: 2000000 }] } });
  assert.ok(mismatched.gates.some((gate) => gate.label.includes('合计')));
  const matched = await prepareFiling({ caseId, draft: { ...base, paymentMethod: 'installments', feePlans, duplicate: { outcome: 'resume_existing_draft', evidence: '合成草稿核对', existingProjectId: 'TEST-EXISTING-1' } } });
  assert.deepEqual(matched.gates, []);
  assert.equal((matched.preparation?.duplicate as { existing_project_id: string }).existing_project_id, 'TEST-EXISTING-1');
  assert.equal((matched.preparation?.fee as { receivables: unknown[] }).receivables.length, 2);
  await approveFiling(caseId, matched.fingerprint!);
  assert.equal((await latestFiling(caseId))?.nextStep, 'submit_case', '续提已有草稿不应再次保存新项目');
});

test('明确未执行证明可恢复同一申请，且必须重新核对最终表单', async () => {
  const created = createNewCase({ caseName: '合成未执行恢复案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: [{ name: '合成乙', aliases: [] }] });
  const caseId = created.profile.caseId;
  const prep = await prepareFiling({ caseId, draft: completeDraft('civil') });
  await approveFiling(caseId, prep.fingerprint!);
  await beginStep(caseId, 'save_case');
  await recordStep({ caseId, step: 'save_case', id: 'TEST-RECONCILE-P', status: 'saved', relatedId: 'TEST-RECONCILE-P', evidence: '合成保存回执' });
  await confirmFinalForm(caseId, '合成第一次最终核对');
  await confirmRoute(caseId, '合成审批链', TEST_APPROVER);
  await beginStep(caseId, 'submit_case');
  await assert.rejects(() => reconcileAbsent(caseId, ''), /明确未执行/);
  assert.equal((await latestFiling(caseId))?.inFlight, 'submit_case', '没有证明时不得解除未决');
  const restored = await reconcileAbsent(caseId, '合成页面明确报错且独立查询无流程');
  assert.equal(restored.inFlight, null);
  assert.equal(restored.finalFormChecked, false);
  assert.equal(restored.nextStep, 'submit_case');
  await assert.rejects(() => beginStep(caseId, 'submit_case'), /正式立案表单|最终表单/);
  await confirmFinalForm(caseId, '合成第二次最终核对');
  await confirmRoute(caseId, '合成审批链', TEST_APPROVER);
  await beginStep(caseId, 'submit_case');
  const recorded = await recordStep({ caseId, step: 'submit_case', id: 'TEST-RECONCILE-W', status: 'pending', relatedId: 'TEST-RECONCILE-P', evidence: '合成恢复后提交回执' });
  assert.equal(recorded.ids.workflow, 'TEST-RECONCILE-W');
  assert.equal(recorded.nextStep, 'verify');
});

test('仅保存项目后也冻结 prepare，原项目编号、state 和运行目录均不变', async () => {
  const created = createNewCase({ caseName: '合成保存后冻结案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: [{ name: '合成乙', aliases: [] }] });
  const caseId = created.profile.caseId;
  const draft = completeDraft('civil');
  const prepared = await prepareFiling({ caseId, draft });
  await approveFiling(caseId, prepared.fingerprint!);
  await beginStep(caseId, 'save_case');
  await recordStep({ caseId, step: 'save_case', id: 'TEST-FROZEN-PROJECT', status: 'saved', relatedId: 'TEST-FROZEN-PROJECT', evidence: '合成仅保存项目回执' });
  const before = await latestFiling(caseId);
  assert.equal(before?.nextStep, 'submit_case');
  assert.equal(before?.ids.project, 'TEST-FROZEN-PROJECT');
  assert.equal(before?.ids.workflow, undefined);
  assert.equal(before?.finalFormChecked, false);
  const pointerPath = path.join(kinglexRoot, 'cases', `${caseId}.json`);
  const pointer = fs.readFileSync(pointerPath, 'utf-8');
  const runDir = (JSON.parse(pointer) as { runDir: string }).runDir;
  const state = fs.readFileSync(path.join(runDir, 'state.json'), 'utf-8');
  const runDirectories = fs.readdirSync(path.dirname(runDir)).sort();
  await assert.rejects(() => prepareFiling({ caseId, draft: { ...draft, team: '不得重新准备' } }), /已有项目编号.*禁止重新准备/);
  assert.equal(fs.readFileSync(pointerPath, 'utf-8'), pointer);
  assert.equal(fs.readFileSync(path.join(runDir, 'state.json'), 'utf-8'), state);
  assert.deepEqual(fs.readdirSync(path.dirname(runDir)).sort(), runDirectories);
  const after = await latestFiling(caseId);
  assert.equal(after?.fingerprint, before?.fingerprint);
  assert.equal(after?.nextStep, 'submit_case');
  assert.equal(after?.ids.project, 'TEST-FROZEN-PROJECT');
});

test('当事人匹配证明逐人生成，缺任一官方 ID 时不会把全局状态复制给所有人', async () => {
  const created = createNewCase({ caseName: '合成逐人证明案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: [{ name: '合成乙', aliases: [] }] });
  const draft = completeDraft('civil');
  draft.clientReference = '这段全局文字不得成为逐人证明';
  draft.opponents = [{ name: '合成乙', aliases: [] }];
  const result = await prepareFiling({ caseId: created.profile.caseId, draft });
  const clients = result.preparation?.clients as Array<{ official_id: string; match_status: string; reference: string }>;
  const opponents = result.preparation?.opponents as Array<{ official_id: string; match_status: string; reference: string }>;
  assert.equal(clients[0].match_status, 'matched');
  assert.equal(clients[0].reference, '合成逐人唯一检索并回读 SYNTHETIC-CLIENT-A');
  assert.equal(opponents[0].match_status, '');
  assert.equal(opponents[0].official_id, '');
  assert.equal(opponents[0].reference, '');
  assert.ok(result.gates.some((gate) => gate.label.includes('对方') && gate.label.includes('官方 ID')));
  assert.ok(!clients[0].reference.includes(draft.clientReference));
});

test('法援禁用是独立事实状态，不等同非法援；无真实禁用依据不能通过验证', async () => {
  const created = createNewCase({ caseName: '合成法援状态案', causeOfAction: '服务合同纠纷', ourParties: [{ name: '合成甲', aliases: [] }], opponentParties: [{ name: '合成乙', aliases: [] }] });
  const caseId = created.profile.caseId;
  const base = completeDraft('civil');
  const ordinary = await prepareFiling({ caseId, draft: { ...base, caseFlags: { ...base.caseFlags, legalAid: false, legalAidDisabledEvidence: '仅保留说明但未声明禁用' } } });
  assert.equal((ordinary.preparation?.case_flags as { legal_aid: unknown }).legal_aid, false, 'false 不因存在说明文字被自动变成禁用');
  const disabled = { ...base, caseFlags: { ...base.caseFlags, legalAid: 'disabled_verified' as unknown as FilingDraft['caseFlags']['legalAid'], legalAidDisabledEvidence: '合成官方页面提示：当前公益类型下法援控件禁用' } };
  const verified = await prepareFiling({ caseId, draft: disabled });
  assert.equal((verified.preparation?.case_flags as { legal_aid: unknown }).legal_aid, 'disabled_verified');
  assert.deepEqual(verified.gates, []);
  const withoutEvidence = await prepareFiling({ caseId, draft: { ...disabled, caseFlags: { ...disabled.caseFlags, legalAidDisabledEvidence: '' } } });
  assert.ok(withoutEvidence.gates.some((gate) => gate.label.includes('法援')));
  assert.throws(() => parseFilingDraft({ ...base, caseFlags: { ...base.caseFlags, legalAid: '否' } }), /是否法援/);
});
