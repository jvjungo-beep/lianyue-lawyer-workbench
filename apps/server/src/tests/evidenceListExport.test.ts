import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mammoth from 'mammoth';
import { removeTempDir } from './helpers/winCompat.js';

/**
 * R-06 证据目录导出回归：
 * 1. 规则模块与 skills/evidence-list/SKILL.md 的编号/来源/页数/证明目的规则一致（读取 SKILL.md 断言）；
 * 2. 规则模块按技能编排顺序编号，并判定来源、页数、证明目的、原始文件路径；
 * 3. 导出路由 + DOCX 生成共用规则，mammoth 回读逐项断言字段；
 * 4. 显式选材时按目录判定我方/对方/法院来源；手工条目也走同一套归一规则；
 * 5. 本案没有我方证据材料时明确 400，不生成空清单。
 */

const WORKSPACE_ROOT = path.resolve(process.cwd(), '../..');
const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-evidence-list-'));
process.env.CASE_STORAGE_ROOT = storageRoot;

const { createApp } = await import('../index.js');
const { closeAllCaseWatchers, createNewCase } = await import('../caseManager.js');
const { getDocumentPages, listDocuments, upsertDocument } = await import('../db.js');
const {
  EVIDENCE_LIST_FIELDS,
  EVIDENCE_LIST_SKILL_PATH,
  EVIDENCE_ORDER_STAGES,
  EVIDENCE_SOURCE_FORMS,
  OUR_EVIDENCE_FOLDER,
  PURPOSE_PLACEHOLDER,
  buildEvidenceListEntries,
  normalizeEvidenceListEntries
} = await import('../evidenceListRules.js');

const app = await createApp();
const HEADERS = { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1', host: '127.0.0.1:3090' };

after(async () => {
  await app.close();
  await closeAllCaseWatchers();
  await removeTempDir(storageRoot);
});

interface SeedDoc {
  folderPath: string;
  fileName: string;
  summary?: string;
  pageCount?: number;
  docType?: string;
  partyRole?: 'ours' | 'opponent' | 'court' | 'third_party';
}

function seedCaseWithDocuments(caseName: string, docs: SeedDoc[]) {
  const created = createNewCase({ caseName });
  const caseId = created.profile.caseId;
  const now = new Date().toISOString();
  const ids = docs.map((doc, index) => {
    const relPath = `${doc.folderPath}/${doc.fileName}`;
    const absPath = path.join(created.rootPath, ...relPath.split('/'));
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, `虚构证据正文：${doc.fileName}`);
    const id = `doc_${caseId}_${index}`;
    upsertDocument({
      id,
      caseId,
      folderPath: doc.folderPath,
      fileName: doc.fileName,
      originalFileName: doc.fileName,
      relPath,
      ext: path.extname(doc.fileName).toLowerCase(),
      mimeType: 'application/octet-stream',
      sizeBytes: fs.statSync(absPath).size,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex'),
      pageCount: doc.pageCount ?? 1,
      parseStatus: 'ready',
      docType: doc.docType,
      partyRole: doc.partyRole,
      summary: doc.summary,
      isArchived: true,
      needsReview: false,
      createdAt: now,
      updatedAt: now
    });
    return id;
  });
  return { caseId, rootPath: created.rootPath, ids };
}

async function readDocxText(absPath: string): Promise<string> {
  const { value } = await mammoth.extractRawText({ buffer: fs.readFileSync(absPath) });
  return value;
}

