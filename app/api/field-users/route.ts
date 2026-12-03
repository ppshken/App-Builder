import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';import {withAuth} from '@/lib/auth-api';import {userFieldOptions} from '@/lib/user-fields';export const dynamic='force-dynamic';const legacyGET=withAuth(async()=>NextResponse.json(userFieldOptions()));

export async function GET(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.fieldUsers(req); return legacyGET(req, ctx as never); }
