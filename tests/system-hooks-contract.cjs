const assert=require('node:assert/strict');
module.exports=async function systemHooksContract(database){
 const {withAuditActor,withoutAudit}=require('../.test-build/audit-context.js');
 const {applicationTable}=require('../.test-build/application-context.js');
 const actor={id:42,name:'Audit test',email:'actor@example.test',role:'owner'};
 const filter=(column,value)=>[{column,operator:'eq',value}];
 const logs=async()=>(await database.execute({kind:'select',table:'_audit_log',columns:['actor_id','actor_email','entity_type','entity_key','operation','changes_json'],limit:1000})).rows;
 const revision=async()=>Number((await database.execute({kind:'select',table:'_release_data_versions',columns:['revision'],filters:filter('table_name','_users'),limit:1})).rows[0]?.revision??0);
 const user=(await database.execute({kind:'select',table:'_users',columns:['id'],order:[{column:'id'}],limit:1})).rows[0];
 const userId=Number(user.id),baseline=await revision();
 await withAuditActor(actor,'/test/metadata',()=>database.execute({kind:'update',table:'_users',values:{name:'Audited name'},filters:filter('id',userId)}));
 assert.equal(await revision(),baseline+1);
 let entries=await logs();assert.equal(entries.length,1);assert.equal(Number(entries[0].actor_id),42);
 assert.equal(entries[0].entity_type,'_users');assert.equal(entries[0].operation,'update');
 assert.deepEqual(JSON.parse(entries[0].changes_json)[0].path,['name']);
 await withAuditActor(actor,'/test/credentials',()=>database.execute({kind:'update',table:'_users',values:{password_hash:'must-not-appear-in-audit'},filters:filter('id',userId)}));
 assert.equal((await logs()).length,1);assert.ok(!JSON.stringify(await logs()).includes('must-not-appear-in-audit'));
 const beforeRollback=await revision();
 await assert.rejects(withAuditActor(actor,'/test/rollback',()=>database.transaction(async session=>{
  await session.execute({kind:'update',table:'_users',values:{name:'Rolled back name'},filters:filter('id',userId)});
  throw new Error('intentional hook rollback');
 })),/intentional hook rollback/);
 assert.equal(await revision(),beforeRollback);assert.equal((await logs()).length,1);
 await withAuditActor(actor,'/test/noop',()=>database.execute({kind:'update',table:'_users',values:{name:'Audited name'},filters:filter('id',userId)}));
 assert.equal(await revision(),beforeRollback+1);assert.equal((await logs()).length,1);
 await withAuditActor(actor,'/test/maintenance',()=>withoutAudit(()=>database.execute({kind:'update',table:'_users',values:{name:'Maintenance name'},filters:filter('id',userId)})));
 assert.equal((await logs()).length,1);
 await Promise.all([
  withAuditActor(actor,'/test/one',()=>database.execute({kind:'update',table:'_app_settings',values:{color:'teal'},filters:filter('id',1)})),
  withAuditActor({...actor,id:43,email:'second@example.test'},'/test/two',()=>database.execute({kind:'update',table:'_app_settings',values:{name:'Concurrent test'},filters:filter('id',1)})),
 ]);
 entries=await logs();assert.equal(entries.filter(row=>row.entity_type==='_app_settings').length,2);
 assert.deepEqual(new Set(entries.filter(row=>row.entity_type==='_app_settings').map(row=>Number(row.actor_id))),new Set([42,43]));
 await database.execute({kind:'insert',table:'_tables',values:{name:'hook_test',label:'Hook test'}});
 await database.execute({kind:'insert',table:'_columns',values:{table_name:'hook_test',name:'title',label:'Title',type:'text'}});
 await withAuditActor(actor,'/test/cascade',()=>database.execute({kind:'delete',table:'_tables',filters:filter('name','hook_test')}));
 entries=await logs();
 assert.ok(entries.some(row=>row.entity_type==='_tables'&&row.operation==='delete'));
 assert.ok(entries.some(row=>row.entity_type==='_columns'&&row.operation==='delete'));
 const appId='a_'+'3'.repeat(24);
 await withAuditActor(actor,'/test/scoped',()=>database.execute({kind:'update',table:applicationTable(appId,'_app_settings'),values:{color:'purple'},filters:filter('id',1)}));
 assert.ok((await logs()).some(row=>row.entity_type==='_app_settings'&&JSON.parse(row.entity_key)[0]===appId));
 await database.execute({kind:'insert',table:'_tables',values:{name:'hook_data',label:'Revision-only data'}});
 await database.execute({kind:'createTable',table:'t_hook_data',columns:[{name:'id',type:'integer'},{name:'value',type:'text'}],primaryKey:['id']});
 await database.execute({kind:'installSystemHooks'});
 const logCount=(await logs()).length;
 await withAuditActor(actor,'/test/runtime',()=>database.execute({kind:'insert',table:'t_hook_data',values:{id:1,value:'Runtime data'}}));
 assert.equal(Number((await database.execute({kind:'select',table:'_release_data_versions',columns:['revision'],filters:filter('table_name','t_hook_data'),limit:1})).rows[0].revision),1);
 assert.equal((await logs()).length,logCount);
 const {systemReleaseRevisionStamp,withSystemReleaseRevision}=require('../.test-build/system-release-revisions.js');
 const first=await systemReleaseRevisionStamp(database,['hook_data']);
 assert.equal(await systemReleaseRevisionStamp(database,['hook_data','hook_data']),first);
 await database.execute({kind:'update',table:'t_hook_data',values:{value:'Changed after rehearsal'},filters:filter('id',1)});
 const second=await systemReleaseRevisionStamp(database,['hook_data']);assert.notEqual(second,first);
 await assert.rejects(database.transaction(async session=>{await session.execute({kind:'update',table:'t_hook_data',values:{value:'Rolled back'},filters:filter('id',1)});throw new Error('rollback revision capture');}),/rollback revision capture/);
 assert.equal(await systemReleaseRevisionStamp(database,['hook_data']),second);
 let called=false;
 await assert.rejects(withSystemReleaseRevision(database,['hook_data'],first,async()=>{called=true;}),error=>error.code==='RELEASE_REVISION_CHANGED'&&error.status===409);
 assert.equal(called,false);
 await assert.rejects(withSystemReleaseRevision(database,['hook_data'],second,async session=>{await session.execute({kind:'update',table:'t_hook_data',values:{value:'Rollback guarded commit'},filters:filter('id',1)});throw new Error('guarded rollback');}),/guarded rollback/);
 assert.equal(await systemReleaseRevisionStamp(database,['hook_data']),second);
 const result=await withSystemReleaseRevision(database,['hook_data'],second,async session=>{
  await session.execute({kind:'update',table:'t_hook_data',values:{value:'Guarded commit'},filters:filter('id',1)});return 'committed';
 });
 assert.equal(result,'committed');assert.notEqual(await systemReleaseRevisionStamp(database,['hook_data']),second);
 await assert.rejects(systemReleaseRevisionStamp(database,['missing_runtime_table']));
};
