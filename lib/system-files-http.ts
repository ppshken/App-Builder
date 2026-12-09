import {randomUUID} from 'node:crypto';
import {tableAccess} from './access';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {attachmentContentType,attachmentHeaders} from './file-storage';
import {MAX_FILE_BYTES,fileName} from './files';
import {protectedRequestIdentityOptions} from './request-identity';
import {systemManagedTableColumns} from './system-managed-runtime';
import {SystemRequestIdentity} from './system-request-identity';
import {readSystemMedia,writeSystemMedia} from './system-media-store';

export {systemFilesDir} from './system-media-store';

export async function saveSystemFile(session:DatabaseSession,originalName:string,bytes:Buffer,meta:{app_id:string;user_id:number;table?:string;column?:string}){
  if(!bytes.length)throw new AuthError('กรุณาเลือกไฟล์ที่มีข้อมูล',400);
  if(bytes.length>MAX_FILE_BYTES)throw new AuthError('ไฟล์ต้องมีขนาดไม่เกิน 20 MB',413);
  const id=randomUUID(),name=fileName(originalName),mime=attachmentContentType(name,bytes);
  await writeSystemMedia(session,{kind:'file',id,name,mime,size:bytes.length,data:bytes,
    app_id:meta.app_id,user_id:meta.user_id,table_name:meta.table??'',column_name:meta.column??'',
    purpose:'',folder:'',created_at:Date.now(),
  });
  return {id,url:'/api/files/'+id,name,mime,size:bytes.length};
}

export function createSystemFilesHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);

  return {
    async upload(request:Request){
      try{
        assertSameOrigin(request);
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        const contentLen=Number(request.headers.get('content-length')||0);
        if(contentLen>MAX_FILE_BYTES+65536)throw new AuthError('ไฟล์ต้องมีขนาดไม่เกิน 20 MB',413);

        const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
        const {user,application,access}=await identity.resolve(token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);

        const form=await request.formData();
        const file=form.get('file'),table=form.get('table'),column=form.get('column');
        if(!file||typeof file==='string'||!file.size)throw new AuthError('กรุณาเลือกไฟล์ที่มีข้อมูล',400);
        if(file.size>MAX_FILE_BYTES)throw new AuthError('ไฟล์ต้องมีขนาดไม่เกิน 20 MB',413);
        if(typeof table!=='string'||typeof column!=='string')throw new AuthError('กรุณาเลือกตารางและคอลัมน์ไฟล์',400);

        const perm=tableAccess(access,table);
        if(!perm.read)throw new AuthError('ไม่มีสิทธิ์เข้าถึงตารางนี้',403);
        if(!access.builder&&!perm.create&&!perm.update)throw new AuthError('ไม่มีสิทธิ์อัปโหลดไฟล์ของตารางนี้',403);

        await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,application.id,table);
          const col=columns.find(c=>c.name===column&&c.type==='file'&&!c.is_virtual);
          if(!col)throw new AuthError('กรุณาเลือกคอลัมน์ไฟล์ที่มีอยู่',400);
        });

        const bytes=Buffer.from(await file.arrayBuffer());
        const saved=await saveSystemFile(database,file.name,bytes,{app_id:application.id,user_id:user.id,table,column});
        return authJsonResponse(request,{url:saved.url,name:saved.name,size:saved.size},token);
      }catch(error){return authFailure(error);}
    },

    async download(request:Request,id:string){
      try{
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
        const {user}=await identity.resolve(token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);

        const etag=`"file-${id}"`;
        if(request.headers.get('if-none-match')===etag){
          return new Response(null,{status:304,headers:{'ETag':etag,'Cache-Control':'private, max-age=86400'}});
        }
        const found=await readSystemMedia(database,'file',id);
        if(!found)throw new AuthError('ไม่พบไฟล์',404);
        const download=url.searchParams.get('download')==='1';
        return new Response(new Uint8Array(found.data),{headers:{...attachmentHeaders(found.name,found.data,download),'ETag':etag,'Cache-Control':'private, max-age=86400'}});
      }catch(error){return authFailure(error);}
    },
  };
}
