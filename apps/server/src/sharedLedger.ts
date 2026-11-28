import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { DeadlineRecord } from '@litigation/shared';
import {getCaseRow, getDb} from './db.js';
import {listDeadlines, type DeadlineInput} from './workflowService.js';

type Binding = {case_id:string; external_id:string};
type ExternalNode = {id:number;case_id:string;event:string;date:string;time?:string;place?:string;notes?:string;source?:string;status:DeadlineRecord['status'];result?:string;added_at?:string;updated_at?:string};
type Snapshot = {cases:Array<{case_id:string;path:string;exists:boolean;identity_conflicts?:unknown[]}>;nodes:ExternalNode[]};

export function bindings(): Binding[] {
  return getDb().prepare('SELECT case_id,external_id FROM ledger_bindings').all() as unknown as Binding[];
}

async function dashboard<T>(req: FastifyRequest, endpoint: string, method='GET', body?: object): Promise<T> {
  const origin = req.headers.origin;
  if (!['localhost','127.0.0.1'].includes(req.hostname) ||
      (origin && new URL(origin).host !== req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') {
    throw new Error('请在本机工作台办理共享节点');
  }
  const cookie = req.headers.cookie?.split(';').map(s => s.trim()).find(s => /^dash_session=[\w.-]+$/.test(s));
  if (!cookie) throw new Error('请先在同一浏览器登录本机案件总控（127.0.0.1:8788），并用 127.0.0.1 打开工作台');
  const response = await fetch('http://127.0.0.1:8788/api/'+endpoint, {
    method, headers: {'Cookie':cookie,'Content-Type':'application/json'}, body:body && JSON.stringify(body),
    redirect:'error',signal:AbortSignal.timeout(20000)
  }).catch(() => {throw new Error('无法连接本机案件总控，请检查服务后重试');});
  if (!response.ok) throw new Error(response.status===401 ? '案件总控登录已过期' : response.status===403 ? '当前总控账号没有该节点操作权限' : '案件总控拒绝本次操作，请在总控核对');
  return response.json() as Promise<T>;
}

export async function bindLedger(req: FastifyRequest, caseId: string) {
  const row = getCaseRow(caseId);
  if (!row) throw new Error('案件不存在');
  const data = await dashboard<Snapshot>(req,'data');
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
    eventTime:n.time,place:n.place,notes:n.notes,status:n.status,result:n.result,createdAt:n.added_at || '',updatedAt:n.updated_at || n.added_at || '',
    sourceDocId:n.source?.startsWith('harness-doc:') ? n.source.slice(12) : undefined};
}

export async function sharedNodes(req:FastifyRequest, selected=bindings()) {
  if (!selected.length) return [];
  const data = await dashboard<Snapshot>(req,'data');
  return data.nodes.flatMap(n => {
    const b=selected.find(b => b.external_id===n.case_id);
    return b ? [mapNode(b,n)] : [];
  });
}

export async function addSharedNode(req:FastifyRequest,b:Binding,input:DeadlineInput) {
  if (!input.title?.trim()) throw new Error('请填写节点名称');
  if (!input.eventDate) throw new Error('共享台账要求填写复查日期');
  const payload={case_id:b.external_id,event:input.eventType==='等待回复'?'其他':input.eventType,date:input.eventDate,
    time:input.eventTime,place:input.place,notes:[input.title,input.notes].filter(Boolean).join('\n'),source:input.sourceDocId?'harness-doc:'+input.sourceDocId:'harness',
    operation_id:input.operationId};
  const result=await dashboard<{record:ExternalNode}>(req,'node','POST',payload);
  return mapNode(b,result.record);
}

export async function changeSharedNode(req:FastifyRequest,id:string,endpoint:'result'|'node',body:object) {
  const record=(await sharedNodes(req)).find(n=>n.id===id);
  if (!record) throw new Error('该节点未绑定本工作台');
  await dashboard(req,endpoint,'PUT',{...body,id:Number(id.slice(7))});
  const updated = (await sharedNodes(req)).find(n => n.id===id);
  if (!updated) throw new Error('节点已处理，刷新共享台账时未找到原记录');
  return updated;
}
