import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {attachmentHeaders} from '@/lib/file-storage';
import {withAuth} from '@/lib/auth-api';import {db} from '@/lib/db';import {bad} from '@/lib/api';
export const dynamic='force-dynamic';const legacyGET=withAuth(async(req:Request,{params}:{params:{id:string}})=>{if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(params.id))return bad('ไม่พบ PDF',404);if(!db.prepare("SELECT 1 FROM _automation_jobs j,json_each(j.outputs_json) o WHERE json_extract(o.value,'$.file_id')=?").get(params.id))return bad('ไม่พบ PDF ในประวัติ',404);const file=db.prepare('SELECT name,data FROM _files WHERE id=?').get(params.id) as {name:string;data:Buffer}|undefined;if(!file)return bad('ไม่พบไฟล์ PDF',404);return new Response(new Uint8Array(file.data),{headers:attachmentHeaders(file.name,file.data,new URL(req.url).searchParams.get('download')==='1')});});

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) { if (isUniversalPostgresRuntime()) { const { id } = await ctx.params; return (await getSystemRuntime()).tools.workflowFile(req, id); } return legacyGET(req, ctx as never); }
