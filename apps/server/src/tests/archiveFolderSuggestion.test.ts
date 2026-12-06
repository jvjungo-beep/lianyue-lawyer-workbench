import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_COURT_FOLDER, recommendArchiveFolder } from '@litigation/shared';

test('法院文书优先归入本案真实存在的「法院文件」，不会被排序靠前的答辩意见抢走', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    docType: '民事调解书',
    fileName: '（2026）湘0103民初22274号民事调解书.pdf',
    realDirs: [
      '答辩意见',
      '答辩意见/民事答辩状_张谢欢_20261125-rendered',
      '对方起诉材料',
      '工作底稿',
      '法院文件',
      '法院文件/2026'
    ]
  });
  assert.equal(result.kind, 'existing');
  assert.equal(result.folderPath, DEFAULT_COURT_FOLDER);
});

test('法院文书识别「法院程序文件」「court-docs」等近似目录', () => {
  const program = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    docType: '开庭传票',
    realDirs: ['答辩意见', '法院程序文件', '法院程序文件/2026']
  });
  assert.equal(program.folderPath, '法院程序文件');

  const courtDocs = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    docType: '开庭传票',
    realDirs: ['答辩意见', 'court-docs']
  });
  assert.equal(courtDocs.folderPath, 'court-docs');
});

test('目录名仅仅含有法院，或写成非法院材料时，不能抢走法院文书', () => {
  const loose = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/03_裁定书与判决书',
    docType: '民事裁定书',
    fileName: '裁定书.pdf',
    realDirs: ['与法院沟通记录', '答辩意见']
  });
  assert.equal(loose.kind, 'new');
  assert.equal(loose.folderPath, DEFAULT_COURT_FOLDER);

  const negative = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    docType: '开庭传票',
    fileName: '传票.pdf',
    realDirs: ['非法院材料']
  });
  assert.equal(negative.kind, 'new');
  assert.equal(negative.folderPath, DEFAULT_COURT_FOLDER);
});

test('本案没有法院文书目录时，法院文书建议新建「法院文件」而不是回退到任意真实目录', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    docType: '开庭传票',
    realDirs: ['答辩意见', '对方起诉材料', '工作底稿']
  });
  assert.equal(result.kind, 'new');
  assert.equal(result.folderPath, DEFAULT_COURT_FOLDER);
});

test('模型建议的标准目录真实存在时原样采用', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '04_法院程序文件/01_立案与传票通知',
    docType: '开庭传票',
    realDirs: ['04_法院程序文件', '04_法院程序文件/01_立案与传票通知']
  });
  assert.equal(result.kind, 'existing');
  assert.equal(result.folderPath, '04_法院程序文件/01_立案与传票通知');
});

test('我方答辩材料可以使用真实目录「答辩意见」', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '02_我方提交材料/01_诉状与核心文书',
    docType: '民事答辩状',
    fileName: '民事答辩状_张谢欢.docx',
    realDirs: ['答辩意见', '法院文件', '对方起诉材料']
  });
  assert.equal(result.kind, 'existing');
  assert.equal(result.folderPath, '答辩意见');
});

test('对方材料优先使用对方目录，不会落入我方「答辩意见」', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '03_对方提交材料/01_对方诉状与答辩意见',
    docType: '民事答辩状',
    realDirs: ['答辩意见', '法院文件', '对方起诉材料']
  });
  assert.equal(result.folderPath, '对方起诉材料');
});

test('只有我方答辩目录时，对方材料保留标准目录而不会被误归入', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '03_对方提交材料/01_对方诉状与答辩意见',
    docType: '民事答辩状',
    realDirs: ['答辩意见', '法院文件']
  });
  assert.equal(result.kind, 'template');
  assert.equal(result.folderPath, '03_对方提交材料/01_对方诉状与答辩意见');
});

test('证据材料不会因为泛化的我方关键词落入答辩意见', () => {
  const result = recommendArchiveFolder({
    targetFolderPath: '02_我方提交材料/02_我方证据材料',
    docType: '微信聊天记录',
    realDirs: ['答辩意见', '证据材料', '法院文件']
  });
  assert.equal(result.folderPath, '证据材料');
});
