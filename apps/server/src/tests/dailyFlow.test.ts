import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { bootstrapTestWorkbenchSession } from './helpers/approvalSession.js';
import {INBOX_FOLDER_PATH} from '@litigation/shared';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'harness-daily-'));
process.env.CASE_STORAGE_ROOT=root;
const {runtimeConfig}=await import('../config.js');
Object.assign(runtimeConfig,{chatProvider:'deepseek',chatBaseUrl:'https://offline.invalid',chatApiKey:'',lawFirmApiKey:''});
const {createApp}=await import('../index.js');
const {closeAllCaseWatchers,createNewCase}=await import('../caseManager.js');
const {analyzeIntakeFiles}=await import('../intakeEngine.js');
const {extractHearing}=await import('../hearingCandidate.js');
const app=await createApp();
after(async()=>{await app.close();await closeAllCaseWatchers();fs.rmSync(root,{recursive:true,force:true});});

test('目录选择与新建接口支持中文目录、防穿越及跨站拦截',async()=>{
  const folder=path.join(root,'模拟 案件');
  fs.mkdirSync(path.join(root,'较早目录'));
  await new Promise(resolve=>setTimeout(resolve,30));
  fs.mkdirSync(folder); fs.writeFileSync(path.join(root,'sample.txt'),'x');
  const browse=(directory:string)=>app.inject({method:'POST',url:'/api/scan/folders',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1'},payload:{directory}});
  const result=await browse(root);assert.equal(result.statusCode,200);
  assert.deepEqual(result.json().folders.map((item:{name:string})=>item.name),['模拟 案件','较早目录']);
  assert.equal(result.json().folders[0].timeSource,'birthtime');
  assert.ok(result.json().folders[0].addedAt);
  assert.equal((await browse(folder)).json().folders.length,0);
  assert.equal((await browse(path.join(root,'missing'))).statusCode,400);

  const created=await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1'},payload:{directory:root,name:'2026新立台账'}});
  assert.equal(created.statusCode,200);
  assert.equal(created.json().folder.name,'2026新立台账');
  assert.equal(fs.existsSync(path.join(root,'2026新立台账')),true);

  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1'},payload:{directory:root,name:'2026新立台账'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1'},payload:{directory:root,name:'.hidden'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1'},payload:{directory:root,name:'a/b'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','x-litigation-workbench':'1','sec-fetch-site':'cross-site'},payload:{directory:root,name:'禁止'}})).statusCode,403);
});

test('短信逐件归档到真实子目录、重复投递、原节点改期、回填及严格日期校验',async()=>{
  const c=createNewCase({caseName:'模拟案'});
  const id=c.profile.caseId;
  const subRes=await app.inject({method:'POST',url:'/api/cases/'+id+'/folders',headers:{'x-litigation-workbench':'1'},payload:{parentRelPath:'',name:'客户新设真实目录'}});
  assert.equal(subRes.statusCode,200);
  assert.equal(subRes.json().folder.relPath,'客户新设真实目录');
  assert.equal((await app.inject({method:'POST',url:'/api/cases/'+id+'/folders',headers:{'x-litigation-workbench':'1'},payload:{parentRelPath:'..',name:'越权'}})).statusCode,400);

  const text='本案定于2026年12月9日上午九点在第三法庭开庭。';
  for(let i=0;i<2;i++){
    const [item]=await analyzeIntakeFiles({files:[{filename:'法院短信.txt',mimetype:'text/plain',buffer:Buffer.from(text)}],mode:'manual',manualCaseId:id});
    assert.equal(item.hearing?.eventDate,'2026-12-09');
    const commit=await app.inject({method:'POST',url:'/api/intake/commit',headers:{'x-litigation-workbench':'1'},payload:{assignments:[{intakeId:item.intakeId,caseId:id,targetFolderPath:'客户新设真实目录',confirmHearing:true}]}});
    assert.equal(commit.json().results[0].ok,true);
    assert.equal(commit.json().results[0].folderPath,'客户新设真实目录');
  }
  const nodes=async()=>(await app.inject('/api/cases/'+id+'/deadlines')).json().deadlines;
  const [first]=await nodes();assert.equal((await nodes()).length,1);assert.ok(first.sourceDocId);
  const moved=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/reschedule',headers:{'x-litigation-workbench':'1'},payload:{date:'2026-12-11',time:'10:00',expected:first.updatedAt}});
  assert.equal(moved.json().deadline.id,first.id);assert.match(moved.json().deadline.notes,/2026-12-09/);

  const badNext=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/complete',headers:{'x-litigation-workbench':'1'},payload:{expectedUpdatedAt:moved.json().deadline.updatedAt,result:'庭审完成',next:{eventType:'等待回复',title:'无日期不通过',eventDate:''}}});
  assert.notEqual(badNext.statusCode,200);

  const done=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/complete',headers:{'x-litigation-workbench':'1'},payload:{expectedUpdatedAt:moved.json().deadline.updatedAt,result:'庭审完成',next:{eventType:'其他',title:'督促客户补交流水',eventDate:'2026-12-18'}}});
  assert.equal(done.json().completed.status,'done');assert.equal((await nodes()).length,2);
  const nextId = done.json().next.id;
  const emptyComplete = await app.inject({ method: 'POST', url: '/api/deadlines/' + nextId + '/complete', headers: { 'x-litigation-workbench': '1' }, payload: { expectedUpdatedAt: done.json().next.updatedAt, result: '' } });
  assert.equal(emptyComplete.statusCode, 200);
  assert.equal(emptyComplete.json().completed.status, 'done');
  assert.equal(emptyComplete.json().completed.result, undefined);
  assert.ok(!(await app.inject('/api/dashboard')).json().overdueItems.some((n:{title:string})=>n.title==='督促客户补交流水'));
  assert.equal(extractHearing([{pageNumber:1,text:'原定2026年12月9日开庭，另行通知。'}]),undefined);
});

