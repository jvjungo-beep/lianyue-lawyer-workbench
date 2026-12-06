import fs from 'node:fs';
import path from 'node:path';
import type { SkillInfo } from '@litigation/shared';
import { runtimeConfig, WORKSPACE_ROOT } from './config.js';
import { getSkillOverrides } from './db.js';

interface ParsedSkillFile {
  meta: Record<string, string>;
  body: string;
}

function parseFrontmatter(raw: string): ParsedSkillFile {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw.trim() };
  const meta: Record<string, string> = {};
  const lines = match[1].split(/\r?\n/);
  let currentKey: string | null = null;
  let blockStyle: '>' | '|' | null = null;
  let blockIndent: number | null = null;
  const blockLines: string[] = [];

  const flushBlock = () => {
    if (!currentKey) return;
    if (blockStyle) {
      const joined = blockStyle === '>'
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim();
      if (joined) meta[currentKey] = joined;
    }
    currentKey = null;
    blockStyle = null;
    blockIndent = null;
    blockLines.length = 0;
  };

  for (const line of lines) {
    if (blockStyle) {
      const indentMatch = line.match(/^(\s+)(.*)$/);
      if (indentMatch) {
        if (blockIndent === null) blockIndent = indentMatch[1].length;
        blockLines.push(line.slice(Math.min(blockIndent, indentMatch[1].length)));
        continue;
      }
      if (!line.trim()) {
        blockLines.push('');
        continue;
      }
      flushBlock();
    }

    // Ignore indented nested YAML keys so e.g. metadata.name never overwrites top-level name.
    if (/^\s+/.test(line)) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const rawVal = line.slice(idx + 1).trim();
    if (!key) continue;
    if (rawVal === '>' || rawVal === '>-' || rawVal === '|' || rawVal === '|-') {
      currentKey = key;
      blockStyle = rawVal.startsWith('>') ? '>' : '|';
      blockIndent = null;
      blockLines.length = 0;
      continue;
    }
    const val = rawVal.replace(/^["'“]|["'”]$/g, '');
    if (val) meta[key] = val;
  }
  flushBlock();
  return { meta, body: match[2].trim() };
}

function scanSkillDir(dirPath: string, source: 'builtin' | 'local'): Array<SkillInfo & { body: string }> {
  if (!fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const results: Array<SkillInfo & { body: string }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillMdPath = path.join(dirPath, entry.name, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) continue;
    try {
      const raw = fs.readFileSync(skillMdPath, 'utf-8');
      const { meta, body } = parseFrontmatter(raw);
      const name = meta.name || entry.name;
      const id = source === 'builtin' ? name : `local:${name}`;
      results.push({
        id,
        name,
        displayName: meta.displayName || name,
        description: meta.description || '本地挂载技能',
        source,
        sourcePath: skillMdPath,
        enabled: source === 'builtin',
        icon: meta.icon || (source === 'builtin' ? '⚖️' : '🧩'),
        placeholder: meta.placeholder || `使用技能「${meta.displayName || name}」处理当前案件材料...`,
        body
      });
    } catch {
      // skip unreadable skill file
    }
  }
  return results;
}

// Local skills are inventory, not default lawyer-facing capabilities. Enable them only
// through a future reviewed capability-mapping flow, never by scanning a directory name.
const DEFAULT_ENABLED_LOCAL_LEGAL_SKILLS = new Set<string>();
const BUILTIN_SKILLS_DIR = path.join(WORKSPACE_ROOT, 'skills');

export function loadAllSkills(): Array<SkillInfo & { body: string }> {
  const overrides = getSkillOverrides();
  const builtin = scanSkillDir(BUILTIN_SKILLS_DIR, 'builtin');

  const seenLocal = new Set<string>();
  const localSkills: Array<SkillInfo & { body: string }> = [];
  for (const dir of runtimeConfig.localSkillDirs) {
    for (const sk of scanSkillDir(dir, 'local')) {
      if (seenLocal.has(sk.name)) continue;
      seenLocal.add(sk.name);
      sk.enabled = overrides[sk.id] ?? DEFAULT_ENABLED_LOCAL_LEGAL_SKILLS.has(sk.name);
      localSkills.push(sk);
    }
  }

  for (const b of builtin) {
    if (overrides[b.id] !== undefined) b.enabled = overrides[b.id];
  }

  // Sort local skills: enabled first, then legal-related first
  localSkills.sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const aLegal = /legal|litigation|contract|defense|criminal|law|docx|pdf/i.test(a.name) ? 0 : 1;
    const bLegal = /legal|litigation|contract|defense|criminal|law|docx|pdf/i.test(b.name) ? 0 : 1;
    if (aLegal !== bLegal) return aLegal - bLegal;
    return a.name.localeCompare(b.name);
  });

  return [...builtin, ...localSkills];
}

const INTERNAL_SKILL_IDS = new Set([
  'daily-case-log',
  'case-command',
  'intake-guidance',
  'wechat-team-todo',
  'wechat-court-document'
]);

export function isInternalSkillId(skillId: string): boolean {
  return INTERNAL_SKILL_IDS.has(skillId);
}

export function listPublicSkills(): SkillInfo[] {
  return loadAllSkills()
    .filter((skill) => !INTERNAL_SKILL_IDS.has(skill.id))
    .map(({ body: _b, ...info }) => info);
}

export function getSkillWithBody(skillId: string): (SkillInfo & { body: string }) | null {
  if (INTERNAL_SKILL_IDS.has(skillId)) return null;
  return loadAllSkills().find((skill) => skill.id === skillId && skill.enabled) || null;
}

export function getBuiltinWorkflowSkill(
  skillId: 'daily-case-log' | 'case-command' | 'intake-guidance' | 'wechat-team-todo' | 'wechat-court-document'
): (SkillInfo & { body: string }) | null {
  const overrides = getSkillOverrides();
  if (overrides[skillId] === false) return null;
  const sourcePath = path.join(BUILTIN_SKILLS_DIR, skillId, 'SKILL.md');
  if (!fs.existsSync(sourcePath)) return null;
  try {
    const raw = fs.readFileSync(sourcePath, 'utf-8');
    const { meta, body } = parseFrontmatter(raw);
    const name = meta.name || skillId;
    return {
      id: name,
      name,
      displayName: meta.displayName || name,
      description: meta.description || '内置流程技能',
      source: 'builtin',
      sourcePath,
      enabled: true,
      icon: meta.icon || '⚖️',
      placeholder: meta.placeholder || `使用技能「${meta.displayName || name}」处理当前案件材料...`,
      body
    };
  } catch {
    return null;
  }
}

export function getDailyCaseLogSkill(): (SkillInfo & { body: string }) | null {
  return getBuiltinWorkflowSkill('daily-case-log');
}
