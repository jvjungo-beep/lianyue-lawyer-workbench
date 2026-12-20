import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FACT_CHRONOLOGY_REVIEW_CHECKLIST,
  FACT_CHRONOLOGY_REVIEW_CONFIRMATION
} from '@litigation/shared';
import { LEGAL_FACT_CHRONOLOGY_ROOT } from '../factChronologyBridge.js';
import { FACT_REVIEW_CHECKLIST_KEYS, factContentSourceDigests } from '../factChronologyGovernance.js';

const FACT_RUNTIME_PATH = path.join(LEGAL_FACT_CHRONOLOGY_ROOT, 'core', 'fact_runtime.py');

function readPythonContract(): { confirmation: string; batchSourceFiles: string[] } {
  const source = fs.readFileSync(FACT_RUNTIME_PATH, 'utf-8');
  const confirmation = /^REVIEW_CONFIRMATION = "([^"]+)"/m.exec(source)?.[1] || '';
  const elseList = /if scope == "case_merge" else\s*\[([\s\S]*?)\]/m.exec(source)?.[1] || '';
  const batchSourceFiles = Array.from(elseList.matchAll(/"([^"]+)"/g), (match) => match[1]);
  return { confirmation, batchSourceFiles };
}

test('事实复核确认语与摘要来源文件列表：TS 与 Python skill 必须一致', () => {
  const python = readPythonContract();
  assert.equal(python.confirmation, FACT_CHRONOLOGY_REVIEW_CONFIRMATION);
  assert.ok(python.batchSourceFiles.length >= 10, '未从 fact_runtime.py 解析出来源文件列表');

  const expected = [...python.batchSourceFiles, 'chronology.json', 'report'];
  const actual = Object.keys(factContentSourceDigests(path.join('/nonexistent-fact-revision-for-key-check')));
  assert.deepEqual([...actual].sort(), [...expected].sort());
});

test('事实复核 8 项清单 key 只由 shared 清单定义，派生结果不重不漏', () => {
  const sharedKeys = FACT_CHRONOLOGY_REVIEW_CHECKLIST.map((item) => item.key);
  assert.equal(sharedKeys.length, 8);
  assert.equal(new Set(sharedKeys).size, 8);
  assert.deepEqual([...FACT_REVIEW_CHECKLIST_KEYS], sharedKeys);
});