test('广东高院传票版式：应到时间关键词与 PDF 排版空白日期均可抽出开庭',()=>{
  const summons='广东省高级人民法院\n传 票\n案 号 （2026）粤民终 83 号\n案 由 股权转让纠纷\n被传唤人 深圳市恒丰润房地产开发有限公司\n传唤事由 法庭调查\n应到时间 2026 年 12 月 23 日 14:30\n应到处所 第九法庭\n注意事项\n1. 被传唤人必须准时到达应到处所。';
  const hearing=extractHearing([{pageNumber:1,text:summons}]);
  assert.equal(hearing?.eventDate,'2026-12-23');
  assert.equal(hearing?.eventTime,'14:30');
  assert.equal(hearing?.eventType,'开庭');
  assert.equal(hearing?.quote,'应到时间 2026 年 12 月 23 日 14:30');
  // 无关键词的单纯日期、被排除词命中的句子仍不登记
  assert.equal(extractHearing([{pageNumber:1,text:'应到时间 2026 年 12 月 23 日 14:30 改期举行。'}]),undefined);
  assert.equal(extractHearing([{pageNumber:1,text:'本传票于 2026 年 12 月 2 日 发出。'}]),undefined);
});

test('法庭调查通知：关键词与 PDF 换行拆分仍能抽出开庭日期',()=>{
  const notice='本院受理上诉人深圳市宇桓基础工程有限公司与被上诉人东莞华湖房地产开发有限公司一案。\n法庭调查定\n于 2026 年 12 月 22 日 09:30 在广东省东莞市中级人民法院第六法庭进\n行，请当事人持本人有效身份证件按时到庭。';
  const hearing=extractHearing([{pageNumber:1,text:notice}]);
  assert.equal(hearing?.eventDate,'2026-12-22');
  assert.equal(hearing?.eventTime,'09:30');
  assert.equal(hearing?.eventType,'开庭');
  assert.equal(hearing?.title,'法庭调查');
  assert.match(hearing?.quote || '', /法庭调查定.*2026 年 12 月 22 日/);
  assert.match(hearing?.place || '', /第六法庭/);
  // 无日期的程序说明、改期通知不得登记
  assert.equal(extractHearing([{pageNumber:1,text:'各位当事人在法庭调查前，可将上诉状、答辩状等材料提交本院。'}]),undefined);
  assert.equal(extractHearing([{pageNumber:1,text:'法庭调查定于 2026 年 12 月 22 日 09:30 改期举行。'}]),undefined);
});

