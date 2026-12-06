import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AiDirDecision } from '../localCaseScanner.js';

const WORKSPACE_ROOT = path.resolve(process.cwd(), '../..');
const testRoot = path.join(WORKSPACE_ROOT, '.test-tmp', 'local-case-scanner');
const storageRoot = path.join(testRoot, 'storage');
const scanTargetRoot = path.join(testRoot, 'local-files');

fs.mkdirSync(storageRoot, { recursive: true });
fs.mkdirSync(scanTargetRoot, { recursive: true });
process.env.CASE_STORAGE_ROOT = storageRoot;

const { registerExistingCaseFolder, createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { listCases, getCaseRow } = await import('../db.js');
const { runtimeConfig } = await import('../config.js');
const { scanLocalCasesWithAi, isContractReviewMatter, isStandaloneContractReviewMatter } = await import('../localCaseScanner.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(testRoot, { recursive: true, force: true });
});

test('AI 递归识别多层目录、独立子项目、四大业务类别，并跳过隐藏与软链目录', async () => {
  const tree = path.join(scanTargetRoot, 'scenario1');
  // 1. 客户集团分组容器（包含常年顾问 + 独立民事诉讼 + 独立刑事控告 + 独立专项非诉）
  fs.mkdirSync(path.join(tree, '星辰科技集团/2025年常年法律顾问'), { recursive: true });
  fs.writeFileSync(path.join(tree, '星辰科技集团/2025年常年法律顾问/2025日常咨询台账.txt'), '日常合同审核记录', 'utf-8');

  // 民事案件内部包含多个子目录（不得拆分）
  fs.mkdirSync(path.join(tree, '星辰科技集团/诉甲公司买卖合同纠纷/01_起诉状与保全'), { recursive: true });
  fs.mkdirSync(path.join(tree, '星辰科技集团/诉甲公司买卖合同纠纷/02_证据材料'), { recursive: true });
  fs.writeFileSync(
    path.join(tree, '星辰科技集团/诉甲公司买卖合同纠纷/01_起诉状与保全/民事起诉状.txt'),
    '原告：星辰科技，被告：甲公司',
    'utf-8'
  );
  fs.writeFileSync(
    path.join(tree, '星辰科技集团/诉甲公司买卖合同纠纷/02_证据材料/送货单.txt'),
    '货物签收单',
    'utf-8'
  );

  fs.mkdirSync(path.join(tree, '星辰科技集团/前高管职务侵占刑事控告'), { recursive: true });
  fs.writeFileSync(
    path.join(tree, '星辰科技集团/前高管职务侵占刑事控告/刑事控告书.txt'),
    '涉嫌职务侵占罪报案材料',
    'utf-8'
  );

  fs.mkdirSync(path.join(tree, '星辰科技集团/B轮融资并购尽调专项'), { recursive: true });
  fs.writeFileSync(
    path.join(tree, '星辰科技集团/B轮融资并购尽调专项/法律尽职调查报告.txt'),
    '专项尽调清单',
    'utf-8'
  );

  // 2. 一级独立刑事辩护案件
  fs.mkdirSync(path.join(tree, '张某某涉嫌诈骗罪一审辩护/会见笔录'), { recursive: true });
  fs.writeFileSync(
    path.join(tree, '张某某涉嫌诈骗罪一审辩护/起诉意见书.txt'),
    '（2026）粤0304刑初88号',
    'utf-8'
  );

  // 3. 杂项工具目录 + 隐藏目录 + node_modules + 符号链接（应跳过）
  fs.mkdirSync(path.join(tree, '律所常用软件安装包'), { recursive: true });
  fs.writeFileSync(path.join(tree, '律所常用软件安装包/setup.exe'), 'binary', 'utf-8');
  fs.mkdirSync(path.join(tree, '.git/objects'), { recursive: true });
  fs.mkdirSync(path.join(tree, 'node_modules/pkg'), { recursive: true });
  fs.symlinkSync(
    path.join(tree, '张某某涉嫌诈骗罪一审辩护'),
    path.join(tree, '链接快捷方式_诈骗案'),
    'dir'
  );

  const visitedSnapshots: string[] = [];
  const summary = await scanLocalCasesWithAi({
    rootPath: tree,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) => {
      const decisions: AiDirDecision[] = [];
      for (const s of snapshots) {
        visitedSnapshots.push(s.relPath);
        if (s.relPath === '星辰科技集团') {
          decisions.push({ relPath: s.relPath, decision: 'expand', reason: '客户分组容器，下含多个独立子项目' });
        } else if (s.relPath === '张某某涉嫌诈骗罪一审辩护') {
          decisions.push({
            relPath: s.relPath,
            decision: 'case',
            category: 'criminal',
            caseName: '张某某涉嫌诈骗罪一审辩护',
            caseNumber: '（2026）粤0304刑初88号',
            isIndependentSubproject: false,
            confidence: 0.96,
            reason: '含会见笔录与起诉意见书，属独立刑事辩护案件'
          });
        } else if (s.relPath === '律所常用软件安装包') {
          decisions.push({ relPath: s.relPath, decision: 'ignore', reason: '非案件软件目录' });
        } else if (s.relPath === '星辰科技集团/2025年常年法律顾问') {
          decisions.push({
            relPath: s.relPath,
            decision: 'case',
            category: 'retainer',
            caseName: '星辰科技集团 2025年常年法律顾问',
            isIndependentSubproject: true,
            parentProject: '星辰科技集团',
            confidence: 0.95,
            reason: '客户名下年度常年法律顾问项目'
          });
        } else if (s.relPath === '星辰科技集团/诉甲公司买卖合同纠纷') {
          decisions.push({
            relPath: s.relPath,
            decision: 'case',
            category: 'civil',
            caseName: '星辰科技诉甲公司买卖合同纠纷',
            isIndependentSubproject: true,
            parentProject: '星辰科技集团',
            confidence: 0.97,
            reason: '含起诉状与证据材料子目录，为独立民商事诉讼'
          });
        } else if (s.relPath === '星辰科技集团/前高管职务侵占刑事控告') {
          decisions.push({
            relPath: s.relPath,
            decision: 'case',
            category: 'criminal',
            caseName: '星辰科技前高管职务侵占刑事控告',
            isIndependentSubproject: true,
            parentProject: '星辰科技集团',
            confidence: 0.94,
            reason: '涉及刑事控告与职务侵占报案材料'
          });
        } else if (s.relPath === '星辰科技集团/B轮融资并购尽调专项') {
          decisions.push({
            relPath: s.relPath,
            decision: 'case',
            category: 'non_litigation',
            caseName: '星辰科技集团B轮融资并购尽调专项',
            isIndependentSubproject: true,
            parentProject: '星辰科技集团',
            confidence: 0.95,
            reason: '投融资法律尽职调查非诉专项'
          });
        } else {
          decisions.push({ relPath: s.relPath, decision: 'ignore', reason: '内部子目录' });
        }
      }
      return decisions;
    }
  });

  assert.equal(summary.counts.total, 5);
  assert.equal(summary.counts.civil, 1);
  assert.equal(summary.counts.criminal, 2);
  assert.equal(summary.counts.retainer, 1);
  assert.equal(summary.counts.non_litigation, 1);

  assert.ok(!visitedSnapshots.some((p) => p.includes('.git') || p.includes('node_modules') || p.includes('链接快捷方式')));
  assert.ok(!visitedSnapshots.some((p) => p.includes('02_证据材料')));

  const subCivil = summary.cases.find((c) => c.relPath === '星辰科技集团/诉甲公司买卖合同纠纷');
  assert.ok(subCivil);
  assert.equal(subCivil.isIndependentSubproject, true);
  assert.equal(subCivil.parentProject, '星辰科技集团');
  assert.equal(subCivil.fileCount, 2);
});

