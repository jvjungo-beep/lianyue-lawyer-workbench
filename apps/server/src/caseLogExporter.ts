import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType
} from 'docx';
import { localDateString } from '@litigation/shared';
import type { CaseDocument, CaseLogEntry, CaseWorkLogExportResult } from '@litigation/shared';
import { CaseLogError, listCaseLogs } from './caseLogService.js';
import { computeSha256, getUniqueFilePath, resolveSafeCasePath } from './caseManager.js';
import { deleteDocumentRow, listDocuments, saveDocumentPages, upsertDocument } from './db.js';
import { WORKSPACE_ROOT } from './config.js';

const execFileAsync = promisify(execFile);
export const WORK_LOG_EXPORT_FOLDER = '05_办案工作底稿/02_客户工作日志';
const TABLE_WIDTH = 9638;
const DATE_WIDTH = 2200;
const CONTENT_WIDTH = TABLE_WIDTH - DATE_WIDTH;
const BODY_FONT = { ascii: 'SimSun', hAnsi: 'SimSun', eastAsia: 'SimSun', hint: 'eastAsia' };
const TITLE_FONT = { ascii: 'SimHei', hAnsi: 'SimHei', eastAsia: 'SimHei', hint: 'eastAsia' };
const RUN_LANGUAGE = { value: 'zh-CN', eastAsia: 'zh-CN' };

interface ClientWorkLogEntry {
  workDate: string;
  content: string;
}

interface TimelineRenderInput {
  caseName: string;
  entries: ClientWorkLogEntry[];
  outputPath: string;
}

type TimelineRenderer = (input: TimelineRenderInput) => Promise<void>;

function assertNoInternalLogs(logs: CaseLogEntry[]): void {
  if (logs.some((log) => log.clientVisible === false)) {
    throw new CaseLogError('内部记录默认不可对客，禁止进入客户版导出', 409, 'EXPORT_INTERNAL_CONTENT_BLOCKED');
  }
}

function toClientEntries(logs: CaseLogEntry[]): ClientWorkLogEntry[] {
  return [...logs]
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((entry) => ({ workDate: entry.date, content: entry.content }));
}

function chineseDate(value: string): string {
  const [year, month, day] = value.split('-');
  return `${year}年${Number(month)}月${Number(day)}日`;
}

function textParagraphs(content: string, after = 120): Paragraph[] {
  return content.split(/\r\n|\r|\n/).map((line) => new Paragraph({
    spacing: { after, line: 320 },
    children: [new TextRun({ language: RUN_LANGUAGE, text: line || ' ', font: BODY_FONT, size: 21 })]
  }));
}

function cellMargins() {
  return { top: 120, bottom: 120, left: 140, right: 140 };
}

