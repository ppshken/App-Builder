import type {PoolClient} from 'pg';
import {databaseIdentifier} from './database-core';
import {identityFloor} from './database-identity';
export async function postgresIdentityState(client:PoolClient,schema:string,table:string,column:string,floor?:string){
  const qualified=databaseIdentifier(schema)+'.'+databaseIdentifier(table),field=databaseIdentifier(column);
  const sequence=(await client.query<{schema:string;name:string}>(`SELECT n.nspname AS schema,c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=pg_catalog.pg_get_serial_sequence($1,$2)::regclass`,[qualified,column])).rows[0];
  if(!sequence)throw new Error('Table does not have an identity column');
  const name=databaseIdentifier(sequence.schema)+'.'+databaseIdentifier(sequence.name);
  const state=(await client.query<{value:string;is_called:boolean}>('SELECT last_value::text AS value,is_called FROM '+name)).rows[0];
  const maximum=(await client.query<{value:string}>('SELECT GREATEST(COALESCE(MAX('+field+'),0),0)::text AS value FROM '+qualified)).rows[0].value;
  const last=state.is_called?state.value:'0';
  let value=identityFloor(maximum)>identityFloor(last)?maximum:last;
  if(floor!==undefined){
    if(identityFloor(floor)>identityFloor(value))value=floor;
    await client.query('SELECT pg_catalog.setval($1::regclass,$2::bigint,$3)',[name,value==='0'?'1':value,value!=='0']);
  }
  return {rows:[{floor:value}],affected:0};
}
