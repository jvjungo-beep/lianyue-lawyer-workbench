/**
 * 微信指令：斜杠快捷指令 + 自然语言直接作答。
 *
 * 自然语言不做「先锁定案件再回答」的门禁：
 * answerGlobally 直接从用户原话取检索词，跨案件检索已解析材料，
 * 交给对话模型直接回答（例如找身份证号就原样给出）。
 * 规则只负责明确的斜杠指令与归档，判定和回答都由模型完成。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { DocumentAnalysis } from '@litigation/shared';
import { listCases } from '../db.js';
import type { AgentPresentedFile } from '../dshBridge.js';
import {
  createTaskRun,
  finishTaskRun,
  getDashboardData,
  listDeadlines,
  listTasks
} from '../workflowService.js';
import { runWechatAgent } from './agentRuntime.js';
import {
  downloadZxfwDocuments,
  extractDeliveryLink,
  type SmsDeliveryLink,
  type SmsDownloadedFile
} from '../smsDelivery.js';
import type { GlobalAnswerOptions } from './globalAnswer.js';
import { assertSafeWechatDataRoot, wechatInboxDir, type PendingArchive } from './store.js';
import {
  handleTeamTodoCommand,
  isWechatHelpRequest,
  wechatTodoOperationId,
  type TeamTodoGateway,
  type WechatMessageContext,
  type WechatSenderContext
} from './teamTodoIntent.js';

export interface CommandResult {
  text: string;
  taskId?: string;
  caseId?: string;
  todoId?: string;
  degraded?: boolean;
  /** DSH present 声明的待发送附件；路径只来自结构化事件，不解析模型文本。 */
  presentedFiles?: AgentPresentedFile[];
  pendingArchive?: PendingArchive;
  /** 法院短信的一批 PDF，由 service 整批确认、登记与清理。 */
  pendingArchiveBatch?: PendingArchive[];
  /** 下载并已确认保留的文件，由 service 登记到 downloadedFiles。 */
  downloadedFile?: ConfirmedFile;
  downloadedFiles?: ConfirmedFile[];
  /** 需要后台异步识别的文件（本地文字层为空时可能走远程 MinerU，耗时可达数分钟，不阻塞微信长轮询）。 */
  deferredIntake?: DeferredIntake;
  deferredIntakes?: DeferredIntake[];
}

export interface DeferredIntake {
  filePath: string;
  fileName: string;
  url: string;
  /** 同一条法院短信共用批次号；整批只询问一次归档方式。 */
  batchId?: string;
  /** 法院短信：整批识别完成后由 service 统一发问并进入归档决策。 */
  trackDecision?: boolean;
}

export interface CaseLite {
  id: string;
  name: string;
  caseNumber?: string;
  excluded?: boolean;
}

export interface WechatCommandOptions {
  confirmArchive: boolean;
  /** 完整入站上下文，用于团队绑定、幂等与发送人审计。 */
  sender?: WechatSenderContext;
  message?: WechatMessageContext;
  /** 注入团队服务与自然语言分类器（测试用）；生产不传。 */
  teamTodoGateway?: TeamTodoGateway;
  teamTodoClassifier?: (text: string) => Promise<unknown>;
  /** 注入全局作答（测试用）；不传则真实检索台账并调用对话模型。 */
  globalAnswer?: GlobalAnswerOptions;
  /** 注入案件列表（测试用）；不传则读本地台账。 */
  cases?: CaseLite[];
  /** 下列窄接口只用于隔离测试；生产缺省仍走现有服务。 */
  dashboard?: typeof getDashboardData;
  deadlineLister?: typeof listDeadlines;
  taskLister?: typeof listTasks;
  taskCreator?: typeof createTaskRun;
  taskFinisher?: typeof finishTaskRun;
  downloader?: typeof downloadUrl;
  courtDownloader?: typeof downloadZxfwDocuments;
  /** 测试注入；生产始终进入发送人级 dsh/direct 模型主控。 */
  agentRunner?: typeof runWechatAgent;
}

