const assert=require('node:assert/strict');
const column=(name,type,extra={})=>({name,label:name,type,...extra});
const tables=[
 {name:'copy_children',columns:[column('parent_id','ref',{ref_table:'copy_parents'}),column('serial','text',{is_unique:true})]},
 {name:'copy_parents',columns:[column('code','text',{is_key:true}),column('child_id','ref',{ref_table:'copy_children'}),column('amount','number'),column('flag','yesno'),column('note','longtext')]},
];
async function seed(database){
 const {createManagedSchema}=require('../.test-build/managed-schema.js');
 const plan=await createManagedSchema(database,tables),ids=[-5,...Array.from({length:1205},(_,index)=>index+1),3000000000];
 await database.transaction(async session=>{
  await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:true});
  for(let offset=0;offset<ids.length;offset+=400){
   const page=ids.slice(offset,offset+400);
   await session.execute({kind:'insertMany',table:'t_copy_children',columns:['id','parent_id','serial'],rows:page.map(id=>[id,id,'S'+id])});
   await session.execute({kind:'insertMany',table:'t_copy_parents',columns:['id','code','child_id','amount','flag','note'],rows:page.map(id=>[id,'P'+id,id,id+0.25,id%3===0?null:id%2,"quote'; --\nข้อมูลทดสอบ"])});
  }
  await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:false});
  for(const table of plan.tables)await session.execute({kind:'setIdentityFloor',table:table.table,column:'id',floor:'3000000010'});
 });
 return ids.length;
}
module.exports=async function managedMigrationContract(source,target){
 const {migrateManagedData,rehearseManagedMigration}=require('../.test-build/managed-data-migration.js');
 const count=await seed(source),request={migrationId:'copy-contract',sourceIdentity:'source-app:managed',targetIdentity:'target-app:managed',tables};
 const rehearsal=await rehearseManagedMigration(source,target,request);
 assert.equal(rehearsal.dryRun,true);assert.equal(rehearsal.targetUnchanged,true);assert.equal(rehearsal.result.rows,count*2);await target.execute({kind:'assertEmptySchema'});
 await assert.rejects(migrateManagedData(source,target,{...request,onProgress:progress=>{if(progress.phase==='copy'&&progress.rows>=500)throw new Error('injected copy interruption');}}),/injected copy interruption/);
 await target.execute({kind:'assertEmptySchema'});
 const corrupt={...source,transaction:operation=>source.transaction(session=>operation({execute:async query=>{
  const result=await session.execute(query);if(query.kind==='select'&&query.table==='t_copy_children'&&result.rows.length)result.rows[0].parent_id='999999999';return result;
 }}))};
 await assert.rejects(migrateManagedData(corrupt,target,request));await target.execute({kind:'assertEmptySchema'});
 const lostAck={...target,transaction:async operation=>{await target.transaction(operation);throw new Error('injected lost commit acknowledgement');}};
 const result=await migrateManagedData(source,lostAck,request);
 assert.equal(result.verified,true);assert.equal(result.rows,count*2);assert.equal(result.recovered,true);
 for(const name of ['t_copy_children','t_copy_parents'])assert.equal(Number((await target.execute({kind:'countRows',table:name})).rows[0].count),count);
 const replay=await migrateManagedData(source,target,{...request,onProgress:()=>{throw new Error('Replay must not execute transfer');}});
 assert.equal(replay.replayed,true);
 await assert.rejects(migrateManagedData(source,target,{...request,targetIdentity:'different-target'}),error=>error.code==='MIGRATION_KEY_REUSED');
 await target.execute({kind:'insert',table:'t_copy_parents',values:{code:'AFTER',child_id:null,amount:1.25,flag:null,note:'After copy'}});
 assert.equal((await target.execute({kind:'select',table:'t_copy_parents',columns:['id'],textColumns:['id'],filters:[{column:'code',operator:'eq',value:'AFTER'}],limit:1})).rows[0].id,'3000000011');
 // IDs 1–1205 are present in this fixture; use an actually missing parent.
 await assert.rejects(target.execute({kind:'insert',table:'t_copy_children',values:{parent_id:999999999,serial:'BAD'}}));
};
module.exports.tables=tables;
module.exports.seed=seed;
