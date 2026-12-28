import fs from 'node:fs';
import path from 'node:path';
import type { TeamPerson } from '@litigation/shared';
import {
  atomicPublishImmutableFile, isIgnoredSyncNoiseFile, isNutstoreConflictFileName,
  localPath, parseMarkdownFrontmatter, writeMarkdownFrontmatter
} from '../../nutstoreGuard.js';
import { readMemberUuid } from './member.js';

export { localPath } from '../../nutstoreGuard.js';

export interface LogChange {
  version: 1;
  operationId: string;
  logId: string;
  memberUuid: string;
  portableCaseId: string;
  caseName: string;
  caseNumber: string;
  author: string;
  date: string;
  createdAt: string;
  kind: 'create' | 'update' | 'withdraw';
  parent: string | null;
  content: string;
}

const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function checkChange(c: LogChange, member: TeamPerson) {
  if (c.version !== 1 || c.memberUuid !== member.memberUuid ||
      ![c.operationId, c.memberUuid, c.logId].every(s => typeof s === 'string' && id.test(s)) ||
      !['create', 'update', 'withdraw'].includes(c.kind) ||
      (c.kind === 'create' ? c.parent !== null : typeof c.parent !== 'string' || !id.test(c.parent)) ||
      typeof c.portableCaseId !== 'string' || !/^[\p{L}\p{N}._:-]{1,256}$/u.test(c.portableCaseId) ||
      ![c.author, c.caseName, c.caseNumber].every(s => typeof s === 'string' && s.length <= 1024) ||
      !c.author || !c.caseName || typeof c.content !== 'string' || c.content.length > 40000 ||
      (c.kind === 'withdraw' ? c.content !== '' : !c.content.trim()) ||
      typeof c.createdAt !== 'string' || !Number.isFinite(Date.parse(c.createdAt)) ||
      typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date) ||
      new Date(c.date).toISOString().slice(0, 10) !== c.date) throw new Error('日志格式或成员身份不符');
  if ([c.content, c.author, c.caseName, c.caseNumber].some(s => localPath.test(s)))
    throw new Error('日志包含本机路径，改用相对路径后再共享');
}

function directory(dir: string, create = false) {
  if (create && !fs.existsSync(dir)) {
    const parent = fs.lstatSync(path.dirname(dir), { throwIfNoEntry: false });
    if (!parent || parent.isSymbolicLink() || !parent.isDirectory()) throw new Error('日志父目录不可用');
    fs.mkdirSync(dir);
  }
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('日志路径不是普通目录');
  return !!stat;
}

function location(c: LogChange) {
  return c.kind === 'create'
    ? ['logs', c.date.slice(0, 7), c.date + '_log_' + c.logId + '.md']
    : ['events', c.logId, c.operationId + '.json'];
}

function readFile(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 512 * 1024) throw new Error('文件过大或不是普通文件');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const now = fs.fstatSync(fd);
    if (now.ino !== stat.ino || now.dev !== stat.dev || now.size !== stat.size) throw new Error('文件正在同步');
    const data = fs.readFileSync(fd, 'utf8');
    if (Buffer.byteLength(data) !== stat.size) throw new Error('读取长度不匹配');
    return data;
  } finally { fs.closeSync(fd); }
}

export function publishChange(c: LogChange, member: TeamPerson, options: { createParents?: boolean } = {}) {
  checkChange(c, member);
  if (!member.available || readMemberUuid(member.workLogFolder) !== c.memberUuid) throw new Error('成员身份未确认');
  const [kind, bucket, name] = location(c);
  const createParents = options.createParents !== false;
  const folder = path.join(member.workLogFolder, kind);
  if (!directory(folder, createParents)) throw new Error('日志目录不存在');
  const dir = path.join(folder, bucket);
  if (!directory(dir, createParents)) throw new Error('日志目录不存在');
  const file = path.join(dir, name);
  const { content, ...meta } = c;
  const data = c.kind === 'create' ? writeMarkdownFrontmatter(meta, content) : JSON.stringify(c);
  if (fs.existsSync(file)) {
    if (readFile(file) !== data) throw new Error('已有不同内容，拒绝覆盖共享日志');
    return;
  }
  atomicPublishImmutableFile(file, data, { createParents });
}

