import type { DocumentPage } from '@litigation/shared';
import { parseDeadlineByRules } from './commandRouter.js';

// Use the hearing sentence, never the document issue date or an inferred service date.
export function extractHearing(pages: DocumentPage[]) {
  for (const page of pages) {
    for (const sentence of page.text.split(/[。；;\n]/)) {
      if (!/开庭|庭审时间|到庭时间|传唤时间/.test(sentence) || /取消|改期|延期|原定|另行通知/.test(sentence)) continue;
      const dates = sentence.match(/20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}/g);
      if (dates?.length !== 1) continue;
      const [draft] = parseDeadlineByRules(sentence);
      if (draft) return { ...draft, title: '开庭', eventType: '开庭', sourcePage: page.pageNumber, sourceLabel: page.locatorType==='line_range' ? `第${page.startLine || 1}至${page.endLine || page.startLine || 1}行` : page.locatorType==='document_structure' ? `第${page.pageNumber}段` : `第${page.pageNumber}页`, quote: sentence.trim() };
    }
  }
}
