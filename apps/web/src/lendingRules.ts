import {
  lendingRuleDefaults,
  type LendingRuleInput,
  type LendingRulePreview,
} from '@litigation/shared';

export type LendingRuleForm = Omit<LendingRuleInput, 'rate' | 'lprFactor' | 'claimedFen'> & {
  /** 固定周期利率的百分数展示值，最多四位小数。 */
  ratePercent: string;
  /** LPR 倍数的展示值，最多两位小数。 */
  lprMultiple: string;
  /** 独立主张总额按元展示，最多两位小数；空白表示不另行主张。 */
  claimedYuan: string;
};

const CUTOFF_MIN = '2026-02-28';
const CUTOFF_MAX = '2026-06-30';
const OVERDUE_START = '2026-04-01';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function scaledInteger(value: string, decimalPlaces: number): number | null {
  const match = new RegExp(`^(0|[1-9]\\d*)(?:\\.(\\d{1,${decimalPlaces}}))?$`).exec(value);
  if (!match) return null;
  const scale = 10 ** decimalPlaces;
  const fraction = (match[2] ?? '').padEnd(decimalPlaces, '0');
  const result = Number(match[1]) * scale + Number(fraction || 0);
  return Number.isSafeInteger(result) ? result : null;
}

export function percentToMillionths(value: string): number | null {
  const result = scaledInteger(value, 4);
  return result !== null && result <= 1_000_000 ? result : null;
}

export function multipleToHundredths(value: string): number | null {
  const result = scaledInteger(value, 2);
  return result !== null && result >= 1 && result <= 1000 ? result : null;
}

export function millionthsToPercent(value: number): string {
  return (value / 10_000).toFixed(4);
}

export function hundredthsToMultiple(value: number): string {
  return (value / 100).toFixed(2);
}

export function lendingRuleFormDefaults(): LendingRuleForm {
  const { rate, lprFactor, claimedFen, ...rest } = lendingRuleDefaults;
  return {
    ...rest,
    ratePercent: millionthsToPercent(rate),
    lprMultiple: hundredthsToMultiple(lprFactor),
    claimedYuan: claimedFen === undefined ? '' : fenToInputYuan(claimedFen),
  };
}

