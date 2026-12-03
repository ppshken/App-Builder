import type {DatabaseSession,DatabaseFilter} from './database-core';
import {SystemMembershipRepository} from './system-membership-repository';
import type {TableAccess} from './access';
import {systemMetadataRows} from './system-metadata-reader';

/** Returns explicit local grants, not the final authorization decision or auto grants. */
export class SystemRoleRepository {
  constructor(private readonly session:DatabaseSession) {}
  private rows(table:string,columns:string[],filters:DatabaseFilter[],order:string[]) {return systemMetadataRows(this.session,table,columns,filters,order);}
  async localGrants(appId:string,userId:number) {
    const member=await new SystemMembershipRepository(this.session).member(appId,userId);
    if(!member?.can_use||!member.resolved_role)return null;
    const filters:DatabaseFilter[]=[{column:'app_id',operator:'eq',value:appId},{column:'role_name',operator:'eq',value:member.resolved_role}];
    const grants=await this.rows('_application_role_tables',['table_name','can_read','can_create','can_update','can_delete','can_export'],filters,['table_name']);
    const actions=await this.rows('_application_role_actions',['action_name'],filters,['action_name']);
    const rules=await this.rows('_application_role_rows',['table_name','operation','expression'],filters,['table_name','operation']);
    const tables:Record<string,TableAccess>=Object.create(null),rowRules:Record<string,string>=Object.create(null);
    for(const grant of grants)tables[String(grant.table_name)]={read:!!grant.can_read,create:!!grant.can_create,update:!!grant.can_update,delete:!!grant.can_delete,export:!!grant.can_export};
    for(const rule of rules)rowRules[String(rule.table_name)+':'+String(rule.operation)]=String(rule.expression);
    return {role:{name:member.resolved_role,label:member.label!},autoGrant:!!member.auto_grant,tables,actions:actions.map(action=>String(action.action_name)),rowRules};
  }
}
