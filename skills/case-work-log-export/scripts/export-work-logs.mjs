#!/usr/bin/env node
import process from 'node:process';

const caseId = process.argv[2]?.trim();
if (!caseId) {
  console.error('用法：node skills/case-work-log-export/scripts/export-work-logs.mjs <caseId>');
  process.exit(2);
}

const base = (process.env.LITIGATION_API_BASE || 'http://127.0.0.1:3090').replace(/\/+$/, '');
// 只做预览，不自动生成或发送文件；生成需律师在工作台核对清单后确认。
const response = await fetch(`${base}/api/team-collab/log-export-preview`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Litigation-Workbench': '1' },
  body: JSON.stringify({
    scope: 'private',
    purpose: 'client_report',
    caseIds: [caseId],
    destinationId: `case-client-report:${caseId}`
  })
});
const text = await response.text();
let body;
try { body = JSON.parse(text); } catch { body = { error: text }; }
if (!response.ok) {
  console.error(body.error || `预览失败：HTTP ${response.status}`);
  process.exit(1);
}
console.log(JSON.stringify({ ...body, needsUserConfirmation: true }, null, 2));