function validCutoff(value: string): boolean {
  if (!/^2026-\d{2}-\d{2}$/.test(value) || value < CUTOFF_MIN || value > CUTOFF_MAX) return false;
  const parsed = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function fenToInputYuan(value: number): string {
  const fraction = value % 100;
  return String(Math.floor(value / 100)) + (fraction ? '.' + String(fraction).padStart(2, '0') : '');
}

export function yuanToFen(value: string): number | undefined | null {
  if (value === '') return undefined;
  const amount = scaledInteger(value, 2);
  return amount !== null && amount <= 100_000_000_000 ? amount : null;
}

const allowed = {
  reduction: ['same', 'next'],
  allocation: ['oldest', 'newest'],
  rounding: ['segment', 'total'],
  unit: ['year', 'quarter', 'month', 'day', 'lpr'],
  lpr: ['complete', 'missing'],
  agency: ['shared', 'separate', 'multiple', 'none', 'unknown'],
  evidence: ['existing', 'generate', 'absent', 'noCount', 'unverified'],
  special: ['none', 'ambiguous'],
} as const;

function isChoice<K extends keyof typeof allowed>(key: K, value: string): value is (typeof allowed)[K][number] {
  return (allowed[key] as readonly string[]).includes(value);
}

export function lendingRuleFormIssue(form: LendingRuleForm): string {
  if (!validCutoff(form.cutoff)) return '暂计日须为 2026-02-28 至 2026-06-30 的有效日期。';
  if (form.unit !== 'lpr' && percentToMillionths(form.ratePercent) === null) {
    return '固定周期利率须为 0.0000% 至 100.0000%，最多四位小数。';
  }
  if (form.unit === 'lpr' && multipleToHundredths(form.lprMultiple) === null) {
    return 'LPR 倍数须为 0.01 至 10.00 倍，最多两位小数。';
  }
  if (form.unit === 'lpr' && form.lprReset !== 1 && form.lprReset !== 15) {
    return '请选择 LPR 季度报价在首月 1 日或 15 日生效。';
  }
  if (yuanToFen(form.claimedYuan) === null) return '独立主张总额须留空，或填写 0 至 1000000000 元，最多两位小数。';
  if (form.cutoff < OVERDUE_START && (form.penalty || form.loss)) {
    return '独立违约金和逾期付款损失自 2026-04-01 起发生，当前暂计日不得选择。';
  }
  if ((form.basis !== 360 && form.basis !== 365) ||
      !isChoice('reduction', form.reduction) || !isChoice('allocation', form.allocation) ||
      !isChoice('rounding', form.rounding) || !isChoice('unit', form.unit) ||
      !isChoice('lpr', form.lpr) || !isChoice('agency', form.agency) ||
      !isChoice('evidence', form.evidence) || !isChoice('special', form.special)) {
    return '存在不受支持的规则选项，请恢复默认后重试。';
  }
  const booleans = [form.includeStart, form.includeEnd, form.secured, form.fee, form.penalty,
    form.loss, form.costs, form.continuing];
  if (booleans.some(value => typeof value !== 'boolean')) return '规则开关值无效，请恢复默认后重试。';
  return '';
}

export function lendingRuleRequest(form: LendingRuleForm): LendingRuleInput | null {
  if (lendingRuleFormIssue(form)) return null;
  const rate = percentToMillionths(form.ratePercent) ?? lendingRuleDefaults.rate;
  const lprFactor = multipleToHundredths(form.lprMultiple) ?? lendingRuleDefaults.lprFactor;
  const claimedFen = yuanToFen(form.claimedYuan);
  if (rate === null || lprFactor === null || claimedFen === null) return null;
  const { ratePercent: _rate, lprMultiple: _multiple, claimedYuan: _claimed, ...rest } = form;
  return {
    ...rest,
    rate,
    lprFactor,
    ...(claimedFen === undefined ? {} : { claimedFen }),
  };
}

export function readyToDownloadLendingRules(preview: LendingRulePreview | undefined): boolean {
  if (!preview || preview.issues.length || !preview.calculation || preview.totalFen === null ||
      !preview.claims.length || !preview.summary.trim() || !preview.calculation.rows.length || !preview.items.length) {
    return false;
  }
  const integerFen = (value: number | null): value is number =>
    value !== null && Number.isSafeInteger(value) && value >= 0;
  if (!integerFen(preview.totalFen) || !integerFen(preview.calculation.interestFen) ||
      !Number.isSafeInteger(preview.calculation.differenceFen)) return false;
  const rowTotal = preview.calculation.rows.reduce((sum, row) =>
    integerFen(row.amountFen) && integerFen(row.baseFen) && Number.isSafeInteger(row.days) && row.days >= 0
      ? sum + row.amountFen : Number.NaN, 0);
  if (!Number.isSafeInteger(rowTotal) || rowTotal + preview.calculation.differenceFen !== preview.calculation.interestFen) {
    return false;
  }
  const itemTotal = preview.items.reduce((sum, item) => {
    if (!item.included) return sum;
    return integerFen(item.amountFen) ? sum + item.amountFen : Number.NaN;
  }, 0);
  return Number.isSafeInteger(itemTotal) && itemTotal === preview.totalFen;
}

export function formatLendingRuleFen(value: number | null): string {
  if (value === null) return '待核对';
  const sign = value < 0 ? '-' : '';
  const absolute = Math.abs(value);
  const yuan = Math.floor(absolute / 100).toLocaleString('zh-CN');
  return `${sign}${yuan}.${String(absolute % 100).padStart(2, '0')} 元`;
}

export function lendingRuleFileName(timestamp: number): string {
  const stamp = new Date(timestamp).toISOString().replace(/[-:.TZ]/g, '');
  return `虚拟测试-民间借贷规则试填-${stamp}-${timestamp}.docx`;
}

export { DOCX_MIME };
