import { type RetainerProfile, invalidRetainerName, splitRetainerNames, resolveFilingFee, usableRetainerCaseNo, validRetainerStage } from '@litigation/shared';
import type {
  CaseBusinessCategory,
  CaseProfile,
  FilingDraft,
  LawyerProfile,
  RetainerGenerateResult
} from '@litigation/shared';

export type IntakePartyType = '' | 'individual' | 'organization';
export type IntakePartyRole = 'client' | 'opponent';

export interface IntakePartyMatch {
  role: IntakePartyRole;
  name: string;
  officialId: string;
  matchSource: string;
  matchEvidence: string;
}

export interface IntakeObservationBinding {
  fingerprint: string;
  runId: string;
  projectId: string;
}

export interface IntakeObservedParties {
  allMatched: boolean;
  clientMatch: 'matched' | '';
  clientReference: string;
  allocationReview?: string;
  sourceOriginator?: string;
  binding?: IntakeObservationBinding;
  parties: IntakePartyMatch[];
}

export interface IntakeOpenFormFacts extends Partial<IntakeObservationBinding> {
  message: string;
  formFacts?: Record<string, string>;
  disabledFields?: string[];
  routeSummary?: string;
  observedParties?: IntakeObservedParties;
}

export function intakePartyText(parties: CaseProfile['ourParties']): string {
  return parties.map((party) => party.name).join('、');
}

export function parseIntakePartyNames(value: string, original?: CaseProfile['ourParties']): string[] {
  // 展示文字不携带行边界。没有编辑时，机构名称中的顿号和分号仍属于原来的那一行。
  if (original && value.trim() === intakePartyText(original).trim()) {
    return original.map((party) => party.name.trim());
  }
  return splitRetainerNames(value);
}

export type IntakeProfile = RetainerProfile;

function attorneyNames(value = '') {
  return value.split(/[、,，;；\n]/).map((item) => item.trim()).filter(Boolean);
}

/** 只同步向导中有变动的字段。两个窗口已改成同一值时无需写入。 */
export function planIntakeProfileSync(base: IntakeProfile, latest: IntakeProfile,
  form: { court: string; attorney: string; ourPartyName: string; oppPartyName: string }) {
  const conflicts: string[] = [];
  const patch: Partial<IntakeProfile> = {};
  if ((base.businessCategory || 'civil') !== (latest.businessCategory || 'civil')) conflicts.push('业务类别');
  if (base.stage !== latest.stage) conflicts.push('阶段');
  if (base.causeOfAction !== latest.causeOfAction) conflicts.push('案由或罪名');
  if (base.caseNumber !== latest.caseNumber) conflicts.push('案号');

  function needsWrite(label: string, before: string, current: string, desired: string) {
    if (current === desired) return false;
    if (current === before) return true;
    conflicts.push(label);
    return false;
  }
  const court = form.court.trim();
  if (needsWrite('办案机关', base.court.trim(), latest.court.trim(), court)) patch.court = court;
  const lawyers = (value?: string) => attorneyNames(value).join('、');
  if (needsWrite('承办律师', lawyers(base.attorney), lawyers(latest.attorney), lawyers(form.attorney))) patch.attorney = form.attorney.trim();
  const names = (parties: CaseProfile['ourParties']) => JSON.stringify(parties.map((party) => party.name.trim()));
  for (const field of ['ourParties', 'opponentParties'] as const) {
    const clients = field === 'ourParties';
    const desired = parseIntakePartyNames(clients ? form.ourPartyName : form.oppPartyName, base[field]);
    const label = clients ? '委托方' : '对方当事人';
    if (!needsWrite(label, names(base[field]), names(latest[field]), JSON.stringify(desired))) continue;
    // 增减名单时，保留仍在名单内的同名当事人在最新资料中的别名与身份。
    const remaining = latest[field].map((party, index) => ({ party, original: base[field][index] }));
    patch[field] = desired.map((name) => {
      const index = remaining.findIndex(({ party }) => party.name.trim() === name);
      return index < 0 ? { name, aliases: [] } : remaining.splice(index, 1)[0].party;
    });
    // 此时两份名单的姓名与次序一致。只有将被更名或移除的原行会丢失另窗修改的身份资料。
    if (remaining.some(({ party, original }) => party.roleLabel !== original.roleLabel ||
      JSON.stringify(party.aliases) !== JSON.stringify(original.aliases))) {
      conflicts.push(label);
    }
  }
  return { conflicts, patch: conflicts.length ? {} : patch };
}

