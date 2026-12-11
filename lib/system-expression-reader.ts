import {tableAccess} from './access';
import {AuthError} from './auth-error';
import {IDENT,normalizeValue,refTablesOf} from './columns';
import type {DatabaseFilter,DatabaseSession} from './database-core';
import {evaluateAsyncExpression,type AsyncAggregateContext,type AsyncAggregateOp,type AsyncExpressionReader} from './async-expression';
import {parseExpression,references,type ExpressionTable,type RelatedReadScope,type Value} from './expression';
import {isSystemFormulaTable} from './formula-system-schema';
import {systemFormulaData} from './system-formula-data';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import {compileSliceNodeToSqlFilters} from './system-slice-sql';
import {systemExpressionUser} from './system-user-settings';

/** A transaction-scoped provider. Every read uses the caller's current application and row rules. */
export function systemExpressionReader(session:DatabaseSession,context:ManagedRuntimeContext){
  const active=new Set<string>(),now=new Date();
  type CachedTable={
    allColumns:Awaited<ReturnType<typeof systemManagedTableColumns>>['columns'];
    physicalNames:string[];
    computedVirtuals:Set<string>;
    rows:Record<string,Value>[];
    labels:Record<string,string>;
    refs:Record<string,string>;
    relatedRefs:Record<string,string>;
    related_scope?:ExpressionTable['related_scope'];
  };
  const tableCache=new Map<string,CachedTable>();
  const aggCache=new Map<string,number|null>();
  type FullTableIndex={
    allColumns:Awaited<ReturnType<typeof systemManagedTableColumns>>['columns'];
    physicalNames:string[];
    rows:Record<string,Value>[];
    labels:Record<string,string>;
    refs:Record<string,string>;
    relatedRefs:Record<string,string>;
    byColumn:Map<string,Map<string,Record<string,Value>[]>>;
    computedVirtualsByRow:Map<number,Set<string>>;
  };
  const fullTableCache=new Map<string,FullTableIndex>();
  const fullTableTooLarge=new Set<string>();
  const lookupHitCount=new Map<string,number>();
  const schemaCache=new Map<string,Awaited<ReturnType<typeof systemManagedTableColumns>>['columns']>();
  async function cachedColumns(tableName:string){
    let cols=schemaCache.get(tableName);
    if(!cols){
      cols=(await systemManagedTableColumns(session,context.application.id,tableName)).columns;
      schemaCache.set(tableName,cols);
    }
    return cols;
  }
  let totalRows=0,totalReads=0;
  let actor:ReturnType<typeof systemExpressionUser>|undefined;
  let systemDataPromise:Promise<Record<string,ExpressionTable>>|undefined;
  async function readSystemTable(name:string,requested?:string[],id?:number,eqFilter?:{column:string;value:string|number|boolean|null}):Promise<ExpressionTable>{
    const tables=await (systemDataPromise??=systemFormulaData(session,context.application.id));
    const data=tables[name];
    if(!data)throw new AuthError('ไม่พบตารางระบบในสูตร',404);
    for(const field of requested||[]){
      if(field!=='id'&&!data.columns.includes(field))throw new AuthError(`ไม่พบคอลัมน์ [${field}] ในตาราง ${name}`,409);
    }
    let rows=data.rows;
    if(id!==undefined)rows=rows.filter(r=>String(r.id)===String(id));
    if(eqFilter){
      const fv=eqFilter.value;
      rows=rows.filter(r=>{
        const v=r[eqFilter.column];
        if(fv===null)return v===null||v===undefined||v==='';
        return String(v??'')===String(fv);
      });
    }
    return {...data,rows};
  }
  const reader:AsyncExpressionReader={
    table:(name,columns)=>read(name,columns),
    reference:(name,column,id)=>read(name,[column],id),
    related:(name,column,scope)=>{
      if(!scope)throw new AuthError('กรุณาระบุขอบเขต Related');return read(name,[column,...(scope.columns??[])],undefined,scope);
    },
    filteredTable:(name,columns,filterColumn,filterValue)=>readFiltered(name,columns,filterColumn,filterValue),
    aggregate:(op,input,outer,ctx)=>runAggregate(op,input,outer,ctx),
  };
  async function runAggregate(
    op:AsyncAggregateOp,
    input:ReturnType<typeof parseExpression>,
    outer:(name:string)=>Value,
    ctx:AsyncAggregateContext,
  ):Promise<number|null|undefined>{
    const select=input.kind==='call'&&input.name==='SELECT'?input:null;
    if(select?.args[2]&&(select.args[2].kind!=='literal'||![false,0,null,''].includes(select.args[2].value as boolean|number|string|null))){
      return undefined; // DISTINCT falls back to JS interpreter
    }
    const source=select?select.args[0]:input;
    if(source.kind!=='table'&&source.kind!=='related')return undefined;
    const tableName=source.table;
    if(!IDENT.test(tableName)||!tableAccess(context.access,tableName).read)return undefined;
    const rule=context.access.owner||context.access.builder?'':context.access.rowRules?.[tableName+':read'];
    if(rule)return undefined; // Row-level read rules fall back to JS interpreter
    const columns=await cachedColumns(tableName);
    const physical=columns.filter(c=>!c.is_virtual);
    const targetColName=source.name;
    const targetCol=targetColName==='id'?null:physical.find(c=>c.name===targetColName);
    if(targetColName!=='id'&&!targetCol)return undefined; // Virtual target column falls back to JS
    const NUMERIC_AGG_TYPES=new Set(['number','decimal','price','percent','rating']);
    if(op!=='COUNT'){
      if(targetColName!=='id'&&(!targetCol||!NUMERIC_AGG_TYPES.has(targetCol.type)))return undefined;
    }
    const filters:DatabaseFilter[]=[];
    if(source.kind==='related'){
      if(!ctx.tableName)return undefined;
      const refs=physical.filter(c=>c.type==='ref'&&c.ref_table===ctx.tableName&&(!source.refColumn||source.refColumn===c.name));
      if(refs.length!==1)return undefined;
      let parentVal:Value;
      try{parentVal=outer('id');}catch{return undefined;}
      if(parentVal===null||parentVal===undefined||parentVal===''){
        return op==='COUNT'||op==='SUM'?0:null;
      }
      const parentId=Number(parentVal);
      if(!Number.isSafeInteger(parentId)||parentId<1)return undefined;
      filters.push({column:refs[0].name,operator:'eq',value:parentId});
    }
    if(select){
      const plan=compileSliceNodeToSqlFilters(select.args[1],columns,{
        now:ctx.now,
        userEmail:ctx.userEmail,
        userId:ctx.userId,
        userRole:ctx.userRole,
        userRoleKey:ctx.userRoleKey,
        resolveOuter:outer,
      });
      if(!plan)return undefined;
      if(plan.mode==='none')return op==='COUNT'||op==='SUM'?0:null;
      if(plan.mode==='filters')filters.push(...plan.filters);
    }
    if(op==='COUNT'&&targetColName!=='id'&&targetCol){
      const isNum=['number','decimal','price','percent','rating','yesno','ref','user'].includes(targetCol.type);
      const isList=['list','enumlist'].includes(targetCol.type);
      filters.push({column:targetColName,operator:'isNotEmpty',value:isList?'list':isNum?'numeric':'text'});
    }
    const cacheKey=JSON.stringify([op,tableName,targetColName,filters]);
    if(aggCache.has(cacheKey))return aggCache.get(cacheKey);
    if(++totalReads>2500)throw new AuthError('สูตรอ่านข้อมูลเกินขีดจำกัด',409);
    const res=await session.execute({
      kind:'aggregate',
      table:'t_'+tableName,
      fn:op,
      column:op==='COUNT'?undefined:targetColName,
      ...(filters.length?{filters}:{}),
    });
    const raw=res.rows[0]?.value;
    const val=raw===null||raw===undefined?null:Number(raw);
    const out=op==='COUNT'||op==='SUM'?(val??0):val;
    aggCache.set(cacheKey,out);
    return out;
  }
  async function readFiltered(name:string,requested:string[],filterColumn:string,filterValue:Value):Promise<ExpressionTable|undefined>{
    if(isSystemFormulaTable(name)){
      if(Array.isArray(filterValue))return undefined;
      const dbVal=filterValue===null||filterValue===undefined||filterValue===''?null:(filterValue as string|number|boolean);
      return readSystemTable(name,requested,undefined,{column:filterColumn,value:dbVal});
    }
    if(!IDENT.test(name)||!tableAccess(context.access,name).read)return undefined;
    if(Array.isArray(filterValue))return undefined;
    const columns=await cachedColumns(name);
    const physical=columns.filter(c=>!c.is_virtual);
    const colDef=filterColumn==='id'?null:physical.find(c=>c.name===filterColumn);
    if(filterColumn!=='id'&&!colDef)return undefined;
    let dbVal:string|number|boolean|null=null;
    if(filterValue===null||filterValue===undefined||filterValue===''){
      dbVal=null;
    }else if(filterColumn==='id'||colDef&&['ref','user','number'].includes(colDef.type)){
      const num=Number(filterValue);
      if(!Number.isSafeInteger(num))return undefined;
      dbVal=num;
    }else if(colDef&&['decimal','price','percent','rating'].includes(colDef.type)){
      const num=Number(filterValue);
      if(!Number.isFinite(num))return undefined;
      dbVal=num;
    }else if(colDef?.type==='yesno'){
      dbVal=filterValue===true||filterValue===1||filterValue==='1'?1:0;
    }else{
      dbVal=String(filterValue);
    }
    return read(name,requested,undefined,undefined,{column:filterColumn,value:dbVal});
  }
  async function read(name:string,requested?:string[],id?:number,scope?:RelatedReadScope,eqFilter?:{column:string;value:string|number|boolean|null}):Promise<ExpressionTable>{
    if(isSystemFormulaTable(name)){
      if(scope)throw new AuthError('ตารางระบบไม่รองรับ Related',409);
      return readSystemTable(name,requested,id,eqFilter);
    }
    const sortedRequested=requested?[...new Set(requested)].sort():undefined;
    const canonicalScope=scope?{
      ownerTable:scope.ownerTable,
      parentIds:[...new Set(scope.parentIds.map(Number))].sort((a,b)=>a-b),
      refColumn:scope.refColumn??null,
      includeBlank:!!scope.includeBlank,
    }:null;
    const key=JSON.stringify([name,sortedRequested,id??null,canonicalScope,eqFilter??null]);
    if(active.has(key)||active.size>=16)throw new AuthError('สูตรคอลัมน์คำนวณอ้างอิงวนกันหรือซ้อนเกินขีดจำกัด',409);
    const scopeKey=JSON.stringify([name,id??null,canonicalScope,eqFilter??null]);
    const cached=tableCache.get(scopeKey);
    const hasFullIndex=(scope||eqFilter||id!==undefined)&&fullTableCache.has(name);
    if(!cached&&!hasFullIndex&&++totalReads>2500)throw new AuthError('สูตรอ่านข้อมูลเกินขีดจำกัด',409);
    active.add(key);
    try{
    if(!IDENT.test(name)||!tableAccess(context.access,name).read)throw new AuthError('ไม่มีสิทธิ์อ่านตารางในสูตร',403);
    const columns=cached?cached.allColumns:await cachedColumns(name);
    const physical=columns.filter(column=>!column.is_virtual);
    const missingField=requested?.find(field=>field!=='id'&&!columns.some(column=>column.name===field));
    if(missingField)throw new AuthError(`คอลัมน์ในสูตรยังไม่รองรับหรือไม่พบในตาราง ([${missingField}] ใน ${name})`,409);
    const needed=new Set(requested??columns.map(column=>column.name));
    const sorted:typeof columns=[];
    const visiting=new Set<string>(),done=new Set<string>();
    function dependency(field:string){
      if(done.has(field)||field==='id')return;
      if(visiting.has(field))throw new AuthError('สูตรคอลัมน์คำนวณอ้างอิงวนกัน',409);
      const column=columns.find(column=>column.name===field);
      if(!column)throw new AuthError('ไม่พบคอลัมน์ในสูตรคำนวณ',409);
      visiting.add(field);
      if(column.is_virtual){
        if(!column.virtual_expr?.trim())throw new AuthError('คอลัมน์คำนวณยังไม่มีสูตร',409);
        for(const ref of references(column.virtual_expr))dependency(ref);
        sorted.push(column);
      }
      visiting.delete(field);done.add(field);needed.add(field);
    }
    for(const field of [...needed])dependency(field);
    if(cached){
      const missingVirtuals=sorted.filter(column=>!cached.computedVirtuals.has(column.name));
      if(missingVirtuals.length){
        const expressionUser=await (actor??=systemExpressionUser(session,context.application.id,context.user,context.access));
        for(const row of cached.rows)for(const column of missingVirtuals){
          const result=await evaluateAsyncExpression(column.virtual_expr!,row,reader,{
            now,tableName:name,refTables:cached.refs,...expressionUser,
          });
          row[column.name]=normalizeValue(column,result);
        }
        for(const column of missingVirtuals)cached.computedVirtuals.add(column.name);
      }
      return {columns:['id',...cached.physicalNames,...cached.computedVirtuals],key:'id',rows:cached.rows,
        labels:cached.labels,refs:cached.refs,relatedRefs:cached.relatedRefs,
        ...(cached.related_scope?{related_scope:cached.related_scope}:{})};
    }
    const filters:DatabaseFilter[]=[];
    let anyOf:DatabaseFilter[][]|undefined;
    if(id!==undefined){if(!Number.isSafeInteger(id)||id<1)throw new AuthError('รหัส Ref ไม่ถูกต้อง');filters.push({column:'id',operator:'eq',value:id});}
    if(eqFilter){filters.push({column:eqFilter.column,operator:'eq',value:eqFilter.value});}
    let refColumn:string|undefined;
    let parentIds:number[]=[];
    let emptyScope=false;
    if(scope){
      if(!scope.ownerTable)throw new AuthError('กรุณาระบุตารางแม่ของ Related');
      if(scope.parentIds.length>500)throw new AuthError('Related อ่านได้ครั้งละไม่เกิน 500 แถวแม่',409);
      const uniqueParents=new Set<number>();
      for(const rawParent of scope.parentIds){
        const parent=Number(rawParent);
        if(!Number.isSafeInteger(parent)||parent<1)throw new AuthError('รหัสแถวแม่ไม่ถูกต้อง');
        uniqueParents.add(parent);
      }
      parentIds=[...uniqueParents].sort((a,b)=>a-b);
      const refs=physical.filter(column=>column.type==='ref'&&column.ref_table===scope.ownerTable&&(!scope.refColumn||scope.refColumn===column.name));
      if(refs.length!==1)throw new AuthError('กรุณาระบุคอลัมน์ Ref ของ Related ให้ชัดเจน',409);
      refColumn=refs[0].name;
      if(!parentIds.length&&!scope.includeBlank){
        emptyScope=true;
      }else if(!parentIds.length&&scope.includeBlank){
        filters.push({column:refColumn,operator:'eq',value:null});
      }else if(parentIds.length===1&&!scope.includeBlank){
        filters.push({column:refColumn,operator:'eq',value:parentIds[0]});
      }else if(!scope.includeBlank){
        filters.push({column:refColumn,operator:'in',values:parentIds});
      }else{
        anyOf=[
          [parentIds.length===1?{column:refColumn,operator:'eq',value:parentIds[0]}:{column:refColumn,operator:'in',values:parentIds}],
          [{column:refColumn,operator:'eq',value:null}],
        ];
      }
    }
    const rule=context.access.owner||context.access.builder?'':context.access.rowRules?.[name+':read'];
    const allowed=rule?await systemRowPredicate(session,rule,physical,context.user,context.access):()=>true;
    const indexCol=id!==undefined?'id':scope?refColumn:eqFilter?eqFilter.column:undefined;
    if(indexCol&&!emptyScope&&!fullTableTooLarge.has(name)){
      const hitKey=name+'::'+indexCol;
      const hits=(lookupHitCount.get(hitKey)??0)+1;
      lookupHitCount.set(hitKey,hits);
      if(!fullTableCache.has(name)&&hits>=3){
        const cntRes=await session.execute({kind:'aggregate',table:'t_'+name,fn:'COUNT'});
        const cnt=Number(cntRes.rows[0]?.value??0);
        if(cnt<=10000){
          const allRows:Record<string,Value>[]=[];
          let curAfter:string|number=0;
          for(;;){
            const batch=await session.execute({
              kind:'select',table:'t_'+name,columns:['id',...physical.map(column=>column.name)],
              textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
              filters:[{column:'id',operator:'gt',value:curAfter}],order:[{column:'id'}],limit:500,
            });
            for(const raw of batch.rows){
              curAfter=String(raw.id);
              if(!allowed(raw))continue;
              const rowId=Number(raw.id);
              if(!Number.isSafeInteger(rowId)||rowId<1)continue;
              allRows.push({id:rowId,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))});
            }
            if(batch.rows.length<500)break;
          }
          const lblCol=physical.find(column=>column.is_label)?.name??'id';
          fullTableCache.set(name,{
            allColumns:columns,
            physicalNames:physical.map(column=>column.name),
            rows:allRows,
            labels:Object.fromEntries(allRows.map(row=>[String(row.id),String(row[lblCol]??row.id)])),
            refs:refTablesOf(columns),
            relatedRefs:refTablesOf(physical),
            byColumn:new Map(),
            computedVirtualsByRow:new Map(),
          });
        }else{
          fullTableTooLarge.add(name);
        }
      }
      const full=fullTableCache.get(name);
      if(full){
        let colIdx=full.byColumn.get(indexCol);
        if(!colIdx){
          colIdx=new Map<string,Record<string,Value>[]>();
          for(const r of full.rows){
            const k=r[indexCol]===null||r[indexCol]===undefined?'__NULL__':String(r[indexCol]);
            let bucket=colIdx.get(k);
            if(!bucket){bucket=[];colIdx.set(k,bucket);}
            bucket.push(r);
          }
          full.byColumn.set(indexCol,colIdx);
        }
        const matchedRefs:Record<string,Value>[]=[];
        if(id!==undefined){
          const bucket=colIdx.get(String(id));
          if(bucket)for(const r of bucket)matchedRefs.push(r);
        }else if(scope){
          for(const pid of parentIds){
            const bucket=colIdx.get(String(pid));
            if(bucket)for(const r of bucket)matchedRefs.push(r);
          }
          if(scope.includeBlank){
            const bucket=colIdx.get('__NULL__');
            if(bucket)for(const r of bucket)matchedRefs.push(r);
          }
        }else if(eqFilter){
          const k=eqFilter.value===null||eqFilter.value===undefined?'__NULL__':String(eqFilter.value);
          const bucket=colIdx.get(k);
          if(bucket)for(const r of bucket)matchedRefs.push(r);
        }
        const expressionUser=sorted.length?await (actor??=systemExpressionUser(session,context.application.id,context.user,context.access)):undefined;
        for(const origRow of matchedRefs){
          if(!sorted.length)continue;
          const rid=Number(origRow.id);
          let doneSet=full.computedVirtualsByRow.get(rid);
          if(!doneSet){doneSet=new Set<string>();full.computedVirtualsByRow.set(rid,doneSet);}
          for(const column of sorted){
            if(doneSet.has(column.name))continue;
            const result=await evaluateAsyncExpression(column.virtual_expr!,origRow,reader,{
              now,tableName:name,refTables:full.refs,...expressionUser,
            });
            origRow[column.name]=normalizeValue(column,result);
            doneSet.add(column.name);
          }
        }
        const matched=matchedRefs.map(r=>({...r}));
        const computedVirtuals=new Set(sorted.map(column=>column.name));
        const related_scope=scope?{ownerTable:scope.ownerTable!,parentIds,refColumns:[refColumn!],...(scope.includeBlank?{blankRefColumns:[refColumn!]}:{})}:undefined;
        const subLabels=Object.fromEntries(matched.map(r=>[String(r.id),full.labels[String(r.id)]??String(r.id)]));
        return {columns:['id',...full.physicalNames,...computedVirtuals],key:'id',rows:matched,
          labels:subLabels,refs:full.refs,relatedRefs:full.relatedRefs,
          ...(related_scope?{related_scope}:{})};
      }
    }
    const rows:Record<string,Value>[]=[];
    let after:string|number=0,scanned=0;
    if(!emptyScope)for(;;){
      const result=await session.execute({kind:'select',table:'t_'+name,columns:['id',...physical.map(column=>column.name)],
        textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
        filters:[...filters,{column:'id',operator:'gt',value:after}],anyOf,order:[{column:'id'}],limit:500});
      scanned+=result.rows.length;if(scanned>10000)throw new AuthError('สูตรอ่านข้อมูลเกินขนาดที่รุ่นทดสอบรองรับ',409);
      totalRows+=result.rows.length;if(totalRows>50000)throw new AuthError('สูตรอ่านจำนวนแถวรวมเกินขีดจำกัด',409);
      for(const raw of result.rows){
        after=String(raw.id);
        if(!allowed(raw))continue;
        const rowId=Number(raw.id);if(!Number.isSafeInteger(rowId)||rowId<1)throw new AuthError('รหัสแถวเกินขนาดที่สูตรรองรับ',409);
        rows.push({id:rowId,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))});
      }
      if(result.rows.length<500)break;
    }
    const expressionUser=sorted.length?await (actor??=systemExpressionUser(session,context.application.id,context.user,context.access)):undefined;
    for(const row of rows)for(const column of sorted){
      const result=await evaluateAsyncExpression(column.virtual_expr!,row,reader,{
        now,tableName:name,refTables:refTablesOf(columns),...expressionUser,
      });
      row[column.name]=normalizeValue(column,result);
    }
    const label=physical.find(column=>column.is_label)?.name??'id';
    const physicalNames=physical.map(column=>column.name);
    const computedVirtuals=new Set(sorted.map(column=>column.name));
    const labels=Object.fromEntries(rows.map(row=>[String(row.id),String(row[label]??row.id)]));
    const refs=refTablesOf(columns);
    const relatedRefs=refTablesOf(physical);
    const related_scope=scope?{ownerTable:scope.ownerTable!,parentIds,refColumns:[refColumn!],...(scope.includeBlank?{blankRefColumns:[refColumn!]}:{})}:undefined;
    tableCache.set(scopeKey,{allColumns:columns,physicalNames,computedVirtuals,rows,labels,refs,relatedRefs,related_scope});
    return {columns:['id',...physicalNames,...computedVirtuals],key:'id',rows,
      labels,refs,relatedRefs,
      ...(related_scope?{related_scope}:{})};
    }finally{active.delete(key);}
  }
  return {...reader,readRow:(name:string,id:number,columns?:string[])=>read(name,columns,id)};
}
