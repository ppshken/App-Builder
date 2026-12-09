import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,readdirSync,readFileSync,statSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import type {TableAccess} from './access';
import {actionPermission} from './action-config';
import {applicationTable,validApplicationId} from './application-context';
import {datasetGrantAccess,ownedDatasetAccess} from './application-dataset-access';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseFilter,DatabaseSession,UniversalDatabase} from './database-core';
import {parseExpression} from './expression';
import {imageMime} from './images';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {systemApplicationCatalog} from './system-application-catalog';
import {readSystemMedia,systemFilesDir,SYSTEM_MEDIA_FIELDS} from './system-media-store';
import {SystemRequestIdentity} from './system-request-identity';

const UUID_RE=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

type MediaItem={
  kind:'image'|'file';
  id:string;
  name:string;
  mime:string;
  size:number;
  folder:string;
  copy_path:string;
  pending:boolean;
  created_at:number|null;
  user_id:number|null;
  app_id:string|null;
  references:{app_id:string;table:string;column:string;row_id:number}[];
};

function scanUniversalMedia():MediaItem[]{
  const rootDir=systemFilesDir();
  const imgDir=join(rootDir,'images');
  const items:MediaItem[]=[];

  if(existsSync(imgDir)){
    for(const file of readdirSync(imgDir)){
      if(!file.endsWith('.meta.json'))continue;
      const id=file.slice(0,-'.meta.json'.length);
      if(!UUID_RE.test(id))continue;
      const binPath=join(imgDir,id+'.bin');
      if(!existsSync(binPath))continue;
      try{
        const meta=JSON.parse(readFileSync(join(imgDir,file),'utf8')) as Record<string,unknown>;
        const st=statSync(binPath);
        items.push({
          kind:'image',id,
          name:String(meta.name||id),
          mime:String(meta.mime||'image/png'),
          size:Number(meta.size??st.size),
          folder:String(meta.folder||''),
          copy_path:'',
          pending:false,
          created_at:meta.created_at?Number(meta.created_at):Math.round(st.mtimeMs),
          user_id:meta.user_id?Number(meta.user_id):null,
          app_id:meta.app_id?String(meta.app_id):null,
          references:[],
        });
      }catch{/* ignore unreadable meta */}
    }
  }

  if(existsSync(rootDir)){
    for(const file of readdirSync(rootDir)){
      if(!file.endsWith('.meta.json'))continue;
      const id=file.slice(0,-'.meta.json'.length);
      if(!UUID_RE.test(id))continue;
      const binPath=join(rootDir,id+'.bin');
      if(!existsSync(binPath))continue;
      try{
        const meta=JSON.parse(readFileSync(join(rootDir,file),'utf8')) as Record<string,unknown>;
        const st=statSync(binPath);
        items.push({
          kind:'file',id,
          name:String(meta.name||id),
          mime:String(meta.mime||'application/octet-stream'),
          size:Number(meta.size??st.size),
          folder:String(meta.folder||''),
          copy_path:'',
          pending:false,
          created_at:meta.created_at?Number(meta.created_at):Math.round(st.mtimeMs),
          user_id:meta.user_id?Number(meta.user_id):null,
          app_id:meta.app_id?String(meta.app_id):null,
          references:[],
        });
      }catch{/* ignore unreadable meta */}
    }
  }

  return items;
}

async function listSystemMedia(database:UniversalDatabase){
  const media=new Map(scanUniversalMedia().map(item=>[item.kind+':'+item.id,item]));
  for(const kind of ['image','file'] as const){
    let after='';
    for(;;){
      const {rows}=await database.execute({kind:'select',table:'_system_media',
        columns:SYSTEM_MEDIA_FIELDS,filters:[eq('kind',kind),{column:'id',operator:'gt',value:after}],order:[{column:'id'}],limit:500});
      for(const row of rows){
        const id=String(row.id);
        media.set(kind+':'+id,{
          kind,id,name:String(row.name||id),mime:String(row.mime),size:Number(row.size),
          folder:String(row.folder||''),copy_path:'',pending:false,
          created_at:row.created_at==null?null:Number(row.created_at),user_id:row.user_id==null?null:Number(row.user_id),
          app_id:row.app_id?String(row.app_id):null,references:[],
        });
      }
      if(rows.length<500)break;
      after=String(rows[rows.length-1].id);
    }
  }
  return [...media.values()];
}

