import {NO_ACCESS,type AppAccess} from './access';
import {applicationCookie,type ApplicationScope} from './application-context';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';

type Result<T>=T|Promise<T>;
export type RequestIdentityOptions={
  appId?:string;
  expectedAppId?:string;
  allowUnavailableApp?:boolean;
  platformAccess?:boolean;
  includeSetup?:boolean;
};
export type RequestIdentityReader={
  user(token:string):Result<AuthUser|null>;
  needsSetup():Result<boolean>;
  application(user:AuthUser,id:string):Result<ApplicationScope>;
  access(user:AuthUser,application?:ApplicationScope):Result<AppAccess>;
};

export async function resolveRequestIdentity(reader:RequestIdentityReader,token:string,options:RequestIdentityOptions={}){
  const user=await reader.user(token);
  if(!user){
    return {user,needsSetup:!!options.includeSetup&&await reader.needsSetup(),application:undefined,access:NO_ACCESS};
  }
  let application:ApplicationScope|undefined;
  if(options.appId!==undefined){
    try{application=await reader.application(user,options.appId);}
    catch(error){
      if(!options.allowUnavailableApp||!(error instanceof AuthError)||error.status!==403)throw error;
    }
  }
  if(application&&options.expectedAppId&&application.id!==options.expectedAppId){
    throw new AuthError('แอปเปลี่ยน กรุณาโหลดหน้าใหม่ก่อนทำรายการ',409);
  }
  const access=await reader.access(user,options.platformAccess?undefined:application);
  return {user,needsSetup:false,application,access};
}

const platformRoutes=['/api/system-report','/api/applications','/api/users','/api/backups','/api/audit-log','/api/app-management','/api/auth'];

function pwaMediaApplication(request:Request,url:URL){
  const read=request.method==='GET'||request.method==='HEAD';
  return read&&/^\/api\/(files|images)\//.test(url.pathname)?url.searchParams.get('pwa_app'):null;
}

export function requestUsesPublishedPwa(request:Request,url=new URL(request.url)){
  return !!(pwaMediaApplication(request,url)||request.headers.get('x-nocode-pwa-app')||
    request.headers.get('x-nocode-route-app')||(url.pathname==='/api/realtime'&&url.searchParams.get('pwa')==='1'));
}

export function protectedRequestIdentityOptions(request:Request,url=new URL(request.url)):RequestIdentityOptions{
  const path=url.pathname;
  if(platformRoutes.some(route=>path===route||path.startsWith(route+'/')))return {};
  const mediaApp=pwaMediaApplication(request,url);
  const realtimeApp=path==='/api/realtime'?url.searchParams.get('app'):null;
  return {
    appId:mediaApp
      ||request.headers.get('x-nocode-pwa-app')
      ||request.headers.get('x-nocode-route-app')
      ||(url.searchParams.get('pwa')==='1'?realtimeApp:null)
      ||applicationCookie(request.headers.get('cookie')),
    expectedAppId:request.headers.get('x-nocode-app')||realtimeApp||undefined,
  };
}
