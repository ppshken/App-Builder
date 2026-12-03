import {AuthError} from '@/lib/auth-error';
import {authFailure} from '@/lib/auth-http-response';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';

export const dynamic='force-dynamic';
export async function POST(request:Request){
  if(!isUniversalPostgresRuntime())return authFailure(new AuthError('เส้นทาง Universal Runtime เปิดใช้เมื่อกำหนด SYSTEM_DB_PROVIDER=postgresql',409));
  return (await getSystemRuntime()).action(request);
}
