import {createHash} from 'node:crypto';
import {tableAccess} from './access';
import {autoNumberText,normalizeAutoNumber,sanitizeAutoNumberPrefix,type AutoNumberConfig} from './auto-number';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT,normalizeValue,type Column} from './columns';
import type {DatabaseFilter,DatabaseSession,DatabaseValue} from './database-core';
import {CONTACT_TYPES} from './scalar-fields';
import {formulaChoiceResult} from './formula-choices';
import {evaluateAsyncExpression} from './async-expression';
import {asBoolean,isBlank,references,type Value} from './expression';
import {systemExpressionReader} from './system-expression-reader';
import {systemExpressionUser} from './system-user-settings';
import {applicationEq as eq} from './system-application-access';
import {recordSystemWorkflowEvent} from './system-automation-engine';
import {deleteManagedTableRow} from './system-managed-delete';
import {managedMutationRow,systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';

const unsupported=()=>new AuthError('ฟอร์มนี้มีการตั้งค่าที่รุ่นทดสอบยังไม่รองรับ',409);
const empty=(value:unknown)=>value==null||value==='';
const REF_SCAN_SIZE=200,REF_PAGE_SIZE=20;
const scalarFields=new Set(['text','longtext','number','decimal','price','percent','rating','duration','latlong','color','user','date','datetime','time','yesno','enum','enumlist','list','file','image','signature',...CONTACT_TYPES]);
const isPicker=(column:Column)=>column.type==='ref'||column.type==='list'&&!!column.ref_table;

function listIds(value:unknown,column:Column){
  let items:unknown=value??[];
  try{if(typeof items==='string')items=JSON.parse(items);}catch{throw new AuthError('รายการอ้างอิงไม่ถูกต้องสำหรับ '+column.label,422);}
  if(!Array.isArray(items)||items.length>100||items.some(item=>
    (typeof item!=='number'&&(typeof item!=='string'||!(/^[1-9]\d*$/.test(item))))||!Number.isSafeInteger(Number(item))||Number(item)<1)){
    throw new AuthError('รายการอ้างอิงไม่ถูกต้องหรือเกิน 100 รายการสำหรับ '+column.label,422);
  }
  return [...new Set(items.map(Number))];
}

async function formDefinition(session:DatabaseSession,context:ManagedRuntimeContext,name:string,editing=false){
  if(!IDENT.test(name))throw new AuthError('ชื่อฟอร์มไม่ถูกต้อง');
  const scoped=(table:string)=>applicationTable(context.application.id,table);
  const view=(await session.execute({
    kind:'select',table:scoped('_views'),columns:['table_name','kind','label','slice_name','columns_json','show_if','display_json'],
    filters:[eq('name',name)],limit:1,
  })).rows[0];
  const table=String(view?.table_name??'');
  const rights=tableAccess(context.access,table);
  if(!view||view.kind!=='form'||!IDENT.test(table)||!rights.read||!(editing?rights.update:rights.create)){
    throw new AuthError(editing?'ไม่มีสิทธิ์แก้ไขข้อมูลในฟอร์มนี้':'ไม่มีสิทธิ์เพิ่มข้อมูลในฟอร์มนี้',403);
  }
  const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
  const configuration=JSON.parse(String(view.display_json||'{}'));
  if(view.slice_name||view.show_if||configuration?.form_saved_action||configuration?.form_reopen||configuration?.form_tabs_enabled)throw unsupported();
  const ordered:unknown=JSON.parse(String(view.columns_json||'[]'));
  if(!Array.isArray(ordered)||ordered.some(column=>typeof column!=='string'))throw unsupported();
  const editable=columns.filter(column=>!column.is_virtual&&column.is_editable!==0&&column.is_editable!==false);
  const hasAutoNumber=(c:Column)=>{
    if(c.auto_number)return true;
    const raw=(c as Column&{auto_number_json?:string|null}).auto_number_json;
    return typeof raw==='string'&&!!raw.trim()&&raw.trim()!=='null';
  };
  if(columns.some(column=>!column.is_virtual&&(column.reset_on_edit||hasAutoNumber(column))))throw unsupported();
  const physicalOrder=ordered.filter(key=>!columns.some(column=>column.name===key&&column.is_virtual));
  const fields=ordered.length?physicalOrder.map(key=>editable.find(column=>column.name===key)):editable;
  if(!fields.length||fields.some(column=>!column||!(scalarFields.has(column.type)||isPicker(column))))throw unsupported();
  if(fields.some(column=>column&&['enum','enumlist'].includes(column.type)&&(column.ref_table||(!column.options?.trim()&&!column.valid_if?.trim()))))throw unsupported();
  if(columns.some(column=>!column.is_virtual&&(column.required||column.is_key)&&!fields.includes(column)))throw unsupported();
  return {table,label:String(view.label),fields:fields as Column[],columns,definition};
}

type ManagedFormDefinition=Awaited<ReturnType<typeof formDefinition>>;

async function insertDefaults(session:DatabaseSession,context:ManagedRuntimeContext,form:ManagedFormDefinition,input:Record<string,unknown>,options?:Awaited<ReturnType<typeof expressionEvalOptions>>){
  const row:Record<string,Value>={id:null},reader=systemExpressionReader(session,context),visiting=new Set<string>(),done=new Set<string>();
  async function resolve(name:string):Promise<void>{
    if(name==='id'||done.has(name))return;
    if(visiting.has(name))throw new AuthError('สูตรค่าเริ่มต้นอ้างอิงวนกัน',409);
    const field=form.fields.find(field=>field.name===name);
    if(!field)throw new AuthError('ไม่พบคอลัมน์ในสูตรค่าเริ่มต้น',409);
    visiting.add(name);
    let value=input[name];
    if(!Object.hasOwn(input,name)&&field.default_expr?.trim()){
      for(const dependency of references(field.default_expr))await resolve(dependency);
      options??=await expressionEvalOptions(session,context,form.table,form.columns);
      value=await evaluateAsyncExpression(field.default_expr,row,reader,options);
    }
    try{row[name]=normalizeValue(field,value);}catch{throw new AuthError('ค่าเริ่มต้นหรือค่าที่กรอกไม่ถูกต้องสำหรับ '+field.label,422);}
    visiting.delete(name);done.add(name);
  }
  for(const field of form.fields)await resolve(field.name);
  return {...Object.fromEntries(form.fields.map(field=>[field.name,row[field.name]])),...input};
}

async function insertCandidate(session:DatabaseSession,context:ManagedRuntimeContext,form:ManagedFormDefinition,input:Record<string,unknown>){
  let supplied={...input};
  const reader=systemExpressionReader(session,context),options=await expressionEvalOptions(session,context,form.table,form.columns);
  for(let pass=0;pass<=form.fields.length;pass++){
    const candidate=await insertDefaults(session,context,form,supplied,options);
    const row:Record<string,Value>={id:null,...Object.fromEntries(form.fields.map(field=>[field.name,normalizeValue(field,candidate[field.name])]))};
    const locked=new Set<string>();
    for(const field of form.fields){
      if(field.editable_if?.trim()&&!asBoolean(await evaluateAsyncExpression(field.editable_if,row,reader,options)))locked.add(field.name);
    }
    const next={...supplied};
    for(const name of locked)delete next[name];
    const baseline=await insertDefaults(session,context,form,next,options);
    for(const field of form.fields)if(locked.has(field.name)&&Object.hasOwn(input,field.name)&&JSON.stringify(normalizeValue(field,input[field.name]))!==JSON.stringify(normalizeValue(field,baseline[field.name])))throw new AuthError('กำหนดค่า '+field.label+' ไม่ได้ตามเงื่อนไข Editable_If',403);
    if(Object.keys(next).length===Object.keys(supplied).length)return baseline;
    supplied=next;
  }
  throw new AuthError('เงื่อนไขการแก้ไขของฟอร์มเพิ่มอ้างอิงวนกัน',409);
}

export async function systemManagedRequired(session:DatabaseSession,context:ManagedRuntimeContext,name:string,input:Record<string,unknown>,id?:number){
  const form=await formDefinition(session,context,name,id!==undefined);
  const current=id===undefined?null:await managedMutationRow(session,context,form.table,form.columns,id,'update');
  const row:Record<string,Value>={id:id??null};
  for(const field of form.fields){
    try{row[field.name]=normalizeValue(field,input[field.name]);}
    catch{throw new AuthError('กรุณาตรวจค่าของ '+field.label,422);}
    if(isPicker(field)&&!isBlank(row[field.name])){
      const reader=await referenceReader(session,context,field);
      for(const value of Array.isArray(row[field.name])?row[field.name] as string[]:[row[field.name]]){
        if(!await selectableReference(session,reader,Number(value)))throw new AuthError('ไม่มีสิทธิ์เลือกข้อมูลอ้างอิง',403);
      }
    }
  }
  const reader=systemExpressionReader(session,context),now=new Date();
  const actor=await systemExpressionUser(session,context.application.id,context.user,context.access);
  const fields=[];
  const options={now,tableName:form.table,refTables:Object.fromEntries(form.columns.filter(column=>column.type==='ref'&&column.ref_table).map(column=>[column.name,column.ref_table!])),...actor};
  const before=current?{id:id!,...Object.fromEntries(form.columns.filter(column=>!column.is_virtual).map(column=>[column.name,normalizeValue(column,current.row[column.name])]))}:null;
  for(const field of form.fields){
    const conditional=field.required_if?.trim()?asBoolean(await evaluateAsyncExpression(field.required_if,row,reader,{
      now,tableName:form.table,refTables:Object.fromEntries(form.columns.filter(column=>column.type==='ref'&&column.ref_table).map(column=>[column.name,column.ref_table!])),
      ...actor,
    })):false;
    const editable=!field.editable_if?.trim()||asBoolean(await evaluateAsyncExpression(field.editable_if,row,reader,options))&&(!before||asBoolean(await evaluateAsyncExpression(field.editable_if,before,reader,options)));
    const visible=!field.show_if?.trim()||asBoolean(await evaluateAsyncExpression(field.show_if,{...row,_THIS:row[field.name]},reader,options));
    const dynamic=field.valid_if?.trim()&&['enum','enumlist'].includes(field.type)?formulaChoiceResult(field.type,row[field.name],await evaluateAsyncExpression(field.valid_if,{...row,_THIS:row[field.name]},reader,options)).choices:undefined;
    fields.push({name:field.name,required:!!(field.required||field.is_key||conditional),editable,visible,choices:dynamic});
  }
  return {fields};
}

async function referenceReader(session:DatabaseSession,context:ManagedRuntimeContext,column:Column){
  const target=column.ref_table;
  if(!target||!IDENT.test(target)||!tableAccess(context.access,target).read)throw new AuthError('ไม่มีสิทธิ์ดูตารางอ้างอิง',403);
  const {columns}=await systemManagedTableColumns(session,context.application.id,target);
  const physical=columns.filter(field=>!field.is_virtual),label=physical.find(field=>field.is_label)?.name??'id';
  const rule=context.access.owner||context.access.builder?'':context.access.rowRules?.[target+':read']||'';
  const allowed=rule?await systemRowPredicate(session,rule,physical,context.user,context.access):()=>true;
  const names=[...new Set(['id',...(rule?physical.map(field=>field.name):[label])])];
  const textColumns=names.filter(name=>name==='id'||physical.some(field=>field.name===name&&['user','ref'].includes(field.type)));
  return {target,label,allowed,query:{kind:'select' as const,table:'t_'+target,columns:names,textColumns}};
}

async function referencePage(session:DatabaseSession,reader:Awaited<ReturnType<typeof referenceReader>>,search='',after=0){
  const {label,allowed,query}=reader;
  const matches:DatabaseFilter[][]=[[{column:label,operator:'asciiContains',value:search}]];
  const id=Number(search);
  if(/^\d+$/.test(search)&&Number.isSafeInteger(id)&&id>0)matches.push([eq('id',id)]);
  const {rows}=await session.execute({
    ...query,filters:[{column:'id',operator:'gt',value:after},{column:'id',operator:'lte',value:Number.MAX_SAFE_INTEGER}],
    anyOf:search?matches:undefined,limit:REF_SCAN_SIZE+1,order:[{column:'id'}],
  });
  const options:{id:number;label:string}[]=[];
  let consumed=0,lastId=after;
  while(consumed<Math.min(rows.length,REF_SCAN_SIZE)&&options.length<REF_PAGE_SIZE){
    const row=rows[consumed++];
    lastId=Number(row.id);
    if(allowed(row))options.push({id:lastId,label:String(row[label]??row.id)});
  }
  return {options,nextAfter:consumed<rows.length?lastId:null};
}

function refDependencies(column:Column){
  if(!column.valid_if?.trim())return [];
  try{
    return [...new Set(references(column.valid_if).map(name=>name==='_THIS'?column.name:name))].sort();
  }catch{
    throw new AuthError('ประเมิน valid_if ของ '+column.label+' ไม่สำเร็จ กรุณาตรวจสูตร',422);
  }
}

async function filteredReferenceReader(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  form:ManagedFormDefinition,
  column:Column,
  raw:Record<string,unknown>,
  options:{checkReferences?:boolean;id?:number;fallback?:Record<string,unknown>|null}={},
){
  const base=await referenceReader(session,context,column);
  if(!column.valid_if?.trim())return {...base,deps:[] as string[],scopeKey:''};
  const deps=refDependencies(column);
  const editable=new Set(form.fields.map(field=>field.name));
  const row:Record<string,Value>={id:options.id??(raw.id==null?null:Number(raw.id))};
  for(const name of deps){
    if(name==='id')continue;
    const field=form.columns.find(item=>!item.is_virtual&&item.name===name);
    if(!field)continue;
    const source=editable.has(name)?raw[name]:(options.fallback?.[name]??raw[name]);
    try{row[name]=normalizeValue(field,source);}
    catch{throw new AuthError('กรุณาตรวจค่าของ '+field.label,422);}
    if(options.checkReferences&&isPicker(field)&&!isBlank(row[name])){
      const depReader=await referenceReader(session,context,field);
      for(const value of Array.isArray(row[name])?row[name] as string[]:[row[name]]){
        if(!await selectableReference(session,depReader,Number(value)))throw new AuthError('ไม่มีสิทธิ์เลือกข้อมูลอ้างอิง',403);
      }
    }
  }
  const scopeKey=deps.length?createHash('sha256').update(JSON.stringify(deps.map(name=>[name,row[name]??null]))).digest('hex'):'';
  const actor=await systemExpressionUser(session,context.application.id,context.user,context.access);
  let result:Value;
  try{
    result=await evaluateAsyncExpression(column.valid_if,{...row,_THIS:row[column.name]},systemExpressionReader(session,context),{
      now:new Date(),tableName:form.table,refTables:Object.fromEntries(form.columns.filter(field=>field.type==='ref'&&field.ref_table).map(field=>[field.name,field.ref_table!])),
      ...actor,
      ...(column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:{}),
    });
  }catch(error){
    if(error instanceof AuthError)throw error;
    throw new AuthError('ประเมิน valid_if ของ '+column.label+' ไม่สำเร็จ กรุณาตรวจสูตร',422);
  }
  const choices=formulaChoiceResult(column.type,row[column.name],result).choices;
  if(!choices)return {...base,deps,scopeKey};
  const ids=new Set(choices);
  return {...base,deps,scopeKey,allowed:(value:Record<string,unknown>)=>base.allowed(value)&&ids.has(String(value.id))};
}

export async function systemManagedRefOptions(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  name:string,
  field:string,
  search:string,
  after:number|((scopeKey:string)=>number),
  id?:number,
  input?:Record<string,unknown>,
){
  const form=await formDefinition(session,context,name,id!==undefined);
  const current=id===undefined?null:await managedMutationRow(session,context,form.table,form.columns,id,'update');
  const column=form.fields.find(column=>column.name===field&&isPicker(column));
  if(!column)throw new AuthError('ไม่พบช่อง Ref ในฟอร์มนี้');
  const raw=input??current?.row??await insertDefaults(session,context,form,{});
  const reader=await filteredReferenceReader(session,context,form,column,raw,{checkReferences:input!==undefined,id,fallback:current?.row});
  const start=typeof after==='function'?after(reader.scopeKey):after;
  const page=await referencePage(session,reader,search,start);
  return {...page,scopeKey:reader.scopeKey};
}

export async function systemManagedForm(session:DatabaseSession,context:ManagedRuntimeContext,name:string,id?:number){
  const form=await formDefinition(session,context,name,id!==undefined);
  const current=id===undefined?null:await managedMutationRow(session,context,form.table,form.columns,id,'update');
  const defaults=current?null:await insertDefaults(session,context,form,{});
  const fields=[];
  for(const column of form.fields){
    const value=current?current.row[column.name]:defaults?.[column.name];
    const formatted=value==null?'':column.type==='number'||column.type==='decimal'?String(Number(value)):String(value);
    const choices=['enum','enumlist'].includes(column.type)?[...new Set((column.options||'').split(',').map(value=>value.trim()).filter(Boolean))]:[];
    const field={name:column.name,label:column.label,type:column.type,required:!!(column.required||column.is_key),value:formatted,choices};
    let selectedChoices:string[]=[];
    if(column.type==='enumlist'){
      try{selectedChoices=normalizeValue(column,value) as string[];}
      catch{throw new AuthError('ค่าเดิมไม่อยู่ในตัวเลือกของ '+column.label,409);}
    }
    if(column.valid_if?.trim()&&['enum','enumlist'].includes(column.type)){
      for(const selected of column.type==='enumlist'?selectedChoices:formatted?[formatted]:[])if(!choices.includes(selected))choices.push(selected);
    }
    if(column.type==='enum'&&!column.valid_if?.trim()&&formatted&&!choices.includes(formatted))throw new AuthError('ค่าเดิมไม่อยู่ในตัวเลือกของ '+column.label,409);
    if(!isPicker(column)){fields.push({...field,selectedChoices,selectedIds:[],options:[],nextAfter:null,scopeKey:'',refDeps:[] as string[]});continue;}
    const reader=await filteredReferenceReader(session,context,form,column,current?.row??defaults??{},{id});
    const page=await referencePage(session,reader);
    const selectedIds=column.type==='list'?listIds(value,column):field.value?[Number(field.value)]:[];
    const firstOptions=new Map(page.options.map(option=>[option.id,option]));
    const selected=[];
    for(const id of selectedIds){
      const option=firstOptions.get(id);
      if(option){selected.push(option);firstOptions.delete(id);continue;}
      const row=await selectableReference(session,reader,id);
      if(!row)throw new AuthError('ค่าอ้างอิงเดิมของ '+column.label+' ไม่พร้อมใช้งานในฟอร์มนี้',409);
      selected.push({id,label:String(row[reader.label]??row.id)});
    }
    const options=column.type==='list'?[...selected,...firstOptions.values()]
      :selected.length&&firstOptions.size===page.options.length?[...selected,...page.options]:page.options;
    const refDeps=reader.deps.filter(dep=>dep!=='id'&&form.fields.some(item=>item.name===dep));
    fields.push({...field,...page,scopeKey:reader.scopeKey,refDeps,selectedChoices,selectedIds,options});
  }
  return {name,label:form.label,fields,id:id??null,version:current?.version??null};
}

async function selectableReference(session:DatabaseSession,reader:Awaited<ReturnType<typeof referenceReader>>,id:number,lock?:'update'){
  if(!Number.isSafeInteger(id)||id<1)return undefined;
  const row=(await session.execute({...reader.query,filters:[eq('id',id)],limit:1,lock})).rows[0];
  return row&&reader.allowed(row)?row:undefined;
}

async function formValues(session:DatabaseSession,context:ManagedRuntimeContext,form:ManagedFormDefinition,input:Record<string,unknown>,id?:number,before?:Record<string,unknown>,trustedLink?:{column:string;id:number}){
  if(Object.keys(input).some(key=>!form.fields.some(column=>column.name===key)))throw new AuthError('ข้อมูลมีคอลัมน์ที่ไม่ได้อยู่ในฟอร์ม');
  const values:Record<string,DatabaseValue>=Object.create(null);
  for(const column of form.fields){
    const value=input[column.name];
    if(column.type==='list'){
      if(column.ref_table){
        const ids=listIds(value,column);
        if(!ids.length&&(column.required||column.is_key))throw new AuthError('กรุณากรอก '+column.label,422);
        if(ids.length){
          const reader=await referenceReader(session,context,column);
          for(const id of [...ids].sort((a,b)=>a-b)){
            if(!await selectableReference(session,reader,id,'update'))throw new AuthError('ไม่พบข้อมูลอ้างอิงหรือไม่มีสิทธิ์เลือกข้อมูลนี้',403);
          }
        }
        values[column.name]=JSON.stringify(ids.map(String));
      }else{
        let items:unknown[];
        try{items=normalizeValue(column,empty(value)?[]:value) as unknown[];}
        catch{throw new AuthError('ค่าไม่ถูกต้องสำหรับ '+column.label+' กรุณากรอกเป็นรายการ JSON เช่น ["ค่าแรก","ค่าที่สอง"]',422);}
        if(!items.length&&(column.required||column.is_key))throw new AuthError('กรุณากรอก '+column.label,422);
        values[column.name]=JSON.stringify(items);
      }
      continue;
    }
    if(empty(value)&&(column.required||column.is_key))throw new AuthError('กรุณากรอก '+column.label,422);
    let normalized;
    try{normalized=normalizeValue(column,value);}catch{throw new AuthError('ค่าไม่ถูกต้องสำหรับ '+column.label,422);}
    if(column.type==='enumlist'){
      const items=normalized as string[];
      if(!items.length&&(column.required||column.is_key))throw new AuthError('กรุณากรอก '+column.label,422);
      values[column.name]=JSON.stringify(items);
      continue;
    }
    if(normalized===null&&(column.required||column.is_key))throw new AuthError('กรุณากรอก '+column.label,422);
    if(normalized!==null&&typeof normalized!=='string'&&typeof normalized!=='number')throw unsupported();
    if(column.type==='ref'&&normalized!==null){
      if(!(trustedLink&&column.name===trustedLink.column&&Number(normalized)===trustedLink.id)){
        const reader=await referenceReader(session,context,column);
        if(!await selectableReference(session,reader,Number(normalized),'update'))throw new AuthError('ไม่พบข้อมูลอ้างอิงหรือไม่มีสิทธิ์เลือกข้อมูลนี้',403);
      }
    }
    values[column.name]=normalized;
  }
  const rules=form.fields.filter(column=>column.valid_if?.trim()||column.required_if?.trim()||column.editable_if?.trim()||column.show_if?.trim());
  if(rules.length){
    const row:Record<string,Value>={id:id??null,...Object.fromEntries(form.fields.map(column=>[column.name,normalizeValue(column,values[column.name])]))};
    const reader=systemExpressionReader(session,context),now=new Date();
    const actor=await systemExpressionUser(session,context.application.id,context.user,context.access);
    const virtualCols=form.columns.filter(column=>column.is_virtual&&column.virtual_expr?.trim());
    if(virtualCols.length){
      const refTables=Object.fromEntries(form.columns.filter(column=>column.type==='ref'&&column.ref_table).map(column=>[column.name,column.ref_table!]));
      for(const vc of virtualCols)row[vc.name]=['list','enumlist'].includes(vc.type)?[]:null;
      for(const vc of virtualCols){
        try{
          const computed=await evaluateAsyncExpression(vc.virtual_expr!,row,reader,{now,tableName:form.table,refTables,...actor});
          row[vc.name]=normalizeValue(vc,computed);
        }catch{/* keep default []/null */}
      }
    }
    const condition=async(column:Column,field:'valid_if'|'required_if'|'editable_if'|'show_if',source=row)=>{
      try{
        const result=await evaluateAsyncExpression(column[field]!,field==='editable_if'?source:{...source,_THIS:source[column.name]},reader,{
          now,tableName:form.table,refTables:Object.fromEntries(form.columns.filter(column=>column.type==='ref'&&column.ref_table).map(column=>[column.name,column.ref_table!])),
          ...actor,
          ...(field==='valid_if'&&column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:{}),
        });
        return field==='valid_if'?formulaChoiceResult(column.type,source[column.name],result).valid:asBoolean(result);
      }catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมิน '+field+' ของ '+column.label+' ไม่สำเร็จ กรุณาตรวจสูตร',422);}
    };
    for(const column of rules){
      if(column.show_if?.trim())await condition(column,'show_if');
      if(before&&column.editable_if?.trim()&&JSON.stringify(normalizeValue(column,before[column.name]))!==JSON.stringify(row[column.name])){
        const previous:Record<string,Value>={id:id??null,...Object.fromEntries(form.columns.filter(column=>!column.is_virtual).map(column=>[column.name,normalizeValue(column,before[column.name])]))};
        if(!await condition(column,'editable_if')||!await condition(column,'editable_if',previous))throw new AuthError('แก้ไข '+column.label+' ไม่ได้ตามเงื่อนไข Editable_If',403);
      }
      if(column.required_if?.trim()&&await condition(column,'required_if')&&isBlank(row[column.name]))throw new AuthError('กรุณากรอก '+column.label,422);
      if(column.valid_if?.trim()&&!await condition(column,'valid_if'))throw new AuthError(column.invalid_value_error?.trim()||column.label+' ไม่ผ่านเงื่อนไข Valid_If',422);
    }
  }
  return values;
}

const MAX_CHILD_GROUPS=20,MAX_CHILD_RECORDS=200,MAX_CHILD_DEPTH=8;
type ChildWriteState={depth:number;budget:{count:number}};

async function childTableFormDefinition(session:DatabaseSession,context:ManagedRuntimeContext,table:string,editing:boolean):Promise<ManagedFormDefinition>{
  if(!IDENT.test(table))throw new AuthError('ชื่อตารางรายการลูกไม่ถูกต้อง');
  const rights=tableAccess(context.access,table);
  if(!rights.read||!(editing?rights.update:rights.create)){
    throw new AuthError(editing?'ไม่มีสิทธิ์แก้ไขรายการลูกในตารางนี้':'ไม่มีสิทธิ์เพิ่มรายการลูกในตารางนี้',403);
  }
  const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  if(!physical.length||physical.some(column=>!(scalarFields.has(column.type)||isPicker(column))))throw unsupported();
  return {table,label:String(definition.label??table),fields:physical,columns,definition};
}

export async function expressionEvalOptions(session:DatabaseSession,context:ManagedRuntimeContext,tableName:string,columns:Column[],now=new Date()){
  const actor=await systemExpressionUser(session,context.application.id,context.user,context.access);
  return {
    now,tableName,
    refTables:Object.fromEntries(columns.filter(column=>column.type==='ref'&&column.ref_table).map(column=>[column.name,column.ref_table!])),
    ...actor,
  };
}

export async function loadNormalizedRow(session:DatabaseSession,table:string,columns:Column[],id:number){
  const physical=columns.filter(column=>!column.is_virtual);
  const raw=(await session.execute({
    kind:'select',table:'t_'+table,columns:['id',...physical.map(column=>column.name)],
    textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
    filters:[eq('id',id)],limit:1,
  })).rows[0];
  if(!raw)return null;
  return {id,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))} as Record<string,Value>;
}