// 只复用本进程见过、文件标识与时间戳均未变化的不可变记录，避免每次轮询重读全部正文。
const parsed = new Map<string, { stamp: string; change: LogChange }>();

export function scanMember(member: TeamPerson, accept: (c: LogChange) => void, issues: string[]) {
  const root = member.workLogFolder;
  if (!member.available || !member.identityConfirmed) return;
  if (!directory(root) || readMemberUuid(root) !== member.memberUuid) throw new Error('身份文件不可用');
  const names = (dir: string) => fs.readdirSync(dir).filter(name => {
    if (isNutstoreConflictFileName(name)) issues.push(member.name + '：已保留冲突副本 ' + name);
    return !isIgnoredSyncNoiseFile(name);
  });
  for (const kind of ['logs', 'events']) {
    const folder = path.join(root, kind);
    if (!directory(folder)) continue;
    for (const bucket of names(folder)) {
      if (kind === 'logs' ? !/^\d{4}-\d{2}$/.test(bucket) : !id.test(bucket)) continue;
      const dir = path.join(folder, bucket);
      if (!directory(dir)) throw new Error('日志目录正在同步');
      for (const name of names(dir)) {
        if (kind === 'logs' ? !name.endsWith('.md') || !name.includes('_log_') : !name.endsWith('.json')) continue;
        try {
          const file = path.join(dir, name);
          const stat = fs.lstatSync(file, { bigint: true });
          if (!stat.isFile()) throw new Error('文件不是普通文件');
          const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, member.memberUuid].join(':');
          const cached = parsed.get(file);
          if (cached?.stamp === stamp) {
            accept(cached.change);
            continue;
          }
          const data = readFile(file);
          let c: LogChange;
          if (kind === 'logs') {
            const { frontmatter, body } = parseMarkdownFrontmatter(data);
            c = { ...frontmatter, content: body } as LogChange;
          } else c = JSON.parse(data);
          checkChange(c, member);
          if (location(c).join('/') !== [kind, bucket, name].join('/')) throw new Error('文件名不匹配');
          accept(c);
          if (parsed.size >= 2000) parsed.clear();
          parsed.set(file, { stamp, change: c });
        } catch (error) {
          issues.push(member.name + ' / ' + name + '：' + (error as Error).message);
        }
      }
    }
  }
}

// 不用跨机时钟决定先后。只展示从唯一原文能连续追溯到的版本，分叉保留共同祖先。
export function latestChanges(changes: LogChange[], issues: string[]) {
  const groups = new Map<string, LogChange[]>();
  for (const c of changes) {
    const key = c.memberUuid + ':' + c.logId;
    const group = groups.get(key) || [];
    group.push(c);
    groups.set(key, group);
  }
  const result: LogChange[] = [];
  for (const group of groups.values()) {
    const roots = group.filter(c => !c.parent);
    if (roots.length !== 1) { issues.push('日志原文缺失或重复，等待同步'); continue; }
    let tip = roots[0];
    let length = 1;
    while (tip.kind !== 'withdraw') {
      const children = group.filter(c => c.parent === tip.operationId && c.portableCaseId === tip.portableCaseId);
      if (children.length !== 1) break;
      tip = children[0];
      length++;
    }
    if (length !== group.length) issues.push(tip.caseName + '：修订缺失或存在分歧，需核对');
    // 撤回链不完整时宁可暂时隐藏原文，也不能因缺父事件继续展示本应撤回的内容。
    if (tip.kind !== 'withdraw' && !group.some(c => c.kind === 'withdraw')) result.push(tip);
  }
  return result;
}
