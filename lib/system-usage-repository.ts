import {AuthError} from './auth-error';
import {sanitizeUsageError,sanitizeUsageRequest} from './app-usage';
import type {DatabaseSession} from './database-core';

type LoginEvent='login'|'login_failed';
type LoginActor={id:number;name:string};

export type SystemUsageEntry={
  appId:string|null;
  actor:LoginActor;
  event:string;
  target:string;
  status?:number;
  errorDetail?:unknown;
  request?:unknown;
  durationMs?:number|null;
};

export function usageErrorInfo(error:unknown):{status:number;detail:string}{
  const status=error instanceof AuthError?error.status:500;
  const raw=error instanceof Error?error.message:typeof error==='string'?error:'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ';
  return {status,detail:sanitizeUsageError(raw)||`HTTP ${status}`};
}

export async function recordSystemUsage(database:DatabaseSession,entry:SystemUsageEntry):Promise<void>{
  try{
    const status=entry.status??200;
    const error_detail=status>=400?(sanitizeUsageError(typeof entry.errorDetail==='string'?entry.errorDetail:entry.errorDetail instanceof Error?entry.errorDetail.message:'')||`HTTP ${status}`):'';
    const request_json=entry.request===undefined?'':sanitizeUsageRequest(entry.request);
    const duration_ms=typeof entry.durationMs==='number'&&Number.isFinite(entry.durationMs)&&entry.durationMs>=0
      ?Math.round(entry.durationMs*100)/100:null;
    await database.execute({
      kind:'insert',
      table:'_app_usage',
      values:{
        app_id:entry.appId||null,
        actor_id:entry.actor.id,
        actor_name:entry.actor.name,
        event:entry.event,
        target:String(entry.target||'').slice(0,240),
        status,
        occurred_at:Date.now(),
        error_detail,
        request_json,
        duration_ms,
      },
    });
  }catch{/* Never let usage logging break the main operation */}
}

/** Writes server-generated metadata only. Login request fields never enter the history. */
export class SystemUsageRepository {
  constructor(private readonly database:DatabaseSession) {}

  async recordLogin(actor:LoginActor,event:LoginEvent) {
    await this.recordAuth(
      actor,
      event,
      'login',
      event==='login'?200:401,
      event==='login_failed'?'อีเมลหรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกระงับ':'',
    );
  }

  async recordLogout(actor:LoginActor) {
    await this.recordAuth(actor,'logout','logout',200,'');
  }

  private async recordAuth(actor:LoginActor,event:LoginEvent|'logout',target:'login'|'logout',status:number,error_detail:string) {
    await this.database.execute({
      kind:'insert',
      table:'_app_usage',
      values:{
        app_id:null,
        actor_id:actor.id,
        actor_name:actor.name,
        event,
        target,
        status,
        occurred_at:Date.now(),
        error_detail,
      },
    });
  }
}
