import { syncFileCleanup } from '../syncFileCleanup.js';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { makeFilingDraft, resolveFilingFee } from '@litigation/shared';
import type { RetainerGenerationRequest } from '../retainerService.js';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-v070-'));
process.env.CASE_STORAGE_ROOT = root;
process.env.KINGLEX_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-retainer-v070-private-'));

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { createLawyer, resolveLawyersByIds } = await import('../lawyerService.js');
const { generateRetainerDocuments, generateAgentRetainerDocuments, registerGeneratedDocs, resolveRetainerTarget, RetainerInputError } = await import('../retainerService.js');
const { generateRetainer342Documents } = await import('../retainer342Service.js');
const { listTemplateGenerationRecords } = await import('../templateRegistry.js');
const { getDb, listDocuments, updateCaseRootPath } = await import('../db.js');

const lawyerA = createLawyer({ name: '合成甲律师', phone: '13800000101', title: '律师', isDefault: true });
const lawyerB = createLawyer({ name: '合成乙实习', phone: '13800000102', title: '实习律师' });
const lawyerC = createLawyer({ name: '合成丙律师', phone: '13800000103', title: '律师' });
let caseSequence = 0;
const temporaryDirs: string[] = [];

function newCase(category: 'civil' | 'criminal' | 'retainer' = 'civil') {
  caseSequence += 1;
  return createNewCase({
    caseName: `合成v070委托文书${caseSequence}`,
    businessCategory: category,
    causeOfAction: category === 'criminal' ? '盗窃罪' : '买卖合同纠纷',
    stage: '一审',
    ourParties: [{ name: '合成委托方', aliases: [] }],
    opponentParties: category === 'civil' ? [{ name: '合成相对方', aliases: [] }] : []
  });
}

function civilRequest(caseId: string): RetainerGenerationRequest {
  return {
    caseId,
    lawyerIds: [lawyerA.id],
    caseType: 'civil',
    partyType: 'individual',
    feeType: 'fixed',
    feeAmount: '80000',
    upfrontFee: '',
    riskRate: '',
    plaintiff: '合成甲',
    defendant: '合成乙',
    cause: '买卖合同纠纷',
    feeDesc: '80000元',
    stage: '一审',
    court: '合成市合成区人民法院'
  };
}

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
  if (process.env.KINGLEX_DATA_ROOT) await removeTempDir(process.env.KINGLEX_DATA_ROOT);
  for (const dir of temporaryDirs) await removeTempDir(dir);
});

function filingInput() {
  return {
    applicant: '合成承办', leadLawyer: '合成承办', category: 'civil' as const, caseTitle: '合成案', causeOfAction: '买卖合同纠纷',
    stage: '一审', position: 'plaintiff' as const, attorney: '合成承办', team: '', acceptDate: '', categoryPath: '', scopeStages: '一审',
    businessSupervisor: '', sourceOriginator: '', allocationReview: '', proxyPermission: 'general' as const,
    subjectAmount: '0', subjectAmountReason: '', feeMode: 'fixed' as const, feeAmount: '1', upfrontFee: '', riskRate: '',
    paymentMethod: 'one_time' as const, receivableCondition: '', feePlans: [], planDifferenceReason: '', foreign: false,
    publicInterest: false, publicInterestKind: 'non_public' as const, legalAid: false as boolean | 'disabled_verified', legalAidDisabledEvidence: '',
    clients: [{ name: '合成甲', aliases: [], officialId: 'SYNTHETIC-OFFICIAL-1', matchEvidence: '合成官方逐人回读' }],
    opponents: [{ name: '合成乙', aliases: [] }], noOpponentReason: '', clientMatch: '' as const, clientReference: '',
    conflictCleared: false, conflictEvidence: '', duplicateOutcome: 'unchecked' as const, duplicateEvidence: '', existingProjectId: '',
    groupConfirmed: false, formReviewed: false, reviewer: '', localDate: '', testNote: '仅合成测试'
  };
}

test('共享费用校验：律师费必须大于零、标的额可为零、风险比例严格十进制', () => {
  assert.equal(resolveFilingFee({ feeMode: 'fixed', feeAmount: '0.01', upfrontFee: '', riskRate: '' }).feeAmountCents, 1);
  assert.equal(resolveFilingFee({ feeMode: 'fixed', feeAmount: '90071992547409.87', upfrontFee: '', riskRate: '' }).feeDesc, '90071992547409.87元');
  assert.throws(() => resolveFilingFee({ feeMode: 'fixed', feeAmount: '0', upfrontFee: '', riskRate: '' }), /必须大于 0/);
  assert.throws(() => resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: '0', riskRate: '5' }), /必须大于 0/);
  for (const riskRate of ['1e1', '0x10', '5%风险', '1.234', 'NaN', 'Infinity', '5  %']) {
    assert.throws(
      () => resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: '30000', riskRate }),
      /风险比例/,
      riskRate
    );
  }
  assert.equal(resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: '30000', riskRate: '12.34%' }).riskPercent, 12.34);
  assert.equal(resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: '30000', riskRate: '100' }).riskPercent, 100);
  assert.equal(makeFilingDraft(filingInput()).subjectAmountCents, 0, '不得把律师费正数规则误用到标的额');
});

test('共享法援三态须有真实禁用依据，旧布尔输入兼容，当事人官方匹配字段不丢失', () => {
  assert.throws(
    () => makeFilingDraft({ ...filingInput(), legalAid: 'disabled_verified', legalAidDisabledEvidence: '' }),
    /真实页面禁用依据/
  );
  const disabled = makeFilingDraft({ ...filingInput(), legalAid: 'disabled_verified', legalAidDisabledEvidence: '合成页面 aria-disabled=true' });
  assert.equal(disabled.caseFlags.legalAid, 'disabled_verified');
  assert.equal(disabled.clients[0].officialId, 'SYNTHETIC-OFFICIAL-1');
  assert.equal(disabled.clients[0].matchEvidence, '合成官方逐人回读');
  const legacy = makeFilingDraft({ ...filingInput(), legalAid: false, legalAidDisabledEvidence: '合成旧调用依据' });
  assert.equal(legacy.caseFlags.legalAid, false, '旧 false + 依据保持原运行时形状，不在共享层擅自改事实');
  assert.equal(legacy.caseFlags.legalAidDisabledEvidence, '合成旧调用依据');
});

test('律师解析：空 IDs 不回退，去重保序，超过两名/不存在/非法职务均明确报错', async () => {
  assert.deepEqual(resolveLawyersByIds([]), []);
  assert.deepEqual(resolveLawyersByIds([lawyerA.id, lawyerA.id, lawyerB.id]).map((lawyer) => lawyer.name), ['合成甲律师', '合成乙实习']);
  assert.throws(() => resolveLawyersByIds([lawyerA.id, lawyerB.id, lawyerC.id]), /最多选择两名/);
  assert.throws(() => resolveLawyersByIds(['lawyer_synthetic_missing']), /不在名册中/);
  assert.throws(() => createLawyer({ name: '合成非法职务', title: '合伙人' }), /职务只能是律师或实习律师/);

  getDb().prepare('UPDATE lawyers SET title = ? WHERE id = ?').run('合伙人', lawyerC.id);
  assert.throws(() => resolveLawyersByIds([lawyerC.id]), /职务非法/);
  getDb().prepare('UPDATE lawyers SET title = ? WHERE id = ?').run('律师', lawyerC.id);

  const created = newCase();
  await assert.rejects(() => generateRetainerDocuments({ ...civilRequest(created.profile.caseId), lawyerIds: [] }), /不会回退到名册第一人/);
});

test('服务端拒绝虚构事实：刑事当事人/罪名、民事对方/案由/主体类型及常法期限均不可默认', async () => {
  const created = newCase();
  const base = civilRequest(created.profile.caseId);
  await assert.rejects(() => generateRetainerDocuments({ ...base, cause: '' }), /民事案由/);
  await assert.rejects(() => generateRetainerDocuments({ ...base, defendant: '' }), /对方当事人/);
  await assert.rejects(() => generateRetainerDocuments({ ...base, defendant: '对方当事人' }), /真实名称/);
  await assert.rejects(() => generateRetainerDocuments({ ...base, partyType: undefined }), /主体类型必须明确/);

  const criminal: RetainerGenerationRequest = {
    ...base, caseType: 'criminal', partyType: undefined, plaintiff: '合成委托人家属', defendant: '合成嫌疑人',
    cause: undefined, crime: '盗窃', feeAmount: '50000', feeDesc: '50000元', stage: '侦查、一审'
  };
  await assert.rejects(() => generateRetainerDocuments({ ...criminal, defendant: '' }), /犯罪嫌疑人/);
  await assert.rejects(() => generateRetainerDocuments({ ...criminal, defendant: criminal.plaintiff }), /不能默认等同于委托人/);
  for (const crime of ['', '案件', '案件罪', '罪名']) {
    await assert.rejects(() => generateRetainerDocuments({ ...criminal, crime }), /罪名/);
  }

  const counsel: RetainerGenerationRequest = {
    ...base, caseType: 'legal_counsel', partyType: undefined, plaintiff: '合成顾问有限公司', defendant: undefined, cause: undefined,
    counselStartDate: '2026-01-01', counselEndDate: '2026-06-30', counselTerm: ''
  };
  await assert.rejects(() => generateRetainerDocuments(counsel), /不默认壹年/);
  assert.equal(listDocuments(created.profile.caseId).length, 0, '所有校验失败均不得产生索引');
});

test('刑事本人委托：凭明确“本人”关系放行，关系不明时以输入错误拒绝', async () => {
  const created = newCase();
  const self: RetainerGenerationRequest = {
    ...civilRequest(created.profile.caseId), caseType: 'criminal', partyType: undefined,
    plaintiff: '合成嫌疑人', defendant: '合成嫌疑人', cause: undefined, crime: '诈骗',
    feeAmount: '50000', feeDesc: '50000元', stage: '侦查', clientRelationship: '本人'
  };
  const generated = await generateRetainerDocuments(self);
  assert.equal(generated.success, true, JSON.stringify(generated.errors));
  assert.ok(generated.files.length > 0);

  const error = await generateRetainerDocuments({ ...self, clientRelationship: '父子' }).then(
    () => null,
    (caught) => caught
  );
  assert.ok(error instanceof RetainerInputError, '同名且无本人关系必须归为输入校验错误（HTTP 400）');
  assert.match((error as Error).message, /如确为本人委托/);
});

test('六分支真实生成：民事个人/组织 × 固定/半风险、刑事、常法；逐份核对单双律师与占位符', async () => {
  const branches: Array<{ request: RetainerGenerationRequest; count: number; category: 'civil' | 'criminal' | 'retainer'; term?: string }> = [
    { category: 'civil', count: 5, request: civilRequest('') },
    { category: 'civil', count: 5, request: { ...civilRequest(''), feeType: 'semi-risk', feeAmount: undefined, upfrontFee: '30000', riskRate: '12.50%', feeDesc: '前期30000元，按执行回款12.50%' } },
    { category: 'civil', count: 6, request: { ...civilRequest(''), partyType: 'organization', plaintiff: '合成甲科技有限公司', feeAmount: '80000', feeDesc: '8万元', legalRep: '合成法定代表人', legalRepPosition: '执行董事' } },
    { category: 'civil', count: 6, request: { ...civilRequest(''), partyType: 'organization', plaintiff: '合成甲科技有限公司', feeType: 'semi-risk', feeAmount: undefined, upfrontFee: '3万元', riskRate: '5%', feeDesc: '前期3万元加回款5%', legalRep: '合成法定代表人', legalRepPosition: '执行董事' } },
    { category: 'criminal', count: 4, request: { ...civilRequest(''), caseType: 'criminal', partyType: undefined, plaintiff: '合成委托人家属', defendant: '合成嫌疑人', cause: undefined, crime: '盗窃', feeAmount: '50000', feeDesc: '50000元', detention: '合成看守所', clientRelationship: '父子' } },
    { category: 'retainer', count: 1, request: { ...civilRequest(''), caseType: 'legal_counsel', partyType: undefined, plaintiff: '合成顾问有限公司', defendant: undefined, cause: undefined, counselStartDate: '2026-01-01', counselEndDate: '2026-06-30', counselTerm: '六个月' }, term: '六个月' }
  ];

  for (const branch of branches) {
    for (const lawyerIds of [[lawyerA.id], [lawyerA.id, lawyerB.id]]) {
      const created = newCase(branch.category);
      const result = await generateRetainerDocuments({ ...branch.request, caseId: created.profile.caseId, lawyerIds });
      assert.equal(result.success, true, `${branch.category}：${result.errors.join('；')}`);
      assert.equal(result.files.length, branch.count);
      assert.equal(listDocuments(created.profile.caseId).length, branch.count);
      assert.doesNotMatch(result.pendingItems.join('\n'), /律师2/, '一名合法律师不应无条件要求第二名律师');
      const contract = result.files.find((file) => file.kind.includes('contract'));
      assert.ok(contract, '每个分支都有合同');
      const texts = await Promise.all(result.files.map(async (file) => {
        const text = (await mammoth.extractRawText({ path: path.join(created.rootPath, file.relPath) })).value;
        assert.doesNotMatch(text, /\{\{[^{}]+\}\}/, `${file.fileName} 不得残留模板占位符`);
        return text;
      }));
      const contractText = texts[result.files.indexOf(contract)];
      const combined = texts.join('\n');
      assert.ok(contractText.includes(branch.request.plaintiff), '合同必须使用真实委托方');
      const branchLabel = `${branch.request.caseType}/${branch.request.partyType || '-'}/${branch.request.feeType || 'fixed'}/律师${lawyerIds.length}`;
      assert.ok(combined.includes(lawyerA.name), `${branchLabel} 缺少律师1姓名`);
      if (branch.request.caseType !== 'legal_counsel') {
        assert.ok(combined.includes(lawyerA.phone), `${branchLabel} 缺少律师1电话`);
      }
      if (lawyerIds.length === 2) {
        assert.ok(combined.includes(lawyerB.name), `${branchLabel} 缺少律师2姓名`);
        // 常法模板仅声明 LAWYER_TEAM，不含电话槽位；其他分支必须保留电话。
        if (branch.request.caseType !== 'legal_counsel') {
          assert.ok(combined.includes(lawyerB.phone), `${branchLabel} 缺少律师2电话`);
        }
      } else {
        assert.ok(!combined.includes(lawyerB.name), '单律师文书不得混入律师2');
      }
      if (branch.request.caseType === 'criminal') {
        assert.ok(contractText.includes('合成嫌疑人'));
        assert.ok(contractText.includes('盗窃罪'));
        assert.ok(!contractText.includes('案件罪'));
      }
      if (branch.term) assert.ok(contractText.includes(branch.term), '常法期限必须使用明确输入而非默认壹年');
      if (branch.request.feeType === 'semi-risk') {
        const expectedRate = branch.request.riskRate === '12.50%' ? '12.5%' : '5%';
        assert.ok(contractText.includes(expectedRate), '风险比例应来自结构化字段');
      }
    }
  }
});