/** 保存期间表单又有编辑时，只把同案响应确认的本次改动记入下次比较基线。 */
export function confirmedIntakeProfilePatch(caseId: string, sent: Partial<IntakeProfile>, saved: IntakeProfile & { caseId: string }): Partial<IntakeProfile> {
  if (saved.caseId !== caseId) return {};
  const confirmed: Partial<IntakeProfile> = {};
  for (const field of ['court', 'attorney'] as const) {
    if (sent[field] !== undefined && sent[field] === saved[field]) confirmed[field] = saved[field];
  }
  const rows = (parties: CaseProfile['ourParties']) => JSON.stringify(parties.map(({ name, aliases, roleLabel }) => [name, aliases, roleLabel]));
  for (const field of ['ourParties', 'opponentParties'] as const) {
    if (sent[field] && rows(sent[field]) === rows(saved[field])) confirmed[field] = saved[field];
  }
  return confirmed;
}

export function intakeCaseError(input: {
  caseName: string;
  caseNumber?: string;
  clientNames?: string;
  category: CaseBusinessCategory;
  causeOfAction: string;
  stage: string;
  opponentNames: string;
}): string {
  if (!input.caseName.trim()) return '请填写案件名称';
  for (const value of [input.clientNames, input.opponentNames]) {
    if (value?.trim() && (!splitRetainerNames(value).length || splitRetainerNames(value).some((name) => invalidRetainerName(name)))) {
      return '当事人姓名含占位或不明确的分隔符，请核对后用顿号逐人分列';
    }
  }
  if (input.category === 'civil' || input.category === 'criminal') {
    if (input.caseNumber?.trim() && !usableRetainerCaseNo(input.caseNumber)) return '请核对完整案号，立案前可留空';
    if (input.stage.trim() && !validRetainerStage(input.stage, '342')) return '请逐项核对代理阶段，不能使用占位内容';
  }
  if ((input.category === 'civil' || input.category === 'criminal') && !input.causeOfAction.trim()) {
    return input.category === 'criminal' ? '刑事辩护必须先填写罪名' : '民事 / 商事诉讼必须先填写案由';
  }
  if (input.category === 'criminal' && !parseIntakePartyNames(input.opponentNames).length) return '刑事辩护必须先填写犯罪嫌疑人 / 被告人';
  if (input.category !== 'non_litigation' && !input.stage.trim()) return '请填写当前阶段；系统不再默认一审';
  return '';
}

export function intakeDocumentError(input: {
  category: CaseBusinessCategory;
  clientNames: string;
  opponentNames: string;
  causeOfAction: string;
  stage: string;
  partyType: IntakePartyType;
  lawyerCount: number;
  counselStart: string;
  counselEnd: string;
  counselTerm: string;
}): string {
  if (!input.lawyerCount) return '请勾选至少一名承办律师';
  const clients = parseIntakePartyNames(input.clientNames);
  if (!clients.length) return '请填写委托方 / 签约方';
  if (!input.stage.trim()) return '请先在第一步填写当前阶段，不使用默认一审';
  if (input.category === 'civil') {
    if (!parseIntakePartyNames(input.opponentNames).length) return '请填写对方当事人';
    if (!input.causeOfAction.trim()) return '民事委托手续必须先填写案由';
    if (!input.partyType) return '请选择民事主体类型，不默认个人或公司';
  }
  if (input.category === 'criminal') {
    if (clients.length !== 1) return '刑事签约方只能填写一人，请核对委托人身份';
    if (!parseIntakePartyNames(input.opponentNames).length) return '刑事委托手续必须填写犯罪嫌疑人 / 被告人';
    if (!input.causeOfAction.trim()) return '刑事委托手续必须填写罪名';
  }
  if (input.category === 'retainer' && (!input.counselStart || !input.counselEnd || !input.counselTerm.trim())) {
    return '常年法律顾问必须填写服务起止日期和顾问期限';
  }
  if (input.category === 'retainer' && input.counselEnd < input.counselStart) {
    return '顾问服务结束日不得早于开始日';
  }
  return '';
}

