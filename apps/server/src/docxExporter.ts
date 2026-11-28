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
import { computeSha256, getUniqueFilePath, resolveSafeCasePath } from './caseManager.js';
import { saveDocumentPages, upsertDocument } from './db.js';

export interface EvidenceListEntry {
  indexLabel: string;
  name: string;
  sourceForm: string;
  pageCount: number;
  purpose: string;
}

export async function generateEvidenceListDocx(params: {
  caseId: string;
  rootPath: string;
  profile: CaseProfile;
  entries: EvidenceListEntry[];
  title?: string;
}): Promise<CaseDocument> {
  const { caseId, rootPath, profile, entries } = params;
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

  const makeCell = (text: string, bold = false, widthPct?: number, align: (typeof AlignmentType)[keyof typeof AlignmentType] = AlignmentType.LEFT) =>
    new TableCell({
      borders: cellBorder,
      width: widthPct ? { size: widthPct, type: WidthType.PERCENTAGE } : undefined,
      margins: { top: 100, bottom: 100, left: 120, right: 120 },
      children: [
        new Paragraph({
          alignment: align,
          children: [new TextRun({ text, bold, font: 'SimSun', size: 21 })]
        })
      ]
    });

  const headerRow = new TableRow({
    tableHeader: true,
    children: [
      makeCell('序号', true, 10, AlignmentType.CENTER),
      makeCell('证据名称', true, 28, AlignmentType.CENTER),
      makeCell('来源及形式', true, 16, AlignmentType.CENTER),
      makeCell('页数', true, 8, AlignmentType.CENTER),
      makeCell('证明目的', true, 38, AlignmentType.CENTER)
    ]
  });

  const dataRows = entries.map(
    (e) =>
      new TableRow({
        children: [
          makeCell(e.indexLabel, false, 10, AlignmentType.CENTER),
          makeCell(e.name, false, 28),
          makeCell(e.sourceForm, false, 16, AlignmentType.CENTER),
          makeCell(String(e.pageCount), false, 8, AlignmentType.CENTER),
          makeCell(e.purpose, false, 38)
        ]
      })
  );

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
  const folderPath = '05_办案工作底稿/01_证据目录与清单';
  const targetDirAbs = resolveSafeCasePath(rootPath, folderPath);
  fs.mkdirSync(targetDirAbs, { recursive: true });
  const { absPath, fileName } = getUniqueFilePath(targetDirAbs, `${todayStr}_证据清单_AI生成.docx`);
  fs.writeFileSync(absPath, buffer);

  const now = new Date().toISOString();
  const docId = `doc_${crypto.randomUUID().slice(0, 8)}`;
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
    sha256: computeSha256(buffer),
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

  upsertDocument(record);
  const plainText = [
    `${docTitle}（${profile.caseName}）`,
    ...entries.map((e) => `${e.indexLabel} | ${e.name} | ${e.sourceForm} | ${e.pageCount}页 | ${e.purpose}`)
  ].join('\n');
  saveDocumentPages(caseId, docId, [{ pageNumber: 1, text: plainText }]);

  return record;
}