async function assertSystemParentParts(session:DatabaseSession,context:ManagedRuntimeContext,parentTable:string,parentColumns:Column[],parentId:number){
  const links=(await session.execute({
    kind:'select',table:'_columns',columns:['table_name','name'],
    filters:[eq('type','ref'),eq('is_virtual',0),eq('ref_table',parentTable)],
    anyOf:[[eq('related_required',1)],[eq('is_part_of',1)]],
    order:[{column:'table_name'},{column:'name'}],limit:MAX_CHILD_RECORDS+1,
  })).rows;
  if(links.length>MAX_CHILD_RECORDS)throw new AuthError('รายการลูกเกินจำนวนที่รองรับ',409);
  const checks:{table:string;link:Column}[]=[];
  for(const item of links){
    if(typeof item.table_name!=='string'||!IDENT.test(item.table_name)||typeof item.name!=='string'||!IDENT.test(item.name))continue;
    const {columns}=await systemManagedTableColumns(session,context.application.id,item.table_name);
    const link=columns.find(column=>column.name===item.name);
    if(link&&(link.related_required||(link.is_part_of&&link.part_valid_if?.trim())))checks.push({table:item.table_name,link});
  }
  if(!checks.length)return;
  const parentRow=await loadNormalizedRow(session,parentTable,parentColumns,parentId);
  if(!parentRow)return;
  const reader=systemExpressionReader(session,context);
  const options=await expressionEvalOptions(session,context,parentTable,parentColumns);
  for(const {table,link} of checks){
    const childIds:string[]=[];
    let after:string|number=0;
    for(;;){
      const {rows}=await session.execute({
        kind:'select',table:'t_'+table,columns:['id'],textColumns:['id'],
        filters:[eq(link.name,parentId),{column:'id',operator:'gt',value:after}],order:[{column:'id'}],limit:500,
      });
      for(const row of rows){after=String(row.id);childIds.push(after);}
      if(childIds.length>10000)throw new AuthError('จำนวนรายการลูกเกินขีดจำกัดที่รองรับ',409);
      if(rows.length<500)break;
    }
    if(link.related_required&&!childIds.length){
      throw new AuthError('รายการที่เกี่ยวข้อง '+table+' · '+link.label+' ต้องมีข้อมูลอย่างน้อย 1 รายการก่อนบันทึก',422);
    }
    if(link.is_part_of&&link.part_valid_if?.trim()){
      let valid:boolean;
      try{valid=asBoolean(await evaluateAsyncExpression(link.part_valid_if,{...parentRow,_THIS:childIds},reader,options));}
      catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมินเงื่อนไขรายการลูก '+table+' ไม่สำเร็จ กรุณาตรวจสูตร',422);}
      if(!valid){
        throw new AuthError(link.part_invalid_value_error?.trim()||'รายการลูก '+table+' ไม่ผ่าน Valid_If กรุณาตรวจจำนวนรายการหรือเงื่อนไขที่กำหนด',422);
      }
    }
  }
}

