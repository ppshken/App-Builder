import type {DatabaseFilter,DatabaseSession} from './database-core';
export type SystemMembership={role_name:string|null;can_use:number;label:string|null;resolved_role:string|null;auto_grant:number|null};
/** Reads membership only; callers must still apply dataset ceilings and row/action permissions. */
export class SystemMembershipRepository {
  constructor(private readonly database:DatabaseSession) {}
  private filters(appId:string,userId:number):DatabaseFilter[] {
    if(!appId||!Number.isSafeInteger(userId)||userId<1)throw new Error('Invalid membership scope');
    return [{column:'app_id',operator:'eq',value:appId},{column:'user_id',operator:'eq',value:userId}];
  }
  async member(appId:string,userId:number):Promise<SystemMembership|undefined> {
    const row=(await this.database.execute({kind:'select',table:'_application_members',columns:['role_name','can_use'],filters:this.filters(appId,userId),limit:1})).rows[0];
    if(!row)return undefined;
    const roleName=row.role_name==null?null:String(row.role_name);
    const role=roleName==null?undefined:(await this.database.execute({kind:'select',table:'_application_local_roles',columns:['name','label','auto_grant'],filters:[{column:'app_id',operator:'eq',value:appId},{column:'name',operator:'eq',value:roleName}],limit:1})).rows[0];
    return {role_name:roleName,can_use:Number(row.can_use),label:role?String(role.label):null,resolved_role:role?String(role.name):null,auto_grant:role?Number(role.auto_grant):null};
  }
  async isBuilder(appId:string,userId:number) {
    return (await this.database.execute({kind:'select',table:'_application_builders',columns:['user_id'],filters:this.filters(appId,userId),limit:1})).rows.length===1;
  }
}