test('合同审查/审核/审阅与协议审查不再作为独立案件登记', async () => {
  const caseDir = path.join(scanTargetRoot, 'scenario-contract-review', '岩羊工贸采购及销售合同审查');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '合同审核意见.txt'), '合同审核意见正文', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({
        relPath: s.relPath,
        decision: 'case' as const,
        category: 'non_litigation' as const,
        caseName: '岩羊工贸采购及销售合同审查',
        confidence: 0.93,
        reason: '含采购订单、销售合同及复函，属合同审查非诉专项'
      }))
  });

  assert.equal(summary.counts.total, 0);
  assert.equal(summary.skippedContractReviewCount, 1);
  assert.equal(summary.cases.length, 0);
});

test('常年顾问容器内的合同审查仍按容器整体保留，不拆成独立案件', async () => {
  const caseDir = path.join(scanTargetRoot, 'scenario-retainer-container', '某公司常年法律顾问（含日常合同审查）');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '合同审核台账.txt'), '日常合同审核记录', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({
        relPath: s.relPath,
        decision: 'case' as const,
        category: 'non_litigation' as const,
        caseName: '某公司常年法律顾问（含日常合同审查）',
        confidence: 0.93,
        reason: '常年法律顾问项目，含日常合同审核'
      }))
  });

  assert.equal(summary.counts.total, 1);
  assert.equal(summary.counts.retainer, 1);
  assert.equal(summary.skippedContractReviewCount, 0);
  assert.equal(summary.cases[0].category, 'retainer');
  assert.match(summary.cases[0].reason, /归类规则：合同审查不计入非诉专项/);
});

