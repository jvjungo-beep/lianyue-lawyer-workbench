import type {
  CaseProfile,
  RetainerProfileSyncChange,
  RetainerProfileSyncField,
  RetainerRemovedParty
} from '@litigation/shared';
import { parseParties } from './caseProfileAutoSave';

export const RETAINER_PROFILE_SYNC_FIELD_LABELS: Record<RetainerProfileSyncField, string> = {
  ourParties: '我方当事人',
  opponentParties: '对方当事人',
  thirdParties: '第三人',
  attorney: '承办律师',
  stage: '代理阶段',
  court: '办案机关',
  causeOfAction: '案由',
  ourPosition: '我方诉讼地位',
  businessCategory: '业务类别'
};

export interface RetainerProfileSyncFormInput {
  ourPartyName: string;
  oppPartyName: string;
  attorney: string;
  court: string;
  stage: string;
}

export interface RetainerProfileSyncDiff {
  fields: RetainerProfileSyncField[];
  patch: Partial<Pick<CaseProfile, RetainerProfileSyncField>>;
  changes: RetainerProfileSyncChange[];
  removedParties: RetainerRemovedParty[];
}

function samePartyList(left: CaseProfile['ourParties'], right: CaseProfile['ourParties']): boolean {
  const normalize = (list: CaseProfile['ourParties']) => list.map((party) => ({
    name: party.name,
    aliases: party.aliases || [],
    roleLabel: party.roleLabel || ''
  }));
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

function removedPartiesFor(
  current: CaseProfile['ourParties'],
  next: CaseProfile['ourParties'],
  field: 'ourParties' | 'opponentParties'
): RetainerRemovedParty[] {
  const nextNames = new Set(next.map((party) => party.name));
  return current.filter((party) => !nextNames.has(party.name)).map((party) => ({ field, name: party.name }));
}

/** 只计算确实变化且本次表单可提供的档案字段；未勾选或未变化的字段绝不进入 patch。 */
export function buildRetainerProfileSyncDiff(
  profile: CaseProfile | undefined,
  input: RetainerProfileSyncFormInput
): RetainerProfileSyncDiff {
  const fields: RetainerProfileSyncField[] = [];
  const patch: Partial<Pick<CaseProfile, RetainerProfileSyncField>> = {};
  const changes: RetainerProfileSyncChange[] = [];
  const removedParties: RetainerRemovedParty[] = [];
  if (!profile) return { fields, patch, changes, removedParties };
  const push = (field: RetainerProfileSyncField, before: unknown, after: unknown) => {
    fields.push(field);
    Object.assign(patch, { [field]: after });
    changes.push({ field, label: RETAINER_PROFILE_SYNC_FIELD_LABELS[field], before, after });
  };
  const ourParties = parseParties(input.ourPartyName, profile.ourParties);
  if (!samePartyList(profile.ourParties, ourParties)) {
    push('ourParties', profile.ourParties, ourParties);
    removedParties.push(...removedPartiesFor(profile.ourParties, ourParties, 'ourParties'));
  }
  const opponentParties = parseParties(input.oppPartyName, profile.opponentParties);
  if (!samePartyList(profile.opponentParties, opponentParties)) {
    push('opponentParties', profile.opponentParties, opponentParties);
    removedParties.push(...removedPartiesFor(profile.opponentParties, opponentParties, 'opponentParties'));
  }
  const attorney = input.attorney.trim();
  if ((profile.attorney || '') !== attorney) push('attorney', profile.attorney || '', attorney);
  const court = input.court.trim();
  if ((profile.court || '') !== court) push('court', profile.court || '', court);
  const stage = input.stage.trim() || profile.stage;
  if ((profile.stage || '') !== stage) push('stage', profile.stage || '', stage);
  return { fields, patch, changes, removedParties };
}

export function pickRetainerProfileSyncFields(
  diff: RetainerProfileSyncDiff,
  selected: ReadonlySet<RetainerProfileSyncField>
): RetainerProfileSyncDiff {
  const fields = diff.fields.filter((field) => selected.has(field));
  const patch: Partial<Pick<CaseProfile, RetainerProfileSyncField>> = {};
  for (const field of fields) Object.assign(patch, { [field]: diff.patch[field] });
  const changes = diff.changes.filter((change) => fields.includes(change.field));
  const removedParties = diff.removedParties.filter((item) => fields.includes(item.field));
  return { fields, patch, changes, removedParties };
}

export function retainerPartyRemovalSignature(items: RetainerRemovedParty[]): string {
  return items.map((item) => `${item.field}:${item.name}`).sort().join('|');
}

export function describeRetainerProfileSyncValue(value: unknown): string {
  if (Array.isArray(value)) {
    const names = value.map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object' && 'name' in item) return String((item as { name?: unknown }).name || '');
      return '';
    }).filter(Boolean);
    return names.length ? names.join('、') : '（空）';
  }
  if (value === undefined || value === null || value === '') return '（空）';
  return String(value);
}
