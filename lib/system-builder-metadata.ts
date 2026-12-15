import {createHash} from 'node:crypto';
import {tableAccess} from './access';
import {ACTION_KINDS,actionPermission,type ActionKind} from './action-config';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT,SQLTYPE,assertNoVirtualFormulaCycle,normalizeMaxLength,type Column} from './columns';
import type {DatabaseFilter,DatabaseSession} from './database-core';
import {parseExpression} from './expression';
import {createManagedSchemaInSession} from './managed-schema';
import {applicationEq as eq} from './system-application-access';
import {hydrateSystemColumn,systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';
import {enqueueSystemManualWorkflow} from './system-automation-engine';
import {assertUniqueColumn} from './unique';
import {NOTIFY_CHANNELS,webhookUrl,type NotifyChannel,type Workflow} from './workflow-config';
import {systemViewExpressions} from './system-view-expressions';
import type {AppView} from './views';

const VIEW_KINDS=new Set(['table','list','form','detail','deck','card','calendar','chart','map','dashboard','custom','kanban','gallery','timeline','pivot']);
const VIEW_POSITIONS=new Set(['primary','menu','ref','inline']);

function requireBuilder(context:ManagedRuntimeContext){
  if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่จัดการโครงสร้างได้',403);
}

function parseFormula(source:unknown,label:string,allowEmpty=true){
  const text=typeof source==='string'?source.trim():'';
  if(!text){
    if(allowEmpty)return '';
    throw new AuthError('กรุณากรอกสูตรสำหรับ '+label,400);
  }
  try{parseExpression(text);}
  catch(error){throw new AuthError('สูตร '+label+' ไม่ถูกต้อง: '+(error as Error).message,400);}
  return text;
}

export async function listSystemTables(session:DatabaseSession,context:ManagedRuntimeContext){
  const ownedTables=(await session.execute({
    kind:'select',table:'_tables',
    columns:['name','label','owner_app_id','source_kind','create_if','create_error'],
    filters:[eq('owner_app_id',context.application.id)],
    order:[{column:'label'},{column:'name'}],
    limit:200,
  })).rows;
  const shareRows=(await session.execute({
    kind:'select',table:'_table_shares',
    columns:['table_name'],
    filters:[eq('target_app_id',context.application.id)],
    limit:200,
  })).rows;
  const datasetRows=(await session.execute({
    kind:'select',table:'_application_datasets',
    columns:['table_name'],
    filters:[eq('app_id',context.application.id),eq('can_read',1)],
    limit:200,
  })).rows;
  const seenTables=new Set(ownedTables.map(t=>String(t.name)));
  const allEntries:[Record<string,unknown>,boolean][]=ownedTables.map(t=>[t,false]);
  for(const s of [...shareRows,...datasetRows]){
    const sName=String(s.table_name);
    if(seenTables.has(sName))continue;
    seenTables.add(sName);
    const sharedDef=(await session.execute({
      kind:'select',table:'_tables',
      columns:['name','label','owner_app_id','source_kind','create_if','create_error'],
      filters:[eq('name',sName)],limit:1,
    })).rows[0];
    if(sharedDef)allEntries.push([sharedDef,true]);
  }
  const appRows=(await session.execute({kind:'select',table:'_applications',columns:['id','label'],limit:200})).rows;
  const appLabels=new Map(appRows.map(a=>[String(a.id),String(a.label)]));
  const colNames=(await session.execute({kind:'columnNames',table:'_columns'})).rows.map(r=>String(r.name));
  const result=[];
  for(const [table,shared] of allEntries){
    const name=String(table.name);
    if(!tableAccess(context.access,name).read)continue;
    const rawColumns=(await session.execute({
      kind:'select',table:'_columns',columns:colNames,
      filters:[eq('table_name',name)],
      order:[{column:'pos'},{column:'id'}],
      limit:200,
    })).rows;
    let columns=rawColumns.map(hydrateSystemColumn) as unknown as Record<string,unknown>[];
    let effectiveLabel=String(table.label??name);
    if(shared){
      const overlayRow=(await session.execute({
        kind:'select',table:applicationTable(context.application.id,'_table_overlays'),
        columns:['config_json'],filters:[eq('table_name',name)],limit:1,
      })).rows[0];
      if(overlayRow?.config_json){
        try{
          const ov=JSON.parse(String(overlayRow.config_json)) as {label?:string;overrides?:Record<string,Record<string,unknown>>;virtuals?:Record<string,unknown>[]};
          if(typeof ov.label==='string'&&ov.label.trim())effectiveLabel=ov.label.trim();
          const localVirtuals=Array.isArray(ov.virtuals)?ov.virtuals:[];
          const localNames=new Set(localVirtuals.map(v=>String(v.name||'')));
          const overrides=ov.overrides||{};
          const baseCols=columns
            .filter(c=>!c.is_virtual||!localNames.has(String(c.name)))
            .map(c=>c.is_virtual?{...c,source_virtual:true}:{...c,...(overrides[String(c.id)]||{})});
          columns=[...baseCols,...localVirtuals];
        }catch{/* ignore malformed overlay */}
      }else{
        columns=columns.map(c=>c.is_virtual?{...c,source_virtual:true}:c);
      }
    }
    const ownerAppId=String(table.owner_app_id);
    result.push({
      name,
      label:effectiveLabel,
      owner_app_id:ownerAppId,
      source_kind:String(table.source_kind??'INTERNAL_DATABASE'),
      create_if:String(table.create_if??''),
      create_error:String(table.create_error??''),
      shared,
      ...(shared?{overlay_configured:true,source_app:appLabels.get(ownerAppId)||ownerAppId,schema_stale:false}:{}),
      columns,
      related:[] as {table:string;column:string;label:string;required:boolean;list_limit:number}[],
    });
  }
  const byName=new Map(result.map(t=>[t.name,t]));
  for(const child of result){
    for(const c of child.columns){
      if(String(c.type)==='ref'&&typeof c.ref_table==='string'&&c.ref_table){
        const parent=byName.get(c.ref_table);
        if(parent){
          const rawLimit=Number(c.list_limit);
          parent.related.push({
            table:child.name,
            column:String(c.name),
            label:`${child.label} · ${String(c.label||c.name)}`,
            required:Boolean(Number(c.related_required??0)),
            list_limit:c.list_limit!==null&&c.list_limit!==undefined&&Number.isFinite(rawLimit)?rawLimit:5,
          });
        }
      }
    }
  }
  return result;
}

export async function createSystemTable(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>){
  requireBuilder(context);
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'&&input.label.trim()?input.label.trim():name;
  if(!IDENT.test(name))throw new AuthError('ชื่อตารางในระบบไม่ถูกต้อง');
  if(label.length>120)throw new AuthError('ชื่อที่แสดงของตารางยาวเกิน 120 ตัวอักษร');
  const rawCols=input.columns;
  if(!Array.isArray(rawCols)||!rawCols.length||rawCols.length>100)throw new AuthError('กรุณาระบุคอลัมน์อย่างน้อย 1 คอลัมน์ (ไม่เกิน 100 คอลัมน์)');

  const existing=(await session.execute({kind:'select',table:'_tables',columns:['name'],filters:[eq('name',name)],limit:1})).rows;
  if(existing.length)throw new AuthError('มีตารางชื่อนี้แล้ว กรุณาใช้ชื่อในระบบอื่น',409);

  const normalized:Column[]=[];
  const seen=new Set<string>();
  const refTargets=new Set<string>();
  for(const raw of rawCols){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new AuthError('รูปแบบคอลัมน์ไม่ถูกต้อง');
    const item=raw as Record<string,unknown>;
    const colName=typeof item.name==='string'?item.name.trim():'';
    const colLabel=typeof item.label==='string'&&item.label.trim()?item.label.trim():colName;
    const colType=typeof item.type==='string'?item.type:'';
    if(!IDENT.test(colName)||seen.has(colName))throw new AuthError('ชื่อคอลัมน์ไม่ถูกต้องหรือซ้ำ: '+colName);
    if(!Object.hasOwn(SQLTYPE,colType))throw new AuthError('ชนิดคอลัมน์ไม่รองรับ: '+colType);
    seen.add(colName);
    const refTable=typeof item.ref_table==='string'&&item.ref_table.trim()?item.ref_table.trim():null;
    if(colType==='ref'){
      if(!refTable||!IDENT.test(refTable))throw new AuthError('คอลัมน์ Ref ต้องระบุตารางอ้างอิง');
      if(refTable!==name)refTargets.add(refTable);
    }else if(colType==='list'&&refTable){
      if(!IDENT.test(refTable))throw new AuthError('ตารางอ้างอิงของ List ไม่ถูกต้อง');
      if(refTable!==name)refTargets.add(refTable);
    }
    const column:Column={
      name:colName,
      label:colLabel,
      type:colType as Column['type'],
      ref_table:refTable,
      required:item.required?1:0,
      options:typeof item.options==='string'?item.options:'',
      is_virtual:item.is_virtual?1:0,
      is_key:item.is_key?1:0,
      is_label:item.is_label?1:0,
      is_editable:item.is_editable===false||item.is_editable===0?0:1,
      is_unique:item.is_unique?1:0,
      is_part_of:item.is_part_of?1:0,
      related_required:item.related_required?1:0,
      ref_delete_cascade:item.ref_delete_cascade?1:0,
      default_expr:parseFormula(item.default_expr,'default_expr '+colName)||null,
      virtual_expr:parseFormula(item.virtual_expr,'virtual_expr '+colName)||null,
      show_if:parseFormula(item.show_if,'show_if '+colName)||null,
      valid_if:parseFormula(item.valid_if,'valid_if '+colName)||null,
      required_if:parseFormula(item.required_if,'required_if '+colName)||null,
      editable_if:parseFormula(item.editable_if,'editable_if '+colName)||null,
      invalid_value_error:typeof item.invalid_value_error==='string'?item.invalid_value_error.trim()||null:null,
      part_show_if:parseFormula(item.part_show_if,'part_show_if '+colName)||null,
      part_add_if:parseFormula(item.part_add_if,'part_add_if '+colName)||null,
      part_valid_if:parseFormula(item.part_valid_if,'part_valid_if '+colName)||null,
      part_invalid_value_error:typeof item.part_invalid_value_error==='string'?item.part_invalid_value_error.trim()||null:null,
      max_length:normalizeMaxLength(colType,item.max_length),
      input_mode:typeof item.input_mode==='string'&&['button','dropdown','chips','segmented','stack'].includes(item.input_mode)?(item.input_mode as Column['input_mode']):null,
      button_limit:item.button_limit!=null&&Number.isInteger(Number(item.button_limit))&&Number(item.button_limit)>=1&&Number(item.button_limit)<=20?Number(item.button_limit):null,
      ref_allow_add:item.ref_allow_add?1:0,
      image_path:typeof item.image_path==='string'&&item.image_path.trim()?item.image_path.trim():null,
      file_path:typeof item.file_path==='string'&&item.file_path.trim()?item.file_path.trim():null,
      auto_number:item.auto_number&&typeof item.auto_number==='object'?item.auto_number as Column['auto_number']:null,
    };
    try{assertUniqueColumn(column);}catch(error){throw new AuthError((error as Error).message,400);}
    normalized.push(column);
  }

  for(const target of refTargets){
    const targetRow=(await session.execute({
      kind:'select',table:'_tables',columns:['name','owner_app_id'],filters:[eq('name',target)],limit:1,
    })).rows[0];
    if(!targetRow||String(targetRow.owner_app_id)!==context.application.id){
      throw new AuthError('ไม่พบตารางอ้างอิง '+target+' ในแอปนี้',400);
    }
  }

  const loadPeerCols=async(otherTable:string)=>{
    try{return (await systemManagedTableColumns(session,context.application.id,otherTable)).columns;}
    catch{return [];}
  };
  try{await assertNoVirtualFormulaCycle(name,normalized,loadPeerCols);}
  catch(error){throw new AuthError((error as Error).message,400);}

  await createManagedSchemaInSession(session,[{name,columns:normalized}],[...refTargets]);
  await session.execute({
    kind:'insert',table:'_tables',
    values:{name,label,owner_app_id:context.application.id,source_kind:'INTERNAL_DATABASE',create_if:'',create_error:''},
  });
  for(const [pos,col] of normalized.entries()){
    await session.execute({
      kind:'insert',table:'_columns',
      values:{
        table_name:name,name:col.name,label:col.label,type:col.type,ref_table:col.ref_table??null,
        required:col.required?1:0,pos,options:col.options??'',is_virtual:col.is_virtual?1:0,
        is_key:col.is_key?1:0,is_label:col.is_label?1:0,is_editable:col.is_editable===0?0:1,
        is_unique:col.is_unique?1:0,is_part_of:col.is_part_of?1:0,related_required:col.related_required?1:0,
        ref_delete_cascade:col.ref_delete_cascade?1:0,
        default_expr:col.default_expr??'',virtual_expr:col.virtual_expr??'',
        show_if:col.show_if??'',valid_if:col.valid_if??'',required_if:col.required_if??'',editable_if:col.editable_if??'',
        invalid_value_error:col.invalid_value_error??'',
        part_show_if:col.part_show_if??'',part_add_if:col.part_add_if??'',part_valid_if:col.part_valid_if??'',
        part_invalid_value_error:col.part_invalid_value_error??'',
        max_length:col.max_length??null,
        input_mode:col.input_mode??null,
        button_limit:col.button_limit??null,
        ref_allow_add:col.ref_allow_add?1:0,
        image_path:col.image_path??null,
        file_path:col.file_path??null,
        auto_number_json:col.auto_number?JSON.stringify(col.auto_number):null,
      },
    });
  }

  const viewsTable=applicationTable(context.application.id,'_views');
  const viewCols=new Set((await session.execute({kind:'columnNames',table:viewsTable})).rows.map(r=>String(r.name)));
  const existingViews=(await session.execute({kind:'select',table:viewsTable,columns:['pos'],order:[{column:'pos',descending:true}],limit:1})).rows;
  const nextPos=Number(existingViews[0]?.pos??0)+1;
  const physicalNames=normalized.filter(col=>!col.is_virtual).map(col=>col.name);
  const tableView=name+'_view',detailView=name+'_detail',formView=name+'_form';
  const sysFlag=(v:number):Record<string,number>=>viewCols.has('system_generated')?{system_generated:v}:{};
  await session.execute({
    kind:'insert',table:viewsTable,
    values:{name:tableView,label,table_name:name,kind:'table',position:'primary',pos:nextPos,columns_json:JSON.stringify(physicalNames),sort_column:'id',sort_dir:'desc',...sysFlag(0)},
  });
  await session.execute({
    kind:'insert',table:viewsTable,
    values:{name:detailView,label:label+' · รายละเอียด',table_name:name,kind:'detail',position:'ref',pos:nextPos+1,columns_json:'[]',sort_column:'id',sort_dir:'desc',...sysFlag(1)},
  });
  await session.execute({
    kind:'insert',table:viewsTable,
    values:{name:formView,label:label+' · ฟอร์ม',table_name:name,kind:'form',position:'ref',pos:nextPos+2,columns_json:'[]',sort_column:'id',sort_dir:'desc',...sysFlag(1)},
  });
  await ensureSystemInlineViews(session,context.application.id,name,label,normalized);
  await session.execute({kind:'installSystemHooks'});
  return {ok:true,name,label,views:[tableView,detailView,formView]};
}

async function ensureSystemInlineViews(
  session:DatabaseSession,
  appId:string,
  tableName:string,
  tableLabel:string,
  columns:Array<{name:string;label:string;type:string;is_virtual?:number|boolean}>,
){
  const viewsTable=applicationTable(appId,'_views');
  const viewCols=new Set((await session.execute({kind:'columnNames',table:viewsTable})).rows.map(r=>String(r.name)));
  if(!viewCols.has('inline_ref'))return;
  const refCols=columns.filter(c=>c.type==='ref'&&!c.is_virtual);
  if(!refCols.length)return;
  const allViews=(await session.execute({
    kind:'select',table:viewsTable,columns:['name','table_name','position','inline_ref'],limit:500,
  })).rows;
  const usedNames=new Set(allViews.map(v=>String(v.name)));
  for(const c of refCols){
    const exists=allViews.some(v=>String(v.table_name)===tableName&&String(v.position)==='inline'&&String(v.inline_ref)===c.name);
    if(exists)continue;
    let i=1;
    while(usedNames.has(`view_${i}`))i++;
    const viewName=`view_${i}`;
    usedNames.add(viewName);
    await session.execute({
      kind:'insert',table:viewsTable,
      values:{
        name:viewName,
        label:`${tableLabel} · Inline (${c.label})`,
        table_name:tableName,
        kind:'list',
        position:'inline',
        pos:i,
        inline_ref:c.name,
        columns_json:'[]',
        sort_column:'id',
        sort_dir:'asc',
        display_json:JSON.stringify({image_column:'',summary_columns:[],list_buttons:'none'}),
      },
    });
  }
}

export async function updateSystemTable(session:DatabaseSession,context:ManagedRuntimeContext,tableName:string,input:Record<string,unknown>){
  requireBuilder(context);
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางไม่ถูกต้อง');
  const tableRow=(await session.execute({
    kind:'select',table:'_tables',columns:['name','label','owner_app_id','source_kind'],
    filters:[eq('name',tableName)],limit:1,
  })).rows[0];
  if(!tableRow||String(tableRow.owner_app_id)!==context.application.id)throw new AuthError('ไม่พบตาราง',404);
  if(String(tableRow.source_kind||'INTERNAL_DATABASE')!=='INTERNAL_DATABASE')throw new AuthError('แก้ไขโครงสร้างได้เฉพาะตารางภายใน',409);

  const op=typeof input.op==='string'?input.op:'';
  if(op==='label'){
    const label=typeof input.label==='string'?input.label.trim():'';
    if(!label||label.length>120)throw new AuthError('กรุณาใส่ชื่อตารางไม่เกิน 120 ตัวอักษร');
    await session.execute({kind:'update',table:'_tables',values:{label},filters:[eq('name',tableName)]});
    return {ok:true,name:tableName,label};
  }
  if(op==='create_guard'){
    const create_if=parseFormula(input.create_if,'create_if');
    const create_error=typeof input.create_error==='string'?input.create_error.trim().slice(0,300):'';
    const values:Record<string,string>={create_if,create_error};
    if(input.label!==undefined){
      if(typeof input.label!=='string'||!input.label.trim()||input.label.length>120)throw new AuthError('กรุณาระบุชื่อตารางไม่เกิน 120 ตัวอักษร');
      values.label=input.label.trim();
    }
    await session.execute({kind:'update',table:'_tables',values,filters:[eq('name',tableName)]});
    return {ok:true,name:tableName};
  }
  if(op==='add_column'){
    const raw=input.column;
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new AuthError('รูปแบบคอลัมน์ไม่ถูกต้อง');
    const item=raw as Record<string,unknown>;
    const colName=typeof item.name==='string'?item.name.trim():'';
    const colLabel=typeof item.label==='string'&&item.label.trim()?item.label.trim():colName;
    const colType=typeof item.type==='string'?item.type:'';
    if(!IDENT.test(colName))throw new AuthError('ชื่อคอลัมน์ไม่ถูกต้อง: '+colName);
    if(!Object.hasOwn(SQLTYPE,colType))throw new AuthError('ชนิดคอลัมน์ไม่รองรับ: '+colType);
    const {columns:existingCols}=await systemManagedTableColumns(session,context.application.id,tableName);
    if(existingCols.length>=100)throw new AuthError('ตารางมีคอลัมน์ครบ 100 คอลัมน์แล้ว');
    if(existingCols.some(col=>col.name===colName))throw new AuthError('มีคอลัมน์ชื่อนี้แล้ว: '+colName,409);

    const refTable=typeof item.ref_table==='string'&&item.ref_table.trim()?item.ref_table.trim():null;
    if(colType==='ref'||(colType==='list'&&refTable)){
      if(!refTable||!IDENT.test(refTable))throw new AuthError('กรุณาระบุตารางอ้างอิงที่ถูกต้อง');
      if(refTable!==tableName){
        const refRow=(await session.execute({
          kind:'select',table:'_tables',columns:['name','owner_app_id'],filters:[eq('name',refTable)],limit:1,
        })).rows[0];
        if(!refRow||String(refRow.owner_app_id)!==context.application.id)throw new AuthError('ไม่พบตารางอ้างอิง '+refTable+' ในแอปนี้');
      }
    }
    const column:Column={
      name:colName,label:colLabel,type:colType as Column['type'],ref_table:refTable,
      required:item.required?1:0,options:typeof item.options==='string'?item.options:'',
      is_virtual:item.is_virtual?1:0,is_key:0,is_label:item.is_label?1:0,
      is_editable:item.is_editable===false||item.is_editable===0?0:1,
      is_unique:item.is_unique?1:0,is_part_of:item.is_part_of?1:0,
      related_required:item.related_required?1:0,ref_delete_cascade:item.ref_delete_cascade?1:0,
      default_expr:parseFormula(item.default_expr,'default_expr '+colName)||null,
      virtual_expr:parseFormula(item.virtual_expr,'virtual_expr '+colName)||null,
      show_if:parseFormula(item.show_if,'show_if '+colName)||null,
      valid_if:parseFormula(item.valid_if,'valid_if '+colName)||null,
      required_if:parseFormula(item.required_if,'required_if '+colName)||null,
      editable_if:parseFormula(item.editable_if,'editable_if '+colName)||null,
      invalid_value_error:typeof item.invalid_value_error==='string'?item.invalid_value_error.trim()||null:null,
      part_show_if:parseFormula(item.part_show_if,'part_show_if '+colName)||null,
      part_add_if:parseFormula(item.part_add_if,'part_add_if '+colName)||null,
      part_valid_if:parseFormula(item.part_valid_if,'part_valid_if '+colName)||null,
      part_invalid_value_error:typeof item.part_invalid_value_error==='string'?item.part_invalid_value_error.trim()||null:null,
      max_length:normalizeMaxLength(colType,item.max_length),
      input_mode:typeof item.input_mode==='string'&&['button','dropdown','chips','segmented','stack'].includes(item.input_mode)?(item.input_mode as Column['input_mode']):null,
      button_limit:item.button_limit!=null&&Number.isInteger(Number(item.button_limit))&&Number(item.button_limit)>=1&&Number(item.button_limit)<=20?Number(item.button_limit):null,
      ref_allow_add:item.ref_allow_add?1:0,
      image_path:typeof item.image_path==='string'&&item.image_path.trim()?item.image_path.trim():null,
      file_path:typeof item.file_path==='string'&&item.file_path.trim()?item.file_path.trim():null,
      auto_number:item.auto_number&&typeof item.auto_number==='object'?item.auto_number as Column['auto_number']:null,
    };
    try{assertUniqueColumn(column);}catch(error){throw new AuthError((error as Error).message,400);}
    if(column.is_virtual&&column.virtual_expr){
      const loadPeerCols=async(otherTable:string)=>{
        try{return (await systemManagedTableColumns(session,context.application.id,otherTable)).columns;}
        catch{return [];}
      };
      try{await assertNoVirtualFormulaCycle(tableName,[...existingCols,column],loadPeerCols);}
      catch(error){throw new AuthError((error as Error).message,400);}
    }

    if(!column.is_virtual){
      const native=SQLTYPE[column.type];
      const physicalType=native==='REAL'?'real':native==='INTEGER'?['ref','user'].includes(column.type)?'bigint':'integer':'text';
      await session.execute({kind:'migrationLock'});
      await session.execute({kind:'addColumn',table:'t_'+tableName,column:{name:column.name,type:physicalType,nullable:true,
        ...(column.type==='ref'&&column.ref_table?{refTable:'t_'+column.ref_table}:{})}});
      const idxName=(kind:string)=>'_managed_'+createHash('sha256').update(JSON.stringify([tableName,column.name,kind])).digest('hex').slice(0,24);
      if(column.type==='ref'){
        await session.execute({kind:'createIndex',table:'t_'+tableName,name:idxName('ref'),columns:[column.name]});
      }
      if(column.is_unique){
        await session.execute({kind:'createIndex',table:'t_'+tableName,name:idxName('unique'),columns:[column.name],unique:true,nonBlankColumn:column.name});
      }
    }
    await session.execute({
      kind:'insert',table:'_columns',
      values:{
        table_name:tableName,name:column.name,label:column.label,type:column.type,ref_table:column.ref_table??null,
        required:column.required?1:0,pos:existingCols.length,options:column.options??'',is_virtual:column.is_virtual?1:0,
        is_key:0,is_label:column.is_label?1:0,is_editable:column.is_editable===0?0:1,
        is_unique:column.is_unique?1:0,is_part_of:column.is_part_of?1:0,related_required:column.related_required?1:0,
        ref_delete_cascade:column.ref_delete_cascade?1:0,
        default_expr:column.default_expr??'',virtual_expr:column.virtual_expr??'',
        show_if:column.show_if??'',valid_if:column.valid_if??'',required_if:column.required_if??'',editable_if:column.editable_if??'',
        invalid_value_error:column.invalid_value_error??'',
        part_show_if:column.part_show_if??'',part_add_if:column.part_add_if??'',part_valid_if:column.part_valid_if??'',
        part_invalid_value_error:column.part_invalid_value_error??'',
        max_length:column.max_length??null,
        input_mode:column.input_mode??null,
        button_limit:column.button_limit??null,
        ref_allow_add:column.ref_allow_add?1:0,
        image_path:column.image_path??null,
        file_path:column.file_path??null,
        auto_number_json:column.auto_number?JSON.stringify(column.auto_number):null,
      },
    });
    if(column.type==='ref'&&!column.is_virtual){
      await ensureSystemInlineViews(session,context.application.id,tableName,String(tableRow.label??tableName),[column]);
    }
    await session.execute({kind:'installSystemHooks'});
    return {ok:true,table:tableName,column:column.name};
  }
  if(op==='edit_column'){
    const colName=typeof input.name==='string'?input.name.trim():'';
    const {columns:existingCols}=await systemManagedTableColumns(session,context.application.id,tableName);
    const found=existingCols.find(col=>col.name===colName);
    if(!found)throw new AuthError('ไม่พบคอลัมน์',404);
    if(input.type!==undefined&&input.type!==found.type&&!found.is_virtual)throw new AuthError('ยังไม่รองรับการแปลงชนิดข้อมูลคอลัมน์เดิมในโหมดนี้',409);
    const colTableFields=new Set((await session.execute({kind:'columnNames',table:'_columns'})).rows.map(r=>String(r.name)));
    const rawValues:Record<string,string|number|null>={
      label:typeof input.label==='string'&&input.label.trim()?input.label.trim():found.label,
      ...(found.is_virtual&&typeof input.type==='string'&&Object.hasOwn(SQLTYPE,input.type)?{type:input.type}:{}),
      required:input.required!==undefined?(input.required?1:0):(found.required?1:0),
      options:input.options!==undefined&&typeof input.options==='string'?input.options:(found.options??''),
      is_editable:input.is_editable!==undefined?(input.is_editable?1:0):(found.is_editable===0?0:1),
      is_key:input.is_key!==undefined?(input.is_key?1:0):(found.is_key?1:0),
      is_label:input.is_label!==undefined?(input.is_label?1:0):(found.is_label?1:0),
      is_unique:input.is_unique!==undefined?(input.is_unique?1:0):(found.is_unique?1:0),
      is_part_of:input.is_part_of!==undefined?(input.is_part_of?1:0):(found.is_part_of?1:0),
      related_required:input.related_required!==undefined?(input.related_required?1:0):(found.related_required?1:0),
      ref_delete_cascade:input.ref_delete_cascade!==undefined?(input.ref_delete_cascade?1:0):(found.ref_delete_cascade?1:0),
      default_expr:input.default_expr!==undefined?parseFormula(input.default_expr,'default_expr '+colName):(found.default_expr??''),
      virtual_expr:input.virtual_expr!==undefined?parseFormula(input.virtual_expr,'virtual_expr '+colName):(found.virtual_expr??''),
      show_if:input.show_if!==undefined?parseFormula(input.show_if,'show_if '+colName):(found.show_if??''),
      valid_if:input.valid_if!==undefined?parseFormula(input.valid_if,'valid_if '+colName):(found.valid_if??''),
      required_if:input.required_if!==undefined?parseFormula(input.required_if,'required_if '+colName):(found.required_if??''),
      editable_if:input.editable_if!==undefined?parseFormula(input.editable_if,'editable_if '+colName):(found.editable_if??''),
      invalid_value_error:input.invalid_value_error!==undefined&&typeof input.invalid_value_error==='string'?input.invalid_value_error.trim():(found.invalid_value_error??''),
      part_show_if:input.part_show_if!==undefined?parseFormula(input.part_show_if,'part_show_if '+colName):(found.part_show_if??''),
      part_add_if:input.part_add_if!==undefined?parseFormula(input.part_add_if,'part_add_if '+colName):(found.part_add_if??''),
      part_valid_if:input.part_valid_if!==undefined?parseFormula(input.part_valid_if,'part_valid_if '+colName):(found.part_valid_if??''),
      part_invalid_value_error:input.part_invalid_value_error!==undefined&&typeof input.part_invalid_value_error==='string'?input.part_invalid_value_error.trim():(found.part_invalid_value_error??''),
      max_length:input.max_length!==undefined?normalizeMaxLength(found.type,input.max_length):(found.max_length??null),
      ...(input.input_mode!==undefined?{input_mode:typeof input.input_mode==='string'&&['button','dropdown','chips','segmented','stack'].includes(input.input_mode)?input.input_mode:null}:{}),
      ...(input.button_limit!==undefined?{button_limit:input.button_limit!==null&&input.button_limit!==''&&Number.isInteger(Number(input.button_limit))&&Number(input.button_limit)>=1&&Number(input.button_limit)<=20?Number(input.button_limit):null}:{}),
      ...(input.ref_allow_add!==undefined?{ref_allow_add:input.ref_allow_add?1:0}:{}),
      ...(input.image_path!==undefined?{image_path:typeof input.image_path==='string'&&input.image_path.trim()?input.image_path.trim():null}:{}),
      ...(input.file_path!==undefined?{file_path:typeof input.file_path==='string'&&input.file_path.trim()?input.file_path.trim():null}:{}),
      ...(input.list_limit!==undefined?{list_limit:[0,5,10,20].includes(Number(input.list_limit))?Number(input.list_limit):5}:{}),
      ...(input.gps_auto!==undefined?{gps_auto:input.gps_auto?1:0}:{}),
      ...(input.scan_enabled!==undefined?{scan_enabled:input.scan_enabled?1:0}:{}),
      ...(input.decimal_places!==undefined?{decimal_places:Number(input.decimal_places)||0}:{}),
      ...(input.decimal_separator!==undefined?{decimal_separator:input.decimal_separator?1:0}:{}),
      ...(typeof input.boolean_true_label==='string'?{boolean_true_label:input.boolean_true_label}:{}),
      ...(typeof input.boolean_false_label==='string'?{boolean_false_label:input.boolean_false_label}:{}),
      ...(input.reset_on_edit!==undefined?{reset_on_edit:input.reset_on_edit?1:0}:{}),
      ...(Array.isArray(input.reset_columns)?{reset_columns_json:JSON.stringify(input.reset_columns)}:{}),
      ...(input.auto_number!==undefined?{auto_number_json:input.auto_number?JSON.stringify(input.auto_number):null}:{}),
    };
    const values=Object.fromEntries(Object.entries(rawValues).filter(([k])=>colTableFields.has(k)));
    if(found.is_virtual&&typeof rawValues.virtual_expr==='string'&&rawValues.virtual_expr.trim()){
      const candidateCols=existingCols.map(c=>c.name===colName?{...c,virtual_expr:String(rawValues.virtual_expr)}:c);
      const loadPeerCols=async(otherTable:string)=>{
        try{return (await systemManagedTableColumns(session,context.application.id,otherTable)).columns;}
        catch{return [];}
      };
      try{await assertNoVirtualFormulaCycle(tableName,candidateCols,loadPeerCols);}
      catch(error){throw new AuthError((error as Error).message,400);}
    }
    if(input.is_key){
      for(const peer of existingCols){
        if(peer.name!==colName&&peer.is_key){
          await session.execute({kind:'update',table:'_columns',values:{is_key:0},filters:[eq('table_name',tableName),eq('name',peer.name)]});
        }
      }
    }
    if(input.is_label){
      const isImg=found.type==='image';
      for(const peer of existingCols){
        if(peer.name!==colName&&peer.is_label&&(peer.type==='image')===isImg){
          await session.execute({kind:'update',table:'_columns',values:{is_label:0},filters:[eq('table_name',tableName),eq('name',peer.name)]});
        }
      }
    }
    await session.execute({kind:'update',table:'_columns',values,filters:[eq('table_name',tableName),eq('name',colName)]});
    return {ok:true,table:tableName,column:colName};
  }
  if(op==='realtime'){
    if(typeof input.enabled!=='boolean')throw new AuthError('กรุณาระบุเปิดหรือปิด Realtime',400);
    await session.execute({kind:'update',table:'_tables',values:{realtime_enabled:input.enabled?1:0},filters:[eq('name',tableName)]});
    return {ok:true,name:tableName,realtime_enabled:input.enabled?1:0};
  }
  if(op==='rename_column'){
    const oldName=typeof input.name==='string'?input.name.trim():'';
    const newName=typeof input.new_name==='string'?input.new_name.trim():'';
    if(!IDENT.test(oldName)||!IDENT.test(newName))throw new AuthError('ชื่อคอลัมน์ไม่ถูกต้อง',400);
    const {columns:existingCols}=await systemManagedTableColumns(session,context.application.id,tableName);
    const found=existingCols.find(col=>col.name===oldName);
    if(!found)throw new AuthError('ไม่พบคอลัมน์',404);
    if(existingCols.some(col=>col.name===newName))throw new AuthError('มีคอลัมน์ชื่อนี้แล้ว',409);
    if(!found.is_virtual){
      await session.execute({kind:'migrationLock'});
      await session.execute({kind:'renameColumn',table:'t_'+tableName,from:oldName,to:newName});
    }
    await session.execute({kind:'update',table:'_columns',values:{name:newName},filters:[eq('table_name',tableName),eq('name',oldName)]});
    const viewsTable=applicationTable(context.application.id,'_views');
    const views=(await session.execute({kind:'select',table:viewsTable,columns:['name','columns_json','sort_column','group_column'],filters:[eq('table_name',tableName)],limit:500})).rows;
    for(const v of views){
      const cols=(JSON.parse(String(v.columns_json||'[]')) as string[]).map(c=>c===oldName?newName:c);
      await session.execute({
        kind:'update',table:viewsTable,
        values:{
          columns_json:JSON.stringify(cols),
          sort_column:String(v.sort_column)===oldName?newName:String(v.sort_column||'id'),
          group_column:String(v.group_column)===oldName?newName:String(v.group_column||''),
        },
        filters:[eq('name',String(v.name))],
      });
    }
    return {ok:true,table:tableName,column:newName};
  }
  if(op==='drop_column'){
    const colName=typeof input.name==='string'?input.name.trim():'';
    const {columns:existingCols}=await systemManagedTableColumns(session,context.application.id,tableName);
    const found=existingCols.find(col=>col.name===colName);
    if(!found)throw new AuthError('ไม่พบคอลัมน์',404);
    if(existingCols.length<=1)throw new AuthError('ต้องเหลืออย่างน้อย 1 คอลัมน์',400);
    if(found.is_key)throw new AuthError('กรุณายกเลิก Key หรือเลือก Key อื่นก่อนลบคอลัมน์นี้',400);
    await session.execute({kind:'delete',table:'_columns',filters:[eq('table_name',tableName),eq('name',colName)]});
    if(!found.is_virtual){
      await session.execute({kind:'migrationLock'});
      await session.execute({kind:'dropColumn',table:'t_'+tableName,column:colName});
    }
    const viewsTable=applicationTable(context.application.id,'_views');
    const views=(await session.execute({kind:'select',table:viewsTable,columns:['name','columns_json','sort_column','group_column'],filters:[eq('table_name',tableName)],limit:500})).rows;
    for(const v of views){
      const cols=(JSON.parse(String(v.columns_json||'[]')) as string[]).filter(c=>c!==colName);
      await session.execute({
        kind:'update',table:viewsTable,
        values:{
          columns_json:JSON.stringify(cols),
          sort_column:String(v.sort_column)===colName?'id':String(v.sort_column||'id'),
          group_column:String(v.group_column)===colName?'':String(v.group_column||''),
        },
        filters:[eq('name',String(v.name))],
      });
    }
    return {ok:true,table:tableName,column:colName};
  }
  throw new AuthError('คำสั่งแก้ไขตารางไม่รองรับ: '+op,409);
}

export async function deleteSystemTable(session:DatabaseSession,context:ManagedRuntimeContext,tableName:string){
  requireBuilder(context);
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
  const existing=(await session.execute({
    kind:'select',table:'_tables',columns:['name','owner_app_id','source_kind'],filters:[eq('name',tableName)],limit:1,
  })).rows[0];
  if(!existing)throw new AuthError('ไม่พบตาราง',404);
  if(String(existing.owner_app_id)!==context.application.id&&!context.access.owner){
    throw new AuthError('ลบได้เฉพาะตารางที่เป็นของแอปนี้',403);
  }
  const refUse=(await session.execute({
    kind:'select',table:'_columns',columns:['table_name','name'],filters:[eq('ref_table',tableName)],limit:20,
  })).rows.find(r=>String(r.table_name)!==tableName);
  if(refUse)throw new AuthError(`ลบตารางไม่ได้: ตาราง ${String(refUse.table_name)} อ้างอิงตารางนี้อยู่ (${String(refUse.name)})`,409);

  const appId=context.application.id;
  const actionRows=(await session.execute({
    kind:'select',table:applicationTable(appId,'_actions'),columns:['name'],filters:[eq('table_name',tableName)],limit:500,
  })).rows.map(r=>String(r.name));
  for(const actName of actionRows){
    await session.execute({kind:'delete',table:applicationTable(appId,'_role_actions'),filters:[eq('action_name',actName)]});
    await session.execute({kind:'delete',table:'_application_role_actions',filters:[eq('app_id',appId),eq('action_name',actName)]});
  }
  await session.execute({kind:'delete',table:applicationTable(appId,'_automation_jobs'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_automations'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_pdf_templates'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_views'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_slices'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_actions'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:applicationTable(appId,'_table_overlays'),filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_application_role_tables',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_application_role_rows',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_role_tables',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_role_row_rules',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_table_shares',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_application_datasets',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_release_data_versions',filters:[eq('table_name','t_'+tableName)]});
  await session.execute({kind:'delete',table:'_columns',filters:[eq('table_name',tableName)]});
  await session.execute({kind:'delete',table:'_tables',filters:[eq('name',tableName)]});
  if(String(existing.source_kind||'INTERNAL_DATABASE')==='INTERNAL_DATABASE'){
    const physExists=Number((await session.execute({kind:'tableExists',table:'t_'+tableName})).rows[0]?.count??0)>0;
    if(physExists)await session.execute({kind:'dropTable',table:'t_'+tableName});
  }
  return {ok:true,name:tableName};
}

export async function listSystemViews(session:DatabaseSession,context:ManagedRuntimeContext){
  const tableName=applicationTable(context.application.id,'_views');
  const cols=(await session.execute({kind:'columnNames',table:tableName})).rows.map(r=>String(r.name));
  const rows=(await session.execute({
    kind:'select',table:tableName,
    columns:cols.length?cols:['name','label','table_name','kind','position','columns_json','sort_column','sort_dir','slice_name','group_column','group_dir','show_if','display_json','pos'],
    order:[{column:'pos'},{column:'name'}],limit:500,
  })).rows;
  return rows
    .filter(row=>['dashboard','custom'].includes(String(row.kind))||tableAccess(context.access,String(row.table_name||'')).read)
    .map(row=>{
      const {columns_json,display_json,...rest}=row as Record<string,unknown>;
      return {
        ...rest,
        name:String(row.name||''),
        label:String(row.label||row.name||''),
        kind:String(row.kind||'table'),
        position:String(row.position||'primary'),
        pos:Number(row.pos??0),
        system_generated:Number(row.system_generated??0),
        show_if:typeof row.show_if==='string'?row.show_if:'',
        table_name:String(row.table_name||''),
        columns:JSON.parse(String(columns_json||'[]')) as string[],
        display:JSON.parse(String(display_json||'{}')) as Record<string,unknown>,
      };
    });
}

export async function listSystemRuntimeViews(session:DatabaseSession,context:ManagedRuntimeContext,previewEmail=''){
  const all=await listSystemViews(session,context);
  const email=(previewEmail||context.user.email||'').trim().toLowerCase();
  if(email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))){
    throw new AuthError('อีเมลสำหรับ Preview ไม่ถูกต้อง',400);
  }
  const expressions=systemViewExpressions(session,context,email);
  const errors:string[]=[],hidden:string[]=[];
  const views=[];
  for(const v of all){
    try{
      if(v.kind==='form'&&!tableAccess(context.access,v.table_name).create&&(v.position!=='ref'||!tableAccess(context.access,v.table_name).update)){
        hidden.push(String(v.name));
        continue;
      }
      if(await expressions.visible(v.show_if)){
        views.push(await expressions.rename(v as unknown as AppView,msg=>errors.push(`Display Name ของ "${String(v.label||v.name)}": ${msg}`)));
      }else hidden.push(String(v.name));
    }catch(error){
      errors.push(`Show_If ของ "${String(v.label||v.name)}": ${error instanceof Error?error.message:String(error)}`);
      hidden.push(String(v.name));
    }
  }
  return {views,hidden,errors};
}