async function writeSystemChildGroups(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  parentTable:string,
  parentColumns:Column[],
  parentId:number,
  groups:unknown,
  state:ChildWriteState,
){
  if(groups===undefined||(Array.isArray(groups)&&!groups.length)){
    await assertSystemParentParts(session,context,parentTable,parentColumns,parentId);
    return;
  }
  if(state.depth>=MAX_CHILD_DEPTH)throw new AuthError('ความลึกของรายการลูกเกินขีดจำกัดที่รองรับ',409);
  if(!Array.isArray(groups)||groups.length>MAX_CHILD_GROUPS)throw new AuthError('รายการลูกต้องเป็นชุดข้อมูลไม่เกิน 20 ตาราง');
  const parentRow=await loadNormalizedRow(session,parentTable,parentColumns,parentId);
  if(!parentRow)throw new AuthError('ไม่พบแถวแม่สำหรับบันทึกรายการลูก',404);
  const reader=systemExpressionReader(session,context);
  const evalOptions=await expressionEvalOptions(session,context,parentTable,parentColumns);
  const evaluateParent=async(source:string|null|undefined)=>{
    if(!source?.trim())return true;
    try{return asBoolean(await evaluateAsyncExpression(source,parentRow,reader,evalOptions));}
    catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมินเงื่อนไขรายการลูกไม่สำเร็จ กรุณาตรวจสูตร',422);}
  };
  const seen=new Set<string>();
  for(const group of groups){
    if(!group||typeof group!=='object'||Array.isArray(group))throw new AuthError('รูปแบบรายการลูกไม่ถูกต้อง');
    const {table,column,records}=group as {table?:unknown;column?:unknown;records?:unknown};
    if(typeof table!=='string'||!IDENT.test(table)||typeof column!=='string'||!IDENT.test(column)||!Array.isArray(records)||records.length>MAX_CHILD_RECORDS){
      throw new AuthError('รูปแบบรายการลูกไม่ถูกต้อง เพิ่มได้ไม่เกิน 200 รายการต่อชุด');
    }
    const key=table+':'+column;
    if(seen.has(key))throw new AuthError('ชุดรายการลูกซ้ำ');
    seen.add(key);
    const {columns:childColumns}=await systemManagedTableColumns(session,context.application.id,table);
    const link=childColumns.find(item=>item.name===column&&item.type==='ref'&&!item.is_virtual&&(item.is_part_of||item.related_required)&&item.ref_table===parentTable);
    if(!link)throw new AuthError('Ref นี้ไม่ได้กำหนดเป็นรายการลูกในฟอร์มของตารางแม่');
    if(!records.length)continue;
    if(!await evaluateParent(link.part_show_if))throw new AuthError('ส่วนรายการลูกไม่ผ่านเงื่อนไขแสดงผล กรุณาตรวจข้อมูลตารางแม่',422);
    const rowIds=new Set<number>();
    for(const record of records){
      if(++state.budget.count>MAX_CHILD_RECORDS)throw new AuthError('บันทึกเพิ่มหรือแก้ไขรายการลูกพร้อมกันได้ไม่เกิน 200 รายการ');
      if(!record||typeof record!=='object'||Array.isArray(record))throw new AuthError('ข้อมูลรายการลูกไม่ถูกต้อง');
      const {id:childId,deleted,values:rawValues}=record as {id?:unknown;deleted?:unknown;values?:unknown};
      if(deleted!==undefined&&typeof deleted!=='boolean')throw new AuthError('ข้อมูลรายการลูกไม่ถูกต้อง');
      if(childId!==undefined){
        if(typeof childId!=='number'||!Number.isSafeInteger(childId)||childId<1||rowIds.has(childId))throw new AuthError('ID รายการลูกไม่ถูกต้องหรือซ้ำ');
        rowIds.add(childId);
        const existing=(await session.execute({kind:'select',table:'t_'+table,columns:[link.name],textColumns:[link.name],filters:[eq('id',childId)],limit:1})).rows[0];
        if(!existing||Number(existing[link.name])!==parentId)throw new AuthError('รายการลูกไม่ได้อยู่ในแถวแม่ที่กำลังบันทึก',403);
      }else if(deleted){
        continue;
      }else if(!await evaluateParent(link.part_add_if)){
        throw new AuthError('ไม่ผ่านเงื่อนไขเพิ่มรายการลูก กรุณาตรวจข้อมูลตารางแม่',422);
      }
      if(deleted){
        await deleteManagedTableRow(session,context,table,childId as number,{execute:true,allowParentPart:{table:parentTable,id:parentId}});
        continue;
      }
      if(!rawValues||typeof rawValues!=='object'||Array.isArray(rawValues))throw new AuthError('ข้อมูลรายการลูกไม่ถูกต้อง');
      const {__children:nestedChildren,...rawChildInput}=rawValues as Record<string,unknown>;
      const childForm=await childTableFormDefinition(session,context,table,childId!==undefined);
      const childPhysicalSet=new Set(childForm.fields.map(c=>c.name));
      const childVirtualSet=new Set(childForm.columns.filter(c=>c.is_virtual).map(c=>c.name));
      const childInput:Record<string,unknown>={};
      for(const [k,v] of Object.entries(rawChildInput)){
        if(childPhysicalSet.has(k))childInput[k]=v;
        else if(k==='id'||k.startsWith('__')||k.endsWith('_label')||childVirtualSet.has(k))continue;
        else childInput[k]=v;
      }
      const forcedInput={...childInput,[link.name]:parentId};
      const nextState:ChildWriteState={depth:state.depth+1,budget:state.budget};
      if(childId===undefined){
        const childAuto=await allocateSystemAutoNumbers(session,childForm.table,childForm.fields,forcedInput,context,childForm.columns);
        const candidate=await insertCandidate(session,context,childForm,{...forcedInput,...childAuto});
        const values=await formValues(session,context,childForm,candidate,undefined,undefined,{column:link.name,id:parentId});
        const childCreateIf=typeof childForm.definition.create_if==='string'?childForm.definition.create_if.trim():'';
        if(childCreateIf){
          const cReader=systemExpressionReader(session,context);
          const cEvalOpts=await expressionEvalOptions(session,context,childForm.table,childForm.columns);
          if(!asBoolean(await evaluateAsyncExpression(childCreateIf,{id:null,...values},cReader,cEvalOpts))){
            throw new AuthError(String(childForm.definition.create_error||'ไม่สามารถเพิ่มรายการลูกได้ตามเงื่อนไข'),403);
          }
        }
        const rowRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[childForm.table+':create'];
        if(typeof rowRule==='string'&&rowRule.trim()){
          const allowed=await systemRowPredicate(session,rowRule,childForm.columns,context.user,context.access);
          if(!allowed(values))throw new AuthError('ไม่มีสิทธิ์เพิ่มรายการลูกตามเงื่อนไขระดับแถว',403);
        }
        const {rows}=await session.execute({kind:'insert',table:'t_'+childForm.table,values,returning:['id']});
        const newChildId=Number(rows[0].id);
        await writeSystemChildGroups(session,context,childForm.table,childForm.columns,newChildId,nestedChildren,nextState);
        await recordSystemWorkflowEvent(session,context,childForm.table,'create',{id:newChildId,...values});
      }else{
        const current=await managedMutationRow(session,context,childForm.table,childForm.columns,childId as number,'update','update');
        const values=await formValues(session,context,childForm,forcedInput,childId as number,current.row,{column:link.name,id:parentId});
        if(!current.allows({...current.row,...values}))throw new AuthError('ข้อมูลรายการลูกไม่ผ่านเงื่อนไขสิทธิ์ระดับแถว',403);
        const result=await session.execute({kind:'update',table:'t_'+childForm.table,values,filters:[eq('id',childId as number)]});
        if(result.affected!==1)throw new AuthError('บันทึกการแก้ไขรายการลูกไม่ได้ กรุณาเปิดรายการใหม่',409);
        await writeSystemChildGroups(session,context,childForm.table,childForm.columns,childId as number,nestedChildren,nextState);
        await recordSystemWorkflowEvent(session,context,childForm.table,'update',{...current.row,...values,id:childId as number},current.row);
      }
    }
  }
  await assertSystemParentParts(session,context,parentTable,parentColumns,parentId);
}

