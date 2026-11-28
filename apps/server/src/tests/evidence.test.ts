import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const WORKSPACE_ROOT = path.resolve(process.cwd(), '../..');
// The parser test must remain offline even when the developer machine has a real OCR key.
process.env.MINERU_API_KEY = '';
const {
  extractResponsesOutputText,
  getWordCacheTarget,
  isInvalidVisionResponse,
  parseDocumentFile,
  renderPdfFirstPagesToPngs,
  splitMarkdownIntoPages,
  splitPlainTextByLines
} = await import('../docParser.js');

test('plain text citations use real line ranges instead of synthetic pages', () => {
  const input = Array.from({ length: 30 }, (_, i) => `第${i + 1}行：合同事实${'内容'.repeat(50)}`).join('\n');
  const pages = splitPlainTextByLines(input, 500);
  assert.ok(pages.length > 1);
  assert.equal(pages[0].locatorType, 'line_range');
  assert.equal(pages[0].startLine, 1);
  assert.ok((pages[0].endLine || 0) >= 1);
  assert.equal(pages[1].startLine, (pages[0].endLine || 0) + 1);
});

test('non-fixed Word fallback is explicitly a document-structure location', () => {
  const pages = splitMarkdownIntoPages('第一段\n\n第二段', 2);
  assert.equal(pages[0].locatorType, 'document_structure');
});

test('native PDF parser retains physical page numbers', async () => {
  const testDir = path.join(WORKSPACE_ROOT, '.test-tmp', 'pdf');
  fs.mkdirSync(testDir, { recursive: true });
  const filePath = path.join(testDir, 'two-pages.pdf');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const label of ['FIRST_PAGE_UNIQUE', 'SECOND_PAGE_UNIQUE']) {
    const page = pdf.addPage([400, 600]);
    page.drawText(`${label}_WITH_SUFFICIENT_NATIVE_TEXT_FOR_OFFLINE_PARSER_TEST`, { x: 30, y: 500, size: 10, font });
  }
  fs.writeFileSync(filePath, await pdf.save());
  try {
    const parsed = await parseDocumentFile({
      absPath: filePath,
      fileName: 'two-pages.pdf',
      ext: '.pdf',
      mimeType: 'application/pdf',
      cacheDir: testDir
    });
    assert.equal(parsed.pageCount, 2);
    assert.deepEqual(parsed.pages.map((p) => p.pageNumber), [1, 2]);
    assert.ok(parsed.pages.every((p) => p.locatorType === 'physical_page'));
    assert.ok(parsed.pages[0].text.includes('FIRST_PAGE_UNIQUE'));
    assert.ok(parsed.pages[1].text.includes('SECOND_PAGE_UNIQUE'));
  } finally {
    fs.rmSync(path.join(WORKSPACE_ROOT, '.test-tmp'), { recursive: true, force: true });
  }
});

test('vision responses that never received an image are rejected as OCR results', () => {
  assert.equal(isInvalidVisionResponse('未收到图片。这条消息中没有附带任何图片。'), true);
  assert.equal(isInvalidVisionResponse('{"text":"","visualNotes":"未检测到图片"}'), true);
  assert.equal(isInvalidVisionResponse('{"text":"这是一份开庭传票，案号为测试号","visualNotes":"印章清晰"}'), false);
});

test('Responses vision output extracts final text and ignores reasoning blocks', () => {
  const body = {
    output: [
      { type: 'reasoning', content: [{ type: 'reasoning_text', text: '不应写入正文' }] },
      { type: 'message', content: [{ type: 'output_text', text: '{"text":"VISION OK 4827","visualNotes":"红色圆形"}' }] }
    ]
  };
  const text = extractResponsesOutputText(body);
  assert.ok(text.includes('VISION OK 4827'));
  assert.equal(text.includes('不应写入正文'), false);
});

test('Word layout/preview cache key invalidates on content change and isolates same-named files', () => {
  const testDir = path.join(WORKSPACE_ROOT, '.test-tmp', 'word-cache');
  const dirA = path.join(testDir, 'dirA');
  const dirB = path.join(testDir, 'dirB');
  const cacheDir = path.join(testDir, 'cache');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  const fileA = path.join(dirA, '合同.docx');
  const fileB = path.join(dirB, '合同.docx');
  fs.writeFileSync(fileA, '版本一内容');
  fs.writeFileSync(fileB, '另一目录同名文件');

  try {
    const firstA = getWordCacheTarget(cacheDir, 'fixed-layout', fileA, 'pdf');
    const firstB = getWordCacheTarget(cacheDir, 'fixed-layout', fileB, 'pdf');
    assert.notEqual(firstA.expectedPath, firstB.expectedPath);

    fs.writeFileSync(fileA, '本地WPS修改后的版本二内容');
    const updatedA = getWordCacheTarget(cacheDir, 'fixed-layout', fileA, 'pdf');
    assert.notEqual(updatedA.expectedPath, firstA.expectedPath);
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test('renderPdfFirstPagesToPngs renders only the first 2 pages of a multi-page PDF', async () => {
  const testDir = path.join(WORKSPACE_ROOT, '.test-tmp', 'pdf-render-two');
  fs.mkdirSync(testDir, { recursive: true });
  const filePath = path.join(testDir, 'three-pages.pdf');
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) {
    pdf.addPage([300, 400]);
  }
  fs.writeFileSync(filePath, await pdf.save());
  try {
    const rendered = await renderPdfFirstPagesToPngs(filePath, testDir, 2);
    assert.equal(rendered.length, 2);
    assert.deepEqual(rendered.map((r) => r.pageNumber), [1, 2]);
    assert.ok(rendered.every((r) => r.pngBuffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))));
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test('scanned PDF defaults to 2-page vision parsing without forcing MinerU OCR', async () => {
  const testDir = path.join(WORKSPACE_ROOT, '.test-tmp', 'scanned-pdf-vision');
  fs.mkdirSync(testDir, { recursive: true });
  const filePath = path.join(testDir, 'scanned-three.pdf');
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) {
    pdf.addPage([300, 400]);
  }
  fs.writeFileSync(filePath, await pdf.save());

  const seenPages: string[] = [];
  try {
    const parsed = await parseDocumentFile({
      absPath: filePath,
      fileName: '起诉状扫描件.pdf',
      ext: '.pdf',
      mimeType: 'application/pdf',
      cacheDir: testDir,
      forceMineru: false,
      visionRecognizer: async (_buf, _mime, name) => {
        seenPages.push(name);
        return {
          text: `视觉识读正文：${name}`,
          visualNotes: '印章清晰'
        };
      }
    });

    assert.equal(seenPages.length, 2);
    assert.deepEqual(seenPages, ['起诉状扫描件.pdf#P1', '起诉状扫描件.pdf#P2']);
    assert.equal(parsed.pageCount, 3);
    assert.equal(parsed.parseMethod, 'deepseek_vision');
    assert.equal(parsed.parseStatus, 'ready');
    assert.ok(parsed.pages[0].text.includes('起诉状扫描件.pdf#P1'));
    assert.ok(parsed.pages[1].text.includes('起诉状扫描件.pdf#P2'));
    assert.ok(parsed.pages[2].text.includes('未强制') || parsed.pages[2].text.includes('MinerU OCR'));
  } finally {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});