export async function saveSystemView(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>,existing:boolean){
  requireBuilder(context);
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'&&input.label.trim()?input.label.trim():name;
  const kind=typeof input.kind==='string'?input.kind:'table';
  const position=typeof input.position==='string'?input.position:'primary';
  const isSpecial=['dashboard','custom'].includes(kind);
  const tableName=isSpecial?'':(typeof input.table_name==='string'?input.table_name.trim():'');
  if(!IDENT.test(name))throw new AuthError('ชื่อ View ไม่ถูกต้อง');
  if(!VIEW_KINDS.has(kind))throw new AuthError('รูปแบบ View ไม่ถูกต้อง');
  if(!VIEW_POSITIONS.has(position))throw new AuthError('ตำแหน่ง View ไม่ถูกต้อง');
  let colNames=new Set<string>(['id']);
  if(!isSpecial){
    if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางของ View ไม่ถูกต้อง');
    const {columns:tableCols}=await systemManagedTableColumns(session,context.application.id,tableName);
    colNames=new Set(['id',...tableCols.map(col=>col.name)]);
  }

  const columns=isSpecial?[]:(Array.isArray(input.columns)?input.columns:[]);
  if(columns.some(col=>typeof col!=='string'||!colNames.has(col)))throw new AuthError('คอลัมน์ใน View ไม่อยู่ในตาราง');
  const sortColumn=isSpecial?'id':(typeof input.sort_column==='string'&&input.sort_column.trim()?input.sort_column.trim():'id');
  if(!colNames.has(sortColumn))throw new AuthError('คอลัมน์เรียงลำดับไม่อยู่ในตาราง');
  const sortDir=input.sort_dir==='asc'?'asc':'desc';
  const groupColumn=isSpecial?'':(typeof input.group_column==='string'?input.group_column.trim():'');
  if(groupColumn&&!colNames.has(groupColumn))throw new AuthError('คอลัมน์จัดกลุ่มไม่อยู่ในตาราง');
  const groupDir=input.group_dir==='desc'?'desc':'asc';
  const sliceName=isSpecial?null:(typeof input.slice_name==='string'&&input.slice_name.trim()?input.slice_name.trim():null);
  if(sliceName){
    if(!IDENT.test(sliceName))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง');
    const found=(await session.execute({
      kind:'select',table:applicationTable(context.application.id,'_slices'),columns:['name'],
      filters:[eq('name',sliceName),eq('table_name',tableName)],limit:1,
    })).rows;
    if(!found.length)throw new AuthError('ไม่พบ Slice ของตารางนี้',404);
  }
  const showIf=parseFormula(input.show_if,'Show_If ของ View');
  const display=input.display&&typeof input.display==='object'&&!Array.isArray(input.display)?input.display:{};
  const viewsTable=applicationTable(context.application.id,'_views');
  const current=(await session.execute({kind:'select',table:viewsTable,columns:['name'],filters:[eq('name',name)],limit:1})).rows;
  if(existing&&!current.length)throw new AuthError('ไม่พบ View',404);
  if(!existing&&current.length)throw new AuthError('ชื่อ View ซ้ำ',409);

  const values:Record<string,string|number|null>={
    label,table_name:isSpecial?null:tableName,kind,position,columns_json:JSON.stringify(columns),
    sort_column:sortColumn,sort_dir:sortDir,slice_name:sliceName,
    group_column:groupColumn,group_dir:groupDir,show_if:showIf,display_json:JSON.stringify(display),
    ...(Number.isFinite(Number(input.pos))?{pos:Number(input.pos)}:{}),
    ...(typeof input.icon==='string'?{icon:input.icon}:{}),
    ...(typeof input.menu_group==='string'?{menu_group:input.menu_group}:{}),
    ...(typeof input.inline_ref==='string'?{inline_ref:input.inline_ref}:{}),
    ...(typeof input.display_name_expr==='string'?{display_name_expr:input.display_name_expr}:{}),
  };
  if(existing)await session.execute({kind:'update',table:viewsTable,values,filters:[eq('name',name)]});
  else await session.execute({kind:'insert',table:viewsTable,values:{name,...values}});
  return {ok:true,name};
}

