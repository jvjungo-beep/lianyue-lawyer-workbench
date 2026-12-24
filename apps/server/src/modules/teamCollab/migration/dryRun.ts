import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isIgnoredSyncNoiseFile,
  isNutstoreConflictFileName,
  localPath,
  parseMarkdownFrontmatter
} from '../../../nutstoreGuard.js';
import {
  assertSyntheticFixtureRoot,
  canonicalJson,
  fixturePath,
  safeReadFile,
  semanticHash,
  sha256,
  walkFixtureFiles
} from './io.js';
import type {
  MigrationCategory,
  MigrationDiagnostic,
  MigrationDryRunReport,
  MigrationEntityType,
  MigrationFixtureInput,
  MigrationManifestEntry,
  MigrationSourcePresence,
  ReplayMapping
} from './types.js';

interface WorkRecord {
  entityType: MigrationEntityType;
  sourceStableId: string;
  category: MigrationCategory;
  reasons: Set<string>;
  sha256: string | null;
  semanticSha256: string | null;
  sizeBytes: number;
  operationNamespace?: string;
  operationId?: string;
  parentOperationId?: string;
  entityParentId?: string;
  memberUuid?: string;
  logId?: string;
  todoId?: string;
  eventId?: string;
  portableCaseId?: string;
  identityKey?: string;
  identityValue?: string;
  changeKind?: 'create' | 'update' | 'withdraw';
  outboxState?: 'pending' | 'published' | 'cancelled' | 'unknown';
  payload?: Record<string, unknown>;
}

interface Context {
  sourceId: string;
  records: WorkRecord[];
  diagnostics: MigrationDiagnostic[];
  sources: MigrationSourcePresence[];
  maxFileBytes: number;
  memberAliases: Map<string, string>;
  caseIds: Set<string>;
  caseLocalAliases: Map<string, string>;
}

const SHAREABLE = new Set<MigrationEntityType>([
  'case_log', 'team_log_markdown', 'team_log_event', 'team_todo_item', 'team_todo_event',
  'member_identity', 'case_identity', 'case_alias', 'case_metadata'
]);

function recordId(sourceId: string, record: WorkRecord): string {
  return sha256(`${sourceId}\0${record.entityType}\0${record.sourceStableId.normalize('NFC')}`);
}

function diagnostic(context: Context, code: string, message: string, record?: WorkRecord): void {
  context.diagnostics.push({
    code,
    message,
    ...(record ? { recordId: recordId(context.sourceId, record), entityType: record.entityType } : {})
  });
}

function reason(record: WorkRecord, code: string, category?: MigrationCategory): void {
  record.reasons.add(code);
  if (category) record.category = category;
}

