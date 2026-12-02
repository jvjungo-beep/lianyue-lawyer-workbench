import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-sms-'));
process.env.CASE_STORAGE_ROOT = root;
// Never call real models from tests; dotenv does not override existing vars.
process.env.DEEPSEEK_API_KEY = '';

const { createNewCase, closeAllCaseWatchers } = await import('../caseManager.js');
const { extractDeliveryLink, downloadZxfwDocuments } = await import('../smsDelivery.js');
const { processSmsIntake } = await import('../intakeEngine.js');

after(async () => {
  await closeAllCaseWatchers();
  fs.rmSync(root, { recursive: true, force: true });
});

const SMS_URL = 'https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=Q1&sdbh=S1&sdsin=K1';

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => handler(String(input), init)) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function zxfwApiResponse(entries: Array<Record<string, unknown>>): Response {
  return new Response(JSON.stringify({ data: entries }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function makePdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  // Long ASCII prose keeps avgCharsPerPage above the scanned-PDF threshold (45).
  const filler = 'The parties are hereby notified to observe all procedural requirements and attend on time.';
  page.drawText(`${text}\n${filler}`, { x: 36, y: 760, size: 10, font, lineHeight: 14 });
  return Buffer.from(await doc.save());
}

test('no link returns null', () => {
  assert.equal(extractDeliveryLink('【法院】您的案件已立案，案号（2026）沪0104民初1号'), null);
});

test('full SMS with hash-route params is parsed', () => {
  const link = extractDeliveryLink(`【某某法院】张三您好，文书送达，请点击 ${SMS_URL} 查收。`);
  assert.ok(link && link.kind === 'zxfw');
  assert.deepEqual(
    { qdbh: link.qdbh, sdbh: link.sdbh, sdsin: link.sdsin },
    { qdbh: 'Q1', sdbh: 'S1', sdsin: 'K1' }
  );
  assert.ok(!link.url.includes('。'));
});

test('bare delivery link works without SMS text', () => {
  const link = extractDeliveryLink(SMS_URL);
  assert.ok(link && link.kind === 'zxfw');
  assert.equal(link.qdbh, 'Q1');
});

test('missing sdsin is invalid', () => {
  const link = extractDeliveryLink('https://zxfw.court.gov.cn/zxfw/#/index?qdbh=Q1&sdbh=S1');
  assert.ok(link && link.kind === 'invalid');
});

test('Hubei platform is unsupported with a reason', () => {
  const link = extractDeliveryLink('请点击 http://dzsd.hbfy.gov.cn/hb/msg=ABC123 查收');
  assert.ok(link && link.kind === 'unsupported');
  assert.ok(link.reason.includes('湖北'));
});

test('unknown host is unsupported', () => {
  const link = extractDeliveryLink('https://example.com/some/doc');
  assert.ok(link && link.kind === 'unsupported');
});

test('download fetches the API then each PDF', async () => {
  const pdf = await makePdf('Court summons (2026)abc1234');
  let apiBody = '';
  const restore = mockFetch(async (url, init) => {
    if (url.includes('zxfw.court.gov.cn')) {
      apiBody = String(init?.body || '');
      return zxfwApiResponse([{ c_wsmc: 'Summons', wjlj: 'https://oss.example.com/doc1.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
  });
  try {
    const res = await downloadZxfwDocuments({ qdbh: 'Q1', sdbh: 'S1', sdsin: 'K1' });
    assert.equal(res.failures.length, 0);
    assert.equal(res.files.length, 1);
    assert.equal(res.files[0].filename, 'Summons.pdf');
    assert.equal(res.files[0].buffer.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.deepEqual(JSON.parse(apiBody), { qdbh: 'Q1', sdbh: 'S1', sdsin: 'K1' });
  } finally {
    restore();
  }
});

test('API http error throws', async () => {
  const restore = mockFetch(() => new Response('err', { status: 500 }));
  try {
    await assert.rejects(() => downloadZxfwDocuments({ qdbh: 'Q', sdbh: 'S', sdsin: 'K' }), /HTTP 500/);
  } finally {
    restore();
  }
});

test('empty document list throws expired-link error', async () => {
  const restore = mockFetch(() => zxfwApiResponse([]));
  try {
    await assert.rejects(() => downloadZxfwDocuments({ qdbh: 'Q', sdbh: 'S', sdsin: 'K' }), /过期/);
  } finally {
    restore();
  }
});

test('missing download URL is reported per document', async () => {
  const restore = mockFetch(() => zxfwApiResponse([{ c_wsmc: 'NoUrl', wjlj: '' }]));
  try {
    const res = await downloadZxfwDocuments({ qdbh: 'Q', sdbh: 'S', sdsin: 'K' });
    assert.equal(res.files.length, 0);
    assert.equal(res.failures.length, 1);
    assert.ok(res.failures[0].includes('NoUrl'));
  } finally {
    restore();
  }
});

test('non-PDF payload is rejected by magic bytes', async () => {
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'Fake', wjlj: 'https://oss.example.com/fake.pdf' }]);
    }
    return new Response('<html>not a pdf</html>', { status: 200 });
  });
  try {
    const res = await downloadZxfwDocuments({ qdbh: 'Q', sdbh: 'S', sdsin: 'K' });
    assert.equal(res.files.length, 0);
    assert.ok(res.failures[0].includes('不是有效 PDF'));
  } finally {
    restore();
  }
});

test('oversized document is rejected via content-length', async () => {
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'Huge', wjlj: 'https://oss.example.com/huge.pdf' }]);
    }
    return new Response(null, { status: 200, headers: { 'Content-Length': String(21 * 1024 * 1024) } });
  });
  try {
    const res = await downloadZxfwDocuments({ qdbh: 'Q', sdbh: 'S', sdsin: 'K' });
    assert.equal(res.files.length, 0);
    assert.ok(res.failures[0].includes('20MiB'));
  } finally {
    restore();
  }
});