export async function deleteSystemView(session:DatabaseSession,context:ManagedRuntimeContext,name:string){
  requireBuilder(context);
  if(!IDENT.test(name))throw new AuthError('ชื่อ View ไม่ถูกต้อง');
  const deleted=await session.execute({kind:'delete',table:applicationTable(context.application.id,'_views'),filters:[eq('name',name)]});
  if(deleted.affected!==1)throw new AuthError('ไม่พบ View',404);
  return {ok:true};
}

export async function reorderSystemViews(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>){
  requireBuilder(context);
  const viewsTable=applicationTable(context.application.id,'_views');
  const items=Array.isArray(input.items)?input.items:Array.isArray(input.order)?input.order:[];
  let updated=0;
  for(let i=0;i<items.length;i++){
    const raw=items[i];
    const name=typeof raw==='string'?raw:(raw&&typeof raw==='object'&&typeof (raw as Record<string,unknown>).name==='string'?String((raw as Record<string,unknown>).name):'');
    if(!IDENT.test(name))continue;
    const pos=raw&&typeof raw==='object'&&Number.isFinite(Number((raw as Record<string,unknown>).pos))?Number((raw as Record<string,unknown>).pos):i;
    const values:Record<string,string|number>={pos};
    if(raw&&typeof raw==='object'&&typeof (raw as Record<string,unknown>).menu_group==='string'){
      values.menu_group=String((raw as Record<string,unknown>).menu_group);
    }
    const res=await session.execute({kind:'update',table:viewsTable,values,filters:[eq('name',name)]});
    updated+=res.affected;
  }
  return {ok:true,updated};
}

