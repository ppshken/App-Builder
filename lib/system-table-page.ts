import {tableAccess} from './access';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT,normalizeValue,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {evaluateAsyncExpression,type AsyncExpressionReader} from './async-expression';
import {asBoolean,references,type Value} from './expression';
import {applicationEq as eq} from './system-application-access';
import {systemExpressionReader} from './system-expression-reader';
import {expressionEvalOptions} from './system-managed-form';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import {groupTree,viewGroups,type GroupLevel,type GroupNode} from './view-groups';

const MAX_RULE_ROWS=10000;

export async function managedTableView(session:DatabaseSession,context:ManagedRuntimeContext,view:string){
  const {application,access}=context;
  if(!IDENT.test(view))throw new AuthError('ชื่อ View ไม่ถูกต้อง');
  const viewRow=(await session.execute({
    kind:'select',table:applicationTable(application.id,'_views'),
    columns:['label','table_name','kind','position','columns_json','sort_column','sort_dir','slice_name','group_column','group_dir','show_if','display_json'],
    filters:[eq('name',view)],limit:1,
  })).rows[0];
  const table=String(viewRow?.table_name??'');
  const rights=tableAccess(access,table);
  if(!viewRow||!IDENT.test(table)||!['primary','menu'].includes(String(viewRow.position))||!rights.read){
    throw new AuthError('ไม่พบ View หรือไม่มีสิทธิ์อ่านข้อมูล',403);
  }
  if(viewRow.kind!=='table'){
    throw new AuthError('View นี้มีตัวเลือกที่ตัวอ่านตารางยังไม่รองรับ',409);
  }
  const showIf=String(viewRow.show_if??'').trim();
  if(showIf){
    const {columns}=await systemManagedTableColumns(session,application.id,table);
    const reader=systemExpressionReader(session,context);
    const evalOptions=await expressionEvalOptions(session,context,table,columns);
    let visible:boolean;
    try{visible=asBoolean(await evaluateAsyncExpression(showIf,{},reader,evalOptions));}
    catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมิน Show_If ของ View ไม่สำเร็จ',422);}
    if(!visible)throw new AuthError('View นี้ถูกซ่อนด้วยเงื่อนไข',403);
  }
  return {viewRow,table,rights};
}

function virtualOrder(columns:Column[],requested:Iterable<string>){
  const byName=new Map(columns.map(column=>[column.name,column]));
  const sorted:Column[]=[],visiting=new Set<string>(),done=new Set<string>();
  function visit(name:string){
    if(done.has(name)||name==='id')return;
    if(visiting.has(name))throw new AuthError('สูตรคอลัมน์คำนวณอ้างอิงวนกัน',409);
    const column=byName.get(name);
    if(!column||!column.is_virtual)return;
    if(!column.virtual_expr?.trim())throw new AuthError('คอลัมน์คำนวณยังไม่มีสูตร',409);
    visiting.add(name);
    for(const dep of references(column.virtual_expr))visit(dep);
    visiting.delete(name);done.add(name);sorted.push(column);
  }
  for(const name of requested)visit(name);
  return sorted;
}

async function computeVirtuals(
  row:Record<string,Value>,
  ordered:Column[],
  reader:AsyncExpressionReader,
  evalOptions:Awaited<ReturnType<typeof expressionEvalOptions>>,
){
  for(const column of ordered){
    if(Object.hasOwn(row,column.name))continue;
    let result:Value;
    try{result=await evaluateAsyncExpression(column.virtual_expr!,row,reader,evalOptions);}
    catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมินคอลัมน์คำนวณ '+column.label+' ไม่สำเร็จ',422);}
    row[column.name]=normalizeValue(column,result);
  }
}

function compareValues(left:unknown,right:unknown,descending:boolean){
  if(left==null&&right==null)return 0;
  if(left==null)return descending?1:-1;
  if(right==null)return descending?-1:1;
  let cmp=0;
  if(typeof left==='number'&&typeof right==='number')cmp=left-right;
  else cmp=String(left).localeCompare(String(right));
  return descending?-cmp:cmp;
}

