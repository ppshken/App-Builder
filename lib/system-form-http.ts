import {randomBytes} from 'node:crypto';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import {IDENT} from './columns';
import type {UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {protectedRequestIdentityOptions} from './request-identity';
import {encryptPostgresSecret,decryptPostgresSecret} from './postgres-secrets';
import {createManagedFormRow,systemManagedForm,systemManagedRefOptions,systemManagedRequired,updateManagedFormRow} from './system-managed-form';
import {SystemRequestIdentity} from './system-request-identity';

async function formInput(request:Request){
  const reader=request.body?.getReader();
  if(!reader)throw new AuthError('กรุณากรอกข้อมูล');
  const chunks:Uint8Array[]=[];
  let bytes=0;
  for(;;){
    const chunk=await reader.read();
    if(chunk.done)break;
    bytes+=chunk.value.byteLength;
    if(bytes>32768){await reader.cancel();throw new AuthError('ข้อมูลฟอร์มมีขนาดเกินที่รองรับ',413);}
    chunks.push(chunk.value);
  }
  const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลฟอร์มไม่ถูกต้อง');
  return parsed as Record<string,unknown>;
}

export function createSystemFormHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);
  const cursorKey=randomBytes(32).toString('hex');
  return async(request:Request)=>{
    try{
      const write=request.method==='POST';
      if(!write&&request.method!=='GET')throw new AuthError('คำสั่งฟอร์มไม่ถูกต้อง',405);
      if(write)assertSameOrigin(request);
      const token=cookieToken(request.headers.get('cookie'));
      if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
      if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??''))throw new AuthError('ฟอร์มนี้รองรับเฉพาะเวอร์ชันจริง',409);
      const name=url.searchParams.get('view')??'';
      const evaluate=url.searchParams.get('evaluate');
      const ref=url.searchParams.get('ref'),search=(url.searchParams.get('q')??'').trim();
      const cursor=url.searchParams.get('cursor');
      if(evaluate!==null&&(evaluate!=='required'||!write||ref!==null))throw new AuthError('คำขอประเมินฟอร์มไม่ถูกต้อง');
      const rowId=url.searchParams.get('id');
      const id=rowId===null?undefined:Number(rowId);
      if(rowId!==null&&(!/^[1-9]\d{0,15}$/.test(rowId)||!Number.isSafeInteger(id)))throw new AuthError('รหัสแถวไม่ถูกต้อง');
      if((ref!==null&&!IDENT.test(ref))||
        (ref===null&&(cursor!==null||url.searchParams.has('q')))||search.length>120||search.includes('\0')||(cursor!==null&&(!cursor||cursor.length>160))){
        throw new AuthError('รูปแบบการค้นหา Ref ไม่ถูกต้อง');
      }
      const input=write?await formInput(request):undefined;
      const data=await database.transaction(async session=>{
        const {user,application,access}=await identity.resolveInSession(session,token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const context={user,application,access};
        if(evaluate&&input){const {__version,...values}=input;return systemManagedRequired(session,context,name,values,id);}
        const scope=(field:string,contextKey='')=>JSON.stringify(['ref-options',user.id,name,id,field,search,contextKey]);
        const encode=(field:string,after:number|null,contextKey='')=>after===null?null:encryptPostgresSecret(String(after),cursorKey,application.id,scope(field,contextKey));
        if(ref!==null){
          const values=input?Object.fromEntries(Object.entries(input).filter(([key])=>key!=='__version')):undefined;
          const decode=(contextKey:string)=>{
            if(cursor===null)return 0;
            try{
              const after=Number(decryptPostgresSecret(cursor,cursorKey,application.id,scope(ref,contextKey)));
              if(!Number.isSafeInteger(after)||after<1)throw new Error();
              return after;
            }catch{throw new AuthError('ตำแหน่งการค้นหา Ref ไม่ถูกต้อง กรุณาค้นหาใหม่');}
          };
          const page=await systemManagedRefOptions(session,context,name,ref,search,decode,id,values);
          return {options:page.options,cursor:encode(ref,page.nextAfter,page.scopeKey)};
        }
        const versionScope=JSON.stringify(['row-version',user.id,name,id]);
        if(input)return withAuditActor(user,'/api/runtime/form',()=>{
          if(id===undefined)return createManagedFormRow(session,context,name,input);
          const {__version,...values}=input;
          let version;
          try{
            if(typeof __version!=='string'||__version.length>160)throw new Error();
            version=decryptPostgresSecret(__version,cursorKey,application.id,versionScope);
            if(!/^[a-f0-9]{64}$/.test(version))throw new Error();
          }catch{throw new AuthError('รหัสตรวจสอบข้อมูลไม่ถูกต้อง กรุณาเปิดฟอร์มใหม่',409);}
          return updateManagedFormRow(session,context,name,id,version,values);
        });
        const form=await systemManagedForm(session,context,name,id);
        return {...form,version:form.version===null?null:encryptPostgresSecret(form.version,cursorKey,application.id,versionScope),
          fields:form.fields.map(({nextAfter,scopeKey,...field})=>({...field,cursor:encode(field.name,nextAfter,scopeKey)}))};
      });
      return authJsonResponse(request,data,token,write&&!evaluate&&ref===null&&id===undefined?201:200);
    }catch(error){
      const code=(error as {code?:string}|null)?.code;
      if(code==='40P01'||code==='40001'||code==='55P03')return authFailure(new AuthError('ข้อมูลกำลังเปลี่ยน กรุณาเปิดฟอร์มใหม่แล้วลองอีกครั้ง',409));
      return authFailure(error);
    }
  };
}
