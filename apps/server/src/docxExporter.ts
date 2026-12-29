import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from 'docx';
import type { CaseDocument, CaseProfile } from '@litigation/shared';
import { computeSha256, getUniqueFilePath } from './caseManager.js';
import { inspectSafeCasePath, readSafeCaseFile } from './caseFiles.js';
import { prepareEvidenceList } from './modules/caseAnalysis/evidenceRegistration.js';
import { getDocument, getDocumentAtPath, listDocuments, saveDocumentPages, upsertDocument, withDocumentTransaction } from './db.js';
import {
  EvidenceOperationError,
  markEvidenceOperationPublishing,
  recordEvidenceOperationCommittedInTx
} from './modules/caseAnalysis/evidenceOperations.js';
import {
  PURPOSE_PLACEHOLDER,
  formatEvidenceSource,
  type EvidenceListEntryInput
} from './evidenceListRules.js';

// 证据目录条目结构由规则模块统一定义（导出路由 / 对话工具 / 本生成器共用同一套字段）。
export type { EvidenceListEntry } from './evidenceListRules.js';

interface EvidenceListParams {
  caseId: string;
  rootPath: string;
  profile: CaseProfile;
  entries: EvidenceListEntryInput[];
  documentIds?: string[];
  title?: string;
  /** 已通过 ux_evidence_operations 预检并占用的操作号（无号调用保持旧兼容路径）。 */
  operationId?: string;
  verifySources?: () => void;
}

export async function generateEvidenceListDocx(params: EvidenceListParams): Promise<CaseDocument> {
  return (await exportEvidenceList(params)).document;
}

