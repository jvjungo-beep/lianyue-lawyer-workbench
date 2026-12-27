export function balance(total: string, paid: string) {
  function cents(input: string) {
    const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(input.trim());
    return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : NaN;
  }
  const n = cents(total) - cents(paid);
  return n >= 0 ? (n / 100).toFixed(2) : null;
}
export type Suggestion = { base: string; from: number; to: number; text: string };
export const LETTER_BODY_LIMIT = 50000;
export function letterSuggestionIssue({ base, from, to, text }: Suggestion) {
  const length = base.length - (to - from) + text.length;
  return length > LETTER_BODY_LIMIT
    ? '接受后正文共 ' + length + ' 字，上限为 ' + LETTER_BODY_LIMIT + ' 字，超出 ' +
      (length - LETTER_BODY_LIMIT) + ' 字。请调整要求后重新获取建议。'
    : '';
}
export function applySuggestion(current: string, p: Suggestion) {
  if (current !== p.base || p.from < 0 || p.to > current.length || p.from >= p.to)
    throw Error('原文已变，请重新选择');
  return current.slice(0, p.from) + p.text + current.slice(p.to);
}
function includesFigure(text: string, value: string) {
  if (!value) return false;
  const digits = value.match(/^[0-9０-９]+/)?.[0];
  for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + 1)) {
    const before = text.slice(Math.max(0, i - 5), i);
    const after = text.slice(i + value.length, i + value.length + 5);
    if (digits && /[0-9０-９][.．]?$/.test(before)) continue;
    // 千分组只比较连续整数部分，单位不算数字，小数后的逗号也不构成分组。
    if (digits?.length === 3 && /(?:^|[^0-9０-９.．])[0-9０-９]{1,3}[,，]$/.test(before)) continue;
    if (digits === value && /^[,，][0-9０-９]{3}(?![0-9０-９])/.test(after)) continue;
    if (/[0-9０-９]$/.test(value) && /^[.．]?[0-9０-９]/.test(after)) continue;
    return true;
  }
  return false;
}
export function reviewIssues(text: string, sender: string, recipient: string, amount: string, term: string) {
  return ([
    [sender && text.includes(sender), '委托人'],
    [recipient && text.includes(recipient), '收函人'],
    [includesFigure(text, amount), '金额'],
    [includesFigure(text, term), '期限'],
  ] as const)
    .filter(([found]) => !found)
    .map(([, k]) => k);
}
export function protectedAfterEdit(before: string, after: string, prior: string[]) {
  const old = before.split('\n');
  const protectedSet = new Set(prior);
  return [
    ...new Set(after.split('\n').filter((line, i) => line && (protectedSet.has(line) || old[i] !== line))),
  ];
}
export function mergeLines(base: string, next: string, locked: string[]) {
  if (!locked.length) return next;
  const old = base.split('\n'),
    lines = next.split('\n');
  if (old.length !== lines.length) throw Error('建议改变了段落结构，为保护手改内容，请改用选段反馈。');
  const protectedSet = new Set(locked);
  return old.map((line, i) => (protectedSet.has(line) ? line : lines[i])).join('\n');
}
export const LETTER_FACT_LIMIT = 30000;
export function letterFactIssue(facts: string) {
  return facts.length > LETTER_FACT_LIMIT
    ? '事实与依据共 ' + facts.length + ' 字，最多 ' + LETTER_FACT_LIMIT + ' 字。请缩短后再保存。'
    : '';
}
export const blankLetter = () => ({
  sender: '',
  recipient: '',
  total: '',
  paid: '',
  facts: '',
  lawyer: '',
  lawyerId: '',
  firm: '',
  date: '',
  term: '',
  tone: '正式催告',
  body: '',
  sources: [] as { name: string; text: string; docId?: string; meta?: import('./sourceExcerpt').DraftingSourceMeta }[],
  protectedLines: [] as string[],
  confirmed: false,
});
export type Letter = ReturnType<typeof blankLetter>;
// 旧草稿只存姓名，不能据此将署名绑定到今天名册中的同名人。
export function letterLawyerMatches(
  draft: Pick<Letter, 'lawyer' | 'lawyerId'>,
  roster: readonly { id: string; name: string }[],
) {
  return !!draft.lawyerId && !!draft.lawyer &&
    roster.some(({ id, name }) => id === draft.lawyerId && name === draft.lawyer);
}
export function isBlankLetter(value: Letter): boolean {
  const blank = blankLetter();
  return JSON.stringify({ ...blank, ...value }) === JSON.stringify(blank);
}

