import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { localDateString, UNENGAGED_CASE_NAME } from '@litigation/shared';
import type {
  CaseLogEntry,
  CaseLogUpdateInput,
  CaseProfile,
  ConvertDeadlineToLogInput,
  ConvertDeadlineToLogResult,
  DailyCaseLogBatch,
  DailyCaseLogItem,
  DeadlineRecord
} from '@litigation/shared';
import { getDb } from './db.js';
import { createModelClient, getModelRequestDefaults, resolveChatModel } from './modelProvider.js';
import { getDailyCaseLogSkill } from './skillLoader.js';
import { createTeamTodo, getTeamTodoConfig } from './teamTodoService.js';
import { getDeadline, setDeadlineStatusInTx, triggerLedgerRefresh } from './workflowService.js';

type Candidate = DailyCaseLogItem['candidates'][number];
type DailyInput = { date: string; text: string; operationId: string; authorId?: string | null };
type LogAuthor = { id: string; name: string };

interface CaseRow {
  id: string;
  name: string;
  case_number: string;
  profile_json: string;
}

interface CaseIdentity extends Candidate {
  label: string;
  number: string;
  ourParties: string[];
  opponentParties: string[];
}

interface LogRow {
  id: string;
  case_id: string | null;
  case_name: string;
  log_date: string;
  content: string;
  source: CaseLogEntry['source'];
  source_deadline_id?: string | null;
  author_id: string | null;
  author_name: string | null;
  created_at: string;
  case_removed?: number;
}

interface BatchRow {
  id: string;
  log_date: string;
  original_text: string;
  mode: DailyCaseLogBatch['mode'];
  author_id: string | null;
  author_name: string | null;
  created_at: string;
}

interface BatchItemRow {
  id: string;
  content: string;
  candidates_json: string;
  log_id: string | null;
  case_id: string | null;
  case_name: string | null;
  log_created_at: string | null;
  case_removed?: number;
}

interface Fragment {
  content: string;
  reference: string | null;
}

export class CaseLogError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 403 | 404 | 409 | 503 = 400,
    readonly code?: string
  ) {
    super(message);
  }
}

const MAX_TEXT_LENGTH = 20_000;
const pendingBatches = new Map<string, { db: DatabaseSync; input: DailyInput; result: Promise<DailyCaseLogBatch> }>();

function requireDate(value: string): void {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value) return;
  }
  throw new CaseLogError('日志日期必须是有效的 YYYY-MM-DD');
}

function requireText(value: string): void {
  if (typeof value !== 'string' || !value.trim()) throw new CaseLogError('请输入日志正文');
  if (value.length > MAX_TEXT_LENGTH) throw new CaseLogError(`日志正文最多 ${MAX_TEXT_LENGTH} 个字符`);
  if (value.includes('\0') || Buffer.from(value).toString() !== value) throw new CaseLogError('日志正文包含无效字符');
}

function requireId(value: string): void {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || value.includes('\0') || Buffer.from(value).toString() !== value) {
    throw new CaseLogError('日志操作标识无效');
  }
}

function resolveAuthor(db: DatabaseSync, authorId?: string | null): LogAuthor | null {
  if (authorId === undefined || authorId === null) return null;
  requireId(authorId);
  const author = db.prepare('SELECT id, name FROM lawyers WHERE id = ?').get(authorId) as LogAuthor | undefined;
  if (!author) throw new CaseLogError('署名律师不在名册中，请先在「设置 → 我的署名」中重新选择');
  return author;
}

function writeTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readProfile(row: CaseRow): Partial<CaseProfile> {
  try {
    const parsed = JSON.parse(row.profile_json);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Older registrations may lack structured party metadata.
  }
  return {};
}

function toCandidate(row: CaseRow): Candidate {
  return { caseId: row.id, caseName: row.name, caseNumber: row.case_number };
}

