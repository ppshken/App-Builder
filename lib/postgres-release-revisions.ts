import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {databaseIdentifier} from './database-core';
import {isReleaseTrackedGlobal,releaseRevisionTriggers} from './release-data-revisions';
import {postgresRevisionFunctionBody} from './postgres-system-hooks';

const notReady=()=>new Error('ตัวติดตามข้อมูลก่อนเผยแพร่ไม่พร้อม กรุณารีสตาร์ทหรืออัปเกรดแอปก่อน');
/** A stamp is opaque and local to this database. It is not a cross-database checksum. */
export async function postgresReleaseRevisionStamp(client:PoolClient,schema:string,names:string[]){
  databaseIdentifier(schema);
  if(names.length>10000)throw new Error('Release revision table limit exceeded');
  const requested=[...new Set(names.map(name=>{databaseIdentifier('t_'+name);return 't_'+name;}))];
  const relations=await client.query<{name:string;oid:number}>(`SELECT c.relname AS name,c.oid,c.relkind AS kind,c.relfilenode,CASE WHEN c.relkind IN ('v','m') THEN pg_catalog.pg_get_viewdef(c.oid,false) ELSE '' END AS view_definition FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m') ORDER BY c.relname LIMIT 100001`,[schema]);
  if(relations.rows.length>100000)throw new Error('Release revision schema limit exceeded');
  if(requested.some(name=>!relations.rows.some(row=>row.name===name)))throw notReady();
  const tables=[...new Set([...requested,...relations.rows.filter(row=>isReleaseTrackedGlobal(row.name)).map(row=>row.name)])].sort();
  const triggers=await client.query(`SELECT c.relname AS table_name,t.tgname AS name,t.oid::text AS trigger_id,t.xmin::text AS trigger_version,p.oid::text AS function_id,p.xmin::text AS function_version,t.tgdeferrable AS deferrable,t.tginitdeferred AS initially_deferred,t.tgconstraint<>0 AS constraint_trigger,p.provolatile AS volatility,p.prokind AS function_kind,p.proparallel AS parallel,t.tgenabled AS enabled,t.tgtype::integer AS type,t.tgqual IS NULL AS unconditional,t.tgnargs AS arguments,t.tgattr::text AS attributes,pg_catalog.encode(t.tgargs,'hex') AS argument_data,p.proname AS function_name,p.prosrc AS body,p.proconfig AS config,p.prosecdef AS security_definer,p.pronargs AS function_arguments,p.prorettype='pg_catalog.trigger'::regtype AS returns_trigger,l.lanname AS language,pn.nspname AS function_schema FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid JOIN pg_catalog.pg_namespace pn ON pn.oid=p.pronamespace JOIN pg_catalog.pg_language l ON l.oid=p.prolang WHERE n.nspname=$1 AND NOT t.tgisinternal ORDER BY c.relname,t.tgname LIMIT 100001`,[schema]);
  const byName=new Map(triggers.rows.map(row=>[row.table_name+'\0'+row.name,row]));
  for(const table of tables)for(const definition of releaseRevisionTriggers(table)){
    const row=byName.get(table+'\0'+definition.name);
    const type=definition.name.endsWith('_insert')?5:definition.name.endsWith('_update')?17:9;
    if(!row||row.deferrable||row.initially_deferred||row.constraint_trigger||row.volatility!=='v'||row.function_kind!=='f'||row.parallel!=='u'||row.enabled!=='O'||row.type!==type||!row.unconditional||Number(row.arguments)!==0||row.attributes!==''||row.argument_data!==''||row.function_schema!==schema||row.function_name!=='_nocode_release_revision'||row.body.trim()!==postgresRevisionFunctionBody(schema)||JSON.stringify(row.config)!==JSON.stringify(['search_path=pg_catalog'])||row.security_definer||Number(row.function_arguments)!==0||!row.returns_trigger||row.language!=='plpgsql')throw notReady();
  }
  // Include object identity to catch drop/recreate even if the SQL shape is identical.
  const definitions=await client.query(`SELECT 'column' AS kind,c.oid::text AS object_id,c.relname AS table_name,a.attnum::text AS position,a.attname AS name,pg_catalog.format_type(a.atttypid,a.atttypmod) AS definition,a.attnotnull::text AS detail,a.attidentity::text||a.attgenerated::text AS flags,COALESCE(pg_catalog.pg_get_expr(d.adbin,d.adrelid),'') AS expression,a.xmin::text AS version FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum LIMIT 100001`,[schema]);
  if(definitions.rows.length>100000)throw new Error('Release revision column limit exceeded');
  const constraints=await client.query(`SELECT c.oid::text AS id,c.conrelid::text AS table_id,c.conname AS name,pg_catalog.pg_get_constraintdef(c.oid,false) AS definition,c.xmin::text AS version FROM pg_catalog.pg_constraint c JOIN pg_catalog.pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=$1 ORDER BY c.conrelid,c.conname LIMIT 100001`,[schema]);
  const indexes=await client.query(`SELECT i.indexrelid::text AS id,i.indrelid::text AS table_id,pg_catalog.pg_get_indexdef(i.indexrelid) AS definition,i.indisvalid AS valid,i.xmin::text AS version FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 ORDER BY i.indrelid,i.indexrelid LIMIT 100001`,[schema]);
  if(constraints.rows.length>100000||indexes.rows.length>100000||triggers.rows.length>100000)throw new Error('Release revision metadata limit exceeded');
  const fingerprint=createHash('sha256').update(JSON.stringify([relations.rows,definitions.rows,constraints.rows,indexes.rows,triggers.rows])).digest('hex');
  const versions=await client.query<{table_name:string;revision:string}>('SELECT table_name,revision::text FROM '+databaseIdentifier(schema)+'._release_data_versions WHERE table_name=ANY($1::text[]) ORDER BY table_name',[tables]);
  const revision=new Map(versions.rows.map(row=>[row.table_name,row.revision]));
  return JSON.stringify(['postgresql-revision-v1',schema,fingerprint,tables.map(table=>[table,revision.get(table)??'0'])]);
}