test('费用描述与结构化金额/比例矛盾、字段混传、零金额与旧风险猜值均被拒绝', async () => {
  const created = newCase();
  const base = civilRequest(created.profile.caseId);
  await assert.rejects(() => generateRetainerDocuments({ ...base, feeDesc: '90000元' }), /费用描述.*矛盾/);
  await assert.rejects(() => generateRetainerDocuments({ ...base, upfrontFee: '1' }), /互斥/);
  await assert.rejects(() => generateRetainerDocuments({ ...base, feeAmount: '0', feeDesc: '0元' }), /必须大于 0/);

  const risk: RetainerGenerationRequest = {
    ...base, feeType: 'semi-risk', feeAmount: undefined, upfrontFee: '30000', riskRate: '5%', feeDesc: ''
  };
  await assert.rejects(() => generateRetainerDocuments({ ...risk, feeAmount: '80000' }), /互斥/);
  await assert.rejects(
    () => generateRetainerDocuments({ ...risk, upfrontFee: '', feeDesc: '前期3万元加回款5%' }),
    /不能从费用描述猜回/
  );
  for (const riskRate of ['1e1', '0x10', '5%风险', '1.234', '0', '100.01']) {
    await assert.rejects(() => generateRetainerDocuments({ ...risk, riskRate }), /风险比例/);
  }
  await assert.rejects(
    () => generateRetainerDocuments({ ...risk, feeDesc: '前期4万元加回款5%' }),
    /费用描述/
  );

  // 旧固定调用仅传 feeDesc 仍兼容；新 feeAmount 与 feeDesc 同义不同写法也兼容。
  const legacy = newCase();
  const oldFixed = await generateRetainerDocuments({ ...civilRequest(legacy.profile.caseId), feeAmount: undefined, feeDesc: '8万元' });
  assert.equal(oldFixed.success, true, oldFixed.errors.join('；'));
});

test('案件根目录按案内登记 relPath=文件名，案外目录仍不登记', async () => {
  const rootCase = newCase();
  const rootResult = await generateRetainerDocuments({ ...civilRequest(rootCase.profile.caseId), targetDir: rootCase.rootPath });
  assert.equal(rootResult.success, true, rootResult.errors.join('；'));
  assert.equal(rootResult.batchDirRelPath, '');
  assert.equal(rootResult.files.length, 5);
  assert.ok(rootResult.files.every((file) => file.relPath === file.fileName && !file.relPath.includes('/')));
  assert.deepEqual(listDocuments(rootCase.profile.caseId).map((doc) => doc.relPath).sort(), rootResult.files.map((file) => file.fileName).sort());

  const outsideCase = newCase();
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-v070-outside-'));
  temporaryDirs.push(outsideDir);
  const outsideResult = await generateRetainerDocuments({ ...civilRequest(outsideCase.profile.caseId), targetDir: outsideDir });
  assert.equal(outsideResult.success, true, outsideResult.errors.join('；'));
  assert.equal(outsideResult.batchDirRelPath, fs.realpathSync(outsideDir));
  assert.ok(outsideResult.files.every((file) => file.relPath === ''));
  assert.equal(listDocuments(outsideCase.profile.caseId).length, 0);
  assert.ok(outsideResult.files.every((file) => fs.existsSync(path.join(outsideDir, file.fileName))));
});

test('相对保存路径在任何目录创建或文书生成前被拒绝', async () => {
  const created = newCase();
  const relativeTarget = path.join('__retainer_relative_reject__', `${Date.now()}-${created.profile.caseId}`);
  const unexpectedTarget = path.resolve(relativeTarget);
  assert.equal(fs.existsSync(unexpectedTarget), false, '合成目标在测试前不得存在');
  await assert.rejects(
    () => generateRetainerDocuments({ ...civilRequest(created.profile.caseId), targetDir: relativeTarget }),
    (error) => error instanceof RetainerInputError && /绝对目录路径/.test(error.message)
  );
  assert.equal(fs.existsSync(unexpectedTarget), false, '相对路径不得落入服务进程目录或仓库');
  assert.equal(listDocuments(created.profile.caseId).length, 0);
});

test('重复与并发生成使用排他发布和同名后缀，不覆盖且索引完整', async () => {
  const created = newCase();
  const request = civilRequest(created.profile.caseId);
  const first = await generateRetainerDocuments(request);
  const second = await generateRetainerDocuments(request);
  const [third, fourth] = await Promise.all([generateRetainerDocuments(request), generateRetainerDocuments(request)]);
  for (const result of [first, second, third, fourth]) assert.equal(result.success, true, result.errors.join('；'));
  const results = [first, second, third, fourth].flatMap((result) => result.files);
  assert.equal(results.length, 20);
  assert.equal(new Set(results.map((file) => file.fileName)).size, 20);
  assert.ok(results.some((file) => file.fileName.includes('（2）')));
  assert.ok(results.some((file) => file.fileName.includes('（4）')));
  assert.equal(listDocuments(created.profile.caseId).length, 20);
  for (const file of results) assert.ok(fs.existsSync(path.join(created.rootPath, file.relPath)), file.relPath);
});

test('两版等待生成期间换绑案件或原地替换实目录，均不向新目录投递或留下索引、留痕', async () => {
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const change of ['binding', 'inside', 'outside']) {
      const { profile: { caseId }, rootPath } = newCase();
      const targetDir = fs.mkdtempSync(path.join(change === 'outside' ? root : rootPath, 'selected-'));
      const moved = targetDir + '-original';
      const pending = generate({ ...civilRequest(caseId), targetDir, documentKinds: ['law_firm_letter'] });
      if (change === 'binding') {
        updateCaseRootPath(caseId, fs.mkdtempSync(path.join(root, 'new-root-')));
      } else {
        fs.renameSync(targetDir, moved);
        fs.mkdirSync(targetDir);
      }
      await assert.rejects(pending, /目录已变更.*重新选择/);
      assert.deepEqual(fs.readdirSync(targetDir), []);
      if (change !== 'binding') assert.deepEqual(fs.readdirSync(moved), []);
      assert.deepEqual(listDocuments(caseId), []);
      assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), []);
    }
  }
});

test('第一件登记后原目录被移走，第二件停止投递，回滚索引并提示核对未能撤回的文件', () => {
  const { rootPath, profile: { caseId } } = newCase();
  const dir = fs.mkdtempSync(path.join(rootPath, 'batch-'));
  const target = resolveRetainerTarget(caseId, rootPath, dir);
  const source = path.join(root, 'synthetic-batch');
  fs.writeFileSync(source, '本批');
  const files = { '第一件.docx': source, '第二件.docx': source };
  const check = target.checkTarget;
  target.checkTarget = () => {
    if (listDocuments(caseId).length === 1) {
      assert.equal(listDocuments(caseId).length, 1);
      fs.renameSync(dir, dir + '-moved');
      fs.mkdirSync(dir);
    }
    check();
  };
  assert.throws(() => registerGeneratedDocs(target, { success: true, files }), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /无法确认全部回滚.*第一件.*目录已变更/);
    assert.match(error.message, /原案.*残留.*第一件/);
    assert.match(error.message, /不要按旧路径清理/);
    return true;
  });
  assert.deepEqual(listDocuments(caseId), []);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(fs.readdirSync(dir + '-moved'), ['第一件.docx']);
});

test('同目录隐藏文件刷盘后排他发布，中途失败会回滚本批文件和索引', async (t) => {
  const created = newCase();
  const flush = fs.fsyncSync.bind(fs);
  const link = fs.linkSync.bind(fs);
  const flushed = new Set<number>();
  let publishes = 0;
  t.mock.method(fs, 'fsyncSync', (fd: number) => {
    flush(fd);
    flushed.add(fs.fstatSync(fd).ino);
  });
  t.mock.method(fs, 'linkSync', (source: fs.PathLike, destination: fs.PathLike) => {
    if (String(destination).endsWith('.docx')) {
      assert.equal(path.dirname(String(source)), path.dirname(String(destination)));
      assert.match(path.basename(String(source)), /^\..+\.tmp$/);
      assert.ok(flushed.has(fs.statSync(source).ino));
      assert.equal(fs.existsSync(destination), false);
      publishes++;
      if (publishes === 2) throw Object.assign(new Error('合成第二次发布失败'), { code: 'EIO' });
    }
    link(source, destination);
  });

  await assert.rejects(() => generateRetainerDocuments(civilRequest(created.profile.caseId)), /本批新增文件与索引已回滚/);
  assert.equal(publishes, 2);
  assert.equal(listDocuments(created.profile.caseId).length, 0);
  const target = path.join(created.rootPath, '01_基础信息与代理手续', '01_委托合同与授权委托书');
  assert.deepEqual(fs.readdirSync(target).filter((name) => /\.(docx|tmp)$/.test(name)), []);
});

test('发布后清理失败提示核对实际目标，只回滚本批可确认的文件和索引', (t) => {
  const { rootPath, profile } = newCase();
  const target = (name: string) => path.join(rootPath, name);
  const source = path.join(root, 'synthetic-source');
  const replacement = path.join(root, 'synthetic-replacement');
  fs.writeFileSync(source, '本批');
  fs.writeFileSync(replacement, '其他同名稿');
  fs.writeFileSync(target('所函.docx'), '原稿');
  const unlink = syncFileCleanup.unlinkSync;
  let injected = false, claimed = '';
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (path.basename(String(from)).startsWith('.所函（2）.docx.')) claimed = String(to);
    rename(from, to);
  });
  t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof unlink>) => {
    const [file] = args;
    if (!injected && String(file) === claimed) {
      injected = true;
      assert.ok(fs.existsSync(target('所函（2）.docx')));
      assert.equal(fs.statSync(claimed).ino, fs.statSync(target('所函（2）.docx')).ino);
      // 模拟同名替换和原地编辑，只有未改动的证明仍可回滚。
      fs.renameSync(replacement, target('清单.docx'));
      fs.writeFileSync(target('委托.docx'), '已编辑的稿件');
      throw Object.assign(new Error('合成清理失败'), { code: 'EBUSY' });
    }
    unlink(...args);
  });
  const files = { '清单.docx': source, '委托.docx': source, '证明.docx': source, '所函.docx': source };
  const destination = resolveRetainerTarget(profile.caseId, rootPath, rootPath);
  assert.throws(() => registerGeneratedDocs(destination, { success: true, files }), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /核对保存目录/);
    assert.ok(error.message.includes(rootPath) && error.message.includes('所函（2）.docx'));
    assert.ok(error.message.includes('清单.docx') && error.message.includes('合成清理失败'));
    assert.doesNotMatch(error.message, /本批新增文件与索引已回滚/);
    return true;
  });
  assert.equal(injected, true);
  assert.equal(listDocuments(profile.caseId).length, 0);
  assert.equal(fs.existsSync(target('证明.docx')), false);
  assert.equal(fs.readFileSync(target('清单.docx'), 'utf8'), '其他同名稿');
  assert.equal(fs.readFileSync(target('委托.docx'), 'utf8'), '已编辑的稿件');
  assert.equal(fs.readFileSync(target('所函.docx'), 'utf8'), '原稿');
  assert.equal(fs.readFileSync(target('所函（2）.docx'), 'utf8'), '本批');
});

test('案外交付按 NFC 避让同名，目标失联时不重建目录', () => {
  const { profile, rootPath } = newCase();
  const dir = fs.mkdtempSync(path.join(root, 'synthetic-delivery-'));
  const source = path.join(dir, 'source');
  const existing = path.join(dir, '合成é.docx');
  fs.writeFileSync(source, 'new');
  fs.writeFileSync(existing, 'old');
  const result = { success: true, files: { '合成e\u0301.docx': source } };
  const [file] = registerGeneratedDocs(resolveRetainerTarget(profile.caseId, rootPath, dir), result);
  assert.equal(file.fileName, '合成é（2）.docx');
  assert.equal(fs.readFileSync(existing, 'utf8'), 'old');
  assert.equal(fs.readFileSync(path.join(dir, file.fileName), 'utf8'), 'new');
  const absent = path.join(dir, 'absent');
  fs.mkdirSync(absent);
  const original = resolveRetainerTarget(profile.caseId, rootPath, absent);
  fs.renameSync(absent, absent + '-moved');
  assert.throws(() => registerGeneratedDocs(original, result), /保存失败/);
  assert.equal(fs.existsSync(absent), false);
});

test('多当事人名称不丢失，Agent 可按名册唯一律师生成指定单份文书', async () => {
  const multiple = newCase();
  const multiResult = await generateRetainerDocuments({
    ...civilRequest(multiple.profile.caseId), plaintiff: '合成甲、合成丙', defendant: '合成乙；合成丁'
  });
  const multiContract = multiResult.files.find((file) => file.kind.includes('contract'));
  assert.ok(multiContract);
  const multiText = (await mammoth.extractRawText({ path: path.join(multiple.rootPath, multiContract.relPath) })).value;
  for (const name of ['合成甲', '合成丙', '合成乙', '合成丁']) assert.ok(multiText.includes(name), `多人合同遗漏 ${name}`);

  const agentCase = newCase();
  const agentResult = await generateAgentRetainerDocuments(agentCase.profile.caseId, {
    caseType: 'civil', lawyerNames: [lawyerA.name], documentKinds: ['law_firm_letter'],
    partyType: 'individual', feeType: 'fixed', plaintiff: '合成甲', defendant: '合成乙',
    cause: '买卖合同纠纷', stage: '一审', court: '合成市合成区人民法院'
  });
  assert.deepEqual(agentResult.files.map(({ kind }) => kind), ['law_firm_letter']);
  assert.match(agentResult.files[0].downloadUrl || '', /^\/api\/documents\/doc_\w+\/raw\?download=1$/);
  const agentText = (await mammoth.extractRawText({ path: path.join(agentCase.rootPath, agentResult.files[0].relPath) })).value;
  assert.match(agentText, /合成市合成区人民法院：/);
  assert.ok(agentText.includes(lawyerA.name));
});

test('按种类生成单份 Word，保留正文字符与日期，返回下载入口和本文件的待补项', async () => {
  const created = newCase('retainer');
  const result = await generateRetainerDocuments({
    ...civilRequest(created.profile.caseId), caseType: 'legal_counsel', plaintiff: 'A&B/仿真顾问有限公司', stage: '',
    counselStartDate: '2027/01/01', counselEndDate: '2027/06/30', counselTerm: '六个月',
    documentKinds: ['legal_counsel_contract']
  });
  assert.deepEqual(result.files.map(({ kind }) => kind), ['legal_counsel_contract']);
  const [file] = result.files;
  assert.match(file.downloadUrl || '', /^\/api\/documents\/doc_\w+\/raw\?download=1$/);
  const { value } = await mammoth.extractRawText({ path: path.join(created.rootPath, file.relPath) });
  assert.match(value, /A&B\/仿真顾问有限公司/);
  assert.match(value, /2027年1月1日起至2027年6月30日止/);
  await assert.rejects(
    () => generateRetainerDocuments({ ...civilRequest(created.profile.caseId), documentKinds: ['meeting_letter'] }),
    (error) => error instanceof RetainerInputError && /文书种类/.test(error.message)
  );
  assert.equal(listDocuments(created.profile.caseId).length, 1);
});

test('案件资料的办案机关用于单份所函，费用可省略', async () => {
  const created = createNewCase({ caseName: '仿真所函案', court: '仿真区人民法院' });
  const base = civilRequest(created.profile.caseId);
  const result = await generateRetainerDocuments({
    ...base, court: undefined, feeDesc: '', feeAmount: undefined, documentKinds: ['law_firm_letter']
  });
  assert.deepEqual(result.files.map(({ kind }) => kind), ['law_firm_letter']);
  const { value } = await mammoth.extractRawText({ path: path.join(created.rootPath, result.files[0].relPath) });
  assert.match(value, /仿真区人民法院：/);
  assert.match(value, /贵院受理/);
  assert.deepEqual(result.pendingItems, []);
  await assert.rejects(() => generateRetainerDocuments({
    ...base, court: '', feeDesc: '', feeAmount: undefined, documentKinds: ['law_firm_letter']
  }), /办案机关/);
});

