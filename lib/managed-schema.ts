import {createHash} from 'node:crypto';
import {assertIdentifier,SQLTYPE,type Column} from './columns';
import {assertUniqueColumn} from './unique';
import type {DatabaseSchemaCommand,DatabaseSession,UniversalDatabase} from './database-core';
type Table=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
type Index=Extract<DatabaseSchemaCommand,{kind:'createIndex'}>;
export type ManagedTableInput={name:string;columns:Column[]};
export type ManagedSchemaPlan={tables:Table[];indexes:Index[]};
/** Physical storage plan only. Metadata/form validation and app authorization remain in services. */
export function planManagedSchema(input:readonly ManagedTableInput[],existingReferences:readonly string[]=[]):ManagedSchemaPlan{
  if(!input.length||input.length>200)throw new Error('Managed schema batch requires 1–200 tables');
  const allowed=new Set<string>();
  for(const name of existingReferences){assertIdentifier(name);allowed.add(name);}
  const names=new Set<string>();for(const table of input){assertIdentifier(table.name);if(names.has(table.name))throw new Error('Duplicate managed table');names.add(table.name);allowed.add(table.name);}
  const tables:Table[]=[],indexes:Index[]=[];
  const indexName=(table:string,column:string,kind:string)=>'_managed_'+createHash('sha256').update(JSON.stringify([table,column,kind])).digest('hex').slice(0,24);
  for(const table of input){
    const fields=new Set<string>(),definition:Table={kind:'createTable',table:'t_'+table.name,columns:[{name:'id',type:'integer',identity:true}],primaryKey:['id'],foreignKeys:[]};
    let keyCount=0;
    for(const column of table.columns){
      assertIdentifier(column.name);if(fields.has(column.name))throw new Error('Duplicate managed column');fields.add(column.name);
      if(!Object.hasOwn(SQLTYPE,column.type))throw new Error('Unsupported managed column type');
      assertUniqueColumn(column);
      if(column.is_key&&++keyCount>1)throw new Error('Multiple managed key columns');
      if(column.is_virtual){if(column.is_key)throw new Error('A virtual column cannot be a physical key');continue;}
      const native=SQLTYPE[column.type];
      const type=native==='REAL'?'real':native==='INTEGER'?['ref','user'].includes(column.type)?'bigint':'integer':'text';
      // Required/default/formula behavior remains application-level, as in columnDefinition.
      definition.columns.push({name:column.name,type,nullable:true});
      if(column.type==='ref'){
        assertIdentifier(column.ref_table);
        if(!allowed.has(column.ref_table))throw new Error('Ref requires a resolved table in the same managed data source');
        definition.foreignKeys!.push({columns:[column.name],table:'t_'+column.ref_table,referencedColumns:['id'],onDelete:'NO ACTION'});
        indexes.push({kind:'createIndex',table:definition.table,name:indexName(table.name,column.name,'ref'),columns:[column.name]});
      }
      if(column.is_key||column.is_unique)indexes.push({kind:'createIndex',table:definition.table,name:indexName(table.name,column.name,column.is_key?'key':'unique'),columns:[column.name],unique:true,...(!column.is_key?{nonBlankColumn:column.name}:{})});
    }
    tables.push(definition);
  }
  return {tables,indexes};
}
export async function createManagedSchemaInSession(session:DatabaseSession,input:readonly ManagedTableInput[],existingReferences:readonly string[]=[]){
  const plan=planManagedSchema(input,existingReferences);
  await session.execute({kind:'migrationLock'});
  for(const table of plan.tables)if(Number((await session.execute({kind:'tableExists',table:table.table})).rows[0]?.count))throw new Error('Managed table already exists; use a schema migration');
  for(const name of existingReferences){
    if(!Number((await session.execute({kind:'tableExists',table:'t_'+name})).rows[0]?.count))throw new Error('Managed Ref target is unavailable');
    await session.execute({kind:'identityState',table:'t_'+name,column:'id'});
  }
  await session.execute({kind:'createManagedSchema',...plan});
  return plan;
}
export async function createManagedSchema(database:UniversalDatabase,input:readonly ManagedTableInput[],existingReferences:readonly string[]=[]){
  const plan=planManagedSchema(input,existingReferences);
  await database.transaction(async session=>{
    await createManagedSchemaInSession(session,input,existingReferences);
  });
  return plan;
}
