const assert=require('node:assert/strict');
const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup');
const {provisionApplicationMetadata}=require('../.test-build/system-application-metadata');
const {SystemRequestIdentity}=require('../.test-build/system-request-identity');
const {SystemSessionRepository}=require('../.test-build/system-session-repository');
const {applicationTable}=require('../.test-build/application-context');
const {createSystemAuthHttp}=require('../.test-build/system-auth-http');
const {createSystemApplicationsHttp}=require('../.test-build/system-applications-http');
const {readSystemAppSettings}=require('../.test-build/system-application-catalog');
const {tableAccess}=require('../.test-build/access');
const {protectedRequestIdentityOptions}=require('../.test-build/request-identity');

module.exports=async database=>{
  await initializeSystemFoundation(database);
  const appId='a_'+'9'.repeat(24),unknown='a_'+'8'.repeat(24);
  await provisionApplicationMetadata(database,appId,'Second app');
  const hidden='a_'+'7'.repeat(24);
  await provisionApplicationMetadata(database,hidden,'Hidden app');
  await database.execute({
    kind:'update',table:applicationTable(appId,'_app_settings'),
    values:{name:'Visible card',icon:'map',color:'teal',font_size:18,home_view:'cars_view',image_allow_gallery:0},
    filters:[{column:'id',operator:'eq',value:1}],
  });
  const insert=(table,values)=>database.execute({kind:'insert',table,values});
  await insert('_roles',{name:'staff',label:'Staff',builder:0});
  await insert('_users',{id:12,role:'staff',name:'Scope fixture',password_hash:'test-only',created_at:0,username:'scope-test'});
  await insert('_tables',{name:'cars',label:'Cars'});
  await insert('_views',{name:'default_only',label:'Default only',table_name:'cars',kind:'table',position:'primary'});
  await insert(applicationTable(appId,'_views'),{name:'cars_view',label:'Cars',table_name:'cars',kind:'table',position:'primary'});
  await insert('_tables',{name:'private_cars',label:'Private'});
  await insert('_tables',{name:'remote',label:'Remote',owner_app_id:appId,source_kind:'EXTERNAL_REST_API'});
  await insert('_application_datasets',{app_id:appId,table_name:'cars',can_read:1,can_update:1});
  await insert(applicationTable(appId,'_table_overlays'),{table_name:'cars',config_json:'{}'});
  await insert('_table_shares',{table_name:'cars',target_app_id:appId,can_read:1,can_update:0});
  await insert('_application_local_roles',{app_id:appId,name:'reader',label:'Reader',auto_grant:1});
  await insert('_application_members',{app_id:appId,user_id:12,role_name:'reader',can_use:1});
  await insert(applicationTable(appId,'_actions'),{name:'view_car',label:'View',table_name:'cars',kind:'open_detail'});
  await insert(applicationTable(appId,'_actions'),{name:'edit_car',label:'Edit',table_name:'cars',kind:'set'});
  const {token}=await new SystemSessionRepository(database).create(12);
  const appHttp=createSystemApplicationsHttp(database);
  const appRequest=(selected='default',input,origin)=>new Request('https://builder.example.test/api/applications',{
    method:input?'POST':'GET',
    headers:{cookie:'nocode_session='+token+'; nocode_app='+selected+'; nocode_draft=fixture',...(origin?{origin}:{})},
    body:input?JSON.stringify(input):undefined,
  });
  const listed=await appHttp.list(appRequest());
  assert.equal(listed.headers.get('x-nocode-selected-app'),'default');
  const cards=await listed.json();
  assert.deepEqual(cards.map(card=>card.id),['default',appId]);
  assert.equal(cards[1].label,'Visible card');
  assert.equal(cards[1].icon,'map');
  assert.equal(cards[1].icon_color,'#0f766e');
  assert.equal(cards[1].can_manage,false);
  assert.equal(typeof cards[1].created_at,'number');
  assert.equal((await appHttp.select(appRequest('default',{op:'select',id:hidden}))).status,403);
  assert.equal((await appHttp.select(appRequest('default',{op:'select',id:appId},'https://other.example.test'))).status,403);
  const selected=await appHttp.select(appRequest('default',{op:'select',id:appId}));
  assert.equal(selected.status,200);
  const appCookies=selected.headers.getSetCookie().filter(cookie=>cookie.startsWith('nocode_app='));
  assert.equal(appCookies.length,1);
  assert.match(appCookies[0],new RegExp('^nocode_app='+appId+';'));
  assert.match(selected.headers.getSetCookie().find(cookie=>cookie.startsWith('nocode_draft=')),/Max-Age=0/);
  assert.equal((await appHttp.settings(appRequest(hidden))).status,403);
  const settings=await (await appHttp.settings(appRequest(appId))).json();
  assert.equal(settings.name,'Visible card');
  assert.equal(settings.font_size,18);
  assert.equal(settings.home_view,'cars_view');
  assert.equal(settings.image_allow_gallery,false);
  assert.equal((await readSystemAppSettings(database,appId,true)).home_view,'');
  await insert('_users',{id:13,role:'owner',name:'Owner fixture',password_hash:'test-only',created_at:0,username:'owner-test'});
  const ownerToken=(await new SystemSessionRepository(database).create(13)).token;
  const update=(actor,body,headers={})=>appHttp.updateSettings(new Request('https://builder.example.test/api/settings',{
    method:'PUT',headers:{cookie:'nocode_session='+actor+'; nocode_app='+appId,...headers},body:JSON.stringify(body),
  }));
  assert.equal((await update(token,{name:'Denied'})).status,403);
  assert.equal((await update(ownerToken,{name:'Stale scope'},{'x-nocode-app':'default'})).status,409);
  assert.equal((await update(ownerToken,{name:'Draft only'},{'x-nocode-workspace':'draft-id'})).status,409);
  assert.equal((await update(ownerToken,{name:'Foreign view',home_view:'default_only'})).status,400);
  assert.equal((await update(ownerToken,{font_size:999})).status,400);
  assert.equal((await update(ownerToken,{icon_image:'/api/images/00000000-0000-0000-0000-000000000000'})).status,409);
  assert.equal((await readSystemAppSettings(database,appId,false)).name,'Visible card');
  const writes=await Promise.all([update(ownerToken,{name:'Updated card'}),update(ownerToken,{font_size:20})]);
  assert.deepEqual(writes.map(response=>response.status),[200,200]);
  const saved=await readSystemAppSettings(database,appId,false);
  assert.equal(saved.name,'Updated card');
  assert.equal(saved.font_size,20);
  assert.equal(saved.home_view,'cars_view');
  assert.notEqual((await readSystemAppSettings(database,'default',false)).name,saved.name);
  const identity=new SystemRequestIdentity(database);
  const scoped=await identity.resolve(token,{appId});
  assert.equal(scoped.application.id,appId);
  assert.equal(scoped.access.applicationRole.name,'reader');
  assert.deepEqual(scoped.access.actions,['view_car']);
  assert.equal(tableAccess(scoped.access,'cars').read,true);
  assert.equal(tableAccess(scoped.access,'cars').update,false);
  assert.equal(tableAccess(scoped.access,'remote').create,false);
  assert.equal(tableAccess(scoped.access,'private_cars').read,false);
  await assert.rejects(identity.resolve(token,{appId:unknown}),{status:403});
  await assert.rejects(identity.resolve(token,{appId:'invalid'}),{status:403});
  const protectedOptions=(path,headers={})=>protectedRequestIdentityOptions(new Request('https://builder.example.test'+path,{
    headers:{cookie:'nocode_app='+appId,...headers},
  }));
  const ordinary=protectedOptions('/api/data/cars?app='+unknown);
  assert.equal((await identity.resolve(token,ordinary)).application.id,appId);
  await assert.rejects(identity.resolve(token,protectedOptions('/api/data/cars',{'x-nocode-app':unknown})),{status:409});
  await assert.rejects(identity.resolve(token,protectedOptions('/api/images/a?pwa_app='+unknown)),{status:403});
  assert.equal((await identity.resolve(token,protectedOptions('/api/applications',{'x-nocode-app':unknown}))).application,undefined);
  const launcher=await identity.resolve(token,{appId,platformAccess:true,allowUnavailableApp:true});
  assert.equal(launcher.application.id,appId);
  assert.equal(launcher.access.applicationRole,undefined);

  const http=createSystemAuthHttp(database,appId);
  const request=()=>new Request('https://builder.example.test/api/auth/session',{headers:{cookie:'nocode_session='+token}});
  assert.equal((await (await http.session(request())).json()).access.applicationRole.name,'reader');
  await database.execute({kind:'delete',table:'_table_shares',filters:[{column:'target_app_id',operator:'eq',value:appId}]});
  assert.equal(tableAccess((await identity.resolve(token,{appId})).access,'cars').read,false);
  await database.execute({kind:'update',table:'_application_members',values:{can_use:0},filters:[{column:'app_id',operator:'eq',value:appId},{column:'user_id',operator:'eq',value:12}]});
  assert.equal((await http.session(request())).status,403);
  assert.deepEqual((await (await appHttp.list(appRequest())).json()).map(card=>card.id),['default']);
  assert.equal((await identity.resolve(token,{appId,allowUnavailableApp:true})).application,undefined);
  assert.equal((await identity.resolve(token,{appId:'default'})).user.id,12);
  assert.equal((await identity.resolve('',{appId})).application,undefined);

  const manage=(actor,body,method='POST')=>new Request('https://builder.example.test/api/applications',{
    method,headers:{cookie:'nocode_session='+actor},body:JSON.stringify(body),
  });
  assert.equal((await appHttp.create(manage(token,{label:'Denied create'}))).status,403);
  assert.equal((await appHttp.create(manage(ownerToken,{label:'updated CARD'}))).status,400);
  const created=await Promise.all([
    appHttp.create(manage(ownerToken,{label:'New app',description:' Description '})),
    appHttp.create(manage(ownerToken,{label:'NEW APP',description:' Description '})),
  ]);
  assert.deepEqual(created.map(response=>response.status).sort(),[201,400]);
  const newApp=await created.find(response=>response.status===201).json();
  assert.equal(newApp.description,'Description');
  assert.equal(newApp.can_manage,true);
  assert.equal((await readSystemAppSettings(database,newApp.id,false)).name,newApp.label);
  assert.equal((await appHttp.update(manage(token,{id:newApp.id,label:'Denied rename'},'PUT'))).status,403);
  await insert('_application_roles',{app_id:newApp.id,role_name:'staff',can_use:1,builder:1});
  await database.execute({kind:'update',table:'_roles',values:{builder:1},filters:[{column:'name',operator:'eq',value:'staff'}]});
  assert.equal((await appHttp.update(manage(token,{id:newApp.id,label:'Hidden app'},'PUT'))).status,400);
  const renamed=await appHttp.update(manage(token,{id:newApp.id,label:'Renamed app',description:'New description'},'PUT'));
  assert.equal(renamed.status,200);
  assert.equal((await renamed.json()).label,'Renamed app');
  assert.equal((await readSystemAppSettings(database,newApp.id,false)).name,'Renamed app');
  assert.equal((await (await appHttp.list(appRequest())).json()).find(card=>card.id===newApp.id).description,'New description');
  const audited=await database.execute({kind:'select',table:'_audit_log',columns:['actor_id','category'],filters:[{column:'category',operator:'eq',value:'settings'}],limit:100});
  assert.ok(audited.rows.some(event=>Number(event.actor_id)===12));

  const clone=(actor,id,label,mode='shared')=>appHttp.clone(manage(actor,{op:'clone',id,label,mode}));
  assert.equal((await clone(token,appId,'Denied clone')).status,403);
  assert.equal((await clone(ownerToken,appId,'External clone')).status,400);
  await insert('_application_datasets',{app_id:newApp.id,table_name:'cars',can_read:1,can_update:1});
  await insert('_table_shares',{target_app_id:newApp.id,table_name:'cars',can_read:1,can_update:0});
  await insert(applicationTable(newApp.id,'_table_overlays'),{table_name:'cars',config_json:'{}'});
  await insert(applicationTable(newApp.id,'_slices'),{name:'cars_slice',label:'Cars slice',table_name:'cars'});
  await insert(applicationTable(newApp.id,'_views'),{name:'cars_list',label:'Cars list',table_name:'cars',kind:'table',position:'primary',slice_name:'cars_slice'});
  await insert(applicationTable(newApp.id,'_automations'),{name:'notify',label:'Notify',table_name:'cars',event:'create',owner_id:13,next_run_at:23,enabled:1,config_json:'{"enabled":true}'});
  await insert(applicationTable(newApp.id,'_automation_jobs'),{id:'pending',automation_name:'notify',label:'Notify',table_name:'cars',row_id:1,actor_id:13,event:'create',status:'queued',created_at:1,updated_at:1,config_json:'{}',row_json:'{}'});
  await insert('_application_local_roles',{app_id:newApp.id,name:'reader',label:'Reader',auto_grant:0});
  await insert('_application_role_tables',{app_id:newApp.id,role_name:'reader',table_name:'cars',can_read:1});
  const cloned=await clone(token,newApp.id,'Shared copy');
  assert.equal(cloned.status,201);
  const copy=await cloned.json();
  assert.equal(copy.label,'Shared copy');
  assert.deepEqual(copy.table_mapping,{});
  const copyScope=await identity.resolve(token,{appId:copy.id});
  assert.equal(copyScope.access.builder,true);
  assert.equal(tableAccess(copyScope.access,'cars').read,true);
  assert.equal(tableAccess(copyScope.access,'cars').update,false);
  const copyRows=async(table,columns)=>database.execute({kind:'select',table:applicationTable(copy.id,table),columns,limit:10});
  assert.deepEqual((await copyRows('_views',['table_name','slice_name'])).rows,[{table_name:'cars',slice_name:'cars_slice'}]);
  const job=(await copyRows('_automations',['enabled','owner_id','next_run_at','config_json'])).rows[0];
  assert.equal(Number(job.enabled),0);
  assert.equal(Number(job.owner_id),12);
  assert.equal(Number(job.next_run_at),0);
  assert.equal(JSON.parse(job.config_json).enabled,false);
  assert.equal((await copyRows('_automation_jobs',['id'])).rows.length,0);
  assert.equal((await database.execute({kind:'select',table:'_application_members',columns:['user_id'],filters:[{column:'app_id',operator:'eq',value:copy.id}],limit:10})).rows.length,0);
  const roles=await database.execute({kind:'select',table:'_application_role_tables',columns:['table_name'],filters:[{column:'app_id',operator:'eq',value:copy.id}],limit:10});
  assert.deepEqual(roles.rows,[{table_name:'cars'}]);
  assert.equal((await clone(ownerToken,newApp.id,'Linked table cannot be materialized','new')).status,409);

  const source=await (await appHttp.create(manage(ownerToken,{label:'Independent source'}))).json();
  const parent={name:'clone_parent',columns:[{name:'title',type:'text',label:'Title'}]};
  const child={name:'clone_child',columns:[
    {name:'parent_id',type:'ref',label:'Parent',ref_table:parent.name},
    {name:'parent_count',type:'number',label:'Parent count',is_virtual:1,virtual_expr:'COUNT(SELECT(clone_parent[id], TRUE))'},
  ]};
  for(const table of [parent,child]){
    await insert('_tables',{name:table.name,label:table.name,owner_app_id:source.id});
    for(const column of table.columns)await insert('_columns',{...column,table_name:table.name});
  }
  const {createManagedSchema}=require('../.test-build/managed-schema');
  await createManagedSchema(database,[parent,child]);
  await insert('t_clone_parent',{id:42,title:'Parent row'});
  await insert('t_clone_child',{id:100,parent_id:42});
  await database.transaction(session=>session.execute({kind:'setIdentityFloor',table:'t_clone_parent',column:'id',floor:'500'}));
  await insert(applicationTable(source.id,'_views'),{name:'parents',label:'Parents',table_name:parent.name,kind:'table',position:'primary'});
  const structureResponse=await clone(ownerToken,source.id,'Independent structure','new');
  assert.equal(structureResponse.status,201,await structureResponse.clone().text());
  const structure=await structureResponse.json();
  const empty=await database.execute({kind:'countRows',table:'t_'+structure.table_mapping.clone_parent});
  assert.equal(Number(empty.rows[0].count),0);
  const copiedResponse=await appHttp.clone(manage(ownerToken,{op:'clone',id:source.id,label:'Independent with data',mode:'new',include_data:true}));
  assert.equal(copiedResponse.status,201,await copiedResponse.clone().text());
  const independent=await copiedResponse.json(),mapped=independent.table_mapping;
  const copiedRows=await database.execute({kind:'select',table:'t_'+mapped.clone_child,columns:['id','parent_id'],textColumns:['id','parent_id'],limit:10});
  assert.deepEqual(copiedRows.rows,[{id:'100',parent_id:'42'}]);
  const remapped=await database.execute({kind:'select',table:'_columns',columns:['ref_table','virtual_expr'],filters:[{column:'table_name',operator:'eq',value:mapped.clone_child}],order:[{column:'id'}],limit:10});
  assert.equal(remapped.rows[0].ref_table,mapped.clone_parent);
  assert.match(remapped.rows[1].virtual_expr,new RegExp(mapped.clone_parent+'\\[id\\]'));
  const view=await database.execute({kind:'select',table:applicationTable(independent.id,'_views'),columns:['table_name'],limit:1});
  assert.equal(view.rows[0].table_name,mapped.clone_parent);
  const parentInsert=await database.execute({kind:'insert',table:'t_'+mapped.clone_parent,values:{title:'New row'},returning:['id']});
  assert.equal(Number(parentInsert.rows[0].id),501);
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_clone_parent'})).rows[0].count),1);

  const remove=(handler,actor,id,selected=id)=>handler.remove(new Request('https://builder.example.test/api/applications?id='+id,{
    method:'DELETE',headers:{cookie:'nocode_session='+actor+'; nocode_app='+selected+'; nocode_draft=fixture'},
  }));
  const encryptionKey='ab'.repeat(32);
  let persisted;
  const recovery={encryptionKey,save:async archive=>{persisted=archive;}};
  const deletion=createSystemApplicationsHttp(database,{deletionRecovery:recovery});
  assert.equal((await remove(deletion,ownerToken,'default')).status,400);
  assert.equal((await remove(deletion,token,independent.id)).status,403);
  assert.equal((await remove(deletion,ownerToken,newApp.id)).status,409);
  assert.equal((await remove(deletion,ownerToken,appId)).status,409);
  assert.equal(persisted,undefined);
  assert.equal((await remove(appHttp,ownerToken,independent.id)).status,503);
  const unableToSave=createSystemApplicationsHttp(database,{deletionRecovery:{encryptionKey,save:async()=>{throw Error('fixture unavailable');}}});
  assert.equal((await remove(unableToSave,ownerToken,independent.id)).status,503);
  const owningApp=async()=>((await database.execute({kind:'select',table:'_tables',columns:['owner_app_id'],filters:[{column:'name',operator:'eq',value:mapped.clone_parent}],limit:1})).rows[0]).owner_app_id;
  assert.equal(await owningApp(),independent.id);
  await insert('_application_datasets',{app_id:copy.id,table_name:mapped.clone_parent,can_read:1});
  const failedDrop={...database,transaction:work=>database.transaction(session=>work({execute:async query=>{
    if(query.kind==='dropApplicationConfig')throw new Error('fixture drop failure');
    return session.execute(query);
  }}))};
  assert.equal((await remove(createSystemApplicationsHttp(failedDrop,{deletionRecovery:recovery}),ownerToken,independent.id)).status,400);
  assert.equal(await owningApp(),independent.id);
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {directoryApplicationDeletionRecovery}=require('../.test-build/system-deletion-recovery-store');
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'builder-app-recovery-'));
  let removed,envelope;
  try{
    const onDisk=createSystemApplicationsHttp(database,{deletionRecovery:directoryApplicationDeletionRecovery(folder,encryptionKey)});
    removed=await remove(onDisk,ownerToken,independent.id);
    const files=fs.readdirSync(folder);
    assert.equal(files.length,1);
    assert.ok(files[0].startsWith('before-delete-'+independent.id+'-')&&files[0].endsWith('.encrypted'));
    envelope=fs.readFileSync(path.join(folder,files[0]),'utf8');
  }finally{
    for(const file of fs.readdirSync(folder))fs.unlinkSync(path.join(folder,file));
    fs.rmdirSync(folder);
  }
  assert.equal(removed.status,200);
  assert.deepEqual(await removed.json(),{ok:true});
  const cookies=removed.headers.getSetCookie();
  assert.equal(cookies.filter(cookie=>cookie.startsWith('nocode_app=')).length,1);
  assert.match(cookies.find(cookie=>cookie.startsWith('nocode_app=')),/^nocode_app=default;/);
  assert.match(cookies.find(cookie=>cookie.startsWith('nocode_draft=')),/Max-Age=0/);
  assert.equal(persisted.appId,independent.id);
  const {decryptPostgresSecret}=require('../.test-build/postgres-secrets');
  const archive=JSON.parse(decryptPostgresSecret(envelope,encryptionKey,'system-foundation-backup','v1'));
  assert.ok(archive.tables.find(table=>table.name==='_applications').rows.some(row=>row[0]===independent.id));
  assert.ok(archive.tables.some(table=>table.name===applicationTable(independent.id,'_views')));
  assert.equal(await owningApp(),'default');
  assert.equal(Number((await database.execute({kind:'countRows',table:'t_'+mapped.clone_parent})).rows[0].count),2);
  assert.equal(tableAccess((await identity.resolve(token,{appId:copy.id})).access,mapped.clone_parent).read,true);
  assert.equal(Number((await database.execute({kind:'tableExists',table:applicationTable(independent.id,'_views')})).rows[0].count),0);
  await assert.rejects(identity.resolve(ownerToken,{appId:independent.id}),{status:403});
};
