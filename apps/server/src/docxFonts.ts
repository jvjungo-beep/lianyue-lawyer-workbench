import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const CHINESE_FONT_PATTERN = /仿宋|宋体|黑体|楷体|微软雅黑|华文|方正|STSong|STFangsong|STHeiti|STKaiti|SimSun|SimHei|KaiTi|FangSong|Microsoft YaHei|DengXian/i;

/**
 * SuperDoc writes Chinese families to ascii/hAnsi but can omit eastAsia.
 * Preserve every other DOCX part and only complete missing East Asian mappings.
 */
export function normalizeDocxEastAsianFonts(input: Buffer): Buffer {
  const entries = unzipSync(input);
  let changed = false;
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.startsWith('word/') || !name.endsWith('.xml')) continue;
    const xml = strFromU8(bytes);
    const normalized = xml.replace(/<w:rFonts\b[^>]*>/g, (tag) => {
      if (/\bw:eastAsia\s*=/.test(tag)) return tag;
      const hAnsi = tag.match(/\bw:hAnsi\s*=\s*"([^"]+)"/)?.[1];
      if (!hAnsi || !CHINESE_FONT_PATTERN.test(hAnsi)) return tag;
      changed = true;
      return tag.replace(/\s*\/?\s*>$/, (ending) => ` w:eastAsia="${hAnsi}"${ending}`);
    });
    if (normalized !== xml) entries[name] = strToU8(normalized);
  }
  return changed ? Buffer.from(zipSync(entries, { level: 6 })) : input;
}
