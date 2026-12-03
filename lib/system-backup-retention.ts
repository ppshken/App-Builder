import {createHash} from 'node:crypto';
import {lstat,readdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {AuthError} from './auth-error';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {systemBackupRetentionPolicy,systemServerSetting,type SystemRetentionPolicy} from './system-server-settings';

const interval=5*60_000;
const recent=10*60_000;
const deleteBackup=/^before-delete-a_[a-f0-9]{24}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.encrypted$/;
const releaseBackup=/^before-publish-(?:default|a_[a-f0-9]{24})-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.pgbackup$/;
type Item={name:string;size:number;mtime:number;inode:number;device:number;automatic:'delete'|'publish'|null};
type Candidate=Item&{deletionReason:string};
type Outcome={at:number;deleted:number;freedBytes:number;failed:string[];skipped:number};
const bytes=(items:Item[])=>items.reduce((total,item)=>total+item.size,0);
const missing=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT';

async function itemAt(directory:string,name:string):Promise<Item|null>{
  try{
    const stat=await lstat(join(directory,name));
    return stat.isFile()?{name,size:stat.size,mtime:stat.mtimeMs,inode:stat.ino,device:stat.dev,
      automatic:deleteBackup.test(name)?'delete':releaseBackup.test(name)?'publish':null}:null;
  }catch(error){if(missing(error))return null;throw error;}
}

export async function systemRetentionInventory(directory:string,policy:SystemRetentionPolicy,now=Date.now()){
  let names:string[]=[];
  try{names=await readdir(directory);}catch(error){if(!missing(error))throw error;}
  const files:Item[]=[];
  for(const name of names){
    if(!/^[\w.-]+\.(?:encrypted|pgbackup)$/.test(name))continue;
    const item=await itemAt(directory,name);
    if(item)files.push(item);
  }
  files.sort((a,b)=>b.mtime-a.mtime||a.name.localeCompare(b.name));
  const auto=files.filter(item=>item.automatic);
  const newest=new Set([auto.find(item=>item.automatic==='delete')?.name,auto.find(item=>item.automatic==='publish')?.name]);
  const oldest=auto.slice(policy.keepLatest).filter(item=>!newest.has(item.name)&&item.mtime<now-recent).reverse();
  const candidates:Candidate[]=[];
  let remaining=auto.length,remainingBytes=bytes(auto);
  const exceeds=()=>!!((policy.maxAutomaticFiles&&remaining>policy.maxAutomaticFiles)||
    (policy.maxAutomaticMB&&remainingBytes>policy.maxAutomaticMB*1024**2));
  for(const item of oldest){
    const expired=item.mtime<now-policy.days*86400_000;
    if(!expired&&!exceeds())break;
    candidates.push({...item,deletionReason:expired?'เกิน '+policy.days+' วัน':'เกินเพดานจำนวนหรือพื้นที่'});
    remaining--;remainingBytes-=item.size;
  }
  return {totalFiles:files.length,totalBytes:bytes(files),automaticFiles:auto.length,automaticBytes:bytes(auto),
    manualFiles:files.length-auto.length,protectedFiles:auto.length-oldest.length,limitExceeded:exceeds(),candidates,
    candidateCount:candidates.length,reclaimableBytes:bytes(candidates)};
}

export function retentionPreviewToken(candidates:Candidate[]){
  return createHash('sha256').update(JSON.stringify(candidates)).digest('hex');
}

export async function systemRetentionLastRun(session:DatabaseSession,write=false){
  return systemServerSetting<Outcome|null>(session,'backup_retention_last_run',async()=>null,write);
}

export async function cleanSystemBackupRetention(session:DatabaseSession,directory:string,mode:'manual'|'automatic',token?:unknown,now=Date.now()){
  // Use one locked row for both interactive and worker runs across processes.
  const status=await systemRetentionLastRun(session,true);
  const policy=await systemBackupRetentionPolicy(session,join(directory,'retention.json'));
  if(mode==='automatic'&&(!policy.enabled||status.value&&now-status.value.at<interval))return null;
  const {candidates}=await systemRetentionInventory(directory,policy,now);
  if(mode==='manual'&&token!==retentionPreviewToken(candidates)){
    throw new AuthError('รายการสำรองเปลี่ยนแล้ว กรุณาตรวจรายการที่จะล้างอีกครั้ง',409);
  }
  const result:Outcome={at:now,deleted:0,freedBytes:0,failed:[],skipped:0};
  for(const item of candidates){
    try{
      const current=await itemAt(directory,item.name);
      if(!current||current.inode!==item.inode||current.device!==item.device||current.mtime!==item.mtime||current.size!==item.size){
        result.skipped++;continue;
      }
      await unlink(join(directory,item.name));
      result.deleted++;result.freedBytes+=item.size;
    }catch(error){if(missing(error))result.skipped++;else result.failed.push(item.name);}
  }
  await status.save(result);
  return result;
}

const root=globalThis as typeof globalThis&{__systemBackupRetentionTimer?:ReturnType<typeof setInterval>};
export function startSystemBackupRetentionWorker(getDatabase:()=>Promise<UniversalDatabase>,directory:string){
  if(root.__systemBackupRetentionTimer)return;
  let running=false;
  root.__systemBackupRetentionTimer=setInterval(async()=>{
    if(running)return;
    running=true;
    try{
      const database=await getDatabase();
      await database.transaction(session=>cleanSystemBackupRetention(session,directory,'automatic'));
    }catch{
      console.error('[backup-retention] ตรวจหรือล้างไฟล์สำรอง PostgreSQL ไม่สำเร็จ');
    }finally{running=false;}
  },interval);
  root.__systemBackupRetentionTimer.unref();
}
