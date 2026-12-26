import type { LendingTrialPreview, LendingTrialRequest } from '@litigation/shared';

export interface TrialForm {
  scenario: LendingTrialRequest['scenario'];
  second: string;
  paid: string;
  claimed: string;
  variant?: LendingTrialRequest['variant'];
}

export function trialAmounts(second: string, paid: string, scenario: TrialForm['scenario'] = 'round2') {
  if (![second, paid].every((v) => /^[1-9]\d{0,5}$/.test(v))) return null;
  const secondPayment = Number(second);
  const repaid = Number(paid);
  const fourth = scenario === 'round4';
  if (secondPayment > 80000 || repaid > (fourth ? 100000 : 120000)) return null;
  const principal = 120000 + secondPayment;
  return { secondPayment, repaid, principal, balance: principal - repaid - (fourth ? 10000 : 0) };
}

export function trialRequest({ scenario, second, paid, claimed, variant }: TrialForm): LendingTrialRequest | null {
  const amounts = trialAmounts(second, paid, scenario);
  if (!amounts || (claimed !== '' && (!/^(0|[1-9]\d{0,5})$/.test(claimed) || Number(claimed) > 200000))) return null;
  return {
    scenario,
    secondPayment: amounts.secondPayment,
    repaid: amounts.repaid,
    ...(claimed === '' ? {} : { claimed: Number(claimed) }),
    ...(scenario === 'round2' && variant ? { variant } : {}),
  };
}

export function trialDefaults(scenario: TrialForm['scenario']): TrialForm {
  return { scenario, second: '80000', paid: '50000', claimed: '' };
}

export function readyToDownload(preview: LendingTrialPreview | undefined, scenario: TrialForm['scenario']): boolean {
  if (!preview || preview.issues.length || preview.balance === null || preview.balance !== preview.claimed ||
      preview.totalFen === null || !preview.summary.trim()) return false;
  const fourth = scenario === 'round4';
  return preview.claims.length === (fourth ? 6 : 3) &&
    preview.claims.every((line, i) => line.startsWith((i + 1) + '、判令')) &&
    preview.schedules.length === (fourth ? 2 : 0) &&
    preview.schedules.every((table, i) => table.segments.length === (i ? 2 : 3));
}
