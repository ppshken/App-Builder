import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {currentAccess} from '@/lib/permissions';
import {currentApplication} from '@/lib/application-context';
import {isIsolatedDatabase,db} from '@/lib/db';
import {ExternalDataError} from '@/lib/external-data-config';
import {externalOrigins,externalCredentialOptions} from '@/lib/external-http';
import {restDataConnector} from '@/lib/data-source-registry';
import {listExternalSources,createExternalSource,updateExternalSource,enqueueExternalSync,externalSource,refreshExternalTable} from '@/lib/external-sources';
export const dynamic='force-dynamic';
async function body(req:Request){if(Number(req.headers.get('content-length')||0)>131072)throw new ExternalDataError('การตั้งค่าเกิน 128 KB',413);const reader=req.body?.getReader();if(!reader)throw new ExternalDataError('กรุณาส่ง JSON');let size=0;const chunks:Uint8Array[]=[];try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>131072)throw new ExternalDataError('การตั้งค่าเกิน 128 KB',413);chunks.push(part.value);}const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error();return parsed;}catch(e){if(e instanceof ExternalDataError)throw e;throw new ExternalDataError('JSON ไม่ถูกต้อง');}finally{await reader.cancel().catch(()=>{});}}
const response=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{'Cache-Control':'no-store'}});
function failure(e:unknown){return response({error:e instanceof ExternalDataError||e instanceof Error&&/[ก-๙]/.test(e.message)?e.message:'ทำรายการ External Data Source ไม่สำเร็จ'},e instanceof ExternalDataError?e.status:400);}
async function handle(req:Request){try{if(!currentAccess().builder)throw new ExternalDataError('เฉพาะผู้พัฒนาแอป',403);const app=currentApplication()?.id||'default';if(req.method==='GET'){const id=new URL(req.url).searchParams.get('history');if(id){externalSource(id);return response(db.prepare('SELECT id,status,created_at,updated_at,processed,created,updated,failed,duration_ms,error,attempts,checkpoint FROM _external_jobs WHERE source_id=? AND app_id=? ORDER BY created_at DESC,id DESC LIMIT 50').all(id,app));}return response({sources:listExternalSources(),origins:externalOrigins(app),credentials:externalCredentialOptions(app)});}const b=await body(req);if(isIsolatedDatabase()&&b.op!=='preview')throw new ExternalDataError('จัดการ Data Source ใน Workspace Live เท่านั้น การเผยแพร่ Connection จาก Draft ยังไม่รองรับ');if(b.op==='preview')return response(await restDataConnector.preview(b.connection));if(b.op==='create')return response(await createExternalSource(b.config,b.confirmation));if(b.op==='sync')return response(enqueueExternalSync(b.id,b.full===true));if(b.op==='refresh'){const source=externalSource(b.id);await refreshExternalTable(source.table_name,true);return response({ok:true});}if(b.op==='update'){updateExternalSource(b.id,b.config);return response({ok:true});}throw new ExternalDataError('การทำงานไม่รองรับ');}catch(e){return failure(e);}}
const legacyGET=withAuth(handle);const legacyPOST=withAuth(handle);

export async function GET(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.dataSources(req); return legacyGET(req, ctx as never); }
export async function POST(req: Request, ctx: unknown) { if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).tools.dataSources(req); return legacyPOST(req, ctx as never); }
