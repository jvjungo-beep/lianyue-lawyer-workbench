import { execFilePython, spawnPython } from './pythonRuntime.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RetainerFieldIssue, RetainerGenerateRequest, RetainerGenerateResult, RetainerPartyFact, RetainerTemplateGenerationRecord, RetainerTemplateSnapshot } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { collectRetainerFactIssues, collectRetainerSelectionIssues } from './retainerValidation.js';
import { normalizeRetainerParties, registerGeneratedDocs, resolveCaseNo, resolveRetainerLawyers, type RetainerGenerationRequest, RetainerInputError, sanitizedPythonEnv, type GenerateJsonResult } from './retainerService.js';
import { writeTemplateGenerationRecord } from './templateRegistry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENERATOR_DIR = path.join(__dirname, '..', 'vendor', 'litigation-retainer-generator');
const SCRIPT = path.join(GENERATOR_DIR, 'generate_342.py');
const ASSETS_DIR = path.join(GENERATOR_DIR, 'assets', 'templates-342');
const REGISTRY_VERSION = 'retainer-offline-342-v1';

interface CoreEntry {
  fileName: string;
  relativePath: string;
  kind: string;
  role: string;
  version: string;
  sha256: string;
}

interface ProceduralEntry {
  id: string;
  fileName: string;
  relativePath: string;
  category: string;
  kind: string;
  role: string;
  version: string;
  sha256: string;
}

interface Template342Manifest {
  version: string;
  groups: Record<string, CoreEntry[]>;
  procedural: ProceduralEntry[];
}

const MANIFEST = JSON.parse(fs.readFileSync(path.join(ASSETS_DIR, 'manifest.json'), 'utf-8')) as Template342Manifest;

/** 模块 5 交互界面用：3.4.2 模板目录（不暴露本地路径）。 */
export function getRetainer342TemplateCatalog() {
  return {
    contentVersion: '342' as const,
    version: MANIFEST.version,
    groups: Object.fromEntries(Object.entries(MANIFEST.groups).map(([group, entries]) => [
      group,
      entries.map(({ fileName, kind, role }) => ({ fileName, kind, role }))
    ])),
    procedural: MANIFEST.procedural.map(({ id, fileName, category, role }) => ({ id, fileName, category, role }))
  };
}

