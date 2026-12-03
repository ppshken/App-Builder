import {randomUUID} from 'node:crypto';
import {applicationTable} from './application-context';
import {withActionTrace,type TraceStep} from './action-trace';
import {withAuditActor} from './audit-context';
import {AUDIT_CATEGORIES,AUDIT_OPERATIONS} from './audit-display';
import {tokenHash} from './auth-attempt-policy';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseFilter,DatabaseSession,UniversalDatabase} from './database-core';
import {parseExpression} from './expression';
import {hashPassword} from './password';
import {protectedRequestIdentityOptions,requestUsesPublishedPwa} from './request-identity';
import {draftCookie} from './draft-cookie';
import {executeSystemAction} from './system-action-engine';
import {simulateSystemWorkflow,withoutSystemWorkflows} from './system-automation-engine';
import {applicationEq as eq} from './system-application-access';
import {systemApplicationCatalog} from './system-application-catalog';
import {SystemRequestIdentity} from './system-request-identity';
import {manageSystemUserSetting,saveSystemUserSettings,systemExpressionUser,systemUserSettingDefinitions,systemUserSettingValues} from './system-user-settings';

const UUID_RE=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function assertLiveUserSettings(request:Request){
  const workspace=request.headers.get('x-nocode-workspace');
  if((workspace&&workspace!=='live')||(!requestUsesPublishedPwa(request)&&draftCookie(request))){
    throw new AuthError('กลับเวอร์ชันจริงก่อนจัดการค่าตั้งค่าผู้ใช้',409);
  }
}

function parseAuditDate(value:string){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new AuthError('วันที่ต้องเป็นปี-เดือน-วัน เช่น 2026-10-09');
  const stamp=Date.parse(value+'T00:00:00+07:00');
  if(!Number.isFinite(stamp)||new Date(stamp+7*3600000).toISOString().slice(0,10)!==value){
    throw new AuthError('วันที่ไม่ถูกต้อง กรุณาเลือกวันที่มีอยู่จริง');
  }
  return stamp;
}

function positiveInt(value:string|null,fallback:number,max:number){
  if(value===null)return fallback;
  if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>max)throw new AuthError('จำนวนรายการหรือหน้าที่เลือกไม่ถูกต้อง');
  return Number(value);
}

async function hasTable(session:DatabaseSession,table:string){
  return Number((await session.execute({kind:'tableExists',table})).rows[0]?.count??0)>0;
}

