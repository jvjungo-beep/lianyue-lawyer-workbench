/**
 * 微信指令：斜杠快捷指令 + 自然语言询问。
 *
 * 自然语言路径刻意不用规则「判定」案件：
 * 1. recallCases 只做候选召回（把 742 个案件缩到 20 个），不做任何判定；
 * 2. resolveCaseWithModel 由对话模型理解原话、从候选里选案件（或要求澄清）；
 * 3. defaultRunAgent 把原话交给 dsh 内核，带案件材料与法律 MCP 工具真正回答。
 * 规则只负责明确的斜杠指令和降级文案，模型全程干活。
 */
import fs from 'node:fs';
import path from 'node:path';
import { listCases } from '../db.js';
import {
  createTaskRun,
  finishTaskRun,
  getDashboardData,
  listDeadlines,
  listTasks
} from '../workflowService.js';
import { routeCaseCommand } from '../commandRouter.js';
import {
  createModelClient,
  getModelRequestDefaults,
  resolveChatModel
} from '../modelProvider.js';
import { wechatInboxDir, type PendingArchive } from './store.js';

export interface CommandResult {
  text: string;
  taskId?: string;
  caseId?: string;
  pendingArchive?: PendingArchive;
}

export interface CaseLite {
  id: string;
  name: string;
  caseNumber?: string;
  excluded?: boolean;
}

export interface CaseCandidate {
  id: string;
  name: string;
  caseNumber?: string;
}

/** 模型对「用户指的是哪个案件」的判定结果。 */
export interface CaseResolution {
  caseId?: string;
  scope?: 'today';
  clarify?: string;
}

export interface WechatCommandOptions {
  confirmArchive: boolean;
  /** 注入 Agent 执行器（测试用）；不传则走工作台真实 dsh 内核。 */
  runAgent?: (params: { caseId: string; text: string; skillId?: string }) => Promise<string>;
  /** 注入案件判定器（测试用）；不传则由对话模型判定。 */
  resolveCase?: (text: string, candidates: CaseCandidate[]) => Promise<CaseResolution>;
  /** 注入案件列表（测试用）；不传则读本地台账。 */
  cases?: CaseLite[];
}

const HELP_LINES = [
  '微信助理：直接说话即可，由模型理解你的问题、自己找案件和材料来回答。',
  '直接问：「帮我看一下黄伟俊案件里他的身份证号」→ 模型定位案件并读材料作答。',
  '/help — 显示本说明',
  '/今日 — 今日待办、逾期节点与在办案件概览',
  '/案件 <关键词> — 按案件名或案号检索',
  '/待办 <案号或案件名> — 查看该案待办节点',
  '/任务 — 最近后台任务状态',
  '/归档 <链接> — 下载法院链接到本机暂存区（默认需回复「确认」）',
  '/起草 <内容> 或 /问 <内容> — 受理为工作台任务并回执',
  '直接发送一条 http(s) 链接也按归档处理。',
  '结果只回摘要；完整内容回工作台「微信助理」卡片查看。'
];

function allCases(options: WechatCommandOptions): CaseLite[] {
  return options.cases ?? listCases().filter((c) => !c.excluded);
}

function findCase(keyword: string, options: WechatCommandOptions): CaseLite | undefined {
  const cases = allCases(options);
  if (!keyword.trim()) return undefined;
  const k = keyword.trim().toLowerCase();
  return cases.find(
    (c) =>
      c.name.toLowerCase().includes(k) ||
      (c.caseNumber || '').toLowerCase().includes(k) ||
      c.id.toLowerCase().includes(k)
  );
}

function caseLabel(c: { name: string; caseNumber?: string }): string {
  return `${c.name}${c.caseNumber ? `（${c.caseNumber}）` : ''}`;
}

/**
 * 候选召回，仅此而已：只从**用户原话**里取 2~6 字的连续片段与案号样式做检索词，
 * 去台账的案件名/案号里做包含匹配，按最长命中取 Top 20。
 * 不再切案件名猜人名（那会漏掉名字嵌在长片段里的案件），这里**不判定**任何案件，
 * 召回宁多勿漏，判定完全交给模型。
 */