function requireRegisteredCase(db: DatabaseSync, caseId: string): Candidate {
  const row = db.prepare('SELECT id, name, case_number, profile_json FROM cases WHERE id = ?').get(caseId) as CaseRow | undefined;
  if (!row || readProfile(row).excluded) throw new CaseLogError('案件不存在或已移除，请选择仍在登记的案件', 404);
  return toCandidate(row);
}

function toLog(row: LogRow): CaseLogEntry {
  const log: CaseLogEntry = {
    id: row.id,
    caseId: row.case_id,
    caseName: row.case_name,
    date: row.log_date,
    content: row.content,
    source: row.source,
    ...(row.source_deadline_id ? { sourceDeadlineId: row.source_deadline_id } : {}),
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    createdAt: row.created_at
  };
  if (row.case_removed) {
    return { ...log, historyRetained: true, caseRemoved: true } as CaseLogEntry & { historyRetained: true; caseRemoved: true };
  }
  return log;
}

export function getCaseLog(logId: string): CaseLogEntry | null {
  requireId(logId);
  const row = getDb().prepare(`SELECT l.*, CASE WHEN l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM case_logs l LEFT JOIN cases c ON c.id = l.case_id WHERE l.id = ?`).get(logId) as LogRow | undefined;
  return row ? toLog(row) : null;
}

export function listCaseLogs(caseId?: string, date?: string): CaseLogEntry[] {
  if (caseId !== undefined) requireId(caseId);
  if (date !== undefined) requireDate(date);
  const clauses: string[] = [];
  const parameters: string[] = [];
  if (caseId !== undefined) {
    clauses.push('case_id = ?');
    parameters.push(caseId);
  }
  if (date !== undefined) {
    clauses.push('log_date = ?');
    parameters.push(date);
  }
  const rows = getDb().prepare(`SELECT l.*, CASE WHEN l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM case_logs l LEFT JOIN cases c ON c.id = l.case_id
    ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
    ORDER BY l.log_date DESC, l.created_at DESC, l.rowid DESC`).all(...parameters) as unknown as LogRow[];
  return rows.map(toLog);
}

