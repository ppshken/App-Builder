import {randomBytes} from 'node:crypto';
import {applicationFields} from './application-fields';
import {applicationTable,validApplicationId} from './application-context';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq,readSystemApplicationAccess} from './system-application-access';
import {systemApplicationCard,systemApplicationNames} from './system-application-catalog';
import {provisionApplicationInSession} from './system-application-metadata';

function assertAvailableName(apps:{id:string;label:string}[],label:string,id?:string){
  if(apps.some(app=>app.id!==id&&app.label.toLocaleLowerCase()===label.toLocaleLowerCase())){
    throw new AuthError('มีแอปชื่อนี้แล้ว กรุณาใช้ชื่ออื่น');
  }
}

/** Requires the transaction used to authenticate the request. */
export async function createSystemApplication(session:DatabaseSession,user:AuthUser,label:unknown,description?:unknown){
  if(user.role!=='owner')throw new AuthError('เฉพาะเจ้าของระบบที่จัดการแอปได้',403);
  return systemApplicationCard(session,await provisionNamedSystemApplication(session,label,description),true);
}

/** Internal creation after the operation has authorized the actor. */
export async function provisionNamedSystemApplication(session:DatabaseSession,label:unknown,description?:unknown){
  const fields=applicationFields(label,description);
  await session.execute({kind:'migrationLock'});
  const apps=await systemApplicationNames(session);
  assertAvailableName(apps,fields.label);
  if(apps.length>=200)throw new AuthError('รองรับไม่เกิน 200 แอป');
  const app={...fields,id:'a_'+randomBytes(12).toString('hex'),created_at:Date.now()};
  await provisionApplicationInSession(session,app);
  return app;
}

export async function updateSystemApplication(session:DatabaseSession,user:AuthUser,id:unknown,label:unknown,description?:unknown){
  if(typeof id!=='string'||!validApplicationId(id))throw new AuthError('รหัสแอปไม่ถูกต้อง');
  await session.execute({kind:'migrationLock'});
  const {rows}=await session.execute({kind:'select',table:'_applications',columns:['created_at'],filters:[eq('id',id)],limit:1});
  if(!rows[0]||!(await readSystemApplicationAccess(session,user,id))(id).canManage)throw new AuthError('ไม่มีสิทธิ์แก้ไขแอพนี้',403);
  const fields=applicationFields(label,description);
  // Name uniqueness is platform-wide even when a Builder cannot see every app.
  const apps=await systemApplicationNames(session);
  assertAvailableName(apps,fields.label,id);
  await session.execute({kind:'update',table:'_applications',values:fields,filters:[eq('id',id)]});
  await session.execute({kind:'update',table:applicationTable(id,'_app_settings'),values:{name:fields.label},filters:[eq('id',1)]});
  return systemApplicationCard(session,{...fields,id,created_at:Number(rows[0].created_at)},true);
}
