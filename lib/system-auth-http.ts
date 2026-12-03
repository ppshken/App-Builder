import {createAuthHttpHandlers} from './auth-http';
import {AuthError} from './auth-error';
import type {UniversalDatabase} from './database-core';
import {SystemRequestIdentity} from './system-request-identity';
import {createSystemLogin} from './system-login';
import {SystemSessionRepository} from './system-session-repository';
import {SystemUsageRepository} from './system-usage-repository';
import {SystemAccountService} from './system-account-service';
import {assertSameOrigin,cookieToken,assertLocalSetup} from './auth-request';
import {authFailure,authJsonResponse} from './auth-http-response';
import {draftCookie} from './draft-cookie';

function objectInput(input:unknown):Record<string,unknown>{
  if(!input||typeof input!=='object'||Array.isArray(input))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง กรุณาส่งข้อมูลเป็น JSON object');
  return input as Record<string,unknown>;
}

/** Always resolves the selected app and permissions on the server. */
export function createSystemAuthHttp(database:UniversalDatabase,appId?:string) {
  const sessions=new SystemSessionRepository(database);
  const identity=new SystemRequestIdentity(database);
  const usage=new SystemUsageRepository(database);
  const accounts=new SystemAccountService(database);
  const readInput=async(request:Request)=>objectInput(await request.json());
  const handlers=createAuthHttpHandlers({
    login:createSystemLogin(database),
    async session(token){
      const {user,needsSetup,access}=await identity.resolve(token,{appId,includeSetup:true});
      return {user,needsSetup,access};
    },
    async logout(token,allDevices){
      const user=await sessions.user(token);
      if(user)await usage.recordLogout(user);
      if(allDevices){
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบ',401);
        await sessions.revokeAllForUser(user.id);
      }else await sessions.revoke(token);
    },
  },readInput);
  return {
    ...handlers,
    async setup(request:Request){
      try{
        assertSameOrigin(request);
        assertLocalSetup(request);
        const {user,token}=await accounts.setupOwner(await readInput(request));
        return authJsonResponse(request,{user},token);
      }catch(error){return authFailure(error);}
    },
    async profile(request:Request){
      try{
        const token=cookieToken(request.headers.get('cookie'));
        return authJsonResponse(request,await accounts.profile(token),token);
      }catch(error){return authFailure(error);}
    },
    async updateProfile(request:Request){
      try{
        assertSameOrigin(request);
        if(draftCookie(request))throw new AuthError('กลับเวอร์ชันจริงก่อนแก้ไขบัญชีผู้ใช้',409);
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบ',401);
        if(Number(request.headers.get('content-length'))>300000)throw new AuthError('รูปภาพใหญ่เกินไป');
        const text=await request.text();
        if(text.length>300000)throw new AuthError('รูปภาพใหญ่เกินไป');
        const result=await accounts.updateProfile(token,objectInput(JSON.parse(text)));
        return authJsonResponse(request,result,token);
      }catch(error){return authFailure(error);}
    },
  };
}
