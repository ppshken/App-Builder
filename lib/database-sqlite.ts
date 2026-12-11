import Database from 'better-sqlite3';
import {compileDatabaseQuery,databaseIdentifier,managedListSourceTables, type DatabaseQuery, type DatabaseSession, type UniversalDatabase} from './database-core';
import {identityFloor} from './database-identity';
import {installAuditing} from './audit-schema';
import {installReleaseRevisionTracking,releaseRevisionStamp} from './release-data-revisions';
import {APPLICATION_CONFIG_DROP_ORDER,applicationTable,validApplicationId} from './application-context';
import {invalidateCachesForPhysicalTables} from './server-cache';

export function openSqliteDatabaseAdapter(path:string) {
  const database=new Database(path);
  try {database.pragma('foreign_keys=ON');database.pragma('busy_timeout=5000');return sqliteDatabaseAdapter(database,true);}
  catch(error){database.close();throw error;}
}

/** Owns the scheduling boundary. The supplied connection must not be used elsewhere concurrently. */
export function sqliteDatabaseAdapter(database: Database.Database, ownsConnection = false): UniversalDatabase {
  let tail: Promise<unknown> = Promise.resolve(), closed = false;
  const enqueue = <T>(operation: () => T | Promise<T>): Promise<T> => {
    const result=tail.then(()=>{if(closed) throw new Error('Database adapter closed'); return operation();});
    tail=result.catch(()=>{}); return result;
  };
  let activeTxTouched: Set<string> | null = null;
  const noteWrite = (tableName: string | undefined, query?: DatabaseQuery) => {
    if (!tableName) return;
    if (tableName === '_sessions' && query?.kind === 'update' && Object.keys(query.values).every(k => k === 'last_seen')) return;
    if (activeTxTouched) activeTxTouched.add(tableName);
    else invalidateCachesForPhysicalTables([tableName]);
  };
  const execute = async (query: DatabaseQuery) => {
    if(query.kind==='dropApplicationConfig'){
      if(!database.inTransaction||!database.pragma('foreign_keys',{simple:true}))throw new Error('Application removal requires a transaction with foreign keys enabled');
      if(!validApplicationId(query.appId)||query.appId==='default')throw new Error('Invalid application removal scope');
      for(const logical of APPLICATION_CONFIG_DROP_ORDER)database.exec('DROP TABLE '+databaseIdentifier(applicationTable(query.appId,logical)));
      noteWrite('*');
      return {rows:[],affected:0};
    }
    if(query.kind==='managedImportMode'){
      if(!database.inTransaction||!database.pragma('foreign_keys',{simple:true}))throw new Error('Managed import requires a transaction with foreign keys enabled');
      if(!query.enabled)for(const table of query.tables)if((database.pragma('foreign_key_check('+databaseIdentifier(table.table)+')') as unknown[]).length)throw new Error('Managed import has invalid references');
      database.pragma('defer_foreign_keys='+(query.enabled?'ON':'OFF'));return {rows:[],affected:0};
    }
    if(query.kind==='createManagedSchema'){
      if(!database.inTransaction||!database.pragma('foreign_keys',{simple:true}))throw new Error('Managed schema requires a transaction with foreign keys enabled');
      for(const table of query.tables)database.exec(compileDatabaseQuery('sqlite',table).text.replace('CREATE TABLE IF NOT EXISTS ','CREATE TABLE '));
      for(const index of query.indexes)database.exec(compileDatabaseQuery('sqlite',index).text.replace('IF NOT EXISTS ',''));
      noteWrite('*');
      return {rows:[],affected:0};
    }
    if(query.kind==='assertEmptySchema'){
      if((database.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE name NOT GLOB 'sqlite_*'").get() as {count:number}).count)throw new Error('Restore target must be an empty schema');
      return {rows:[],affected:0};
    }
    if(query.kind==='identityState'||query.kind==='setIdentityFloor'){
      const table=databaseIdentifier(query.table),column=databaseIdentifier(query.column);
      const definition=database.prepare("SELECT sql FROM sqlite_master WHERE name=? AND type='table'").get(query.table) as {sql:string}|undefined;
      if(query.column!=='id'||!definition||!/AUTOINCREMENT/i.test(definition.sql))throw new Error('Table does not have an identity column');
      const maximum=String((database.prepare('SELECT CAST(MAX(COALESCE(MAX('+column+'),0),0) AS TEXT) AS value FROM '+table).get() as {value:string}).value);
      const sequence=(database.prepare('SELECT CAST(seq AS TEXT) AS value FROM sqlite_sequence WHERE name=?').get(query.table) as {value:string}|undefined)?.value??'0';
      const current=identityFloor(maximum)>identityFloor(sequence)?maximum:sequence;
      if(query.kind==='identityState')return {rows:[{floor:current}],affected:0};
      if(!database.inTransaction)throw new Error('Identity restore requires a transaction');
      const value=identityFloor(query.floor)>identityFloor(current)?query.floor:current;
      if(!database.prepare('UPDATE sqlite_sequence SET seq=CAST(? AS INTEGER) WHERE name=?').run(value,query.table).changes)database.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES(?,CAST(? AS INTEGER))').run(query.table,value);
      return {rows:[],affected:0};
    }
    if(query.kind==='authAttemptLock'||query.kind==='releaseWriteFence'||query.kind==='lockManagedListSources'){
      if(!database.inTransaction)throw new Error('Write lock requires an explicit transaction');
      if(query.kind==='lockManagedListSources')managedListSourceTables(query.tables);
      return {rows:[],affected:0};
    }
    if(query.kind==='installSystemHooks'){installAuditing(database);installReleaseRevisionTracking(database);return {rows:[],affected:0};}
    if(query.kind==='releaseRevisionState'){return {rows:[{stamp:releaseRevisionStamp(database,query.tables)}],affected:0};}
    if(query.kind==='select'&&query.lock&&!database.inTransaction)throw new Error('Row lock requires an explicit transaction');
    const sql=compileDatabaseQuery('sqlite',query), statement=database.prepare(sql.text);
    if(query.kind==='insert'&&query.returning?.length){
      const rows=statement.all(...sql.values) as Record<string,unknown>[];
      noteWrite(query.table,query);
      return {rows,affected:rows.length};
    }
    if(query.kind==='select'||query.kind==='aggregate'||query.kind==='migrationLock'||query.kind==='tableExists'||query.kind==='columnNames'||query.kind==='countRows'||query.kind==='listReferenceCheck') return {rows:statement.all(...sql.values) as Record<string,unknown>[],affected:0};
    if(query.kind==='createTable'||query.kind==='createIndex'){statement.run();noteWrite(query.table,query);return {rows:[],affected:0};}
    const changes=statement.run(...sql.values).changes;
    if('table' in query&&typeof query.table==='string')noteWrite(query.table,query);
    return {rows:[],affected:changes};
  };
  return {
    provider:'sqlite', execute:query=>enqueue(()=>execute(query)),
    transaction:operation=>enqueue(async()=>{
      database.exec('BEGIN IMMEDIATE'); let active=true;
      const touched=new Set<string>();
      activeTxTouched=touched;
      const session:DatabaseSession={execute:query=>active?execute(query):Promise.reject(new Error('Transaction session closed'))};
      try {const result=await operation(session); active=false; activeTxTouched=null; database.exec('COMMIT'); if(touched.size>0)invalidateCachesForPhysicalTables(touched); return result;}
      catch(error) {active=false; activeTxTouched=null; database.exec('ROLLBACK'); throw error;}
    }),
    close:()=>enqueue(()=>{closed=true;if(ownsConnection) database.close();}),
  };
}