async function appDatasetRights(session:DatabaseSession,appId:string){
  const owned=(await session.execute({
    kind:'select',table:'_tables',columns:['name','source_kind'],
    filters:[eq('owner_app_id',appId)],limit:500,
  })).rows;
  const datasets:Record<string,TableAccess>={};
  for(const t of owned)datasets[String(t.name)]=ownedDatasetAccess(String(t.source_kind||'INTERNAL_DATABASE'));
  const grants=(await session.execute({
    kind:'select',table:'_application_datasets',
    columns:['table_name','can_read','can_create','can_update','can_delete','can_export'],
    filters:[eq('app_id',appId)],limit:500,
  })).rows;
  for(const g of grants){
    datasets[String(g.table_name)]=datasetGrantAccess({
      can_read:Number(g.can_read),can_create:Number(g.can_create),
      can_update:Number(g.can_update),can_delete:Number(g.can_delete),can_export:Number(g.can_export),
    });
  }
  return datasets;
}

export function createSystemCentralHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);
  const cleanupPlans=new Map<string,{userId:number;ids:{kind:'image'|'file';id:string;size:number}[];createdAt:number}>();

  async function requireOwner(request:Request,write=false){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,{...options,platformAccess:true});
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    if(!resolved.access.owner||resolved.user.role!=='owner'){
      throw new AuthError('เฉพาะเจ้าของ Builder / Admin สูงสุดเท่านั้น',403);
    }
    return {token,url,user:resolved.user};
  }

  async function requireOwnerOrAppBuilder(request:Request,appId:string,write=false){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,{...options,platformAccess:true});
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    if(resolved.access.owner&&resolved.user.role==='owner'){
      return {token,url,user:resolved.user,isOwner:true};
    }
    const isAppBuilder=await database.transaction(async session=>{
      const row=(await session.execute({
        kind:'select',table:'_application_builders',columns:['user_id'],
        filters:[eq('app_id',appId),eq('user_id',resolved.user!.id)],limit:1,
      })).rows[0];
      return Boolean(row);
    });
    if(!isAppBuilder)throw new AuthError('เฉพาะเจ้าของระบบหรือนักพัฒนาของแอปนี้เท่านั้น',403);
    return {token,url,user:resolved.user,isOwner:false};
  }

  return {
    async overview(request:Request){
      try{
        const {token,user}=await requireOwner(request,false);
        const data=await database.transaction(async session=>{
          const apps=await systemApplicationCatalog(session,user);
          const rawTables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label','owner_app_id','source_kind'],
            order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          const datasets=(await session.execute({
            kind:'select',table:'_application_datasets',
            columns:['app_id','table_name','can_read','can_create','can_update','can_delete','can_export'],
            order:[{column:'table_name'},{column:'app_id'}],limit:1000,
          })).rows;
          const pgStatByTable=new Map<string,Record<string,unknown>>();
          if(database.provider==='postgresql'){
            const pgStats=(await session.execute({kind:'pgTableStats'})).rows;
            for(const r of pgStats)pgStatByTable.set(String(r.table_name),r);
          }
          const tables=[];
          for(const t of rawTables){
            const name=String(t.name);
            const stat=pgStatByTable.get('t_'+name);
            let rows=0;
            if(String(t.source_kind||'INTERNAL_DATABASE')==='INTERNAL_DATABASE'){
              if(stat){
                rows=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0]?.count??0);
              }else{
                const exists=Number((await session.execute({kind:'tableExists',table:'t_'+name})).rows[0]?.count??0)>0;
                if(exists)rows=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0]?.count??0);
              }
            }
            tables.push({
              name,
              label:String(t.label??name),
              owner_app_id:String(t.owner_app_id),
              source_kind:String(t.source_kind||'INTERNAL_DATABASE'),
              rows,
              data_bytes:stat?Number(stat.data_bytes??0):null,
              index_bytes:stat?Number(stat.index_bytes??0):null,
              total_bytes:stat?Number(stat.total_bytes??0):null,
              index_count:stat?Number(stat.index_count??0):null,
            });
          }
          const allUsers=(await session.execute({
            kind:'select',table:'_users',columns:['id','active'],limit:1000,
          })).rows;
          const globalRoles=Number((await session.execute({kind:'countRows',table:'_roles'})).rows[0]?.count??0);
          const localRoles=Number((await session.execute({kind:'countRows',table:'_application_local_roles'})).rows[0]?.count??0);
          return {
            apps,
            tables,
            datasets,
            users:{total:allUsers.length,active:allUsers.filter(u=>Number(u.active)===1).length},
            roles:globalRoles+localRoles,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async catalog(request:Request,appId:string){
      try{
        const {token}=await requireOwner(request,false);
        if(!validApplicationId(appId))throw new AuthError('รหัสแอปไม่ถูกต้อง',400);
        const data=await database.transaction(async session=>{
          const app=(await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',appId)],limit:1})).rows[0];
          if(!app)throw new AuthError('ไม่พบแอป',404);
          const tables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label','owner_app_id'],
            order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          const datasets=(await session.execute({
            kind:'select',table:'_application_datasets',
            columns:['app_id','table_name','can_read','can_create','can_update','can_delete','can_export'],
            filters:[eq('app_id',appId)],limit:500,
          })).rows;
          const roles=(await session.execute({
            kind:'select',table:'_roles',columns:['name','label','builder'],
            filters:[{column:'name',operator:'ne',value:'owner'}],
            order:[{column:'label'},{column:'name'}],limit:200,
          })).rows;
          const members=(await session.execute({
            kind:'select',table:'_application_roles',columns:['app_id','role_name','can_use','builder'],
            filters:[eq('app_id',appId)],limit:200,
          })).rows;
          const actions=(await session.execute({
            kind:'select',table:applicationTable(appId,'_actions'),columns:['name','label'],
            order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          return {separated:false,tables,datasets,roles,members,actions,action_grants:[]};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async rolesOverview(request:Request,appId:string){
      try{
        if(!validApplicationId(appId))throw new AuthError('รหัสแอปไม่ถูกต้อง',400);
        const {token}=await requireOwnerOrAppBuilder(request,appId,false);
        const data=await database.transaction(async session=>{
          const app=(await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',appId)],limit:1})).rows[0];
          if(!app)throw new AuthError('ไม่พบแอป',404);
          const builders=(await session.execute({
            kind:'select',table:'_application_builders',columns:['user_id'],textColumns:['user_id'],
            filters:[eq('app_id',appId)],limit:500,
          })).rows.map(r=>Number(r.user_id));

          const rawRoles=(await session.execute({
            kind:'select',table:'_application_local_roles',columns:['name','label','auto_grant'],
            filters:[eq('app_id',appId)],order:[{column:'label'},{column:'name'}],limit:200,
          })).rows;
          const roleTables=(await session.execute({
            kind:'select',table:'_application_role_tables',
            columns:['role_name','table_name','can_read','can_create','can_update','can_delete','can_export'],
            filters:[eq('app_id',appId)],limit:1000,
          })).rows;
          const roleActions=(await session.execute({
            kind:'select',table:'_application_role_actions',columns:['role_name','action_name'],
            filters:[eq('app_id',appId)],limit:1000,
          })).rows;
          const roleRows=(await session.execute({
            kind:'select',table:'_application_role_rows',columns:['role_name','table_name','operation','expression'],
            filters:[eq('app_id',appId)],limit:1000,
          })).rows;

          const roles=rawRoles.map(role=>{
            const name=String(role.name);
            const tables=Object.fromEntries(
              roleTables.filter(r=>String(r.role_name)===name).map(g=>[
                String(g.table_name),
                {read:!!g.can_read,create:!!g.can_create,update:!!g.can_update,delete:!!g.can_delete,export:!!g.can_export},
              ]),
            );
            const actions=roleActions.filter(r=>String(r.role_name)===name).map(g=>String(g.action_name));
            const row_rules=Object.fromEntries(
              roleRows.filter(r=>String(r.role_name)===name).map(g=>[String(g.table_name)+':'+String(g.operation),String(g.expression)]),
            );
            return {name,label:String(role.label),auto_grant:Number(role.auto_grant),tables,actions,row_rules};
          });

          const globalRolesMap=new Map(
            (await session.execute({kind:'select',table:'_roles',columns:['name','label'],limit:200})).rows.map(r=>[String(r.name),String(r.label)]),
          );
          const profilesMap=new Map(
            (await session.execute({kind:'select',table:'_user_profiles',columns:['user_id','avatar'],textColumns:['user_id'],limit:1000})).rows.map(r=>[Number(r.user_id),String(r.avatar??'')]),
          );
          const users=(await session.execute({
            kind:'select',table:'_users',
            columns:['id','name','email','username','nickname','department','role','active'],textColumns:['id'],
            order:[{column:'department'},{column:'name'},{column:'id'}],limit:1000,
          })).rows.map(u=>({
            id:Number(u.id),name:String(u.name),email:String(u.email??''),username:String(u.username??''),
            nickname:String(u.nickname??''),department:String(u.department??''),
            avatar:profilesMap.get(Number(u.id))??'',
            platform_role:String(u.role),active:Number(u.active),
            platform_role_label:globalRolesMap.get(String(u.role))??String(u.role),
          }));

          const members=(await session.execute({
            kind:'select',table:'_application_members',columns:['user_id','role_name','can_use'],textColumns:['user_id'],
            filters:[eq('app_id',appId)],limit:1000,
          })).rows.map(m=>({user_id:Number(m.user_id),role_name:m.role_name?String(m.role_name):null,can_use:Number(m.can_use)}));

          const rightsMap=await appDatasetRights(session,appId);
          const allTables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label'],order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          const tables=[];
          for(const t of allTables){
            const name=String(t.name);
            if(!rightsMap[name]?.read)continue;
            const cols=(await session.execute({
              kind:'select',table:'_columns',columns:['name','label','type','is_virtual'],
              filters:[eq('table_name',name)],order:[{column:'pos'},{column:'id'}],limit:200,
            })).rows.filter(c=>!c.is_virtual).map(c=>({name:String(c.name),label:String(c.label),type:String(c.type)}));
            tables.push({name,label:String(t.label),rights:rightsMap[name],columns:cols});
          }

          const actions=(await session.execute({
            kind:'select',table:applicationTable(appId,'_actions'),columns:['name','label','table_name','kind'],
            order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;

          return {separated:false,builders,roles,users,members,tables,actions};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async mutateApplicationAccess(request:Request){
      try{
        const body=await request.json() as Record<string,unknown>;
        const id=typeof body.id==='string'?body.id:'';
        const op=typeof body.op==='string'?body.op:'';
        if(!validApplicationId(id))throw new AuthError('รหัสแอปไม่ถูกต้อง',400);
        const devAllowedOps=['app_role_create','app_role_update','app_role_delete','app_member','app_members'];
        const {token,user}=devAllowedOps.includes(op)
          ? await requireOwnerOrAppBuilder(request,id,true)
          : await requireOwner(request,true);

        const result=await database.transaction(async session=>withAuditActor(user,'/api/applications',async()=>{
          const app=(await session.execute({kind:'select',table:'_applications',columns:['id'],filters:[eq('id',id)],limit:1})).rows[0];
          if(!app)throw new AuthError('ไม่พบแอป',404);

          if(op==='dataset'){
            const table=typeof body.table==='string'?body.table:'';
            const tRow=(await session.execute({kind:'select',table:'_tables',columns:['owner_app_id','source_kind'],filters:[eq('name',table)],limit:1})).rows[0];
            if(!tRow)throw new AuthError('ไม่พบตาราง',404);
            if(String(tRow.owner_app_id)===id)throw new AuthError('ตารางนี้เป็นของแอปอยู่แล้ว',400);
            if(body.remove===true){
              await session.execute({kind:'delete',table:'_application_datasets',filters:[eq('app_id',id),eq('table_name',table)]});
              await session.execute({kind:'delete',table:'_table_shares',filters:[eq('table_name',table),eq('target_app_id',id)]});
              return {ok:true};
            }
            const r=(body.rights&&typeof body.rights==='object'?body.rights:{}) as Record<string,unknown>;
            const vals={
              can_read:r.read?1:0,can_create:r.create?1:0,can_update:r.update?1:0,
              can_delete:r.delete?1:0,can_export:r.export?1:0,
            };
            if(!vals.can_read&&(vals.can_create||vals.can_update||vals.can_delete||vals.can_export)){
              throw new AuthError('ต้องอนุญาตอ่านก่อนให้สิทธิ์อื่น',400);
            }
            await session.execute({kind:'delete',table:'_application_datasets',filters:[eq('app_id',id),eq('table_name',table)]});
            await session.execute({kind:'insert',table:'_application_datasets',values:{app_id:id,table_name:table,...vals}});
            return {ok:true};
          }

          if(op==='role'){
            const role=typeof body.role==='string'?body.role:'';
            if(!role||role==='owner'||typeof body.can_use!=='boolean'||typeof body.builder!=='boolean'){
              throw new AuthError('ข้อมูลสิทธิ์ไม่ถูกต้อง',400);
            }
            await session.execute({kind:'delete',table:'_application_roles',filters:[eq('app_id',id),eq('role_name',role)]});
            await session.execute({
              kind:'insert',table:'_application_roles',
              values:{app_id:id,role_name:role,can_use:body.can_use?1:0,builder:body.builder?1:0},
            });
            return {ok:true};
          }

          if(op==='app_member'||op==='app_members'){
            const setOne=async(userId:number,canUse:boolean,roleName:string|null,inherit?:boolean)=>{
              const u=(await session.execute({kind:'select',table:'_users',columns:['role'],filters:[eq('id',userId)],limit:1})).rows[0];
              if(!u)throw new AuthError('ไม่พบผู้ใช้',404);
              if(String(u.role)==='owner')throw new AuthError('เจ้าของ Builder ใช้สิทธิ์ระบบ ไม่เปลี่ยนเป็นบทบาทของแอป',400);
              if(inherit){
                await session.execute({kind:'delete',table:'_application_members',filters:[eq('app_id',id),eq('user_id',userId)]});
                return;
              }
              if(canUse){
                if(!roleName)throw new AuthError('กรุณาเลือกบทบาทของแอปนี้',400);
                const exists=(await session.execute({kind:'select',table:'_application_local_roles',columns:['name'],filters:[eq('app_id',id),eq('name',roleName)],limit:1})).rows[0];
                if(!exists)throw new AuthError('กรุณาเลือกบทบาทของแอปนี้',400);
              }
              await session.execute({kind:'delete',table:'_application_members',filters:[eq('app_id',id),eq('user_id',userId)]});
              await session.execute({
                kind:'insert',table:'_application_members',
                values:{app_id:id,user_id:userId,role_name:canUse?roleName:null,can_use:canUse?1:0},
              });
            };
            if(op==='app_member'){
              await setOne(Number(body.user_id),Boolean(body.can_use),typeof body.role_name==='string'?body.role_name:null,body.inherit===true);
              return {ok:true};
            }
            const ids=Array.isArray(body.user_ids)?[...new Set(body.user_ids.map(Number))].filter(n=>Number.isSafeInteger(n)&&n>=1):[];
            if(!ids.length||ids.length>100)throw new AuthError('เลือกรายการผู้ใช้ 1–100 บัญชี',400);
            for(const uid of ids)await setOne(uid,true,typeof body.role_name==='string'?body.role_name:null,false);
            return {ok:true,updated:ids.length,user_ids:ids};
          }

          if(op==='app_role_delete'){
            const name=typeof body.name==='string'?body.name:'';
            const inUse=(await session.execute({kind:'select',table:'_application_members',columns:['user_id'],filters:[eq('app_id',id),eq('role_name',name)],limit:1})).rows[0];
            if(inUse)throw new AuthError('ยังมีผู้ใช้ในบทบาทนี้ กรุณาเปลี่ยนบทบาทหรือปิดสิทธิ์เข้าแอปก่อนลบ',409);
            await session.execute({kind:'delete',table:'_application_local_roles',filters:[eq('app_id',id),eq('name',name)]});
            return {ok:true};
          }

          if(op==='app_role_create'||op==='app_role_update'){
            const isCreate=op==='app_role_create';
            const name=isCreate?'ar_'+randomBytes(12).toString('hex'):String(body.name||'');
            const label=typeof body.label==='string'?body.label.trim():'';
            if(!label||label.length>100)throw new AuthError('กรุณาระบุชื่อบทบาทไม่เกิน 100 ตัวอักษร',400);
            const autoGrant=body.auto_grant?1:0;
            const tablesObj=(body.tables&&typeof body.tables==='object'&&!Array.isArray(body.tables)?body.tables:{}) as Record<string,Record<string,unknown>>;
            const actionsList=Array.isArray(body.actions)?[...new Set(body.actions.map(String))]:[];
            const rowRulesObj=(body.row_rules&&typeof body.row_rules==='object'&&!Array.isArray(body.row_rules)?body.row_rules:{}) as Record<string,unknown>;

            if(isCreate){
              await session.execute({kind:'insert',table:'_application_local_roles',values:{app_id:id,name,label,auto_grant:autoGrant}});
            }else{
              const upd=await session.execute({kind:'update',table:'_application_local_roles',values:{label,auto_grant:autoGrant},filters:[eq('app_id',id),eq('name',name)]});
              if(upd.affected!==1)throw new AuthError('ไม่พบบทบาทของแอปนี้',404);
            }
            await session.execute({kind:'delete',table:'_application_role_tables',filters:[eq('app_id',id),eq('role_name',name)]});
            await session.execute({kind:'delete',table:'_application_role_actions',filters:[eq('app_id',id),eq('role_name',name)]});
            await session.execute({kind:'delete',table:'_application_role_rows',filters:[eq('app_id',id),eq('role_name',name)]});

            for(const [tbl,g] of Object.entries(tablesObj)){
              if(!g||typeof g!=='object')continue;
              await session.execute({
                kind:'insert',table:'_application_role_tables',
                values:{
                  app_id:id,role_name:name,table_name:tbl,
                  can_read:g.read?1:0,can_create:g.create?1:0,can_update:g.update?1:0,
                  can_delete:g.delete?1:0,can_export:g.export?1:0,
                },
              });
            }
            for(const act of actionsList){
              const def=(await session.execute({kind:'select',table:applicationTable(id,'_actions'),columns:['table_name','kind'],filters:[eq('name',act)],limit:1})).rows[0];
              if(def&&actionPermission(String(def.kind))){
                await session.execute({kind:'insert',table:'_application_role_actions',values:{app_id:id,role_name:name,action_name:act}});
              }
            }
            for(const [key,expr] of Object.entries(rowRulesObj)){
              const text=typeof expr==='string'?expr.trim():'';
              if(!text)continue;
              parseExpression(text);
              const [tbl,operation]=key.split(':');
              if(tbl&&operation&&['read','create','update','delete'].includes(operation)){
                await session.execute({
                  kind:'insert',table:'_application_role_rows',
                  values:{app_id:id,role_name:name,table_name:tbl,operation,expression:text},
                });
              }
            }
            return {ok:true,name};
          }

          throw new AuthError('คำสั่งจัดการสิทธิ์แอปไม่รองรับ: '+op,400);
        }));
        return authJsonResponse(request,result,token);
      }catch(error){return authFailure(error);}
    },

    async appManagementGet(request:Request){
      try{
        const {token,url}=await requireOwner(request,false);
        const p=url.searchParams;
        const section=p.get('section')||'';

        if(section==='usage'){
          const appFilter=(p.get('app')||'').trim();
          const actorFilter=(p.get('user')||'').trim();
          const eventFilter=(p.get('event')||'').trim();
          const fromStr=(p.get('from')||'').trim();
          const toStr=(p.get('to')||'').trim();
          const pageReq=Math.max(1,Math.floor(Number(p.get('page'))||1));
          const pageSize=30;

          const data=await database.transaction(async session=>{
            const actors=(await session.execute({
              kind:'select',table:'_users',columns:['id','name'],textColumns:['id'],order:[{column:'name'}],limit:500,
            })).rows.map(u=>({id:Number(u.id),name:String(u.name)}));

            const hasUsage=Number((await session.execute({kind:'tableExists',table:'_app_usage'})).rows[0]?.count??0)>0;
            if(!hasUsage)return {rows:[],total:0,page:1,pages:1,actors};

            const filters:DatabaseFilter[]=[];
            if(appFilter)filters.push(eq('app_id',appFilter));
            if(actorFilter&&/^\d+$/.test(actorFilter))filters.push(eq('actor_id',Number(actorFilter)));
            if(eventFilter)filters.push(eq('event',eventFilter));
            if(fromStr&&/^\d{4}-\d{2}-\d{2}$/.test(fromStr)){
              const start=Date.parse(fromStr+'T00:00:00+07:00');
              if(Number.isFinite(start))filters.push({column:'occurred_at',operator:'gte',value:start});
            }
            if(toStr&&/^\d{4}-\d{2}-\d{2}$/.test(toStr)){
              const end=Date.parse(toStr+'T00:00:00+07:00')+86400000;
              if(Number.isFinite(end))filters.push({column:'occurred_at',operator:'lt',value:end});
            }

            const total=Number((await session.execute({kind:'countRows',table:'_app_usage',filters})).rows[0]?.count??0);
            const pages=Math.max(1,Math.ceil(total/pageSize));
            const page=Math.min(pageReq,pages);
            const rows=(await session.execute({
              kind:'select',table:'_app_usage',
              columns:['id','app_id','actor_id','actor_name','event','target','status','occurred_at','error_detail','request_json','duration_ms'],
              textColumns:['id','actor_id','occurred_at'],
              filters,
              order:[{column:'occurred_at',descending:true},{column:'id',descending:true}],
              limit:pageSize,offset:(page-1)*pageSize,
            })).rows.map(r=>({
              id:Number(r.id),
              app_id:r.app_id==null?'':String(r.app_id),
              actor_id:Number(r.actor_id),
              actor_name:String(r.actor_name??''),
              event:String(r.event??''),
              target:String(r.target??''),
              status:Number(r.status??200),
              occurred_at:Number(r.occurred_at??0),
              error_detail:String(r.error_detail??''),
              request_json:String(r.request_json??''),
              duration_ms:r.duration_ms==null?null:Number(r.duration_ms),
            }));
            return {rows,total,page,pages,actors};
          });
          return authJsonResponse(request,data,token);
        }

        if(section==='thumbnail'){
          const kind=p.get('kind')||'';
          const id=p.get('id')||'';
          if(!['image','file'].includes(kind)||!UUID_RE.test(id))throw new AuthError('ไม่พบภาพ',404);
          const item=await readSystemMedia(database,kind==='image'?'image':'file',id);
          if(!item||!imageMime(item.data))throw new AuthError('ไม่ใช่ภาพที่รองรับ',415);
          try{
            const {default:sharp}=await import('sharp');
            const bytes=await sharp(item.data,{limitInputPixels:40000000,animated:false})
              .rotate().resize(160,120,{fit:'inside',withoutEnlargement:true}).webp({quality:70}).toBuffer();
            return new Response(new Uint8Array(bytes),{
              headers:{'Content-Type':'image/webp','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'},
            });
          }catch{
            return new Response(new Uint8Array(item.data),{
              headers:{'Content-Type':item.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'},
            });
          }
        }

        const all=await listSystemMedia(database);
        const appFilter=p.get('app')||'';
        const folderFilter=p.get('folder')||'';
        const q=(p.get('q')||'').trim().toLowerCase();
        const kindFilter=p.get('kind')||'';
        const usedFilter=p.get('used')||'';
        const sort=p.get('sort')||'date_desc';

        const filtered=all.filter(r=>{
          if(appFilter==='__central'&&r.app_id)return false;
          if(appFilter&&appFilter!=='__central'&&r.app_id!==appFilter)return false;
          if(folderFilter==='@unsorted'&&r.folder)return false;
          if(folderFilter&&folderFilter!=='@unsorted'&&r.folder!==folderFilter&&!r.folder.startsWith(folderFilter+'/'))return false;
          if(kindFilter&&r.kind!==kindFilter)return false;
          if(usedFilter==='yes'&&!r.references.length)return false;
          if(usedFilter==='no'&&r.references.length)return false;
          if(q&&!(r.name+' '+r.mime+' '+r.id+' '+r.folder).toLowerCase().includes(q))return false;
          return true;
        });

        filtered.sort((a,b)=>{
          if(sort==='name_asc')return a.name.localeCompare(b.name,'th');
          if(sort==='size_desc')return b.size-a.size;
          return (b.created_at??0)-(a.created_at??0);
        });

        const pageSize=30;
        const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
        const page=Math.min(Math.max(1,Math.floor(Number(p.get('page'))||1)),pages);
        const rows=filtered.slice((page-1)*pageSize,page*pageSize);
        const bytes=filtered.reduce((n,r)=>n+r.size,0);

        const folderCounts=new Map<string,number>();
        for(const r of all){
          if(!r.folder)continue;
          const parts=r.folder.split('/').filter(Boolean);
          for(let i=1;i<=parts.length;i++){
            const fp=parts.slice(0,i).join('/');
            folderCounts.set(fp,(folderCounts.get(fp)??0)+1);
          }
        }
        const folders=[...folderCounts.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([path,count])=>({path,count}));
        const summary={
          total:all.length,
          bytes:all.reduce((n,r)=>n+r.size,0),
          images:all.filter(r=>r.kind==='image').length,
          unused:all.filter(r=>!r.references.length).length,
          shared:0,
        };
        return authJsonResponse(request,{rows,total:filtered.length,bytes,page,pages,folders,summary},token);
      }catch(error){return authFailure(error);}
    },

    async appManagementDelete(request:Request){
      try{
        const {token,user}=await requireOwner(request,true);
        const body=await request.json() as Record<string,unknown>;
        if(body.section==='usage'){
          if(body.confirmation!=='ล้างประวัติ')throw new AuthError('กรุณาพิมพ์ ล้างประวัติ เพื่อยืนยัน',400);
          const scope=String(body.scope||'all');
          const appFilter=typeof body.app==='string'?body.app.trim():'';
          const filters:DatabaseFilter[]=[];
          if(appFilter)filters.push(eq('app_id',appFilter));
          if(scope==='older_7d'){
            filters.push({column:'occurred_at',operator:'lt',value:Date.now()-7*86400000});
          }else if(scope==='older_30d'){
            filters.push({column:'occurred_at',operator:'lt',value:Date.now()-30*86400000});
          }else if(scope==='success_only'){
            filters.push({column:'status',operator:'lt',value:400});
          }else if(scope==='all'){
            filters.push({column:'id',operator:'gt',value:0});
          }else{
            throw new AuthError('รูปแบบการล้างประวัติไม่ถูกต้อง',400);
          }
          const deleted=await database.transaction(async session=>withAuditActor(user,'/api/app-management#clear-usage',async()=>{
            const res=await session.execute({kind:'delete',table:'_app_usage',filters});
            return res.affected;
          }));
          return authJsonResponse(request,{ok:true,deleted},token);
        }
        if(body.confirmation!=='ลบ')throw new AuthError('กรุณายืนยันการลบ',400);
        const kind=String(body.kind||'');
        const id=String(body.id||'');
        if(!['image','file'].includes(kind)||!UUID_RE.test(id))throw new AuthError('ไม่พบไฟล์',404);
        const stored=await database.execute({kind:'select',table:'_system_media',columns:['id'],filters:[eq('kind',kind),eq('id',id)],limit:1});
        if(stored.rows.length)throw new AuthError('ยังลบไฟล์ในฐานข้อมูลไม่ได้จนกว่าจะตรวจการอ้างอิงครบ',409);
        const dir=kind==='image'?join(systemFilesDir(),'images'):systemFilesDir();
        const bin=join(dir,id+'.bin'),meta=join(dir,id+'.meta.json');
        if(!existsSync(bin))throw new AuthError('ไม่พบไฟล์',404);
        unlinkSync(bin);
        if(existsSync(meta))unlinkSync(meta);
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },

    async appManagementPost(request:Request){
      try{
        const {token,user}=await requireOwner(request,true);
        const body=await request.json() as Record<string,unknown>;
        const op=String(body.op||'');
        if(op==='cleanup_preview'){
          const scope=(body.scope&&typeof body.scope==='object'?body.scope:{}) as Record<string,unknown>;
          const all=await listSystemMedia(database);
          // Safety guard: only files with verified empty references (newly tracked uploads, not migrated media) are eligible for bulk cleanup.
          const candidates=all.filter(r=>false&&!r.references.length&&(!scope.kind||r.kind===scope.kind));
          const planToken=randomUUID();
          cleanupPlans.set(planToken,{userId:user.id,ids:candidates.map(c=>({kind:c.kind,id:c.id,size:c.size})),createdAt:Date.now()});
          return authJsonResponse(request,{
            token:planToken,
            scope,
            count:candidates.length,
            bytes:candidates.reduce((n,c)=>n+c.size,0),
            excluded:{referenced:0,staged:0,recent:0,unknown:all.length},
            sample:candidates.slice(0,10).map(c=>({name:c.name,size:c.size})),
          },token);
        }
        if(op==='cleanup_execute'){
          const planToken=String(body.token||'');
          const plan=cleanupPlans.get(planToken);
          if(!plan||plan.userId!==user.id)throw new AuthError('ไม่พบแผนการลบไฟล์ กรุณาตรวจสอบใหม่',404);
          if(body.confirmation!=='ลบไฟล์ไม่มีอ้างอิง')throw new AuthError('กรุณาพิมพ์ ลบไฟล์ไม่มีอ้างอิง เพื่อยืนยัน',400);
          const cursor=Math.max(0,Number(body.cursor||0));
          const chunk=plan.ids.slice(cursor,cursor+50);
          let deleted=0,skipped=0,bytes=0;
          for(const item of chunk){
            const dir=item.kind==='image'?join(systemFilesDir(),'images'):systemFilesDir();
            const bin=join(dir,item.id+'.bin'),meta=join(dir,item.id+'.meta.json');
            if(existsSync(bin)){unlinkSync(bin);if(existsSync(meta))unlinkSync(meta);deleted++;bytes+=item.size;}
            else skipped++;
          }
          const nextCursor=cursor+chunk.length;
          const done=nextCursor>=plan.ids.length;
          if(done)cleanupPlans.delete(planToken);
          return authJsonResponse(request,{cursor:nextCursor,total:plan.ids.length,deleted,skipped,bytes,done},token);
        }
        throw new AuthError('ไม่รองรับคำสั่งนี้',400);
      }catch(error){return authFailure(error);}
    },
  };
}
