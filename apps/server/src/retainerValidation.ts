import {
  RETAINER_DOCUMENT_KINDS,
  normalizeCaseNumber,
  invalidRetainerName, splitRetainerNames, usableRetainerCaseNo, validRetainerStage,
  resolveFilingFee,
  type RetainerDocumentKind,
  type RetainerFieldIssue,
  type RetainerFieldValidationResult,
  type RetainerGenerateRequest
} from '@litigation/shared';

const PLACEHOLDERS = new Set(['待填', '待补充', '待核实']);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPlaceholder(value: string): boolean {
  return !value || value.includes('______') || PLACEHOLDERS.has(value);
}

/** 把服务端已有的输入校验文案归因到字段路径，供前端定位到具体表单项。 */
export function inferRetainerFieldPaths(message: string): string[] {
  const rules: Array<[RegExp, string[]]> = [
    [/不会回退到名册第一人|律师|名册/, ['lawyerIds']],
    [/案件类型/, ['caseType']],
    [/文书种类/, ['documentKinds']],
    [/保存位置|绝对目录路径|符号链接/, ['targetDir']],
    [/对方当事人/, ['defendant']],
    [/案由/, ['cause']],
    [/犯罪嫌疑|被告人/, ['defendant']],
    [/罪名/, ['crime']],
    [/代理阶段/, ['stage']],
    [/常法|顾问服务|顾问期限|期限/, ['counselStartDate', 'counselEndDate', 'counselTerm']],
    [/主体类型/, ['partyType']],
    [/当事人|委托方/, ['plaintiff', 'parties']],
    [/费用描述|风险比例|前期金额|律师费|收费|金额|费用/, ['feeType', 'feeAmount', 'upfrontFee', 'riskRate', 'feeDesc']],
    [/案号/, ['caseNo']],
    [/办案机关|法院/, ['court']],
    [/证件号码|统一社会信用代码|法定代表人/, ['parties']]
  ];
  const fields: string[] = [];
  for (const [pattern, names] of rules) {
    if (!pattern.test(message)) continue;
    for (const name of names) if (!fields.includes(name)) fields.push(name);
  }
  return fields.length ? fields : ['request'];
}

function issue(field: string, label: string, message: string): RetainerFieldIssue {
  return { field, label, message };
}

export function partyNameSeparatorIssue(name: string, position: number, type?: unknown): RetainerFieldIssue | undefined {
  if (invalidRetainerName(name, type)) {
    return issue('parties', `第 ${position} 位当事人姓名`, `第 ${position} 位当事人姓名含占位或不明确的分隔符，请逐人结构化后再生成`);
  }
}

function validateParties(input: unknown, caseType: string, add: (item: RetainerFieldIssue) => void): void {
  if (input === undefined || input === null) return;
  if (!Array.isArray(input)) {
    add(issue('parties', '当事人明细', '多当事人必须是结构化数组，不能是拼接后的姓名文本'));
    return;
  }
  if (!input.length) return;
  if (caseType !== 'civil') {
    add(issue('parties', '当事人明细', '逐人结构化当事人仅适用于民事委托；刑事与常年顾问请填写单一委托方'));
    return;
  }
  if (input.length > 10) add(issue('parties', '当事人明细', '当事人最多 10 位'));
  const seen = new Set<string>();
  input.forEach((item, index) => {
    const position = index + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      add(issue('parties', `第 ${position} 位当事人`, `第 ${position} 位当事人必须是结构化对象`));
      return;
    }
    const record = item as Record<string, unknown>;
    const name = text(record.name);
    if (isPlaceholder(name)) add(issue('parties', `第 ${position} 位当事人姓名`, `第 ${position} 位当事人姓名不能为空或使用占位内容`));
    const separatorIssue = partyNameSeparatorIssue(name, position, record.partyType);
    if (separatorIssue) add(separatorIssue);
    if (name && seen.has(name)) add(issue('parties', `第 ${position} 位当事人姓名`, `当事人姓名重复：${name}，请核对后重试`));
    if (name) seen.add(name);
    if (record.partyType !== 'individual' && record.partyType !== 'organization') {
      add(issue('parties', `第 ${position} 位当事人主体类型`, `当事人 ${name || position} 的主体类型必须明确为 individual 或 organization`));
    }
  });
}

