import fs from 'node:fs';
import path from 'node:path';
import type { CaseBusinessCategory } from '@litigation/shared';
import { getDb, listCases } from './db.js';
import { registerExistingCaseFolder } from './caseManager.js';
import { createDeadline, listDeadlines } from './workflowService.js';
import { normalizeCaseNumber } from './intakeEngine.js';

interface ExternalDeadline {
  id: number;
  caseno: string;
  case_name: string;
  event: string;
  date: string;
  time?: string;
  place?: string;
  our_side?: string;
  status: 'pending' | 'done' | 'cancelled';
  notes?: string;
  source?: string;
  added_at?: string;
  case_id: string;
  case_path: string;
}

interface ImportItem {
  recordId: number;
  caseName: string;
  eventDate: string;
  eventTime?: string;
  action: 'created' | 'updated' | 'existing' | 'register-and-create' | 'skipped';
  reason: string;
  targetCaseId?: string;
}

function operationId(record: ExternalDeadline): string {
  return `business-control:${record.case_id}:${record.id}`;
}

function notes(record: ExternalDeadline): string {
  return [
    record.notes,
    record.our_side ? `我方：${record.our_side}` : '',
    `来源：${record.source || '业务总控'}｜业务总控记录 #${record.id}`
  ].filter(Boolean).join('\n');
}

function sourceTimestamp(record: ExternalDeadline): string {
  const value = record.added_at?.trim();
  if (!value) return new Date().toISOString();
  return `${value.replace(' ', 'T')}+08:00`;
}

function sameHearing(a: { eventType: string; eventDate: string; eventTime?: string; place?: string }, b: { eventType: string; eventDate: string; eventTime?: string; place?: string }): boolean {
  return a.eventType === b.eventType && a.eventDate === b.eventDate && (a.eventTime || '') === (b.eventTime || '') && (a.place || '') === (b.place || '');
}

function courtFromPlace(place?: string): string {
  return (place || '').split(/\s+/)[0] || '';
}

export async function importBusinessControlDeadlines(sourcePath: string, apply = false): Promise<{ sourcePath: string; applied: boolean; total: number; items: ImportItem[] }> {
  const parsed = JSON.parse(fs.readFileSync(sourcePath, 'utf-8')) as { records?: ExternalDeadline[] };
  if (!Array.isArray(parsed.records)) throw new Error('总控 deadlines.json 缺少 records 数组');
  const items: ImportItem[] = [];
  for (const record of parsed.records) {
    if (!record.id || !record.case_id || !record.case_name || !record.event || !record.date) {
      items.push({ recordId: record.id || 0, caseName: record.case_name || '未命名记录', eventDate: record.date || '', action: 'skipped', reason: '节点必要字段不完整' });
      continue;
    }
    const cases = listCases();
    const pathMatches = cases.filter((item) => path.resolve(item.rootPath) === path.resolve(record.case_path));
    const numberMatches = cases.filter((item) => normalizeCaseNumber(item.caseNumber) === normalizeCaseNumber(record.caseno));
    let targetCaseId = pathMatches.length === 1 ? pathMatches[0].id : numberMatches.length === 1 ? numberMatches[0].id : undefined;
    let action: ImportItem['action'] = 'created';
    let reason = pathMatches.length === 1 ? '按唯一卷宗目录匹配' : numberMatches.length === 1 ? '按唯一案号匹配' : '';

    if (pathMatches.length > 1) {
      items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'skipped', reason: '卷宗目录对应多个案件，需人工核对' });
      continue;
    }
    if (!targetCaseId && numberMatches.length > 1) {
      items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'skipped', reason: '案号对应多个案件且目录未登记，需人工核对' });
      continue;
    }
    if (!targetCaseId) {
      if (!apply || !fs.existsSync(record.case_path) || !fs.statSync(record.case_path).isDirectory()) {
        items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'skipped', reason: '工作台无对应案件，源目录不可直接登记' });
        continue;
      }
      const registered = registerExistingCaseFolder({
        rootPath: record.case_path,
        caseName: record.case_name,
        businessCategory: 'civil' as CaseBusinessCategory,
        caseNumber: record.caseno,
        court: courtFromPlace(record.place),
        stage: '诉讼/仲裁',
        notes: `业务总控同步登记｜记录 #${record.id}`
      });
      targetCaseId = registered.profile.caseId;
      action = 'register-and-create';
      reason = '登记现有卷宗并导入节点';
    }
    if (!targetCaseId) throw new Error('未能确定节点目标案件');
    const operation = operationId(record);
    const existing = listDeadlines(targetCaseId);
    const imported = existing.find((item) => item.operationId === operation);
    const next = {
      caseId: targetCaseId,
      eventType: record.event,
      title: record.event === '开庭' ? '开庭审理' : record.event,
      eventDate: record.date,
      eventTime: record.time,
      place: record.place,
      notes: notes(record),
      operationId: operation
    };
    if (imported) {
      if (sameHearing(imported, next) && (imported.notes || '') === next.notes) {
        items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'existing', reason: '节点已存在，未重复导入', targetCaseId });
      } else {
        if (apply) {
          getDb().prepare(`UPDATE deadlines SET event_type=?,title=?,event_date=?,event_time=?,place=?,notes=?,updated_at=? WHERE id=? AND operation_id=?`)
            .run(next.eventType, next.title, next.eventDate, next.eventTime || null, next.place || null, next.notes, new Date().toISOString(), imported.id, operation);
        }
        items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'updated', reason: '按总控当前内容更新原导入节点', targetCaseId });
      }
      continue;
    }
    if (existing.some((item) => sameHearing(item, next))) {
      items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action: 'existing', reason: '相同庭期已存在，未重复导入', targetCaseId });
      continue;
    }
    if (apply) {
      const created = createDeadline(next);
      getDb().prepare('UPDATE deadlines SET created_at=? WHERE id=?').run(sourceTimestamp(record), created.id);
    }
    items.push({ recordId: record.id, caseName: record.case_name, eventDate: record.date, eventTime: record.time, action, reason: reason || '导入新节点', targetCaseId });
  }
  if (apply) void import('./ledgerService.js').then(({ syncLedgerFiles }) => syncLedgerFiles());
  return { sourcePath, applied: apply, total: items.length, items };
}
