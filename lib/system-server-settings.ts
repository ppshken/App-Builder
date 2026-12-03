import {AuthError} from './auth-error';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {readSystemLegacyJson} from './system-legacy-config';

const table='_system_server_settings';
type SettingName='backup_retention'|'backup_retention_last_run'|'external_postgres_imported';

/** The caller keeps the transaction open across the first import and any read-modify-write. */
export async function systemServerSetting<T>(session:DatabaseSession,name:SettingName,initialize:()=>Promise<T>,write=false){
  const filters=[eq('name',name)];
  const read=async(lock=false)=>(await session.execute({kind:'select',table,columns:['value_json'],filters,limit:1,lock:lock?'update':undefined})).rows[0];
  let row=await read(write);
  if(!row){
    await session.execute({kind:'migrationLock'});
    row=await read(write);
    if(!row){
      const value_json=JSON.stringify(await initialize());
      await session.execute({kind:'insert',table,values:{name,value_json}});
      row={value_json};
    }
  }
  return {
    value:JSON.parse(String(row.value_json)) as T,
    async save(value:T){
      if(!write)throw new Error('Writing settings requires a locked read');
      await session.execute({kind:'update',table,filters,values:{value_json:JSON.stringify(value)}});
    },
  };
}

export type SystemRetentionPolicy={enabled:boolean;days:number;keepLatest:number;maxAutomaticFiles:number;maxAutomaticMB:number};
const defaults:SystemRetentionPolicy={enabled:false,days:30,keepLatest:14,maxAutomaticFiles:0,maxAutomaticMB:0};
const retentionNumber=(value:unknown,min:number,max:number)=>{
  if(typeof value!=='number'&&typeof value!=='string')throw new AuthError('ค่าการเก็บไฟล์สำรองไม่ถูกต้อง');
  const number=Number(value);
  if(String(value).trim()===''||!Number.isSafeInteger(number))throw new AuthError('ค่าการเก็บไฟล์สำรองต้องเป็นจำนวนเต็ม');
  return Math.max(min,Math.min(max,number));
};

function retentionValues(raw:unknown,previous:SystemRetentionPolicy):SystemRetentionPolicy{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new AuthError('รูปแบบนโยบายเก็บไฟล์สำรองไม่ถูกต้อง');
  const body=raw as Record<string,unknown>;
  if(body.enabled!==undefined&&typeof body.enabled!=='boolean')throw new AuthError('กรุณาระบุเปิดหรือปิดการล้างอัตโนมัติ');
  return {
    enabled:typeof body.enabled==='boolean'?body.enabled:previous.enabled,
    days:retentionNumber(body.days??body.max_age_days??previous.days,1,3650),
    keepLatest:retentionNumber(body.keepLatest??body.keep_count??previous.keepLatest,1,365),
    maxAutomaticFiles:retentionNumber(body.maxAutomaticFiles??previous.maxAutomaticFiles,0,100000),
    maxAutomaticMB:retentionNumber(body.maxAutomaticMB??previous.maxAutomaticMB,0,1048576),
  };
}

export async function systemBackupRetentionPolicy(session:DatabaseSession,legacyPath:string){
  return (await systemServerSetting(session,'backup_retention',async()=>retentionValues(await readSystemLegacyJson(legacyPath)??{},defaults))).value;
}

export async function updateSystemBackupRetentionPolicy(session:DatabaseSession,legacyPath:string,input:unknown){
  const setting=await systemServerSetting(session,'backup_retention',async()=>retentionValues(await readSystemLegacyJson(legacyPath)??{},defaults),true);
  const next=retentionValues(input,setting.value);
  await setting.save(next);
  return next;
}
