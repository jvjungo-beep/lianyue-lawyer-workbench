import { spawnPython } from './pythonRuntime.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RetainerChecks, CaseDocument, RetainerFieldIssue, RetainerGenerateRequest, RetainerGenerateResult, RetainerGeneratedFile, RetainerPartyFact, RetainerTemplateGenerationRecord } from '@litigation/shared';
import { INBOX_FOLDER_PATH, parseMoneyToCents, resolveFilingFee } from '@litigation/shared';
import { isDeepStrictEqual } from 'node:util';
import { deleteDocumentRow, getDb, upsertDocument, withDocumentTransaction } from './db.js';
import { assertCheckedProfileExpected, caseEvents } from './caseManager.js';
import { verifyCaseDirectory } from './caseDirectoryGuard.js';
import { syncFileCleanup } from './syncFileCleanup.js';
import { retainerProfileSnapshot, type RetainerTargetSnapshot } from '@litigation/shared';
import { listLawyers, resolveLawyersByIds } from './lawyerService.js';
import {
  atomicPublishImmutableFile, discardVerifiedSyncFile, normalizeSyncPathNFC, syncFileIdentity, withVerifiedSyncDirectory
} from './nutstoreGuard.js';
import { getRetainerTemplateRegistryVersion, selectRetainerTemplates, writeTemplateGenerationRecord } from './templateRegistry.js';
import { collectRetainerFieldIssues, partyNameSeparatorIssue, resolveRetainerPartyNames, retainerCaseNoIssue } from './retainerValidation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENERATE_SCRIPT = path.join(__dirname, '..', 'vendor', 'litigation-retainer-generator', 'generate.py');

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 用户输入校验错误：路由层据此返回 400，与生成器/磁盘等系统错误（500）区分。 */
export class RetainerInputError extends Error {
  readonly fieldPaths?: RetainerFieldIssue[];
  constructor(message: string, options?: { fieldPaths?: RetainerFieldIssue[] }) {
    super(message);
    this.name = 'RetainerInputError';
    this.fieldPaths = options?.fieldPaths;
  }
}

/** 模板缺必需槽位的错误码（v0.139 V-01）：调用方据此给出可修复提示，而不是笼统 500。 */
export const RETAINER_TEMPLATE_SLOT_MISSING = 'RETAINER_TEMPLATE_SLOT_MISSING';

/**
 * 模板缺必需槽位：属于「模板/环境数据缺陷」，不是网络或磁盘故障。
 * 路由层据此返回 400 + code=RETAINER_TEMPLATE_SLOT_MISSING + missing 列表，绝不落 500。
 */
export class RetainerTemplateSlotError extends Error {
  constructor(
    readonly missing: string[],
    readonly template: string,
    message: string
  ) {
    super(message);
    this.name = 'RetainerTemplateSlotError';
  }
}

/** types.ts 由主接线维护；这里先接收新增结构化固定金额，旧调用仍可只传 feeDesc。 */
export interface RetainerGenerationRequest extends RetainerGenerateRequest, RetainerChecks {
  /** 固定收费的结构化金额（元）；半风险收费不得传此字段。 */
  feeAmount?: string;
  /** 向导确认的姓名，顺序与 lawyerIds 相同。旧调用方可以省略。 */
  expectedLawyerNames?: string[];
}

/** 解析当前名册后立即核对向导所见姓名，两版出件共用本次解析结果。 */
export function resolveRetainerLawyers(request: RetainerGenerationRequest) {
  let lawyers: ReturnType<typeof resolveLawyersByIds>;
  try {
    lawyers = resolveLawyersByIds(request.lawyerIds);
  } catch (error) {
    throw new RetainerInputError(error instanceof Error ? error.message : String(error));
  }
  if (!lawyers.length) throw new RetainerInputError('请明确勾选 1 至 2 名律师；系统不会回退到名册第一人');
  for (const lawyer of lawyers) if (!lawyer.name.trim()) throw new RetainerInputError('名册律师姓名不能为空');
  const expected = request.expectedLawyerNames;
  if (expected !== undefined && (!Array.isArray(expected) || expected.length !== lawyers.length ||
    lawyers.some((lawyer, index) => lawyer.name !== expected[index]))) {
    throw new RetainerInputError('选中律师的名册信息已变更，请核对后重新勾选');
  }
  return lawyers;
}

