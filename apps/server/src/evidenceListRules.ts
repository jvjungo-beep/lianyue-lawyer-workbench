/**
 * 证据目录规则模块（R-06）
 *
 * 本模块把 `skills/evidence-list/SKILL.md` 里只写在提示词中的规则固化成服务端确定性实现：
 * - 证据序号：按「基础法律关系 → 履约过程 → 违约/催告 → 损失计算 → 其他」排序后统一编号为「证据1…n」；
 * - 证据名称：取材料文件名并去掉登记用前缀（日期、证据序号）后作为名称；
 * - 来源：按材料所在案卷目录与当事人角色判定我方 / 对方 / 法院（第三人单列）；
 * - 来源/形式：按文件扩展名给出「原件核对 / 复印件 / 电子数据截图」等口径；
 * - 页数：取登记时的物理页数，未登记或非法时按 1 页占位；
 * - 证明目的：优先取案件材料摘要（登记时的 summary）；摘要为空或是机械占位时，写入明确的
 *   「待律师填写」占位，绝不再拼接机械文案冒充证明目的；
 * - 原始文件路径：保留案卷内相对路径，便于律师回查原件。
 *
 * 约束：本模块只做确定性字符串/元数据计算，**不调用 OCR、视觉模型或任何网络能力**，
 * 预览与登记路径也不得为生成证据目录而触发它们。一致性测试会读取 SKILL.md 逐条比对。
 */

/** `evidence-list` 技能文档相对仓库根目录的路径（一致性测试据此读取）。 */
export const EVIDENCE_LIST_SKILL_PATH = 'skills/evidence-list/SKILL.md';

/** SKILL.md 指定的我方证据材料目录；导出路由默认只收录该目录下的材料。 */
export const OUR_EVIDENCE_FOLDER = '02_我方提交材料/02_我方证据材料';

/** 没有可用材料摘要时写入的明确占位，提示律师补全后再提交法院。 */
export const PURPOSE_PLACEHOLDER = '【待律师填写】结合诉讼请求与构成要件，写明本证据的证明目的';

/** 与 SKILL.md 第 3 条字段规则一一对应（一致性测试逐项断言文档中存在这些字段）。 */
export const EVIDENCE_LIST_FIELDS = ['证据序号', '证据名称', '来源/形式', '页数', '证明目的'] as const;

/** SKILL.md 列举的来源/形式口径；规则模块生成的形式文案必须落在这些口径内。 */
export const EVIDENCE_SOURCE_FORMS = ['原件核对', '复印件', '电子数据截图'] as const;

/**
 * 证据编排顺序，与 SKILL.md「先基础法律关系 → 再履约过程 → 再违约/催告/损失计算」一致。
 * 关键词用于按文件名/文书类型归类；分类时从后往前匹配，避免「合同解除通知书」被归入基础法律关系。
 */
export const EVIDENCE_ORDER_STAGES = [
  {
    key: '基础法律关系',
    keywords: ['合同', '协议', '借条', '欠条', '订单', '承诺书', '章程', '授权', '委托']
  },
  {
    key: '履约过程',
    keywords: ['付款', '转账', '回单', '银行', '流水', '发票', '收据', '验收', '交付', '发货', '签收', '对账', '结算', '收货', '微信', '聊天']
  },
  {
    key: '违约/催告',
    keywords: ['催告', '催款', '催收', '律师函', '通知', '告知书', '函件']
  },
  {
    key: '损失计算',
    keywords: ['损失', '赔偿', '违约金', '鉴定', '评估', '计算', '利息']
  },
  {
    key: '其他',
    keywords: []
  }
] as const;

/** 证据来源（提交主体）。 */
export type EvidencePartySource = '我方' | '对方' | '法院' | '第三人' | '其他';

/** 导出给 DOCX 生成器与前端预览的单条证据目录条目（字段与 SKILL.md 一一对应）。 */
export interface EvidenceListEntry {
  /** 证据序号，固定为「证据1」「证据2」…… */
  indexLabel: string;
  /** 证据名称（去掉登记前缀的文件名） */
  name: string;
  /** 来源：我方 / 对方 / 法院 / 第三人 / 其他 */
  source: EvidencePartySource;
  /** 来源及形式：原件核对 / 复印件 / 电子数据截图 等 */
  sourceForm: string;
  /** 页数（物理页数，未登记时按 1 页占位） */
  pageCount: number;
  /** 证明目的：材料摘要或明确占位 */
  purpose: string;
  /** 原始文件在案卷内的相对路径 */
  relPath: string;
  /** 对应材料登记 id（若有） */
  docId?: string;
}

