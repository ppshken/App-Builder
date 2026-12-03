import {createHash} from 'node:crypto';
export function managedForeignKeyName(table:string,index:number,key:unknown){return '_managed_fk_'+createHash('sha256').update(JSON.stringify([table,index,key])).digest('hex').slice(0,24);}