export async function saveSystemTableDecorations(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>){
  requireBuilder(context);
  const tableName=typeof input.table==='string'?input.table.trim():'';
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
  const styles=input.styles&&typeof input.styles==='object'&&!Array.isArray(input.styles)?input.styles:{};
  const viewsTable=applicationTable(context.application.id,'_views');
  const views=(await session.execute({
    kind:'select',table:viewsTable,columns:['name','kind','display_json'],
    filters:[eq('table_name',tableName)],limit:500,
  })).rows.filter(v=>['list','table','detail'].includes(String(v.kind)));
  for(const v of views){
    let display:Record<string,unknown>={};
    try{display=JSON.parse(String(v.display_json||'{}')) as Record<string,unknown>;}catch{display={};}
    display.data_styles=styles;
    await session.execute({
      kind:'update',table:viewsTable,values:{display_json:JSON.stringify(display)},filters:[eq('name',String(v.name))],
    });
  }
  return {ok:true,table:tableName,updated:views.length};
}

export async function listSystemSlices(session:DatabaseSession,context:ManagedRuntimeContext){
  const rows=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_slices'),
    columns:['name','label','table_name','filter_expr','columns_json'],
    order:[{column:'label'},{column:'name'}],limit:500,
  })).rows;
  return rows.filter(row=>tableAccess(context.access,String(row.table_name)).read).map(row=>({
    name:String(row.name),label:String(row.label),table_name:String(row.table_name),
    filter_expr:String(row.filter_expr),columns:JSON.parse(String(row.columns_json||'[]')),
  }));
}

