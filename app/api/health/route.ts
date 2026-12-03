import {NextResponse} from 'next/server';
import {platformDatabase} from '@/lib/db';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
/** Minimal readiness signal: no account, schema, paths or diagnostics are public. */
export async function GET(){
  try{
    if(isUniversalPostgresRuntime()){
      const runtime=await getSystemRuntime();
      await runtime.database.execute({kind:'tableExists',table:'_users'});
      return NextResponse.json({status:'ok'},{headers:{'Cache-Control':'no-store'}});
    }
    platformDatabase().prepare('SELECT 1').get();
    return NextResponse.json({status:'ok'},{headers:{'Cache-Control':'no-store'}});
  }catch{
    return NextResponse.json({status:'unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
}
