import {createHash} from 'node:crypto';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {planManagedSchema,type ManagedTableInput} from './managed-schema';
import {scanManagedTransfer} from './managed-transfer-scan';
import {withoutAudit} from './audit-context';

type TableResult={table:string;rows:number;digest:string;identityFloor:string};
export type ManagedMigrationResult={migrationId:string;verified:true;rows:number;tables:TableResult[];replayed:boolean;recovered?:boolean};
export type ManagedMigrationRequest={migrationId:string;sourceIdentity:string;targetIdentity:string;tables:readonly ManagedTableInput[];allowFoundationSchema?:boolean;onProgress?:(progress:{phase:'copy'|'verify';table:string;rows:number})=>void|Promise<void>};
export class ManagedMigrationError extends Error{constructor(public code:string,message:string,public status=409){super(message);}}
const RECEIPTS='_managed_migration_receipts';
async function receipt(session:DatabaseSession,id:string,planDigest:string):Promise<ManagedMigrationResult|undefined>{
  if(!Number((await session.execute({kind:'tableExists',table:RECEIPTS})).rows[0]?.count))return;
  const row=(await session.execute({kind:'select',table:RECEIPTS,columns:['plan_digest','result_json'],filters:[{column:'id',operator:'eq',value:id}],limit:1})).rows[0];
  if(!row)return;
  if(row.plan_digest!==planDigest)throw new ManagedMigrationError('MIGRATION_KEY_REUSED','Migration key belongs to a different storage plan');
  let result:ManagedMigrationResult;
  try{result=JSON.parse(String(row.result_json));}catch{throw new ManagedMigrationError('MIGRATION_RECEIPT_INVALID','Stored migration receipt is invalid');}
  if(result.migrationId!==id||result.verified!==true||!Array.isArray(result.tables)||!Number.isSafeInteger(result.rows))throw new ManagedMigrationError('MIGRATION_RECEIPT_INVALID','Stored migration receipt is invalid');
  return {...result,replayed:true};
}
/** Internal data-transfer primitive only: no cutover, API authorization or Automation replay. */
export async function migrateManagedData(source:UniversalDatabase,target:UniversalDatabase,request:ManagedMigrationRequest):Promise<ManagedMigrationResult>{
  if(source===target||typeof request.migrationId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(request.migrationId)||![request.sourceIdentity,request.targetIdentity].every(value=>typeof value==='string'&&/^[A-Za-z0-9_:-]{1,160}$/.test(value)))throw new Error('Invalid managed migration context');
  const plan=planManagedSchema(request.tables),planDigest=createHash('sha256').update(JSON.stringify([source.provider,target.provider,request.sourceIdentity,request.targetIdentity,plan])).digest('hex');
  const previous=await receipt(target,request.migrationId,planDigest);if(previous)return previous;
  try{return await withoutAudit(()=>source.transaction(async read=>{
    await read.execute({kind:'releaseWriteFence'});
    for(const table of plan.tables){const names=(await read.execute({kind:'columnNames',table:table.table})).rows.map(row=>row.name);if(JSON.stringify(names)!==JSON.stringify(table.columns.map(column=>column.name)))throw new Error('Managed source columns differ from the migration plan');}
    return target.transaction(async write=>{
      await write.execute({kind:'migrationLock'});
      const completed=await receipt(write,request.migrationId,planDigest);if(completed)return completed;
      if(request.allowFoundationSchema){
        for(const table of plan.tables)if(Number((await write.execute({kind:'tableExists',table:table.table})).rows[0]?.count))throw new Error('Target managed table already exists');
      }else{
        await write.execute({kind:'assertEmptySchema'});
      }
      await write.execute({kind:'createTable',table:RECEIPTS,columns:[{name:'id',type:'text'},{name:'plan_digest',type:'text'},{name:'result_json',type:'text'},{name:'created_at',type:'bigint'}],primaryKey:['id']});
      await write.execute({kind:'createManagedSchema',...plan});
      await write.execute({kind:'managedImportMode',tables:plan.tables,enabled:true});
      const tables:TableResult[]=[];let total=0;
      for(const table of plan.tables){
        let copied=0;
        const sourceResult=await scanManagedTransfer(read,table,async rows=>{
          if(total+rows.length>1000000)throw new Error('Managed migration exceeds one million rows');
          await write.execute({kind:'insertMany',table:table.table,columns:table.columns.map(column=>column.name),rows});
          copied+=rows.length;total+=rows.length;await request.onProgress?.({phase:'copy',table:table.table,rows:copied});
        });
        const floor=String((await read.execute({kind:'identityState',table:table.table,column:'id'})).rows[0].floor);
        tables.push({table:table.table,...sourceResult,identityFloor:floor});
      }
      await write.execute({kind:'managedImportMode',tables:plan.tables,enabled:false});
      for(const [index,table] of plan.tables.entries()){
        let verified=0;
        const targetResult=await scanManagedTransfer(write,table,async rows=>{verified+=rows.length;await request.onProgress?.({phase:'verify',table:table.table,rows:verified});});
        if(targetResult.rows!==tables[index].rows||targetResult.digest!==tables[index].digest)throw new Error('Managed migration integrity check failed');
        await write.execute({kind:'setIdentityFloor',table:table.table,column:'id',floor:tables[index].identityFloor});
      }
      const result:ManagedMigrationResult={migrationId:request.migrationId,verified:true,rows:total,tables,replayed:false};
      await write.execute({kind:'insert',table:RECEIPTS,values:{id:request.migrationId,plan_digest:planDigest,result_json:JSON.stringify(result),created_at:Date.now()}});
      return result;
    });
  }));}catch(error){
    if(error instanceof ManagedMigrationError)throw error;
    // A lost commit acknowledgement is resolved from the receipt, never by blindly copying again.
    let completed:ManagedMigrationResult|undefined;
    try{completed=await receipt(target,request.migrationId,planDigest);}catch{throw new ManagedMigrationError('MIGRATION_STATE_UNAVAILABLE','Cannot confirm target migration state; retry using the same migration key',503);}
    if(completed)return {...completed,recovered:true};
    const code=(error as {code?:string})?.code;
    if(typeof code==='string'&&['SQLITE_BUSY','SQLITE_LOCKED','40001','40P01','55P03','57014'].includes(code))throw new ManagedMigrationError('MIGRATION_RETRYABLE','Database concurrency or timeout prevented migration; retry using the same key',503);
    if(typeof code==='string'&&(/^[0-9A-Z]{5}$/.test(code)||code.startsWith('SQLITE_')))throw new ManagedMigrationError('MIGRATION_DATABASE_VALIDATION','Managed migration failed database validation',422);
    throw error;
  }
}
class ManagedRehearsalComplete extends Error{constructor(public result:ManagedMigrationResult){super('Managed migration rehearsal completed');}}
/** Runs real DDL/copy/constraints/checksums and deliberately rolls the isolated target back. */
export async function rehearseManagedMigration(source:UniversalDatabase,target:UniversalDatabase,request:ManagedMigrationRequest){
  await target.execute({kind:'assertEmptySchema'});
  const rehearsalTarget:UniversalDatabase={provider:target.provider,execute:query=>target.execute(query),close:async()=>{throw new Error('Rehearsal does not own the target connection');},transaction:operation=>target.transaction(async session=>{const result=await operation(session);throw new ManagedRehearsalComplete(result as ManagedMigrationResult);})};
  try{await migrateManagedData(source,rehearsalTarget,request);}catch(error){
    if(error instanceof ManagedRehearsalComplete){await target.execute({kind:'assertEmptySchema'});return {dryRun:true as const,targetUnchanged:true as const,result:error.result};}
    throw error;
  }
  throw new Error('Managed rehearsal unexpectedly committed');
}
