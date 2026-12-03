import {AuthError} from '@/lib/auth-error';
import {authFailure} from '@/lib/auth-http-response';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';

export const dynamic='force-dynamic';
async function handle(request:Request){
  if(!isUniversalPostgresRuntime())return authFailure(new AuthError('เส้นทาง Universal Runtime เปิดใช้เมื่อกำหนด SYSTEM_DB_PROVIDER=postgresql',409));
  return (await getSystemRuntime()).table(request);
}
export const GET=handle;
export const POST=handle;
