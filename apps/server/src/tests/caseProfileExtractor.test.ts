import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTempDir } from './helpers/winCompat.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-profile-extract-'));
process.env.CASE_STORAGE_ROOT = root;

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { extractCaseProfileFromMaterials, mergeExtractedProfile } = await import('../caseProfileExtractor.js');

after(async () => {
  await closeAllCaseWatchers();
  await removeTempDir(root);
});

test('概况磁盘补读跳过临时文件和冲突目录', async () => {
  const created = createNewCase({ caseName: '虚构噪音材料' });
  for (const rel of ['卷/~$合同.txt', '卷/资料（冲突副本）/起诉状.txt']) {
    const file = path.join(created.rootPath, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '此致示例法院');
  }
  let calls = 0;
  const result = await extractCaseProfileFromMaterials(created.profile.caseId, async () => {
    calls++;
    return { confidence: 1, court: '示例法院' };
  });
  assert.equal(calls, 0);
  assert.equal(result.sourceDocumentCount, 0);
  assert.deepEqual(result.updatedFields, []);
});

test('概况从本地案卷补读并只填写空缺字段', async () => {
  const created = createNewCase({ caseName: '星辰运输合同审核', caseNumber: '', court: '', causeOfAction: '' });
  const caseId = created.profile.caseId;
  const materialDir = path.join(created.rootPath, '02_我方提交材料');
  fs.mkdirSync(materialDir, { recursive: true });
  fs.writeFileSync(
    path.join(materialDir, '运输合同.txt'),
    '甲方：星辰科技有限公司。乙方：远航物流有限公司。双方就国内公路货物运输服务订立本合同。争议由上海市浦东新区人民法院管辖。案号：（2026）沪0115民初123号。案由：运输合同纠纷。',
    'utf-8'
  );

  const result = await extractCaseProfileFromMaterials(caseId, async ({ materials }) => {
    assert.match(materials, /星辰科技有限公司/);
    return {
      caseNumber: '（2026）沪0115民初123号',
      court: '上海市浦东新区人民法院',
      causeOfAction: '运输合同纠纷',
      ourParties: ['星辰科技有限公司'],
      opponentParties: ['远航物流有限公司'],
      confidence: 0.93,
      evidence: [{ field: 'court', source: '02_我方提交材料/运输合同.txt', quote: '争议由上海市浦东新区人民法院管辖' }]
    };
  });

  assert.equal(result.sourceDocumentCount, 1);
  assert.equal(result.diskReadCount, 1);
  assert.equal(result.profile.caseNumber, '（2026）沪0115民初123号');
  assert.equal(result.profile.court, '上海市浦东新区人民法院');
  assert.equal(result.profile.ourParties[0]?.name, '星辰科技有限公司');
  assert.equal(result.profile.opponentParties[0]?.name, '远航物流有限公司');
  assert.equal(result.sources.length, 1);

  const second = await extractCaseProfileFromMaterials(caseId, async () => ({
    caseNumber: '（2099）不应覆盖号',
    court: '不应覆盖法院',
    causeOfAction: '不应覆盖案由',
    ourParties: ['不应覆盖我方'],
    opponentParties: ['不应覆盖对方'],
    confidence: 0.99
  }));
  assert.deepEqual(second.updatedFields, []);
  assert.equal(second.profile.caseNumber, '（2026）沪0115民初123号');
  assert.equal(second.profile.court, '上海市浦东新区人民法院');
  assert.equal(second.profile.ourParties[0]?.name, '星辰科技有限公司');
});

test('合同原窗无案号或案由时不凭高分补写，原文支持且未单列引文的法院与当事人仍可填空', async () => {
  const created = createNewCase({ caseName: '虚构运输合同无案号' });
  fs.writeFileSync(path.join(created.rootPath, '运输合同.txt'),
    '甲方：星辰科技有限公司。乙方：远航物流有限公司。双方就国内公路货物运输服务订立本合同。争议由上海市浦东新区人民法院管辖。');
  const result = await extractCaseProfileFromMaterials(created.profile.caseId, async () => ({
    caseNumber: '（2026）沪0115民初123号', causeOfAction: '运输合同纠纷',
    court: '上海市浦东新区人民法院', ourParties: ['星辰科技有限公司'], confidence: 0.99
  }));
  assert.deepEqual(result.updatedFields, ['court', 'ourParties']);
  assert.equal(result.profile.caseNumber, '');
  assert.equal(result.profile.causeOfAction, '');
  assert.deepEqual(result.sources, []);
  assert.deepEqual(result.candidates.map(item => item.field), ['caseNumber', 'causeOfAction']);
  for (const candidate of result.candidates) {
    assert.equal(candidate.status, 'pending');
    assert.match(candidate.reason || '', /原文窗口未包含/);
  }
});

test('低置信度结果不得补写案件概况', () => {
  const created = createNewCase({ caseName: '低置信度测试案' });
  const merged = mergeExtractedProfile(created.profile, {
    caseNumber: '（2026）猜测001号',
    court: '猜测法院',
    confidence: 0.3
  });
  assert.deepEqual(merged.updatedFields, []);
  assert.deepEqual(merged.patch, {});
});