async function allocateSystemAutoNumbers(
  session:DatabaseSession,
  table:string,
  physical:Column[],
  input:Record<string,unknown>,
  context?:ManagedRuntimeContext,
  allColumns?:Column[],
){
  const generated:Record<string,string>={};
  let reader:ReturnType<typeof systemExpressionReader>|undefined;
  let evalOpts:Awaited<ReturnType<typeof expressionEvalOptions>>|undefined;
  for(const col of physical){
    const rawJson=(col as Column&{auto_number_json?:string|null}).auto_number_json;
    let parsed:unknown=col.auto_number??null;
    if(!parsed&&typeof rawJson==='string'&&rawJson.trim()&&rawJson.trim()!=='null'){
      try{parsed=JSON.parse(rawJson);}catch{parsed=null;}
    }
    if(!parsed)continue;
    let config:AutoNumberConfig|null=null;
    try{config=normalizeAutoNumber(parsed,col);}catch{config=null;}
    if(!config)continue;
    if(input[col.name]!=null&&String(input[col.name]).trim()!=='')continue;
    let resolvedPrefix=config.prefix;
    if(config.prefix_mode==='formula'&&config.prefix_expr?.trim()){
      if(!context)throw new AuthError('ไม่พบข้อมูลบริบทสำหรับคำนวณสูตรข้อความนำหน้าเลขรัน',500);
      reader??=systemExpressionReader(session,context);
      evalOpts??=await expressionEvalOptions(session,context,table,allColumns??physical);
      const evalRow:Record<string,Value>={
        id:null,
        ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,input[c.name])])),
        ...generated,
      };
      try{
        const val=await evaluateAsyncExpression(config.prefix_expr,evalRow,reader,evalOpts);
        resolvedPrefix=sanitizeAutoNumberPrefix(val);
      }catch(e){
        throw new AuthError('คำนวณสูตรข้อความนำหน้าเลขรันไม่สำเร็จ: '+(e instanceof Error?e.message:''),422);
      }
    }
    let maxNum=0;
    let after:number|string=0;
    for(;;){
      const {rows}=await session.execute({
        kind:'select',table:'t_'+table,columns:['id',col.name],textColumns:['id'],
        filters:[{column:'id',operator:'gt',value:after}],order:[{column:'id'}],limit:1000,
      });
      if(!rows.length)break;
      for(const r of rows){
        after=String(r.id);
        const val=typeof r[col.name]==='string'?String(r[col.name]):'';
        if(!val.startsWith(resolvedPrefix)||(config.suffix&&!val.endsWith(config.suffix)))continue;
        const body=val.slice(resolvedPrefix.length,config.suffix?val.length-config.suffix.length:val.length);
        if(/^\d+$/.test(body)){
          const n=Number(body);
          if(Number.isSafeInteger(n)&&n>maxNum)maxNum=n;
        }
      }
      if(rows.length<1000)break;
    }
    let next=Math.max(maxNum+1,config.start);
    for(let attempts=0;attempts<1000;attempts++,next++){
      const candidate=autoNumberText(config,next,resolvedPrefix);
      const exists=(await session.execute({
        kind:'select',table:'t_'+table,columns:['id'],filters:[eq(col.name,candidate)],limit:1,
      })).rows.length>0;
      if(!exists){generated[col.name]=candidate;break;}
    }
    if(!generated[col.name])throw new AuthError('ไม่สามารถสร้างเลขรันอัตโนมัติที่ไม่ซ้ำได้สำหรับ '+col.label,409);
  }
  return generated;
}

