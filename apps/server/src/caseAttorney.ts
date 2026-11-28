import fs from 'node:fs';
import path from 'node:path';

const EMPTY_VALUES = new Set(['', '-', '—', '暂无', '未填写', '待补充', '待确认', '未知', 'none', 'null', '[]', '{}']);

function normalizeAttorney(raw: string): string {
  let value = raw.trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1).trim();
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1).split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean).join('、');
  }
  value = value.replace(/\s+/g, ' ').trim();
  if (EMPTY_VALUES.has(value) || EMPTY_VALUES.has(value.toLowerCase())) return '';
  if (/待确认|待补|未知|未填写|暂无|候选人|普通成员/.test(value)) return '';
  return value.length <= 80 ? value : '';
}

/**
 * Only read the canonical 承办律师 field from the summary frontmatter.
 * Body text, directory names and ordinary member lists are never used as attorney facts.
 */
export function readConfirmedAttorney(rootPath: string): string {
  const summaryPath = path.join(rootPath, '_案件摘要.md');
  try {
    const raw = fs.readFileSync(summaryPath, 'utf-8');
    const frontmatter = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
    if (!frontmatter) return '';
    for (const line of frontmatter[1].split(/\r?\n/)) {
      const match = line.match(/^承办律师\s*[:：]\s*(.+?)\s*$/);
      if (match) return normalizeAttorney(match[1]);
    }
  } catch {
    return '';
  }
  return '';
}

export function attorneyFromProfileJson(profileJson: unknown, rootPath: string): string {
  if (typeof profileJson === 'string' && profileJson) {
    try {
      const parsed = JSON.parse(profileJson) as { attorney?: unknown };
      if (typeof parsed.attorney === 'string') {
        const confirmed = normalizeAttorney(parsed.attorney);
        if (confirmed) return confirmed;
      }
    } catch {
      // Fall through to the canonical summary field.
    }
  }
  return readConfirmedAttorney(rootPath);
}