export async function saveSystemSlice(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>,existing:boolean){
  requireBuilder(context);
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'&&input.label.trim()?input.label.trim():name;
  const tableName=typeof input.table_name==='string'?input.table_name.trim():'';
  if(!IDENT.test(name))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง');
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางของ Slice ไม่ถูกต้อง');
  const {columns:tableCols}=await systemManagedTableColumns(session,context.application.id,tableName);
  const colNames=new Set(['id',...tableCols.map(col=>col.name)]);
  const filterExpr=parseFormula(input.filter_expr,'เงื่อนไข Slice',false);
  const columns=Array.isArray(input.columns)?input.columns:[];
  if(columns.some(col=>typeof col!=='string'||!colNames.has(col)))throw new AuthError('คอลัมน์ใน Slice ไม่อยู่ในตาราง');
  const slicesTable=applicationTable(context.application.id,'_slices');
  const current=(await session.execute({kind:'select',table:slicesTable,columns:['name'],filters:[eq('name',name)],limit:1})).rows;
  if(existing&&!current.length)throw new AuthError('ไม่พบ Slice',404);
  if(!existing&&current.length)throw new AuthError('ชื่อ Slice ซ้ำ',409);
  const values={label,table_name:tableName,filter_expr:filterExpr,columns_json:JSON.stringify(columns)};
  if(existing)await session.execute({kind:'update',table:slicesTable,values,filters:[eq('name',name)]});
  else await session.execute({kind:'insert',table:slicesTable,values:{name,...values}});
  return {ok:true,name};
}

