import { sanitizeSegment } from './caseManager.js';

// Court SMS delivery-link download. First iteration supports the national
// platform (zxfw.court.gov.cn) via its public JSON API — the same channel the
// SMS recipient's own browser uses; no credentials, no browser automation.
// Other platforms need captchas / Playwright and are reported for manual download.

const ZXFW_API = 'https://zxfw.court.gov.cn/yzw/yzw-zxfw-sdfw/api/v1/sdfw/getWsListBySdbhNew';
const API_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_DOCUMENTS = 10;
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024; // aligned with the parser chain's 20MiB ceiling

export type SmsDeliveryLink =
  | { kind: 'zxfw'; url: string; qdbh: string; sdbh: string; sdsin: string }
  | { kind: 'unsupported'; url: string; host: string; reason: string }
  | { kind: 'invalid'; url: string; host: string; reason: string };

const KNOWN_UNSUPPORTED_HOSTS: Array<{ host: string; label: string }> = [
  { host: 'sd.gdems.com', label: '广东法院电子送达' },
  { host: 'jysd.10102368.com', label: '集约送达平台' },
  { host: 'dzsd.hbfy.gov.cn', label: '湖北电子送达' },
  { host: 'sfpt.cdfy12368.gov.cn', label: '司法送达网' }
];

function pickParam(url: string, key: string): string {
  // Delivery links carry their params inside the hash route (#/...?qdbh=...),
  // so match against the raw text instead of URL.searchParams.
  const m = url.match(new RegExp(`[?&]${key}=([^&\\s]+)`));
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function extractDeliveryLink(text: string): SmsDeliveryLink | null {
  const urlMatches = Array.from(text.matchAll(/https?:\/\/[^\s<>"'（）()【】\[\]，,；;。！？]+/gi)).map((m) => m[0]);
  if (!urlMatches.length) return null;

  const parseCandidate = (url: string): SmsDeliveryLink => {
    let host = '';
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return { kind: 'invalid', url, host: '', reason: '链接格式无法解析' };
    }
    if (host === 'zxfw.court.gov.cn') {
      const qdbh = pickParam(url, 'qdbh');
      const sdbh = pickParam(url, 'sdbh');
      const sdsin = pickParam(url, 'sdsin');
      if (!qdbh || !sdbh || !sdsin) {
        return { kind: 'invalid', url, host, reason: '链接缺少 qdbh/sdbh/sdsin 参数' };
      }
      return { kind: 'zxfw', url, qdbh, sdbh, sdsin };
    }
    const known = KNOWN_UNSUPPORTED_HOSTS.find((p) => host === p.host || host.endsWith(`.${p.host}`));
    if (known) {
      return { kind: 'unsupported', url, host, reason: `${known.label}需要验证码或浏览器交互` };
    }
    return { kind: 'unsupported', url, host, reason: '不是已识别的法院送达平台链接' };
  };

  const parsed = urlMatches.map(parseCandidate);
  return parsed.find((p) => p.kind === 'zxfw')
    || parsed.find((p) => p.kind === 'unsupported' && p.reason !== '不是已识别的法院送达平台链接')
    || parsed[0];
}

interface ZxfwDocumentEntry {
  c_wsmc?: string;
  wjlj?: string;
  c_fymc?: string;
  dt_cjsj?: string;
}

export interface SmsDownloadedFile {
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

async function readResponseBufferWithLimit(resp: Response, maxBytes: number): Promise<Buffer | null> {
  const body = resp.body;
  if (!body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }
  const reader = body.getReader();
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
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function downloadZxfwDocuments(link: {
  qdbh: string;
  sdbh: string;
  sdsin: string;
}): Promise<{ files: SmsDownloadedFile[]; failures: string[] }> {
  const resp = await fetch(ZXFW_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ qdbh: link.qdbh, sdbh: link.sdbh, sdsin: link.sdsin }),
    signal: AbortSignal.timeout(API_TIMEOUT_MS)
  });
  if (!resp.ok) throw new Error(`送达平台接口返回 HTTP ${resp.status}`);
  const payload = (await resp.json()) as { data?: ZxfwDocumentEntry[]; msg?: string; message?: string };
  const entries = Array.isArray(payload.data) ? payload.data : [];
  if (entries.length === 0) {
    throw new Error(payload.msg || payload.message || '送达平台未查询到文书，链接可能已过期');
  }

  const files: SmsDownloadedFile[] = [];
  const failures: string[] = [];
  for (const [index, entry] of entries.slice(0, MAX_DOCUMENTS).entries()) {
    const title = String(entry.c_wsmc || `法院文书_${index + 1}`);
    const downloadUrl = String(entry.wjlj || '');
    if (!/^https?:\/\//i.test(downloadUrl)) {
      failures.push(`《${title}》缺少有效下载地址，已跳过`);
      continue;
    }
    try {
      const fileResp = await fetch(downloadUrl, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!fileResp.ok) {
        failures.push(`《${title}》下载失败（HTTP ${fileResp.status}）`);
        continue;
      }
      const declared = Number(fileResp.headers.get('content-length') || 0);
      if (declared > MAX_DOCUMENT_BYTES) {
        failures.push(`《${title}》超过 20MiB 上限，已跳过`);
        continue;
      }
      const buffer = await readResponseBufferWithLimit(fileResp, MAX_DOCUMENT_BYTES);
      if (!buffer) {
        failures.push(`《${title}》超过 20MiB 上限，已跳过`);
        continue;
      }
      if (!buffer.subarray(0, 5).toString('latin1').startsWith('%PDF-')) {
        failures.push(`《${title}》下载结果不是有效 PDF，已跳过`);
        continue;
      }
      const base = sanitizeSegment(title.replace(/\.pdf$/i, ''), `法院文书_${index + 1}`);
      files.push({ filename: `${base}.pdf`, mimetype: 'application/pdf', buffer });
    } catch (err) {
      failures.push(`《${title}》下载出错：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (entries.length > MAX_DOCUMENTS) {
    failures.push(`本次送达共 ${entries.length} 份文书，仅自动处理前 ${MAX_DOCUMENTS} 份，其余请手动下载`);
  }
  return { files, failures };
}