/** 调用方（导出路由 / 对话工具）可传入的宽松条目，统一经 normalize 补齐规则字段。 */
export interface EvidenceListEntryInput {
  indexLabel?: string;
  name?: string;
  source?: string;
  sourceForm?: string;
  pageCount?: number | string;
  /** 仅手工覆盖登记件页数时传入，取自上一次 409 中的 currentRegistration.version。 */
  pageCountOverrideFor?: string;
  purpose?: string;
  relPath?: string;
  docId?: string;
  /** 兼容直接请求中的登记标识别名。 */
  documentId?: string;
}

/** 构建入口只需要材料的登记元数据，不需要读取原件内容。 */
export interface EvidenceSourceDoc {
  id?: string;
  fileName: string;
  folderPath?: string;
  relPath?: string;
  ext?: string;
  pageCount?: number;
  summary?: string;
  docType?: string;
  partyRole?: 'ours' | 'opponent' | 'court' | 'third_party' | 'unknown';
}

/** 已被历史实现写死的机械证明目的，出现时一律替换为明确的律师占位。 */
const MECHANICAL_PURPOSE_TEXTS = new Set([
  '待填写证明目的',
  '待填写',
  '待补充',
  '待律师填写',
  '暂无摘要',
  '无',
  '-',
  '—',
  'N/A'
]);

/** 解析器留下的机械摘要（如「PDF文档，共3页」）不能冒充证明目的。 */
const MECHANICAL_SUMMARY_PATTERN = /^(?:PDF|DOCX?|图片|扫描件|电子文档|文档|文件)(?:文档|文件)?[，,：:\s]*(?:共\s*\d+\s*页?)?$/i;

const PARTY_SOURCE_LABELS: EvidencePartySource[] = ['我方', '对方', '法院', '第三人', '其他'];

function normalizeSlashes(value: string): string {
  return String(value || '').replace(/\\/g, '/');
}

export function isEvidenceFolderOrChild(folderPath: string, root: string): boolean {
  const folder = normalizeSlashes(folderPath);
  return folder === root || folder.startsWith(root + '/');
}

function extensionOf(doc: EvidenceSourceDoc): string {
  const declared = String(doc.ext || '').trim().toLowerCase();
  if (declared.startsWith('.')) return declared;
  const match = /\.([a-z0-9]+)$/i.exec(String(doc.fileName || '').trim());
  return match ? `.${match[1].toLowerCase()}` : declared;
}

/**
 * 判定证据在编排中的阶段（对应 SKILL.md 的排序惯例）。
 * 从后往前匹配关键词，保证「合同解除通知书」归入违约/催告而不是基础法律关系。
 */
export function classifyEvidenceStage(doc: EvidenceSourceDoc): { key: string; order: number } {
  const haystack = `${doc.fileName || ''} ${doc.docType || ''}`;
  for (let index = EVIDENCE_ORDER_STAGES.length - 2; index >= 0; index -= 1) {
    const stage = EVIDENCE_ORDER_STAGES[index];
    if (stage.keywords.some((keyword) => haystack.includes(keyword))) {
      return { key: stage.key, order: index };
    }
  }
  return { key: '其他', order: EVIDENCE_ORDER_STAGES.length - 1 };
}

/** 按案卷目录与当事人角色判定来源，目录优先（避免归档时 partyRole 漏标导致来源错误）。 */
export function evidencePartySource(doc: EvidenceSourceDoc): EvidencePartySource {
  const folder = normalizeSlashes(doc.folderPath || '');
  if (isEvidenceFolderOrChild(folder, '02_我方提交材料')) return '我方';
  if (isEvidenceFolderOrChild(folder, '03_对方提交材料')) return '对方';
  if (/(^|\/)(04_法院程序文件|法院文件)(\/|$)/.test(folder)) return '法院';
  switch (doc.partyRole) {
    case 'ours':
      return '我方';
    case 'opponent':
      return '对方';
    case 'court':
      return '法院';
    case 'third_party':
      return '第三人';
    default:
      return '其他';
  }
}

/** 来源/形式口径（对应 SKILL.md「原件核对/复印件/电子数据截图等」）。 */
export function evidenceSourceForm(doc: EvidenceSourceDoc): string {
  const ext = extensionOf(doc);
  if (ext === '.pdf') return '复印件（核对原件）';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff'].includes(ext)) return '电子数据截图';
  if (['.doc', '.docx', '.txt', '.md', '.rtf'].includes(ext)) return '电子文档打印件';
  if (['.xls', '.xlsx', '.csv'].includes(ext)) return '电子数据打印件';
  return '复印件';
}