export async function deleteSystemSlice(session:DatabaseSession,context:ManagedRuntimeContext,name:string){
  requireBuilder(context);
  if(!IDENT.test(name))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง');
  const used=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_views'),columns:['name'],
    filters:[eq('slice_name',name)],limit:1,
  })).rows;
  if(used.length)throw new AuthError('ลบไม่ได้: มี View ใช้งาน Slice นี้อยู่',409);
  const deleted=await session.execute({kind:'delete',table:applicationTable(context.application.id,'_slices'),filters:[eq('name',name)]});
  if(deleted.affected!==1)throw new AuthError('ไม่พบ Slice',404);
  return {ok:true};
}

export async function listSystemActions(session:DatabaseSession,context:ManagedRuntimeContext){
  const rows=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_actions'),
    columns:['name','label','table_name','kind','condition_expr','values_json','config_json','appearance_json','confirmation'],
    order:[{column:'label'},{column:'name'}],limit:500,
  })).rows;
  return rows.filter(row=>{
    if(context.access.builder)return true;
    const rights=tableAccess(context.access,String(row.table_name));
    return rights.read&&rights[actionPermission(String(row.kind))]&&(context.access.owner||context.access.actions.includes(String(row.name)));
  }).map(row=>({
    name:String(row.name),label:String(row.label),table_name:String(row.table_name),kind:String(row.kind) as ActionKind,
    condition_expr:String(row.condition_expr||'TRUE'),
    values:JSON.parse(String(row.values_json||'{}')),
    config:JSON.parse(String(row.config_json||'{}')),
    appearance:JSON.parse(String(row.appearance_json||'{}')),
    confirmation:String(row.confirmation||''),
  }));
}

export async function saveSystemAction(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>,existing:boolean){
  requireBuilder(context);
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'&&input.label.trim()?input.label.trim():name;
  const tableName=typeof input.table_name==='string'?input.table_name.trim():'';
  const kind=typeof input.kind==='string'?input.kind:'';
  if(!IDENT.test(name))throw new AuthError('ชื่อ Action ไม่ถูกต้อง');
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางของ Action ไม่ถูกต้อง');
  if(!Object.hasOwn(ACTION_KINDS,kind))throw new AuthError('ชนิด Action ไม่ถูกต้อง');
  const {columns:tableCols}=await systemManagedTableColumns(session,context.application.id,tableName);
  const physical=new Set(tableCols.filter(col=>!col.is_virtual).map(col=>col.name));
  const conditionExpr=parseFormula(input.condition_expr??'TRUE','เงื่อนไข Action',false);

  const rawValues=input.values&&typeof input.values==='object'&&!Array.isArray(input.values)?input.values as Record<string,unknown>:{};
  const valuesMap:Record<string,string>={};
  for(const [col,expr] of Object.entries(rawValues)){
    if(!physical.has(col))throw new AuthError('Action อ้างอิงคอลัมน์ที่ไม่มีหรือเป็นคอลัมน์คำนวณ: '+col);
    valuesMap[col]=parseFormula(expr,'ค่าของ '+col,false);
  }
  const config=input.config&&typeof input.config==='object'&&!Array.isArray(input.config)?input.config as Record<string,unknown>:{};
  const actionsTable=applicationTable(context.application.id,'_actions');
  if(kind==='grouped'){
    const list=config.actions;
    if(!Array.isArray(list)||list.length<1||list.length>10||new Set(list).size!==list.length){
      throw new AuthError('เลือก Action ไม่ซ้ำกัน 1–10 รายการ');
    }
    for(let i=0;i<list.length;i++){
      const childName=list[i];
      if(typeof childName!=='string'||childName===name)throw new AuthError('Action ย่อยไม่ถูกต้อง');
      const child=(await session.execute({kind:'select',table:actionsTable,columns:['table_name','kind'],filters:[eq('name',childName)],limit:1})).rows[0];
      if(!child||String(child.table_name)!==tableName||!['set','add','copy','delete','add_to_table','execute_on_rows','call_webhook'].includes(String(child.kind))||(child.kind==='delete'&&i!==list.length-1)){
        throw new AuthError('Action ย่อยต้องแก้ไข/เพิ่ม/คัดลอก/เรียก Webhook ในตารางเดียวกัน ลบได้เฉพาะขั้นตอนสุดท้าย');
      }
    }
  }
  if(kind==='modal_input'){
    const fields=config.input_columns;
    if(!Array.isArray(fields)||fields.length<1||fields.length>12)throw new AuthError('Modal กรอกข้อมูลด่วน: กรุณาเลือกคอลัมน์ 1–12 ช่อง');
    const seen=new Set<string>();
    for(const f of fields){
      if(!f||typeof f!=='object'||typeof (f as any).column!=='string'||!physical.has((f as any).column))throw new AuthError('Modal กรอกข้อมูลด่วน: คอลัมน์ไม่ถูกต้อง');
      if(seen.has((f as any).column))throw new AuthError('Modal กรอกข้อมูลด่วน: ห้ามเลือกคอลัมน์ซ้ำกัน');
      seen.add((f as any).column);
      if((f as any).default_expr&&String((f as any).default_expr).trim())parseFormula((f as any).default_expr,'ค่าเริ่มต้น '+(f as any).column,false);
    }
  }
  if(kind==='add_to_table'){
    const targetTable=typeof config.target_table==='string'?config.target_table.trim():'';
    if(!IDENT.test(targetTable))throw new AuthError('เพิ่มแถวไปยังตารางอื่น: กรุณาเลือกตารางปลายทาง');
    const {columns:tCols}=await systemManagedTableColumns(session,context.application.id,targetTable);
    const tPhys=new Set(tCols.filter(c=>!c.is_virtual).map(c=>c.name));
    const tv=config.target_values&&typeof config.target_values==='object'&&!Array.isArray(config.target_values)?config.target_values as Record<string,unknown>:{};
    for(const [col,expr] of Object.entries(tv)){
      if(!tPhys.has(col))throw new AuthError('ไม่พบคอลัมน์ปลายทาง: '+col);
      if(typeof expr==='string'&&expr.trim())parseFormula(expr,'ค่าของ '+col,false);
    }
  }
  if(kind==='execute_on_rows'){
    const targetTable=typeof config.target_table==='string'?config.target_table.trim():'';
    const targetAction=typeof config.target_action==='string'?config.target_action.trim():'';
    if(!IDENT.test(targetTable))throw new AuthError('รัน Action กับชุดแถว: กรุณาเลือกตารางปลายทาง');
    if(!IDENT.test(targetAction))throw new AuthError('รัน Action กับชุดแถว: กรุณาเลือก Action ปลายทาง');
    parseFormula(config.target_rows_expr,'สูตรเลือกแถวปลายทาง',false);
  }
  if(kind==='export_pdf'){
    const tpl=typeof config.pdf_template==='string'?config.pdf_template.trim():'';
    if(!IDENT.test(tpl))throw new AuthError('สร้าง PDF: กรุณาเลือกแม่แบบ PDF');
    if(config.pdf_filename_expr&&String(config.pdf_filename_expr).trim())parseFormula(config.pdf_filename_expr,'ชื่อไฟล์ PDF',false);
  }
  if(kind==='copy_text'){
    parseFormula(config.text_expr,'สูตรข้อความที่จะคัดลอก',false);
  }
  if(kind==='open_map'){
    parseFormula(config.map_expr,'สูตรพิกัดหรือที่อยู่แผนที่',false);
  }
  if(kind==='open_file'){
    const fileCol=typeof config.file_column==='string'?config.file_column.trim():'';
    if(!fileCol||!tableCols.some(c=>c.name===fileCol&&c.type==='file'))throw new AuthError('เปิดไฟล์: กรุณาเลือกคอลัมน์ชนิดไฟล์จากตารางนี้');
  }
  if(kind==='call_webhook'){
    parseFormula(config.webhook_url_expr,'URL Webhook',false);
    if(config.webhook_body_expr&&String(config.webhook_body_expr).trim())parseFormula(config.webhook_body_expr,'เนื้อหา Webhook',false);
    if(config.webhook_headers_json&&String(config.webhook_headers_json).trim()){
      try{const h=JSON.parse(String(config.webhook_headers_json));if(!h||typeof h!=='object'||Array.isArray(h))throw Error();}
      catch{throw new AuthError('Header ของ Webhook ต้องเป็น JSON Object เช่น {"Authorization":"Bearer ..."}');}
    }
  }
  if(config.toast_message_expr&&String(config.toast_message_expr).trim())parseFormula(config.toast_message_expr,'ข้อความแจ้งเตือนสำเร็จ',false);
  if(config.confirmation_expr&&String(config.confirmation_expr).trim())parseFormula(config.confirmation_expr,'สูตรข้อความยืนยัน',false);
  const appearance=input.appearance&&typeof input.appearance==='object'&&!Array.isArray(input.appearance)?input.appearance:{};
  const confirmation=typeof input.confirmation==='string'?input.confirmation.trim():'';
  const current=(await session.execute({kind:'select',table:actionsTable,columns:['name'],filters:[eq('name',name)],limit:1})).rows;
  if(existing&&!current.length)throw new AuthError('ไม่พบ Action',404);
  if(!existing&&current.length)throw new AuthError('ชื่อ Action ซ้ำ',409);

  const record={
    label,table_name:tableName,kind,condition_expr:conditionExpr,
    values_json:JSON.stringify(valuesMap),config_json:JSON.stringify(config),
    appearance_json:JSON.stringify(appearance),confirmation,
  };
  if(existing)await session.execute({kind:'update',table:actionsTable,values:record,filters:[eq('name',name)]});
  else await session.execute({kind:'insert',table:actionsTable,values:{name,...record}});
  return {ok:true,name};
}

export async function deleteSystemAction(session:DatabaseSession,context:ManagedRuntimeContext,name:string){
  requireBuilder(context);
  if(!IDENT.test(name))throw new AuthError('ชื่อ Action ไม่ถูกต้อง');
  const deleted=await session.execute({kind:'delete',table:applicationTable(context.application.id,'_actions'),filters:[eq('name',name)]});
  if(deleted.affected!==1)throw new AuthError('ไม่พบ Action',404);
  return {ok:true};
}

const WORKFLOW_EVENTS=new Set(['create','update','delete','manual','schedule']);

