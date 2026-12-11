import {createHash} from 'node:crypto';
import {tableAccess} from './access';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT} from './columns';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {recordSystemWorkflowEvent} from './system-automation-engine';
import {managedMutationRow,systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';
import {managedTableView} from './system-table-page';

const unsupported=()=>new AuthError('การลบรายการนี้มีการตั้งค่าที่หน้าทดลองยังไม่รองรับ',409);
export const managedDeleteReferenced=()=>new AuthError('ลบไม่ได้ เนื่องจากยังมีรายการอ้างอิงข้อมูลนี้',409);
const listBlocked=()=>new AuthError('ลบไม่ได้ เนื่องจากมี List อ้างอิงอยู่หรือข้อมูล List ไม่ถูกต้อง',409);
const MAX_DELETE_ROWS=200,MAX_DELETE_DEPTH=16,MAX_LINKS=200,MAX_LINK_CHECKS=1000;
const relatedKey=(table:string,id:number)=>table+':'+id;
const limitError=()=>new AuthError('รายการที่เกี่ยวข้องเกินจำนวนหรือความลึกที่หน้าทดลองรองรับ',409);

async function deletionTable(session:DatabaseSession,context:ManagedRuntimeContext,table:string){
  const {columns}=await systemManagedTableColumns(session,context.application.id,table);
  const links=(await session.execute({
    kind:'select',table:'_columns',columns:['table_name','name','type','is_part_of','ref_delete_cascade'],
    filters:[eq('ref_table',table),eq('is_virtual',0)],anyOf:[[eq('type','ref')],[eq('type','list')]],
    order:[{column:'table_name'},{column:'name'}],limit:MAX_LINKS+1,
  })).rows;
  if(links.length>MAX_LINKS)throw limitError();
  return {columns,links:links.map(link=>{
    if(typeof link.table_name!=='string'||!IDENT.test(link.table_name)||typeof link.name!=='string'||!IDENT.test(link.name))throw unsupported();
    return {table:link.table_name,column:link.name,list:link.type==='list',cascade:!!(link.is_part_of||link.ref_delete_cascade)};
  })};
}

type DeletionRow=Awaited<ReturnType<typeof managedMutationRow>>;
type PlannedRow={table:string;id:number;current:DeletionRow;dependencies:Set<string>};

export async function deleteManagedTableRow(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  table:string,
  id:number,
  options:{execute:boolean;expectedVersion?:string;allowParentPart?:{table:string;id:number}},
){
  const rights=tableAccess(context.access,table);
  if(!rights.read||!rights.delete)throw new AuthError('ไม่มีสิทธิ์ลบข้อมูลในตารางนี้',403);
  const lock=options.execute?'update':undefined;
  const tables=new Map<string,Awaited<ReturnType<typeof deletionTable>>>();
  const planned=new Map<string,PlannedRow>();
  const listChecks=new Map<string,{table:string;column:string;ids:number[]}>();
  let linkChecks=0;

  async function collect(target:string,rowId:number,depth:number){
    if(depth>MAX_DELETE_DEPTH)throw limitError();
    const key=relatedKey(target,rowId);
    if(planned.has(key))return;
    if(planned.size>=MAX_DELETE_ROWS)throw limitError();
    const access=tableAccess(context.access,target);
    if(!access.read||!access.delete)throw new AuthError('ไม่มีสิทธิ์อ่านหรือลบรายการลูกทั้งหมด',403);
    let metadata=tables.get(target);
    if(!metadata){
      metadata=await deletionTable(session,context,target);
      tables.set(target,metadata);
    }
    let current:DeletionRow;
    try{current=await managedMutationRow(session,context,target,metadata.columns,rowId,'delete',lock);}
    catch(error){
      if(depth&&error instanceof AuthError&&error.status===404)throw new AuthError('ไม่มีสิทธิ์อ่านหรือลบรายการลูกทั้งหมด',403);
      throw error;
    }
    const dependencies=new Set<string>();
    planned.set(key,{table:target,id:rowId,current,dependencies});
    for(const link of metadata.links){
      if(++linkChecks>MAX_LINK_CHECKS)throw limitError();
      if(link.list){
        const source=link.table+':'+link.column;
        const check=listChecks.get(source);
        if(check)check.ids.push(rowId);
        else listChecks.set(source,{table:link.table,column:link.column,ids:[rowId]});
        continue;
      }
      const {rows}=await session.execute({
        kind:'select',table:'t_'+link.table,columns:['id'],textColumns:['id'],
        filters:[eq(link.column,rowId)],order:[{column:'id'}],limit:MAX_DELETE_ROWS+1,
        lock:link.cascade?lock:undefined,
      });
      if(rows.length>MAX_DELETE_ROWS)throw limitError();
      for(const child of rows){
        const childId=Number(child.id);
        if(!Number.isSafeInteger(childId)||childId<1)throw unsupported();
        const childKey=relatedKey(link.table,childId);
        if(childKey===key&&!link.cascade)continue;
        dependencies.add(childKey);
        if(link.cascade)await collect(link.table,childId,depth+1);
      }
    }
  }

  await collect(table,id,0);
  const order:PlannedRow[]=[],visiting=new Set<string>(),heights=new Map<string,number>();
  function orderDeletion(key:string,depth:number):number{
    if(depth>MAX_DELETE_DEPTH)throw limitError();
    const knownHeight=heights.get(key);
    if(knownHeight!==undefined){
      if(depth+knownHeight>MAX_DELETE_DEPTH)throw limitError();
      return knownHeight;
    }
    if(visiting.has(key))throw new AuthError('ลบไม่ได้ เนื่องจากรายการลูกอ้างอิงวนกัน',409);
    const item=planned.get(key);
    if(!item)throw managedDeleteReferenced();
    visiting.add(key);
    let height=0;
    for(const dependency of item.dependencies)height=Math.max(height,1+orderDeletion(dependency,depth+1));
    visiting.delete(key);
    heights.set(key,height);
    order.push(item);
    return height;
  }
  const rootKey=relatedKey(table,id);
  orderDeletion(rootKey,0);

  for(const item of order){
    const columns=tables.get(item.table)!.columns;
    for(const column of columns){
      if(column.is_virtual||!column.related_required||item.current.row[column.name]==null)continue;
      const parentId=Number(item.current.row[column.name]);
      if(options.allowParentPart&&column.ref_table===options.allowParentPart.table&&parentId===options.allowParentPart.id)continue;
      if(column.ref_table&&planned.has(relatedKey(column.ref_table,parentId)))continue;
      const siblings=(await session.execute({
        kind:'select',table:'t_'+item.table,columns:['id'],textColumns:['id'],
        filters:[eq(column.name,parentId)],limit:MAX_DELETE_ROWS+1,
      })).rows;
      const remaining=siblings.some(s=>!planned.has(relatedKey(item.table,Number(s.id))));
      if(!remaining)throw new AuthError('ลบไม่ได้ เนื่องจากรายการแม่ต้องมีรายการลูกอย่างน้อย 1 รายการ',409);
    }
  }
  const version=createHash('sha256').update(JSON.stringify(order.map(item=>[item.table,item.id,item.current.version]))).digest('hex');
  if(options.expectedVersion!==undefined&&options.expectedVersion!==version)throw new AuthError('ข้อมูลเปลี่ยนหลังจากเปิดหน้ายืนยัน กรุณาตรวจรายการล่าสุดก่อนลบ',409);

  if(listChecks.size){
    const sourceTables=[...new Set(Array.from(listChecks.values(),check=>check.table))];
    if(sourceTables.length>MAX_LINKS||listChecks.size>MAX_LINKS)throw limitError();
    for(const source of sourceTables){
      if(!tables.has(source))await systemManagedTableColumns(session,context.application.id,source);
    }
    // List IDs are stored as JSON, so the native Ref constraints cannot fence concurrent writes here.
    if(lock)await session.execute({kind:'lockManagedListSources',tables:sourceTables.map(source=>'t_'+source)});
    for(const check of listChecks.values()){
      const excludedRowIds=order.filter(item=>item.table===check.table).map(item=>item.id);
      try{
        const {rows}=await session.execute({kind:'listReferenceCheck',table:'t_'+check.table,column:check.column,ids:check.ids,excludedRowIds});
        if(rows.length)throw listBlocked();
      }catch(error){
        const code=(error as {code?:string}|null)?.code;
        if(code==='22P02'||code==='22P05')throw listBlocked();
        throw error;
      }
    }
  }
  if(options.execute){
    for(const item of order){
      const result=await session.execute({kind:'delete',table:'t_'+item.table,filters:[eq('id',item.id)]});
      if(result.affected!==1)throw new AuthError('ลบรายการไม่ได้ กรุณาเปิดรายการใหม่',409);
      await recordSystemWorkflowEvent(session,context,item.table,'delete',{...item.current.row,id:item.id});
    }
  }
  const {current}=planned.get(rootKey)!;
  const {columns}=tables.get(table)!;
  return {current,columns,childCount:order.length-1,version};
}

export async function systemManagedDelete(session:DatabaseSession,context:ManagedRuntimeContext,view:string,id:number,expectedVersion?:string){
  const {table,rights,viewRow}=await managedTableView(session,context,view);
  if(!rights.delete)throw new AuthError('ไม่มีสิทธิ์ลบข้อมูลในตารางนี้',403);
  const {current,columns,childCount,version}=await deleteManagedTableRow(session,context,table,id,{execute:expectedVersion!==undefined,expectedVersion});
  const shown=JSON.parse(String(viewRow.columns_json||'[]')) as unknown;
  const text=columns.find(column=>!column.is_virtual&&['text','longtext'].includes(column.type)&&Array.isArray(shown)&&(!shown.length||shown.includes(column.name)));
  const description=text?String(current.row[text.name]??'').slice(0,160):'';
  return {id,label:String(viewRow.label),description,childCount,version};
}
