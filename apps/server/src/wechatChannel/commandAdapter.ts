/**
 * 微信指令：斜杠快捷指令 + 自然语言询问。
 * 不设默认案件：自然语言先从句子里定位案件，再交给工作台现有 Agent 回答，
 * 避免远程消息落到别的案卷；定位不到就回候选让用户补充，绝不猜测。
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

export interface WechatCommandOptions {
  confirmArchive: boolean;
  /** 注入 Agent 执行器（测试用）；不传则走工作台真实 dsh 内核。 */
  runAgent?: (params: { caseId: string; text: string; skillId?: string }) => Promise<string>;
  /** 注入案件列表（测试用）；不传则读本地台账。 */
  cases?: CaseLite[];
}

const HELP_LINES = [
  '微信助理：直接说话即可，也可以发快捷指令。',
  '直接问：「帮我看一下张谢欢案件今天有什么进展」→ 自动定位案件并让工作台 Agent 回答。',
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

/**
 * 从自然语言中定位案件：案件全名 / 案号 / 当事人名（第一个常见分隔符前）。
 * 命中多个时返回候选，由用户明确后再问，绝不自动挑一个。
 */
function findCaseInText(
  text: string,
  options: WechatCommandOptions
): { unique?: CaseLite; candidates: CaseLite[] } {
  const scored: Array<{ item: CaseLite; score: number }> = [];
  for (const item of allCases(options)) {
    const keys: string[] = [item.name, item.caseNumber || ''].filter(Boolean);
    const head = (item.name || '').split(/[与和诉、,，（(\s]/)[0]?.trim() || '';
    if (/^[\u4e00-\u9fa5]{2,8}$/.test(head)) keys.push(head);
    let score = 0;
    for (const key of keys) if (key && text.includes(key)) score = Math.max(score, key.length);
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return {
    unique: scored.length === 1 ? scored[0].item : undefined,
    candidates: scored.slice(0, 5).map((entry) => entry.item)
  };
}

function caseLabel(c: { name: string; caseNumber?: string }): string {
  return `${c.name}${c.caseNumber ? `（${c.caseNumber}）` : ''}`;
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

  if (text === '/今日' || text === '今日' || text === '/today') {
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

  // 斜杠开头的未知指令：给明确提示，不再冷冰冰地回「未识别」。
  if (text.startsWith('/')) {
    return {
      text: `未识别的快捷指令「${text.split(/\s+/)[0]}」。发送 /help 查看可用指令，或直接把问题用自然语言说出来。`
    };
  }

  // 自然语言：先定位案件，再让工作台 Agent 真正回答（不设默认案件）。
  const found = findCaseInText(text, options);
  if (found.candidates.length > 1 && !found.unique) {
    return {
      text: `这句话可能对应多个案件，请补充案号或当事人全名后重发：\n${found.candidates
        .map((c) => `• ${caseLabel(c)}`)
        .join('\n')}`
    };
  }
  if (!found.unique) {
    const recent = allCases(options)
      .slice(0, 5)
      .map((c) => `• ${caseLabel(c)}`)
      .join('\n');
    return {
      text: `我没能确定你说的是哪个案件。请在问题里带上案号或当事人名，例如「张谢欢案件今天有什么进展」。\n最近案件：\n${
        recent || '（暂无已登记案件）'
      }\n\n只想看今日概览可以发 /今日；完整指令发 /help。`
    };
  }

  const route = routeCaseCommand(text);
  const answer = options.runAgent
    ? await options.runAgent({ caseId: found.unique.id, text, skillId: route.skillId })
    : await defaultRunAgent(found.unique.id, text, route.skillId);
  return { text: answer || '（本次没有生成回答，请稍后重试）', caseId: found.unique.id };
}