/** 证据名称：去掉扩展名、登记日期前缀与「证据N_」前缀，其余下划线转空格。 */
export function evidenceName(doc: EvidenceSourceDoc): string {
  const raw = String(doc.fileName || '').trim();
  const stem = raw.replace(/\.(pdf|docx?|txt|md|rtf|png|jpe?g|webp|gif|bmp|tiff?|xlsx?|csv)$/i, '');
  const cleaned = stem
    .replace(/^\d{8}[_\-\s]*/, '')
    .replace(/^证据\s*\d+[_\-\s]*/, '')
    .replace(/_+/g, ' ')
    .trim();
  return cleaned || String(doc.docType || '').trim() || raw || '未命名证据';
}

/** 页数：登记值必须为正整数，否则按 1 页占位（不伪造页数）。 */
export function evidencePageCount(doc: EvidenceSourceDoc): number {
  return normalizePageCount(doc.pageCount);
}

export function explicitPageCount(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function normalizePageCount(value: number | string | undefined): number {
  return explicitPageCount(value) ?? 1;
}

/** 证明目的归一：合法摘要直接用，机械文案或空值给出明确的律师占位。 */
export function normalizePurposeText(raw?: string, fileName?: string): string {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return PURPOSE_PLACEHOLDER;
  if (MECHANICAL_PURPOSE_TEXTS.has(text)) return PURPOSE_PLACEHOLDER;
  if (text.includes('待填写证明目的')) return PURPOSE_PLACEHOLDER;
  if (fileName && text === fileName.trim()) return PURPOSE_PLACEHOLDER;
  if (MECHANICAL_SUMMARY_PATTERN.test(text)) return PURPOSE_PLACEHOLDER;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** 证明目的：取案件材料摘要（登记时的 summary）或明确占位。 */
export function evidencePurpose(doc: EvidenceSourceDoc): string {
  return normalizePurposeText(doc.summary, doc.fileName);
}

/** 单份材料转成证据目录条目；position 从 0 开始，编号为「证据(position+1)」。 */
export function toEvidenceListEntry(doc: EvidenceSourceDoc, position: number): EvidenceListEntry {
  return {
    indexLabel: `证据${position + 1}`,
    name: evidenceName(doc),
    source: evidencePartySource(doc),
    sourceForm: evidenceSourceForm(doc),
    pageCount: evidencePageCount(doc),
    purpose: evidencePurpose(doc),
    relPath: normalizeSlashes(doc.relPath || ''),
    ...(doc.id ? { docId: doc.id } : {})
  };
}

/** 按 SKILL.md 排序惯例编排并统一编号；同阶段保持传入顺序（登记顺序）稳定。 */
export function buildEvidenceListEntries(docs: readonly EvidenceSourceDoc[]): EvidenceListEntry[] {
  const ranked = docs.map((doc, position) => ({ doc, position, stage: classifyEvidenceStage(doc) }));
  ranked.sort((left, right) => left.stage.order - right.stage.order || left.position - right.position);
  return ranked.map(({ doc }, index) => toEvidenceListEntry(doc, index));
}

function isPartySource(value: unknown): value is EvidencePartySource {
  return typeof value === 'string' && (PARTY_SOURCE_LABELS as string[]).includes(value);
}

/** 归一调用方传入的单条目录（对话工具或前端手工条目），补齐编号/来源/页数/证明目的。 */
export function normalizeEvidenceListEntry(entry: EvidenceListEntryInput, position: number): EvidenceListEntry {
  const name = String(entry.name || '').trim() || '未命名证据';
  return {
    indexLabel: String(entry.indexLabel || '').trim() || `证据${position + 1}`,
    name,
    source: isPartySource(entry.source) ? entry.source : '我方',
    sourceForm: String(entry.sourceForm || '').trim() || '复印件（核对原件）',
    pageCount: normalizePageCount(entry.pageCount),
    purpose: normalizePurposeText(entry.purpose, name),
    relPath: normalizeSlashes(entry.relPath || ''),
    ...((entry.docId ?? entry.documentId) ? { docId: entry.docId ?? entry.documentId } : {})
  };
}

/** 批量归一；DOCX 生成器与导出路由共用，保证两条入口规则一致。 */
export function normalizeEvidenceListEntries(entries: readonly EvidenceListEntryInput[]): EvidenceListEntry[] {
  return entries.map((entry, position) => normalizeEvidenceListEntry(entry, position));
}

/** DOCX/预览中的「来源及形式」单元格，如「我方｜复印件（核对原件）」。 */
export function formatEvidenceSource(entry: Pick<EvidenceListEntry, 'source' | 'sourceForm'>): string {
  return `${entry.source}｜${entry.sourceForm}`;
}