function cellBorders() {
  const border = { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' };
  return { top: border, bottom: border, left: border, right: border };
}

export async function buildWorkLogDocx(caseName: string, entries: ClientWorkLogEntry[]): Promise<Buffer> {
  const grouped = new Map<string, string[]>();
  for (const entry of [...entries].sort((a, b) => a.workDate.localeCompare(b.workDate))) {
    const contents = grouped.get(entry.workDate) || [];
    contents.push(entry.content);
    grouped.set(entry.workDate, contents);
  }
  const headerCell = (text: string, width: number) => new TableCell({
    width: { size: width, type: WidthType.DXA },
    borders: cellBorders(),
    margins: cellMargins(),
    shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'F3F4F6' },
    verticalAlign: VerticalAlign.CENTER,
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 0 },
      children: [new TextRun({ language: RUN_LANGUAGE, text, bold: true, font: TITLE_FONT, size: 21 })]
    })]
  });
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: [headerCell('时间', DATE_WIDTH), headerCell('工作内容', CONTENT_WIDTH)]
  });
  const rows = [...grouped.entries()].map(([date, contents]) => new TableRow({
    cantSplit: contents.join('\n').length <= 2000,
    children: [
      new TableCell({
        width: { size: DATE_WIDTH, type: WidthType.DXA },
        borders: cellBorders(),
        margins: cellMargins(),
        verticalAlign: VerticalAlign.CENTER,
        children: [new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 0 },
          children: [new TextRun({ language: RUN_LANGUAGE, text: chineseDate(date), font: BODY_FONT, size: 21 })]
        })]
      }),
      new TableCell({
        width: { size: CONTENT_WIDTH, type: WidthType.DXA },
        borders: cellBorders(),
        margins: cellMargins(),
        verticalAlign: VerticalAlign.TOP,
        children: contents.flatMap((content) => textParagraphs(content))
      })
    ]
  }));
  const doc = new Document({
    creator: '广东连越律师事务所',
    lastModifiedBy: '广东连越律师事务所',
    title: `${caseName}工作日志`,
    description: '客户版案件工作日志',
    styles: {
      default: {
        document: { run: { font: BODY_FONT, size: 21 }, paragraph: { spacing: { after: 120, line: 320 } } },
        title: { run: { font: TITLE_FONT, size: 36, bold: true }, paragraph: { alignment: AlignmentType.CENTER, spacing: { after: 200 } } }
      }
    },
    sections: [{
      properties: { page: { margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 } } },
      children: [
        new Paragraph({
          heading: 'Title',
          children: [new TextRun({ language: RUN_LANGUAGE, text: '案件工作日志', bold: true, font: TITLE_FONT, size: 36 })]
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 260 },
          children: [new TextRun({ language: RUN_LANGUAGE, text: `案件：${caseName}`, color: '6B7280', font: BODY_FONT, size: 21 })]
        }),
        new Table({
          columnWidths: [DATE_WIDTH, CONTENT_WIDTH],
          width: { size: TABLE_WIDTH, type: WidthType.DXA },
          rows: [header, ...rows]
        })
      ]
    }]
  });
  return Packer.toBuffer(doc);
}

function defaultTimelineRendererPath(): string {
  const configured = process.env.MQC_WORK_LOG_RENDERER?.trim();
  if (configured) return path.resolve(configured.replace(/^~(?=$|\/)/, os.homedir()));
  return path.join(os.homedir(), '.agents', 'skills', 'mqc-litigation-visual-redraw', 'scripts', 'render_work_log_timeline.py');
}

async function renderTimeline(input: TimelineRenderInput): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'case-work-log-timeline-'));
  try {
    const inputPath = path.join(tempDir, 'work-log.json');
    fs.writeFileSync(inputPath, JSON.stringify({ caseName: input.caseName, entries: input.entries }), { mode: 0o600 });
    const logoPath = path.join(WORKSPACE_ROOT, 'skills', 'case-work-log-export', 'assets', 'lianyue-law-firm-logo.png');
    await execFileAsync('python3', [
      '-I', '-B', defaultTimelineRendererPath(), inputPath, input.outputPath, '--logo', logoPath
    ], { timeout: 120_000, maxBuffer: 1024 * 1024 });
    const data = fs.readFileSync(input.outputPath);
    if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8 || data.at(-2) !== 0xff || data.at(-1) !== 0xd9) {
      throw new Error('MQC 未输出有效的 JPEG 文件');
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function timestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function safeName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 60) || '案件';
}

function verifyDocxBuffer(buffer: Buffer, caseName: string): void {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch (error) {
    throw new Error(`Word 回读校验失败：不是有效的 DOCX/ZIP（${error instanceof Error ? error.message : String(error)}）`);
  }
  const doc = files['word/document.xml'];
  if (!doc || doc.length < 100) throw new Error('Word 回读校验失败：缺少 word/document.xml');
  const xml = Buffer.from(doc).toString('utf8');
  const escapedName = caseName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
  if (!xml.includes('<w:document') || !xml.includes('</w:body>') || !xml.includes(escapedName)) {
    throw new Error('Word 回读校验失败：document.xml 结构或案名内容不完整');
  }
}

