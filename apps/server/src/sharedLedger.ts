import { createHash } from 'node:crypto';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { DeadlineDeleteResult, DeadlineEditInput, DeadlineRecord } from '@litigation/shared';
import {getCaseRow, getDb} from './db.js';
import { listDeadlines, nextDeadlineVersion, type DeadlineInput } from './workflowService.js';

type Binding = {case_id:string; external_id:string};
type ExternalNode = {id:number;case_id:string;event:string;date:string;time?:string;place?:string;notes?:string;source?:string;status:DeadlineRecord['status'];result?:string;added_at?:string;updated_at?:string};
type Snapshot = {cases:Array<{case_id:string;path:string;exists:boolean;identity_conflicts?:unknown[]}>;nodes:ExternalNode[]};

export function bindings(): Binding[] {
  return getDb().prepare('SELECT case_id,external_id FROM ledger_bindings').all() as unknown as Binding[];
}

type DashboardRequest = { endpoint: 'data'; method: 'GET' } |
  { endpoint: 'node' | 'result'; method: 'POST' | 'PUT'; body: object };

async function dashboard<T>(req: FastifyRequest, request: DashboardRequest): Promise<T> {
  const origin = req.headers.origin;
  let sameOrigin = !origin;
  if (origin) {
    try {
      const url = new URL(origin);
      sameOrigin = ['http:', 'https:'].includes(url.protocol) && url.host === req.headers.host;
    } catch { /* reject invalid origins */ }
  }
  if (!['localhost', '127.0.0.1'].includes(req.hostname) || !sameOrigin || req.headers['sec-fetch-site'] === 'cross-site') {
    sharedFailure('请在本机工作台办理共享节点', 403);
  }
  const cookie = req.headers.cookie?.split(';').map(s => s.trim()).find(s => /^dash_session=[\w.-]+$/.test(s));
  if (!cookie) sharedFailure('请先在同一浏览器登录本机案件总控（127.0.0.1:8788），并用 127.0.0.1 打开工作台', 401);
  const response = await fetch(`http://127.0.0.1:8788/api/${request.endpoint}`, {
    method: request.method,
    headers: request.method === 'GET' ? { Cookie: cookie } : { Cookie: cookie, 'Content-Type': 'application/json' },
    body: 'body' in request ? JSON.stringify(request.body) : undefined,
    redirect: 'error', signal: AbortSignal.timeout(20000)
  }).catch(() => sharedFailure('无法连接本机案件总控，请检查服务后重试', 502));
  if (response.status === 401) sharedFailure('案件总控登录已过期', 401);
  if (response.status === 403) sharedFailure('当前总控账号没有该节点操作权限', 403);
  if (!response.ok) sharedFailure('案件总控拒绝本次操作，请在总控核对', 502);
  try {
    const payload = await response.json();
    if (!payload || typeof payload !== 'object' || payload.ok === false) sharedFailure('案件总控未确认操作结果', 502);
    return payload as T;
  } catch { sharedFailure('案件总控回执无法核实', 502); }
}

function readDashboard(req: FastifyRequest): Promise<Snapshot> {
  return dashboard(req, { endpoint: 'data', method: 'GET' });
}

export async function bindLedger(req: FastifyRequest, caseId: string) {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const data = await readDashboard(req);
  const matches = data.cases.filter(c => path.resolve(c.path) === path.resolve(row.rootPath));
  const found = matches[0];
  if (matches.length!==1 || !found.exists || found.identity_conflicts?.length ||
      !found.case_id || data.cases.filter(c => c.case_id===found.case_id).length!==1) throw new Error('本地目录须唯一对应总控中的现存案件');
  if (listDeadlines(caseId).length) throw new Error('本案已有本地节点，请先核对存量台账后再绑定');
  getDb().prepare('INSERT INTO ledger_bindings(case_id,external_id) VALUES (?,?) ON CONFLICT(case_id) DO NOTHING').run(caseId,found.case_id);
  if (!bindings().some(b=>b.case_id===caseId && b.external_id===found.case_id)) throw new Error('案件已有不同绑定，请先核对');
  return {ok:true};
}

