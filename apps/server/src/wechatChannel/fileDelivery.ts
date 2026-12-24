/**
 * 微信下载文件的交付：预览、另存到案卷收件箱，以及历史文件的补登记。
 * 只读微信私有暂存区；写入案卷时复用项目既有安全守卫与登记函数，
 * 绝不 rename/删除已有案卷文件（坚果云红线）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { INBOX_FOLDER_PATH } from '@litigation/shared';
import {
  assertValidTargetFolder,
  computeSha256,
  getUniqueFilePath,
  resolveSafeCasePath
} from '../caseManager.js';
import { findDuplicateDocumentOnDisk, inspectSafeCasePath } from '../caseFiles.js';
import { getUnarchivedFolderPath } from '../config.js';
import { getCaseRow } from '../db.js';
import { registerCaseFile } from '../wordEditor.js';
import { sendFile, sendText } from './ilinkClient.js';
import { trackedWechatFileSend, trackedWechatSend } from './conversation.js';
import { resolvePrivateWechatOriginal } from './courtSources.js';
import { runDocumentIntake } from './documentIntake.js';
import { buildFileSummary } from './fileSummary.js';
import {
  readState,
  writeState,
  wechatInboxDir,
  type WechatDownloadedFile
} from './store.js';

const KNOWN_EXTENSIONS = [
  '.pdf', '.ofd', '.doc', '.docx', '.xls', '.xlsx', '.jpg', '.jpeg', '.png', '.zip', '.xml', '.txt'
];

function extensionFor(buffer: Buffer): string {
  if (buffer.subarray(0, 5).toString('latin1') === '%PDF-') return '.pdf';
  if (buffer[0] === 0xd0 && buffer[1] === 0xcf) return '.doc';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return '.ofd';
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return '.png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return '.jpg';
  return '.bin';
}

function mimeFor(fileName: string, buffer: Buffer): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.pdf' || buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.txt') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * 历史遗留：早期下载的文件没有扩展名、也没有登记到 downloadedFiles。
 * 服务启动时补一次扩展名并补登记，之后不再重复扫描。
 */
let reconciled = false;
export function reconcileWechatFiles(): void {
  if (reconciled) return;
  reconciled = true;
  try {
    const state = readState();
    const known = new Set(state.downloadedFiles.map((f) => path.resolve(f.filePath)));
    let changed = false;
    for (const sub of ['confirmed', 'incoming']) {
      const dir = path.join(wechatInboxDir(), sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const abs = path.join(dir, name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(abs);
        } catch {
          continue;
        }
        if (!stat.isFile() || known.has(path.resolve(abs))) continue;
        const buffer = fs.readFileSync(abs);
        const hasExt = KNOWN_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));
        let finalAbs = abs;
        let fileName = name;
        if (!hasExt) {
          fileName = `${name}${extensionFor(buffer)}`;
          finalAbs = path.join(dir, fileName);
          if (!fs.existsSync(finalAbs)) fs.renameSync(abs, finalAbs);
        }
        state.downloadedFiles.push({
          id: `legacy_${crypto.createHash('sha256').update(finalAbs).digest('hex').slice(0, 12)}`,
          fileName,
          filePath: finalAbs,
          size: stat.size,
          downloadedAt: stat.mtime.toISOString(),
          sourceUrl: '',
          fromUserId: state.lastFromUserId || undefined
        });
        changed = true;
      }
    }
    if (changed) {
      state.downloadedFiles = state.downloadedFiles.slice(-20);
      writeState(state);
    }
  } catch {
    // 暂存区不可读时不阻断服务启动
  }
}

function findFile(id: string): WechatDownloadedFile | undefined {
  return readState().downloadedFiles.find((file) => file.id === id);
}

/** 只允许访问微信暂存区内的文件，避免把任意绝对路径暴露出去。 */
export function resolveWechatFile(id: string): { file: WechatDownloadedFile; absPath: string } {
  const file = findFile(id);
  if (!file) throw new Error('文件不存在或已被清理');
  let absPath: string;
  try {
    absPath = resolvePrivateWechatOriginal(file.filePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('私有暂存区')) throw new Error('文件路径不在微信暂存区内');
    if (message.includes('已不存在')) throw new Error('文件已不存在');
    throw error;
  }
  return { file, absPath };
}

