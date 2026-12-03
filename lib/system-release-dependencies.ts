import {isDeepStrictEqual} from 'node:util';
import {transformApplicationRow} from './application-clone-config';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import type {DatabaseFilter,DatabaseSchemaCommand,DatabaseSession,DatabaseValue} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {SYSTEM_FOUNDATION_BASE_MIGRATIONS} from './system-metadata-schema';
import {systemMetadataRows} from './system-metadata-reader';

type Values=Record<string,DatabaseValue>;
type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
const definitions=new Map(SYSTEM_FOUNDATION_BASE_MIGRATIONS.flatMap(migration=>migration.commands)
  .filter((command):command is Definition=>command.kind==='createTable').map(command=>[command.table,command]));
const scoped=['_slices','_views','_actions','_automations','_pdf_templates','_app_settings','_user_setting_defs'] as const;
const grants=['_role_tables','_role_row_rules','_application_role_tables','_application_role_rows','_application_datasets'] as const;

async function read(session:DatabaseSession,physical:string,logical=physical,filters:DatabaseFilter[]=[]){
  const def=definitions.get(logical)!;
  const rows=await systemMetadataRows(session,physical,def.columns.map(column=>column.name),filters,def.primaryKey) as Values[];
  return {physical,logical,keys:def.primaryKey,rows};
}

async function appMetadata(session:DatabaseSession,appId:string){
  const tables=await read(session,'_tables','_tables',[eq('owner_app_id',appId)]);
  const configurations=[tables];
  const names=tables.rows.map(row=>String(row.name));
  for(let offset=0;offset<names.length;offset+=250){
    configurations.push(await read(session,'_columns','_columns',[{column:'table_name',operator:'in',values:names.slice(offset,offset+250)}]));
  }
  for(const logical of scoped)configurations.push(await read(session,applicationTable(appId,logical),logical));
  for(const grant of grants){
    for(let offset=0;offset<names.length;offset+=250){
      configurations.push(await read(session,grant,grant,[{column:'table_name',operator:'in',values:names.slice(offset,offset+250)}]));
    }
  }
  return configurations;
}

export async function assertStructureScope(session:DatabaseSession,appId:string,table:string){
  const {rows:triggers}=await session.execute({kind:'managedCustomTriggers',table:'t_'+table});
  if(triggers.length)throw new AuthError('ตาราง '+table+' มี Trigger ที่เพิ่มนอก Builder กรุณาตรวจการทำงานของ Trigger ก่อนเผยแพร่',409);
  for(const [physical,app] of [['_application_datasets','app_id'],['_table_shares','target_app_id']] as const){
    const {rows}=await session.execute({kind:'select',table:physical,columns:[app],filters:[eq('table_name',table),
      {column:app,operator:'ne',value:appId}],limit:1});
    if(rows.length)throw new AuthError('ตาราง '+table+' เชื่อมกับแอปอื่น กรุณาตรวจผลกระทบที่แอปปลายทางก่อน',409);
  }
  const jobs=await session.execute({kind:'select',table:applicationTable(appId,'_automation_jobs'),columns:['id'],
    filters:[{column:'status',operator:'in',values:['queued','running']}],limit:1});
  if(jobs.rows.length)throw new AuthError('มี Automation รอทำงานในแอป กรุณารอให้เสร็จก่อนเปลี่ยนโครงสร้างเดิม',409);
}

const title=(logical:string,row:Values)=>logical+' · '+String(row.label||row.name||row.table_name||'');
const contains=(value:DatabaseValue,pattern:RegExp)=>typeof value==='string'&&pattern.test(value);
const dependency=(logical:string,row:Values)=>new AuthError('พบการใช้งานใน '+title(logical,row)+' กรุณาปรับการอ้างอิงนี้ก่อน',422);

