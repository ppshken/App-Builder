import {getSystemRuntime,isUniversalPostgresRuntime} from "@/lib/system-runtime";
import {securitySeparated} from "@/lib/builder-security";
import {db,databasePath,isIsolatedDatabase} from "@/lib/db";
import {createBackup} from "@/lib/backups";
import {NextResponse} from "next/server";
import {withAuth} from "@/lib/auth-api";
import {currentUser} from "@/lib/permissions";
import {usersOverview,manageUsers} from "@/lib/user-management";
import {bad,errorMessage,readBody} from "@/lib/api";
import {AuthError} from "@/lib/auth";
export const dynamic="force-dynamic";
const legacyGET=withAuth(async()=>NextResponse.json({...usersOverview(),me:currentUser()!.id}));
const legacyPOST=withAuth(async(req:Request)=>{try{const body=await readBody(req);if(body.op==='separate_builder_security'&&!securitySeparated(db)&&!isIsolatedDatabase())createBackup(db,databasePath,'schema');return NextResponse.json(await manageUsers(currentUser()!.id,body));}catch(e){const message=e instanceof Error?e.message:"";return bad(e instanceof AuthError?e.message:message.includes("_users.email")?"อีเมลนี้มีบัญชีแล้ว กรุณาใช้อีเมลอื่น":message.includes("_roles.label")?"ชื่อบทบาทนี้มีอยู่แล้ว กรุณาตั้งชื่ออื่น":errorMessage(e),e instanceof AuthError?e.status:400);}});
export async function GET(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).admin.listUsers(req);return legacyGET(req,ctx as never);}
export async function POST(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).admin.mutateUsers(req);return legacyPOST(req,ctx as never);}
