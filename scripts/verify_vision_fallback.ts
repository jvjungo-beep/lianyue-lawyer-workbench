import path from 'node:path';
import { parseDocumentFile } from '../apps/server/src/docParser.js';
import { WORKSPACE_ROOT } from '../apps/server/src/config.js';

const filePath = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'qwen-vision-probe.png');
try {
  const result = await parseDocumentFile({
    absPath: filePath,
    fileName: 'qwen-vision-probe.png',
    ext: '.png',
    mimeType: 'image/png',
    cacheDir: path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'fallback-cache')
  });
  const text = result.pages.map((p) => p.text).join('\n');
  const invalid = /未收到图片|没有附带.{0,8}图片|未检测到.{0,8}图片/.test(text);
  const understood = /VISION/i.test(text) && /4827/.test(text);
  const ok = !invalid && understood && result.parseStatus !== 'failed';
  console.log(JSON.stringify({ ok, parseStatus: result.parseStatus || 'ready', parseMethod: result.parseMethod, visualNotes: result.visualNotes, understoodImage: understood, textPreview: text.slice(0, 500) }));
  if (!ok) process.exitCode = 1;
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exitCode = 1;
}
