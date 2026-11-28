import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from '../apps/server/src/config.js';
import { parsePdfWithMineru, testMineruConnection, wrapImageAsPdf } from '../apps/server/src/mineruClient.js';

const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  note: '仅使用合成图片封装的一页 PDF，不包含案卷数据；不输出密钥。'
};

try {
  const connection = await testMineruConnection();
  report.connection = connection;
  if (!connection.ok) throw new Error(connection.message);

  const imagePath = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'qwen-vision-probe.png');
  const pdf = await wrapImageAsPdf(fs.readFileSync(imagePath), '.png');
  const result = await parsePdfWithMineru(pdf, 'mineru-mcp-synthetic-probe.pdf', (message) => {
    console.log(JSON.stringify({ progress: message }));
  });
  const text = result.pages.map((page) => page.text).join('\n');
  const understoodImage = /VISION/i.test(text) && /4827/.test(text);
  report.parse = {
    ok: Boolean(result.pageCount && text.trim()) && understoodImage,
    pageCount: result.pageCount,
    chunkCount: result.chunks.length,
    understoodImage,
    textPreview: text.slice(0, 1000)
  };
  if (!result.pageCount || !text.trim()) throw new Error('MinerU 返回了空正文');
  if (!understoodImage) process.exitCode = 1;
} catch (error) {
  report.parse = { ok: false, error: error instanceof Error ? error.message : String(error) };
  process.exitCode = 1;
}

report.finishedAt = new Date().toISOString();
const reportPath = path.join(WORKSPACE_ROOT, '.scan-output', 'model-smoke', 'mineru-mcp-probe.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
