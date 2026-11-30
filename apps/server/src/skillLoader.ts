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
  for (const line of match[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["'“]|["'”]$/g, '');
      if (key && val) meta[key] = val;
    }
  }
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

const DAILY_CASE_LOG_SKILL_ID = 'daily-case-log';

export function listPublicSkills(): SkillInfo[] {
  return loadAllSkills()
    .filter((skill) => skill.id !== DAILY_CASE_LOG_SKILL_ID)
    .map(({ body: _b, ...info }) => info);
}

export function getSkillWithBody(skillId: string): (SkillInfo & { body: string }) | null {
  if (skillId === DAILY_CASE_LOG_SKILL_ID) return null;
  return loadAllSkills().find((s) => s.id === skillId || s.name === skillId) || null;
}

export function getDailyCaseLogSkill(): (SkillInfo & { body: string }) | null {
  const sourcePath = path.join(BUILTIN_SKILLS_DIR, DAILY_CASE_LOG_SKILL_ID, 'SKILL.md');
  const skill = scanSkillDir(BUILTIN_SKILLS_DIR, 'builtin')
    .find((candidate) => candidate.id === DAILY_CASE_LOG_SKILL_ID && candidate.sourcePath === sourcePath);
  return skill ? { ...skill, enabled: getSkillOverrides()[skill.id] ?? skill.enabled } : null;
}