function mapNode(b: Binding, n: ExternalNode): DeadlineRecord {
  return {id:'shared-'+n.id,caseId:b.case_id,eventType:n.event,title:n.notes?.split('\n')[0] || n.event,eventDate:n.date,
    eventTime:n.time,place:n.place,notes:n.notes,status:n.status,result:n.result,createdAt:n.added_at || '',
    updatedAt:n.updated_at || `${n.added_at || ''}|${createHash('sha256').update(JSON.stringify(n)).digest('hex').slice(0, 16)}`,
    sourceDocId:n.source?.startsWith('harness-doc:') ? n.source.slice(12) : undefined,sourceKind:'shared'};
}

type Override = { deadline_id: string; case_id: string; patch_json: string; deleted_at: string | null; updated_at: string };
type NodePatch = Omit<DeadlineEditInput, 'expectedUpdatedAt'>;
const editableFields = ['title', 'eventType', 'place', 'owner', 'notes', 'remindBeforeDays', 'propertySummary', 'preservationCourt'] as const;

function readPatch(override?: Override): NodePatch {
  if (!override) return {};
  try { return JSON.parse(override.patch_json) as NodePatch || {}; } catch { return {}; }
}

function applyOverride(node: DeadlineRecord, override?: Override): DeadlineRecord | undefined {
  if (!override || override.case_id !== node.caseId) return node;
  if (override.deleted_at) return undefined;
  const patch = readPatch(override);
  const edited = { ...node, locallyEdited: true, updatedAt: `${override.updated_at}|${node.updatedAt}` };
  for (const key of editableFields) {
    if (patch[key] !== undefined) Object.assign(edited, { [key]: patch[key] ?? undefined });
  }
  const legacyDate = patch.eventDate !== undefined && patch.eventDate !== node.eventDate ? patch.eventDate : undefined;
  const timeChanged = patch.eventTime !== undefined && (patch.eventTime || '') !== (node.eventTime || '');
  if (legacyDate !== undefined || timeChanged) edited.legacyScheduleOverride = {
    ...(legacyDate !== undefined ? { eventDate: legacyDate } : {}), ...(timeChanged ? { eventTime: patch.eventTime || '' } : {})
  };
  return edited;
}