/** 两版的选择字段共用同一入口，拒绝清洗后会静默改变出件含义的输入。 */
export function collectRetainerSelectionIssues(request: Partial<RetainerGenerateRequest>): RetainerFieldIssue[] {
  const issues: RetainerFieldIssue[] = [];
  const add = (item: RetainerFieldIssue) => { issues.push(item); };
  if (request.contentVersion !== undefined && request.contentVersion !== 'legacy' && request.contentVersion !== '342') {
    add(issue('contentVersion', '内容版本', '内容版本只能是 legacy 或 342'));
  }
  const caseType = request.caseType;
  if (!caseType || !['civil', 'criminal', 'legal_counsel'].includes(caseType)) {
    add(issue('caseType', '案件类型', '案件类型只能是 civil、criminal 或 legal_counsel'));
  }
  if (!Array.isArray(request.lawyerIds) || request.lawyerIds.length === 0) {
    add(issue('lawyerIds', '承办律师', '请明确勾选 1 至 2 名律师；系统不会回退到名册第一人'));
  } else if (request.lawyerIds.some((id) => typeof id !== 'string' || !id.trim())) {
    add(issue('lawyerIds', '承办律师', '律师选择包含无效项，请重新勾选名册律师'));
  } else if (request.lawyerIds.length > 2) {
    add(issue('lawyerIds', '承办律师', '最多选择两名律师'));
  } else if (new Set(request.lawyerIds.map((id) => id.trim())).size !== request.lawyerIds.length) {
    add(issue('lawyerIds', '承办律师', '承办律师不能重复选择'));
  }
  if (request.documentKinds !== undefined) {
    if (!Array.isArray(request.documentKinds) || !request.documentKinds.length ||
      request.documentKinds.some((kind) => !RETAINER_DOCUMENT_KINDS.includes(kind as RetainerDocumentKind))) {
      add(issue('documentKinds', '文书种类', '请指定当前分支支持的文书种类'));
    }
  }
  const proceduralIds = request.proceduralTemplateIds;
  if (proceduralIds !== undefined) {
    if (!Array.isArray(proceduralIds) || proceduralIds.some((id) => typeof id !== 'string' || !id.trim())) {
      add(issue('proceduralTemplateIds', '程序性文书模板', '程序性文书模板必须是非空 ID 组成的数组'));
    } else if (proceduralIds.length && request.contentVersion !== '342') {
      add(issue('proceduralTemplateIds', '程序性文书模板', '附加程序性文书模板仅适用于内容版本 342'));
    }
  }
  if (request.targetDir !== undefined) {
    if (typeof request.targetDir !== 'string') add(issue('targetDir', '保存位置', '保存位置必须是目录路径'));
    else if (request.targetDir.trim() && !/^([a-zA-Z]:[\\/]|\/|\\\\[^\\]+\\)/.test(request.targetDir.trim())) {
      add(issue('targetDir', '保存位置', '保存位置必须是绝对目录路径，不能按服务进程目录解析相对路径'));
    }
  }
  return issues;
}

export function retainerCaseNoIssue(input: unknown): RetainerFieldIssue | undefined {
  if (input === undefined) return;
  if (typeof input !== 'string') return issue('caseNo', '案号', '案件案号必须是文本');
  const caseNo = input.trim();
  if (!caseNo) return;
  if (caseNo.length > 80 || /[\r\n\0]/.test(caseNo)) return issue('caseNo', '案号', '案件案号包含无效内容或超长');
  if (!/[0-9]/.test(normalizeCaseNumber(caseNo))) return issue('caseNo', '案号', '案件案号必须包含数字，如（2026）粤0305民初1234号；不得编造');
  if (!usableRetainerCaseNo(caseNo)) {
    return issue('caseNo', '案号', '案件案号格式无法识别，请按“（年份）法院代字＋案件类型＋流水号”填写，如（2026）粤0305民初1234号；不得编造');
  }
}

