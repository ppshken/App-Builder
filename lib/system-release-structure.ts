import {AuthError} from './auth-error';
import {applicationTable} from './application-context';
import {formulaErrors,IDENT,SQLTYPE,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {createSystemTable,deleteSystemTable,updateSystemTable} from './system-builder-metadata';
import {systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';
import {applicationEq as eq} from './system-application-access';
import {assertStructureScope,assertUnusedStructure,renameReleaseTable} from './system-release-dependencies';
import {migrateReleaseColumn,releaseRefId,type RefIdMapping} from './system-release-conversion';

const operations=['create_table','add_column','edit_virtual','drop_table','rename_table','drop_column','rename_column','convert_column','retarget_ref'] as const;
type StructureColumn=Pick<Column,'name'|'label'|'type'|'ref_table'|'virtual_expr'|'is_virtual'|'options'>;
export type StructureChange=
  | {op:'create_table';table:string;label:string;columns:StructureColumn[]}
  | {op:'add_column';table:string;column:StructureColumn}
  | {op:'edit_virtual';table:string;name:string;expression:string}
  | {op:'drop_table';table:string}
  | {op:'rename_table';table:string;new_name:string}
  | {op:'drop_column';table:string;name:string}
  | {op:'rename_column';table:string;name:string;new_name:string}
  | {op:'convert_column';table:string;name:string;type:string;options?:string;ref_table?:string}
  | {op:'retarget_ref';table:string;name:string;ref_table:string;mode:'keep_ids'|'mapping';mapping?:RefIdMapping[]};
export type StructureImpact={op:StructureChange['op'];table:string;column?:string;rows:number;changed?:number};
export const changesExistingStructure=(plan:StructureChange[])=>plan.some(change=>operations.indexOf(change.op)>2);
export const removesStructure=(plan:StructureChange[])=>plan.some(change=>change.op==='drop_table'||change.op==='drop_column');

function object(value:unknown):Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))throw new AuthError('รูปแบบรายการเปลี่ยนโครงสร้างไม่ถูกต้อง');
  return value as Record<string,unknown>;
}
function identifier(value:unknown){
  if(typeof value!=='string'||!IDENT.test(value)||value==='id')throw new AuthError('ชื่อในระบบไม่ถูกต้องหรือเป็นชื่อสงวน');
  return value;
}
function label(value:unknown,fallback:string){
  if(value===undefined||value==='')return fallback;
  if(typeof value!=='string'||!value.trim()||value.trim().length>120)throw new AuthError('ชื่อที่แสดงต้องไม่เกิน 120 ตัวอักษร');
  return value.trim();
}
function expression(value:unknown){
  if(typeof value!=='string'||!value.trim()||value.length>4000)throw new AuthError('กรุณาระบุสูตรคอลัมน์คำนวณไม่เกิน 4,000 ตัวอักษร');
  return value.trim();
}
function column(value:unknown):StructureColumn{
  const field=object(value),name=identifier(field.name);
  if(typeof field.type!=='string'||!Object.hasOwn(SQLTYPE,field.type))throw new AuthError('ชนิดคอลัมน์ไม่รองรับ');
  const virtual=field.is_virtual===true||field.is_virtual===1;
  const ref=field.type==='ref'||(['list','enumlist','enum'].includes(field.type)&&!!field.ref_table);
  if(field.options!==undefined&&field.options!==null&&(typeof field.options!=='string'||field.options.length>12000))throw new AuthError('ตัวเลือกยาวเกินขนาดที่รองรับ');
  return {name,label:label(field.label,name),type:field.type as Column['type'],ref_table:ref?identifier(field.ref_table):null,
    is_virtual:virtual?1:0,virtual_expr:virtual?expression(field.virtual_expr):null,options:typeof field.options==='string'?field.options.trim():''};
}

