import {AuthError} from './auth-error';
import type {AuthUser} from './auth';

export type LoginAccount=AuthUser&{password_hash:string;active:number};
type Awaitable<T>=T|Promise<T>;
export interface LoginRepository<T> {
 find(identifier:string):Awaitable<LoginAccount|undefined>;
 throttle(identifier:string):Awaitable<void>;
 record(user:LoginAccount,event:'login'|'login_failed',status:number):Awaitable<void>;
 clearAttempt(identifier:string):Awaitable<void>;
 createSession(user:AuthUser):Awaitable<T>;
}

/** Storage-independent policy shared by synchronous and asynchronous repositories. */
export async function executeLogin<T>(input:Record<string,unknown>,repository:LoginRepository<T>,verify:(password:string,stored:string)=>Promise<boolean>):Promise<T>{
 const identifier=typeof(input.username??input.email)==='string'?String(input.username??input.email).trim().toLowerCase():'';
 if(!identifier||identifier.length>254||typeof input.password!=='string'||input.password.length>128)throw new AuthError('บัญชีผู้ใช้ อีเมลหรือรหัสผ่านไม่ถูกต้อง',401);
 const user=await repository.find(identifier),attempt=user?'user:'+user.id:identifier;
 await repository.throttle(attempt);
 const dummy='scrypt-v1:'+'0'.repeat(32)+':'+'0'.repeat(128);
 const valid=await verify(input.password,user?.password_hash||dummy);
 if(!user||!valid||!user.active){
  if(user)await repository.record(user,'login_failed',401);
  throw new AuthError('อีเมลหรือรหัสผ่านไม่ถูกต้อง',401);
 }
 await repository.record(user,'login',200);
 await repository.clearAttempt(attempt);
 return repository.createSession({id:user.id,name:user.name,email:user.email,role:user.role,...(user.username?{username:user.username}:{}),...(user.nickname?{nickname:user.nickname}:{}),...(user.department?{department:user.department}:{})});
}
