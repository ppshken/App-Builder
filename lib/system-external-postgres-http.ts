import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {PostgresAdapter} from './postgres-adapter';
import {decryptPostgresSecret,encryptPostgresSecret} from './postgres-secrets';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {readSystemLegacyJson} from './system-legacy-config';
import {SystemRequestIdentity} from './system-request-identity';
import {systemServerSetting} from './system-server-settings';

export type ExternalPostgresHttpConfig={
  approvedHosts?:readonly string[];
  certificateAuthority?:string;
  profilesFile?:string;
  secretKey?:string;
};

type StoredProfile={
  id:string;
  label:string;
  host:string;
  port:number;
  database:string;
  user:string;
  schema:string;
  passwordEnvelope:string;
  createdAt:number;
};
const profileTable='_system_external_postgres_profiles';
const publicColumns=['id','label','host','port','database_name','user_name','schema_name','created_at'];

function profilesPath(config:ExternalPostgresHttpConfig){
  return config.profilesFile||process.env.EXTERNAL_POSTGRES_PROFILES_FILE?.trim()||join(process.cwd(),'data','external-postgres-profiles.json');
}

function secretKey(config:ExternalPostgresHttpConfig){
  return config.secretKey||process.env.EXTERNAL_POSTGRES_SECRET_KEY?.trim()||process.env.SYSTEM_BACKUP_KEY?.trim()||'';
}

function publicProfile(row:Record<string,unknown>){
  return {
    id:String(row.id),label:String(row.label),host:String(row.host),port:Number(row.port),
    database:String(row.database_name),user:String(row.user_name),schema:String(row.schema_name),createdAt:Number(row.created_at),
  };
}

function profileValues(profile:StoredProfile){
  return {
    id:profile.id,label:profile.label,host:profile.host,port:profile.port,
    database_name:profile.database,user_name:profile.user,schema_name:profile.schema,
    created_at:profile.createdAt,password_envelope:profile.passwordEnvelope,
  };
}

function initializeProfiles(session:DatabaseSession,file:string){
  return systemServerSetting(session,'external_postgres_imported',async()=>{
    const entries=await readSystemLegacyJson(file);
    if(entries===undefined)return true;
    if(!Array.isArray(entries))throw new AuthError('ไฟล์โปรไฟล์ PostgreSQL เดิมมีรูปแบบไม่ถูกต้อง',409);
    for(const item of entries){
      const row=item as Partial<StoredProfile>|null;
      if(!row||typeof row.id!=='string'||!(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.id))||
        [row.label,row.host,row.database,row.user,row.schema].some(value=>typeof value!=='string'||!value.trim())||
        typeof row.port!=='number'||!Number.isSafeInteger(row.port)||row.port<1||row.port>65535||
        typeof row.createdAt!=='number'||!Number.isSafeInteger(row.createdAt)||row.createdAt<0||
        typeof row.passwordEnvelope!=='string'||!/^v1\.[\w-]+\.[\w-]+\.[\w-]*$/.test(row.passwordEnvelope)){
        throw new AuthError('โปรไฟล์ PostgreSQL เดิมมีข้อมูลไม่ครบหรือไม่ได้เข้ารหัส',409);
      }
      const {rows}=await session.execute({kind:'select',table:profileTable,columns:['id'],filters:[eq('id',row.id)],limit:1});
      if(!rows.length)await session.execute({kind:'insert',table:profileTable,values:profileValues(row as StoredProfile)});
    }
    return true;
  });
}

function connectionFields(body:Record<string,unknown>){
  const nested=body.connection&&typeof body.connection==='object'&&!Array.isArray(body.connection)
    ?body.connection as Record<string,unknown>
    :body;
  return {
    host:typeof nested.host==='string'?nested.host.trim():'',
    port:nested.port===undefined?5432:Number(nested.port),
    database:typeof nested.database==='string'?nested.database.trim():'',
    user:typeof nested.user==='string'?nested.user.trim():'',
    password:typeof nested.password==='string'?nested.password:'',
    ca:typeof nested.ca==='string'&&nested.ca.trim()?nested.ca.replace(/\\n/g,'\n'):undefined,
  };
}

