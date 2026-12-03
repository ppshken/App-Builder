import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {bad,errorMessage,errorStatus,readBody} from '@/lib/api';
import {previewSlice} from '@/lib/slice-preview';
export const dynamic='force-dynamic';
const legacyPOST=withAuth(async(req:Request)=>{try{return NextResponse.json(previewSlice(await readBody(req)));}catch(e){return bad(errorMessage(e),errorStatus(e));}});

export async function POST(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.slicesPreview(req); return legacyPOST(req, ctx as never); }
