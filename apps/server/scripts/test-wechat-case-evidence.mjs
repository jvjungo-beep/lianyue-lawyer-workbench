import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-case-evidence-'));
const lookup = fileURLToPath(new URL('../../../scripts/wechat-case-evidence.mjs', import.meta.url));
const fixturePdf = path.join(storage, 'fixture.pdf');
const databasePath = path.join(storage, '.litigation-harness.db');
const db = new DatabaseSync(databasePath);
const elapsed = [];

function addCase(id, name, subject) {
  const dir = path.join(storage, id);
  fs.mkdirSync(dir);
  db.prepare('INSERT INTO cases VALUES(?,?,?)').run(id, dir, JSON.stringify({
    caseId: id, caseName: name, caseNumber: id,
    ourParties: [{ name: subject, aliases: ['A. Fixture'] }]
  }));
  return dir;
}

function find(...args) {
  const started = performance.now();
  const raw = execFileSync(process.execPath, [lookup, '--root', storage, ...args], { encoding: 'utf8', timeout: 20_000 });
  elapsed.push(Math.round(performance.now() - started));
  return JSON.parse(raw);
}

try {
  db.exec(`CREATE TABLE cases(id TEXT, root_path TEXT, profile_json TEXT);
    CREATE TABLE documents(id TEXT, rel_path TEXT, case_id TEXT);
    CREATE TABLE document_pages(doc_id TEXT, page_number INTEGER, text TEXT);`);
  const first = addCase('fixture-01', '测试甲案', 'Alex Fixture');
  const second = addCase('fixture-02', '测试乙案', 'Alex Fixture');
  const scanned = addCase('fixture-03', '扫描件测试案', 'Case OCR');
  fs.writeFileSync(path.join(first, 'identity.txt'), 'Alex Fixture identity TEST-ALPHA');
  fs.writeFileSync(path.join(second, 'identity.txt'), 'Alex Fixture identity TEST-GAMMA');
  fs.symlinkSync(path.join(second, 'identity.txt'), path.join(first, 'identity-linked.txt'));

  const ambiguous = find('--subject', 'Alex Fixture', '--term', 'identity');
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.evidence, undefined);
  const known = find('--subject', 'Alex Fixture', '--case', 'fixture-01', '--term', 'identity');
  assert.equal(known.status, 'unique');
  assert.match(known.evidence[0].snippet, /TEST-ALPHA/);
  assert.doesNotMatch(JSON.stringify(known), /TEST-GAMMA|identity-linked/);
  assert.equal(find('--subject', '不存在的测试姓名', '--term', 'identity').status, 'not_found');

  if (process.platform === 'darwin') {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([640, 360]);
    page.drawText('Case OCR', { x: 40, y: 225, size: 44 });
    page.drawText('Identity TEST-OMEGA', { x: 40, y: 145, size: 44 });
    fs.writeFileSync(fixturePdf, await pdf.save());
    execFileSync('pdftoppm', ['-singlefile', '-png', '-r', '120', fixturePdf, path.join(scanned, 'identity')]);
    const captured = find('--subject', 'Case OCR', '--term', 'identity');
    assert.equal(captured.ocr, 'done');
    assert.match(captured.evidence[0].snippet, /TEST.?OMEGA/i);
    assert.equal(captured.evidence[0].page, 1);
    assert.match(captured.evidence[0].source, /本机 OCR/);
  }
  console.log(JSON.stringify({ verified: 'case-evidence', isolatedElapsedMs: elapsed }));
} finally {
  db.close();
  fs.rmSync(storage, { recursive: true, force: true });
}