export async function listSystemWorkflows(session:DatabaseSession,context:ManagedRuntimeContext,runtimeOnly=false){
  if(!runtimeOnly)requireBuilder(context);
  const rows=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_automations'),
    columns:['name','label','table_name','enabled','event','config_json'],
    order:[{column:'label'},{column:'name'}],limit:500,
  })).rows;
  if(runtimeOnly){
    return rows
      .filter(row=>!!row.enabled&&row.event==='manual'&&tableAccess(context.access,String(row.table_name)).read)
      .map(row=>({name:String(row.name),label:String(row.label),table_name:String(row.table_name)}));
  }
  return rows.map(row=>({...JSON.parse(String(row.config_json||'{}')),enabled:!!row.enabled}));
}

export async function listSystemWorkflowJobs(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  page=1,
  pageSize=20,
  opts?:{q?:string;status?:string;automation?:string},
){
  requireBuilder(context);
  if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100){
    throw new AuthError('เลขหน้าไม่ถูกต้อง');
  }
  const jobsTable=applicationTable(context.application.id,'_automation_jobs');
  const filters:DatabaseFilter[]=[];
  const status=typeof opts?.status==='string'?opts.status.trim():'';
  const automation=typeof opts?.automation==='string'?opts.automation.trim():'';
  const q=typeof opts?.q==='string'?opts.q.trim().toLowerCase():'';
  if(status&&['queued','running','succeeded','failed','cancelled'].includes(status)){
    filters.push(eq('status',status));
  }
  if(automation&&IDENT.test(automation)){
    filters.push(eq('automation_name',automation));
  }
  if(!q){
    const total=Number((await session.execute({kind:'countRows',table:jobsTable,...(filters.length?{filters}:{})})).rows[0].count);
    const rows=(await session.execute({
      kind:'select',table:jobsTable,
      columns:['id','automation_name','label','table_name','row_id','actor_id','event','status','created_at','updated_at','next_step','attempts','outputs_json','error'],
      textColumns:['row_id','actor_id','created_at','updated_at'],
      ...(filters.length?{filters}:{}),
      order:[{column:'created_at',descending:true},{column:'id',descending:true}],
      limit:pageSize,offset:(page-1)*pageSize,
    })).rows;
    return {
      total,page,page_size:pageSize,
      rows:rows.map(({outputs_json,...rest})=>({
        ...rest,
        row_id:Number(rest.row_id),actor_id:Number(rest.actor_id),
        created_at:Number(rest.created_at),updated_at:Number(rest.updated_at),
        next_step:Number(rest.next_step),attempts:Number(rest.attempts),
        outputs:JSON.parse(String(outputs_json||'[]')),
      })),
    };
  }
  // Search across recent jobs (up to 2,000 matching status/automation filters)
  const raw=(await session.execute({
    kind:'select',table:jobsTable,
    columns:['id','automation_name','label','table_name','row_id','actor_id','event','status','created_at','updated_at','next_step','attempts','outputs_json','error'],
    textColumns:['row_id','actor_id','created_at','updated_at'],
    ...(filters.length?{filters}:{}),
    order:[{column:'created_at',descending:true},{column:'id',descending:true}],
    limit:2000,
  })).rows;
  const matched=raw.filter(r=>
    String(r.label??'').toLowerCase().includes(q)||
    String(r.automation_name??'').toLowerCase().includes(q)||
    String(r.table_name??'').toLowerCase().includes(q)||
    String(r.row_id??'').toLowerCase().includes(q)||
    String(r.error??'').toLowerCase().includes(q)||
    String(r.outputs_json??'').toLowerCase().includes(q)
  );
  const total=matched.length;
  const slice=matched.slice((page-1)*pageSize,page*pageSize);
  return {
    total,page,page_size:pageSize,
    rows:slice.map(({outputs_json,...rest})=>({
      ...rest,
      row_id:Number(rest.row_id),actor_id:Number(rest.actor_id),
      created_at:Number(rest.created_at),updated_at:Number(rest.updated_at),
      next_step:Number(rest.next_step),attempts:Number(rest.attempts),
      outputs:JSON.parse(String(outputs_json||'[]')),
    })),
  };
}

export async function clearSystemWorkflowJobs(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  scope='completed',
){
  requireBuilder(context);
  const jobsTable=applicationTable(context.application.id,'_automation_jobs');
  const now=Date.now();
  let filters:DatabaseFilter[];
  if(scope==='failed'){
    filters=[eq('status','failed')];
  }else if(scope==='older_7d'){
    filters=[{column:'status',operator:'in',values:['succeeded','failed','cancelled']},{column:'created_at',operator:'lt',value:now-7*86400_000}];
  }else if(scope==='older_30d'){
    filters=[{column:'status',operator:'in',values:['succeeded','failed','cancelled']},{column:'created_at',operator:'lt',value:now-30*86400_000}];
  }else{
    filters=[{column:'status',operator:'in',values:['succeeded','failed','cancelled']}];
  }
  const before=Number((await session.execute({kind:'countRows',table:jobsTable,filters})).rows[0]?.count??0);
  if(before>0){
    await session.execute({kind:'delete',table:jobsTable,filters});
  }
  return {ok:true,deleted:before};
}

