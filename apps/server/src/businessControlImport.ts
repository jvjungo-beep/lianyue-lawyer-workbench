import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type {
  BusinessControlImportItem,
  BusinessControlImportValues,
  BusinessControlSourceInfo,
  BusinessControlSyncResult,
  CaseBusinessCategory
} from '@litigation/shared';
import { getCaseRow, getDb, listCases } from './db.js';
import { registerExistingCaseFolder, watchCaseDirectory } from './caseManager.js';
import { isPortableExcluded, portableMetadataPath } from './casePortableMetadata.js';
import { runtimeConfig } from './config.js';
import {
  advanceDeadlineImport, createDeadline, findImportedDeadline, findMatchingHearing, flushLedgerRefresh,
  isHearingRescheduled, linkDeadlineImport, nextDeadlineVersion
} from './workflowService.js';
import { normalizeCaseNumber } from './intakeEngine.js';
import { decodeXmlEntities } from './modules/drafting/xmlText.js';

interface ExternalDeadline {
  id: number | string;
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
  preservation_court?: string;
  property_summary?: string;
}

interface ParsedSourceRecord {
  recordKey: string;
  legacyRecordKey?: string;
  recordId: number | string;
  sourceKind: 'json' | 'table';
  caseno: string;
  caseName: string;
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  ourSide?: string;
  notes?: string;
  sourceLabel?: string;
  addedAt?: string;
  externalCaseId?: string;
  casePath?: string;
  preservationCourt?: string;
  propertySummary?: string;
  remindBeforeDays?: number[];
  skipReason?: string;
}

export interface BusinessControlImportResult extends BusinessControlSyncResult {
  sourceSha256: string;
  previewFingerprint: string;
}

export interface BusinessControlImportOptions {
  apply?: boolean;
  caseOverrides?: Record<string, string>;
  includePast?: boolean;
  /** preview 返回的绑定指纹；apply 时源/路径/映射/选项任一变化均拒绝。 */
  previewFingerprint?: string;
}

const SKIP_SHEET_RE = /^(已开庭|已结案|说明|归档|历史)/;
const CLOSED_TEXT_RE = /(已撤诉|调解结案|和解撤|撤回保全|不做保全|已结案|已解封|按撤回起诉处理)/;

function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function stableHash(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 12);
}

function copySourceReadOnly(sourcePath: string): { tempDir: string; copyPath: string; absSource: string; sourceSha256: string } {
  const absSource = path.resolve(sourcePath);
  if (!fs.existsSync(absSource) || !fs.statSync(absSource).isFile()) {
    throw new Error(`总控源文件不存在：${absSource}`);
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'litigation-sync-'));
  const copyPath = path.join(tempDir, path.basename(absSource));
  fs.copyFileSync(absSource, copyPath);
  const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(copyPath)).digest('hex');
  return { tempDir, copyPath, absSource, sourceSha256 };
}

function normalizeCaseOverrides(input: Record<string, string> | undefined): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(input || {})) {
    if (typeof rawKey !== 'string' || typeof rawValue !== 'string') throw new Error('案件映射格式无效');
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (!key || !value) continue;
    if (normalized[key] && normalized[key] !== value) throw new Error(`案件映射键重复且内容冲突：${key}`);
    normalized[key] = value;
  }
  return Object.fromEntries(Object.entries(normalized).sort(([left], [right]) => left.localeCompare(right)));
}

const FINGERPRINT_TABLES = [
  'cases',
  'deadlines',
  'deadline_import_aliases',
  'deadline_local_overrides',
  'ledger_bindings',
  'case_identity_bindings',
  'case_dismissals'
] as const;

function stableTableRows(table: string): string[] {
  try {
    const rows = getDb().prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const ordered: Record<string, unknown> = {};
      for (const key of Object.keys(row).sort()) ordered[key] = row[key];
      return JSON.stringify(ordered);
    }).sort();
  } catch {
    return [];
  }
}

/**
 * 预演指纹绑定只读副本、日期边界、选项、人工指定与当前授权/映射/台账状态。
 * 任何案件、本机/可移植 ID、绑定、导入别名或核定字段变化都会使整批预演失效。
 */
function buildPreviewFingerprint(
  sourcePath: string,
  sourceSha256: string,
  overrides: Record<string, string>,
  includePast: boolean,
  today: string
): string {
  const state: Record<string, string[]> = {};
  for (const table of FINGERPRINT_TABLES) state[table] = stableTableRows(table);
  return crypto.createHash('sha256').update(JSON.stringify({
    version: 2,
    sourcePath: path.resolve(sourcePath),
    sourceSha256,
    caseOverrides: overrides,
    includePast,
    today,
    state
  })).digest('hex');
}

function stalePreviewError(detail?: string): never {
  throw Object.assign(
    new Error(detail || '总控只读副本、日期边界、案件映射、授权或本地台账已变化，整批预演失效；请重新预演核对后再同步'),
    { statusCode: 409, code: 'BUSINESS_CONTROL_PREVIEW_STALE' }
  );
}

function previewValues(input: {
  eventType: string;
  title: string;
  eventDate: string;
  eventTime?: string;
  place?: string;
  notes?: string;
  preservationCourt?: string;
  propertySummary?: string;
  remindBeforeDays?: number[];
}): BusinessControlImportValues {
  return {
    eventType: input.eventType,
    title: input.title,
    eventDate: input.eventDate,
    ...(input.eventTime ? { eventTime: input.eventTime } : {}),
    ...(input.place ? { place: input.place } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.preservationCourt ? { preservationCourt: input.preservationCourt } : {}),
    ...(input.propertySummary ? { propertySummary: input.propertySummary } : {}),
    ...(input.remindBeforeDays ? { remindBeforeDays: [...input.remindBeforeDays] } : {})
  };
}