export async function prepareManagedActionInsert(session:DatabaseSession,context:ManagedRuntimeContext,table:string,input:Record<string,unknown>){
  const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  const physicalSet=new Set(physical.map(c=>c.name));
  const virtualSet=new Set(columns.filter(c=>c.is_virtual).map(c=>c.name));
  const cleanInput:Record<string,unknown>={};
  for(const [k,v] of Object.entries(input)){
    if(physicalSet.has(k))cleanInput[k]=v;
    else if(k==='id'||k.startsWith('__')||k.endsWith('_label')||virtualSet.has(k))continue;
    else cleanInput[k]=v;
  }
  const form:ManagedFormDefinition={table,label:String(definition.label??table),fields:physical,columns,definition};
  const defaultedBeforeAuto=await insertDefaults(session,context,form,cleanInput);
  const autoNumbers=await allocateSystemAutoNumbers(session,table,physical,defaultedBeforeAuto,context,columns);
  const defaulted={...defaultedBeforeAuto,...autoNumbers};
  const values=await formValues(session,context,form,defaulted);
  const {access,user}=context;
  const createIf=typeof definition.create_if==='string'?definition.create_if.trim():'';
  if(createIf){
    const reader=systemExpressionReader(session,context);
    const evalOpts=await expressionEvalOptions(session,context,table,columns);
    const createOk=asBoolean(await evaluateAsyncExpression(createIf,{id:null,...values},reader,evalOpts));
    if(!createOk)throw new AuthError(String(definition.create_error||'ไม่สามารถเพิ่มข้อมูลได้ตามเงื่อนไข'),403);
  }
  const rowRule=access.owner||access.builder?'':access.rowRules?.[table+':create'];
  if(typeof rowRule==='string'&&rowRule.trim()){
    const allowed=await systemRowPredicate(session,rowRule,columns,user,access);
    if(!allowed(values))throw new AuthError('ไม่มีสิทธิ์เพิ่มข้อมูลตามเงื่อนไขระดับแถว',403);
  }
  return {columns,values};
}

