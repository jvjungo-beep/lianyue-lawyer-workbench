import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-kinglex-'));
process.env.CASE_STORAGE_ROOT = root;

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
  filingStatus
} = await import('../kinglexService.js');
const { listCaseFileTree } = await import('../caseFiles.js');
const { listDocuments } = await import('../db.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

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
    lawyerIds: [],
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
  const xml = execFileSync('python3', ['-c', `import zipfile,sys;print(zipfile.ZipFile(sys.argv[1]).read('word/document.xml').decode('utf-8'))`, abs]).toString();
  assert.match(xml, /王生成/, '授权委托书应包含律师姓名');
  assert.match(xml, /实习律师/, '授权委托书应包含实习律师职务');
  assert.doesNotMatch(xml, /\{\{LAWYER/, '不得残留占位符');
});

test('金助理立案准备单与本地台账全链路（无网络）', async () => {
  const lawyer = createLawyer({ name: '赵主办', phone: '13800000004', title: '律师', isDefault: true });
  const created = createNewCase({
    caseName: '金助理准备单测试案',
    causeOfAction: '服务合同纠纷',
    ourParties: [{ name: '甲公司', aliases: [] }],
    opponentParties: [{ name: '乙公司', aliases: [] }]
  });
  const caseId = created.profile.caseId;

  const prep = await prepareFiling({ caseId });
  assert.equal(prep.ok, true, `准备单应成功：${prep.message || ''}`);
  assert.match(prep.fingerprint || '', /^[0-9a-f]{64}$/, '指纹应为 sha256 hex');
  assert.ok(prep.runDir && prep.runDir.includes(path.join(root, '.kinglex-runs')), 'runDir 必须位于 caseStorageRoot 私有目录');
  assert.ok((prep.gates?.length || 0) > 5, `台账 issues 应生成确认卡：${prep.gates?.length}`);
  assert.equal((prep.preparation?.case_title as string), '金助理准备单测试案');
  assert.equal((prep.preparation?.lead_lawyer as string), '赵主办');
  assert.equal((prep.preparation?.organization as string), '广东连越（深圳）律师事务所');
  assert.equal(((prep.preparation?.clients as Array<{ name: string }>) || [])[0]?.name, '甲公司');
  assert.equal(((prep.preparation?.opponents as Array<{ name: string }>) || [])[0]?.name, '乙公司');
  assert.equal((prep.preparation?.engagement_basis as string), '委托代理合同');

  // 未完成闸门前不得批准
  await assert.rejects(() => approveFiling(prep.runDir!, 'deadbeef'.padEnd(64, '0')), /批准失败/, '错误指纹必须被拒绝');

  // 全部闸门确认后重新生成准备单 → 应为 ready（0 issues）→ 批准
  const finalPrep = await prepareFiling({
    caseId,
    overrides: {
      applicant: '测试承办人',
      team: '测试团队',
      accept_date: '2026-11-29',
      category_path: ['民事', '合同纠纷', '服务合同纠纷'],
      scope_stages: ['一审'],
      clients: [{ name: '甲公司', match_status: 'matched', reference: '金助理客户档案已核对' }],
      opponents: [{ name: '乙公司', match_status: 'matched', reference: '金助理客户档案已核对' }],
      conflict: { status: 'cleared', checked_parties: ['甲公司', '乙公司'], reviewer: '测试承办人', evidence: '检索无冲突', checked_at: '2026-11-29' },
      duplicate: { status: 'checked_clear', evidence: '综合查询命中0条', existing_project_id: '' },
      group_case: { status: 'confirmed_not_group_case', confirmed_by: '测试承办人', confirmed_at: '2026-11-29', basis: '承办人本人确认' },
      form_review: { status: 'initial_reviewed', source: 'product_ui', checked_at: '2026-11-29', items: [] },
      approval_route: { status: 'confirm_after_save', summary: '', source: '' },
      other_roles: { business_supervisor: '测试主管', source_originator: '测试开拓人' },
      allocation_review: '已按实际表单核对',
      subject_amount: null,
      subject_amount_reason: '标的额待核对，由承办人在正式表单确认',
      case_flags: { foreign: false, public_interest: false, legal_aid: false, legal_aid_disabled_evidence: '' },
      fee: {
        mode: 'fixed',
        amount: 80000,
        risk_percent: null,
        unit: '',
        terms: '',
        payment_method: 'one_time',
        receivables: [{ category: '委托合同款', name: '律师费', amount: 80000, expected_date: '', condition: '按委托合同约定' }],
        plan_difference_reason: ''
      }
    }
  });
  assert.equal(finalPrep.ok, true);
  assert.deepEqual(finalPrep.gates, [], `全部确认后不应再有 issues：${JSON.stringify(finalPrep.gates)}`);

  // 批准 → begin → record → status 全链路（纯本地，不发任何网络请求）
  await approveFiling(finalPrep.runDir!, finalPrep.fingerprint!);
  await beginStep(finalPrep.runDir!, 'save_case');
  await recordStep({ runDir: finalPrep.runDir!, step: 'save_case', id: 'TEST_PROJECT_001', status: 'saved', source: 'product_ui', evidence: '合成测试回执' });

  // submit_case 之前必须登记最终表单核验与真实审批链（专线纪律）
  const { confirmFinalForm, confirmRoute } = await import('../kinglexService.js');
  await confirmFinalForm(finalPrep.runDir!, finalPrep.fingerprint!, '已在金助理真实表单核对必填项（合成测试）');
  await confirmRoute(finalPrep.runDir!, finalPrep.fingerprint!, '合成测试审批链：承办人→业务主管→风控');
  await beginStep(finalPrep.runDir!, 'submit_case');
  await recordStep({ runDir: finalPrep.runDir!, step: 'submit_case', id: 'TEST_FLOW_001', status: 'pending', relatedId: 'TEST_PROJECT_001', source: 'product_ui', evidence: '合成测试回执' });

  const state = await filingStatus(finalPrep.runDir!);
  assert.equal(state.next_step, 'verify', `登记后下一步应为 verify：${state.next_step}`);

  deleteLawyer(lawyer.id);
});
