import {APPLICATION_CONFIG_TABLES,applicationTable,validApplicationId} from './application-context';
import {SYSTEM_FOUNDATION_MIGRATIONS} from './system-metadata-schema';
import type {DatabaseSchemaCommand,DatabaseSession,UniversalDatabase} from './database-core';

/** Maps the system configuration definitions into a new application's namespace. */
export function applicationMetadataCommands(id:string):DatabaseSchemaCommand[]{
  if(!validApplicationId(id)||id==='default')throw new Error('Invalid application metadata scope');
  const config=new Set<string>(APPLICATION_CONFIG_TABLES);
  const mapped=(name:string)=>config.has(name)?applicationTable(id,name):name;
  const commands:DatabaseSchemaCommand[]=SYSTEM_FOUNDATION_MIGRATIONS[1].commands.filter((command):command is DatabaseSchemaCommand=>command.kind!=='addColumn'&&config.has(command.table)).map(command=>command.kind==='createTable'?{...command,table:mapped(command.table),foreignKeys:command.foreignKeys?.map(key=>({...key,table:mapped(key.table)}))}:{...command,table:mapped(command.table),name:applicationTable(id,command.name)});
  const found=new Set(commands.filter(command=>command.kind==='createTable').map(command=>command.table));
  if(APPLICATION_CONFIG_TABLES.some(table=>!found.has(mapped(table))))throw new Error('Application metadata schema is incomplete');
  return commands;
}
export async function provisionApplicationMetadata(database:UniversalDatabase,id:string,label:string,description='') {
  if(!validApplicationId(id)||id==='default'||typeof label!=='string'||!label.trim()||label.trim().length>100||typeof description!=='string'||description.length>500)throw new Error('Invalid application metadata');
  await database.transaction(async session=>{
    await session.execute({kind:'migrationLock'});
    const applications=(await session.execute({kind:'select',table:'_applications',columns:['id','label'],limit:201})).rows;
    if(applications.length>=200)throw new Error('Application limit reached');
    if(applications.some(app=>app.id===id||String(app.label).toLocaleLowerCase()===label.trim().toLocaleLowerCase()))throw new Error('Application metadata already exists');
    await provisionApplicationInSession(session,{id,label:label.trim(),description:description.trim(),created_at:Date.now()});
  });
  return {id,label:label.trim(),description:description.trim()};
}

/** Caller holds the migration lock and has checked catalogue uniqueness and capacity. */
export async function provisionApplicationInSession(session:DatabaseSession,app:{id:string;label:string;description:string;created_at:number}){
  const commands=applicationMetadataCommands(app.id);
  for(const command of commands){
    if(command.kind==='createTable'&&Number((await session.execute({kind:'tableExists',table:command.table})).rows[0]?.count)>0){
      throw new Error('Unregistered application configuration table already exists');
    }
  }
  await session.execute({kind:'insert',table:'_applications',values:app});
  for(const command of commands)await session.execute(command);
  await session.execute({kind:'insert',table:applicationTable(app.id,'_app_settings'),values:{id:1,name:app.label,icon:'grid',color:'blue',mode:'auto',list_reference_version:1}});
  await session.execute({kind:'installSystemHooks'});
}
