const assert=require('node:assert/strict');
// Run the same behavior contract against real SQLite and real PostgreSQL.
module.exports=async function databaseContract(database) {
 await require('./migration-contract.cjs')(database);
 const read=()=>database.execute({kind:'select',table:'adapter_contract',columns:['id','label','enabled'],order:[{column:'id'}],limit:100});
 await database.execute({kind:'insert',table:'adapter_contract',values:{id:1,label:"value'; --",enabled:true}});
 assert.equal((await read()).rows[0].label,"value'; --");
 await database.execute({kind:'update',table:'adapter_contract',values:{label:'updated'},filters:[{column:'id',operator:'eq',value:1}]});
 assert.equal((await read()).rows[0].label,'updated');
 await assert.rejects(database.transaction(async tx=>{
   await tx.execute({kind:'insert',table:'adapter_contract',values:{id:2,label:'rollback',enabled:false}});
   throw new Error('contract rollback');
 }),/contract rollback/);
 assert.equal((await read()).rows.length,1);
 let expired;
 await database.transaction(async tx=>{expired=tx; await tx.execute({kind:'insert',table:'adapter_contract',values:{id:3,label:null,enabled:false}});});
 await assert.rejects(expired.execute({kind:'select',table:'adapter_contract',columns:['id'],limit:1}),/session closed/);
 assert.equal((await database.execute({kind:'select',table:'adapter_contract',columns:['id'],filters:[{column:'label',operator:'eq',value:null}],limit:10})).rows.length,1);
 await assert.rejects(database.execute({kind:'delete',table:'adapter_contract',filters:[]}));
 await database.execute({kind:'delete',table:'adapter_contract',filters:[{column:'id',operator:'eq',value:3}]});
 assert.equal((await read()).rows.length,1);
 const {SystemAccountRepository}=require('../.test-build/system-account-repository.js');
 const accounts=new SystemAccountRepository(database);
 const account=await accounts.findById(1);
 assert.equal(account.username,'contract-user');
 assert.equal(Object.hasOwn(account,'password_hash'),false);
 assert.equal((await accounts.page()).length,1);
 assert.equal((await accounts.page(1)).length,0);
 assert.equal(await accounts.findById(999),null);
 await require('./session-contract.cjs')(database);
 const {SystemMembershipRepository}=require('../.test-build/system-membership-repository.js');
 const membership=new SystemMembershipRepository(database);
 for(const [appId,label] of [['app-a','Role A'],['app-b','Role B']]) {
  await database.execute({kind:'insert',table:'_application_local_roles',values:{app_id:appId,name:'same-role',label,auto_grant:0}});
  await database.execute({kind:'insert',table:'_application_members',values:{app_id:appId,user_id:1,role_name:'same-role',can_use:1}});
 }
 await database.execute({kind:'insert',table:'_application_builders',values:{app_id:'app-a',user_id:1}});
 assert.equal((await membership.member('app-a',1)).label,'Role A');
 assert.equal((await membership.member('app-b',1)).label,'Role B');
 assert.equal(await membership.member('app-c',1),undefined);
 assert.equal(await membership.isBuilder('app-a',1),true);
 assert.equal(await membership.isBuilder('app-b',1),false);
 const {SystemRoleRepository}=require('../.test-build/system-role-repository.js');
 for(const [appId,allowed] of [['app-a',1],['app-b',0]]){
  await database.execute({kind:'insert',table:'_application_role_tables',values:{app_id:appId,role_name:'same-role',table_name:'same-table',can_read:1,can_create:allowed,can_update:allowed,can_delete:0,can_export:0}});
  await database.execute({kind:'insert',table:'_application_role_actions',values:{app_id:appId,role_name:'same-role',action_name:appId+'-action'}});
  await database.execute({kind:'insert',table:'_application_role_rows',values:{app_id:appId,role_name:'same-role',table_name:'same-table',operation:'read',expression:appId==='app-a'?'TRUE':'FALSE'}});
 }
 const roleRepository=new SystemRoleRepository(database);
 const grantA=await roleRepository.localGrants('app-a',1),grantB=await roleRepository.localGrants('app-b',1);
 assert.equal(grantA.tables['same-table'].create,true);assert.equal(grantB.tables['same-table'].create,false);
 assert.deepEqual(grantB.actions,['app-b-action']);assert.equal(grantB.rowRules['same-table:read'],'FALSE');
 assert.equal(await roleRepository.localGrants('app-c',1),null);
 await database.transaction(async session=>{
  for(let index=0;index<501;index++)await session.execute({kind:'insert',table:'_application_role_tables',values:{app_id:'app-a',role_name:'same-role',table_name:'paged_'+String(index).padStart(4,'0'),can_read:1,can_create:0,can_update:0,can_delete:0,can_export:0}});
 });
 assert.equal(Object.keys((await roleRepository.localGrants('app-a',1)).tables).length,502);
 assert.equal(Object.keys((await roleRepository.localGrants('app-b',1)).tables).length,1);
 await database.execute({kind:'update',table:'_application_members',values:{can_use:0},filters:[{column:'app_id',operator:'eq',value:'app-b'}]});
 assert.equal(await roleRepository.localGrants('app-b',1),null);
 await database.execute({kind:'delete',table:'_application_local_roles',filters:[{column:'app_id',operator:'eq',value:'app-a'}]});
 assert.equal((await membership.member('app-a',1)).resolved_role,null);
 await require('./authorization-contract.cjs')(database);
};
