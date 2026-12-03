import {createHash,createHmac,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {dirname,join,resolve,sep} from 'node:path';

export type MediaStorageBackend='db'|'fs'|'s3';

export type MediaS3Config={
  endpoint:string;
  bucket:string;
  region:string;
  accessKeyId:string;
  secretAccessKey:string;
  prefix:string;
  forcePathStyle:boolean;
};

export type MediaStorageConfig={
  backend:MediaStorageBackend;
  fsDir:string;
  s3:MediaS3Config|null;
};

const SAFE_OBJECT_KEY=/^[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/i;

export function getMediaStorageConfig(env:NodeJS.ProcessEnv=process.env):MediaStorageConfig{
  const raw=(env.MEDIA_STORAGE_BACKEND||'db').trim().toLowerCase();
  const backend:MediaStorageBackend=raw==='fs'||raw==='s3'?raw:'db';
  const fsDir=(env.MEDIA_STORAGE_DIR||'').trim()||join(process.cwd(),'data','media-objects');
  const endpoint=(env.MEDIA_S3_ENDPOINT||'').trim().replace(/\/+$/,'');
  const bucket=(env.MEDIA_S3_BUCKET||'').trim();
  const accessKeyId=(env.MEDIA_S3_ACCESS_KEY_ID||'').trim();
  const secretAccessKey=(env.MEDIA_S3_SECRET_ACCESS_KEY||'').trim();
  const region=(env.MEDIA_S3_REGION||'auto').trim()||'auto';
  const prefix=(env.MEDIA_S3_PREFIX||'').trim().replace(/^\/+|\/+$/g,'');
  const forcePathStyleRaw=(env.MEDIA_S3_FORCE_PATH_STYLE??'1').trim().toLowerCase();
  const forcePathStyle=!(forcePathStyleRaw==='0'||forcePathStyleRaw==='false'||forcePathStyleRaw==='no');
  const s3=endpoint&&bucket&&accessKeyId&&secretAccessKey
    ?{endpoint,bucket,region,accessKeyId,secretAccessKey,prefix,forcePathStyle}
    :null;
  if(backend==='s3'&&!s3){
    throw new Error('MEDIA_STORAGE_BACKEND=s3 requires MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET, MEDIA_S3_ACCESS_KEY_ID, and MEDIA_S3_SECRET_ACCESS_KEY');
  }
  return {backend,fsDir,s3};
}

export function mediaObjectKey(kind:'image'|'file',id:string,prefix=''):string{
  const cleanId=id.trim().toLowerCase();
  const shard1=cleanId.slice(0,2);
  const shard2=cleanId.slice(2,4);
  const rel=`${kind}/${shard1}/${shard2}/${cleanId}.bin`;
  const cleanPrefix=prefix.trim().replace(/^\/+|\/+$/g,'');
  return cleanPrefix?`${cleanPrefix}/${rel}`:rel;
}

function assertSafeKey(key:string){
  if(!key||key.includes('..')||!SAFE_OBJECT_KEY.test(key)){
    throw new Error('Invalid media storage key');
  }
}

function resolveFsPath(rootDir:string,key:string):string{
  assertSafeKey(key);
  const root=resolve(rootDir);
  const full=resolve(root,key);
  if(full!==root&&!full.startsWith(root+sep)){
    throw new Error('Media storage path escapes root directory');
  }
  return full;
}

/* ==================== Filesystem / Docker Volume Backend ==================== */

async function fsPutObject(rootDir:string,key:string,bytes:Buffer):Promise<void>{
  const target=resolveFsPath(rootDir,key);
  await mkdir(dirname(target),{recursive:true});
  const tmp=`${target}.tmp-${randomUUID()}`;
  try{
    await writeFile(tmp,bytes);
    await rename(tmp,target);
  }catch(error){
    try{await unlink(tmp);}catch{}
    throw error;
  }
}

async function fsGetObject(rootDir:string,key:string):Promise<Buffer|null>{
  const target=resolveFsPath(rootDir,key);
  try{
    return await readFile(target);
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return null;
    throw error;
  }
}

async function fsDeleteObject(rootDir:string,key:string):Promise<void>{
  const target=resolveFsPath(rootDir,key);
  try{
    await unlink(target);
  }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
  }
}

async function fsHeadObject(rootDir:string,key:string):Promise<number|null>{
  const target=resolveFsPath(rootDir,key);
  try{
    const info=await stat(target);
    return info.isFile()?info.size:null;
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return null;
    throw error;
  }
}

/* ==================== S3 / Cloudflare R2 / MinIO (AWS SigV4) ==================== */

function sha256Hex(data:Buffer|string):string{
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key:Buffer|string,data:string):Buffer{
  return createHmac('sha256',key).update(data,'utf8').digest();
}

function encodeRfc3986(value:string):string{
  return encodeURIComponent(value).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
}

function encodeS3Path(path:string):string{
  return path.split('/').map(seg=>encodeRfc3986(seg)).join('/');
}

function buildS3Url(cfg:MediaS3Config,key:string):{url:string;host:string;canonicalUri:string}{
  assertSafeKey(key);
  const parsed=new URL(cfg.endpoint);
  if(cfg.forcePathStyle){
    const basePath=parsed.pathname.replace(/\/+$/,'');
    const canonicalUri=`${basePath}/${encodeRfc3986(cfg.bucket)}/${encodeS3Path(key)}`;
    const url=`${parsed.protocol}//${parsed.host}${canonicalUri}`;
    return {url,host:parsed.host,canonicalUri};
  }
  const host=`${cfg.bucket}.${parsed.host}`;
  const canonicalUri=`/${encodeS3Path(key)}`;
  const url=`${parsed.protocol}//${host}${canonicalUri}`;
  return {url,host,canonicalUri};
}

function signS3Request(cfg:MediaS3Config,method:string,key:string,payload:Buffer|null,extraHeaders?:Record<string,string>){
  const {url,host,canonicalUri}=buildS3Url(cfg,key);
  const now=new Date();
  const amzDate=now.toISOString().replace(/[:-]|\.\d{3}/g,'');
  const dateStamp=amzDate.slice(0,8);
  const payloadHash=payload?sha256Hex(payload):sha256Hex('');

  const headers:Record<string,string>={
    host,
    'x-amz-content-sha256':payloadHash,
    'x-amz-date':amzDate,
  };
  if(extraHeaders){
    for(const [k,v] of Object.entries(extraHeaders)){
      if(v!==undefined&&v!=='')headers[k.toLowerCase()]=v.trim();
    }
  }
  const sortedKeys=Object.keys(headers).sort();
  const canonicalHeaders=sortedKeys.map(k=>`${k}:${headers[k]}\n`).join('');
  const signedHeaders=sortedKeys.join(';');
  const canonicalRequest=[method,canonicalUri,'',canonicalHeaders,signedHeaders,payloadHash].join('\n');
  const credentialScope=`${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign=['AWS4-HMAC-SHA256',amzDate,credentialScope,sha256Hex(canonicalRequest)].join('\n');

  const kDate=hmacSha256('AWS4'+cfg.secretAccessKey,dateStamp);
  const kRegion=hmacSha256(kDate,cfg.region);
  const kService=hmacSha256(kRegion,'s3');
  const kSigning=hmacSha256(kService,'aws4_request');
  const signature=createHmac('sha256',kSigning).update(stringToSign,'utf8').digest('hex');

  const reqHeaders:Record<string,string>={
    ...headers,
    authorization:`AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  delete reqHeaders.host;
  return {url,headers:reqHeaders};
}

async function s3PutObject(cfg:MediaS3Config,key:string,bytes:Buffer,contentType:string):Promise<void>{
  const {url,headers}=signS3Request(cfg,'PUT',key,bytes,{
    'content-type':contentType||'application/octet-stream',
  });
  const res=await fetch(url,{method:'PUT',headers,body:new Uint8Array(bytes)});
  if(!res.ok){
    const text=await res.text().catch(()=>'');
    throw new Error(`S3 PUT ${key} failed (${res.status}): ${text.slice(0,200)}`);
  }
}

async function s3GetObject(cfg:MediaS3Config,key:string):Promise<Buffer|null>{
  const {url,headers}=signS3Request(cfg,'GET',key,null);
  const res=await fetch(url,{method:'GET',headers});
  if(res.status===404)return null;
  if(!res.ok){
    const text=await res.text().catch(()=>'');
    throw new Error(`S3 GET ${key} failed (${res.status}): ${text.slice(0,200)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function s3DeleteObject(cfg:MediaS3Config,key:string):Promise<void>{
  const {url,headers}=signS3Request(cfg,'DELETE',key,null);
  const res=await fetch(url,{method:'DELETE',headers});
  if(!res.ok&&res.status!==404){
    const text=await res.text().catch(()=>'');
    throw new Error(`S3 DELETE ${key} failed (${res.status}): ${text.slice(0,200)}`);
  }
}

async function s3HeadObject(cfg:MediaS3Config,key:string):Promise<number|null>{
  const {url,headers}=signS3Request(cfg,'HEAD',key,null);
  const res=await fetch(url,{method:'HEAD',headers});
  if(res.status===404)return null;
  if(!res.ok){
    throw new Error(`S3 HEAD ${key} failed (${res.status})`);
  }
  const len=Number(res.headers.get('content-length')||'0');
  return Number.isFinite(len)?len:0;
}

/* ==================== Unified Adapter Facade ==================== */

export async function putExternalMedia(
  backend:'fs'|'s3',
  key:string,
  bytes:Buffer,
  contentType:string,
  config:MediaStorageConfig=getMediaStorageConfig(),
):Promise<void>{
  if(backend==='fs'){
    await fsPutObject(config.fsDir,key,bytes);
    return;
  }
  if(!config.s3)throw new Error('S3 media storage is not configured');
  await s3PutObject(config.s3,key,bytes,contentType);
}

export async function getExternalMedia(
  backend:'fs'|'s3',
  key:string,
  config:MediaStorageConfig=getMediaStorageConfig(),
):Promise<Buffer|null>{
  if(backend==='fs'){
    return fsGetObject(config.fsDir,key);
  }
  if(!config.s3)throw new Error('S3 media storage is not configured');
  return s3GetObject(config.s3,key);
}

export async function deleteExternalMedia(
  backend:'fs'|'s3',
  key:string,
  config:MediaStorageConfig=getMediaStorageConfig(),
):Promise<void>{
  if(backend==='fs'){
    await fsDeleteObject(config.fsDir,key);
    return;
  }
  if(!config.s3)throw new Error('S3 media storage is not configured');
  await s3DeleteObject(config.s3,key);
}

export async function headExternalMedia(
  backend:'fs'|'s3',
  key:string,
  config:MediaStorageConfig=getMediaStorageConfig(),
):Promise<number|null>{
  if(backend==='fs'){
    return fsHeadObject(config.fsDir,key);
  }
  if(!config.s3)throw new Error('S3 media storage is not configured');
  return s3HeadObject(config.s3,key);
}
