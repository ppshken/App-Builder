import {getSystemRuntime,isUniversalPostgresRuntime} from "@/lib/system-runtime";
import {withAuth} from "@/lib/auth-api";
import {inspectOrRestore,cancelRestore} from "@/lib/backup-stages";
export const dynamic="force-dynamic";
const legacyPOST=withAuth(inspectOrRestore);
const legacyDELETE=withAuth(cancelRestore);
export async function POST(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.backupRestore(req);return legacyPOST(req,ctx as never);}
export async function DELETE(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.backupRestore(req);return legacyDELETE(req,ctx as never);}