export async function exportEvidenceList(params: EvidenceListParams) {
  const { caseId, rootPath, profile, operationId } = params;
  const { entries, verifyBeforeWrite } = await prepareEvidenceList(caseId, rootPath, params.entries, params.documentIds);
  const docTitle = params.title || '证 据 清 单';
  const ourPartyNames = profile.ourParties.map((p) => p.name).join('、') || '我方当事人';
  const nowDate = new Date();
  const todayStr = `${nowDate.getFullYear()}${String(nowDate.getMonth() + 1).padStart(2, '0')}${String(nowDate.getDate()).padStart(2, '0')}`;

  const cellBorder = {
    top: { style: BorderStyle.SINGLE, size: 4, color: '333333' },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: '333333' },
    left: { style: BorderStyle.SINGLE, size: 4, color: '333333' },
    right: { style: BorderStyle.SINGLE, size: 4, color: '333333' }
  };

  const makeCell = (
    text: string,
    bold = false,
    widthPct?: number,
    align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT,
    size = 21
  ) =>
    new TableCell({
      borders: cellBorder,
      width: widthPct ? { size: widthPct, type: WidthType.PERCENTAGE } : undefined,
      margins: { top: 100, bottom: 100, left: 120, right: 120 },
      children: [
        new Paragraph({
          alignment: align,
          children: [new TextRun({ text, bold, font: 'SimSun', size })]
        })
      ]
    });

  const headerRow = new TableRow({
    tableHeader: true,
    children: [
      makeCell('序号', true, 6, AlignmentType.CENTER),
      makeCell('证据名称', true, 20, AlignmentType.CENTER),
      makeCell('来源及形式', true, 15, AlignmentType.CENTER),
      makeCell('页数', true, 6, AlignmentType.CENTER),
      makeCell('证明目的', true, 28, AlignmentType.CENTER),
      makeCell('原始文件路径', true, 25, AlignmentType.CENTER)
    ]
  });

  const dataRows = entries.map(
    (e) =>
      new TableRow({
        children: [
          makeCell(e.indexLabel, false, 6, AlignmentType.CENTER),
          makeCell(e.name, false, 20),
          makeCell(formatEvidenceSource(e), false, 15, AlignmentType.CENTER),
          makeCell(String(e.pageCount), false, 6, AlignmentType.CENTER),
          makeCell(e.purpose, false, 28),
          makeCell(e.relPath || '（未登记原件路径）', false, 25, AlignmentType.LEFT, 18)
        ]
      })
  );

  const hasPurposePlaceholder = entries.some((entry) => entry.purpose === PURPOSE_PLACEHOLDER);

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.TITLE,
            alignment: AlignmentType.CENTER,
            spacing: { after: 240 },
            children: [new TextRun({ text: docTitle, bold: true, font: 'SimHei', size: 36 })]
          }),
          new Paragraph({
            spacing: { after: 120 },
            children: [
              new TextRun({ text: `案号：${profile.caseNumber || '（待立）'}    案由：${profile.causeOfAction || profile.caseName}`, font: 'SimSun', size: 22 })
            ]
          }),
          new Paragraph({
            spacing: { after: 200 },
            children: [
              new TextRun({ text: `提交人：${ourPartyNames}    管辖法院：${profile.court || '（待填）'}`, font: 'SimSun', size: 22 })
            ]
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [headerRow, ...dataRows]
          }),
          ...(hasPurposePlaceholder
            ? [
                new Paragraph({
                  spacing: { before: 160 },
                  children: [
                    new TextRun({
                      text: '注：标注【待律师填写】的证明目的，须由承办律师结合诉讼请求与构成要件补全后再对外提交。',
                      font: 'SimSun',
                      size: 18
                    })
                  ]
                })
              ]
            : []),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 420 },
            children: [new TextRun({ text: `提交人：${ourPartyNames}`, font: 'SimSun', size: 24 })]
          }),
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            spacing: { before: 120 },
            children: [
              new TextRun({
                text: `日期：${new Date().getFullYear()}年${new Date().getMonth() + 1}月${new Date().getDate()}日`,
                font: 'SimSun',
                size: 24
              })
            ]
          })
        ]
      }
    ]
  });
  const buffer = await Packer.toBuffer(doc);
  params.verifySources?.();
  verifyBeforeWrite();

  const folderPath = '05_办案工作底稿/01_证据目录与清单';
  const targetDirAbs = inspectSafeCasePath(rootPath, folderPath, 'directory', 'createParents')!.absPath;
  const bufferSha = computeSha256(buffer);
  const reservedNames = new Set(listDocuments(caseId)
    .filter(d => d.folderPath.normalize('NFC') === folderPath)
    .map(d => d.fileName.normalize('NFC')));
  const { fileName, absPath } = getUniqueFilePath(targetDirAbs, `${todayStr}_证据清单_AI生成.docx`, reservedNames);
  const now = new Date().toISOString();
  const docId = `doc_${crypto.randomUUID()}`;
  const record: CaseDocument = {
    id: docId,
    caseId,
    folderPath,
    fileName,
    originalFileName: fileName,
    relPath: path.posix.join(folderPath, fileName),
    ext: '.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: buffer.length,
    sha256: bufferSha,
    pageCount: 1,
    parseStatus: 'ready',
    parseMethod: 'native_docx',
    docType: '证据清单',
    partyRole: 'ours',
    docDate: todayStr,
    summary: `包含 ${entries.length} 项证据的标准诉讼证据清单 Word 文档`,
    visualNotes: 'AI 按国内法院标准版式生成，可直接在右侧预览或点击本地 WPS/Word 打开微调',
    confidence: 1,
    archiveReason: '由证据目录生成 Skill 自动生成并归档至办案工作底稿',
    isArchived: true,
    needsReview: false,
    createdAt: now,
    updatedAt: now
  };

  const plainText = [
    `${docTitle}（${profile.caseName}）`,
    ...entries.map(
      (e) => `${e.indexLabel} | ${e.name} | ${formatEvidenceSource(e)} | ${e.pageCount}页 | ${e.purpose} | ${e.relPath || '（未登记原件路径）'}`
    )
  ].join('\n');
  const result = { document: record, entries };
  const tempAbs = path.join(targetDirAbs, `.evidence-list-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(tempAbs, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, buffer);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // 一旦进入发布态，回查只认这一份文件及其登记号。链接失败不得退化为覆盖写入。
    if (operationId) markEvidenceOperationPublishing(operationId, result, plainText);
    try {
      fs.linkSync(tempAbs, absPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throw new EvidenceOperationError(409, 'PUBLISH_NAME_CONFLICT', '目标名称已被占用，已有文件未修改');
      if (code && ['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM'].includes(code)) {
        throw new EvidenceOperationError(503, 'EXCLUSIVE_PUBLISH_UNSUPPORTED', '当前目录不支持安全排他发布，已中止生成');
      }
      throw error;
    }
  } finally {
    try { fs.unlinkSync(tempAbs); } catch { /* 只清理本次创建的临时文件。 */ }
  }

  const actual = readSafeCaseFile(rootPath, record.relPath);
  if (actual.sourceSha !== bufferSha || !actual.buffer.equals(buffer)) {
    throw new EvidenceOperationError(409, 'PUBLISH_VERIFY_FAILED', '证据清单回读不一致，请核对原位置');
  }
  withDocumentTransaction(() => {
    if (getDocument(docId) || getDocumentAtPath(caseId, record.relPath, bufferSha)) {
      throw new EvidenceOperationError(409, 'REGISTER_CONFLICT', '该文件已存在登记，请核实原位置');
    }
    upsertDocument(record);
    saveDocumentPages(caseId, docId, [{ pageNumber: 1, text: plainText }]);
    if (operationId) recordEvidenceOperationCommittedInTx(operationId);
  });
  return result;
}
