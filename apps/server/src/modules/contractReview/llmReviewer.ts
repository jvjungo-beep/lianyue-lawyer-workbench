import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../../config.js';
import { createModelClient, describeActualModel, getModelRequestDefaults, MODEL_TASK_TIMEOUT_MS, resolveChatModel } from '../../modelProvider.js';
import { execFilePython, execPythonAsync } from '../../pythonRuntime.js';
import type { ContractReviewScale, QwenReasoningEffort } from '@litigation/shared';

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
export function resolveContractReviewCompletion(effortOverride?: QwenReasoningEffort): ReviewCompletionResolution {
  if (completionOverride === null) {
    return { label: '未启用', blockedMessage: '文本模型审查通道已被禁用，未发起任何合同审查或外呼' };
  }
  if (typeof completionOverride === 'function') {
    return { complete: completionOverride, label: '测试模型桩（未调用外部模型）' };
  }
  try {
    const model = resolveChatModel(effortOverride);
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
      }, { timeout: MODEL_TASK_TIMEOUT_MS });
      const choice = completion.choices[0];
      if (choice?.finish_reason === 'length') {
        // 口子：用户 2026-12-22 决定暂不做“单次输出超上限 → 多 part 模型生成”；这里给出明确提示并失败，
        // 后续如需要，可在此错误分支后接入按章节/分块的多 part 生成（详见 SPEC §5.10/§13.3）。
        throw new Error('模型输出达到 token 上限（finish_reason=length），合同审查 JSON 不完整。当前版本不自动拆分多次生成（该口子预留）；请改用输出上限更高的模型或缩小审查范围后重试。');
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
  /** 补参数重审：律师/委托人逐项补充确认的事实清单（JSON 文件）。 */
  supplementPath?: string;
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
function parseLooseJson(text: string): Record<string, unknown> | null {
  let raw = String(text || '').trim();
  if (raw.startsWith('```')) raw = raw.replace(/^```[a-zA-Z0-9_-]*\s*/, '').replace(/\s*```$/, '').trim();
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { /* fall through to brace extraction */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch { /* ignore */ }
  }
  return null;
}

function applySupplementContext(messages: ReviewChatMessage[], supplementPath?: string): void {
  if (!supplementPath) return;
  if (!fs.existsSync(supplementPath)) throw new ContractReviewModelError('补参数上下文文件不存在，无法重审', 500, 'CONTRACT_LLM_PREPARE_FAILED');
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(supplementPath, 'utf8'));
  } catch (error) {
    throw new ContractReviewModelError('补参数上下文不是合法 JSON：' + (error instanceof Error ? error.message : String(error)), 500, 'CONTRACT_LLM_PREPARE_FAILED');
  }
  const answers = Array.isArray(parsed) ? parsed as Array<Record<string, unknown>> : [];
  if (!answers.length) throw new ContractReviewModelError('补参数上下文为空', 400, 'CONTRACT_SUPPLEMENT_INVALID');
  const lines = answers.map((item, i) => {
    const qid = typeof item.question_id === 'string' ? item.question_id : '';
    const issue = typeof item.issue === 'string' ? item.issue : '';
    const ask = typeof item.ask === 'string' ? item.ask.trim() : '';
    const answer = typeof item.answer === 'string' ? item.answer : '';
    return String(i + 1) + '. [' + qid + '] ' + issue + (ask ? ' · ' + ask : '') + ' → 已确认：' + answer;
  });
  const block = '\n\n【律师/委托人逐项补充确认的事实（已确认前提，优先级高于推断与“待确认”表述；可据此更新原 advice_only/追问对应内容，但不得编造未提供的其他事实）】\n' + lines.join('\n');
  const firstUser = messages.find((m) => m.role === 'user');
  if (firstUser) firstUser.content += block;
}

async function runPythonCapture(args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string; execFailed: boolean }> {
  return new Promise((resolve) => {
    execFilePython(args, { cwd: CONTRACT_SKILL_ROOT, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: pythonEnv() }, (error, stdout, stderr) => {
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || (error ? error.message : '')), execFailed: Boolean(error) });
    });
  });
}

async function getDocumentManifest(sourcePath: string): Promise<Record<string, unknown>> {
  let stdout = '';
  try {
    ({ stdout } = await execPythonAsync(['-B', LLM_REVIEW_SCRIPT, 'manifest', '--file', sourcePath], {
      cwd: CONTRACT_SKILL_ROOT, timeout: 30_000, maxBuffer: 64 * 1024 * 1024, env: pythonEnv()
    }));
  } catch (error) {
    throw new ContractReviewModelError('生成长合同 document_manifest 失败：' + failureDetail(error).slice(-500), 500, 'CONTRACT_LLM_TOOL_FAILED');
  }
  const parsed = parseTrailingJson(stdout);
  if (parsed && parsed.success === true && parsed.manifest && typeof parsed.manifest === 'object') {
    return parsed.manifest as Record<string, unknown>;
  }
  throw new ContractReviewModelError('生成长合同 document_manifest 失败：技能未返回有效 manifest', 500, 'CONTRACT_LLM_TOOL_FAILED');
}