/** 在选择字段形状校验通过后，预检和出件按同一目录决定可选文书。 */
export function selectRetainer342Templates(request: Pick<RetainerGenerateRequest, 'caseType' | 'partyType' | 'documentKinds' | 'proceduralTemplateIds'>) {
  const { caseType, partyType, documentKinds } = request;
  const group = caseType === 'legal_counsel' ? '常年法律顾问' : caseType === 'criminal' ? '刑事' : partyType === 'organization' ? '公司委托' : '个人委托';
  const groupEntries = MANIFEST.groups[group];
  if (!groupEntries) throw new RetainerInputError('3.4.2 模板组不存在：' + group);
  const issues: RetainerFieldIssue[] = [];
  const requested = documentKinds && new Set<string>(documentKinds);
  const selectedCore = requested ? groupEntries.filter((entry) => requested.has(entry.kind)) : groupEntries;
  const unknown = documentKinds?.filter((kind) => !groupEntries.some((entry) => entry.kind === kind));
  if (unknown?.length) {
    issues.push({ field: 'documentKinds', label: '文书种类', message: '当前模板组不支持的文书种类：' + unknown.join('、') });
  }
  const proceduralIds = [...new Set((request.proceduralTemplateIds ?? []).map((id) => id.trim()))];
  const proceduralEntries: ProceduralEntry[] = [];
  if (proceduralIds.length && caseType !== 'civil') {
    issues.push({ field: 'proceduralTemplateIds', label: '程序性文书模板', message: '程序性文书模板仅适用于民事委托' });
  } else {
    for (const id of proceduralIds) {
      const entry = MANIFEST.procedural.find((item) => item.id === id);
      if (entry) proceduralEntries.push(entry);
      else issues.push({ field: 'proceduralTemplateIds', label: '程序性文书模板', message: '未知程序性文书模板：' + id });
    }
  }
  return { issues, group, selectedCore, proceduralIds, proceduralEntries };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requiredText(value: unknown, label: string): string {
  const result = text(value);
  if (!result || result.includes('______') || ['待填', '待补充', '待核实'].includes(result)) {
    throw new RetainerInputError(`${label}不能为空或使用占位内容，必须依据真实案件事实填写`);
  }
  return result;
}

function normalizeFeeType(value: unknown, caseType: string): 'fixed' | 'semi_risk' | 'pure_risk' {
  const raw = text(value) || 'fixed';
  const normalized = raw === 'semi-risk' ? 'semi_risk' : raw === 'pure-risk' ? 'pure_risk' : raw;
  if (!['fixed', 'semi_risk', 'pure_risk'].includes(normalized)) throw new RetainerInputError('收费方式只能是固定、半风险或全风险');
  if ((caseType === 'criminal' || caseType === 'legal_counsel') && normalized !== 'fixed') throw new RetainerInputError(caseType === 'criminal' ? '刑事模板只支持固定收费' : '常年法律顾问合同只支持固定收费');
  return normalized as 'fixed' | 'semi_risk' | 'pure_risk';
}

function feeDescForRequest(request: RetainerGenerateRequest, feeType: 'fixed' | 'semi_risk' | 'pure_risk', caseType: string): string {
  const amount = text(request.feeAmount);
  const upfront = text(request.upfrontFee);
  const risk = text(request.riskRate);
  const secondInstance = text(request.secondInstanceFee);
  const description = text(request.feeDesc);
  if (secondInstance && feeType !== 'fixed') throw new RetainerInputError('二审阶段律师费仅适用于固定收费，请清空该字段或改选固定收费');
  if (secondInstance && caseType !== 'civil') throw new RetainerInputError('二审阶段律师费仅适用于民事固定收费，请清空该字段或改选民事委托');
  if (feeType === 'fixed') {
    if (upfront || risk) throw new RetainerInputError('固定收费与风险前期金额、风险比例互斥，请清空风险字段');
    const value = amount || description;
    if (!value) throw new RetainerInputError('固定律师费金额不能为空');
    return value;
  }
  if (feeType === 'semi_risk') {
    if (amount) throw new RetainerInputError('半风险收费与固定收费金额互斥，请改填前期金额和风险比例');
    if (upfront && risk) return `前期${upfront}+${risk}%`;
    if (description) return description;
    throw new RetainerInputError('半风险收费必须填写前期金额与风险比例');
  }
  if (amount || upfront) throw new RetainerInputError('全风险收费不填写前期金额，只填风险比例（例如 回款额的15%）');
  if (risk) return `${risk}%`;
  if (description) return description;
  throw new RetainerInputError('全风险收费必须填写风险比例');
}

/** 只读预检复用生成器的阶段顺序和顾问期限互核，避免两端分别解释自然月和中文期限。 */
export function checkRetainerPeriod(input: Partial<RetainerGenerateRequest>): Promise<RetainerFieldIssue | undefined> {
  const criminal = input.caseType === 'criminal';
  const facts = criminal
    ? { case_type: input.caseType, version: input.contentVersion ?? 'legacy', stage: text(input.stage) }
    : { case_type: input.caseType, counsel_start_date: text(input.counselStartDate), counsel_end_date: text(input.counselEndDate), counsel_term: text(input.counselTerm) };
  return new Promise((resolve, reject) => {
    const child = execFilePython([SCRIPT, '--check-period'], { env: sanitizedPythonEnv(), timeout: 15000 }, (error, stdout) => {
      if (error) return reject(new Error('委托手续阶段或期限预检失败，请检查本机 Python 环境后重试'));
      try {
        const { message } = JSON.parse(stdout);
        if (typeof message !== 'string') throw new Error();
        resolve(message ? { field: criminal ? 'stage' : 'counselTerm', label: criminal ? '代理阶段' : '顾问期限', message } : undefined);
      } catch {
        reject(new Error('未取得阶段或期限核对结果，请重试'));
      }
    });
    child.stdin?.on('error', reject);
    child.stdin?.end(JSON.stringify(facts));
  });
}

function runGenerate342(inputFile: string, outDir: string, cwd: string, timeoutMs = 180000): Promise<GenerateJsonResult> {
  return new Promise((resolve, reject) => {
    const resultFile = path.join(cwd, 'result.json');
    const child = spawnPython([SCRIPT, '--input', inputFile, '--out-dir', outDir, '--result-file', resultFile], { cwd, env: sanitizedPythonEnv() });
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('3.4.2 委托文书生成超时（180 秒）')); }, timeoutMs);
    child.stderr.on('data', (data) => { stderr += String(data); });
    child.on('error', (error) => { clearTimeout(timer); reject(new Error(`无法启动 Python（${error.message}）；请确认已安装 Python 3 与 python-docx，或用 PYTHON_BIN 指定解释器`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(fs.readFileSync(resultFile, 'utf-8')) as GenerateJsonResult);
      } catch {
        reject(new Error(`3.4.2 生成脚本退出码 ${code}，未产出结果 JSON。stderr: ${stderr.slice(0, 800)}`));
      }
    });
  });
}