export async function saveSystemWorkflow(session:DatabaseSession,context:ManagedRuntimeContext,input:Record<string,unknown>,existing:boolean){
  requireBuilder(context);
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'&&input.label.trim()?input.label.trim():name;
  const tableName=typeof input.table_name==='string'?input.table_name.trim():'';
  const event=typeof input.event==='string'?input.event:'';
  const execution=input.execution==='save'?'save':'background';
  const enabled=input.enabled!==false&&input.enabled!==0;
  if(!IDENT.test(name))throw new AuthError('ชื่อ Automation ไม่ถูกต้อง');
  if(!IDENT.test(tableName))throw new AuthError('ชื่อตารางของ Automation ไม่ถูกต้อง');
  if(!WORKFLOW_EVENTS.has(event))throw new AuthError('เหตุการณ์ของ Automation ไม่ถูกต้อง');
  if(execution==='save'&&!['create','update'].includes(event))throw new AuthError('ทำงานพร้อมบันทึกรองรับเฉพาะเหตุการณ์เพิ่มหรือแก้ไข');

  const {columns:tableCols}=await systemManagedTableColumns(session,context.application.id,tableName);
  const physical=new Set(tableCols.filter(col=>!col.is_virtual).map(col=>col.name));
  const conditionExpr=parseFormula(input.condition_expr??'TRUE','เงื่อนไข Automation',false);
  const watchColumns=Array.isArray(input.watch_columns)?input.watch_columns:[];
  if(watchColumns.some(col=>typeof col!=='string'||!physical.has(col)))throw new AuthError('คอลัมน์ที่เฝ้าดูไม่อยู่ในตาราง');
  const intervalMinutes=input.interval_minutes===undefined?60:Number(input.interval_minutes);
  if(!Number.isSafeInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>10080)throw new AuthError('ช่วงเวลารันต้องอยู่ระหว่าง 1–10,080 นาที');

  const rawSteps=input.steps;
  if(!Array.isArray(rawSteps)||!rawSteps.length||rawSteps.length>10)throw new AuthError('กรุณากำหนดขั้นตอน Automation 1–10 ขั้นตอน');
  const actionsTable=applicationTable(context.application.id,'_actions');
  const steps:Workflow['steps']=[];
  for(const [index,rawStep] of rawSteps.entries()){
    if(!rawStep||typeof rawStep!=='object'||Array.isArray(rawStep))throw new AuthError('รูปแบบขั้นตอน Automation ไม่ถูกต้อง');
    const step=rawStep as Record<string,unknown>;
    if(step.kind==='action'){
      const actionName=typeof step.action_name==='string'?step.action_name.trim():'';
      if(!IDENT.test(actionName))throw new AuthError('ชื่อ Action ในขั้นตอน Automation ไม่ถูกต้อง');
      const action=(await session.execute({kind:'select',table:actionsTable,columns:['table_name','kind'],filters:[eq('name',actionName)],limit:1})).rows[0];
      const parentRef=typeof step.parent_ref==='string'&&step.parent_ref.trim()?step.parent_ref.trim():undefined;
      if(parentRef){
        const refCol=tableCols.find(col=>col.name===parentRef&&col.type==='ref'&&!col.is_virtual&&col.ref_table);
        if(!refCol?.ref_table)throw new AuthError('กรุณาเลือก Ref ของตารางแม่');
        if(!action||String(action.table_name)!==refCol.ref_table||action.kind!=='set'){
          throw new AuthError('เลือก Action แก้ค่าคอลัมน์ของตารางแม่เท่านั้น');
        }
      }else if(!action||String(action.table_name)!==tableName||!['set','add','copy','delete','grouped'].includes(String(action.kind))||event==='delete'){
        throw new AuthError('Action ต้องทำงานกับข้อมูลตารางเดียวกัน และใช้กับเหตุการณ์ลบไม่ได้');
      }
      if(action.kind==='delete'&&index!==rawSteps.length-1)throw new AuthError('Action ลบข้อมูลต้องอยู่ขั้นตอนสุดท้าย');
      steps.push({kind:'action',action_name:actionName,...(parentRef?{parent_ref:parentRef}:{})});
    }else if(step.kind==='webhook'){
      if(execution==='save')throw new AuthError('ทำงานพร้อมบันทึกรองรับ Action เท่านั้น');
      let url:string;
      try{url=webhookUrl(step.url);}catch(error){throw new AuthError((error as Error).message,400);}
      const method=step.method==='PUT'||step.method==='PATCH'?step.method:'POST';
      const bearerEnv=typeof step.bearer_env==='string'?step.bearer_env.trim():'';
      if(bearerEnv&&!/^[A-Z][A-Z0-9_]{0,63}$/.test(bearerEnv))throw new AuthError('ชื่อค่าลับ Webhook ไม่ถูกต้อง');
      const rawPayload=step.payload&&typeof step.payload==='object'&&!Array.isArray(step.payload)?step.payload as Record<string,unknown>:{};
      const payload:Record<string,string>={};
      for(const [k,v] of Object.entries(rawPayload))payload[k]=parseFormula(v,'payload '+k,false);
      const rawResp=step.response_values&&typeof step.response_values==='object'&&!Array.isArray(step.response_values)?step.response_values as Record<string,unknown>:{};
      const responseValues:Record<string,string>={};
      for(const [col,path] of Object.entries(rawResp)){
        if(!physical.has(col)||typeof path!=='string'||!path.trim())throw new AuthError('คอลัมน์รับผล API ไม่ถูกต้อง');
        responseValues[col]=path.trim();
      }
      steps.push({kind:'webhook',url,method,bearer_env:bearerEnv,payload,response_values:responseValues});
    }else if(step.kind==='pdf'){
      if(execution==='save')throw new AuthError('ทำงานพร้อมบันทึกรองรับ Action เท่านั้น');
      const templateName=typeof step.template_name==='string'?step.template_name.trim():'';
      if(!IDENT.test(templateName))throw new AuthError('ชื่อแม่แบบ PDF ไม่ถูกต้อง');
      const filenameExpr=parseFormula(step.filename_expr??'','ชื่อไฟล์ PDF',true);
      const outputColumn=typeof step.output_column==='string'?step.output_column.trim():'';
      if(outputColumn){
        const col=tableCols.find(c=>c.name===outputColumn&&c.type==='file'&&!c.is_virtual&&c.is_editable!==0);
        if(!col)throw new AuthError('คอลัมน์เก็บไฟล์ PDF ต้องเป็นชนิด File ที่แก้ไขได้');
      }
      steps.push({kind:'pdf',template_name:templateName,filename_expr:filenameExpr,output_column:outputColumn});
    }else if(step.kind==='push'){
      if(execution==='save')throw new AuthError('Push Notification ต้องใช้การทำงานเบื้องหลัง');
      const recipientsExpr=parseFormula(step.recipients_expr,'สูตรผู้รับ Push',false);
      const titleExpr=parseFormula(step.title_expr,'สูตรหัวข้อ Push',false);
      const bodyExpr=parseFormula(step.body_expr,'สูตรข้อความ Push',false);
      const viewName=typeof step.view_name==='string'?step.view_name.trim():'';
      if(viewName&&!IDENT.test(viewName))throw new AuthError('ชื่อ View สำหรับ Push ไม่ถูกต้อง');
      steps.push({kind:'push',recipients_expr:recipientsExpr,title_expr:titleExpr,body_expr:bodyExpr,view_name:viewName});
    }else if(step.kind==='notify'){
      if(execution==='save')throw new AuthError('การแจ้งเตือนต้องใช้การทำงานเบื้องหลัง');
      const channel=String(step.channel||'');
      if(!Object.hasOwn(NOTIFY_CHANNELS,channel))throw new AuthError('เลือกช่องทางแจ้งเตือน กระดิ่งในแอป, LINE, Telegram หรือ Email');
      const secretKey=channel==='in_app'?'':(typeof step.secret_key==='string'?step.secret_key.trim():'');
      if(channel!=='in_app'&&(!secretKey||!/^[A-Z][A-Z0-9_]{1,63}$/.test(secretKey)))throw new AuthError('ชื่อค่าลับต้องเป็นตัวพิมพ์ใหญ่ เช่น LINE_CHANNEL_TOKEN หรือ TELEGRAM_BOT_TOKEN');
      if(secretKey&&['NOCODE_API_CREDENTIALS','NOCODE_PUSH_PRIVATE_KEY','SYSTEM_BACKUP_KEY'].includes(secretKey))throw new AuthError('ใช้ค่าลับระบบนี้ในขั้นตอนแจ้งเตือนไม่ได้');
      const targetExpr=parseFormula(step.target_expr,'สูตรผู้รับแจ้งเตือน',false);
      const titleExpr=parseFormula(step.title_expr??'','สูตรหัวข้อแจ้งเตือน',true);
      const bodyExpr=parseFormula(step.body_expr,'สูตรข้อความแจ้งเตือน',false);
      const viewName=typeof step.view_name==='string'?step.view_name.trim():'';
      if(viewName&&!IDENT.test(viewName))throw new AuthError('ชื่อ View สำหรับลิงก์แจ้งเตือนไม่ถูกต้อง');
      steps.push({kind:'notify',channel:channel as NotifyChannel,secret_key:secretKey,target_expr:targetExpr,title_expr:titleExpr,body_expr:bodyExpr,view_name:viewName,line_flex:step.line_flex===true});
    }else{
      throw new AuthError('ขั้นตอน Automation ประเภทนี้ยังไม่รองรับในรุ่นนี้',409);
    }
  }

  const workflow:Workflow={
    name,label,table_name:tableName,enabled,event:event as Workflow['event'],execution,
    condition_expr:conditionExpr,watch_columns:watchColumns as string[],interval_minutes:intervalMinutes,steps,
  };
  const automationsTable=applicationTable(context.application.id,'_automations');
  const current=(await session.execute({kind:'select',table:automationsTable,columns:['name'],filters:[eq('name',name)],limit:1})).rows;
  if(existing&&!current.length)throw new AuthError('ไม่พบ Automation',404);
  if(!existing&&current.length)throw new AuthError('ชื่อ Automation ในระบบซ้ำ',409);

  const values={
    label,table_name:tableName,enabled:enabled?1:0,event,
    config_json:JSON.stringify(workflow),owner_id:context.user.id,
    next_run_at:Date.now()+intervalMinutes*60000,
  };
  if(existing)await session.execute({kind:'update',table:automationsTable,values,filters:[eq('name',name)]});
  else await session.execute({kind:'insert',table:automationsTable,values:{name,...values}});
  return workflow;
}

export async function deleteSystemWorkflow(session:DatabaseSession,context:ManagedRuntimeContext,name:string){
  requireBuilder(context);
  if(!IDENT.test(name))throw new AuthError('ชื่อ Automation ไม่ถูกต้อง');
  const actions=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_actions'),
    columns:['name','config_json'],filters:[eq('kind','automation')],limit:500,
  })).rows;
  if(actions.some(a=>{try{return JSON.parse(String(a.config_json||'{}')).automation_name===name;}catch{return false;}})){
    throw new AuthError('ลบไม่ได้: มี Action ใช้ Automation นี้อยู่',409);
  }
  const jobsTable=applicationTable(context.application.id,'_automation_jobs');
  await session.execute({
    kind:'update',table:jobsTable,
    values:{status:'cancelled',error:'Automation ถูกลบ',updated_at:Date.now()},
    filters:[eq('automation_name',name),eq('status','queued')],
  });
  const running=(await session.execute({
    kind:'select',table:jobsTable,columns:['id'],filters:[eq('automation_name',name),eq('status','running')],limit:1,
  })).rows;
  if(running.length)throw new AuthError('มีงานกำลังทำอยู่ กรุณารอให้เสร็จก่อนลบ',409);
  const deleted=await session.execute({kind:'delete',table:applicationTable(context.application.id,'_automations'),filters:[eq('name',name)]});
  if(deleted.affected!==1)throw new AuthError('ไม่พบ Automation',404);
  return {ok:true};
}

export async function runSystemWorkflowManual(session:DatabaseSession,context:ManagedRuntimeContext,name:string,rowId:number){
  const id=await enqueueSystemManualWorkflow(session,context,name,rowId);
  return {ok:true,id};
}

export async function retrySystemWorkflowJob(session:DatabaseSession,context:ManagedRuntimeContext,jobId:string,confirmation:unknown){
  requireBuilder(context);
  if(typeof jobId!=='string'||!jobId)throw new AuthError('รหัสงานไม่ถูกต้อง');
  if(confirmation!=='ทำใหม่')throw new AuthError('กรุณายืนยันทำงานใหม่ ปลายทาง API อาจได้รับข้อมูลครั้งก่อนแล้ว');
  const jobsTable=applicationTable(context.application.id,'_automation_jobs');
  const job=(await session.execute({
    kind:'select',table:jobsTable,columns:['status','row_id'],textColumns:['row_id'],filters:[eq('id',jobId)],limit:1,
  })).rows[0];
  if(!job||job.status!=='failed'||Number(job.row_id)<1)throw new AuthError('ทำใหม่ได้เฉพาะงานที่ล้มเหลวและมีแถวข้อมูล');
  const updated=await session.execute({
    kind:'update',table:jobsTable,
    values:{status:'queued',error:'',updated_at:Date.now()},
    filters:[eq('id',jobId),eq('status','failed')],
  });
  if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาโหลดประวัติใหม่',409);
  return {ok:true};
}

export async function cancelSystemWorkflowJob(session:DatabaseSession,context:ManagedRuntimeContext,jobId:string){
  requireBuilder(context);
  if(typeof jobId!=='string'||!jobId)throw new AuthError('รหัสงานไม่ถูกต้อง');
  const updated=await session.execute({
    kind:'update',table:applicationTable(context.application.id,'_automation_jobs'),
    values:{status:'cancelled',error:'เจ้าของแอปยกเลิกงาน',updated_at:Date.now()},
    filters:[eq('id',jobId),eq('status','queued')],
  });
  if(updated.affected!==1)throw new AuthError('ยกเลิกได้เฉพาะงานที่ยังอยู่ในคิว',409);
  return {ok:true};
}

export async function systemWorkflowActivity(session:DatabaseSession,context:ManagedRuntimeContext){
  const jobsTable=applicationTable(context.application.id,'_automation_jobs');
  const cutoff=Date.now()-600000;
  const rows=(await session.execute({
    kind:'select',table:jobsTable,
    columns:['status','table_name','next_step','updated_at'],
    textColumns:['updated_at'],
    filters:[eq('actor_id',context.user.id)],
    order:[{column:'updated_at',descending:true}],
    limit:500,
  })).rows.filter(r=>{
    const status=String(r.status??'');
    const updated=Number(r.updated_at??0);
    if(status!=='queued'&&status!=='running'&&updated<=cutoff)return false;
    if(context.access.owner||context.access.builder)return true;
    return tableAccess(context.access,String(r.table_name??'')).read;
  });
  let latest=0,steps=0,pending=0,failed=0;
  for(const r of rows){
    const status=String(r.status??'');
    const updated=Number(r.updated_at??0);
    if(updated>latest)latest=updated;
    steps+=Number(r.next_step??0);
    if(status==='queued'||status==='running')pending++;
    else if(status==='failed')failed++;
  }
  return {pending,failed,revision:[rows.length,latest,steps,pending,failed].join(':')};
}
