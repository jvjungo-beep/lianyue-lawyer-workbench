import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { TeamPerson, TeamTodoConfig } from '@litigation/shared';
import { atomicPublishImmutableFile, isNutstoreConflictFileName, normalizeSyncNameNFC } from '../../nutstoreGuard.js';

// 某些同步配置会忽略点文件。本人同时发布普通文件，接收方允许只到达一份。
const markers = ['.workbench-member.json', 'workbench-member.json'];
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function readMemberUuid(folder: string): string | undefined {
  const dir = fs.lstatSync(folder);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('成员目录不可用');
  const ids = new Set(markers.map(marker => readMarker(path.join(folder, marker))).filter(Boolean));
  if (ids.size > 1) throw new Error('身份文件不一致');
  return [...ids][0];
}

function readMarker(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.size > 2048) throw new Error('成员身份文件异常');
  const { memberUuid } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof memberUuid !== 'string' || !uuidPattern.test(memberUuid)) throw new Error('成员身份无效');
  return memberUuid as string;
}

// 首次两端独立发现同一成员时可先派活。仅本人确认身份时固化 UUID，之后改名沿用标识文件。
function initialUuid(name: string) {
  const bytes = createHash('sha1').update('lianyue/team-member/v1\0' + normalizeSyncNameNFC(name)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
}

export function memberIdentity(folder: string, name: string, previous: TeamPerson[]) {
  const old = previous.find(m => m.workLogFolder === folder);
  const stored = readMemberUuid(folder);
  if (fs.readdirSync(folder).some(f => f.includes('workbench-member') && isNutstoreConflictFileName(f)))
    throw new Error('成员身份文件存在冲突副本');
  if (old?.identityConfirmed && old.memberUuid !== stored) throw new Error('已确认的身份文件缺失或变化');
  const memberUuid = stored || old?.memberUuid ||
    (previous.some(m => m.name === name && m.workLogFolder !== folder) ? randomUUID() : initialUuid(name));
  const personKey = 'person_' + memberUuid.replaceAll('-', '');
  const prior = old || previous.find(m => m.personKey === personKey);
  const legacyKey = 'person_' + createHash('sha256').update(folder).digest('hex').slice(0, 32);
  const aliases = [...new Set([...(prior?.aliases || []), prior?.personKey, legacyKey].filter((k): k is string => !!k && k !== personKey))];
  return { memberUuid, personKey, aliases, identityConfirmed: Boolean(stored) };
}

export function confirmMember(member: TeamPerson) {
  const id = readMemberUuid(member.workLogFolder);
  if (!member.memberUuid || !member.available || (id && id !== member.memberUuid) || (!id && member.identityConfirmed))
    throw new Error('请核对当前记录人的身份文件');
  for (const marker of markers) {
    const file = path.join(member.workLogFolder, marker);
    if (!readMarker(file)) atomicPublishImmutableFile(file, JSON.stringify({ memberUuid: member.memberUuid }));
  }
  member.identityConfirmed = true;
}

export function canonicalKey(members: TeamPerson[], key: string) {
  return members.find(m => m.personKey === key)?.personKey || members.find(m => m.aliases?.includes(key))?.personKey || key;
}

export function migrateMembers(config: TeamTodoConfig, members: TeamPerson[]) {
  config.members = members;
  if (config.currentOperatorPersonKey) config.currentOperatorPersonKey = canonicalKey(members, config.currentOperatorPersonKey);
  for (const [id, key] of Object.entries(config.wechatBindings)) config.wechatBindings[id] = canonicalKey(members, key);
}