test('M5-27 选案后两案换址，直调与 Agent 不错投，重绑后旧自选仍拒绝，新默认可用', async () => {
  const { checkRetainerTarget } = await import('../retainerService.js');
  const a = newCase(), b = newCase();
  const caseId = a.profile.caseId;
  const req = { ...civilRequest(caseId), documentKinds: ['law_firm_letter' as const] };
  const moved = a.rootPath + '-已迁';
  const targetDir = path.join(a.rootPath, '自选');
  for (const base of [a, b]) fs.mkdirSync(path.join(base.rootPath, '自选'));
  const old = checkRetainerTarget(caseId, targetDir).target;
  fs.renameSync(a.rootPath, moved);
  fs.renameSync(b.rootPath, a.rootPath);
  const conflict = { statusCode: 409, code: 'CASE_DIRECTORY_CONFLICT' };
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    await assert.rejects(generate(req), conflict);
    await assert.rejects(generate({ ...req, targetDir }), conflict);
  }
  await assert.rejects(generateAgentRetainerDocuments(caseId, { ...req, lawyerNames: [lawyerA.name] }), conflict);
  updateCaseRootPath(caseId, moved);
  updateCaseRootPath(b.profile.caseId, a.rootPath);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    await assert.rejects(generate({ ...req, ...old }), conflict);
    await assert.rejects(generate({ ...req, targetDir }), conflict);
  }
  assert.deepEqual(listDocuments(caseId), []);
  assert.deepEqual(listTemplateGenerationRecords(caseId, moved), []);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    const out = await generate(req);
    assert.ok(fs.existsSync(path.join(moved, out.files[0].relPath)));
  }
  assert.deepEqual(fs.readdirSync(targetDir), []);
  assert.deepEqual(listDocuments(b.profile.caseId), []);
  assert.equal(listDocuments(caseId).length, 2);
});

test('M5-38 无 PATCH、异步生成中及逐件登记时仍核对本次依赖，保留另一窗写入', async () => {
  const { updateCaseProfile } = await import('../caseManager.js');
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    const { rootPath, profile } = newCase();
    const id = profile.caseId;
    const request = { ...civilRequest(id), expectedProfile: { court: profile.court } };
    const job = generate(request);
    updateCaseProfile(id, { court: '合成另窗法院' });
    await assert.rejects(job, { code: 'CASE_PROFILE_CONFLICT', fields: ['court'], statusCode: 409 });
    await assert.rejects(generate(request), { code: 'CASE_PROFILE_CONFLICT', fields: ['court'], statusCode: 409 });
    const target = resolveRetainerTarget(id, rootPath, rootPath);
    const check = target.checkTarget;
    const source = path.join(root, '合成暂停-' + id);
    fs.writeFileSync(source, '合成');
    target.checkTarget = () => {
      if (listDocuments(id).length === 1) updateCaseProfile(id, { court: '合成后窗法院' });
      check();
    };
    assert.throws(() => registerGeneratedDocs(target, { success: true, files: { '甲.docx': source, '乙.docx': source } }),
      { code: 'CASE_PROFILE_CONFLICT', fields: ['court'], statusCode: 409 });
    assert.equal((await import('../db.js')).getCaseRow(id)?.profile.court, '合成后窗法院');
    assert.deepEqual(listDocuments(id), []);
    assert.deepEqual(listTemplateGenerationRecords(id, rootPath), []);
    assert.equal(fs.readdirSync(rootPath, { recursive: true }).some((name) => String(name).endsWith('.docx')), false);
  }
});

test('M5-38 异步出件或分批登记时旧档独改，保留已确认的保存和外部字节', async () => {
  const { updateCaseProfile } = await import('../caseManager.js');
  const { legacyProfilePath, portableMetadataPath } = await import('../casePortableMetadata.js');
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    const { rootPath, profile: { caseId } } = newCase();
    const court = '已确认法院';
    updateCaseProfile(caseId, { court });
    const meta = portableMetadataPath(rootPath), old = legacyProfilePath(rootPath);
    const saved = fs.readFileSync(meta, 'utf8'), initial = fs.readFileSync(old, 'utf8');
    const changed = JSON.stringify({ ...JSON.parse(initial), court: '另一窗口改法院', notes: '保留旧档备注' });
    const conflict = { code: 'CASE_PROFILE_CONFLICT', fields: ['court'], statusCode: 409 };
    const request = { ...civilRequest(caseId), court, expectedProfile: { court } };
    const job = generate(request);
    fs.writeFileSync(old, changed);
    await assert.rejects(job, conflict);
    assert.equal(fs.readFileSync(old, 'utf8'), changed);
    fs.writeFileSync(old, initial);
    const target = resolveRetainerTarget(caseId, rootPath, rootPath);
    const check = target.checkTarget;
    target.checkTarget = () => {
      if (listDocuments(caseId).length === 1) fs.writeFileSync(old, changed);
      check();
    };
    const source = path.join(root, '旧档-' + caseId);
    fs.writeFileSync(source, '合成');
    assert.throws(() => registerGeneratedDocs(target, { success: true, files: { '甲.docx': source, '乙.docx': source } }), conflict);
    assert.equal(fs.readFileSync(meta, 'utf8'), saved);
    assert.equal(fs.readFileSync(old, 'utf8'), changed);
    assert.deepEqual(listDocuments(caseId), []);
    assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), []);
    assert.equal(fs.readdirSync(rootPath, { recursive: true }).some(name => String(name).endsWith('.docx')), false);
  }
});

test('M5-33 两版留痕复用已登记的实际摘要，登记后不再读取成品', async (t) => {
  const { createHash } = await import('node:crypto');
  const read = fs.readFileSync.bind(fs);
  let extraReads = 0;
  let current: ReturnType<typeof newCase>;
  t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof read>) => {
    const file = args[0];
    if (typeof file === 'string' && current && file.endsWith('.docx') &&
        listDocuments(current.profile.caseId).some((doc) => path.join(current.rootPath, doc.relPath) === file)) {
      extraReads++;
      throw new Error('合成登记后读盘失败');
    }
    return read(...args);
  });
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    current = newCase();
    const { profile: { caseId }, rootPath } = current;
    const result = await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] });
    const [file] = result.files;
    const expected = createHash('sha256').update(read(path.join(rootPath, file.relPath))).digest('hex');
    assert.equal(listDocuments(caseId)[0].sha256, expected);
    assert.equal(listTemplateGenerationRecords(caseId, rootPath)[0].outputFiles[0].sha256, expected);
    assert.equal(extraReads, 0);
  }
});

test('M5-27 N5 刷盘后、硬链接后或发布异常时换主，不沿旧路径发布和清理，不当同名重试', async (t) => {
  const { openSync, fsyncSync, linkSync, renameSync } = fs;
  const { unlinkSync } = syncFileCleanup;
  const source = path.join(root, '合成换案源稿');
  fs.writeFileSync(source, '本批原稿');
  for (const phase of ['fsync', 'link', 'linkError', 'moveError', 'unlinkError']) {
    const a = newCase(), b = newCase();
    const selected = resolveRetainerTarget(a.profile.caseId, a.rootPath, a.rootPath);
    const moved = a.rootPath + '-原';
    let swapped = false, temp = '', fd = -1, opened = 0;
    const wrong: string[] = [];
    const swap = () => {
      fs.renameSync(a.rootPath, moved);
      fs.renameSync(b.rootPath, a.rootPath);
      swapped = true;
    };
    t.mock.method(fs, 'openSync', (...args: Parameters<typeof openSync>) => {
      const handle = openSync(...args);
      if (String(args[0]).endsWith('.tmp') && path.basename(String(args[0])).startsWith('.本批.docx.')) {
        assert.equal(fs.statSync(path.dirname(String(args[0]))).ino, fs.statSync(a.rootPath).ino);
        temp = String(args[0]);
        fd = handle;
        opened++;
      }
      return handle;
    });
    t.mock.method(fs, 'fsyncSync', (handle: number) => {
      fsyncSync(handle);
      if (handle === fd && phase === 'fsync' && !swapped) swap();
    });
    t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (String(from) !== temp) return linkSync(from, to);
      if (swapped) { wrong.push('link'); throw new Error('禁止在乙案发布'); }
      if (phase === 'linkError') {
        swap();
        throw Object.assign(new Error('合成同名竞争'), { code: 'EEXIST' });
      }
      linkSync(from, to);
      if (phase === 'link') swap();
    });
    let claimed = '';
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (String(from) === temp) {
        if (swapped) { wrong.push('move'); throw new Error('禁止在乙案移走原稿'); }
        claimed = String(to);
        if (phase === 'moveError') { swap(); throw new Error('合成移动失败'); }
      }
      renameSync(from, to);
    });
    t.mock.method(syncFileCleanup, 'unlinkSync', (...args: Parameters<typeof unlinkSync>) => {
      const [file] = args;
      if (String(file) === temp || String(file) === claimed) {
        if (swapped) { wrong.push('unlink'); throw new Error('禁止在乙案清理'); }
        if (phase === 'unlinkError') { swap(); throw new Error('合成清理失败'); }
      }
      unlinkSync(...args);
    });
    try {
      const files = { '本批.docx': source };
      assert.throws(() => registerGeneratedDocs(selected, { success: true, files }), (error) => {
        assert.equal(swapped, true);
        assert.deepEqual(wrong, [], phase);
        assert.equal(opened, 1);
        assert.equal((error as { code: string }).code, 'CASE_DIRECTORY_CONFLICT');
        assert.match((error as Error).message, /临时文件/);
        assert.doesNotMatch((error as Error).message, /已回滚/);
        return true;
      });
      assert.equal(fs.readFileSync(path.join(moved, path.basename(temp)), 'utf8'), '本批原稿');
      if (phase === 'moveError' || phase === 'unlinkError') assert.ok(claimed && claimed !== temp);
      assert.equal(fs.existsSync(path.join(moved, '本批.docx')), phase === 'link' || phase === 'moveError' || phase === 'unlinkError');
      assert.equal(fs.readdirSync(a.rootPath).some((file) => /\.(tmp|docx)$/.test(file)), false);
      assert.deepEqual(listDocuments(a.profile.caseId), []);
      assert.deepEqual(listDocuments(b.profile.caseId), []);
      assert.deepEqual(listTemplateGenerationRecords(a.profile.caseId, moved), []);
    } finally {
      t.mock.restoreAll();
    }
  }
});

test('M5-27 正式名不存在的检查返回时换案，两版不能向乙案写入临时或正式文件', async (t) => {
  const { lstatSync } = fs;
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    const a = newCase(), b = newCase();
    const target = resolveRetainerTarget(a.profile.caseId, a.rootPath, generate === generateRetainerDocuments ? '' : a.rootPath);
    const dir = target.targetDirAbs;
    const peer = path.join(b.rootPath, path.relative(a.rootPath, dir));
    fs.mkdirSync(peer, { recursive: true });
    const before = fs.readdirSync(peer);
    let swapped = false;
    t.mock.method(fs, 'lstatSync', (...args: Parameters<typeof lstatSync>) => {
      try { return lstatSync(...args); }
      catch (error) {
        const p = String(args[0]);
        if (!swapped && path.dirname(p) === dir && p.endsWith('.docx') && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          fs.renameSync(a.rootPath, a.rootPath + '-原');
          fs.renameSync(b.rootPath, a.rootPath);
          swapped = true;
        }
        throw error;
      }
    });
    try {
      await assert.rejects(generate({ ...civilRequest(a.profile.caseId), documentKinds: ['law_firm_letter'],
        targetDir: generate === generateRetainerDocuments ? undefined : dir }), { code: 'CASE_DIRECTORY_CONFLICT' });
      assert.equal(swapped, true);
      assert.deepEqual(fs.readdirSync(dir), before);
      assert.deepEqual(listDocuments(a.profile.caseId), []);
      assert.deepEqual(listDocuments(b.profile.caseId), []);
      assert.deepEqual(listTemplateGenerationRecords(a.profile.caseId, a.rootPath + '-原'), []);
    } finally {
      t.mock.restoreAll();
    }
  }
});

test('M5-27 默认目录创建的最后时点换案，不能在乙案建目录', (t) => {
  const a = newCase(), b = newCase();
  const segment = '01_委托合同与授权委托书';
  const parent = '01_基础信息与代理手续';
  for (const { rootPath } of [a, b]) {
    const dir = path.join(rootPath, parent, segment);
    if (fs.existsSync(dir)) fs.renameSync(dir, dir + '-初始');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
  }
  const { mkdirSync } = fs;
  let swapped = false;
  t.mock.method(fs, 'mkdirSync', (...args: Parameters<typeof mkdirSync>) => {
    if (!swapped && path.basename(String(args[0])) === segment) {
      fs.renameSync(a.rootPath, a.rootPath + '-原');
      fs.renameSync(b.rootPath, a.rootPath);
      swapped = true;
    }
    return mkdirSync(...args);
  });
  assert.throws(() => resolveRetainerTarget(a.profile.caseId, a.rootPath, ''), { code: 'CASE_DIRECTORY_CONFLICT' });
  assert.equal(swapped, true);
  assert.equal(fs.existsSync(path.join(a.rootPath, parent, segment)), false);
});

test('M5-27 发布凭据交接和登记后接手的版本不可认领或撤销，即使字节相同', t => {
  const { lstatSync, linkSync } = fs;
  for (const phase of ['handoff', 'different', 'ctime', 'registered', 'rollback']) {
    const { profile: { caseId }, rootPath } = newCase();
    const target = resolveRetainerTarget(caseId, rootPath, rootPath);
    const name = '已发布.docx', final = path.join(rootPath, name);
    const source = path.join(root, caseId + '-原材料');
    const held = path.join(root, caseId + '-本批');
    fs.writeFileSync(source, '合成原件');
    let reads = 0, changed = false;
    const next = phase === 'different' ? '合成接手' : '合成原件';
    const swap = () => {
      changed = true;
      if (phase === 'ctime') {
        linkSync(final, held);
      } else {
        fs.renameSync(final, held);
        fs.writeFileSync(final, next, { flag: 'wx' });
      }
    };
    const check = target.checkTarget;
    const late = phase === 'registered' || phase === 'rollback';
    target.checkTarget = () => {
      check();
      if (late && !changed && listDocuments(caseId).length) {
        swap();
        if (phase === 'rollback') throw new Error('本批中断');
      }
    };
    t.mock.method(fs, 'lstatSync', (...args: Parameters<typeof lstatSync>) => {
      const result = lstatSync(...args);
      // N5 在正式件读回前后各取一次状态，令第二次返回的凭据与随后的同名件分离。
      if (!late && !changed && result && path.basename(String(args[0])) === name && ++reads === 2) swap();
      return result;
    });
    try {
      assert.throws(() => registerGeneratedDocs(target, { success: true, files: { [name]: source } }), /核对/);
      assert.equal(changed, true, phase);
      assert.equal(fs.readFileSync(held, 'utf8'), '合成原件');
      assert.equal(fs.readFileSync(final, 'utf8'), next);
      assert.equal(lstatSync(final).ino === lstatSync(held).ino, phase === 'ctime');
      assert.deepEqual(listDocuments(caseId), []);
      assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), []);
    } finally { t.mock.restoreAll(); }
  }
});

