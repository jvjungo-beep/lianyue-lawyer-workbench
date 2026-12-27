import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { privateDir, fail } from './index.js';
import { atomicPublishImmutableFile } from '../../nutstoreGuard.js';
import { assertValidXml10Text, decodeXmlEntities, encodeXmlText, scanXmlElementTags } from './xmlText.js';
import {
  draftingWholePartyRole,
  inferDraftingTemplateDocType,
  isDraftingTemplateDocType,
  type DraftingTemplateDocType,
} from '@litigation/shared';

const key = 'word/document.xml',
  slot = /【[^【】\n]*】/g;
// Only paired paragraphs take a row index. A self-closing w:p must not absorb the next cell or row.
const paragraphs = /<w:p(?:\s(?:[^>"'/]|"[^"]*"|'[^']*')*)?>[\s\S]*?<\/w:p\s*>/g;
const runs = /(<w:t(?:\s[^>]*?)?>)([^<]*)(<\/w:t>)/g;
const paragraphProperties = /<w:pPr(?:\s(?:[^>"'/]|"[^"]*"|'[^']*')*)?>[\s\S]*?<\/w:pPr\s*>/g;
const inlineContent = new RegExp(runs.source + '|<w:(tab|ptab|br|cr)(?=[\\s/>])[^>]*>', 'g');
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
// 写回的偏移量只按 w:t 中的实际文字计算，不能把独立的分隔节点算入。
function textLine(p: string) {
  return [...p.matchAll(runs)].map((m) => decodeXmlEntities(m[2])).join('');
}
function displayLine(p: string) {
  let text = '', pending = '', inSlot = false;
  // w:pPr/w:tabs 下的 w:tab 只定义制表位，不是正文字符。
  for (const [, , raw, , control] of p.replace(paragraphProperties, '').matchAll(inlineContent)) {
    if (control) {
      const separator = control === 'tab' || control === 'ptab' ? '\t' : '\n';
      if (inSlot) pending += separator;
      else text += separator;
      continue;
    }
    let part = decodeXmlEntities(raw);
    // 跨片段占位的替换值写在首个文字节点，内部的分隔节点会留在替换值之后。
    if (pending && part.includes('】')) {
      part = part.replace('】', '】' + pending);
      pending = '';
    }
    if (/[【】]/.test(part)) inSlot = part.lastIndexOf('【') > part.lastIndexOf('】');
    text += part;
  }
  return text + pending;
}
// w:t 中的字面换行和 w:br、w:cr 在显示行里都是 \n。只有后两者是明确的软分隔。
function literalBreakInHead(p: string) {
  return /[\r\n]/.test(textLine(p).split(/[：:]/, 1)[0]);
}
function templateLayout(data: Buffer) {
  const { xml } = unpack(data);
  const rows = xml.match(paragraphs) || [];
  const lines = rows.map(displayLine);
  const count = lines.reduce((n, p) => n + (p.match(slot)?.length || 0), 0);
  if (!count || count > 500 || lines.length > 2000 || lines.some((p) => /[【】]/.test(p.replace(slot, ''))))
    fail('请使用成对的【字段名】或【　】，不要跨段落');
  const fieldOnlyRows = lines.flatMap((line, row) =>
    draftingWholePartyRole(line) && literalBreakInHead(rows[row]) ? [row] : []);
  return { lines, fieldOnlyRows };
}
export function parseTemplate(data: Buffer) {
  return templateLayout(data).lines;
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
    const matches = [...textLine(p).matchAll(slot)].map((m) => ({
      start: m.index!,
      end: m.index! + m[0].length,
      value: values[index++]?.trim() || m[0],
    }));
    const names = parties[String(++row)];
    if (names) {
      const role = draftingWholePartyRole(displayLine(p));
      if (!role || literalBreakInHead(p) || !names.length || names.some((x) => !x.trim()))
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
function storedTemplate(root: string, id: string) {
  const file = location(root, id);
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) fail('找不到模板', 404);
  const entry: TemplateJson = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = Buffer.from(entry.contents, 'base64');
  if (createHash('sha256').update(data).digest('hex') !== id)
    fail('模板已变动');
  if (entry.docType !== undefined && !isDraftingTemplateDocType(entry.docType)) fail('模板类型无效');
  return { data, entry: { ...entry, docType: entry.docType ?? inferDraftingTemplateDocType(entry.name) } };
}
export function loadTemplate(root: string, id: string): Template & { fieldOnlyRows: number[] } {
  // 旧缓存行缺少制表与换行。只在打开时从已核对的原件还原，不改写旧记录。
  const { entry, data } = storedTemplate(root, id);
  return { ...entry, ...templateLayout(data) };
}
export function templateBytes(root: string, id: string) {
  return storedTemplate(root, id).data;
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
  if (fs.existsSync(dest)) return { id, added: false, docType: storedTemplate(root, id).entry.docType };
  try {
    atomicPublishImmutableFile(
      dest,
      JSON.stringify({ id, name: name.slice(0, -5), category, docType, lines, contents: data.toString('base64') }),
    );
  } catch (error) {
    if ((error as { statusCode?: number })?.statusCode !== 409) throw error;
    return { id, added: false, docType: storedTemplate(root, id).entry.docType };
  }
  return { id, added: true, docType };
}
export function library(root: string) {
  const dir = privateDir(root, 'templates');
  return fs
    .readdirSync(dir)
    .filter((f) => /^[a-f0-9]{64}\.json$/.test(f))
    .map((f) => {
      const { id, name, category, docType, lines } = storedTemplate(root, f.slice(0, -5)).entry;
      return { id, name, category, docType, count: lines.join('\n').match(slot)?.length || 0 };
    });
}
