import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { privateDir, fail } from './index.js';
import { atomicPublishImmutableFile } from '../../nutstoreGuard.js';
import { assertValidXml10Text, decodeXmlEntities, encodeXmlText, scanXmlElementTags } from './xmlText.js';
import {
  inferDraftingTemplateDocType,
  isDraftingTemplateDocType,
  type DraftingTemplateDocType,
} from '@litigation/shared';

const key = 'word/document.xml',
  slot = /【[^【】\n]*】/g;
const paragraphs = /<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
const runs = /(<w:t(?:\s[^>]*?)?>)([^<]*)(<\/w:t>)/g;
const roleSlot = /(申请执行人|被申请人|被上诉人|被执行人|申请人|上诉人|原告|被告)[：:]\s*【[^【】\n]*】/g;
function unpack(data: Buffer) {
  if (data.length > 8 * 1024 * 1024) fail('模板超过 8 MiB');
  let size = 0;
  const files = unzipSync(data, {
    filter: (f) => {
      size += f.originalSize;
      if (size > 32 * 1024 * 1024 || /(?:^|\/)\.\.\/|vbaProject|embeddings\/|activeX/i.test(f.name))
        fail('模板含不支持的对象或尺寸过大');
      return true;
    },
  });
  if (!files[key]) fail('无法读取 DOCX 正文');
  const storyPart = /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes|comments\d*|glossary\/document)\.xml$/i;
  const dangerous = new Set([
    'ins',
    'del',
    'delText',
    'delInstrText',
    'moveFrom',
    'moveTo',
    'moveFromRangeStart',
    'moveFromRangeEnd',
    'moveToRangeStart',
    'moveToRangeEnd',
    'customXmlInsRangeStart',
    'customXmlInsRangeEnd',
    'customXmlDelRangeStart',
    'customXmlDelRangeEnd',
    'customXmlMoveFromRangeStart',
    'customXmlMoveFromRangeEnd',
    'customXmlMoveToRangeStart',
    'customXmlMoveToRangeEnd',
    'cellIns',
    'cellDel',
    'cellMerge',
    'txbxContent',
    'textbox',
    'txbx',
    'vanish',
    'webHidden',
    'specVanish',
    'altChunk',
    'fldSimple',
    'fldChar',
    'instrText',
  ]);
  const visibleSpecialElement = new Set(['noBreakHyphen', 'softHyphen', 'sym']);
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('.rels') && /TargetMode\s*=\s*["']External/i.test(strFromU8(bytes)))
      fail('请先移除外部链接');
    if (!name.toLowerCase().endsWith('.xml')) continue;
    const partXml = strFromU8(bytes);
    if (/<!DOCTYPE/i.test(partXml)) fail('模板不得包含 DOCTYPE');
    const isStoryPart = storyPart.test(name);
    if (!isStoryPart && !/^word\/styles\.xml$/i.test(name)) continue;
    for (const tag of scanXmlElementTags(partXml)) {
      if (!/^w:[A-Za-z_][A-Za-z0-9._-]*$/.test(tag.qualifiedName))
        fail('模板包含无法安全核对的命名空间文本或结构');
      if (dangerous.has(tag.localName) || tag.localName.endsWith('Change'))
        fail('请先清理修订、隐藏文字、文本框和活动域');
      if (visibleSpecialElement.has(tag.localName)) fail('模板含无法核对的符号或特殊连字符，请改用普通文字');
    }
    if (!isStoryPart) continue;
    const text = [...partXml.matchAll(runs)].map((match) => decodeXmlEntities(match[2])).join('');
    if (name !== key && text.trim()) fail('页眉、页脚、脚注、尾注和批注不得保留可见文字');
  }
  const xml = strFromU8(files[key]);
  return { files, xml };
}
function line(p: string) {
  return [...p.matchAll(runs)].map((m) => decodeXmlEntities(m[2])).join('');
}
export function parseTemplate(data: Buffer) {
  const { xml } = unpack(data);
  const lines = (xml.match(paragraphs) || []).map(line);
  const count = lines.reduce((n, p) => n + (p.match(slot)?.length || 0), 0);
  if (!count || count > 500 || lines.length > 2000 || lines.some((p) => /[【】]/.test(p.replace(slot, ''))))
    fail('请使用成对的【字段名】或【　】，不要跨段落');
  return lines;
}
export function renderTemplate(data: Buffer, values: string[], parties: Record<string, string[]> = {}) {
  for (const value of values) assertValidXml10Text(value, '填写内容含 XML 1.0 不允许的字符');
  for (const names of Object.values(parties))
    for (const name of names) assertValidXml10Text(name, '当事人内容含 XML 1.0 不允许的字符');
  const { files, xml } = unpack(data);
  let index = 0,
    row = -1,
    used = 0;
  const body = xml.replace(paragraphs, (p) => {
    const matches = [...line(p).matchAll(slot)].map((m) => ({
      start: m.index!,
      end: m.index! + m[0].length,
      value: values[index++]?.trim() || m[0],
    }));
    const names = parties[String(++row)];
    if (names) {
      const roleMatches = [...line(p).matchAll(roleSlot)];
      const role = roleMatches.length === 1 && roleMatches[0].index === 0 ? roleMatches[0][1] : undefined;
      if (
        !role ||
        !names.length ||
        names.some((x) => !x.trim()) ||
        /[，。；](?:被申请人|被告)[：:]/.test(line(p))
      )
        fail('身份段不适合整段替换');
      used++;
      const style = p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] || '';
      return names
        .map((n) => '<w:p>' + style + '<w:r><w:t>' + role + '：' + encodeXmlText(n.trim()) + '</w:t></w:r></w:p>')
        .join('');
    }
    if (!matches.length) return p;
    // Replace from the end of each Word run to keep original offsets stable.
    let offset = 0;
    return p.replace(runs, (_, open, raw, close) => {
      let s = decodeXmlEntities(raw);
      const end = offset + s.length;
      for (const m of [...matches].reverse()) {
        if (m.end <= offset || m.start >= end) continue;
        s =
          s.slice(0, Math.max(m.start - offset, 0)) +
          (m.start >= offset ? m.value : '') +
          s.slice(m.end - offset);
      }
      offset = end;
      return open + encodeXmlText(s).replace(/\r\n|\r|\n/g, '</w:t><w:br/><w:t>') + close;
    });
  });
  if (used !== Object.keys(parties).length || !index || index !== values.length || !body.includes('<w:body>'))
    fail('字段与模板不一致，请重新打开');
  const mark =
    '<w:p><w:r><w:rPr><w:color w:val="981F3E"/></w:rPr><w:t>内部草稿 · 待核实 · 不得对外发送</w:t></w:r></w:p>';
  files[key] = strToU8(body.replace('<w:body>', '<w:body>' + mark));
  for (const k of Object.keys(files)) {
    if (/^(customXml|docProps)\//.test(k)) delete files[k];
    else if (k.endsWith('.rels') || k === '[Content_Types].xml') {
      files[k] = strToU8(
        strFromU8(files[k]).replace(/<(?:Relationship|Override)\s[^>]*(?:customXml|docProps)[^>]*\/>/g, ''),
      );
    }
  }
  return Buffer.from(zipSync(files));
}
type Template = {
  id: string;
  name: string;
  category: string;
  lines: string[];
  contents: string;
  docType: DraftingTemplateDocType;
};
type TemplateJson = Omit<Template, 'docType'> & { docType?: unknown };
function location(root: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) fail('模板编号无效');
  return path.join(privateDir(root, 'templates'), id + '.json');
}
export function loadTemplate(root: string, id: string): Template {
  const file = location(root, id);
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) fail('找不到模板', 404);
  const entry: TemplateJson = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (createHash('sha256').update(Buffer.from(entry.contents, 'base64')).digest('hex') !== id)
    fail('模板已变动');
  if (entry.docType !== undefined && !isDraftingTemplateDocType(entry.docType)) fail('模板类型无效');
  return { ...entry, docType: entry.docType ?? inferDraftingTemplateDocType(entry.name) };
}
export function installTemplate(
  root: string,
  name: string,
  category: string,
  data: Buffer,
  confirmedDocType?: DraftingTemplateDocType,
) {
  if (
    !/\.docx$/i.test(name) ||
    /[\\/\x00-\x1f]/.test(name + category) ||
    name.length > 200 ||
    category.length > 80
  )
    fail('模板名称或分类无效');
  if (confirmedDocType !== undefined && !isDraftingTemplateDocType(confirmedDocType)) fail('模板类型无效');
  const docType = confirmedDocType ?? inferDraftingTemplateDocType(name);
  const lines = parseTemplate(data);
  const id = createHash('sha256').update(data).digest('hex');
  const dest = location(root, id);
  if (fs.existsSync(dest)) return { id, added: false, docType: loadTemplate(root, id).docType };
  try {
    atomicPublishImmutableFile(
      dest,
      JSON.stringify({ id, name: name.slice(0, -5), category, docType, lines, contents: data.toString('base64') }),
    );
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode !== 409) throw error;
    return { id, added: false, docType: loadTemplate(root, id).docType };
  }
  return { id, added: true, docType };
}
export function library(root: string) {
  const dir = privateDir(root, 'templates');
  return fs
    .readdirSync(dir)
    .filter((f) => /^[a-f0-9]{64}\.json$/.test(f))
    .map((f) => {
      const { id, name, category, docType, lines } = loadTemplate(root, f.slice(0, -5));
      return { id, name, category, docType, count: lines.join('\n').match(slot)?.length || 0 };
    });
}