export function addCaseLogInTx(
  db: DatabaseSync,
  caseId: string,
  input: { date: string; content: string; operationId: string; authorId?: string | null; sourceDeadlineId?: string | null }
): CaseLogEntry {
  if (!input || typeof input !== 'object') throw new CaseLogError('请提供日志内容');
  const { date, content, operationId, authorId, sourceDeadlineId } = input;
  requireId(caseId);
  requireId(operationId);
  requireDate(date);
  requireText(content);
  if (sourceDeadlineId) requireId(sourceDeadlineId);
  const author = resolveAuthor(db, authorId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE operation_id = ?').get(operationId) as LogRow | undefined;
  if (existing) {
    if (existing.case_id !== caseId || existing.log_date !== date || existing.content !== content || existing.author_id !== (author?.id ?? null)) {
      throw new CaseLogError('该操作标识已用于另一条日志', 409);
    }
    return toLog(existing);
  }
  const target = requireRegisteredCase(db, caseId);
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO case_logs (id, case_id, case_name, log_date, content, source, operation_id, source_deadline_id, author_id, author_name, created_at)
    VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`)
    .run(id, caseId, target.caseName, date, content, operationId, sourceDeadlineId ?? null, author?.id ?? null, author?.name ?? null, createdAt);
  return {
    id,
    caseId,
    caseName: target.caseName,
    date,
    content,
    source: 'manual',
    ...(sourceDeadlineId ? { sourceDeadlineId } : {}),
    authorId: author?.id ?? null,
    authorName: author?.name ?? null,
    createdAt
  };
}

export function addCaseLog(caseId: string, input: { date: string; content: string; operationId: string; authorId?: string | null }): CaseLogEntry {
  const db = getDb();
  return writeTransaction(db, () => addCaseLogInTx(db, caseId, input));
}

export function updateCaseLogInTx(db: DatabaseSync, caseId: string, logId: string, patch: CaseLogUpdateInput): CaseLogEntry {
  requireId(caseId);
  requireId(logId);
  requireRegisteredCase(db, caseId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE id = ?').get(logId) as LogRow | undefined;
  if (!existing) throw new CaseLogError('未找到该工作日志', 404);
  if (existing.case_id !== caseId) {
    throw new CaseLogError('禁止跨案修改其他案件的日志', 403, 'CASE_SCOPE_VIOLATION');
  }
  const nextDate = patch.date !== undefined ? patch.date : existing.log_date;
  const nextContent = patch.content !== undefined ? patch.content : existing.content;
  requireDate(nextDate);
  requireText(nextContent);
  db.prepare('UPDATE case_logs SET log_date = ?, content = ? WHERE id = ? AND case_id = ?')
    .run(nextDate, nextContent.trim(), logId, caseId);
  const updated = db.prepare('SELECT * FROM case_logs WHERE id = ?').get(logId) as unknown as LogRow;
  return toLog(updated);
}

export function updateCaseLog(caseId: string, logId: string, patch: CaseLogUpdateInput): CaseLogEntry {
  if (!patch || typeof patch !== 'object' || (patch.date === undefined && patch.content === undefined)) {
    throw new CaseLogError('请提供需要更新的日期或正文');
  }
  const db = getDb();
  return writeTransaction(db, () => updateCaseLogInTx(db, caseId, logId, patch));
}

export function deleteCaseLogInTx(db: DatabaseSync, caseId: string, logId: string): { id: string; caseId: string; deleted: true } {
  requireId(caseId);
  requireId(logId);
  const existing = db.prepare('SELECT * FROM case_logs WHERE id = ?').get(logId) as LogRow | undefined;
  if (!existing) throw new CaseLogError('未找到该工作日志', 404);
  if (existing.case_id !== caseId) {
    throw new CaseLogError('禁止跨案删除其他案件的日志', 403, 'CASE_SCOPE_VIOLATION');
  }
  db.prepare('DELETE FROM case_logs WHERE id = ? AND case_id = ?').run(logId, caseId);
  return { id: logId, caseId, deleted: true };
}

export function deleteCaseLog(caseId: string, logId: string): { id: string; caseId: string; deleted: true } {
  const db = getDb();
  return writeTransaction(db, () => deleteCaseLogInTx(db, caseId, logId));
}

export function formatDeadlineAsLogContent(deadline: Pick<DeadlineRecord, 'title' | 'eventType' | 'place' | 'result' | 'notes'>): string {
  const title = deadline.title.trim();
  const type = deadline.eventType.trim();
  const header = type && type !== '其他' && !title.includes(type) ? `${title}（${type}）` : title;
  const parts = [header];
  if (deadline.place?.trim()) parts.push(`地点：${deadline.place.trim()}`);
  const detail = (deadline.result || deadline.notes || '').trim();
  if (detail) parts.push(detail);
  return parts.join('；');
}

export function convertDeadlineToLogInTx(
  db: DatabaseSync,
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput = {},
  sharedDeadline?: DeadlineRecord
): ConvertDeadlineToLogResult {
  requireId(caseId);
  requireId(deadlineId);
  requireRegisteredCase(db, caseId);

  const target = sharedDeadline ?? getDeadline(deadlineId);
  if (!target) throw new CaseLogError('待办事项不存在或已删除', 404);
  if (target.caseId !== caseId) {
    throw new CaseLogError('禁止跨案操作其他案件的待办事项', 403, 'CASE_SCOPE_VIOLATION');
  }

  const date = input.date || localDateString();
  const content = (input.content ?? formatDeadlineAsLogContent(target)).trim();
  const operationId = input.operationId || `deadline-to-log:${deadlineId}:${randomUUID()}`;

  const log = addCaseLogInTx(db, caseId, {
    date,
    content,
    operationId,
    authorId: input.authorId ?? null,
    sourceDeadlineId: deadlineId
  });

  let updatedDeadline = target;
  let completed = false;
  if (!sharedDeadline && input.completeDeadline !== false && target.status === 'pending') {
    const expected = input.expectedUpdatedAt || target.updatedAt;
    try {
      updatedDeadline = setDeadlineStatusInTx(deadlineId, 'done', target.result, expected);
      completed = true;
    } catch (error) {
      const typed = error as Error & { statusCode?: number };
      throw new CaseLogError(typed.message || String(error), (typed.statusCode as 400 | 404 | 409) || 409);
    }
  }

  return { log, deadline: updatedDeadline, completed };
}

export function convertDeadlineToLog(
  caseId: string,
  deadlineId: string,
  input: ConvertDeadlineToLogInput = {},
  sharedDeadline?: DeadlineRecord
): ConvertDeadlineToLogResult {
  const db = getDb();
  const result = writeTransaction(db, () => convertDeadlineToLogInTx(db, caseId, deadlineId, input, sharedDeadline));
  if (result.completed) triggerLedgerRefresh();
  return result;
}

function toBatch(db: DatabaseSync, row: BatchRow): DailyCaseLogBatch {
    const items = db.prepare(`SELECT i.id, i.content, i.candidates_json,
      l.id AS log_id, l.case_id, l.case_name, l.created_at AS log_created_at,
      CASE WHEN l.id IS NOT NULL AND l.case_id IS NOT NULL AND c.id IS NULL THEN 1 ELSE 0 END AS case_removed
    FROM daily_case_log_items i LEFT JOIN case_logs l ON l.daily_item_id = i.id
    LEFT JOIN cases c ON c.id = l.case_id
    WHERE i.batch_id = ? ORDER BY i.position`).all(row.id) as unknown as BatchItemRow[];
  return {
    id: row.id,
    date: row.log_date,
    text: row.original_text,
    mode: row.mode,
    authorId: row.author_id ?? null,
    authorName: row.author_name ?? null,
    createdAt: row.created_at,
    items: items.map((item): DailyCaseLogItem => {
      let candidates: Candidate[] = [];
      try {
        const parsed = JSON.parse(item.candidates_json);
        if (Array.isArray(parsed)) candidates = parsed as Candidate[];
      } catch { /* fallback empty */ }
      // 未委托事项日志的 case_id 为 NULL，判断是否已记录只能看 log_id。
      if (!item.log_id || item.case_name === null || !item.log_created_at) {
        return { id: item.id, content: item.content, status: 'pending', candidates };
      }
      return {
        id: item.id,
        content: item.content,
        status: 'logged',
        candidates,
        log: {
          id: item.log_id,
          caseId: item.case_id,
          caseName: item.case_name,
          date: row.log_date,
          content: item.content,
          source: 'daily',
          authorId: row.author_id ?? null,
          authorName: row.author_name ?? null,
          createdAt: item.log_created_at,
          ...(item.case_removed ? { historyRetained: true, caseRemoved: true } : {})
        }
      };
    })
  };
}

export function listPendingDailyCaseLogs(): DailyCaseLogBatch[] {
  const db = getDb();
  const rows = db.prepare(`SELECT b.* FROM daily_case_log_batches b
    WHERE EXISTS (
      SELECT 1 FROM daily_case_log_items i LEFT JOIN case_logs l ON l.daily_item_id = i.id
      WHERE i.batch_id = b.id AND l.id IS NULL
    ) ORDER BY b.log_date DESC, b.created_at DESC, b.rowid DESC`).all() as unknown as BatchRow[];
  return rows.map((row) => toBatch(db, row));
}

function findExistingBatch(db: DatabaseSync, { date, text, operationId, authorId }: DailyInput): DailyCaseLogBatch | undefined {
  const row = db.prepare('SELECT * FROM daily_case_log_batches WHERE operation_id = ?').get(operationId) as BatchRow | undefined;
  if (!row) return;
  if (row.log_date !== date || row.original_text !== text || row.author_id !== (authorId ?? null)) {
    throw new CaseLogError('该操作标识已用于另一份日志', 409);
  }
  return toBatch(db, row);
}

function normalizeLabel(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
}

function normalizeNumber(value: string): string {
  return normalizeLabel(value).replace(/[\[【]/g, '(').replace(/[\]】]/g, ')').replace(/\s+/g, '');
}

function partyNames(parties: CaseProfile['ourParties'] | undefined): string[] {
  if (!Array.isArray(parties)) return [];
  return parties
    .map((party) => typeof party?.name === 'string' ? normalizeLabel(party.name) : '')
    .filter((name) => name.length >= 2);
}

function loadCaseIdentities(db: DatabaseSync): CaseIdentity[] {
  const rows = db.prepare('SELECT id, name, case_number, profile_json FROM cases ORDER BY name, id').all() as unknown as CaseRow[];
  const identities: CaseIdentity[] = [];
  for (const row of rows) {
    const profile = readProfile(row);
    if (profile.excluded) continue;
    identities.push({
      ...toCandidate(row),
      label: normalizeLabel(row.name),
      number: normalizeNumber(row.case_number),
      ourParties: partyNames(profile.ourParties),
      opponentParties: partyNames(profile.opponentParties)
    });
  }
  return identities;
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsIdentifier(text: string, identifier: string): boolean {
  if (!text.includes(identifier)) return false;
  const left = /^[a-z0-9]/.test(identifier) ? '(?<![a-z0-9])' : '';
  const right = /[a-z0-9]$/.test(identifier) ? '(?![a-z0-9])' : '';
  return new RegExp(`${left}${escapePattern(identifier)}${right}`, 'u').test(text);
}

function matchingPartyPairs(text: string, matter: CaseIdentity, exact: boolean): string[] {
  const matches: string[] = [];
  for (const ours of matter.ourParties) {
    if (!text.includes(ours)) continue;
    for (const theirs of matter.opponentParties) {
      if (ours === theirs || !text.includes(theirs)) continue;
      const a = escapePattern(ours);
      const b = escapePattern(theirs);
      const link = '\\s*(?:与|和|诉|起诉|对|及|、|/|vs\\.?)\\s*';
      const pair = `(?:${a}${link}${b}|${b}${link}${a})`;
      const pattern = exact ? `^${pair}$` : `(?:^|[^\\p{L}\\p{N}]|关于|办理|处理|针对|跟进|涉及|联系|为|就)${pair}(?=$|[^\\p{L}\\p{N}]|(?:的|一审|二审|再审|执行|仲裁)?案|争议|纠纷)`;
      if (new RegExp(pattern, 'u').test(text)) matches.push(JSON.stringify([ours, theirs].sort()));
    }
  }
  return matches;
}

function matchFragment(fragment: Fragment, cases: CaseIdentity[]): { candidates: Candidate[]; target?: Candidate } {
  const labelText = normalizeLabel(fragment.content);
  const numberText = normalizeNumber(fragment.content);
  const refLabel = normalizeLabel(fragment.reference ?? '');
  const refNumber = normalizeNumber(fragment.reference ?? '');
  const docketNumbers = numberText.match(/\(\d{4}\)[\p{Script=Han}a-z0-9-]{0,25}?\d+号/gu) ?? [];
  const directMatches = cases.filter((matter) => (
    (matter.number.length >= 3 && containsIdentifier(numberText, matter.number)) ||
    (matter.label.length >= 2 && containsIdentifier(labelText, matter.label))
  ));
  const pairMatches = new Map<CaseIdentity, string[]>();
  for (const matter of cases) {
    const pairs = matchingPartyPairs(labelText, matter, false);
    if (pairs.length) pairMatches.set(matter, pairs);
  }
  const matches = [...new Set([...directMatches, ...pairMatches.keys()])];
  const candidates = matches.map(({ caseId, caseName, caseNumber }) => ({ caseId, caseName, caseNumber }));
  if (!refLabel) return { candidates };

  const precise = directMatches.filter((matter) => (
    (matter.number.length >= 3 && refNumber === matter.number) ||
    (matter.label.length >= 2 && refLabel === matter.label)
  ));
  if (precise.length === 1 && directMatches.length === 1) {
    const [matter] = precise;
    // A docket or full name can disambiguate the same pair of parties in several
    // cases. A different pair in the same fragment is competing evidence.
    const targetPairs = new Set(pairMatches.get(matter));
    const matchingPairs = [...pairMatches.values()].every((pairs) => pairs.every((pair) => targetPairs.has(pair)));
    if (matchingPairs && docketNumbers.every((number) => number === matter.number)) {
      return { candidates, target: candidates[0] };
    }
  }
  if (matches.length === 1 && docketNumbers.every((number) => number === matches[0].number) && matchingPartyPairs(refLabel, matches[0], true).length) {
    return { candidates, target: candidates[0] };
  }
  return { candidates };
}

function parseModelFragments(raw: string, text: string): Fragment[] | null {
  if (raw.length > MAX_TEXT_LENGTH * 8) return null;
  const output = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')) as { items?: unknown } | null;
  if (!output || !Array.isArray(output.items) || !output.items.length || output.items.length > 200) return null;
  const fragments: Fragment[] = [];
  let cursor = 0;
  for (const item of output.items) {
    if (!item || typeof item.content !== 'string' || !item.content.trim() || Buffer.from(item.content).toString() !== item.content) return null;
    const start = text.indexOf(item.content, cursor);
    // The model may omit whitespace between excerpts. Restore it from the source.
    if (start < 0 || text.slice(cursor, start).trim()) return null;
    if (item.reference !== null && (typeof item.reference !== 'string' || !item.reference.trim() || !item.content.includes(item.reference))) {
      return null;
    }
    const end = start + item.content.length;
    fragments.push({ content: text.slice(cursor, end), reference: item.reference });
    cursor = end;
  }
  const tail = text.slice(cursor);
  if (tail.trim()) return null;
  fragments[fragments.length - 1].content += tail;
  return fragments;
}

async function splitWithModel(text: string): Promise<Fragment[] | null> {
  try {
    const model = resolveChatModel();
    if (!model.apiKey.trim() && !model.isLocal) return null;
    const skill = getDailyCaseLogSkill();
    if (!skill?.enabled || !skill.body) return null;
    const completion = await createModelClient(model).chat.completions.create({
      ...getModelRequestDefaults(model),
      messages: [
        { role: 'system', content: skill.body },
        { role: 'user', content: text }
      ],
      response_format: { type: 'json_object' },
      temperature: 0
    }, { timeout: 25_000, maxRetries: 0 });
    const choice = completion.choices?.[0];
    if (choice?.finish_reason !== 'stop' || choice.message?.refusal || !choice.message?.content) return null;
    return parseModelFragments(choice.message.content, text);
  } catch {
    return null;
  }
}

function insertDailyLog(db: DatabaseSync, itemId: string, target: Candidate | null, date: string, content: string, createdAt: string, author: LogAuthor | null): void {
  db.prepare(`INSERT INTO case_logs (id, case_id, case_name, log_date, content, source, daily_item_id, author_id, author_name, created_at)
    VALUES (?, ?, ?, ?, ?, 'daily', ?, ?, ?, ?)`).run(randomUUID(), target?.caseId ?? null, target?.caseName ?? UNENGAGED_CASE_NAME, date, content, itemId, author?.id ?? null, author?.name ?? null, createdAt);
}

async function createDailyBatch(db: DatabaseSync, input: DailyInput): Promise<DailyCaseLogBatch> {
  const split = await splitWithModel(input.text);
  if (getDb() !== db) throw new CaseLogError('台账存储已切换，请重试', 409);
  const fragments = split ?? [{ content: input.text, reference: null }];
  return writeTransaction(db, () => {
    const existing = findExistingBatch(db, input);
    if (existing) return existing;
    const cases = loadCaseIdentities(db);
    const author = resolveAuthor(db, input.authorId);
    const batch: BatchRow = {
      id: randomUUID(),
      log_date: input.date,
      original_text: input.text,
      mode: split ? 'model' : 'manual',
      author_id: author?.id ?? null,
      author_name: author?.name ?? null,
      created_at: new Date().toISOString()
    };
    db.prepare(`INSERT INTO daily_case_log_batches (id, operation_id, log_date, original_text, mode, author_id, author_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(batch.id, input.operationId, batch.log_date, batch.original_text, batch.mode, batch.author_id, batch.author_name, batch.created_at);
    const insertItem = db.prepare(`INSERT INTO daily_case_log_items (id, batch_id, position, content, candidates_json)
      VALUES (?, ?, ?, ?, ?)`);
    for (const [position, fragment] of fragments.entries()) {
      const itemId = randomUUID();
      const { candidates, target } = matchFragment(fragment, cases);
      insertItem.run(itemId, batch.id, position, fragment.content, JSON.stringify(candidates));
      if (target) insertDailyLog(db, itemId, target, batch.log_date, fragment.content, batch.created_at, author);
    }
    return toBatch(db, batch);
  });
}