/** 按向导建档的 parseIntakePartyNames 拆分。仅刑事双方各一人时，关系核对和出件都用去掉空项的姓名。 */
export function resolveRetainerPartyNames(request: Partial<RetainerGenerateRequest>) {
  const split = splitRetainerNames;
  const plaintiff = text(request.plaintiff);
  const defendant = text(request.defendant);
  const clients = split(plaintiff);
  const opponents = split(defendant);
  const singlePair = request.caseType === 'criminal' && clients.length === 1 && opponents.length === 1;
  return {
    plaintiff: singlePair ? clients[0] : plaintiff, defendant: singlePair ? opponents[0] : defendant,
    clients, opponents
  };
}

/** 仅核对实际写入的事实。342 刑事模板沿用 cause 优先、crime 兼容的取值方式。 */
export function collectRetainerFactIssues(request: Partial<RetainerGenerateRequest>, names = resolveRetainerPartyNames(request)): RetainerFieldIssue[] {
  const issues: RetainerFieldIssue[] = [];
  if (request.contentVersion === '342' && text(request.secondInstanceFee)) {
    if (request.feeType && request.feeType !== 'fixed') {
      issues.push(issue('secondInstanceFee', '二审阶段律师费', '二审阶段律师费仅适用于固定收费，请清空该字段或改选固定收费'));
    } else if (request.caseType !== 'civil') {
      issues.push(issue('secondInstanceFee', '二审阶段律师费', '二审阶段律师费仅适用于民事固定收费，请清空该字段或改选民事委托'));
    }
  }
  const { plaintiff, defendant, clients, opponents } = names;
  if (plaintiff && !clients.length) issues.push(issue('plaintiff', '委托方', '委托方名单不能只有分隔符，请填写真实名称'));
  if (clients.some((name) => invalidRetainerName(name))) {
    issues.push(issue('plaintiff', '委托方', '委托方不能为空或使用占位内容，姓名分隔不明确时请逐人确认并使用顿号分列'));
  }
  if (request.caseType === 'criminal' && clients.length > 1) {
    issues.push(issue('plaintiff', '委托方', '刑事签约方只能填写一人，请核对委托人身份'));
  }
  if (request.caseType === 'legal_counsel') return issues;
  const label = request.caseType === 'criminal' ? '犯罪嫌疑人/被告人' : '对方当事人';
  if (defendant && !opponents.length) {
    issues.push(issue('defendant', label, label + '名单不能只有分隔符，请填写真实名称'));
  } else if (!defendant || opponents.some((name) => invalidRetainerName(name))) {
    issues.push(issue('defendant', label, label + '必须填写真实名称，不能为空或使用占位内容，姓名分隔不明确时请逐人确认并使用顿号分列'));
  }
  if (request.caseType === 'civil') {
    const cause = text(request.cause);
    if (isPlaceholder(cause)) issues.push(issue('cause', '案由', '民事案由不能为空或使用占位内容，必须依据真实案件事实填写'));
    else if (cause === '案由' || cause === '民事案件') issues.push(issue('cause', '案由', '民事案由必须填写真实案由，不能使用占位文字'));
  }
  if (!validRetainerStage(text(request.stage), request.contentVersion)) {
    issues.push(issue('stage', '代理阶段', '代理阶段不能为空或使用占位内容，请逐项核对真实代理阶段'));
  }
  const caseNoIssue = retainerCaseNoIssue(request.caseNo);
  if (caseNoIssue) issues.push(caseNoIssue);
  // 公司委托默认全套包含证明。只按向导的名单分隔符识别多人，不从姓名推测主体类型。
  const includesCertificate = request.documentKinds === undefined ||
    (Array.isArray(request.documentKinds) && request.documentKinds.includes('legal_rep_certificate'));
  if (request.caseType === 'civil' && request.partyType === 'organization' && !request.parties?.length &&
      includesCertificate && clients.length > 1) {
    issues.push(issue('parties', '当事人明细', '多位委托方出具法定代表人身份证明，请按委托方名单预填当事人明细，逐人核对主体类型'));
  }
  if (request.caseType !== 'criminal') return issues;
  const relationship = text(request.clientRelationship);
  if (relationship === '本人' && defendant !== plaintiff) {
    issues.push(issue('clientRelationship', '与被告人关系', '本人委托要求委托人与犯罪嫌疑人/被告人为同一人'));
  }
  if (defendant && defendant === plaintiff && relationship !== '本人') {
    issues.push(issue('clientRelationship', '与被告人关系', '刑事犯罪嫌疑人/被告人不能默认等同于委托人，请依据事实分别填写；如确为本人委托，请将「与被告人关系」明确填写为“本人”'));
  }
  // 仅在比对占位内容时忽略前后缀和空白，出件与留痕保留各版本原有取值。
  const crime = text(request.contentVersion === '342' ? request.cause || request.crime : request.crime);
  const crimeWithoutSuffix = crime.replace(/\s+/g, '').replace(/^涉嫌/, '').replace(/罪$/, '');
  if (isPlaceholder(crimeWithoutSuffix) || ['案件', '罪名', '涉嫌罪名', '刑事', '刑事案件', '涉嫌'].includes(crimeWithoutSuffix)) {
    issues.push(issue('crime', '涉嫌罪名', '涉嫌罪名必须填写具体真实罪名，不能生成“案件罪”等虚假事实'));
  }
  return issues;
}