export function recallCases(text: string, options: WechatCommandOptions): CaseCandidate[] {
  const terms = new Set<string>();
  for (const segment of text.replace(/[^\u4e00-\u9fa5A-Za-z0-9（）()]/g, ' ').split(/\s+/)) {
    if (!segment) continue;
    if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
      for (let len = 2; len <= 6; len++) {
        for (let i = 0; i + len <= segment.length; i++) terms.add(segment.slice(i, i + len));
      }
    } else {
      terms.add(segment);
    }
  }
  for (const match of text.matchAll(/[（(]?\d{4}[）)]?[^\s，。；]{2,24}号/g)) terms.add(match[0]);
  const termList = [...terms];

  const scored: Array<{ item: CaseLite; score: number }> = [];
  for (const item of allCases(options)) {
    const haystack = `${item.name} ${item.caseNumber || ''}`;
    let score = 0;
    if (item.name && text.includes(item.name)) score = Math.max(score, item.name.length);
    if (item.caseNumber && text.includes(item.caseNumber)) {
      score = Math.max(score, item.caseNumber.length + 4);
    }
    for (const term of termList) {
      if (term.length >= 2 && haystack.includes(term)) score = Math.max(score, term.length);
    }
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 20).map(({ item }) => ({
    id: item.id,
    name: item.name,
    caseNumber: item.caseNumber
  }));
}

function cleanJsonText(raw: string): string {
  return raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
}

/** 由对话模型判定用户指的是哪个案件（或需要澄清 / 是全局今日概览）。 */
async function resolveCaseWithModel(
  text: string,
  candidates: CaseCandidate[]
): Promise<CaseResolution> {
  const model = resolveChatModel();
  if (!model.apiKey && !model.isLocal) throw new Error('未配置对话模型，无法判断案件');
  const client = createModelClient(model);
  const list = candidates.length
    ? candidates
        .map((c, i) => `${i + 1}. ${c.id} | ${c.name}${c.caseNumber ? ' | ' + c.caseNumber : ''}`)
        .join('\n')
    : '（没有召回候选）';
  const completion = await client.chat.completions.create({
    ...getModelRequestDefaults(model),
    messages: [
      {
        role: 'system',
        content: `你是律师工作台的微信助理路由器。用户会用自然语言询问案件相关的事，请判断他指的是哪个案件。只输出 JSON，不要解释，格式为以下三种之一：
{"caseId":"候选列表里的 id"} —— 能确定是某个案件
{"scope":"today"} —— 用户问的是今日待办/开庭/全局概览，不需要具体案件
{"clarify":"中文简短说明需要用户补充什么"} —— 候选有多个可能或描述不足
严格要求：「黄伟俊」和「黄伟」是不同的人，必须按全名区分，不得把较短人名当成较长人名的匹配；不得编造候选列表里不存在的 id；若用户已明确排除某案件（如「不是黄伟」），必须遵守。
候选案件列表：
${list}`
      },
      { role: 'user', content: text }
    ],
    response_format: { type: 'json_object' },
    temperature: 0
  });
  const raw = completion.choices[0]?.message?.content || '{}';
  const parsed = JSON.parse(cleanJsonText(raw)) as CaseResolution;
  if (parsed.caseId) parsed.caseId = String(parsed.caseId).trim();
  return parsed;
}