test('合同纠纷诉讼案件不受合同审查规则影响', async () => {
  const caseDir = path.join(scanTargetRoot, 'scenario-contract-dispute', '甲公司与乙公司买卖合同纠纷');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '起诉状.txt'), '买卖合同纠纷起诉状', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({
        relPath: s.relPath,
        decision: 'case' as const,
        category: 'civil' as const,
        caseName: '甲公司与乙公司买卖合同纠纷',
        confidence: 0.93,
        reason: '买卖合同纠纷诉讼'
      }))
  });

  assert.equal(summary.counts.total, 1);
  assert.equal(summary.counts.civil, 1);
  assert.equal(summary.skippedContractReviewCount, 0);
});

test('带跨机排除标记的目录扫描与手动登记都跳过', async () => {
  const caseDir = path.join(scanTargetRoot, 'scenario-portable-excluded', '已确认不是案件目录');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '_并非案件项目.md'), '---\n标识类型: 并非案件项目\n---\n', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({
        relPath: s.relPath,
        decision: 'case' as const,
        category: 'civil' as const,
        caseName: '已确认不是案件目录',
        confidence: 0.95,
        reason: '模型误判为案件'
      }))
  });
  assert.equal(summary.counts.total, 0, '带排除标记的目录不得进入候选');

  assert.throws(() => registerExistingCaseFolder({
    rootPath: caseDir,
    caseName: '已确认不是案件目录',
    businessCategory: 'civil'
  }), /并非案件项目|跳过登记/);
});

test('建案入口把非诉合同审查改为常年顾问，已选民事的合同审核保持民事', () => {
  const review = createNewCase({ caseName: '岩羊工贸采购及销售合同审查', businessCategory: 'non_litigation' });
  assert.equal(review.profile.businessCategory, 'retainer');
  const civil = createNewCase({ caseName: '星辰运输合同审核', businessCategory: 'civil' });
  assert.equal(civil.profile.businessCategory, 'civil');
});

test('独立合同审查判定：审查/修改跳过，诉讼/纠纷与常年顾问容器保留', () => {
  for (const text of [
    '岩羊工贸采购及销售合同审查',
    '安徽康富公司合同审阅及归档专项',
    '峻山抗原合同修订（20210506）',
    '杨利群合同审核事务',
    '合同修改意见'
  ]) {
    assert.equal(isStandaloneContractReviewMatter([text]), true, text);
  }
  for (const text of [
    '甲公司与乙公司买卖合同纠纷',
    '某公司常年法律顾问（含日常合同审查）',
    '某公司常年顾问项目',
    '张前进个人合同审核常顾服务',
    '祥祺酒店2023年度常顾事务（KTV承包合同审核）',
    '分享投资保密协议及样本保真机合同起草',
    'B轮融资并购尽调专项'
  ]) {
    assert.equal(isStandaloneContractReviewMatter([text]), false, text);
  }
});