export function hasRetainerFeeInput(request: Partial<RetainerGenerateRequest>): boolean {
  const values = [request.feeDesc, request.feeAmount, request.upfrontFee, request.riskRate];
  if (request.contentVersion === '342') values.push(request.secondInstanceFee);
  return values.some((value) => value != null && (typeof value !== 'string' || Boolean(value.trim())));
}

/** 预检和 342 固定收费出件共用整值解析。仅将规范金额交给生成器，留痕仍取请求原文。 */
export function resolveRetainerFixedFees(request: Partial<RetainerGenerateRequest>) {
  const issues: RetainerFieldIssue[] = [];
  const parse = (field: 'feeAmount' | 'feeDesc' | 'secondInstanceFee', label: string) => {
    const value = request[field];
    if (value == null || (typeof value === 'string' && !value.trim())) return;
    if (typeof value !== 'string') {
      issues.push(issue(field, label, label + '必须是金额文本'));
      return;
    }
    try {
      return resolveFilingFee({ feeMode: 'fixed', feeAmount: value, upfrontFee: '', riskRate: '' });
    } catch (error) {
      issues.push(issue(field, label, label + '：' + (error instanceof Error ? error.message : String(error))));
    }
  };
  if (text(request.upfrontFee) || text(request.riskRate)) {
    issues.push(issue('feeAmount', '律师费', '固定收费与半风险前期金额、风险比例互斥，请清空风险字段'));
  }
  const amount = parse('feeAmount', '律师费');
  const described = parse('feeDesc', '费用描述');
  if (amount && described && amount.feeAmountCents !== described.feeAmountCents) {
    issues.push(issue('feeDesc', '费用描述', '费用描述与结构化固定收费金额矛盾'));
  }
  if (!amount && !described && !issues.length) issues.push(issue('feeAmount', '律师费', '固定律师费金额不能为空'));
  const second = request.contentVersion === '342' && request.caseType === 'civil' ? parse('secondInstanceFee', '二审阶段律师费') : undefined;
  return { issues, feeDesc: (amount ?? described)?.feeDesc, secondInstanceFee: second?.feeDesc };
}