test('blank SMS is rejected with a notice', async () => {
  const res = await processSmsIntake('   ');
  assert.ok(res.notices[0].includes('请先粘贴'));
  assert.equal(res.items.length, 0);
});

test('plain SMS without link stays manual even on exact case-number hit', async () => {
  createNewCase({ caseName: '短信文本不自动归档案', caseNumber: '(2026)txt001' });
  const res = await processSmsIntake('【测试法院】您的案件 (2026)txt001 已立案，请及时缴费。');
  assert.equal(res.autoResults.length, 0);
  assert.equal(res.downloaded, 0);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].matchMethod, 'case_number');
});

test('unsupported platform falls back to text analysis with a manual-download notice', async () => {
  const res = await processSmsIntake('【法院】文书送达 http://dzsd.hbfy.gov.cn/hb/msg=ABC123 请查收');
  assert.equal(res.downloaded, 0);
  assert.equal(res.autoResults.length, 0);
  assert.ok(res.notices.some((n) => n.includes('暂不支持自动下载')));
  assert.equal(res.items.length, 1);
});

test('exact case-number document auto-commits and lands on disk', async () => {
  const created = createNewCase({ caseName: '精准匹配自动归档案', caseNumber: '(2026)abc1234' });
  const pdf = await makePdf('Court summons: case number (2026)abc1234.');
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'SummonsABC', wjlj: 'https://oss.example.com/abc.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200 });
  });
  try {
    const res = await processSmsIntake(`【法院】文书送达 ${SMS_URL}`);
    assert.equal(res.downloaded, 1);
    assert.equal(res.items.length, 0);
    assert.equal(res.autoResults.length, 1);
    assert.equal(res.autoResults[0].ok, true);
    assert.equal(res.autoResults[0].caseId, created.profile.caseId);
    assert.ok(res.notices[0].includes('1 份案号精准匹配并已自动归档'));
    const abs = path.join(created.rootPath, ...String(res.autoResults[0].folderPath).split('/'), res.autoResults[0].fileName!);
    assert.ok(fs.existsSync(abs), 'archived PDF must exist inside the matched case folder');
  } finally {
    restore();
  }
});

test('re-delivered identical document deduplicates by content hash', async () => {
  const created = createNewCase({ caseName: '重复送达幂等案', caseNumber: '(2026)dup777' });
  const pdf = await makePdf('Notice: case number (2026)dup777.');
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'DupNotice', wjlj: 'https://oss.example.com/dup.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200 });
  });
  try {
    const first = await processSmsIntake(SMS_URL);
    assert.equal(first.autoResults[0].ok, true);
    assert.equal(first.autoResults[0].duplicate, undefined);
    const second = await processSmsIntake(SMS_URL);
    assert.equal(second.autoResults[0].ok, true);
    assert.equal(second.autoResults[0].duplicate, true);
    assert.equal(second.autoResults[0].caseId, created.profile.caseId);
  } finally {
    restore();
  }
});

test('unknown case number stays staged and never auto-commits', async () => {
  const pdf = await makePdf('Judgment: case number (2026)zz9999.');
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'UnknownCase', wjlj: 'https://oss.example.com/unknown.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200 });
  });
  try {
    const res = await processSmsIntake(SMS_URL);
    assert.equal(res.autoResults.length, 0);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].matchedCaseId, null);
    assert.ok(res.notices.some((n) => n.includes('UnknownCase')));
  } finally {
    restore();
  }
});

test('party-only match is not enough for auto-commit', async () => {
  createNewCase({
    caseName: '仅当事人匹配案',
    ourParties: [{ name: 'PartyAlpha', aliases: [] }],
    opponentParties: [{ name: 'PartyBeta', aliases: [] }]
  });
  const pdf = await makePdf('Contract dispute between PartyAlpha and PartyBeta, no case number here.');
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'PartyOnly', wjlj: 'https://oss.example.com/party.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200 });
  });
  try {
    const res = await processSmsIntake(SMS_URL);
    assert.equal(res.autoResults.length, 0);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].matchMethod, 'parties');
    assert.ok(res.notices.some((n) => n.includes('仅按当事人疑似匹配')));
  } finally {
    restore();
  }
});

test('same case number on two matters fails closed and asks', async () => {
  createNewCase({ caseName: '同号案件甲', caseNumber: '(2026)dup001' });
  createNewCase({ caseName: '同号案件乙', caseNumber: '(2026)dup001' });
  const pdf = await makePdf('Summons: case number (2026)dup001.');
  const restore = mockFetch(async (url) => {
    if (url.includes('zxfw.court.gov.cn')) {
      return zxfwApiResponse([{ c_wsmc: 'Ambiguous', wjlj: 'https://oss.example.com/amb.pdf' }]);
    }
    return new Response(new Uint8Array(pdf), { status: 200 });
  });
  try {
    const res = await processSmsIntake(SMS_URL);
    assert.equal(res.autoResults.length, 0);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].matchedCaseId, null);
    assert.ok(res.notices.some((n) => n.includes('Ambiguous')));
  } finally {
    restore();
  }
});

test('download failure falls back to text analysis with the original link', async () => {
  const restore = mockFetch(() => new Response('err', { status: 500 }));
  try {
    const res = await processSmsIntake(`【法院】文书送达 ${SMS_URL}`);
    assert.equal(res.downloaded, 0);
    assert.equal(res.autoResults.length, 0);
    assert.ok(res.notices.some((n) => n.includes('自动下载法院文书失败') && n.includes(SMS_URL)));
    assert.equal(res.items.length, 1);
  } finally {
    restore();
  }
});
