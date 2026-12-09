import {randomUUID} from 'node:crypto';
import {tableAccess} from './access';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {MAX_IMAGE_BYTES,imageDimensions,imageMime} from './images';
import {protectedRequestIdentityOptions} from './request-identity';
import {readSystemMedia,writeSystemMedia} from './system-media-store';
import {systemManagedTableColumns} from './system-managed-runtime';
import {SystemRequestIdentity} from './system-request-identity';

export async function saveSystemImage(session:DatabaseSession,bytes:Buffer,mime:string,meta:{app_id:string;user_id:number;purpose?:string;table?:string;column?:string;name?:string}){
  if(!bytes.length)throw new AuthError('กรุณาเลือกรูปภาพ',400);
  if(bytes.length>MAX_IMAGE_BYTES)throw new AuthError('รูปภาพต้องมีขนาดไม่เกิน 5 MB',413);
  if(imageMime(bytes)!==mime)throw new AuthError('ชนิดรูปภาพไม่ถูกต้อง',415);
  const id=randomUUID();
  await writeSystemMedia(session,{kind:'image',id,mime,size:bytes.length,data:bytes,
    app_id:meta.app_id,user_id:meta.user_id,purpose:meta.purpose??'',
    table_name:meta.table??'',column_name:meta.column??'',name:meta.name??'',folder:'',created_at:Date.now(),
  });
  return {id,url:'/api/images/'+id,path:'',mime,size:bytes.length};
}

export async function readSystemBrandImage(session:DatabaseSession,appId:string,url:string){
  const prefix='/api/images/';
  if(!url.startsWith(prefix))return null;
  const image=await readSystemMedia(session,'image',url.slice(prefix.length));
  if(!image||(image.app_id&&image.app_id!==appId)||(image.purpose&&image.purpose!=='app_icon'))return null;
  const mime=imageMime(image.data);
  return mime?{...image,mime}:null;
}

export function createSystemImagesHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);

  return {
    async upload(request:Request){
      try{
        assertSameOrigin(request);
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        const contentLen=Number(request.headers.get('content-length')||0);
        if(contentLen>MAX_IMAGE_BYTES+65536)throw new AuthError('รูปภาพต้องมีขนาดไม่เกิน 5 MB',413);

        const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
        const {user,application,access}=await identity.resolve(token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);

        const form=await request.formData();
        const file=form.get('file');
        if(!file||typeof file==='string'||!file.size)throw new AuthError('กรุณาเลือกรูปภาพ',400);
        if(file.size>MAX_IMAGE_BYTES)throw new AuthError('รูปภาพต้องมีขนาดไม่เกิน 5 MB',413);

        const purpose=typeof form.get('purpose')==='string'?String(form.get('purpose')):'';
        const signature=purpose==='signature';
        const icon=purpose==='app_icon';
        if(icon&&!access.builder)throw new AuthError('ผู้แก้ไขแอปเท่านั้นที่อัปโหลดไอคอนได้',403);

        const table=form.get('table'),column=form.get('column');
        if(signature&&(table===null||column===null))throw new AuthError('กรุณาเลือกคอลัมน์ลายเซ็นที่มีอยู่',400);
        if(table!==null||column!==null){
          if(typeof table!=='string'||typeof column!=='string')throw new AuthError('ตารางรูปภาพไม่ถูกต้อง',400);
          const perm=tableAccess(access,table);
          if(!perm.read)throw new AuthError('ไม่มีสิทธิ์เข้าถึงตารางนี้',403);
          if(!access.builder&&!perm.create&&!perm.update)throw new AuthError('ไม่มีสิทธิ์อัปโหลดรูปของตารางนี้',403);
          await database.transaction(async session=>{
            const {columns}=await systemManagedTableColumns(session,application.id,table);
            const col=columns.find(c=>c.name===column&&c.type===(signature?'signature':'image')&&!c.is_virtual);
            if(!col)throw new AuthError('เลือกคอลัมน์รูปภาพที่มีอยู่',400);
          });
        }

        const bytes=Buffer.from(await file.arrayBuffer());
        const mime=imageMime(bytes);
        if(signature&&mime!=='image/png')throw new AuthError('ลายเซ็นต้องเป็น PNG',400);
        if(!mime)throw new AuthError('เลือกรูปภาพ JPG, PNG, WebP หรือ GIF เท่านั้น',400);
        const dims=imageDimensions(bytes,mime);
        if(icon&&(!dims||dims.width!==dims.height||dims.width!==512)){
          throw new AuthError('ไอคอนที่อัปโหลดต้องเป็นรูปสี่เหลี่ยมจัตุรัส 512 × 512 พิกเซล',400);
        }
        if(dims&&dims.width*dims.height>40000000)throw new AuthError('รูปภาพมีจำนวนพิกเซลมากเกินไป',400);

        const saved=await saveSystemImage(database,bytes,mime,{
          app_id:application.id,user_id:user.id,purpose,
          table:typeof table==='string'?table:'',column:typeof column==='string'?column:'',name:file.name,
        });
        return authJsonResponse(request,{path:saved.path,url:saved.url},token);
      }catch(error){return authFailure(error);}
    },

    async download(request:Request,id:string){
      try{
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
        const {user}=await identity.resolve(token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);

        const etag=`"img-${id}"`;
        if(request.headers.get('if-none-match')===etag){
          return new Response(null,{status:304,headers:{'ETag':etag,'Cache-Control':'private, max-age=31536000, immutable'}});
        }
        const image=await readSystemMedia(database,'image',id);
        const mime=image&&imageMime(image.data);
        if(!image||!mime)throw new AuthError('ไม่พบรูปภาพ',404);
        return new Response(new Uint8Array(image.data),{
          headers:{
            'Content-Type':mime,
            'ETag':etag,
            'X-Content-Type-Options':'nosniff',
            'Cache-Control':'private, max-age=31536000, immutable',
          },
        });
      }catch(error){return authFailure(error);}
    },
  };
}