function baseRecord(
  entityType: MigrationEntityType,
  sourceStableId: string,
  category: MigrationCategory,
  sizeBytes: number,
  rawHash: string | null,
  semantic: unknown
): WorkRecord {
  return {
    entityType,
    sourceStableId,
    category,
    reasons: new Set(),
    sha256: rawHash,
    semanticSha256: semantic === undefined ? null : semanticHash(semantic),
    sizeBytes
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function hasLocalPath(value: unknown): boolean {
  if (typeof value === 'string') return localPath.test(value);
  if (Array.isArray(value)) return value.some(hasLocalPath);
  if (value && typeof value === 'object') return Object.values(value).some(hasLocalPath);
  return false;
}

function tableRows(db: DatabaseSync, table: string): Record<string, unknown>[] | null {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  if (!exists) return null;
  return db.prepare(`SELECT * FROM "${table}"`).all() as unknown as Record<string, unknown>[];
}

function addSqliteRecords(context: Context, dbPath: string, input: MigrationFixtureInput): void {
  const stat = fs.lstatSync(dbPath, { throwIfNoEntry: false });
  if (!stat) {
    context.sources.push({ source: 'sqlite', present: false, missingIsNotDeletion: true });
    diagnostic(context, 'sqlite_missing', '显式 SQLite 夹具不存在；未据此推断任何删除');
    return;
  }
  context.sources.push({ source: 'sqlite', present: true, missingIsNotDeletion: true });
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('SQLite 夹具必须是普通文件且不能是软链');
  const sharedLogs = new Set(input.sharedCaseLogIds || []);
  const sharedDailyItems = new Set(input.sharedDailyItemIds || []);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    const tables: Array<[string, MigrationEntityType]> = [
      ['case_logs', 'case_log'],
      ['daily_case_log_batches', 'daily_batch'],
      ['daily_case_log_items', 'daily_item'],
      ['team_log_outbox', 'team_log_outbox'],
      ['team_log_cache', 'team_log_cache'],
      ['case_identity_bindings', 'case_identity'],
      ['team_case_alias', 'case_alias']
    ];
    for (const [table, entityType] of tables) {
      const rows = tableRows(db, table);
      if (rows === null) {
        diagnostic(context, 'table_missing', `${table} 不存在；只记录缺失，不生成删除`, undefined);
        continue;
      }
      for (const row of rows) {
        const raw = canonicalJson(row);
        let record: WorkRecord;
        if (entityType === 'case_log') {
          const id = text(row.id) || sha256(raw);
          const dailyItemId = text(row.daily_item_id);
          const explicitlyShared = sharedLogs.has(id) || Boolean(dailyItemId && sharedDailyItems.has(dailyItemId));
          record = baseRecord(entityType, id, explicitlyShared ? 'allowed_shared' : 'retained_private', Buffer.byteLength(raw), sha256(raw), row);
          record.entityParentId = text(row.case_id) || dailyItemId || id;
          record.portableCaseId = text(row.case_id);
          record.operationNamespace = dailyItemId ? 'daily-item' : 'case-log';
          record.operationId = dailyItemId || text(row.operation_id);
          if (explicitlyShared && !record.operationId) reason(record, 'missing_operation_id', 'quarantined');
          if (explicitlyShared && record.portableCaseId && !context.caseIds.has(record.portableCaseId)) {
            // Resolved again after all identity sources have been read.
            reason(record, 'identity_check_pending');
          }
        } else if (entityType === 'daily_batch') {
          const id = text(row.id) || sha256(raw);
          record = baseRecord(entityType, id, 'retained_private', Buffer.byteLength(raw), sha256(raw), row);
          record.operationNamespace = 'daily-batch';
          record.operationId = text(row.operation_id);
          record.entityParentId = id;
        } else if (entityType === 'daily_item') {
          const id = text(row.id) || sha256(raw);
          record = baseRecord(entityType, id, 'retained_private', Buffer.byteLength(raw), sha256(raw), row);
          record.entityParentId = text(row.batch_id);
          // daily_item_id is the generated log's import key, not an operation on the private source item.
          if (!record.entityParentId) reason(record, 'missing_parent', 'quarantined');
        } else if (entityType === 'team_log_outbox' || entityType === 'team_log_cache') {
          const operationId = text(row.op) || sha256(raw);
          record = baseRecord(entityType, `${text(row.scope) || ''}:${operationId}`, 'retained_private', Buffer.byteLength(raw), sha256(raw), undefined);
          record.operationNamespace = 'team-log';
          record.operationId = operationId;
          try {
            const payload = asObject(JSON.parse(String(row.payload)));
            if (!payload) throw new Error('not an object');
            record.payload = payload;
            if (text(payload.operationId) !== operationId) reason(record, 'operation_id_mismatch', 'quarantined');
            if (entityType === 'team_log_outbox' && text(row.log_id) && text(payload.logId) !== text(row.log_id)) {
              reason(record, 'log_id_mismatch', 'quarantined');
            }
            record.semanticSha256 = semanticHash(payload);
            record.parentOperationId = text(payload.parent);
            record.memberUuid = text(payload.memberUuid);
            record.logId = text(payload.logId);
            record.portableCaseId = text(payload.portableCaseId);
            record.entityParentId = `${record.memberUuid || ''}:${record.logId || ''}`;
            const kind = text(payload.kind);
            if (kind === 'create' || kind === 'update' || kind === 'withdraw') record.changeKind = kind;
            else reason(record, 'invalid_change', 'quarantined');
          } catch {
            reason(record, 'bad_json', 'quarantined');
          }
          if (entityType === 'team_log_outbox') {
            const sent = Number(row.sent);
            record.outboxState = sent === 0 ? 'pending' : sent === 1 ? 'published' : sent === 2 ? 'cancelled' : 'unknown';
            if (sent === 0) reason(record, 'pending_outbox', 'quarantined');
            else if (sent === 1) reason(record, 'published_outbox');
            else if (sent === 2) reason(record, 'cancelled_outbox', 'quarantined');
            else reason(record, 'unknown_outbox_state', 'quarantined');
          } else reason(record, 'read_cache_only');
        } else {
          const localId = text(row.local_case_id) || text(row.local_id) || sha256(raw);
          const portable = text(row.portable_id) || text(row.portable);
          record = baseRecord(entityType, `${localId}:${portable || ''}`, 'allowed_shared', Buffer.byteLength(raw), sha256(raw), row);
          record.entityParentId = portable || localId;
          record.portableCaseId = portable;
          record.identityKey = portable ? `portable:${portable}` : undefined;
          record.identityValue = localId;
          record.operationNamespace = 'case-identity';
          record.operationId = `${entityType}:${localId}:${portable || ''}`;
          if (!portable) reason(record, 'unmapped_case', 'quarantined');
          else {
            context.caseIds.add(portable);
            const previous = context.caseLocalAliases.get(localId);
            if (previous && previous !== portable) reason(record, 'case_identity_conflict', 'conflict');
            context.caseLocalAliases.set(localId, portable);
          }
          if (hasLocalPath(row)) reason(record, 'local_path', 'quarantined');
        }
        context.records.push(record);
      }
    }
  } finally {
    db.close();
  }
}

interface ParsedFile {
  record: WorkRecord;
  value?: Record<string, unknown>;
}

function fileRecord(
  context: Context,
  entityType: MigrationEntityType,
  sourceStableId: string,
  file: string,
  category: MigrationCategory,
  maxBytes = context.maxFileBytes
): ParsedFile {
  const read = safeReadFile(file, maxBytes);
  if (read.kind !== 'ok') {
    const record = baseRecord(entityType, sourceStableId, 'quarantined', read.sizeBytes, null, undefined);
    reason(record, read.kind === 'missing' ? 'source_missing_not_deletion' : read.kind, 'quarantined');
    return { record };
  }
  const data = read.data!;
  const rawHash = sha256(data);
  const record = baseRecord(entityType, sourceStableId, category, data.byteLength, rawHash, undefined);
  return { record, value: { $raw: data.toString('utf8') } };
}

function parseJsonFile(context: Context, entityType: MigrationEntityType, stableId: string, file: string, category: MigrationCategory): ParsedFile {
  const parsed = fileRecord(context, entityType, stableId, file, category);
  if (!parsed.value) return parsed;
  try {
    const value = asObject(JSON.parse(parsed.value.$raw as string));
    if (!value) throw new Error('not an object');
    parsed.record.semanticSha256 = semanticHash(value);
    parsed.record.payload = value;
    parsed.value = value;
    if (hasLocalPath(value)) reason(parsed.record, 'local_path', 'quarantined');
  } catch {
    parsed.value = undefined;
    reason(parsed.record, 'bad_json', 'quarantined');
  }
  return parsed;
}

function addMemberIdentity(context: Context, root: string, memberRootByPath: Map<string, string>): void {
  const markerIds: Array<{ marker: string; memberUuid?: string }> = [];
  for (const marker of ['.workbench-member.json', 'workbench-member.json']) {
    const file = path.join(root, marker);
    const parsed = parseJsonFile(context, 'member_identity', `${root}:${marker}`, file, 'allowed_shared');
    const memberUuid = parsed.value ? text(parsed.value.memberUuid) : undefined;
    parsed.record.memberUuid = memberUuid;
    parsed.record.entityParentId = memberUuid;
    parsed.record.operationNamespace = 'member-identity';
    parsed.record.operationId = memberUuid ? `${memberUuid}` : undefined;
    parsed.record.identityKey = memberUuid ? `member:${memberUuid}` : undefined;
    parsed.record.identityValue = canonicalJson(parsed.value || null);
    if (!memberUuid) reason(parsed.record, 'invalid_member_identity', 'quarantined');
    markerIds.push({ marker, memberUuid });
    context.records.push(parsed.record);
  }
  const validIds = [...new Set(markerIds.map(item => item.memberUuid).filter((value): value is string => Boolean(value)))];
  const memberUuid = validIds.length === 1 ? validIds[0] : undefined;
  if (validIds.length > 1) {
    for (const record of context.records.filter(item => item.entityType === 'member_identity' && item.sourceStableId.startsWith(`${root}:`))) {
      reason(record, 'member_identity_disagreement', 'conflict');
    }
  }
  if (memberUuid) {
    memberRootByPath.set(root, memberUuid);
    context.memberAliases.set(`person_${memberUuid.replaceAll('-', '')}`, memberUuid);
    context.memberAliases.set(memberUuid, memberUuid);
  }
  const aliasFile = path.join(root, 'member-aliases.json');
  if (fs.lstatSync(aliasFile, { throwIfNoEntry: false })) {
    const parsed = parseJsonFile(context, 'member_alias', `${root}:member-aliases.json`, aliasFile, 'retained_private');
    const aliases = Array.isArray(parsed.value?.aliases) ? parsed.value.aliases : [];
    // Replace the container record with one private record per alias; no alias is uploaded.
    if (parsed.record.category === 'quarantined') context.records.push(parsed.record);
    for (const alias of aliases) {
      if (typeof alias !== 'string' || !alias) continue;
      const aliasRecord = baseRecord('member_alias', `${root}:${alias}`, 'retained_private', 0, sha256(alias), { alias, memberUuid });
      aliasRecord.memberUuid = memberUuid;
      aliasRecord.entityParentId = memberUuid;
      aliasRecord.identityKey = `alias:${alias}`;
      aliasRecord.identityValue = memberUuid;
      if (!memberUuid) reason(aliasRecord, 'invalid_member_identity', 'quarantined');
      else {
        const previous = context.memberAliases.get(alias);
        if (previous && previous !== memberUuid) reason(aliasRecord, 'alias_identity_conflict', 'conflict');
        context.memberAliases.set(alias, memberUuid);
      }
      context.records.push(aliasRecord);
    }
  }
}

function validateChange(context: Context, record: WorkRecord, memberUuid: string | undefined): void {
  const value = record.payload;
  if (!value) return;
  const kind = text(value.kind);
  const operationId = text(value.operationId);
  const logId = text(value.logId);
  const changeMember = text(value.memberUuid);
  if (!operationId || !logId || !changeMember || !['create', 'update', 'withdraw'].includes(kind || '')) {
    reason(record, 'invalid_change', 'quarantined');
    return;
  }
  record.operationNamespace = 'team-log';
  record.operationId = operationId;
  record.parentOperationId = text(value.parent);
  record.memberUuid = changeMember;
  record.logId = logId;
  record.entityParentId = `${changeMember}:${logId}`;
  record.portableCaseId = text(value.portableCaseId);
  record.changeKind = kind as 'create' | 'update' | 'withdraw';
  if (!memberUuid || changeMember !== memberUuid) reason(record, 'member_identity_mismatch', 'quarantined');
  if (!record.portableCaseId) reason(record, 'unmapped_case', 'quarantined');
  if (kind === 'create' && value.parent !== null) reason(record, 'invalid_parent', 'quarantined');
  if (kind !== 'create' && !record.parentOperationId) reason(record, 'missing_parent', 'quarantined');
  if (kind === 'withdraw' && value.content !== '') reason(record, 'invalid_withdrawal', 'quarantined');
}

function addTeamLogRoot(context: Context, root: string, memberRootByPath: Map<string, string>): void {
  addMemberIdentity(context, root, memberRootByPath);
  const memberUuid = memberRootByPath.get(root);
  for (const entry of walkFixtureFiles(root)) {
    const name = path.basename(entry.absolutePath);
    if (['.workbench-member.json', 'workbench-member.json', 'member-aliases.json'].includes(entry.relativePath)) continue;
    const parts = entry.relativePath.split('/');
    const isLog = parts[0] === 'logs' && parts.length === 3 && name.endsWith('.md');
    const isEvent = parts[0] === 'events' && parts.length === 3 && name.endsWith('.json');
    const conflictCopy = isNutstoreConflictFileName(name);
    if (isIgnoredSyncNoiseFile(name) && !conflictCopy) {
      const noise = baseRecord('sync_artifact', `${root}:${entry.relativePath}`, 'quarantined', entry.stat.size,
        entry.stat.isSymbolicLink() ? null : sha256(`${entry.relativePath}\0${entry.stat.size}`), undefined);
      reason(noise, entry.stat.isSymbolicLink() ? 'symlink' : 'noise', 'quarantined');
      if (entry.stat.size > context.maxFileBytes) reason(noise, 'oversize', 'quarantined');
      context.records.push(noise);
      continue;
    }
    if (!isLog && !isEvent && !conflictCopy) {
      const unknown = baseRecord('sync_artifact', `${root}:${entry.relativePath}`, 'quarantined', entry.stat.size,
        entry.stat.isSymbolicLink() ? null : sha256(`${entry.relativePath}\0${entry.stat.size}`), undefined);
      reason(unknown, entry.stat.isSymbolicLink() ? 'symlink' : 'unexpected_file', 'quarantined');
      if (entry.stat.size > context.maxFileBytes) reason(unknown, 'oversize', 'quarantined');
      context.records.push(unknown);
      continue;
    }
    const entityType = isEvent ? 'team_log_event' : 'team_log_markdown';
    const parsed = isEvent
      ? parseJsonFile(context, entityType, `${root}:${entry.relativePath}`, entry.absolutePath, 'allowed_shared')
      : fileRecord(context, entityType, `${root}:${entry.relativePath}`, entry.absolutePath, 'allowed_shared', Math.min(context.maxFileBytes, 512 * 1024));
    if (!isEvent && parsed.value) {
      try {
        const markdown = parseMarkdownFrontmatter(parsed.value.$raw as string);
        parsed.record.payload = { ...markdown.frontmatter, content: markdown.body };
        parsed.record.semanticSha256 = semanticHash(parsed.record.payload);
        parsed.value = parsed.record.payload;
        if (hasLocalPath(parsed.record.payload)) reason(parsed.record, 'local_path', 'quarantined');
      } catch {
        parsed.value = undefined;
        reason(parsed.record, 'bad_markdown', 'quarantined');
      }
    }
    if (conflictCopy) reason(parsed.record, 'conflict_copy', 'conflict');
    validateChange(context, parsed.record, memberUuid);
    if (parsed.record.operationId && isEvent && name !== `${parsed.record.operationId}.json`) reason(parsed.record, 'path_mismatch', 'quarantined');
    if (parsed.record.logId && isLog && !name.endsWith(`_log_${parsed.record.logId}.md`)) reason(parsed.record, 'path_mismatch', 'quarantined');
    context.records.push(parsed.record);
  }
}

function addTeamTodoRoot(context: Context, root: string): void {
  for (const entry of walkFixtureFiles(root)) {
    const name = path.basename(entry.absolutePath);
    const parts = entry.relativePath.split('/');
    if (entry.relativePath === 'events/workbench-events.json') continue;
    const isItem = parts[0] === 'items' && parts.length === 2 && name.endsWith('.json');
    const isEvent = parts[0] === 'events' && parts.length === 3 && name.endsWith('.json');
    const conflictCopy = isNutstoreConflictFileName(name);
    if ((!isItem && !isEvent) || (isIgnoredSyncNoiseFile(name) && !conflictCopy)) {
      const artifact = baseRecord('sync_artifact', `${root}:${entry.relativePath}`, 'quarantined', entry.stat.size,
        entry.stat.isSymbolicLink() ? null : sha256(`${entry.relativePath}\0${entry.stat.size}`), undefined);
      reason(artifact, entry.stat.isSymbolicLink() ? 'symlink' : conflictCopy ? 'conflict_copy' : isIgnoredSyncNoiseFile(name) ? 'noise' : 'unexpected_file', 'quarantined');
      if (entry.stat.size > context.maxFileBytes) reason(artifact, 'oversize', 'quarantined');
      context.records.push(artifact);
      continue;
    }
    const entityType = isItem ? 'team_todo_item' : 'team_todo_event';
    const parsed = parseJsonFile(context, entityType, `${root}:${entry.relativePath}`, entry.absolutePath, 'allowed_shared');
    const value = parsed.value;
    if (value) {
      const operationId = text(value.operationId);
      parsed.record.operationNamespace = 'team-todo';
      parsed.record.operationId = operationId;
      if (!operationId) reason(parsed.record, 'missing_operation_id', 'quarantined');
      const actor = isItem ? text(value.recordedBy) : text(value.operator);
      const memberUuid = actor ? context.memberAliases.get(actor) : undefined;
      parsed.record.memberUuid = memberUuid;
      if (!actor || !memberUuid) reason(parsed.record, 'unmapped_member', 'quarantined');
      const portableCaseId = text(value.portableCaseId);
      parsed.record.portableCaseId = portableCaseId;
      if (value.caseId && !portableCaseId) reason(parsed.record, 'unmapped_case', 'quarantined');
      if (isItem) {
        const todoId = text(value.todoId);
        parsed.record.todoId = todoId;
        parsed.record.entityParentId = todoId;
        if (!todoId || name !== `${todoId}.json`) reason(parsed.record, 'path_mismatch', 'quarantined');
      } else {
        const eventId = text(value.eventId);
        parsed.record.eventId = eventId;
        parsed.record.todoId = parts[1];
        parsed.record.entityParentId = parts[1];
        parsed.record.parentOperationId = text(value.baseStatusEventId);
        if (!eventId || name !== `${eventId}.json`) reason(parsed.record, 'path_mismatch', 'quarantined');
      }
    }
    if (conflictCopy) reason(parsed.record, 'conflict_copy', 'conflict');
    context.records.push(parsed.record);
  }
}

function addCaseMetadataRoot(context: Context, root: string): void {
  for (const entry of walkFixtureFiles(root)) {
    const name = path.basename(entry.absolutePath);
    if (!name.includes('_案件元数据') || !name.endsWith('.json')) continue;
    const conflictCopy = isNutstoreConflictFileName(name);
    const parsed = parseJsonFile(context, 'case_metadata', `${root}:${entry.relativePath}`, entry.absolutePath, 'allowed_shared');
    const caseId = parsed.value ? text(parsed.value.caseId) : undefined;
    parsed.record.entityParentId = caseId;
    parsed.record.portableCaseId = caseId;
    parsed.record.operationNamespace = 'case-metadata';
    parsed.record.operationId = caseId;
    parsed.record.identityKey = caseId ? `metadata:${caseId}` : undefined;
    parsed.record.identityValue = parsed.record.semanticSha256 || undefined;
    if (!caseId) reason(parsed.record, 'unmapped_case', 'quarantined');
    else context.caseIds.add(caseId);
    if (conflictCopy) reason(parsed.record, 'conflict_copy', 'conflict');
    reason(parsed.record, 'identity_only');
    context.records.push(parsed.record);
  }
}

function addTodoCache(context: Context, file: string): void {
  const parsed = fileRecord(context, 'team_todo_cache', file, file, 'retained_private');
  if (parsed.value) {
    try {
      const value = JSON.parse(parsed.value.$raw as string) as unknown;
      parsed.record.semanticSha256 = semanticHash(value);
      reason(parsed.record, 'offline_snapshot_not_authority');
    } catch {
      reason(parsed.record, 'bad_json', 'quarantined');
    }
  }
  context.records.push(parsed.record);
}

function categoryRank(category: MigrationCategory): number {
  return category === 'conflict' ? 4 : category === 'quarantined' ? 3 : category === 'duplicate' ? 2 : 1;
}

function resolveDuplicates(context: Context): void {
  const groups = new Map<string, WorkRecord[]>();
  for (const record of context.records) {
    if (!record.operationNamespace || !record.operationId || !record.semanticSha256) continue;
    const key = `${record.operationNamespace}\0${record.operationId}`;
    const group = groups.get(key) || [];
    group.push(record);
    groups.set(key, group);
  }
  const priority = (record: WorkRecord): number => {
    // A conflict copy may be deduplicated, but must never become the canonical source.
    const conflictPenalty = record.reasons.has('conflict_copy') ? 10 : 0;
    if (record.entityType === 'team_log_markdown' || record.entityType === 'team_log_event' ||
        record.entityType === 'team_todo_item' || record.entityType === 'team_todo_event') return conflictPenalty;
    if (record.entityType === 'team_log_outbox') return 1 + conflictPenalty;
    if (record.entityType === 'team_log_cache') return 2 + conflictPenalty;
    return 1 + conflictPenalty;
  };
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const hashes = new Set(group.map(record => record.semanticSha256));
    if (hashes.size > 1) {
      for (const record of group) reason(record, 'duplicate_operation_different_content', 'conflict');
      continue;
    }
    group.sort((left, right) => priority(left) - priority(right) || recordId(context.sourceId, left).localeCompare(recordId(context.sourceId, right)));
    for (const duplicate of group.slice(1)) {
      if (duplicate.category === 'quarantined') continue;
      if (duplicate.category === 'conflict' && [...duplicate.reasons].some(code => code !== 'conflict_copy')) continue;
      duplicate.category = 'duplicate';
      reason(duplicate, 'duplicate_operation_same_content');
    }
  }
  for (const [key, group] of groups) {
    if (group.length > 1 && new Set(group.map(record => record.semanticSha256)).size > 1) {
      diagnostic(context, 'duplicate_operation_different_content', `操作命名空间 ${sha256(key).slice(0, 16)} 存在异内容副本，整组隔离`);
    }
  }
}

