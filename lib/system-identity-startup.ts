import type {DatabaseSession,UniversalDatabase} from './database-core';
import {migrateSystemDatabase} from './database-migrations';
import {SYSTEM_IDENTITY_MIGRATIONS} from './system-identity-schema';

/** Explicit provisioning entry point. Not called by web startup until all system modules migrate. */
export async function preflightSystemIdentity(session:DatabaseSession) {
    const exists=async(table:string)=>Number((await session.execute({kind:'tableExists',table})).rows[0]?.count)>0;
    const ledger=await exists('_system_database_migrations');
    const adopted=ledger&&(await session.execute({kind:'select',table:'_system_database_migrations',columns:['id'],filters:[{column:'id',operator:'eq',value:'001_system_identity'}],limit:1})).rows.length>0;
    if(!adopted)for(const table of ['_roles','_users','_sessions','_user_profiles','_auth_attempts'])if(await exists(table))throw new Error('Legacy identity database requires an explicit adoption migration');
}
export async function seedSystemIdentity(session:DatabaseSession) {
    const owner=(await session.execute({kind:'select',table:'_roles',columns:['name'],filters:[{column:'name',operator:'eq',value:'owner'}],limit:1})).rows[0];
    if(!owner)await session.execute({kind:'insert',table:'_roles',values:{name:'owner',label:'เจ้าของแอป',builder:1}});
}
export async function initializeSystemIdentity(database:UniversalDatabase) {
  const result=await migrateSystemDatabase(database,SYSTEM_IDENTITY_MIGRATIONS,preflightSystemIdentity);
  await database.transaction(async session=>{await session.execute({kind:'migrationLock'});await seedSystemIdentity(session);});
  return result;
}