test('M5-27 回滚读后及实际移走时换稿，保留本批、接手稿及另一案登记状态', t => {
  const { readFileSync, renameSync, linkSync } = fs;
  for (const phase of ['read', 'move', 'same', 'missing', 'normal']) {
    const a = newCase(), b = newCase();
    const name = '第一件.docx';
    const source = path.join(root, '合成撤回-' + phase);
    const file = path.join(a.rootPath, name), other = path.join(b.rootPath, name);
    const peer = phase === 'same' ? '本批原件' : '乙案独立稿';
    fs.writeFileSync(source, '本批原件');
    fs.writeFileSync(other, peer);
    let failed = false, hits = 0;
    const replace = (from: unknown) => {
      if (!failed || hits || typeof from !== 'string' || path.basename(from) !== name) return;
      assert.equal(fs.statSync(path.dirname(from)).ino, fs.statSync(a.rootPath).ino);
      assert.equal(readFileSync(file, 'utf8'), '本批原件');
      hits++;
      renameSync(file, file + '.batch');
      if (phase !== 'missing') linkSync(other, file);
    };
    t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (path.basename(String(to)) === '第二件.docx') {
        failed = true;
        assert.equal(listDocuments(a.profile.caseId).length, 1);
        if (phase === 'missing') replace(file);
        throw new Error('第二件中断');
      }
      linkSync(from, to);
    });
    t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof readFileSync>) => {
      const bytes = readFileSync(...args);
      if (phase === 'read') replace(args[0]);
      return bytes;
    });
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (phase === 'move' || phase === 'same') replace(from);
      renameSync(from, to);
    });
    try {
      const target = resolveRetainerTarget(a.profile.caseId, a.rootPath, a.rootPath);
      assert.throws(() => registerGeneratedDocs(target, { success: true, files: { [name]: source, '第二件.docx': source } }),
        phase === 'normal' ? /本批新增文件与索引已回滚.*第二件中断/ : /无法确认全部回滚.*核对.*原案.*第一件/);
      assert.ok(failed);
      assert.equal(hits, phase === 'normal' ? 0 : 1);
      if (hits) assert.equal(readFileSync(file + '.batch', 'utf8'), '本批原件');
      if (phase === 'normal' || phase === 'missing') assert.equal(fs.existsSync(file), false);
      else {
        assert.equal(fs.statSync(file).ino, fs.statSync(other).ino);
        assert.equal(readFileSync(file, 'utf8'), peer);
      }
      assert.equal(readFileSync(other, 'utf8'), peer);
      for (const { profile, rootPath } of [a, b]) {
        assert.deepEqual(listDocuments(profile.caseId), []);
        assert.deepEqual(listTemplateGenerationRecords(profile.caseId, rootPath), []);
      }
    } finally { t.mock.restoreAll(); }
  }
});

test('M5-27 登记失败仅撤销本批案件时间，保留两次登记间及最后一次后的并发编辑', (t) => {
  const { linkSync } = fs;
  const db = getDb();
  const source = path.join(root, '合成批量撤回');
  fs.writeFileSync(source, '本批原件');
  for (const phase of ['normal', 'between', 'last', 'same-time', 'uncertain', 'success']) {
    const { profile: { caseId }, rootPath } = newCase();
    const row = () => db.prepare('SELECT * FROM cases WHERE id=?').get(caseId)!;
    db.prepare('UPDATE cases SET updated_at=? WHERE id=?').run('2020-03-01T00:00:00.000Z', caseId);
    let expected = row();
    const files = { '甲.docx': source, '乙.docx': source, '丙.docx': source };
    t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
      const name = path.basename(String(to));
      if ((phase === 'between' && name === '乙.docx') || (['last', 'same-time'].includes(phase) && name === '丙.docx')) {
        const at = phase === 'same-time' ? row().updated_at : '2024-03-12T00:00:00.000Z';
        db.prepare('UPDATE cases SET court=?, updated_at=? WHERE id=?').run('另一窗口的法院', at, caseId);
        expected = row();
      }
      if (name === '丙.docx' && phase !== 'success') {
        assert.equal(listDocuments(caseId).length, 2);
        if (phase === 'uncertain') throw Object.assign(new Error('第三件中断'), { code: 'IMMUTABLE_PUBLISH_UNCERTAIN' });
        throw new Error('第三件中断');
      }
      linkSync(from, to);
    });
    try {
      const publish = () => registerGeneratedDocs(resolveRetainerTarget(caseId, rootPath, rootPath), { success: true, files });
      if (phase === 'success') {
        assert.equal(publish().length, 3);
        assert.notEqual(row().updated_at, expected.updated_at);
        assert.ok(listDocuments(caseId).some(doc => doc.updatedAt === row().updated_at));
      } else {
        assert.throws(publish, phase === 'uncertain' ? /无法确认全部回滚.*第三件中断/ : /本批新增文件与索引已回滚.*第三件中断/);
        assert.deepEqual(row(), expected, phase);
        assert.deepEqual(listDocuments(caseId), []);
        assert.deepEqual(listTemplateGenerationRecords(caseId, rootPath), []);
        for (const name of Object.keys(files)) assert.ok(!fs.existsSync(path.join(rootPath, name)));
      }
    } finally { t.mock.restoreAll(); }
  }
});

test('M5-27 回滚最后时点换案，不尝试撤销乙案同名原稿', (t) => {
  const a = newCase(), b = newCase();
  const source = path.join(root, '合成撤回原件');
  const first = '首件.docx';
  fs.writeFileSync(source, '甲案本批');
  fs.writeFileSync(path.join(b.rootPath, first), '乙案原稿');
  const { rmSync, unlinkSync, linkSync, renameSync } = fs;
  const target = resolveRetainerTarget(a.profile.caseId, a.rootPath, a.rootPath);
  const bId = fs.statSync(b.rootPath).ino;
  let swapped = false, wrong = 0;
  function beforeRemove(file: fs.PathLike) {
    if (path.basename(String(file)) !== first) return;
    fs.renameSync(a.rootPath, a.rootPath + '-原');
    fs.renameSync(b.rootPath, a.rootPath);
    swapped = true;
    if (fs.statSync(path.dirname(String(file))).ino === bId) {
      wrong++;
      throw new Error('禁止按乙案路径删除');
    }
  }
  t.mock.method(fs, 'rmSync', (...args: Parameters<typeof rmSync>) => { beforeRemove(args[0]); rmSync(...args); });
  t.mock.method(fs, 'unlinkSync', (file: fs.PathLike) => { beforeRemove(file); unlinkSync(file); });
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => { beforeRemove(from); renameSync(from, to); });
  t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (String(to).endsWith('第二件.docx')) throw new Error('合成第二件发布失败');
    linkSync(from, to);
  });
  assert.throws(() => registerGeneratedDocs(target, {
    success: true, files: { [first]: source, '第二件.docx': source }
  }), /合成第二件发布失败/);
  assert.equal(swapped, true);
  assert.equal(wrong, 0);
  assert.equal(fs.readFileSync(path.join(a.rootPath, first), 'utf8'), '乙案原稿');
  assert.deepEqual(listDocuments(a.profile.caseId), []);
  assert.deepEqual(listDocuments(b.profile.caseId), []);
});

test('M5-27 手续原件下载核验案件和已登记字节，拒绝换案与同路径替稿，恢复可读', async () => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { upsertDocument } = await import('../db.js');
  const app = Fastify();
  registerSystemRoutes(app);
  try {
    for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
      const a = newCase(), b = newCase();
      const request: RetainerGenerationRequest = { ...civilRequest(a.profile.caseId), documentKinds: ['law_firm_letter'] };
      const [file] = (await generate(request)).files;
      const url = file.downloadUrl!;
      const get = () => app.inject({ method: 'GET', url });
      const pathA = path.join(a.rootPath, file.relPath);
      const original = fs.readFileSync(pathA);
      assert.deepEqual((await get()).rawPayload, original);
      const other = path.join(b.rootPath, file.relPath);
      fs.mkdirSync(path.dirname(other), { recursive: true });
      fs.writeFileSync(other, '合成乙案同名文书');
      fs.renameSync(a.rootPath, a.rootPath + '-原');
      fs.renameSync(b.rootPath, a.rootPath);
      const swapped = await get();
      assert.equal(swapped.statusCode, 409);
      assert.ok(!swapped.body.includes('合成乙案同名文书'));
      fs.renameSync(a.rootPath, b.rootPath);
      fs.renameSync(a.rootPath + '-原', a.rootPath);
      fs.writeFileSync(pathA, '合成甲案替换稿');
      assert.equal((await get()).statusCode, 409);
      const [doc] = listDocuments(a.profile.caseId);
      // 同名、同分类和同路径的普通登记没有手续来源，不改变其读取语义。
      const plainId = generate === generateRetainerDocuments ? 'doc_abcd1234' : 'doc_abcd1235';
      upsertDocument({ ...doc, id: plainId });
      const plain = await app.inject({ method: 'GET', url: '/api/documents/' + plainId + '/raw?download=1' });
      assert.equal(plain.statusCode, 200);
      assert.equal(plain.body, '合成甲案替换稿');
      fs.writeFileSync(pathA, original);
      assert.deepEqual((await get()).rawPayload, original);
      // 合成升级前的本机记录，旧文档 ID 没有专属前缀，只能按留痕中的完整链接识别。
      const oldId = generate === generateRetainerDocuments ? 'doc_1234abcd' : 'doc_1235abcd';
      const oldUrl = url.replace(doc.id, oldId);
      getDb().prepare('UPDATE template_generation_records SET output_files_json=replace(output_files_json,?,?) WHERE case_id=?')
        .run(url, oldUrl, doc.caseId);
      upsertDocument({ ...doc, id: oldId });
      const old = () => app.inject({ method: 'GET', url: oldUrl });
      assert.deepEqual((await old()).rawPayload, original);
      fs.writeFileSync(pathA, Buffer.alloc(original.length));
      assert.equal((await old()).statusCode, 409);
      assert.equal((await get()).statusCode, 409);
    }
  } finally {
    await app.close();
  }
});

test('M5-27、33 旧链接按已展示的同号补件保护，换案和等长换稿均拒绝，恢复可取', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const local of ['[]', '[null]']) {
      const a = newCase(), b = newCase();
      const caseId = a.profile.caseId;
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, a.rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const url = file.downloadUrl!.replace(doc.id, id);
      const json = JSON.stringify(record).replaceAll(doc.id, id);
      const dir = templateGenerationRecordsDir(a.rootPath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'old.json'), json);
      const db = getDb();
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?').run(local, record.id);
      const list = () => app.inject({ method: 'GET', url: '/api/cases/' + caseId + '/template-generations' });
      const get = () => app.inject({ method: 'GET', url });
      const listed = (await list()).json();
      assert.equal(listed.records[0].outputFiles[0].downloadUrl, url);
      const original = path.join(a.rootPath, file.relPath);
      const bytes = fs.readFileSync(original);
      const other = path.join(b.rootPath, file.relPath);
      fs.mkdirSync(path.dirname(other), { recursive: true });
      fs.writeFileSync(other, '合成乙案同名件');
      // 列表之后第一次取件前已换主，不能靠上一次成功下载或在乙案找甲留痕。
      fs.renameSync(a.rootPath, a.rootPath + '-原');
      fs.renameSync(b.rootPath, a.rootPath);
      const swapped = await get();
      assert.equal(swapped.statusCode, 409);
      assert.match(swapped.json().message, /重新定位/);
      assert.ok(!swapped.body.includes('合成乙案同名件'));
      fs.renameSync(a.rootPath, b.rootPath);
      fs.renameSync(a.rootPath + '-原', a.rootPath);
      assert.deepEqual((await get()).rawPayload, bytes);
      fs.writeFileSync(original, Buffer.alloc(bytes.length));
      assert.equal((await get()).statusCode, 409);
      fs.writeFileSync(original, bytes);
      assert.deepEqual((await get()).rawPayload, bytes);
      assert.equal(fs.readFileSync(other, 'utf8'), '合成乙案同名件');
      assert.equal(fs.readFileSync(path.join(dir, 'old.json'), 'utf8'), json);
      assert.equal(db.prepare('SELECT output_files_json FROM template_generation_records WHERE id=?').get(record.id)?.output_files_json, local);
    }
  }
});

test('M5-27、33 同号重登记不更换生成版本，当前预览只读指定的登记稿', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { registerCasesAndDashboardRoutes } = await import('../routes/casesAndDashboard.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  registerCasesAndDashboardRoutes(app);
  const db = getDb();
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const marked of [true, false]) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = marked ? doc.id : doc.id.replace('doc_retainer_', 'doc_');
      if (!marked) db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      const source = path.join(rootPath, file.relPath);
      const bytes = fs.readFileSync(source);
      const history = path.join(templateGenerationRecordsDir(rootPath), 'old.json');
      const json = JSON.stringify(record).replaceAll(doc.id, id);
      fs.mkdirSync(path.dirname(history), { recursive: true });
      fs.writeFileSync(history, json);
      const output = JSON.parse(json).outputFiles[0];
      const setDigest = (sha256?: string) => db.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?')
        .run(JSON.stringify([{ ...output, sha256 }]), record.id);
      setDigest('坏摘要');
      const base = '/api/documents/' + id;
      const preview = base + '/docx-preview';
      const original = output.downloadUrl;
      const get = (url: string) => app.inject({ url });
      const list = async () => (await get('/api/cases/' + caseId + '/template-generations')).json().records[0].outputFiles[0];
      const receipts = () => db.prepare('SELECT * FROM retainer_download_evidence WHERE document_id=?').all(id);
      assert.deepEqual((await get(original)).rawPayload, bytes);
      if (generate === generateRetainer342Documents) assert.equal((await list()).sha256, doc.sha256);
      const saved = await app.inject({ method: 'PUT', url: base + '/word-content',
        payload: { text: '手工保留的新稿', expectedSha: doc.sha256 } });
      assert.equal(saved.statusCode, 200, saved.body);
      const { document: current, backupPath } = saved.json();
      const edit = fs.readFileSync(source);
      assert.equal(current.id, id);
      assert.notEqual(current.sha256, doc.sha256);
      assert.deepEqual(fs.readFileSync(path.resolve(rootPath, backupPath)), bytes);
      const before = receipts();
      const query = 'currentSha=' + current.sha256;
      const peer = newCase().rootPath;
      fs.mkdirSync(path.dirname(path.join(peer, file.relPath)), { recursive: true });
      fs.writeFileSync(path.join(peer, file.relPath), edit);
      fs.renameSync(rootPath, rootPath + '-换址');
      fs.renameSync(peer, rootPath);
      assert.equal((await get(preview + '?' + query)).statusCode, 409);
      fs.renameSync(rootPath, peer);
      fs.renameSync(rootPath + '-换址', rootPath);
      for (const digest of ['坏摘要', undefined, doc.sha256]) {
        setDigest(digest);
        for (const url of [original, base + '/raw', preview, original + '&' + query,
          preview + '?currentSha=' + doc.sha256, preview + '?' + query + '&' + query,
          preview + '?currentSha=', preview + '?currentSha=bad', preview + '?' + query + '&download=1']) {
          assert.equal((await get(url)).statusCode, 409, url);
        }
        assert.deepEqual((await get(preview + '?' + query)).rawPayload, edit);
        assert.equal((await list()).sha256, doc.sha256);
        assert.deepEqual(receipts(), before);
      }
      setDigest();
      fs.renameSync(history, history + '.offline');
      assert.equal((await get(original)).statusCode, 409);
      assert.deepEqual((await get(preview + '?' + query)).rawPayload, edit);
      assert.deepEqual(receipts(), before);
      assert.equal((await list()).downloadUrl, marked ? original : undefined);
      assert.deepEqual(receipts(), before);
      fs.renameSync(history + '.offline', history);
      fs.writeFileSync(source, bytes);
      assert.equal((await get(preview + '?' + query)).statusCode, 409);
      const back = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      assert.equal(back.statusCode, 200, back.body);
      assert.equal(back.json().document.id, id);
      assert.deepEqual((await get(original)).rawPayload, bytes);
      assert.equal((await get(preview + '?' + query)).statusCode, 409);
      // 同批旧索引仅有路径和摘要时仍可核实版本。两条有效旧依据相互冲突则不能择一。
      fs.writeFileSync(history, JSON.stringify({ ...record, outputFiles: [{ relPath: file.relPath, sha256: doc.sha256 }] }));
      assert.deepEqual((await get(original)).rawPayload, bytes);
      fs.writeFileSync(history, json);
      fs.writeFileSync(history + '.json', json.replace(doc.sha256, current.sha256));
      assert.equal((await get(original)).statusCode, 409);
      assert.equal(fs.readFileSync(history, 'utf8'), json);
      const ordinary = '自有新稿.docx';
      fs.writeFileSync(path.join(rootPath, ordinary), edit);
      const registration = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: ordinary, previewOnly: true } });
      const plain = '/api/documents/' + registration.json().document.id;
      for (const route of ['/raw?download=1', '/docx-preview', '/docx-preview?currentSha=bad']) {
        assert.deepEqual((await get(plain + route)).rawPayload, edit);
      }
    }
  }
});

