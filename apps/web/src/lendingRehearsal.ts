import {
  rehearsalScenarios,
  type LendingRuleInput,
  type RehearsalCandidate,
  type RehearsalInput,
  type RehearsalRecord,
  type RehearsalReview,
  type RehearsalScenario,
} from '@litigation/shared';

export type RehearsalDecision = NonNullable<RehearsalInput['decision']>;

export function decisionForScenario(
  from: RehearsalScenario,
  to: RehearsalScenario,
  decision?: RehearsalDecision,
): RehearsalDecision | undefined {
  if (from === to) return decision;
  // 只有切入「来源已变更」时才演示原决定失效。
  return to === 'changed' && decision ? { candidateId: decision.candidateId, revision: 'r1' } : undefined;
}

export function candidateDecisionState(
  candidate: Pick<RehearsalCandidate, 'id' | 'revision' | 'verified'>,
  selected: string | null,
  decision?: RehearsalDecision,
) {
  const requested = decision?.candidateId === candidate.id;
  if (requested && decision.revision !== candidate.revision) return 'stale';
  if (selected === candidate.id) return candidate.verified ? 'adopted' : 'pending';
  return requested && !candidate.verified ? 'pending' : 'none';
}

export const rehearsalScenarioOptions = Object.freeze([
  { value: 'matched', label: '来源一致', description: '账款、名册与授权均有唯一且一致的虚拟来源。' },
  { value: 'duplicate', label: '同值重复', description: '同一账款有两条同值来源，合并展示但保留全部引文。' },
  { value: 'conflict', label: '金额冲突', description: '第二笔放款的回单与人工候选不一致，必须逐项选择。' },
  { value: 'changed', label: '来源已变更', description: '同一候选升至 r2，可演示旧 r1 决定失效并要求重选。' },
  { value: 'missing', label: '必要事实缺失', description: '缺少生成所需的虚拟事实，显示受影响要素与槽位。' },
  { value: 'unverified', label: '事实未核验', description: '候选存在但没有上游核验状态，禁止生成虚拟原稿。' },
  { value: 'foreign', label: '异案来源', description: '候选来自另一虚拟案件，跨案引用必须拦截。' },
  { value: 'noRoster', label: '律师名册缺失', description: '没有可引用的虚拟律师名册记录，代理信息不能代填。' },
  { value: 'noMandate', label: '授权信息缺失', description: '有虚拟律师名册但没有本案授权，不能推定代理权限。' },
] as const satisfies readonly {
  value: RehearsalScenario;
  label: string;
  description: string;
}[]);

// 编译期和运行期同时保证九个共享枚举都具有中文展示文案。
if (rehearsalScenarioOptions.length !== rehearsalScenarios.length ||
    rehearsalScenarios.some(scenario => !rehearsalScenarioOptions.some(option => option.value === scenario))) {
  throw new Error('虚拟来源核对场景与共享契约不一致。');
}

export function rehearsalScenarioLabel(scenario: RehearsalScenario): string {
  return rehearsalScenarioOptions.find(option => option.value === scenario)?.label || scenario;
}

export function buildRehearsalInput(
  rules: LendingRuleInput,
  scenario: RehearsalScenario,
  decision?: RehearsalDecision,
): RehearsalInput {
  const input: RehearsalInput = { rules: { ...rules }, scenario };
  if ((scenario === 'conflict' || scenario === 'changed') && decision) {
    input.decision = { ...decision };
  }
  return input;
}

export function rehearsalInputKey(input: RehearsalInput): string {
  return JSON.stringify(input);
}

export type RehearsalOperationIntent =
  | { kind: 'save'; input: RehearsalInput }
  | { kind: 'replay'; id: string };

export interface RehearsalOperationSession {
  key: string;
  operationId: string;
}

export function rehearsalOperationKey(intent: RehearsalOperationIntent): string {
  return intent.kind === 'save'
    ? `save:${rehearsalInputKey(intent.input)}`
    : `replay:${intent.id}`;
}

/** 网络或服务失败后，同一完整操作重试复用 UUID；输入或来源版本改变时创建新 UUID。 */
export function reuseRehearsalOperation(
  current: RehearsalOperationSession | undefined,
  intent: RehearsalOperationIntent,
  generate: () => string = () => globalThis.crypto.randomUUID(),
): RehearsalOperationSession {
  const key = rehearsalOperationKey(intent);
  return current?.key === key ? current : { key, operationId: generate() };
}

/** 独立异步读取使用代次校验，已取消但仍返回的旧响应不得覆盖当前视图。 */
export class RehearsalRequestEpoch {
  private epoch = 0;

  begin(): number {
    return ++this.epoch;
  }

  invalidate(): void {
    this.epoch += 1;
  }

  isCurrent(epoch: number): boolean {
    return epoch === this.epoch;
  }
}

export function rehearsalIssueCount(review: RehearsalReview): number {
  // review.issues 已包含规则预览问题，不能再把 preview.issues 重复计数。
  return review.issues.length;
}

export function canReplayRehearsal(record: RehearsalRecord): boolean {
  return record.status === 'generated' && record.result !== null;
}

export function rehearsalStatusLabel(status: RehearsalRecord['status']): string {
  switch (status) {
    case 'generated': return '已生成虚拟原稿';
    case 'blocked': return '已保存受阻记录';
    case 'failed': return '生成或复查失败';
  }
}

export function rehearsalWordName(id: string): string {
  return `虚拟测试-禁止提交-来源核对-${id}.docx`;
}
