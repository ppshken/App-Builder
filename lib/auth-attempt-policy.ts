import {createHash} from 'node:crypto';
import {AuthError} from './auth-error';

export const AUTH_ATTEMPT_WINDOW=15*60*1000;
export const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex');
export const authAttemptScopes=(identifier:string)=>[['global',20],[tokenHash(identifier),5]] as const;

export function assertAttemptAllowed(count:number,limit:number) {
  if(count>=limit)throw new AuthError('ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่',429);
}
