import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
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
  fs.mkdirSync(folder); fs.writeFileSync(path.join(root,'sample.txt'),'x');
  const browse=(directory:string)=>app.inject({method:'POST',url:'/api/scan/folders',headers:{host:'127.0.0.1:3090'},payload:{directory}});
  const result=await browse(root);assert.equal(result.statusCode,200);
  assert.deepEqual(result.json().folders,[{name:'模拟 案件',path:fs.realpathSync(folder)}]);
  assert.equal((await browse(folder)).json().folders.length,0);
  assert.equal((await browse(path.join(root,'missing'))).statusCode,400);

  const created=await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090'},payload:{directory:root,name:'2026新立台账'}});
  assert.equal(created.statusCode,200);
  assert.equal(created.json().folder.name,'2026新立台账');
  assert.equal(fs.existsSync(path.join(root,'2026新立台账')),true);

  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090'},payload:{directory:root,name:'2026新立台账'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090'},payload:{directory:root,name:'.hidden'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090'},payload:{directory:root,name:'a/b'}})).statusCode,400);
  assert.equal((await app.inject({method:'POST',url:'/api/scan/folders/create',headers:{host:'127.0.0.1:3090','sec-fetch-site':'cross-site'},payload:{directory:root,name:'禁止'}})).statusCode,403);
});

test('短信逐件归档到真实子目录、重复投递、原节点改期、回填及严格日期校验',async()=>{
  const c=createNewCase({caseName:'模拟案'});
  const id=c.profile.caseId;
  const subRes=await app.inject({method:'POST',url:'/api/cases/'+id+'/folders',payload:{parentRelPath:'',name:'客户新设真实目录'}});
  assert.equal(subRes.statusCode,200);
  assert.equal(subRes.json().folder.relPath,'客户新设真实目录');
  assert.equal((await app.inject({method:'POST',url:'/api/cases/'+id+'/folders',payload:{parentRelPath:'..',name:'越权'}})).statusCode,400);

  const text='本案定于2026年12月9日上午九点在第三法庭开庭。';
  for(let i=0;i<2;i++){
    const [item]=await analyzeIntakeFiles({files:[{filename:'法院短信.txt',mimetype:'text/plain',buffer:Buffer.from(text)}],mode:'manual',manualCaseId:id});
    assert.equal(item.hearing?.eventDate,'2026-12-09');
    const commit=await app.inject({method:'POST',url:'/api/intake/commit',payload:{assignments:[{intakeId:item.intakeId,caseId:id,targetFolderPath:'客户新设真实目录',confirmHearing:true}]}});
    assert.equal(commit.json().results[0].ok,true);
    assert.equal(commit.json().results[0].folderPath,'客户新设真实目录');
  }
  const nodes=async()=>(await app.inject('/api/cases/'+id+'/deadlines')).json().deadlines;
  const [first]=await nodes();assert.equal((await nodes()).length,1);assert.ok(first.sourceDocId);
  const moved=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/reschedule',payload:{date:'2026-12-11',time:'10:00',expected:first.updatedAt}});
  assert.equal(moved.json().deadline.id,first.id);assert.match(moved.json().deadline.notes,/2026-12-09/);

  const badNext=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/complete',payload:{result:'庭审完成',next:{eventType:'等待回复',title:'无日期不通过',eventDate:''}}});
  assert.notEqual(badNext.statusCode,200);

  const done=await app.inject({method:'POST',url:'/api/deadlines/'+first.id+'/complete',payload:{result:'庭审完成',next:{eventType:'其他',title:'督促客户补交流水',eventDate:'2026-12-18'}}});
  assert.equal(done.json().completed.status,'done');assert.equal((await nodes()).length,2);
  const nextId = done.json().next.id;
  const emptyComplete = await app.inject({ method: 'POST', url: '/api/deadlines/' + nextId + '/complete', payload: { result: '' } });
  assert.equal(emptyComplete.statusCode, 200);
  assert.equal(emptyComplete.json().completed.status, 'done');
  assert.equal(emptyComplete.json().completed.result, undefined);
  assert.ok(!(await app.inject('/api/dashboard')).json().overdueItems.some((n:{title:string})=>n.title==='督促客户补交流水'));
  assert.equal(extractHearing([{pageNumber:1,text:'原定2026年12月9日开庭，另行通知。'}]),undefined);
});

test('总控绑定使用唯一卷宗目录，共享回填走当前账号且不复制到本地',async t=>{
  const {profile,rootPath}=createNewCase({caseName:'模拟共享案'});
  const headers={host:'127.0.0.1:3090',cookie:'dash_session=fixture'};
  const fake={id:7,case_id:'permanent-1',event:'开庭',date:'2026-12-09',status:'pending'};
  t.mock.method(globalThis,'fetch',async(url:string,options:RequestInit)=>{
    assert.equal((options.headers as Record<string,string>).Cookie,'dash_session=fixture');
    if(url.endsWith('/result')){fake.status='done';return Response.json({ok:true});}
    return Response.json({cases:[{case_id:fake.case_id,path:rootPath,exists:true}],nodes:[fake]});
  });
  const url='/api/cases/'+profile.caseId;
  assert.equal((await app.inject({method:'POST',url:url+'/bind-ledger',headers})).statusCode,200);
  assert.equal((await app.inject({url:url+'/deadlines',headers})).json().deadlines[0].id,'shared-7');
  assert.equal((await app.inject({method:'POST',url:'/api/deadlines/shared-7/complete',headers,payload:{result:'已完成'}})).statusCode,200);
  const {listDeadlines}=await import('../workflowService.js');
  assert.equal(listDeadlines(profile.caseId).length,0);assert.equal(fake.status,'done');
  assert.notEqual((await app.inject(url+'/deadlines')).statusCode,200);
});
