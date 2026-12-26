export function trialAmounts(second: string, paid: string) {
  if (![second, paid].every((v) => /^[1-9]\d{0,5}$/.test(v))) return null;
  const secondPayment = Number(second);
  const repaid = Number(paid);
  if (secondPayment > 80000 || repaid > 120000) return null;
  const principal = 120000 + secondPayment;
  return { secondPayment, repaid, principal, balance: principal - repaid };
}