test('总控绑定使用唯一卷宗目录，共享回填走当前账号且不复制到本地',async t=>{
  const {profile,rootPath}=createNewCase({caseName:'模拟共享案'});
  const headers={host:'127.0.0.1:3090','x-litigation-workbench':'1',cookie:'dash_session=fixture'};
  const fake={id:7,case_id:'permanent-1',event:'开庭',date:'2026-12-09',status:'pending'};
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    assert.equal((options.headers as Record<string,string>).Cookie,'dash_session=fixture');
    if(url.endsWith('/result')){fake.status='done';return Response.json({ok:true});}
    return Response.json({cases:[{case_id:fake.case_id,path:rootPath,exists:true}],nodes:[fake]});
  });
  const url='/api/cases/'+profile.caseId;
  assert.equal((await app.inject({method:'POST',url:url+'/bind-ledger',headers})).statusCode,200);
  const [shared] = (await app.inject({url:url+'/deadlines',headers})).json().deadlines;
  assert.equal(shared.id,'shared-7');
  assert.equal((await app.inject({method:'POST',url:'/api/deadlines/shared-7/complete',headers,payload:{expectedUpdatedAt:shared.updatedAt,result:'已完成'}})).statusCode,200);
  const {listDeadlines}=await import('../workflowService.js');
  assert.equal(listDeadlines(profile.caseId).length,0);assert.equal(fake.status,'done');
  assert.notEqual((await app.inject(url+'/deadlines')).statusCode,200);
});

test('待办删除接口区分过期版本和记录不存在，成功返回已删除 ID', async () => {
  const { profile } = createNewCase({ caseName: '本地删除接口测试' });
  const { createDeadline, editDeadline } = await import('../workflowService.js');
  const first = createDeadline({ caseId: profile.caseId, eventType: '其他', title: '测试待办', eventDate: '2099-12-09' });
  const edited = editDeadline(first.id, { expectedUpdatedAt: first.updatedAt, title: '修改后的测试待办' });
  const session = await bootstrapTestWorkbenchSession(app);
  const remove = async (expectedUpdatedAt: string) => {
    const preview = await app.inject({
      method: 'POST', url: `/api/deadlines/${first.id}/delete-preview`, headers: session, payload: { expectedUpdatedAt }
    });
    if (preview.statusCode !== 200) return preview;
    const body = preview.json();
    return app.inject({
      method: 'DELETE', url: `/api/deadlines/${first.id}`,
      headers: { ...session, 'x-litigation-direct-user': '1' },
      payload: { expectedUpdatedAt, confirmed: true, targetDigest: body.targetDigest, confirmationToken: body.confirmationToken }
    });
  };

  const stale = await remove(first.updatedAt);
  assert.equal(stale.statusCode, 409);
  assert.match(stale.json().error, /刷新/);
  const deleted = await remove(edited.updatedAt);
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.deepEqual(deleted.json().deletedIds, [first.id]);
  const missing = await remove(edited.updatedAt);
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.json().code, 'DEADLINE_NOT_FOUND');
  assert.deepEqual((await app.inject(`/api/cases/${profile.caseId}/deadlines`)).json().deadlines, []);
});