/** 正文另有预览。冲突时只比较表单和材料，不改动任一版本。 */
export function letterConflictDetails(selected: Partial<Letter>, local: Letter) {
  const saved = { ...blankLetter(), ...selected };
  const fields = [
    ['sender', '委托人'], ['recipient', '收函人'], ['total', '对账余额（元）'], ['paid', '对账后抵扣（元）'],
    ['term', '履行期限'], ['facts', '事实与依据'], ['firm', '律所全称'], ['lawyer', '经办律师'],
    ['lawyerId', '经办律师名册编号'], ['date', '落款日期'], ['tone', '语气'], ['confirmed', '核对状态'],
  ] as const;
  const display = (value: string | boolean) =>
    typeof value === 'boolean' ? (value ? '已核实' : '未核实') : value || '未填写';
  // 同名时只比较双方实际记录的编号，不从现名册补齐历史署名。
  const compareIds = saved.lawyer?.trim() && saved.lawyer === local.lawyer &&
    saved.lawyerId?.trim() && local.lawyerId?.trim();
  const changed = fields
    .filter(([key]) => saved[key] !== local[key] && (key !== 'lawyerId' || compareIds))
    .map(([key, label]) => ({ label, saved: display(saved[key]), local: display(local[key]) }));
  const materialsChanged = saved.sources.length !== local.sources.length ||
    saved.sources.some((s, i) => s.name !== local.sources[i].name || s.text !== local.sources[i].text);
  return { changed, materialsChanged };
}

export type LetterSaveSession = { id: string; version: number; last: Letter; conflict?: Error };
type WriteLetter = (scope: string, id: string, version: number, value: Letter) => Promise<{ version: number }>;

/** The captured session is the save generation; reset never retargets an already queued write. */
export async function saveLetterSession(
  session: LetterSaveSession,
  value: Letter,
  scope: string,
  write: WriteLetter,
): Promise<void> {
  if (session.conflict) throw session.conflict;
  if (session.last === value) return;
  try {
    const response = await write(scope, session.id, session.version, value);
    session.version = response.version;
    session.last = value;
  } catch (error) {
    // 同一旧版本的排队请求不能继续写，也不能自行升级期望版本。
    if (error instanceof Error && 'status' in error && error.status === 409) session.conflict = error;
    throw error;
  }
}

export async function saveLetterCopy(value: Letter, scope: string, write: WriteLetter): Promise<LetterSaveSession> {
  const id = crypto.randomUUID();
  const last = { ...value, confirmed: false };
  const { version } = await write(scope, id, 0, last);
  return { id, version, last };
}

export function compose(d: Letter) {
  const amount = balance(d.total, d.paid);
  return [
    d.recipient + '：',
    d.firm + '接受' + d.sender + '的委托，就采购合同项下货款支付事宜，特具此函。',
    '一、基本事实',
    d.facts,
    '二、法律分析',
    '【待律师结合合同付款条件、履行情况及适用依据补充】',
    '三、函告事项',
    (d.tone === '温和协商' ? '为妥善解决本次款项支付事宜，烦请' : '请') +
      '贵方于收到本函之日起' +
      d.term +
      '内向委托人支付剩余货款人民币' +
      amount +
      '元。',
    '特此函告！',
    d.firm,
    '律师：' + d.lawyer,
    d.date,
  ].join('\n');
}
export function composeLocalLetter(d: Letter) {
  const body = compose(d);
  if (body.length > LETTER_BODY_LIMIT)
    throw Error('本机起草后正文共 ' + body.length + ' 字，上限为 ' + LETTER_BODY_LIMIT + ' 字，超出 ' +
      (body.length - LETTER_BODY_LIMIT) + ' 字。已保留原稿和表单，请缩短内容后重试。');
  return body;
}
export function checkDraftMark(xml: string) {
  const text = xml.replace(/<[^>]+>/g, '').replace(/\s/g, '');
  if (!text.startsWith('内部草稿') || !text.slice(0, 40).includes('不得对外发送'))
    throw Error('请保留首行内部草稿和不得对外发送标记。');
}

export type DraftingDirtyInput = {
  materials?: readonly { autoListed?: boolean }[];
  referenceOptions?: readonly string[];
  referenceSelected?: readonly string[];
  personalStyleDirty?: boolean;
  evidenceDirty?: boolean;
  values?: readonly string[];
  parties?: Readonly<Record<string, readonly string[]>>;
  versions?: readonly unknown[];
  saved?: boolean;
  cleared?: boolean;
};

/** Automatically listed case files are neutral; explicit save/clear establishes a clean baseline. */
export function isDraftingDirty({
  materials = [],
  referenceOptions = [],
  referenceSelected = [],
  personalStyleDirty = false,
  evidenceDirty = false,
  values = [],
  parties = {},
  versions = [],
  saved = false,
  cleared = false,
}: DraftingDirtyInput = {}): boolean {
  if (saved || cleared) return false;
  return (
    personalStyleDirty ||
    evidenceDirty ||
    values.some((value) => value.trim().length > 0) ||
    Object.values(parties).some((names) => names.length > 0) ||
    versions.length > 0 ||
    referenceOptions.length > 0 ||
    referenceSelected.length > 0 ||
    materials.some((material) => !material.autoListed)
  );
}