export async function insertManagedActionRow(session:DatabaseSession,context:ManagedRuntimeContext,table:string,input:Record<string,unknown>){
  const {columns,values}=await prepareManagedActionInsert(session,context,table,input);
  const {rows}=await session.execute({kind:'insert',table:'t_'+table,values,returning:['id']});
  const id=Number(rows[0].id);
  await assertSystemParentParts(session,context,table,columns,id);
  await recordSystemWorkflowEvent(session,context,table,'create',{id,...values});
  return {id:String(rows[0].id)};
}

export function saveManagedTableChildren(session:DatabaseSession,context:ManagedRuntimeContext,table:string,columns:Column[],id:number,groups:unknown){
  return writeSystemChildGroups(session,context,table,columns,id,groups,{depth:0,budget:{count:0}});
}

export async function updateManagedActionRow(session:DatabaseSession,context:ManagedRuntimeContext,table:string,id:number,updates:Record<string,unknown>,children?:unknown){
  const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  if(!Object.keys(updates).length)return {id:String(id)};
  if(Object.keys(updates).some(key=>!physical.some(column=>column.name===key)))throw new AuthError('Action อ้างอิงคอลัมน์ที่แก้ไขไม่ได้ กรุณาแก้การตั้งค่า Action');
  const current=await managedMutationRow(session,context,table,columns,id,'update','update');
  const form:ManagedFormDefinition={table,label:String(definition.label??table),fields:physical,columns,definition};
  const merged={...Object.fromEntries(physical.map(column=>[column.name,current.row[column.name]])),...updates};
  const allValues=await formValues(session,context,form,merged,id);
  const dbValues:Record<string,DatabaseValue>=Object.fromEntries(Object.keys(updates).map(key=>[key,allValues[key]]));
  if(!current.allows({...current.row,...dbValues}))throw new AuthError('ข้อมูลใหม่ไม่ผ่านเงื่อนไขสิทธิ์ระดับแถว',403);
  const result=await session.execute({kind:'update',table:'t_'+table,values:dbValues,filters:[eq('id',id)]});
  if(result.affected!==1)throw new AuthError('บันทึกการแก้ไขไม่ได้ กรุณาเปิดรายการใหม่',409);
  await saveManagedTableChildren(session,context,table,columns,id,children);
  await recordSystemWorkflowEvent(session,context,table,'update',{...current.row,...dbValues,id},current.row);
  return {id:String(id)};
}