export function previewWechatFile(id: string): {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
} {
  const { file, absPath } = resolveWechatFile(id);
  const buffer = fs.readFileSync(absPath);
  return { buffer, fileName: file.fileName, mimeType: mimeFor(file.fileName, buffer) };
}

export interface SaveWechatFileResult {
  caseId: string;
  relPath: string;
  docId?: string;
  warning?: string;
}

/** 对已下载文件重新提取摘要并作为普通文本发回微信（不依赖 iLink 媒体发送）。 */
export async function sendFileSummaryToWechat(
  id: string
): Promise<{ ok: boolean; message: string; summary?: string }> {
  const { file, absPath } = resolveWechatFile(id);
  const state = readState();
  if (!state.credentials) return { ok: false, message: '微信助理尚未绑定' };
  const to = state.lastFromUserId;
  if (!to) return { ok: false, message: '还没有收到过微信消息，无法回发摘要' };

  const summary = await buildFileSummary(absPath, file.fileName);
  if (!summary) {
    // 本地文字层为空（扫描件）：转后台远程 MinerU 兜底 + 文书识别，完成后单独发文本，不阻塞请求。
    void runDocumentIntake({
      filePath: absPath,
      fileName: file.fileName,
      sourceUrl: file.sourceUrl,
      from: to,
      creds: state.credentials,
      send: sendText
    }).catch(() => {
      // runDocumentIntake 内部已兜底并发说明回执
    });
    return { ok: true, message: '该文件没有本地文字层，已提交远程 OCR 与文书识别，结果稍后发到微信' };
  }

  const next = readState();
  next.downloadedFiles = next.downloadedFiles.map((item) =>
    item.id === id ? { ...item, summary } : item
  );
  writeState(next);

  try {
    await trackedWechatSend(sendText)({
      baseUrl: state.credentials.baseUrl,
      botToken: state.credentials.botToken,
      to,
      text: `【${file.fileName} 内容摘要】\n${summary}`,
      maxLength: 1200
    });
  } catch (err) {
    return {
      ok: false,
      message: `摘要已生成并保存，但发送失败：${err instanceof Error ? err.message : String(err)}`,
      summary
    };
  }
  return { ok: true, message: '摘要已发到微信', summary };
}