export interface GenerateJsonResult {
  success: boolean;
  version?: string;
  output_dir?: string;
  files?: Record<string, string>;
  manifest?: Record<string, { kind: string; role: string; path: string }>;
  pending_items?: string[];
  errors?: string[];
  error_kind?: 'input' | 'system';
  field?: 'feeDesc';
  /** v0.139 V-01：模板缺槽位的结构化回传（只有该场景才带）。 */
  missing_slots?: string[];
  template?: string;
  code?: string;
}

/** 生成器返回结构化「模板缺槽位」时的统一判定：error_kind=system + 明确的缺槽列表。 */
function isTemplateSlotMissing(result: GenerateJsonResult): boolean {
  return result.error_kind === 'system' && Array.isArray(result.missing_slots) && result.missing_slots.length > 0;
}

type ResolvedRetainerFee = ReturnType<typeof resolveFilingFee>;

export function sanitizedPythonEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PYTHONIOENCODING: 'utf-8' };
  // v0.149：Windows 的「用户级 site-packages」路径由 APPDATA/USERPROFILE 推导。
  // 只透传 PATH/HOME 时，装在 %APPDATA%\Python\Python3xx\site-packages 的 python-docx
  // 会在子进程里"消失"（ModuleNotFoundError: No module named 'docx'），这里补齐这几个变量。
  for (const key of [
    'PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER',
    'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH',
    'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'PYTHONUSERBASE'
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function runGenerate(args: string[], cwd: string, timeoutMs = 180000): Promise<GenerateJsonResult> {
  return new Promise((resolve, reject) => {
    const resultFile = path.join(cwd, 'result.json');
    const child = spawnPython([GENERATE_SCRIPT, '--quiet', '--result-file', resultFile, ...args], {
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
      reject(new Error(`无法启动 Python（${err.message}）；请确认已安装 Python 3 与 python-docx，或用 PYTHON_BIN 指定解释器`));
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

/**
 * 测试专用注入口（与 caseManager/dshBridge 的 __set...ForTests 同一惯例）：
 * 让用例在不起 Python、不动内置模板的前提下模拟「模板缺槽位」等生成器返回。
 * 生产路径始终走 runGenerate，路由不传这个注入。
 */
export type RetainerGenerateRunner = (args: string[], cwd: string, timeoutMs?: number) => Promise<GenerateJsonResult>;
let generateRunner: RetainerGenerateRunner = runGenerate;
export function __setRetainerGenerateRunnerForTests(runner?: RetainerGenerateRunner): void {
  generateRunner = runner ?? runGenerate;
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

/** 当事人可选事实：占位或空值一律视为未提供，绝不用默认值补齐。 */
function optionalFact(value: unknown, label: string): string {
  const text = optionalText(value);
  if (!text || text.includes('______') || ['待填', '待补充', '待核实', '无'].includes(text)) return '';
  if (text.length > 60) throw new RetainerInputError(`${label}超长，请核对后重填`);
  return text;
}

const RETAINER_PARTY_LIMIT = 10;

/**
 * 逐人校验多当事人事实（R-10）：一条当事人一个对象，姓名不丢不并。
 * 主体类型必须逐人明确；个人按证件号码渲染，组织按统一社会信用代码与法定代表人渲染。
 */
export function normalizeRetainerParties(input: unknown, caseType: string): RetainerPartyFact[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new RetainerInputError('多当事人必须是结构化数组，不能是拼接后的姓名文本');
  if (!input.length) return [];
  if (caseType !== 'civil') throw new RetainerInputError('逐人结构化当事人仅适用于民事委托；刑事与常年顾问请填写单一委托方');
  if (input.length > RETAINER_PARTY_LIMIT) throw new RetainerInputError(`当事人最多 ${RETAINER_PARTY_LIMIT} 位`);
  const seen = new Set<string>();
  return input.map((item, index) => {
    const position = index + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new RetainerInputError(`第 ${position} 位当事人必须是结构化对象`);
    }
    const record = item as Record<string, unknown>;
    const name = requiredText(record.name, `第 ${position} 位当事人姓名`);
    const separatorIssue = partyNameSeparatorIssue(name, position, record.partyType);
    if (separatorIssue) throw new RetainerInputError(separatorIssue.message, { fieldPaths: [separatorIssue] });
    if (seen.has(name)) throw new RetainerInputError(`当事人姓名重复：${name}，请核对后重试`);
    seen.add(name);
    const partyType = record.partyType;
    if (partyType !== 'individual' && partyType !== 'organization') {
      throw new RetainerInputError(`当事人 ${name} 的主体类型必须明确为 individual 或 organization`);
    }
    return {
      name,
      partyType,
      idNo: optionalFact(record.idNo, `当事人 ${name} 的证件号码`),
      creditCode: optionalFact(record.creditCode, `当事人 ${name} 的统一社会信用代码`),
      legalRep: optionalFact(record.legalRep, `当事人 ${name} 的法定代表人`),
      legalRepPosition: optionalFact(record.legalRepPosition, `当事人 ${name} 的法定代表人职务`),
      relationship: optionalFact(record.relationship, `当事人 ${name} 与委托人关系`)
    };
  });
}

/**
 * 案号只来自输入或案件资料（R-10）：显式输入非法直接报错；
 * 案件资料里的历史值不可用（空/占位/明显不是案号）时按缺失处理，文书内留空占位。
 */
export function resolveCaseNo(explicit: unknown, profileCaseNumber: unknown): string {
  const error = retainerCaseNoIssue(explicit);
  if (error) throw new RetainerInputError(error.message, { fieldPaths: [error] });
  const provided = optionalText(explicit);
  if (provided) return provided;
  const fallback = optionalText(profileCaseNumber);
  if (retainerCaseNoIssue(fallback)) return '';
  return fallback;
}

/** 立案前允许没有案号。已有值无法判断时，只在本批确实有案号栏时提示核对。 */
export function retainerPendingItems(items: string[] = [], files: RetainerGeneratedFile[], caseNo: string, stored: unknown): string[] {
  if (caseNo || !optionalText(stored) || !files.some(({ kind }) => [
    'civil_contract', 'civil_contract_org', 'civil_authorization', 'civil_authorization_org',
    'criminal_contract', 'criminal_authorization', 'law_firm_letter'
  ].includes(kind))) return items;
  const warning = '档案案号无法确认为本案完整案号，文书案号已留空，请核对案件资料';
  return [...items.filter((item) => !item.includes('补充案件真实案号')), warning];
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

/** 只读选址。默认目录可以尚未建立，自选目录必须已存在。 */
export function checkRetainerTarget(caseId: string, targetDirInput = '', checks: RetainerChecks = {}) {
  const selected = verifyCaseDirectory(caseId, { expectedDirectory: checks.expectedDirectory });
  if (targetDirInput && !path.isAbsolute(targetDirInput)) throw new RetainerInputError('保存位置必须是绝对目录路径');
  const targetDir = targetDirInput || path.join(selected.rootReal, '01_基础信息与代理手续', '01_委托合同与授权委托书');
  const checked = verifyCaseDirectory(caseId, {
    targetDir, expectedDirectory: selected.directoryToken, expectedTarget: checks.expectedTarget
  });
  if (targetDirInput && !fs.statSync(targetDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new RetainerInputError('保存位置不存在或不可访问，请重新选择');
  }
  if (!targetDirInput && !checked.targetInsideCase) throw new RetainerInputError('默认保存目录必须在本案内');
  if (checks.expectedProfile !== undefined) assertCheckedProfileExpected(checked, checks.expectedProfile);
  const target: RetainerTargetSnapshot = {
    targetDir, expectedDirectory: checked.directoryToken, expectedTarget: checked.targetToken
  };
  return { target, checked };
}

export function resolveRetainerTarget(caseId: string, caseRootPath: string, targetDirInput: string, checks: RetainerChecks = {}) {
  const { target, checked } = checkRetainerTarget(caseId, targetDirInput, checks);
  if (checked.rootPath !== caseRootPath) throw new RetainerInputError('案件目录已变更，请重新选择');
  const expected = retainerProfileSnapshot(checked.profile);
  assertCheckedProfileExpected(checked, expected);
  // 只在通过核验后建立案内默认目录。每次新建后将快照推进到刚确认的祖先。
  if (!targetDirInput) {
    for (const dir of [path.dirname(target.targetDir), target.targetDir]) {
      if (fs.existsSync(dir)) continue;
      const check = () => assertCheckedProfileExpected(verifyCaseDirectory(caseId, target), expected);
      withVerifiedSyncDirectory(path.dirname(dir), check, parent => {
        // 先在已有祖先实测发布所需能力，复核期间换主则停止，不沿旧路径补删。
        syncFileCleanup.prepare(parent);
        check();
        fs.mkdirSync(path.join(parent, path.basename(dir)));
      });
      target.expectedTarget = verifyCaseDirectory(caseId, target).targetToken;
    }
  }
  const targetDirAbs = checked.targetPath;
  const targetInsideCase = checked.targetInsideCase;
  const targetRelDir = targetInsideCase ? path.relative(checked.rootReal, targetDirAbs).split(path.sep).join('/') : '';
  function recheck() {
    try {
      return verifyCaseDirectory(caseId, target);
    } catch (error) {
      if (error instanceof Error) error.message = '案件目录或保存目录已变更，请重新选择。' + error.message;
      throw error;
    }
  }
  function checkDirectory() {
    const current = recheck();
    if (current.targetInsideCase !== targetInsideCase || current.targetPath !== targetDirAbs ||
        fs.realpathSync.native(normalizeSyncPathNFC(targetDirAbs)) !== targetDirAbs) {
      throw Object.assign(new Error('案件目录或委托手续保存目录已变更，请重新选择'), {
        statusCode: 409, code: 'CASE_DIRECTORY_CONFLICT'
      });
    }
    return current;
  }
  function checkTarget() {
    assertCheckedProfileExpected(checkDirectory(), expected);
  }
  checkTarget();
  return { caseId, targetDirAbs, targetInsideCase, targetRelDir, checkDirectory, checkTarget };
}

type RetainerTarget = ReturnType<typeof resolveRetainerTarget>;

class RetainerPublishError extends Error {
  constructor(readonly target: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

function uniqueTargetFile(target: RetainerTarget, fileName: string, sourceAbs: string) {
  if (!fileName || path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') {
    throw new Error(`生成器返回了非法文件名：${fileName}`);
  }
  const dir = target.targetDirAbs;
  const data = fs.readFileSync(sourceAbs);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  for (let index = 1; index < 100; index++) {
    const candidateName = index === 1 ? fileName : `${base}（${index}）${ext}`;
    const candidate = normalizeSyncPathNFC(path.join(dir, candidateName));
    target.checkTarget();
    try {
      // N5 会在建临时文件、硬链接发布和每次清理前复核。完成后也不能沿换主路径取文件属性。
      const stat = atomicPublishImmutableFile(candidate, data, target.checkDirectory);
      target.checkDirectory();
      return { file: candidate, stat, sha256 };
    } catch (error) {
      const { statusCode, code } = error as { statusCode?: number; code?: string };
      // 只有 N5 的无业务错误码同名冲突允许避让。目录冲突不能换一个文件名重试。
      if (statusCode === 409 && !code) continue;
      // 建立正式链接后清理临时名也可能抛错。仅保留待核对的路径，不认作已发布。
      throw new RetainerPublishError(candidate, error);
    }
  }
  throw new Error(`同名文件过多，无法自动命名：${fileName}`);
}

type RetainerPublication = { file: string; stat?: fs.BigIntStats; sha256?: string };

// 正式名可能已由同字节的新稿接手。只与 N5 从原写入实体核得的最终版本比对，不从路径重新认领。
function samePublication(current: fs.BigIntStats | undefined, receipt: fs.BigIntStats | undefined) {
  return current?.isFile() && receipt?.ino && current.ctimeNs === receipt.ctimeNs &&
    syncFileIdentity(current) === syncFileIdentity(receipt);
}

function checkPublications(target: RetainerTarget, files: RetainerPublication[]) {
  withVerifiedSyncDirectory(target.targetDirAbs, target.checkDirectory, dir => {
    for (const { file, stat } of files) {
      const current = fs.lstatSync(path.join(dir, path.basename(file)), { bigint: true, throwIfNoEntry: false });
      if (!samePublication(current, stat)) {
        throw Object.assign(new Error('刚发布的文件已变化，请核对保存位置：' + path.basename(file)), {
          code: 'IMMUTABLE_PUBLISH_UNCERTAIN', statusCode: 409
        });
      }
    }
  });
}

type RegisteredRetainerFile = RetainerGeneratedFile & { sha256: string };

export function registerGeneratedDocs(target: RetainerTarget, result: GenerateJsonResult): RegisteredRetainerFile[] {
  const { caseId, targetDirAbs, targetInsideCase, targetRelDir } = target;
  const registered: RegisteredRetainerFile[] = [];
  const attemptedFiles: RetainerPublication[] = [];
  const newDocIds: string[] = [];
  const newDocs: CaseDocument[] = [];
  const currentCase = () => {
    const row = getDb().prepare('SELECT * FROM cases WHERE id=?').get(caseId);
    if (!row) throw new Error('案件登记已不存在，请核对案件');
    return { ...row };
  };
  let touch: { previous: string; written: ReturnType<typeof currentCase> } | undefined;
  try {
    const entries = Object.entries(result.files || {});
    if (!entries.length) throw new Error('生成器未返回任何文件');
    for (const [fileName, absPath] of entries) {
      const published = uniqueTargetFile(target, fileName, absPath);
      attemptedFiles.push(published);
      target.checkTarget();
      // N5 已从稳定目录读回并逐字节核对；登记与留痕沿用同一份内容摘要。
      const { file: finalAbs, stat, sha256 } = published;
      const finalName = path.basename(finalAbs);
      const meta = result.manifest?.[fileName];
      // 选择案件根目录时 targetRelDir===''，仍是案内文件，relPath 应仅为文件名。
      const relPath = targetInsideCase ? (targetRelDir ? `${targetRelDir}/${finalName}` : finalName) : '';
      let downloadUrl: string | undefined;
      if (targetInsideCase) {
        const doc: CaseDocument = {
          id: `doc_retainer_${crypto.randomUUID().slice(0, 8)}`,
          caseId,
          folderPath: targetRelDir,
          fileName: finalName,
          originalFileName: fileName,
          relPath,
          ext: path.extname(finalName).toLowerCase(),
          mimeType: DOCX_MIME,
          sizeBytes: Number(stat.size),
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
        target.checkTarget();
        checkPublications(target, [published]);
        // upsert 同时推进案件时间。仅在本次登记的短事务中取基线，两次登记之间的独立编辑成为新基线。
        touch = withDocumentTransaction(() => {
          const before = currentCase();
          const previous = touch && isDeepStrictEqual(before, touch.written) ? touch.previous : String(before.updated_at);
          upsertDocument(doc);
          return { previous, written: { ...before, updated_at: doc.updatedAt } };
        });
        newDocIds.push(doc.id);
        newDocs.push(doc);
        downloadUrl = `/api/documents/${encodeURIComponent(doc.id)}/raw?download=1`;
      }
      registered.push({ fileName: finalName, kind: meta?.kind || 'other', role: meta?.role || '委托手续', relPath, downloadUrl, sha256 });
    }
    target.checkTarget();
    checkPublications(target, attemptedFiles);
    for (const doc of newDocs) caseEvents.emit('case_update', { caseId, type: 'doc_moved', docId: doc.id });
    target.checkTarget();
    checkPublications(target, attemptedFiles);
    return registered;
  } catch (error) {
    const rollbackErrors: string[] = [];
    let uncertainCode = (error as NodeJS.ErrnoException)?.code === 'IMMUTABLE_PUBLISH_UNCERTAIN'
      ? 'IMMUTABLE_PUBLISH_UNCERTAIN' : undefined;
    if (error instanceof RetainerPublishError) {
      const code = (error.cause as NodeJS.ErrnoException)?.code;
      if (code === 'CASE_DIRECTORY_CONFLICT' || code === 'CASE_NOT_FOUND' || code === 'IMMUTABLE_PUBLISH_UNCERTAIN') {
        // 此时可能只写了隐藏文件，也可能已经建立正式链接。两者都不能按旧路径推断或清理。
        uncertainCode = code;
        rollbackErrors.push(`可能残留“${path.basename(error.target)}”或对应的隐藏临时文件`);
        if (code === 'IMMUTABLE_PUBLISH_UNCERTAIN' && error.cause instanceof Error && error.cause.cause instanceof Error) {
          rollbackErrors.push(error.cause.cause.message);
        }
      } else {
        attemptedFiles.push({ file: error.target });
      }
    }
    let indexRestored = true;
    for (const docId of [...newDocIds].reverse()) {
      try { deleteDocumentRow(docId); } catch (rollbackError) {
        indexRestored = false;
        rollbackErrors.push(`索引 ${docId}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }
    const last = touch;
    if (last && indexRestored) {
      try {
        withDocumentTransaction(() => {
          // 同毫秒也可能有其他编辑。整行仍为本批写后状态才恢复时间，不覆盖任何资料列。
          if (!isDeepStrictEqual(currentCase(), last.written)) return;
          getDb().prepare('UPDATE cases SET updated_at=? WHERE id=? AND updated_at=?')
            .run(last.previous, caseId, last.written.updated_at);
        });
      } catch (rollbackError) {
        rollbackErrors.push('案件更新时间：' + (rollbackError instanceof Error ? rollbackError.message : String(rollbackError)));
      }
    }
    for (const { file, stat, sha256 } of attemptedFiles.reverse()) {
      try {
        // 字段冲突仍可撤回本批，目录变更时绝不沿旧路径操作。
        withVerifiedSyncDirectory(path.dirname(file), target.checkDirectory, (dir) => {
          const stable = path.join(dir, path.basename(file));
          const current = fs.lstatSync(stable, { bigint: true, throwIfNoEntry: false });
          if (!current) {
            if (stat) rollbackErrors.push(`本批“${path.basename(file)}”已不在原位，请核对去向`);
            return;
          }
          // 只撤回本批已确认的原件，保留后来替换的同名稿件。
          if (!stat || !sha256 || !samePublication(current, stat) ||
              crypto.createHash('sha256').update(fs.readFileSync(stable)).digest('hex') !== sha256) {
            rollbackErrors.push(`无法确认“${path.basename(file)}”的归属，已保留`);
            return;
          }
          target.checkDirectory();
          if (!samePublication(fs.lstatSync(stable, { bigint: true, throwIfNoEntry: false }), stat)) {
            rollbackErrors.push(`撤回前“${path.basename(file)}”已变化，已保留`);
            return;
          }
          discardVerifiedSyncFile(stable, syncFileIdentity(stat), sha256);
          target.checkDirectory();
        });
      } catch (rollbackError) {
        rollbackErrors.push(`文件“${path.basename(file)}”：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (!rollbackErrors.length && (error as { statusCode?: number }).statusCode === 409) {
      throw Object.assign(new Error('委托手续保存失败，本批新增文件与索引已回滚：' + message), error);
    }
    if (rollbackErrors.length) {
      const failure = new Error(`委托手续保存失败，无法确认全部回滚。请先核对保存目录“${targetDirAbs}”的归属，到原案实际位置检查残留文件，不要按旧路径清理。${rollbackErrors.join('。')}。原始错误：${message}`);
      if (uncertainCode) throw Object.assign(failure, { statusCode: 409, code: uncertainCode });
      throw failure;
    }
    throw new Error(`委托手续保存失败，本批新增文件与索引已回滚：${message}`);
  }
}

export async function generateRetainerDocuments(request: RetainerGenerationRequest): Promise<RetainerGenerateResult> {
  const row = verifyCaseDirectory(request.caseId, { expectedDirectory: request.expectedDirectory });
  assertCheckedProfileExpected(row, request.expectedProfile === undefined ? retainerProfileSnapshot(row.profile) : request.expectedProfile);
  if (!fs.existsSync(GENERATE_SCRIPT)) throw new Error('委托手续生成器缺失（vendor/litigation-retainer-generator）');
  if (request.contentVersion === '342') throw new RetainerInputError('旧模板路径不支持内容版本 342，请使用 342 生成入口');
  if (request.feeType === 'pure-risk') throw new RetainerInputError('全风险收费仅适用于 contentVersion=342；旧模板路径不支持');
  // 统一字段校验入口：先一次性收集缺项/格式问题并附带字段定位；后续原有强校验继续兜底。
  const preflight = collectRetainerFieldIssues({ ...request, court: request.court ?? row.profile.court });
  if (!preflight.ok) {
    throw new RetainerInputError(preflight.issues[0]?.message || '委托手续字段校验未通过', { fieldPaths: preflight.issues });
  }
  const targetDirInput = request.targetDir?.trim() || '';
  if (targetDirInput && !path.isAbsolute(targetDirInput)) {
    throw new RetainerInputError('保存位置必须是绝对目录路径，不能按服务进程目录解析相对路径');
  }
  const lawyers = resolveRetainerLawyers(request);

  // R-10：多当事人逐人结构化；提供了逐人清单就以清单为准，姓名不丢不并。
  const parties = normalizeRetainerParties(request.parties, request.caseType);
  const partyNames = resolveRetainerPartyNames(request);
  const plaintiff = parties.length
    ? parties.map((party) => party.name).join('、')
    : requiredText(partyNames.plaintiff, '委托方');
  if (parties.length) {
    const declaredPlaintiff = optionalText(request.plaintiff);
    if (declaredPlaintiff && declaredPlaintiff !== plaintiff) {
      throw new RetainerInputError(`委托方名称与逐人结构化当事人不一致：${declaredPlaintiff} ≠ ${plaintiff}；请逐人填写后由系统合并，不得丢名或并名`);
    }
  }
  const stage = request.caseType === 'legal_counsel' ? '' : requiredText(request.stage, '代理阶段');
  let partyType: 'individual' | 'organization' | undefined;
  let defendant = '';
  let crime = '';
  let cause = '';
  if (request.caseType === 'civil') {
    // 混合主体：只要有一名组织当事人就按组织分支渲染（法定代表人/统一社会信用代码）。
    const derivedPartyType: 'individual' | 'organization' = parties.some((party) => party.partyType === 'organization')
      ? 'organization'
      : 'individual';
    if (parties.length) {
      if (request.partyType !== undefined && request.partyType !== derivedPartyType) {
        throw new RetainerInputError('主体类型与逐人结构化当事人矛盾：含组织当事人时必须按组织分支渲染');
      }
      partyType = derivedPartyType;
    } else {
      if (request.partyType !== 'individual' && request.partyType !== 'organization') {
        throw new RetainerInputError('民事委托方主体类型必须明确选择 individual 或 organization');
      }
      partyType = request.partyType;
    }
    defendant = requiredText(request.defendant, '对方当事人');
    cause = requiredText(request.cause, '民事案由');
  } else if (request.caseType === 'criminal') {
    defendant = requiredText(partyNames.defendant, '犯罪嫌疑人/被告人');
    // 罪名与本人关系已在两版共用的事实校验中核对。
    crime = requiredText(request.crime, '涉嫌罪名');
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
  // 案号只来自输入或案件资料；缺失时文书内明确留空占位，禁止编造。
  const caseNo = request.caseType === 'legal_counsel' ? '' : resolveCaseNo(request.caseNo, row.profile.caseNumber);
  const withoutFee = letterOnly && !hasFee;
  if (withoutFee) requiredText(court, '办案机关');
  const fee = withoutFee ? undefined : resolveRetainerFee(request);

  const target = resolveRetainerTarget(request.caseId, row.rootPath, targetDirInput, {
    expectedDirectory: row.directoryToken, expectedTarget: request.expectedTarget, expectedProfile: retainerProfileSnapshot(row.profile)
  });
  const { targetDirAbs, targetInsideCase, targetRelDir } = target;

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
      `--case-no=${caseNo}`,
      `--client-id-no=${optionalText(request.clientIdNo)}`,
      `--client-phone=${optionalText(request.clientPhone)}`,
      `--client-relationship=${optionalText(request.clientRelationship)}`
    );
    values = [plaintiff, defendant, crime, fee!.feeDesc, stage, optionalText(request.detention)];
  } else {
    args.push(`--case-no=${caseNo}`, `--party-type=${partyType}`, `--fee-type=${request.feeType || 'fixed'}`);
    if (request.feeType === 'semi-risk' && fee) {
      args.push(`--upfront-fee=${fee.upfrontFee}`, `--risk-rate=${fee.riskRate}`);
    }
    // 逐人当事人事实单独传参：生成器按主体类型逐人渲染并逐份出法定代表人身份证明。
    parties.forEach((party, index) => {
      const flag = `--party-${index + 1}`;
      args.push(
        `${flag}-name=${party.name}`,
        `${flag}-type=${party.partyType}`,
        `${flag}-id-no=${party.idNo ?? ''}`,
        `${flag}-credit-code=${party.creditCode ?? ''}`,
        `${flag}-legal-rep=${party.legalRep ?? ''}`,
        `${flag}-legal-rep-position=${party.legalRepPosition ?? ''}`,
        `${flag}-relationship=${party.relationship ?? ''}`
      );
    });
    const firstOrgParty = parties.find((party) => party.partyType === 'organization');
    values = [
      plaintiff, defendant, cause, fee?.feeDesc ?? '', stage, court,
      optionalText(request.legalRep) || firstOrgParty?.legalRep || '',
      optionalText(request.legalRepPosition) || firstOrgParty?.legalRepPosition || ''
    ];
  }
  if ([...args, ...values].some((arg) => arg.includes('\0'))) throw new RetainerInputError('文书字段包含无效字符');
  args.push('--', ...values);

  const legacyFeeType = request.feeType === 'semi-risk' ? 'semi-risk' : 'fixed';
  const templateSnapshot = selectRetainerTemplates({
    caseType: request.caseType,
    partyType,
    feeType: legacyFeeType,
    documentKinds: request.documentKinds
  });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-gen-'));
  try {
    const result = await generateRunner(args, workDir);
    if (!result.success) {
      const message = result.errors?.join('；') || '委托手续生成失败';
      if (result.error_kind === 'input') throw new RetainerInputError(message);
      // v0.139 V-01：模板缺槽位是可修复的模板缺陷，不是系统故障 → 结构化 400，不再落 500。
      if (isTemplateSlotMissing(result)) {
        throw new RetainerTemplateSlotError([...(result.missing_slots || [])], result.template || '', message);
      }
      throw new Error(message);
    }
    const files = registerGeneratedDocs(target, result);
    const outputFiles = files;
    const selectedLawyerIds = Array.from(new Set(
      (request.lawyerIds || []).map((id) => id.trim()).filter(Boolean)
    ));
    const snapshotOrgParty = parties.find((party) => party.partyType === 'organization');
    const inputsSnapshot = {
      // v2：保存足以还原本次生成的关键输入；先前版本仅留人数与 feeDesc，无法准确追溯律师、日期和结构化收费。
      schemaVersion: 2,
      caseType: request.caseType,
      partyType: partyType ?? null,
      feeType: request.feeType || 'fixed',
      documentKinds: request.documentKinds ?? null,
      lawyerIds: selectedLawyerIds,
      lawyers: lawyers.map((lawyer, index) => ({
        id: selectedLawyerIds[index] || null,
        name: lawyer.name,
        phone: lawyer.phone,
        title: lawyer.title
      })),
      parties: parties.map((party) => ({
        name: party.name,
        partyType: party.partyType,
        idNo: party.idNo ?? null,
        creditCode: party.creditCode ?? null,
        legalRep: party.legalRep ?? null,
        legalRepPosition: party.legalRepPosition ?? null,
        relationship: party.relationship ?? null
      })),
      plaintiff,
      defendant: defendant || null,
      cause: cause || null,
      crime: crime || null,
      stage: stage || null,
      court: court || null,
      caseNo: caseNo || null,
      legalRep: optionalText(request.legalRep) || snapshotOrgParty?.legalRep || null,
      legalRepPosition: optionalText(request.legalRepPosition) || snapshotOrgParty?.legalRepPosition || null,
      detention: optionalText(request.detention) || null,
      clientIdNo: optionalText(request.clientIdNo) || null,
      clientPhone: optionalText(request.clientPhone) || null,
      clientRelationship: optionalText(request.clientRelationship) || null,
      counselStartDate: counselStartDate || null,
      counselEndDate: counselEndDate || null,
      counselTerm: counselTerm || null,
      fee: fee ? {
        feeMode: fee.feeAmountCents !== null ? 'fixed' : 'risk',
        feeAmountCents: fee.feeAmountCents,
        upfrontFeeCents: fee.upfrontFeeCents,
        riskPercent: fee.riskPercent,
        feeDesc: fee.feeDesc
      } : null,
      feeDesc: fee?.feeDesc ?? optionalText(request.feeDesc),
      lawyerCount: lawyers.length,
      partyCount: parties.length,
      targetDir: targetDirInput || null
    };
    let record: RetainerTemplateGenerationRecord | undefined;
    let traceWarning: string | undefined;
    try {
      record = writeTemplateGenerationRecord(request.caseId, row.rootPath, {
        registryVersion: getRetainerTemplateRegistryVersion(),
        templateSnapshot,
        inputsSnapshot,
        outputFiles,
        batchDirRelPath: targetInsideCase ? targetRelDir : targetDirAbs
      } satisfies Omit<RetainerTemplateGenerationRecord, 'id' | 'caseId' | 'createdAt'>);
    } catch (error) {
      // 文书已经生成并登记，不能伪报生成失败或伪报已留痕；但必须把留痕失败显式告知调用方与界面。
      const detail = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      traceWarning = `文书已生成，但本地生成留痕写入失败，当前无留痕记录：${detail}`;
    }
    return {
      success: true,
      batchDirRelPath: targetInsideCase ? targetRelDir : targetDirAbs,
      files,
      pendingItems: retainerPendingItems(result.pending_items, files, caseNo, row.profile.caseNumber),
      errors: [],
      templateRegistryVersion: getRetainerTemplateRegistryVersion(),
      templateSnapshot,
      recordId: record?.id,
      ...(traceWarning ? { traceWarning } : {})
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