function backupDatabaseBeforeApply(): string {
  const backupDir = path.join(runtimeConfig.caseStorageRoot, '_同步记录', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomUUID().slice(0, 6);
  const backupPath = path.join(backupDir, `pre-business-control-sync-${stamp}-${suffix}.db`);
  getDb().prepare('VACUUM INTO ?').run(backupPath);
  return backupPath;
}

function isValidYmd(ymd: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const parsed = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === ymd;
}

function normalizeYmdToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (match) {
    const candidate = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const serial = Math.floor(Number(trimmed));
    if (serial > 30000 && serial < 70000) {
      const epoch = Date.UTC(1899, 11, 30);
      const ymd = new Date(epoch + serial * 86400000).toISOString().slice(0, 10);
      return isValidYmd(ymd) ? ymd : null;
    }
  }
  return null;
}

function extractExplicitRangeEndDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateMatches = Array.from(trimmed.matchAll(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/g));
  if (dateMatches.length >= 2) {
    const last = dateMatches[dateMatches.length - 1];
    const candidate = `${last[1]}-${last[2].padStart(2, '0')}-${last[3].padStart(2, '0')}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  return null;
}

function normalizeTimeToken(raw: string): string | undefined {
  const trimmed = raw.trim();
  const m = trimmed.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m) return `${m[1].padStart(2, '0')}:${m[2]}`;
  // Excel stores a time of day as a fraction of one day (0.375 = 09:00).
  if (/^(?:0|0?\.\d+)$/.test(trimmed)) {
    const fraction = Number(trimmed);
    if (Number.isFinite(fraction) && fraction >= 0 && fraction < 1) {
      const minutes = Math.round(fraction * 24 * 60) % (24 * 60);
      return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    }
  }
  return undefined;
}

function colLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function readXlsxSheets(filePath: string): Array<{ name: string; rows: string[][] }> {
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const entries = unzipSync(bytes);
  const readText = (entryPath: string): string | null => {
    const buf = entries[entryPath];
    return buf ? strFromU8(buf) : null;
  };

  const sharedStrings: string[] = [];
  const sstXml = readText('xl/sharedStrings.xml');
  if (sstXml) {
    for (const siMatch of sstXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const chunks: string[] = [];
      for (const tMatch of siMatch[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
        chunks.push(decodeXmlEntities(tMatch[1]));
      }
      sharedStrings.push(chunks.join(''));
    }
  }

  const relTargetById = new Map<string, string>();
  const relsXml = readText('xl/_rels/workbook.xml.rels');
  if (relsXml) {
    for (const relMatch of relsXml.matchAll(/<Relationship\b([^>]+?)\/?\s*>/g)) {
      const attrs = relMatch[1];
      const id = attrs.match(/\bId="([^"]+)"/)?.[1];
      const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
      if (id && target) {
        const normalized = target.replace(/^\/+/, '');
        relTargetById.set(id, normalized.startsWith('xl/') ? normalized : `xl/${normalized}`);
      }
    }
  }

  const wbXml = readText('xl/workbook.xml');
  if (!wbXml) throw new Error('无效的 Excel 文件：缺少 workbook.xml');
  const sheets: Array<{ name: string; xmlPath: string }> = [];
  let fallbackIdx = 1;
  for (const sheetMatch of wbXml.matchAll(/<sheet\b([^>]+?)\/?\s*>/g)) {
    const attrs = sheetMatch[1];
    const name = decodeXmlEntities(attrs.match(/\bname="([^"]*)"/)?.[1] || `Sheet${fallbackIdx}`);
    const rid = attrs.match(/\br:id="([^"]+)"/)?.[1];
    const xmlPath = (rid && relTargetById.get(rid)) || `xl/worksheets/sheet${fallbackIdx}.xml`;
    sheets.push({ name, xmlPath });
    fallbackIdx += 1;
  }

  const parsedSheets: Array<{ name: string; rows: string[][] }> = [];
  for (const sheet of sheets) {
    const sheetXml = readText(sheet.xmlPath);
    if (!sheetXml) continue;
    const rows: string[][] = [];
    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2] || '';
        const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
        const colIdx = ref ? colLettersToIndex(ref) : cells.length;
        const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';

        let value = '';
        if (type === 's') {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          const idx = v ? Number(v) : -1;
          value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (type === 'inlineStr') {
          const chunks = Array.from(inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)).map((m) => decodeXmlEntities(m[1]));
          value = chunks.join('');
        } else {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          value = v ? decodeXmlEntities(v) : '';
        }
        while (cells.length <= colIdx) cells.push('');
        cells[colIdx] = value.replace(/\r\n/g, '\n').trim();
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }
    parsedSheets.push({ name: sheet.name, rows });
  }
  return parsedSheets;
}

function parseCsvRows(content: string): string[][] {
  const clean = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

type TableKind = 'hearing' | 'preservation';

interface HeaderMap {
  kind: TableKind;
  cols: Record<string, number>;
}

function detectTableHeader(row: string[]): HeaderMap | null {
  const normalized = row.map((cell) => cell.replace(/\s+/g, ''));
  const hasPreservationCol = normalized.some((c) => /保全|查封|续封/.test(c));
  const hasHearingDateCol = normalized.some((c) => /开庭日期|庭期|开庭时间/.test(c));

  const findCol = (patterns: RegExp[]): number =>
    normalized.findIndex((c) => patterns.some((re) => re.test(c)));

  if (hasPreservationCol && !hasHearingDateCol) {
    const expiryCol = findCol([/保全到期/, /查封到期/, /续封截止/, /^到期日$/, /^截止日$/]);
    const rangeCol = findCol([/保全起止/, /保全起始/, /期限起止/]);
    if (expiryCol >= 0 || rangeCol >= 0) {
      return {
        kind: 'preservation',
        cols: {
          expiry: expiryCol,
          range: rangeCol,
          caseno: findCol([/案号/]),
          caseName: findCol([/案件名称/, /案由/, /项目/]),
          opponent: findCol([/对方当事人/, /被申请人/, /当事人/]),
          ourSide: findCol([/我方当事人/, /申请人/]),
          court: findCol([/管辖法院/, /保全法院/, /执行法院/, /^法院$/]),
          amount: findCol([/保全金额/, /财产摘要/, /保全标的/, /查封财产/]),
          duration: findCol([/^保全期限$/]),
          status: findCol([/状态/, /进展/, /备注/]),
          notes: findCol([/备注/, /说明/])
        }
      };
    }
  }

  if (hasHearingDateCol || (findCol([/^日期$/, /^开庭$/]) >= 0 && findCol([/法院|法庭|案号/]) >= 0)) {
    const dateCol = findCol([/开庭日期/, /庭期日期/, /^日期$/]);
    if (dateCol >= 0) {
      return {
        kind: 'hearing',
        cols: {
          date: dateCol,
          time: findCol([/^时间$/, /开庭时间/]),
          caseno: findCol([/案号/]),
          cause: findCol([/案由/, /案件名称/]),
          stage: findCol([/审级/, /程序/]),
          court: findCol([/^法院$/, /审理法院/]),
          courtroom: findCol([/^法庭$/, /审判庭/]),
          ourSide: findCol([/我方当事人/]),
          opponent: findCol([/对方/, /其他当事人/]),
          notes: findCol([/备注/, /后续/])
        }
      };
    }
  }
  return null;
}

function cellAt(row: string[], colIdx: number | undefined): string {
  if (colIdx === undefined || colIdx < 0 || colIdx >= row.length) return '';
  return (row[colIdx] || '').trim();
}

function parseTableSheets(
  sheets: Array<{ name: string; rows: string[][] }>,
  fileName: string
): ParsedSourceRecord[] {
  const results: ParsedSourceRecord[] = [];
  const sourceBase = path.basename(fileName, path.extname(fileName));

  for (const sheet of sheets) {
    if (SKIP_SHEET_RE.test(sheet.name.trim())) continue;
    let header: HeaderMap | null = null;
    let groupBanner = '';

    for (let rowIdx = 0; rowIdx < sheet.rows.length; rowIdx++) {
      const row = sheet.rows[rowIdx];
      const detected = detectTableHeader(row);
      if (detected) {
        header = detected;
        continue;
      }
      if (!header) {
        const nonEmpty = row.filter(Boolean);
        if (nonEmpty.length === 1 && !/底色说明/.test(nonEmpty[0])) {
          groupBanner = nonEmpty[0];
        }
        continue;
      }

      // Check section banner inside sectioned sheets (e.g. "康振第四批")
      const nonEmpty = row.filter(Boolean);
      if (nonEmpty.length === 1 && row.length > 1 && !row[0]?.match(/^\d+$/) && !normalizeYmdToken(nonEmpty[0])) {
        groupBanner = nonEmpty[0];
        continue;
      }
      if (/^底色说明/.test(row[0] || '')) continue;

      if (header.kind === 'hearing') {
        const rawDate = cellAt(row, header.cols.date);
        const eventDate = normalizeYmdToken(rawDate);
        if (!eventDate) continue;

        const caseno = cellAt(row, header.cols.caseno);
        const cause = cellAt(row, header.cols.cause);
        const stage = cellAt(row, header.cols.stage);
        const court = cellAt(row, header.cols.court);
        const courtroom = cellAt(row, header.cols.courtroom);
        const ourSide = cellAt(row, header.cols.ourSide);
        const opponent = cellAt(row, header.cols.opponent);
        const rowNotes = cellAt(row, header.cols.notes);
        const eventTime = normalizeTimeToken(cellAt(row, header.cols.time));

        if (CLOSED_TEXT_RE.test(`${cause} ${rowNotes}`)) continue;

        const place = [court, courtroom].filter(Boolean).join(' ');
        const caseName = cause
          ? `${ourSide ? `${ourSide.split(/[（(]/)[0].trim()}等` : ''}${opponent ? `与${opponent.split(/[（(；;]/)[0].trim()}` : ''}${cause}`.replace(/^与/, '') || cause
          : caseno || `排期记录#${rowIdx + 1}`;
        const title = /听证/.test(cause) ? '开庭·听证' : /询问/.test(cause) ? '开庭·询问' : '开庭审理';
        const noteLines = [
          cause ? `案由：${cause}` : '',
          stage ? `审级：${stage}` : '',
          ourSide ? `我方：${ourSide}` : '',
          opponent ? `对方：${opponent}` : '',
          rowNotes,
          `来源：${sourceBase}（${sheet.name} 第${rowIdx + 1}行）`
        ].filter(Boolean);
        const identity = normalizeCaseNumber(caseno) || stableHash(`${caseName}|${place}`);
        const hearingBase = `table:${identity}:hearing:${eventDate}:`;
        const sourceLocatorHash = stableHash(`${fileName}|${sheet.name}|${rowIdx + 1}`);
        const legacyNoTimeRecordKey = `${hearingBase}${sourceLocatorHash}`;
        const hearingKey = `${hearingBase}${eventTime || ''}`;
        results.push({
          recordKey: eventTime ? hearingKey : legacyNoTimeRecordKey,
          // A timed correction must find rows saved by the old no-time parser;
          // an actually timeless row still supports the older unsuffixed key.
          legacyRecordKey: eventTime ? legacyNoTimeRecordKey : hearingBase,
          recordId: `${sheet.name}#${rowIdx + 1}`,
          sourceKind: 'table',
          caseno,
          caseName,
          eventType: '开庭',
          title,
          eventDate,
          eventTime,
          place: place || undefined,
          ourSide: ourSide || undefined,
          notes: noteLines.join('\n'),
          sourceLabel: sourceBase
        });
      } else {
        // Preservation table (strictly NO statutory deadline calculation!)
        const caseno = cellAt(row, header.cols.caseno);
        const opponent = cellAt(row, header.cols.opponent);
        const ourSide = cellAt(row, header.cols.ourSide);
        const explicitCaseName = cellAt(row, header.cols.caseName);
        const court = cellAt(row, header.cols.court);
        const amount = cellAt(row, header.cols.amount);
        const rawExpiry = cellAt(row, header.cols.expiry);
        const rawRange = cellAt(row, header.cols.range);
        const rawDuration = cellAt(row, header.cols.duration);
        const rawStatus = cellAt(row, header.cols.status);
        const rowNotes = cellAt(row, header.cols.notes);

        const combinedText = `${court} ${rawExpiry} ${rawRange} ${rawStatus} ${rowNotes}`;
        if (!opponent && !caseno && !explicitCaseName) continue;
        if (CLOSED_TEXT_RE.test(combinedText)) {
          results.push({
            recordKey: `table:${normalizeCaseNumber(caseno) || stableHash(opponent || explicitCaseName)}:pres:${rowIdx + 1}`,
            recordId: `${sheet.name}#${rowIdx + 1}`,
            sourceKind: 'table',
            caseno,
            caseName: explicitCaseName || opponent || caseno,
            eventType: '保全到期',
            title: '财产保全到期',
            eventDate: '',
            notes: rowNotes,
            skipReason: '案件已撤诉、结案或不做保全'
          });
          continue;
        }

        // Only extract explicit expiry date or explicit range end date; never calculate from start date + duration
        let eventDate: string | null = null;
        if (rawExpiry) {
          eventDate = extractExplicitRangeEndDate(rawExpiry) || normalizeYmdToken(rawExpiry);
        }
        if (!eventDate && rawRange) {
          eventDate = extractExplicitRangeEndDate(rawRange);
        }

        const caseName = explicitCaseName || opponent || caseno || `保全记录#${rowIdx + 1}`;
        const recordIdentity = normalizeCaseNumber(caseno) || stableHash(`${caseName}|${court}`);

        if (!eventDate) {
          if (rawRange || rawDuration || caseno) {
            results.push({
              recordKey: `table:${recordIdentity}:pres-missing:${rowIdx + 1}`,
              recordId: `${sheet.name}#${rowIdx + 1}`,
              sourceKind: 'table',
              caseno,
              caseName,
              eventType: '保全到期',
              title: '财产保全到期',
              eventDate: '',
              preservationCourt: court || undefined,
              propertySummary: amount ? `保全标的/金额：${amount}` : undefined,
              skipReason: '未明确保全到期日（系统不推算法定保全期限）'
            });
          }
          continue;
        }

        const propertySummary = [
          amount ? `保全金额/标的：${amount}` : '',
          opponent ? `对方：${opponent}` : ''
        ].filter(Boolean).join('；') || undefined;

        const noteLines = [
          groupBanner ? `分组：${groupBanner}` : '',
          rawRange ? `保全起止：${rawRange}` : '',
          rawDuration ? `期限标注：${rawDuration}` : '',
          ourSide ? `我方：${ourSide}` : '',
          rowNotes,
          `来源：${sourceBase}（${sheet.name} 第${rowIdx + 1}行）`
        ].filter(Boolean);

        results.push({
          recordKey: `table:${recordIdentity}:pres:${eventDate}`,
          recordId: `${sheet.name}#${rowIdx + 1}`,
          sourceKind: 'table',
          caseno,
          caseName,
          eventType: '保全到期',
          title: opponent ? `保全到期（${opponent}）` : '财产保全到期',
          eventDate,
          place: court || undefined,
          preservationCourt: court || undefined,
          propertySummary,
          remindBeforeDays: [30, 15, 7, 1],
          notes: noteLines.join('\n'),
          sourceLabel: sourceBase
        });
      }
    }
  }

  return results;
}