/** 将已登记原件明确发回其来源微信聊天；不自动重试，也不发送文本摘要代替附件。 */
export async function sendWechatOriginalToWechat(
  id: string,
  send: typeof sendFile = sendFile
): Promise<{ ok: boolean; message: string; messageId?: string }> {
  const { file, absPath } = resolveWechatFile(id);
  const state = readState();
  if (!state.credentials) return { ok: false, message: '微信助理尚未绑定' };
  const to = file.fromUserId;
  if (!to) return { ok: false, message: '该历史文件未记录来源微信，已停止发送；不会改用最近联系人' };

  try {
    const result = await trackedWechatFileSend(send)({
      baseUrl: state.credentials.baseUrl,
      botToken: state.credentials.botToken,
      to,
      filePath: absPath,
      fileName: file.fileName
    });
    return { ok: true, message: `原件 ${file.fileName} 已发送到原微信聊天`, messageId: result.messageId };
  } catch (err) {
    return { ok: false, message: `原件发送失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

/** 只允许读取微信私有暂存区内的绝对路径。 */
function resolveWechatFileByPath(filePath: string): { absPath: string; fileName: string; size: number } {
  const absPath = resolvePrivateWechatOriginal(filePath);
  const stat = fs.statSync(absPath);
  return { absPath, fileName: path.basename(absPath), size: stat.size };
}

function rememberSavedPath(filePath: string, savedCaseId: string | undefined, savedPath: string): void {
  const state = readState();
  const target = path.resolve(filePath);
  state.downloadedFiles = state.downloadedFiles.map((item) => {
    const current = path.resolve(item.filePath);
    if (current === target) return { ...item, savedCaseId, savedPath };
    try {
      return fs.realpathSync(current) === target ? { ...item, savedCaseId, savedPath } : item;
    } catch { return item; }
  });
  writeState(state);
}

/** 把法院短信 PDF 复制到指定案件的具体目录并登记，源文件保留。 */
export async function archiveWechatFileToCaseFolder(input: {
  filePath: string;
  caseId: string;
  folderPath: string;
  fileName?: string;
}): Promise<SaveWechatFileResult> {
  const file = resolveWechatFileByPath(input.filePath);
  const row = getCaseRow(input.caseId);
  if (!row) throw new Error('案件不存在');
  assertValidTargetFolder(input.caseId, input.folderPath);
  const duplicate = findDuplicateDocumentOnDisk(input.caseId, row.rootPath, computeSha256(fs.readFileSync(file.absPath)));
  if (duplicate) {
    rememberSavedPath(file.absPath, input.caseId, duplicate.relPath);
    return { caseId: input.caseId, relPath: duplicate.relPath, docId: duplicate.id };
  }
  const dirAbs = resolveSafeCasePath(row.rootPath, input.folderPath);
  inspectSafeCasePath(row.rootPath, input.folderPath, 'directory', 'allow');
  fs.mkdirSync(dirAbs, { recursive: true });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(dirAbs, path.basename(input.fileName || file.fileName));
  fs.copyFileSync(file.absPath, target, fs.constants.COPYFILE_EXCL);
  const relPath = path.posix.join(input.folderPath.replace(/\\/g, '/'), savedName);

  let docId: string | undefined;
  let warning: string | undefined;
  try {
    const { document } = await registerCaseFile(input.caseId, relPath, { previewOnly: true });
    docId = document.id;
  } catch (err) {
    warning = `文件已放入案件目录，但解析未完成：${err instanceof Error ? err.message : String(err)}`;
  }
  rememberSavedPath(file.absPath, input.caseId, relPath);
  return { caseId: input.caseId, relPath, docId, warning };
}

/** 把法院短信 PDF 复制到设置中的「暂未归档」目录，源文件保留。 */
export function stageWechatFileToUnarchived(input: {
  filePath: string;
}): { absPath: string; relPath: string } {
  const file = resolveWechatFileByPath(input.filePath);
  const root = getUnarchivedFolderPath();
  const today = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const dateFolder = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const dir = path.join(root, dateFolder);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(dir, file.fileName);
  fs.copyFileSync(file.absPath, target, fs.constants.COPYFILE_EXCL);
  rememberSavedPath(file.absPath, undefined, target);
  return { absPath: target, relPath: path.posix.join('暂未归档', dateFolder, savedName) };
}

/** 把已确认保留的文件复制进指定案件的收件箱并登记台账，源文件保留。 */
export async function saveWechatFileToCase(
  id: string,
  caseId: string
): Promise<SaveWechatFileResult> {
  const { file, absPath } = resolveWechatFile(id);
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  assertValidTargetFolder(caseId, INBOX_FOLDER_PATH);
  const inboxAbs = resolveSafeCasePath(row.rootPath, INBOX_FOLDER_PATH);
  fs.mkdirSync(inboxAbs, { recursive: true });
  const { absPath: target, fileName: savedName } = getUniqueFilePath(inboxAbs, file.fileName);
  fs.copyFileSync(absPath, target, fs.constants.COPYFILE_EXCL);
  const relPath = path.posix.join(INBOX_FOLDER_PATH, savedName);

  let docId: string | undefined;
  let warning: string | undefined;
  try {
    const { document } = await registerCaseFile(caseId, relPath, { previewOnly: true });
    docId = document.id;
  } catch (err) {
    // 文件已复制进收件箱并登记（parseStatus 为 failed），不把另存判为失败。
    warning = `文件已放入收件箱，但解析未完成：${err instanceof Error ? err.message : String(err)}`;
  }

  const state = readState();
  state.downloadedFiles = state.downloadedFiles.map((item) =>
    item.id === id ? { ...item, savedCaseId: caseId, savedPath: relPath } : item
  );
  writeState(state);
  return { caseId, relPath, docId, warning };
}
