import {resolve} from 'node:path';
import type {DatabaseProvider} from './database-core';

/** Parse without opening connections. Never log or return configuration through HTTP. */
export function systemDatabaseConfiguration(env:NodeJS.ProcessEnv=process.env) {
  const provider=env.SYSTEM_DB_PROVIDER??'sqlite';
  if(provider!=='sqlite'&&provider!=='postgresql') throw new Error('Unsupported SYSTEM_DB_PROVIDER');
  const positive=(name:string,fallback:number,max:number)=>{
    const text=env[name]; if(text===undefined) return fallback;
    if(!/^\d+$/.test(text)) throw new Error('Invalid '+name);
    const value=Number(text); if(!Number.isSafeInteger(value)||value<1||value>max) throw new Error('Invalid '+name);
    return value;
  };
  const base={provider:provider as DatabaseProvider,poolMax:positive('DATABASE_POOL_MAX',4,100),queryTimeoutMs:positive('DATABASE_QUERY_TIMEOUT',15000,300000)};
  if(provider==='sqlite') return {...base,provider:'sqlite' as const,path:resolve(env.NOCODE_DB_PATH??'data.db')};
  const connectionString=env.SYSTEM_DATABASE_URL;
  try {const url=new URL(connectionString??'');if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.pathname.slice(1)) throw new Error();}
  catch {throw new Error('Invalid SYSTEM_DATABASE_URL');}
  return {...base,provider:'postgresql' as const,connectionString:connectionString!};
}
