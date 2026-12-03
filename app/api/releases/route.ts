import {PublicationValidationError} from '@/lib/publication-validation';
import {publicationReview,publishDevelopment} from '@/lib/release-publication';
import {requestUser,AuthError} from '@/lib/auth';
import {queueRehearsal,rehearsalJobStatus,requestRehearsalCancellation} from '@/lib/rehearsal-job-api';
import {rehearseDraft,rebaseDraft,DRAFT_COOKIE,draftCookie,draftManifest,listReleases,createDraft,reviewedDraft,publishDraft,archiveDraft,withDraftLock} from '@/lib/releases';
import {NextResponse} from 'next/server';
import {withAuth} from '@/lib/auth-api';
import {currentAccess,currentUser} from '@/lib/permissions';
import {bad,errorMessage,errorStatus,readBody} from '@/lib/api';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
function owner(){if(!currentAccess().builder)throw new AuthError('ผู้พัฒนาแอปเท่านั้นที่จัดการเวอร์ชันได้',403);return currentUser()!.id;}
function response(value:unknown,id?:string){const r=NextResponse.json(value);if(id!==undefined)r.cookies.set(DRAFT_COOKIE,id,{httpOnly:true,sameSite:'strict',path:'/',maxAge:id?43200:0});return r;}

const legacyGET=withAuth(async(req:Request)=>{try{const actor=owner(),id=new URL(req.url).searchParams.get('id');return response(id?new URL(req.url).searchParams.get('publication')==='1'?publicationReview(id,actor):new URL(req.url).searchParams.get('job')==='1'?rehearsalJobStatus(id,actor):await withDraftLock(id,async()=>reviewedDraft(id,actor)):{items:listReleases(actor),active:draftCookie(req)||null});}catch(e){return bad(errorMessage(e),errorStatus(e));}});
const legacyPOST=withAuth(async(req:Request)=>{try{const actor=owner(),b=await readBody(req);if(b.op==='preview_rebase'||b.op==='apply_rebase'){
  if(b.op==='apply_rebase'&&(typeof b.token!=='string'||!b.choices||typeof b.choices!=='object'||Array.isArray(b.choices)||Object.values(b.choices).some(choice=>choice!=='live'&&choice!=='draft')))throw Error('ข้อมูลยืนยันการอัปเดตฐานตั้งต้นไม่ถูกต้อง');
  return response(await withDraftLock(b.id,async()=>rebaseDraft(b.id,actor,b.op==='apply_rebase'?b.token:undefined,b.choices)));
 }if(b.op==='publish_development'){if(b.confirmation!=='เผยแพร่โครงสร้าง'||b.ack!==true)throw Error('กรุณายืนยันผลกระทบและพิมพ์เผยแพร่โครงสร้าง');return response(await withDraftLock(b.id,async()=>publishDevelopment(b.id,actor,b.intent_hash,()=>requestUser(req),()=>req.signal.aborted,b.automatic_grants_ack===true,b.removal_ack===true)),'');}if(b.op==='queue_rehearsal')return response(await withDraftLock(b.id,async()=>queueRehearsal(b.id,actor,b.rehearsal_hash,b.mode??"full")));if(b.op==='cancel_rehearsal')return response(requestRehearsalCancellation(b.id,actor,b.job_id));if(b.op==='rehearse')return response(await withDraftLock(b.id,async()=>rehearseDraft(b.id,actor,b.rehearsal_hash)));if(b.op==='create')return response(createDraft(actor,b.label,b.version,b.before===true,b.mode??'configuration'));if(b.op==='activate'){const m=draftManifest(b.id,actor);if(m.status!=='draft')throw Error('เลือกฉบับร่างที่ยังไม่เผยแพร่');return response({ok:true},m.id);}if(b.op==='archive'){const m=await withDraftLock(b.id,async()=>archiveDraft(b.id,actor));return response(m,draftCookie(req)===b.id?'':undefined);}if(b.op==='live')return response({ok:true},'');if(b.op==='publish'){if(b.confirmation!=='เผยแพร่')throw Error('กรุณายืนยันเผยแพร่การตั้งค่า');return response(await withDraftLock(b.id,async()=>publishDraft(b.id,actor,b.review_hash)),'');}throw Error('คำสั่งเวอร์ชันไม่ถูกต้อง');}catch(e){if(e instanceof PublicationValidationError)return NextResponse.json({error:e.message,validation:e.result},{status:409});return bad(errorMessage(e),errorStatus(e));}});

export async function GET(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).releases.list(req);
  return legacyGET(req,ctx);
}
export async function POST(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).releases.mutate(req);
  return legacyPOST(req,ctx);
}
