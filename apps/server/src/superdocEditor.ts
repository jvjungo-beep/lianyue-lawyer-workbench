import { saveEditedDocx, serveEditedDocx } from './docxEdit.js';

export async function serveSuperDocFile(docId: string): ReturnType<typeof serveEditedDocx> {
  return serveEditedDocx(docId);
}

export async function saveSuperDocFile(docId: string, buffer: Buffer, expectedSha: string) {
  return saveEditedDocx(docId, buffer, 'word-backups', expectedSha);
}