test('合同审查归类规则识别常见表述，且不误伤合同起草与尽调专项', () => {
  for (const text of [
    '岩羊工贸采购及销售合同审查',
    '杨雄鹏框架性销售服务合同审核',
    '安徽康富公司合同审阅及归档专项',
    '赵磊合伙人投资合作协议审查',
    '图样公司话费充值渠道协议审核',
    '骏山生物合同修订（20210410）',
    '合同修改意见',
    '修改合同',
    '审查合同',
    '审合同'
  ]) {
    assert.equal(isContractReviewMatter([text]), true, text);
  }
  for (const text of [
    '分享投资保密协议及样本保真机合同起草',
    '广东经纬中和抗体软件开发服务合同起草',
    'B轮融资并购尽调专项',
    '港丰集团合同风控培训专项',
    '凤天大厦装修改造工程合同专项'
  ]) {
    assert.equal(isContractReviewMatter([text]), false, text);
  }
});

test('尽调目录内出现合同审查文件时，仅按案件名/目录名判定，不改判尽调专项', async () => {
  const caseDir = path.join(scanTargetRoot, 'scenario-dd-contract-file', 'B轮融资并购尽调专项');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '合同审查清单.txt'), '尽调清单中的合同审查项', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => ({
        relPath: s.relPath,
        decision: 'case' as const,
        category: 'non_litigation' as const,
        caseName: 'B轮融资并购尽调专项',
        confidence: 0.93,
        reason: '投融资法律尽职调查非诉专项'
      }))
  });

  assert.equal(summary.cases[0].category, 'non_litigation');
  assert.equal(summary.counts.non_litigation, 1);
});

test('命名模糊目录触发 inspect 只读抽样文件后再由 AI 精准分类', async () => {
  const tree = path.join(scanTargetRoot, 'scenario2');
  const ambiguousDir = path.join(tree, '项目A_2026');
  fs.mkdirSync(ambiguousDir, { recursive: true });
  fs.writeFileSync(
    path.join(ambiguousDir, '服务方案.txt'),
    '关于华海新能源IPO上市前股权架构重组及专项合规法律意见书工作备忘录',
    'utf-8'
  );

  const summary = await scanLocalCasesWithAi({
    rootPath: tree,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots, allowInspect }) =>
      snapshots.map((s) => {
        if (allowInspect && !s.contentExcerpts) {
          return { relPath: s.relPath, decision: 'inspect', reason: '目录名不明确，需抽样阅读文档内容' };
        }
        assert.ok(s.contentExcerpts?.includes('IPO上市前股权架构重组'));
        return {
          relPath: s.relPath,
          decision: 'case',
          category: 'non_litigation',
          caseName: '华海新能源IPO前股权重组与合规专项',
          confidence: 0.93,
          reason: '文档摘要显示为IPO前专项非诉法律服务'
        };
      })
  });

  // 根目录本身也作为候选参与抽样判定（保证「直接选中案件文件夹」可被识别），故抽样计数为 2
  assert.equal(summary.contentSampledCount, 2);
  assert.equal(summary.counts.total, 1);
  assert.equal(summary.counts.non_litigation, 1);
  assert.equal(summary.cases[0].inspectedContent, true);
});

test('支持父目录既是主案件又挂接独立子项目（alsoExpandSubdirs）', async () => {
  const tree = path.join(scanTargetRoot, 'scenario3');
  const parentDir = path.join(tree, '远洋物流常年法律顾问');
  fs.mkdirSync(path.join(parentDir, '2026日常咨询记录'), { recursive: true });
  fs.mkdirSync(path.join(parentDir, '独立子项目_海上货运代理纠纷仲裁'), { recursive: true });
  fs.writeFileSync(path.join(parentDir, '2026日常咨询记录/合同审查台账.txt'), '日常审合同', 'utf-8');
  fs.writeFileSync(path.join(parentDir, '独立子项目_海上货运代理纠纷仲裁/仲裁申请书.txt'), '海事仲裁申请书', 'utf-8');

  const summary = await scanLocalCasesWithAi({
    rootPath: tree,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => {
        if (s.relPath === '远洋物流常年法律顾问') {
          return {
            relPath: s.relPath,
            decision: 'case',
            category: 'retainer',
            caseName: '远洋物流常年法律顾问',
            alsoExpandSubdirs: true,
            expandSubdirNames: ['独立子项目_海上货运代理纠纷仲裁'],
            reason: '自身为常年顾问主项目，但下挂独立海事仲裁子项目'
          };
        }
        if (s.relPath === '远洋物流常年法律顾问/独立子项目_海上货运代理纠纷仲裁') {
          return {
            relPath: s.relPath,
            decision: 'case',
            category: 'civil',
            caseName: '远洋物流海上货运代理纠纷仲裁案',
            isIndependentSubproject: true,
            parentProject: '远洋物流常年法律顾问',
            reason: '从常年顾问下拆出的独立民商事仲裁案件'
          };
        }
        return { relPath: s.relPath, decision: 'ignore', reason: '内部资料目录' };
      })
  });

  assert.equal(summary.counts.total, 2);
  assert.equal(summary.counts.retainer, 1);
  assert.equal(summary.counts.civil, 1);
});