export function parseStructurePlan(input:unknown):StructureChange[]{
  if(!Array.isArray(input)||input.length>20)throw new AuthError('แผนโครงสร้างรองรับไม่เกิน 20 รายการ');
  return input.map(value=>{
    const change=object(value);
    const op=operations.find(candidate=>candidate===change.op);
    if(!op)throw new AuthError('คำสั่งเปลี่ยนโครงสร้างนี้ยังไม่รองรับ');
    const table=identifier(change.table);
    if(op==='edit_virtual')return {op,table,name:identifier(change.name),expression:expression(change.expression)};
    if(op==='add_column')return {op,table,column:column(change.column)};
    if(op==='drop_table')return {op,table};
    if(op==='rename_table')return {op,table,new_name:identifier(change.new_name)};
    if(op==='drop_column')return {op,table,name:identifier(change.name)};
    if(op==='rename_column')return {op,table,name:identifier(change.name),new_name:identifier(change.new_name)};
    if(op==='convert_column'){
      if(typeof change.type!=='string'||!Object.hasOwn(SQLTYPE,change.type))throw new AuthError('ชนิดข้อมูลปลายทางไม่รองรับ');
      if(change.options!==undefined&&(typeof change.options!=='string'||change.options.length>12000))throw new AuthError('ตัวเลือกยาวเกินขนาดที่รองรับ');
      return {op,table,name:identifier(change.name),type:change.type,options:change.options as string|undefined,
        ref_table:change.type==='ref'?identifier(change.ref_table):undefined};
    }
    if(op==='retarget_ref'){
      const ref_table=identifier(change.ref_table),name=identifier(change.name);
      if(change.mode==='keep_ids')return {op,table,name,ref_table,mode:change.mode};
      if(change.mode!=='mapping'||!Array.isArray(change.mapping)||!change.mapping.length||change.mapping.length>10000){
        throw new AuthError('กรุณาเลือกใช้รหัสเดิมหรือระบุรหัสปลายทางของ Ref ให้ครบ');
      }
      const mapping=change.mapping.map(value=>{
        const pair=object(value);
        return {from:releaseRefId(pair.from),to:releaseRefId(pair.to)};
      });
      if(new Set(mapping.map(pair=>pair.from)).size!==mapping.length)throw new AuthError('รายการจับคู่มีรหัสต้นทางซ้ำ');
      return {op,table,name,ref_table,mode:change.mode,mapping};
    }
    if(!Array.isArray(change.columns)||!change.columns.length||change.columns.length>20){
      throw new AuthError('ตารางใหม่ต้องมี 1–20 คอลัมน์ในรายการเดียว สามารถเพิ่มคอลัมน์ต่อได้');
    }
    return {op,table,label:label(change.label,table),columns:change.columns.map(column)};
  });
}