export async function recordDailyCaseLog(input: DailyInput): Promise<DailyCaseLogBatch> {
  if (!input || typeof input !== 'object') throw new CaseLogError('请提供日志内容');
  const { date, text, operationId, authorId } = input;
  requireDate(date);
  requireText(text);
  requireId(operationId);
  const db = getDb();
  resolveAuthor(db, authorId);
  const validated = { date, text, operationId, authorId: authorId ?? null };
  const existing = findExistingBatch(db, validated);
  if (existing) return existing;
  const pending = pendingBatches.get(operationId);
  if (pending?.db === db) {
    if (pending.input.date !== date || pending.input.text !== text || pending.input.authorId !== (authorId ?? null)) {
      throw new CaseLogError('该操作标识已用于另一份日志', 409);
    }
    return pending.result;
  }
  const result = createDailyBatch(db, validated);
  pendingBatches.set(operationId, { db, input: validated, result });
  try {
    return await result;
  } finally {
    if (pendingBatches.get(operationId)?.result === result) pendingBatches.delete(operationId);
  }
}

export async function assignDailyCaseLog(input: { batchId: string; itemId: string; caseId?: string; unengaged?: boolean }): Promise<DailyCaseLogBatch> {
  if (!input || typeof input !== 'object') throw new CaseLogError('请选择需要归入案件的日志');
  const { batchId, itemId, caseId, unengaged } = input;
  requireId(batchId);
  requireId(itemId);
  if (unengaged === true) {
    if (caseId !== undefined) throw new CaseLogError('未委托事项不归入案件，不能再指定案件');
    return assignUnengagedDailyCaseLog(batchId, itemId);
  }
  if (caseId === undefined) throw new CaseLogError('请选择要归入的案件，或勾选未委托');
  requireId(caseId);
  const db = getDb();
  return writeTransaction(db, () => {
    const batch = db.prepare('SELECT * FROM daily_case_log_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
    const item = db.prepare('SELECT content FROM daily_case_log_items WHERE batch_id = ? AND id = ?').get(batchId, itemId) as { content: string } | undefined;
    if (!batch || !item) throw new CaseLogError('未找到该批次中的日志事项', 404);
    const existing = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
    if (existing) {
      if (existing.case_id === null) throw new CaseLogError('该事项已记为未委托事项并计入团队待办，不能再归入案件', 409);
      if (existing.case_id !== caseId) throw new CaseLogError('该事项已记录到另一案件', 409);
    } else {
      const target = requireRegisteredCase(db, caseId);
      insertDailyLog(db, itemId, target, batch.log_date, item.content, new Date().toISOString(), batch.author_id && batch.author_name ? { id: batch.author_id, name: batch.author_name } : null);
    }
    return toBatch(db, batch);
  });
}

const TEAM_TODO_CONTENT_MAX_LENGTH = 4000;
const pendingUnengagedAssignments = new Map<string, Promise<DailyCaseLogBatch>>();

/** 未委托事项的待办记录人与负责人都沿用团队待办的当前记录人，与工作台署名名册互不混用。 */
async function requireTeamTodoOperator(): Promise<string> {
  const config = await getTeamTodoConfig();
  if (!config.todoRoot || !config.workLogRoot) {
    throw new CaseLogError('未委托事项需要计入团队待办，请先在「团队待办 → 待办设置」中配置共享目录', 400);
  }
  if (!config.currentOperatorPersonKey) {
    throw new CaseLogError('未委托事项需要计入团队待办，请先在「团队待办 → 待办设置」中选择当前记录人', 400);
  }
  return config.currentOperatorPersonKey;
}

async function createUnengagedTeamTodo(itemId: string, content: string, operatorPersonKey: string): Promise<void> {
  try {
    await createTeamTodo({
      content: Array.from(content.trim()).slice(0, TEAM_TODO_CONTENT_MAX_LENGTH).join(''),
      recordedByPersonKey: operatorPersonKey,
      assigneePersonKey: operatorPersonKey,
      operationId: `daily-log-${itemId}`,
      source: 'workbench'
    });
  } catch (error) {
    const typed = error as Error & { statusCode?: number };
    const statusCode = typed.statusCode === 404 || typed.statusCode === 409 || typed.statusCode === 503 ? typed.statusCode : 400;
    throw new CaseLogError(`未委托事项计入团队待办失败：${typed.message || String(error)}`, statusCode);
  }
}

function assignUnengagedDailyCaseLog(batchId: string, itemId: string): Promise<DailyCaseLogBatch> {
  const pending = pendingUnengagedAssignments.get(itemId);
  if (pending) return pending;
  const result = doAssignUnengagedDailyCaseLog(batchId, itemId);
  pendingUnengagedAssignments.set(itemId, result);
  return result.finally(() => {
    if (pendingUnengagedAssignments.get(itemId) === result) pendingUnengagedAssignments.delete(itemId);
  });
}

async function doAssignUnengagedDailyCaseLog(batchId: string, itemId: string): Promise<DailyCaseLogBatch> {
  const db = getDb();
  const batch = db.prepare('SELECT * FROM daily_case_log_batches WHERE id = ?').get(batchId) as BatchRow | undefined;
  const item = db.prepare('SELECT content FROM daily_case_log_items WHERE batch_id = ? AND id = ?').get(batchId, itemId) as { content: string } | undefined;
  if (!batch || !item) throw new CaseLogError('未找到该批次中的日志事项', 404);
  const existing = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
  if (existing) {
    if (existing.case_id !== null) throw new CaseLogError('该事项已记录到案件，不能再记为未委托', 409);
    return toBatch(db, batch);
  }
  // 先建团队待办再写日志：待办按 operationId 幂等，若日志写入失败，重试会复用
  // 同一条待办；反过来先写日志就无法在待办失败时向用户报错重试。
  const operator = await requireTeamTodoOperator();
  await createUnengagedTeamTodo(itemId, item.content, operator);
  if (getDb() !== db) throw new CaseLogError('台账存储已切换，请重试', 409);
  return writeTransaction(db, () => {
    const raced = db.prepare('SELECT case_id FROM case_logs WHERE daily_item_id = ?').get(itemId) as { case_id: string | null } | undefined;
    if (raced) {
      if (raced.case_id !== null) throw new CaseLogError('该事项已记录到案件，不能再记为未委托', 409);
    } else {
      insertDailyLog(db, itemId, null, batch.log_date, item.content, new Date().toISOString(), batch.author_id && batch.author_name ? { id: batch.author_id, name: batch.author_name } : null);
    }
    return toBatch(db, batch);
  });
}
