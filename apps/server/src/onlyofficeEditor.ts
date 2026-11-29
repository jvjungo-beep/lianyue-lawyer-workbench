import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CaseDocument, DocumentPage } from '@litigation/shared';
import { getCaseRow, getDocument, saveDocumentPages, upsertDocument } from './db.js';
import { resolveSafeCasePath } from './caseManager.js';
import { ensureDocxPreviewFile, parseDocumentFile } from './docParser.js';
import { runtimeConfig } from './config.js';

const DOCUMENT_SERVER_URL = (process.env.ONLYOFFICE_DOCUMENT_SERVER_URL || 'http://localhost:8080').replace(/\/+$/, '');
const EDITOR_EXTENSIONS = new Set(['.docx', '.doc', '.wps', '.rtf']);

interface OnlyOfficeCallbackBody {
  status?: number;
  url?: string;
  error?: string;
  message?: string;
}

function resolveDocument(docId: string): { doc: CaseDocument; rootPath: string; sourcePath: string } {
  const doc = getDocument(docId);
  if (!doc || !EDITOR_EXTENSIONS.has(doc.ext.toLowerCase())) throw new Error('当前文件不是可编辑的 Word 文档');
  const row = getCaseRow(doc.caseId);
  if (!row) throw new Error('案件不存在');
  const absPath = resolveSafeCasePath(row.rootPath, doc.relPath);
  return { doc, rootPath: row.rootPath, sourcePath: absPath };
}

async function resolveEditableDocx(docId: string): Promise<{ doc: CaseDocument; rootPath: string; sourcePath: string }> {
  const resolved = resolveDocument(docId);
  const previewPath = await ensureDocxPreviewFile(resolved.sourcePath, resolved.doc.ext, path.join(resolved.rootPath, '.litigation_index'));
  if (!previewPath) throw new Error('未能生成可编辑的 DOCX 文件');
  return { ...resolved, sourcePath: previewPath };
}

export function createOnlyOfficeDocumentKey(filePath: string): string {
  const stat = fs.statSync(filePath);
  return crypto.createHash('sha256').update(`${path.resolve(filePath)}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 32);
}

function createOnlyOfficeToken(config: Record<string, unknown>): string {
  const secret = process.env.ONLYOFFICE_JWT_SECRET;
  if (!secret) throw new Error('未配置 ONLYOFFICE_JWT_SECRET，无法签署编辑器令牌');
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode(config);
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export async function buildOnlyOfficeEditorConfig(docId: string): Promise<Record<string, unknown>> {
  const { doc, sourcePath } = await resolveEditableDocx(docId);
  const key = createOnlyOfficeDocumentKey(sourcePath);
  const baseUrl = `http://host.docker.internal:${runtimeConfig.port}`;
  const config: Record<string, unknown> = {
    type: 'desktop',
    documentType: 'word',
    document: {
      title: doc.fileName,
      url: `${baseUrl}/api/documents/${docId}/onlyoffice-file`,
      fileType: 'docx',
      key,
      permissions: { edit: true, download: true, print: true, review: true, comment: true }
    },
    editorConfig: {
      mode: 'edit',
      lang: 'zh-CN',
      callbackUrl: `${baseUrl}/api/documents/${docId}/onlyoffice-callback`,
      user: { id: 'local-lawyer', name: '承办律师' },
      customization: {
        autosave: true,
        forcesave: true,
        compactToolbar: false,
        feedback: false,
        help: false,
        about: false
      }
    }
  };
  return { ...config, token: createOnlyOfficeToken(config) };
}

export async function serveOnlyOfficeFile(docId: string): Promise<{ sourcePath: string }> {
  const { sourcePath } = await resolveEditableDocx(docId);
  if (!fs.existsSync(sourcePath)) throw new Error('磁盘原件不存在');
  return { sourcePath };
}

export async function handleOnlyOfficeCallback(docId: string, body: OnlyOfficeCallbackBody): Promise<{ error: number; message?: string }> {
  const status = Number(body.status || 0);
  if (status !== 2 && status !== 6) return { error: 0 };
  const resultUrl = String(body.url || '').trim();
  if (!resultUrl) return { error: 1, message: 'ONLYOFFICE 保存响应缺少文件地址' };
  try {
    const { doc, rootPath, sourcePath } = await resolveEditableDocx(docId);
    const response = await fetch(resultUrl, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`下载编辑结果失败（HTTP ${response.status}）`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error('保存结果不是有效的 DOCX 文件');
    }

    const backupDir = path.join(rootPath, '.litigation_index', 'onlyoffice-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(sourcePath, path.join(backupDir, `${doc.id}-${Date.now()}.docx`));
    const temporaryPath = path.join(rootPath, '.litigation_index', `${doc.id}-onlyoffice-temp.docx`);
    fs.writeFileSync(temporaryPath, buffer);
    fs.renameSync(temporaryPath, sourcePath);

    const parsed = await parseDocumentFile({
      absPath: sourcePath,
      fileName: doc.fileName,
      ext: '.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      cacheDir: path.join(rootPath, '.litigation_index'),
      preferRawText: true
    });
    const updated: CaseDocument = {
      ...doc,
      sizeBytes: buffer.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      pageCount: parsed.pageCount,
      parseStatus: parsed.parseStatus || 'ready',
      parseMethod: parsed.parseMethod,
      parseError: parsed.parseStatus === 'failed' ? parsed.visualNotes || '材料尚未完成阅读' : undefined,
      visualNotes: parsed.visualNotes,
      updatedAt: new Date().toISOString()
    };
    upsertDocument(updated);
    saveDocumentPages(doc.caseId, doc.id, parsed.pages);
    return { error: 0 };
  } catch (error) {
    return { error: 1, message: error instanceof Error ? error.message : String(error) };
  }
}

export async function buildOnlyOfficeEditorHtml(docId: string): Promise<string> {
  const config = await buildOnlyOfficeEditorConfig(docId);
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Word 实时编辑器</title>
  <style>html,body,#onlyoffice-editor{width:100%;height:100%;margin:0;overflow:hidden}body{background:#fff}</style>
</head>
<body>
  <div id="onlyoffice-editor"></div>
  <script src="${DOCUMENT_SERVER_URL}/web-apps/apps/api/documents/api.js"></script>
  <script>window.editor = new DocsAPI.DocEditor('onlyoffice-editor', ${json});</script>
</body>
</html>`;
}

export function getOnlyOfficeDocumentServerUrl(): string {
  return DOCUMENT_SERVER_URL;
}

export type { DocumentPage };
