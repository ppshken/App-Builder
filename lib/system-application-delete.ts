import {APPLICATION_CONFIG_DROP_ORDER,DEFAULT_APPLICATION,applicationTable,validApplicationId} from './application-context';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq,readSystemApplicationAccess} from './system-application-access';
import {exportSystemFoundationBackupInSession} from './system-foundation-backup';

export type ApplicationDeletionRecovery={
  encryptionKey:string;
  /** Persists the archive outside this transaction. Resolve only once it is recoverable. */
  save(backup:Awaited<ReturnType<typeof exportSystemFoundationBackupInSession>>&{appId:string}):Promise<void>;
};

/** Caller holds the catalogue lock before authenticating. */
export async function deleteSystemApplication(session:DatabaseSession,user:AuthUser,id:unknown,recovery?:ApplicationDeletionRecovery){
  if(typeof id!=='string'||!validApplicationId(id))throw new AuthError('รหัสแอปไม่ถูกต้อง');
  const application=await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',id)],limit:1});
  if(!application.rows.length||!(await readSystemApplicationAccess(session,user,id))(id).canManage){
    throw new AuthError('ไม่มีสิทธิ์แก้ไขแอพนี้',403);
  }
  if(id===DEFAULT_APPLICATION)throw new AuthError('แอพเริ่มต้นของระบบไม่สามารถลบได้');
  await session.execute({kind:'releaseWriteFence'});
  const jobs=await session.execute({
    kind:'select',table:applicationTable(id,'_automation_jobs'),columns:['id'],
    anyOf:[[eq('status','queued')],[eq('status','running')]],limit:1,
  });
  if(jobs.rows.length)throw new AuthError('ยังมี Automation รอทำงานหรือกำลังทำงาน กรุณารอหรือยกเลิกงานก่อนลบแอพ',409);
  const externalTable=await session.execute({
    kind:'select',table:'_tables',columns:['name'],filters:[eq('owner_app_id',id)],
    anyOf:[[{column:'source_kind',operator:'ne',value:'INTERNAL_DATABASE'}],[{column:'source_id',operator:'ne',value:''}]],limit:1,
  });
  const externalTableExists=Number((await session.execute({kind:'tableExists',table:'_external_sources'})).rows[0]?.count)>0;
  const externalSource=externalTableExists&&(await session.execute({
    kind:'select',table:'_external_sources',columns:['id'],filters:[eq('app_id',id)],limit:1,
  })).rows.length>0;
  if(externalTable.rows.length||externalSource)throw new AuthError('แอปนี้ใช้แหล่งข้อมูลภายนอก กรุณาย้ายการเชื่อมต่อก่อนลบแอป',409);
  if(!recovery)throw new AuthError('ยังไม่ได้ตั้งค่าการสำรองก่อนลบแอป',503);
  try{
    const backup=await exportSystemFoundationBackupInSession(session,recovery.encryptionKey);
    await recovery.save({...backup,appId:id});
  }catch{
    throw new AuthError('สำรองการตั้งค่าก่อนลบแอปไม่สำเร็จ',503);
  }

  await session.execute({kind:'update',table:'_tables',filters:[eq('owner_app_id',id)],values:{owner_app_id:DEFAULT_APPLICATION}});
  await session.execute({kind:'delete',table:'_application_members',filters:[eq('app_id',id)]});
  await session.execute({kind:'dropApplicationConfig',appId:id});
  for(const logical of APPLICATION_CONFIG_DROP_ORDER){
    await session.execute({kind:'delete',table:'_release_data_versions',filters:[eq('table_name',applicationTable(id,logical))]});
  }
  await session.execute({kind:'delete',table:'_applications',filters:[eq('id',id)]});
  return {ok:true};
}
