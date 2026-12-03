import {createHash} from 'node:crypto';
import {AuthError} from './auth-error';
import type {DatabaseSession} from './database-core';
import {pushEndpointHash,validatePushSubscription} from './push-notifications';
import {SESSION_IDLE} from './session-policy';
import {applicationEq as eq} from './system-application-access';
import {lockSystemApplication} from './system-legacy-config';

const table='_system_push_subscriptions';
const sessionHash=(token:string)=>createHash('sha256').update(token).digest('hex');

export async function systemPushSubscription(session:DatabaseSession,appId:string,userId:number,token:string,endpoint:string){
  const {rows}=await session.execute({kind:'select',table,columns:['endpoint_hash'],limit:1,filters:[
    eq('app_id',appId),eq('user_id',userId),eq('session_hash',sessionHash(token)),eq('endpoint_hash',pushEndpointHash(endpoint)),
  ]});
  return rows.length>0;
}

export async function registerSystemPush(session:DatabaseSession,appId:string,userId:number,token:string,input:unknown){
  const subscription=validatePushSubscription(input),hash=sessionHash(token);
  await lockSystemApplication(session,appId);
  const now=Date.now();
  const active=await session.execute({kind:'select',table:'_sessions',columns:['token_hash'],limit:1,lock:'update',filters:[
    eq('token_hash',hash),eq('user_id',userId),{column:'expires_at',operator:'gt',value:now},{column:'last_seen',operator:'gt',value:now-SESSION_IDLE},
  ]});
  if(!active.rows.length)throw new AuthError('กรุณาเข้าสู่ระบบใหม่ก่อนเปิด Push',401);
  const app=eq('app_id',appId),endpointHash=pushEndpointHash(subscription.endpoint);
  const filters=[app,eq('endpoint_hash',endpointHash)];
  const {rows:[old]}=await session.execute({kind:'select',table,columns:['user_id'],filters,limit:1,lock:'update'});
  if(old&&Number(old.user_id)!==userId)throw new AuthError('อุปกรณ์นี้เคยผูกกับบัญชีอื่น กรุณาปิดแล้วเปิดรับแจ้งเตือนใหม่',409);
  const values={session_hash:hash,subscription_json:JSON.stringify(subscription),updated_at:now};
  if(old){
    await session.execute({kind:'update',table,filters,values});
    return;
  }
  const count=await session.execute({kind:'countRows',table,filters:[app,eq('user_id',userId)]});
  if(Number(count.rows[0]?.count)>=10)throw new AuthError('เปิด Push ได้ไม่เกิน 10 อุปกรณ์ต่อบัญชีในแต่ละแอป');
  await session.execute({kind:'insert',table,values:{...values,app_id:appId,endpoint_hash:endpointHash,user_id:userId}});
}
