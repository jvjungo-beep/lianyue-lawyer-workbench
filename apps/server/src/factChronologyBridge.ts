import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execPythonAsync } from './pythonRuntime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * 旧版 fact-chronology（v1.1.0 / fact-chronology-1.0）兼容运行时。
 *
 * 2026-12-24 用户决定：`skills/legal-fact-chronology` 已直接替换为新版
 * case-fact-reader（两表）。旧「事实梳理」面板 / 服务尚未迁移到新契约，这里
 * 仍使用已移入 vendor 的旧 v1 运行时以保持既有功能与测试可用；不再作为
 * builtin skill 暴露。旧面板/API 的去留与替换到新两表的接洽由 A 侧接手决定。
 */
export const LEGAL_FACT_CHRONOLOGY_ROOT = path.resolve(__dirname, '../vendor/legal-fact-chronology-v1');

export interface SkillPythonResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  error?: Error;
}

/**
 * 调用 legal-fact-chronology 的 Python 入口。
 * - 只用所选 Python 运行本仓库技能脚本，不安装依赖、不联网；
 * - 固定 UTF-8 与 `-B`，避免在技能目录生成 __pycache__；
 * - 非零退出不抛出，由上层按 stdout JSON / stderr 生成明确错误。
 */
export async function runLegalFactPython(
  scriptRelativePath: string,
  args: string[],
  options: { timeoutMs?: number; cwd?: string; maxBuffer?: number } = {}
): Promise<SkillPythonResult> {
  const script = path.join(LEGAL_FACT_CHRONOLOGY_ROOT, ...scriptRelativePath.split('/'));
  try {
    const { stdout, stderr } = await execPythonAsync(['-B', script, ...args], {
      cwd: options.cwd || LEGAL_FACT_CHRONOLOGY_ROOT,
      timeout: options.timeoutMs ?? 120_000,
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      env: {
        ...process.env,
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONDONTWRITEBYTECODE: '1'
      }
    });
    return { exitCode: 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (error) {
    const failure = error as Error & { code?: number | string; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
      error: failure instanceof Error ? failure : new Error(String(failure))
    };
  }
}

/** 取 stdout 中最后一个可解析的 JSON 行/对象；用于技能 CLI 的结构化回执。 */
export function parseSkillJsonOutput<T = unknown>(stdout: string): T {
  const lines = String(stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.startsWith('{') && !line.startsWith('[')) continue;
    try { return JSON.parse(line) as T; } catch { /* try previous line */ }
  }
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(stdout.slice(start, end + 1)) as T; } catch { /* fall through */ }
  }
  throw new Error(`技能未返回可解析 JSON：${stdout.slice(-400)}`);
}

export function describeSkillFailure(result: SkillPythonResult, prefix: string): string {
  const details = (result.stderr || result.stdout || result.error?.message || '').trim().slice(-800);
  return `${prefix}${details ? `：${details}` : `（退出码 ${result.exitCode}）`}`;
}
