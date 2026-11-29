import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaseDocument, RetainerGenerateRequest, RetainerGenerateResult, RetainerGeneratedFile } from '@litigation/shared';
import { INBOX_FOLDER_PATH } from '@litigation/shared';
import { getCaseRow } from './db.js';
import { upsertDocument } from './db.js';
import { caseEvents } from './caseManager.js';
import { resolveLawyersByIds } from './lawyerService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENERATE_SCRIPT = path.join(__dirname, '..', 'vendor', 'litigation-retainer-generator', 'generate.py');

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface GenerateJsonResult {
  success: boolean;
  version?: string;
  output_dir?: string;
  files?: Record<string, string>;
  manifest?: Record<string, { kind: string; role: string; path: string }>;
  pending_items?: string[];
  errors?: string[];
}

function runGenerate(args: string[], cwd: string, timeoutMs = 180000): Promise<GenerateJsonResult> {
  return new Promise((resolve, reject) => {
    const resultFile = path.join(cwd, 'result.json');
    const child = spawn('python3', [GENERATE_SCRIPT, ...args, '--quiet', '--result-file', resultFile], {
      cwd,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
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

function registerGeneratedDocs(caseId: string, caseRoot: string, targetDirAbs: string, targetRelDir: string, result: GenerateJsonResult): RetainerGeneratedFile[] {
  const registered: RetainerGeneratedFile[] = [];
  for (const [fileName, absPath] of Object.entries(result.files || {})) {
    const finalAbs = uniqueTargetFile(targetDirAbs, fileName);
    fs.copyFileSync(absPath, finalAbs);
    const finalName = path.basename(finalAbs);
    const stat = fs.statSync(finalAbs);
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(finalAbs)).digest('hex');
    const meta = result.manifest?.[fileName];
    const relPath = targetRelDir ? `${targetRelDir}/${finalName}` : '';
    if (relPath) {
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
      upsertDocument(doc);
      caseEvents.emit('case_update', { caseId, type: 'doc_moved', docId: doc.id });
    }
    registered.push({ fileName: finalName, kind: meta?.kind || 'other', role: meta?.role || '委托手续', relPath });
  }
  return registered;
}

function sanitizeSegment(value: string, fallback: string): string {
  const clean = value.replace(/[\r\n\\/:*?"<>|]/g, ' ').trim();
  return clean || fallback;
}

function uniqueTargetFile(dirAbs: string, fileName: string): string {
  // 同名文件自动加（2）（3）后缀，绝不覆盖旧文件
  if (!fs.existsSync(path.join(dirAbs, fileName))) return path.join(dirAbs, fileName);
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  for (let i = 2; i < 100; i++) {
    const candidate = path.join(dirAbs, `${base}（${i}）${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`同名文件过多，无法自动命名：${fileName}`);
}

export async function generateRetainerDocuments(request: RetainerGenerateRequest): Promise<RetainerGenerateResult> {
  const row = getCaseRow(request.caseId);
  if (!row) throw new Error('案件不存在');
  if (!fs.existsSync(GENERATE_SCRIPT)) throw new Error('委托手续生成器缺失（vendor/litigation-retainer-generator）');
  const lawyers = resolveLawyersByIds(request.lawyerIds || []);
  if (!lawyers.length) throw new Error('请先在设置→委托手续档案中添加律师，或勾选至少一名律师');
  if (!request.plaintiff?.trim()) throw new Error('委托方不能为空');
  if (!request.feeDesc?.trim()) throw new Error('律师费不能为空');
  if (!request.stage?.trim()) throw new Error('代理阶段不能为空');
  if (request.caseType === 'criminal' && request.feeType === 'semi-risk') {
    throw new Error('刑事案件不能风险收费，请改用固定收费');
  }
  if (request.caseType === 'legal_counsel' && (!request.counselStartDate || !request.counselEndDate || !request.counselTerm)) {
    throw new Error('常年法律顾问必须填写顾问服务起止日期与顾问期限');
  }

  // 归档位置：默认本案骨架中的「01_基础信息与代理手续/01_委托合同与授权委托书」（该子目录的既有职责就是
  // 委托代理合同、授权委托书、律所公函）；用户可自选任意文件夹（跟不同律师合作的坚果云同步文件夹等）
  const defaultDir = path.join(row.rootPath, '01_基础信息与代理手续', '01_委托合同与授权委托书');
  let targetDirAbs = defaultDir;
  let targetInsideCase = true;
  let targetRelDir = '01_基础信息与代理手续/01_委托合同与授权委托书';
  if (request.targetDir?.trim()) {
    const resolved = path.resolve(request.targetDir.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`保存位置不存在或不可访问：${resolved}`);
    }
    targetDirAbs = resolved;
    const rel = path.relative(path.resolve(row.rootPath), resolved);
    targetInsideCase = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
    targetRelDir = targetInsideCase ? rel.split(path.sep).join('/') : '';
  }
  fs.mkdirSync(targetDirAbs, { recursive: true });

  const args: string[] = ['--case-type', request.caseType];
  if (request.caseType === 'civil') {
    args.push('--party-type', request.partyType === 'organization' ? 'organization' : 'individual');
    if (request.feeType === 'semi-risk') {
      args.push('--fee-type', 'semi-risk');
      if (!request.upfrontFee?.trim() || !request.riskRate?.trim()) {
        throw new Error('半风险收费必须填写前期金额与风险比例');
      }
      args.push('--upfront-fee', sanitizeSegment(request.upfrontFee, '前期费用'), '--risk-rate', sanitizeSegment(request.riskRate, '5%'));
    }
  }
  if (lawyers[0]) {
    args.push('--lawyer-1-name', sanitizeSegment(lawyers[0].name, '律师1'), '--lawyer-1-phone', lawyers[0].phone);
    args.push('--lawyer-1-title', lawyers[0].title);
  }
  if (lawyers[1]) {
    args.push('--lawyer-2-name', sanitizeSegment(lawyers[1].name, '律师2'), '--lawyer-2-phone', lawyers[1].phone);
    args.push('--lawyer-2-title', lawyers[1].title);
  }
  if (request.caseType === 'legal_counsel') {
    args.push('--counsel-start-date', sanitizeSegment(request.counselStartDate!, ''));
    args.push('--counsel-end-date', sanitizeSegment(request.counselEndDate!, ''));
    args.push('--counsel-term', sanitizeSegment(request.counselTerm!, '壹年'));
    args.push(sanitizeSegment(request.plaintiff, '委托方'), sanitizeSegment(request.feeDesc, '顾问费'));
  } else if (request.caseType === 'criminal') {
    if (request.clientIdNo) args.push('--client-id-no', sanitizeSegment(request.clientIdNo, ''));
    if (request.clientPhone) args.push('--client-phone', sanitizeSegment(request.clientPhone, ''));
    if (request.clientRelationship) args.push('--client-relationship', sanitizeSegment(request.clientRelationship, ''));
    args.push(
      sanitizeSegment(request.plaintiff, '委托人'),
      sanitizeSegment(request.defendant || request.plaintiff, '当事人'),
      sanitizeSegment(request.crime || '案件', '案件'),
      sanitizeSegment(request.feeDesc, '律师费'),
      sanitizeSegment(request.stage, '一审'),
      sanitizeSegment(request.detention || '______看守所', '______看守所')
    );
  } else {
    args.push(
      sanitizeSegment(request.plaintiff, '委托方'),
      sanitizeSegment(request.defendant || '对方当事人', '对方当事人'),
      sanitizeSegment(request.cause || '合同纠纷', '案由'),
      sanitizeSegment(request.feeDesc, '律师费'),
      sanitizeSegment(request.stage, '一审'),
      sanitizeSegment(request.court || '______人民法院', '______人民法院'),
      sanitizeSegment(request.legalRep || '______', '______'),
      sanitizeSegment(request.legalRepPosition || '______', '______')
    );
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retainer-gen-'));
  try {
    const result = await runGenerate(args, workDir);
    if (!result.success) {
      return {
        success: false,
        batchDirRelPath: '',
        files: [],
        pendingItems: result.pending_items || [],
        errors: result.errors?.length ? result.errors : ['生成失败：请检查参数与模板']
      };
    }
    const files = registerGeneratedDocs(request.caseId, row.rootPath, targetDirAbs, targetRelDir, result);
    return {
      success: true,
      batchDirRelPath: targetRelDir || targetDirAbs,
      files,
      pendingItems: result.pending_items || [],
      errors: []
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
