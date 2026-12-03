const assert=require('node:assert/strict');
const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup');
const {createManagedSchema}=require('../.test-build/managed-schema');
const {createSystemTableHttp}=require('../.test-build/system-table-http');
const {SystemSessionRepository}=require('../.test-build/system-session-repository');

async function seedSystemTableFixture(database){
  await initializeSystemFoundation(database);
  const insert=(table,values)=>database.execute({kind:'insert',table,values});
  const columns=[{name:'title',label:'Title',type:'text',is_label:1},{name:'assigned',label:'Assigned',type:'user'}];
  const requestColumns=[{name:'title',label:'ชื่อคำขอ',type:'text',required:1},{name:'inbox_id',label:'รายการอ้างอิง',type:'ref',ref_table:'inbox',required:1}];
  requestColumns.push({name:'inbox_ids',label:'รายการอ้างอิงหลายค่า',type:'list',ref_table:'inbox'});
  requestColumns.push(
    {name:'quantity',label:'จำนวน',type:'number'},{name:'weight',label:'น้ำหนัก',type:'decimal'},
    {name:'due_date',label:'วันที่กำหนด',type:'date'},{name:'due_time',label:'เวลาที่กำหนด',type:'time'},
    {name:'approved',label:'อนุมัติ',type:'yesno'},
    {name:'meeting_at',label:'วันและเวลานัด',type:'datetime'},
    {name:'phone',label:'เบอร์โทร',type:'phone'},
    {name:'email',label:'อีเมล',type:'email'},
    {name:'website',label:'เว็บไซต์',type:'url'},
    {name:'priority',label:'ความสำคัญ',type:'enum',options:'ปกติ,ด่วน'},
    {name:'tags',label:'แท็ก',type:'enumlist',options:'ทั่วไป,ติดตาม,เร่งด่วน'},
  );
  await insert('_tables',{name:'inbox',label:'Inbox'});
  await insert('_tables',{name:'requests',label:'Requests'});
  await createManagedSchema(database,[{name:'inbox',columns},{name:'requests',columns:requestColumns}]);
  for(const column of columns)await insert('_columns',{table_name:'inbox',...column});
  for(const column of requestColumns)await insert('_columns',{table_name:'requests',...column});
  await insert('_views',{name:'inbox_view',label:'Inbox',table_name:'inbox',kind:'table',position:'primary',columns_json:'["title"]',sort_column:'id',sort_dir:'asc'});
  await insert('_views',{name:'request_form',label:'เพิ่มคำขอ',table_name:'requests',kind:'form',position:'ref'});
  await insert('_views',{name:'requests_view',label:'รายการคำขอ',table_name:'requests',kind:'table',position:'menu',columns_json:'["title"]'});
  await insert('_roles',{name:'reader',label:'Reader'});
  await insert('_users',{id:1,name:'Reader fixture',role:'reader',password_hash:'fixture',created_at:0,username:'reader'});
  await insert('_users',{id:2,name:'Owner fixture',role:'owner',password_hash:'fixture',created_at:0,username:'owner'});
  await insert('_role_tables',{role_name:'reader',table_name:'inbox',can_read:1});
  await insert('_role_tables',{role_name:'reader',table_name:'requests',can_read:1,can_create:1,can_update:1,can_delete:1});
  await insert('_role_row_rules',{role_name:'reader',table_name:'inbox',operation:'read',expression:'[assigned] = USERID()'});
  await insert('_role_row_rules',{role_name:'reader',table_name:'requests',operation:'create',expression:'[title] <> "Blocked"'});
  await insert('_role_row_rules',{role_name:'reader',table_name:'requests',operation:'read',expression:'[title] <> "Private"'});
  await insert('_role_row_rules',{role_name:'reader',table_name:'requests',operation:'update',expression:'[title] <> "Locked"'});
  await insert('_role_row_rules',{role_name:'reader',table_name:'requests',operation:'delete',expression:'[title] <> "Locked"'});
  const values=[[1,'First',1],[2,'Hidden',2],[3,'Second',1],[4,'Hidden again',2],['9007199254740993','Large ID',2]];
  await database.execute({kind:'insertMany',table:'t_inbox',columns:['id','title','assigned'],rows:values});
  const sessions=new SystemSessionRepository(database);
  const reader=(await sessions.create(1)).token,owner=(await sessions.create(2)).token;
  return {reader,owner};
}

async function seedCascadeTables(database){
  const tables=[{
    name:'cascade_parts',columns:[
      {name:'request_id',label:'Request',type:'ref',ref_table:'requests',ref_delete_cascade:1},
      {name:'also_request',label:'Request check',type:'ref',ref_table:'requests'},
      {name:'request_ids',label:'Requests in list',type:'list',ref_table:'requests'},
      {name:'peer_id',label:'Peer',type:'ref',ref_table:'cascade_parts',ref_delete_cascade:1},
      {name:'title',label:'Title',type:'text'},
    ],
  },{
    name:'cascade_notes',columns:[
      {name:'part_id',label:'Part',type:'ref',ref_table:'cascade_parts',is_part_of:1},
      {name:'title',label:'Title',type:'text'},
    ],
  }];
  await createManagedSchema(database,tables,['requests']);
  for(const table of tables){
    await database.execute({kind:'insert',table:'_tables',values:{name:table.name,label:table.name}});
    for(const column of table.columns){
      await database.execute({kind:'insert',table:'_columns',values:{table_name:table.name,...column}});
    }
  }
}

async function seedListSource(database,target){
  const column={name:'target_ids',label:'Target IDs',type:'list',ref_table:target};
  await createManagedSchema(database,[{name:'list_source',columns:[column]}]);
  await database.execute({kind:'insert',table:'_tables',values:{name:'list_source',label:'List source'}});
  await database.execute({kind:'insert',table:'_columns',values:{table_name:'list_source',...column}});
}

