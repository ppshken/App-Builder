import {applicationTable} from './application-context';
import {PRIVATE_SETTINGS_COLUMNS,appSettingsFromRow,appSettingsValues,appSettingsViewReferences} from './app-settings-record';
import {validateSettings} from './app-settings';
import {AuthError} from './auth-error';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {readSystemBrandImage} from './system-images-http';

/** Caller checks live app scope and Builder access, and supplies the transaction. */
export async function updateSystemAppSettings(session:DatabaseSession,appId:string,input:Record<string,unknown>){
  const table=applicationTable(appId,'_app_settings'),filters=[eq('id',1)];
  const {rows}=await session.execute({kind:'select',table,columns:PRIVATE_SETTINGS_COLUMNS,filters,limit:1,lock:'update'});
  if(!rows[0])throw new AuthError('ไม่พบการตั้งค่าของแอป',409);
  const previous=appSettingsFromRow(rows[0],false);
  let settings;
  try{settings=validateSettings(input,previous);}
  catch(error){throw new AuthError(error instanceof Error?error.message:'การตั้งค่าไม่ถูกต้อง');}
  for(const [current,before] of [[settings.icon_image,previous.icon_image],[settings.header.app_image,previous.header.app_image]]){
    if(current!==before&&current.startsWith('/api/images/')&&!await readSystemBrandImage(session,appId,current)){
      throw new AuthError('กรุณาเลือกรูปไอคอนที่อัปโหลดในแอปนี้',409);
    }
  }

  for(const reference of appSettingsViewReferences(settings)){
    if(!reference.name)continue;
    const {rows}=await session.execute({
      kind:'select',table:applicationTable(appId,'_views'),columns:['position','kind'],
      filters:[eq('name',reference.name)],limit:1,
    });
    const view=rows[0];
    const valid=view&&(reference.primaryOnly
      ?view.position==='primary'
      :(view.position==='primary'||view.position==='menu')&&view.kind!=='detail'&&view.kind!=='form');
    if(!valid)throw new AuthError(reference.error);
  }
  if(settings.header.profile_setting){
    const {rows}=await session.execute({
      kind:'select',table:applicationTable(appId,'_user_setting_defs'),columns:['name'],
      filters:[eq('name',settings.header.profile_setting),eq('type','text')],limit:1,
    });
    if(!rows.length)throw new AuthError('แหล่งรูปโปรไฟล์ต้องเป็นค่าตั้งค่าผู้ใช้ชนิดข้อความที่มีอยู่');
  }
  await session.execute({kind:'update',table,filters,values:appSettingsValues(settings)});
}
