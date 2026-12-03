import {randomUUID} from 'node:crypto';
import {mkdir,open,readdir,readFile,rename,stat,unlink} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {protectedRequestIdentityOptions} from './request-identity';
import {exportSystemFoundationBackup,inspectSystemFoundationBackup} from './system-foundation-backup';
import {SystemRequestIdentity} from './system-request-identity';

export type SystemBackupHttpConfig={directory:string;encryptionKey:string};
const SAFE_BACKUP_NAME=/^[a-zA-Z0-9._-]{1,120}\.encrypted$/;

function assertValidBackupName(name:string){
  if(!SAFE_BACKUP_NAME.test(name)||name.includes('..'))throw new AuthError('ชื่อไฟล์สำรองไม่ถูกต้อง',400);
  return name;
}

export function createSystemBackupHttp(database:UniversalDatabase,config?:SystemBackupHttpConfig){
  const identity=new SystemRequestIdentity(database);
  const requireConfig=()=>{
    if(!config||!isAbsolute(config.directory)||!/^[a-fA-F0-9]{64}$/.test(config.encryptionKey)){
      throw new AuthError('กรุณากำหนด SYSTEM_BACKUP_DIR และ SYSTEM_BACKUP_KEY ก่อนใช้งานระบบสำรอง',503);
    }
    return config;
  };

  async function requireOwner(request:Request,write:boolean){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??'')){
      throw new AuthError('ระบบสำรองข้อมูลรองรับเฉพาะเวอร์ชันจริง',409);
    }
    const {user,access}=await identity.resolve(token,{...options,platformAccess:true});
    if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    if(!access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่จัดการไฟล์สำรองได้',403);
    return {token,user};
  }

  return {
    async listOrInspect(request:Request){
      try{
        const {token}=await requireOwner(request,false);
        const cfg=requireConfig();
        const inspectName=new URL(request.url).searchParams.get('inspect');
        if(inspectName!==null){
          const safe=assertValidBackupName(inspectName);
          let envelope:string;
          try{envelope=await readFile(join(cfg.directory,safe),'utf8');}
          catch{throw new AuthError('ไม่พบไฟล์สำรองที่ระบุ',404);}
          const summary=inspectSystemFoundationBackup(envelope,cfg.encryptionKey);
          return authJsonResponse(request,{name:safe,...summary},token);
        }
        let entries:string[]=[];
        try{entries=await readdir(cfg.directory);}catch{entries=[];}
        const backups:{name:string;size:number;created_at:number;created:string;reason:string}[]=[];
        for(const name of entries){
          if(!SAFE_BACKUP_NAME.test(name))continue;
          try{
            const info=await stat(join(cfg.directory,name));
            if(info.isFile()){
              backups.push({
                name,
                size:info.size,
                created_at:Math.round(info.mtimeMs),
                created:new Date(info.mtimeMs).toISOString(),
                reason:'สำรองข้อมูลระบบ (PostgreSQL Encrypted)',
              });
            }
          }catch{/* Skip concurrently removed files. */}
        }
        backups.sort((a,b)=>b.created_at-a.created_at||b.name.localeCompare(a.name));
        return authJsonResponse(request,{scope:'system-foundation-only',backups},token);
      }catch(error){return authFailure(error);}
    },

    async create(request:Request){
      try{
        const {token}=await requireOwner(request,true);
        const cfg=requireConfig();
        const exported=await exportSystemFoundationBackup(database,cfg.encryptionKey);
        await mkdir(cfg.directory,{recursive:true,mode:0o700});
        const name='foundation-backup-'+Date.now()+'-'+randomUUID()+'.encrypted';
        const destination=join(cfg.directory,name);
        const temporary=destination+'.tmp';
        const file=await open(temporary,'wx',0o600);
        try{
          try{
            await file.writeFile(exported.envelope,'utf8');
            await file.sync();
          }finally{await file.close();}
          await rename(temporary,destination);
        }catch(error){
          try{await unlink(temporary);}catch{/* Preserve original error. */}
          throw error;
        }
        return authJsonResponse(request,{
          backup:{
            name,scope:exported.scope,
            size:Buffer.byteLength(exported.envelope,'utf8'),
            tables:exported.tables,rows:exported.rows,
          },
        },token,201);
      }catch(error){return authFailure(error);}
    },

    async remove(request:Request){
      try{
        const {token}=await requireOwner(request,true);
        const cfg=requireConfig();
        const safe=assertValidBackupName(new URL(request.url).searchParams.get('name')??'');
        try{await unlink(join(cfg.directory,safe));}
        catch{throw new AuthError('ไม่พบไฟล์สำรองที่ระบุ',404);}
        return authJsonResponse(request,{ok:true,name:safe},token);
      }catch(error){return authFailure(error);}
    },
  };
}
