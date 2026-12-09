import {Pool, type PoolClient} from 'pg';
import {postgresPage,postgresIdentifier, type PostgresTable} from './postgres-query';
import {compileDatabaseQuery,managedListSourceTables, type DatabaseQuery, type DatabaseSession, type UniversalDatabase} from './database-core';
import {installPostgresSystemHooks,preparePostgresAudit,flushPostgresAudit,postgresAuditFunctionName} from './postgres-system-hooks';
import {APPLICATION_CONFIG_DROP_ORDER,applicationTable,validApplicationId} from './application-context';
import {postgresReleaseRevisionStamp} from './postgres-release-revisions';
import {postgresIdentityState} from './postgres-identity';
import {managedForeignKeyName} from './managed-foreign-key';
import {releaseRevisionTriggers} from './release-data-revisions';
import {invalidateCachesForPhysicalTables} from './server-cache';

export type PostgresConnection = {host: string; port: number; database: string; user: string; password: string; ca?: string;poolMax?:number;queryTimeoutMs?:number};
/** One instance per managed connection; never expose this configuration to clients. */
export class PostgresAdapter {
  private readonly pool: Pool;
  private readonly hookSchemas=new Set<string>();
  constructor(config: PostgresConnection, approvedHosts: readonly string[]) {
    if (!approvedHosts.includes(config.host) || !config.host || !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) throw new Error('PostgreSQL host is not approved');
    const maximum=config.poolMax??4,timeout=config.queryTimeoutMs??15000;
    if(!Number.isInteger(maximum)||maximum<1||maximum>100||!Number.isInteger(timeout)||timeout<1||timeout>300000)throw new Error('Invalid PostgreSQL pool configuration');
    this.pool = new Pool({...config, ssl: {rejectUnauthorized: true, ...(config.ca ? {ca: config.ca} : {})}, max: maximum, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, statement_timeout: timeout, query_timeout: timeout+1000, application_name: 'app-builder'});
    // Idle connection errors must not terminate the process or expose credentials.
    this.pool.on('error', () => {});
  }
  async testConnection() { await this.pool.query('SELECT 1'); return {connected: true as const}; }
  async disconnect() { await this.pool.end(); }
  universal(schema = 'public'): UniversalDatabase {
    const execute = async (query:DatabaseQuery, client?:PoolClient,state?:{hooks:boolean;touchedTables:Set<string>}) => {
      const markTouched=(tableName:string)=>{
        if(state)state.touchedTables.add(tableName);
        else invalidateCachesForPhysicalTables([tableName]);
      };
      if(query.kind==='managedCustomTriggers'){
        const table=postgresIdentifier(schema)+'.'+postgresIdentifier(query.table);
        const result=await (client??this.pool).query(`
          SELECT tgname AS name FROM pg_catalog.pg_trigger
          WHERE tgrelid=pg_catalog.to_regclass($1) AND NOT tgisinternal AND NOT(tgname=ANY($2::text[]))
          ORDER BY tgname LIMIT 1`,[table,releaseRevisionTriggers(query.table).map(trigger=>trigger.name)]);
        return {rows:result.rows,affected:0};
      }
      if(query.kind==='renameManagedTable'||query.kind==='replaceColumnStorage'){
        if(!client)throw new Error('Managed schema changes require a transaction');
        const qualified=(name:string)=>postgresIdentifier(schema)+'.'+postgresIdentifier(name);
        const table=qualified(query.table);
        if(query.kind==='renameManagedTable'){
          for(const trigger of releaseRevisionTriggers(query.table)){
            await client.query('DROP TRIGGER IF EXISTS '+postgresIdentifier(trigger.name)+' ON '+table);
          }
          await client.query('ALTER TABLE '+table+' RENAME TO '+postgresIdentifier(query.to));
        }else{
          const column=postgresIdentifier(query.column),temporary=postgresIdentifier(query.temporary);
          const types={text:'TEXT',real:'DOUBLE PRECISION',integer:'INTEGER',bigint:'BIGINT'};
          const type=types[query.type];
          if(!type||query.column==='id'||query.column===query.temporary)throw new Error('Invalid managed column conversion');
          const keys=await client.query<{name:string;target:string;schema:string;columns:number;targetColumn:string}>(`
            SELECT k.conname AS name,p.relname AS target,n.nspname AS schema,cardinality(k.conkey) AS columns,f.attname AS "targetColumn"
            FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class p ON p.oid=k.confrelid
            JOIN pg_catalog.pg_namespace n ON n.oid=p.relnamespace
            JOIN pg_catalog.pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=ANY(k.conkey)
            JOIN pg_catalog.pg_attribute f ON f.attrelid=k.confrelid AND f.attnum=k.confkey[1]
            WHERE k.conrelid=pg_catalog.to_regclass($1) AND k.contype='f' AND a.attname=$2`,[table,query.column]);
          if(keys.rows.length>1||keys.rows.some(key=>key.schema!==schema||key.target!==query.previousRef||key.columns!==1||key.targetColumn!=='id')){
            throw new Error('Managed column has an incompatible foreign key');
          }
          for(const key of keys.rows)await client.query('ALTER TABLE '+table+' DROP CONSTRAINT '+postgresIdentifier(key.name));
          await client.query('ALTER TABLE '+table+' ALTER COLUMN '+column+' TYPE '+type+' USING CAST('+temporary+' AS '+type+')');
          await client.query('ALTER TABLE '+table+' DROP COLUMN '+temporary);
          if(query.nextRef)await client.query('ALTER TABLE '+table+' ADD FOREIGN KEY ('+column+') REFERENCES '+qualified(query.nextRef)+' ("id")');
        }
        markTouched('*');
        return {rows:[],affected:0};
      }
      if(query.kind==='dropApplicationConfig'){
        if(!client)throw new Error('Application removal requires an explicit transaction');
        if(!validApplicationId(query.appId)||query.appId==='default')throw new Error('Invalid application removal scope');
        const prefix=postgresIdentifier(schema)+'.';
        for(const logical of APPLICATION_CONFIG_DROP_ORDER){
          const table=applicationTable(query.appId,logical);
          await client.query('DROP TABLE '+prefix+postgresIdentifier(table)+' RESTRICT');
          await client.query('DROP FUNCTION IF EXISTS '+prefix+postgresIdentifier(postgresAuditFunctionName(table))+'() RESTRICT');
        }
        markTouched('*');
        return {rows:[],affected:0};
      }
      if(query.kind==='managedImportMode'){
        if(!client)throw new Error('Managed import requires a transaction');
        if(!query.enabled)await client.query('SET CONSTRAINTS ALL IMMEDIATE');
        for(const table of query.tables)for(const [index,key] of (table.foreignKeys??[]).entries())await client.query('ALTER TABLE '+postgresIdentifier(schema)+'.'+postgresIdentifier(table.table)+' ALTER CONSTRAINT '+postgresIdentifier(managedForeignKeyName(table.table,index,key))+(query.enabled?' DEFERRABLE INITIALLY DEFERRED':' NOT DEFERRABLE INITIALLY IMMEDIATE'));
        if(query.enabled)await client.query('SET CONSTRAINTS ALL DEFERRED');
        return {rows:[],affected:0};
      }
      if(query.kind==='createManagedSchema'){
        if(!client)throw new Error('Managed schema requires a transaction');
        for(const table of query.tables)await client.query(compileDatabaseQuery('postgresql',{...table,foreignKeys:[]},schema).text.replace('CREATE TABLE IF NOT EXISTS ','CREATE TABLE '));
        for(const table of query.tables)for(const [index,key] of (table.foreignKeys??[]).entries()){
          const constraint=managedForeignKeyName(table.table,index,key);
          if(!['CASCADE','RESTRICT','NO ACTION'].includes(key.onDelete)||!key.columns.length||key.columns.length!==key.referencedColumns.length)throw new Error('Invalid managed foreign key');
          await client.query('ALTER TABLE '+postgresIdentifier(schema)+'.'+postgresIdentifier(table.table)+' ADD CONSTRAINT '+postgresIdentifier(constraint)+' FOREIGN KEY ('+key.columns.map(postgresIdentifier).join(',')+') REFERENCES '+postgresIdentifier(schema)+'.'+postgresIdentifier(key.table)+' ('+key.referencedColumns.map(postgresIdentifier).join(',')+') ON DELETE '+key.onDelete);
        }
        for(const index of query.indexes)await client.query(compileDatabaseQuery('postgresql',index,schema).text.replace('IF NOT EXISTS ',''));
        markTouched('*');
        return {rows:[],affected:0};
      }
      if(query.kind==='assertEmptySchema'){
        const result=await (client??this.pool).query<{count:string}>(`SELECT ((SELECT COUNT(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1)+(SELECT COUNT(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1))::text AS count`,[schema]);
        if(Number(result.rows[0].count))throw new Error('Restore target must be an empty schema');
        return {rows:[],affected:0};
      }
      if(query.kind==='identityState'||query.kind==='setIdentityFloor'){
        if(!client)throw new Error('Identity operation requires a transaction');
        return postgresIdentityState(client,schema,query.table,query.column,query.kind==='setIdentityFloor'?query.floor:undefined);
      }
      if(query.kind==='authAttemptLock'){
        if(!client)throw new Error('Login lock requires an explicit transaction');
        await client.query("SET LOCAL lock_timeout='5s'");
        await client.query('LOCK TABLE '+postgresIdentifier(schema)+'."_auth_attempts" IN SHARE ROW EXCLUSIVE MODE');
        return {rows:[],affected:0};
      }
      if(query.kind==='releaseWriteFence'){
        if(!client)throw new Error('Release fence requires a transaction');
        const tables=await client.query<{name:string}>(`SELECT c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p') ORDER BY c.relname LIMIT 10001`,[schema]);
        if(tables.rows.length>10000)throw new Error('Release fence table limit exceeded');
        await client.query("SET LOCAL lock_timeout='5s'");
        if(tables.rows.length)await client.query('LOCK TABLE '+tables.rows.map(row=>postgresIdentifier(schema)+'.'+postgresIdentifier(row.name)).join(',')+' IN SHARE ROW EXCLUSIVE MODE');
        return {rows:[],affected:0};
      }
      if(query.kind==='lockManagedListSources'){
        if(!client)throw new Error('List reference lock requires a transaction');
        const tables=managedListSourceTables(query.tables);
        const isolation=await client.query('SHOW transaction_isolation');
        // The scan after the lock must see source writes that committed while waiting.
        if(isolation.rows[0]?.transaction_isolation!=='read committed')throw new Error('List reference checks require READ COMMITTED');
        await client.query("SET LOCAL lock_timeout='5s'");
        await client.query('LOCK TABLE '+tables.map(table=>postgresIdentifier(schema)+'.'+postgresIdentifier(table)).join(', ')+' IN SHARE ROW EXCLUSIVE MODE');
        return {rows:[],affected:0};
      }
      if(query.kind==='releaseRevisionState'){
        if(!client)throw new Error('Revision capture requires a transaction');
        return {rows:[{stamp:await postgresReleaseRevisionStamp(client,schema,query.tables)}],affected:0};
      }
      if(query.kind==='installSystemHooks'){
        if(!client||!state)throw new Error('Hook installation requires a transaction');
        await installPostgresSystemHooks(client,schema);state.hooks=true;return {rows:[],affected:0};
      }
      if(query.kind==='select'&&query.lock&&!client)throw new Error('Row lock requires an explicit transaction');
      const mutation=['insert','insertMany','update','delete'].includes(query.kind);
      const audit=client&&state?.hooks&&mutation?await preparePostgresAudit(client):false;
      const sql=compileDatabaseQuery('postgresql',query,schema);
      const result=await (client ?? this.pool).query(sql.text,sql.values);
      if(audit)await flushPostgresAudit(client!,schema);
      if(mutation||['createTable','addColumn','dropColumn','dropTable'].includes(query.kind)){
        const tbl='table' in query&&typeof query.table==='string'?query.table:'*';
        if(!(tbl==='_sessions'&&query.kind==='update'))markTouched(tbl);
      }
      return {rows:result.rows,affected:query.kind==='select'?0:result.rowCount??0};
    };
    const transaction=async<T>(operation:(session:DatabaseSession)=>Promise<T>,options?:{readSnapshot:true})=>{
      const state={hooks:this.hookSchemas.has(schema),touchedTables:new Set<string>()};
      const result=await this.transaction(async client=>{
      if(options?.readSnapshot)await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      let active=true;
      const session:DatabaseSession={
        execute:query=>active?execute(query,client,state):Promise.reject(new Error('Transaction session closed')),
        async rehearse(operation){
          if(!active)throw new Error('Transaction session closed');
          const previousHooks=state.hooks;
          await client.query('SAVEPOINT release_rehearsal');
          try{
            await client.query("SET LOCAL lock_timeout='2s'");
            return await operation();
          }finally{
            await client.query('ROLLBACK TO SAVEPOINT release_rehearsal');
            await client.query('RELEASE SAVEPOINT release_rehearsal');
            state.hooks=previousHooks;
          }
        },
      };
      try {return await operation(session);} finally {active=false;}
      });
      if(state.hooks)this.hookSchemas.add(schema);
      if(state.touchedTables.size>0)invalidateCachesForPhysicalTables(state.touchedTables);
      return result;
    };
    return {provider:'postgresql',execute:query=>query.kind==='dropApplicationConfig'||query.kind==='releaseWriteFence'||query.kind==='authAttemptLock'||query.kind==='lockManagedListSources'?Promise.reject(new Error('Write operation requires an explicit transaction')):['select','tableExists','listReferenceCheck'].includes(query.kind)?execute(query):transaction(session=>session.execute(query)),close:()=>this.disconnect(),transaction};
  }
  async tables() {
    const result = await this.pool.query<{schema: string; name: string; kind: string}>(`SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND has_table_privilege(c.oid,'SELECT') ORDER BY n.nspname,c.relname LIMIT 1001`);
    if (result.rows.length > 1000) throw new Error('Schema discovery exceeds table limit');
    return result.rows;
  }
  async read(table: PostgresTable, input: Parameters<typeof postgresPage>[1]) {
    const query = postgresPage(table, input);
    return (await this.pool.query(query.text, query.values)).rows;
  }
  async describe(schema: string, name: string) {
    const relation = await this.pool.query<{oid: number; kind: string}>(`SELECT c.oid,c.relkind AS kind FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p','v','m') AND has_table_privilege(c.oid,'SELECT')`, [schema,name]);
    if (relation.rows.length !== 1) throw new Error('PostgreSQL table is unavailable');
    const {oid,kind} = relation.rows[0];
    const columns = await this.pool.query(`SELECT a.attname AS name, pg_catalog.format_type(a.atttypid,a.atttypmod) AS native_type, t.typname AS type_name, NOT a.attnotnull AS nullable, pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS default_expression, a.attidentity AS identity, a.attgenerated AS generated FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[oid]);
    const constraints = await this.pool.query(`SELECT c.conname AS name,c.contype AS type, ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,pos) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num ORDER BY k.pos) AS columns, rn.nspname AS referenced_schema, r.relname AS referenced_table, ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,pos) JOIN pg_catalog.pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.num ORDER BY k.pos) AS referenced_columns FROM pg_catalog.pg_constraint c LEFT JOIN pg_catalog.pg_class r ON r.oid=c.confrelid LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid=r.relnamespace WHERE c.conrelid=$1 AND c.contype IN ('p','u','f') ORDER BY c.conname`,[oid]);
    const indexes = await this.pool.query(`SELECT c.relname AS name,i.indisunique AS unique,i.indisprimary AS primary,pg_catalog.pg_get_indexdef(i.indexrelid) AS definition FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid WHERE i.indrelid=$1 ORDER BY c.relname`,[oid]);
    const primaryKey = (constraints.rows.find(item=>item.type==='p')?.columns ?? []) as string[];
    return {schema,name,kind,columns:columns.rows,primaryKey,foreignKeys:constraints.rows.filter(item=>item.type==='f'),indexes:indexes.rows,readOnly:!['r','p'].includes(kind)||primaryKey.length===0};
  }
  async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try { await client.query('BEGIN'); const result = await operation(client); await client.query('COMMIT'); return result; }
    catch (error) { try { await client.query('ROLLBACK'); } catch { discard = true; } throw error; }
    finally { client.release(discard); }
  }
}
