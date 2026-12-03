import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {databaseIdentifier} from './database-core';
import {AUDIT_TABLES,auditEntries} from './audit-schema';
import {isReleaseTrackedGlobal,releaseRevisionTriggers} from './release-data-revisions';
import {auditContext} from './audit-context';

const qualified=(schema:string,table:string)=>databaseIdentifier(schema)+'.'+databaseIdentifier(table);
export const postgresAuditFunctionName=(table:string)=>'_nocode_audit_'+createHash('sha256').update(table).digest('hex').slice(0,24);
const userFields=new Set(['id','name','email','role','active']);
export function postgresRevisionFunctionBody(schema:string){return `BEGIN INSERT INTO ${qualified(schema,'_release_data_versions')} AS versions(table_name,revision) VALUES(TG_TABLE_NAME,1) ON CONFLICT(table_name) DO UPDATE SET revision=versions.revision+1; RETURN NULL; END`;}
export async function installPostgresSystemHooks(client:PoolClient,schema:string){
  const tables=await client.query<{name:string;columns:string[]}>(`SELECT c.relname AS name,array_agg(a.attname::text ORDER BY a.attnum) AS columns FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped WHERE n.nspname=$1 AND c.relkind IN ('r','p') GROUP BY c.relname ORDER BY c.relname`,[schema]);
  const runtime=new Set((await client.query<{name:string}>('SELECT name FROM '+qualified(schema,'_tables'))).rows.map(row=>'t_'+row.name));
  const revisionFunction=qualified(schema,'_nocode_release_revision');
  await client.query(`CREATE OR REPLACE FUNCTION ${revisionFunction}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$ ${postgresRevisionFunctionBody(schema)} $body$`);
  for(const table of tables.rows){
    if(isReleaseTrackedGlobal(table.name)||runtime.has(table.name)){
      for(const definition of releaseRevisionTriggers(table.name)){
        await client.query('DROP TRIGGER IF EXISTS '+databaseIdentifier(definition.name)+' ON '+qualified(schema,table.name));
        const operation=definition.name.endsWith('_insert')?'INSERT':definition.name.endsWith('_update')?'UPDATE':'DELETE';
        await client.query(`CREATE TRIGGER ${databaseIdentifier(definition.name)} AFTER ${operation} ON ${qualified(schema,table.name)} FOR EACH ROW EXECUTE FUNCTION ${revisionFunction}()`);
      }
    }
    const logical=table.name.replace(/^_a_[a-f0-9]{24}(?=_)/,'');
    if(!Object.hasOwn(AUDIT_TABLES,logical))continue;
    const fields=table.columns.filter(name=>logical==='_users'?userFields.has(name):name!=='list_reference_version'&&(logical!=='_automations'||!['next_run_at','owner_id'].includes(name)));
    const json=(row:string)=>'jsonb_build_object('+fields.map(name=>"'"+name+"',"+row+'.'+databaseIdentifier(name)).join(',')+')::text';
    const name=postgresAuditFunctionName(table.name),fn=qualified(schema,name);
    await client.query(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$ BEGIN IF current_setting('app_builder.audit_enabled',true)='1' THEN INSERT INTO pg_temp._nocode_audit_pending(table_name,operation,old_json,new_json) VALUES(TG_TABLE_NAME,lower(TG_OP),CASE WHEN TG_OP='INSERT' THEN NULL ELSE ${json('OLD')} END,CASE WHEN TG_OP='DELETE' THEN NULL ELSE ${json('NEW')} END); END IF; RETURN NULL; END $body$`);
    await client.query('DROP TRIGGER IF EXISTS '+databaseIdentifier(name)+' ON '+qualified(schema,table.name));
    await client.query(`CREATE TRIGGER ${databaseIdentifier(name)} AFTER INSERT OR UPDATE OR DELETE ON ${qualified(schema,table.name)} FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  }
}
export async function preparePostgresAudit(client:PoolClient){
  const enabled=!!auditContext()?.enabled;
  await client.query("SELECT pg_catalog.set_config('app_builder.audit_enabled',$1,true)",[enabled?'1':'0']);
  if(enabled)await client.query('CREATE TEMP TABLE IF NOT EXISTS _nocode_audit_pending(id bigint GENERATED ALWAYS AS IDENTITY,table_name text NOT NULL,operation text NOT NULL,old_json text,new_json text) ON COMMIT DROP');
  return enabled;
}
export async function flushPostgresAudit(client:PoolClient,schema:string){
  // A connection-local temporary table captures cascades and is discarded on rollback/commit.
  const pending=await client.query<{id:string;table_name:string;operation:string;old_json:string|null;new_json:string|null}>('SELECT * FROM pg_temp._nocode_audit_pending ORDER BY id LIMIT 10001');
  if(pending.rows.length>10000)throw new Error('Audit transaction exceeds safety limit');
  for(const row of pending.rows)for(const entry of auditEntries(row.table_name,row.operation,row.old_json,row.new_json)){
    const columns=Object.keys(entry),values=Object.values(entry);
    await client.query('INSERT INTO '+qualified(schema,'_audit_log')+' ('+columns.map(databaseIdentifier).join(',')+') VALUES ('+values.map((_,index)=>'$'+(index+1)).join(',')+')',values);
  }
  await client.query('DELETE FROM pg_temp._nocode_audit_pending');
}