function resolveTargetDirectory(caseRootPath: string, targetDirInput: string): { targetDirAbs: string; targetInsideCase: boolean; targetRelDir: string } {
  const caseRootReal = fs.realpathSync(caseRootPath);
  const defaultDir = path.join(caseRootReal, '01_基础信息与代理手续', '01_委托合同与授权委托书');
  let requestedDirAbs = defaultDir;
  if (targetDirInput) {
    requestedDirAbs = path.resolve(targetDirInput);
    if (!fs.existsSync(requestedDirAbs) || !fs.statSync(requestedDirAbs).isDirectory()) {
      throw new RetainerInputError(`保存位置不存在或不可访问：${requestedDirAbs}`);
    }
    if (fs.lstatSync(requestedDirAbs).isSymbolicLink()) throw new RetainerInputError('保存位置不能是符号链接，请选择解析后的真实目录');
  }
  const lexicalRel = path.relative(path.resolve(caseRootPath), requestedDirAbs);
  const lexicalInside = lexicalRel === '' || (!path.isAbsolute(lexicalRel) && lexicalRel !== '..' && !lexicalRel.startsWith(`..${path.sep}`));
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
  return { targetDirAbs, targetInsideCase: realInside, targetRelDir: realInside ? rel.split(path.sep).join('/') : '' };
}

/**
 * 模块 5 · retainer-offline 3.4.2 内容小闭环：
 * 12 个字段 + 收费方式（固定/半风险/全风险）+ 名册律师（1-2，按序）+ 可选多委托方/案号
 * → 3 组委托类模板（含《诉讼风险告知书》补充；常年顾问走补充组）或附加 25 份程序性模板
 * → 回读无占位符 → 案件文档登记 → template_generation_records 留痕。旧 /retainer/generate 的 legacy 27 模板路径不变。
 */
