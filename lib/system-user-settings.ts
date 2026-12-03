import {applicationTable} from './application-context';
import {actionConfigExpressions} from './action-config';
import type {AppAccess} from './access';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import {FORMULA_FIELDS,assertIdentifier} from './columns';
import type {DatabaseFilter,DatabaseSession} from './database-core';
import {userSettingReferences,type Value} from './expression';
import {PART_FORMULA_FIELDS} from './part-of-config';
import {applicationEq as eq} from './system-application-access';
import {defineUserSetting,validSettingValue,type SettingDefinition} from './user-setting-definition';

const definitionFields=['name','label','type','options_json','default_json'];

function decodeDefinition(row:Record<string,unknown>){
  return defineUserSetting(String(row.name),{
    label:row.label,type:row.type,options:JSON.parse(String(row.options_json)),default_value:JSON.parse(String(row.default_json)),
  });
}

export async function systemUserSettingDefinitions(session:DatabaseSession,appId:string){
  const {rows}=await session.execute({kind:'select',table:applicationTable(appId,'_user_setting_defs'),
    columns:definitionFields,order:[{column:'label'},{column:'name'}],limit:1000});
  return rows.map(decodeDefinition);
}

export async function systemUserSettingValues(session:DatabaseSession,appId:string,userId:number,definitions?:SettingDefinition[]){
  const active=definitions??await systemUserSettingDefinitions(session,appId);
  if(!active.length)return {};
  const {rows}=await session.execute({kind:'select',table:applicationTable(appId,'_user_setting_values'),
    columns:['name','value_json'],filters:[eq('user_id',userId)],limit:1000});
  const stored=new Map(rows.map(row=>[String(row.name),JSON.parse(String(row.value_json)) as Value]));
  return Object.fromEntries(active.map(definition=>[
    definition.name,stored.has(definition.name)?stored.get(definition.name)!:definition.default_value,
  ]));
}

export async function systemExpressionUser(session:DatabaseSession,appId:string,user:AuthUser,access:AppAccess,values?:Record<string,Value>){
  const role=access.applicationRole;
  const global=role?undefined:(await session.execute({kind:'select',table:'_roles',columns:['label'],filters:[eq('name',user.role)],limit:1})).rows[0];
  return {
    userId:user.id,userName:user.name,userEmail:user.email,userRoleKey:role?.name??user.role,
    userRole:role?.label??String(global?.label??''),userSettings:values??await systemUserSettingValues(session,appId,user.id),
  };
}

async function lockDefinition(session:DatabaseSession,appId:string,name:string){
  const row=(await session.execute({kind:'select',table:applicationTable(appId,'_user_setting_defs'),
    columns:definitionFields,filters:[eq('name',name)],limit:1,lock:'update'})).rows[0];
  return row?decodeDefinition(row):undefined;
}

export async function saveSystemUserSettings(session:DatabaseSession,appId:string,userId:number,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new AuthError('ค่าตั้งค่าต้องเป็นรายการชื่อและค่า');
  const changes=Object.entries(input).sort(([a],[b])=>a<b?-1:a>b?1:0);
  if(changes.length>100)throw new AuthError('ตั้งค่าได้ไม่เกิน 100 รายการ');
  const table=applicationTable(appId,'_user_setting_values');
  for(const [name,value] of changes){
    const definition=await lockDefinition(session,appId,name);
    if(!definition)throw new AuthError('ไม่พบค่าตั้งค่า '+name+' กรุณาโหลดหน้าใหม่');
    const value_json=JSON.stringify(validSettingValue(definition,value));
    const filters=[eq('user_id',userId),eq('name',name)];
    const updated=await session.execute({kind:'update',table,filters,values:{value_json}});
    if(!updated.affected)await session.execute({kind:'insert',table,values:{user_id:userId,name,value_json}});
  }
}

async function* settingRows(session:DatabaseSession,table:string,columns:string[],order:string,filters?:DatabaseFilter[]){
  for(let offset=0;;offset+=500){
    const {rows}=await session.execute({kind:'select',table,columns,order:[{column:order}],filters,limit:500,offset});
    yield* rows;
    if(rows.length<500)return;
  }
}