const HELP_LINES = [
  '微信助理：直接问就行，我会跨案件检索案卷材料后回答，不用先指定案件。',
  '例如：「黄伟俊的身份证号是多少」→ 直接找材料里的号码发给你。',
  '/help — 显示本说明',
  '/今日 — 今日待办、逾期节点与在办案件概览',
  '/案件 <关键词> — 按案件名或案号检索',
  '/待办 <案号或案件名> — 查看该案待办节点',
  '/团队待办 <内容> — 记录团队待办（无需绑定微信身份）',
  '/派活 <姓名> <内容> — 给唯一精确匹配的团队成员派活（无需绑定）',
  '/任务 — 最近后台任务状态',
  '/归档 <链接> — 下载法院链接到本机暂存区（默认需回复「确认」）',
  '/起草 <内容> 或 /问 <内容> — 受理为工作台任务并回执',
  '直接发送一条 http(s) 链接也按归档处理。',
  '结果只回摘要；完整内容回工作台「微信助理」卡片查看。'
];

function allCases(options: WechatCommandOptions): CaseLite[] {
  return options.cases ?? listCases().filter((c) => !c.excluded);
}

function findCaseMatches(keyword: string, options: WechatCommandOptions): CaseLite[] {
  const cases = allCases(options);
  if (!keyword.trim()) return [];
  const k = keyword.trim().toLowerCase();
  const values = (caseItem: CaseLite) => [caseItem.name, caseItem.caseNumber || '', caseItem.id];
  const exact = cases.filter((caseItem) => values(caseItem).some((value) => value.trim().toLowerCase() === k));
  if (exact.length) return exact;
  return cases.filter((caseItem) => values(caseItem).some((value) => value.toLowerCase().includes(k)));
}

function findCasesMentionedInText(body: string, options: WechatCommandOptions): CaseLite[] {
  const cases = allCases(options);
  const normalized = body.trim().toLowerCase();
  const values = (caseItem: CaseLite) => [caseItem.name, caseItem.caseNumber || '', caseItem.id].filter(Boolean);
  const fullyMentioned = cases.filter((caseItem) => values(caseItem).some((value) => normalized.includes(value.toLowerCase())));
  if (fullyMentioned.length) return fullyMentioned;
  const tokens = normalized.split(/\s+/).filter((token) => token.length >= 2);
  return cases.filter((caseItem) => values(caseItem).some((value) => {
    const lowered = value.toLowerCase();
    return tokens.some((token) => lowered.includes(token) || token.includes(lowered));
  }));
}

function caseLabel(c: { name: string; caseNumber?: string }): string {
  return `${c.name}${c.caseNumber ? `（${c.caseNumber}）` : ''}`;
}

function todayOverview(options: WechatCommandOptions): CommandResult {
  try {
    const data = (options.dashboard || getDashboardData)();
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

const KNOWN_EXTENSIONS = [
  'pdf', 'ofd', 'doc', 'docx', 'xls', 'xlsx', 'jpg', 'jpeg', 'png', 'zip', 'xml', 'txt'
];

/** 税务/法院下载接口常返回无扩展名的路径，按魔数与 Content-Type 补正确后缀。 */
function fileExtension(buffer: Buffer, contentType: string, rawName: string): string {
  const lower = rawName.toLowerCase();
  for (const ext of KNOWN_EXTENSIONS) {
    if (lower.endsWith(`.${ext}`)) return ext;
  }
  const head = buffer.subarray(0, 8);
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (head[0] === 0xd0 && head[1] === 0xcf) return 'doc';
  if (head[0] === 0x89 && head[1] === 0x50) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpg';
  const ct = contentType.toLowerCase();
  if (ct.includes('pdf')) return 'pdf';
  if (ct.includes('ofd')) return 'ofd';
  if (ct.includes('wordprocessingml')) return 'docx';
  if (ct.includes('msword')) return 'doc';
  if (ct.includes('spreadsheetml')) return 'xlsx';
  if (ct.includes('ms-excel')) return 'xls';
  if (ct.includes('png')) return 'png';
  if (ct.includes('jpeg')) return 'jpg';
  if (ct.includes('zip')) return 'zip';
  if (ct.includes('xml')) return 'xml';
  // 电子发票 OFD 是 zip 容器；文件名带 .docx 的情况上面已覆盖
  if (head[0] === 0x50 && head[1] === 0x4b) return 'ofd';
  return 'bin';
}

function isHtmlDocument(buffer: Buffer, contentType = ''): boolean {
  if (contentType.toLowerCase().includes('text/html')) return true;
  const prefix = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return prefix.startsWith('<!doctype html') || prefix.startsWith('<html');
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
  const contentType = response.headers.get('content-type') || '';
  const maxBytes = 20 * 1024 * 1024;
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > maxBytes) throw new Error('文件超过 20MiB，未下载');
  let buffer: Buffer;
  if (response.body) {
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('文件超过 20MiB，未下载');
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    buffer = Buffer.concat(chunks, total);
  } else {
    buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) throw new Error('文件超过 20MiB，未下载');
  }
  if (buffer.byteLength === 0) throw new Error('下载内容为空');
  if (isHtmlDocument(buffer, contentType)) {
    throw new Error('下载结果是 HTML 网页，不是可归档文件，已停止保存，未生成 .bin 附件');
  }
  const rawName = decodeURIComponent(path.basename(parsed.pathname)) || `download-${Date.now()}`;
  const ext = fileExtension(buffer, contentType, rawName);
  const stem = rawName.toLowerCase().endsWith(`.${ext}`)
    ? rawName.slice(0, -(ext.length + 1))
    : rawName;
  const fileName = `${stem.replace(/[^\w\u4e00-\u9fa5.\-]/g, '_').slice(0, 110)}.${ext}`;
  const dir = path.join(wechatInboxDir(), 'incoming');
  assertSafeWechatDataRoot(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, `${Date.now()}-${fileName}`);
  fs.writeFileSync(filePath, buffer, { mode: 0o600 });
  return { fileName, filePath, size: buffer.byteLength };
}