export async function generateRetainer342Documents(request: RetainerGenerationRequest): Promise<RetainerGenerateResult> {
  const row = getCaseRow(request.caseId);
  if (!row) throw new RetainerInputError('案件不存在');
  if (!fs.existsSync(SCRIPT)) throw new Error('3.4.2 委托文书生成器缺失（vendor/litigation-retainer-generator/generate_342.py）');
  const caseType = request.caseType;
  const input = request.contentVersion === undefined ? { ...request, contentVersion: '342' as const } : request;
  const issues = [...collectRetainerSelectionIssues(input), ...collectRetainerFactIssues(input)];
  if (issues.length) throw new RetainerInputError(issues[0].message, { fieldPaths: issues });
  if (request.contentVersion === 'legacy') throw new RetainerInputError('342 生成入口不支持旧模板版本');
  const rawLawyerIds = request.lawyerIds.map((id) => id.trim());
  const lawyers = resolveRetainerLawyers(request);

  let partyType: 'individual' | 'organization' | undefined;
  let plaintiff = '';
  let defendant = '';
  let cause = '';
  let stage = '';
  let parties: RetainerPartyFact[] = [];
  let counselStartDate = '';
  let counselEndDate = '';
  let counselTerm = '';
  if (caseType === 'legal_counsel') {
    plaintiff = requiredText(request.plaintiff, '委托方');
    counselStartDate = requiredText(request.counselStartDate, '顾问服务开始日');
    counselEndDate = requiredText(request.counselEndDate, '顾问服务结束日');
    counselTerm = requiredText(request.counselTerm, '顾问期限');
  } else if (caseType === 'criminal') {
    partyType = 'individual';
    plaintiff = requiredText(request.plaintiff, '委托人');
    defendant = requiredText(request.defendant, '犯罪嫌疑人/被告人');
    cause = requiredText(request.cause || request.crime, '涉嫌罪名');
    stage = requiredText(request.stage, '代理阶段');
  } else {
    parties = normalizeRetainerParties(request.parties, caseType);
    if (parties.length) {
      const names = parties.map((party) => party.name).join('、');
      const declared = text(request.plaintiff);
      if (declared && declared !== names) {
        throw new RetainerInputError(`委托方名称与逐人结构化当事人不一致：${declared} ≠ ${names}；请逐人填写后由系统合并，不得丢名或并名`);
      }
      plaintiff = names;
      const derived: 'individual' | 'organization' = parties.some((party) => party.partyType === 'organization') ? 'organization' : 'individual';
      if (request.partyType !== undefined && request.partyType !== derived) {
        throw new RetainerInputError('主体类型与逐人结构化当事人矛盾：含组织当事人时必须按组织分支渲染');
      }
      partyType = derived;
    } else {
      if (request.partyType !== 'individual' && request.partyType !== 'organization') {
        throw new RetainerInputError('民事委托方主体类型必须明确选择 individual 或 organization');
      }
      partyType = request.partyType;
      plaintiff = requiredText(request.plaintiff, '委托方');
    }
    defendant = requiredText(request.defendant, '对方当事人');
    cause = requiredText(request.cause, '民事案由');
    stage = requiredText(request.stage, '代理阶段');
  }
  const firstOrgParty = parties.find((party) => party.partyType === 'organization');
  const legalRep = text(request.legalRep) || firstOrgParty?.legalRep || '';
  const legalRepPosition = text(request.legalRepPosition) || firstOrgParty?.legalRepPosition || '';
  const detention = text(request.detention);
  const court = text(request.court ?? row.profile.court).replace(/[：:]+$/, '').trim();
  const letterOnly = caseType === 'civil' && Array.isArray(request.documentKinds) && request.documentKinds.length > 0 && request.documentKinds.every((kind) => kind === 'law_firm_letter');
  if (letterOnly && !court) throw new RetainerInputError('办案机关不能为空');
  const caseNo = caseType === 'legal_counsel' ? '' : resolveCaseNo(request.caseNo, row.profile.caseNumber);
  const hasFee = [request.feeDesc, request.feeAmount, request.upfrontFee, request.riskRate, request.secondInstanceFee].some((value) => Boolean(text(value)));
  const withoutFee = letterOnly && !hasFee;
  const feeType = normalizeFeeType(withoutFee ? 'fixed' : request.feeType, caseType);
  const feeDesc = withoutFee ? '' : feeDescForRequest(request, feeType, caseType);
  const selection = selectRetainer342Templates({ ...request, partyType });
  if (selection.issues.length) throw new RetainerInputError(selection.issues[0].message, { fieldPaths: selection.issues });
  const { group, selectedCore, proceduralIds, proceduralEntries } = selection;
  const targetDirInput = text(request.targetDir);
  if (targetDirInput && !path.isAbsolute(targetDirInput)) throw new RetainerInputError('保存位置必须是绝对目录路径，不能按服务进程目录解析相对路径');
  const target = resolveTargetDirectory(row.rootPath, targetDirInput);
  const normalizedParties = parties.map((party) => ({
    name: party.name, partyType: party.partyType, idNo: party.idNo ?? '', creditCode: party.creditCode ?? '',
    legalRep: party.legalRep ?? '', legalRepPosition: party.legalRepPosition ?? '', relationship: party.relationship ?? ''
  }));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer342-gen-'));
  try {
    const inputFile = path.join(workDir, 'input.json');
    const outDir = path.join(workDir, 'out');
    fs.writeFileSync(inputFile, JSON.stringify({
      case_type: caseType, party_type: partyType ?? 'individual', plaintiff, defendant, cause, stage, case_no: caseNo,
      court, detention, legal_rep: legalRep, legal_rep_position: legalRepPosition,
      fee_type: feeType, fee_desc: feeDesc, letter_only: withoutFee,
      second_instance_fee: text(request.secondInstanceFee),
      lawyers: lawyers.map((lawyer) => ({ name: lawyer.name, phone: lawyer.phone, title: lawyer.title })),
      parties: normalizedParties,
      client_id_no: text(request.clientIdNo), client_phone: text(request.clientPhone), client_relationship: text(request.clientRelationship),
      counsel_start_date: counselStartDate, counsel_end_date: counselEndDate, counsel_term: counselTerm,
      document_kinds: selectedCore.map((entry) => entry.kind),
      procedural_ids: proceduralIds,
      year: new Date().getFullYear()
    }), 'utf-8');
    const result = await runGenerate342(inputFile, outDir, workDir);
    if (!result.success) {
      const message = result.errors?.join('；') || '3.4.2 委托文书生成失败';
      if (result.error_kind === 'input') throw new RetainerInputError(message);
      throw new Error(message);
    }
    const files = registerGeneratedDocs(request.caseId, target.targetDirAbs, target.targetRelDir, target.targetInsideCase, result);
    const outputFiles = files.map((file) => {
      let sha256: string | undefined;
      try {
        const abs = file.relPath ? path.join(row.rootPath, ...file.relPath.split('/')) : path.join(target.targetDirAbs, file.fileName);
        if (fs.existsSync(abs)) sha256 = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      } catch {
        sha256 = undefined;
      }
      return { ...file, sha256 };
    });
    const templateSnapshot: RetainerTemplateSnapshot[] = [
      ...selectedCore.map((entry) => ({ key: `342/${entry.relativePath}`, profile: group, fileName: entry.fileName, kind: entry.kind, role: entry.role, version: entry.version, sha256: entry.sha256 })),
      ...proceduralEntries.map((entry) => ({ key: `342/procedural/${entry.id}`, profile: entry.category, fileName: entry.fileName, kind: 'procedural', role: entry.role, version: entry.version, sha256: entry.sha256 }))
    ];
    const inputsSnapshot = {
      schemaVersion: 4,
      contentVersion: '342',
      templateSetVersion: MANIFEST.version,
      caseType, partyType: partyType ?? null, plaintiff, defendant: defendant || null, cause: cause || null, stage: stage || null, caseNo: caseNo || null,
      court: court || null, detention: detention || null,
      legalRep: legalRep || null, legalRepPosition: legalRepPosition || null,
      lawyerIds: rawLawyerIds,
      lawyers: lawyers.map((lawyer, index) => ({ id: rawLawyerIds[index] ?? null, name: lawyer.name, phone: lawyer.phone, title: lawyer.title })),
      parties: normalizedParties,
      clientIdNo: text(request.clientIdNo) || null, clientPhone: text(request.clientPhone) || null, clientRelationship: text(request.clientRelationship) || null,
      counselStartDate: counselStartDate || null, counselEndDate: counselEndDate || null, counselTerm: counselTerm || null,
      feeType, feeDesc: feeDesc || null, secondInstanceFee: text(request.secondInstanceFee) || null, letterOnly: withoutFee,
      documentKinds: selectedCore.map((entry) => entry.kind),
      proceduralTemplateIds: proceduralIds,
      targetDir: targetDirInput || null
    };
    let record: RetainerTemplateGenerationRecord | undefined;
    let traceWarning: string | undefined;
    try {
      record = writeTemplateGenerationRecord(request.caseId, row.rootPath, {
        registryVersion: REGISTRY_VERSION,
        templateSnapshot,
        inputsSnapshot,
        outputFiles,
        batchDirRelPath: target.targetInsideCase ? target.targetRelDir : target.targetDirAbs
      } satisfies Omit<RetainerTemplateGenerationRecord, 'id' | 'caseId' | 'createdAt'>);
    } catch (error) {
      const detail = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      traceWarning = `文书已生成，但本地生成留痕写入失败，当前无留痕记录：${detail}`;
    }
    return {
      success: true,
      batchDirRelPath: target.targetInsideCase ? target.targetRelDir : target.targetDirAbs,
      files,
      pendingItems: result.pending_items || [],
      errors: [],
      templateRegistryVersion: REGISTRY_VERSION,
      templateSnapshot,
      recordId: record?.id,
      ...(traceWarning ? { traceWarning } : {})
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
