import { saveEditedDocx, serveEditedDocx } from './docxEdit.js';

export async function serveSuperDocFile(docId: string): Promise<{ sourcePath: string }> {
  return serveEditedDocx(docId);
}

export async function saveSuperDocFile(docId: string, buffer: Buffer) {
  return saveEditedDocx(docId, buffer, 'word-backups');
}
