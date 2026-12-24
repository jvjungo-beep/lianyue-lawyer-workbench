const namedEntities: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};
const entityReference = /&(?:#(?:x[0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g;

function invalidXml(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

export function isValidXml10CodePoint(codePoint: number) {
  return (
    codePoint === 0x9 ||
    codePoint === 0xa ||
    codePoint === 0xd ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}

export function assertValidXml10Text(text: string, message = '文本含 XML 1.0 不允许的字符') {
  for (let index = 0; index < text.length; index++) {
    const codePoint = text.codePointAt(index)!;
    if (!isValidXml10CodePoint(codePoint)) invalidXml(message);
    if (codePoint > 0xffff) index++;
  }
}

/** Decode exactly one XML entity-reference layer; decoded ampersands are never revisited. */
export function decodeXmlEntities(text: string): string {
  const decoded = text.replace(entityReference, (reference) => {
    if (reference.startsWith('&#')) {
      const hexadecimal = reference.startsWith('&#x');
      const digits = reference.slice(hexadecimal ? 3 : 2, -1);
      const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
      if (!isValidXml10CodePoint(codePoint)) invalidXml(`XML 数字字符引用码点无效：${reference}`);
      return String.fromCodePoint(codePoint);
    }
    return namedEntities[reference];
  });
  assertValidXml10Text(decoded);
  return decoded;
}

export function encodeXmlText(text: string): string {
  assertValidXml10Text(text);
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface XmlElementTag {
  qualifiedName: string;
  localName: string;
  closing: boolean;
  selfClosing: boolean;
}

/** A small XML lexer for security inspection; it rejects declarations, comments, CDATA and malformed tag nesting. */
export function scanXmlElementTags(xml: string): XmlElementTag[] {
  const tags: XmlElementTag[] = [];
  const openTags: string[] = [];
  let index = 0;
  while (index < xml.length) {
    const start = xml.indexOf('<', index);
    if (start < 0) break;
    if (xml.startsWith('<!--', start)) invalidXml('模板不得包含 XML 注释');
    if (xml.startsWith('<![CDATA[', start)) invalidXml('模板不得包含 CDATA');
    if (xml.startsWith('<?', start)) {
      const end = xml.indexOf('?>', start + 2);
      if (end < 0) invalidXml('XML 处理指令未闭合');
      const declaration = xml.slice(start + 2, end).trimStart();
      if (!/^xml(?:\s|$)/.test(declaration)) invalidXml('模板不得包含处理指令');
      index = end + 2;
      continue;
    }
    if (xml.startsWith('<!', start)) invalidXml('模板不得包含 DOCTYPE 或其他声明');

    let cursor = start + 1;
    const closing = xml[cursor] === '/';
    if (closing) cursor++;
    if (/\s/.test(xml[cursor] || '')) invalidXml('XML 标签名称无效');
    const nameStart = cursor;
    while (cursor < xml.length && !/[\s/>]/.test(xml[cursor])) cursor++;
    const qualifiedName = xml.slice(nameStart, cursor);
    if (!qualifiedName) invalidXml('XML 标签名称无效');

    let quote = '';
    let end = -1;
    for (; cursor < xml.length; cursor++) {
      const char = xml[cursor];
      if (quote) {
        if (char === quote) quote = '';
        else if (char === '<') invalidXml('XML 属性不得包含原始小于号');
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '<') invalidXml('XML 标签未正确闭合');
      else if (char === '>') {
        end = cursor;
        break;
      }
    }
    if (end < 0 || quote) invalidXml('XML 标签未正确闭合');
    const remainder = xml.slice(nameStart + qualifiedName.length, end);
    if (closing && remainder.trim()) invalidXml('XML 结束标签不得带属性');
    const selfClosing = !closing && /\/\s*$/.test(remainder);
    if (closing) {
      if (openTags.pop() !== qualifiedName) invalidXml('XML 标签不配对');
    } else if (!selfClosing) openTags.push(qualifiedName);
    const colon = qualifiedName.indexOf(':');
    tags.push({
      qualifiedName,
      localName: colon >= 0 ? qualifiedName.slice(colon + 1) : qualifiedName,
      closing,
      selfClosing,
    });
    index = end + 1;
  }
  if (openTags.length) invalidXml('XML 标签不配对');
  return tags;
}