test('共享待办详情与删除只读取经鉴权上游，本地覆盖可清空字段并检测上游版本变化', async t => {
  const { profile, rootPath } = createNewCase({ caseName: '共享编辑删除接口测试' });
  const headers = { host: '127.0.0.1:5173', 'x-litigation-workbench': '1', origin: 'http://127.0.0.1:5173', cookie: 'other=x; dash_session=fixture', 'sec-fetch-site': 'same-origin' };
  const node = { id: 17, case_id: 'shared-test', event: '开庭', date: '2099-12-09', time: '10:30', status: 'pending', notes: '原共享备注', updated_at: '2026-12-01T10:00:00.000Z' };
  const upstream = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:8788/api/data');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.deepEqual(options.headers, { Cookie: 'dash_session=fixture' });
    return Response.json({ cases: [{ case_id: node.case_id, path: rootPath, exists: true }], nodes: [node] });
  });
  const caseUrl = `/api/cases/${profile.caseId}`;
  const deadlineUrl = '/api/deadlines/shared-17';
  assert.equal((await app.inject({ method: 'POST', url: `${caseUrl}/bind-ledger`, headers })).statusCode, 200);
  const workbench = await bootstrapTestWorkbenchSession(app);
  const authHeaders = { ...headers, ...workbench, 'x-litigation-direct-user': '1', cookie: `${workbench.cookie}; dash_session=fixture` };
  const list = async () => (await app.inject({ url: `${caseUrl}/deadlines`, headers: authHeaders })).json().deadlines;
  const edit = (expectedUpdatedAt: string, changes: object) => app.inject({
    method: 'PATCH', url: `${deadlineUrl}/details`, headers: authHeaders, payload: { expectedUpdatedAt, ...changes }
  });
  const remove = async (expectedUpdatedAt: string, requestHeaders = authHeaders) => {
    const preview = await app.inject({
      method: 'POST', url: `${deadlineUrl}/delete-preview`, headers: requestHeaders, payload: { expectedUpdatedAt }
    });
    if (preview.statusCode !== 200) return preview;
    const body = preview.json();
    return app.inject({
      method: 'DELETE', url: deadlineUrl, headers: requestHeaders,
      payload: { expectedUpdatedAt, confirmed: true, targetDigest: body.targetDigest, confirmationToken: body.confirmationToken }
    });
  };

  const [before] = await list();
  const edited = await edit(before.updatedAt, { title: '工作台显示名称', notes: null });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().deadline.notes, undefined);
  const [current] = await list();
  assert.equal(current.title, '工作台显示名称');
  assert.equal(current.notes, undefined);
  assert.equal(current.updatedAt, edited.json().deadline.updatedAt);
  assert.equal((await remove(before.updatedAt)).statusCode, 409);
  node.updated_at = '2026-12-02T10:00:00.000Z';
  assert.equal((await remove(current.updatedAt)).statusCode, 409);

  // 无工作台会话的删除请求被拒绝，且不得触发上游请求。
  const noSession = await app.inject({
    method: 'DELETE', url: deadlineUrl,
    headers: { ...headers, 'x-litigation-workbench': '1' },
    payload: { expectedUpdatedAt: current.updatedAt, confirmed: true, targetDigest: 'x', confirmationToken: 'y' }
  });
  assert.equal(noSession.statusCode, 409);
  assert.equal(noSession.json().code, 'APPROVAL_REQUIRED');
  const staticOnly = await app.inject({ method: 'DELETE', url: deadlineUrl,
    headers: { ...headers, 'x-litigation-direct-user': '1' }, payload: { expectedUpdatedAt: current.updatedAt } });
  assert.equal(staticOnly.statusCode, 403);
  assert.equal(staticOnly.json().code, 'WORKBENCH_SESSION_REQUIRED');
  const unconfirmed = await app.inject({ method: 'DELETE', url: deadlineUrl, headers: authHeaders, payload: { expectedUpdatedAt: current.updatedAt } });
  assert.equal(unconfirmed.statusCode, 409);
  assert.equal(unconfirmed.json().code, 'CONFIRMATION_REQUIRED');

  const calls = upstream.mock.callCount();
  assert.equal((await remove(current.updatedAt, { ...authHeaders, cookie: workbench.cookie })).statusCode, 401);
  assert.equal((await remove(current.updatedAt, { ...authHeaders, origin: 'https://other.invalid' })).statusCode, 403);
  assert.equal((await remove(current.updatedAt, { ...authHeaders, host: '127.0.0.1:3090' })).statusCode, 403);
  assert.equal(upstream.mock.callCount(), calls);

  // 历史本机日期/时间只作差异投影；旧客户端回传权威同值可保存其他字段，且不得抹掉历史差异。
  const { getDb } = await import('../db.js');
  const override = getDb().prepare("SELECT patch_json FROM deadline_local_overrides WHERE deadline_id='shared-17'").get() as { patch_json: string };
  getDb().prepare("UPDATE deadline_local_overrides SET patch_json=? WHERE deadline_id='shared-17'")
    .run(JSON.stringify({ ...JSON.parse(override.patch_json), eventDate: '2099-01-01', eventTime: '08:00' }));
  const withLegacy = (await list())[0];
  assert.deepEqual(withLegacy.legacyScheduleOverride, { eventDate: '2099-01-01', eventTime: '08:00' });
  assert.equal(withLegacy.eventDate, '2099-12-09');
  assert.equal(withLegacy.eventTime, '10:30');
  const legacySame = await edit(withLegacy.updatedAt, { title: '带同日期旧客户端', eventDate: '2099-12-09', eventTime: '10:30' });
  assert.equal(legacySame.statusCode, 200, legacySame.body);
  assert.deepEqual(legacySame.json().deadline.legacyScheduleOverride, { eventDate: '2099-01-01', eventTime: '08:00' });
  for (const change of [{ eventDate: '2099-12-10' }, { eventTime: '11:30' }, { eventTime: '' }, { eventTime: null }]) {
    const denied = await edit((await list())[0].updatedAt, { title: '不得部分写入', ...change });
    assert.equal(denied.statusCode, 409, JSON.stringify(change));
    assert.equal(denied.json().code, 'SHARED_SCHEDULE_READ_ONLY');
  }
  const afterDenied = (await list())[0];
  assert.equal(afterDenied.title, '带同日期旧客户端');
  assert.deepEqual(afterDenied.legacyScheduleOverride, { eventDate: '2099-01-01', eventTime: '08:00' });

  const [latest] = await list();
  const preview = async () => (await app.inject({ method: 'POST', url: deadlineUrl + '/delete-preview', headers: authHeaders,
    payload: { expectedUpdatedAt: (await list())[0].updatedAt } })).json();
  const hide = (p: any) => app.inject({ method: 'DELETE', url: deadlineUrl, headers: authHeaders,
    payload: { expectedUpdatedAt: p.targets[0].updatedAt, confirmed: true, targetDigest: p.targetDigest, confirmationToken: p.confirmationToken } });
  const stale = await preview();
  assert.equal(stale.targets[0].updatedAt, latest.updatedAt);
  assert.equal(stale.targets[0].sourceKind, 'shared');
  assert.equal(stale.targets[0].impact, '从工作台隐藏共享节点，业务总控源文件不变');
  node.updated_at = '2026-12-03T10:00:00.000Z';
  assert.equal((await hide(stale)).json().code, 'TARGET_CHANGED');
  const checked = await preview();
  assert.equal((await hide(checked)).statusCode, 200);
  const replay = await hide(checked);
  assert.equal(replay.statusCode, 409);
  assert.equal(replay.json().code, 'APPROVAL_EXPIRED');
  assert.ok(upstream.mock.calls.every(call => call.arguments[1]?.method === 'GET'));
  assert.deepEqual(await list(), []);
  assert.equal(node.notes, '原共享备注');
  assert.equal(node.status, 'pending');
});

