import fs from 'node:fs';
import path from 'node:path';

const [inventoryPath, outputPath] = process.argv.slice(2);
if (!inventoryPath || !outputPath) throw new Error('Usage: probe_local_pdfs.ts <legal-candidates.ndjson> <output.json>');
process.env.MINERU_API_KEY = '';
process.env.AGENT_ENGINE = 'direct';
const { parseDocumentFile } = await import('../apps/server/src/docParser.js');

const candidates = fs.readFileSync(inventoryPath, 'utf-8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { path: string; size: number; ext: string })
  .filter((item) => item.ext === '.pdf' && item.size > 1024 && item.size <= 50 * 1024 * 1024 && fs.existsSync(item.path))
  .slice(0, 3);
const results: Array<Record<string, unknown>> = [];
for (const item of candidates) {
  const started = Date.now();
  try {
    const parsed = await parseDocumentFile({
      absPath: item.path,
      fileName: path.basename(item.path),
      ext: '.pdf',
      mimeType: 'application/pdf',
      cacheDir: path.join(path.dirname(outputPath), 'probe-cache')
    });
    results.push({
      sourcePath: item.path,
      ok: true,
      pageCount: parsed.pageCount,
      parseMethod: parsed.parseMethod,
      parseStatus: parsed.parseStatus || 'ready',
      locatorTypes: Array.from(new Set(parsed.pages.map((p) => p.locatorType || 'unspecified'))),
      durationMs: Date.now() - started
    });
  } catch (error) {
    results.push({
      sourcePath: item.path,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started
    });
  }
}
fs.writeFileSync(outputPath, JSON.stringify({
  schema_version: 1,
  mode: 'offline_local_parse_no_text_retained_no_upload',
  sampled: results.length,
  results
}, null, 2));
console.log(JSON.stringify({ sampled: results.length, ok: results.filter((r) => r.ok).length, outputPath }));