// 结构化半风险收费以分和百分比核对，传给生成器的描述只来自已核实的数值。
export function resolveRetainerRiskFee(request: Partial<RetainerGenerateRequest>) {
  const issues: RetainerFieldIssue[] = [];
  const feeAmount = text(request.feeAmount);
  const upfrontFee = text(request.upfrontFee);
  const riskRate = text(request.riskRate);
  const feeDesc = text(request.feeDesc);
  if (feeAmount || (request.feeAmount != null && typeof request.feeAmount !== 'string')) {
    issues.push(issue('feeAmount', '律师费', '半风险收费与固定收费金额互斥，请改填前期金额和风险比例'));
  }
  if (!upfrontFee || !riskRate) {
    issues.push(issue(!upfrontFee ? 'upfrontFee' : 'riskRate', '前期金额/风险比例', '半风险收费必须填写结构化前期金额与风险比例，不能从费用描述猜回'));
  }
  if (request.feeDesc != null && typeof request.feeDesc !== 'string') {
    issues.push(issue('feeDesc', '费用描述', '费用描述必须是文本'));
  }
  if (issues.length) return { issues };

  let fee: ReturnType<typeof resolveFilingFee>;
  try {
    fee = resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee, riskRate });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const rate = message.startsWith('风险比例');
    issues.push(issue(rate ? 'riskRate' : 'upfrontFee', rate ? '风险比例' : '前期金额', message));
    return { issues };
  }
  if (feeDesc && feeDesc !== fee.feeDesc) {
    const match = feeDesc.replaceAll('％', '%').match(/^前期\s*(.+?)\s*(?:[，,、；;+＋]\s*(?:按\s*)?|加\s*)(?:执行)?回款\s*(\d+(?:\.\d{1,2})?)\s*%$/);
    let described: typeof fee | undefined;
    if (match) {
      try {
        described = resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: match[1], riskRate: match[2] });
      } catch { /* 不完整的描述与无法识别的描述使用同一字段提示。 */ }
    }
    if (!described) issues.push(issue('feeDesc', '费用描述', '费用描述与结构化半风险收费不一致，请核对前期金额与执行回款比例'));
    else if (described.upfrontFeeCents !== fee.upfrontFeeCents || described.riskPercent !== fee.riskPercent) {
      issues.push(issue('feeDesc', '费用描述', '费用描述与结构化前期金额或风险比例矛盾'));
    }
  }
  return { issues, feeDesc: fee.feeDesc };
}

/** 兼容 342 的“百分之十二点五”等写法，只将已校验的比例转为中文供核对。 */
function writtenRiskPercent(percent: number): string {
  const digits = '零一二三四五六七八九';
  const n = Math.trunc(percent);
  // 百分数至多 100，等值基点数至多 10000。只从结构化值生成读法，不从自由文字推算金额。
  function integer(value: number, leading = true): string {
    if (value < 10) return digits[value];
    const power = Math.floor(Math.log10(value));
    const unit = 10 ** power;
    const high = Math.floor(value / unit), rest = value % unit;
    const prefix = leading && power === 1 && high === 1 ? '' : digits[high];
    return prefix + ' 十百千万'[power] + (rest ? (rest < unit / 10 ? '零' : '') + integer(rest, false) : '');
  }
  const whole = integer(n);
  const fraction = String(percent).split('.')[1];
  return whole + (fraction ? '点' + [...fraction].map((d) => digits[Number(d)]).join('') : '');
}

const riskNumerals: Record<string, string> = {
  〇: '零', 两: '二', 兩: '二', 壹: '一', 贰: '二', 貳: '二', 叁: '三', 參: '三',
  肆: '四', 伍: '五', 陆: '六', 陸: '六', 柒: '七', 捌: '八', 玖: '九', 拾: '十', 佰: '百', 仟: '千', 萬: '万', 個: '个', 點: '点'
};
// 每个标记都必须被完整消费。保留括号边界，避免把相邻两次表述拼成同一个数字。
const riskNumber = /(?:\d+(?:\.\d{1,2})?|[零一二三四五六七八九十百千万]+(?:点[零一二三四五六七八九]{1,2})?)/;
const riskValue = '(?:' + riskNumber.source + '|\\(' + riskNumber.source + '\\))';
// 后缀单位与百分号同属比例表达，逐个消费后再区分计量区间和费率区间。
const rateUnit = /(?:%|个?百分点|个?基点|个点(?!位))/;
const explicitPercent = new RegExp(
  '百分之:?(' + riskValue + ')(?![\\d零一二三四五六七八九十百千万萬亿億点]|[.,/~～至到—–-][\\d零一二三四五六七八九十百]|[eE][+-]?\\d)' +
  // “统一5%”的“一”属于前词。消费完整前词后仍须从头核完整数字，不能放宽相邻数字限制。
  '|(?:[统統]一|(?<![+\\-负\\d./零一二三四五六七八九十百千万萬亿億点]|\\d,|\\d[eE]))(' + riskValue + ')(' + rateUnit.source + ')', 'g');

// 显式比例经逐项核对后用 % 占位。区间可共用单位，但独立的期数、金额会在比例前另有数字。
// 到账、到款是收款条件。比例后还有区间连接符时，即使上界缺失也不能取下界出件。
const rangeConnector = /(?:[至~〜−…\p{Pd}]|到(?!账|帳|帐|款|期|手|位))/u;
const rateAtStart = new RegExp('%' + rangeConnector.source, 'u');
const lowerBound = new RegExp(/(?:^|[\d零一二三四五六七八九十百])/.source + rangeConnector.source, 'gu');