export function intakeFeeError(input: {
  feeMode: 'fixed' | 'risk';
  feeAmount: string;
  upfrontFee: string;
  riskRate: string;
}): string {
  try {
    const fee = resolveFilingFee(input);
    return fee.feeDesc ? '' : input.feeMode === 'risk' ? '半风险收费必须填写前期金额与执行回款比例' : '请填写固定收费金额';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** 恢复名册时只允许唯一精确匹配；重名、未匹配、重复或超额都报错，不回落默认、不截断。 */
export function resolveSelectedLawyerIds(attorney: string, lawyers: LawyerProfile[]): string[] {
  const names = attorneyNames(attorney);
  const whole = attorney.trim();
  // 案件只存姓名串。整串本身也是单条档案时，不能直接改选拆分后的另一组 ID。
  if (whole && whole !== names[0] && lawyers.some((lawyer) => lawyer.name === whole)) {
    throw new Error('承办律师姓名含分隔符，无法唯一确认原档案，请重新勾选');
  }
  if (!names.length) {
    const defaults = lawyers.filter((lawyer) => lawyer.isDefault);
    if (defaults.length > 1) throw new Error('名册存在多个默认律师，请先修正默认设置');
    return defaults.map((lawyer) => lawyer.id);
  }
  if (names.length > 2) throw new Error('恢复的承办律师超过两名，请人工核对，系统不会截断');
  const ids: string[] = [];
  for (const name of names) {
    const matches = lawyers.filter((lawyer) => lawyer.name === name);
    if (matches.length !== 1) throw new Error(`承办律师“${name}”在名册中的唯一精确匹配数为 ${matches.length}，请人工核对`);
    if (ids.includes(matches[0].id)) throw new Error(`承办律师“${name}”重复，请人工核对`);
    ids.push(matches[0].id);
  }
  return ids;
}

/** 仅比较参与出件的律师资料，按勾选顺序保留缺失位置，不依赖名册排序。 */
export function selectedRetainerLawyers(ids: string[], roster: LawyerProfile[]) {
  return ids.map((id) => {
    const row = roster.find((lawyer) => lawyer.id === id);
    return row && { id, name: row.name, title: row.title, phone: row.phone };
  });
}

export function retainerSelectionMatches(selected: ReturnType<typeof selectedRetainerLawyers>, roster: LawyerProfile[]): boolean {
  return selected.every((lawyer) => {
    if (!lawyer) return false;
    const latest = roster.find((row) => row.id === lawyer.id);
    return latest?.name === lawyer.name && latest.title === lawyer.title && latest.phone === lawyer.phone;
  });
}

export function defaultRetainerTargetDir(caseRoot: string): string {
  const root = caseRoot.trim().replace(/[\\/]+$/, '');
  return root ? `${root}/01_基础信息与代理手续/01_委托合同与授权委托书` : '';
}

/** 点击主按钮即构成对当前显示目录的确认；空值只回落到本案默认目录。 */
export function confirmedSaveTarget(caseRoot: string, displayedTarget: string): string {
  const target = displayedTarget.trim() || defaultRetainerTargetDir(caseRoot);
  if (!target) throw new Error('缺少本案目录，无法确认文书保存位置');
  return target;
}

function joinPath(left: string, right: string): string {
  if (!left) return right;
  if (!right) return left;
  return `${left.replace(/[\\/]+$/, '')}/${right.replace(/^[\\/]+/, '')}`;
}

export function generatedDirectory(caseRoot: string, result: RetainerGenerateResult): string {
  const batch = result.batchDirRelPath.trim();
  if (!batch) return caseRoot;
  return batch.startsWith('/') ? batch : joinPath(caseRoot, batch);
}

export function generatedFilePath(
  caseRoot: string,
  result: RetainerGenerateResult,
  file: RetainerGenerateResult['files'][number]
): string {
  return file.relPath ? joinPath(caseRoot, file.relPath) : joinPath(generatedDirectory(caseRoot, result), file.fileName);
}

/** 固定键顺序由调用方构造；任一文书输入、律师或目录改变都会得到不同指纹。 */
export function generationInputFingerprint(input: unknown): string {
  return JSON.stringify(input);
}

export function currentGenerationResult<T>(
  result: T | null,
  generatedFingerprint: string,
  currentFingerprint: string
): T | null {
  return result && generatedFingerprint && generatedFingerprint === currentFingerprint ? result : null;
}

export function buildConflictEvidence(input: {
  checkedParties: string[];
  resultText?: string;
}, checkedDate: string): string {
  const parties = [...new Set(input.checkedParties.map((name) => name.trim()).filter(Boolean))];
  if (!parties.length || !checkedDate.trim()) return '';
  return [
    `利冲检索对象（实际回读 ${parties.length} 人）：${parties.join('、')}`,
    `核对日期：${checkedDate.trim()}`,
    `实际返回结果：${input.resultText?.trim() || '接口成功，但未提供结果原文'}`
  ].join('\n');
}

export function buildDuplicateEvidence(input: {
  caseName: string;
  total?: number;
  records: Array<{ caseId: string; caseName: string }>;
}, checkedDate: string): string {
  if (!input.caseName.trim() || !checkedDate.trim()) return '';
  const lines = [
    `查重对象：${input.caseName.trim()}`,
    `核对日期：${checkedDate.trim()}`,
    `实际返回记录：${input.records.length} 条；接口报告总数：${input.total ?? input.records.length} 条`
  ];
  if (input.records.length) {
    lines.push(`返回项目：${input.records.map((record) => `${record.caseName}（${record.caseId}）`).join('；')}`);
  }
  lines.push('以上仅为真实返回事实；是否重复由承办律师另行勾选结论。');
  return lines.join('\n');
}

/** 仅真实结果明确写明无另行分配时自动填；合办人员或不确定描述仍留人工核对。 */
export function automaticAllocationReview(value: string | undefined): string {
  const text = value?.trim() || '';
  return /^(?:无|未)(?:另行分配|合办人员|其他合办人员|其他合办)[。；;]?$/.test(text) ? text : '';
}

export function observedPartyDefaults(observed: IntakeObservedParties): {
  clientMatch: '' | 'matched';
  clientReference: string;
  allocationReview: string;
  sourceOriginator?: string;
} {
  return {
    clientMatch: observed.allMatched ? 'matched' : '',
    clientReference: observed.clientReference.trim(),
    allocationReview: automaticAllocationReview(observed.allocationReview),
    sourceOriginator: observed.sourceOriginator === undefined ? undefined : observed.sourceOriginator.trim()
  };
}

/** 同一角色、同一姓名只有一条真实回读时才附带档案 ID，重名不猜。 */
export function attachPartyMatches<T extends { name: string; aliases: string[] }>(
  clients: T[],
  opponents: T[],
  matches: IntakePartyMatch[]
): {
  clients: Array<T & { officialId?: string; matchSource?: string; matchEvidence?: string }>;
  opponents: Array<T & { officialId?: string; matchSource?: string; matchEvidence?: string }>;
} {
  const attach = (party: T, role: IntakePartyRole): T & { officialId?: string; matchSource?: string; matchEvidence?: string } => {
    const found = matches.filter((match) => match.role === role && match.name === party.name);
    if (found.length !== 1) return party;
    return { ...party, officialId: found[0].officialId, matchSource: found[0].matchSource, matchEvidence: found[0].matchEvidence };
  };
  return { clients: clients.map((party) => attach(party, 'client')), opponents: opponents.map((party) => attach(party, 'opponent')) };
}

type DraftPartyWithMatch = FilingDraft['clients'][number] & { officialId?: unknown; matchSource?: unknown; matchEvidence?: unknown };

export function restorePartyMatches(draft: FilingDraft): IntakePartyMatch[] {
  const restore = (parties: DraftPartyWithMatch[], role: IntakePartyRole): IntakePartyMatch[] => parties.flatMap((party) => {
    const officialId = typeof party.officialId === 'string' ? party.officialId : '';
    const matchSource = typeof party.matchSource === 'string' ? party.matchSource : '';
    const matchEvidence = typeof party.matchEvidence === 'string' ? party.matchEvidence : '';
    return officialId || matchSource || matchEvidence ? [{ role, name: party.name, officialId, matchSource, matchEvidence }] : [];
  });
  return [...restore(draft.clients as DraftPartyWithMatch[], 'client'), ...restore(draft.opponents as DraftPartyWithMatch[], 'opponent')];
}

export function legalAidEvidenceFromOpenForm(facts: {
  message?: string;
  disabledFields?: string[];
}, forceDisabled = false): string {
  const disabled = forceDisabled || Boolean(facts.disabledFields?.includes('是否法援'));
  const message = facts.message?.trim() || '';
  if (!disabled || !message) return '';
  return `真实表单提示（只读回读）：${message}`;
}

export function oneTimeConditionFromDraft(draft: FilingDraft): string {
  return draft.paymentMethod === 'one_time' && draft.feePlans.length === 1 ? draft.feePlans[0].condition : '';
}

export function manualPartyMatchError(
  clients: Array<{ name: string }>,
  opponents: Array<{ name: string }>,
  matches: IntakePartyMatch[]
): string {
  const groups: Array<{ role: IntakePartyRole; label: string; list: Array<{ name: string }> }> = [
    { role: 'client', label: '委托方', list: clients }, { role: 'opponent', label: '对方', list: opponents }
  ];
  for (const group of groups) {
    if (new Set(group.list.map((party) => party.name)).size !== group.list.length) return `${group.label}存在重复姓名，无法逐人绑定官方 ID，请人工核对`;
    for (const party of group.list) {
      const found = matches.filter((match) => match.role === group.role && match.name === party.name);
      if (found.length !== 1) return `${group.label}“${party.name}”需要独立的真实来源、官方 ID 和匹配证明`;
      const match = found[0];
      if (!match.matchSource.trim() || !match.officialId.trim() || !match.matchEvidence.trim()) {
        return `${group.label}“${party.name}”的真实来源、官方 ID、匹配证明均为必填`;
      }
      if (!match.matchEvidence.includes(party.name) || !match.matchEvidence.includes(match.officialId)) {
        return `${group.label}“${party.name}”的证明必须同时写明该姓名和官方 ID，不能使用全局依据代替`;
      }
    }
  }
  return '';
}

export function manualPartyReference(matches: IntakePartyMatch[]): string {
  return matches.map((match) => `${match.role === 'client' ? '委托方' : '对方'}${match.name}；来源=${match.matchSource.trim()}；officialId=${match.officialId.trim()}；${match.matchEvidence.trim()}`).join('\n');
}

/** 缺当前指纹/runId/projectId 绑定、真实表单事实、逐人匹配或审批链，都不生成最终摘要。 */
export function buildFinalFormSummary(facts: IntakeOpenFormFacts): string {
  const observed = facts.observedParties;
  const binding = observed?.binding;
  if (!facts.message.trim() || !facts.routeSummary?.trim() || !observed?.allMatched || !observed.clientReference.trim() || !observed.parties.length) return '';
  if (!binding?.fingerprint || !binding.runId || !binding.projectId || !facts.formFacts
    || facts.fingerprint !== binding.fingerprint || facts.runId !== binding.runId || facts.projectId !== binding.projectId) return '';
  if (!facts.formFacts.casebrief?.trim() || !facts.formFacts.acceptDate?.trim()) return '';
  if (observed.parties.some((party) => !party.name.trim() || !party.officialId.trim() || !party.matchSource.trim() || !party.matchEvidence.trim()
    || !party.matchEvidence.includes(party.name) || !party.matchEvidence.includes(party.officialId)
    || !party.matchEvidence.includes(binding.fingerprint) || !party.matchEvidence.includes(binding.runId) || !party.matchEvidence.includes(binding.projectId))) return '';
  return [
    '最终表单真实回读摘要',
    `绑定：fingerprint=${binding.fingerprint}；runId=${binding.runId}；projectId=${binding.projectId}`,
    `表单：${facts.message.trim()}`,
    `表单事实：${JSON.stringify(facts.formFacts)}`,
    `当事人：全部唯一匹配；${observed.parties.map((party) => `${party.role === 'client' ? '委托方' : '对方'}${party.name}（档案 ${party.officialId}；来源 ${party.matchSource}；${party.matchEvidence}）`).join('；')}`,
    `客户档案：${observed.clientReference.trim()}`,
    `审批链：${facts.routeSummary.trim()}`
  ].join('\n');
}