/** A bounded reader for managed Table Views supporting Slices, virtual columns, and search. */
export async function systemTablePage(session:DatabaseSession,context:ManagedRuntimeContext,input:{view:string;page:number;pageSize:number;q?:string;includeEditability?:boolean}){
  const {application,access,user}=context,{view,page:requested,pageSize}=input;
  const search=(input.q??'').trim();
  if(!Number.isSafeInteger(requested)||requested<1||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100){
    throw new AuthError('จำนวนแถวต่อหน้าไม่ถูกต้อง');
  }
  if(search.length>120||search.includes('\0'))throw new AuthError('คำค้นหาไม่ถูกต้อง');
  const {viewRow,table,rights}=await managedTableView(session,context,view);
  const {columns:metadata}=await systemManagedTableColumns(session,application.id,table);
  const physical=metadata.filter(column=>!column.is_virtual);
  const allColumns:Column[]=[{name:'id',label:'ID',type:'number'},...metadata];
  const byName=new Map(allColumns.map(column=>[column.name,column]));
  const physicalByName=new Map([{name:'id',label:'ID',type:'number'} as Column,...physical].map(column=>[column.name,column]));

  let sliceFilter='',sliceColumns:string[]=[];
  const sliceName=String(viewRow.slice_name??'').trim();
  if(sliceName){
    if(!IDENT.test(sliceName))throw new AuthError('ชื่อ Slice ของ View ไม่ถูกต้อง',409);
    const sliceRow=(await session.execute({
      kind:'select',table:applicationTable(application.id,'_slices'),
      columns:['name','table_name','filter_expr','columns_json'],
      filters:[eq('name',sliceName),eq('table_name',table)],limit:1,
    })).rows[0];
    if(!sliceRow)throw new AuthError('ไม่พบ Slice ของ View นี้',404);
    sliceFilter=String(sliceRow.filter_expr??'').trim();
    const parsedSliceCols:unknown=JSON.parse(String(sliceRow.columns_json||'[]'));
    if(!Array.isArray(parsedSliceCols)||parsedSliceCols.some(name=>typeof name!=='string'||!byName.has(name))){
      throw new AuthError('คอลัมน์ใน Slice ไม่ถูกต้อง',409);
    }
    sliceColumns=parsedSliceCols as string[];
  }

  const saved:unknown=JSON.parse(String(viewRow.columns_json||'[]'));
  if(!Array.isArray(saved)||saved.some(name=>typeof name!=='string'||!byName.has(name))){
    throw new AuthError('คอลัมน์ที่เลือกใน View นี้ยังไม่รองรับ',409);
  }
  const allowedBySlice=sliceColumns.length?new Set(sliceColumns):null;
  const columns=saved.length
    ?(saved as string[]).filter(name=>!allowedBySlice||allowedBySlice.has(name)).map(name=>byName.get(name)!)
    :(sliceColumns.length?sliceColumns.map(name=>byName.get(name)!):physical);

  const sort=String(viewRow.sort_column||'id');
  if(!byName.has(sort))throw new AuthError('คอลัมน์ที่ใช้เรียงลำดับยังไม่รองรับ',409);
  const display=JSON.parse(String(viewRow.display_json||'{}')) as {group_by?:GroupLevel[]};
  const groupLevels=viewGroups({
    group_column:viewRow.group_column?String(viewRow.group_column):undefined,
    group_dir:viewRow.group_dir==='desc'?'desc':'asc',
    display,
  });
  if(groupLevels.length>5||groupLevels.some(level=>!level||typeof level.column!=='string'||!byName.has(level.column)||!['asc','desc'].includes(level.direction))){
    throw new AuthError('คอลัมน์ที่ใช้จัดกลุ่มยังไม่รองรับ',409);
  }
  const sortIsVirtual=!!byName.get(sort)?.is_virtual;
  const descending=viewRow.sort_dir!=='asc';
  const order=sortIsVirtual||sort==='id'?[{column:'id',descending}]:[{column:sort,descending},{column:'id',descending}];

  const tableName='t_'+table, rule=access.owner||access.builder?'':access.rowRules?.[table+':read']||'';
  const canUpdate=!!input.includeEditability&&rights.update;
  const canDelete=!!input.includeEditability&&rights.delete;
  const updateRule=canUpdate&&!access.owner&&!access.builder?access.rowRules?.[table+':update']||'':'';
  const deleteRule=canDelete&&!access.owner&&!access.builder?access.rowRules?.[table+':delete']||'':'';

  const visibleNames=[...new Set(['id',...columns.map(column=>column.name)])];
  const displayVirtuals=virtualOrder(metadata,columns.filter(column=>column.is_virtual).map(column=>column.name));
  const filterVirtualDeps=new Set<string>();
  if(sliceFilter)for(const dep of references(sliceFilter))filterVirtualDeps.add(dep);
  if(sortIsVirtual)filterVirtualDeps.add(sort);
  for(const level of groupLevels)if(byName.get(level.column)?.is_virtual)filterVirtualDeps.add(level.column);
  if(search)for(const column of columns)if(column.is_virtual)filterVirtualDeps.add(column.name);
  const scanVirtuals=virtualOrder(metadata,filterVirtualDeps);

  const needsAllPhysical=!!(rule||updateRule||deleteRule||sliceFilter||groupLevels.length||displayVirtuals.length||scanVirtuals.length);
  const fields=needsAllPhysical
    ?['id',...physical.map(column=>column.name)]
    :[...new Set(['id',...columns.filter(column=>!column.is_virtual).map(column=>column.name)])];
  const textColumns=fields.filter(name=>name==='id'||['ref','user'].includes(physicalByName.get(name)!.type));
  const query={kind:'select' as const,table:tableName,columns:fields,textColumns,order};
  const count=Number((await session.execute({kind:'countRows',table:tableName})).rows[0].count);
  if(!Number.isSafeInteger(count)||count<0)throw new Error('Invalid table count');

  const needsMemoryScan=!!(rule||sliceFilter||search||sortIsVirtual||groupLevels.length);
  const needsAsyncEval=!!(sliceFilter||displayVirtuals.length||scanVirtuals.length);
  const reader=needsAsyncEval?systemExpressionReader(session,context):undefined;
  const evalOptions=needsAsyncEval?await expressionEvalOptions(session,context,table,metadata):undefined;

  const toNormalized=(raw:Record<string,unknown>):Record<string,Value>=>({
    id:raw.id==null?null:Number.isSafeInteger(Number(raw.id))?Number(raw.id):String(raw.id),
    ...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])])),
  });

  let selectedRaw:Record<string,unknown>[]=[];
  let selectedNormalized:Record<string,Value>[]|undefined;
  let allMatchedNormalized:Record<string,Value>[]|undefined;
  let total=count;
  let page=1;
  let pages=1;

  const isNumericColumn=(name:string)=>['number','decimal','price','percent','rating'].includes(byName.get(name)?.type??'')||name==='id';
  const flattenGroups=(nodes:GroupNode<{raw:Record<string,unknown>;norm:Record<string,Value>}>[]):{raw:Record<string,unknown>;norm:Record<string,Value>}[]=>{
    const out:{raw:Record<string,unknown>;norm:Record<string,Value>}[]=[];
    for(const node of nodes){
      if(node.children.length)out.push(...flattenGroups(node.children));
      else out.push(...node.rows);
    }
    return out;
  };

  if(needsMemoryScan){
    if(count>MAX_RULE_ROWS)throw new AuthError('ตารางที่มีเงื่อนไขกรองหรือค้นหาเกินขนาดที่รองรับ',409);
    const validRule=rule?await systemRowPredicate(session,rule,physical,user,access):()=>true;
    const needle=search.toLowerCase();
    let matched:{raw:Record<string,unknown>;norm:Record<string,Value>}[]=[];
    for(let offset=0;offset<count;offset+=500){
      const result=await session.execute({...query,limit:500,offset});
      for(const raw of result.rows){
        if(!validRule(raw))continue;
        const norm=toNormalized(raw);
        if(scanVirtuals.length)await computeVirtuals(norm,scanVirtuals,reader!,evalOptions!);
        if(sliceFilter){
          let inSlice:boolean;
          try{inSlice=asBoolean(await evaluateAsyncExpression(sliceFilter,norm,reader!,evalOptions!));}
          catch(error){if(error instanceof AuthError)throw error;throw new AuthError('ประเมินสูตร Slice ไม่สำเร็จ',422);}
          if(!inSlice)continue;
        }
        if(needle){
          const hit=visibleNames.some(name=>String(norm[name]??raw[name]??'').toLowerCase().includes(needle));
          if(!hit)continue;
        }
        matched.push({raw,norm});
      }
    }
    if(sortIsVirtual){
      matched.sort((a,b)=>{
        const primary=compareValues(a.norm[sort],b.norm[sort],descending);
        return primary!==0?primary:compareValues(a.norm.id,b.norm.id,descending);
      });
    }
    if(groupLevels.length){
      const orderedTree=groupTree(matched,groupLevels,(item,col)=>item.norm[col],(item,col)=>String(item.norm[col]??''),isNumericColumn);
      matched=flattenGroups(orderedTree);
      allMatchedNormalized=matched.map(item=>item.norm);
    }
    total=matched.length;
    pages=Math.max(1,Math.ceil(total/pageSize));
    page=Math.min(requested,pages);
    const offset=(page-1)*pageSize;
    const slice=matched.slice(offset,offset+pageSize);
    selectedRaw=slice.map(item=>item.raw);
    selectedNormalized=slice.map(item=>item.norm);
  }else{
    pages=Math.max(1,Math.ceil(total/pageSize));
    page=Math.min(requested,pages);
    const offset=(page-1)*pageSize;
    selectedRaw=(await session.execute({...query,offset,limit:pageSize})).rows;
    if(displayVirtuals.length)selectedNormalized=selectedRaw.map(toNormalized);
  }

  if(displayVirtuals.length&&selectedNormalized){
    for(const norm of selectedNormalized)await computeVirtuals(norm,displayVirtuals,reader!,evalOptions!);
  }

  const permittedIds=async(enabled:boolean,ruleExpr:string)=>{
    if(!enabled)return [];
    try{
      const permits=ruleExpr?await systemRowPredicate(session,ruleExpr,physical,user,access):()=>true;
      return selectedRaw.filter(permits).map(row=>Number(row.id)).filter(id=>Number.isSafeInteger(id)&&id>0);
    }catch(error){if(!(error instanceof AuthError))throw error;return [];}
  };

  const formattedRows=selectedRaw.map((raw,index)=>Object.fromEntries(visibleNames.map(name=>{
    if(byName.get(name)?.is_virtual)return [name,selectedNormalized?.[index]?.[name]??null];
    const value=raw[name];
    if(value!==null&&textColumns.includes(name)&&Number.isSafeInteger(Number(value)))return [name,Number(value)];
    return [name,value];
  })));

  let groups:GroupNode<Record<string,unknown>>[]|undefined;
  if(groupLevels.length&&selectedNormalized&&allMatchedNormalized){
    const countMap=new Map<string,number>();
    const collectCounts=(nodes:GroupNode<Record<string,Value>>[])=>{
      for(const node of nodes){countMap.set(node.key,node.rows.length);collectCounts(node.children);}
    };
    collectCounts(groupTree(allMatchedNormalized,groupLevels,(row,col)=>row[col],(row,col)=>String(row[col]??''),isNumericColumn));
    const attachCounts=(nodes:GroupNode<{row:Record<string,unknown>;norm:Record<string,Value>}>[]):GroupNode<Record<string,unknown>>[]=>
      nodes.map(node=>({
        key:node.key,column:node.column,label:node.label,value:node.value,
        count:countMap.get(node.key)??node.rows.length,
        rows:node.rows.map(item=>item.row),
        children:attachCounts(node.children),
        path:node.path,
      }));
    const paired=formattedRows.map((row,index)=>({row,norm:selectedNormalized![index]}));
    groups=attachCounts(groupTree(paired,groupLevels,(item,col)=>item.norm[col],(item,col)=>String(item.norm[col]??''),isNumericColumn));
  }

  return {
    view:{name:view,label:String(viewRow.label)},
    columns:columns.map(({name,label,type})=>({name,label,type})),
    rows:formattedRows,
    ...(groups?{groups}:{}),
    total,page,page_size:pageSize,pages,
    ...(input.includeEditability?{
      editable_ids:await permittedIds(canUpdate,updateRule),
      deletable_ids:await permittedIds(canDelete,deleteRule),
    }:{}),
  };
}
