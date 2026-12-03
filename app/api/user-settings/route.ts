import {getSystemRuntime,isUniversalPostgresRuntime} from "@/lib/system-runtime";
import {db} from "@/lib/db";
import {backupBeforeSchema} from "@/lib/database-backup";
import {NextResponse} from "next/server";
import {withAuth} from "@/lib/auth-api";
import {currentUser} from "@/lib/permissions";
import {settingDefinitions,settingsFor,saveSettings,manageSetting,expressionUser} from "@/lib/user-settings";
import {bad,errorMessage,errorStatus,readBody} from "@/lib/api";
export const dynamic="force-dynamic";
const legacyGET=withAuth(async()=>{const user=currentUser()!;return NextResponse.json({roles:db.prepare("SELECT name,label FROM _roles ORDER BY label").all(),definitions:settingDefinitions(),values:settingsFor(user.id),expressionUser:expressionUser(user)});});
const legacyPUT=withAuth(async(req:Request)=>{try{saveSettings(currentUser()!.id,(await readBody(req)).values);return NextResponse.json({ok:true});}catch(e){return bad(errorMessage(e),errorStatus(e));}});
export async function GET(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).admin.getUserSettings(req);return legacyGET(req,ctx as never);}
export async function PUT(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).admin.saveUserSettings(req);return legacyPUT(req,ctx as never);}
const legacyPOST=withAuth(async(req:Request)=>{try{const body=await readBody(req);backupBeforeSchema();manageSetting(body);return NextResponse.json({ok:true});}catch(e){return bad(errorMessage(e),errorStatus(e));}});
export async function POST(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).admin.manageUserSettings(req);return legacyPOST(req,ctx as never);}
