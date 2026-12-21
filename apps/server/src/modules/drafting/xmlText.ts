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
