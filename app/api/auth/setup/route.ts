import {assertLocalSetup} from '@/lib/auth-request';
import {setupOwner,assertSameOrigin} from '@/lib/auth';
import {authResponse,authFailure} from '@/lib/auth-response';
import {readBody} from '@/lib/api';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
export async function POST(req:Request){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).auth.setup(req);
  try{assertSameOrigin(req);assertLocalSetup(req);const result=await setupOwner(await readBody(req));return authResponse(req,{user:result.user},result.token);}catch(e){return authFailure(e);}
}
