const assert=require('node:assert/strict');
const {createSystemFormHttp}=require('../.test-build/system-form-http');
const {createSystemActionHttp}=require('../.test-build/system-action-http');
const {createSystemAdminHttp}=require('../.test-build/system-admin-http');
const {claimNextSystemAutomationJob,drainSystemAutomations,enqueueDueSystemSchedules,processSystemAutomationJob}=require('../.test-build/system-automation-engine');
const {seedSystemTableFixture}=require('./system-table-page-contract.cjs');

module.exports=async database=>{
  const {reader,owner}=await seedSystemTableFixture(database);
  const insert=(table,values)=>database.execute({kind:'insert',table,values});
  // Allow reader to update inbox so parent_ref save-time automation can update inbox title.
  await database.execute({kind:'update',table:'_role_tables',filters:[{column:'role_name',operator:'eq',value:'reader'},{column:'table_name',operator:'eq',value:'inbox'}],values:{can_update:1}});

  const actions=[
    {name:'stamp_weight',label:'Stamp weight',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({weight:'[quantity] * 3'}),config_json:'{}'},
    {name:'mark_inbox',label:'Mark inbox',table_name:'inbox',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({title:'[title] & " [Used]"'}),config_json:'{}'},
    {name:'bad_title',label:'Bad title',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({title:'"Blocked"'}),config_json:'{}'},
    {name:'bg_bump',label:'Bump quantity',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({quantity:'[quantity] + 10'}),config_json:'{}'},
    {name:'trigger_manual',label:'Trigger manual',table_name:'requests',kind:'automation',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({automation_name:'manual_bump'})},
  ];
  for(const action of actions)await insert('_actions',action);
  for(const action of actions)await insert('_role_actions',{role_name:'reader',action_name:action.name});
  await database.execute({kind:'update',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'title'}],values:{valid_if:'[_THIS] <> "Blocked"'}});

  const addWorkflow=async(w,enabled=1)=>insert('_automations',{
    name:w.name,label:w.label,table_name:w.table_name,enabled,event:w.event,
    config_json:JSON.stringify({...w,enabled:!!enabled}),owner_id:2,next_run_at:0,
  });

  // 1. Save-time create automation: stamps weight on request + updates parent inbox via parent_ref.
  await addWorkflow({
    name:'on_create_save',label:'On Create Save',table_name:'requests',event:'create',execution:'save',
    condition_expr:'[quantity] > 0',watch_columns:[],interval_minutes:60,
    steps:[{kind:'action',action_name:'stamp_weight'},{kind:'action',action_name:'mark_inbox',parent_ref:'inbox_id'}],
  });
  // 2. Background update automation watching only [quantity].
  await addWorkflow({
    name:'on_qty_bg',label:'On Qty BG',table_name:'requests',event:'update',execution:'background',
    condition_expr:'[quantity] >= 5',watch_columns:['quantity'],interval_minutes:60,
    steps:[{kind:'action',action_name:'bg_bump'}],
  });
  // 3. Manual automation triggered by Action kind='automation'.
  await addWorkflow({
    name:'manual_bump',label:'Manual Bump',table_name:'requests',event:'manual',execution:'background',
    condition_expr:'TRUE',watch_columns:[],interval_minutes:60,
    steps:[{kind:'action',action_name:'bg_bump'}],
  });

  const form=createSystemFormHttp(database);
  const actionHttp=createSystemActionHttp(database);
  const postForm=(body,id,token=reader)=>form(new Request('https://builder.example.test/api/runtime/form?view=request_form'+(id?'&id='+id:''),{
    method:'POST',headers:{cookie:'nocode_session='+token},body:JSON.stringify(body),
  }));
  const getForm=(id,token=reader)=>form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+id,{
    headers:{cookie:'nocode_session='+token},
  }));
  const runAction=(body,token=reader)=>actionHttp(new Request('https://builder.example.test/api/runtime/action',{
    method:'POST',headers:{cookie:'nocode_session='+token},body:JSON.stringify(body),
  }));

  // Save-time automation runs atomically with form create
  const created=await postForm({title:'Auto Save',inbox_id:1,quantity:4});
  assert.equal(created.status,201);
  const reqId=Number((await created.json()).id);
  const savedReq=(await database.execute({kind:'select',table:'t_requests',columns:['weight','quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
  assert.equal(Number(savedReq.weight),12);
  const savedInbox=(await database.execute({kind:'select',table:'t_inbox',columns:['title'],filters:[{column:'id',operator:'eq',value:1}],limit:1})).rows[0];
  assert.equal(savedInbox.title,'First [Used]');
  const saveJobs=(await database.execute({kind:'select',table:'_automation_jobs',columns:['automation_name','status','next_step','attempts'],filters:[{column:'automation_name',operator:'eq',value:'on_create_save'}],limit:5})).rows;
  assert.equal(saveJobs.length,1);
  assert.equal(saveJobs[0].status,'succeeded');
  assert.equal(Number(saveJobs[0].next_step),2);

  await addWorkflow({
    name:'preview_external',label:'Preview external steps',table_name:'requests',event:'manual',
    condition_expr:'[quantity] = 4',watch_columns:[],interval_minutes:60,
    steps:[
      {kind:'action',action_name:'bg_bump'},
      {kind:'push',recipients_expr:'LIST(2)',title_expr:'"Test"',body_expr:'[title]',view_name:''},
      {kind:'pdf',template_name:'report',filename_expr:'[title]',output_column:''},
      {kind:'webhook',method:'POST',url:'https://example.invalid/',bearer_env:'UNCONFIGURED_TEST_SECRET',payload:{quantity:'[quantity]'},response_values:{title:'name'}},
      {kind:'action',action_name:'bad_title'},
    ],
  },0);
  const admin=createSystemAdminHttp(database);
  const simulate=async(kind,name,id=reqId)=>(await admin.simulateReadiness(new Request('https://builder.example.test/api/readiness',{
    method:'POST',headers:{cookie:'nocode_session='+owner},body:JSON.stringify({kind,name,id}),
  }))).json();
  const external=await simulate('automation','preview_external');
  assert.equal(external.ok,true,external.error);
  assert.equal(external.steps[0].after.enabled,false);
  assert.equal(external.steps.find(step=>step.kind==='webhook').after.quantity,14);
  assert.equal(external.steps.find(step=>step.kind==='push').after.body,'Auto Save');
  assert.equal(external.steps.find(step=>step.kind==='pdf').after.filename,'Auto Save');
  assert.equal(external.steps.at(-1).status,'unknown');
  const manualPreview=await simulate('action','trigger_manual');
  assert.equal(manualPreview.ok,true,manualPreview.error);
  assert.equal(manualPreview.steps.find(step=>step.kind==='column').after,14);
  assert.equal((await simulate('automation','preview_external',99999)).ok,false);
  assert.equal(Number((await database.execute({kind:'countRows',table:'_automation_jobs'})).rows[0].count),1);
  assert.equal(Number((await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0].quantity),4);

  // Save-time automation failure rolls back the entire create transaction
  await addWorkflow({
    name:'failing_save',label:'Failing Save',table_name:'requests',event:'create',execution:'save',
    condition_expr:'[title] = "Trigger Fail"',watch_columns:[],interval_minutes:60,
    steps:[{kind:'action',action_name:'bad_title'}],
  });
  const failedCreate=await postForm({title:'Trigger Fail',inbox_id:3,quantity:2});
  assert.equal(failedCreate.status,422);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),1);
  const untouchedInbox=(await database.execute({kind:'select',table:'t_inbox',columns:['title'],filters:[{column:'id',operator:'eq',value:3}],limit:1})).rows[0];
  assert.equal(untouchedInbox.title,'Second');

  // watch_columns: updating title does NOT enqueue on_qty_bg; updating quantity DOES
  const v1=(await (await getForm(reqId)).json()).version;
  assert.equal((await postForm({title:'Title Only',inbox_id:1,quantity:4,__version:v1},reqId)).status,200);
  assert.equal(Number((await database.execute({kind:'countRows',table:'_automation_jobs',filters:[{column:'automation_name',operator:'eq',value:'on_qty_bg'}]})).rows[0].count),0);
  const v2=(await (await getForm(reqId)).json()).version;
  assert.equal((await postForm({title:'Title Only',inbox_id:1,quantity:5,__version:v2},reqId)).status,200);
  const queuedJobs=(await database.execute({kind:'select',table:'_automation_jobs',columns:['id','status'],filters:[{column:'automation_name',operator:'eq',value:'on_qty_bg'}],limit:5})).rows;
  assert.equal(queuedJobs.length,1);
  assert.equal(queuedJobs[0].status,'queued');

  // Concurrent worker claim: exactly one worker claims the queued job
  const claims=await Promise.all([claimNextSystemAutomationJob(database,'default'),claimNextSystemAutomationJob(database,'default')]);
  const claimed=claims.filter(Boolean);
  assert.equal(claimed.length,1);
  const result=await processSystemAutomationJob(database,'default',claimed[0]);
  assert.equal(result.status,'succeeded',result.error);
  const bumped=(await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
  assert.equal(Number(bumped.quantity),15);

  // Manual automation via Action kind='automation' + drainSystemAutomations
  const manualRes=await runAction({action:'trigger_manual',id:reqId});
  assert.equal(manualRes.status,200);
  const manualPayload=await manualRes.json();
  assert.equal(typeof manualPayload.job_id,'string');
  const drained=await drainSystemAutomations(database,'default');
  assert.equal(drained.processed,1);
  const afterManual=(await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
  assert.equal(Number(afterManual.quantity),25);

  // Disabled actor fails queued job safely without running Action
  const manual2=await runAction({action:'trigger_manual',id:reqId});
  assert.equal(manual2.status,200);
  const jobId2=(await manual2.json()).job_id;
  await database.execute({kind:'update',table:'_users',filters:[{column:'id',operator:'eq',value:1}],values:{active:0}});
  await drainSystemAutomations(database,'default');
  const failedJob=(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','error'],filters:[{column:'id',operator:'eq',value:jobId2}],limit:1})).rows[0];
  assert.equal(failedJob.status,'failed');
  assert.match(failedJob.error,/บัญชีที่สั่งงานถูกปิดหรือลบ/);
  const unchanged=(await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
  assert.equal(Number(unchanged.quantity),25);

  // Stale running job recovery
  await insert('_automation_jobs',{
    id:'stale-job-1',automation_name:'manual_bump',label:'Stale',table_name:'requests',row_id:reqId,actor_id:2,
    event:'manual',status:'running',created_at:1,updated_at:1,next_step:0,attempts:1,config_json:'{}',row_json:'{}',outputs_json:'[]',error:'',
  });
  await drainSystemAutomations(database,'default',{staleAfterMs:1000});
  const recovered=(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','error'],filters:[{column:'id',operator:'eq',value:'stale-job-1'}],limit:1})).rows[0];
  assert.equal(recovered.status,'failed');
  assert.match(recovered.error,/เซิร์ฟเวอร์หยุดระหว่างทำงาน/);

  // Webhook step: origin allowlist, Idempotency-Key, bearer token, response_values write-back
  await database.execute({kind:'update',table:'_users',filters:[{column:'id',operator:'eq',value:1}],values:{active:1}});
  await insert('_actions',{name:'run_webhook',label:'Run webhook',table_name:'requests',kind:'automation',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({automation_name:'webhook_sync'})});
  await insert('_role_actions',{role_name:'reader',action_name:'run_webhook'});
  process.env.TEST_AUTOMATION_WEBHOOK_TOKEN='secret-token-123';
  try{
    await addWorkflow({
      name:'webhook_sync',label:'Webhook Sync',table_name:'requests',event:'manual',execution:'background',
      condition_expr:'TRUE',watch_columns:[],interval_minutes:60,
      steps:[{
        kind:'webhook',url:'https://hooks.example.test/sync',method:'POST',bearer_env:'TEST_AUTOMATION_WEBHOOK_TOKEN',
        payload:{id:'[id]',inbox_title:'[inbox_id].[title]'},
        response_values:{title:'result.updated_title',weight:'result.score'},
      }],
    });
    // Denied origin does not call fetch
    const deniedWh=await runAction({action:'run_webhook',id:reqId});
    assert.equal(deniedWh.status,200);
    const deniedJobId=(await deniedWh.json()).job_id;
    let called=0;
    await drainSystemAutomations(database,'default',{allowedOrigins:['https://other.example.test'],fetchFn:async()=>{called++;return new Response('{}');}});
    assert.equal(called,0);
    const deniedJob=(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','error'],filters:[{column:'id',operator:'eq',value:deniedJobId}],limit:1})).rows[0];
    assert.equal(deniedJob.status,'failed');
    assert.match(deniedJob.error,/ยังไม่อนุญาตปลายทาง API/);

    // Approved origin sends payload, Idempotency-Key & Bearer token and updates row from response_values
    const okWh=await runAction({action:'run_webhook',id:reqId});
    assert.equal(okWh.status,200);
    const okJobId=(await okWh.json()).job_id;
    let captured;
    await drainSystemAutomations(database,'default',{
      allowedOrigins:['https://hooks.example.test'],
      fetchFn:async(url,init)=>{
        captured={url:String(url),method:init.method,headers:init.headers,body:JSON.parse(String(init.body))};
        return new Response(JSON.stringify({result:{updated_title:'Synced From API',score:88.5}}),{status:200,headers:{'content-type':'application/json'}});
      },
    });
    assert.equal(captured.url,'https://hooks.example.test/sync');
    assert.equal(captured.method,'POST');
    assert.equal(captured.headers['Idempotency-Key'],okJobId+':0');
    assert.equal(captured.headers.Authorization,'Bearer secret-token-123');
    assert.deepEqual(captured.body,{id:reqId,inbox_title:'First [Used]'});
    const syncedRow=(await database.execute({kind:'select',table:'t_requests',columns:['title','weight'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
    assert.equal(syncedRow.title,'Synced From API');
    assert.equal(Number(syncedRow.weight),88.5);
    const okJob=(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','next_step'],filters:[{column:'id',operator:'eq',value:okJobId}],limit:1})).rows[0];
    assert.equal(okJob.status,'succeeded');
    assert.equal(Number(okJob.next_step),1);
  }finally{
    delete process.env.TEST_AUTOMATION_WEBHOOK_TOKEN;
  }

  // Scheduled trigger: optimistic concurrent claim + non-builder owner rejection
  const now=Date.now();
  await insert('_automations',{
    name:'sched_bump',label:'Scheduled Bump',table_name:'requests',enabled:1,event:'schedule',
    config_json:JSON.stringify({name:'sched_bump',label:'Scheduled Bump',table_name:'requests',enabled:true,event:'schedule',execution:'background',condition_expr:'[quantity] >= 25',watch_columns:[],interval_minutes:30,steps:[{kind:'action',action_name:'bg_bump'}]}),
    owner_id:2,next_run_at:now-1000,
  });
  await insert('_automations',{
    name:'sched_non_builder',label:'Non Builder Sched',table_name:'requests',enabled:1,event:'schedule',
    config_json:JSON.stringify({name:'sched_non_builder',label:'Non Builder Sched',table_name:'requests',enabled:true,event:'schedule',execution:'background',condition_expr:'TRUE',watch_columns:[],interval_minutes:30,steps:[{kind:'action',action_name:'bg_bump'}]}),
    owner_id:1,next_run_at:now-1000,
  });
  const schedRuns=await Promise.all([enqueueDueSystemSchedules(database,'default',now),enqueueDueSystemSchedules(database,'default',now)]);
  assert.equal(schedRuns.reduce((sum,item)=>sum+item.enqueued,0),1);
  await drainSystemAutomations(database,'default',{now});
  const afterSched=(await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:reqId}],limit:1})).rows[0];
  assert.equal(Number(afterSched.quantity),35);
  const nonBuilderJob=(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','error'],filters:[{column:'automation_name',operator:'eq',value:'sched_non_builder'}],limit:1})).rows[0];
  assert.equal(nonBuilderJob.status,'failed');
  assert.match(nonBuilderJob.error,/บัญชีผู้พัฒนา Automation ไม่มีสิทธิ์แล้ว/);

  // Run the worker with real registration/permissions/ledger and a local transport stub.
  const {randomBytes}=require('node:crypto');
  const {registerSystemPush}=require('../.test-build/system-push-subscriptions');
  const {SystemSessionRepository}=require('../.test-build/system-session-repository');
  const keys=require('web-push').generateVAPIDKeys();
  const configured={NOCODE_PUSH_PUBLIC_KEY:keys.publicKey,NOCODE_PUSH_PRIVATE_KEY:keys.privateKey,NOCODE_PUSH_SUBJECT:'mailto:synthetic@example.test'};
  const previous=Object.fromEntries(Object.keys(configured).map(key=>[key,process.env[key]]));
  const endpoint=name=>'https://fcm.googleapis.com/fcm/send/'+name;
  const subscribe=(user,token,name)=>database.transaction(session=>registerSystemPush(session,'default',user,token,{
    endpoint:endpoint(name),keys:{p256dh:keys.publicKey,auth:randomBytes(16).toString('base64url')},
  }));
  const jobFilter=id=>[{column:'id',operator:'eq',value:id}];
  try{
    await insert('_actions',{name:'run_push',label:'Run Push',table_name:'requests',kind:'automation',condition_expr:'TRUE',values_json:'{}',config_json:'{"automation_name":"push_test"}'});
    await addWorkflow({name:'push_test',label:'Push test',table_name:'requests',event:'manual',execution:'background',
      condition_expr:'TRUE',watch_columns:[],interval_minutes:60,steps:[{
        kind:'push',recipients_expr:'LIST(1, 2)',title_expr:'USEREMAIL() & " | " & [title]',body_expr:'[title]',view_name:'requests_view',
      }],
    });
    const privateId=Number((await database.execute({kind:'insert',table:'t_requests',values:{title:'Private',inbox_id:1,quantity:1},returning:['id']})).rows[0].id);
    const queue=async()=>{
      const queued=await runAction({action:'run_push',id:privateId},owner);
      assert.equal(queued.status,200);
      return (await queued.json()).job_id;
    };
    const readJob=async id=>(await database.execute({kind:'select',table:'_automation_jobs',columns:['status','outputs_json','error'],filters:jobFilter(id),limit:1})).rows[0];
    for(const key of Object.keys(configured))delete process.env[key];
    const noConfig=await queue();
    await drainSystemAutomations(database,'default',{pushTransport:async()=>assert.fail('Push must require VAPID')});
    assert.equal((await readJob(noConfig)).status,'failed');
    assert.match((await readJob(noConfig)).error,/VAPID/);
    Object.assign(process.env,configured);
    await subscribe(1,reader,'denied');
    await subscribe(2,owner,'sent');
    await subscribe(2,owner,'expired');
    await subscribe(2,owner,'unknown');
    const sessions=new SystemSessionRepository(database),revoked=(await sessions.create(2)).token;
    await subscribe(2,revoked,'revoked');
    await sessions.revoke(revoked);
    const sendId=await queue(),calls=[];
    const transport=async(device,message)=>{
      const last=device.endpoint.split('/').at(-1);
      calls.push(last);
      assert.equal(message.body,'Private');
      assert.equal(message.url,'/app/default/?view=requests_view&row='+privateId);
      if(last==='expired')throw {statusCode:410};
      if(last==='unknown')throw Error('synthetic timeout');
    };
    await drainSystemAutomations(database,'default',{pushTransport:transport});
    assert.deepEqual(calls.sort(),['expired','sent','unknown']);
    const delivered=await readJob(sendId);
    assert.equal(delivered.status,'succeeded');
    assert.deepEqual(JSON.parse(delivered.outputs_json)[0].delivery,{sent:1,skipped:1,expired:1,failed:0,unknown:1});
    await database.execute({kind:'update',table:'_automation_jobs',values:{status:'queued',next_step:0,outputs_json:'[]'},filters:jobFilter(sendId)});
    let repeated=0;
    await drainSystemAutomations(database,'default',{pushTransport:async()=>{repeated++;}});
    assert.equal(repeated,0,'already attempted devices must never resend');
    const retried=JSON.parse((await readJob(sendId)).outputs_json)[0].delivery;
    assert.equal(retried.sent,0);
    assert.equal(retried.unknown,1);
    const {rows:ledger}=await database.execute({kind:'select',table:'_system_push_deliveries',columns:['status'],order:[{column:'status'}],limit:25});
    assert.deepEqual(ledger.map(row=>row.status),['expired','sent','unknown']);
  }finally{
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  assert.ok(owner);
};