test('M5-27、33 旧号重登记及编辑前保留准确来源，留痕离线不能改领当前稿', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const edit = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('合成独立稿')] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const mode of ['register', 'word', 'superdoc', 'weak', 'ordinary']) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const base = '/api/documents/' + id;
      const url = base + '/raw?download=1', preview = base + '/docx-preview';
      const old = path.join(templateGenerationRecordsDir(rootPath), 'old.json');
      const history = JSON.stringify(record).replaceAll(doc.id, id);
      const source = path.join(rootPath, file.relPath);
      const original = fs.readFileSync(source);
      const get = (url: string) => app.inject({ url });
      const receipts = () => db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id);
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      if (mode === 'ordinary' || mode === 'word') db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      else db.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?')
        .run(JSON.stringify([{ relPath: file.relPath }]), record.id);
      fs.mkdirSync(path.dirname(old), { recursive: true });
      const proof = !['ordinary', 'weak'].includes(mode);
      if (proof) fs.writeFileSync(old, history);
      const register = () => app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      const update = () => mode === 'word' ? app.inject({ method: 'PUT', url: base + '/word-content',
        payload: { text: '合成独立稿', expectedSha: doc.sha256 } }) : mode === 'superdoc' ?
        app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: edit,
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': doc.sha256 } }) : register();
      if (mode !== 'word' && mode !== 'superdoc') fs.writeFileSync(source, edit);
      if (proof) {
        // 两份有效留痕冲突或无法保留唯一凭据时，不覆盖原登记或写入 Word。
        const before = fs.readFileSync(source);
        const failed = async (status: number) => {
          assert.equal((await update()).statusCode, status, mode);
          assert.deepEqual(receipts(), []);
          assert.equal(listDocuments(caseId)[0].sha256, doc.sha256);
          assert.deepEqual(fs.readFileSync(source), before);
        };
        fs.writeFileSync(old + '.json', history.replace(doc.sha256, 'f'.repeat(64)));
        await failed(409);
        fs.renameSync(old + '.json', old + '.ignored');
        db.exec('PRAGMA query_only=ON');
        try { await failed(503); } finally { db.exec('PRAGMA query_only=OFF'); }
        if (mode === 'register') {
          db.exec("CREATE TEMP TRIGGER fail_update BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'模拟写失败'); END");
          try { await failed(500); } finally { db.exec('DROP TRIGGER fail_update'); }
        }
      }
      const result = await update();
      assert.equal(result.statusCode, 200, result.body);
      const current = result.json().document;
      assert.equal(current.id, id);
      assert.notEqual(current.sha256, doc.sha256);
      const bytes = fs.readFileSync(source);
      assert.deepEqual(receipts().map(r => r.sha256), proof ? [doc.sha256] : []);
      if (proof) fs.renameSync(old, old + '.offline');
      for (const route of [url, base + '/raw', preview, preview + '?currentSha=' + doc.sha256]) {
        const response = await get(route);
        if (mode === 'ordinary') assert.deepEqual(response.rawPayload, bytes);
        else assert.equal(response.statusCode, 409, mode + route);
      }
      assert.deepEqual((await get(preview + '?currentSha=' + current.sha256)).rawPayload, bytes);
      assert.deepEqual(receipts().map(r => r.sha256), proof ? [doc.sha256] : []);
      fs.writeFileSync(source, original);
      assert.equal((await register()).statusCode, 200);
      if (mode === 'weak') assert.equal((await get(url)).statusCode, 409);
      else assert.deepEqual((await get(url)).rawPayload, original);
      if (proof) assert.equal(fs.readFileSync(old + '.offline', 'utf8'), history);
    }
  }
});

test('M5-27、33 旧号已登记中间稿，未先列表再换稿也不丢原批归属', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const mode of ['register', 'word', 'superdoc', 'missing', 'seenGone', 'malformed', 'badBeforeWrite']) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const url = '/api/documents/' + id, preview = url + '/docx-preview', download = url + '/raw?download=1';
      const source = path.join(rootPath, file.relPath);
      const original = fs.readFileSync(source);
      const old = path.join(templateGenerationRecordsDir(rootPath), 'old.json');
      fs.mkdirSync(path.dirname(old), { recursive: true });
      const incomplete = ['missing', 'malformed', 'badBeforeWrite'].includes(mode);
      const history = JSON.stringify({ ...record, outputFiles: [{ ...record.outputFiles[0], downloadUrl: download,
        sha256: mode === 'missing' ? undefined : incomplete ? 'partial-digest' : doc.sha256 }] });
      fs.writeFileSync(old + '.offline', history);
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      const register = () => app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      const evidence = () => db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id);
      fs.writeFileSync(source, await pack('合成中间稿'));
      const middle = (await register()).json().document;
      assert.equal(middle.id, id);
      assert.notEqual(middle.sha256, doc.sha256);
      fs.renameSync(old + '.offline', old);
      assert.deepEqual(evidence(), []);
      if (mode !== 'badBeforeWrite') {
        assert.equal((await app.inject({ url: download })).statusCode, 409);
        // 已核实旧链接，拒绝的是中间稿，不能把它记成原件，也不能忘记这是手续。
        assert.deepEqual(evidence().map(r => r.sha256), [incomplete ? '' : doc.sha256]);
        assert.equal(listDocuments(caseId)[0].sha256, middle.sha256);
      }
      const offline = mode === 'seenGone' || mode === 'malformed';
      if (offline) fs.renameSync(old, old + '.offline');
      if (mode !== 'badBeforeWrite') {
        assert.deepEqual((await app.inject({ url: preview + '?currentSha=' + middle.sha256 })).rawPayload, fs.readFileSync(source));
      }
      const third = await pack('合成第三稿');
      if (mode === 'register') fs.writeFileSync(source, third);
      const result = mode === 'register' ? await register() : mode === 'superdoc'
        ? await app.inject({ method: 'PUT', url: url + '/superdoc-file', payload: third,
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middle.sha256 } })
        : await app.inject({ method: 'PUT', url: url + '/word-content',
          payload: { text: '合成第三稿', expectedSha: middle.sha256 } });
      assert.equal(result.statusCode, 200, result.body);
      const current = result.json().document;
      assert.equal(current.id, id);
      assert.notEqual(current.sha256, middle.sha256);
      if (!offline) fs.renameSync(old, old + '.offline');
      for (const route of [download, url + '/raw', preview, preview + '?currentSha=' + middle.sha256]) {
        assert.equal((await app.inject({ url: route })).statusCode, 409, mode + route);
      }
      assert.deepEqual((await app.inject({ url: preview + '?currentSha=' + current.sha256 })).rawPayload, fs.readFileSync(source));
      assert.deepEqual(evidence().map(r => r.sha256), [incomplete ? '' : doc.sha256]);
      fs.writeFileSync(source, original);
      assert.equal((await register()).statusCode, 200);
      if (incomplete) {
        assert.equal((await app.inject({ url: download })).statusCode, 409);
        fs.writeFileSync(old, JSON.stringify(record).replaceAll(doc.id, id));
        fs.writeFileSync(old + '.json', fs.readFileSync(old, 'utf8').replace(doc.sha256, middle.sha256));
        assert.equal((await app.inject({ url: download })).statusCode, 409);
        assert.deepEqual(evidence().map(r => r.sha256), ['']);
        fs.renameSync(old + '.json', old + '.conflicting');
        assert.deepEqual((await app.inject({ url: download })).rawPayload, original);
        fs.renameSync(old, old + '.recovered');
        assert.deepEqual(evidence().map(r => r.sha256), [doc.sha256]);
      }
      assert.deepEqual((await app.inject({ url: download })).rawPayload, original);
      assert.equal(fs.readFileSync(old + '.offline', 'utf8'), history);
      assert.deepEqual(db.prepare('SELECT id FROM template_generation_records WHERE case_id=?').all(caseId), []);
    }
  }
});

test('M5-27、33 旧链接先列再离线，截断摘要不认领当前稿，补回依据后直接取件可再离线', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  const db = getDb();
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const truncated of [true, false]) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const url = file.downloadUrl!.replace(doc.id, id);
      const bytes = fs.readFileSync(path.join(rootPath, file.relPath));
      const get = (url: string) => app.inject({ url });
      const evidence = () => db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id);
      const old = path.join(templateGenerationRecordsDir(rootPath), 'legacy.json');
      fs.mkdirSync(path.dirname(old), { recursive: true });
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      const damaged = JSON.stringify({ ...record, outputFiles: [{ ...record.outputFiles[0],
        downloadUrl: url, sha256: truncated ? doc.sha256.slice(0, -1) : undefined }] });
      if (truncated) {
        // 只有同案、同路径、精确原号才能约束旧链接。邻件和带额外参数的地址不认领普通稿。
        for (const unrelated of [
          { caseId: 'other-case' }, { relPath: '其他目录/' + file.relPath }, { downloadUrl: url + '&x=1' }
        ]) {
          const candidate = JSON.parse(damaged);
          if (unrelated.caseId) candidate.caseId = unrelated.caseId;
          else Object.assign(candidate.outputFiles[0], unrelated);
          fs.writeFileSync(old, JSON.stringify(candidate));
          await get('/api/cases/' + caseId + '/template-generations');
          assert.deepEqual((await get(url)).rawPayload, bytes);
          assert.deepEqual(evidence(), []);
        }
      }
      fs.writeFileSync(old, damaged);
      listTemplateGenerationRecords(caseId, rootPath, [], { backfill: false });
      assert.deepEqual(evidence(), []);
      const view = (await get('/api/cases/' + caseId + '/template-generations')).json();
      assert.equal(view.degraded, true);
      assert.equal(view.records.length, truncated ? 0 : 1);
      assert.equal(view.records[0]?.outputFiles[0].downloadUrl, undefined);
      const rows = () => db.prepare('SELECT * FROM template_generation_records WHERE case_id=?').all(caseId);
      const before = rows();
      assert.equal(before.length, truncated ? 0 : 1);
      fs.renameSync(old, old + '.offline');
      assert.equal((await get(url)).statusCode, 409);
      const preview = '/api/documents/' + id + '/docx-preview';
      assert.deepEqual((await get(preview + '?currentSha=' + doc.sha256)).rawPayload, bytes);
      fs.writeFileSync(old, JSON.stringify(record).replaceAll(doc.id, id));
      const pending = evidence();
      db.exec('PRAGMA query_only=ON');
      try {
        assert.deepEqual((await get(preview + '?currentSha=' + doc.sha256)).rawPayload, bytes);
        const denied = await get(url);
        assert.equal(denied.statusCode, 503);
        assert.match(denied.json().message, /下载依据/);
        assert.deepEqual(evidence(), pending);
      } finally { db.exec('PRAGMA query_only=OFF'); }
      assert.deepEqual((await get(url)).rawPayload, bytes);
      fs.renameSync(old, old + '.recovered');
      db.exec('PRAGMA query_only=ON');
      try {
        assert.deepEqual((await get(url)).rawPayload, bytes);
        assert.deepEqual((await get(preview)).rawPayload, bytes);
      } finally { db.exec('PRAGMA query_only=OFF'); }
      assert.deepEqual(evidence().map(r => r.sha256), [doc.sha256]);
      assert.deepEqual(rows(), before);
      assert.equal(fs.readFileSync(old + '.offline', 'utf8'), damaged);
    }
  }
});

test('M5-27 手续已落盘且备份可核时单独提示登记失败，重开和人工登记保留编辑稿', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('独立格式稿')] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const mode of ['word', 'superdoc', 'ordinary']) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const id = mode === 'ordinary' ? doc.id.replace('doc_retainer_', 'doc_') : doc.id;
      if (mode === 'ordinary') {
        db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
        db.prepare('DELETE FROM template_generation_records WHERE case_id=?').run(caseId);
      }
      const base = '/api/documents/' + id;
      const source = path.join(rootPath, file.relPath);
      const before = fs.readFileSync(source);
      const save = (sha: string) => mode === 'superdoc'
        ? app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: bytes,
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': sha } })
        : app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '独立正文稿', expectedSha: sha } });
      assert.equal((await save('0'.repeat(64))).statusCode, 409);
      assert.deepEqual(fs.readFileSync(source), before);
      db.exec("CREATE TEMP TRIGGER reject_index BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'test-index-abort'); END");
      const failed = await save(doc.sha256).finally(() => db.exec('DROP TRIGGER reject_index'));
      assert.equal(failed.statusCode, 500, failed.body);
      const disk = fs.readFileSync(source);
      assert.notDeepEqual(disk, before);
      assert.equal(listDocuments(caseId)[0].sha256, doc.sha256);
      const folder = path.join(rootPath, '.litigation_index', 'word-backups');
      const backups = fs.readdirSync(folder);
      assert.equal(backups.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(folder, backups[0])), before);
      if (mode === 'ordinary') {
        assert.match(failed.body, /test-index-abort/);
        assert.doesNotMatch(failed.body, /RETAINER_EDIT_INDEX_FAILED/);
        continue;
      }
      assert.equal(failed.json().code, 'RETAINER_EDIT_INDEX_FAILED');
      assert.match(failed.json().message, /已写入磁盘.*已备份.*登记失败.*核对.*重新登记/);
      assert.ok(!failed.body.includes(rootPath) && !failed.body.includes('test-index-abort'));
      assert.equal((await save(doc.sha256)).statusCode, 409);
      assert.deepEqual(fs.readdirSync(folder), backups);
      assert.deepEqual((await app.inject({ url: base + '/superdoc-file' })).rawPayload, disk);
      assert.match((await app.inject({ url: base + '/word-content' })).json().text, /独立(正文|格式)稿/);
      assert.equal((await app.inject({ url: file.downloadUrl! })).statusCode, 409);
      const preview = base + '/docx-preview?currentSha=';
      assert.equal((await app.inject({ url: preview + doc.sha256 })).statusCode, 409);
      const current = (await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } })).json().document;
      assert.equal(current.id, id);
      assert.deepEqual((await app.inject({ url: preview + current.sha256 })).rawPayload, disk);
      assert.equal((await app.inject({ url: file.downloadUrl! })).statusCode, 409);
      assert.equal(listTemplateGenerationRecords(caseId, rootPath)[0].outputFiles[0].sha256, doc.sha256);
    }
  }
});

