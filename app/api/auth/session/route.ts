import {legacyAuthHttp} from '@/lib/legacy-auth-http';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';

export const dynamic='force-dynamic';
export async function GET(request:Request){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).auth.session(request);
  return legacyAuthHttp.session(request);
}
