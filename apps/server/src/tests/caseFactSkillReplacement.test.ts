import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { LEGAL_FACT_CHRONOLOGY_ROOT } from '../factChronologyBridge.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const NEW_SKILL = path.join(REPO_ROOT, 'skills', 'legal-fact-chronology');
const OLD_LEGACY = path.join(REPO_ROOT, 'apps', 'server', 'vendor', 'legal-fact-chronology-v1');
const DESIGN_READER = path.join(REPO_ROOT, 'design', 'llm-collaboration', 'case-fact-reader');

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, base));
    else if (entry.isFile()) out.push(path.relative(base, abs));
  }
  return out.sort();
}

test('D20 决定（2026-12-24）：skills/legal-fact-chronology 已替换为 case-fact-reader（两表）', () => {
  const skillMd = fs.readFileSync(path.join(NEW_SKILL, 'SKILL.md'), 'utf-8');
  assert.match(skillMd, /^name: case-fact-reader$/m);
  assert.ok(fs.existsSync(path.join(NEW_SKILL, 'scripts', 'tables.py')));
  assert.ok(fs.existsSync(path.join(NEW_SKILL, 'assets', 'tables.md')));
  assert.ok(fs.existsSync(path.join(NEW_SKILL, 'runtime', 'core', 'case_runtime.py')));
  assert.ok(fs.existsSync(path.join(NEW_SKILL, 'runtime', 'SOURCE_MANIFEST.json')));
  assert.equal(fs.existsSync(path.join(NEW_SKILL, 'core', 'fact_runtime.py')), false, '旧 v1 core 不应继续留在 skills/legal-fact-chronology');
});

test('旧 v1.1.0 runtime 已移入 vendor 兼容副本；旧 factChronology 旧流程仍指向它', () => {
  assert.equal(LEGAL_FACT_CHRONOLOGY_ROOT, OLD_LEGACY);
  const oldRuntime = fs.readFileSync(path.join(OLD_LEGACY, 'core', 'fact_runtime.py'), 'utf-8');
  assert.match(oldRuntime, /^SKILL_VERSION = "1\.1\.0"$/m);
  assert.ok(fs.existsSync(path.join(OLD_LEGACY, 'schemas', 'fact-chronology-v1.schema.json')));
  assert.ok(fs.existsSync(path.join(OLD_LEGACY, 'scripts', 'stage_runner.py')));
  assert.ok(fs.existsSync(path.join(OLD_LEGACY, 'INTEGRATION.md')));
});

test('skills/legal-fact-chronology 与 design/llm-collaboration/case-fact-reader 逐字节一致（防止替换副本漂移）', () => {
  const fromDesign = listFiles(DESIGN_READER);
  const fromSkills = listFiles(NEW_SKILL);
  assert.deepEqual(fromSkills, fromDesign);
  for (const rel of fromDesign) {
    const a = crypto.createHash('sha256').update(fs.readFileSync(path.join(DESIGN_READER, rel))).digest('hex');
    const b = crypto.createHash('sha256').update(fs.readFileSync(path.join(NEW_SKILL, rel))).digest('hex');
    assert.equal(b, a, rel);
  }
});