async function buildPythonPromptMessages(args: string[], what: string): Promise<ReviewChatMessage[]> {
  let stdout = '';
  try {
    ({ stdout } = await execPythonAsync(args, { cwd: CONTRACT_SKILL_ROOT, timeout: 30_000, maxBuffer: 64 * 1024 * 1024, env: pythonEnv() }));
  } catch (error) {
    throw new ContractReviewModelError('准备' + what + '失败：' + failureDetail(error).slice(-500), 500, 'CONTRACT_LLM_PREPARE_FAILED');
  }
  const parsed = parseTrailingJson(stdout);
  if (!parsed || parsed.success === false || !Array.isArray(parsed.messages)) {
    throw new ContractReviewModelError('准备' + what + '失败：' + String(parsed?.error || stdout).slice(-500), 500, 'CONTRACT_LLM_PREPARE_FAILED');
  }
  const messages: ReviewChatMessage[] = [];
  for (const item of parsed.messages as Array<Record<string, unknown>>) {
    if (!item || !['system', 'user', 'assistant'].includes(String(item.role)) || typeof item.content !== 'string' || !String(item.content).trim()) {
      throw new ContractReviewModelError('准备' + what + '失败：技能返回了无效消息', 500, 'CONTRACT_LLM_PREPARE_FAILED');
    }
    messages.push({ role: item.role as ReviewChatMessage['role'], content: item.content });
  }
  if (!messages.length) throw new ContractReviewModelError('准备' + what + '失败：协议消息为空', 500, 'CONTRACT_LLM_PREPARE_FAILED');
  return messages;
}

async function buildSegmentPromptMessages(input: RunContractReviewModelInput, reviewScale: string, manifestPath: string, index: number): Promise<ReviewChatMessage[]> {
  const args = ['-B', LLM_REVIEW_SCRIPT, 'segment-prompt', '--file', input.sourcePath, '--role', input.role, '--mode', input.mode, '--scale', reviewScale, '--manifest', manifestPath, '--segment-index', String(index)];
  if ((input.contractType || '').trim()) args.push('--type', String(input.contractType).trim());
  return buildPythonPromptMessages(args, '合同分段审查消息');
}

async function buildSynthesisPromptMessages(input: RunContractReviewModelInput, reviewScale: string, manifestPath: string, resultsPath: string): Promise<ReviewChatMessage[]> {
  const args = ['-B', LLM_REVIEW_SCRIPT, 'synthesis-prompt', '--file', input.sourcePath, '--role', input.role, '--mode', input.mode, '--scale', reviewScale, '--manifest', manifestPath, '--segment-results', resultsPath];
  if ((input.contractType || '').trim()) args.push('--type', String(input.contractType).trim());
  return buildPythonPromptMessages(args, '合同全局合议消息');
}

async function validateSegmentDraftViaSkill(sourcePath: string, manifestPath: string, index: number, draftPath: string): Promise<Record<string, unknown> | null> {
  const capture = await runPythonCapture(['-B', LLM_REVIEW_SCRIPT, 'segment-validate', '--file', sourcePath, '--manifest', manifestPath, '--segment-index', String(index), '--draft', draftPath], 60_000);
  return parseTrailingJson(capture.stdout);
}

async function runSegmentMapStage(input: RunContractReviewModelInput, reviewScale: string, manifestPath: string, manifest: Record<string, unknown>): Promise<unknown[]> {
  const segments = Array.isArray(manifest.segments) ? manifest.segments as Array<Record<string, unknown>> : [];
  const segDir = path.join(path.dirname(input.reportPath), 'segments');
  fs.mkdirSync(segDir, { recursive: true });
  const statePath = path.join(segDir, 'state.json');
  const state: Record<string, unknown> = { stage: 'segment_map', segment_count: segments.length, completed_segments: 0 };
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  const results: unknown[] = [];
  for (const seg of segments) {
    const idx = Number(seg.index || (results.length + 1));
    const segId = String(seg.segment_id || ('seg-' + String(idx).padStart(2, '0')));
    const messages = await buildSegmentPromptMessages(input, reviewScale, manifestPath, idx);
    applySupplementContext(messages, input.supplementPath);
    let raw = '';
    let parsed: Record<string, unknown> | null = null;
    let feedback = '';
    for (let sattempt = 1; sattempt <= 3; sattempt += 1) {
      if (sattempt > 1) {
        messages.push({ role: 'assistant', content: raw || '（上轮未返回内容）' });
        messages.push({ role: 'user', content: feedback });
      }
      let response = '';
      try {
        response = await input.complete(messages);
      } catch (error) {
        throw new ContractReviewModelError('调用文本模型失败（分段 ' + segId + '）：' + (error instanceof Error ? error.message : String(error)), 502, 'CONTRACT_LLM_FAILED');
      }
      raw = typeof response === 'string' ? response : '';
      const draftFile = path.join(segDir, segId + '.draft.json');
      fs.writeFileSync(draftFile, raw, 'utf8');
      const verdict = await validateSegmentDraftViaSkill(input.sourcePath, manifestPath, idx, draftFile);
      if (verdict && verdict.success === true) {
        parsed = parseLooseJson(raw);
        if (parsed) break;
        feedback = '上一轮分段输出不是合法 JSON 对象，请重新输出严格 JSON。';
        continue;
      }
      const errs = verdict && Array.isArray(verdict.errors) ? (verdict.errors as unknown[]).map(String) : ['分段技能校验未返回有效结果'];
      feedback = ['上一轮分段结果未通过校验，请逐项修正后重新输出本段完整 JSON 对象：', ...errs.slice(0, 20).map((message, i) => String(i + 1) + '. ' + message)].join('\n');
    }
    if (!parsed) {
      throw new ContractReviewModelError('长合同分段 ' + segId + ' 输出经 3 次仍未通过分段校验', 422, 'CONTRACT_LLM_SEGMENT_INVALID');
    }
    fs.writeFileSync(path.join(segDir, segId + '.result.json'), JSON.stringify(parsed, null, 2), 'utf8');
    results.push(parsed);
    state.completed_segments = results.length;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  }
  const resultsPath = path.join(segDir, 'segment_results.json');
  fs.writeFileSync(resultsPath, JSON.stringify(results, null, 2), 'utf8');
  state.stage = 'global_synthesis';
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return results;
}