test('M5-27 升级后首次读取旧号，无需先列表，失败不认领，恢复原件后下载和预览均可用', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  const db = getDb();
  for (const generate of [generateRetainerDocuments, generateRetainer342Documents]) {
    for (const mode of ['no-url', 'bad-role', 'empty', 'broken', 'no-url-or-digest', 'bad-digest', 'path-only',
      'mixed', 'other-file', 'invalid-url', 'invalid-digest-with-link', 'no-trace']) {
      const { profile: { caseId }, rootPath } = newCase();
      const other = newCase().rootPath;
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [batch] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const url = file.downloadUrl!.replace(doc.id, id);
      const item = { ...batch.outputFiles[0], downloadUrl: url };
      const partial = { ...item, downloadUrl: undefined, sha256: undefined };
      const variants: Record<string, unknown[]> = {
        'no-url': [{ ...item, downloadUrl: undefined }], 'bad-role': [{ ...item, role: '' }], broken: [null],
        'no-url-or-digest': [partial], 'bad-digest': [{ ...partial, sha256: 'bad' }], 'path-only': [{ relPath: item.relPath }],
        mixed: [{ relPath: '另一件.docx' }, { ...partial, relPath: item.relPath.replaceAll('/', '\\') }],
        'other-file': [{ ...item, downloadUrl: '/api/documents/doc_12345678/raw?download=1', relPath: '另一件.docx' }],
        'invalid-url': [{ ...partial, downloadUrl: '损坏' }], 'invalid-digest-with-link': [{ ...item, sha256: '坏摘要' }]
      };
      const local = variants[mode] ?? [];
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('UPDATE template_generation_records SET output_files_json=? WHERE id=?').run(JSON.stringify(local), batch.id);
      const old = path.join(templateGenerationRecordsDir(rootPath), 'old.json');
      const record = JSON.stringify({ ...batch, outputFiles: [item] });
      if (mode === 'no-trace') {
        // 精确同名、同分类登记，彻底没有手续来源时仍按普通文档处理。
        db.prepare('DELETE FROM template_generation_records WHERE id=?').run(batch.id);
      } else {
        fs.mkdirSync(path.dirname(old), { recursive: true });
        fs.writeFileSync(old, record);
      }
      const original = path.join(rootPath, file.relPath);
      const bytes = fs.readFileSync(original);
      const peer = path.join(other, file.relPath);
      fs.mkdirSync(path.dirname(peer), { recursive: true });
      const replaced = Buffer.alloc(bytes.length, 65);
      fs.writeFileSync(peer, replaced);
      const saved = () => db.prepare('SELECT * FROM retainer_download_evidence WHERE document_id=?').all(id);
      const routes = [url, url.split('?')[0], '/api/documents/' + id + '/docx-preview'];
      if (generate === generateRetainerDocuments) routes.reverse();
      if (mode !== 'no-trace') {
        fs.renameSync(rootPath, rootPath + '-甲');
        fs.renameSync(other, rootPath);
        for (const route of routes) {
          const result = await app.inject({ url: route });
          assert.equal(result.statusCode, 409, mode + route);
          assert.match(result.json().message, /重新定位/);
          assert.deepEqual(saved(), []);
        }
        fs.renameSync(rootPath, other);
        fs.renameSync(rootPath + '-甲', rootPath);
      }
      fs.writeFileSync(original, replaced);
      for (const route of routes) {
        const result = await app.inject({ url: route });
        if (mode === 'no-trace') assert.deepEqual(result.rawPayload, replaced);
        else assert.equal(result.statusCode, 409, mode + route);
        assert.deepEqual(saved(), []);
      }
      fs.writeFileSync(original, bytes);
      for (const route of routes) assert.deepEqual((await app.inject({ url: route })).rawPayload, bytes);
      assert.deepEqual(fs.readFileSync(peer), replaced);
      if (mode === 'no-trace') assert.deepEqual(saved(), []);
      else {
        if (mode === 'no-url-or-digest') {
          // 展示合并后的本机项没有 URL，但只读旧 JSON 的精确链接在核过原件后仍可证明来源。
          assert.equal(saved()[0]?.sha256, doc.sha256);
          fs.writeFileSync(original, replaced);
          for (const route of routes) assert.equal((await app.inject({ url: route })).statusCode, 409);
          fs.writeFileSync(original, bytes);
        }
        assert.equal(fs.readFileSync(old, 'utf8'), record);
        assert.equal(db.prepare('SELECT output_files_json FROM template_generation_records WHERE id=?').get(batch.id)?.output_files_json, JSON.stringify(local));
      }
    }
  }
});

test('M5-33 旧链接只读取材不回填，依据暂不可保存须提示，直接取件后也不退化成普通读取', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  const { profile: { caseId }, rootPath } = newCase();
  const [file] = (await generateRetainer342Documents({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
  const [doc] = listDocuments(caseId);
  const [record] = listTemplateGenerationRecords(caseId, rootPath);
  const id = doc.id.replace('doc_retainer_', 'doc_');
  const url = file.downloadUrl!.replace(doc.id, id);
  const dir = templateGenerationRecordsDir(rootPath);
  fs.mkdirSync(dir, { recursive: true });
  const oldFile = path.join(dir, 'old.json');
  fs.writeFileSync(oldFile, JSON.stringify(record).replaceAll(doc.id, id));
  const db = getDb();
  db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
  db.prepare("UPDATE template_generation_records SET output_files_json='[]' WHERE id=?").run(record.id);
  const count = () => db.prepare('SELECT count(*) n FROM retainer_download_evidence WHERE document_id=?').get(id)?.n;
  const get = () => app.inject({ method: 'GET', url });
  assert.equal(listTemplateGenerationRecords(caseId, rootPath, [], { backfill: false })[0].outputFiles.length, 1);
  assert.equal(count(), 0);
  db.exec('PRAGMA query_only=ON');
  try {
    const view = (await app.inject({ method: 'GET', url: '/api/cases/' + caseId + '/template-generations' })).json();
    assert.equal(view.records[0].outputFiles[0].fileName, file.fileName);
    assert.equal(view.records[0].outputFiles[0].downloadUrl, undefined);
    assert.match(view.warnings.join(''), /旧手续下载依据/);
    assert.equal((await get()).statusCode, 503);
    assert.equal(count(), 0);
  } finally {
    db.exec('PRAGMA query_only=OFF');
  }
  const source = path.join(rootPath, file.relPath);
  const bytes = fs.readFileSync(source);
  assert.deepEqual((await get()).rawPayload, bytes);
  assert.equal(count(), 1);
  fs.renameSync(oldFile, oldFile + '.offline');
  fs.writeFileSync(source, Buffer.alloc(bytes.length));
  assert.equal((await get()).statusCode, 409);
  fs.writeFileSync(source, bytes);
  assert.deepEqual((await get()).rawPayload, bytes);
});

test('M5-27 默认手续目录缺一层或两层，先在已核实的现有祖先检查能力，恢复后可建', t => {
  for (const depth of [1, 2]) {
    const { profile, rootPath } = newCase();
    const parent = path.join(rootPath, '01_基础信息与代理手续');
    const target = path.join(parent, '01_委托合同与授权委托书');
    const ancestor = depth === 1 ? parent : rootPath;
    fs.renameSync(depth === 1 ? target : parent, path.join(root, '移出-' + profile.caseId));
    const original = fs.statSync(ancestor, { bigint: true });
    const snapshot = () => fs.readdirSync(rootPath, { recursive: true }).sort();
    const before = snapshot();
    const unavailable = Object.assign(new Error('缺少清理能力'), { statusCode: 503 });
    const probe = t.mock.method(syncFileCleanup, 'prepare', (stable: string) => {
      const actual = fs.statSync(stable, { bigint: true });
      assert.deepEqual([actual.dev, actual.ino], [original.dev, original.ino]);
      throw unavailable;
    });
    try {
      assert.throws(() => resolveRetainerTarget(profile.caseId, rootPath, ''), unavailable);
      assert.equal(probe.mock.callCount(), 1);
      assert.deepEqual(snapshot(), before);
    } finally {
      probe.mock.restore();
    }
    assert.equal(resolveRetainerTarget(profile.caseId, rootPath, '').targetDirAbs, fs.realpathSync.native(target));
    assert.deepEqual(fs.readdirSync(target), []);
  }
});

test('M5-27 能力检查中默认目录的祖先换主，两边均不建目录或补删文件', t => {
  const { profile, rootPath } = newCase();
  const parent = path.join(rootPath, '01_基础信息与代理手续');
  const target = path.join(parent, '01_委托合同与授权委托书');
  const moved = path.join(root, '已移走-' + profile.caseId);
  fs.renameSync(target, path.join(root, '旧目标-' + profile.caseId));
  const prior = fs.readdirSync(parent).sort();
  const hook = t.mock.method(syncFileCleanup, 'prepare', () => {
    fs.renameSync(parent, moved);
    fs.mkdirSync(parent);
    fs.writeFileSync(path.join(parent, '外来稿'), '保留');
  });
  assert.throws(() => resolveRetainerTarget(profile.caseId, rootPath, ''), { statusCode: 409 });
  assert.equal(hook.mock.callCount(), 1);
  assert.deepEqual(fs.readdirSync(moved).sort(), prior);
  assert.deepEqual(fs.readdirSync(parent), ['外来稿']);
  assert.equal(fs.readFileSync(path.join(parent, '外来稿'), 'utf8'), '保留');
});

test('M5-27、33 同号旧记录互斥只保留空身份，暂离、重开与换稿不授权，恢复准确原件后补回', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const { createHash } = await import('node:crypto');
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  const get = (url: string) => app.inject({ url });
  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    for (const op of ['register', 'word', 'superdoc']) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const base = '/api/documents/' + id, url = base + '/raw?download=1', preview = base + '/docx-preview';
      const source = path.join(rootPath, file.relPath);
      const dir = templateGenerationRecordsDir(rootPath);
      const oldFile = path.join(dir, 'exact.json');
      const otherFile = oldFile + '.json';
      const original = fs.readFileSync(source), oldSha = sha(original);
      const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
      const history = JSON.parse(historyJson) as { outputFiles: Array<{ downloadUrl: string; sha256: string }> };
      assert.equal(history.outputFiles[0].downloadUrl, url);
      assert.equal(history.outputFiles[0].sha256, oldSha);
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      fs.writeFileSync(source, await pack('合成中间稿' + op));
      const middleResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      assert.equal(middleResponse.statusCode, 200, middleResponse.body);
      const middle: { id: string; sha256: string } = middleResponse.json().document;
      const middleBytes = fs.readFileSync(source), middleSha = sha(middleBytes);
      assert.equal(middle.id, id);
      assert.equal(middle.sha256, middleSha);
      assert.notEqual(middleSha, oldSha);
      fs.mkdirSync(dir, { recursive: true });
      const independentSha = sha(await pack('合成冲突独立稿' + op));
      assert.ok(![oldSha, middleSha].includes(independentSha));
      fs.writeFileSync(oldFile, historyJson);
      fs.writeFileSync(otherFile, historyJson.replaceAll(oldSha, independentSha));
      const backupDir = path.join(rootPath, '.litigation_index', 'word-backups');
      const receipts = () => (db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map(r => r.sha256);
      const backups = () => fs.existsSync(backupDir) ? fs.readdirSync(backupDir).sort().map(n => [n, sha(fs.readFileSync(path.join(backupDir, n)))]) : [];
      const docNow = () => listDocuments(caseId).find(d => d.id === id)!;
      const caseDir = () => fs.readdirSync(rootPath, { recursive: true }).sort()
        .filter(n => fs.statSync(path.join(rootPath, String(n))).isFile())
        .map(n => [String(n), sha(fs.readFileSync(path.join(rootPath, String(n))))]);
      const legacy = () => [fs.readFileSync(oldFile, 'utf8'), fs.readFileSync(otherFile, 'utf8')];
      assert.deepEqual(receipts(), []);
      const originalLegacy = legacy();
      const beforeConflict = { doc: docNow(), dir: caseDir(), legacy: originalLegacy };

      const conflictRead = await get(url);
      assert.equal(conflictRead.statusCode, 409);
      assert.ok(!conflictRead.body.includes('合成中间稿' + op));
      assert.deepEqual(receipts(), ['']);
      assert.deepEqual(docNow(), beforeConflict.doc);
      assert.deepEqual(caseDir(), beforeConflict.dir);
      assert.deepEqual(legacy(), originalLegacy);

      const currentPreview = await get(preview + '?currentSha=' + middleSha);
      assert.equal(currentPreview.statusCode, 200);
      assert.deepEqual(currentPreview.rawPayload, middleBytes);
      assert.deepEqual(receipts(), ['']);
      assert.deepEqual(caseDir(), beforeConflict.dir);

      if (op !== 'register') {
        const conflictEdit = await pack('合成冲突写入' + op);
        const deniedWrite = op === 'word'
          ? await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '合成冲突写入', expectedSha: middleSha } })
          : await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: conflictEdit,
            headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } });
        assert.equal(deniedWrite.statusCode, 409, deniedWrite.body);
        assert.deepEqual(receipts(), ['']);
        assert.deepEqual(docNow(), beforeConflict.doc);
        assert.deepEqual(caseDir(), beforeConflict.dir);
        assert.deepEqual(backups(), []);
      }

      const offlineFile = oldFile + '.offline';
      const parkedOther = otherFile + '.parked';
      fs.renameSync(oldFile, offlineFile);
      fs.renameSync(otherFile, parkedOther);
      const offlineDir = caseDir();
      assert.deepEqual(receipts(), ['']);
      for (const route of [url, base + '/raw', preview]) {
        const blocked = await get(route);
        assert.equal(blocked.statusCode, 409, op + route);
        assert.ok(!blocked.body.includes('合成中间稿' + op));
      }
      const explicitMiddle = await get(preview + '?currentSha=' + middleSha);
      assert.equal(explicitMiddle.statusCode, 200);
      assert.deepEqual(explicitMiddle.rawPayload, middleBytes);
      assert.deepEqual(receipts(), ['']);
      assert.deepEqual(caseDir(), offlineDir);

      const thirdBytes = await pack('合成第三稿' + op);
      let thirdResponse;
      if (op === 'register') {
        fs.writeFileSync(source, thirdBytes);
        thirdResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
          payload: { relPath: file.relPath, previewOnly: true } });
      } else if (op === 'word') {
        thirdResponse = await app.inject({ method: 'PUT', url: base + '/word-content',
          payload: { text: '合成第三稿' + op, expectedSha: middleSha } });
      } else {
        thirdResponse = await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: thirdBytes,
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } });
      }
      assert.equal(thirdResponse.statusCode, 200, thirdResponse.body);
      const thirdDocument: { id: string; sha256: string } = thirdResponse.json().document;
      const thirdOnDisk = fs.readFileSync(source), thirdSha = sha(thirdOnDisk);
      assert.equal(thirdDocument.id, id);
      assert.equal(thirdDocument.sha256, thirdSha);
      assert.equal(docNow().sha256, thirdSha);
      assert.notEqual(thirdSha, middleSha);
      assert.notEqual(thirdSha, oldSha);
      assert.deepEqual(receipts(), ['']);
      if (op !== 'register') {
        const savedBackups = backups();
        assert.equal(savedBackups.length, 1);
        assert.equal(savedBackups[0][1], middleSha);
      }
      for (const route of [url, base + '/raw', preview, preview + '?currentSha=' + middleSha]) {
        assert.equal((await get(route)).statusCode, 409, op + route);
      }
      const matching = await get(preview + '?currentSha=' + thirdSha);
      assert.equal(matching.statusCode, 200);
      assert.deepEqual(matching.rawPayload, thirdOnDisk);
      assert.deepEqual(receipts(), ['']);

      fs.renameSync(offlineFile, oldFile);
      assert.equal((await get(url)).statusCode, 409);
      assert.deepEqual(receipts(), ['']);
      fs.writeFileSync(source, original);
      const restoredResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      assert.equal(restoredResponse.statusCode, 200, restoredResponse.body);
      assert.equal(restoredResponse.json().document.id, id);
      assert.equal(restoredResponse.json().document.sha256, oldSha);
      const restored = await get(url);
      assert.equal(restored.statusCode, 200);
      assert.deepEqual(restored.rawPayload, original);
      assert.deepEqual(receipts(), [oldSha]);
      assert.deepEqual((await get(preview + '?currentSha=' + oldSha)).rawPayload, original);
      fs.renameSync(oldFile, offlineFile);
      assert.deepEqual((await get(url)).rawPayload, original);
      assert.deepEqual((await get(base + '/raw')).rawPayload, original);
      assert.deepEqual(receipts(), [oldSha]);
      assert.equal((await get(preview + '?currentSha=' + middleSha)).statusCode, 409);
    }
  }

  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    const { profile: { caseId }, rootPath } = newCase();
    const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
    const [doc] = listDocuments(caseId);
    const [record] = listTemplateGenerationRecords(caseId, rootPath);
    const id = doc.id.replace('doc_retainer_', 'doc_');
    const base = '/api/documents/' + id, url = base + '/raw?download=1', preview = base + '/docx-preview';
    const source = path.join(rootPath, file.relPath), dir = templateGenerationRecordsDir(rootPath);
    const oldFile = path.join(dir, 'exact.json'), extraFile = oldFile + '.json';
    const original = fs.readFileSync(source), oldSha = sha(original);
    const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
    db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
    db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
    fs.writeFileSync(source, await pack('合成中间稿clash'));
    const middleResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
      payload: { relPath: file.relPath, previewOnly: true } });
    assert.equal(middleResponse.statusCode, 200, middleResponse.body);
    const middleBytes = fs.readFileSync(source), middleSha = sha(middleBytes);
    assert.equal(middleResponse.json().document.sha256, middleSha);
    fs.mkdirSync(dir, { recursive: true });
    assert.notEqual(oldSha, middleSha);
    fs.writeFileSync(oldFile, historyJson);
    fs.writeFileSync(extraFile, historyJson.replaceAll(oldSha, middleSha));
    const receipts = () => (db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map(r => r.sha256);
    const docNow = () => listDocuments(caseId).find(d => d.id === id)!;
    const backups = () => fs.readdirSync(rootPath, { recursive: true }).filter(n => String(n).includes('word-backups/')).sort();
    assert.deepEqual(receipts(), []);

    // 磁盘与登记不一致时，冲突读取拒绝且不得保存身份。
    fs.writeFileSync(source, original);
    assert.equal((await get(url)).statusCode, 409);
    assert.deepEqual(receipts(), []);
    assert.equal(docNow().sha256, middleSha);
    fs.writeFileSync(source, middleBytes);

    // 只读库下冲突需要新增身份依据时不可写，返回 503 且无落盘。
    db.exec('PRAGMA query_only=ON');
    try {
      assert.equal((await get(url)).statusCode, 503);
      assert.deepEqual(receipts(), []);
    } finally { db.exec('PRAGMA query_only=OFF'); }
    assert.equal((await get(url)).statusCode, 409);
    assert.deepEqual(receipts(), ['']);
    assert.deepEqual((await get(preview + '?currentSha=' + middleSha)).rawPayload, middleBytes);
    const deniedWrite = await app.inject({ method: 'PUT', url: base + '/word-content',
      payload: { text: '合成冲突写入clash', expectedSha: middleSha } });
    assert.equal(deniedWrite.statusCode, 409, deniedWrite.body);
    assert.deepEqual(fs.readFileSync(source), middleBytes);
    assert.deepEqual(backups(), []);
    assert.deepEqual(receipts(), ['']);

    const offlineFile = oldFile + '.offline', parkedExtra = extraFile + '.parked';
    fs.renameSync(oldFile, offlineFile);
    fs.renameSync(extraFile, parkedExtra);
    for (const route of [url, base + '/raw', preview]) assert.equal((await get(route)).statusCode, 409, route);
    const thirdResponse = await app.inject({ method: 'PUT', url: base + '/word-content',
      payload: { text: '合成后续定稿clash', expectedSha: middleSha } });
    assert.equal(thirdResponse.statusCode, 200, thirdResponse.body);
    const thirdSha = sha(fs.readFileSync(source));
    assert.equal(docNow().sha256, thirdSha);
    assert.deepEqual(receipts(), ['']);
    assert.equal((await get(url)).statusCode, 409);
    assert.equal((await get(preview)).statusCode, 409);
    assert.deepEqual((await get(preview + '?currentSha=' + thirdSha)).rawPayload, fs.readFileSync(source));
    fs.renameSync(offlineFile, oldFile);
    assert.equal((await get(url)).statusCode, 409);
    assert.deepEqual(receipts(), ['']);
    fs.writeFileSync(source, original);
    const restoredResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
      payload: { relPath: file.relPath, previewOnly: true } });
    assert.equal(restoredResponse.statusCode, 200, restoredResponse.body);
    assert.equal(restoredResponse.json().document.sha256, oldSha);
    assert.deepEqual((await get(url)).rawPayload, original);
    assert.deepEqual(receipts(), [oldSha]);
    // 已有非空依据不被新冲突摘要替换或改绑。
    fs.writeFileSync(extraFile, historyJson.replaceAll(oldSha, thirdSha));
    const contradicted = await get(url);
    assert.equal(contradicted.statusCode, 409);
    assert.deepEqual(receipts(), [oldSha]);
    assert.equal(fs.readFileSync(oldFile, 'utf8'), historyJson);
    fs.renameSync(extraFile, parkedExtra + '.2');
    assert.deepEqual((await get(url)).rawPayload, original);
    assert.deepEqual(receipts(), [oldSha]);
  }
});

