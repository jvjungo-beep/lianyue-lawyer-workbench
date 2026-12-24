import { pathToFileURL } from 'node:url';
import { inventoryMigrationFixture } from './dryRun.js';
import type { MigrationFixtureInput, MigrationDryRunReport } from './types.js';

const USAGE = `用法（只读、默认且仅支持 dry-run）：
  tsx src/modules/teamCollab/migration/cli.ts --fixture-root /absolute/synthetic-fixture --source-id fixture-a --sqlite fixture.sqlite \\
    [--team-log-root member-a]... [--team-todo-root todos]... [--case-metadata-root cases]... \\
    [--todo-cache private/todo-cache.json]... [--share-case-log-id id]... [--share-daily-item-id id]...
fixtureRoot 必须含 .synthetic-collab-fixture.json，且内容为 {"kind":"collab-migration-fixture","synthetic":true}。
所有路径必须位于 fixtureRoot 内；结果只写 stdout，不写中央、不改绑定、不删除文件。`;

type ArrayOption = 'teamLogRoots' | 'teamTodoRoots' | 'caseMetadataRoots' | 'todoCachePaths' | 'sharedCaseLogIds' | 'sharedDailyItemIds';
const OPTIONS: Record<string, { field: keyof MigrationFixtureInput; array?: ArrayOption }> = {
  '--fixture-root': { field: 'fixtureRoot' },
  '--source-id': { field: 'sourceId' },
  '--sqlite': { field: 'sqlitePath' },
  '--team-log-root': { field: 'teamLogRoots', array: 'teamLogRoots' },
  '--team-todo-root': { field: 'teamTodoRoots', array: 'teamTodoRoots' },
  '--case-metadata-root': { field: 'caseMetadataRoots', array: 'caseMetadataRoots' },
  '--todo-cache': { field: 'todoCachePaths', array: 'todoCachePaths' },
  '--share-case-log-id': { field: 'sharedCaseLogIds', array: 'sharedCaseLogIds' },
  '--share-daily-item-id': { field: 'sharedDailyItemIds', array: 'sharedDailyItemIds' },
  '--max-file-bytes': { field: 'maxFileBytes' }
};

export function parseMigrationCliArgs(args: readonly string[]): MigrationFixtureInput | null {
  if (args.includes('--help') || args.includes('-h')) return null;
  const values = new Map<string, string | string[]>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const option = OPTIONS[flag];
    const value = args[index + 1];
    if (!option || value === undefined || value.startsWith('--')) throw new Error(`参数无效或缺值：${flag}\n${USAGE}`);
    if (option.array) {
      const existing = values.get(flag);
      values.set(flag, [...(Array.isArray(existing) ? existing : []), value]);
    } else {
      if (values.has(flag)) throw new Error(`参数不能重复：${flag}`);
      values.set(flag, value);
    }
  }
  const get = (flag: string): string => {
    const value = values.get(flag);
    if (typeof value !== 'string' || !value) throw new Error(`缺少必填参数 ${flag}\n${USAGE}`);
    return value;
  };
  const list = (flag: string): string[] | undefined => {
    const value = values.get(flag);
    return Array.isArray(value) ? value : undefined;
  };
  const max = values.get('--max-file-bytes');
  if (Array.isArray(max)) throw new Error('--max-file-bytes 不能重复');
  if (typeof max === 'string' && !/^\d+$/.test(max)) throw new Error('--max-file-bytes 必须是正整数字节数');
  return {
    fixtureRoot: get('--fixture-root'),
    sourceId: get('--source-id'),
    sqlitePath: get('--sqlite'),
    teamLogRoots: list('--team-log-root'),
    teamTodoRoots: list('--team-todo-root'),
    caseMetadataRoots: list('--case-metadata-root'),
    todoCachePaths: list('--todo-cache'),
    sharedCaseLogIds: list('--share-case-log-id'),
    sharedDailyItemIds: list('--share-daily-item-id'),
    ...(typeof max === 'string' && /^\d+$/.test(max) ? { maxFileBytes: Number(max) } : {})
  };
}

export function runMigrationCli(args: readonly string[]): MigrationDryRunReport | null {
  const input = parseMigrationCliArgs(args);
  return input ? inventoryMigrationFixture(input) : null;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  try {
    const report = runMigrationCli(process.argv.slice(2));
    process.stdout.write(report ? `${JSON.stringify(report, null, 2)}\n` : `${USAGE}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
