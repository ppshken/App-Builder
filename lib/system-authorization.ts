import type {UniversalDatabase,DatabaseSession,DatabaseFilter} from './database-core';
import {NO_ACCESS,tableAccess,type AppAccess} from './access';
import {applicationTable,type ApplicationScope} from './application-context';
import {actionPermission} from './action-config';
import {SystemMembershipRepository} from './system-membership-repository';
import {SystemRoleRepository} from './system-role-repository';
import {systemMetadataRows} from './system-metadata-reader';
import type {AuthUser} from './auth';
const eq=(column:string,value:string|number):DatabaseFilter=>({column,operator:'eq',value});

/** Async equivalent of accessFor. Application scope must be resolved by the trusted server. */
export class SystemAuthorization {
  constructor(private readonly database:UniversalDatabase) {}
  async accessFor(user:AuthUser|null,application?:ApplicationScope):Promise<AppAccess> {
    if(!user||user.role==='owner')return this.accessInSession(this.database,user,application);
    return this.database.transaction(session=>this.accessInSession(session,user,application));
  }
  async accessInSession(session:DatabaseSession,user:AuthUser|null,application?:ApplicationScope):Promise<AppAccess> {
    const datasets=application?.datasets;
    if(!user)return NO_ACCESS;
    if(user.role==='owner')return {owner:true,builder:true,tables:{},actions:[],...(datasets?{datasets}:{})};
    const one=async(table:string,columns:string[],filters:DatabaseFilter[])=>(await session.execute({kind:'select',table,columns,filters,limit:1})).rows[0];
    const separated=!!(await one('_builder_security',['separated'],[eq('id',1)]))?.separated;
    const membership=new SystemMembershipRepository(session);
    if((separated||user.role==='developer')&&application&&await membership.isBuilder(application.id,user.id)){
      const member=await membership.member(application.id,user.id);
      const local=member?.can_use&&member.resolved_role?{name:member.role_name!,label:member.label!}:undefined;
      const global=local?undefined:await one('_roles',['label'],[eq('name',user.role)]);
      return {owner:false,builder:true,tables:{},actions:[],...(datasets?{datasets}:{}),...(local?{applicationRole:local}:{}),effectiveRole:local||{name:user.role,label:global?String(global.label):user.role}};
    }
    if(application){
      const member=await membership.member(application.id,user.id);
      if(member){
        const local=await new SystemRoleRepository(session).localGrants(application.id,user.id);
        if(!local)return NO_ACCESS;
        const tables={...local.tables};
        const auto=local.autoGrant?await this.automatic(session,application):undefined;
        if(auto)Object.assign(tables,auto.tables);
        if(datasets)for(const name of Object.keys(tables))tables[name]=tableAccess({owner:false,builder:false,tables,actions:[],datasets},name);
        return {owner:false,builder:false,tables,actions:auto?.actions||local.actions,rowRules:{...local.rowRules},applicationRole:local.role,effectiveRole:local.role,...(datasets?{datasets}:{})};
      }
    }
    if(separated)return NO_ACCESS;
    const role=await one('_roles',['builder','label'],[eq('name',user.role)]);
    if(!role)return NO_ACCESS;
    const grants=await systemMetadataRows(session,'_role_tables',['table_name','can_read','can_create','can_update','can_delete','can_export'],[eq('role_name',user.role)],['table_name']);
    const tables:AppAccess['tables']=Object.fromEntries(grants.map(grant=>[String(grant.table_name),{read:!!grant.can_read,create:!!grant.can_create,update:!!grant.can_update,delete:!!grant.can_delete,export:!!grant.can_export}]));
    const legacyMembership=application&&application.id!=='default'?await one('_application_roles',['can_use','builder'],[eq('app_id',application.id),eq('role_name',user.role)]):undefined;
    if(application&&application.id!=='default'&&!legacyMembership?.can_use)return NO_ACCESS;
    const builder=!!role.builder&&(!application||application.id==='default'||!!legacyMembership?.builder);
    if(datasets)for(const name of Object.keys(tables))tables[name]=tableAccess({owner:false,builder,tables,actions:[],datasets},name);
    const rules=await systemMetadataRows(session,'_role_row_rules',['table_name','operation','expression'],[eq('role_name',user.role)],['table_name','operation']);
    const actions=await systemMetadataRows(session,applicationTable(application?.id??'default','_role_actions'),['action_name'],[eq('role_name',user.role)],['action_name']);
    return {owner:false,builder,tables,rowRules:Object.fromEntries(rules.map(rule=>[String(rule.table_name)+':'+String(rule.operation),String(rule.expression)])),...(application?{effectiveRole:{name:user.role,label:String(role.label)}}:{}),...(datasets?{datasets}:{}),actions:actions.map(action=>String(action.action_name))};
  }
  private async automatic(session:DatabaseSession,application:ApplicationScope){
    const tables=Object.fromEntries(Object.entries(application.datasets??{}).filter(([,rights])=>rights.read).map(([name,rights])=>[name,{...rights}]));
    const actions=await systemMetadataRows(session,applicationTable(application.id,'_actions'),['name','table_name','kind'],[],['name']);
    return {tables,actions:actions.filter(action=>tables[String(action.table_name)]?.read&&tables[String(action.table_name)]?.[actionPermission(String(action.kind))]).map(action=>String(action.name))};
  }
}
