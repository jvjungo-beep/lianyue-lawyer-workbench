/**
 * 微信 iLink Bot 协议客户端（零运行时依赖，仅用 Node 内置 fetch）。
 * 字段对齐 Tencent/openclaw-weixin docs/protocol_zh_CN.md。
 * 只实现本工作台需要的四个端点：取码、查扫码状态、长轮询收消息、发文本。
 */
import crypto from 'node:crypto';

export const DEFAULT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
const CHANNEL_VERSION = '2.4.8';
const BOT_AGENT = 'LitigationHarness';

export interface IlinkMessage {
  message_id?: number;
  seq?: number;
  from_user_id?: string;
  to_user_id?: string;
  client_id?: string;
  message_type?: number;
  message_state?: number;
  item_list?: Array<{
    type?: number;
    text_item?: { text?: string };
    voice_item?: { text?: string };
  }>;
  context_token?: string;
  create_time_ms?: number;
}

export interface QrStatus {
  status: string;
  botToken?: string;
  ilinkBotId?: string;
  baseUrl?: string;
  ilinkUserId?: string;
  redirectHost?: string;
}

export interface UpdatesResult {
  ret: number;
  errcode?: number;
  errmsg?: string;
  msgs: IlinkMessage[];
  getUpdatesBuf: string;
  longpollingTimeoutMs: number;
}

function appClientVersion(): string {
  const parts = CHANNEL_VERSION.split('.').map((v) => Number.parseInt(v, 10) || 0);
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  const patch = parts[2] ?? 0;
  return String(((major << 16) | (minor << 8) | patch) >>> 0);
}

function randomUin(): string {
  return Buffer.from(String(crypto.randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

function appHeaders(): Record<string, string> {
  return {
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': appClientVersion()
  };
}

function botHeaders(botToken: string): Record<string, string> {
  return {
    ...appHeaders(),
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${botToken}`,
    'X-WECHAT-UIN': randomUin()
  };
}

function baseInfo(): { channel_version: string; bot_agent: string } {
  return { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT };
}

async function jsonPost<T>(
  baseUrl: string,
  pathname: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal ? AbortSignal.any([externalSignal, timeout]) : timeout;
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal
  });
  if (!response.ok) throw new Error(`iLink ${pathname} 返回 HTTP ${response.status}`);
  return (await response.json()) as T;
}

export async function requestQrCode(
  baseUrl = DEFAULT_ILINK_BASE_URL,
  localTokens: string[] = []
): Promise<{ qrcode: string; qrcodeImgContent: string }> {
  const data = await jsonPost<{ qrcode?: string; qrcode_img_content?: string }>(
    baseUrl,
    '/ilink/bot/get_bot_qrcode?bot_type=3',
    { local_token_list: localTokens.slice(-10) },
    { ...appHeaders(), AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': randomUin() },
    20_000
  );
  if (!data.qrcode) throw new Error('iLink 未返回二维码内容（qrcode 字段缺失）');
  return { qrcode: data.qrcode, qrcodeImgContent: data.qrcode_img_content || '' };
}

export async function pollQrcodeStatus(
  qrcode: string,
  options: { baseUrl?: string; verifyCode?: string; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<QrStatus> {
  const url = new URL('/ilink/bot/get_qrcode_status', options.baseUrl || DEFAULT_ILINK_BASE_URL);
  url.searchParams.set('qrcode', qrcode);
  if (options.verifyCode) url.searchParams.set('verify_code', options.verifyCode);
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 40_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(url, {
    headers: appHeaders(),
    signal
  });
  if (!response.ok) throw new Error(`iLink 二维码状态查询返回 HTTP ${response.status}`);
  const data = (await response.json()) as Record<string, unknown>;
  return {
    status: String(data.status || 'wait'),
    botToken: typeof data.bot_token === 'string' ? data.bot_token : undefined,
    ilinkBotId: typeof data.ilink_bot_id === 'string' ? data.ilink_bot_id : undefined,
    baseUrl: typeof data.baseurl === 'string' ? data.baseurl : undefined,
    ilinkUserId: typeof data.ilink_user_id === 'string' ? data.ilink_user_id : undefined,
    redirectHost: typeof data.redirect_host === 'string' ? data.redirect_host : undefined
  };
}

export async function getUpdates(params: {
  baseUrl: string;
  botToken: string;
  buf: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<UpdatesResult> {
  const data = await jsonPost<Record<string, unknown>>(
    params.baseUrl,
    '/ilink/bot/getupdates',
    { get_updates_buf: params.buf, base_info: baseInfo() },
    botHeaders(params.botToken),
    params.timeoutMs ?? 40_000,
    params.signal
  );
  return {
    ret: Number(data.ret ?? 0),
    errcode: typeof data.errcode === 'number' ? data.errcode : undefined,
    errmsg: typeof data.errmsg === 'string' ? data.errmsg : undefined,
    msgs: Array.isArray(data.msgs) ? (data.msgs as IlinkMessage[]) : [],
    getUpdatesBuf: typeof data.get_updates_buf === 'string' ? data.get_updates_buf : params.buf,
    longpollingTimeoutMs:
      typeof data.longpolling_timeout_ms === 'number' ? data.longpolling_timeout_ms : 35_000
  };
}

export async function sendText(params: {
  baseUrl: string;
  botToken: string;
  to: string;
  text: string;
  contextToken?: string;
  maxLength?: number;
}): Promise<void> {
  const limit = params.maxLength ?? 1800;
  const text =
    params.text.length > limit
      ? `${params.text.slice(0, limit)}…（已截断，回工作台查看完整结果）`
      : params.text;
  const data = await jsonPost<{ ret?: number; errmsg?: string }>(
    params.baseUrl,
    '/ilink/bot/sendmessage',
    {
      msg: {
        from_user_id: '',
        to_user_id: params.to,
        client_id: `lh_${crypto.randomUUID()}`,
        message_type: 2,
        message_state: 2,
        context_token: params.contextToken || '',
        item_list: [{ type: 1, text_item: { text } }]
      },
      base_info: baseInfo()
    },
    botHeaders(params.botToken),
    20_000
  );
  if (data.ret !== undefined && data.ret !== 0) {
    throw new Error(`iLink 发送失败 ret=${data.ret} ${data.errmsg || ''}`);
  }
}

export function extractMessageText(message: IlinkMessage): string {
  const items = Array.isArray(message.item_list) ? message.item_list : [];
  return items
    .map((item) => item.text_item?.text || item.voice_item?.text || '')
    .filter(Boolean)
    .join('\n')
    .trim();
}
