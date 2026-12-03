import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {db,databasePath} from '@/lib/db';
import {listBackups,createBackup} from '@/lib/backups';
import {bad,errorMessage} from '@/lib/api';
import {AuthError} from '@/lib/auth-error';
import {authFailure} from '@/lib/auth-http-response';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';

const legacyGET=withAuth(async()=>{try{return NextResponse.json({backups:listBackups(databasePath)});}catch(e){return bad(errorMessage(e));}});
const legacyPOST=withAuth(async()=>{try{return NextResponse.json({backup:createBackup(db,databasePath)});}catch(e){return bad(errorMessage(e));}});

export async function GET(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).backups.listOrInspect(req);
  return legacyGET(req,ctx);
}
export async function POST(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).backups.create(req);
  return legacyPOST(req,ctx);
}
export async function DELETE(req:Request){
  if(!isUniversalPostgresRuntime())return authFailure(new AuthError('รองรับเฉพาะโหมด PostgreSQL',405));
  return (await getSystemRuntime()).backups.remove(req);
}
