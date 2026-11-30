import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectDroppedPaths,
  resolveDroppedFileRefs,
  sameExternalRef,
  formatExternalRefs,
  type ExternalFileRef
} from './externalFileRefs';

function fakeTransfer(values: Record<string, string>): DataTransfer {
  return {
    getData: (type: string) => values[type] ?? ''
  } as unknown as DataTransfer;
}

function fakeFile(name: string, nativePath?: string): File {
  const file = new File(['x'], name);
  if (nativePath) Object.defineProperty(file, 'path', { value: nativePath });
  return file;
}

// Synthetic fixtures only: no real client, matter or absolute home path.
const SAMPLE_NAME = '合同扫描件.pdf';
const SAMPLE_URI = 'file:///tmp/%E5%90%88%E5%90%8C%E6%89%AB%E6%8F%8F%E4%BB%B6.pdf';
const SAMPLE_PATH = '/tmp/合同扫描件.pdf';

test('collectDroppedPaths decodes file:// uri-list entries', () => {
  const transfer = fakeTransfer({ 'text/uri-list': `${SAMPLE_URI}\r\n` });
  assert.deepEqual(collectDroppedPaths(transfer), [SAMPLE_PATH]);
});

test('collectDroppedPaths ignores comments and non-file URIs', () => {
  const transfer = fakeTransfer({
    'text/uri-list': '# comment\r\nhttps://example.com/a.pdf\r\nfile:///tmp/ok.pdf\r\n'
  });
  assert.deepEqual(collectDroppedPaths(transfer), ['/tmp/ok.pdf']);
});

test('collectDroppedPaths falls back to absolute text/plain paths', () => {
  const transfer = fakeTransfer({ 'text/plain': '/tmp/a.pdf\r\n/tmp/b.pdf' });
  assert.deepEqual(collectDroppedPaths(transfer), ['/tmp/a.pdf', '/tmp/b.pdf']);
});

test('collectDroppedPaths ignores bare file names', () => {
  const transfer = fakeTransfer({ 'text/plain': 'a.pdf\r\nnot a path' });
  assert.deepEqual(collectDroppedPaths(transfer), []);
});

test('resolveDroppedFileRefs matches paths by file name', () => {
  const transfer = fakeTransfer({
    'text/uri-list': `${SAMPLE_URI}\r\nfile:///tmp/other.pdf\r\n`
  });
  const refs = resolveDroppedFileRefs([fakeFile(SAMPLE_NAME), fakeFile('other.pdf')], transfer);
  assert.equal(refs[0].path, SAMPLE_PATH);
  assert.equal(refs[1].path, '/tmp/other.pdf');
});

test('resolveDroppedFileRefs keeps only the name when no path is exposed', () => {
  const refs = resolveDroppedFileRefs([fakeFile(SAMPLE_NAME)], null);
  assert.equal(refs[0].name, SAMPLE_NAME);
  assert.equal(refs[0].path, undefined);
  assert.deepEqual(formatExternalRefs(refs), [`${SAMPLE_NAME} — 浏览器未提供本地路径`]);
});

test('resolveDroppedFileRefs prefers an Electron-style native path', () => {
  const refs = resolveDroppedFileRefs(
    [fakeFile('a.pdf', '/native/from/electron.pdf')],
    fakeTransfer({ 'text/uri-list': 'file:///tmp/from/uri-list.pdf' })
  );
  assert.equal(refs[0].path, '/native/from/electron.pdf');
});

test('sameExternalRef deduplicates by path, then by name', () => {
  const a: ExternalFileRef = { id: '1', name: 'a.pdf', path: '/tmp/a.pdf' };
  const b: ExternalFileRef = { id: '2', name: 'a.pdf', path: '/tmp/a.pdf' };
  const c: ExternalFileRef = { id: '3', name: 'a.pdf' };
  assert.equal(sameExternalRef(a, b), true);
  assert.equal(sameExternalRef(a, c), false);
  assert.equal(sameExternalRef(c, { id: '4', name: 'a.pdf' }), true);
});
