import {APPLICATION_CONFIG_TABLES,applicationTable,validApplicationId} from './application-context';
import {DATASET_OPERATIONS} from './application-dataset-access';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import type {DatabaseSession,DatabaseValue} from './database-core';
import {applicationEq as eq,readSystemApplicationAccess} from './system-application-access';
import {systemApplicationCard} from './system-application-catalog';
import {provisionNamedSystemApplication} from './system-application-management';
import {applicationMetadataCommands} from './system-application-metadata';
import {systemApplicationScope} from './system-application-scope';
import {SYSTEM_FOUNDATION_MIGRATIONS} from './system-metadata-schema';
import {systemMetadataRows} from './system-metadata-reader';
import {transformApplicationRow} from './application-clone-config';
import {cloneManagedApplicationTables} from './system-clone-managed-tables';

const roleTables=['_application_local_roles','_application_role_tables','_application_role_actions','_application_role_rows'];
const skipConfig=new Set(['_automation_jobs','_app_versions','_user_setting_values']);
const roleAndConfigDefinitions=SYSTEM_FOUNDATION_MIGRATIONS.flatMap(migration=>migration.commands)
  .filter(command=>command.kind==='createTable');
const denied=()=>new AuthError('ไม่มีสิทธิ์แก้ไขแอพนี้',403);

type Values=Record<string,DatabaseValue>;
function databaseValues(row:Record<string,unknown>):Values{
  for(const value of Object.values(row)){
    if(value!==null&&typeof value!=='string'&&typeof value!=='number'&&typeof value!=='bigint'&&typeof value!=='boolean'){
      throw new Error('Invalid application configuration value');
    }
  }
  return row as Values;
}

/** Caller holds the catalogue lock before authenticating. */
export async function cloneSystemApplication(session:DatabaseSession,user:AuthUser,sourceId:unknown,label:unknown,mode:unknown,includeData:unknown=false){
  if(typeof sourceId!=='string'||!validApplicationId(sourceId))throw new AuthError('รหัสแอปไม่ถูกต้อง');
  if((mode!=='shared'&&mode!=='new')||typeof includeData!=='boolean')throw new AuthError('เลือกรูปแบบฐานข้อมูลให้ถูกต้อง');
  const {rows}=await session.execute({kind:'select',table:'_applications',columns:['description'],filters:[eq('id',sourceId)],limit:1});
  const permissions=await readSystemApplicationAccess(session,user);
  if(!rows[0]||!permissions(sourceId).canManage)throw denied();
  if(mode==='new'&&includeData)await session.execute({kind:'releaseWriteFence'});
  const scope=await systemApplicationScope(session,user,sourceId);
  const datasets=Object.entries(scope.datasets??{}).filter(([,grant])=>grant.read);
  const linked=new Set((await systemMetadataRows(session,applicationTable(sourceId,'_table_overlays'),['table_name'],[],['table_name']))
    .map(row=>String(row.table_name)));
  if(mode==='new'&&includeData&&datasets.some(([,rights])=>!rights.export)){
    throw new AuthError('ต้องมีสิทธิ์ส่งออกทุกตารางก่อนคัดลอกข้อมูลเดิม',403);
  }
  for(const [name] of mode==='shared'?datasets:[]){
    const table=(await session.execute({kind:'select',table:'_tables',columns:['owner_app_id','source_kind'],filters:[eq('name',name)],limit:1})).rows[0];
    if(!table)throw new Error('Missing source dataset');
    if(table.source_kind==='EXTERNAL_REST_API')throw new AuthError('Live API แบ่งปันข้ามแอปไม่ได้ กรุณา Clone ฐานข้อมูลชุดใหม่');
    if(linked.has(name)&&!permissions(String(table.owner_app_id)).canManage)throw denied();
  }
  const target=await provisionNamedSystemApplication(session,label,String(rows[0].description));
  const mapping=mode==='new'
    ?await cloneManagedApplicationTables(session,sourceId,target.id,datasets.map(([name])=>name),includeData)
    :{};
  for(const [name,rights] of mode==='shared'?datasets:[]){
    const grants=Object.fromEntries(DATASET_OPERATIONS.map(operation=>['can_'+operation,Number(!!rights[operation])]));
    await session.execute({kind:'insert',table:'_application_datasets',values:{app_id:target.id,table_name:name,...grants}});
    if(linked.has(name))await session.execute({kind:'insert',table:'_table_shares',values:{target_app_id:target.id,table_name:name,...grants}});
  }

  const visible=new Set(datasets.map(([name])=>name));
  // Keep dependency order: Slices before Views and Actions before role grants.
  const config=applicationMetadataCommands(target.id).filter(command=>command.kind==='createTable');
  for(const logical of APPLICATION_CONFIG_TABLES){
    if(skipConfig.has(logical)||mode==='new'&&logical==='_table_overlays')continue;
    const table=applicationTable(target.id,logical),definition=config.find(item=>item.table===table)!;
    const sourceRows=await systemMetadataRows(session,applicationTable(sourceId,logical),definition.columns.map(column=>column.name),[],definition.primaryKey);
    for(const original of sourceRows){
      const row=mode==='new'?remapCloneRow(original,mapping,logical):original;
      if(logical==='_table_overlays'&&!visible.has(String(row.table_name)))continue;
      if(logical==='_app_settings'){
        const {id,...values}=databaseValues({...row,name:target.label});
        await session.execute({kind:'update',table,values,filters:[eq('id',1)]});
        continue;
      }
      if(logical==='_automations'){
        const workflow=JSON.parse(String(row.config_json));
        if(!workflow||typeof workflow!=='object'||Array.isArray(workflow))throw new Error('Invalid automation configuration');
        Object.assign(row,{enabled:0,owner_id:user.id,next_run_at:0,config_json:JSON.stringify({...workflow,enabled:false})});
      }
      await session.execute({kind:'insert',table,values:databaseValues(row)});
    }
  }
  for(const table of roleTables){
    const definition=roleAndConfigDefinitions.find(item=>item.table===table)!;
    const roleRows=await systemMetadataRows(session,table,definition.columns.map(column=>column.name),[eq('app_id',sourceId)],definition.primaryKey);
    for(const original of roleRows){
      const row=mode==='new'?remapCloneRow(original,mapping,table):original;
      await session.execute({kind:'insert',table,values:databaseValues({...row,app_id:target.id})});
    }
  }
  const security=(await session.execute({kind:'select',table:'_builder_security',columns:['separated'],filters:[eq('id',1)],limit:1})).rows[0];
  if(Number(security?.separated)===1){
    await session.execute({kind:'insert',table:'_application_builders',values:{app_id:target.id,user_id:user.id}});
  }else if(user.role!=='owner'){
    await session.execute({kind:'insert',table:'_application_roles',values:{app_id:target.id,role_name:user.role,can_use:1,builder:1}});
  }
  return {...await systemApplicationCard(session,target,true),table_mapping:mapping};
}

function remapCloneRow(row:Record<string,unknown>,mapping:Record<string,string>,logical:string){
  if(row.table_name&&!Object.hasOwn(mapping,String(row.table_name)))throw new AuthError('การตั้งค่าแอปอ้างถึงตารางที่ไม่ได้รวมอยู่ในสำเนา',409);
  return transformApplicationRow(row,mapping,logical);
}
