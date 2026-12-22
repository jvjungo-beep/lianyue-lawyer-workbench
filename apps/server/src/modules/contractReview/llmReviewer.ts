import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../../config.js';
import { createModelClient, describeActualModel, getModelRequestDefaults, resolveChatModel } from '../../modelProvider.js';
import { execFilePython, execPythonAsync } from '../../pythonRuntime.js';
import type { ContractReviewScale } from '@litigation/shared';

const CONTRACT_SKILL_ROOT = path.join(WORKSPACE_ROOT, 'skills', 'contract-review-3.4.1');
const LLM_REVIEW_SCRIPT = path.join(CONTRACT_SKILL_ROOT, 'scripts', 'llm_review.py');
export const CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS = 3;

export interface ReviewChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type ContractReviewCompletion = (messages: ReviewChatMessage[]) => Promise<string>;

/** undefined = use the configured model; null = model disabled; function = deterministic test stub. */
let completionOverride: ContractReviewCompletion | null | undefined;

export function __setContractReviewCompletionForTests(fn: ContractReviewCompletion | null | undefined): void {
  completionOverride = fn;
}

export interface ReviewCompletionResolution {
  complete?: ContractReviewCompletion;
  label: string;
  blockedMessage?: string;
}

/**
 * Resolve the one text-model channel used by the LLM-led contract review. The
 * existing resolveChatModel privacy gate (cloud models refused in privacy mode)
 * and configured model route apply unchanged; no new provider or key is added.
 */
export function resolveContractReviewCompletion(): ReviewCompletionResolution {
  if (completionOverride === null) {
    return { label: '未启用', blockedMessage: '文本模型审查通道已被禁用，未发起任何合同审查或外呼' };
  }
  if (typeof completionOverride === 'function') {
    return { complete: completionOverride, label: '测试模型桩（未调用外部模型）' };
  }
  try {
    const model = resolveChatModel();
    if (!model.isLocal && !model.apiKey) {
      return { label: model.label, blockedMessage: '未配置文本模型密钥，LLM 主审无法发起；不会退回关键词规则并宣称完成审查' };
    }
    const client = createModelClient(model);
    const defaults = getModelRequestDefaults(model);
    const complete: ContractReviewCompletion = async (messages) => {
      const completion = await client.chat.completions.create({
        ...defaults,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.1
      });
      const choice = completion.choices[0];
      if (choice?.finish_reason === 'length') {
        throw new Error('模型输出达到 token 上限（finish_reason=length），合同审查 JSON 不完整');
      }
      const content = choice?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('模型未返回审查内容');
      return content;
    };
    return { complete, label: describeActualModel(model) };
  } catch (error) {
    return { label: '不可用', blockedMessage: `模型通道不可用：${error instanceof Error ? error.message : String(error)}` };
  }
}

export class ContractReviewModelError extends Error {
  statusCode: number;
  code: string;
  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = 'ContractReviewModelError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function pythonEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONDONTWRITEBYTECODE: '1'
  };
}

function parseTrailingJson(text: string): Record<string, unknown> | null {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* try earlier line */ }
  }
  return null;
}

function failureDetail(error: unknown): string {
  const failure = error as Error & { stdout?: string | Buffer; stderr?: string | Buffer };
  return String(failure?.stderr || '').trim() || String(failure?.stdout || '').trim() || failure?.message || String(error);
}

export async function buildContractReviewPrompt(
  sourcePath: string,
  role: string,
  mode: string,
  contractType?: string,
  reviewScale: ContractReviewScale = 'auto'
): Promise<ReviewChatMessage[]> {
  const args = ['-B', LLM_REVIEW_SCRIPT, 'prompt', '--file', sourcePath, '--role', role, '--mode', mode, '--scale', reviewScale];
  if ((contractType || '').trim()) args.push('--type', String(contractType).trim());
  let stdout = '';
  try {
    ({ stdout } = await execPythonAsync(args, { cwd: CONTRACT_SKILL_ROOT, timeout: 30_000, maxBuffer: 32 * 1024 * 1024, env: pythonEnv() }));
  } catch (error) {
    throw new ContractReviewModelError(`准备合同审查协议输入失败：${failureDetail(error).slice(-500)}`, 500, 'CONTRACT_LLM_PREPARE_FAILED');
  }
  const parsed = parseTrailingJson(stdout);
  if (!parsed || parsed.success === false || !Array.isArray(parsed.messages)) {
    throw new ContractReviewModelError(`准备合同审查协议输入失败：${String(parsed?.error || stdout).slice(-500)}`, 500, 'CONTRACT_LLM_PREPARE_FAILED');
  }
  const messages: ReviewChatMessage[] = [];
  for (const item of parsed.messages as Array<Record<string, unknown>>) {
    if (!item || !['system', 'user', 'assistant'].includes(String(item.role)) || typeof item.content !== 'string' || !item.content.trim()) {
      throw new ContractReviewModelError('准备合同审查协议输入失败：技能返回了无效消息', 500, 'CONTRACT_LLM_PREPARE_FAILED');
    }
    messages.push({ role: item.role as ReviewChatMessage['role'], content: item.content });
  }
  if (!messages.length) throw new ContractReviewModelError('准备合同审查协议输入失败：协议消息为空', 500, 'CONTRACT_LLM_PREPARE_FAILED');
  return messages;
}

