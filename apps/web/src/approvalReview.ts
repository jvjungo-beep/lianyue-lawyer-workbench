export function approvalFocusFromEvent(event: Event): string | undefined {
  const value = (event as CustomEvent<{ focusApprovalId?: unknown }>).detail?.focusApprovalId;
  return typeof value === 'string' && value.trim() ? value : undefined;
}
