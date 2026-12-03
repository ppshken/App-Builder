import {randomUUID} from 'node:crypto';
import {mkdir,open,rename,unlink} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {validApplicationId} from './application-context';
import type {ApplicationDeletionRecovery} from './system-application-delete';

export async function writeSystemRecoveryFile(directory:string,name:string,envelope:string){
  if(!isAbsolute(directory)||!/^[a-zA-Z0-9_-]+\.(?:encrypted|pgbackup)$/.test(name))throw new Error('Invalid backup destination');
  await mkdir(directory,{recursive:true,mode:0o700});
  const destination=join(directory,name);
  const temporary=destination+'.tmp';
  const file=await open(temporary,'wx',0o600);
  try{
    try{
      await file.writeFile(envelope,'utf8');
      await file.sync();
    }finally{await file.close();}
    await rename(temporary,destination);
  }catch(error){
    try{await unlink(temporary);}catch{/* Keep the original write failure. */}
    throw error;
  }
  if(process.platform!=='win32'){
    const folder=await open(directory,'r');
    try{await folder.sync();}finally{await folder.close();}
  }
}

/** Use a server-owned directory outside public assets and a separately managed key. */
export function directoryApplicationDeletionRecovery(directory:string,encryptionKey:string):ApplicationDeletionRecovery{
  if(!isAbsolute(directory)||!/^[a-fA-F0-9]{64}$/.test(encryptionKey))throw new Error('Invalid deletion recovery configuration');
  return {
    encryptionKey,
    async save({appId,envelope}){
      if(!validApplicationId(appId)||appId==='default')throw new Error('Invalid backup application');
      await writeSystemRecoveryFile(directory,'before-delete-'+appId+'-'+randomUUID()+'.encrypted',envelope);
    },
  };
}