test('17 全局节点查询显式 includeClosed 返回已办结和已取消，默认仍只列待办', async () => {
  const { createDeadline, setDeadlineStatus } = await import('../workflowService.js');
  const caseId = createNewCase({ caseName: '恢复列表查询案' }).profile.caseId;
  const pending = createDeadline({ caseId, eventType: '其他', title: '仍待办', eventDate: '2026-01-01' });
  const done = createDeadline({ caseId, eventType: '其他', title: '已办结', eventDate: '2026-01-02' });
  const cancelled = createDeadline({ caseId, eventType: '其他', title: '已取消', eventDate: '2026-01-03' });
  setDeadlineStatus(done.id, 'done', '办结备注', done.updatedAt);
  setDeadlineStatus(cancelled.id, 'cancelled', '', cancelled.updatedAt);
  const open = await app.inject({ url: `/api/deadlines?caseId=${caseId}` });
  assert.deepEqual(open.json().deadlines.map((item: { id: string }) => item.id), [pending.id]);
  const all = await app.inject({ url: `/api/deadlines?caseId=${caseId}&includeClosed=true` });
  assert.equal(all.statusCode, 200);
  assert.deepEqual(all.json().deadlines.map((item: { id: string }) => item.id), [pending.id, done.id, cancelled.id]);
});

test('未立项待办路由支持版本化延期、完成和删除审批边界', async () => {
  const { createStandaloneTodo, getStandaloneTodo } = await import('../standaloneTodoService.js');
  const directHeaders = { ...await bootstrapTestWorkbenchSession(app), 'x-litigation-direct-user': '1' };
  const todo = createStandaloneTodo({ title: '路由改期完成', eventDate: '2099-01-10' });
  const patch = (expectedUpdatedAt: string, eventDate = '2099-01-12') => app.inject({
    method: 'PATCH', url: `/api/standalone-todos/${todo.id}`, headers: directHeaders,
    payload: { eventDate, expectedUpdatedAt }
  });
  assert.equal((await patch(todo.updatedAt, '2099-02-30')).statusCode, 400);
  const moved = await patch(todo.updatedAt);
  assert.equal(moved.statusCode, 200);
  assert.equal(moved.json().todo.eventDate, '2099-01-12');
  assert.equal((await patch(todo.updatedAt)).statusCode, 409);
  assert.equal((await app.inject({
    method: 'POST', url: `/api/standalone-todos/${todo.id}/complete`, headers: directHeaders,
    payload: { expectedUpdatedAt: todo.updatedAt }
  })).statusCode, 409);
  const completed = await app.inject({
    method: 'POST', url: `/api/standalone-todos/${todo.id}/complete`, headers: directHeaders,
    payload: { expectedUpdatedAt: moved.json().todo.updatedAt }
  });
  assert.equal(completed.statusCode, 200);
  assert.equal(completed.json().todo.status, 'done');

  const removable = createStandaloneTodo({ title: '路由删除提醒', eventDate: '2099-03-10' });
  const agentDelete = await app.inject({
    method: 'DELETE', url: `/api/standalone-todos/${removable.id}`, headers: { 'x-litigation-workbench': '1' },
    payload: { expectedUpdatedAt: removable.updatedAt }
  });
  assert.equal(agentDelete.statusCode, 409);
  assert.equal(agentDelete.json().code, 'APPROVAL_REQUIRED');
  assert.equal(getStandaloneTodo(removable.id)?.status, 'pending');
  const directDelete = await app.inject({
    method: 'DELETE', url: `/api/standalone-todos/${removable.id}`, headers: directHeaders,
    payload: { expectedUpdatedAt: removable.updatedAt }
  });
  assert.equal(directDelete.statusCode, 200);
  assert.equal(directDelete.json().todo.status, 'cancelled');
  assert.equal(getStandaloneTodo(removable.id)?.status, 'cancelled');
});