function sharedFailure(message: string, statusCode = 400, code?: string): never {
  throw Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

async function readBoundNodes(req: FastifyRequest, selected: Binding[]): Promise<DeadlineRecord[]> {
  if (!selected.length) return [];
  const data = await readDashboard(req);
  if (!Array.isArray(data.nodes) || data.nodes.some(node => !node || typeof node.case_id !== 'string' ||
      !Number.isSafeInteger(node.id) || typeof node.event !== 'string' || typeof node.date !== 'string' ||
      (node.notes != null && typeof node.notes !== 'string') || (node.source != null && typeof node.source !== 'string') ||
      !['pending', 'done', 'cancelled'].includes(node.status))) sharedFailure('共享节点数据无法核实', 502);
  return data.nodes.flatMap(node => {
    const binding = selected.find(item => item.external_id === node.case_id);
    return binding ? [mapNode(binding, node)] : [];
  });
}

export async function sharedNodes(req: FastifyRequest, selected = bindings()) {
  const nodes = await readBoundNodes(req, selected);
  if (!nodes.length) return [];
  const rows = getDb().prepare('SELECT * FROM deadline_local_overrides').all() as unknown as Override[];
  const overrides = new Map(rows.map(row => [row.deadline_id, row]));
  return nodes.map(node => applyOverride(node, overrides.get(node.id))).filter(node => node !== undefined);
}

function currentOverride(node: DeadlineRecord, expectedUpdatedAt: string): Override | undefined {
  const override = getDb().prepare('SELECT * FROM deadline_local_overrides WHERE deadline_id=?')
    .get(node.id) as Override | undefined;
  if (override && override.case_id !== node.caseId) sharedFailure('共享节点绑定已变更，请核对', 409);
  const current = applyOverride(node, override);
  if (!current) sharedFailure('该共享待办不存在或已隐藏，请刷新后重试', 404);
  if (current.updatedAt !== expectedUpdatedAt) sharedFailure('该待办已变更，请刷新后重试', 409);
  return override;
}

export async function editSharedDeadline(req: FastifyRequest, id: string, patch: DeadlineEditInput): Promise<DeadlineRecord> {
  const { expectedUpdatedAt, ...next } = patch ?? {};
  const node = (await readBoundNodes(req, bindings())).find(item => item.id === id);
  if (!node) sharedFailure('该共享待办不存在或已隐藏，请刷新后重试', 404);
  if (typeof expectedUpdatedAt !== 'string') sharedFailure('缺少待办版本，请刷新后重试');
  const override = currentOverride(node, expectedUpdatedAt);
  // 请求体白名单允许旧客户端携带日期/时间进入后续与总控权威值比较；真正落库的覆盖字段仍受 editableFields 限制。
  const requestAllowed = new Set<string>([...editableFields, 'eventDate', 'eventTime']);
  for (const key of Object.keys(next)) {
    if (!requestAllowed.has(key)) sharedFailure(`不允许修改字段：${key}`);
  }
  if (next.title !== undefined && (typeof next.title !== 'string' || !next.title.trim())) sharedFailure('待办名称不能为空');
  if (next.eventType !== undefined && (typeof next.eventType !== 'string' || !next.eventType.trim())) sharedFailure('待办类型不能为空');
  // 与总控权威值一致（含旧客户端回传同值）则剔除后正常处理；任何实际改动或清空仍整单 409。
  if (next.eventDate !== undefined && next.eventDate !== node.eventDate) {
    sharedFailure('共享节点日期以案件总控为准，请在总控改期', 409, 'SHARED_SCHEDULE_READ_ONLY');
  }
  const requestedTime = next.eventTime === null || next.eventTime === '' ? undefined : next.eventTime;
  if (next.eventTime !== undefined && (requestedTime || undefined) !== (node.eventTime || undefined)) {
    sharedFailure('共享节点时间以案件总控为准，请在总控改期', 409, 'SHARED_SCHEDULE_READ_ONLY');
  }
  delete next.eventDate;
  delete next.eventTime;
  if (!Object.keys(next).length) return applyOverride(node, override)!;
  const now = nextDeadlineVersion(override?.updated_at || node.updatedAt);
  const patchJson = JSON.stringify({ ...readPatch(override), ...next });
  getDb().prepare(`INSERT INTO deadline_local_overrides(deadline_id,case_id,patch_json,deleted_at,updated_at) VALUES (?,?,?,NULL,?)
    ON CONFLICT(deadline_id) DO UPDATE SET case_id=excluded.case_id,patch_json=excluded.patch_json,deleted_at=NULL,updated_at=excluded.updated_at`)
    .run(id, node.caseId, patchJson, now);
  return applyOverride(node, { deadline_id: id, case_id: node.caseId, patch_json: patchJson, deleted_at: null, updated_at: now })!;
}

export async function deleteSharedDeadline(req: FastifyRequest, id: string, expectedUpdatedAt: string,
  confirm: (targets: DeadlineRecord[]) => void): Promise<DeadlineDeleteResult> {
  // 只在事务外读取总控；在本机写锁内重新投影当前覆盖，核对唯一目标后仅隐藏本机节点。
  const selected = bindings();
  const matches = (await readBoundNodes(req, selected)).filter(item => item.id === id);
  if (!matches.length) sharedFailure('该共享待办不存在或已隐藏，请刷新后重试', 404);
  const node = matches[0];
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const externalId = selected.find(item => item.case_id === node.caseId)?.external_id;
    if (matches.length !== 1 || !bindings().some(item => item.case_id === node.caseId && item.external_id === externalId)) {
      sharedFailure('共享待办归属已变化，请重新核对', 409, 'TARGET_CHANGED');
    }
    const override = db.prepare('SELECT * FROM deadline_local_overrides WHERE deadline_id=?').get(id) as Override | undefined;
    const current = applyOverride(node, override);
    if (!current) sharedFailure('该共享待办已隐藏', 404);
    if ((override && override.case_id !== node.caseId) || current.updatedAt !== expectedUpdatedAt) {
      sharedFailure('待办版本已变化，请刷新后重试', 409, 'TARGET_CHANGED');
    }
    confirm([current]);
    const now = nextDeadlineVersion(override?.updated_at || node.updatedAt);
    db.prepare(`INSERT INTO deadline_local_overrides(deadline_id,case_id,patch_json,deleted_at,updated_at) VALUES (?,?,'{}',?,?)
      ON CONFLICT(deadline_id) DO UPDATE SET deleted_at=excluded.deleted_at,updated_at=excluded.updated_at`)
      .run(id, node.caseId, now, now);
    db.exec('COMMIT');
    return { id, caseId: node.caseId, deleted: true };
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export async function addSharedNode(req:FastifyRequest,b:Binding,input:DeadlineInput) {
  if (!input.title?.trim()) throw new Error('请填写节点名称');
  if (!input.eventDate) throw new Error('共享台账要求填写复查日期');
  const payload={case_id:b.external_id,event:input.eventType==='等待回复'?'其他':input.eventType,date:input.eventDate,
    time:input.eventTime,place:input.place,notes:[input.title,input.notes].filter(Boolean).join('\n'),source:input.sourceDocId?'harness-doc:'+input.sourceDocId:'harness',
    operation_id:input.operationId};
  const result=await dashboard<{record:ExternalNode}>(req, { endpoint: 'node', method: 'POST', body: payload });
  return mapNode(b,result.record);
}

export async function changeSharedNode(req:FastifyRequest,id:string,endpoint:'result'|'node',body:object,expectedUpdatedAt?:string) {
  const record=(await sharedNodes(req)).find(n=>n.id===id);
  if (!record) sharedFailure('该节点未绑定本工作台', 404);
  if (!expectedUpdatedAt || record.updatedAt !== expectedUpdatedAt) sharedFailure('共享节点版本已变化，请刷新后重试', 409);
  if (endpoint === 'result' && record.status === 'cancelled') sharedFailure('共享节点已取消，拒绝迟到完成', 409);
  await dashboard(req, { endpoint, method: 'PUT', body: { ...body, id: Number(id.slice(7)) } });
  const updated = (await sharedNodes(req)).find(n => n.id===id);
  if (!updated) throw new Error('节点已处理，刷新共享台账时未找到原记录');
  return updated;
}

/** 入参为路由刚完成授权与版本核对的快照。没有明确的子项 ID 时，不按同名同日猜测。 */
export async function writeSharedCompletion(req: FastifyRequest, node: DeadlineRecord, result: string,
  next?: { eventDate: string; title: string }) {
  const reply = await dashboard<{ next_id?: number; next?: { id?: number } }>(req, {
    endpoint: 'result', method: 'PUT', body: { id: Number(node.id.slice(7)), result,
      ...(next ? { next_date: next.eventDate, next_notes: next.title } : {}) }
  });
  const nodes = await sharedNodes(req);
  const completed = nodes.find(item => item.id === node.id && item.caseId === node.caseId);
  if (!completed) sharedFailure('无法回读原节点', 502);
  const nextId = reply.next_id ?? reply.next?.id;
  const child = Number.isSafeInteger(nextId)
    ? nodes.find(item => item.id === 'shared-' + nextId && item.caseId === node.caseId)
    : undefined;
  return { completed, next: child };
}