function todayOverview(): CommandResult {
  try {
    const data = getDashboardData();
    const lines = [
      `今日 ${data.today}`,
      `在办案件 ${data.totalCases} 件 · 待复核材料 ${data.pendingDocuments} 份 · 逾期节点 ${data.overdueDeadlines} 项`
    ];
    const upcoming = (data.upcomingDeadlines || []).slice(0, 5);
    if (upcoming.length) {
      lines.push('近期节点：');
      for (const item of upcoming) lines.push(`• ${item.eventDate} ${item.title}`);
    } else {
      lines.push('近期无待办节点。');
    }
    return { text: lines.join('\n') };
  } catch (err) {
    return { text: `读取今日概览失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

async function defaultRunAgent(caseId: string, text: string, skillId?: string): Promise<string> {
  const task = createTaskRun({
    caseId,
    title: `微信远程：${text.slice(0, 32)}`,
    skillId,
    inputSummary: text
  });
  try {
    // 延迟加载，避免离线测试把 dsh 内核拉起来。
    const { runAgentTurn } = await import('../dshBridge.js');
    const result = await runAgentTurn({
      caseId,
      userMessage: text,
      skillId,
      callbacks: {}
    });
    finishTaskRun(task.id, 'done', { outputSummary: result.finalText.slice(0, 500) });
    return `[任务 ${task.id}] ${result.finalText}`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    finishTaskRun(task.id, 'failed', { errorMessage: message });
    return `本次查证未完成：${message}\n可稍后重试，或回工作台查看处理记录（任务 ${task.id}）。`;
  }
}

async function downloadUrl(url: string): Promise<{ fileName: string; filePath: string; size: number }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('链接格式不正确');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('只支持 http/https 链接');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > 20 * 1024 * 1024) throw new Error('文件超过 20MiB，未下载');
  if (buffer.byteLength === 0) throw new Error('下载内容为空');
  const rawName = decodeURIComponent(path.basename(parsed.pathname)) || `download-${Date.now()}`;
  const fileName = rawName.replace(/[^\w\u4e00-\u9fa5.\-]/g, '_').slice(0, 120);
  const dir = path.join(wechatInboxDir(), 'incoming');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, `${Date.now()}-${fileName}`);
  fs.writeFileSync(filePath, buffer, { mode: 0o600 });
  return { fileName, filePath, size: buffer.byteLength };
}

export function confirmArchive(pending: PendingArchive): { text: string } {
  const dir = path.join(wechatInboxDir(), 'confirmed');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, path.basename(pending.filePath));
  if (fs.existsSync(pending.filePath)) fs.renameSync(pending.filePath, target);
  return {
    text: `已放入待归档区：${pending.fileName}\n回工作台「微信助理」卡片查看，或在收件箱完成正式归档。`
  };
}

export function discardArchive(pending: PendingArchive): void {
  try {
    if (fs.existsSync(pending.filePath)) fs.unlinkSync(pending.filePath);
  } catch {
    // 文件可能已被清理
  }
}

export async function handleWechatCommand(
  raw: string,
  options: WechatCommandOptions
): Promise<CommandResult> {
  const text = raw.trim();
  if (!text || /^(\/help|帮助|指令|菜单)$/.test(text)) return { text: HELP_LINES.join('\n') };

  if (text === '/今日' || text === '今日' || text === '/today') return todayOverview();

  if (text.startsWith('/案件')) {
    const keyword = text.replace(/^\/案件\s*/, '').trim();
    const cases = allCases(options);
    const matched = keyword
      ? cases.filter((c) =>
          `${c.name} ${c.caseNumber || ''} ${c.id}`.toLowerCase().includes(keyword.toLowerCase())
        )
      : cases.slice(0, 8);
    if (!matched.length) return { text: `未找到匹配「${keyword}」的案件。` };
    return { text: matched.slice(0, 8).map((c) => `• ${caseLabel(c)}`).join('\n') };
  }

  if (text.startsWith('/待办')) {
    const keyword = text.replace(/^\/待办\s*/, '').trim();
    const target = findCase(keyword, options);
    if (!target) return { text: '未找到案件，请用 /待办 <案号或案件名关键词>' };
    const list = listDeadlines(target.id).filter((d) => !d.completedAt).slice(0, 8);
    if (!list.length) return { text: `${caseLabel(target)} 暂无未完成节点。` };
    return {
      text: [`${caseLabel(target)} 待办：`, ...list.map((d) => `• ${d.eventDate} ${d.title}`)].join('\n'),
      caseId: target.id
    };
  }

  if (text === '/任务' || text === '/tasks') {
    const tasks = listTasks().slice(0, 8);
    if (!tasks.length) return { text: '暂无后台任务记录。' };
    return { text: tasks.map((t) => `• ${t.id} ${t.status} ${t.title}`).join('\n') };
  }

  const urlMatch = text.match(/https?:\/\/\S+/);
  if (text.startsWith('/归档') || urlMatch) {
    const url = urlMatch?.[0];
    if (!url) return { text: '请提供 http(s) 链接，例如 /归档 https://…' };
    try {
      const downloaded = await downloadUrl(url);
      const pending: PendingArchive = { ...downloaded, url };
      if (options.confirmArchive) {
        return {
          text: `已下载 ${downloaded.fileName}（${(downloaded.size / 1024).toFixed(0)} KB）到本机暂存区。\n回复「确认」放入待归档区，回复「取消」丢弃。`,
          pendingArchive: pending
        };
      }
      return { text: confirmArchive(pending).text };
    } catch (err) {
      return { text: `归档下载失败：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (text.startsWith('/起草') || text.startsWith('/问')) {
    const body = text.replace(/^\/(起草|问)\s*/, '').trim() || '（未填写内容）';
    const route = routeCaseCommand(body);
    const target = findCase(body, options);
    if (target) {
      const task = createTaskRun({
        caseId: target.id,
        title: `微信远程：${body.slice(0, 40)}`,
        skillId: route.skillId,
        inputSummary: body
      });
      finishTaskRun(task.id, 'waiting_approval', {
        outputSummary: '微信远程受理，待工作台确认执行'
      });
      return {
        text: `已受理：${route.reason}（${route.skillId || '通用'}）\n任务 ${task.id}，回工作台「办案」页确认生成。`,
        taskId: task.id,
        caseId: target.id
      };
    }
    return {
      text: `已受理：${route.reason}（${route.skillId || '通用'}）\n指令未包含可定位的案号或案件名，回工作台选择案件后执行。`
    };
  }

  if (text.startsWith('/')) {
    return {
      text: `未识别的快捷指令「${text.split(/\s+/)[0]}」。发送 /help 查看可用指令，或直接把问题用自然语言说出来。`
    };
  }

  // 自然语言：召回（不判定）→ 模型判定 → dsh 带案件材料真正回答。
  const candidates = recallCases(text, options);
  let resolution: CaseResolution;
  try {
    resolution = options.resolveCase
      ? await options.resolveCase(text, candidates)
      : await resolveCaseWithModel(text, candidates);
  } catch (err) {
    const list = candidates.slice(0, 5).map((c) => `• ${caseLabel(c)}`).join('\n');
    return {
      text: `暂时无法判断案件（${err instanceof Error ? err.message : String(err)}）。请补充案号或当事人全名后重发。\n相关案件：\n${
        list || '（无）'
      }`
    };
  }

  if (resolution.scope === 'today') return todayOverview();
  if (resolution.clarify) return { text: resolution.clarify };

  // 模型可能幻觉出不存在的 id，必须校验它确实在召回候选里。
  const target = resolution.caseId
    ? candidates.find((c) => c.id === resolution.caseId)
    : undefined;
  if (!target) {
    const list = candidates.slice(0, 5).map((c) => `• ${caseLabel(c)}`).join('\n');
    return {
      text: `我没能确定你说的是哪个案件。请补充案号或当事人全名后重发。\n相关案件：\n${
        list || '（无）'
      }\n\n只想看今日概览可以发 /今日；完整指令发 /help。`
    };
  }

  const route = routeCaseCommand(text);
  const answer = options.runAgent
    ? await options.runAgent({ caseId: target.id, text, skillId: route.skillId })
    : await defaultRunAgent(target.id, text, route.skillId);
  return { text: answer || '（本次没有生成回答，请稍后重试）', caseId: target.id };
}