async function exportEvidenceList(caseId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/cases/${caseId}/export/evidence-list`,
    headers: HEADERS,
    payload
  });
}

test('规则模块与 skills/evidence-list/SKILL.md 的编号/来源/页数/证明目的规则一致', () => {
  const skillPath = path.join(WORKSPACE_ROOT, EVIDENCE_LIST_SKILL_PATH);
  assert.equal(fs.existsSync(skillPath), true, `技能文档应存在：${EVIDENCE_LIST_SKILL_PATH}`);
  const skill = fs.readFileSync(skillPath, 'utf-8');

  // 字段规则：SKILL.md 第 3 条列出的字段必须与规则模块声明逐项对应。
  assert.deepEqual([...EVIDENCE_LIST_FIELDS], ['证据序号', '证据名称', '来源/形式', '页数', '证明目的']);
  for (const field of EVIDENCE_LIST_FIELDS) {
    assert.ok(skill.includes(field), `SKILL.md 应声明字段「${field}」`);
  }
  // 来源/形式口径：规则模块只会产出 SKILL.md 点名的形式。
  for (const form of EVIDENCE_SOURCE_FORMS) {
    assert.ok(skill.includes(form), `SKILL.md 应声明来源/形式「${form}」`);
  }
  // 编排顺序：先基础法律关系 → 再履约过程 → 再违约/催告/损失计算。
  assert.ok(
    skill.includes('先基础法律关系') && skill.includes('再履约过程') && skill.includes('再违约/催告/损失计算'),
    'SKILL.md 应声明证据编排顺序'
  );
  assert.deepEqual(
    EVIDENCE_ORDER_STAGES.map((stage) => stage.key),
    ['基础法律关系', '履约过程', '违约/催告', '损失计算', '其他']
  );
  // 「其他」是规则模块的兜底阶段，SKILL.md 只点名前四个阶段。
  for (const stage of EVIDENCE_ORDER_STAGES.filter((item) => item.key !== '其他')) {
    assert.ok(skill.includes(stage.key), `SKILL.md 应包含编排阶段「${stage.key}」`);
  }
  // 我方证据材料目录与证明目的占位口径。
  assert.ok(skill.includes(OUR_EVIDENCE_FOLDER), 'SKILL.md 应指定我方证据材料目录');
  assert.ok(PURPOSE_PLACEHOLDER.includes('待律师') && PURPOSE_PLACEHOLDER.includes('证明目的'));

  // 预览/登记/导出路径不得为生成目录调用 OCR 或视觉模型。
  const rulesSource = fs.readFileSync(path.join(WORKSPACE_ROOT, 'apps/server/src/evidenceListRules.ts'), 'utf-8');
  for (const banned of ['lianyueOcrClient', 'docParser', 'parseDocumentFile', 'visionRecognizer', 'chatModel', 'fetch(']) {
    assert.equal(rulesSource.includes(banned), false, `证据目录规则不得依赖 ${banned}`);
  }
});

test('规则模块按技能顺序编号，并判定来源、页数与证明目的', () => {
  const docs = [
    {
      fileName: '20260110_催款函_铭远置业.pdf',
      folderPath: OUR_EVIDENCE_FOLDER,
      relPath: `${OUR_EVIDENCE_FOLDER}/20260110_催款函_铭远置业.pdf`,
      ext: '.pdf',
      pageCount: 2,
      summary: '2026年1月10日发函催告被告支付欠付工程款'
    },
    {
      fileName: '20240318_证据1_幕墙施工合同_双方盖章.pdf',
      folderPath: OUR_EVIDENCE_FOLDER,
      relPath: `${OUR_EVIDENCE_FOLDER}/20240318_证据1_幕墙施工合同_双方盖章.pdf`,
      ext: '.pdf',
      pageCount: 12,
      summary: '约定工程总价1800万元、28天默示结算及逾期违约金'
    },
    {
      fileName: '20251012_工程结算确认单.xlsx',
      folderPath: OUR_EVIDENCE_FOLDER,
      relPath: `${OUR_EVIDENCE_FOLDER}/20251012_工程结算确认单.xlsx`,
      ext: '.xlsx',
      pageCount: 3,
      summary: ''
    },
    {
      fileName: '20260205_微信聊天记录.png',
      folderPath: '03_对方提交材料/02_对方证据材料',
      relPath: '03_对方提交材料/02_对方证据材料/20260205_微信聊天记录.png',
      ext: '.png',
      pageCount: 0,
      summary: '被告项目负责人确认尚欠485万元'
    },
    {
      fileName: '20260122_开庭传票.pdf',
      folderPath: '04_法院程序文件/01_立案与传票通知',
      relPath: '04_法院程序文件/01_立案与传票通知/20260122_开庭传票.pdf',
      ext: '.pdf',
      pageCount: 1,
      summary: '定于2026年3月10日第三法庭开庭'
    }
  ];

  const entries = buildEvidenceListEntries(docs);
  assert.deepEqual(entries.map((entry) => entry.indexLabel), ['证据1', '证据2', '证据3', '证据4', '证据5']);
  assert.deepEqual(entries.map((entry) => entry.name), [
    '幕墙施工合同 双方盖章',
    '工程结算确认单',
    '微信聊天记录',
    '催款函 铭远置业',
    '开庭传票'
  ]);
  assert.deepEqual(entries.map((entry) => entry.source), ['我方', '我方', '对方', '我方', '法院']);
  assert.deepEqual(entries.map((entry) => entry.sourceForm), [
    '复印件（核对原件）',
    '电子数据打印件',
    '电子数据截图',
    '复印件（核对原件）',
    '复印件（核对原件）'
  ]);
  assert.deepEqual(entries.map((entry) => entry.pageCount), [12, 3, 1, 2, 1]);
  assert.equal(entries[0].purpose, '约定工程总价1800万元、28天默示结算及逾期违约金');
  assert.equal(entries[1].purpose, PURPOSE_PLACEHOLDER, '没有材料摘要时必须给明确的律师占位');
  assert.ok(entries.every((entry) => entry.relPath.length > 0), '每条都必须保留原始文件路径');

  // 手工/对话条目同样归一：旧机械文案被替换，缺省编号与来源补齐。
  const normalized = normalizeEvidenceListEntries([
    { name: '合同复印件', purpose: '待填写证明目的', pageCount: 0 },
    { indexLabel: '证据九', name: '律师函', source: '我方', sourceForm: '原件核对', pageCount: 2, purpose: '催告被告履行' }
  ]);
  assert.equal(normalized[0].indexLabel, '证据1');
  assert.equal(normalized[0].source, '我方');
  assert.equal(normalized[0].pageCount, 1);
  assert.equal(normalized[0].purpose, PURPOSE_PLACEHOLDER);
  assert.equal(normalized[1].indexLabel, '证据九');
  assert.equal(normalized[1].purpose, '催告被告履行');
});

test('默认导出只收我方证据材料，DOCX 回读逐项断言编号/来源/页码/证明目的/原始路径', async () => {
  const ours = OUR_EVIDENCE_FOLDER;
  const seeded = seedCaseWithDocuments('证据目录导出默认选材案', [
    {
      folderPath: ours,
      fileName: '20260110_催款函_铭远置业.pdf',
      pageCount: 2,
      summary: ''
    },
    {
      folderPath: ours,
      fileName: '20240318_证据1_幕墙施工合同_双方盖章.pdf',
      pageCount: 12,
      summary: '约定工程总价1800万元、28天默示结算及逾期违约金'
    },
    {
      folderPath: ours,
      fileName: '20250930_微信聊天记录.png',
      pageCount: 2,
      summary: '被告项目负责人确认尚欠485万元'
    },
    {
      folderPath: '03_对方提交材料/02_对方证据材料',
      fileName: '20260205_对方答辩状.pdf',
      pageCount: 4,
      summary: '被告否认增项并主张抵扣'
    },
    {
      folderPath: '04_法院程序文件/01_立案与传票通知',
      fileName: '20260122_开庭传票.pdf',
      pageCount: 1,
      summary: '定于2026年3月10日开庭'
    }
  ]);

  const response = await exportEvidenceList(seeded.caseId, {});
  assert.equal(response.statusCode, 200, response.body);
  const json = response.json();
  const entries = json.entries as Array<Record<string, unknown>>;
  assert.equal(entries.length, 3, '默认只收 02_我方证据材料');
  assert.deepEqual(entries.map((entry) => entry.indexLabel), ['证据1', '证据2', '证据3']);
  assert.deepEqual(entries.map((entry) => entry.source), ['我方', '我方', '我方']);
  assert.deepEqual(entries.map((entry) => entry.name), ['幕墙施工合同 双方盖章', '微信聊天记录', '催款函 铭远置业']);
  assert.equal(entries[0].purpose, '约定工程总价1800万元、28天默示结算及逾期违约金');
  assert.equal(entries[1].purpose, '被告项目负责人确认尚欠485万元');
  assert.equal(entries[2].purpose, PURPOSE_PLACEHOLDER, '没有摘要的条目必须落到明确占位');
  assert.equal(entries[0].relPath, `${ours}/20240318_证据1_幕墙施工合同_双方盖章.pdf`);

  const doc = json.document as { relPath: string };
  const docxPath = path.join(seeded.rootPath, ...doc.relPath.split('/'));
  assert.equal(fs.existsSync(docxPath), true, 'DOCX 应已落盘到办案工作底稿');
  assert.ok(doc.relPath.includes('05_办案工作底稿/01_证据目录与清单'));

  const text = await readDocxText(docxPath);
  // 表头与字段
  for (const header of ['序号', '证据名称', '来源及形式', '页数', '证明目的', '原始文件路径']) {
    assert.ok(text.includes(header), `DOCX 应包含表头「${header}」`);
  }
  // 逐项断言：编号、名称、来源、页码、证明目的、原始文件路径
  assert.ok(text.includes('证据1'));
  assert.ok(text.includes('幕墙施工合同 双方盖章'));
  assert.ok(text.includes('我方｜复印件（核对原件）'));
  assert.ok(text.includes('12'));
  assert.ok(text.includes('约定工程总价1800万元、28天默示结算及逾期违约金'));
  assert.ok(text.includes(`${ours}/20240318_证据1_幕墙施工合同_双方盖章.pdf`));
  assert.ok(text.includes('我方｜电子数据截图'));
  assert.ok(text.includes('被告项目负责人确认尚欠485万元'));
  assert.ok(text.includes('待律师填写'), 'DOCX 必须出现明确占位而不是机械文案');
  assert.ok(text.includes('须由承办律师结合诉讼请求与构成要件补全'), 'DOCX 应提示律师补全占位');
  // 默认导出不得混入对方/法院材料
  assert.equal(text.includes('对方答辩状'), false);
  assert.equal(text.includes('开庭传票'), false);
  // 编排顺序：合同（基础法律关系）在催告函（违约/催告）之前
  assert.ok(text.indexOf('幕墙施工合同 双方盖章') < text.indexOf('催款函 铭远置业'), '证据编号应符合技能编排顺序');
});

test('显式选材按目录判定我方/对方/法院来源，手工条目也走同一套规则', async () => {
  const seeded = seedCaseWithDocuments('证据目录显式选材案', [
    {
      folderPath: OUR_EVIDENCE_FOLDER,
      fileName: '20240318_证据1_幕墙施工合同_双方盖章.pdf',
      pageCount: 12,
      summary: '约定工程总价1800万元'
    },
    {
      folderPath: '03_对方提交材料/02_对方证据材料',
      fileName: '20260205_微信聊天记录.png',
      pageCount: 2,
      summary: '被告项目负责人确认尚欠485万元'
    },
    {
      folderPath: '04_法院程序文件/01_立案与传票通知',
      fileName: '20260122_开庭传票.pdf',
      pageCount: 1,
      summary: '定于2026年3月10日开庭'
    }
  ]);

  const explicit = await exportEvidenceList(seeded.caseId, { documentIds: seeded.ids });
  assert.equal(explicit.statusCode, 200, explicit.body);
  const explicitEntries = explicit.json().entries as Array<Record<string, unknown>>;
  assert.deepEqual(explicitEntries.map((entry) => entry.source), ['我方', '对方', '法院']);
  assert.deepEqual(explicitEntries.map((entry) => entry.pageCount), [12, 2, 1]);
  assert.ok(explicitEntries.every((entry) => typeof entry.relPath === 'string' && entry.relPath.length > 0));

  const explicitDoc = explicit.json().document as { relPath: string };
  const explicitText = await readDocxText(path.join(seeded.rootPath, ...explicitDoc.relPath.split('/')));
  assert.ok(explicitText.includes('对方｜电子数据截图'));
  assert.ok(explicitText.includes('法院｜复印件（核对原件）'));
  assert.ok(explicitText.includes('04_法院程序文件/01_立案与传票通知/20260122_开庭传票.pdf'));

  // 前端/对话工具传入的手工条目：编号补齐、旧机械文案替换、来源缺省我方。
  const manual = await exportEvidenceList(seeded.caseId, {
    title: '证 据 目 录（手工条目）',
    entries: [
      { name: '施工合同（手工录入）', sourceForm: '原件核对', pageCount: 5, purpose: '待填写证明目的' },
      { name: '付款回单汇总', sourceForm: '电子数据打印件', pageCount: 3, purpose: '证明被告已付款1380万元' }
    ]
  });
  assert.equal(manual.statusCode, 200, manual.body);
  const manualEntries = manual.json().entries as Array<Record<string, unknown>>;
  assert.deepEqual(manualEntries.map((entry) => entry.indexLabel), ['证据1', '证据2']);
  assert.deepEqual(manualEntries.map((entry) => entry.source), ['我方', '我方']);
  assert.equal(manualEntries[0].purpose, PURPOSE_PLACEHOLDER);
  assert.equal(manualEntries[1].purpose, '证明被告已付款1380万元');

  const manualDoc = manual.json().document as { relPath: string };
  const manualText = await readDocxText(path.join(seeded.rootPath, ...manualDoc.relPath.split('/')));
  assert.ok(manualText.includes('证 据 目 录（手工条目）'));
  assert.ok(manualText.includes('待律师填写'));
  assert.ok(manualText.includes('证明被告已付款1380万元'));
});

test('默认选材区分子目录和同前缀旁支，显式选材保留角色，非法小数页数用占位值', async () => {
  const seeded = seedCaseWithDocuments('目录边界', [
    { folderPath: OUR_EVIDENCE_FOLDER + '/附件', fileName: '应收录.pdf' },
    { folderPath: OUR_EVIDENCE_FOLDER + '-不提交', fileName: '旁支.pdf' },
    { folderPath: '02_我方提交材料-备查', fileName: '对方留存.pdf', partyRole: 'opponent' },
    { folderPath: '03_对方提交材料-备查', fileName: '我方留存.pdf', partyRole: 'ours' }
  ]);
  const defaults = await exportEvidenceList(seeded.caseId, {});
  assert.equal(defaults.statusCode, 200);
  assert.deepEqual(defaults.json().entries.map((entry: { name: string }) => entry.name), ['应收录']);
  const text = await readDocxText(path.join(seeded.rootPath, defaults.json().document.relPath));
  assert.match(text, /应收录/);
  assert.doesNotMatch(text, /旁支|不提交/);
  const explicit = await exportEvidenceList(seeded.caseId, { documentIds: seeded.ids.slice(2) });
  assert.equal(explicit.statusCode, 200);
  assert.deepEqual(explicit.json().entries.map((entry: { source: string }) => entry.source), ['对方', '我方']);
  const manual = await exportEvidenceList(seeded.caseId, {
    entries: [{ name: '小数', pageCount: 3.8 }, { name: '正整数', pageCount: '4' }]
  });
  assert.deepEqual(manual.json().entries.map((entry: { pageCount: number }) => entry.pageCount), [1, 4]);
});

test('本案没有我方证据材料时返回 400，不生成空清单', async () => {
  const created = createNewCase({ caseName: '无证据材料案' });
  const response = await exportEvidenceList(created.profile.caseId, {});
  assert.equal(response.statusCode, 400);
  assert.match(response.json().error as string, /尚无我方证据材料/);
  assert.match(response.json().error, /已登记/);
});

test('清单只核验本次登记件的实际大小和摘要，原路径等长替换同样须重新登记', async () => {
  const { caseId, rootPath, ids } = seedCaseWithDocuments('合成清单换件', [
    { folderPath: OUR_EVIDENCE_FOLDER, fileName: '甲收据.txt', pageCount: 1 },
    { folderPath: OUR_EVIDENCE_FOLDER + '-备查', fileName: '乙回单.txt', pageCount: 2 }
  ]);
  const original = listDocuments(caseId).find(doc => doc.id === ids[0])!;
  const absPath = path.join(rootPath, original.relPath);
  const before = fs.readFileSync(absPath, 'utf8');
  const sameLength = before.replace('甲', '丙');
  assert.equal(Buffer.byteLength(sameLength), original.sizeBytes);
  for (const bytes of [sameLength, before + '补充页']) {
    fs.writeFileSync(absPath, bytes);
    for (const payload of [{}, { documentIds: [ids[0]] }, { entries: [{ docId: ids[0], name: '甲收据' }] }]) {
      const denied = await exportEvidenceList(caseId, payload);
      assert.equal(denied.statusCode, 409, denied.body);
      assert.match(denied.json().error, /甲收据.*重新登记.*重新选择/);
    }
    assert.equal(listDocuments(caseId).length, 2);
  }
  const selected = await exportEvidenceList(caseId, { documentIds: [ids[1]] });
  assert.equal(selected.statusCode, 200, selected.body);
  assert.equal(selected.json().entries[0].pageCount, 2);
  const manual = await exportEvidenceList(caseId, { entries: [{ name: '手填证明' }] });
  assert.equal(manual.statusCode, 200, manual.body);
  const bytes = fs.readFileSync(absPath);
  upsertDocument({ ...original, pageCount: 3, sizeBytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  const fresh = await exportEvidenceList(caseId, {});
  assert.equal(fresh.statusCode, 200, fresh.body);
  const { document: doc, entries } = fresh.json();
  assert.equal(entries[0].pageCount, 3);
  for (const text of [await readDocxText(path.join(rootPath, doc.relPath)), getDocumentPages(doc.id)[0].text]) {
    assert.match(text, /甲收据[\s\S]*3/);
  }
});

test('移动登记件后只拦截涉及旧路径的清单，重选、手填和恢复原件后均可出件', async () => {
  const ours = OUR_EVIDENCE_FOLDER;
  const sibling = ours + '-不提交';
  const { caseId, rootPath, ids } = seedCaseWithDocuments('合成证据移件', [
    { folderPath: ours + '/附件', fileName: '甲收据.txt' },
    { folderPath: sibling, fileName: '乙回单.txt' }
  ]);
  const oldRel = ours + '/附件/甲收据.txt';
  const moved = path.join(rootPath, sibling, '甲收据.txt');
  fs.renameSync(path.join(rootPath, oldRel), moved);
  fs.writeFileSync(path.join(rootPath, ours, '新增未登记.txt'), '合成记录');
  for (const payload of [{}, { documentIds: ids }]) {
    const denied = await exportEvidenceList(caseId, payload);
    assert.equal(denied.statusCode, 409, denied.body);
    assert.match(denied.json().error, /甲收据.*登记.*重新选择/);
  }
  assert.equal(listDocuments(caseId).length, 2);
  const selected = await exportEvidenceList(caseId, { documentIds: [ids[1], ids[1]] });
  assert.equal(selected.statusCode, 200, selected.body);
  assert.equal(selected.json().entries.length, 1);
  const doc = selected.json().document;
  for (const text of [await readDocxText(path.join(rootPath, doc.relPath)), getDocumentPages(doc.id)[0].text]) {
    assert.match(text, /乙回单/);
    assert.doesNotMatch(text, /甲收据|新增未登记/);
  }
  const manual = await exportEvidenceList(caseId, { entries: [{ name: '手填证明' }] });
  assert.equal(manual.statusCode, 200, manual.body);
  fs.renameSync(moved, path.join(rootPath, oldRel));
  const restored = await exportEvidenceList(caseId, {});
  assert.equal(restored.statusCode, 200, restored.body);
  assert.deepEqual(restored.json().entries.map((entry: { relPath: string }) => entry.relPath), [oldRel]);
});

test('M6-50 别名与顶层选件同路径须核登记，混合手填和未选坏件不误绑', async () => {
  const { caseId, rootPath, ids } = seedCaseWithDocuments('合成明确身份', [
    { folderPath: OUR_EVIDENCE_FOLDER, fileName: '甲件.txt', pageCount: 4 },
    { folderPath: OUR_EVIDENCE_FOLDER, fileName: '乙件.txt', pageCount: 6 }
  ]);
  const [a, b] = ids;
  const relPath = OUR_EVIDENCE_FOLDER + '/甲件.txt';
  fs.appendFileSync(path.join(rootPath, OUR_EVIDENCE_FOLDER, '乙件.txt'), '换件');
  const send = (entries: object[], documentIds?: string[]) => exportEvidenceList(caseId, { entries, documentIds });
  const old = { relPath, pageCount: 2 };
  const baseline = listDocuments(caseId).length;
  const alias = await send([{ ...old, documentId: a }]);
  assert.equal(alias.statusCode, 409);
  const { version } = alias.json().currentRegistration;
  assert.equal((await send([old], [a])).statusCode, 409);
  assert.equal((await send([{ ...old, relPath: relPath.replaceAll('/', '\\') }], [a])).statusCode, 409);
  for (const row of [{ docId: a, documentId: b }, { documentId: '' }, { documentId: null },
    { documentId: 5 }, { documentIds: [a] }, { documentId: a, relPath: '其他/甲件.txt' }]) {
    assert.equal((await send([row])).statusCode, 400);
  }
  assert.equal(listDocuments(caseId).length, baseline);
  const mixed = await send([
    { name: '手填', pageCount: 7 }, { name: '同名异目录', relPath: '其他/甲件.txt', pageCount: 9 },
    { name: '甲登记', relPath }, { documentId: a, docId: a }, { ...old, pageCountOverrideFor: version }
  ], [a, a]);
  assert.equal(mixed.statusCode, 200, mixed.body);
  const { entries, document } = mixed.json();
  assert.deepEqual(entries.map((e: { pageCount: number }) => e.pageCount), [7, 9, 4, 4, 2]);
  assert.deepEqual(entries.map((e: { docId?: string }) => e.docId), [undefined, undefined, a, a, a]);
  assert.match(await readDocxText(path.join(rootPath, document.relPath)), /甲登记\s+我方｜复印件（核对原件）\s+4/);
  assert.equal((await send([old])).statusCode, 200); // 未选任何登记件，仅为手填回查路径。
  assert.equal((await send([{ pageCount: 7 }], [b])).statusCode, 200);
  assert.equal((await send([{ documentId: b }])).statusCode, 409);
});

test('M6-50 混合条目的省略页数取本案当前登记，手工覆盖限于指定版', async () => {
  const { caseId, rootPath, ids } = seedCaseWithDocuments('合成清单登记页数', [
    { folderPath: OUR_EVIDENCE_FOLDER, fileName: '乙回单.txt', pageCount: 2 }
  ]);
  const original = listDocuments(caseId).find(doc => doc.id === ids[0])!;
  const current = { ...original, pageCount: 3 };
  upsertDocument(current);
  const manual = { name: '手填', purpose: '合成', pageCount: '3.8' };
  const item = { name: '登记回单', docId: original.id, purpose: '合成' };
  const send = (fields: object) => exportEvidenceList(caseId, { entries: [manual, { ...item, ...fields }] });
  const check = async (response: Awaited<ReturnType<typeof send>>, pages: number) => {
    assert.equal(response.statusCode, 200, response.body);
    const { document, entries } = response.json();
    assert.deepEqual(entries.map((e: { pageCount: number }) => e.pageCount), [1, pages]);
    assert.equal(entries[1].relPath, original.relPath);
    const word = await readDocxText(path.join(rootPath, document.relPath));
    assert.match(word, new RegExp('登记回单\\s+我方｜复印件（核对原件）\\s+' + pages + '\\s+合成'));
    assert.ok(getDocumentPages(document.id)[0].text.includes(`| ${pages}页 | 合成 | ${original.relPath}`));
  };
  await check(await send({}), 3);
  await check(await send({ pageCount: '3', relPath: original.relPath }), 3);
  const before = listDocuments(caseId).length;
  const stale = await send({ pageCount: 2 });
  assert.equal(stale.statusCode, 409);
  const { pageCount, version } = stale.json().currentRegistration;
  assert.equal(pageCount, 3);
  assert.ok(version);
  const other = seedCaseWithDocuments('他案', [{ folderPath: OUR_EVIDENCE_FOLDER, fileName: '乙回单.txt' }]);
  for (const fields of [{ docId: other.ids[0] }, { relPath: '他处/乙回单.txt' }, { pageCount: 1.5, pageCountOverrideFor: version }]) {
    assert.equal((await send(fields)).statusCode, 400);
  }
  assert.equal(listDocuments(caseId).length, before);
  const override = { pageCount: 2, pageCountOverrideFor: version };
  await check(await send(override), 2);
  upsertDocument({ ...current, pageCount: 4 });
  const changed = await send(override);
  assert.equal(changed.statusCode, 409);
  assert.equal(changed.json().currentRegistration.pageCount, 4);
  assert.notEqual(changed.json().currentRegistration.version, version);
  await check(await send({}), 4);
});