function writeExportFileAtomic(target: string, buffer: Buffer): void {
  const dir = path.dirname(target);
  const temp = path.join(dir, `.${path.basename(target)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd: number | undefined;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, target);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function registerExportDocument(params: {
  caseId: string;
  folderPath: string;
  fileName: string;
  buffer: Buffer;
  docType: string;
  summary: string;
  plainText?: string;
  existingId?: string;
  existingCreatedAt?: string;
}): CaseDocument {
  const { caseId, folderPath, fileName, buffer, docType, summary, plainText } = params;
  const ext = path.extname(fileName).toLowerCase();
  const now = new Date().toISOString();
  const record: CaseDocument = {
    id: params.existingId || `doc_${crypto.randomUUID().slice(0, 8)}`,
    caseId,
    folderPath,
    fileName,
    originalFileName: fileName,
    relPath: path.posix.join(folderPath, fileName),
    ext,
    mimeType: ext === '.docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'image/jpeg',
    sizeBytes: buffer.length,
    sha256: computeSha256(buffer),
    pageCount: 1,
    parseStatus: 'ready',
    parseMethod: ext === '.docx' ? 'native_docx' : 'manual',
    docType,
    partyRole: 'ours',
    docDate: localDateString().replaceAll('-', ''),
    summary,
    visualNotes: '客户版工作日志，仅包含律师主动登记的业务工作，不含内部技术过程',
    confidence: 1,
    archiveReason: '由客户工作日志导出 Skill 生成',
    isArchived: true,
    needsReview: false,
    createdAt: params.existingCreatedAt || now,
    updatedAt: now
  };
  try {
    upsertDocument(record);
    if (plainText) saveDocumentPages(caseId, record.id, [{ pageNumber: 1, text: plainText }]);
    return record;
  } catch (error) {
    deleteDocumentRow(record.id);
    throw error;
  }
}

function registeredExportDocument(caseId: string, fileName: string): CaseDocument | undefined {
  return listDocuments(caseId).find(document => document.folderPath === WORK_LOG_EXPORT_FOLDER && document.fileName === fileName);
}

function plannedExportPath(targetDir: string, fileName: string, fixed: boolean): { absPath: string; fileName: string } {
  return fixed ? { absPath: path.join(targetDir, fileName), fileName } : getUniqueFilePath(targetDir, fileName);
}

export async function exportCaseWorkLogs(params: {
  caseId: string;
  caseName: string;
  rootPath: string;
  now?: Date;
  logs?: CaseLogEntry[];
  operationId?: string;
  timelineRenderer?: TimelineRenderer;
}): Promise<CaseWorkLogExportResult> {
  const { caseId, caseName, rootPath } = params;
  const logs = params.logs ?? listCaseLogs(caseId);
  if (!logs.length) throw new CaseLogError('本案暂无工作日志，请先保存后再导出');
  assertNoInternalLogs(logs);
  const entries = toClientEntries(logs);
  const targetDir = resolveSafeCasePath(rootPath, WORK_LOG_EXPORT_FOLDER);
  fs.mkdirSync(targetDir, { recursive: true });
  const operationSuffix = params.operationId
    ? `_${crypto.createHash('sha256').update(params.operationId).digest('hex').slice(0, 12)}` : '';
  const stem = `${timestamp(params.now || new Date())}_${safeName(caseName)}${operationSuffix}`;
  const fixed = Boolean(params.operationId);

  const wordName = `${stem}_工作日志.docx`;
  const wordPath = plannedExportPath(targetDir, wordName, fixed);
  let wordDocument = fixed ? registeredExportDocument(caseId, wordPath.fileName) : undefined;
  let wordCreated = false;
  try {
    let wordBuffer: Buffer;
    if (wordDocument) {
      // 已有登记凭据：必须逐字节核对磁盘原件，绝不盲读被替换/损坏的同名文件。
      if (!fs.existsSync(wordPath.absPath)) {
        throw new CaseLogError('原 Word 文件已被移走或删除，已停止导出且不会重新生成', 409, 'WORD_CREDENTIAL_MISSING');
      }
      wordBuffer = fs.readFileSync(wordPath.absPath);
      if (computeSha256(wordBuffer) !== wordDocument.sha256) {
        throw new CaseLogError('原 Word 文件摘要已变化，已停止导出且不会覆盖', 409, 'WORD_CREDENTIAL_CHANGED');
      }
      verifyDocxBuffer(wordBuffer, caseName);
    } else if (fs.existsSync(wordPath.absPath)) {
      throw new CaseLogError('目标位置已存在同名 Word 文件但无登记凭据，拒绝盲读或覆盖；请重新生成操作号', 409, 'EXPORT_FILE_CONFLICT');
    } else {
      wordBuffer = await buildWorkLogDocx(caseName, entries);
      verifyDocxBuffer(wordBuffer, caseName);
      writeExportFileAtomic(wordPath.absPath, wordBuffer);
      wordCreated = true;
      const readback = fs.readFileSync(wordPath.absPath);
      if (computeSha256(readback) !== computeSha256(wordBuffer)) {
        throw new Error('Word 写入后回读摘要不一致，已停止登记');
      }
    }
    if (!wordDocument) {
      wordDocument = registerExportDocument({
        caseId, folderPath: WORK_LOG_EXPORT_FOLDER, fileName: wordPath.fileName, buffer: wordBuffer,
        docType: '客户工作日志',
        summary: `包含 ${entries.length} 条业务工作记录的客户版 Word 表格`,
        plainText: [`${caseName}工作日志`, ...entries.map((entry) => `${entry.workDate} | ${entry.content}`)].join('\n')
      });
    }
  } catch (error) {
    if (wordCreated) fs.rmSync(wordPath.absPath, { force: true });
    throw error;
  }

  let timelineDocument = fixed ? registeredExportDocument(caseId, `${stem}_工作时间轴.jpg`) || null : null;
  let warning: string | null = null;
  const timelineName = `${stem}_工作时间轴.jpg`;
  const timelinePath = plannedExportPath(targetDir, timelineName, fixed);
  const timelineExists = fs.existsSync(timelinePath.absPath);
  if (timelineDocument && timelineExists) {
    const existingBuffer = fs.readFileSync(timelinePath.absPath);
    if (computeSha256(existingBuffer) !== timelineDocument.sha256) {
      timelineDocument = null;
      warning = 'Word 已生成；JPG 时间轴未生成：同名时间轴文件与登记凭据不一致，未覆盖';
    }
  } else if (timelineExists && !timelineDocument) {
    warning = 'Word 已生成；JPG 时间轴未生成：同名时间轴文件已存在但无登记凭据，未覆盖';
  } else {
    const tempPath = path.join(targetDir, `.${path.basename(timelinePath.absPath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await (params.timelineRenderer || renderTimeline)({ caseName, entries, outputPath: tempPath });
      const timelineBuffer = fs.readFileSync(tempPath);
      if (timelineBuffer.length < 4 || timelineBuffer[0] !== 0xff || timelineBuffer[1] !== 0xd8) {
        throw new Error('时间轴不是有效的 JPEG 文件');
      }
      fs.renameSync(tempPath, timelinePath.absPath);
      timelineDocument = registerExportDocument({
        caseId, folderPath: WORK_LOG_EXPORT_FOLDER, fileName: timelinePath.fileName,
        buffer: timelineBuffer, docType: '客户工作时间轴', summary: `包含 ${entries.length} 条业务工作记录摘要的 JPG 时间轴`,
        ...(timelineDocument ? { existingId: timelineDocument.id, existingCreatedAt: timelineDocument.createdAt } : {})
      });
    } catch (error) {
      fs.rmSync(tempPath, { force: true });
      // 补图失败不得删除既有已登记时间轴行；仅供人工核对。
      timelineDocument = null;
      const detail = error instanceof Error ? error.message : String(error);
      warning = `Word 已生成；JPG 时间轴未生成：${detail}`;
    }
  }

  return { wordDocument: wordDocument!, timelineDocument, entryCount: entries.length, warning };
}


/**
 * 仅补生成 JPG 时间轴：必须提供已生成 Word 的原件凭据，校验磁盘文件摘要后复用，
 * 不重建、不覆盖 Word；原快照日志由调用方传入。
 */
export async function exportTimelineOnly(params: {
  caseId: string;
  caseName: string;
  rootPath: string;
  now?: Date;
  logs: CaseLogEntry[];
  operationId: string;
  existingWordDocument: CaseDocument;
  timelineRenderer?: TimelineRenderer;
}): Promise<CaseWorkLogExportResult> {
  const { caseId, caseName, rootPath, existingWordDocument } = params;
  const logs = params.logs;
  if (!logs.length) throw new CaseLogError('本案暂无工作日志，请先保存后再导出');
  assertNoInternalLogs(logs);
  const entries = toClientEntries(logs);
  const targetDir = resolveSafeCasePath(rootPath, WORK_LOG_EXPORT_FOLDER);
  if (!fs.existsSync(targetDir)) throw new Error('客户工作日志目录已不存在，无法补生成时间轴');
  const wordAbs = path.join(targetDir, existingWordDocument.fileName);
  if (!fs.existsSync(wordAbs)) {
    throw Object.assign(new Error('原 Word 文件已被移走或删除，已停止补生成时间轴，不会重新生成 Word'), { statusCode: 409, code: 'WORD_CREDENTIAL_MISSING' });
  }
  if (computeSha256(fs.readFileSync(wordAbs)) !== existingWordDocument.sha256) {
    throw Object.assign(new Error('原 Word 文件摘要已变化，已停止补生成时间轴，不会覆盖 Word'), { statusCode: 409, code: 'WORD_CREDENTIAL_CHANGED' });
  }
  const stem = existingWordDocument.fileName.replace(/_工作日志\.docx$/i, '');
  const timelineName = `${stem}_工作时间轴.jpg`;
  const timelinePath = path.join(targetDir, timelineName);
  const existingTimeline = registeredExportDocument(caseId, timelineName);
  const timelineExists = fs.existsSync(timelinePath);
  if (existingTimeline && timelineExists) {
    const data = fs.readFileSync(timelinePath);
    if (computeSha256(data) === existingTimeline.sha256 && data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
      return { wordDocument: existingWordDocument, timelineDocument: existingTimeline, entryCount: entries.length, warning: null };
    }
    // 已有登记凭据但文件损坏/摘要变化：拒绝覆盖已有文件，交人工核对或重新预览。
    throw Object.assign(new Error('已有时间轴文件与登记凭据不一致，已停止补图且未覆盖原文件'), {
      statusCode: 409,
      code: 'TIMELINE_CREDENTIAL_CHANGED'
    });
  }
  if (!existingTimeline && timelineExists) {
    throw Object.assign(new Error('目标位置已存在同名时间轴文件但无登记凭据，拒绝覆盖或盲读'), {
      statusCode: 409,
      code: 'EXPORT_FILE_CONFLICT'
    });
  }
  const tempPath = path.join(targetDir, `.${path.basename(timelinePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    await (params.timelineRenderer || renderTimeline)({ caseName, entries, outputPath: tempPath });
    const timelineBuffer = fs.readFileSync(tempPath);
    if (timelineBuffer.length < 4 || timelineBuffer[0] !== 0xff || timelineBuffer[1] !== 0xd8) {
      throw new Error('时间轴不是有效的 JPEG 文件');
    }
    // 原子替换仅发生在临时文件校验成功之后；失败绝不删除已有 JPG。
    fs.renameSync(tempPath, timelinePath);
    const timelineDocument = registerExportDocument({
      caseId, folderPath: WORK_LOG_EXPORT_FOLDER, fileName: timelineName,
      buffer: timelineBuffer, docType: '客户工作时间轴', summary: `包含 ${entries.length} 条业务工作记录摘要的 JPG 时间轴`,
      ...(existingTimeline ? { existingId: existingTimeline.id, existingCreatedAt: existingTimeline.createdAt } : {})
    });
    return { wordDocument: existingWordDocument, timelineDocument, entryCount: entries.length, warning: null };
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    const detail = error instanceof Error ? error.message : String(error);
    return {
      wordDocument: existingWordDocument,
      timelineDocument: null,
      entryCount: entries.length,
      warning: `Word 已生成；JPG 时间轴未生成：${detail}`
    };
  }
}
