import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {protectedRequestIdentityOptions} from './request-identity';
import {executeSystemAction} from './system-action-engine';
import {SystemRequestIdentity} from './system-request-identity';

async function actionInput(request:Request){
  const reader=request.body?.getReader();
  if(!reader)throw new AuthError('กรุณาส่งข้อมูลคำสั่ง Action');
  const chunks:Uint8Array[]=[];
  let bytes=0;
  for(;;){
    const chunk=await reader.read();
    if(chunk.done)break;
    bytes+=chunk.value.byteLength;
    if(bytes>8192){await reader.cancel();throw new AuthError('ข้อมูลคำสั่ง Action มีขนาดเกินที่รองรับ',413);}
    chunks.push(chunk.value);
  }
  const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบคำสั่ง Action ไม่ถูกต้อง');
  return parsed as Record<string,unknown>;
}

export function createSystemActionHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);
  return async(request:Request)=>{
    try{
      if(request.method!=='POST')throw new AuthError('คำสั่ง Action ต้องใช้เมธอด POST',405);
      assertSameOrigin(request);
      const token=cookieToken(request.headers.get('cookie'));
      if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
      if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??'')){
        throw new AuthError('Action นี้รองรับเฉพาะเวอร์ชันจริง',409);
      }
      const input=await actionInput(request);
      const actionName=typeof input.action==='string'?input.action:'';
      const id=typeof input.id==='number'?input.id:typeof input.id==='string'&&/^[1-9]\d{0,15}$/.test(input.id)?Number(input.id):NaN;
      const sliceName=input.slice==null||input.slice===''?null:typeof input.slice==='string'?input.slice:undefined;
      const inputValues=input.input_values&&typeof input.input_values==='object'&&!Array.isArray(input.input_values)?input.input_values as Record<string,unknown>:undefined;
      if(sliceName===undefined)throw new AuthError('ชื่อ Slice ไม่ถูกต้อง');
      const data=await database.transaction(async session=>{
        const {user,application,access}=await identity.resolveInSession(session,token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        return withAuditActor(user,'/api/runtime/action',()=>executeSystemAction(session,{user,application,access},actionName,id,sliceName,0,false,undefined,inputValues));
      });
      return authJsonResponse(request,data,token,200);
    }catch(error){
      const code=(error as {code?:string}|null)?.code;
      if(code==='40P01'||code==='40001'||code==='55P03')return authFailure(new AuthError('ข้อมูลกำลังเปลี่ยน กรุณาลองใหม่อีกครั้ง',409));
      return authFailure(error);
    }
  };
}
