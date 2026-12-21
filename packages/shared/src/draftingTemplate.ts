export const DRAFTING_TEMPLATE_DOC_TYPES = ['preserve', 'withdraw', 'other'] as const;
export type DraftingTemplateDocType = (typeof DRAFTING_TEMPLATE_DOC_TYPES)[number];

export function isDraftingTemplateDocType(value: unknown): value is DraftingTemplateDocType {
  return typeof value === 'string' && (DRAFTING_TEMPLATE_DOC_TYPES as readonly string[]).includes(value);
}

function officialTemplateName(fileName: string) {
  let name = fileName.normalize('NFC').trim().replace(/\.docx$/i, '').trim();
  const copySuffix = /(?:\s*[（(]\d+[）)]|\s*[（(](?:副本|复制)[）)]|\s*[-_–—]?\s*(?:副本|复制)(?:\s*\d+)?)$/;
  while (copySuffix.test(name)) name = name.replace(copySuffix, '').trim();
  return name.replace(/\(/g, '（').replace(/\)/g, '）');
}

/** Classify only exact official template names; document body text is deliberately not consulted. */
export function inferDraftingTemplateDocType(fileName: string): DraftingTemplateDocType {
  const name = officialTemplateName(fileName);
  if (name === '申请书（申请诉讼财产保全用）') return 'preserve';
  if (name === '申请书（申请撤回起诉用）') return 'withdraw';
  return 'other';
}