test('隐私模式禁止云端模型时，默认 AI 扫描必须明确拦截', async () => {
  const tree = path.join(scanTargetRoot, 'scenario4');
  fs.mkdirSync(path.join(tree, '测试目录'), { recursive: true });

  const savedAllowCloud = runtimeConfig.allowCloudModels;
  const savedProvider = runtimeConfig.chatProvider;
  const savedBaseUrl = runtimeConfig.chatBaseUrl;
  try {
    runtimeConfig.allowCloudModels = false;
    runtimeConfig.chatProvider = 'openai-compatible';
    runtimeConfig.chatBaseUrl = 'https://dashscope.aliyuncs.com/compatible-mode/v1';

    await assert.rejects(
      () => scanLocalCasesWithAi({ rootPath: tree }),
      /隐私模式已禁止云端模型/
    );
  } finally {
    runtimeConfig.allowCloudModels = savedAllowCloud;
    runtimeConfig.chatProvider = savedProvider;
    runtimeConfig.chatBaseUrl = savedBaseUrl;
  }
});

test('registerExistingCaseFolder 无侵入登记原目录且幂等不重复写入模板文件夹', () => {
  const rawCaseDir = path.join(scanTargetRoot, 'external-case-no-mutation');
  fs.mkdirSync(rawCaseDir, { recursive: true });
  const originalFile = path.join(rawCaseDir, '刑事辩护词.txt');
  fs.writeFileSync(originalFile, '原始辩护词正文', 'utf-8');

  const beforeEntries = fs.readdirSync(rawCaseDir);
  const first = registerExistingCaseFolder({
    rootPath: rawCaseDir,
    caseName: '王某涉税刑事辩护案',
    businessCategory: 'criminal',
    caseNumber: '（2026）粤03刑初19号',
    notes: 'AI 扫描登记'
  });

  assert.equal(first.existed, false);
  assert.equal(first.profile.businessCategory, 'criminal');

  const afterEntries = fs.readdirSync(rawCaseDir).sort();
  assert.deepEqual(afterEntries, [...beforeEntries, '_案件元数据.json'].sort());
  assert.equal(fs.existsSync(path.join(rawCaseDir, '01_基础信息与代理手续')), false);
  assert.equal(fs.readFileSync(originalFile, 'utf-8'), '原始辩护词正文');

  const second = registerExistingCaseFolder({
    rootPath: rawCaseDir,
    caseName: '王某涉税刑事辩护案',
    businessCategory: 'criminal'
  });
  assert.equal(second.existed, true);
  assert.equal(second.profile.caseId, first.profile.caseId);

  const row = getCaseRow(first.profile.caseId);
  assert.equal(row?.profile.businessCategory, 'criminal');
  const listed = listCases().find((c) => c.id === first.profile.caseId);
  assert.equal(listed?.businessCategory, 'criminal');
});

