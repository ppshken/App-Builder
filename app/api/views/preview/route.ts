import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {withAuth} from '@/lib/auth-api';import {previewView} from '@/lib/view-api';export const dynamic='force-dynamic';const legacyPOST=withAuth(previewView);
export async function POST(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.viewsPreview(req); return legacyPOST(req, ctx as never); }
