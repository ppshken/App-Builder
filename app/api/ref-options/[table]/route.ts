import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {readBody,bad,errorMessage,errorStatus} from '@/lib/api';
import {referenceOptions} from '@/lib/ref-options';
import {refreshExternalTable} from '@/lib/external-sources';
export const dynamic='force-dynamic';
const legacyPOST=withAuth(async(req:Request,{params}:{params:{table:string}})=>{try{const body=await readBody(req);await refreshExternalTable(params.table);return NextResponse.json(referenceOptions(params.table,body,req.headers.get('x-nocode-preview-email')||''));}catch(e){return bad(errorMessage(e),errorStatus(e));}});
export async function POST(req:Request,ctx:{params:Promise<{table:string}>}){if(isUniversalPostgresRuntime()){const {table}=await ctx.params;return (await getSystemRuntime()).legacyData.refOptions(req,table);}return legacyPOST(req,ctx as never);}
