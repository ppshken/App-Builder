import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {validApplicationId} from './application-context';
import {AuthError} from './auth-error';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {systemFilesPath} from './system-media-store';

export async function lockSystemApplication(session:DatabaseSession,appId:string){
  const result=await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',appId)],limit:1,lock:'update'});
  if(!result.rows.length)throw new AuthError('ไม่พบแอป',404);
}

export async function readSystemLegacyJson(path:string):Promise<unknown>{
  const file=await open(path,'r').catch(error=>{
    if((error as NodeJS.ErrnoException).code==='ENOENT')return null;
    throw error;
  });
  if(!file)return undefined;
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>8*1024*1024)throw new AuthError('ไฟล์การตั้งค่าเดิมใหญ่เกินขนาดที่นำเข้าได้',409);
    try{return JSON.parse(await file.readFile('utf8')) as unknown;}
    catch{throw new AuthError('อ่านไฟล์การตั้งค่าเดิมไม่สำเร็จ กรุณาตรวจไฟล์ก่อนนำเข้า',409);}
  }finally{await file.close();}
}

/** Import once for each app, under its row lock, including the case of an empty legacy store. */
export async function importLegacySystemConfig(
  session:DatabaseSession,appId:string,kind:'pdf-templates'|'list-card-templates',
  importItems:(items:Record<string,unknown>[])=>Promise<void>,
){
  if(!validApplicationId(appId))throw new AuthError('รหัสแอปไม่ถูกต้อง');
  const table='_legacy_config_imports',filters=[eq('app_id',appId),eq('kind',kind)];
  const done=async()=>(await session.execute({kind:'select',table,columns:['kind'],filters,limit:1})).rows.length>0;
  if(await done())return;
  await lockSystemApplication(session,appId);
  if(await done())return;
  const value=await readSystemLegacyJson(join(systemFilesPath(),kind+'-'+appId+'.json'));
  if(value!==undefined){
    if(!Array.isArray(value)||value.some(item=>!item||typeof item!=='object'||Array.isArray(item))){
      throw new AuthError('รูปแบบไฟล์การตั้งค่าเดิมไม่ถูกต้อง',409);
    }
    await importItems(value as Record<string,unknown>[]);
  }
  await session.execute({kind:'insert',table,values:{app_id:appId,kind}});
}
