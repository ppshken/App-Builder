import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';import {withAuth} from '@/lib/auth-api';import {bad,errorMessage,errorStatus} from '@/lib/api';import {performanceReport} from '@/lib/performance-report';
export const dynamic='force-dynamic';
const legacyGET=withAuth(async(req:Request)=>{try{return NextResponse.json(performanceReport(new URL(req.url).searchParams.get('table')||undefined));}catch(e){return bad(errorMessage(e),errorStatus(e));}});

export async function GET(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.performanceMetrics(req); return legacyGET(req, ctx as never); }
