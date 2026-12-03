import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {bad,errorMessage,errorStatus,readBody} from '@/lib/api';
import {db,isIsolatedDatabase} from '@/lib/db';
import {canRead,currentUser,currentAccess} from '@/lib/permissions';
import {workflows,workflowJobs,saveWorkflow,removeWorkflow,enqueueManual} from '@/lib/workflows';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';

const legacyGET=withAuth(async(req:Request)=>{try{const u=new URL(req.url);if(u.searchParams.get('activity')==='1'){if(isIsolatedDatabase())return NextResponse.json({pending:0,failed:0,revision:'draft'});const actor=currentUser()!,access=currentAccess(),tables=Object.entries(access.tables).filter(([,v])=>v.read).map(([name])=>name),where=access.owner||access.builder?'':' AND table_name IN (SELECT value FROM json_each(?))',args=access.owner||access.builder?[actor.id,Date.now()-600000]:[actor.id,Date.now()-600000,JSON.stringify(tables)];const data=db.prepare("SELECT COUNT(*) AS n,COALESCE(MAX(updated_at),0) AS latest,COALESCE(SUM(next_step),0) AS steps,COALESCE(SUM(CASE WHEN status IN ('queued','running') THEN 1 ELSE 0 END),0) AS pending,COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS failed FROM _automation_jobs WHERE actor_id=? AND (status IN ('queued','running') OR updated_at>?)"+where).get(...args) as any;return NextResponse.json({pending:data.pending,failed:data.failed,revision:[data.n,data.latest,data.steps,data.pending,data.failed].join(':')});}if(u.searchParams.get('runtime')==='1')return NextResponse.json(workflows().filter(w=>w.enabled&&w.event==='manual'&&canRead(w.table_name)).map(w=>({name:w.name,label:w.label,table_name:w.table_name})));if(u.searchParams.get('history')==='1'){const page=Number(u.searchParams.get('page')||1);if(!Number.isSafeInteger(page)||page<1||page>100000)throw Error('เลขหน้าไม่ถูกต้อง');return NextResponse.json(workflowJobs(page));}return NextResponse.json(workflows());}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyPOST=withAuth(async(req:Request)=>{try{const b=await readBody(req);if(b.op==='run')return NextResponse.json({ok:true,id:enqueueManual(b.name,Number(b.id))});if(b.op==='retry'){const job=db.prepare('SELECT status,next_step,config_json,row_id FROM _automation_jobs WHERE id=?').get(b.id) as any;if(!job||job.status!=='failed'||job.row_id<1)throw Error('ทำใหม่ได้เฉพาะงานที่ล้มเหลวและมีแถวข้อมูล');if(b.confirmation!=='ทำใหม่')throw Error('กรุณายืนยันทำงานใหม่ ปลายทาง API อาจได้รับข้อมูลครั้งก่อนแล้ว');if(!db.prepare("UPDATE _automation_jobs SET status='queued',error='',updated_at=? WHERE id=? AND status='failed'").run(Date.now(),b.id).changes)throw Error('สถานะงานเปลี่ยน กรุณาโหลดประวัติใหม่');return NextResponse.json({ok:true});}if(b.op==='cancel'){if(!db.prepare("UPDATE _automation_jobs SET status='cancelled',error='เจ้าของแอปยกเลิกงาน',updated_at=? WHERE id=? AND status='queued'").run(Date.now(),b.id).changes)throw Error('ยกเลิกได้เฉพาะงานที่ยังอยู่ในคิว');return NextResponse.json({ok:true});}return NextResponse.json(saveWorkflow(b,false));}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyPUT=withAuth(async(req:Request)=>{try{return NextResponse.json(saveWorkflow(await readBody(req),true));}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyDELETE=withAuth(async(req:Request)=>{try{removeWorkflow(new URL(req.url).searchParams.get('name')||'');return NextResponse.json({ok:true});}catch(e){return bad(errorMessage(e),errorStatus(e));}});

export async function GET(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.listWorkflows(req);
  return legacyGET(req,ctx);
}
export async function POST(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.postWorkflow(req);
  return legacyPOST(req,ctx);
}
export async function PUT(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.updateWorkflow(req);
  return legacyPUT(req,ctx);
}
export async function DELETE(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.deleteWorkflow(req);
  return legacyDELETE(req,ctx);
}