export async function assertUnusedStructure(session:DatabaseSession,appId:string,table:string,column?:string){
  const configs=await appMetadata(session,appId);
  const ownerOf=(logical:string,row:Values)=>logical==='_tables'?row.name:row.table_name;
  const tableToken=new RegExp('(?:\\bRelated_|\\b)'+table+'(?:\\b|:)');
  const fieldToken=column?new RegExp('(?:\\[\\s*'+column+'\\s*\\]|"'+column+'")'):tableToken;
  const refColumn=configs.some(config=>config.logical==='_columns'&&config.rows.some(row=>row.table_name===table&&row.name===column&&row.type==='ref'));
  const relatedToken=refColumn?new RegExp('\\[Related_'+table+'(?:\\s*\\]|:'+column+'\\s*\\])'):undefined;
  const viewFields=new Set(['columns_json','sort_column','group_column','inline_ref']);
  const views=configs.find(config=>config.logical==='_views')!.rows;
  const removedViews=new Set(views.filter(row=>row.table_name===table).map(row=>String(row.name)));
  if(!column){
    const inbound=await session.execute({kind:'select',table:'_columns',columns:['table_name','name'],
      filters:[eq('ref_table',table),{column:'table_name',operator:'ne',value:table}],limit:1});
    if(inbound.rows.length)throw dependency('_columns',inbound.rows[0] as Values);
  }
  for(const {logical,rows} of configs)for(const row of rows){
    const owner=ownerOf(logical,row);
    if(!column&&owner===table){
      if(['_slices','_actions','_automations','_pdf_templates'].includes(logical))throw dependency(logical,row);
      continue;
    }
    if(column&&owner===table&&logical==='_columns'&&row.name===column)continue;
    for(const [key,value] of Object.entries(row)){
      if(key==='label'||key==='name'||key==='table_name'||key==='owner_app_id'||key==='app_id')continue;
      if(column&&owner===table&&logical==='_views'&&viewFields.has(key))continue;
      if(column&&owner!==table&&!String(value).includes(table)&&!String(value).includes('].['))continue;
      if(contains(value,fieldToken)||relatedToken&&contains(value,relatedToken)||column&&owner===table&&value===column)throw dependency(logical,row);
      if(!column&&typeof value==='string'&&[...removedViews].some(view=>value===view||value.includes('"'+view+'"'))){
        throw dependency(logical,row);
      }
    }
  }
}

export async function assertNoRefFormulaUse(session:DatabaseSession,appId:string,table:string,column:string){
  const configs=await appMetadata(session,appId);
  const path=new RegExp('\\[\\s*'+column+'\\s*\\]\\s*\\.\\s*\\[');
  const related=new RegExp('\\[Related_'+table+'(?:\\s*\\]|:'+column+'\\s*\\])');
  for(const {logical,rows} of configs)for(const row of rows){
    if(logical==='_columns'&&row.table_name===table&&row.name===column)continue;
    if(Object.entries(row).some(([key,value])=>key!=='label'&&typeof value==='string'&&
      (related.test(value)||path.test(value)&&(row.table_name===table||row.name===table||value.includes(table)||value.includes('].['+column+'].['))||
        logical==='_pdf_templates'&&value.includes('"ref_column":"'+column+'"')&&value.includes('"table_name":"'+table+'"')))){
      throw dependency(logical,row);
    }
  }
}

export async function renameReleaseTable(session:DatabaseSession,appId:string,table:string,next:string){
  const configs=await appMetadata(session,appId);
  const old=configs[0].rows.find(row=>row.name===table);
  if(!old)throw new AuthError('ไม่พบตารางที่ต้องการเปลี่ยนชื่อ',404);
  const occupied=await session.execute({kind:'select',table:'_tables',columns:['name'],filters:[eq('name',next)],limit:1});
  if(occupied.rows.length)throw new AuthError('มีตารางชื่อ '+next+' อยู่แล้ว',409);
  const owned=new Set(configs[0].rows.map(row=>row.name));
  const references=await systemMetadataRows(session,'_columns',['id','table_name','name'],[eq('ref_table',table)],['id']);
  const outside=references.find(row=>!owned.has(row.table_name as DatabaseValue));
  if(outside)throw dependency('_columns',outside as Values);
  const mapped=Object.assign(Object.create(null),{[table]:next});
  const rewritten=(row:Values,logical:string)=>transformApplicationRow(row,mapped,logical) as Values;
  await session.execute({kind:'insert',table:'_tables',values:{...rewritten(old,'_tables'),name:next}});
  for(const {physical,logical,keys,rows} of configs)for(const row of rows){
    if(logical==='_tables'&&row.name===table)continue;
    const revised=rewritten(row,logical);
    const values=Object.fromEntries(Object.entries(revised).filter(([key,value])=>!isDeepStrictEqual(value,row[key])));
    if(Object.keys(values).length){
      await session.execute({kind:'update',table:physical,values,filters:keys.map(key=>eq(key,row[key] as string|number))});
    }
  }
  await session.execute({kind:'update',table:'_system_media',values:{table_name:next},filters:[eq('app_id',appId),eq('table_name',table)]});
  await session.execute({kind:'renameManagedTable',table:'t_'+table,to:'t_'+next});
  await session.execute({kind:'delete',table:'_tables',filters:[eq('name',table)]});
  await session.execute({kind:'installSystemHooks'});
}