interface SavedCourtDocument {
  fileName: string;
  filePath: string;
  size: number;
}

function saveCourtDocuments(files: SmsDownloadedFile[]): SavedCourtDocument[] {
  for (const file of files) {
    if (!file.filename.toLowerCase().endsWith('.pdf') || file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new Error('法院专用通道返回了非 PDF 内容，已停止保存');
    }
  }
  const dir = path.join(wechatInboxDir(), 'incoming');
  assertSafeWechatDataRoot(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamp = Date.now();
  const usedNames = new Set<string>();
  return files.map((file, index) => {
    const rawBase = path.basename(file.filename).replace(/\.pdf$/i, '');
    const base = rawBase.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 110) || `法院文书_${index + 1}`;
    let fileName = `${base}.pdf`;
    for (let suffix = 2; usedNames.has(fileName); suffix += 1) fileName = `${base}（${suffix}）.pdf`;
    usedNames.add(fileName);
    const filePath = path.join(dir, `${stamp}-${index + 1}-${fileName}`);
    fs.writeFileSync(filePath, file.buffer, { mode: 0o600 });
    return { fileName, filePath, size: file.buffer.byteLength };
  });
}

export async function handleCourtDelivery(
  link: Extract<SmsDeliveryLink, { kind: 'zxfw' }>,
  options: WechatCommandOptions
): Promise<CommandResult> {
  try {
    const downloaded = await (options.courtDownloader || downloadZxfwDocuments)(link);
    if (!downloaded.files.length) {
      const reasons = downloaded.failures.length ? `：${downloaded.failures.join('；')}` : '';
      return { text: `未能下载到有效法院 PDF${reasons}。未把平台网页保存为附件，也未生成 .bin 文件。` };
    }
    const saved = saveCourtDocuments(downloaded.files);
    const failures = downloaded.failures.length ? `\n\n部分文书未下载：${downloaded.failures.join('；')}` : '';
    const filesText = saved.map((file) => `• ${file.fileName}（${(file.size / 1024).toFixed(0)} KB）`).join('\n');
    const prefix = `已通过法院送达专用通道自动下载并保留 ${saved.length} 份 PDF：\n${filesText}${failures}`;
    const hint =
      '\n\n正在后台识别整批文书、关联案件与期限；识别结果只保存在工作台待预览确认，不会自动发送消息或写入业务待办。';
    // 法院短信按用户要求自动保留，不再先问「确认」；后续只询问整批归档到哪里。
    const confirmed = confirmArchiveBatch(saved.map((file) => ({ ...file, url: link.url })));
    const batchId = `court_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    return {
      text: `${prefix}${hint}`,
      downloadedFiles: confirmed.map((item) => item.file),
      deferredIntakes: confirmed.map((item) => ({
        filePath: item.file.filePath,
        fileName: item.file.fileName,
        url: link.url,
        batchId,
        trackDecision: true
      }))
    };
  } catch (err) {
    return {
      text: `法院文书下载失败：${err instanceof Error ? err.message : String(err)}。未把平台网页保存为附件，也未生成 .bin 文件。`
    };
  }
}

export interface ConfirmedFile {
  fileName: string;
  filePath: string;
  size: number;
  url: string;
  summary?: string;
  documentAnalysis?: DocumentAnalysis;
  sourceMessageId?: string;
  sourceContextToken?: string;
  sourceBindingEpoch?: number;
  sourceFromUserId?: string;
}

function summaryBlock(summary?: string): string {
  return summary ? `\n\n【文件内容摘要】\n${summary}` : '';
}

function assertConfirmableArchive(pending: PendingArchive): void {
  if (!fs.existsSync(pending.filePath)) return;
  const source = fs.readFileSync(pending.filePath);
  if (isHtmlDocument(source)) {
    throw new Error('暂存内容是 HTML 网页，不是可归档文件，不能确认保留；请重新发送原始法院短信或链接');
  }
}

export function confirmArchive(pending: PendingArchive): { text: string; file: ConfirmedFile } {
  assertConfirmableArchive(pending);
  const dir = path.join(wechatInboxDir(), 'confirmed');
  assertSafeWechatDataRoot(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, path.basename(pending.filePath));
  if (fs.existsSync(pending.filePath)) fs.renameSync(pending.filePath, target);
  const size = pending.size ?? (fs.existsSync(target) ? fs.statSync(target).size : 0);
  return {
    text: `已保留 ${pending.fileName}（${(size / 1024).toFixed(0)} KB）。可在工作台「微信助理」卡片打开，或另存到案卷。${summaryBlock(pending.summary)}`,
    file: {
      fileName: pending.fileName,
      filePath: target,
      size,
      url: pending.url,
      ...(pending.sourceMessageId ? { sourceMessageId: pending.sourceMessageId } : {}),
      ...(pending.sourceContextToken ? { sourceContextToken: pending.sourceContextToken } : {}),
      ...(pending.sourceBindingEpoch !== undefined ? { sourceBindingEpoch: pending.sourceBindingEpoch } : {}),
      ...(pending.sourceFromUserId ? { sourceFromUserId: pending.sourceFromUserId } : {}),
      summary: pending.summary,
      documentAnalysis: pending.documentAnalysis
    }
  };
}

/** 先核验整批再移动任何文件，避免前几个已确认、后面才发现 HTML 的半批状态。 */
export function confirmArchiveBatch(pending: PendingArchive[]): Array<{ text: string; file: ConfirmedFile }> {
  for (const item of pending) assertConfirmableArchive(item);
  return pending.map((item) => confirmArchive(item));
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
  if (isWechatHelpRequest(raw)) return { text: HELP_LINES.join('\n') };

  // 微信身份绑定只用于团队待办的可选署名，不是任何查询或操作的前置条件。

  if (text === '/今日' || text === '今日' || text === '/today') return todayOverview(options);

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
    const matches = findCaseMatches(keyword, options);
    if (matches.length > 1) {
      return { text: [`「${keyword}」匹配到多个案件，请改用完整案号或更精确的案件名；未读取任何案件待办。`, ...matches.slice(0, 8).map((c) => `• ${caseLabel(c)}`)].join('\n') };
    }
    const target = matches[0];
    if (!target) return { text: '未找到案件，请用 /待办 <案号或案件名关键词>' };
    const list = (options.deadlineLister || listDeadlines)(target.id).filter((d) => !d.completedAt).slice(0, 8);
    if (!list.length) return { text: `${caseLabel(target)} 暂无未完成节点。` };
    return {
      text: [`${caseLabel(target)} 待办：`, ...list.map((d) => `• ${d.eventDate} ${d.title}`)].join('\n'),
      caseId: target.id
    };
  }

  if (text === '/任务' || text === '/tasks') {
    const tasks = (options.taskLister || listTasks)().slice(0, 8);
    if (!tasks.length) return { text: '暂无后台任务记录。' };
    return { text: tasks.map((t) => `• ${t.id} ${t.status} ${t.title}`).join('\n') };
  }

  const explicitTeamSlash = /^\/(团队待办|派活)(?:\s|$)/.test(text);
  if (explicitTeamSlash) {
    const teamTodo = await handleTeamTodoCommand(raw, {
      sender: options.sender,
      message: options.message,
      gateway: options.teamTodoGateway,
      classifyIntent: options.teamTodoClassifier,
      loadCases: () => allCases(options)
    });
    if (teamTodo.handled) {
      return {
        text: teamTodo.text || '团队待办处理结果不明确，请在工作台核对。',
        todoId: teamTodo.todoId,
        caseId: teamTodo.caseId
      };
    }
  }

  // 法院短信必须走确定性下载通道：即使整条短信是自然语言，也在交给模型前
  // 先识别 zxfw 链接并自动下载、排队识别，避免模型自由发挥漏掉附件。
  const urlMatch = text.match(/https?:\/\/\S+/);
  const deliveryLink = urlMatch ? extractDeliveryLink(text) : null;
  if (deliveryLink?.kind === 'zxfw') return handleCourtDelivery(deliveryLink, options);

  if (!text.startsWith('/')) {
    try {
      const result = await (options.agentRunner || runWechatAgent)({
        context: {
          rawText: raw,
          fromUserId: options.message?.fromUserId || options.sender?.fromUserId || 'unknown',
          operationId: wechatTodoOperationId(raw, options.sender, options.message),
          confirmArchive: options.confirmArchive
        },
        testOptions: options
      });
      return {
        text: result.finalText || (result.presentedFiles?.length ? '' : '（本次没有生成回答，请稍后重试）'),
        presentedFiles: result.presentedFiles,
        caseId: result.caseId,
        todoId: result.todoId,
        taskId: result.taskId,
        degraded: (result as typeof result & { degraded?: boolean }).degraded
      };
    } catch (err) {
      return { text: `本次查询未完成：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (text.startsWith('/归档') || urlMatch) {
    const url = urlMatch?.[0];
    if (!url) return { text: '请提供 http(s) 链接，例如 /归档 https://…' };
    try {
      const downloaded = await (options.downloader || downloadUrl)(url);
      const pending: PendingArchive = { ...downloaded, url };
      const hint = '\n\n正在后台识别文件内容、关联案件与期限；识别结果只保存在工作台待预览确认，不会自动发送消息或写入业务待办。';
      if (options.confirmArchive) {
        return {
          text: `已下载 ${downloaded.fileName}（${(downloaded.size / 1024).toFixed(0)} KB）。${hint}\n\n回复「确认」保留，之后可在工作台「微信助理」卡片打开或另存到案卷；回复「取消」丢弃。`,
          pendingArchive: pending,
          deferredIntake: {
            filePath: downloaded.filePath,
            fileName: downloaded.fileName,
            url
          }
        };
      }
      const confirmed = confirmArchive(pending);
      // 无确认直留会把文件移动到 confirmed/，后台识别必须使用移动后的真实路径。
      return {
        text: confirmed.text + hint,
        downloadedFile: confirmed.file,
        deferredIntake: {
          filePath: confirmed.file.filePath,
          fileName: confirmed.file.fileName,
          url
        }
      };
    } catch (err) {
      return { text: `归档下载失败：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (text.startsWith('/起草') || text.startsWith('/问')) {
    const body = text.replace(/^\/(起草|问)\s*/, '').trim() || '（未填写内容）';
    const matches = findCasesMentionedInText(body, options);
    if (matches.length > 1) {
      return { text: [`指令匹配到多个案件，请补充完整案号或更精确的案件名；未创建任务。`, ...matches.slice(0, 8).map((c) => `• ${caseLabel(c)}`)].join('\n') };
    }
    const target = matches[0];
    if (target) {
      const task = (options.taskCreator || createTaskRun)({
        caseId: target.id,
        title: `微信远程：${body.slice(0, 40)}`,
        inputSummary: body
      });
      (options.taskFinisher || finishTaskRun)(task.id, 'waiting_approval', {
        outputSummary: '微信远程受理，待工作台确认执行'
      });
      return {
        text: `已受理案件指令\n任务 ${task.id}，回工作台「办案」页确认生成。`,
        taskId: task.id,
        caseId: target.id
      };
    }
    return {
      text: `已受理案件指令\n指令未包含可定位的案号或案件名，回工作台选择案件后执行。`
    };
  }

  if (text.startsWith('/')) {
    return {
      text: `未识别的快捷指令「${text.split(/\s+/)[0]}」。发送 /help 查看可用指令，或直接把问题用自然语言说出来。`
    };
  }

  return { text: '本次处理未完成：未能进入微信 dsh 主通道。' };
}
