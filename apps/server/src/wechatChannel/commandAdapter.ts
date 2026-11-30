/**
 * 微信指令白名单。全部指令自包含、不设默认案件，避免远程消息落到别的案卷。
 * P0 覆盖三类用例：远程询问信息、发送链接归档、远程起草受理。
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

const HELP_LINES = [
  '微信助理可用指令（每条自带定位，不设默认案件）：',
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

function findCase(keyword: string) {
  const cases = listCases().filter((c) => !c.excluded);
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
  options: { confirmArchive: boolean }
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
    const cases = listCases().filter((c) => !c.excluded);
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
    const target = findCase(keyword);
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
    const target = findCase(body);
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

  return { text: '未识别的指令。发送 /help 查看可用指令。' };
}
