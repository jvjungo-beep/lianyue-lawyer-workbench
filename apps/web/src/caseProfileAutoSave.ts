import { splitRetainerNames, type CaseProfile, type PartyInfo, type PartyPosition } from '@litigation/shared';

export const PROFILE_EDITABLE_FIELDS = [
  'caseName', 'caseNumber', 'court', 'closedDate', 'causeOfAction', 'stage',
  'attorney', 'ourPosition', 'ourParties', 'opponentParties', 'notes'
] as const;

export type ProfileEditableField = typeof PROFILE_EDITABLE_FIELDS[number];
export type PartyTextField = 'ourParties' | 'opponentParties';

export interface CaseProfileDraft {
  caseName: string;
  caseNumber: string;
  court: string;
  closedDate: string;
  causeOfAction: string;
  stage: string;
  attorney: string;
  ourPosition: PartyPosition;
  ourParties: string;
  opponentParties: string;
  notes: string;
}

export function partyText(profile: CaseProfile, key: PartyTextField): string {
  return profile[key].map((party) => party.name).join('、');
}

export function parseParties(value: string, current: PartyInfo[]): PartyInfo[] {
  // 顿号串不能无损表达同名人和机构内部的顿号。撤销编辑时以原结构为准。
  if (value.trim() === current.map(party => party.name).join('、').trim()) return current;

  const parts = splitRetainerNames(value, /、/);
  const remaining = current.map(party => ({ party, parts: splitRetainerNames(party.name, /、/) }))
    .sort((a, b) => b.parts.length - a.parts.length);
  const next: PartyInfo[] = [];
  for (let i = 0; i < parts.length;) {
    // 已登记的完整名称优先。同名按原顺序各用一次，新人不继承别名或角色。
    const index = remaining.findIndex(row => row.parts.length && row.parts.every((part, j) => part === parts[i + j]));
    if (index < 0) {
      next.push({ name: parts[i++], aliases: [] });
    } else {
      const [matched] = remaining.splice(index, 1);
      next.push(matched.party);
      i += matched.parts.length;
    }
  }
  return next;
}

export function removedPartyNamesFromPatch(
  profile: CaseProfile,
  patch: Partial<CaseProfile>
): Array<{ field: PartyTextField; name: string }> {
  const removed: Array<{ field: PartyTextField; name: string }> = [];
  for (const field of ['ourParties', 'opponentParties'] as const) {
    const next = patch[field];
    if (!Array.isArray(next)) continue;
    const nextNames = new Set(next.map((party) => party.name.trim()).filter(Boolean));
    for (const party of profile[field] || []) {
      if (!nextNames.has(party.name.trim())) removed.push({ field, name: party.name });
    }
  }
  return removed;
}

export function makeCaseProfileDraft(profile: CaseProfile): CaseProfileDraft {
  return {
    caseName: profile.caseName,
    caseNumber: profile.caseNumber,
    court: profile.court,
    closedDate: profile.closedDate || '',
    causeOfAction: profile.causeOfAction,
    stage: profile.stage,
    attorney: profile.attorney || '',
    ourPosition: profile.ourPosition || 'plaintiff',
    ourParties: partyText(profile, 'ourParties'),
    opponentParties: partyText(profile, 'opponentParties'),
    notes: profile.notes || ''
  };
}

function fieldValue(field: ProfileEditableField, draft: CaseProfileDraft, profile: CaseProfile): unknown {
  switch (field) {
    case 'caseName': return draft.caseName.trim();
    case 'caseNumber': return draft.caseNumber.trim();
    case 'court': return draft.court.trim();
    case 'causeOfAction': return draft.causeOfAction.trim();
    case 'stage': return draft.stage.trim() || profile.stage;
    case 'attorney': return draft.attorney.trim();
    case 'closedDate': return draft.closedDate;
    case 'ourPosition': return draft.ourPosition;
    case 'ourParties': return parseParties(draft.ourParties, profile.ourParties);
    case 'opponentParties': return parseParties(draft.opponentParties, profile.opponentParties);
    case 'notes': return draft.notes;
  }
}

function profileFieldValue(field: ProfileEditableField, profile: CaseProfile): unknown {
  switch (field) {
    case 'caseName': return profile.caseName;
    case 'caseNumber': return profile.caseNumber;
    case 'court': return profile.court;
    case 'causeOfAction': return profile.causeOfAction;
    case 'stage': return profile.stage;
    case 'attorney': return profile.attorney || '';
    case 'closedDate': return profile.closedDate || '';
    case 'ourPosition': return profile.ourPosition || 'plaintiff';
    case 'ourParties': return profile.ourParties;
    case 'opponentParties': return profile.opponentParties;
    case 'notes': return profile.notes || '';
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function isProfileFieldDirty(field: ProfileEditableField, draft: CaseProfileDraft, profile: CaseProfile): boolean {
  return !sameValue(fieldValue(field, draft, profile), profileFieldValue(field, profile));
}

/** 仅生成显式请求且确实不同于服务端基线的字段，避免每次保存整份 profile。 */
export function buildProfilePatch(
  fields: Iterable<ProfileEditableField>,
  draft: CaseProfileDraft,
  profile: CaseProfile
): Partial<CaseProfile> {
  const patch: Partial<CaseProfile> = {};
  for (const field of new Set(fields)) {
    if (!isProfileFieldDirty(field, draft, profile)) continue;
    Object.assign(patch, { [field]: fieldValue(field, draft, profile) });
  }
  return patch;
}

/** 外部 profile 更新只刷新非脏字段，正在输入或保存失败的内容必须保留。 */
export function mergeProfileIntoDraft(
  profile: CaseProfile,
  current: CaseProfileDraft,
  dirtyFields: ReadonlySet<ProfileEditableField>
): CaseProfileDraft {
  const fresh = makeCaseProfileDraft(profile);
  for (const field of dirtyFields) fresh[field] = current[field] as never;
  return fresh;
}

export interface AutoSaveRequestToken {
  caseId: string;
  sequence: number;
}

/** 单调请求序号 + 当前案件守卫；旧响应和切案后的响应均不得更新新页面。 */
export class AutoSaveRequestGuard {
  private sequence = 0;
  private currentCaseId = '';

  activateCase(caseId: string): void {
    this.currentCaseId = caseId;
    this.sequence += 1;
  }

  begin(caseId: string): AutoSaveRequestToken {
    this.sequence += 1;
    return { caseId, sequence: this.sequence };
  }

  isCurrent(token: AutoSaveRequestToken): boolean {
    return token.caseId === this.currentCaseId && token.sequence === this.sequence;
  }

  invalidate(): void {
    this.currentCaseId = '';
    this.sequence += 1;
  }
}
