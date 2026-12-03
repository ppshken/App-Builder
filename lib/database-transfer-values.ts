import type {DatabaseSchemaCommand} from './database-core';
export type TransferCell=string|number|null;
type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
export function normalizeTransferRow(definition:Definition,row:unknown):TransferCell[]{
  if(!Array.isArray(row)||row.length!==definition.columns.length)throw new Error('Invalid transfer row shape');
  return row.map((value,index)=>{
    const column=definition.columns[index];
    if(value===null){if(!column.nullable)throw new Error('Invalid null in transfer');return null;}
    if(column.type==='text'){if(typeof value!=='string')throw new Error('Invalid transfer text');return value;}
    if(column.type==='real'){if(typeof value!=='number'||!Number.isFinite(value))throw new Error('Invalid transfer number');return value;}
    if(typeof value!=='string'||value.length>20||!/^(0|-?[1-9]\d*)$/.test(value)||BigInt(value)<-9223372036854775808n||BigInt(value)>9223372036854775807n)throw new Error('Invalid transfer integer');
    return value;
  });
}
export function canonicalTransferRows(rows:TransferCell[][]){return rows.map(row=>({row,key:JSON.stringify(row)})).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0).map(item=>item.row);}
