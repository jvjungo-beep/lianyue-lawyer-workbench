import type { FactSourceCitation } from '@litigation/shared';

export interface FactCitationInput {
  documentId?: string | null;
  documentName?: string | null;
  materialId: string;
  locator: string;
  blockIds: string[];
  quote: string;
  verificationStatus: string;
}

/** 当前事实入口只处理 PDF；物理页 locator 由 skill `PDF页序 Pn` 锚点产生。 */
export function factPhysicalPage(locator: string): number | null {
  const match = /PDF页序\s+P(\d+)/i.exec(String(locator || ''));
  if (!match) return null;
  const page = Number(match[1]);
  return Number.isInteger(page) && page >= 1 ? page : null;
}

function safeCitationLabel(value: string): string {
  return String(value || '')
    .replace(/[|\r\n[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * 构造与 case-qa / hearing-preparation 同形的可点击案卷角标：
 * `[[ref:<docId>#page=<物理页>|<材料名>·P<物理页>]]`。
 * 缺少唯一登记文档或物理页时保留定位事实，但 ref=null，绝不伪造可点击引用。
 */
export function buildFactSourceCitation(input: FactCitationInput): FactSourceCitation {
  const locator = String(input.locator || '').trim() || '定位待核';
  const page = factPhysicalPage(locator);
  const documentId = String(input.documentId || '').trim() || null;
  const name = safeCitationLabel(input.documentName || '') || '案卷材料';
  const label = page ? `${name}·P${page}` : `${name}·${safeCitationLabel(locator) || '来源待核'}`;
  const ref = documentId && page ? `[[ref:${documentId}#page=${page}|${label}]]` : null;
  return {
    schema_version: 1,
    document_id: documentId,
    material_id: String(input.materialId || ''),
    page,
    locator,
    block_ids: Array.from(new Set((input.blockIds || []).map(String))),
    quote: String(input.quote || ''),
    verification_status: String(input.verificationStatus || 'unresolved'),
    label,
    ref
  };
}
