import {withUsageRequest} from '@/lib/app-usage';
import {legacyAuthHttp} from '@/lib/legacy-auth-http';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';

export const dynamic='force-dynamic';
export async function POST(request:Request){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).auth.login(request);
  return withUsageRequest(request,()=>legacyAuthHttp.login(request));
}
