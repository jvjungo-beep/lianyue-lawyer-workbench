import fs from 'node:fs';
import path from 'node:path';
import { createModelClient, describeActualModel, getModelRequestDefaults, resolveChatModel } from '../apps/server/src/modelProvider.js';
import { parseDocumentFile } from '../apps/server/src/docParser.js';
import { normalizeCaseNumber } from '../apps/server/src/intakeEngine.js';
import { runtimeConfig } from '../apps/server/src/config.js';

interface AuditDocument { path: string; ext: string; size: number; mtime: string }
interface AuditCase {
  audit_id: string;
  path: string;
  name: string;
  case_id: string;
  casenos: string[];
  court: string;
  our: string[];
  opp: string[];
  type: string;
  exists?: boolean;
  has_indexed_children?: boolean;
  documents: AuditDocument[];
}

const [samplePath, outputDirArg, limitArg] = process.argv.slice(2);
if (!samplePath || !outputDirArg) throw new Error('Usage: qwen_case_audit.ts <cases.json|cases.ndjson> <output-dir> [limit]');
const outputDir = path.resolve(outputDirArg);
fs.mkdirSync(outputDir, { recursive: true });
const resultPath = path.join(outputDir, 'results.ndjson');
const summaryPath = path.join(outputDir, 'summary.json');
const limit = Math.max(1, Number(limitArg || 8));
const inputRaw = fs.readFileSync(samplePath, 'utf-8').trim();
const inputRecords = inputRaw.startsWith('[')
  ? JSON.parse(inputRaw) as AuditCase[]
  : inputRaw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as AuditCase);
const samples = inputRecords.filter((item) => item.exists !== false && item.documents?.length).slice(0, limit);
const model = resolveChatModel();
const client = createModelClient(model);

function cleanJson(raw: string): string {
  return raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
}

function buildExcerpt(pages: Array<{ pageNumber: number; text: string }>, maxChars = 7000): string {
  if (!pages.length) return '';
  const first = pages.slice(0, 2).map((p) => `[真实定位 ${p.pageNumber}]\n${p.text}`).join('\n\n');
  const last = pages.length > 2 ? `\n\n[真实定位 ${pages.at(-1)!.pageNumber}]\n${pages.at(-1)!.text}` : '';
  return `${first}${last}`.slice(0, maxChars);
}

function selectDocument(caseRecord: AuditCase): AuditDocument | undefined {
  const candidates = caseRecord.documents.filter((d) => ['.pdf', '.docx', '.doc', '.wps', '.txt', '.md'].includes(d.ext) && d.size <= 30 * 1024 * 1024);
  return candidates.find((d) => d.ext === '.pdf') || candidates[0];
}

const completedBefore = new Set<string>();
if (fs.existsSync(resultPath)) {
  for (const line of fs.readFileSync(resultPath, 'utf-8').split('\n').filter(Boolean)) {
    try {
      const prior = JSON.parse(line) as { audit_id?: string; ok?: boolean };
      if (prior.ok && prior.audit_id) completedBefore.add(String(prior.audit_id));
    } catch { /* ignore partial old line */ }
  }
}
const pending = samples.filter((item) => !completedBefore.has(item.audit_id));

async function withRetry<T>(task: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!/timeout|timed out|ECONN|ETIMEDOUT|ESOCKET|network|fetch failed|Empty reply/i.test(message) || attempt === 1) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError;
}

