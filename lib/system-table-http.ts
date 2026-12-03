import {randomBytes} from 'node:crypto';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {encryptPostgresSecret,decryptPostgresSecret} from './postgres-secrets';
import {protectedRequestIdentityOptions} from './request-identity';
import {managedDeleteReferenced,systemManagedDelete} from './system-managed-delete';
import {SystemRequestIdentity} from './system-request-identity';
import {systemTablePage} from './system-table-page';

/** A configured pilot view may expose single-row mutations. */
export function createSystemTableHttp(database:UniversalDatabase,mutationView?:string){
  const identity=new SystemRequestIdentity(database);
  const versionKey=mutationView?randomBytes(32).toString('hex'):'';
  return async(request:Request)=>{
    try{
      const url=new URL(request.url),token=cookieToken(request.headers.get('cookie'));
      const deleteIntent=url.searchParams.get('intent')==='delete',write=request.method==='POST';
      if(request.method!=='GET'&&!(deleteIntent&&write&&mutationView))throw new AuthError('รองรับการอ่านข้อมูลเท่านั้น',405);
      if(write)assertSameOrigin(request);
      if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      const options=protectedRequestIdentityOptions(request,url);
      const data=await database.transaction(async session=>{
        const {user,application,access}=await identity.resolveInSession(session,token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const workspace=request.headers.get('x-nocode-workspace');
        if(draftCookie(request)||(workspace&&workspace!=='live'))throw new AuthError('ตัวอ่านนี้รองรับเฉพาะเวอร์ชันจริง',409);
        const view=url.searchParams.get('view')??'';
        const context={user,application,access};
        if(deleteIntent){
          if(!mutationView||view!==mutationView)throw new AuthError('View นี้ยังไม่เปิดให้ลบข้อมูลในหน้าทดลอง',409);
          if([...url.searchParams.keys()].length!==3||!['view','intent','id'].every(key=>url.searchParams.has(key))){
            throw new AuthError('คำขอลบรายการไม่ถูกต้อง');
          }
          const rawId=url.searchParams.get('id')??'',id=Number(rawId);
          if(!/^[1-9]\d{0,15}$/.test(rawId)||!Number.isSafeInteger(id))throw new AuthError('รหัสแถวไม่ถูกต้อง');
          const scope=JSON.stringify(['table-delete',user.id,view,id]);
          if(write){
            const token=request.headers.get('x-nocode-row-version');
            let version:string;
            try{
              if(!token||token.length>160)throw new Error();
              version=decryptPostgresSecret(token,versionKey,application.id,scope);
              if(!/^[a-f0-9]{64}$/.test(version))throw new Error();
            }catch{throw new AuthError('กรุณาเปิดหน้ายืนยันการลบอีกครั้ง',409);}
            const result=await withAuditActor(user,'/api/runtime/table',()=>systemManagedDelete(session,context,view,id,version));
            return {id,deleted:true,childCount:result.childCount};
          }
          const deletion=await systemManagedDelete(session,context,view,id);
          return {...deletion,version:encryptPostgresSecret(deletion.version,versionKey,application.id,scope)};
        }
        if([...url.searchParams.keys()].some(key=>!['view','page','page_size','q'].includes(key))){
          throw new AuthError('ตัวอ่านนี้ยังไม่รองรับตัวกรองในคำขอ',409);
        }
        return systemTablePage(session,context,{
          view,page:Number(url.searchParams.get('page')??1),pageSize:Number(url.searchParams.get('page_size')??25),
          q:url.searchParams.get('q')??'',
          includeEditability:view===mutationView,
        });
      });
      const response=authJsonResponse(request,data,token);
      if(options.appId)response.headers.set('X-Nocode-App',options.appId);
      return response;
    }catch(error){
      const code=(error as {code?:string}|null)?.code;
      if(code==='40P01'||code==='40001'||code==='55P03')return authFailure(new AuthError('ข้อมูลกำลังเปลี่ยน กรุณาตรวจรายการล่าสุดก่อนยืนยันอีกครั้ง',409));
      return authFailure(code==='23503'||code==='SQLITE_CONSTRAINT_FOREIGNKEY'||code==='SQLITE_CONSTRAINT_TRIGGER'?managedDeleteReferenced():error);
    }
  };
}