// 数量与费率采用不同语法。只有数量能使用千分位、金额量级或期次单位。
const amountNumber = /(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|[零一二三四五六七八九十百千万萬亿億点]+)/;
// “一百”也可能是完整的费率端点，不能仅凭“百”当作金额。明确的“百元”和“万”等数量保留。
const quantityValue = '(?:第)?' + amountNumber.source;
// 数量在数值紧邻的单位处成立，不向后搜索计费动词或跨过附注找时间字。
// “批”“份”等量词本身就限定计量对象；“个”也能带定语，但百分点、基点仍是比例单位。
const amountUnit = /(?:[百千万萬亿億]*[元圆]|[千万萬亿億]+)/;
const countUnit = /(?:[笔筆次批宗件份名户戶家单單项項轮輪场場套张張组組]|[个個](?!百分[点點]|基[点點]|[点點]))/;
const timeUnit = /(?:(?:自然|工作|营业|交易|结算|会计|日历|履约|服务|计费)?(?:年度|季度|周期|阶段|小时|分钟|星期|[年月周季日天时期]))/;
const quantity = quantityValue + '(?:' + [amountUnit, countUnit, timeUnit].map(unit => unit.source).join('|') + ')';
const comparison = new RegExp('[<>]=?(?=' + quantity + '(?!>))', 'gu');
const groupedQuantity = new RegExp('^' + quantity, 'u');
const endpoint = /[\d零一二三四五六七八九十百%]$/;

function rangeGroup(prefix: string, group: string): string {
  // 保留数量及比例两种信息，如「（第3期，按5%）」；同括附注里的数字不能拼进比例。
  const measured = groupedQuantity.exec(group)?.[0];
  if (group.includes('%')) return (measured ?? '') + '%';
  // 紧随端点的说明不隔开连接符；同括的独立数字仍是可能的区间端点。
  if (endpoint.test(prefix)) return '';
  return measured ?? (riskNumber.test(group) ? '0' : '');
}

function isRange(value: string): boolean {
  if (rateAtStart.test(value)) return true;
  for (const bound of value.matchAll(lowerBound)) {
    const right = value.slice(bound.index! + bound[0].length);
    if (!right) return true;
    // 显式比例已经整体换成 %。只有紧接连接符的独立数量才能完成这个区间；
    // 若同一分句只剩限额说明和比例，共用单位的两个端点仍须拒绝。
    if (!groupedQuantity.test(right) && /^[^%,;、。；.!?！？]*%/.test(right)) return true;
  }
  return false;
}

// 数字日期内部的短横线和日期之间的连接符都不表示比例区间。
// 只折叠完整且确实存在的年月日，不吞掉日期前后的数值、附注或比例端点。
const calendarDate = /(?<![\d./])([1-9]\d{3})([./\p{Pd}])(\d{1,2})\2(\d{1,2})(?!\d|[./]\d)/gu;

function calendarBoundary(value: string, year: string, _separator: string, month: string, day: string): string {
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) ? '日' : value;
}

function hasRiskRange(text: string): boolean {
  if (!rangeConnector.test(text)) return false;
  // 从内到外检查每层附注。数值分组保留端点，文字附注不隔断区间，也不吞掉其中的比例。
  const stack: { prefix: string; quote: string }[] = [];
  let part = '';
  for (const c of text.replace(calendarDate, calendarBoundary).replace(comparison, '=')) {
    const quote = c === '"' || c === "'";
    if (/[\p{Ps}\p{Pi}<]/u.test(c) || (quote && stack.at(-1)?.quote !== c)) {
      stack.push({ prefix: part, quote: quote ? c : '' });
      part = '';
    } else if (/[\p{Pe}\p{Pf}>]/u.test(c) || quote) {
      const parent = stack.pop();
      if (!parent || isRange(part)) return true;
      part = parent.prefix + rangeGroup(parent.prefix, part);
    } else {
      part += c;
    }
  }
  return stack.length > 0 || isRange(part);
}