function parseJsonSource(copyPath: string): ParsedSourceRecord[] {
  const parsed = JSON.parse(fs.readFileSync(copyPath, 'utf-8')) as { records?: ExternalDeadline[] };
  if (!Array.isArray(parsed.records)) throw new Error('总控 deadlines.json 缺少 records 数组');

  return parsed.records.map((record) => {
    const isPreservation = /保全|续封/.test(record.event || '');
    const noteText = [
      record.notes,
      record.our_side ? `我方：${record.our_side}` : '',
      `来源：${record.source || '业务总控'}｜业务总控记录 #${record.id}`
    ].filter(Boolean).join('\n');

    return {
      recordKey: `json:${record.case_id}:${record.id}`,
      recordId: record.id,
      sourceKind: 'json',
      caseno: record.caseno || '',
      caseName: record.case_name || '未命名记录',
      eventType: isPreservation ? '保全到期' : record.event || '开庭',
      title: record.event === '开庭' ? '开庭审理' : record.event || '待办节点',
      eventDate: record.date || '',
      eventTime: record.time || undefined,
      place: record.place || undefined,
      ourSide: record.our_side || undefined,
      notes: noteText,
      sourceLabel: record.source || '业务总控',
      addedAt: record.added_at,
      externalCaseId: record.case_id,
      casePath: record.case_path,
      preservationCourt: isPreservation ? (record.preservation_court || courtFromPlace(record.place) || undefined) : undefined,
      propertySummary: isPreservation ? record.property_summary : undefined,
      remindBeforeDays: isPreservation ? [30, 15, 7, 1] : undefined,
      skipReason: (!record.id || !record.case_id || !record.case_name || !record.event || !record.date)
        ? '节点必要字段不完整'
        : record.status && record.status !== 'pending'
          ? `总控状态为 ${record.status}，跳过同步`
          : undefined
    };
  });
}

