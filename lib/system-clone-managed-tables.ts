import {transformApplicationRow} from './application-clone-config';
import {AuthError} from './auth-error';
import {assertFormulas,assertIdentifier,type Column} from './columns';
import type {DatabaseSchemaCommand,DatabaseSession,DatabaseValue} from './database-core';
import {planManagedSchema} from './managed-schema';
import {scanManagedTransfer} from './managed-transfer-scan';
import {applicationEq as eq} from './system-application-access';
import {SYSTEM_FOUNDATION_BASE_MIGRATIONS} from './system-metadata-schema';
import {systemMetadataRows} from './system-metadata-reader';

type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
type Values=Record<string,DatabaseValue>;
const schema=SYSTEM_FOUNDATION_BASE_MIGRATIONS.flatMap(migration=>migration.commands).filter(command=>command.kind==='createTable');
const tableColumns=schema.find(command=>command.table==='_tables')!.columns.map(column=>column.name);
const fieldColumns=schema.find(command=>command.table==='_columns')!.columns.map(column=>column.name);
const MAX_ROWS=10000;

export async function cloneManagedApplicationTables(session:DatabaseSession,sourceId:string,targetId:string,names:string[],includeData:boolean){
  const mapping:Record<string,string>=Object.create(null);
  if(!names.length)return mapping;
  if(names.length>200)throw new AuthError('คัดลอกได้ไม่เกิน 200 ตาราง');
  for(const [index,name] of names.entries()){
    assertIdentifier(name);
    mapping[name]='c_'+targetId.slice(2,10)+'_'+index+'_'+name.slice(0,24);
  }
  const destinations=[];
  const metadata=[];
  for(const name of names){
    const table=(await session.execute({
      kind:'select',table:'_tables',columns:tableColumns,filters:[eq('name',name)],limit:1,
    })).rows[0];
    if(!table||table.owner_app_id!==sourceId||table.source_kind!=='INTERNAL_DATABASE'||table.source_id){
      throw new AuthError('คัดลอกเป็นฐานข้อมูลชุดใหม่ได้เฉพาะตารางภายในที่แอปเป็นเจ้าของ',409);
    }
    const columns=await systemMetadataRows(session,'_columns',fieldColumns,[eq('table_name',name)],['pos','id']);
    const rewritten=columns.map(original=>{
      if(original.auto_number_json)throw new AuthError('ตารางที่ใช้เลขรันอัตโนมัติยังคัดลอกเป็นฐานข้อมูลชุดใหม่ไม่ได้',409);
      if(original.ref_table&&!Object.hasOwn(mapping,String(original.ref_table)))throw new AuthError('ตารางอ้างอิงยังไม่ได้รวมอยู่ในสำเนา',409);
      const {id,...values}=original;
      return transformApplicationRow(values,mapping,'_columns');
    });
    destinations.push({name:mapping[name],columns:rewritten as Column[]});
    metadata.push({table:transformApplicationRow({...table,name:mapping[name],owner_app_id:targetId},mapping,'_tables'),columns:rewritten});
  }
  const definitions=Object.fromEntries(destinations.map(table=>[table.name,table.columns]));
  for(const table of destinations)assertFormulas(table.columns,definitions,table.name);
  const plan=planManagedSchema(destinations);
  for(const entry of metadata){
    await session.execute({kind:'insert',table:'_tables',values:entry.table as Values});
    for(const column of entry.columns)await session.execute({kind:'insert',table:'_columns',values:column as Values});
  }
  await session.execute({kind:'createManagedSchema',...plan});
  if(includeData){
    await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:true});
    let total=0;
    const copied=[];
    for(const [index,target] of plan.tables.entries()){
      const source={...target,table:'t_'+names[index]};
      const result=await copyRows(session,source,target,MAX_ROWS-total);
      copied.push(result);
      total+=result.rows;
    }
    await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:false});
    for(const [index,target] of plan.tables.entries()){
      const result=await scanManagedTransfer(session,target,async()=>{});
      if(result.rows!==copied[index].rows||result.digest!==copied[index].digest)throw new Error('Clone data integrity check failed');
    }
  }
  await session.execute({kind:'installSystemHooks'});
  return mapping;
}

async function copyRows(session:DatabaseSession,source:Definition,target:Definition,remaining:number){
  const columns=target.columns.map(column=>column.name);
  const names=(await session.execute({kind:'columnNames',table:source.table})).rows.map(row=>String(row.name));
  if(names.length!==columns.length||columns.some(column=>!names.includes(column)))throw new AuthError('โครงสร้างข้อมูลจริงไม่ตรงกับคอลัมน์ของตาราง',409);
  const count=Number((await session.execute({kind:'countRows',table:source.table})).rows[0].count);
  if(count>remaining)throw new AuthError('คัดลอกข้อมูลเดิมได้ไม่เกิน 10,000 แถวต่อครั้ง',409);
  const result=await scanManagedTransfer(session,source,async rows=>{
    if(rows.some(row=>row.some(value=>typeof value==='string'&&/^\/api\/(?:images|files)\//i.test(value)))){
      throw new AuthError('สำเนาฐานข้อมูลชุดใหม่ยังไม่รองรับไฟล์แนบที่เก็บในระบบ',409);
    }
    await session.execute({kind:'insertMany',table:target.table,columns,rows});
  });
  const floor=(await session.execute({kind:'identityState',table:source.table,column:'id'})).rows[0].floor;
  await session.execute({kind:'setIdentityFloor',table:target.table,column:'id',floor:String(floor)});
  return result;
}
