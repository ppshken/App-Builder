import {createHash} from 'node:crypto';
import type {DatabaseSession,DatabaseSchemaCommand} from './database-core';
import {normalizeTransferRow,type TransferCell} from './database-transfer-values';
type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
export async function scanManagedTransfer(session:DatabaseSession,table:Definition,consume:(rows:TransferCell[][])=>Promise<void>){
  const expected=Number((await session.execute({kind:'countRows',table:table.table})).rows[0].count);
  if(!Number.isSafeInteger(expected)||expected<0||expected>1000000)throw new Error('Managed transfer row count exceeds safety limit');
  let cursor:string|undefined,count=0;
  const hash=createHash('sha256'),size=Math.min(500,Math.floor(20000/table.columns.length));
  if(!size)throw new Error('Managed table exceeds transfer column limit');
  for(;;){
    const result=await session.execute({kind:'select',table:table.table,columns:table.columns.map(column=>column.name),textColumns:table.columns.filter(column=>column.type==='integer'||column.type==='bigint').map(column=>column.name),filters:cursor===undefined?[]:[{column:'id',operator:'gt',value:cursor}],order:[{column:'id'}],limit:size});
    const rows=result.rows.map(row=>normalizeTransferRow(table,table.columns.map(column=>row[column.name])));
    let bytes=0;
    for(const row of rows){const text=JSON.stringify(row)+'\n';bytes+=Buffer.byteLength(text);hash.update(text);}
    if(bytes>8*1024*1024)throw new Error('Managed transfer batch exceeds byte budget');
    if(rows.length){const next=String(rows[rows.length-1][0]);if(cursor!==undefined&&BigInt(next)<=BigInt(cursor))throw new Error('Managed transfer cursor did not advance');cursor=next;await consume(rows);count+=rows.length;}
    if(rows.length<size)break;
  }
  if(count!==expected)throw new Error('Managed transfer row count differs from source snapshot');
  return {rows:count,digest:hash.digest('hex')};
}
