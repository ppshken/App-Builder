import type {DatabaseSession,DatabaseFilter} from './database-core';
/** Bounded internal metadata scan. Never returns a silently truncated permission set. */
export async function systemMetadataRows(session:DatabaseSession,table:string,columns:string[],filters:DatabaseFilter[],order:string[]) {
  const rows:Record<string,unknown>[]=[];
  for(let offset=0;offset<=10000;offset+=500){
    const page=(await session.execute({kind:'select',table,columns,filters,order:order.map(column=>({column})),limit:500,offset})).rows;
    rows.push(...page);
    if(rows.length>10000)throw new Error('Role grant metadata exceeds safety limit');
    if(page.length<500)return rows;
  }
  throw new Error('Role grant metadata exceeds safety limit');
}