export interface RunContractReviewModelInput {
  sourcePath: string;
  draftPath: string;
  reportPath: string;
  role: string;
  mode: string;
  contractType?: string;
  reviewScale?: ContractReviewScale;
  reviewerLabel: string;
  complete: ContractReviewCompletion;
  onAttempt?: (attempt: number, maxAttempts: number) => void;
}

/**
 * Let the LLM review/draft under the skill protocol, then run the deterministic
 * skill validator on its structured draft. Validation failures are returned to
 * the model as concrete feedback and it is asked to correct its complete JSON;
 * nothing is silently skipped and no keyword-rule fallback is substituted.
 */
export async function runContractReviewModel(input: RunContractReviewModelInput): Promise<{ attempts: number; messages: ReviewChatMessage[] }> {
  const reviewScale: ContractReviewScale = input.reviewScale || 'auto';
  const messages = await buildContractReviewPrompt(input.sourcePath, input.role, input.mode, input.contractType, reviewScale);
  let lastRaw = '';
  let feedback = '';
  // After a validation failure reports the Skill-resolved effective scale, the next
  // review pass is told to accept that scale (auto-upgrade feedback, SPEC §5.9).
  let acceptedScale: 'concise' | 'standard' | 'deep' | undefined;
  for (let attempt = 1; attempt <= CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      messages.push({ role: 'assistant', content: lastRaw || '（上轮未返回内容）' });
      messages.push({ role: 'user', content: feedback });
    }
    input.onAttempt?.(attempt, CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS);
    let raw = '';
    try {
      raw = await input.complete(messages);
    } catch (error) {
      throw new ContractReviewModelError(`调用文本模型失败：${error instanceof Error ? error.message : String(error)}`, 502, 'CONTRACT_LLM_FAILED');
    }
    lastRaw = typeof raw === 'string' ? raw : '';
    fs.writeFileSync(input.draftPath, lastRaw, 'utf8');
    const args = [
      '-B', LLM_REVIEW_SCRIPT, 'review',
      '--file', input.sourcePath,
      '--role', input.role,
      '--mode', input.mode,
      '--draft', input.draftPath,
      '--out', input.reportPath,
      '--emit-docx',
      '--reviewer-label', input.reviewerLabel,
      '--scale', reviewScale
    ];
    if (acceptedScale) args.push('--accepted-scale', acceptedScale);
    if ((input.contractType || '').trim()) args.push('--type', String(input.contractType).trim());
    // execPythonAsync discards callback stdout on non-zero exit; validation failures
    // exit 1 but still carry the structured error list on stdout, so capture both.
    const execution = await new Promise<{ stdout: string; stderr: string; execFailed: boolean }>((resolve) => {
      execFilePython(args, {
        cwd: CONTRACT_SKILL_ROOT,
        timeout: 180_000,
        maxBuffer: 32 * 1024 * 1024,
        env: pythonEnv()
      }, (error, stdout, stderr) => {
        resolve({
          stdout: String(stdout || ''),
          stderr: String(stderr || error?.message || ''),
          execFailed: Boolean(error)
        });
      });
    });
    const { stdout, stderr, execFailed } = execution;
    const parsed = parseTrailingJson(stdout);
    if (!execFailed && parsed?.success === true && fs.existsSync(input.reportPath)) {
      return { attempts: attempt, messages };
    }
    const validationErrors = parsed && parsed.success === false && Array.isArray(parsed.errors)
      ? (parsed.errors as unknown[]).map(String).filter(Boolean)
      : [];
    const retriable = parsed && parsed.success === false && (parsed.stage === 'validation' || parsed.stage === 'parse') && validationErrors.length > 0;
    if (retriable && attempt < CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS) {
      const reportedScale = parsed && typeof parsed.effective_scale === 'string' ? parsed.effective_scale : '';
      if (reportedScale === 'concise' || reportedScale === 'standard' || reportedScale === 'deep') acceptedScale = reportedScale;
      feedback = [
        '上一轮输出未通过合同审查技能的确定性校验，未写入任何修订或报告。',
        '请逐项修正下列问题，然后重新输出完整、严格符合协议的单个 JSON 对象（不要 Markdown 围栏或额外解释）：',
        ...validationErrors.slice(0, 20).map((message, index) => `${index + 1}. ${message}`),
        '提醒：quote/target_quote 必须逐字来自给定正文块；target_quote 必须是可编辑 non-table 段落中的完整句段；可执行 revised 不得含占位符或编造未知事实；缺失事实请改为 advice_only 并写入 questions。'
      ].join('\n');
      continue;
    }
    if (retriable) {
      throw new ContractReviewModelError(
        `模型输出经 ${CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS} 次尝试仍未通过技能校验：${validationErrors.slice(0, 6).join('；')}`,
        422,
        'CONTRACT_LLM_OUTPUT_INVALID'
      );
    }
    const detail = String(stderr || parsed?.error || '').trim() || String(stdout || '').trim();
    throw new ContractReviewModelError(`合同审查工具执行失败：${detail.slice(-800)}`, 500, 'CONTRACT_LLM_TOOL_FAILED');
  }
  throw new ContractReviewModelError('模型审查未能完成', 422, 'CONTRACT_LLM_OUTPUT_INVALID');
}