function resolveIdentityDuplicates(context: Context): void {
  const groups = new Map<string, WorkRecord[]>();
  for (const record of context.records) {
    if (!record.identityKey) continue;
    const group = groups.get(record.identityKey) || [];
    group.push(record);
    groups.set(record.identityKey, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const values = new Set(group.map(record => record.identityValue || record.semanticSha256));
    if (values.size > 1) {
      for (const record of group) reason(record, 'identity_conflict', 'conflict');
    } else {
      group.sort((left, right) => recordId(context.sourceId, left).localeCompare(recordId(context.sourceId, right)));
      for (const record of group.slice(1)) {
        if (categoryRank(record.category) < 3) {
          record.category = 'duplicate';
          reason(record, 'duplicate_identity');
        }
      }
    }
  }
}

function resolveRelations(context: Context): void {
  const teamLogOperations = new Map<string, WorkRecord[]>();
  const markdownCreates = new Set<string>();
  const todoItems = new Set<string>();
  const todoEvents = new Map<string, WorkRecord>();
  for (const record of context.records) {
    if (record.operationNamespace === 'team-log' && record.operationId) {
      const key = `${record.memberUuid}:${record.logId}:${record.operationId}`;
      const group = teamLogOperations.get(key) || [];
      group.push(record);
      teamLogOperations.set(key, group);
    }
    if (record.entityType === 'team_log_markdown' && record.changeKind === 'create' &&
        (record.category === 'allowed_shared' || record.category === 'duplicate')) {
      markdownCreates.add(`${record.memberUuid}:${record.logId}`);
    }
    if (record.entityType === 'team_todo_item' && record.todoId &&
        (record.category === 'allowed_shared' || record.category === 'duplicate')) todoItems.add(record.todoId);
    if (record.entityType === 'team_todo_event' && record.eventId) todoEvents.set(`${record.todoId}:${record.eventId}`, record);
  }
  for (const record of context.records) {
    if (record.entityType === 'case_log' && record.portableCaseId) {
      const mapped = context.caseLocalAliases.get(record.portableCaseId);
      if (mapped) record.portableCaseId = mapped;
    }
    if (record.category === 'conflict') continue;
    if (record.entityType === 'team_log_event') {
      if (!markdownCreates.has(`${record.memberUuid}:${record.logId}`)) reason(record, 'orphan_event', 'quarantined');
      const parents = record.parentOperationId
        ? teamLogOperations.get(`${record.memberUuid}:${record.logId}:${record.parentOperationId}`) || []
        : [];
      if (record.parentOperationId && !parents.length) reason(record, 'missing_parent', 'quarantined');
      else if (parents.some(parent => parent.outboxState === 'pending')) reason(record, 'parent_pending', 'quarantined');
      else if (record.parentOperationId && !parents.some(parent =>
        (parent.entityType === 'team_log_markdown' || parent.entityType === 'team_log_event') &&
        (parent.category === 'allowed_shared' || parent.category === 'duplicate'))) {
        reason(record, 'parent_not_replayable', 'quarantined');
      }
    }
    if (record.entityType === 'team_todo_event') {
      if (!record.todoId || !todoItems.has(record.todoId)) reason(record, 'orphan_event', 'quarantined');
      if (record.parentOperationId) {
        const parent = todoEvents.get(`${record.todoId}:${record.parentOperationId}`);
        if (!parent) reason(record, 'missing_parent', 'quarantined');
        else if (parent.category !== 'allowed_shared' && parent.category !== 'duplicate') reason(record, 'parent_not_replayable', 'quarantined');
        else if (parent.operationId) record.parentOperationId = parent.operationId;
      }
    }
    if (SHAREABLE.has(record.entityType) && record.portableCaseId && record.category === 'allowed_shared' &&
        !context.caseIds.has(record.portableCaseId)) {
      reason(record, 'unmapped_case', 'quarantined');
    }
    if (record.reasons.has('identity_check_pending')) {
      record.reasons.delete('identity_check_pending');
      if (record.portableCaseId && !context.caseIds.has(record.portableCaseId)) reason(record, 'unmapped_case', 'quarantined');
    }
  }
  const sharedLogCreates = new Set(context.records.filter(record => record.entityType === 'team_log_markdown').map(record => record.operationId));
  for (const record of context.records) {
    if (record.entityType === 'team_log_outbox' && record.outboxState === 'pending') {
      diagnostic(context, 'pending_outbox', '未决 outbox 仅保留原操作与映射，不重复发布', record);
    }
    if (record.entityType === 'team_log_cache' && record.operationId && !sharedLogCreates.has(record.operationId) &&
        !context.records.some(other => other.entityType === 'team_log_event' && other.operationId === record.operationId) &&
        !context.records.some(other => other.entityType === 'team_log_outbox' && other.operationId === record.operationId)) {
      reason(record, 'source_file_missing_not_deletion');
      diagnostic(context, 'source_missing_not_deletion', '缓存存在但权威文件暂缺；保留缓存且不生成删除', record);
    }
  }
}

function operationIdFor(record: WorkRecord): string | undefined {
  if (record.operationNamespace && record.operationId) return `${record.operationNamespace}:${record.operationId}`;
  return `${record.entityType}:${record.sourceStableId}`;
}

function targetEntityFor(record: WorkRecord): string {
  return `entity_${sha256(`${record.entityType}\0${record.entityParentId || record.sourceStableId}`)}`;
}

function detectParentCycles(context: Context): void {
  const eligible = context.records.filter(record => record.category === 'allowed_shared' && SHAREABLE.has(record.entityType));
  const byOperation = new Map(eligible.map(record => [operationIdFor(record), record] as const));
  for (const record of eligible) {
    const seen = new Set<string>();
    let current: WorkRecord | undefined = record;
    while (current?.parentOperationId) {
      const parentOperation = current.entityType === 'team_log_event' || current.entityType === 'team_todo_event'
        ? `${current.operationNamespace}:${current.parentOperationId}`
        : current.parentOperationId;
      if (seen.has(parentOperation)) {
        reason(record, 'parent_cycle', 'conflict');
        break;
      }
      seen.add(parentOperation);
      current = byOperation.get(parentOperation);
      if (!current) break;
    }
  }
}

function replayMappings(context: Context): ReplayMapping[] {
  const eligible = context.records.filter(record => record.category === 'allowed_shared' && SHAREABLE.has(record.entityType) && record.sha256);
  const mappings = new Map<string, { record: WorkRecord; mapping: ReplayMapping }>();
  for (const record of eligible) {
    const op = operationIdFor(record)!;
    const parent = record.parentOperationId
      ? `migration_${sha256(`${context.sourceId}\0${record.operationNamespace}:${record.parentOperationId}`)}`
      : undefined;
    mappings.set(op, {
      record,
      mapping: {
        recordId: recordId(context.sourceId, record),
        sourceEntityHash: sha256(`${context.sourceId}\0${record.entityParentId || record.sourceStableId}`),
        targetEntityId: targetEntityFor(record),
        targetOperationId: `migration_${sha256(`${context.sourceId}\0${op}`)}`,
        ...(parent ? { parentTargetOperationId: parent } : {}),
        sourceSha256: record.sha256!,
        action: record.changeKind === 'withdraw' ? 'import_withdrawal' : 'import'
      }
    });
  }
  // Events also require their create item even when no explicit base status exists.
  for (const { record, mapping } of mappings.values()) {
    if (record.entityType === 'team_todo_event' && !mapping.parentTargetOperationId && record.todoId) {
      const item = eligible.find(candidate => candidate.entityType === 'team_todo_item' && candidate.todoId === record.todoId);
      if (item) mapping.parentTargetOperationId = `migration_${sha256(`${context.sourceId}\0${operationIdFor(item)}`)}`;
    }
  }
  const pending = new Map(mappings);
  const emitted = new Set<string>();
  const result: ReplayMapping[] = [];
  while (pending.size) {
    const ready = [...pending.values()].filter(({ mapping }) =>
      !mapping.parentTargetOperationId || emitted.has(mapping.parentTargetOperationId) ||
      ![...mappings.values()].some(candidate => candidate.mapping.targetOperationId === mapping.parentTargetOperationId)
    ).sort((left, right) => left.mapping.targetOperationId.localeCompare(right.mapping.targetOperationId));
    if (!ready.length) {
      // Cycles should already be conflicts; fail closed rather than emitting an unreplayable order.
      throw new Error('无法为重放映射建立无环依赖顺序');
    }
    for (const item of ready) {
      result.push(item.mapping);
      emitted.add(item.mapping.targetOperationId);
      pending.delete(operationIdFor(item.record)!);
    }
  }
  return result;
}

function manifestEntry(context: Context, record: WorkRecord): MigrationManifestEntry {
  const entry: MigrationManifestEntry = {
    recordId: recordId(context.sourceId, record),
    entityType: record.entityType,
    category: record.category,
    sha256: record.sha256,
    semanticSha256: record.semanticSha256,
    sizeBytes: record.sizeBytes,
    reasons: [...record.reasons].sort()
  };
  if (record.operationId) entry.operationHash = sha256(`${record.operationNamespace || ''}:${record.operationId}`);
  if (record.parentOperationId) entry.parentOperationHash = sha256(`${record.operationNamespace || ''}:${record.parentOperationId}`);
  if (record.changeKind) entry.changeKind = record.changeKind;
  if (record.outboxState) entry.outboxState = record.outboxState;
  return entry;
}

export function inventoryMigrationFixture(input: MigrationFixtureInput): MigrationDryRunReport {
  if (!input || typeof input.sourceId !== 'string' || !input.sourceId.trim() || input.sourceId.length > 128) {
    throw new Error('必须提供明确且简短的 sourceId');
  }
  const root = assertSyntheticFixtureRoot(input.fixtureRoot);
  const maxFileBytes = input.maxFileBytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > 16 * 1024 * 1024) {
    throw new Error('maxFileBytes 必须在 1 字节到 16 MiB 之间');
  }
  const context: Context = {
    sourceId: input.sourceId,
    records: [],
    diagnostics: [],
    sources: [],
    maxFileBytes,
    memberAliases: new Map(),
    caseIds: new Set(),
    caseLocalAliases: new Map()
  };
  const memberRootByPath = new Map<string, string>();
  // Identity sources are deliberately read before content, but no name-based inference is performed.
  for (const configured of input.teamLogRoots || []) {
    const logRoot = fixturePath(root, configured);
    const present = fs.lstatSync(logRoot, { throwIfNoEntry: false });
    context.sources.push({ source: 'team_log', present: Boolean(present), missingIsNotDeletion: true });
    if (present) addTeamLogRoot(context, logRoot, memberRootByPath);
    else diagnostic(context, 'source_missing_not_deletion', '团队日志夹具暂缺；未生成删除');
  }
  for (const configured of input.caseMetadataRoots || []) {
    const metadataRoot = fixturePath(root, configured);
    const present = fs.lstatSync(metadataRoot, { throwIfNoEntry: false });
    context.sources.push({ source: 'case_metadata', present: Boolean(present), missingIsNotDeletion: true });
    if (present) addCaseMetadataRoot(context, metadataRoot);
    else diagnostic(context, 'source_missing_not_deletion', '案件元数据夹具暂缺；未生成删除');
  }
  addSqliteRecords(context, fixturePath(root, input.sqlitePath), input);
  for (const configured of input.teamTodoRoots || []) {
    const todoRoot = fixturePath(root, configured);
    const present = fs.lstatSync(todoRoot, { throwIfNoEntry: false });
    context.sources.push({ source: 'team_todo', present: Boolean(present), missingIsNotDeletion: true });
    if (present) addTeamTodoRoot(context, todoRoot);
    else diagnostic(context, 'source_missing_not_deletion', '团队待办夹具暂缺；未生成删除');
  }
  for (const configured of input.todoCachePaths || []) {
    const cache = fixturePath(root, configured);
    const present = fs.lstatSync(cache, { throwIfNoEntry: false });
    context.sources.push({ source: 'todo_cache', present: Boolean(present), missingIsNotDeletion: true });
    addTodoCache(context, cache);
  }
  resolveDuplicates(context);
  resolveIdentityDuplicates(context);
  resolveRelations(context);
  detectParentCycles(context);
  const manifest = context.records.map(record => manifestEntry(context, record))
    .sort((left, right) => left.recordId.localeCompare(right.recordId));
  const summaryMap = new Map<string, {
    sourceId: string; entityType: MigrationEntityType; total: number; allowedShared: number;
    retainedPrivate: number; quarantined: number; duplicate: number; conflict: number; hashes: string[];
  }>();
  for (const entry of manifest) {
    const key = `${input.sourceId}\0${entry.entityType}`;
    const summary = summaryMap.get(key) || {
      sourceId: input.sourceId, entityType: entry.entityType, total: 0, allowedShared: 0,
      retainedPrivate: 0, quarantined: 0, duplicate: 0, conflict: 0, hashes: []
    };
    summary.total++;
    const field = ({ allowed_shared: 'allowedShared', retained_private: 'retainedPrivate', quarantined: 'quarantined', duplicate: 'duplicate', conflict: 'conflict' } as const)[entry.category];
    summary[field]++;
    summary.hashes.push(`${entry.recordId}:${entry.sha256 || 'not-read'}`);
    summaryMap.set(key, summary);
  }
  const summary = [...summaryMap.values()].map(({ hashes, ...item }) => ({
    ...item,
    sha256: sha256(hashes.sort().join('\n'))
  })).sort((left, right) => left.sourceId.localeCompare(right.sourceId) || left.entityType.localeCompare(right.entityType));
  const mappings = replayMappings(context);
  return {
    schemaVersion: 1,
    dryRun: true,
    centralWrites: 0,
    sourceId: input.sourceId,
    fixtureSha256: sha256(canonicalJson({ sourceId: input.sourceId, manifest: manifest.map(item => [item.recordId, item.sha256]) })),
    manifestSha256: sha256(canonicalJson(manifest)),
    deletionCandidates: [],
    missingPolicy: 'absence_is_not_deletion',
    identityPolicy: 'no_name_or_case_name_auto_merge',
    sources: context.sources,
    summary,
    manifest,
    replayMappings: mappings,
    diagnostics: context.diagnostics.sort((left, right) => left.code.localeCompare(right.code) || (left.recordId || '').localeCompare(right.recordId || ''))
  };
}