export function createSystemAdminHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);

  async function resolveAuth(request:Request,write=false){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,options);
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    return {token,url,...resolved};
  }

  return {
    async applicationAccess(request:Request){
      try{
        const {token,access}=await resolveAuth(request,false);
        return authJsonResponse(request,access,token);
      }catch(error){return authFailure(error);}
    },

    async auditLog(request:Request){
      try{
        const {token,url,access}=await resolveAuth(request,false);
        if(!access.owner)throw new AuthError('ประวัติการแก้ไขสำหรับเจ้าของแอปเท่านั้น',403);
        const params=url.searchParams;
        const data=await database.transaction(async session=>{
          if(!await hasTable(session,'_audit_log')){
            if(params.get('options')==='1')return {actors:[]};
            return {rows:[],total:0,page:1,pages:1,page_size:20};
          }
          const id=params.get('id');
          if(id){
            if(!UUID_RE.test(id))throw new AuthError('รหัสประวัติไม่ถูกต้อง');
            const row=(await session.execute({
              kind:'select',table:'_audit_log',
              columns:['event_id','request_id','occurred_at','actor_id','actor_name','actor_email','actor_role','category','entity_type','entity_key','entity_label','operation','source','changes_json'],
              textColumns:['occurred_at','actor_id'],
              filters:[eq('event_id',id)],limit:1,
            })).rows[0];
            if(!row)throw new AuthError('ไม่พบรายการประวัตินี้',404);
            const {changes_json,...rest}=row;
            return {...rest,occurred_at:Number(rest.occurred_at),actor_id:Number(rest.actor_id),changes:JSON.parse(String(changes_json||'[]'))};
          }
          if(params.get('options')==='1'){
            const rows=(await session.execute({
              kind:'select',table:'_audit_log',
              columns:['actor_email','actor_name','occurred_at'],textColumns:['occurred_at'],
              order:[{column:'occurred_at',descending:true}],limit:500,
            })).rows;
            const seen=new Map<string,{email:string;name:string;last_seen:number}>();
            for(const row of rows){
              const email=String(row.actor_email??'');
              if(!seen.has(email))seen.set(email,{email,name:String(row.actor_name??''),last_seen:Number(row.occurred_at)});
            }
            return {actors:[...seen.values()]};
          }

          const filters:DatabaseFilter[]=[];
          const category=params.get('category')||'';
          const operation=params.get('operation')||'';
          const actor=params.get('actor')||'';
          const from=params.get('from')||'';
          const to=params.get('to')||'';
          const q=(params.get('q')||'').trim().toLowerCase();
          if(q.length>300)throw new AuthError('ข้อความค้นหาต้องไม่เกิน 300 ตัวอักษร');
          if(actor.length>254)throw new AuthError('อีเมลผู้แก้ไขยาวเกินไป');
          if(category){
            if(!Object.hasOwn(AUDIT_CATEGORIES,category))throw new AuthError('หมวดประวัติไม่ถูกต้อง');
            filters.push(eq('category',category));
          }
          if(operation){
            if(!Object.hasOwn(AUDIT_OPERATIONS,operation))throw new AuthError('การทำรายการไม่ถูกต้อง');
            filters.push(eq('operation',operation));
          }
          if(actor)filters.push(eq('actor_email',actor));
          const start=from?parseAuditDate(from):undefined;
          const end=to?parseAuditDate(to)+86400000:undefined;
          if(start!==undefined&&end!==undefined&&start>=end)throw new AuthError('วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด');
          if(start!==undefined)filters.push({column:'occurred_at',operator:'gte',value:start});
          if(end!==undefined)filters.push({column:'occurred_at',operator:'lt',value:end});

          const requested=positiveInt(params.get('page'),1,1000000000);
          const size=positiveInt(params.get('page_size'),20,100);
          const allMatched=(await session.execute({
            kind:'select',table:'_audit_log',
            columns:['event_id','request_id','occurred_at','actor_id','actor_name','actor_email','actor_role','category','entity_type','entity_key','entity_label','operation','source','changes_json'],
            textColumns:['occurred_at','actor_id'],
            filters,
            order:[{column:'occurred_at',descending:true}],
            limit:1000,
          })).rows.filter(row=>!q||[row.entity_label,row.actor_name,row.actor_email,row.changes_json].some(v=>String(v??'').toLowerCase().includes(q)));
          const total=allMatched.length;
          const pages=Math.max(1,Math.ceil(total/size));
          const page=Math.min(requested,pages);
          const slice=allMatched.slice((page-1)*size,page*size).map(row=>{
            const changes=JSON.parse(String(row.changes_json||'[]'));
            const {changes_json:_,...rest}=row;
            return {...rest,occurred_at:Number(rest.occurred_at),actor_id:Number(rest.actor_id),changed_fields:Array.isArray(changes)?changes.length:0};
          });
          return {rows:slice,total,page,pages,page_size:size};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async listUsers(request:Request){
      try{
        const {token,user,access}=await resolveAuth(request,false);
        if(!access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่จัดการผู้ใช้ได้',403);
        const data=await database.transaction(async session=>{
          let roles=(await session.execute({
            kind:'select',table:'_roles',columns:['name','label','builder'],
            order:[{column:'label'},{column:'name'}],limit:200,
          })).rows.map(row=>({name:String(row.name),label:String(row.label),builder:Number(row.builder)}));
          if(!roles.some(r=>r.name!=='owner'&&!r.builder)){
            const basicName='builder_user';
            const exists=roles.some(r=>r.name===basicName);
            if(!exists){
              await session.execute({kind:'insert',table:'_roles',values:{name:basicName,label:'ผู้ใช้งานระบบ',builder:0}});
              roles=[...roles,{name:basicName,label:'ผู้ใช้งานระบบ',builder:0}];
            }
          }
          if(!roles.some(r=>r.name==='developer')){
            await session.execute({kind:'insert',table:'_roles',values:{name:'developer',label:'นักพัฒนา',builder:1}});
            roles=[...roles,{name:'developer',label:'นักพัฒนา',builder:1}];
          }
          const roleLabels=new Map(roles.map(r=>[r.name,r.label]));
          const profiles=new Map(
            (await session.execute({
              kind:'select',table:'_user_profiles',columns:['user_id','avatar'],textColumns:['user_id'],limit:1000,
            })).rows.map(r=>[Number(r.user_id),String(r.avatar??'')]),
          );
          const now=Date.now();
          const attemptRows=(await session.execute({
            kind:'select',table:'_auth_attempts',columns:['scope','count','expires_at'],
            textColumns:['expires_at'],
            filters:[{column:'expires_at',operator:'gt',value:now}],limit:1000,
          })).rows;
          const attempts=new Map(attemptRows.map(a=>[String(a.scope),{count:Number(a.count??0),expires_at:Number(a.expires_at??0)}]));
          const globalAttempt=attempts.get('global');
          const users=(await session.execute({
            kind:'select',table:'_users',
            columns:['id','name','email','username','role','active','created_at','nickname','department'],
            textColumns:['id','created_at'],
            order:[{column:'id'}],limit:1000,
          })).rows.map(row=>{
            const id=Number(row.id);
            const lock=attempts.get(tokenHash('user:'+id));
            return {
              ...row,
              id,
              email:String(row.email??''),
              username:String(row.username??''),
              nickname:String(row.nickname??''),
              department:String(row.department??''),
              avatar:profiles.get(id)??'',
              role:String(row.role),
              role_label:roleLabels.get(String(row.role))??String(row.role),
              active:Number(row.active),
              created_at:Number(row.created_at),
              login_locked_until:lock&&lock.count>=5?lock.expires_at:0,
            };
          });
          const catalogApps=await systemApplicationCatalog(session,user);
          const apps=catalogApps.map(a=>({id:a.id,label:a.label,icon:a.icon,icon_image:a.icon_image,icon_color:a.icon_color}));
          const builders=(await session.execute({
            kind:'select',table:'_application_builders',columns:['app_id','user_id'],textColumns:['user_id'],limit:1000,
          })).rows.map(b=>({app_id:String(b.app_id),user_id:Number(b.user_id)}));
          const basicRole=roles.find(r=>r.name!=='owner'&&!r.builder)?.name??roles.find(r=>r.name!=='owner')?.name??'owner';
          return {
            users,
            roles,
            tables:[],
            actions:[],
            builder_security:{separated:true,apps,builders,basic_role:basicRole},
            global_login_locked_until:globalAttempt&&globalAttempt.count>=20?globalAttempt.expires_at:0,
            me:user.id,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async mutateUsers(request:Request){
      try{
        const {token,user,access}=await resolveAuth(request,true);
        if(!access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่จัดการผู้ใช้ได้',403);
        const parsed:unknown=await request.json();
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง');
        const body=parsed as Record<string,unknown>;
        const op=typeof body.op==='string'?body.op:'';

        const result=await database.transaction(async session=>withAuditActor(user,'/api/users',async()=>{
          if(op==='create_user'){
            const name=typeof body.name==='string'?body.name.trim():'';
            const username=typeof body.username==='string'?body.username.trim().toLowerCase():'';
            const email=typeof body.email==='string'&&body.email.trim()?body.email.trim().toLowerCase():null;
            const password=typeof body.password==='string'?body.password:'';
            const role=typeof body.role==='string'&&body.role.trim()?body.role.trim():'owner';
            const active=body.active===undefined?1:(body.active?1:0);
            const avatar=typeof body.avatar==='string'?body.avatar.trim():'';
            if(!name||name.length>120)throw new AuthError('กรุณากรอกชื่อผู้ใช้ไม่เกิน 120 ตัวอักษร');
            if(!username&&!email)throw new AuthError('กรุณาระบุชื่อผู้ใช้ (username) หรืออีเมล');
            if(password.length<4||password.length>128)throw new AuthError('รหัสผ่านต้องมี 4–128 ตัวอักษร');
            const roleRow=(await session.execute({kind:'select',table:'_roles',columns:['name'],filters:[eq('name',role)],limit:1})).rows[0];
            if(!roleRow)throw new AuthError('ไม่พบบทบาทที่เลือก',400);
            if(username){
              const dupUser=(await session.execute({kind:'select',table:'_users',columns:['id'],filters:[eq('username',username)],limit:1})).rows[0];
              if(dupUser)throw new AuthError('ชื่อผู้ใช้ (username) นี้ถูกใช้แล้ว',409);
            }
            if(email){
              const dupEmail=(await session.execute({kind:'select',table:'_users',columns:['id'],filters:[eq('email',email)],limit:1})).rows[0];
              if(dupEmail)throw new AuthError('อีเมลนี้ถูกใช้แล้ว',409);
            }
            const hash=await hashPassword(password);
            const inserted=await session.execute({
              kind:'insert',table:'_users',
              values:{
                name,email,password_hash:hash,role,active,created_at:Date.now(),
                username,nickname:typeof body.nickname==='string'?body.nickname.trim():'',
                department:typeof body.department==='string'?body.department.trim():'',
              },
              returning:['id'],
            });
            const newId=Number(inserted.rows[0]?.id);
            if(avatar&&newId){
              await session.execute({kind:'insert',table:'_user_profiles',values:{user_id:newId,avatar}});
            }
            return {ok:true,id:newId};
          }

          if(op==='update_user'||op==='edit_user'){
            const targetId=Number(body.id);
            if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('รหัสผู้ใช้ไม่ถูกต้อง');
            const target=(await session.execute({
              kind:'select',table:'_users',columns:['id','role','active','email','username'],textColumns:['id'],
              filters:[eq('id',targetId)],limit:1,
            })).rows[0];
            if(!target)throw new AuthError('ไม่พบผู้ใช้',404);
            const nextRole=typeof body.role==='string'&&body.role.trim()?body.role.trim():String(target.role);
            const nextActive=body.active===undefined?Number(target.active):(body.active?1:0);
            if(String(target.role)==='owner'&&(nextRole!=='owner'||nextActive===0)){
              const activeOwners=(await session.execute({
                kind:'select',table:'_users',columns:['id'],filters:[eq('role','owner'),eq('active',1)],limit:10,
              })).rows;
              if(activeOwners.length<=1)throw new AuthError('ต้องมีเจ้าของระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี',409);
            }
            const values:Record<string,string|number|null>={role:nextRole,active:nextActive};
            if(typeof body.name==='string'&&body.name.trim())values.name=body.name.trim();
            if(body.email!==undefined){
              const nextEmail=typeof body.email==='string'&&body.email.trim()?body.email.trim().toLowerCase():null;
              if(nextEmail&&nextEmail!==(target.email?String(target.email):null)){
                const dup=(await session.execute({kind:'select',table:'_users',columns:['id'],filters:[eq('email',nextEmail)],limit:1})).rows[0];
                if(dup&&Number(dup.id)!==targetId)throw new AuthError('อีเมลนี้ถูกใช้แล้ว',409);
              }
              values.email=nextEmail;
            }
            if(typeof body.username==='string'){
              const nextUsername=body.username.trim().toLowerCase();
              if(nextUsername&&nextUsername!==String(target.username??'')){
                const dup=(await session.execute({kind:'select',table:'_users',columns:['id'],filters:[eq('username',nextUsername)],limit:1})).rows[0];
                if(dup&&Number(dup.id)!==targetId)throw new AuthError('ชื่อผู้ใช้ (username) นี้ถูกใช้แล้ว',409);
              }
              values.username=nextUsername;
            }
            if(typeof body.nickname==='string')values.nickname=body.nickname.trim();
            if(typeof body.department==='string')values.department=body.department.trim();
            await session.execute({kind:'update',table:'_users',values,filters:[eq('id',targetId)]});
            if(String(target.role)==='developer'&&nextRole!=='developer'&&nextRole!=='owner'){
              await session.execute({kind:'delete',table:'_application_builders',filters:[eq('user_id',targetId)]});
            }
            if(body.avatar!==undefined){
              const avatar=typeof body.avatar==='string'?body.avatar.trim():'';
              const updatedProfile=await session.execute({kind:'update',table:'_user_profiles',values:{avatar},filters:[eq('user_id',targetId)]});
              if(!updatedProfile.affected&&avatar){
                await session.execute({kind:'insert',table:'_user_profiles',values:{user_id:targetId,avatar}});
              }
            }
            const identityChanged=(values.email!==undefined&&values.email!==(target.email?String(target.email):null))
              ||(values.username!==undefined&&values.username!==String(target.username??''))
              ||nextActive!==Number(target.active);
            if(nextActive===0||identityChanged)await session.execute({kind:'delete',table:'_sessions',filters:[eq('user_id',targetId)]});
            return {ok:true,id:targetId};
          }

          if(op==='reset_password'){
            const targetId=Number(body.id);
            const password=typeof body.password==='string'?body.password:'';
            if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('รหัสผู้ใช้ไม่ถูกต้อง');
            if(password.length<4||password.length>128)throw new AuthError('รหัสผ่านใหม่ต้องมี 4–128 ตัวอักษร');
            const hash=await hashPassword(password);
            const updated=await session.execute({kind:'update',table:'_users',values:{password_hash:hash},filters:[eq('id',targetId)]});
            if(updated.affected!==1)throw new AuthError('ไม่พบผู้ใช้',404);
            await session.execute({kind:'delete',table:'_auth_attempts',filters:[eq('scope',tokenHash('user:'+targetId))]});
            await session.execute({kind:'delete',table:'_sessions',filters:[eq('user_id',targetId)]});
            return {ok:true,id:targetId};
          }

          if(op==='delete_user'){
            const targetId=Number(body.id);
            if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('รหัสผู้ใช้ไม่ถูกต้อง');
            if(targetId===user.id)throw new AuthError('ไม่สามารถลบบัญชีของตัวเองได้',409);
            const target=(await session.execute({
              kind:'select',table:'_users',columns:['id','role','active'],textColumns:['id'],
              filters:[eq('id',targetId)],limit:1,
            })).rows[0];
            if(!target)throw new AuthError('ไม่พบผู้ใช้',404);
            if(String(target.role)==='owner'&&Number(target.active)===1){
              const activeOwners=(await session.execute({
                kind:'select',table:'_users',columns:['id'],filters:[eq('role','owner'),eq('active',1)],limit:10,
              })).rows;
              if(activeOwners.length<=1)throw new AuthError('ต้องมีเจ้าของระบบที่เปิดใช้งานอย่างน้อย 1 บัญชี',409);
            }
            await session.execute({kind:'delete',table:'_users',filters:[eq('id',targetId)]});
            return {ok:true,id:targetId};
          }

          if(op==='create_role'||op==='update_role'){
            const name=op==='create_role'
              ?(typeof body.name==='string'&&body.name.trim()?body.name.trim():'role_'+randomUUID().slice(0,8))
              :(typeof body.name==='string'?body.name.trim():'');
            const label=typeof body.label==='string'?body.label.trim():'';
            const builder=body.builder?1:0;
            if(name==='owner')throw new AuthError('บทบาทเจ้าของแอปเป็นบทบาทระบบ แก้ไขไม่ได้',400);
            if(!/^[a-z][a-z0-9_]{0,40}$/.test(name)||!label||label.length>100)throw new AuthError('ชื่อบทบาทไม่ถูกต้อง',400);
            const existingRole=(await session.execute({kind:'select',table:'_roles',columns:['name'],filters:[eq('name',name)],limit:1})).rows[0];
            if(op==='create_role'&&existingRole)throw new AuthError('มีบทบาทชื่อนี้อยู่แล้ว',409);
            if(op==='update_role'&&!existingRole)throw new AuthError('ไม่พบบทบาท',404);
            if(op==='create_role')await session.execute({kind:'insert',table:'_roles',values:{name,label,builder}});
            else await session.execute({kind:'update',table:'_roles',values:{label,builder},filters:[eq('name',name)]});
            if(body.tables&&typeof body.tables==='object'&&!Array.isArray(body.tables)){
              await session.execute({kind:'delete',table:'_role_tables',filters:[eq('role_name',name)]});
              for(const [tbl,rights] of Object.entries(body.tables as Record<string,Record<string,unknown>>)){
                if(!rights||typeof rights!=='object')continue;
                await session.execute({
                  kind:'insert',table:'_role_tables',
                  values:{
                    role_name:name,table_name:tbl,
                    can_read:rights.read?1:0,can_create:rights.create?1:0,
                    can_update:rights.update?1:0,can_delete:rights.delete?1:0,can_export:rights.export?1:0,
                  },
                });
              }
            }
            if(body.row_rules&&typeof body.row_rules==='object'&&!Array.isArray(body.row_rules)){
              await session.execute({kind:'delete',table:'_role_row_rules',filters:[eq('role_name',name)]});
              for(const [key,expr] of Object.entries(body.row_rules as Record<string,unknown>)){
                const [tbl,operation]=key.split(':');
                const trimmed=typeof expr==='string'?expr.trim():'';
                if(tbl&&operation&&trimmed){
                  await session.execute({kind:'insert',table:'_role_row_rules',values:{role_name:name,table_name:tbl,operation,expression:trimmed}});
                }
              }
            }
            if(Array.isArray(body.actions)){
              await session.execute({kind:'delete',table:'_role_actions',filters:[eq('role_name',name)]});
              for(const act of [...new Set(body.actions.filter((a):a is string=>typeof a==='string'&&a.trim().length>0))]){
                await session.execute({kind:'insert',table:'_role_actions',values:{role_name:name,action_name:act}});
              }
            }
            return {ok:true,name};
          }

          if(op==='delete_role'){
            const name=typeof body.name==='string'?body.name.trim():'';
            if(!name)throw new AuthError('กรุณาระบุชื่อบทบาท',400);
            if(name==='owner')throw new AuthError('ลบบทบาทเจ้าของแอปไม่ได้',400);
            const assigned=(await session.execute({kind:'select',table:'_users',columns:['id'],filters:[eq('role',name)],limit:1})).rows[0];
            if(assigned)throw new AuthError('มีผู้ใช้ในบทบาทนี้ กรุณาย้ายบทบาทผู้ใช้ก่อนลบ',409);
            await session.execute({kind:'delete',table:'_role_tables',filters:[eq('role_name',name)]});
            await session.execute({kind:'delete',table:'_role_row_rules',filters:[eq('role_name',name)]});
            await session.execute({kind:'delete',table:'_role_actions',filters:[eq('role_name',name)]});
            await session.execute({kind:'delete',table:'_roles',filters:[eq('name',name)]});
            return {ok:true,name};
          }

          if(op==='revoke_sessions'){
            const targetId=Number(body.id);
            if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('รหัสผู้ใช้ไม่ถูกต้อง');
            await session.execute({kind:'delete',table:'_sessions',filters:[eq('user_id',targetId)]});
            return {ok:true,id:targetId};
          }

          if(op==='unlock_login'){
            const targetId=body.id!==undefined?Number(body.id):NaN;
            if(Number.isSafeInteger(targetId)&&targetId>=1){
              await session.execute({kind:'delete',table:'_auth_attempts',filters:[eq('scope',tokenHash('user:'+targetId))]});
            }else{
              await session.execute({kind:'delete',table:'_auth_attempts',filters:[{column:'scope',operator:'ne',value:''}]});
            }
            return {ok:true};
          }

          if(op==='set_application_builder'){
            const appId=typeof body.app_id==='string'?body.app_id.trim():'';
            const targetId=Number(body.user_id);
            const canManage=Boolean(body.can_manage);
            if(!appId||!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('ข้อมูลผู้พัฒนาแอปไม่ถูกต้อง');
            await session.execute({kind:'delete',table:'_application_builders',filters:[eq('app_id',appId),eq('user_id',targetId)]});
            if(canManage)await session.execute({kind:'insert',table:'_application_builders',values:{app_id:appId,user_id:targetId}});
            return {ok:true};
          }

          if(op==='separate_builder_security')return {ok:true};

          throw new AuthError('คำสั่งจัดการผู้ใช้ไม่รองรับในรุ่นนี้',409);
        }));
        return authJsonResponse(request,result,token);
      }catch(error){return authFailure(error);}
    },

    async getUserSettings(request:Request){
      try{
        const {token,user,application,access}=await resolveAuth(request,false);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const data=await database.transaction(async session=>{
          const roles=(await session.execute({
            kind:'select',table:'_roles',columns:['name','label'],order:[{column:'label'},{column:'name'}],limit:200,
          })).rows;
          const definitions=await systemUserSettingDefinitions(session,application.id);
          const values=await systemUserSettingValues(session,application.id,user.id,definitions);
          return {roles,definitions,values,expressionUser:{
            ...await systemExpressionUser(session,application.id,user,access,values),username:user.username,
          }};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async saveUserSettings(request:Request){
      try{
        const {token,user,application}=await resolveAuth(request,true);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        assertLiveUserSettings(request);
        const parsed:unknown=await request.json();
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง');
        await database.transaction(session=>saveSystemUserSettings(session,application.id,user.id,(parsed as Record<string,unknown>).values));
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },

    async manageUserSettings(request:Request){
      try{
        const {token,user,application,access}=await resolveAuth(request,true);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        if(!access.builder)throw new AuthError('ผู้พัฒนาแอปเท่านั้นที่กำหนดค่าตั้งค่าผู้ใช้ได้',403);
        assertLiveUserSettings(request);
        const parsed:unknown=await request.json();
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง');
        await database.transaction(session=>withAuditActor(user,'/api/user-settings',()=>
          manageSystemUserSetting(session,application.id,parsed as Record<string,unknown>)));
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },


    async simulateReadiness(request:Request){
      try{
        const {token,user,application,access}=await resolveAuth(request,true);
        if(!user||!access.builder)throw new AuthError('ส่วนนี้สำหรับผู้สร้างแอพ',403);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??'')){
          throw new AuthError('การจำลองบน PostgreSQL รองรับเฉพาะเวอร์ชันจริง',409);
        }
        const body:unknown=await request.json();
        if(!body||typeof body!=='object'||Array.isArray(body))throw new AuthError('กรุณาระบุรายการที่จะทดสอบ');
        const {kind,name,id:rawId}=body as Record<string,unknown>;
        if((kind!=='action'&&kind!=='automation')||typeof name!=='string')throw new AuthError('กรุณาระบุรายการที่จะทดสอบ');
        const id=typeof rawId==='number'?rawId:typeof rawId==='string'&&/^\d{1,16}$/.test(rawId)?Number(rawId):NaN;
        if(!Number.isSafeInteger(id)||id<1)throw new AuthError('กรุณาระบุ id ของแถวเป็นจำนวนเต็มบวก');
        const steps:TraceStep[]=[],rollback=Symbol('simulation rollback');
        let error='';
        try{
          await database.transaction(async session=>{
            await withActionTrace(steps,()=>withoutSystemWorkflows(async()=>{
              const context={user,application,access};
              if(kind==='automation')await simulateSystemWorkflow(session,context,name,id);
              else{
                const result=await executeSystemAction(session,context,name,id,null,0,true);
                if(result.url)steps.push({kind:'navigation',label:'เปิดลิงก์',after:result.url,status:'planned'});
              }
            }));
            throw rollback;
          });
        }catch(cause){
          if(cause!==rollback)error=cause instanceof AuthError?cause.message:'จำลองไม่สำเร็จ กรุณาตรวจสูตรและการตั้งค่า';
        }
        return authJsonResponse(request,{kind,name,id,steps,error,ok:!error,read_only:true,
          note:'ย้อนการแก้ไขข้อมูลทั้งหมดหลังจำลอง · แสดงแผนเพิ่มหรือคัดลอกแถวโดยยังไม่จองรหัส · ไม่ส่งการแจ้งเตือนหรือ API ไม่สร้าง PDF และไม่เพิ่มคิวงาน',
        },token);
      }catch(error){return authFailure(error);}
    },

    async readiness(request:Request){
      try{
        const {token,url,application,access}=await resolveAuth(request,false);
        if(!access.builder)throw new AuthError('ส่วนนี้สำหรับผู้สร้างแอพ',403);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);
        const sampled=url.searchParams.get('sample')==='1';
        const report=await database.transaction(async session=>{
          const tables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label'],
            filters:[eq('owner_app_id',application.id)],limit:500,
          })).rows;
          const shared=(await session.execute({
            kind:'select',table:'_application_datasets',columns:['table_name','can_read'],
            filters:[eq('app_id',application.id)],limit:500,
          })).rows.filter(r=>Number(r.can_read)===1).map(r=>String(r.table_name));
          const accessible=new Set([...tables.map(t=>String(t.name)),...shared]);
          const views=(await session.execute({
            kind:'select',table:applicationTable(application.id,'_views'),
            columns:['name','label','table_name','kind','show_if'],limit:500,
          })).rows;
          const slices=(await session.execute({
            kind:'select',table:applicationTable(application.id,'_slices'),
            columns:['name','label','table_name','filter_expr'],limit:500,
          })).rows;
          const actions=(await session.execute({
            kind:'select',table:applicationTable(application.id,'_actions'),
            columns:['name','label','table_name','condition_expr'],limit:500,
          })).rows;
          const automations=(await session.execute({
            kind:'select',table:applicationTable(application.id,'_automations'),
            columns:['name','label','table_name','config_json'],limit:500,
          })).rows;

          const issues:{kind:string;scope:string;name:string;label:string;severity:'error'|'warning';message:string;href:string}[]=[];
          const hrefOf=(kind:string)=>kind==='view'?'/views':kind==='slice'?'/slices':kind==='action'?'/actions':kind==='automation'?'/workflows':'/data';
          const checkExpr=(expr:unknown,kind:string,name:string,label:string)=>{
            if(typeof expr!=='string'||!expr.trim())return;
            try{parseExpression(expr);}catch(error){
              issues.push({kind,scope:kind,name,label,severity:'error',message:(error as Error).message,href:hrefOf(kind)});
            }
          };
          for(const v of views){
            const kind=String(v.kind||'table'),t=String(v.table_name||''),n=String(v.name),l=String(v.label||n);
            if(!['dashboard','custom'].includes(kind)&&t&&!accessible.has(t)){
              issues.push({kind:'view',scope:'view',name:n,label:l,severity:'error',message:'อ้างอิงตารางที่ไม่มีอยู่: '+t,href:'/views'});
            }
            checkExpr(v.show_if,'view',n,l);
          }
          for(const s of slices){
            const n=String(s.name),l=String(s.label||n),t=String(s.table_name||'');
            if(!accessible.has(t)){
              issues.push({kind:'slice',scope:'slice',name:n,label:l,severity:'error',message:'อ้างอิงตารางที่ไม่มีอยู่: '+t,href:'/slices'});
            }
            checkExpr(s.filter_expr,'slice',n,l);
          }
          for(const a of actions){
            const n=String(a.name),l=String(a.label||n),t=String(a.table_name||'');
            if(!accessible.has(t)){
              issues.push({kind:'action',scope:'action',name:n,label:l,severity:'error',message:'อ้างอิงตารางที่ไม่มีอยู่: '+t,href:'/actions'});
            }
            checkExpr(a.condition_expr,'action',n,l);
          }
          for(const wf of automations){
            const n=String(wf.name),l=String(wf.label||n),t=String(wf.table_name||'');
            if(!accessible.has(t)){
              issues.push({kind:'automation',scope:'automation',name:n,label:l,severity:'error',message:'อ้างอิงตารางที่ไม่มีอยู่: '+t,href:'/workflows'});
            }
            try{
              const cfg=JSON.parse(String(wf.config_json||'{}')) as {condition_expr?:unknown};
              checkExpr(cfg.condition_expr,'automation',n,l);
            }catch{
              issues.push({kind:'automation',scope:'automation',name:n,label:l,severity:'error',message:'config_json ไม่ถูกต้อง',href:'/workflows'});
            }
          }
          const errors=issues.filter(i=>i.severity==='error').length;
          const warnings=issues.filter(i=>i.severity==='warning').length;
          return {
            ok:errors===0,
            provider:database.provider,
            checked:tables.length+views.length+slices.length+actions.length+automations.length,
            errors,
            warnings,
            issues,
            skipped:[] as string[],
            excluded:{} as Record<string,number>,
            checked_at:new Date().toISOString(),
            sampled,
            summary:{
              tables:tables.length,
              views:views.length,
              slices:slices.length,
              actions:actions.length,
              automations:automations.length,
            },
          };
        });
        return authJsonResponse(request,report,token);
      }catch(error){return authFailure(error);}
    },
  };
}
