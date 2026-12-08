import {DEFAULT_APPLICATION} from './application-context';
import {AuthError} from './auth-error';
import type {DatabaseSession} from './database-core';
import type {ExpressionTable,Value} from './expression';
import {FORMULA_SYSTEM_TABLES} from './formula-system-schema';
import {applicationEq as eq} from './system-application-access';
import {systemMetadataRows} from './system-metadata-reader';

/**
 * Loads the read-only public directory tables (_app_users, _app_user_roles) for the active
 * application through DatabaseSession (works on both PostgreSQL and SQLite).
 * Never exposes credentials, sessions, emails, or private profile fields.
 */
export async function systemFormulaData(
  session:DatabaseSession,
  appId:string,
):Promise<Record<string,ExpressionTable>>{
  const app=appId||DEFAULT_APPLICATION;
  const security=(await session.execute({
    kind:'select',
    table:'_builder_security',
    columns:['separated'],
    filters:[eq('id',1)],
    limit:1,
  })).rows[0];
  const separated=Number(security?.separated)===1;

  const [usersRaw,globalRolesRaw,membersRaw,localRolesRaw,buildersRaw,roleGrantsRaw]=await Promise.all([
    systemMetadataRows(session,'_users',['id','name','nickname','role','active'],[eq('active',1)],['id']),
    systemMetadataRows(session,'_roles',['name','label'],[],['name']),
    systemMetadataRows(session,'_application_members',['user_id','can_use','role_name'],[eq('app_id',app)],['user_id']),
    systemMetadataRows(session,'_application_local_roles',['name','label'],[eq('app_id',app)],['name']),
    systemMetadataRows(session,'_application_builders',['user_id'],[eq('app_id',app)],['user_id']),
    systemMetadataRows(session,'_application_roles',['role_name','can_use'],[eq('app_id',app)],['role_name']),
  ]);

  const globalRoleLabels=new Map<string,string>(
    globalRolesRaw.map(r=>[String(r.name),String(r.label??r.name)]),
  );
  const localRoleLabels=new Map<string,string>(
    localRolesRaw.map(r=>[String(r.name),String(r.label??r.name)]),
  );
  const memberByUser=new Map<number,{can_use:number;role_name:string}>(
    membersRaw.map(r=>[
      Number(r.user_id),
      {can_use:Number(r.can_use),role_name:r.role_name==null?'':String(r.role_name)},
    ]),
  );
  const builderIds=new Set<number>(buildersRaw.map(r=>Number(r.user_id)));
  const grantByRole=new Map<string,number>(
    roleGrantsRaw.map(r=>[String(r.role_name),Number(r.can_use)]),
  );

  const appUsers:Record<string,Value>[]=[];
  const roleMap=new Map<string,Record<string,Value>>(
    localRolesRaw.map(r=>{
      const id=String(r.name);
      return [id,{id,name:String(r.label??id),app_id:app}];
    }),
  );

  for(const u of usersRaw){
    const uid=Number(u.id);
    if(!Number.isSafeInteger(uid)||uid<1)continue;
    const globalRole=String(u.role??'');
    const globalLabel=globalRoleLabels.get(globalRole);
    if(globalLabel===undefined)continue;
    const member=memberByUser.get(uid);
    const hasLocalRole=!!(member&&member.can_use===1&&member.role_name&&localRoleLabels.has(member.role_name));
    const isOwner=globalRole==='owner';
    const isBuilder=separated&&builderIds.has(uid);
    const isLegacyGrant=!member&&!separated&&(app===DEFAULT_APPLICATION||grantByRole.get(globalRole)===1);
    if(!isOwner&&!isBuilder&&!hasLocalRole&&!isLegacyGrant)continue;

    const roleId=!isOwner&&hasLocalRole?member!.role_name:globalRole;
    const roleName=!isOwner&&hasLocalRole?localRoleLabels.get(member!.role_name)!:globalLabel;
    appUsers.push({
      id:uid,
      name:String(u.name??''),
      nickname:String(u.nickname??''),
      role_id:roleId,
      role_name:roleName,
      app_id:app,
    });
    if(!roleMap.has(roleId)){
      roleMap.set(roleId,{id:roleId,name:roleName,app_id:app});
    }
  }

  if(appUsers.length>10000||roleMap.size>10000){
    throw new AuthError('ข้อมูลผู้ใช้หรือบทบาทของแอปเกิน 10,000 รายการสำหรับสูตร',409);
  }

  const records:Record<string,Record<string,Value>[]>={
    _app_users:appUsers,
    _app_user_roles:[...roleMap.values()],
  };

  return Object.fromEntries(
    FORMULA_SYSTEM_TABLES.map(table=>{
      const rows=records[table.name]??[];
      return [
        table.name,
        {
          columns:table.columns.map(c=>c.name),
          key:'id',
          rows,
          labels:Object.fromEntries(rows.map(row=>[String(row.id),String(row.name)])),
          refs:{},
          relatedRefs:{},
        },
      ];
    }),
  );
}
