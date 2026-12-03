import type {UniversalDatabase} from './database-core';

export type LogRetentionResult={
  usageDeleted:number;
  auditDeleted:number;
  usageRetentionDays:number;
  auditRetentionDays:number;
};

const DAY_MS=86_400_000;
const PRUNE_INTERVAL_MS=6*3_600_000;

const globalState=globalThis as typeof globalThis&{
  __nocodeLogRetentionLastRun?:number;
  __nocodeLogRetentionRunning?:boolean;
  __nocodeLogRetentionTimer?:ReturnType<typeof setInterval>;
};

export function usageRetentionDays(env:NodeJS.ProcessEnv=process.env):number{
  const raw=Number(env.NOCODE_USAGE_RETENTION_DAYS);
  if(!Number.isFinite(raw)||raw<=0)return 180;
  return Math.max(1,Math.min(3650,Math.floor(raw)));
}

export function auditRetentionDays(env:NodeJS.ProcessEnv=process.env):number{
  const rawStr=(env.NOCODE_AUDIT_RETENTION_DAYS??'').trim();
  if(rawStr==='0')return 0; // explicitly disabled
  const raw=Number(rawStr);
  if(!Number.isFinite(raw)||raw<=0)return 365;
  return Math.max(7,Math.min(3650,Math.floor(raw)));
}

export async function pruneSystemLogs(
  database:UniversalDatabase,
  options?:{now?:number;usageDays?:number;auditDays?:number},
):Promise<LogRetentionResult>{
  const now=options?.now??Date.now();
  const uDays=options?.usageDays??usageRetentionDays();
  const aDays=options?.auditDays??auditRetentionDays();

  let usageDeleted=0;
  let auditDeleted=0;

  if(uDays>0){
    const cutoff=now-uDays*DAY_MS;
    const res=await database.execute({
      kind:'delete',
      table:'_app_usage',
      filters:[{column:'occurred_at',operator:'lt',value:cutoff}],
    });
    usageDeleted=res.affected;
  }

  if(aDays>0){
    const cutoff=now-aDays*DAY_MS;
    const res=await database.execute({
      kind:'delete',
      table:'_audit_log',
      filters:[{column:'occurred_at',operator:'lt',value:cutoff}],
    });
    auditDeleted=res.affected;
  }

  return {
    usageDeleted,
    auditDeleted,
    usageRetentionDays:uDays,
    auditRetentionDays:aDays,
  };
}

/**
 * Starts a non-blocking periodic log retention job (every 6h) once per server process.
 * Can be disabled via NOCODE_LOG_CLEANUP_ENABLED=0.
 */
export function ensurePeriodicLogRetention(database:UniversalDatabase){
  if(process.env.NOCODE_LOG_CLEANUP_ENABLED==='0')return;
  if(globalState.__nocodeLogRetentionTimer)return;

  const runOnce=()=>{
    const now=Date.now();
    if(globalState.__nocodeLogRetentionRunning)return;
    if((globalState.__nocodeLogRetentionLastRun||0)>now-PRUNE_INTERVAL_MS+60_000)return;
    globalState.__nocodeLogRetentionRunning=true;
    void pruneSystemLogs(database)
      .then(()=>{globalState.__nocodeLogRetentionLastRun=Date.now();})
      .catch(()=>{/* never crash server on background cleanup */})
      .finally(()=>{globalState.__nocodeLogRetentionRunning=false;});
  };

  // Initial delayed run 60s after boot, then every 6 hours (unref so it never blocks shutdown)
  const initial=setTimeout(runOnce,60_000);
  if(typeof initial.unref==='function')initial.unref();
  const timer=setInterval(runOnce,PRUNE_INTERVAL_MS);
  if(typeof timer.unref==='function')timer.unref();
  globalState.__nocodeLogRetentionTimer=timer;
}
