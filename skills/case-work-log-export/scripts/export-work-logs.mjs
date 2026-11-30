#!/usr/bin/env node
import process from 'node:process';

const caseId = process.argv[2]?.trim();
if (!caseId) {
  console.error('用法：node skills/case-work-log-export/scripts/export-work-logs.mjs <caseId>');
  process.exit(2);
}

const base = (process.env.LITIGATION_API_BASE || 'http://127.0.0.1:3090').replace(/\/+$/, '');
const response = await fetch(`${base}/api/cases/${encodeURIComponent(caseId)}/logs/export`, {
  method: 'POST',
  headers: { 'X-Litigation-Workbench': '1' }
});
const text = await response.text();
let body;
try { body = JSON.parse(text); } catch { body = { error: text }; }
if (!response.ok) {
  console.error(body.error || `导出失败：HTTP ${response.status}`);
  process.exit(1);
}
console.log(JSON.stringify(body, null, 2));