function parseConnection(fields:{host:string;port:number;database:string;user:string;password:string;ca?:string},approvedHosts:readonly string[],defaultCa?:string){
  const {host,port,database,user,password}=fields;
  const ca=fields.ca??defaultCa;
  if(!host||!database||!user||!Number.isSafeInteger(port)||port<1||port>65535){
    throw new AuthError('กรุณาระบุ host, port, database และ user ให้ถูกต้อง',400);
  }
  if(!approvedHosts.length){
    throw new AuthError('กรุณากำหนดรายการโฮสต์ PostgreSQL ที่อนุญาตก่อนเชื่อมต่อ',403);
  }
  try{
    return new PostgresAdapter({host,port,database,user,password,ca,poolMax:2,queryTimeoutMs:10000},approvedHosts);
  }catch(error){
    throw new AuthError('การตั้งค่าเชื่อมต่อ PostgreSQL ไม่ผ่านนโยบายความปลอดภัย: '+(error as Error).message,403);
  }
}

export function createSystemExternalPostgresHttp(database:UniversalDatabase,config:ExternalPostgresHttpConfig={}){
  const identity=new SystemRequestIdentity(database);
  return async(request:Request)=>{
    try{
      if(request.method!=='POST')throw new AuthError('คำสั่งเชื่อมต่อ PostgreSQL ต้องใช้เมธอด POST',405);
      assertSameOrigin(request);
      const token=cookieToken(request.headers.get('cookie'));
      if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
      if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??'')){
        throw new AuthError('การจัดการแหล่งข้อมูลภายนอกรองรับเฉพาะเวอร์ชันจริง',409);
      }
      const {user,access}=await identity.resolve(token,{...options,platformAccess:true});
      if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      if(!access.owner&&!access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปหรือเจ้าของระบบที่จัดการการเชื่อมต่อ PostgreSQL ภายนอกได้',403);

      const parsed:unknown=await request.json();
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง');
      const body=parsed as Record<string,unknown>;
      const op=typeof body.op==='string'?body.op:'';

      const file=profilesPath(config);
      if(op==='profiles_list'){
        const profiles=await database.transaction(async session=>{
          await initializeProfiles(session,file);
          const records:ReturnType<typeof publicProfile>[]=[];
          let after='';
          for(;;){
            const {rows}=await session.execute({kind:'select',table:profileTable,columns:publicColumns,
              order:[{column:'id'}],filters:[{column:'id',operator:'gt',value:after}],limit:250});
            records.push(...rows.map(publicProfile));
            if(rows.length<250)break;
            after=String(rows[rows.length-1].id);
          }
          return records.sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
        });
        return authJsonResponse(request,{profiles},token);
      }
      if(op==='profiles_save'){
        const key=secretKey(config);
        if(!key)throw new AuthError('กรุณากำหนด EXTERNAL_POSTGRES_SECRET_KEY หรือ SYSTEM_BACKUP_KEY เพื่อเข้ารหัสรหัสผ่านก่อนบันทึก',409);
        const label=typeof body.label==='string'&&body.label.trim()?body.label.trim().slice(0,100):'';
        if(!label)throw new AuthError('กรุณาระบุชื่อโปรไฟล์การเชื่อมต่อ',400);
        const fields=connectionFields(body);
        const hosts=config.approvedHosts??(process.env.EXTERNAL_POSTGRES_APPROVED_HOSTS??process.env.SYSTEM_DATABASE_APPROVED_HOSTS??'').split(',').map(item=>item.trim()).filter(Boolean);
        // Validate host allowlist & connection fields before persisting
        const probe=parseConnection(fields,hosts,config.certificateAuthority);
        await probe.disconnect().catch(()=>{});
        const id=randomUUID();
        const schema=typeof body.schema==='string'&&body.schema.trim()?body.schema.trim():'public';
        const passwordEnvelope=encryptPostgresSecret(fields.password,key,'external-postgres',id);
        const entry:StoredProfile={
          id,label,host:fields.host,port:fields.port,database:fields.database,
          user:fields.user,schema,passwordEnvelope,createdAt:Date.now(),
        };
        const values=profileValues(entry);
        await database.transaction(async session=>{
          await initializeProfiles(session,file);
          await session.execute({kind:'insert',table:profileTable,values});
        });
        return authJsonResponse(request,{profile:publicProfile(values)},token,201);
      }
      if(op==='profiles_delete'){
        const id=typeof body.id==='string'?body.id.trim():'';
        if(!id)throw new AuthError('กรุณาระบุรหัสโปรไฟล์ที่ต้องการลบ',400);
        await database.transaction(async session=>{
          await initializeProfiles(session,file);
          const result=await session.execute({kind:'delete',table:profileTable,filters:[eq('id',id)]});
          if(!result.affected)throw new AuthError('ไม่พบโปรไฟล์การเชื่อมต่อ',404);
        });
        return authJsonResponse(request,{ok:true,id},token);
      }

      if(!['test','tables','describe','preview'].includes(op))throw new AuthError('คำสั่งแหล่งข้อมูลภายนอกไม่ถูกต้อง');

      let fields=connectionFields(body);
      let profileSchema:string|undefined;
      if(typeof body.profile_id==='string'&&body.profile_id.trim()){
        const id=body.profile_id.trim();
        const key=secretKey(config);
        if(!key)throw new AuthError('กรุณากำหนดกุญแจถอดรหัส EXTERNAL_POSTGRES_SECRET_KEY หรือ SYSTEM_BACKUP_KEY',409);
        const found=await database.transaction(async session=>{
          await initializeProfiles(session,file);
          return (await session.execute({kind:'select',table:profileTable,columns:[...publicColumns,'password_envelope'],filters:[eq('id',id)],limit:1})).rows[0];
        });
        if(!found)throw new AuthError('ไม่พบโปรไฟล์การเชื่อมต่อที่เลือก',404);
        const profile=publicProfile(found);
        const password=decryptPostgresSecret(String(found.password_envelope),key,'external-postgres',profile.id);
        profileSchema=profile.schema;
        fields={host:profile.host,port:profile.port,database:profile.database,user:profile.user,password,ca:undefined};
      }

      const hosts=config.approvedHosts??(process.env.EXTERNAL_POSTGRES_APPROVED_HOSTS??process.env.SYSTEM_DATABASE_APPROVED_HOSTS??'').split(',').map(item=>item.trim()).filter(Boolean);
      const adapter=parseConnection(fields,hosts,config.certificateAuthority);
      try{
        if(op==='test')return authJsonResponse(request,await adapter.testConnection(),token);
        if(op==='tables')return authJsonResponse(request,{tables:await adapter.tables()},token);
        const schema=typeof body.schema==='string'&&body.schema.trim()?body.schema.trim():profileSchema??'public';
        const table=typeof body.table==='string'?body.table.trim():'';
        if(!table)throw new AuthError('กรุณาระบุชื่อตารางหรือวิว');
        const described=await adapter.describe(schema,table);
        if(op==='describe')return authJsonResponse(request,described,token);
        const limit=body.limit===undefined?20:Number(body.limit);
        const offset=body.offset===undefined?0:Number(body.offset);
        if(!Number.isSafeInteger(limit)||limit<1||limit>50||!Number.isSafeInteger(offset)||offset<0){
          throw new AuthError('จำนวนแถวตัวอย่างต้องอยู่ระหว่าง 1–50');
        }
        const columnNames=described.columns.map((col:{name:string})=>col.name).slice(0,50);
        const rows=await adapter.read({schema:described.schema,name:described.name,columns:columnNames,primaryKey:described.primaryKey},{limit,offset});
        return authJsonResponse(request,{schema:described.schema,table:described.name,columns:described.columns,readOnly:described.readOnly,rows},token);
      }finally{
        await adapter.disconnect().catch(()=>{});
      }
    }catch(error){return authFailure(error);}
  };
}