/** 不从描述反推结构化比例；文字可不同，所有明确比例都须与已核实的比例相等。 */
function pureRiskDescriptionMatches(description: string, percent: number): boolean {
  const compact = description.replace(/\s+/g, '')
    .replace(/(?<=[零一二三四五六七八九十百壹贰叁肆伍陆柒捌玖拾佰])，/g, '、')
    .replace(/(百分之[0-9０-９]+(?:[.．][0-9０-９]+)?)，(?=[0-9０-９]+(?:[.．][0-9０-９]+)?[%％])/g, '$1、')
    .normalize('NFKC');
  const normalized = Array.from(compact, (c) => riskNumerals[c] ?? c).join('');
  let matches = true;
  const rates = normalized.replace(explicitPercent, (_match: string, after: string, before: string, unit?: string) => {
    const expected = unit?.endsWith('基点') ? Math.round(percent * 100) : percent;
    const value = String(after || before).replace(/[()]/g, '');
    if (/^\d/.test(value)) {
      matches &&= Number(value) === expected;
    } else {
      let written = value.replace(/^一十/, '十');
      if (written.includes('点')) written = written.replace(/零+$/, '').replace(/点$/, '');
      matches &&= (written === '百' ? '一百' : written) === writtenRiskPercent(expected);
    }
    return '%';
  });
  const remaining = normalized.replace(explicitPercent, ' ');
  return matches && !/[百千万]分之|[‰‱]/.test(remaining) && !rateUnit.test(remaining) && !hasRiskRange(rates);
}

/** 342 全风险的结构化值在此核对。旧描述的完整比例由预检和出件共同调用原生成器解析。 */
export function resolveRetainerPureRiskFee(request: Partial<RetainerGenerateRequest>) {
  const issues: RetainerFieldIssue[] = [];
  const rate = request.riskRate;
  for (const field of ['feeAmount', 'upfrontFee'] as const) {
    const value = request[field];
    if (value != null && (typeof value !== 'string' || value.trim())) {
      issues.push(issue(field, '律师费', '全风险收费不填写前期金额，只填风险比例（例如 回款额的15%）'));
    }
  }
  if (rate == null || (typeof rate === 'string' && !rate.trim())) {
    if (!text(request.feeDesc)) issues.push(issue('feeDesc', '费用描述', '全风险收费必须填写风险比例'));
    return { issues };
  }
  if (typeof rate !== 'string') {
    issues.push(issue('riskRate', '风险比例', '风险比例必须是十进制文本，可带百分号'));
    return { issues };
  }
  let percent: number | null;
  try {
    percent = resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: '', riskRate: rate }).riskPercent;
  } catch (error) {
    issues.push(issue('riskRate', '风险比例', error instanceof Error ? error.message : String(error)));
    return { issues };
  }
  if (percent === null) return { issues };
  if ((request.feeDesc != null && typeof request.feeDesc !== 'string') || !pureRiskDescriptionMatches(text(request.feeDesc), percent)) {
    issues.push(issue('feeDesc', '费用描述', '费用描述与结构化全风险比例矛盾，请核对回款比例'));
  }
  return { issues, feeDesc: `${percent}%` };
}

