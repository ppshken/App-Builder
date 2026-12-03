import type {UniversalDatabase} from './database-core';
import {migrateSystemDatabase} from './database-migrations';
import {SYSTEM_FOUNDATION_MIGRATIONS} from './system-metadata-schema';
import {preflightSystemIdentity,seedSystemIdentity} from './system-identity-startup';

/** Explicit new-database provisioning only; no import-time access to production databases. */
export async function initializeSystemFoundation(database:UniversalDatabase) {
  const result=await migrateSystemDatabase(database,SYSTEM_FOUNDATION_MIGRATIONS,async session=>{
    await preflightSystemIdentity(session);
    const exists=async(table:string)=>Number((await session.execute({kind:'tableExists',table})).rows[0]?.count)>0;
    const ledger=await exists('_system_database_migrations');
    for(const migration of SYSTEM_FOUNDATION_MIGRATIONS.slice(1)){
      const applied=ledger&&(await session.execute({kind:'select',table:'_system_database_migrations',columns:['id'],filters:[{column:'id',operator:'eq',value:migration.id}],limit:1})).rows.length>0;
      if(!applied)for(const command of migration.commands){
        if(command.kind==='createTable'&&await exists(command.table))throw new Error('Legacy metadata requires an explicit adoption migration');
      }
    }
  });
  await database.transaction(async session=>{
    await session.execute({kind:'migrationLock'});await seedSystemIdentity(session);
    const one=async(table:string,columns:string[],column:string,value:string|number)=>(await session.execute({kind:'select',table,columns,filters:[{column,operator:'eq',value}],limit:1})).rows[0];
    if(!await one('_app_settings',['id'],'id',1))await session.execute({kind:'insert',table:'_app_settings',values:{id:1,name:'No-code Builder',icon:'grid',color:'blue',mode:'auto'}});
    const settings=await one('_app_settings',['name'],'id',1);
    if(!await one('_applications',['id'],'id','default'))await session.execute({kind:'insert',table:'_applications',values:{id:'default',label:String(settings!.name),created_at:0}});
    await session.execute({kind:'installSystemHooks'});
  });
  return result;
}