export async function runContractReviewModel(input: RunContractReviewModelInput): Promise<{ attempts: number; messages: ReviewChatMessage[] }> {
  const reviewScale: ContractReviewScale = input.reviewScale || 'auto';
  const reviewDir = path.dirname(input.reportPath);
  const manifestPath = path.join(reviewDir, 'document_manifest.json');
  const manifest = await getDocumentManifest(input.sourcePath);
  const segmentCount = Number(manifest.segment_count || 0);
  let messages: ReviewChatMessage[];
  let manifestArg: string | null = null;
  if (segmentCount > 1) {
    fs.mkdirSync(reviewDir, { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    manifestArg = manifestPath;
    await runSegmentMapStage(input, reviewScale, manifestPath, manifest);
    const resultsPath = path.join(reviewDir, 'segments', 'segment_results.json');
    messages = await buildSynthesisPromptMessages(input, reviewScale, manifestPath, resultsPath);
  } else {
    messages = await buildContractReviewPrompt(input.sourcePath, input.role, input.mode, input.contractType, reviewScale);
  }
  applySupplementContext(messages, input.supplementPath);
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
      throw new ContractReviewModelError('调用文本模型失败：' + (error instanceof Error ? error.message : String(error)), 502, 'CONTRACT_LLM_FAILED');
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
    if (manifestArg) args.push('--manifest', manifestArg);
    if ((input.contractType || '').trim()) args.push('--type', String(input.contractType).trim());
    // execPythonAsync discards callback stdout on non-zero exit; validation failures
    // exit 1 but still carry the structured error list on stdout, so capture both.
    const execution = await runPythonCapture(args, 180_000);
    const { stdout, stderr, execFailed } = execution;
    const parsed = parseTrailingJson(stdout);
    if (!execFailed && parsed?.success === true && fs.existsSync(input.reportPath)) {
      if (segmentCount > 1) {
        try {
          const state = JSON.parse(fs.readFileSync(path.join(reviewDir, 'segments', 'state.json'), 'utf8')) as Record<string, unknown>;
          state.stage = 'completed';
          state.attempts = attempt;
          fs.writeFileSync(path.join(reviewDir, 'segments', 'state.json'), JSON.stringify(state, null, 2), 'utf8');
        } catch { /* state file is optional audit state */ }
      }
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
        ...validationErrors.slice(0, 20).map((message, index) => String(index + 1) + '. ' + message),
        '提醒：quote/target_quote 必须逐字来自给定正文块；target_quote 必须是可编辑 non-table 段落中的完整句段；可执行 revised 不得含占位符或编造未知事实；缺失事实请改为 advice_only 并写入 questions。'
      ].join('\n');
      continue;
    }
    if (retriable) {
      throw new ContractReviewModelError(
        '模型输出经 ' + CONTRACT_REVIEW_MAX_MODEL_ATTEMPTS + ' 次尝试仍未通过技能校验：' + validationErrors.slice(0, 6).join('；'),
        422,
        'CONTRACT_LLM_OUTPUT_INVALID'
      );
    }
    const detail = String(stderr || parsed?.error || '').trim() || String(stdout || '').trim();
    throw new ContractReviewModelError('合同审查工具执行失败：' + detail.slice(-800), 500, 'CONTRACT_LLM_TOOL_FAILED');
  }
  throw new ContractReviewModelError('模型审查未能完成', 422, 'CONTRACT_LLM_OUTPUT_INVALID');
}