test('M5-27、33 只读库下本机精确行无独立凭据先拒写盘，登记、备份、凭据与文件零变化', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const { createHash } = await import('node:crypto');
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  const get = (url: string) => app.inject({ url });
  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    for (const mode of ['firstList', 'absentList']) {
      for (const op of ['word', 'superdoc', 'register']) {
        const { profile: { caseId }, rootPath } = newCase();
        const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
        const [doc] = listDocuments(caseId);
        const [record] = listTemplateGenerationRecords(caseId, rootPath);
        const id = doc.id.replace('doc_retainer_', 'doc_');
        const base = '/api/documents/' + id, url = base + '/raw?download=1', preview = base + '/docx-preview';
        const source = path.join(rootPath, file.relPath), dir = templateGenerationRecordsDir(rootPath);
        const oldFile = path.join(dir, 'exact.json'), offlineFile = oldFile + '.offline';
        const original = fs.readFileSync(source), oldSha = sha(original);
        const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
        const batch = JSON.parse(historyJson) as { outputFiles: Array<{ downloadUrl: string; sha256?: string }> };
        assert.equal(batch.outputFiles[0].downloadUrl, url);
        assert.equal(batch.outputFiles[0].sha256, oldSha);
        if (mode === 'absentList') delete batch.outputFiles[0].sha256;
        db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
        db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(oldFile, JSON.stringify(batch));
        fs.renameSync(oldFile, offlineFile);
        fs.writeFileSync(source, await pack('合成中间稿' + mode + op));
        const middleResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
          payload: { relPath: file.relPath, previewOnly: true } });
        assert.equal(middleResponse.statusCode, 200, middleResponse.body);
        const middleBytes = fs.readFileSync(source), middleSha = sha(middleBytes);
        assert.equal(middleResponse.json().document.id, id);
        assert.equal(middleResponse.json().document.sha256, middleSha);
        fs.renameSync(offlineFile, oldFile);
        const listResponse = await get('/api/cases/' + caseId + '/template-generations');
        assert.equal(listResponse.statusCode, 200);
        assert.equal(listResponse.json().degraded, true);
        assert.equal((listResponse.json().records[0].outputFiles[0] as { downloadUrl?: string }).downloadUrl, undefined);
        const localRows = () => (db.prepare('SELECT * FROM template_generation_records WHERE case_id=?').all(caseId) as Array<Record<string, unknown>>);
        assert.equal(localRows().length, 1);
        assert.match(String(localRows()[0].output_files_json), /\/api\/documents\/doc_/);
        const receipts = () => (db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map(r => r.sha256);
        assert.deepEqual(receipts(), []);
        const backupDir = path.join(rootPath, '.litigation_index', 'word-backups');
        const backups = () => fs.existsSync(backupDir) ? fs.readdirSync(backupDir).sort().map(n => [n, sha(fs.readFileSync(path.join(backupDir, n)))]) : [];
        const docNow = () => listDocuments(caseId).find(d => d.id === id)!;
        const caseDir = () => fs.readdirSync(rootPath, { recursive: true }).sort()
          .filter(n => fs.statSync(path.join(rootPath, String(n))).isFile())
          .map(n => [String(n), sha(fs.readFileSync(path.join(rootPath, String(n))))]);
        const edit = await pack('合成第三稿' + mode + op);
        if (op === 'register') fs.writeFileSync(source, edit);
        const state = () => ({ disk: sha(fs.readFileSync(source)), doc: docNow(), ev: receipts(), local: localRows(), dir: caseDir(), backups: backups() });
        const before = state();
        db.exec('PRAGMA query_only=ON');
        let blocked;
        try {
          assert.equal((db.prepare('PRAGMA query_only').get() as { query_only: number }).query_only, 1);
          blocked = op === 'word'
            ? await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '合成只读拒写', expectedSha: middleSha } })
            : op === 'superdoc'
              ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: edit,
                headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } })
              : await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
                payload: { relPath: file.relPath, previewOnly: true } });
          assert.equal(blocked.statusCode, 503, blocked.body);
          assert.equal(blocked.json().code, 'RETAINER_EVIDENCE_UNAVAILABLE');
          assert.match(blocked.json().message, /下载依据/);
          assert.deepEqual(state(), before);
        } finally { db.exec('PRAGMA query_only=OFF'); }
        const retried = op === 'word'
          ? await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '合成第三稿' + mode + op, expectedSha: middleSha } })
          : op === 'superdoc'
            ? await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: edit,
              headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } })
            : await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
              payload: { relPath: file.relPath, previewOnly: true } });
        assert.equal(retried.statusCode, 200, retried.body);
        const currentBytes = fs.readFileSync(source), currentSha = sha(currentBytes);
        assert.equal(docNow().sha256, currentSha);
        assert.notEqual(currentSha, middleSha);
        assert.deepEqual(receipts(), []);
        if (op !== 'register') {
          const savedBackups = backups();
          assert.equal(savedBackups.length, 1);
          assert.equal(savedBackups[0][1], middleSha);
        }
        assert.equal((await get(url)).statusCode, 409);
        assert.equal((await get(preview)).statusCode, 409);
        const explicit = await get(preview + '?currentSha=' + currentSha);
        assert.equal(explicit.statusCode, 200);
        assert.deepEqual(explicit.rawPayload, currentBytes);
      }
    }
  }

  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    for (const op of ['word', 'superdoc']) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const base = '/api/documents/' + id, url = base + '/raw?download=1';
      const source = path.join(rootPath, file.relPath);
      const original = fs.readFileSync(source);
      const record = listTemplateGenerationRecords(caseId, rootPath)[0];
      const batch = JSON.parse(JSON.stringify(record).replaceAll(doc.id, id)) as { outputFiles: Array<{ downloadUrl: string; sha256: string }> };
      batch.outputFiles[0].sha256 = original && sha(original);
      const dir = templateGenerationRecordsDir(rootPath);
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      fs.mkdirSync(dir, { recursive: true });
      const oldFile = path.join(dir, 'old.json');
      fs.writeFileSync(oldFile, JSON.stringify(batch));
      fs.writeFileSync(source, await pack('合成中间稿对照' + op));
      const middle = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      assert.equal(middle.statusCode, 200, middle.body);
      const middleSha = middle.json().document.sha256 as string;
      const prior = await get(url);
      assert.equal(prior.statusCode, 409);
      const receipts = db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>;
      assert.deepEqual(receipts.map(r => r.sha256), [sha(original)]);
      const beforeBytes = fs.readFileSync(source);
      const beforeDoc = listDocuments(caseId).find(d => d.id === id)!;
      db.exec('PRAGMA query_only=ON');
      let blocked;
      try {
        blocked = op === 'word'
          ? await app.inject({ method: 'PUT', url: base + '/word-content', payload: { text: '合成已有凭据只读', expectedSha: middleSha } })
          : await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: await pack('合成已有凭据只读'),
            headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } });
        assert.equal(blocked.statusCode, 503, blocked.body);
        assert.deepEqual(fs.readFileSync(source), beforeBytes);
        assert.deepEqual(listDocuments(caseId).find(d => d.id === id), beforeDoc);
        assert.deepEqual((db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map(r => r.sha256), [sha(original)]);
        assert.equal(fs.existsSync(path.join(rootPath, '.litigation_index', 'word-backups')), false);
      } finally { db.exec('PRAGMA query_only=OFF'); }
    }
  }

  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    const { profile: { caseId }, rootPath } = newCase();
    const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
    const [doc] = listDocuments(caseId);
    const [record] = listTemplateGenerationRecords(caseId, rootPath);
    const id = doc.id.replace('doc_retainer_', 'doc_');
    const base = '/api/documents/' + id, url = base + '/raw?download=1';
    const source = path.join(rootPath, file.relPath), dir = templateGenerationRecordsDir(rootPath);
    const oldFile = path.join(dir, 'exact.json'), offlineFile = oldFile + '.offline';
    const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
    db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
    db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(oldFile, historyJson);
    fs.renameSync(oldFile, offlineFile);
    fs.writeFileSync(source, await pack('合成中间稿无目录'));
    const middle = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
      payload: { relPath: file.relPath, previewOnly: true } });
    assert.equal(middle.statusCode, 200, middle.body);
    const middleSha = middle.json().document.sha256 as string;
    fs.renameSync(offlineFile, oldFile);
    assert.equal((await get('/api/cases/' + caseId + '/template-generations')).statusCode, 200);
    assert.equal((db.prepare('SELECT count(*) n FROM template_generation_records WHERE case_id=?').get(caseId) as { n: number }).n, 1);
    const parked = dir + '.parked';
    fs.renameSync(dir, parked);
    assert.equal(fs.existsSync(dir), false);
    const before = { disk: sha(fs.readFileSync(source)), doc: listDocuments(caseId).find(d => d.id === id)! };
    const edit = await pack('合成无目录第三稿');
    db.exec('PRAGMA query_only=ON');
    try {
      const blocked = await app.inject({ method: 'PUT', url: base + '/word-content',
        payload: { text: '合成无目录只读', expectedSha: middleSha } });
      assert.equal(blocked.statusCode, 503, blocked.body);
      assert.equal(sha(fs.readFileSync(source)), before.disk);
      assert.deepEqual(listDocuments(caseId).find(d => d.id === id), before.doc);
      assert.equal(fs.existsSync(path.join(rootPath, '.litigation_index', 'word-backups')), false);
    } finally { db.exec('PRAGMA query_only=OFF'); }
    const saved = await app.inject({ method: 'PUT', url: base + '/superdoc-file', payload: edit,
      headers: { 'content-type': 'application/octet-stream', 'x-source-sha': middleSha } });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(listDocuments(caseId).find(d => d.id === id)!.sha256, sha(fs.readFileSync(source)));
    assert.equal((await get(url)).statusCode, 409);
    assert.equal(fs.existsSync(path.join(parked, 'exact.json')), true);
    assert.equal(fs.readFileSync(path.join(parked, 'exact.json'), 'utf8'), historyJson);
  }

  const ordinary = newCase();
  const ordinaryBytes = await pack('合成普通件');
  const ordinaryRel = '自有普通件.docx';
  fs.writeFileSync(path.join(ordinary.rootPath, ordinaryRel), ordinaryBytes);
  const registered = await app.inject({ method: 'POST', url: '/api/cases/' + ordinary.profile.caseId + '/register-file',
    payload: { relPath: ordinaryRel, previewOnly: true } });
  assert.equal(registered.statusCode, 200, registered.body);
  const ordinaryDoc = registered.json().document as { id: string; sha256: string };
  const saved = await app.inject({ method: 'PUT', url: '/api/documents/' + ordinaryDoc.id + '/word-content',
    payload: { text: '合成普通件编辑稿', expectedSha: ordinaryDoc.sha256 } });
  assert.equal(saved.statusCode, 200, saved.body);
  const ordinaryNow = fs.readFileSync(path.join(ordinary.rootPath, ordinaryRel));
  assert.equal(saved.json().document.sha256, sha(ordinaryNow));
  const ordinaryDownload = await get('/api/documents/' + ordinaryDoc.id + '/raw?download=1');
  assert.equal(ordinaryDownload.statusCode, 200);
  assert.deepEqual(ordinaryDownload.rawPayload, ordinaryNow);
  assert.deepEqual(db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(ordinaryDoc.id), []);
  assert.deepEqual(db.prepare('SELECT id FROM template_generation_records WHERE case_id=?').all(ordinary.profile.caseId), []);
});

