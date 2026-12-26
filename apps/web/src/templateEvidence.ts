import { DRAFTING_PARTY_ROLES, draftingWholePartyRole } from '@litigation/shared';

export type Source = { name: string; text: string; docId?: string };
export type Hit = { index: number; value: string; quote: string; location: string; source: number };
export const TEMPLATE_PARTY_ROLES = DRAFTING_PARTY_ROLES;
const roleNames = [...TEMPLATE_PARTY_ROLES].sort((a, b) => b.length - a.length).join('|');
const adjacentRole = new RegExp('(?:^|[\\s，,。；;、：:]|】(?:及|与|和)?)(' + roleNames + ')\\s*[：:]\\s*$');
export function roleAt(line: string) {
  return new RegExp('^(' + roleNames + ')\\s*[：:]\\s*【').exec(line)?.[1] || '';
}

/** Identify the role label immediately before this placeholder, never a signature/caption role. */
export function roleBefore(line: string, offset: number) {
  const before = line.slice(0, offset);
  return adjacentRole.exec(before)?.[1] || '';
}

export function canUseWholePartyLine(line: string) {
  return !!draftingWholePartyRole(line);
}

/** 按实际填入方式记忆。整段身份借用姓名栏的序号，不能作为单栏值复用。 */
export function confirmedFieldKey(
  fields: { row: number; reuseKey: string }[],
  index: number,
  parties: Record<number, string[]>,
) {
  const { row, reuseKey } = fields[index];
  if (parties[row] || !reuseKey) return '';
  return fields.filter((f) => f.reuseKey === reuseKey).length === 1 ? reuseKey : '';
}

export function rank(name: string, file: string) {
  const patterns = [
    /起诉状|受理通知|传票|身份证|营业执照/,
    /保全/.test(name)
      ? /保单|担保|财产|账户|查控|银行/
      : /撤回|撤诉/.test(name)
        ? /和解|收款|履行|调解|回单/
        : /执行/.test(name)
          ? /判决|裁定|生效|执行/
          : /合同|通知|裁定|判决/,
  ];
  return patterns.filter((p) => p.test(file)).length;
}
export function evidence(raw: string, src: Source[], labels: string[]) {
  const data = JSON.parse(
    raw
      .trim()
      .replace(/^\x60\x60\x60(?:json)?/i, '')
      .replace(/\x60\x60\x60$/, ''),
  );
  if (!Array.isArray(data)) throw Error('模型未返回字段清单，请重试');
  const hits: Hit[] = [];
  for (const r of data.slice(0, 600)) {
    if (!r || !Number.isInteger(r.index) || !Number.isInteger(r.source) || !src[r.source] || !labels[r.index])
      continue;
    if (/^(年|月|日)$|期限|担保|保全财产|理由|请求事项|签名|日期/.test(labels[r.index])) continue;
    if (typeof r.quote !== 'string' || typeof r.value !== 'string') continue;
    const q = r.quote.trim(),
      v = r.value.trim(),
      s = src[r.source];
    if (!v || v.length > 1500 || !q.includes(v) || q.length > 2000 || q.includes('〔第 ')) continue;
    const where = s.text.indexOf(q);
    if (where < 0) continue;
    const page = s.text
      .slice(0, where)
      .match(/〔第 \d+ 页〕/g)
      ?.at(-1);
    hits.push({
      index: r.index,
      source: r.source,
      value: v,
      quote: q,
      location: s.name + (s.text.indexOf(q, where + 1) >= 0 ? ' · 多处匹配' : page || ' · 手填或无页码'),
    });
  }
  return hits;
}
export function grouped(hits: Hit[]) {
  return hits.map((h) => ({ ...h, conflict: hits.some((a) => a.index === h.index && a.value !== h.value) }));
}

export function evidenceMaterialKey(sources: Source[]): string {
  return JSON.stringify(sources.map(({ name, text, docId }) => ({ name, text, docId: docId || '' })));
}

export function isEvidencePanelDirty({
  manual = '',
  materials = [],
  sources = [],
  candidateCount = 0,
  reason = '',
}: {
  manual?: string;
  materials?: readonly { autoListed?: boolean; selected?: boolean; classified?: boolean }[];
  sources?: readonly unknown[];
  candidateCount?: number;
  reason?: string;
}): boolean {
  return Boolean(
    manual.trim() ||
      sources.length ||
      candidateCount > 0 ||
      reason ||
      materials.some((material) => !material.autoListed || material.selected || material.classified),
  );
}

export type EvidenceReviewState = {
  /** Caller-computed identity of the actual selected material contents, not just their count. */
  materialKey: string;
  sources: Source[];
  hits: Hit[];
  picks: number[];
  reason: string;
  picksRevision: number;
  styleKey?: string;
};
export type EvidenceReviewAction =
  | { type: 'materials/changed'; materialKey: string; sources: Source[] }
  | { type: 'extract/succeeded'; materialKey: string; hits: Hit[] }
  | { type: 'extract/failed' }
  | { type: 'picks/changed'; picks: number[] }
  | { type: 'styles/changed'; styleKey: string }
  | { type: 'reason/succeeded'; materialKey: string; picksRevision: number; styleKey?: string; reason: string }
  | { type: 'reason/failed' };

/** Commit only successful, still-current results; a successful empty hit list deliberately clears old hits. */
export function evidenceReviewReducer(
  state: EvidenceReviewState,
  action: EvidenceReviewAction,
): EvidenceReviewState {
  switch (action.type) {
    case 'materials/changed':
      if (action.materialKey === state.materialKey) return state;
      return {
        ...state,
        materialKey: action.materialKey,
        sources: action.sources,
        hits: [],
        picks: [],
        reason: '',
        picksRevision: (state.picksRevision ?? 0) + 1,
      };
    case 'extract/succeeded':
      if (action.materialKey !== state.materialKey) return state;
      return { ...state, hits: action.hits, picks: [], reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'picks/changed':
      return { ...state, picks: action.picks, reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'styles/changed':
      if (action.styleKey === (state.styleKey ?? '')) return state;
      return { ...state, styleKey: action.styleKey, reason: '', picksRevision: (state.picksRevision ?? 0) + 1 };
    case 'reason/succeeded':
      if (
        action.materialKey !== state.materialKey ||
        action.picksRevision !== state.picksRevision ||
        (action.styleKey ?? '') !== (state.styleKey ?? '')
      )
        return state;
      return { ...state, reason: action.reason };
    case 'extract/failed':
    case 'reason/failed':
      return state;
  }
}
