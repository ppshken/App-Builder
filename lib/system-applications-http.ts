import {applicationCookie,DEFAULT_APPLICATION} from './application-context';
import {applicationSelectionResponse,setApplicationSelectionCookies} from './application-selection-response';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse,setSessionCookie} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {assertSystemApplicationAccess} from './system-application-scope';
import {readSystemAppSettings,systemApplicationCatalog} from './system-application-catalog';
import {SystemSessionRepository} from './system-session-repository';
import type {AuthUser} from './auth';
import {draftCookie} from './draft-cookie';
import {protectedRequestIdentityOptions} from './request-identity';
import {systemApplicationScope} from './system-application-scope';
import {SystemAuthorization} from './system-authorization';
import {updateSystemAppSettings} from './system-app-settings';
import {createSystemApplication,updateSystemApplication} from './system-application-management';
import {withAuditActor} from './audit-context';
import {cloneSystemApplication} from './system-application-clone';
import {deleteSystemApplication,type ApplicationDeletionRecovery} from './system-application-delete';

async function managementInput(request:Request,operation?:'clone'){
  const input:unknown=await request.json();
  if(!input||typeof input!=='object'||Array.isArray(input))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง กรุณาส่งข้อมูลเป็น JSON object');
  const fields=input as Record<string,unknown>;
  if(fields.op!==operation)throw new AuthError('คำสั่งจัดการแอปไม่ถูกต้อง');
  return fields;
}

/** HTTP handlers for the explicitly supplied system database. */
export function createSystemApplicationsHttp(database:UniversalDatabase,options:{deletionRecovery?:ApplicationDeletionRecovery}={}){
  const sessions=new SystemSessionRepository(database);
  const authorization=new SystemAuthorization(database);
  async function authorized<T>(request:Request,operation:(session:DatabaseSession,user:AuthUser)=>Promise<T>,catalogueWrite=false){
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const data=await database.transaction(async session=>{
      // Schema changes can need exclusive locks on tables read by authentication.
      if(catalogueWrite)await session.execute({kind:'migrationLock'});
      const user=await sessions.userInTransaction(session,token);
      if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      return operation(session,user);
    });
    return {data,token};
  }
  return {
    async remove(request:Request){
      try{
        assertSameOrigin(request);
        const id=new URL(request.url).searchParams.get('id');
        const {data,token}=await authorized(request,(session,user)=>withAuditActor(user,'/api/applications',()=>
          deleteSystemApplication(session,user,id,options.deletionRecovery)),true);
        const response=authJsonResponse(request,data);
        if(applicationCookie(request.headers.get('cookie'))===id)setApplicationSelectionCookies(response,request,DEFAULT_APPLICATION);
        setSessionCookie(response,request,token);
        return response;
      }catch(error){return authFailure(error);}
    },
    async clone(request:Request){
      try{
        assertSameOrigin(request);
        const input=await managementInput(request,'clone');
        const {data,token}=await authorized(request,(session,user)=>withAuditActor(user,'/api/applications',()=>
          cloneSystemApplication(session,user,input.id,input.label,input.mode,input.include_data??false)),true);
        return authJsonResponse(request,data,token,201);
      }catch(error){return authFailure(error);}
    },
    async create(request:Request){
      try{
        assertSameOrigin(request);
        const input=await managementInput(request);
        const {data,token}=await authorized(request,(session,user)=>withAuditActor(user,'/api/applications',()=>
          createSystemApplication(session,user,input.label,input.description)),true);
        return authJsonResponse(request,data,token,201);
      }catch(error){return authFailure(error);}
    },
    async update(request:Request){
      try{
        assertSameOrigin(request);
        const input=await managementInput(request);
        const {data,token}=await authorized(request,(session,user)=>withAuditActor(user,'/api/applications',()=>
          updateSystemApplication(session,user,input.id,input.label,input.description)),true);
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },
    async list(request:Request){
      try{
        const {data,token}=await authorized(request,systemApplicationCatalog);
        const response=authJsonResponse(request,data,token);
        response.headers.set('X-Nocode-Selected-App',applicationCookie(request.headers.get('cookie')));
        return response;
      }catch(error){return authFailure(error);}
    },
    async select(request:Request){
      try{
        assertSameOrigin(request);
        const input=await request.json() as {op?:unknown;id?:unknown}|null;
        if(input?.op!=='select'||typeof input.id!=='string')throw new AuthError('กรุณาเลือกแอป');
        const id=input.id;
        const {token}=await authorized(request,async(session,user)=>{
          await assertSystemApplicationAccess(session,user,id);
        });
        const response=applicationSelectionResponse(request,id);
        setSessionCookie(response,request,token);
        return response;
      }catch(error){return authFailure(error);}
    },
    async settings(request:Request){
      try{
        const id=applicationCookie(request.headers.get('cookie'));
        const {data,token}=await authorized(request,async(session,user)=>{
          await assertSystemApplicationAccess(session,user,id);
          return readSystemAppSettings(session,id,false);
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },
    async updateSettings(request:Request){
      try{
        assertSameOrigin(request);
        const {appId,expectedAppId}=protectedRequestIdentityOptions(request);
        if(!appId)throw new AuthError('กรุณาเลือกแอป');
        const input:unknown=await request.json();
        if(!input||typeof input!=='object'||Array.isArray(input))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง กรุณาส่งข้อมูลเป็น JSON object');
        const {token}=await authorized(request,async(session,user)=>{
          const application=await systemApplicationScope(session,user,appId);
          if(expectedAppId&&expectedAppId!==application.id)throw new AuthError('แอปเปลี่ยน กรุณาโหลดหน้าใหม่ก่อนทำรายการ',409);
          if(!(await authorization.accessInSession(session,user,application)).builder)throw new AuthError('ไม่มีสิทธิ์แก้ไขแอป',403);
          const workspace=request.headers.get('x-nocode-workspace');
          if(draftCookie(request)||(workspace&&workspace!=='live'))throw new AuthError('กลับเวอร์ชันจริงก่อนแก้ไขการตั้งค่าแอป',409);
          await updateSystemAppSettings(session,appId,input as Record<string,unknown>);
        });
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },
  };
}