export async function createManagedFormRow(session:DatabaseSession,context:ManagedRuntimeContext,name:string,input:Record<string,unknown>){
  const form=await formDefinition(session,context,name);
  const {__children,...fieldsInput}=input;
  const values=await formValues(session,context,form,await insertCandidate(session,context,form,fieldsInput));
  const {access,user}=context;
  const rowRule=access.owner||access.builder?'':access.rowRules?.[form.table+':create'];
  for(const [rule,message] of [[form.definition.create_if,form.definition.create_error||'ไม่สามารถเพิ่มข้อมูลได้ตามเงื่อนไข'],[rowRule,'ไม่มีสิทธิ์เพิ่มข้อมูลตามเงื่อนไขระดับแถว']]){
    if(typeof rule==='string'&&rule.trim()){
      const allowed=await systemRowPredicate(session,rule,form.columns,user,access);
      if(!allowed(values))throw new AuthError(String(message),403);
    }
  }
  const {rows}=await session.execute({kind:'insert',table:'t_'+form.table,values,returning:['id']});
  const parentId=Number(rows[0].id);
  await writeSystemChildGroups(session,context,form.table,form.columns,parentId,__children,{depth:0,budget:{count:0}});
  await recordSystemWorkflowEvent(session,context,form.table,'create',{id:parentId,...values});
  return {id:String(rows[0].id)};
}

