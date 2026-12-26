import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Document, Packer, Paragraph, TextRun, AlignmentType } from 'docx';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { assertSafeLocalSqliteRoot, atomicPublishImmutableFile } from '../../nutstoreGuard.js';
import { assertValidXml10Text } from './xmlText.js';

export const DRAFTING_MODULE = 'drafting' as const;
export function materialExcerpt(text: string) {
  return text.length > 25000 ? text.slice(0, 24900) + '\n〔仅展示前段，须核对原件〕' : text;
}
export function fail(message: string, statusCode = 400): never {
  throw Object.assign(new Error(message), { statusCode });
}
export function privateDir(root: string, ...parts: string[]) {
  let dir = fs.realpathSync(root);
  assertSafeLocalSqliteRoot(dir);
  for (const part of ['.letter-drafts', ...parts]) {
    if (!/^[a-zA-Z0-9.-]+$/.test(part) || part === '.' || part === '..') fail('目录无效');
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory()) fail('草稿目录不可用');
  }
  return dir;
}
export function draftStore(root: string, scope: string) {
  const dir = privateDir(root, createHash('sha256').update(scope).digest('hex'));
  const pattern = /^([a-f0-9-]{36})\.(\d+)\.json$/;
  function list() {
    const versions = new Map<string, number>();
    for (const name of fs.readdirSync(dir)) {
      const m = pattern.exec(name);
      if (m) versions.set(m[1], Math.max(versions.get(m[1]) || 0, Number(m[2])));
    }
    return [...versions].map(([id, version]) => ({ id, version }));
  }
  function file(id: string, n: number) {
    const name = id + '.' + n + '.json';
    if (!pattern.test(name) || !Number.isSafeInteger(n) || n < 1) fail('版本编号无效');
    return path.join(dir, name);
  }
  return {
    list,
    read(id: string, n: number) {
      const f = file(id, n);
      if (!fs.existsSync(f) || !fs.lstatSync(f).isFile()) fail('找不到该事项的版本', 404);
      return fs.readFileSync(f, 'utf8');
    },
    save(id: string, expected: number, data: string) {
      const current = list().find((v) => v.id === id)?.version ?? 0;
      if (current !== expected) fail('其他窗口已保存新版，请保留当前文字并在版本记录中核对。', 409);
      atomicPublishImmutableFile(file(id, current + 1), data);
      return current + 1;
    },
  };
}

// Copy only the vetted letterhead and section layout, never old text or custom properties.
export async function internalWord(body: string, template?: Buffer) {
  const title = '内部草稿 · 待核实 · 不得对外发送';
  const lines = body.split(/\r?\n|[\f\v]/);
  lines.forEach((line, i) => assertValidXml10Text(line, `律师函正文第 ${i + 1} 段含 XML 1.0 不允许的字符，请核对后导出。`));
  const paragraphs = [title, '律 师 函', ...lines].map((line, i) => {
    const heading = /^[一二三四五六]、/.test(line);
    const signature = /^(律师：|.{1,30}律师事务所$|\d{4}年.{1,8}日$)/.test(line);
    return new Paragraph({
      alignment: i < 2 ? AlignmentType.CENTER : signature ? AlignmentType.RIGHT : AlignmentType.JUSTIFIED,
      spacing: { line: 480, lineRule: 'exact', after: 120 },
      indent: { firstLine: i > 2 && !heading && !signature ? 480 : 0 },
      children: [
        new TextRun({
          text: line,
          font: '仿宋',
          size: i === 1 ? 44 : 24,
          bold: heading || i < 2,
          color: i === 0 ? '951D38' : '111111',
        }),
      ],
    });
  });
  const output = await Packer.toBuffer(new Document({ sections: [{ children: paragraphs }] }));
  if (!template) return output;
  const word = 'word/document.xml';
  const files = unzipSync(template);
  const original = strFromU8(files[word]);
  const rebuilt = strFromU8(unzipSync(output)[word]);
  const content = rebuilt.split('<w:body>')[1]?.split('<w:sectPr')[0];
  if (!content || !original.includes('<w:sectPr>') || !original.includes('<w:body>'))
    fail('本机模板结构不兼容');
  files[word] = strToU8(
    original.slice(0, original.indexOf('<w:body>') + 8) +
      content +
      original.slice(original.lastIndexOf('<w:sectPr>')),
  );
  for (const key of Object.keys(files)) {
    if (/^(customXml|docProps)\//.test(key)) delete files[key];
    else if (key.endsWith('.rels') || key === '[Content_Types].xml') {
      const xml = strFromU8(files[key]);
      if (/TargetMode="External"/.test(xml)) fail('模板含外部链接，请核查');
      files[key] = strToU8(
        xml.replace(/<(?:Relationship|Override)\s[^>]*(?:customXml|docProps)[^>]*\/>/g, ''),
      );
    }
  }
  return Buffer.from(zipSync(files));
}
