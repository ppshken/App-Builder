import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {bad,errorMessage,errorStatus,readBody} from '@/lib/api';
import {db} from '@/lib/db';
import {pdfTemplates,savePdfTemplate,removePdfTemplate,workflowEnvironment} from '@/lib/workflows';
import {validatePdfTemplate} from '@/lib/workflow-config';
import {pdfHtml,inspectPdfPreview} from '@/lib/pdf-report';
export const dynamic='force-dynamic';
const legacyGET=withAuth(async()=>{try{return NextResponse.json(pdfTemplates());}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyPOST=withAuth(async(req:Request)=>{try{const b=await readBody(req);if(b.op==='preview'){const t=validatePdfTemplate(b.template,workflowEnvironment());const id=Number(b.id);if(!Number.isSafeInteger(id)||id<1)throw Error('ระบุ id ข้อมูลตัวอย่างเป็นจำนวนเต็มบวก');const row=db.prepare('SELECT * FROM "t_'+t.table_name+'" WHERE id=?').get(id) as Record<string,any>|undefined;if(!row)throw Error('ไม่พบแถวข้อมูลตัวอย่าง');return NextResponse.json({html:await inspectPdfPreview(pdfHtml(t,row),t.orientation)});}return NextResponse.json(savePdfTemplate(b,false));}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyPUT=withAuth(async(req:Request)=>{try{return NextResponse.json(savePdfTemplate(await readBody(req),true));}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyDELETE=withAuth(async(req:Request)=>{try{removePdfTemplate(new URL(req.url).searchParams.get('name')||'');return NextResponse.json({ok:true});}catch(e){return bad(errorMessage(e),errorStatus(e));}});
export async function GET(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.pdfTemplates(req);return legacyGET(req,ctx as never);}
export async function POST(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.pdfTemplates(req);return legacyPOST(req,ctx as never);}
export async function PUT(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.pdfTemplates(req);return legacyPUT(req,ctx as never);}
export async function DELETE(req:Request,ctx:unknown){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.pdfTemplates(req);return legacyDELETE(req,ctx as never);}
