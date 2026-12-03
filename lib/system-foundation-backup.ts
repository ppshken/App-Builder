import {createHash} from 'node:crypto';
import {withoutAudit} from './audit-context';
import type {DatabaseSchemaCommand,DatabaseSession,UniversalDatabase} from './database-core';
import {identityFloor} from './database-identity';
import {SYSTEM_FOUNDATION_ARCHIVE_MIGRATIONS,SYSTEM_FOUNDATION_BASE_MIGRATIONS,SYSTEM_FOUNDATION_MIGRATIONS} from './system-metadata-schema';
import {applicationMetadataCommands} from './system-application-metadata';
import {validApplicationId,APPLICATION_CONFIG_TABLES} from './application-context';
import {initializeSystemFoundation} from './system-foundation-startup';
import {encryptPostgresSecret,decryptPostgresSecret} from './postgres-secrets';
import {normalizeTransferRow as normalize,canonicalTransferRows as canonical,type TransferCell as Cell} from './database-transfer-values';

type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
type ArchivedTable={name:string;rows:Cell[][];digest:string;identityFloor:string|null};
type Archive={version:1;scope:'system-foundation-only';schemaDigest:string;createdAt:number;tables:ArchivedTable[]};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Operational tables are provisioned empty on restore and do not change the v1 archive shape.
const schemaDigest=()=>digest(SYSTEM_FOUNDATION_ARCHIVE_MIGRATIONS);
const MAX_BYTES=64*1024*1024,MAX_ROWS=1000000;
const excluded=new Set(['_sessions','_auth_attempts','_app_usage']);
const MAX_TABLES=SYSTEM_FOUNDATION_MIGRATIONS.flatMap(migration=>migration.commands).filter(command=>command.kind==='createTable'&&!excluded.has(command.table)).length+199*APPLICATION_CONFIG_TABLES.length;
function requiredSeedRows(archive:Archive){
  if(!archive.tables.find(table=>table.name==='_roles')?.rows.some(row=>row[0]==='owner'))throw new Error('Foundation backup is missing the owner role');
  for(const table of archive.tables.filter(item=>item.name.endsWith('_app_settings')))if(table.rows.length!==1||table.rows[0][0]!=='1')throw new Error('Foundation backup is missing application settings');
}
function definitions(appIds:string[],migrations=SYSTEM_FOUNDATION_ARCHIVE_MIGRATIONS):Definition[]{
  if(appIds.length>200||new Set(appIds).size!==appIds.length||!appIds.includes('default')||appIds.some(id=>!validApplicationId(id)))throw new Error('Invalid application catalogue in backup');
  return [...migrations.flatMap(migration=>migration.commands),...appIds.filter(id=>id!=='default').sort().flatMap(applicationMetadataCommands)].filter((command):command is Definition=>command.kind==='createTable'&&!excluded.has(command.table));
}
async function readRows(session:DatabaseSession,definition:Definition,budget:{rows:number;bytes:number}){
  const rows:Cell[][]=[];
  for(let offset=0;;offset+=500){
    const page=(await session.execute({kind:'select',table:definition.table,columns:definition.columns.map(column=>column.name),textColumns:definition.columns.filter(column=>column.type==='integer'||column.type==='bigint').map(column=>column.name),order:definition.primaryKey.map(column=>({column})),limit:500,offset})).rows;
    for(const row of page){const values=normalize(definition,definition.columns.map(column=>row[column.name]));budget.rows++;budget.bytes+=Buffer.byteLength(JSON.stringify(values));if(budget.rows>MAX_ROWS||budget.bytes>MAX_BYTES)throw new Error('Foundation backup exceeds safety limits');rows.push(values);}
    if(page.length<500)break;
  }
  return canonical(rows);
}
/** Encrypted metadata/identity archive, not a full application/media backup. Server-only. */
export async function exportSystemFoundationBackup(database:UniversalDatabase,key:string){
  return database.transaction(async session=>{
    await session.execute({kind:'releaseWriteFence'});
    return exportSystemFoundationBackupInSession(session,key);
  });
}
/** Caller holds the source write fence for the duration of the export. */
export async function exportSystemFoundationBackupInSession(session:DatabaseSession,key:string){
  if(typeof key!=='string'||!/^[a-fA-F0-9]{64}$/.test(key))throw new Error('Invalid foundation backup encryption key');

  const ledger=(await session.execute({kind:'select',table:'_system_database_migrations',columns:['id','checksum'],limit:1000})).rows;
  if(ledger.length!==SYSTEM_FOUNDATION_MIGRATIONS.length||SYSTEM_FOUNDATION_MIGRATIONS.some(migration=>!ledger.some(row=>row.id===migration.id&&row.checksum===digest(migration.commands))))throw new Error('Foundation schema version does not match backup exporter');
  const applications=(await session.execute({kind:'select',table:'_applications',columns:['id'],order:[{column:'id'}],limit:201})).rows.map(row=>String(row.id));
  const tables:ArchivedTable[]=[],budget={rows:0,bytes:0};
  for(const definition of definitions(applications)){
    const columns=(await session.execute({kind:'columnNames',table:definition.table})).rows.map(row=>row.name);
    if(JSON.stringify(columns)!==JSON.stringify(definition.columns.map(column=>column.name)))throw new Error('Foundation schema drift requires review before backup');
    const rows=await readRows(session,definition,budget),identity=definition.columns.find(column=>column.identity);
    const floor=identity?String((await session.execute({kind:'identityState',table:definition.table,column:identity.name})).rows[0].floor):null;
    tables.push({name:definition.table,rows,digest:digest(rows),identityFloor:floor});
  }
  const archive={version:1 as const,scope:'system-foundation-only' as const,schemaDigest:schemaDigest(),createdAt:Date.now(),tables};
  requiredSeedRows(archive);
  const text=JSON.stringify(archive);if(Buffer.byteLength(text)>MAX_BYTES)throw new Error('Foundation backup exceeds safety limits');
  return {scope:archive.scope,envelope:encryptPostgresSecret(text,key,'system-foundation-backup','v1'),tables:archive.tables.length,rows:archive.tables.reduce((sum,table)=>sum+table.rows.length,0)};
}
function validateArchive(envelope:string,key:string):{archive:Archive;definitions:Definition[]}{
  if(typeof envelope!=='string'||envelope.length>MAX_BYTES*2)throw new Error('Invalid foundation backup size');
  let archive:Archive;
  try{const text=decryptPostgresSecret(envelope,key,'system-foundation-backup','v1');if(Buffer.byteLength(text)>MAX_BYTES)throw new Error();archive=JSON.parse(text);}catch{throw new Error('Foundation backup could not be authenticated');}
  const legacy=archive?.schemaDigest===digest(SYSTEM_FOUNDATION_BASE_MIGRATIONS);
  if(archive?.version!==1||archive.scope!=='system-foundation-only'||(!legacy&&archive.schemaDigest!==schemaDigest())||!Array.isArray(archive.tables)||archive.tables.length>MAX_TABLES)throw new Error('Incompatible foundation backup');
  const applications=archive.tables.find(table=>table.name==='_applications');
  const applicationDefinition=SYSTEM_FOUNDATION_MIGRATIONS.flatMap(migration=>migration.commands).find((command):command is Definition=>command.kind==='createTable'&&command.table==='_applications')!;
  if(!applications||!Array.isArray(applications.rows)||applications.rows.length>200)throw new Error('Missing application catalogue');
  const ids=applications.rows.map(row=>String(normalize(applicationDefinition,row)[0]));
  const expected=definitions(ids,legacy?SYSTEM_FOUNDATION_BASE_MIGRATIONS:SYSTEM_FOUNDATION_ARCHIVE_MIGRATIONS);
  if(archive.tables.length!==expected.length||new Set(archive.tables.map(table=>table.name)).size!==expected.length)throw new Error('Invalid backup table catalogue');
  const byName=new Map(archive.tables.map(table=>[table.name,table]));
  let total=0;
  for(const definition of expected){
    const table=byName.get(definition.table);
    if(!table||!Array.isArray(table.rows))throw new Error('Missing foundation backup table');
    total+=table.rows.length;if(total>MAX_ROWS)throw new Error('Foundation backup exceeds safety limits');
    table.rows=canonical(table.rows.map(row=>normalize(definition,row)));
    if(table.digest!==digest(table.rows))throw new Error('Foundation backup checksum mismatch');
    const identity=definition.columns.find(column=>column.identity);
    if(identity){if(typeof table.identityFloor!=='string')throw new Error('Missing identity state');identityFloor(table.identityFloor);}else if(table.identityFloor!==null)throw new Error('Unexpected identity state');
  }
  requiredSeedRows(archive);
  return {archive,definitions:expected};
}
export function inspectSystemFoundationBackup(envelope:string,key:string){
  const {archive}=validateArchive(envelope,key);
  return {
    verified:true as const,scope:archive.scope,createdAt:archive.createdAt,
    tables:archive.tables.map(table=>({name:table.name,rows:table.rows.length,digest:table.digest})),
    totalRows:archive.tables.reduce((sum,table)=>sum+table.rows.length,0),
  };
}
/** Restore into an empty isolated target only. Existing accounts/data are never replaced. */
export async function restoreSystemFoundationBackup(database:UniversalDatabase,envelope:string,key:string){
  const validated=validateArchive(envelope,key);
  const byName=new Map(validated.archive.tables.map(table=>[table.name,table]));
  try{return await withoutAudit(()=>database.transaction(async session=>{
    await session.execute({kind:'migrationLock'});await session.execute({kind:'assertEmptySchema'});
    const staged:UniversalDatabase={provider:database.provider,execute:query=>session.execute(query),transaction:operation=>operation(session),close:async()=>{throw new Error('Cannot close an active restore session');}};
    await initializeSystemFoundation(staged);
    for(const [table,column,value] of [['_app_settings','id',1],['_applications','id','default'],['_roles','name','owner']] as const)await session.execute({kind:'delete',table,filters:[{column,operator:'eq',value}]});
    const applications=byName.get('_applications')!;
    for(const row of applications.rows)if(row[0]!=='default')for(const command of applicationMetadataCommands(String(row[0])))await session.execute(command);
    const versions=validated.definitions.find(definition=>definition.table==='_release_data_versions')!;
    const ordered=validated.definitions.filter(definition=>definition!==versions);
    for(const definition of ordered){
      const table=byName.get(definition.table)!;
      for(const row of table.rows)await session.execute({kind:'insert',table:table.name,values:Object.fromEntries(definition.columns.map((column,index)=>[column.name,row[index]]))});
    }
    await session.execute({kind:'installSystemHooks'});
    const existing=(await session.execute({kind:'select',table:'_release_data_versions',columns:['table_name'],limit:1000})).rows;
    // Only the freshly-created target is cleared. No broad delete operation is exposed.
    for(const row of existing)await session.execute({kind:'delete',table:'_release_data_versions',filters:[{column:'table_name',operator:'eq',value:String(row.table_name)}]});
    const versionData=byName.get('_release_data_versions')!;
    for(const row of versionData.rows)await session.execute({kind:'insert',table:'_release_data_versions',values:Object.fromEntries(versions.columns.map((column,index)=>[column.name,row[index]]))});
    for(const definition of validated.definitions){
      const table=byName.get(definition.table)!;
      const identity=definition.columns.find(column=>column.identity);
      if(identity)await session.execute({kind:'setIdentityFloor',table:table.name,column:identity.name,floor:table.identityFloor!});
      const rows=await readRows(session,definition,{rows:0,bytes:0});
      if(rows.length!==table.rows.length||digest(rows)!==table.digest)throw new Error('Restored foundation integrity check failed');
    }
    return {scope:'system-foundation-only' as const,verified:true,tables:validated.archive.tables.length,rows:validated.archive.tables.reduce((sum,table)=>sum+table.rows.length,0)};
  }));}catch(error){
    const code=(error as {code?:string})?.code;
    if(typeof code==='string'&&(/^[0-9A-Z]{5}$/.test(code)||code.startsWith('SQLITE_')))throw new Error('Foundation restore failed database validation');
    throw error;
  }
}
