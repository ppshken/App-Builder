import {randomBytes,scrypt as scryptCallback,timingSafeEqual} from "node:crypto";

const options={N:131072,r:8,p:1,maxmem:256*1024*1024};

function derivePassword(password:string,salt:string) {
  return new Promise<Buffer>((resolve,reject)=>{
    scryptCallback(password,salt,64,options,(error,hash)=>error?reject(error):resolve(hash));
  });
}

export async function hashPassword(password:string) {
  const salt=randomBytes(16).toString('hex');
  const hash=await derivePassword(password,salt);
  return 'scrypt-v1:'+salt+':'+hash.toString('hex');
}

export async function verifyPassword(password:string,stored:string) {
  const [version,salt,hash]=stored.split(':');
  if(version!=='scrypt-v1'||!/^[a-f0-9]{32}$/.test(salt)||!/^[a-f0-9]{128}$/.test(hash))return false;
  return timingSafeEqual(await derivePassword(password,salt),Buffer.from(hash,'hex'));
}