/** 生成前收集多个缺项和格式问题，真正生成时保留各版本的适用规则。 */
export function collectRetainerFieldIssues(input: Partial<RetainerGenerateRequest>): RetainerFieldValidationResult {
  const request = input || {};
  const issues = collectRetainerSelectionIssues(request);
  const add = (item: RetainerFieldIssue) => { issues.push(item); };
  const caseType = request.caseType;
  const names = resolveRetainerPartyNames(request);
  issues.push(...collectRetainerFactIssues(request, names));
  const parties = Array.isArray(request.parties) ? request.parties : [];
  validateParties(request.parties, caseType || '', add);
  const { plaintiff } = names;
  const mergedParties = parties.map((party) => text((party as RetainerPartyLike)?.name)).filter((name) => !isPlaceholder(name)).join('、');
  const partiesUsable = parties.length > 0 && mergedParties.length > 0 &&
    parties.every((party) => !isPlaceholder(text((party as RetainerPartyLike)?.name)));
  if (!partiesUsable) {
    if (!plaintiff) add(issue('plaintiff', '委托方', '委托方不能为空或使用占位内容，姓名分隔不明确时请逐人确认并使用顿号分列'));
  } else if (plaintiff && plaintiff !== mergedParties) {
    add(issue('plaintiff', '委托方', `委托方名称与逐人结构化当事人不一致：${plaintiff} ≠ ${mergedParties}；请逐人填写后由系统合并，不得丢名或并名`));
  }
  const letterOnly = caseType === 'civil' && Array.isArray(request.documentKinds) && request.documentKinds.length > 0 &&
    request.documentKinds.every((kind) => kind === 'law_firm_letter');
  const hasFee = hasRetainerFeeInput(request);
  const court = text(request.court);

  let partyType = request.partyType;
  if (caseType === 'civil') {
    const hasOrg = parties.some((party) => (party as RetainerPartyLike)?.partyType === 'organization');
    const derived = hasOrg ? 'organization' : 'individual';
    if (parties.length) {
      if (partyType !== undefined && partyType !== derived) {
        add(issue('partyType', '主体类型', '主体类型与逐人结构化当事人矛盾：含组织当事人时必须按组织分支渲染'));
      }
      partyType = derived;
    } else if (partyType !== 'individual' && partyType !== 'organization') {
      add(issue('partyType', '主体类型', '民事委托方主体类型必须明确选择 individual 或 organization'));
    }
    if (!hasFee && !(letterOnly && !hasFee)) add(issue('feeAmount', '律师费', '固定律师费金额不能为空'));
  } else if (caseType === 'criminal') {
    if (!hasFee) add(issue('feeAmount', '律师费', '固定律师费金额不能为空'));
  } else if (caseType === 'legal_counsel') {
    const counselStartDate = text(request.counselStartDate);
    const counselEndDate = text(request.counselEndDate);
    const counselTerm = text(request.counselTerm);
    if (!counselStartDate) add(issue('counselStartDate', '顾问起始日期', '常年法律顾问必须明确填写顾问服务起止日期与真实顾问期限，系统不默认壹年'));
    if (!counselEndDate) add(issue('counselEndDate', '顾问结束日期', '常年法律顾问必须明确填写顾问服务起止日期与真实顾问期限，系统不默认壹年'));
    if (!counselTerm || counselTerm.includes('______') || ['待填', '待补充', '待核实'].includes(counselTerm)) {
      add(issue('counselTerm', '顾问期限', '常年法律顾问必须明确填写顾问服务起止日期与真实顾问期限，系统不默认壹年'));
    }
    if (!hasFee) add(issue('feeAmount', '律师费', '固定律师费金额不能为空'));
  }
  if (letterOnly && (request.contentVersion === '342' || !hasFee) && !court.replace(/[：:]+$/, '').trim()) {
    add(issue('court', '办案机关', '请填写办案机关全称，用于律师事务所函抬头'));
  }

  // 费用口径校验：复用共享 resolveFilingFee，保证与生成端同一套金额/比例规则。
  // 342 民事全风险由该版本独立处理，不能套用旧版两种模式的互斥校验。
  const pureRisk342 = request.contentVersion === '342' && caseType === 'civil' && request.feeType === 'pure-risk';
  if (pureRisk342 && hasFee) {
    issues.push(...resolveRetainerPureRiskFee(request).issues);
  } else if (caseType && hasFee && !pureRisk342) {
    const feeType = request.feeType || 'fixed';
    if (feeType !== 'fixed' && feeType !== 'semi-risk') {
      add(issue('feeType', '收费类型', '收费类型只能是 fixed 或 semi-risk'));
    } else if (caseType === 'criminal' && feeType === 'semi-risk') {
      add(issue('feeType', '收费类型', '刑事案件不能风险收费，请改用固定收费'));
    } else if (caseType !== 'civil' && feeType === 'semi-risk') {
      add(issue('feeType', '收费类型', '常年法律顾问合同仅支持固定收费'));
    } else if (feeType === 'semi-risk') {
      issues.push(...resolveRetainerRiskFee(request).issues);
    } else {
      issues.push(...resolveRetainerFixedFees(request).issues);
    }
  }
  return { ok: issues.length === 0, issues };
}

interface RetainerPartyLike {
  name?: unknown;
  partyType?: unknown;
}