test('M5-27、33 先列表遇同号互斥旧记录只保留空身份，不选中间稿且恢复原件补回', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const { createHash } = await import('node:crypto');
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  const get = (url: string) => app.inject({ url });

  const fixture = async (generate: typeof generateRetainerDocuments, order: 'midFirst' | 'oldFirst', op: 'register' | 'word' | 'superdoc') => {
    const { profile: { caseId }, rootPath } = newCase();
    const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
    const [doc] = listDocuments(caseId);
    const [record] = listTemplateGenerationRecords(caseId, rootPath);
    const id = doc.id.replace('doc_retainer_', 'doc_');
    const base = '/api/documents/' + id, url = base + '/raw?download=1', preview = base + '/docx-preview';
    const source = path.join(rootPath, file.relPath), dir = templateGenerationRecordsDir(rootPath);
    const original = fs.readFileSync(source), oldSha = sha(original);
    const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
    const history = JSON.parse(historyJson) as { outputFiles: Array<{ downloadUrl: string; sha256: string }> };
    assert.equal(history.outputFiles[0].downloadUrl, url);
    assert.equal(history.outputFiles[0].sha256, oldSha);
    db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
    db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
    const middleBytes = await pack('合成中间稿' + order + op + caseId);
    fs.writeFileSync(source, middleBytes);
    const middleResponse = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
      payload: { relPath: file.relPath, previewOnly: true } });
    assert.equal(middleResponse.statusCode, 200, middleResponse.body);
    const middleSha = sha(middleBytes);
    assert.equal(middleResponse.json().document.id, id);
    assert.equal(middleResponse.json().document.sha256, middleSha);
    assert.notEqual(middleSha, oldSha);
    fs.mkdirSync(dir, { recursive: true });
    const midFile = path.join(dir, order === 'midFirst' ? 'a-mid.json' : 'z-mid.json');
    const oldFile = path.join(dir, order === 'midFirst' ? 'z-old.json' : 'a-old.json');
    const midJson = historyJson.replaceAll(oldSha, middleSha);
    assert.notEqual(midJson, historyJson);
    fs.writeFileSync(midFile, midJson);
    fs.writeFileSync(oldFile, historyJson);
    const expectedOrder = order === 'midFirst' ? ['a-mid.json', 'z-old.json'] : ['a-old.json', 'z-mid.json'];
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.json')), expectedOrder);
    const caseDir = () => fs.readdirSync(rootPath, { recursive: true }).sort()
      .filter((name) => fs.statSync(path.join(rootPath, String(name))).isFile())
      .map((name) => [String(name), sha(fs.readFileSync(path.join(rootPath, String(name))))]);
    const receipts = () => (db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map((r) => r.sha256);
    const localRows = () => db.prepare('SELECT id, output_files_json FROM template_generation_records WHERE case_id=?').all(caseId) as Array<Record<string, unknown>>;
    return { caseId, rootPath, file, id, base, url, preview, source, dir, midFile, oldFile, midJson, historyJson,
      original, oldSha, middleBytes, middleSha, caseDir, receipts, localRows };
  };

  type InjectResponse = Awaited<ReturnType<typeof app.inject>>;
  const assertListBlocked = async (response: InjectResponse) => {
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().degraded, true);
    assert.match((response.json().warnings as string[]).join(''), /冲突/);
    assert.deepEqual(response.json().records, []);
  };

  const runFlow = async (generate: typeof generateRetainerDocuments, order: 'midFirst' | 'oldFirst', op: 'register' | 'word' | 'superdoc', directFirst: boolean) => {
    const x = await fixture(generate, order, op);
    const untouched = x.caseDir();
    if (directFirst) {
      assert.equal((await get(x.url)).statusCode, 409);
      assert.deepEqual(x.receipts(), ['']);
      assert.deepEqual(x.localRows(), []);
      assert.deepEqual(x.caseDir(), untouched);
      const midPreview = await get(x.preview + '?currentSha=' + x.middleSha);
      assert.equal(midPreview.statusCode, 200);
      assert.deepEqual(midPreview.rawPayload, x.middleBytes);
      assert.deepEqual(x.receipts(), ['']);
    }
    const list = await get('/api/cases/' + x.caseId + '/template-generations');
    await assertListBlocked(list);
    assert.deepEqual(x.receipts(), ['']);
    assert.deepEqual(x.localRows(), []);
    assert.deepEqual(x.caseDir(), untouched);
    assert.equal(fs.readFileSync(x.midFile, 'utf8'), x.midJson);
    assert.equal(fs.readFileSync(x.oldFile, 'utf8'), x.historyJson);

    assert.equal((await get(x.url)).statusCode, 409);
    assert.equal((await get(x.base + '/raw')).statusCode, 409);
    assert.equal((await get(x.preview)).statusCode, 409);
    assert.equal((await get(x.preview + '?currentSha=' + x.oldSha)).statusCode, 409);
    assert.deepEqual((await get(x.preview + '?currentSha=' + x.middleSha)).rawPayload, x.middleBytes);
    assert.deepEqual(x.receipts(), ['']);

    const midParked = x.midFile + '.offline';
    const oldParked = x.oldFile + '.offline';
    fs.renameSync(x.midFile, midParked);
    fs.renameSync(x.oldFile, oldParked);
    for (const route of [x.url, x.base + '/raw', x.preview, x.preview + '?currentSha=' + x.oldSha]) {
      assert.equal((await get(route)).statusCode, 409, route);
    }
    assert.deepEqual((await get(x.preview + '?currentSha=' + x.middleSha)).rawPayload, x.middleBytes);
    assert.deepEqual(x.receipts(), ['']);
    assert.deepEqual(x.localRows(), []);

    const thirdBytes = await pack('合成第三稿' + order + op + x.caseId);
    const thirdResponse = op === 'register'
      ? await (async () => { fs.writeFileSync(x.source, thirdBytes); return app.inject({ method: 'POST', url: '/api/cases/' + x.caseId + '/register-file', payload: { relPath: x.file.relPath, previewOnly: true } }); })()
      : op === 'word'
        ? await app.inject({ method: 'PUT', url: x.base + '/word-content', payload: { text: '合成第三稿' + order + op + x.caseId, expectedSha: x.middleSha } })
        : await app.inject({ method: 'PUT', url: x.base + '/superdoc-file', payload: thirdBytes,
          headers: { 'content-type': 'application/octet-stream', 'x-source-sha': x.middleSha } });
    assert.equal(thirdResponse.statusCode, 200, thirdResponse.body);
    const diskThird = fs.readFileSync(x.source), thirdSha = sha(diskThird);
    assert.equal(thirdResponse.json().document.id, x.id);
    assert.equal(thirdResponse.json().document.sha256, thirdSha);
    assert.notEqual(thirdSha, x.middleSha);
    assert.notEqual(thirdSha, x.oldSha);
    assert.deepEqual(x.receipts(), ['']);
    assert.deepEqual(x.localRows(), []);
    if (op !== 'register') {
      const backupDir = path.join(x.rootPath, '.litigation_index', 'word-backups');
      const backups = fs.readdirSync(backupDir).sort();
      assert.equal(backups.length, 1);
      assert.deepEqual(fs.readFileSync(path.join(backupDir, backups[0])), x.middleBytes);
    }
    for (const route of [x.url, x.base + '/raw', x.preview, x.preview + '?currentSha=' + x.oldSha, x.preview + '?currentSha=' + x.middleSha]) {
      assert.equal((await get(route)).statusCode, 409, route);
    }
    assert.deepEqual((await get(x.preview + '?currentSha=' + thirdSha)).rawPayload, diskThird);
    assert.deepEqual(x.receipts(), ['']);
    assert.deepEqual(x.localRows(), []);

    fs.renameSync(oldParked, x.oldFile);
    fs.writeFileSync(x.source, x.original);
    const restored = await app.inject({ method: 'POST', url: '/api/cases/' + x.caseId + '/register-file',
      payload: { relPath: x.file.relPath, previewOnly: true } });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal(restored.json().document.id, x.id);
    assert.equal(restored.json().document.sha256, x.oldSha);
    const oldDownload = await get(x.url);
    assert.equal(oldDownload.statusCode, 200, oldDownload.body);
    assert.deepEqual(oldDownload.rawPayload, x.original);
    assert.deepEqual(x.receipts(), [x.oldSha]);
    assert.deepEqual((await get(x.preview + '?currentSha=' + x.oldSha)).rawPayload, x.original);
    assert.equal((await get(x.preview + '?currentSha=' + x.middleSha)).statusCode, 409);
    assert.deepEqual(x.localRows(), []);

    fs.renameSync(midParked, x.midFile);
    assert.equal((await get(x.url)).statusCode, 409);
    assert.equal((await get(x.base + '/raw')).statusCode, 409);
    assert.deepEqual(x.receipts(), [x.oldSha]);
    assert.equal(fs.readFileSync(x.oldFile, 'utf8'), x.historyJson);
    const conflictList = await get('/api/cases/' + x.caseId + '/template-generations');
    await assertListBlocked(conflictList);
    assert.deepEqual(x.receipts(), [x.oldSha]);
    assert.deepEqual(x.localRows(), []);
    assert.equal(fs.readFileSync(x.midFile, 'utf8'), x.midJson);
    assert.equal(fs.readFileSync(x.oldFile, 'utf8'), x.historyJson);
    fs.renameSync(x.midFile, midParked);
    assert.deepEqual((await get(x.url)).rawPayload, x.original);
    assert.equal((await get(x.base + '/raw')).statusCode, 200);
    assert.deepEqual(x.receipts(), [x.oldSha]);
  };

  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    for (const order of ['midFirst', 'oldFirst'] as const) {
      for (const op of ['register', 'word', 'superdoc'] as const) {
        await runFlow(generate, order, op, false);
      }
    }
    await runFlow(generate, 'midFirst', 'word', true);
  }
});

test('M5-27、33 互斥旧记录列表在只读库或凭据写失败时明确降级且无副作用', async (t) => {
  const { default: Fastify } = await import('fastify');
  const { registerSystemRoutes } = await import('../routes/system.js');
  const { registerTemplateRoutes } = await import('../routes/templates.js');
  const { templateGenerationRecordsDir } = await import('../templateRegistry.js');
  const { Document, Packer, Paragraph } = await import('docx');
  const { createHash } = await import('node:crypto');
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const pack = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
  const db = getDb();
  const app = Fastify();
  t.after(() => app.close());
  registerSystemRoutes(app);
  registerTemplateRoutes(app);
  for (const generate of [generateRetainer342Documents, generateRetainerDocuments]) {
    for (const mode of ['readonly', 'writeFail'] as const) {
      const { profile: { caseId }, rootPath } = newCase();
      const [file] = (await generate({ ...civilRequest(caseId), documentKinds: ['law_firm_letter'] })).files;
      const [doc] = listDocuments(caseId);
      const [record] = listTemplateGenerationRecords(caseId, rootPath);
      const id = doc.id.replace('doc_retainer_', 'doc_');
      const base = '/api/documents/' + id, url = base + '/raw?download=1';
      const source = path.join(rootPath, file.relPath), dir = templateGenerationRecordsDir(rootPath);
      const original = fs.readFileSync(source), oldSha = sha(original);
      const historyJson = JSON.stringify(record).replaceAll(doc.id, id);
      db.prepare('UPDATE documents SET id=? WHERE id=?').run(id, doc.id);
      db.prepare('DELETE FROM template_generation_records WHERE id=?').run(record.id);
      const middleBytes = await pack('合成互斥中间稿' + mode + caseId);
      fs.writeFileSync(source, middleBytes);
      const middle = await app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/register-file',
        payload: { relPath: file.relPath, previewOnly: true } });
      assert.equal(middle.statusCode, 200, middle.body);
      const middleSha = sha(middleBytes);
      assert.equal(middle.json().document.sha256, middleSha);
      fs.mkdirSync(dir, { recursive: true });
      const midFile = path.join(dir, 'a-mid.json'), oldFile = path.join(dir, 'z-old.json');
      const midJson = historyJson.replaceAll(oldSha, middleSha);
      fs.writeFileSync(midFile, midJson);
      fs.writeFileSync(oldFile, historyJson);
      const snapshot = () => ({
        files: fs.readdirSync(rootPath, { recursive: true }).sort()
          .filter((name) => fs.statSync(path.join(rootPath, String(name))).isFile())
          .map((name) => [String(name), sha(fs.readFileSync(path.join(rootPath, String(name))))]),
        doc: listDocuments(caseId).find((d) => d.id === id)!,
        ev: db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id),
        local: db.prepare('SELECT id, output_files_json FROM template_generation_records WHERE case_id=?').all(caseId),
        mid: fs.readFileSync(midFile, 'utf8'),
        old: fs.readFileSync(oldFile, 'utf8')
      });
      const before = snapshot();
      if (mode === 'readonly') {
        db.exec('PRAGMA query_only=ON');
        try {
          const listed = await app.inject({ url: '/api/cases/' + caseId + '/template-generations' });
          assert.equal(listed.statusCode, 200, listed.body);
          assert.equal(listed.json().degraded, true);
          assert.match((listed.json().warnings as string[]).join(''), /冲突/);
          assert.deepEqual(listed.json().records, []);
          assert.deepEqual(snapshot(), before);
        } finally { db.exec('PRAGMA query_only=OFF'); }
      } else {
        db.exec("CREATE TEMP TRIGGER block_evidence_insert BEFORE INSERT ON retainer_download_evidence BEGIN SELECT RAISE(ABORT,'synthetic evidence write failure'); END");
        try {
          const listed = await app.inject({ url: '/api/cases/' + caseId + '/template-generations' });
          assert.equal(listed.statusCode, 200, listed.body);
          assert.equal(listed.json().degraded, true);
          assert.match((listed.json().warnings as string[]).join(''), /冲突/);
          assert.deepEqual(listed.json().records, []);
          assert.deepEqual(snapshot(), before);
        } finally { db.exec('DROP TRIGGER block_evidence_insert'); }
      }
      const listed = await app.inject({ url: '/api/cases/' + caseId + '/template-generations' });
      assert.equal(listed.statusCode, 200, listed.body);
      assert.equal(listed.json().degraded, true);
      assert.match((listed.json().warnings as string[]).join(''), /冲突/);
      assert.deepEqual(listed.json().records, []);
      assert.deepEqual((db.prepare('SELECT sha256 FROM retainer_download_evidence WHERE document_id=?').all(id) as Array<{ sha256: string }>).map((r) => r.sha256), ['']);
      assert.deepEqual(db.prepare('SELECT id FROM template_generation_records WHERE case_id=?').all(caseId), []);
      assert.equal(fs.readFileSync(midFile, 'utf8'), midJson);
      assert.equal(fs.readFileSync(oldFile, 'utf8'), historyJson);
      fs.renameSync(midFile, midFile + '.offline');
      fs.renameSync(oldFile, oldFile + '.offline');
      assert.equal((await app.inject({ url })).statusCode, 409);
    }
  }
});