export async function updateManagedFormRow(session:DatabaseSession,context:ManagedRuntimeContext,name:string,id:number,version:string,input:Record<string,unknown>){
  const form=await formDefinition(session,context,name,true);
  const current=await managedMutationRow(session,context,form.table,form.columns,id,'update','update');
  if(current.version!==version)throw new AuthError('ข้อมูลเปลี่ยนหลังจากเปิดฟอร์ม กรุณาเปิดรายการล่าสุดก่อนแก้ไขอีกครั้ง',409);
  const {__children,...fieldsInput}=input;
  const values=await formValues(session,context,form,fieldsInput,id,current.row);
  if(!current.allows({...current.row,...values}))throw new AuthError('ข้อมูลใหม่ไม่ผ่านเงื่อนไขสิทธิ์ระดับแถว',403);
  const result=await session.execute({kind:'update',table:'t_'+form.table,values,filters:[eq('id',id)]});
  if(result.affected!==1)throw new AuthError('บันทึกการแก้ไขไม่ได้ กรุณาเปิดรายการใหม่',409);
  await writeSystemChildGroups(session,context,form.table,form.columns,id,__children,{depth:0,budget:{count:0}});
  await recordSystemWorkflowEvent(session,context,form.table,'update',{...current.row,...values,id},current.row);
  return {id:String(id)};
}
