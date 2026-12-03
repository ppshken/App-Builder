import {mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {DatabaseSession} from './database-core';
import {
  deleteExternalMedia,
  getExternalMedia,
  getMediaStorageConfig,
  mediaObjectKey,
  putExternalMedia,
  type MediaStorageBackend,
} from './media-storage-adapter';
import {applicationEq as eq} from './system-application-access';

export type SystemMediaKind='image'|'file';
export const SYSTEM_MEDIA_ID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const SYSTEM_MEDIA_FIELDS=['kind','id','name','mime','size','app_id','user_id','table_name','column_name','purpose','folder','created_at'];
export type SystemMediaRecord={
  kind:SystemMediaKind;id:string;name:string;mime:string;size:number;
  app_id:string;user_id:number|null;table_name:string;column_name:string;
  purpose:string;folder:string;created_at:number|null;data:Buffer;
  storage_backend?:MediaStorageBackend;storage_key?:string;
};

export function systemFilesPath(){
  return process.env.SYSTEM_UPLOAD_DIR?.trim()||join(process.cwd(),'data','system-files');
}

export function systemFilesDir(){
  const dir=systemFilesPath();
  mkdirSync(dir,{recursive:true});
  return dir;
}

export async function writeSystemMedia(session:DatabaseSession,record:SystemMediaRecord){
  const config=getMediaStorageConfig();
  if(config.backend==='fs'||config.backend==='s3'){
    const key=mediaObjectKey(record.kind,record.id,config.backend==='s3'?config.s3?.prefix||'':'');
    await putExternalMedia(config.backend,key,record.data,record.mime,config);
    try{
      await session.execute({
        kind:'insert',
        table:'_system_media',
        values:{
          ...record,
          data:Buffer.alloc(0),
          storage_backend:config.backend,
          storage_key:key,
        },
      });
    }catch(error){
      try{await deleteExternalMedia(config.backend,key,config);}catch{}
      throw error;
    }
    return;
  }
  await session.execute({
    kind:'insert',
    table:'_system_media',
    values:{
      ...record,
      storage_backend:'db',
      storage_key:'',
    },
  });
}

export async function findSystemMedia(session:DatabaseSession,kind:SystemMediaKind,id:string):Promise<SystemMediaRecord|null>{
  if(!SYSTEM_MEDIA_ID.test(id))return null;
  const {rows:[metaRow]}=await session.execute({
    kind:'select',
    table:'_system_media',
    columns:[...SYSTEM_MEDIA_FIELDS,'storage_backend','storage_key'],
    filters:[eq('kind',kind),eq('id',id)],
    limit:1,
  });
  if(!metaRow)return null;

  const backend=String(metaRow.storage_backend||'db').toLowerCase() as MediaStorageBackend;
  const storageKey=String(metaRow.storage_key||'');
  let bytes:Buffer|null=null;

  if((backend==='fs'||backend==='s3')&&storageKey){
    bytes=await getExternalMedia(backend,storageKey);
    if(!bytes)return null;
  }else{
    const {rows:[blobRow]}=await session.execute({
      kind:'select',
      table:'_system_media',
      columns:['data'],
      filters:[eq('kind',kind),eq('id',id)],
      limit:1,
    });
    if(!blobRow||!(blobRow.data instanceof Uint8Array))return null;
    bytes=Buffer.from(blobRow.data);
  }

  if(bytes.byteLength!==Number(metaRow.size))throw new Error('Stored media size mismatch');
  return {
    ...metaRow,
    user_id:metaRow.user_id==null?null:Number(metaRow.user_id),
    created_at:metaRow.created_at==null?null:Number(metaRow.created_at),
    storage_backend:backend,
    storage_key:storageKey,
    data:bytes,
  } as SystemMediaRecord;
}

export async function readSystemMedia(session:DatabaseSession,kind:SystemMediaKind,id:string){
  if(!SYSTEM_MEDIA_ID.test(id))return null;
  const record=await findSystemMedia(session,kind,id);
  if(record)return record;
  return readLegacySystemMedia(systemFilesDir(),kind,id);
}

export async function deleteSystemMedia(session:DatabaseSession,kind:SystemMediaKind,id:string):Promise<boolean>{
  if(!SYSTEM_MEDIA_ID.test(id))return false;
  const {rows:[metaRow]}=await session.execute({
    kind:'select',
    table:'_system_media',
    columns:['storage_backend','storage_key'],
    filters:[eq('kind',kind),eq('id',id)],
    limit:1,
  });
  if(!metaRow)return false;
  const backend=String(metaRow.storage_backend||'db').toLowerCase();
  const storageKey=String(metaRow.storage_key||'');
  await session.execute({kind:'delete',table:'_system_media',filters:[eq('kind',kind),eq('id',id)]});
  if((backend==='fs'||backend==='s3')&&storageKey){
    try{await deleteExternalMedia(backend,storageKey);}catch{}
  }
  return true;
}

export function readLegacySystemMedia(root:string,kind:SystemMediaKind,id:string){
  if(!SYSTEM_MEDIA_ID.test(id))return null;
  const dir=kind==='image'?join(root,'images'):root;
  try{
    const meta=JSON.parse(readFileSync(join(dir,id+'.meta.json'),'utf8')) as Record<string,unknown>;
    const data=readFileSync(join(dir,id+'.bin'));
    return {kind,id,name:String(meta.name||id),mime:String(meta.mime),size:data.length,
      app_id:String(meta.app_id||''),user_id:meta.user_id?Number(meta.user_id):null,
      table_name:String(meta.table||''),column_name:String(meta.column||''),purpose:String(meta.purpose||''),
      folder:String(meta.folder||''),created_at:meta.created_at?Number(meta.created_at):null,data} satisfies SystemMediaRecord;
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