test('每日工作日志 GET 支持任选日期，无参数仍查今天并拒绝非法日期', async () => {
  const { localDateString } = await import('@litigation/shared');
  const created = createNewCase({ caseName: '日志日期筛选测试案' });
  const caseId = created.profile.caseId;
  const headers = { 'x-litigation-workbench': '1' };
  for (const entry of [
    { date: '2026-12-22', content: '历史日期日志', operationId: 'daily-route-history' },
    { date: localDateString(), content: '今天日志', operationId: 'daily-route-today' }
  ]) {
    const res = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/logs`, headers, payload: entry });
    assert.equal(res.statusCode, 200);
  }
  const history = await app.inject({ method: 'GET', url: '/api/case-logs/daily?date=2026-12-22', headers });
  assert.equal(history.statusCode, 200);
  assert.deepEqual(history.json().logs.map((item: { content: string }) => item.content), ['历史日期日志']);
  assert.ok(history.json().logs.every((item: { date: string }) => item.date === '2026-12-22'));

  const today = await app.inject({ method: 'GET', url: '/api/case-logs/daily', headers });
  assert.equal(today.statusCode, 200);
  assert.ok(today.json().logs.some((item: { content: string }) => item.content === '今天日志'));
  assert.ok(today.json().logs.every((item: { date: string }) => item.date === localDateString()));
  const invalid = await app.inject({ method: 'GET', url: '/api/case-logs/daily?date=2026-02-30', headers });
  assert.equal(invalid.statusCode, 400);
  assert.match(invalid.json().error, /有效的 YYYY-MM-DD/);
});

test('Dashboard 保留远未来与历史 pending 节点，办结节点退出月历数据源', async () => {
  const created = createNewCase({ caseName: '迷你月历数据契约测试案' });
  const caseId = created.profile.caseId;
  const headers = { 'x-litigation-workbench': '1' };
  for (const entry of [
    { eventType: '开庭', title: '远未来开庭', eventDate: '2099-03-01', operationId: 'calendar-far-future' },
    { eventType: '保全到期', title: '历史仍未完成保全', eventDate: '2020-01-01', operationId: 'calendar-past-pending' }
  ]) {
    const res = await app.inject({ method: 'POST', url: `/api/cases/${caseId}/deadlines`, headers, payload: entry });
    assert.equal(res.statusCode, 200);
  }
  const dashboard = (await app.inject({ method: 'GET', url: '/api/dashboard', headers })).json();
  const target = dashboard.upcomingDeadlines.find((item: { operationId?: string }) => item.operationId === 'calendar-far-future');
  assert.ok(target);
  assert.ok(dashboard.overdueItems.some((item: { operationId?: string }) => item.operationId === 'calendar-past-pending'));
  const completed = await app.inject({
    method: 'POST', url: `/api/deadlines/${target.id}/complete`, headers,
    payload: { expectedUpdatedAt: target.updatedAt }
  });
  assert.equal(completed.statusCode, 200);
  const refreshed = (await app.inject({ method: 'GET', url: '/api/dashboard', headers })).json();
  assert.equal(refreshed.upcomingDeadlines.some((item: { operationId?: string }) => item.operationId === 'calendar-far-future'), false);
});
