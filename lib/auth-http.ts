import {assertSameOrigin,cookieToken} from './auth-request';
import type {AuthUser} from './auth';
import {authFailure,authJsonResponse} from './auth-http-response';
import {landingPage} from './landing-page';
import type {AppAccess} from './access';

type Result<T>=T|Promise<T>;
export type AuthHttpBackend={
  login(input:Record<string,unknown>):Result<{user:AuthUser;token:string}>;
  session(token:string):Result<{user:AuthUser|null;needsSetup:boolean;access:AppAccess}>;
  logout(token:string,allDevices:boolean):Result<void>;
};

export function createAuthHttpHandlers(backend:AuthHttpBackend,readInput:(request:Request)=>Promise<Record<string,unknown>>) {
  return {
    async login(request:Request) {
      try {
        assertSameOrigin(request);
        const {user,token}=await backend.login(await readInput(request));
        return authJsonResponse(request,{user,redirectTo:landingPage(user)},token);
      } catch(error) {return authFailure(error);}
    },
    async session(request:Request) {
      try {
        const token=cookieToken(request.headers.get('cookie'));
        const result=await backend.session(token);
        return authJsonResponse(request,result,result.user?token:undefined);
      } catch(error) {return authFailure(error);}
    },
    async logout(request:Request) {
      try {
        assertSameOrigin(request);
        await backend.logout(cookieToken(request.headers.get('cookie')),new URL(request.url).searchParams.get('all')==='1');
        return authJsonResponse(request,{ok:true},'');
      } catch(error) {return authFailure(error);}
    },
  };
}