module.exports=async(database,{waitForListLock}={})=>{
  const {reader,owner}=await seedSystemTableFixture(database);
  const {evaluateAsyncExpression}=require('../.test-build/async-expression');
  const {systemExpressionReader}=require('../.test-build/system-expression-reader');
  const {SystemRequestIdentity}=require('../.test-build/system-request-identity');
  for(const [name,type,virtual_expr] of [['title_copy','text','[title]'],['nested_title','text','[title_copy] & "!"'],['broken','text','[broken]']]){
    await database.execute({kind:'insert',table:'_columns',values:{table_name:'inbox',name,label:name,type,is_virtual:1,virtual_expr}});
  }
  await database.transaction(async session=>{
    const identity=await new SystemRequestIdentity(database).resolveInSession(session,reader,{appId:'default'});
    const provider=systemExpressionReader(session,identity);
    assert.deepEqual(await evaluateAsyncExpression('SELECT(inbox[id],TRUE)',{},provider),['1','3']);
    assert.equal(await evaluateAsyncExpression('[parent].[title]',{parent:3},provider,{refTables:{parent:'inbox'}}),'Second');
    assert.equal(await evaluateAsyncExpression('[parent].[nested_title]',{parent:3},provider,{refTables:{parent:'inbox'}}),'Second!');
    assert.deepEqual(await evaluateAsyncExpression('SELECT(inbox[nested_title],TRUE)',{},provider),['First!','Second!']);
    await assert.rejects(evaluateAsyncExpression('[parent].[broken]',{parent:3},provider,{refTables:{parent:'inbox'}}),/อ้างอิงวน/);
    assert.equal(await evaluateAsyncExpression('COUNT([Related_requests][id])',{id:1},provider,{tableName:'inbox'}),0);
    assert.equal(await evaluateAsyncExpression('COUNT([Related_requests][id])',{id:null},provider,{tableName:'inbox'}),0);
    await assert.rejects(provider.related('requests','title',{ownerTable:'inbox',parentIds:Array.from({length:501},(_,index)=>index+1)}),/500/);
    await assert.rejects(evaluateAsyncExpression('COUNT(unknown[id])',{},provider),/ไม่มีสิทธิ์/);
    assert.equal(await evaluateAsyncExpression('IF(TRUE,7,COUNT(unknown[id]))',{},provider),7);
  });
  await database.execute({kind:'insert',table:'t_requests',values:{title:'Rel One',inbox_id:1}});
  await database.execute({kind:'insert',table:'t_requests',values:{title:'Private',inbox_id:1}});
  await database.execute({kind:'insert',table:'t_requests',values:{title:'Rel Three',inbox_id:3}});
  await database.execute({kind:'insert',table:'t_requests',values:{title:'Rel Blank',inbox_id:null}});
  await database.transaction(async session=>{
    const identity=await new SystemRequestIdentity(database).resolveInSession(session,reader,{appId:'default'});
    const provider=systemExpressionReader(session,identity);
    const multi=await provider.related('requests','title',{ownerTable:'inbox',parentIds:[3,1,3]});
    assert.deepEqual(multi.rows.map(row=>row.title),['Rel One','Rel Three']);
    assert.deepEqual(multi.related_scope,{ownerTable:'inbox',parentIds:[1,3],refColumns:['inbox_id']});
    const withBlank=await provider.related('requests','title',{ownerTable:'inbox',parentIds:[1],includeBlank:true});
    assert.deepEqual(withBlank.rows.map(row=>row.title),['Rel One','Rel Blank']);
    assert.deepEqual(withBlank.related_scope,{ownerTable:'inbox',parentIds:[1],refColumns:['inbox_id'],blankRefColumns:['inbox_id']});
  });
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'gt',value:0}]});
  await database.execute({kind:'delete',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'inbox'},{column:'is_virtual',operator:'eq',value:1}]});
  const {createSystemFormHttp}=require('../.test-build/system-form-http');
  const form=createSystemFormHttp(database);
  const send=(body,token=reader)=>form(new Request('https://builder.example.test/api/runtime/form?view=request_form',{
    method:body===undefined?'GET':'POST',headers:{cookie:'nocode_session='+token},body:body===undefined?undefined:JSON.stringify(body),
  }));
  const fields=await (await send()).json();
  const refChoiceFilter=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'inbox_id'}];
  await database.execute({kind:'update',table:'_columns',filters:refChoiceFilter,values:{valid_if:'LIST("3")'}});
  const restrictedForm=await (await send()).json();
  assert.deepEqual(restrictedForm.fields[1].options,[{id:3,label:'Second'}]);
  const restrictedSearch=await form(new Request('https://builder.example.test/api/runtime/form?view=request_form&ref=inbox_id&q=First',{headers:{cookie:'nocode_session='+reader}}));
  assert.deepEqual((await restrictedSearch.json()).options,[]);
  assert.equal((await send({title:'Ref excluded',inbox_id:1})).status,422);
  const allowedRef=await send({title:'Ref allowed',inbox_id:3});
  assert.equal(allowedRef.status,201);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:(await allowedRef.json()).id}]});
  await database.execute({kind:'update',table:'_columns',filters:refChoiceFilter,values:{valid_if:''}});
  const listChoiceFilter=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'inbox_ids'}];
  await database.execute({kind:'update',table:'_columns',filters:listChoiceFilter,values:{valid_if:'IF([inbox_id] = 3, LIST("3"), LIST("1"))'}});
  const restrictedListForm=await (await send()).json();
  assert.deepEqual(restrictedListForm.fields[2].options,[{id:1,label:'First'}]);
  assert.deepEqual(restrictedListForm.fields[2].refDeps,['inbox_id']);
  const postRef=(ref,body,q='',cursor,token=reader,extraHeaders={})=>{
    const params=new URLSearchParams({view:'request_form',ref,q});
    if(cursor!==undefined)params.set('cursor',cursor);
    return form(new Request('https://builder.example.test/api/runtime/form?'+params,{
      method:'POST',headers:{cookie:'nocode_session='+token,...extraHeaders},body:JSON.stringify(body),
    }));
  };
  const liveList=await postRef('inbox_ids',{inbox_id:3,email:'not-an-email'});
  assert.equal(liveList.status,200);
  assert.deepEqual((await liveList.json()).options,[{id:3,label:'Second'}]);
  assert.equal((await postRef('inbox_ids',{inbox_id:2})).status,403);
  assert.equal((await postRef('inbox_ids',{inbox_id:3},'',undefined,reader,{origin:'https://outside.example.test'})).status,403);
  assert.equal((await send({title:'List excluded',inbox_id:3,inbox_ids:[1]})).status,422);
  const allowedList=await send({title:'List allowed',inbox_id:3,inbox_ids:[3]});
  assert.equal(allowedList.status,201);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:(await allowedList.json()).id}]});
  await database.execute({kind:'update',table:'_columns',filters:listChoiceFilter,values:{valid_if:''}});
  const priorityFilter=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'priority'}];
  await database.execute({kind:'update',table:'_columns',filters:priorityFilter,values:{valid_if:'LIST("ด่วน")'}});
  assert.equal((await send({title:'Denied choice',inbox_id:1,priority:'ปกติ'})).status,422);
  const dynamicPass=await send({title:'Dynamic choice',inbox_id:1,priority:'ด่วน'});
  assert.equal(dynamicPass.status,201);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:(await dynamicPass.json()).id}]});
  await database.execute({kind:'update',table:'_columns',filters:priorityFilter,values:{valid_if:''}});
  const hiddenTitle=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'title'}];
  await database.execute({kind:'update',table:'_columns',filters:hiddenTitle,values:{show_if:'FALSE'}});
  assert.equal((await send({inbox_id:1})).status,422);
  await database.execute({kind:'update',table:'_columns',filters:hiddenTitle,values:{show_if:'COUNT(unknown[id]) > 0'}});
  assert.equal((await send({title:'Denied visibility',inbox_id:1})).status,403);
  await database.execute({kind:'update',table:'_columns',filters:hiddenTitle,values:{show_if:''}});
  const defaultFilter=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'quantity'}];
  await database.execute({kind:'update',table:'_columns',filters:defaultFilter,values:{default_expr:'IF([inbox_id] = 1, 7, 5)'}});
  assert.equal((await (await send()).json()).fields.find(field=>field.name==='quantity').value,'5');
  const defaultInsert=await send({title:'Default test',inbox_id:1});
  assert.equal(defaultInsert.status,201);
  const defaultId=(await defaultInsert.json()).id;
  const defaultRow=await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:defaultId}],limit:1});
  assert.equal(Number(defaultRow.rows[0].quantity),7);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:defaultId}]});
  const blankDefault=await send({title:'Blank is explicit',inbox_id:1,quantity:''});
  assert.equal(blankDefault.status,201);
  const blankId=(await blankDefault.json()).id;
  assert.equal((await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:blankId}],limit:1})).rows[0].quantity,null);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:blankId}]});
  await database.execute({kind:'update',table:'_columns',filters:defaultFilter,values:{default_expr:'[quantity]'}});
  assert.equal((await send()).status,409);
  await database.execute({kind:'update',table:'_columns',filters:defaultFilter,values:{default_expr:''}});
  await database.execute({kind:'update',table:'_columns',filters:defaultFilter,values:{default_expr:'7',editable_if:'[inbox_id] = 3'}});
  assert.equal((await send({title:'Forged locked value',inbox_id:1,quantity:99})).status,403);
  const lockedDefault=await send({title:'Locked default',inbox_id:1});
  assert.equal(lockedDefault.status,201);
  const lockedId=(await lockedDefault.json()).id;
  assert.equal(Number((await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:lockedId}],limit:1})).rows[0].quantity),7);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:lockedId}]});
  const unlockedDefault=await send({title:'Editable initial value',inbox_id:3,quantity:99});
  assert.equal(unlockedDefault.status,201);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:(await unlockedDefault.json()).id}]});
  await database.execute({kind:'update',table:'_columns',filters:defaultFilter,values:{default_expr:'',editable_if:''}});
  const weightFilter=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'weight'}];
  const {calculateInsertRow}=require('../.test-build/columns');
  const parityColumns=[{name:'quantity',label:'Quantity',type:'number',default_expr:'7',editable_if:'[weight] = 1'},
    {name:'weight',label:'Weight',type:'decimal',default_expr:'1',editable_if:'FALSE'}];
  for(const column of parityColumns)await database.execute({kind:'update',table:'_columns',filters:column.name==='quantity'?defaultFilter:weightFilter,values:{default_expr:column.default_expr,editable_if:column.editable_if}});
  for(const supplied of [{},{quantity:11},{quantity:7,weight:1}]){
    const expected=calculateInsertRow(parityColumns,supplied);
    const response=await send({title:'Parity insert',inbox_id:1,...supplied});
    assert.equal(response.status,201);
    const parityId=(await response.json()).id;
    const actual=(await database.execute({kind:'select',table:'t_requests',columns:['quantity','weight'],filters:[{column:'id',operator:'eq',value:parityId}],limit:1})).rows[0];
    assert.equal(Number(actual.quantity),Number(expected.quantity));assert.equal(Number(actual.weight),Number(expected.weight));
    await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:parityId}]});
  }
  assert.throws(()=>calculateInsertRow(parityColumns,{weight:2,quantity:99}));
  assert.equal((await send({title:'Parity rejected',inbox_id:1,weight:2,quantity:99})).status,403);
  for(const filters of [defaultFilter,weightFilter])await database.execute({kind:'update',table:'_columns',filters,values:{default_expr:'',editable_if:''}});
  const quantityRule=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'quantity'}];
  await database.execute({kind:'update',table:'_columns',filters:quantityRule,values:{required_if:'[inbox_id].[title] = "First"'}});
  assert.equal((await send({title:'Required quantity',inbox_id:1})).status,422);
  const requiredPass=await send({title:'Required zero',inbox_id:1,quantity:0});
  assert.equal(requiredPass.status,201);
  const requiredId=(await requiredPass.json()).id;
  const requiredEdit=await form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+requiredId,{headers:{cookie:'nocode_session='+reader}}));
  const requiredVersion=(await requiredEdit.json()).version;
  const updateRequired=await form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+requiredId,{method:'POST',headers:{cookie:'nocode_session='+reader},body:JSON.stringify({title:'Still required',inbox_id:1,__version:requiredVersion})}));
  assert.equal(updateRequired.status,422);
  const storedRequired=await database.execute({kind:'select',table:'t_requests',columns:['quantity'],filters:[{column:'id',operator:'eq',value:requiredId}],limit:1});
  assert.equal(Number(storedRequired.rows[0].quantity),0);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:requiredId}]});
  const optionalPass=await send({title:'Optional quantity',inbox_id:3});
  assert.equal(optionalPass.status,201);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:(await optionalPass.json()).id}]});
  await database.execute({kind:'update',table:'_columns',filters:quantityRule,values:{required_if:'COUNT(unknown[id]) > 0'}});
  assert.equal((await send({title:'Denied condition',inbox_id:1})).status,403);
  await database.execute({kind:'update',table:'_columns',filters:quantityRule,values:{required_if:''}});
  const titleRule=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'title'}];
  await database.execute({kind:'update',table:'_columns',filters:titleRule,values:{valid_if:'[_THIS] = [inbox_id].[title]',invalid_value_error:'ชื่อไม่ตรงกับรายการอ้างอิง'}});
  const deniedRule=await send({title:'Wrong',inbox_id:1});
  assert.equal(deniedRule.status,422);
  assert.equal((await deniedRule.json()).error,'ชื่อไม่ตรงกับรายการอ้างอิง');
  const rulePass=await send({title:'First',inbox_id:1});
  assert.equal(rulePass.status,201);
  const createdRule=await rulePass.json();
  const ruleForm=await form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+createdRule.id,{headers:{cookie:'nocode_session='+reader}}));
  const version=(await ruleForm.json()).version;
  const invalidEdit=await form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+createdRule.id,{method:'POST',headers:{cookie:'nocode_session='+reader},body:JSON.stringify({title:'Wrong',inbox_id:1,__version:version})}));
  assert.equal(invalidEdit.status,422);
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:createdRule.id}]});
  await database.execute({kind:'update',table:'_columns',filters:titleRule,values:{valid_if:'COUNT(unknown[id]) > 0'}});
  assert.equal((await send({title:'First',inbox_id:1})).status,403);
  await database.execute({kind:'update',table:'_columns',filters:titleRule,values:{valid_if:'',invalid_value_error:''}});
  assert.deepEqual(fields.fields[1].options,[{id:1,label:'First'},{id:3,label:'Second'}]);
  assert.equal((await send({title:'No selection'})).status,422);
  assert.equal((await send({title:'Hidden ref',inbox_id:2})).status,403);
  assert.equal((await send({title:'Hidden list',inbox_id:1,inbox_ids:[1,2]})).status,403);
  assert.equal((await send({title:'Invalid list',inbox_id:1,inbox_ids:['01']})).status,422);
  assert.equal((await send({title:'Oversized list',inbox_id:1,inbox_ids:Array(101).fill(1)})).status,422);
  assert.equal((await send({title:'Blocked',inbox_id:1})).status,403);
  assert.equal((await send({title:'Extra field',inbox_id:1,id:3})).status,400);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),0);
  for(const invalid of [{quantity:'NaN'},{weight:'Infinity'},{due_date:'2026-02-30'},{due_time:'24:00'},{approved:'false'},
    {meeting_at:'2028-02-30T13:00Z'},{phone:'08abc'},{email:'name@invalid'},
    {website:'javascript:alert(1)'},{website:'https://user:password@example.com/'},{priority:'ไม่ได้กำหนด'},{tags:['ไม่มี']},{tags:[1]}]){
    assert.equal((await send({title:'Invalid field',inbox_id:1,...invalid})).status,422);
  }
  assert.equal((await send({title:'Valid request',inbox_id:'3',inbox_ids:[3,'1',3],
    quantity:'0',weight:'-1.25',due_date:'2028-02-29',due_time:'01:02',approved:false,
    meeting_at:'2028-02-29T20:15:21.123Z',phone:'012-345-6789',email:'Name@Example.COM',website:'https://EXAMPLE.COM',priority:'ด่วน',tags:['ติดตาม','ทั่วไป','ติดตาม']})).status,201);
  const created=(await database.execute({kind:'select',table:'t_requests',columns:['title','inbox_id'],limit:5})).rows;
  assert.equal(created[0].title,'Valid request');
  assert.equal(Number(created[0].inbox_id),3);
  const read=createSystemTableHttp(database);
  const get=(token,qs='',extraHeaders={})=>read(new Request('https://builder.example.test/api/runtime/table?view=inbox_view'+qs,{
    headers:{...(token?{cookie:'nocode_session='+token+'; nocode_app=default'}:{}),...extraHeaders},
  }));
  const first=await get(reader,'&page_size=1');
  assert.equal(first.status,200,await first.clone().text());
  const firstPage=await first.json();
  assert.equal(first.headers.get('x-nocode-app'),'default');
  assert.deepEqual(firstPage.columns,[{name:'title',label:'Title',type:'text'}]);
  assert.deepEqual(firstPage.rows,[{id:1,title:'First'}]);
  assert.equal(firstPage.total,2);
  assert.equal(firstPage.pages,2);
  const second=await (await get(reader,'&page_size=1&page=9')).json();
  assert.equal(second.page,2);
  assert.deepEqual(second.rows,[{id:3,title:'Second'}]);
  const unfiltered=await (await get(owner)).json();
  assert.equal(unfiltered.total,5);
  assert.equal(unfiltered.rows[4].id,'9007199254740993');
  assert.equal((await get('', '')).status,401);
  assert.equal((await get(reader,'&filter=none')).status,409);
  assert.equal((await get(reader,'&page_size=1000')).status,400);
  assert.equal((await get(reader,'',{'x-nocode-app':'a_'+'3'.repeat(24)})).status,409);
  assert.equal((await get(owner,'',{'x-nocode-workspace':'draft'})).status,409);

  const search=(q,token=reader,cursor,ref='inbox_id')=>{
    const params=new URLSearchParams({view:'request_form',ref,q});
    if(cursor!==undefined)params.set('cursor',cursor);
    return form(new Request('https://builder.example.test/api/runtime/form?'+params,{headers:{cookie:'nocode_session='+token}}));
  };
  assert.deepEqual(await (await search(' seconD ')).json(),{options:[{id:3,label:'Second'}],cursor:null});
  assert.deepEqual(await (await search('3')).json(),{options:[{id:3,label:'Second'}],cursor:null});
  assert.deepEqual(await (await search('HIDDEN')).json(),{options:[],cursor:null});
  assert.equal((await (await search('HIDDEN',owner)).json()).options.length,2);
  assert.equal((await search('',reader,undefined,'title')).status,400);
  assert.equal((await search('',reader,'123')).status,400);
  for(let start=0;start<2100;start+=300){
    const rows=Array.from({length:300},(_,i)=>[start+i+100,'Batch '+(start+i),start+i<200?2:1]);
    await database.execute({kind:'insertMany',table:'t_inbox',columns:['id','title','assigned'],rows});
  }
  await database.execute({kind:'insert',table:'t_inbox',values:{id:3000,title:'ทดสอบ 100%_ตรง',assigned:1}});
  assert.deepEqual(await (await search('%_')).json(),{options:[{id:3000,label:'ทดสอบ 100%_ตรง'}],cursor:null});
  const largeForm=await send();
  assert.equal(largeForm.status,200);
  const initialRef=(await largeForm.json()).fields[1];
  assert.deepEqual(initialRef.options,fields.fields[1].options);
  const initialMore=await (await search('',reader,initialRef.cursor)).json();
  assert.equal(initialMore.options[0].id,300);
  const firstRef=await (await search('Batch')).json();
  assert.deepEqual(firstRef.options,[]);
  assert.equal(typeof firstRef.cursor,'string');
  assert.equal((await search('Batch',owner,firstRef.cursor)).status,400);
  assert.equal((await search('different',reader,firstRef.cursor)).status,400);
  assert.equal((await search('Batch',reader,'X'+firstRef.cursor)).status,400);
  const next=await (await search('Batch',reader,firstRef.cursor)).json();
  assert.deepEqual(next.options.map(option=>option.id),Array.from({length:20},(_,i)=>300+i));
  assert.equal((await (await search('Batch',reader,next.cursor)).json()).options[0].id,320);
  await database.execute({kind:'update',table:'_columns',filters:listChoiceFilter,values:{valid_if:'IF([priority] = "ด่วน", SELECT(inbox[id], [id] >= 300), SELECT(inbox[id], [id] >= 310))'}});
  const depPage1=await (await postRef('inbox_ids',{priority:'ด่วน'},'Batch')).json();
  assert.deepEqual(depPage1.options,[]);
  assert.equal(typeof depPage1.cursor,'string');
  assert.equal((await postRef('inbox_ids',{priority:'ปกติ'},'Batch',depPage1.cursor)).status,400);
  const depPage2=await (await postRef('inbox_ids',{priority:'ด่วน'},'Batch',depPage1.cursor)).json();
  assert.equal(depPage2.options[0].id,300);
  const altPage1=await (await postRef('inbox_ids',{priority:'ปกติ'},'Batch')).json();
  const altPage2=await (await postRef('inbox_ids',{priority:'ปกติ'},'Batch',altPage1.cursor)).json();
  assert.equal(altPage2.options[0].id,310);
  await database.execute({kind:'update',table:'_columns',filters:listChoiceFilter,values:{valid_if:''}});

  const edit=(id,body,token=reader,tail='')=>form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+id+tail,{
    method:body===undefined?'GET':'POST',headers:{cookie:'nocode_session='+token},body:body===undefined?undefined:JSON.stringify(body),
  }));
  const requestId=(await database.execute({kind:'select',table:'t_requests',columns:['id'],limit:1})).rows[0].id;
  const editResponse=await edit(requestId);
  assert.equal(editResponse.status,200);
  const prefilled=await editResponse.json();
  assert.deepEqual(prefilled.fields.map(field=>field.value),['Valid request','3','["3","1"]','0','-1.25','2028-02-29','01:02:00','0',
    '2028-03-01T03:15:21.123+07:00','0123456789','Name@example.com','https://example.com/','ด่วน','["ติดตาม","ทั่วไป"]']);
  assert.deepEqual(prefilled.fields.at(-1).selectedChoices,['ติดตาม','ทั่วไป']);
  const titleEditRule=[{column:'table_name',operator:'eq',value:'requests'},{column:'name',operator:'eq',value:'title'}];
  const editWith=(title,inbox_id)=>form(new Request('https://builder.example.test/api/runtime/form?view=request_form&id='+requestId,{
    method:'POST',headers:{cookie:'nocode_session='+reader},body:JSON.stringify({...Object.fromEntries(prefilled.fields.map(field=>[field.name,field.value])),title,inbox_id,__version:prefilled.version}),
  }));
  await database.execute({kind:'update',table:'_columns',filters:titleEditRule,values:{editable_if:'[inbox_id] = 1'}});
  assert.equal((await editWith('Cannot unlock by changing Ref',1)).status,403);
  await database.execute({kind:'update',table:'_columns',filters:titleEditRule,values:{editable_if:'[inbox_id] = 3'}});
  assert.equal((await editWith('Cannot lock while editing',1)).status,403);
  await database.execute({kind:'update',table:'_columns',filters:titleEditRule,values:{editable_if:'FALSE'}});
  assert.equal((await editWith('Valid request',3)).status,200);
  await database.execute({kind:'update',table:'_columns',filters:titleEditRule,values:{editable_if:''}});
  assert.deepEqual(prefilled.fields[2].selectedIds,[3,1]);
  assert.deepEqual(prefilled.fields[2].options.slice(0,2).map(option=>option.id),[3,1]);
  assert.deepEqual((await (await search('second',reader,undefined,'inbox_ids')).json()).options,[{id:3,label:'Second'}]);
  assert.equal(typeof prefilled.version,'string');
  assert.equal((await edit('9007199254740993')).status,400);
  assert.equal((await edit(999)).status,404);
  const changes={title:'Blocked',inbox_id:1,__version:prefilled.version};
  assert.equal((await edit(requestId,{title:'No revision',inbox_id:1})).status,409);
  assert.equal((await edit(requestId,changes,owner)).status,409);
  assert.equal((await edit(requestId,{...changes,inbox_id:2})).status,403);
  assert.equal((await edit(requestId,{...changes,inbox_id:null})).status,422);
  assert.equal((await edit(requestId,{...changes,title:'Private'})).status,403);
  assert.equal((await edit(requestId,{...changes,title:'Locked'})).status,403);
  assert.equal((await (await edit(requestId)).json()).fields[0].value,'Valid request');
  const competing=await Promise.all([edit(requestId,changes),edit(requestId,{...changes,inbox_id:3})]);
  assert.deepEqual(competing.map(response=>response.status).sort(),[200,409]);
  assert.equal((await edit(requestId,changes)).status,409);
  assert.equal((await (await edit(requestId)).json()).fields[0].value,'Blocked');
  assert.deepEqual((await (await edit(requestId)).json()).fields[2].selectedIds,[]);
  assert.deepEqual((await (await edit(requestId)).json()).fields.at(-1).selectedChoices,[]);
  await database.execute({kind:'update',table:'_role_tables',filters:[{column:'table_name',operator:'eq',value:'requests'}],values:{can_create:0}});
  assert.equal((await send()).status,403);
  assert.equal((await edit(requestId)).status,200);
  assert.equal((await edit(requestId,undefined,reader,'&ref=inbox_id&q=Second')).status,200);
  await database.execute({kind:'update',table:'_role_tables',filters:[{column:'table_name',operator:'eq',value:'requests'}],values:{can_create:1,can_update:0}});
  assert.equal((await edit(requestId)).status,403);
  assert.equal((await edit(requestId,undefined,reader,'&ref=inbox_id&q=Second')).status,403);
  await database.execute({kind:'update',table:'_role_tables',filters:[{column:'table_name',operator:'eq',value:'requests'}],values:{can_update:1}});
  const partCols=[
    {name:'request_id',label:'Request',type:'ref',ref_table:'requests',is_part_of:1,related_required:1},
    {name:'item_name',label:'รายการ',type:'text',required:1},
    {name:'amount',label:'จำนวนเงิน',type:'number'},
  ];
  await createManagedSchema(database,[{name:'request_parts',columns:partCols}],['requests']);
  await database.execute({kind:'insert',table:'_tables',values:{name:'request_parts',label:'Request parts'}});
  for(const col of partCols)await database.execute({kind:'insert',table:'_columns',values:{table_name:'request_parts',...col}});
  await database.execute({kind:'insert',table:'_role_tables',values:{role_name:'reader',table_name:'request_parts',can_read:1,can_create:1,can_update:1,can_delete:1}});
  assert.equal((await send({title:'Missing child',inbox_id:1})).status,422);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),1);
  const partLinkFilter=[{column:'table_name',operator:'eq',value:'request_parts'},{column:'name',operator:'eq',value:'request_id'}];
  await database.execute({kind:'update',table:'_columns',filters:partLinkFilter,values:{part_valid_if:'SUM([Related_request_parts][amount]) <= 100',part_invalid_value_error:'ยอดรวมรายการลูกเกิน 100'}});
  const overBudget=await send({title:'Over budget',inbox_id:1,__children:[{table:'request_parts',column:'request_id',records:[{values:{item_name:'A',amount:60}},{values:{item_name:'B',amount:50}}]}]});
  assert.equal(overBudget.status,422);
  assert.equal((await overBudget.json()).error,'ยอดรวมรายการลูกเกิน 100');
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_requests'})).rows[0].count),1);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_request_parts'})).rows[0].count),0);
  const withChildren=await send({title:'With children',inbox_id:1,priority:'ด่วน',__children:[{table:'request_parts',column:'request_id',records:[{values:{item_name:'A',amount:60}},{values:{item_name:'B',amount:40}}]}]});
  assert.equal(withChildren.status,201);
  const parentWithChildrenId=Number((await withChildren.json()).id);
  const savedParts=(await database.execute({kind:'select',table:'t_request_parts',columns:['id','item_name','amount'],filters:[{column:'request_id',operator:'eq',value:parentWithChildrenId}],order:[{column:'id'}],limit:10})).rows;
  assert.deepEqual(savedParts.map(row=>[row.item_name,Number(row.amount)]),[['A',60],['B',40]]);
  await database.execute({kind:'update',table:'_columns',filters:partLinkFilter,values:{part_add_if:'[priority] <> "ปกติ"'}});
  assert.equal((await send({title:'Add blocked',inbox_id:1,priority:'ปกติ',__children:[{table:'request_parts',column:'request_id',records:[{values:{item_name:'C',amount:10}}]}]})).status,422);
  await database.execute({kind:'update',table:'_columns',filters:partLinkFilter,values:{part_add_if:'',part_show_if:'[priority] <> "ปกติ"'}});
  assert.equal((await send({title:'Show blocked',inbox_id:1,priority:'ปกติ',__children:[{table:'request_parts',column:'request_id',records:[{values:{item_name:'C',amount:10}}]}]})).status,422);
  await database.execute({kind:'update',table:'_columns',filters:partLinkFilter,values:{part_show_if:''}});
  const parentFormVersion=(await (await edit(parentWithChildrenId)).json()).version;
  const foreignPart=(await database.execute({kind:'insert',table:'t_request_parts',values:{request_id:requestId,item_name:'Foreign',amount:5},returning:['id']})).rows[0].id;
  assert.equal((await edit(parentWithChildrenId,{title:'Wrong child owner',inbox_id:1,priority:'ด่วน',__version:parentFormVersion,__children:[{table:'request_parts',column:'request_id',records:[{id:Number(foreignPart),values:{item_name:'Hijack',amount:1}}]}]})).status,403);
  const mixedUpdate=await edit(parentWithChildrenId,{title:'Updated parent',inbox_id:1,priority:'ด่วน',__version:parentFormVersion,__children:[{table:'request_parts',column:'request_id',records:[
    {id:Number(savedParts[0].id),values:{item_name:'A2',amount:30}},
    {id:Number(savedParts[1].id),deleted:true},
    {values:{item_name:'C',amount:25}},
  ]}]});
  assert.equal(mixedUpdate.status,200);
  const updatedParts=(await database.execute({kind:'select',table:'t_request_parts',columns:['item_name','amount'],filters:[{column:'request_id',operator:'eq',value:parentWithChildrenId}],order:[{column:'id'}],limit:10})).rows;
  assert.deepEqual(updatedParts.map(row=>[row.item_name,Number(row.amount)]),[['A2',30],['C',25]]);
  await database.execute({kind:'update',table:'_role_tables',filters:[{column:'table_name',operator:'eq',value:'request_parts'}],values:{can_create:0}});
  assert.equal((await send({title:'No child perm',inbox_id:1,__children:[{table:'request_parts',column:'request_id',records:[{values:{item_name:'Denied',amount:1}}]}]})).status,403);
  await database.execute({kind:'delete',table:'t_request_parts',filters:[{column:'id',operator:'gt',value:0}]});
  await database.execute({kind:'delete',table:'t_requests',filters:[{column:'id',operator:'eq',value:parentWithChildrenId}]});
  await database.execute({kind:'delete',table:'_role_tables',filters:[{column:'table_name',operator:'eq',value:'request_parts'}]});
  await database.execute({kind:'delete',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'request_parts'}]});
  await database.execute({kind:'delete',table:'_tables',filters:[{column:'name',operator:'eq',value:'request_parts'}]});
  for(const [title,inbox_id] of [['Private',1],['Locked',1],['Hidden reference',2],['Later reference',350]]){
    const result=await database.execute({kind:'insert',table:'t_requests',values:{title,inbox_id},returning:['id']});
    const id=result.rows[0].id;
    const resultEdit=await edit(id);
    if(title==='Later reference'){
      assert.equal(resultEdit.status,200);
      const ref=(await resultEdit.json()).fields[1];
      assert.equal(ref.value,'350');
      assert.equal(ref.options.filter(option=>option.id===350).length,1);
    }else{
      assert.equal(resultEdit.status,title==='Hidden reference'?409:404);
      assert.equal((await resultEdit.json()).fields,undefined);
    }
  }
  const removeRequests=createSystemTableHttp(database,'requests_view');
  const removeInbox=createSystemTableHttp(database,'inbox_view');
  const remove=(id,{confirm,token=reader,view='requests_view',origin,handler=removeRequests}={})=>handler(new Request(
    'https://builder.example.test/api/runtime/table?view='+view+'&intent=delete&id='+id,{
      method:confirm===undefined?'GET':'POST',
      headers:{cookie:'nocode_session='+token,...(confirm===undefined?{}:{'x-nocode-row-version':confirm}),...(origin?{origin}:{})},
    },
  ));
  const requests=(await database.execute({kind:'select',table:'t_requests',columns:['id','title','inbox_id'],limit:20})).rows;
  const idFor=title=>requests.find(row=>row.title===title).id;
  assert.equal((await remove(idFor('Private'))).status,404);
  assert.equal((await remove(idFor('Locked'))).status,404);
  assert.equal((await remove(requestId,{handler:read})).status,409);
  assert.equal((await remove(requestId,{handler:read,confirm:'invalid'})).status,405);
  assert.equal((await remove(requestId,{confirm:'invalid'})).status,409);
  assert.equal((await remove(requests.find(row=>row.title==='Blocked').inbox_id,{token:owner,view:'inbox_view',handler:removeInbox})).status,409);
  const confirmation=await remove(requestId);
  assert.equal(confirmation.status,200);
  const proof=(await confirmation.json()).version;
  assert.equal(typeof proof,'string');
  assert.equal((await remove(requestId,{confirm:proof,origin:'https://outside.example.test'})).status,403);
  assert.equal((await remove(idFor('Later reference'),{confirm:proof})).status,409);
  assert.equal((await remove(requestId,{confirm:proof,token:owner})).status,409);
  const requestFilter=[{column:'id',operator:'eq',value:requestId}];
  const requestRights=[{column:'table_name',operator:'eq',value:'requests'}];
  await database.execute({kind:'update',table:'_role_tables',filters:requestRights,values:{can_delete:0}});
  assert.equal((await remove(requestId,{confirm:proof})).status,403);
  await database.execute({kind:'update',table:'_role_tables',filters:requestRights,values:{can_delete:1}});
  await database.execute({kind:'update',table:'t_requests',filters:requestFilter,values:{title:'Newer request'}});
  assert.equal((await remove(requestId,{confirm:proof})).status,409);
  const fresh=(await (await remove(requestId)).json()).version;
  const concurrentDeletes=await Promise.all([remove(requestId,{confirm:fresh}),remove(requestId,{confirm:fresh})]);
  assert.deepEqual(concurrentDeletes.map(response=>response.status).sort(),[200,404]);
  assert.equal((await remove(requestId)).status,404);

  await seedCascadeTables(database);
  const insertId=async(table,values)=>(await database.execute({kind:'insert',table,values,returning:['id']})).rows[0].id;
  const parent=await insertId('t_requests',{title:'Cascade parent',inbox_id:1});
  const part=await insertId('t_cascade_parts',{request_id:parent,also_request:parent,request_ids:JSON.stringify([String(parent)]),title:'Part'});
  const note=await insertId('t_cascade_notes',{part_id:part,title:'Note'});
  const survivor=await insertId('t_cascade_parts',{title:'Unrelated'});
  const count=async(table,id)=>Number((await database.execute({kind:'countRows',table,filters:[{column:'id',operator:'eq',value:id}]})).rows[0].count);
  const cascadeOptions={token:owner};
  assert.equal((await remove(parent)).status,403);
  for(const table_name of ['cascade_parts','cascade_notes']){
    await database.execute({kind:'insert',table:'_role_tables',values:{role_name:'reader',table_name,can_read:1,can_delete:1}});
  }
  const normalCascade=(await (await remove(parent)).json());
  assert.equal(normalCascade.childCount,2);
  await database.execute({kind:'insert',table:'_role_row_rules',values:{role_name:'reader',table_name:'cascade_notes',operation:'delete',expression:'FALSE'}});
  assert.equal((await remove(parent,{confirm:normalCascade.version})).status,403);
  for(const [table,id] of [['t_requests',parent],['t_cascade_parts',part],['t_cascade_notes',note]])assert.equal(await count(table,id),1);
  const oldCascade=(await (await remove(parent,cascadeOptions)).json()).version;
  await database.execute({kind:'update',table:'t_cascade_notes',filters:[{column:'id',operator:'eq',value:note}],values:{title:'Changed'}});
  assert.equal((await remove(parent,{...cascadeOptions,confirm:oldCascade})).status,409);
  const oldMembership=(await (await remove(parent,cascadeOptions)).json()).version;
  const extra=await insertId('t_cascade_parts',{request_id:parent,title:'New part'});
  assert.equal((await remove(parent,{...cascadeOptions,confirm:oldMembership})).status,409);

  await database.execute({kind:'update',table:'t_cascade_parts',filters:[{column:'id',operator:'eq',value:part}],values:{peer_id:extra}});
  await database.execute({kind:'update',table:'t_cascade_parts',filters:[{column:'id',operator:'eq',value:extra}],values:{peer_id:part}});
  assert.equal((await remove(parent,cascadeOptions)).status,409);
  await database.execute({kind:'update',table:'t_cascade_parts',filters:[{column:'request_id',operator:'eq',value:parent}],values:{peer_id:null}});

  // A native FK added without metadata blocks the final parent delete after its children have been deleted in the transaction.
  await createManagedSchema(database,[{name:'native_blocker',columns:[{name:'request_id',label:'Request',type:'ref',ref_table:'requests'}]}],['requests']);
  const blocker=await insertId('t_native_blocker',{request_id:parent});
  const currentCascade=await (await remove(parent,cascadeOptions)).json();
  assert.equal(currentCascade.childCount,3);
  assert.equal((await remove(parent,{...cascadeOptions,confirm:currentCascade.version})).status,409);
  for(const [table,id] of [['t_requests',parent],['t_cascade_parts',part],['t_cascade_parts',extra],['t_cascade_notes',note]])assert.equal(await count(table,id),1);
  await database.execute({kind:'delete',table:'t_native_blocker',filters:[{column:'id',operator:'eq',value:blocker}]});
  const cascaded=await remove(parent,{...cascadeOptions,confirm:currentCascade.version});
  assert.equal(cascaded.status,200);
  assert.equal((await cascaded.json()).childCount,3);
  for(const [table,id] of [['t_requests',parent],['t_cascade_parts',part],['t_cascade_parts',extra],['t_cascade_notes',note]])assert.equal(await count(table,id),0);
  assert.equal(await count('t_cascade_parts',survivor),1);

  const capped=await insertId('t_requests',{title:'Over row limit',inbox_id:1});
  await database.execute({kind:'insertMany',table:'t_cascade_parts',columns:['request_id'],rows:Array.from({length:200},()=>[capped])});
  assert.equal((await remove(capped,cascadeOptions)).status,409);
  assert.equal(await count('t_requests',capped),1);
  const deep=await insertId('t_requests',{title:'Over depth limit',inbox_id:1});
  let peer=await insertId('t_cascade_parts',{request_id:deep});
  for(let depth=2;depth<=17;depth++)peer=await insertId('t_cascade_parts',{peer_id:peer});
  assert.equal((await remove(deep,cascadeOptions)).status,409);
  assert.equal(await count('t_cascade_parts',peer),1);

  // A physical foreign key still protects the row if schema metadata omits the Ref.
  await database.execute({kind:'delete',table:'_columns',filters:[...requestRights,{column:'name',operator:'eq',value:'inbox_id'}]});
  const liveInbox=await remove(350,{token:owner,view:'inbox_view',handler:removeInbox});
  assert.equal(liveInbox.status,200);
  assert.equal((await remove(350,{confirm:(await liveInbox.json()).version,token:owner,view:'inbox_view',handler:removeInbox})).status,409);
  assert.equal((await remove(350,{token:owner,view:'inbox_view',handler:removeInbox})).status,200);
  await seedListSource(database,'inbox');
  const listOptions={token:owner,view:'inbox_view',handler:removeInbox};
  await database.execute({kind:'insert',table:'t_list_source',values:{target_ids:'["3490",true]'}});
  await database.execute({kind:'insert',table:'t_list_source',values:{target_ids:null}});
  const initial349=await remove(349,listOptions);
  assert.equal(initial349.status,200);
  const listVersion=(await initial349.json()).version;
  const sourceId=await insertId('t_list_source',{target_ids:'[349,"348"]'});
  const sourceFilter=[{column:'id',operator:'eq',value:sourceId}];
  for(const targetId of [348,349]){
    const referenced=await remove(targetId,listOptions);
    assert.equal(referenced.status,409);
    assert.equal((await referenced.json()).description,undefined);
  }
  assert.equal((await remove(349,{...listOptions,confirm:listVersion})).status,409);
  assert.equal(await count('t_inbox',349),1);
  for(const invalid of ['[invalid','{"id":349}','"349"']){
    await database.execute({kind:'update',table:'t_list_source',filters:sourceFilter,values:{target_ids:invalid}});
    assert.equal((await remove(349,listOptions)).status,409);
  }
  await database.execute({kind:'update',table:'t_list_source',filters:sourceFilter,values:{target_ids:'[]'}});
  if(waitForListLock){
    let started,commit;
    const ready=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>commit=resolve);
    const writer=database.transaction(async session=>{
      await session.execute({kind:'update',table:'t_list_source',filters:sourceFilter,values:{target_ids:'[349]'}});
      started();
      await gate;
    });
    await Promise.race([ready,writer]);
    const deletion=remove(349,{...listOptions,confirm:listVersion});
    let observed;
    try{observed=await waitForListLock();}
    finally{commit();}
    await writer;
    assert.equal((await deletion).status,409);
    assert.equal(observed,true);
    assert.equal(await count('t_inbox',349),1);
    await database.execute({kind:'update',table:'t_list_source',filters:sourceFilter,values:{target_ids:'[]'}});
  }
  assert.equal((await remove(349,{...listOptions,confirm:listVersion})).status,200);
  assert.equal(await count('t_inbox',349),0);
  assert.equal(await count('t_inbox',348),1);
  assert.equal(await count('t_list_source',sourceId),1);

  const viewFilter=[{column:'name',operator:'eq',value:'inbox_view'}];
  await database.execute({kind:'insert',table:'_columns',values:{table_name:'inbox',name:'display_tag',label:'Tag',type:'text',is_virtual:1,virtual_expr:'[title] & " #" & [id]'}});
  await database.execute({kind:'insert',table:'_slices',values:{name:'only_second',label:'Only second',table_name:'inbox',filter_expr:'[display_tag] = "Second #3"',columns_json:'["title","display_tag"]'}});
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{columns_json:'["title","display_tag"]',sort_column:'display_tag',sort_dir:'desc'}});
  const virtualPage=await (await get(reader,'&q=' + encodeURIComponent('#3000'))).json();
  assert.equal(virtualPage.total,1);
  assert.deepEqual(virtualPage.rows,[{id:3000,title:'ทดสอบ 100%_ตรง',display_tag:'ทดสอบ 100%_ตรง #3000'}]);
  assert.equal((await get(reader,'&q=' + 'a'.repeat(121))).status,400);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{slice_name:'only_second'}});
  const slicePage=await (await get(reader)).json();
  assert.equal(slicePage.total,1);
  assert.deepEqual(slicePage.rows,[{id:3,title:'Second',display_tag:'Second #3'}]);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{show_if:'FALSE'}});
  assert.equal((await get(reader)).status,403);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{show_if:'TRUE',slice_name:null,columns_json:'["title"]',sort_column:'id',sort_dir:'asc'}});
  assert.equal((await get(reader)).status,200);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{show_if:''}});
  await database.execute({kind:'delete',table:'_slices',filters:[{column:'name',operator:'eq',value:'only_second'}]});
  await database.execute({kind:'delete',table:'_columns',filters:[{column:'table_name',operator:'eq',value:'inbox'},{column:'name',operator:'eq',value:'display_tag'}]});
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{display_json:'{"group_by":[{"column":"assigned","direction":"asc"},{"column":"title","direction":"desc"}]}'}});
  const grouped=await (await get(owner,'&q=First')).json();
  assert.equal(grouped.total,1);
  assert.equal(grouped.groups.length,1);
  assert.equal(grouped.groups[0].column,'assigned');
  assert.equal(grouped.groups[0].count,1);
  assert.equal(grouped.groups[0].children[0].label,'First');
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{display_json:'{"group_by":[{"column":"missing_col","direction":"asc"}]}'}});
  assert.equal((await get(owner)).status,409);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{display_json:'{}',group_column:'assigned',group_dir:'desc'}});
  const singleGroup=await (await get(owner,'&page_size=2')).json();
  assert.equal(singleGroup.groups[0].column,'assigned');
  assert.equal(singleGroup.groups[0].value,2);
  assert.ok(singleGroup.groups[0].count>=2);
  await database.execute({kind:'update',table:'_views',filters:viewFilter,values:{group_column:'',group_dir:'asc'}});
  const ruleFilters=[{column:'table_name',operator:'eq',value:'inbox'}];
  await database.execute({kind:'update',table:'_role_row_rules',filters:ruleFilters,values:{expression:'COUNT(SELECT(inbox[id],TRUE)) > 0'}});
  assert.equal((await get(reader)).status,409);
  await database.execute({kind:'update',table:'_role_tables',filters:ruleFilters,values:{can_read:0}});
  assert.equal((await get(reader)).status,403);
};

module.exports.seedSystemTableFixture=seedSystemTableFixture;
module.exports.seedCascadeTables=seedCascadeTables;
module.exports.seedListSource=seedListSource;