async function processCase(caseRecord: AuditCase): Promise<void> {
  const started = Date.now();
  const selected = selectDocument(caseRecord);
  const base: Record<string, unknown> = {
    audit_id: caseRecord.audit_id,
    case_path: caseRecord.path,
    source_path: selected?.path || null,
    startedAt: new Date().toISOString()
  };
  try {
    if (!selected) throw new Error('没有适合本轮抽样的可读材料');
    const parsed = await parseDocumentFile({
      absPath: selected.path,
      fileName: path.basename(selected.path),
      ext: selected.ext,
      mimeType: selected.ext === '.pdf' ? 'application/pdf' : 'application/octet-stream',
      cacheDir: path.join(outputDir, 'parse-cache', caseRecord.audit_id)
    });
    if (parsed.parseStatus === 'failed') throw new Error(parsed.visualNotes || '材料未完成读取');
    const excerpt = buildExcerpt(parsed.pages);
    if (!excerpt.trim()) throw new Error('材料没有可用文字内容');
    const response = await withRetry(() => client.chat.completions.create({
      ...getModelRequestDefaults(model),
      messages: [
        {
          role: 'system',
          content: `你是律师工作台的事务性案卷读取器。只依据给定材料输出 JSON，不做法律研究，不给诉讼策略。格式：{"case_number":"案号或空","court":"法院或空","parties":["材料中明确出现的当事人"],"doc_type":"文书类型","doc_date":"YYYY-MM-DD或空","summary":"80字内摘要","deadline_candidates":[{"title":"节点","event_date":"YYYY-MM-DD","event_time":"HH:MM或空","source_page":1}],"evidence":[{"page":1,"quote":"支持摘要的原文短句"}]}。没有明确日期就不要给节点；引用页必须来自输入的真实定位编号。`
        },
        { role: 'user', content: excerpt }
      ],
      response_format: { type: 'json_object' },
      temperature: 0
    }, { timeout: 45_000 }));
    const raw = response.choices[0]?.message?.content || '{}';
    const output = JSON.parse(cleanJson(raw)) as Record<string, unknown>;
    const extractedCaseNumber = String(output.case_number || '');
    const expectedCaseNumbers = caseRecord.casenos.map(normalizeCaseNumber);
    const deadlineCandidates = Array.isArray(output.deadline_candidates) ? output.deadline_candidates as Array<Record<string, unknown>> : [];
    const invalidDeadlinePages = deadlineCandidates.filter((d) => {
      const page = Number(d.source_page || 1);
      return !parsed.pages.some((p) => p.pageNumber === page);
    });
    const evidence = Array.isArray(output.evidence) ? output.evidence as Array<Record<string, unknown>> : [];
    const invalidEvidencePages = evidence.filter((e) => !parsed.pages.some((p) => p.pageNumber === Number(e.page || 1)));
    const caseNumberMatches = extractedCaseNumber && expectedCaseNumbers.length ? expectedCaseNumbers.includes(normalizeCaseNumber(extractedCaseNumber)) : null;
    const courtMatches = output.court && caseRecord.court ? String(output.court).includes(caseRecord.court) || caseRecord.court.includes(String(output.court)) : null;
    const result = {
      ...base,
      ok: true,
      parse_method: parsed.parseMethod,
      page_count: parsed.pageCount,
      locator_types: Array.from(new Set(parsed.pages.map((p) => p.locatorType || 'unspecified'))),
      response_model: response.model,
      output,
      comparison: {
        case_number_matches_existing: caseNumberMatches,
        court_matches_existing: courtMatches,
        scope_review_required: caseNumberMatches === false || courtMatches === false,
        scope_note: caseNumberMatches === false || courtMatches === false
          ? '提取结果与既有目录字段不同；可能为关联案件、子事项或混合卷，需人工拆分核对，不能直接判为模型错误'
          : '',
        invalid_deadline_pages: invalidDeadlinePages.length,
        invalid_evidence_pages: invalidEvidencePages.length
      },
      duration_ms: Date.now() - started
    };
    fs.appendFileSync(resultPath, JSON.stringify(result) + '\n');
    console.log(`done ${caseRecord.audit_id} pages=${parsed.pageCount} duration=${result.duration_ms}ms`);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    if (errorMessage.includes('upstream_invalid_api_key')) {
      // Only disable this audit process. Never overwrite the saved user credential.
      runtimeConfig.mineruApiKey = '';
      console.warn('MinerU key rejected upstream; subsequent scanned files in this audit will fail fast locally.');
    }
    const result = { ...base, ok: false, error: errorMessage, duration_ms: Date.now() - started };
    fs.appendFileSync(resultPath, JSON.stringify(result) + '\n');
    console.log(`failed ${caseRecord.audit_id}: ${result.error}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

let cursor = 0;
const concurrency = Math.max(1, Math.min(4, Number(process.env.QWEN_AUDIT_CONCURRENCY || 2)));
async function worker(): Promise<void> {
  while (cursor < pending.length) {
    const current = pending[cursor++];
    await processCase(current);
  }
}
await Promise.all(Array.from({ length: concurrency }, () => worker()));

const resultMap = new Map<string, Record<string, unknown>>();
if (fs.existsSync(resultPath)) {
  for (const line of fs.readFileSync(resultPath, 'utf-8').split('\n').filter(Boolean)) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    resultMap.set(String(parsed.audit_id), parsed);
  }
}
const results = Array.from(resultMap.values());
const summary = {
  model: describeActualModel(model),
  total_results: results.length,
  succeeded: results.filter((r) => r.ok).length,
  failed: results.filter((r) => !r.ok).length,
  case_number_mismatches: results.filter((r) => (r.comparison as Record<string, unknown> | undefined)?.case_number_matches_existing === false).length,
  court_mismatches: results.filter((r) => (r.comparison as Record<string, unknown> | undefined)?.court_matches_existing === false).length,
  scope_review_required: results.filter((r) => (r.comparison as Record<string, unknown> | undefined)?.scope_review_required === true).length,
  invalid_deadline_pages: results.reduce((sum, r) => sum + Number((r.comparison as Record<string, unknown> | undefined)?.invalid_deadline_pages || 0), 0),
  invalid_evidence_pages: results.reduce((sum, r) => sum + Number((r.comparison as Record<string, unknown> | undefined)?.invalid_evidence_pages || 0), 0),
  concurrency,
  request_timeout_ms: 45000,
  mode: 'read_only_no_archive_no_deadline_write'
};
fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ newlyProcessed: pending.length, ...summary }));
