import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaseDocument, RetainerGenerateRequest, RetainerGenerateResult, RetainerGeneratedFile } from '@litigation/shared';
import { INBOX_FOLDER_PATH, RETAINER_DOCUMENT_KINDS, parseMoneyToCents, resolveFilingFee } from '@litigation/shared';
import { deleteDocumentRow, getCaseRow, upsertDocument } from './db.js';
import { caseEvents } from './caseManager.js';
import { listLawyers, resolveLawyersByIds } from './lawyerService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENERATE_SCRIPT = path.join(__dirname, '..', 'vendor', 'litigation-retainer-generator', 'generate.py');

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 用户输入校验错误：路由层据此返回 400，与生成器/磁盘等系统错误（500）区分。 */
export class RetainerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetainerInputError';
  }
}

/** types.ts 由主接线维护；这里先接收新增结构化固定金额，旧调用仍可只传 feeDesc。 */
export interface RetainerGenerationRequest extends RetainerGenerateRequest {
  /** 固定收费的结构化金额（元）；半风险收费不得传此字段。 */
  feeAmount?: string;
}

interface GenerateJsonResult {
  success: boolean;
  version?: string;
  output_dir?: string;
  files?: Record<string, string>;
  manifest?: Record<string, { kind: string; role: string; path: string }>;
  pending_items?: string[];
  errors?: string[];
  error_kind?: 'input' | 'system';
}

type ResolvedRetainerFee = ReturnType<typeof resolveFilingFee>;

function sanitizedPythonEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONIOENCODING: 'utf-8' };
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runGenerate(args: string[], cwd: string, timeoutMs = 180000): Promise<GenerateJsonResult> {
  return new Promise((resolve, reject) => {
    const resultFile = path.join(cwd, 'result.json');
    const child = spawn('python3', [GENERATE_SCRIPT, '--quiet', '--result-file', resultFile, ...args], {
      cwd,
      env: sanitizedPythonEnv()
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('委托手续生成超时（180 秒）'));
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 python3（${err.message}）；请确认已安装 python3 与 python-docx`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const raw = fs.readFileSync(resultFile, 'utf-8');
        resolve(JSON.parse(raw) as GenerateJsonResult);
      } catch {
        // result.json 缺失时回退解析 stdout 的 ---RESULT_JSON--- 段
        const marker = stdout.lastIndexOf('---RESULT_JSON---');
        if (marker >= 0) {
          try {
            resolve(JSON.parse(stdout.slice(marker + '---RESULT_JSON---'.length)) as GenerateJsonResult);
            return;
          } catch { /* fallthrough */ }
        }
        reject(new Error(`生成脚本退出码 ${code}，未产出结果 JSON。stderr: ${stderr.slice(0, 800)}`));
      }
    });
  });
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requiredText(value: unknown, label: string): string {
  const text = optionalText(value);
  if (!text || text.includes('______') || ['待填', '待补充', '待核实'].includes(text)) {
    throw new RetainerInputError(`${label}不能为空或使用占位内容，必须依据真实案件事实填写`);
  }
  return text;
}

function assertRiskFeeDescMatches(feeDesc: string, fee: ResolvedRetainerFee): void {
  if (!feeDesc || feeDesc === fee.feeDesc) return;
  // 兼容旧描述“前期3万元加回款5%”，但金额与比例必须和结构化字段完全一致。
  const normalized = feeDesc.replaceAll('％', '%');
  const match = normalized.match(/^前期\s*(.+?)\s*(?:[，,、；;+＋]\s*(?:按\s*)?|加\s*)(?:执行)?回款\s*(\d+(?:\.\d{1,2})?)\s*%$/);
  if (!match) throw new RetainerInputError('费用描述与结构化半风险收费不一致，请核对前期金额与执行回款比例');
  const described = resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee: match[1], riskRate: match[2] });
  if (described.upfrontFeeCents !== fee.upfrontFeeCents || described.riskPercent !== fee.riskPercent) {
    throw new RetainerInputError('费用描述与结构化前期金额或风险比例矛盾');
  }
}

function resolveRetainerFee(request: RetainerGenerationRequest): ResolvedRetainerFee {
  const feeType = request.feeType || 'fixed';
  if (feeType !== 'fixed' && feeType !== 'semi-risk') throw new RetainerInputError('收费类型只能是 fixed 或 semi-risk');
  const feeAmount = optionalText(request.feeAmount);
  const upfrontFee = optionalText(request.upfrontFee);
  const riskRate = optionalText(request.riskRate);
  const feeDesc = optionalText(request.feeDesc);

  if (feeType === 'semi-risk') {
    if (request.caseType === 'criminal') throw new RetainerInputError('刑事案件不能风险收费，请改用固定收费');
    if (request.caseType !== 'civil') throw new RetainerInputError('常年法律顾问合同仅支持固定收费');
    if (feeAmount) throw new RetainerInputError('半风险收费与固定收费金额互斥，请改填前期金额和风险比例');
    if (!upfrontFee || !riskRate) throw new RetainerInputError('半风险收费必须填写结构化前期金额与风险比例，不能从费用描述猜回');
    const fee = resolveFilingFee({ feeMode: 'risk', feeAmount: '', upfrontFee, riskRate });
    if (fee.upfrontFeeCents === null || fee.riskPercent === null) {
      throw new RetainerInputError('半风险收费必须填写结构化前期金额与风险比例');
    }
    assertRiskFeeDescMatches(feeDesc, fee);
    return fee;
  }

  if (upfrontFee || riskRate) throw new RetainerInputError('固定收费与半风险前期金额、风险比例互斥，请清空风险字段');
  // 仅为旧固定收费调用兼容：未传 feeAmount 时从 feeDesc 解析；半风险绝不走此分支。
  const structuredAmount = feeAmount || feeDesc;
  if (!structuredAmount) throw new RetainerInputError('固定律师费金额不能为空');
  const fee = resolveFilingFee({ feeMode: 'fixed', feeAmount: structuredAmount, upfrontFee: '', riskRate: '' });
  if (fee.feeAmountCents === null) throw new RetainerInputError('固定律师费金额不能为空');
  if (feeAmount && feeDesc) {
    const describedAmount = parseMoneyToCents(feeDesc);
    if (describedAmount === null || describedAmount !== fee.feeAmountCents) {
      throw new RetainerInputError('费用描述与结构化固定收费金额矛盾');
    }
  }
  return fee;
}

function uniqueTargetFile(dirAbs: string, fileName: string, sourceAbs: string): string {
  // existsSync + 普通复制存在竞态；COPYFILE_EXCL 让同名占位本身成为原子操作。
  if (!fileName || path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') {
    throw new Error(`生成器返回了非法文件名：${fileName}`);
  }
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  for (let index = 1; index < 100; index++) {
    const candidateName = index === 1 ? fileName : `${base}（${index}）${ext}`;
    const candidate = path.join(dirAbs, candidateName);
    try {
      fs.copyFileSync(sourceAbs, candidate, fs.constants.COPYFILE_EXCL);
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error(`同名文件过多，无法自动命名：${fileName}`);
}

function registerGeneratedDocs(
  caseId: string,
  targetDirAbs: string,
  targetRelDir: string,
  targetInsideCase: boolean,
  result: GenerateJsonResult
): RetainerGeneratedFile[] {
  const registered: RetainerGeneratedFile[] = [];
  const newFiles: string[] = [];
  const newDocIds: string[] = [];
  const newDocs: CaseDocument[] = [];
  try {
    const entries = Object.entries(result.files || {});
    if (!entries.length) throw new Error('生成器未返回任何文件');
    for (const [fileName, absPath] of entries) {
      const finalAbs = uniqueTargetFile(targetDirAbs, fileName, absPath);
      newFiles.push(finalAbs);
      const finalName = path.basename(finalAbs);
      const stat = fs.statSync(finalAbs);
      const sha256 = crypto.createHash('sha256').update(fs.readFileSync(finalAbs)).digest('hex');
      const meta = result.manifest?.[fileName];
      // 选择案件根目录时 targetRelDir===''，仍是案内文件，relPath 应仅为文件名。
      const relPath = targetInsideCase ? (targetRelDir ? `${targetRelDir}/${finalName}` : finalName) : '';
      let downloadUrl: string | undefined;
      if (targetInsideCase) {
        const doc: CaseDocument = {
          id: `doc_${crypto.randomUUID().slice(0, 8)}`,
          caseId,
          folderPath: targetRelDir,
          fileName: finalName,
          originalFileName: fileName,
          relPath,
          ext: path.extname(finalName).toLowerCase(),
          mimeType: DOCX_MIME,
          sizeBytes: stat.size,
          sha256,
          pageCount: 0,
          parseStatus: 'ready',
          parseMethod: 'manual',
          docType: meta?.role || '委托手续',
          partyRole: 'ours',
          isArchived: targetRelDir !== INBOX_FOLDER_PATH,
          needsReview: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        // 先记录本批 ID，即使 upsert 部分执行后抛错也会尝试清理。
        newDocIds.push(doc.id);
        upsertDocument(doc);
        newDocs.push(doc);
        downloadUrl = `/api/documents/${encodeURIComponent(doc.id)}/raw?download=1`;
      }
      registered.push({ fileName: finalName, kind: meta?.kind || 'other', role: meta?.role || '委托手续', relPath, downloadUrl });
    }
    for (const doc of newDocs) caseEvents.emit('case_update', { caseId, type: 'doc_moved', docId: doc.id });
    return registered;
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const docId of [...newDocIds].reverse()) {
      try { deleteDocumentRow(docId); } catch (rollbackError) {
        rollbackErrors.push(`索引 ${docId}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }
    for (const file of [...newFiles].reverse()) {
      try { fs.rmSync(file, { force: true }); } catch (rollbackError) {
        rollbackErrors.push(`文件 ${file}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (rollbackErrors.length) {
      throw new Error(`委托手续保存失败，且以下项目未能回滚：${rollbackErrors.join('；')}。原始错误：${message}`);
    }
    throw new Error(`委托手续保存失败，本批新增文件与索引已回滚：${message}`);
  }
}

export async function generateRetainerDocuments(request: RetainerGenerationRequest): Promise<RetainerGenerateResult> {
  const row = getCaseRow(request.caseId);
  if (!row) throw new RetainerInputError('案件不存在');
  if (!fs.existsSync(GENERATE_SCRIPT)) throw new Error('委托手续生成器缺失（vendor/litigation-retainer-generator）');
  if (!['civil', 'criminal', 'legal_counsel'].includes(request.caseType)) throw new RetainerInputError('案件类型不受支持');
  if (request.documentKinds !== undefined && (
    !Array.isArray(request.documentKinds) || !request.documentKinds.length ||
    request.documentKinds.some((kind) => !RETAINER_DOCUMENT_KINDS.includes(kind))
  )) throw new RetainerInputError('请指定当前分支支持的文书种类');
  if (request.targetDir !== undefined && typeof request.targetDir !== 'string') {
    throw new RetainerInputError('保存位置必须是目录路径');
  }
  const targetDirInput = request.targetDir?.trim() || '';
  if (targetDirInput && !path.isAbsolute(targetDirInput)) {
    throw new RetainerInputError('保存位置必须是绝对目录路径，不能按服务进程目录解析相对路径');
  }
  if (!Array.isArray(request.lawyerIds) || request.lawyerIds.some((id) => typeof id !== 'string')) {
    throw new RetainerInputError('请明确勾选 1 至 2 名律师');
  }
  let lawyers: ReturnType<typeof resolveLawyersByIds>;
  try {
    lawyers = resolveLawyersByIds(request.lawyerIds || []);
  } catch (error) {
    throw new RetainerInputError(error instanceof Error ? error.message : String(error));
  }
  if (!lawyers.length) throw new RetainerInputError('请明确勾选 1 至 2 名律师；系统不会回退到名册第一人');
  for (const lawyer of lawyers) if (!lawyer.name.trim()) throw new RetainerInputError('名册律师姓名不能为空');

  const plaintiff = requiredText(request.plaintiff, '委托方');
  const stage = request.caseType === 'legal_counsel' ? '' : requiredText(request.stage, '代理阶段');
  let partyType: 'individual' | 'organization' | undefined;
  let defendant = '';
  let crime = '';
  let cause = '';
  if (request.caseType === 'civil') {
    if (request.partyType !== 'individual' && request.partyType !== 'organization') {
      throw new RetainerInputError('民事委托方主体类型必须明确选择 individual 或 organization');
    }
    partyType = request.partyType;
    defendant = requiredText(request.defendant, '对方当事人');
    if (defendant === '对方当事人' || defendant === '对方') throw new RetainerInputError('对方当事人必须填写真实名称，不能使用占位文字');
    cause = requiredText(request.cause, '民事案由');
    if (cause === '案由' || cause === '民事案件') throw new RetainerInputError('民事案由必须填写真实案由，不能使用占位文字');
  } else if (request.caseType === 'criminal') {
    defendant = requiredText(request.defendant, '犯罪嫌疑人/被告人');
    // 防止把委托人默认照搬成被告人造假；本人委托是真实常见场景，凭明确的“本人”关系放行。
    const relationship = optionalText(request.clientRelationship);
    if (relationship === '本人' && defendant !== plaintiff) {
      throw new RetainerInputError('本人委托要求委托人与犯罪嫌疑人/被告人为同一人');
    }
    if (defendant === plaintiff && relationship !== '本人') {
      throw new RetainerInputError('刑事犯罪嫌疑人/被告人不能默认等同于委托人，请依据事实分别填写；如确为本人委托，请将「与被告人关系」明确填写为“本人”');
    }
    crime = requiredText(request.crime, '涉嫌罪名');
    const crimeWithoutSuffix = crime.endsWith('罪') ? crime.slice(0, -1) : crime;
    if (!crimeWithoutSuffix || ['案件', '罪名', '涉嫌罪名', '刑事', '刑事案件', '涉嫌'].includes(crimeWithoutSuffix)) {
      throw new RetainerInputError('涉嫌罪名必须填写具体真实罪名，不能生成“案件罪”等虚假事实');
    }
  }

  const counselStartDate = optionalText(request.counselStartDate);
  const counselEndDate = optionalText(request.counselEndDate);
  const counselTerm = optionalText(request.counselTerm);
  if (request.caseType === 'legal_counsel' && (!counselStartDate || !counselEndDate || !counselTerm || counselTerm.includes('______') || ['待填', '待补充', '待核实'].includes(counselTerm))) {
    throw new RetainerInputError('常年法律顾问必须明确填写顾问服务起止日期与真实顾问期限，系统不默认壹年');
  }
  const letterOnly = request.caseType === 'civil' && request.documentKinds?.length &&
    request.documentKinds.every((kind) => kind === 'law_firm_letter');
  const hasFee = [request.feeDesc, request.feeAmount, request.upfrontFee, request.riskRate].some(optionalText);
  const court = optionalText(request.court ?? row.profile.court).replace(/[：:]+$/, '').trim();
  const withoutFee = letterOnly && !hasFee;
  if (withoutFee) requiredText(court, '办案机关');
  const fee = withoutFee ? undefined : resolveRetainerFee(request);

  // 归档位置必须按 realpath 判定，不能让用户选择的案内 symlink 跳到案外后仍登记假 relPath。
  const caseRootReal = fs.realpathSync(row.rootPath);
  const defaultDir = path.join(caseRootReal, '01_基础信息与代理手续', '01_委托合同与授权委托书');
  let requestedDirAbs = defaultDir;
  if (targetDirInput) {
    requestedDirAbs = path.resolve(targetDirInput);
    if (!fs.existsSync(requestedDirAbs) || !fs.statSync(requestedDirAbs).isDirectory()) {
      throw new RetainerInputError(`保存位置不存在或不可访问：${requestedDirAbs}`);
    }
    if (fs.lstatSync(requestedDirAbs).isSymbolicLink()) throw new RetainerInputError('保存位置不能是符号链接，请选择解析后的真实目录');
  }
  const lexicalRel = path.relative(path.resolve(row.rootPath), requestedDirAbs);
  const lexicalInside = lexicalRel === '' || (!path.isAbsolute(lexicalRel) && lexicalRel !== '..' && !lexicalRel.startsWith(`..${path.sep}`));
  // Validate existing ancestor path before mkdirSync so a symlink segment inside
  // the case folder cannot cause directories to be created outside caseRootReal.
  let probe = requestedDirAbs;
  while (probe && !fs.existsSync(probe)) {
    const next = path.dirname(probe);
    if (next === probe) break;
    probe = next;
  }
  if (lexicalInside && probe && fs.existsSync(probe)) {
    const probeReal = fs.realpathSync(probe);
    const probeRel = path.relative(caseRootReal, probeReal);
    const probeInside = probeRel === '' || (!path.isAbsolute(probeRel) && probeRel !== '..' && !probeRel.startsWith(`..${path.sep}`));
    if (!probeInside) throw new RetainerInputError('保存位置通过符号链接跳到案外，已拒绝写入和索引登记');
  }
  fs.mkdirSync(requestedDirAbs, { recursive: true });
  const targetDirAbs = fs.realpathSync(requestedDirAbs);
  if (!fs.statSync(targetDirAbs).isDirectory()) throw new RetainerInputError('保存位置不是有效目录');
  const rel = path.relative(caseRootReal, targetDirAbs);
  const realInside = rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
  if (lexicalInside && !realInside) throw new RetainerInputError('保存位置通过符号链接跳到案外，已拒绝写入和索引登记');
  const targetInsideCase = realInside;
  const targetRelDir = targetInsideCase ? rel.split(path.sep).join('/') : '';

  const args = [`--case-type=${request.caseType}`];
  for (const kind of new Set(request.documentKinds)) args.push(`--document-kind=${kind}`);
  lawyers.forEach((lawyer, index) => {
    const flag = `--lawyer-${index + 1}`;
    args.push(`${flag}-name=${lawyer.name.trim()}`, `${flag}-phone=${lawyer.phone}`, `${flag}-title=${lawyer.title}`);
  });
  // 下列字段写入正文；路径清理由生成器单独对输出目录名处理。
  let values: string[];
  if (request.caseType === 'legal_counsel') {
    args.push(`--counsel-start-date=${counselStartDate}`, `--counsel-end-date=${counselEndDate}`, `--counsel-term=${counselTerm}`);
    values = [plaintiff, fee!.feeDesc];
  } else if (request.caseType === 'criminal') {
    args.push(
      `--client-id-no=${optionalText(request.clientIdNo)}`,
      `--client-phone=${optionalText(request.clientPhone)}`,
      `--client-relationship=${optionalText(request.clientRelationship)}`
    );
    values = [plaintiff, defendant, crime, fee!.feeDesc, stage, optionalText(request.detention)];
  } else {
    args.push(`--party-type=${partyType}`, `--fee-type=${request.feeType || 'fixed'}`);
    if (request.feeType === 'semi-risk' && fee) {
      args.push(`--upfront-fee=${fee.upfrontFee}`, `--risk-rate=${fee.riskRate}`);
    }
    values = [
      plaintiff, defendant, cause, fee?.feeDesc ?? '', stage, court,
      optionalText(request.legalRep), optionalText(request.legalRepPosition)
    ];
  }
  if ([...args, ...values].some((arg) => arg.includes('\0'))) throw new RetainerInputError('文书字段包含无效字符');
  args.push('--', ...values);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-gen-'));
  try {
    const result = await runGenerate(args, workDir);
    if (!result.success) {
      const message = result.errors?.join('；') || '委托手续生成失败';
      if (result.error_kind === 'input') throw new RetainerInputError(message);
      throw new Error(message);
    }
    const files = registerGeneratedDocs(request.caseId, targetDirAbs, targetRelDir, targetInsideCase, result);
    return {
      success: true,
      batchDirRelPath: targetInsideCase ? targetRelDir : targetDirAbs,
      files,
      pendingItems: result.pending_items || [],
      errors: []
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/** Agent 只使用当前案件、名册中精确唯一的姓名和默认案内目录。 */
export async function generateAgentRetainerDocuments(
  caseId: string,
  request: Omit<RetainerGenerateRequest, 'caseId' | 'lawyerIds' | 'targetDir' | 'feeDesc' | 'stage'> & {
    lawyerNames: string[]; feeDesc?: string; stage?: string;
  }
): Promise<RetainerGenerateResult> {
  const lawyerNames = request?.lawyerNames;
  if (!Array.isArray(lawyerNames) || lawyerNames.length < 1 || lawyerNames.length > 2 ||
    lawyerNames.some((name) => typeof name !== 'string' || !name.trim()) ||
    new Set(lawyerNames.map((name) => name.trim())).size !== lawyerNames.length) {
    throw new RetainerInputError('请明确提供一至两名不同的名册律师姓名');
  }
  const roster = listLawyers();
  const lawyerIds = lawyerNames.map((name) => {
    const matches = roster.filter((lawyer) => lawyer.name === name.trim());
    if (matches.length !== 1) throw new RetainerInputError(`名册无法唯一匹配“${name}”，请核对后重试`);
    return matches[0].id;
  });
  return generateRetainerDocuments({
    ...request, caseId, lawyerIds, targetDir: undefined, feeDesc: request.feeDesc ?? '', stage: request.stage ?? ''
  });
}
