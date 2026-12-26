/**
 * 微信 iLink Bot 协议客户端（零运行时依赖，仅用 Node 内置 fetch）。
 * 字段对齐 Tencent/openclaw-weixin docs/protocol_zh_CN.md。
 * 只实现本工作台需要的端点：取码、查扫码状态、长轮询收消息、发文本与文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_ILINK_CDN_BASE_URL = 'https://novac2c.cdn.weixin.qq.com/c2c';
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

/** 限长后的真实发送文本；预览必须展示这段文本，而不是原文。 */
export function applyWechatTextLimit(text: string, maxLength = 1800): string {
  return text.length > maxLength
    ? `${text.slice(0, maxLength)}…（已截断，回工作台查看完整结果）`
    : text;
}

export async function sendText(params: {
  baseUrl: string;
  botToken: string;
  to: string;
  text: string;
  contextToken?: string;
  maxLength?: number;
  /** 幂等键：同一次意图重试沿用同一 clientId，避免通道侧重复投递。 */
  clientId?: string;
}): Promise<void> {
  const text = applyWechatTextLimit(params.text, params.maxLength ?? 1800);
  const data = await jsonPost<{ ret?: number; errmsg?: string }>(
    params.baseUrl,
    '/ilink/bot/sendmessage',
    {
      msg: {
        from_user_id: '',
        to_user_id: params.to,
        client_id: params.clientId || `lh_${crypto.randomUUID()}`,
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

export interface SendFileParams {
  baseUrl: string;
  botToken: string;
  to: string;
  filePath: string;
  fileName?: string;
  contextToken?: string;
  cdnBaseUrl?: string;
  clientId?: string;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
  signal?: AbortSignal;
}

export interface SendFileResult {
  messageId: string;
  filekey: string;
}

class IlinkCdnClientError extends Error {}

async function uploadCdnCiphertext(params: {
  uploadUrl: string;
  ciphertext: Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  let lastError: Error | undefined;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    params.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(params.timeoutMs);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
    try {
      const response = await fetch(params.uploadUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new Uint8Array(params.ciphertext),
        signal
      });
      const upstreamMessage = response.headers.get('x-error-message')?.trim();
      if (response.status === 200) {
        const downloadParam = response.headers.get('x-encrypted-param')?.trim();
        if (downloadParam) return downloadParam;
        throw new Error('iLink CDN 上传成功响应缺少 x-encrypted-param');
      }
      const message = upstreamMessage || `HTTP ${response.status}`;
      if (response.status >= 400 && response.status < 500) {
        throw new IlinkCdnClientError(`iLink CDN 上传被拒绝：${message}`);
      }
      throw new Error(`iLink CDN 上传失败：${message}`);
    } catch (error) {
      params.signal?.throwIfAborted();
      if (error instanceof IlinkCdnClientError) throw error;
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError || new Error('iLink CDN 上传失败');
}

/** 上传并发送真实文件附件；只有文件消息调用成功后才返回。 */
export async function sendFile(params: SendFileParams): Promise<SendFileResult> {
  params.signal?.throwIfAborted();
  const absPath = await fs.realpath(params.filePath);
  const stat = await fs.stat(absPath);
  if (!stat.isFile()) throw new Error('微信附件不是普通文件');
  const plaintext = await fs.readFile(absPath);
  if (plaintext.byteLength === 0) throw new Error('微信附件为空文件');

  const filekey = crypto.randomBytes(16).toString('hex');
  const aesKey = crypto.randomBytes(16);
  const aeskey = aesKey.toString('hex');
  const cipher = crypto.createCipheriv('aes-128-ecb', aesKey, null);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const upload = await jsonPost<{
    ret?: number;
    errmsg?: string;
    upload_param?: string;
    upload_full_url?: string;
  }>(
    params.baseUrl,
    '/ilink/bot/getuploadurl',
    {
      filekey,
      media_type: 3,
      to_user_id: params.to,
      rawsize: plaintext.byteLength,
      rawfilemd5: crypto.createHash('md5').update(plaintext).digest('hex'),
      filesize: ciphertext.byteLength,
      no_need_thumb: true,
      aeskey,
      base_info: baseInfo()
    },
    botHeaders(params.botToken),
    params.timeoutMs ?? 20_000,
    params.signal
  );
  if (upload.ret !== undefined && upload.ret !== 0) {
    throw new Error(`iLink 获取文件上传地址失败 ret=${upload.ret} ${upload.errmsg || ''}`);
  }

  const uploadFullUrl = upload.upload_full_url?.trim();
  const uploadParam = upload.upload_param?.trim();
  if (!uploadFullUrl && !uploadParam) throw new Error('iLink 未返回文件上传地址');
  let uploadUrl = uploadFullUrl || '';
  if (!uploadUrl && uploadParam) {
    const url = new URL(`${(params.cdnBaseUrl || DEFAULT_ILINK_CDN_BASE_URL).replace(/\/+$/, '')}/upload`);
    url.searchParams.set('encrypted_query_param', uploadParam);
    url.searchParams.set('filekey', filekey);
    uploadUrl = url.toString();
  }
  const downloadParam = await uploadCdnCiphertext({
    uploadUrl,
    ciphertext,
    timeoutMs: params.uploadTimeoutMs ?? 60_000,
    signal: params.signal
  });

  const messageId = params.clientId || `lh_file_${crypto.randomUUID()}`;
  const fileName = path.basename(params.fileName || absPath).replace(/[\r\n\0]/g, '_');
  const data = await jsonPost<{ ret?: number; errmsg?: string }>(
    params.baseUrl,
    '/ilink/bot/sendmessage',
    {
      msg: {
        from_user_id: '',
        to_user_id: params.to,
        client_id: messageId,
        message_type: 2,
        message_state: 2,
        context_token: params.contextToken || '',
        item_list: [{
          type: 4,
          file_item: {
            file_name: fileName,
            len: String(plaintext.byteLength),
            media: {
              encrypt_query_param: downloadParam,
              aes_key: Buffer.from(aeskey, 'utf8').toString('base64'),
              encrypt_type: 1
            }
          }
        }]
      },
      base_info: baseInfo()
    },
    botHeaders(params.botToken),
    params.timeoutMs ?? 20_000,
    params.signal
  );
  if (data.ret !== undefined && data.ret !== 0) {
    throw new Error(`iLink 文件发送失败 ret=${data.ret} ${data.errmsg || ''}`);
  }
  return { messageId, filekey };
}

export function extractMessageText(message: IlinkMessage): string {
  const items = Array.isArray(message.item_list) ? message.item_list : [];
  return items
    .map((item) => item.text_item?.text || item.voice_item?.text || '')
    .filter(Boolean)
    .join('\n')
    .trim();
}
