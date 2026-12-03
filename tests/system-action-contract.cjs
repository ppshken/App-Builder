const assert=require('node:assert/strict');
const {createSystemActionHttp}=require('../.test-build/system-action-http');
const {createSystemAdminHttp}=require('../.test-build/system-admin-http');
const {seedSystemTableFixture}=require('./system-table-page-contract.cjs');

module.exports=async database=>{
  const {reader,owner}=await seedSystemTableFixture(database);
  const insert=(table,values)=>database.execute({kind:'insert',table,values});
  // Add a non-editable status column to test Action updating read-only fields.
  await database.execute({kind:'update',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'priority'}],values:{is_editable:0}});
  await insert('_slices',{name:'open_requests',label:'Open',table_name:'requests',filter_expr:'[quantity] >= 10',columns_json:'["title","quantity"]'});
  const actions=[
    {name:'mark_urgent',label:'Mark urgent',table_name:'requests',kind:'set',condition_expr:'[priority] <> "ด่วน"',values_json:JSON.stringify({priority:'"ด่วน"',title:'[inbox_id].[title] & " - Urgent"'}),config_json:'{}'},
    {name:'seq_calc',label:'Sequential calc',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({quantity:'[quantity] + 5',weight:'[quantity] * 2'}),config_json:JSON.stringify({value_mode:'sequential'})},
    {name:'snap_calc',label:'Snapshot calc',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({quantity:'[quantity] + 5',weight:'[quantity] * 2'}),config_json:JSON.stringify({value_mode:'snapshot'})},
    {name:'copy_req',label:'Copy request',table_name:'requests',kind:'copy',condition_expr:'TRUE',values_json:JSON.stringify({title:'[title] & " (Copy)"'}),config_json:'{}'},
    {name:'add_req',label:'Add follow-up',table_name:'requests',kind:'add',condition_expr:'TRUE',values_json:JSON.stringify({title:'"Follow-up " & [title]',inbox_id:'[inbox_id]',quantity:'1'}),config_json:'{}'},
    {name:'del_req',label:'Delete request',table_name:'requests',kind:'delete',condition_expr:'TRUE',values_json:'{}',config_json:'{}'},
    {name:'fail_set',label:'Fail valid_if',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({title:'"Blocked"'}),config_json:'{}'},
    {name:'group_ok',label:'Group add and delete',table_name:'requests',kind:'grouped',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({actions:['add_req','del_req']})},
    {name:'group_rollback',label:'Group rollback',table_name:'requests',kind:'grouped',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({actions:['seq_calc','fail_set']})},
    {name:'open_site',label:'Open site',table_name:'requests',kind:'open_url',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({url_expr:'[website]'})},
    {name:'open_bad',label:'Open bad url',table_name:'requests',kind:'open_url',condition_expr:'TRUE',values_json:'{}',config_json:JSON.stringify({url_expr:'"javascript:" & [title]'})},
    {name:'owner_only',label:'Owner only',table_name:'requests',kind:'set',condition_expr:'TRUE',values_json:JSON.stringify({quantity:'99'}),config_json:'{}'},
  ];
  for(const action of actions)await insert('_actions',action);
  for(const action of actions)if(action.name!=='owner_only')await insert('_role_actions',{role_name:'reader',action_name:action.name});
  await database.execute({kind:'update',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'title'}],values:{valid_if:'[_THIS] <> "Blocked"'}});

  const handler=createSystemActionHttp(database);
  const run=(body,{token=reader,method='POST',headers={}}={})=>handler(new Request('https://builder.example.test/api/runtime/action',{
    method,headers:{...(token?{cookie:'nocode_session='+token}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body),
  }));
  const row=async id=>(await database.execute({kind:'select',table:'t_requests',columns:['id','title','inbox_id','quantity','weight','priority','website'],filters:[{column:'id',operator:'eq',value:id}],limit:1})).rows[0];
  const insertReq=async values=>Number((await database.execute({kind:'insert',table:'t_requests',values,returning:['id']})).rows[0].id);

  const id1=await insertReq({title:'Initial',inbox_id:1,quantity:10,weight:0,priority:'ปกติ',website:'https://example.com/ok'});
  const hiddenId=await insertReq({title:'Private',inbox_id:1,quantity:10});
  const lockedId=await insertReq({title:'Locked',inbox_id:1,quantity:10});

  const admin=createSystemAdminHttp(database);
  const simulate=(name,token=owner,headers={})=>admin.simulateReadiness(new Request('https://builder.example.test/api/readiness',{
    method:'POST',headers:{cookie:'nocode_session='+token,...headers},body:JSON.stringify({kind:'action',name,id:id1}),
  }));
  assert.equal((await simulate('seq_calc',reader)).status,403);
  assert.equal((await simulate('seq_calc',owner,{origin:'https://other.example.test'})).status,403);
  assert.equal((await simulate('seq_calc',owner,{'x-nocode-workspace':'draft'})).status,409);
  const simulated=(await (await simulate('seq_calc')).json());
  assert.equal(simulated.ok,true,simulated.error);
  assert.equal(simulated.read_only,true);
  assert.deepEqual(simulated.steps.filter(step=>step.kind==='column').map(({column,before,after})=>({column,before,after})),[
    {column:'quantity',before:10,after:15},{column:'weight',before:0,after:30},
  ]);
  assert.equal(Number((await row(id1)).quantity),10);
  assert.equal(Number((await row(id1)).weight),0);
  const invalid=await (await simulate('group_rollback')).json();
  assert.equal(invalid.ok,false);
  assert.equal(Number((await row(id1)).quantity),10);
  const previewAdd=await (await simulate('group_ok')).json();
  assert.equal(previewAdd.ok,true,previewAdd.error);
  assert.equal(previewAdd.steps.find(step=>step.kind==='mutation').after.title,'Follow-up Initial');
  assert.equal(previewAdd.steps.at(-1).status,'unknown');
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),3);
  const previewDelete=await (await simulate('del_req')).json();
  assert.equal(previewDelete.ok,true,previewDelete.error);
  assert.equal(previewDelete.steps.at(-1).after.deleted,true);
  assert.equal((await row(id1)).title,'Initial');

  // HTTP guards
  assert.equal((await run(undefined,{method:'GET'})).status,405);
  assert.equal((await run({action:'mark_urgent',id:id1},{token:''})).status,401);
  assert.equal((await run({action:'mark_urgent',id:id1},{headers:{origin:'https://evil.example.test'}})).status,403);
  assert.equal((await run({action:'mark_urgent',id:id1},{headers:{'x-nocode-workspace':'draft'}})).status,409);

  // Permission & row-rule enforcement
  assert.equal((await run({action:'owner_only',id:id1})).status,403);
  assert.equal((await run({action:'owner_only',id:id1},{token:owner})).status,200);
  assert.equal(Number((await row(id1)).quantity),99);
  await database.execute({kind:'update',table:'t_requests',filters:[{column:'id',operator:'eq',value:id1}],values:{quantity:10}});
  assert.equal((await run({action:'mark_urgent',id:hiddenId})).status,404);
  assert.equal((await run({action:'mark_urgent',id:lockedId})).status,403);

  // Set action updating non-editable column + Ref dereference + condition_expr
  const urgent=await run({action:'mark_urgent',id:id1,slice:'open_requests'});
  assert.equal(urgent.status,200);
  const afterUrgent=await row(id1);
  assert.equal(afterUrgent.priority,'ด่วน');
  assert.equal(afterUrgent.title,'First - Urgent');
  // Running again fails condition_expr ([priority] <> "ด่วน")
  assert.equal((await run({action:'mark_urgent',id:id1})).status,409);

  // Slice rejection when row does not match slice filter
  const smallId=await insertReq({title:'Small',inbox_id:1,quantity:2,priority:'ปกติ'});
  assert.equal((await run({action:'mark_urgent',id:smallId,slice:'open_requests'})).status,403);

  // Snapshot vs Sequential mode
  assert.equal((await run({action:'snap_calc',id:id1})).status,200);
  const afterSnap=await row(id1);
  assert.equal(Number(afterSnap.quantity),15);
  assert.equal(Number(afterSnap.weight),20); // snapshot used old quantity (10 * 2)
  assert.equal((await run({action:'seq_calc',id:id1})).status,200);
  const afterSeq=await row(id1);
  assert.equal(Number(afterSeq.quantity),20);
  assert.equal(Number(afterSeq.weight),40); // sequential used new quantity (20 * 2)

  // Copy & Add
  const copied=await run({action:'copy_req',id:id1});
  assert.equal(copied.status,200);
  const copyId=Number((await copied.json()).id);
  const copiedRow=await row(copyId);
  assert.equal(copiedRow.title,'First - Urgent (Copy)');
  assert.equal(Number(copiedRow.quantity),20);
  assert.equal(copiedRow.priority,null); // non-editable column not copied

  // Open URL safe vs unsafe
  const safeUrl=await run({action:'open_site',id:id1});
  assert.equal(safeUrl.status,200);
  assert.equal((await safeUrl.json()).url,'https://example.com/ok');
  assert.equal((await run({action:'open_bad',id:copyId})).status,422);

  // Grouped rollback: step 1 mutates quantity, step 2 fails Valid_If -> quantity unchanged
  const failedGroup=await run({action:'group_rollback',id:id1});
  assert.equal(failedGroup.status,422);
  assert.equal(Number((await row(id1)).quantity),20);

  // Grouped add + delete atomically
  const beforeCount=Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count);
  const groupedOk=await run({action:'group_ok',id:copyId});
  assert.equal(groupedOk.status,200);
  assert.deepEqual(await groupedOk.json(),{ok:true,deleted:true});
  assert.equal(await row(copyId),undefined);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),beforeCount);
};
