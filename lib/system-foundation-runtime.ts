import {systemDatabaseConfiguration} from './database-config';
import {DatabaseConnectionManager} from './database-manager';
import {openSqliteDatabaseAdapter} from './database-sqlite';
import {PostgresAdapter} from './postgres-adapter';
import {initializeSystemFoundation} from './system-foundation-startup';

/** Explicit provisioning runtime, not the Next.js runtime selector. */
export async function openSystemFoundation(env:NodeJS.ProcessEnv,options:{approvedHosts:readonly string[];certificateAuthority?:string;postgresSchema?:string}) {
  const config=systemDatabaseConfiguration(env),manager=new DatabaseConnectionManager();
  manager.register({kind:'system'},async()=>{
    if(config.provider==='sqlite')return openSqliteDatabaseAdapter(config.path);
    const url=new URL(config.connectionString);
    // Connection URL must never override TLS, timeouts or network policy.
    if(url.search||url.hash)throw new Error('PostgreSQL URL options must be configured explicitly');
    const adapter=new PostgresAdapter({host:url.hostname,port:Number(url.port||5432),database:decodeURIComponent(url.pathname.slice(1)),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),ca:options.certificateAuthority,poolMax:config.poolMax,queryTimeoutMs:config.queryTimeoutMs},options.approvedHosts);
    return adapter.universal(options.postgresSchema??'public');
  });
  try {
    const database=await manager.resolve({kind:'system'});
    const migration=await initializeSystemFoundation(database);
    return {database,migration,close:()=>manager.close()};
  }catch(error){try{await manager.close();}catch{/* Preserve the original provisioning failure. */}throw error;}
}
