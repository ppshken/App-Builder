import {AuthError} from './auth-error';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {pushConfiguration,sendWebPush,validatePushMessage,validatePushSubscription,type PushMessage,type PushTransport} from './push-notifications';
import {SESSION_IDLE} from './session-policy';
import {applicationEq as eq} from './system-application-access';
import {lockSystemApplication} from './system-legacy-config';

const subscriptions='_system_push_subscriptions',deliveries='_system_push_deliveries';
type Result='sent'|'skipped'|'expired'|'failed'|'unknown';
type Summary=Record<Result,number>;
type DeliveryInput={appId:string;jobId:string;step:number;recipients:number[]};
type Reservation={result:Result}|{subscription:ReturnType<typeof validatePushSubscription>;message:PushMessage;sessionHash:string;subscriptionJson:string;updatedAt:string};

export async function deliverSystemPush(
  database:UniversalDatabase,input:DeliveryInput,
  check:(session:DatabaseSession)=>Promise<void>,
  prepare:(session:DatabaseSession,userId:number)=>Promise<PushMessage|null>,
  transport:PushTransport=sendWebPush,
):Promise<Summary>{
  const config=pushConfiguration();
  if(!config)throw new AuthError('ยังไม่ได้ตั้งค่า VAPID ของเซิร์ฟเวอร์สำหรับ Push Notification',503);
  const vapid=config;
  const {appId,jobId,step}=input,app=eq('app_id',appId);
  const summary:Summary={sent:0,skipped:0,expired:0,failed:0,unknown:0};
  const users=[...new Set(input.recipients)];
  if(users.length>100)throw new AuthError('Push ส่งถึงผู้ใช้ได้ไม่เกิน 100 คนต่อขั้นตอน');
  if(!users.length)return summary;
  const {rows:devices}=await database.execute({kind:'select',table:subscriptions,
    columns:['endpoint_hash','user_id'],filters:[app,{column:'user_id',operator:'in',values:users}],
    order:[{column:'endpoint_hash'}],limit:501});
  if(devices.length>500)throw new AuthError('Push เกิน 500 อุปกรณ์ กรุณาแบ่งผู้รับ');
  const registered=new Set(devices.map(device=>Number(device.user_id)));
  summary.skipped=users.filter(user=>!registered.has(user)).length;

  async function deliver(endpoint:string,userId:number):Promise<Result>{
    const key=[app,eq('job_id',jobId),eq('step',step),eq('endpoint_hash',endpoint)];
    const reserved=await database.transaction<Reservation>(async session=>{
      await lockSystemApplication(session,appId);
      await check(session);
      const now=Date.now();
      const {rows:[device]}=await session.execute({kind:'select',table:subscriptions,
        columns:['session_hash','subscription_json','updated_at'],filters:[app,eq('endpoint_hash',endpoint),eq('user_id',userId)],limit:1});
      if(!device)return {result:'skipped' as const};
      const {rows:active}=await session.execute({kind:'select',table:'_sessions',columns:['token_hash'],
        filters:[eq('token_hash',String(device.session_hash)),eq('user_id',userId),
          {column:'expires_at',operator:'gt',value:now},{column:'last_seen',operator:'gt',value:now-SESSION_IDLE}],limit:1});
      if(!active.length)return {result:'skipped' as const};
      const {rows:[previous]}=await session.execute({kind:'select',table:deliveries,columns:['status'],filters:key,limit:1});
      if(previous){
        const status=String(previous.status);
        return {result:status==='sending'||status==='unknown'?'unknown' as const:status==='failed'?'failed' as const:'skipped' as const};
      }
      let message,subscription;
      try{
        const prepared=await prepare(session,userId);
        if(!prepared)return {result:'skipped' as const};
        message=validatePushMessage(prepared,appId);
        subscription=validatePushSubscription(JSON.parse(String(device.subscription_json)));
      }catch(error){
        if(error instanceof AuthError&&[403,404].includes(error.status))return {result:'skipped' as const};
        if(typeof (error as {code?:unknown}|null)?.code==='string')throw error;
        return {result:'failed' as const};
      }
      const {rows:[recent]}=await session.execute({kind:'countRows',table:deliveries,
        filters:[app,{column:'created_at',operator:'gt',value:now-60000}]});
      if(Number(recent?.count)>=600)throw new AuthError('Push เกิน 600 อุปกรณ์ต่อนาที กรุณาลองภายหลัง',429);
      await session.execute({kind:'insert',table:deliveries,
        values:{app_id:appId,job_id:jobId,step,endpoint_hash:endpoint,status:'sending',created_at:now}});
      return {subscription,message,sessionHash:String(device.session_hash),subscriptionJson:String(device.subscription_json),updatedAt:String(device.updated_at)};
    });
    if('result' in reserved)return reserved.result;
    let result:'sent'|'expired'|'failed'|'unknown'='sent';
    try{await transport(reserved.subscription,reserved.message,vapid);}
    catch(error){
      const status=Number((error as {statusCode?:number}|null)?.statusCode);
      result=status===404||status===410?'expired':status>=400&&status<500?'failed':'unknown';
    }
    await database.transaction(async session=>{
      await session.execute({kind:'update',table:deliveries,values:{status:result},filters:[...key,eq('status','sending')]});
      if(result==='expired')await session.execute({kind:'delete',table:subscriptions,
        filters:[app,eq('endpoint_hash',endpoint),eq('session_hash',reserved.sessionHash),eq('subscription_json',reserved.subscriptionJson),eq('updated_at',reserved.updatedAt)]});
    });
    return result;
  }

  // Await each group before claiming another. A command failure cannot leave in-flight sends unobserved.
  for(let i=0;i<devices.length;i+=4){
    const results=await Promise.allSettled(devices.slice(i,i+4).map(device=>deliver(String(device.endpoint_hash),Number(device.user_id))));
    for(const result of results){
      if(result.status==='rejected')throw result.reason;
      summary[result.value]++;
    }
  }
  return summary;
}