function sourceTimestamp(addedAt?: string): string {
  const value = addedAt?.trim();
  if (!value) return new Date().toISOString();
  return `${value.replace(' ', 'T')}+08:00`;
}

function sameNode(
  a: { eventType: string; eventDate: string; eventTime?: string; place?: string },
  b: { eventType: string; eventDate: string; eventTime?: string; place?: string }
): boolean {
  return (
    a.eventType === b.eventType &&
    a.eventDate === b.eventDate &&
    (a.eventTime || '') === (b.eventTime || '') &&
    (a.place || '') === (b.place || '')
  );
}

function inferRegisteredCategory(caseno: string, caseName: string): CaseBusinessCategory | null {
  const number = caseno || '';
  if (/刑/.test(number)) return 'criminal';
  if (/民|行/.test(number)) return 'civil';
  if (/刑/.test(caseName) && !/民|行/.test(caseName)) return 'criminal';
  return null;
}

function courtFromPlace(place?: string): string {
  return (place || '').split(/\s+/)[0] || '';
}

function buildLegacyOperationId(record: ParsedSourceRecord): string {
  if (record.sourceKind === 'json' && record.externalCaseId) {
    return `business-control:${record.externalCaseId}:${record.recordId}`;
  }
  return `business-control:${record.recordKey}`;
}