export async function applyStructurePlan(session:DatabaseSession,context:ManagedRuntimeContext,plan:StructureChange[],tables:string[]){
  const names=new Set(tables);
  const changed=new Map<string,Set<string>>();
  const impacts:StructureImpact[]=[];
  const appId=context.application.id;
  for(const change of plan){
    const mark=changed.get(change.table)??new Set<string>();
    changed.set(change.table,mark);
    const columns=change.op==='create_table'?change.columns:change.op==='add_column'?[change.column]:[];
    for(const field of columns){
      if(field.ref_table&&field.ref_table!==change.table&&!names.has(field.ref_table)){
        throw new AuthError('ตารางอ้างอิงต้องอยู่ในแอปนี้และสร้างก่อน · '+field.ref_table,422);
      }
      mark.add(field.name);
    }
    if(change.op==='create_table'){
      await createSystemTable(session,context,{name:change.table,label:change.label,columns:change.columns});
      names.add(change.table);
    }else if(change.op==='add_column'){
      await updateSystemTable(session,context,change.table,{op:'add_column',column:change.column});
    }else if(change.op==='edit_virtual'){
      const {columns:existing}=await systemManagedTableColumns(session,context.application.id,change.table);
      if(!existing.some(field=>field.name===change.name&&field.is_virtual))throw new AuthError('แก้สูตรได้เฉพาะคอลัมน์คำนวณเดิมที่มีอยู่',422);
      await updateSystemTable(session,context,change.table,{op:'edit_column',name:change.name,virtual_expr:change.expression});
      mark.add(change.name);
    }else{
      const {table,op}=change;
      if(!names.has(table))throw new AuthError('เปลี่ยนโครงสร้างได้เฉพาะตารางภายในที่แอปนี้เป็นเจ้าของ · '+table,403);
      await assertStructureScope(session,appId,table);
      const rows=async(column?:string)=>Number((await session.execute({kind:'countRows',table:'t_'+table,
        filters:column?[{column,operator:'ne',value:null}]:undefined})).rows[0].count);
      if(op==='rename_table'||op==='drop_table'){
        const count=await rows();
        if(op==='rename_table'){
          if(change.new_name===table)throw new AuthError('ชื่อตารางใหม่ต้องต่างจากชื่อเดิม');
          await renameReleaseTable(session,appId,table,change.new_name);
          changed.set(change.new_name,mark);
          names.add(change.new_name);
        }else{
          await assertUnusedStructure(session,appId,table);
          await deleteSystemTable(session,context,table);
        }
        changed.delete(table);
        names.delete(table);
        impacts.push({op,table,rows:count});
        continue;
      }
      const {name}=change;
      const {columns:existing}=await systemManagedTableColumns(session,appId,table);
      const source=existing.find(field=>field.name===name);
      if(!source)throw new AuthError('ไม่พบคอลัมน์ '+table+'.'+name,404);
      if(op==='drop_column'||op==='rename_column'){
        await assertUnusedStructure(session,appId,table,name);
        const count=source.is_virtual?0:await rows(op==='drop_column'?name:undefined);
        const views=applicationTable(appId,'_views');
        const filters=[eq('table_name',table),eq('inline_ref',name)];
        if(op==='drop_column'){
          await session.execute({kind:'delete',table:views,filters});
          await updateSystemTable(session,context,table,{op,name});
          mark.delete(name);
        }else{
          await updateSystemTable(session,context,table,{op,name,new_name:change.new_name});
          await session.execute({kind:'update',table:views,values:{inline_ref:change.new_name},filters});
          if(mark.delete(name))mark.add(change.new_name);
        }
        impacts.push({op,table,column:name,rows:count});
      }else{
        const refTable=change.ref_table;
        if(refTable&&!names.has(refTable))throw new AuthError('ปลายทาง Ref ต้องเป็นตารางภายในแอปที่มีอยู่แล้ว · '+refTable,422);
        if(op==='retarget_ref'&&(source.type!=='ref'||source.ref_table===refTable))throw new AuthError('กรุณาเลือกคอลัมน์ Ref และปลายทางใหม่',422);
        if(op==='convert_column'&&source.type==='ref'&&change.type==='ref'){
          throw new AuthError('เปลี่ยนปลายทาง Ref ให้ใช้คำสั่งย้ายปลายทาง Ref และเลือกวิธีจับคู่รหัส',422);
        }
        const result=await migrateReleaseColumn(session,appId,table,source,op==='retarget_ref'?
          {type:'ref',refTable,mapping:change.mapping}:{type:change.type,options:change.options,refTable});
        impacts.push({op,table,column:name,...result});
      }
    }
  }
  const schema:Record<string,Column[]>=Object.create(null);
  if(plan.some(change=>change.op==='edit_virtual'||(change.op==='create_table'?change.columns:change.op==='add_column'?[change.column]:[]).some(field=>field.is_virtual))){
    for(const name of names)schema[name]=(await systemManagedTableColumns(session,context.application.id,name)).columns;
  }
  for(const [table,fields] of changed){
    if(!schema[table])continue;
    const issue=Object.entries(formulaErrors(schema[table],schema,table)).find(([key])=>fields.has(key.split('.')[0]));
    if(issue)throw new AuthError(table+' · '+issue[0].split('.')[0]+' — '+issue[1],422);
  }
  return {tables:[...names],impacts};
}