test('用户直接选中单个案件文件夹时，根目录本身被识别为案件（不再只扫子目录）', async () => {
  // 复现「样例仲裁案」：根目录直接放着仲裁材料，另有 工作区/成果 两个内部子目录
  const tree = path.join(scanTargetRoot, 'scenario-root-case');
  const caseDir = path.join(tree, '样例仲裁案');
  fs.mkdirSync(path.join(caseDir, '工作区', '材料'), { recursive: true });
  fs.mkdirSync(path.join(caseDir, '成果'), { recursive: true });
  fs.writeFileSync(path.join(caseDir, '仲裁申请书及证据目录.pdf'), '仲裁申请书正文', 'utf-8');
  fs.writeFileSync(path.join(caseDir, '组庭通知和仲裁员声明.pdf'), '组庭通知', 'utf-8');

  const visited: string[] = [];
  const summary = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => {
        visited.push(s.relPath);
        if (s.relPath === '.') {
          return {
            relPath: s.relPath,
            decision: 'case' as const,
            category: 'civil' as const,
            caseName: '样例仲裁案',
            confidence: 0.93,
            reason: '根目录直接存放仲裁申请书与组庭通知，属独立仲裁案件'
          };
        }
        return { relPath: s.relPath, decision: 'ignore' as const, reason: '案件内部归档子目录' };
      })
  });

  assert.ok(visited.includes('.'), '扫描根目录本身必须送交 AI 判定');
  assert.equal(summary.counts.total, 1);
  assert.equal(summary.counts.civil, 1);
  const found = summary.cases[0];
  assert.equal(found.caseName, '样例仲裁案');
  assert.equal(found.relPath, '样例仲裁案', '根目录展示名应为文件夹名，不应是 "."');
  assert.equal(path.resolve(found.absPath), path.resolve(caseDir));
});

test('根目录容器误判保护：无直属文件且子目录过多时按容器展开，不合并成一个案件', async () => {
  const tree = path.join(scanTargetRoot, 'scenario-root-container');
  const container = path.join(tree, '全部案件分组');
  for (let i = 1; i <= 10; i++) {
    const child = path.join(container, `第${i}个独立案件`);
    fs.mkdirSync(child, { recursive: true });
    fs.writeFileSync(path.join(child, '起诉状.txt'), `案件${i}起诉状`, 'utf-8');
  }

  const summary = await scanLocalCasesWithAi({
    rootPath: container,
    modelLabelOverride: 'Qwen 测试模拟器',
    classifierOverride: async ({ snapshots }) =>
      snapshots.map((s) => {
        if (s.relPath === '.') {
          // 故意让 AI 把容器误判成单个案件，验证代码侧保护
          return { relPath: s.relPath, decision: 'case' as const, category: 'civil' as const, caseName: '误判的容器', confidence: 0.6, reason: '模拟误判' };
        }
        return { relPath: s.relPath, decision: 'case' as const, category: 'civil' as const, caseName: s.name, confidence: 0.95, reason: '独立案件目录' };
      })
  });

  assert.equal(summary.cases.some((c) => c.caseName === '误判的容器'), false, '容器不应被当作单个案件');
  assert.equal(summary.counts.total, 10, '应展开为 10 个独立案件');
});

test('模型响应必须完整唯一覆盖本批 relPath，缺失、重复、错位均拒绝且不再文件名兜底', async () => {
  const tree = path.join(scanTargetRoot, 'scenario-strict-response');
  const caseDir = path.join(tree, '严格响应合同纠纷案');
  fs.mkdirSync(caseDir, { recursive: true });
  fs.writeFileSync(path.join(caseDir, '民事起诉状.txt'), '虚构起诉状正文', 'utf-8');
  const valid = { relPath: '.', decision: 'case' as const, category: 'civil' as const, caseName: '严格响应合同纠纷案', confidence: 0.9, reason: '虚构测试' };
  const invalidResponses: AiDirDecision[][] = [
    [],
    [valid, valid],
    [{ ...valid, relPath: '严格响应合同纠纷案' }],
    [{ ...valid, relPath: '.' }, { ...valid, relPath: '额外目录' }]
  ];
  for (const response of invalidResponses) {
    await assert.rejects(
      scanLocalCasesWithAi({ rootPath: caseDir, modelLabelOverride: '纯本地虚构分类器', classifierOverride: async () => response }),
      /完整唯一覆盖|relPath/
    );
  }
  const accepted = await scanLocalCasesWithAi({
    rootPath: caseDir,
    modelLabelOverride: '纯本地虚构分类器',
    classifierOverride: async () => [valid]
  });
  assert.equal(accepted.counts.total, 1);
});