function buildOperationId(record: ParsedSourceRecord): string {
  const legacy = buildLegacyOperationId(record);
  if (!/保全|续封/.test(record.eventType)) return legacy;
  const propertyIdentity = JSON.stringify({
    propertySummary: (record.propertySummary || '').trim(),
    preservationCourt: (record.preservationCourt || '').trim(),
    sourceLabel: (record.sourceLabel || '').trim(),
    sourceContent: (record.notes || '').trim()
  });
  return `${legacy}:preservation:${stableHash(propertyIdentity)}`;
}

export function discoverBusinessControlSources(): BusinessControlSourceInfo[] {
  const storageRoot = path.resolve(runtimeConfig.caseStorageRoot);
  const searchDirs = Array.from(
    new Set([
      path.dirname(storageRoot),
      path.dirname(path.dirname(storageRoot)),
      path.join(path.dirname(path.dirname(storageRoot)), '⭐️总收件箱'),
      path.join(os.homedir(), 'Nutstore Files', '居君&蔡晓瑜&张瑜&郑振江&周海沺', '⭐️业务总控'),
      path.join(os.homedir(), 'Nutstore Files', '居君&蔡晓瑜&张瑜&郑振江&周海沺', '⭐️总收件箱'),
      path.join(os.homedir(), 'Nutstore Files', '康振常法项目')
    ])
  ).filter((dir) => fs.existsSync(dir) && fs.statSync(dir).isDirectory());

  const seen = new Set<string>();
  const found: BusinessControlSourceInfo[] = [];

  for (const dir of searchDirs) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      const fullPath = path.resolve(path.join(dir, entry.name));
      // Never treat the workbench's own generated deadlines.json as a master source
      if (fullPath === path.resolve(path.join(storageRoot, 'deadlines.json'))) continue;
      if (seen.has(fullPath)) continue;

      const ext = path.extname(entry.name).toLowerCase();
      const isJsonDeadlines = entry.name === 'deadlines.json';
      const isScheduleTable = (ext === '.xlsx' || ext === '.csv') && /(开庭|保全|排期|总控|期限|台账|一览)/.test(entry.name);
      if (!isJsonDeadlines && !isScheduleTable) continue;

      seen.add(fullPath);
      try {
        const stat = fs.statSync(fullPath);
        const kind: BusinessControlSourceInfo['kind'] = ext === '.json' ? 'json' : ext === '.csv' ? 'csv' : 'xlsx';
        const label = isJsonDeadlines
          ? '业务总控 JSON 台账'
          : /保全/.test(entry.name)
            ? '财产保全期限汇总表'
            : '待开庭排期表';
        found.push({
          path: fullPath,
          name: entry.name,
          kind,
          label,
          updatedAt: stat.mtime.toISOString(),
          sizeBytes: stat.size
        });
      } catch {
        // ignore unreadable entries
      }
    }
  }

  return found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function importBusinessControlDeadlines(
  sourcePath: string,
  applyOrOptions: boolean | BusinessControlImportOptions = false
): Promise<BusinessControlImportResult> {
  const options: BusinessControlImportOptions =
    typeof applyOrOptions === 'boolean' ? { apply: applyOrOptions } : applyOrOptions;
  const apply = Boolean(options.apply);
  const caseOverrides = normalizeCaseOverrides(options.caseOverrides);
  const includePast = Boolean(options.includePast);
  const today = localToday();

  const { tempDir, copyPath, absSource, sourceSha256 } = copySourceReadOnly(sourcePath);
  const previewFingerprint = buildPreviewFingerprint(absSource, sourceSha256, caseOverrides, includePast, today);
  if (apply && options.previewFingerprint !== undefined && options.previewFingerprint !== previewFingerprint) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    stalePreviewError();
  }
  let records: ParsedSourceRecord[];
  try {
    const ext = path.extname(copyPath).toLowerCase();
    if (ext === '.json') {
      records = parseJsonSource(copyPath);
    } else if (ext === '.xlsx') {
      const sheets = readXlsxSheets(copyPath);
      records = parseTableSheets(sheets, path.basename(sourcePath));
    } else if (ext === '.csv') {
      const rows = parseCsvRows(fs.readFileSync(copyPath, 'utf-8'));
      records = parseTableSheets([{ name: 'CSV', rows }], path.basename(sourcePath));
    } else {
      throw new Error(`暂不支持的文件格式（${ext}），请使用 .json、.xlsx 或 .csv`);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (apply) {
    await flushLedgerRefresh();
  }
  const backupPath = apply ? backupDatabaseBeforeApply() : undefined;

  const items: BusinessControlImportItem[] = [];
  const postCommitWatchers: Array<{ caseId: string; rootPath: string }> = [];
  const writtenMetadataPaths: string[] = [];
  const processRecords = () => {
    items.length = 0;
    postCommitWatchers.length = 0;
    let cases = listCases().filter((c) => !c.excluded);
    let casesById = new Map(cases.map((c) => [c.id, c]));
    const previewRegisteredPaths = new Set<string>();
  for (const record of records) {
    if (record.skipReason) {
      items.push({
        recordKey: record.recordKey,
        recordId: record.recordId,
        caseName: record.caseName,
        caseno: record.caseno || undefined,
        eventType: record.eventType,
        title: record.title,
        eventDate: record.eventDate,
        eventTime: record.eventTime,
        place: record.place,
        preservationCourt: record.preservationCourt,
        propertySummary: record.propertySummary,
        action: 'skipped',
        reason: record.skipReason
      });
      continue;
    }

    if (record.sourceKind === 'table' && !includePast && record.eventDate < today) {
      items.push({
        recordKey: record.recordKey,
        recordId: record.recordId,
        caseName: record.caseName,
        caseno: record.caseno || undefined,
        eventType: record.eventType,
        title: record.title,
        eventDate: record.eventDate,
        eventTime: record.eventTime,
        place: record.place,
        preservationCourt: record.preservationCourt,
        propertySummary: record.propertySummary,
        action: 'skipped',
        skippedPast: true,
        reason: `历史已过日期（${record.eventDate}），默认不同步`
      });
      continue;
    }

    const overrideId = caseOverrides[record.recordKey];
    let targetCaseId: string | undefined;
    let action: BusinessControlImportItem['action'] = 'created';
    let reason = '';

    if (overrideId) {
      if (casesById.has(overrideId)) {
        targetCaseId = overrideId;
        reason = '人工确认指定目标案件';
      } else {
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          preservationCourt: record.preservationCourt,
          propertySummary: record.propertySummary,
          action: 'skipped',
          needsCaseSelection: true,
          candidateCaseIds: [],
          reason: '人工指定的目标案件已不存在、已排除或不可用，请重新选择目标案件（不会自动改选其他案件）'
        });
        continue;
      }
    } else {
      const normalizedSourceNo = record.caseno ? normalizeCaseNumber(record.caseno) : '';
      const pathMatches = record.casePath
        ? cases.filter((item) => path.resolve(item.rootPath) === path.resolve(record.casePath!))
        : [];
      const numberMatches = normalizedSourceNo
        ? cases.filter((item) => item.caseNumber && normalizeCaseNumber(item.caseNumber) === normalizedSourceNo)
        : [];
      const sourceBaseName = record.casePath ? path.basename(record.casePath) : '';
      const baseNameMatches = sourceBaseName
        ? cases.filter((item) => path.basename(item.rootPath) === sourceBaseName && !item.rootPath.includes('⭐️总收件箱'))
        : [];
      const formalNumberMatches = numberMatches.filter((item) => !item.rootPath.includes('⭐️总收件箱'));

      if (pathMatches.length > 1) {
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          action: 'skipped',
          needsCaseSelection: true,
          candidateCaseIds: pathMatches.map((m) => m.id),
          reason: '卷宗目录对应多个案件，请人工选择目标案件'
        });
        continue;
      }

      if (pathMatches.length === 1) {
        const pathTargetId = pathMatches[0].id;
        const numberContradictsPath = numberMatches.length > 0 && !numberMatches.some((m) => m.id === pathTargetId);
        if (numberContradictsPath) {
          const candidates = Array.from(new Set([...pathMatches, ...numberMatches].map((m) => m.id)));
          items.push({
            recordKey: record.recordKey,
            recordId: record.recordId,
            caseName: record.caseName,
            caseno: record.caseno || undefined,
            eventType: record.eventType,
            title: record.title,
            eventDate: record.eventDate,
            eventTime: record.eventTime,
            place: record.place,
            preservationCourt: record.preservationCourt,
            propertySummary: record.propertySummary,
            action: 'skipped',
            needsCaseSelection: true,
            candidateCaseIds: candidates,
            reason: `卷宗目录与案号指向不同案件（目录：${pathTargetId}，案号：${numberMatches.map((m) => m.id).join('、')}），请人工选择目标案件`
          });
          continue;
        }
        targetCaseId = pathTargetId;
        reason = '按唯一卷宗目录匹配（案号无矛盾）';
      } else if (numberMatches.length === 1) {
        targetCaseId = numberMatches[0].id;
        reason = '按唯一案号匹配';
      } else if (numberMatches.length > 1 && baseNameMatches.length === 1 && numberMatches.some((m) => m.id === baseNameMatches[0].id)) {
        targetCaseId = baseNameMatches[0].id;
        reason = '按案号及原目录名唯一消歧匹配';
      } else if (numberMatches.length > 1 && formalNumberMatches.length === 1) {
        targetCaseId = formalNumberMatches[0].id;
        reason = '按正式卷宗目录与案号唯一匹配（跳过总收件箱临时目录）';
      } else if (numberMatches.length > 1) {
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          action: 'skipped',
          needsCaseSelection: true,
          candidateCaseIds: numberMatches.map((m) => m.id),
          reason: '案号对应多个案件且目录未唯一匹配，请人工选择目标案件'
        });
        continue;
      } else if (baseNameMatches.length === 1) {
        targetCaseId = baseNameMatches[0].id;
        reason = '按卷宗目录名唯一匹配';
      }
    }

    if (!targetCaseId) {
      const inferredCategory = inferRegisteredCategory(record.caseno, record.caseName);
      const casePath = record.casePath;
      const resolvedCasePath = casePath ? path.resolve(casePath) : '';
      const canRegister = Boolean(
        inferredCategory &&
        casePath &&
        fs.existsSync(casePath) &&
        fs.statSync(casePath).isDirectory() &&
        !isPortableExcluded(resolvedCasePath)
      );
      if (canRegister && inferredCategory && casePath) {
        if (apply) {
          const metaPath = portableMetadataPath(resolvedCasePath);
          const hadMetaBefore = fs.existsSync(metaPath);
          const registered = registerExistingCaseFolder({
            rootPath: casePath,
            caseName: record.caseName,
            businessCategory: inferredCategory,
            caseNumber: record.caseno,
            court: courtFromPlace(record.place),
            stage: '诉讼/仲裁',
            notes: `业务总控同步登记｜记录 #${record.recordId}`
          }, { watch: false });
          if (!hadMetaBefore && fs.existsSync(metaPath)) writtenMetadataPaths.push(metaPath);
          targetCaseId = registered.profile.caseId;
          if (!registered.existed) {
            postCommitWatchers.push({ caseId: registered.profile.caseId, rootPath: registered.rootPath });
            cases = listCases().filter((c) => !c.excluded);
            casesById = new Map(cases.map((c) => [c.id, c]));
          }
          action = 'register-and-create';
          reason = '登记现有卷宗并导入节点';
        } else {
          const alreadyPreviewed = previewRegisteredPaths.has(resolvedCasePath);
          previewRegisteredPaths.add(resolvedCasePath);
          items.push({
            recordKey: record.recordKey,
            recordId: record.recordId,
            caseName: record.caseName,
            caseno: record.caseno || undefined,
            eventType: record.eventType,
            title: record.title,
            eventDate: record.eventDate,
            eventTime: record.eventTime,
            place: record.place,
            preservationCourt: record.preservationCourt,
            propertySummary: record.propertySummary,
            action: alreadyPreviewed ? 'created' : 'register-and-create',
            reason: alreadyPreviewed ? '登记现有卷宗并导入节点（同批建案）' : '登记现有卷宗并导入节点',
            targetCaseName: record.caseName,
            nextValues: previewValues({
              ...record,
              remindBeforeDays: record.remindBeforeDays || (/保全|续封/.test(record.eventType)
                ? [30, 15, 7, 1]
                : /开庭/.test(record.eventType) ? [7, 1] : [])
            })
          });
          continue;
        }
      } else {
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          preservationCourt: record.preservationCourt,
          propertySummary: record.propertySummary,
          action: 'skipped',
          needsCaseSelection: true,
          reason: record.casePath && fs.existsSync(record.casePath) && !inferredCategory
            ? '无法从案号判断民事、行政或刑事，请先登记该卷宗并选择业务类型'
            : record.sourceKind === 'table'
              ? '未自动匹配到唯一在册案件，可手动指定目标案件'
              : '工作台无对应案件，源目录不可直接登记'
        });
        continue;
      }
    }

    const sharedBinding = getDb().prepare('SELECT external_id FROM ledger_bindings WHERE case_id=?').get(targetCaseId) as { external_id: string } | undefined;
    if (sharedBinding) {
      items.push({
        recordKey: record.recordKey, recordId: record.recordId, caseName: record.caseName, caseno: record.caseno || undefined,
        eventType: record.eventType, title: record.title, eventDate: record.eventDate, eventTime: record.eventTime, place: record.place,
        preservationCourt: record.preservationCourt, propertySummary: record.propertySummary,
        action: 'skipped', reason: '案件已绑定共享总控，禁止文件导入写入本地节点；请在共享总控中办理',
        targetCaseId, targetCaseName: getCaseRow(targetCaseId)?.profile.caseName || record.caseName
      });
      continue;
    }

    const targetCaseName = getCaseRow(targetCaseId)?.profile.caseName || record.caseName;
    let operation = buildOperationId(record);
    const next = {
      caseId: targetCaseId,
      eventType: record.eventType,
      title: record.title,
      eventDate: record.eventDate,
      eventTime: record.eventTime,
      place: record.place,
      notes: record.notes,
      preservationCourt: record.preservationCourt,
      propertySummary: record.propertySummary,
      remindBeforeDays: record.remindBeforeDays || (/保全|续封/.test(record.eventType)
        ? [30, 15, 7, 1]
        : /开庭/.test(record.eventType) ? [7, 1] : [])
    };

    let match = findImportedDeadline(operation, targetCaseId);
    if (!match && /保全|续封/.test(record.eventType)) {
      const legacyOperation = buildLegacyOperationId(record);
      const legacy = findImportedDeadline(legacyOperation, targetCaseId);
      if (legacy && (legacy.deadline.propertySummary || '') === (next.propertySummary || '') &&
          (legacy.deadline.preservationCourt || '') === (next.preservationCourt || '')) {
        match = legacy;
        operation = legacyOperation;
      }
    }
    if (!match && record.legacyRecordKey) {
      const legacyOperation = `business-control:${record.legacyRecordKey}`;
      const legacy = findImportedDeadline(legacyOperation, targetCaseId);
      const sourceLocator = record.notes?.split('\n').at(-1);
      if (sourceLocator && legacy?.deadline.notes?.split('\n').includes(sourceLocator)) {
        match = legacy;
        operation = legacyOperation;
      }
    }
    // A reschedule can outlive a local edit/deletion. Keep the original source link
    // and give the changed slot a stable identity of its own. A secondary source
    // also cannot move the row owned by another source.
    if (match && (match.deleted || match.deadline.locallyEdited || match.deadline.operationId !== operation) &&
      isHearingRescheduled(match.sourceEventKey, next)) {
      operation = `${operation}:hearing:${next.eventDate}:${next.eventTime || ''}`;
      match = findImportedDeadline(operation, targetCaseId);
    }
    const imported = match?.deadline;
    const equivalent = findMatchingHearing(next);
    const preserved = (match?.deleted || imported?.locallyEdited || (imported && imported.operationId !== operation)) ? match
      : !imported || (equivalent?.deleted && equivalent.deadline.id !== imported.id) ? equivalent : null;
    if (preserved) {
      if (apply && !match) linkDeadlineImport(operation, preserved.deadline.id, next);
      items.push({
        recordKey: record.recordKey, recordId: record.recordId, caseName: record.caseName, caseno: record.caseno || undefined,
        eventType: record.eventType, title: record.title, eventDate: record.eventDate, eventTime: record.eventTime, place: record.place,
        preservationCourt: record.preservationCourt, propertySummary: record.propertySummary,
        action: 'existing', reason: preserved.deleted || preserved.deadline.locallyEdited
          ? '已保留律师本地修改或删除，不被总控同步覆盖' : '相同节点已存在，未重复导入', targetCaseId, targetCaseName,
        previousValues: previewValues(preserved.deadline), nextValues: previewValues(next)
      });
      continue;
    }

    if (imported) {
      if (
        sameNode(imported, next) &&
        (imported.notes || '') === (next.notes || '') &&
        (imported.preservationCourt || '') === (next.preservationCourt || '') &&
        (imported.propertySummary || '') === (next.propertySummary || '') &&
        JSON.stringify(imported.remindBeforeDays || []) === JSON.stringify(next.remindBeforeDays || [])
      ) {
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          preservationCourt: record.preservationCourt,
          propertySummary: record.propertySummary,
          action: 'existing',
          reason: '节点已存在，未重复导入',
          targetCaseId,
          targetCaseName,
          previousValues: previewValues(imported),
          nextValues: previewValues(next)
        });
      } else {
        if (apply) {
          getDb()
            .prepare(
              `UPDATE deadlines
               SET event_type=?, title=?, event_date=?, event_time=?, place=?, notes=?, preservation_court=?, property_summary=?, remind_before_days=?, updated_at=?
               WHERE id=? AND operation_id=?`
            )
            .run(
              next.eventType,
              next.title,
              next.eventDate,
              next.eventTime || null,
              next.place || null,
              next.notes || null,
              next.preservationCourt || null,
              next.propertySummary || null,
              JSON.stringify(next.remindBeforeDays || []),
              nextDeadlineVersion(imported.updatedAt),
              imported.id,
              operation
            );
          advanceDeadlineImport(operation, imported, next);
        }
        items.push({
          recordKey: record.recordKey,
          recordId: record.recordId,
          caseName: record.caseName,
          caseno: record.caseno || undefined,
          eventType: record.eventType,
          title: record.title,
          eventDate: record.eventDate,
          eventTime: record.eventTime,
          place: record.place,
          preservationCourt: record.preservationCourt,
          propertySummary: record.propertySummary,
          action: 'updated',
          reason: '按总控当前内容更新原导入节点',
          targetCaseId,
          targetCaseName,
          previousValues: previewValues(imported),
          nextValues: previewValues(next)
        });
      }
      continue;
    }

    if (apply) {
      const created = createDeadline({ ...next, operationId: operation });
      if (record.addedAt) {
        getDb().prepare('UPDATE deadlines SET created_at=? WHERE id=?').run(sourceTimestamp(record.addedAt), created.id);
      }
    }
    items.push({
      recordKey: record.recordKey,
      recordId: record.recordId,
      caseName: record.caseName,
      caseno: record.caseno || undefined,
      eventType: record.eventType,
      title: record.title,
      eventDate: record.eventDate,
      eventTime: record.eventTime,
      place: record.place,
      preservationCourt: record.preservationCourt,
      propertySummary: record.propertySummary,
      action,
      reason: reason || '导入新节点',
      targetCaseId,
      targetCaseName,
      nextValues: previewValues(next)
    });
  }
  const recordsByKey = new Map(records.map((record) => [record.recordKey, record]));
  for (const item of items) {
    const sourceRecord = recordsByKey.get(item.recordKey);
    if (sourceRecord) {
      item.sourceCasePath = sourceRecord.casePath;
      item.sourceLabel = sourceRecord.sourceLabel;
    }
    if (item.targetCaseId && !item.candidateCaseIds) item.candidateCaseIds = [item.targetCaseId];
  }
  };

  if (apply) {
    const db = getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (options.previewFingerprint !== undefined) {
        const currentFingerprint = buildPreviewFingerprint(absSource, sourceSha256, caseOverrides, includePast, today);
        if (currentFingerprint !== options.previewFingerprint) {
          stalePreviewError('备份已创建，但提交前核对发现只读副本、日期边界、案件映射、授权或本地台账已变化，整批零业务写入；请重新预演逐行核对');
        }
      }
      processRecords();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      for (const metaPath of writtenMetadataPaths) {
        try { fs.rmSync(metaPath, { force: true }); } catch { /* best-effort rollback */ }
      }
      throw error;
    }
    for (const item of postCommitWatchers) watchCaseDirectory(item.caseId, item.rootPath);
    await flushLedgerRefresh();
    const { syncLedgerFiles } = await import('./ledgerService.js');
    syncLedgerFiles();
  } else {
    processRecords();
  }

  return {
    sourcePath: absSource,
    sourceSha256,
    previewFingerprint,
    applied: apply,
    backupPath,
    total: items.length,
    createdCount: items.filter((i) => i.action === 'created' || i.action === 'register-and-create').length,
    updatedCount: items.filter((i) => i.action === 'updated').length,
    existingCount: items.filter((i) => i.action === 'existing').length,
    skippedCount: items.filter((i) => i.action === 'skipped').length,
    needsSelectionCount: items.filter((i) => i.needsCaseSelection).length,
    items
  };
}
