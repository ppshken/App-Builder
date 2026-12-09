import {applicationTable,type ApplicationScope} from './application-context';
import type {AppAccess} from './access';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import {normalizeValue,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {asBoolean,evaluateExpression,parseExpression,references,referencePaths,tableReferences,userSettingReferences} from './expression';
import {importedColumn,type PhysicalColumn,type TableOverlay} from './shared-table-columns';
import {applicationEq as eq} from './system-application-access';
import {systemMetadataRows} from './system-metadata-reader';
import {rowVersion} from './row-version';
import {serverCache} from './server-cache';
import {SYSTEM_FOUNDATION_BASE_MIGRATIONS} from './system-metadata-schema';

export type ManagedRuntimeContext={application:ApplicationScope;access:AppAccess;user:AuthUser};
const columnDefinition=SYSTEM_FOUNDATION_BASE_MIGRATIONS.flatMap(migration=>migration.commands)
  .find(command=>command.kind==='createTable'&&command.table==='_columns');
if(!columnDefinition||columnDefinition.kind!=='createTable')throw new Error('Missing system column schema');
const metadataColumns=columnDefinition.columns.map(column=>column.name);

export function hydrateSystemColumn(raw:Record<string,unknown>):Column{
  let reset_columns:string[]=[];
  if(Array.isArray(raw.reset_columns)){
    reset_columns=raw.reset_columns.map(String);
  }else if(typeof raw.reset_columns_json==='string'&&raw.reset_columns_json.trim()){
    try{const parsed=JSON.parse(raw.reset_columns_json);if(Array.isArray(parsed))reset_columns=parsed.map(String);}catch{/* ignore */}
  }
  let auto_number=raw.auto_number??null;
  if(!auto_number&&typeof raw.auto_number_json==='string'&&raw.auto_number_json.trim()&&raw.auto_number_json.trim()!=='null'){
    try{auto_number=JSON.parse(raw.auto_number_json);}catch{auto_number=null;}
  }
  return {...raw,reset_columns,auto_number} as Column;
}

export async function systemManagedTableColumns(session:DatabaseSession,appId:string,table:string){
  const cacheKey=`${appId}:${table}`;
  const cached=serverCache.schema.get(cacheKey) as {definition:Record<string,unknown>;columns:Column[]}|undefined;
  if(cached)return {definition:cached.definition,columns:cached.columns.map(c=>({...c}))};
  const definition=(await session.execute({
    kind:'select',table:'_tables',columns:['source_kind','owner_app_id','create_if','create_error'],filters:[eq('name',table)],limit:1,
  })).rows[0];
  if(definition?.source_kind!=='INTERNAL_DATABASE'){
    throw new AuthError('ตารางนี้ไม่ใช่ตารางภายในที่แก้ไขได้ในโหมดนี้',409);
  }
  if(definition.owner_app_id!==appId){
    const shared=(await session.execute({
      kind:'select',table:'_table_shares',columns:['table_name'],
      filters:[eq('table_name',table),eq('target_app_id',appId)],limit:1,
    })).rows[0]||(await session.execute({
      kind:'select',table:'_application_datasets',columns:['table_name'],
      filters:[eq('table_name',table),eq('app_id',appId),eq('can_read',1)],limit:1,
    })).rows[0];
    if(!shared)throw new AuthError('ไม่พบตารางนี้ในแอปที่เลือก',404);
  }
  const columns=(await systemMetadataRows(session,'_columns',metadataColumns,[eq('table_name',table)],['pos','id'])).map(hydrateSystemColumn);
  if(definition.owner_app_id!==appId){
    const overlayRow=(await session.execute({
      kind:'select',table:applicationTable(appId,'_table_overlays'),
      columns:['config_json'],filters:[eq('table_name',table)],limit:1,
    })).rows[0];
    if(overlayRow?.config_json){
      try{
        const overlay=JSON.parse(String(overlayRow.config_json)) as TableOverlay;
        if(overlay?.version===1&&Array.isArray(overlay.snapshot)&&Array.isArray(overlay.virtuals)&&overlay.overrides){
          const physical=columns.filter(c=>!c.is_virtual) as PhysicalColumn[];
          const merged=overlay.snapshot.flatMap(prior=>{
            const live=physical.find(c=>Number(c.id)===Number(prior.id)&&c.name===prior.name&&c.type===prior.type&&c.ref_table===prior.ref_table);
            return live?[{...importedColumn(live),...overlay.overrides[String(live.id)]}]:[];
          });
          const localNames=new Set(overlay.virtuals.map(v=>v.name));
          const ownerVirtuals=columns.filter(c=>c.is_virtual&&!localNames.has(c.name)).map(c=>({...c,source_virtual:true}));
          if(merged.length||ownerVirtuals.length||overlay.virtuals.length){
            const res={definition,columns:[...merged,...ownerVirtuals,...overlay.virtuals]};
            serverCache.schema.set(cacheKey,res,undefined,[`tbl:${table}`]);
            return {definition:res.definition,columns:res.columns.map(c=>({...c}))};
          }
        }
      }catch{/* ignore malformed overlay */}
    }
  }
  const res={definition,columns};
  serverCache.schema.set(cacheKey,res,undefined,[`tbl:${table}`]);
  return {definition:res.definition,columns:res.columns.map(c=>({...c}))};
}

export async function systemRowPredicate(session:DatabaseSession,rule:string,columns:Column[],user:AuthUser,access:AppAccess){
  const names=new Set(['id',...columns.map(column=>column.name)]);
  let parsed;
  try{
    if(rule.length>4000||tableReferences(rule).length||referencePaths(rule).length||userSettingReferences(rule).length||references(rule).some(name=>!names.has(name)))throw new Error();
    parsed=parseExpression(rule);
  }catch{throw new AuthError('เงื่อนไขระดับแถวไม่ถูกต้อง จึงไม่สามารถแสดงข้อมูลได้',409);}
  const role=access.applicationRole;
  const global=role?undefined:(await session.execute({kind:'select',table:'_roles',columns:['label'],filters:[eq('name',user.role)],limit:1})).rows[0];
  const options={userId:user.id,userName:user.name,userEmail:user.email,userRoleKey:role?.name??user.role,userRole:role?.label??String(global?.label??''),now:new Date()};
  return (row:Record<string,unknown>)=>{
    try{
      const id=row.id==null?null:Number(row.id);
      if(id!==null&&!Number.isSafeInteger(id))return false;
      const values=Object.fromEntries(columns.map(column=>[column.name,normalizeValue(column,row[column.name])]));
      return asBoolean(evaluateExpression(parsed,{...values,id},options));
    }catch{return false;}
  };
}

export async function managedMutationRow(session:DatabaseSession,context:ManagedRuntimeContext,table:string,columns:Column[],id:number,operation:'update'|'delete',lock?:'update'){
  const {access,user}=context;
  const physical=columns.filter(column=>!column.is_virtual);
  const permits:Awaited<ReturnType<typeof systemRowPredicate>>[]=[];
  if(!access.owner&&!access.builder){
    for(const check of ['read',operation]){
      const rule=access.rowRules?.[table+':'+check];
      if(rule)permits.push(await systemRowPredicate(session,rule,physical,user,access));
    }
  }
  const allows=(row:Record<string,unknown>)=>permits.every(permit=>permit(row));
  const fields=[...new Set(['id',...physical.map(column=>column.name)])];
  const {rows:[row]}=await session.execute({
    kind:'select',table:'t_'+table,columns:fields,
    textColumns:['id',...physical.filter(column=>['user','ref','number'].includes(column.type)).map(column=>column.name)],
    filters:[eq('id',id)],limit:1,lock,
  });
  if(!row||!allows(row))throw new AuthError(operation==='update'?'ไม่พบแถวหรือไม่มีสิทธิ์แก้ไขข้อมูลนี้':'ไม่พบแถวหรือไม่มีสิทธิ์ลบข้อมูลนี้',404);
  return {row,allows,version:rowVersion(table,physical,row)};
}