async function assertSystemSettingUnused(session:DatabaseSession,appId:string,name:string,header:unknown){
  if(JSON.parse(String(header||'{}')).profile_setting===name)throw new AuthError('ลบไม่ได้: Header ใช้ค่าตั้งค่านี้เป็นรูปโปรไฟล์ กรุณาเปลี่ยนแหล่งรูปก่อน');
  const check=(label:unknown,source:unknown)=>{
    const refs=typeof source==='string'?userSettingReferences(source):[];
    if(refs.includes(name)||refs.includes(null))throw new AuthError('ลบไม่ได้: สูตรใน "'+String(label)+'" ใช้ค่าตั้งค่านี้อยู่ กรุณาแก้สูตรก่อนลบ');
  };
  const tables=new Set<string>();
  for await(const row of settingRows(session,'_tables',['name'],'name',[eq('owner_app_id',appId)]))tables.add(String(row.name));
  for await(const row of settingRows(session,'_application_datasets',['table_name'],'table_name',[eq('app_id',appId),eq('can_read',1)]))tables.add(String(row.table_name));
  const fields=[...FORMULA_FIELDS,...PART_FORMULA_FIELDS];
  for(const table of tables){
    for await(const row of settingRows(session,'_columns',['label',...fields],'id',[eq('table_name',table)])){
      for(const field of fields)check(row.label,row[field]);
    }
  }
  for await(const row of settingRows(session,applicationTable(appId,'_views'),['label','show_if','display_json'],'name')){
    check(row.label,row.show_if);
    check(row.label,JSON.parse(String(row.display_json||'{}')).display_name_expr);
  }
  for(const [table,field] of [['_slices','filter_expr'],['_actions','condition_expr']]){
    for await(const row of settingRows(session,applicationTable(appId,table),['label',field],'name'))check(row.label,row[field]);
  }
  for await(const row of settingRows(session,applicationTable(appId,'_actions'),['label','values_json','config_json'],'name')){
    for(const source of Object.values(JSON.parse(String(row.values_json||'{}'))))check(row.label,source);
    for(const source of actionConfigExpressions(JSON.parse(String(row.config_json||'{}'))))check(row.label,source);
  }
}

export async function manageSystemUserSetting(session:DatabaseSession,appId:string,input:Record<string,unknown>){
  assertIdentifier(input.name);
  const name=input.name;
  const table=applicationTable(appId,'_user_setting_defs');
  const settings=(await session.execute({kind:'select',table:applicationTable(appId,'_app_settings'),
    columns:['header_json'],filters:[eq('id',1)],limit:1,lock:'update'})).rows[0];
  const previous=await lockDefinition(session,appId,name);
  if(input.op==='delete'){
    if(!previous)throw new AuthError('ไม่พบค่าตั้งค่า',404);
    await assertSystemSettingUnused(session,appId,name,settings?.header_json);
    await session.execute({kind:'delete',table,filters:[eq('name',name)]});
    return;
  }
  if(input.op!=='create'&&input.op!=='update')throw new AuthError('การทำรายการนี้ไม่รองรับ');
  if(input.op==='create'){
    if(previous)throw new AuthError('ชื่อในระบบซ้ำ กรุณาใช้ชื่ออื่น');
    const {rows}=await session.execute({kind:'countRows',table});
    if(Number(rows[0]?.count)>=100)throw new AuthError('กำหนดค่าตั้งค่าได้ไม่เกิน 100 รายการ');
  }else if(!previous)throw new AuthError('ไม่พบค่าตั้งค่า',404);
  const definition=defineUserSetting(name,input,previous);
  if(previous&&definition.type==='enum'){
    for await(const row of settingRows(session,applicationTable(appId,'_user_setting_values'),['value_json'],'user_id',[eq('name',name)])){
      validSettingValue(definition,JSON.parse(String(row.value_json)));
    }
  }
  const values={label:definition.label,type:definition.type,options_json:JSON.stringify(definition.options),default_json:JSON.stringify(definition.default_value)};
  if(previous)await session.execute({kind:'update',table,filters:[eq('name',name)],values});
  else await session.execute({kind:'insert',table,values:{name,...values}});
}
