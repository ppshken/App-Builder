import {randomUUID} from 'node:crypto';
import {tableAccess} from './access';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT,type Column} from './columns';
import {customNodes} from './custom-page';
import type {DatabaseSession} from './database-core';
import {listCardReferences,remapListCard,validateListCard,validateListCardActions,type ListCardTemplate} from './list-card';
import {applicationEq as eq} from './system-application-access';
import {importLegacySystemConfig} from './system-legacy-config';
import {systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';

const libraryColumn='list_card_templates_json';
const describe=(layout:ListCardTemplate['layout'],columns:Column[])=>listCardReferences(layout).map(name=>{
  const column=columns.find(item=>item.name===name);
  return {name,label:column?.label||'รหัสแถว',type:column?.type||'number'};
});

export async function systemListCardLibrary(session:DatabaseSession,appId:string,write=false){
  const table=applicationTable(appId,'_app_settings'),filters=[eq('id',1)];
  const read=async(lock=false)=>{
    const {rows:[row]}=await session.execute({kind:'select',table,columns:[libraryColumn],filters,limit:1,lock:lock?'update':undefined});
    if(!row)throw new AuthError('ไม่พบการตั้งค่าแอป',404);
    const parsed:unknown=JSON.parse(String(row[libraryColumn]||'[]'));
    if(!Array.isArray(parsed))throw new AuthError('คลังแม่แบบรายการไม่ถูกต้อง',409);
    return parsed as ListCardTemplate[];
  };
  const save=async(items:ListCardTemplate[],checkLimits=true)=>{
    const json=JSON.stringify(items);
    if(checkLimits&&(items.length>20||Buffer.byteLength(json)>300000))throw new AuthError('เก็บแม่แบบได้สูงสุด 20 แบบ และขนาดรวมไม่เกิน 300 KB');
    await session.execute({kind:'update',table,filters,values:{[libraryColumn]:json}});
  };
  await importLegacySystemConfig(session,appId,'list-card-templates',async legacy=>{
    const items=await read(true);
    for(const entry of legacy){
      const id=String(entry.id??entry.name??''),name=String(entry.name??'').trim();
      if(!id||!name)throw new AuthError('แม่แบบรายการเดิมไม่มีชื่อหรือรหัส',409);
      if(items.some(item=>item.id===id))continue;
      let columns=entry.columns as ListCardTemplate['columns'];
      let layout=entry.layout as ListCardTemplate['layout'];
      if(!Array.isArray(columns)){
        if(typeof entry.table_name!=='string'||!IDENT.test(entry.table_name))throw new AuthError('แม่แบบรายการเดิมไม่มีตารางต้นทาง',409);
        const source=await systemManagedTableColumns(session,appId,entry.table_name);
        layout=validateListCard(layout,source.columns);
        columns=describe(layout,source.columns);
      }
      if(!Array.isArray(layout?.children))throw new AuthError('โครงสร้างแม่แบบรายการเดิมไม่ถูกต้อง',409);
      items.push({id,name,columns,layout,created_at:Number(entry.created_at)||Date.now()});
    }
    await save(items,false);
  });
  return {items:await read(write),save};
}

export async function useSystemListCard(
  session:DatabaseSession,context:ManagedRuntimeContext,body:Record<string,unknown>,
){
  const table=body.table_name,appId=context.application.id;
  if(typeof table!=='string'||!IDENT.test(table))throw new AuthError('กรุณาเลือกตาราง');
  if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูตารางนี้',403);
  const {columns}=await systemManagedTableColumns(session,appId,table);
  if(body.op!=='save'&&body.op!=='apply')throw new AuthError('คำสั่งแม่แบบไม่ถูกต้อง');
  const {items,save}=await systemListCardLibrary(session,appId,body.op==='save');

  if(body.op==='save'){
    const name=typeof body.name==='string'?body.name.trim():'';
    if(!name||name.length>80)throw new AuthError('ชื่อแม่แบบต้องมี 1–80 ตัวอักษร');
    if(items.some(item=>item.name.toLowerCase()===name.toLowerCase()))throw new AuthError('ชื่อแม่แบบซ้ำ กรุณาตั้งชื่อใหม่',409);
    const layout=validateListCard(body.layout,columns);
    const actionNames=[...new Set(customNodes(layout.children).map(node=>node.action).filter((action):action is string=>!!action))];
    const actions=actionNames.length?(await session.execute({kind:'select',table:applicationTable(appId,'_actions'),
      columns:['name','table_name'],filters:[eq('table_name',table),{column:'name',operator:'in',values:actionNames}],limit:actionNames.length})).rows.map(row=>({name:String(row.name),table_name:String(row.table_name)})):[];
    validateListCardActions(layout,actions,table);
    const item:ListCardTemplate={id:randomUUID(),name,layout,columns:describe(layout,columns),created_at:Date.now()};
    await save([...items,item]);
    return item;
  }

  const item=items.find(template=>template.id===body.id);
  if(!item)throw new AuthError('ไม่พบแม่แบบในแอปนี้',404);
  if(!body.mapping||typeof body.mapping!=='object'||Array.isArray(body.mapping))throw new AuthError('กรุณาจับคู่คอลัมน์');
  const mapping:Record<string,string>=Object.create(null);
  for(const column of item.columns){
    const name=(body.mapping as Record<string,unknown>)[column.name];
    if(typeof name!=='string'||(name!=='id'&&!columns.some(col=>col.name===name)))throw new AuthError('กรุณาจับคู่คอลัมน์ '+column.label);
    mapping[column.name]=name;
  }
  const layout=remapListCard(item.layout,mapping);
  const actions=customNodes(layout.children).filter(node=>node.action);
  for(const node of actions)delete node.action;
  validateListCard(layout,columns);
  return {layout,warnings:actions.length?['กรุณาเลือก Action ของตารางปลายทางใหม่']:[]};
}
