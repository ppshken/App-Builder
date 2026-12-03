import {createHash} from 'node:crypto';
import type {DatabaseQuery,DatabaseSchemaCommand,DatabaseSession,UniversalDatabase} from './database-core';
export type SystemMigrationCommand=DatabaseSchemaCommand|Extract<DatabaseQuery,{kind:'addColumn'}>;
export type SystemMigration={id:string;commands:SystemMigrationCommand[]};
/** Applies trusted, immutable migrations atomically. No startup side effects on import. */
export async function migrateSystemDatabase(database:UniversalDatabase,migrations:readonly SystemMigration[],preflight?:(session:DatabaseSession)=>Promise<void>) {
  const ids=new Set<string>();
  for(const migration of migrations){if(!/^[a-z0-9_-]{1,80}$/.test(migration.id)||ids.has(migration.id)||!migration.commands.length)throw new Error('Invalid migration plan');ids.add(migration.id);}
  return database.transaction(async session=>{
    await session.execute({kind:'migrationLock'});
    if(preflight)await preflight(session);
    await session.execute({kind:'createTable',table:'_system_database_migrations',columns:[{name:'id',type:'text'},{name:'checksum',type:'text'},{name:'applied_at',type:'bigint'}],primaryKey:['id']});
    const applied:string[]=[];
    // Bounded pages, deterministic ordering; a newer unknown migration blocks an old binary.
    let cursor='';
    for(;;){
      const rows=(await session.execute({kind:'select',table:'_system_database_migrations',columns:['id'],filters:[{column:'id',operator:'gt',value:cursor}],order:[{column:'id'}],limit:1000})).rows;
      if(rows.some(row=>!ids.has(String(row.id))))throw new Error('Database contains an unknown system migration');
      if(rows.length<1000)break;cursor=String(rows[rows.length-1].id);
    }
    for(const migration of migrations){
      const checksum=createHash('sha256').update(JSON.stringify(migration.commands)).digest('hex');
      const filters=[{column:'id',operator:'eq' as const,value:migration.id}];
      const previous=(await session.execute({kind:'select',table:'_system_database_migrations',columns:['checksum'],filters,limit:1})).rows[0];
      if(previous){if(previous.checksum!==checksum)throw new Error('Previously applied migration has changed');continue;}
      for(const command of migration.commands)await session.execute(command);
      await session.execute({kind:'insert',table:'_system_database_migrations',values:{id:migration.id,checksum,applied_at:Date.now()}});
      applied.push(migration.id);
    }
    return {applied};
  });
}
