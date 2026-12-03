const {randomBytes}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

async function readManagedTableDefinitions(sourceDatabase){
  const tables=(await sourceDatabase.execute({
    kind:'select',table:'_tables',columns:['name'],
    filters:[{column:'source_kind',operator:'eq',value:'INTERNAL_DATABASE'}],
    order:[{column:'name'}],limit:200,
  })).rows;
  const result=[];
  for(const table of tables){
    const name=String(table.name);
    const cols=(await sourceDatabase.execute({
      kind:'select',table:'_columns',
      columns:['name','label','type','ref_table','required','options','is_virtual','is_key','is_label','is_editable','is_unique'],
      filters:[{column:'table_name',operator:'eq',value:name}],
      order:[{column:'pos'},{column:'id'}],limit:200,
    })).rows;
    result.push({name,columns:cols});
  }
  return result;
}

async function migrateSqliteToPostgres({sourceDatabase,targetDatabase,mode='dry-run',migrationId='cutover-'+Date.now(),encryptionKey=randomBytes(32).toString('hex')}){
  const {exportSystemFoundationBackup,inspectSystemFoundationBackup,restoreSystemFoundationBackup}=require('../.test-build/system-foundation-backup.js');
  const {migrateManagedData,rehearseManagedMigration}=require('../.test-build/managed-data-migration.js');
  const started=Date.now();
  const tables=await readManagedTableDefinitions(sourceDatabase);

  if(mode==='verify'){
    const report=[];
    let matched=true;
    for(const table of tables){
      const physical='t_'+table.name;
      const sourceCount=Number((await sourceDatabase.execute({kind:'countRows',table:physical})).rows[0].count);
      const targetCount=Number((await targetDatabase.execute({kind:'countRows',table:physical})).rows[0].count);
      const sourceFloor=String((await sourceDatabase.execute({kind:'identityState',table:physical,column:'id'})).rows[0].floor);
      const targetFloor=String((await targetDatabase.execute({kind:'identityState',table:physical,column:'id'})).rows[0].floor);
      const ok=sourceCount===targetCount&&sourceFloor===targetFloor;
      if(!ok)matched=false;
      report.push({name:table.name,sourceCount,targetCount,sourceFloor,targetFloor,matched:ok});
    }
    return {mode:'verify',matched,tables:report,durationMs:Date.now()-started};
  }

  const exported=await exportSystemFoundationBackup(sourceDatabase,encryptionKey);
  const inspected=inspectSystemFoundationBackup(exported.envelope,encryptionKey);

  if(mode==='dry-run'){
    let managedRows=0;
    if(tables.length){
      const rehearsed=await rehearseManagedMigration(sourceDatabase,targetDatabase,{
        migrationId:migrationId+'-rehearsal',
        sourceIdentity:'sqlite-source',
        targetIdentity:'postgres-target',
        tables,
      });
      managedRows=rehearsed.result.rows;
    }
    return {
      mode:'dry-run',verified:inspected.verified,
      foundationTables:exported.tables,foundationRows:exported.rows,
      managedTables:tables.length,managedRows,durationMs:Date.now()-started,
    };
  }

  if(mode==='execute'){
    await restoreSystemFoundationBackup(targetDatabase,exported.envelope,encryptionKey);
    let managedRows=0,digests={};
    if(tables.length){
      const migrated=await migrateManagedData(sourceDatabase,targetDatabase,{
        migrationId,
        sourceIdentity:'sqlite-source',
        targetIdentity:'postgres-target',
        tables,
        allowFoundationSchema:true,
      });
      managedRows=migrated.rows;
      digests=migrated.tables;
      await targetDatabase.execute({kind:'installSystemHooks'});
    }
    return {
      mode:'execute',verified:true,
      foundationTables:exported.tables,foundationRows:exported.rows,
      managedTables:tables.length,managedRows,digests,durationMs:Date.now()-started,
    };
  }

  throw new Error('Unsupported mode: '+mode+' (use --dry-run, --execute, or --verify)');
}

async function cli(){
  const args=process.argv.slice(2);
  const mode=args.includes('--execute')?'execute':args.includes('--verify')?'verify':'dry-run';
  const migrationId=process.env.MIGRATION_ID||'cutover-'+Date.now();
  const {openSqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
  const {PostgresAdapter}=require('../.test-build/postgres-adapter.js');
  const {systemDatabaseConfiguration}=require('../.test-build/database-config.js');
  const sourcePath=resolve(process.env.NOCODE_DB_PATH||'data.db');
  const pgConfig=systemDatabaseConfiguration({...process.env,SYSTEM_DB_PROVIDER:'postgresql'});
  const hosts=(process.env.SYSTEM_DATABASE_APPROVED_HOSTS||'').split(',').map(item=>item.trim()).filter(Boolean);
  if(!hosts.length)throw new Error('SYSTEM_DATABASE_APPROVED_HOSTS is required');
  const ca=process.env.SYSTEM_DATABASE_CA_FILE?readFileSync(process.env.SYSTEM_DATABASE_CA_FILE,'utf8'):process.env.SYSTEM_DATABASE_CA?.replace(/\\n/g,'\n');
  const url=new URL(pgConfig.connectionString);
  const schema=process.env.SYSTEM_DATABASE_SCHEMA?.trim()||'public';

  const sourceDatabase=openSqliteDatabaseAdapter(sourcePath);
  const pgAdapter=new PostgresAdapter({
    host:url.hostname,port:Number(url.port||5432),
    database:decodeURIComponent(url.pathname.slice(1)),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
    ca,poolMax:pgConfig.poolMax,queryTimeoutMs:pgConfig.queryTimeoutMs,
  },hosts);
  const targetDatabase=pgAdapter.universal(schema);
  try{
    const result=await migrateSqliteToPostgres({sourceDatabase,targetDatabase,mode,migrationId});
    console.log(JSON.stringify(result,null,2));
  }finally{
    await sourceDatabase.close();
    await targetDatabase.close();
  }
}

if(require.main===module){
  cli().catch(error=>{console.error('Migration failed:',error.message);process.exit(1);});
}

module.exports={migrateSqliteToPostgres,readManagedTableDefinitions};
