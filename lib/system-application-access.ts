import {DEFAULT_APPLICATION} from './application-context';
import type {AuthUser} from './auth';
import type {DatabaseFilter,DatabaseSession} from './database-core';
import {systemMetadataRows} from './system-metadata-reader';

export const applicationEq=(column:string,value:string|number):DatabaseFilter=>({column,operator:'eq',value});

/** Loads grants for one account in bounded queries. The membership FK guarantees its local role belongs to the same app. */
export async function readSystemApplicationAccess(session:DatabaseSession,user:AuthUser,appId?:string){
  if(user.role==='owner')return (_id:string)=>({canUse:true,canManage:true});
  const eq=applicationEq;
  const scope=appId===undefined?[]:[eq('app_id',appId)];
  const security=(await session.execute({kind:'select',table:'_builder_security',columns:['separated'],filters:[eq('id',1)],limit:1})).rows[0];
  const separated=Number(security?.separated)===1;
  const local=new Map((await systemMetadataRows(session,'_application_members',['app_id','can_use','role_name'],[eq('user_id',user.id),...scope],['app_id'])).map(row=>[String(row.app_id),row]));
  if(separated||user.role==='developer'){
    const builders=new Set((await systemMetadataRows(session,'_application_builders',['app_id'],[eq('user_id',user.id),...scope],['app_id'])).map(row=>String(row.app_id)));
    return (id:string)=>{
      const member=local.get(id),canManage=builders.has(id);
      return {canUse:canManage||Number(member?.can_use)===1&&!!member?.role_name,canManage};
    };
  }
  const role=(await session.execute({kind:'select',table:'_roles',columns:['builder'],filters:[eq('name',user.role)],limit:1})).rows[0];
  const grants=new Map((await systemMetadataRows(session,'_application_roles',['app_id','can_use','builder'],[eq('role_name',user.role),...scope],['app_id'])).map(row=>[String(row.app_id),row]));
  return (id:string)=>{
    const member=local.get(id),grant=grants.get(id);
    if(member)return {canUse:Number(member.can_use)===1&&!!member.role_name,canManage:false};
    const canUse=id===DEFAULT_APPLICATION||Number(grant?.can_use)===1;
    return {canUse,canManage:canUse&&Number(role?.builder)===1&&(id===DEFAULT_APPLICATION||Number(grant?.builder)===1)};
  };
}
