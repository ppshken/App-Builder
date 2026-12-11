import {createHash} from 'node:crypto';
import {tableAccess} from './access';
import {applicationTable} from './application-context';
import {evaluateAsyncExpression} from './async-expression';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import {FORMULA_FIELDS,IDENT,labelImageColumn,labelTextColumn,normalizeValue,refTablesOf,type Column} from './columns';
import type {DatabaseFilter,DatabaseSession,UniversalDatabase} from './database-core';
import {FormulaError,asBoolean,directTableReferences,formRefSelects,formRefSnapshotKey,parseExpression,parentSelectReferences,referencePaths,references,relatedReferences,tableReferences,unboundedTableReferences,type ExpressionTable,type Value} from './expression';
import {isSystemFormulaTable,systemFormulaColumns} from './formula-system-schema';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {recordSystemWorkflowEvent} from './system-automation-engine';
import {systemExpressionReader} from './system-expression-reader';
import {deleteManagedTableRow} from './system-managed-delete';
import {expressionEvalOptions,loadNormalizedRow,prepareManagedActionInsert,saveManagedTableChildren,updateManagedActionRow} from './system-managed-form';
import {managedMutationRow,systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import {SystemRequestIdentity} from './system-request-identity';
import {recordSystemUsage,usageErrorInfo} from './system-usage-repository';
import {assertRowVersion,rowVersion} from './row-version';
import {saveSystemImage} from './system-images-http';
import {imageMime} from './images';
import {visibleColumns} from './views';
import {parseFilters,matchesFilters} from './data-filters';
import {dataStyleFor,type DataStyle,type ValueStyle} from './data-decoration';
import {eventDays} from './special-view-data';
import {compileSliceToSqlFilters,type SliceSqlPlan} from './system-slice-sql';
import {runFormSavedSystemAction} from './system-action-engine';
import {formulaInputColumns,readMetrics} from './formula-performance';
import {groupedMemoryPage,parseGrouping} from './grouped-view-page';
import {serverCache} from './server-cache';

function replaceTokens(value:unknown,mapping:Record<string,string>):unknown{
  if(typeof value==='string')return mapping[value]??value;
  if(Array.isArray(value))return value.map(item=>replaceTokens(item,mapping));
  if(value&&typeof value==='object'){
    return Object.fromEntries(Object.entries(value as Record<string,unknown>).map(([k,v])=>[k,replaceTokens(v,mapping)]));
  }
  return value;
}

async function readDataBody(request:Request,session:DatabaseSession,appId:string,userId:number,table:string):Promise<{body:Record<string,unknown>;image_urls:Record<string,string>}>{
  const ct=(request.headers.get('content-type')||'').toLowerCase();
  const image_urls:Record<string,string>={};
  if(ct.includes('multipart/form-data')){
    const form=await request.formData();
    const rawValues=form.get('values')??form.get('payload')??form.get('data');
    let obj:Record<string,unknown>={};
    if(typeof rawValues==='string'&&rawValues.trim()){
      const parsed:unknown=JSON.parse(rawValues);
      if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))obj=parsed as Record<string,unknown>;
    }
    const rawImages=form.get('images');
    const descriptors:Array<{token:string;table?:string;column?:string}>=[];
    if(typeof rawImages==='string'&&rawImages.trim()){
      try{
        const parsed=JSON.parse(rawImages);
        if(Array.isArray(parsed))descriptors.push(...parsed);
      }catch{/* ignore */}
    }
    for(let i=0;i<descriptors.length;i++){
      const desc=descriptors[i];
      const file=form.get('file_'+i);
      if(file&&typeof file==='object'&&'arrayBuffer' in file&&file.size>0){
        const bytes=Buffer.from(await file.arrayBuffer());
        const mime=imageMime(bytes);
        if(!mime)throw new AuthError('ชนิดรูปภาพไม่ถูกต้อง',415);
        const saved=await saveSystemImage(session,bytes,mime,{app_id:appId,user_id:userId,table:desc.table||table,column:desc.column||'',name:file.name});
        if(desc.token)image_urls[desc.token]=saved.url;
      }
    }
    if(Object.keys(image_urls).length){
      obj=replaceTokens(obj,image_urls) as Record<string,unknown>;
    }
    const entries:[string,FormDataEntryValue][]=[];
    form.forEach((val,key)=>entries.push([key,val]));
    for(const [key,val] of entries){
      if(['values','payload','data','images'].includes(key)||/^file_\d+$/.test(key))continue;
      if(typeof val==='string'){
        if(!Object.hasOwn(obj,key))obj[key]=val;
      }else if(val&&typeof val==='object'&&'arrayBuffer' in val&&val.size>0){
        const bytes=Buffer.from(await val.arrayBuffer());
        const mime=imageMime(bytes);
        if(!mime)throw new AuthError('ชนิดรูปภาพไม่ถูกต้อง',415);
        const saved=await saveSystemImage(session,bytes,mime,{app_id:appId,user_id:userId,table,column:key,name:val.name});
        obj[key]=saved.url;
      }
    }
    return {body:obj,image_urls};
  }
  const parsed:unknown=await request.json();
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง',400);
  return {body:parsed as Record<string,unknown>,image_urls};
}

type RefResolved={label:string;image?:string;decoration?:ValueStyle};

async function loadRefDecoration(
  session:DatabaseSession,
  appId:string,
  refTable:string,
  labelCol:string,
):Promise<DataStyle|undefined>{
  try{
    const {rows}=await session.execute({
      kind:'select',
      table:applicationTable(appId,'_views'),
      columns:['name','kind','position','pos','display_json'],
      filters:[eq('table_name',refTable)],
      limit:100,
    });
    const eligible=rows.filter(v=>['detail','list','table'].includes(String(v.kind||'')));
    const rank=(v:Record<string,unknown>)=>{
      const kind=String(v.kind||''),position=String(v.position||'');
      if(kind==='detail'&&position==='ref')return 0;
      if(kind==='detail')return 1;
      if(position==='primary')return 2;
      return 3;
    };
    eligible.sort((a,b)=>{
      const ra=rank(a)-rank(b);
      if(ra!==0)return ra;
      const pa=Number(a.pos??0)-Number(b.pos??0);
      if(pa!==0)return pa;
      return String(a.name||'').localeCompare(String(b.name||''));
    });
    for(const view of eligible){
      try{
        const display=JSON.parse(String(view.display_json||'{}')) as {data_styles?:Record<string,DataStyle>};
        const found=display.data_styles?.[labelCol];
        if(found)return found;
      }catch{/* ignore malformed view json */}
    }
  }catch{/* ignore if _views table unavailable */}
  return undefined;
}

async function resolveRefLabelsForRows(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  columns:Column[],
  rows:Record<string,Value>[],
  sharedReader?:ReturnType<typeof systemExpressionReader>,
):Promise<Map<string,Map<number,RefResolved>>>{
  const refCols=columns.filter(c=>c.type==='ref'&&c.ref_table&&tableAccess(context.access,c.ref_table).read);
  if(!refCols.length||!rows.length)return new Map();

  const idsByTable=new Map<string,Set<number>>();
  for(const col of refCols){
    const tbl=col.ref_table!;
    let set=idsByTable.get(tbl);
    if(!set){set=new Set<number>();idsByTable.set(tbl,set);}
    for(const row of rows){
      const val=row[col.name];
      if(val!=null&&val!==''&&Number.isSafeInteger(Number(val))&&Number(val)>0){
        set.add(Number(val));
      }
    }
  }

  const byTable=new Map<string,Map<number,RefResolved>>();

  for(const [refTable,idSet] of idsByTable){
    if(!idSet.size)continue;
    const refReadRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[refTable+':read'];
    const refCacheKey=!refReadRule?`${context.application.id}:${refTable}`:'';
    let cachedMap=refCacheKey?(serverCache.refLabels.get(refCacheKey) as Map<number,RefResolved>|undefined):undefined;
    if(cachedMap){
      const missingIds=[...idSet].filter(id=>!cachedMap!.has(id));
      if(!missingIds.length){
        byTable.set(refTable,cachedMap);
        continue;
      }
    }
    const reader=systemExpressionReader(session,context);
    const {columns:refSchema}=await systemManagedTableColumns(session,context.application.id,refTable);
    const refPhysical=refSchema.filter(c=>!c.is_virtual);
    const allowedRef=refReadRule?await systemRowPredicate(session,refReadRule,refPhysical,context.user,context.access):null;
    const labelCol=labelTextColumn(refSchema);
    const imageCol=refSchema.find(c=>c.type==='image'&&c.is_label)?.name??null;
    const decoration=labelCol?await loadRefDecoration(session,context.application.id,refTable,labelCol):undefined;
    const decorationDeps:string[]=[];
    if(decoration?.rules?.length){
      for(const rule of decoration.rules){
        try{
          for(const dep of references(rule.condition)){
            if(dep!=='_THIS'&&!decorationDeps.includes(dep))decorationDeps.push(dep);
          }
        }catch{/* ignore */}
      }
    }
    const requestedNames=[...(labelCol?[labelCol]:[]),...(imageCol?[imageCol]:[]),...decorationDeps];
    const refVirtuals=neededVirtualColumns(refSchema,requestedNames);
    const needsVirtual=refVirtuals.length>0;

    const selectSet=new Set<string>(['id']);
    if(needsVirtual||allowedRef){
      for(const c of refPhysical)selectSet.add(c.name);
    }else{
      for(const name of requestedNames){
        if(refPhysical.some(c=>c.name===name))selectSet.add(name);
      }
    }
    const selectCols=[...selectSet];
    const textCols=['id',...refPhysical.filter(c=>['ref','user'].includes(c.type)&&selectSet.has(c.name)).map(c=>c.name)];

    const ids=cachedMap?[...idSet].filter(id=>!cachedMap!.has(id)):[...idSet];
    const rawRefRows:Record<string,unknown>[]=[];
    for(let offset=0;offset<ids.length;offset+=500){
      const chunk=ids.slice(offset,offset+500);
      const res=await session.execute({
        kind:'select',
        table:'t_'+refTable,
        columns:selectCols,
        textColumns:textCols,
        filters:[{column:'id',operator:'in',values:chunk}],
        limit:chunk.length,
      });
      rawRefRows.push(...res.rows);
    }

    const refEvalOpts=needsVirtual?await expressionEvalOptions(session,context,refTable,refSchema):null;
    const decoEvalOpts=decoration?{userEmail:context.user.email,userId:context.user.id}:undefined;
    const map=cachedMap??new Map<number,RefResolved>();

    for(const raw of rawRefRows){
      if(allowedRef&&!allowedRef(raw))continue;
      const refId=Number(raw.id);
      if(needsVirtual&&refEvalOpts){
        const refRow:Record<string,Value>={
          id:refId,
          ...Object.fromEntries(refPhysical.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
        };
        for(const vc of refVirtuals){
          try{refRow[vc.name]=await evaluateAsyncExpression(vc.virtual_expr!,refRow,reader,refEvalOpts);}
          catch{refRow[vc.name]=null;}
        }
        const lbl=labelCol&&refRow[labelCol]!=null&&refRow[labelCol]!==''?String(refRow[labelCol]):String(refId);
        const img=imageCol&&typeof refRow[imageCol]==='string'&&refRow[imageCol]?String(refRow[imageCol]):undefined;
        const deco=decoration&&labelCol?dataStyleFor(labelCol,refRow,decoration,decoEvalOpts).appearance:undefined;
        map.set(refId,{label:lbl,...(img?{image:img}:{}),...(deco?{decoration:deco}:{})});
      }else{
        const refRow:Record<string,Value>=decoration
          ? {
              id:refId,
              ...Object.fromEntries(refPhysical.filter(c=>selectSet.has(c.name)).map(c=>[c.name,normalizeValue(c,raw[c.name])])),
            }
          : {id:refId};
        const lbl=labelCol&&raw[labelCol]!=null&&raw[labelCol]!==''?String(raw[labelCol]):String(refId);
        const img=imageCol&&typeof raw[imageCol]==='string'&&raw[imageCol]?String(raw[imageCol]):undefined;
        const deco=decoration&&labelCol?dataStyleFor(labelCol,refRow,decoration,decoEvalOpts).appearance:undefined;
        map.set(refId,{label:lbl,...(img?{image:img}:{}),...(deco?{decoration:deco}:{})});
      }
    }
    if(refCacheKey&&!needsVirtual){
      if(map.size<=5000)serverCache.refLabels.set(refCacheKey,map,undefined,[`tbl:${refTable}`]);
    }
    byTable.set(refTable,map);
  }

  const byColumn=new Map<string,Map<number,RefResolved>>();
  for(const col of refCols){
    const map=byTable.get(col.ref_table!);
    if(map)byColumn.set(col.name,map);
  }
  return byColumn;
}

function applyRefLabels(enriched:Record<string,unknown>,row:Record<string,Value>,refLabels:Map<string,Map<number,RefResolved>>){
  for(const [colName,map] of refLabels){
    const val=row[colName];
    if(val!=null&&val!==''&&Number.isSafeInteger(Number(val))){
      const resolved=map.get(Number(val));
      const label=resolved?.label??String(val);
      enriched[colName+'_label']=label;
      enriched[colName+'__label']=label;
      if(resolved?.image)enriched[colName+'__image']=resolved.image;
      if(resolved?.decoration)enriched[colName+'__decoration']=resolved.decoration;
    }
  }
}

async function groupedPage<T extends Record<string,unknown>>(
  session:DatabaseSession,context:ManagedRuntimeContext,columns:Column[],rows:T[],
  grouping:NonNullable<ReturnType<typeof parseGrouping>>,page:number,size:number,
){
  const names=grouping.levels.map(level=>level.column);
  const groupedColumns=columns.filter(column=>names.includes(column.name));
  const byId=new Map(rows.map(row=>[Number(row.id),row]));
  const groupRows=rows.map(row=>({
    id:Number(row.id),
    ...Object.fromEntries(names.map(name=>[name,row[name] as Value])),
  }));
  const labels=await resolveRefLabelsForRows(session,context,groupedColumns,groupRows);
  for(const row of groupRows)applyRefLabels(row,row,labels);
  const result=groupedMemoryPage(groupRows,grouping.levels,grouping.path,groupedColumns,page,size);
  return {...result,rows:result.rows.map(row=>byId.get(Number(row.id))!)};
}

const SIMPLE_DATE_EXPR=/^\s*DATE\s*\(\s*\[([a-zA-Z0-9_]+)\]\s*\)\s*$/i;
function fastSimpleVirtual(vc:Column,row:Record<string,Value>):{hit:true;value:Value}|{hit:false}{
  const m=SIMPLE_DATE_EXPR.exec(vc.virtual_expr||'');
  if(m){
    const raw=row[m[1]];
    if(raw==null||raw==='')return {hit:true,value:''};
    const dm=/^(\d{4}-\d{2}-\d{2})/.exec(String(raw).trim());
    if(dm)return {hit:true,value:dm[1]};
  }
  return {hit:false};
}

function neededVirtualColumns(columns:Column[],requested?:Iterable<string>):Column[]{
  const virtuals=columns.filter(c=>c.is_virtual&&c.virtual_expr?.trim());
  if(!requested)return virtuals;
  const visited=new Set<string>(),ordered:Column[]=[];
  const byName=new Map(virtuals.map(column=>[column.name,column]));
  function visit(name:string){
    const column=byName.get(name);
    if(!column||visited.has(name))return;
    visited.add(name);
    try{for(const dep of references(column.virtual_expr!))visit(dep);}catch{/* ignore */}
    ordered.push(column);
  }
  for(const name of requested)visit(name);
  return ordered;
}

async function loadVisibleRows(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  table:string,
  columns:Column[],
  limit=1000,
  opts?:{filters?:DatabaseFilter[];onlyVirtuals?:Iterable<string>;skipRefLabels?:boolean;ascending?:boolean},
){
  const physical=columns.filter(c=>!c.is_virtual);
  const rawRows=(await session.execute({
    kind:'select',
    table:'t_'+table,
    columns:['id',...physical.map(c=>c.name)],
    textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
    ...(opts?.filters?.length?{filters:opts.filters}:{}),
    order:[{column:'id',descending:!opts?.ascending}],
    limit:Math.min(1000,Math.max(1,limit)),
  })).rows;
  const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
  const allowed=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
  const visible=allowed?rawRows.filter(allowed):rawRows;

  const virtuals=opts?.onlyVirtuals!==undefined?neededVirtualColumns(columns,opts.onlyVirtuals):columns.filter(c=>c.is_virtual&&c.virtual_expr?.trim());
  const reader=systemExpressionReader(session,context);
  const evalOpts=virtuals.length?await expressionEvalOptions(session,context,table,columns):null;

  const evaluatedRows:Record<string,Value>[]=[];
  for(const raw of visible){
    const row:Record<string,Value>={
      id:Number(raw.id),
      ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
    };
    if(virtuals.length&&evalOpts){
      for(const vc of virtuals){
        try{row[vc.name]=await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts);}
        catch{row[vc.name]=null;}
      }
    }
    evaluatedRows.push(row);
  }

  const refLabels=opts?.skipRefLabels?new Map<string,Map<number,RefResolved>>():await resolveRefLabelsForRows(session,context,columns,evaluatedRows,reader);
  const selfLabelCol=labelTextColumn(columns);
  const selfImageCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
  const out:Record<string,unknown>[]=[];
  for(const row of evaluatedRows){
    const enriched:Record<string,unknown>={
      ...row,
      __version:rowVersion(table,physical,row),
      __label:selfLabelCol&&row[selfLabelCol]!=null?String(row[selfLabelCol]):String(row.id),
      ...(selfImageCol&&typeof row[selfImageCol]==='string'?{__image:row[selfImageCol]}:{}),
    };
    if(!opts?.skipRefLabels)applyRefLabels(enriched,row,refLabels);
    out.push(enriched);
  }
  return out;
}

export function createSystemLegacyDataHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);

  async function resolveContext(request:Request,write:boolean){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,options);
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    if(!resolved.application)throw new AuthError('กรุณาเลือกแอป',400);
    return {token,url,context:{user:resolved.user,application:resolved.application,access:resolved.access} as ManagedRuntimeContext};
  }

  return {
    async getData(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,false);
        if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        const data=await database.transaction(async session=>{
          const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=columns.filter(c=>!c.is_virtual);
          const reader=systemExpressionReader(session,context);
          const evalOpts=await expressionEvalOptions(session,context,table,columns);

          if(url.searchParams.get('create_check')==='1'){
            if(!tableAccess(context.access,table).create)return {allowed:false,message:'ไม่มีสิทธิ์เพิ่มข้อมูลในตารางนี้'};
            const createIf=String(definition.create_if||'').trim();
            if(!createIf)return {allowed:true,message:''};
            const ok=asBoolean(await evaluateAsyncExpression(createIf,{},reader,evalOpts));
            return {allowed:ok,message:ok?'':String(definition.create_error||'ไม่สามารถเพิ่มข้อมูลได้ตามเงื่อนไขของตาราง')};
          }

          if(url.searchParams.get('defaults')==='1'){
            if(!tableAccess(context.access,table).create)throw new AuthError('ไม่มีสิทธิ์เพิ่มข้อมูลในตารางนี้',403);
            const rowCtx:Record<string,Value>={id:null};
            for(const col of columns)rowCtx[col.name]=['list','enumlist'].includes(col.type)?[]:null;
            for(const col of physical){
              if(col.default_expr?.trim()){
                const computed=await evaluateAsyncExpression(col.default_expr,rowCtx,reader,evalOpts);
                rowCtx[col.name]=normalizeValue(col,computed);
              }
            }
            const values:Record<string,unknown>=Object.fromEntries(physical.map(c=>[c.name,c.type==='yesno'?(rowCtx[c.name]??null):rowCtx[c.name]]));
            const previewEmail=(request.headers.get('x-nocode-preview-email')||'').toLowerCase();
            const epoch=createHash('sha256').update(context.application.id).digest('hex').slice(0,32);
            const boundary=createHash('sha256').update(JSON.stringify([context.application.id,'',context.user.id,previewEmail])).digest('hex');
            return {submission_context:`${epoch}.${boundary}.${Date.now()}`,values};
          }

          const filters=parseFilters(url.searchParams.get('filters'),columns);

          if(url.searchParams.has('options_for')){
            const optCol=url.searchParams.get('options_for')||'';
            const foundCol=columns.find(c=>c.name===optCol);
            if(!foundCol)return {options:[],empty:false,truncated:false};
            const wantCounts=url.searchParams.get('option_counts')==='1';
            const optQ=(url.searchParams.get('option_q')||'').trim().toLowerCase();
            const optSliceName=url.searchParams.get('slice');
            const optReadRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
            let optSliceExpr='';
            let optSlicePlan:SliceSqlPlan|null=null;
            if(optSliceName){
              if(!IDENT.test(optSliceName))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง',400);
              const slice=(await session.execute({
                kind:'select',table:applicationTable(context.application.id,'_slices'),
                columns:['filter_expr'],filters:[eq('name',optSliceName),eq('table_name',table)],limit:1,
              })).rows[0];
              optSliceExpr=String(slice?.filter_expr||'').trim();
              optSlicePlan=optSliceExpr
                ? compileSliceToSqlFilters(optSliceExpr,columns,{
                  userEmail:evalOpts.userEmail,
                  userId:evalOpts.userId,
                  userRole:evalOpts.userRole,
                  userRoleKey:evalOpts.userRoleKey,
                  now:evalOpts.now,
                })
                : {mode:'all'};
            }
            if(optSlicePlan?.mode==='none'){
              return {options:[],empty:false,truncated:false,...(wantCounts?{total:0,empty_count:0}:{})};
            }
            const optIsPhysical=!foundCol.is_virtual;
            const optFiltersPhysical=filters.every(f=>physical.some(c=>c.name===f.column));
            const counts=new Map<string,{label:string;count:number}>();
            let emptyCount=0;
            let totalScanned=0;

            if(optIsPhysical&&optFiltersPhysical&&!optReadRule&&(!optSliceName||optSlicePlan!==null)){
              const sqlFilters:DatabaseFilter[]=[...(optSlicePlan?.mode==='filters'?optSlicePlan.filters:[])];
              const selectCols=[...new Set(['id',optCol,...filters.map(f=>f.column)])];
              const textCols=['id',...selectCols.filter(cn=>['ref','user'].includes(physical.find(c=>c.name===cn)?.type||''))];
              const rawCounts=new Map<string,number>();
              let afterId=0;
              for(;;){
                const batch=(await session.execute({
                  kind:'select',table:'t_'+table,
                  columns:selectCols,textColumns:textCols,
                  filters:[...sqlFilters,...(afterId>0?[{column:'id',operator:'gt' as const,value:afterId}]:[])],
                  order:[{column:'id'}],
                  limit:1000,
                })).rows;
                if(!batch.length)break;
                afterId=Number(batch[batch.length-1].id);
                for(const raw of batch){
                  if(filters.length){
                    const normRow:Record<string,Value>={
                      id:Number(raw.id),
                      ...Object.fromEntries(selectCols.filter(cn=>cn!=='id').map(cn=>[cn,normalizeValue(physical.find(c=>c.name===cn)!,raw[cn])])),
                    };
                    if(!matchesFilters(normRow,filters,columns))continue;
                  }
                  totalScanned++;
                  const v=normalizeValue(foundCol,raw[optCol]);
                  if(v===null||v===undefined||v===''||(Array.isArray(v)&&!v.length)){emptyCount++;continue;}
                  if(Array.isArray(v)){
                    for(const item of v){
                      const s=String(item);
                      rawCounts.set(s,(rawCounts.get(s)||0)+1);
                    }
                  }else{
                    const s=String(v);
                    rawCounts.set(s,(rawCounts.get(s)||0)+1);
                  }
                }
                if(batch.length<1000||totalScanned>=100000)break;
              }
              const refLabelMap=new Map<string,string>();
              if(foundCol.type==='ref'&&foundCol.ref_table&&rawCounts.size){
                const fakeRows=[...rawCounts.keys()].map(idVal=>({[optCol]:Number(idVal)||idVal}));
                const resolved=await resolveRefLabelsForRows(session,context,[foundCol],fakeRows as Record<string,Value>[],reader);
                const tblMap=resolved.get(optCol);
                if(tblMap){
                  for(const [k,info] of tblMap.entries())refLabelMap.set(String(k),info.label);
                }
              }
              for(const [s,cnt] of rawCounts.entries()){
                const lbl=foundCol.type==='ref'?(refLabelMap.get(s)??s):s;
                if(optQ&&!lbl.toLowerCase().includes(optQ)&&!s.toLowerCase().includes(optQ))continue;
                counts.set(s,{label:lbl,count:cnt});
              }
            }else{
              const neededOptVirtuals=[optCol,...filters.map(f=>f.column)];
              let sampleRows=await loadVisibleRows(session,context,table,columns,10000,{onlyVirtuals:neededOptVirtuals});
              if(optSliceExpr&&optSlicePlan===null){
                const filtered:Record<string,unknown>[]=[];
                for(const r of sampleRows){
                  try{if(asBoolean(await evaluateAsyncExpression(optSliceExpr,r as Record<string,Value>,reader,evalOpts)))filtered.push(r);}catch{/* ignore */}
                }
                sampleRows=filtered;
              }
              if(filters.length)sampleRows=sampleRows.filter(r=>matchesFilters(r,filters,columns));
              totalScanned=sampleRows.length;
              for(const r of sampleRows){
                const v=r[optCol];
                if(v===null||v===undefined||v===''){emptyCount++;continue;}
                const s=String(v);
                const lbl=foundCol.type==='ref'?String(r[optCol+'__label']??s):s;
                if(optQ&&!lbl.toLowerCase().includes(optQ)&&!s.toLowerCase().includes(optQ))continue;
                const prev=counts.get(s);
                if(prev)prev.count++;
                else counts.set(s,{label:lbl,count:1});
              }
            }
            const allOpts=[...counts.entries()].map(([value,info])=>({value,label:info.label,...(wantCounts?{count:info.count}:{})}));
            return {
              options:allOpts.slice(0,500),
              empty:emptyCount>0,
              truncated:allOpts.length>500,
              ...(wantCounts?{total:totalScanned,empty_count:emptyCount}:{}),
            };
          }

          const singleId=url.searchParams.get('id');
          let grouping:ReturnType<typeof parseGrouping>;
          try{
            grouping=parseGrouping(url.searchParams,columns);
            if(grouping&&(!url.searchParams.has('page')||singleId!==null))throw new Error('การจัดกลุ่มต้องใช้การแบ่งหน้า');
          }catch(error){throw new AuthError((error as Error).message,400);}
          const sliceName=url.searchParams.get('slice');
          const q=(url.searchParams.get('q')||'').trim().toLowerCase();
          const sortCol=url.searchParams.get('sort')||'id';
          const sortDir=(url.searchParams.get('dir')||'desc').toLowerCase()==='asc'?1:-1;
          const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
          const sortIsPhysical=sortCol==='id'||physical.some(c=>c.name===sortCol);
          const allFiltersPhysical=filters.every(f=>physical.some(c=>c.name===f.column));

          const canCacheDataPage=url.searchParams.has('page')&&singleId===null&&!url.searchParams.has('refresh_source');
          const dataPageCacheKey=canCacheDataPage
            ? `${context.application.id}:${table}:${readRule?'u:'+context.user.id:'r:'+(context.access.applicationRole?.name||context.user.role)}:${url.search}`
            : '';
          if(dataPageCacheKey){
            const hit=serverCache.dataPages.get(dataPageCacheKey);
            if(hit!==undefined)return hit;
          }
          const storeDataPage=<T>(payload:T,sliceExprForTags=''):T=>{
            if(!dataPageCacheKey)return payload;
            const depTags=new Set<string>([`tbl:${table}`]);
            for(const c of columns){
              if(c.ref_table)depTags.add(`tbl:${c.ref_table}`);
              if(c.is_virtual&&c.virtual_expr){
                try{for(const t of tableReferences(c.virtual_expr))depTags.add(`tbl:${t}`);}catch{/* ignore */}
              }
            }
            if(sliceExprForTags){
              try{for(const t of tableReferences(sliceExprForTags))depTags.add(`tbl:${t}`);}catch{/* ignore */}
            }
            serverCache.dataPages.set(dataPageCacheKey,payload,120_000,[...depTags]);
            return payload;
          };

          let sliceFilterExpr='';
          let sliceSqlPlan:SliceSqlPlan|null=null;
          if(sliceName&&singleId===null){
            if(!IDENT.test(sliceName))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง',400);
            const slice=(await session.execute({
              kind:'select',table:applicationTable(context.application.id,'_slices'),
              columns:['filter_expr'],filters:[eq('name',sliceName),eq('table_name',table)],limit:1,
            })).rows[0];
              if(!slice)throw new AuthError('ไม่พบ Slice ของตารางนี้ กรุณาเลือก Slice ใหม่',400);
            sliceFilterExpr=String(slice?.filter_expr||'').trim();
            if(sliceFilterExpr){
              sliceSqlPlan=compileSliceToSqlFilters(sliceFilterExpr,columns,{
                userEmail:evalOpts.userEmail,
                userId:evalOpts.userId,
                userRole:evalOpts.userRole,
                userRoleKey:evalOpts.userRoleKey,
                now:evalOpts.now,
              });
            }else{
              sliceSqlPlan={mode:'all'};
            }
          }

          // Fast SQL pagination + SQL Search, Filter & Slice Pushdown for ANY table size (50k / 300k / 1M+ rows)
          if(!grouping&&url.searchParams.has('page')&&singleId===null&&(!sliceName||sliceSqlPlan!==null)&&!readRule&&sortIsPhysical&&allFiltersPhysical){
            const size=Math.max(1,Math.min(200,Number(url.searchParams.get('page_size')||25)));
            if(sliceSqlPlan?.mode==='none'){
              return {rows:[],total:0,page:1,page_size:size,pages:1};
            }
            const sqlFilters:DatabaseFilter[]=[...(sliceSqlPlan?.mode==='filters'?sliceSqlPlan.filters:[])];
            for(const f of filters){
              const col=physical.find(c=>c.name===f.column)!;
              const isNum=['number','decimal','price','percent','rating','yesno','ref','user'].includes(col.type);
              const isList=['list','enumlist'].includes(col.type);
              if(f.op==='empty'){
                sqlFilters.push({column:col.name,operator:'isEmpty',value:isList?'list':isNum?'numeric':'text'});
              }else if(f.op==='not_empty'){
                sqlFilters.push({column:col.name,operator:'isNotEmpty',value:isList?'list':isNum?'numeric':'text'});
              }else if(f.op==='contains'){
                sqlFilters.push({column:col.name,operator:'asciiContains',value:String(f.value??'')});
              }else{
                const rawVal=isList?String(f.value??''):normalizeValue(col,f.value);
                const dbVal=Array.isArray(rawVal)?JSON.stringify(rawVal):rawVal;
                const op=f.op==='ne'?'neOrNull':f.op==='gte'?'gte':f.op==='lte'?'lte':'eq';
                sqlFilters.push({column:col.name,operator:op,value:dbVal});
              }
            }
            let searchAnyOf:DatabaseFilter[][]|undefined;
            if(q){
              const branches:DatabaseFilter[][]=[[{column:'id',operator:'asciiContains',value:q}]];
              for(const col of physical){
                if(branches.length>=56)break;
                if(['image','file','signature'].includes(col.type))continue;
                branches.push([{column:col.name,operator:'asciiContains',value:q}]);
                // Also match Ref target labels in SQL (e.g. searching car license plate in inspection!)
                if(col.type==='ref'&&col.ref_table&&tableAccess(context.access,col.ref_table).read&&branches.length<62){
                  try{
                    const {columns:refCols}=await systemManagedTableColumns(session,context.application.id,col.ref_table);
                    const refTextCols=refCols.filter(rc=>!rc.is_virtual&&['text','longtext','email','phone','url','enum'].includes(rc.type)).slice(0,8);
                    if(refTextCols.length){
                      const refMatches=(await session.execute({
                        kind:'select',table:'t_'+col.ref_table,columns:['id'],textColumns:['id'],
                        anyOf:refTextCols.map(rc=>[{column:rc.name,operator:'asciiContains' as const,value:q}]),
                        limit:500,
                      })).rows.map(r=>Number(r.id)).filter(n=>Number.isSafeInteger(n)&&n>0);
                      if(refMatches.length)branches.push([{column:col.name,operator:'in',values:refMatches}]);
                    }
                  }catch{/* ignore inaccessible ref */}
                }
              }
              searchAnyOf=branches;
            }
            const total=Number((await session.execute({
              kind:'countRows',table:'t_'+table,
              ...(sqlFilters.length?{filters:sqlFilters}:{}),
              ...(searchAnyOf?{anyOf:searchAnyOf}:{}),
            })).rows[0]?.count??0);
            const pages=Math.max(1,Math.ceil(total/size));
            const page=Math.max(1,Math.min(pages,Number(url.searchParams.get('page')||1)));
            const rawPage=total===0?[]:(await session.execute({
              kind:'select',table:'t_'+table,
              columns:['id',...physical.map(c=>c.name)],
              textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
              ...(sqlFilters.length?{filters:sqlFilters}:{}),
              ...(searchAnyOf?{anyOf:searchAnyOf}:{}),
              order:sortCol==='id'?[{column:'id',descending:sortDir<0}]:[{column:sortCol,descending:sortDir<0},{column:'id',descending:sortDir<0}],
              limit:size,offset:(page-1)*size,
            })).rows;
            const fieldsParam=url.searchParams.get('fields');
            let requestedFields:string[]|undefined;
            if(fieldsParam){
              try{
                const parsed=JSON.parse(fieldsParam);
                if(Array.isArray(parsed))requestedFields=parsed.filter((f):f is string=>typeof f==='string');
              }catch{/* ignore */}
            }
            const selfLabelCol=labelTextColumn(columns);
            const selfImageCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
            const virtuals=requestedFields
              ? neededVirtualColumns(columns,[...requestedFields,...(selfLabelCol?[selfLabelCol]:[]),...(selfImageCol?[selfImageCol]:[])])
              : columns.filter(c=>c.is_virtual&&c.virtual_expr?.trim());
            const evaluatedPage:Record<string,Value>[]=[];
            for(const raw of rawPage){
              const row:Record<string,Value>={
                id:Number(raw.id),
                ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
              };
              if(virtuals.length){
                for(const vc of virtuals){
                  try{row[vc.name]=await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts);}
                  catch{row[vc.name]=null;}
                }
              }
              evaluatedPage.push(row);
            }
            const refColsForPage=requestedFields
              ? columns.filter(c=>requestedFields!.includes(c.name)||c.name===selfLabelCol)
              : columns;
            const refLabels=await resolveRefLabelsForRows(session,context,refColsForPage,evaluatedPage,reader);
            const pageRows:Record<string,unknown>[]=[];
            for(const row of evaluatedPage){
              const enriched:Record<string,unknown>={
                ...row,
                __version:rowVersion(table,physical,row),
                __label:selfLabelCol&&row[selfLabelCol]!=null?String(row[selfLabelCol]):String(row.id),
                ...(selfImageCol&&typeof row[selfImageCol]==='string'?{__image:row[selfImageCol]}:{}),
              };
              applyRefLabels(enriched,row,refLabels);
              pageRows.push(enriched);
            }
            // Compute exact server-side group counts for each group visible on the current page
            // Supports physical columns, DATE([physical_col]) virtual columns (fast SQL), and general virtual columns!
            const groupCountColParam=url.searchParams.get('group_count_col')||'';
            const groupCountCol=groupCountColParam?columns.find(c=>c.name===groupCountColParam):undefined;
            let groupCounts:Record<string,number>|undefined;
            if(groupCountCol&&pageRows.length){
              groupCounts={};
              const seenGroupKeys=new Map<string,unknown>();
              for(const row of pageRows){
                const v=row[groupCountCol.name];
                const k=v==null||v===''||(Array.isArray(v)&&!v.length)?'empty':JSON.stringify(v);
                if(!seenGroupKeys.has(k))seenGroupKeys.set(k,v);
              }
              if(!groupCountCol.is_virtual){
                const isNum=['number','decimal','price','percent','rating','yesno','ref','user'].includes(groupCountCol.type);
                const isList=['list','enumlist'].includes(groupCountCol.type);
                await Promise.all([...seenGroupKeys.entries()].map(async([k,v])=>{
                  const gFilter:DatabaseFilter=k==='empty'
                    ? {column:groupCountCol.name,operator:'isEmpty',value:isList?'list':isNum?'numeric':'text'}
                    : {column:groupCountCol.name,operator:'eq',value:typeof v==='boolean'?(v?1:0):Array.isArray(v)?JSON.stringify(v):(v as string|number)};
                  const cnt=Number((await session.execute({
                    kind:'countRows',table:'t_'+table,
                    filters:[...sqlFilters,gFilter],
                    ...(searchAnyOf?{anyOf:searchAnyOf}:{}),
                  })).rows[0]?.count??0);
                  groupCounts![k]=cnt;
                }));
              }else if(groupCountCol.virtual_expr?.trim()){
                const dateMatch=/^\s*DATE\s*\(\s*\[([a-zA-Z0-9_]+)\]\s*\)\s*$/i.exec(groupCountCol.virtual_expr);
                const dateSrcCol=dateMatch?physical.find(c=>c.name===dateMatch[1]):undefined;
                if(dateSrcCol){
                  await Promise.all([...seenGroupKeys.entries()].map(async([k,v])=>{
                    const gFilter:DatabaseFilter=k==='empty'
                      ? {column:dateSrcCol.name,operator:'isEmpty',value:'text'}
                      : {column:dateSrcCol.name,operator:'asciiContains',value:String(v).slice(0,10)};
                    const cnt=Number((await session.execute({
                      kind:'countRows',table:'t_'+table,
                      filters:[...sqlFilters,gFilter],
                      ...(searchAnyOf?{anyOf:searchAnyOf}:{}),
                    })).rows[0]?.count??0);
                    groupCounts![k]=cnt;
                  }));
                }else{
                  // General virtual group column: evaluate only referenced columns across matching rows (up to 20k)
                  let vRefs:string[]=[];
                  try{vRefs=references(groupCountCol.virtual_expr);}catch{/* ignore */}
                  const depVirtuals=neededVirtualColumns(columns,[groupCountCol.name,...vRefs]);
                  const neededPhys=physical.filter(c=>vRefs.includes(c.name)||depVirtuals.some(vc=>{try{return references(vc.virtual_expr||'').includes(c.name);}catch{return false;}}));
                  const selCols=[...new Set(['id',...neededPhys.map(c=>c.name)])];
                  const txtCols=['id',...neededPhys.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)];
                  let afterId=0,scanned=0;
                  for(const k of seenGroupKeys.keys())groupCounts[k]=0;
                  for(;;){
                    const batch=(await session.execute({
                      kind:'select',table:'t_'+table,
                      columns:selCols,textColumns:txtCols,
                      filters:[...sqlFilters,...(afterId>0?[{column:'id',operator:'gt' as const,value:afterId}]:[])],
                      ...(searchAnyOf?{anyOf:searchAnyOf}:{}),
                      order:[{column:'id'}],
                      limit:1000,
                    })).rows;
                    if(!batch.length)break;
                    afterId=Number(batch[batch.length-1].id);
                    for(const raw of batch){
                      scanned++;
                      const rObj:Record<string,Value>={
                        id:Number(raw.id),
                        ...Object.fromEntries(neededPhys.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
                      };
                      for(const vc of depVirtuals){
                        try{rObj[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,rObj,reader,evalOpts));}
                        catch{rObj[vc.name]=null;}
                      }
                      const gv=rObj[groupCountCol.name];
                      const gk=gv==null||gv===''||(Array.isArray(gv)&&!gv.length)?'empty':JSON.stringify(gv);
                      if(seenGroupKeys.has(gk))groupCounts[gk]=(groupCounts[gk]||0)+1;
                    }
                    if(batch.length<1000||scanned>=20000)break;
                  }
                }
              }
            }
            return storeDataPage({rows:pageRows,total,page,page_size:size,pages,...(groupCounts?{group_counts:groupCounts}:{})},sliceFilterExpr);
          }

          let rows:Record<string,unknown>[];
          if(singleId!==null){
            const id=Number(singleId);
            if(!/^[1-9]\d*$/.test(singleId)||!Number.isSafeInteger(id))throw new AuthError('รหัสแถวไม่ถูกต้อง',400);
            const raw=await loadNormalizedRow(session,table,columns,id);
            const visible=raw&&(!readRule||(await systemRowPredicate(session,readRule,physical,context.user,context.access))(raw));
            if(visible&&raw){
              const rowObj:Record<string,Value>={...raw};
              const virtuals=columns.filter(c=>c.is_virtual&&c.virtual_expr?.trim());
              for(const vc of virtuals){
                try{rowObj[vc.name]=await evaluateAsyncExpression(vc.virtual_expr!,rowObj,reader,evalOpts);}
                catch{rowObj[vc.name]=null;}
              }
              const enriched:Record<string,unknown>={...rowObj,__version:rowVersion(table,physical,rowObj)};
              const lblCol=labelTextColumn(columns);
              const imgCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
              enriched.__label=lblCol&&rowObj[lblCol]!=null?String(rowObj[lblCol]):String(id);
              if(imgCol&&typeof rowObj[imgCol]==='string')enriched.__image=rowObj[imgCol];
              const refLabels=await resolveRefLabelsForRows(session,context,columns,[rowObj],reader);
              applyRefLabels(enriched,rowObj,refLabels);
              rows=[enriched];
            }else rows=[];
          }else if(grouping||sliceName&&sliceFilterExpr){
            // Optimized grouping / complex Slice scan:
            // 1. Push physical filters + SQL-compiled Slice filters into SQL WHERE
            // 2. Project only needed physical columns during scan when paginating (hydrate full 25 rows after paging)
            // 3. Fast sync DATE([col]) virtual eval + skip redundant JS slice eval when pushed to SQL
            // 4. Support fast pagination even with search `q` so heavy remainingVirtuals only run on 25 page rows
            const needsJsSliceFilter=!!sliceFilterExpr&&!(grouping&&sliceSqlPlan?.mode==='filters');
            let filterRefs:string[]=[];
            if(needsJsSliceFilter){try{filterRefs=references(sliceFilterExpr);}catch{/* ignore */}}
            const groupFields=grouping?.levels.map(level=>level.column)??[];
            const groupCountColParam=url.searchParams.get('group_count_col')||'';
            const filterVirtuals=neededVirtualColumns(columns,[
              ...filterRefs,...(grouping?[...groupFields,sortCol,...filters.map(filter=>filter.column)]:[]),
              ...(groupCountColParam?[groupCountColParam]:[]),
            ]);
            const remainingVirtuals=columns.filter(c=>c.is_virtual&&c.virtual_expr?.trim()&&!filterVirtuals.some(f=>f.name===c.name));
            const remainingSet=new Set(remainingVirtuals.map(c=>c.name));
            const canPageBeforeRemaining=url.searchParams.has('page')
              &&(!q||!!grouping)
              &&!filters.some(f=>remainingSet.has(f.column))
              &&!remainingSet.has(sortCol);
            const useProjection=!!grouping&&canPageBeforeRemaining&&!q&&!readRule;
            const scanPhysNames=new Set<string>();
            if(useProjection){
              for(const name of [...groupFields,sortCol,...filters.map(f=>f.column),...filterRefs,...(groupCountColParam?[groupCountColParam]:[])]){
                if(physical.some(c=>c.name===name))scanPhysNames.add(name);
              }
              for(const vc of filterVirtuals){
                try{for(const dep of references(vc.virtual_expr||'')){if(physical.some(c=>c.name===dep))scanPhysNames.add(dep);}}catch{/* ignore */}
              }
            }
            const scanPhysical=useProjection?physical.filter(c=>scanPhysNames.has(c.name)):physical;
            const groupedSqlFilters:DatabaseFilter[]=[...(grouping&&sliceSqlPlan?.mode==='filters'?sliceSqlPlan.filters:[])];
            const residualFilters:typeof filters=[];
            for(const f of filters){
              const col=physical.find(c=>c.name===f.column);
              if(col){
                const isNum=['number','decimal','price','percent','rating','yesno','ref','user'].includes(col.type);
                const isList=['list','enumlist'].includes(col.type);
                if(f.op==='empty')groupedSqlFilters.push({column:col.name,operator:'isEmpty',value:isList?'list':isNum?'numeric':'text'});
                else if(f.op==='not_empty')groupedSqlFilters.push({column:col.name,operator:'isNotEmpty',value:isList?'list':isNum?'numeric':'text'});
                else if(f.op==='contains')groupedSqlFilters.push({column:col.name,operator:'asciiContains',value:String(f.value??'')});
                else{
                  const rawVal=isList?String(f.value??''):normalizeValue(col,f.value);
                  const dbVal=Array.isArray(rawVal)?JSON.stringify(rawVal):rawVal;
                  const op=f.op==='ne'?'neOrNull':f.op==='gte'?'gte':f.op==='lte'?'lte':'eq';
                  groupedSqlFilters.push({column:col.name,operator:op,value:dbVal});
                }
              }else residualFilters.push(f);
            }
            const rawAll:Record<string,unknown>[]=[];
            let afterId=0;
            const batchSize=1000;
            for(;!grouping||sliceSqlPlan?.mode!=='none';){
              const batch=(await session.execute({
                kind:'select',table:'t_'+table,
                columns:['id',...scanPhysical.map(c=>c.name)],
                textColumns:['id',...scanPhysical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
                filters:[...groupedSqlFilters,...(afterId>0?[{column:'id',operator:'gt' as const,value:afterId}]:[])],
                order:[{column:'id'}],
                limit:batchSize,
              })).rows;
              if(!batch.length)break;
              rawAll.push(...batch);
              afterId=Number(batch[batch.length-1].id);
              if(grouping&&rawAll.length>100000)throw new AuthError('ข้อมูลที่ใช้จัดกลุ่มเกิน 100,000 แถว กรุณาจำกัดข้อมูลด้วย Slice',422);
              if(batch.length<batchSize||!grouping&&rawAll.length>=10000)break;
            }
            const allowedFn=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
            const visibleRaw=allowedFn?rawAll.filter(allowedFn):rawAll;
            const matchedRows:Record<string,Value>[]=[];
            for(const raw of visibleRaw){
              const row:Record<string,Value>={id:Number(raw.id)};
              for(const c of scanPhysical)row[c.name]=normalizeValue(c,raw[c.name]);
              for(const vc of filterVirtuals){
                const fast=fastSimpleVirtual(vc,row);
                if(fast.hit){row[vc.name]=fast.value;continue;}
                try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
                catch{row[vc.name]=null;}
              }
              if(!needsJsSliceFilter||asBoolean(await evaluateAsyncExpression(sliceFilterExpr,row,reader,evalOpts))){
                matchedRows.push(row);
              }
            }
            const selfLabelCol=labelTextColumn(columns);
            const selfImageCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
            if(canPageBeforeRemaining){
              let pageCandidates=residualFilters.length?matchedRows.filter(row=>matchesFilters(row,residualFilters,columns)):matchedRows;
              if(q){
                const needle=q.toLowerCase();
                pageCandidates=pageCandidates.filter(row=>Object.values(row).some(v=>v!=null&&String(v).toLowerCase().includes(needle)));
              }
              pageCandidates.sort((a,b)=>{
                const av=a[sortCol],bv=b[sortCol];
                if(av==null&&bv==null)return 0;
                if(av==null)return 1;
                if(bv==null)return -1;
                if(typeof av==='number'&&typeof bv==='number')return (av-bv)*sortDir;
                return String(av).localeCompare(String(bv),'th')*sortDir;
              });
              const size=grouping?Math.max(1,Math.min(200,Number(url.searchParams.get('page_size')||25))):Math.min(100,Math.max(10,Number(url.searchParams.get('page_size')||25)));
              const requested=Math.max(1,Number(url.searchParams.get('page')||1));
              const grouped=grouping?await groupedPage(session,context,columns,pageCandidates,grouping,requested,size):null;
              const total=grouped?.total??pageCandidates.length;
              const pages=Math.max(1,Math.ceil(total/size));
              const page=grouped?.page??Math.min(pages,requested);
              let pageSlice=grouped?.rows??pageCandidates.slice((page-1)*size,page*size);
              if(useProjection&&pageSlice.length){
                const pageIds=pageSlice.map(r=>Number(r.id)).filter(n=>Number.isSafeInteger(n)&&n>0);
                const fullRows=(await session.execute({
                  kind:'select',table:'t_'+table,
                  columns:['id',...physical.map(c=>c.name)],
                  textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
                  filters:[{column:'id',operator:'in',values:pageIds}],
                  limit:pageIds.length,
                })).rows;
                const fullById=new Map(fullRows.map(r=>[Number(r.id),r]));
                pageSlice=pageSlice.map(row=>{
                  const fullRaw=fullById.get(Number(row.id));
                  if(!fullRaw)return row;
                  const hydrated:Record<string,Value>={id:Number(row.id)};
                  for(const c of physical)hydrated[c.name]=normalizeValue(c,fullRaw[c.name]);
                  for(const vc of filterVirtuals)hydrated[vc.name]=row[vc.name];
                  return hydrated;
                });
              }
              let sliceFields:string[]|null=null;
              const fieldsRaw=url.searchParams.get('fields');
              if(fieldsRaw){
                try{const parsed=JSON.parse(fieldsRaw);if(Array.isArray(parsed)&&parsed.length)sliceFields=parsed.map(String);}catch{/* ignore */}
              }
              const targetVirtuals=sliceFields
                ? neededVirtualColumns(columns,[...sliceFields,...(selfLabelCol?[selfLabelCol]:[]),...(selfImageCol?[selfImageCol]:[])]).filter(vc=>remainingSet.has(vc.name))
                : remainingVirtuals;
              for(const row of pageSlice){
                for(const vc of targetVirtuals){
                  const fast=fastSimpleVirtual(vc,row);
                  if(fast.hit){row[vc.name]=fast.value;continue;}
                  try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
                  catch{row[vc.name]=null;}
                }
              }
              const refColsForPage=sliceFields
                ? columns.filter(c=>sliceFields!.includes(c.name)||c.name===selfLabelCol)
                : columns;
              const refLabels=await resolveRefLabelsForRows(session,context,refColsForPage,pageSlice,reader);
              const pageRows=pageSlice.map(row=>{
                const enriched:Record<string,unknown>={
                  ...row,
                  __version:rowVersion(table,physical,row),
                  __label:selfLabelCol&&row[selfLabelCol]!=null?String(row[selfLabelCol]):String(row.id),
                  ...(selfImageCol&&typeof row[selfImageCol]==='string'?{__image:row[selfImageCol]}:{}),
                };
                applyRefLabels(enriched,row,refLabels);
                return enriched;
              });
              let groupCounts:Record<string,number>|undefined;
              if(groupCountColParam&&columns.some(c=>c.name===groupCountColParam)){
                groupCounts={};
                for(const row of pageCandidates){
                  const v=row[groupCountColParam];
                  const k=v==null||v===''||(Array.isArray(v)&&!v.length)?'empty':JSON.stringify(v);
                  groupCounts[k]=(groupCounts[k]||0)+1;
                }
              }
              return storeDataPage({...grouped,rows:pageRows,total,page,page_size:size,pages,...(groupCounts?{group_counts:groupCounts}:{})},sliceFilterExpr);
            }
            for(const row of matchedRows){
              for(const vc of remainingVirtuals){
                try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
                catch{row[vc.name]=null;}
              }
            }
            const refLabels=await resolveRefLabelsForRows(session,context,columns,matchedRows,reader);
            rows=matchedRows.map(row=>{
              const enriched:Record<string,unknown>={
                ...row,
                __version:rowVersion(table,physical,row),
                __label:selfLabelCol&&row[selfLabelCol]!=null?String(row[selfLabelCol]):String(row.id),
                ...(selfImageCol&&typeof row[selfImageCol]==='string'?{__image:row[selfImageCol]}:{}),
              };
              applyRefLabels(enriched,row,refLabels);
              return enriched;
            });
          }else rows=await loadVisibleRows(session,context,table,columns);
          if(sliceName&&!(sliceName&&sliceFilterExpr&&singleId===null)){
            if(!IDENT.test(sliceName))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง',400);
            const slice=(await session.execute({
              kind:'select',table:applicationTable(context.application.id,'_slices'),
              columns:['filter_expr','table_name'],filters:[eq('name',sliceName),eq('table_name',table)],limit:1,
            })).rows[0];
            if(!slice)throw new AuthError('ไม่พบ Slice ของตารางนี้ กรุณาเลือก Slice ใหม่',400);
            if(String(slice.filter_expr||'').trim()){
              const filtered:Record<string,unknown>[]=[];
              for(const row of rows){
                if(asBoolean(await evaluateAsyncExpression(String(slice.filter_expr),row as Record<string,Value>,reader,evalOpts))){
                  filtered.push(row);
                }
              }
              rows=filtered;
            }
          }

          if(filters.length){
            rows=rows.filter(row=>matchesFilters(row,filters,columns));
          }

          if(q){
            rows=rows.filter(row=>Object.values(row).some(v=>v!=null&&String(v).toLowerCase().includes(q)));
          }

          rows.sort((a,b)=>{
            const av=a[sortCol],bv=b[sortCol];
            if(av==null&&bv==null)return 0;
            if(av==null)return 1;
            if(bv==null)return -1;
            if(typeof av==='number'&&typeof bv==='number')return (av-bv)*sortDir;
            return String(av).localeCompare(String(bv),'th')*sortDir;
          });

          const total=rows.length;
          if(url.searchParams.has('page')){
            const size=Math.max(1,Math.min(200,Number(url.searchParams.get('page_size')||25)));
            if(grouping){
              const grouped=await groupedPage(session,context,columns,rows,grouping,Math.max(1,Number(url.searchParams.get('page')||1)),size);
              return {...grouped,page_size:size,pages:Math.max(1,Math.ceil(grouped.total/size))};
            }
            const pages=Math.max(1,Math.ceil(total/size));
            const page=Math.max(1,Math.min(pages,Number(url.searchParams.get('page')||1)));
            return {rows:rows.slice((page-1)*size,page*size),total,page,page_size:size,pages};
          }
          return singleId!==null||url.searchParams.get('all')==='1'?rows:rows.slice(0,500);
        });
        return authJsonResponse(request,data,token);
      }catch(error){
        if(error instanceof FormulaError)return authFailure(new AuthError(error.message,400));
        if(!(error instanceof AuthError))console.error('[expression-data] internal error:',error);
        return authFailure(error);
      }
    },

    async postData(request:Request,table:string){
      const started=performance.now();
      let actor:{id:number;name:string}|undefined,appId:string|null=null,reqPayload:unknown;
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,true);
        actor=context.user;appId=context.application.id;
        if(!tableAccess(context.access,table).create)throw new AuthError('ไม่มีสิทธิ์เพิ่มข้อมูลในตารางนี้',403);
        const formView=url.searchParams.get('form_view');
        const created=await database.transaction(async session=>withAuditActor(context.user,'/api/data/'+table,async()=>{
          const {body,image_urls}=await readDataBody(request,session,context.application.id,context.user.id,table);
          reqPayload=body;
          const {__children:children,...fields}=body;
          const {columns,values}=await prepareManagedActionInsert(session,context,table,fields);
          const inserted=await session.execute({kind:'insert',table:'t_'+table,values,returning:['id']});
          const id=Number(inserted.rows[0]?.id);
          await saveManagedTableChildren(session,context,table,columns,id,children);
          const fullRow={id,...values};
          await recordSystemWorkflowEvent(session,context,table,'create',fullRow);
          const action=formView?await runFormSavedSystemAction(session,context,table,id,formView):undefined;
          return {id,row:fullRow,...(Object.keys(image_urls).length?{image_urls}:{}),...(action?{action}:{})};
        }));
        void recordSystemUsage(database,{appId,actor,event:'create',target:table,status:201,request:reqPayload,durationMs:performance.now()-started});
        return authJsonResponse(request,created,token,201);
      }catch(error){
        if(actor){const info=usageErrorInfo(error);void recordSystemUsage(database,{appId,actor,event:'create',target:table,status:info.status,errorDetail:info.detail,request:reqPayload,durationMs:performance.now()-started});}
        return authFailure(error);
      }
    },

    async putData(request:Request,table:string){
      const started=performance.now();
      let actor:{id:number;name:string}|undefined,appId:string|null=null,reqPayload:unknown;
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,true);
        actor=context.user;appId=context.application.id;
        if(!tableAccess(context.access,table).update)throw new AuthError('ไม่มีสิทธิ์แก้ไขข้อมูลในตารางนี้',403);
        const formView=url.searchParams.get('form_view');
        const updated=await database.transaction(async session=>withAuditActor(context.user,'/api/data/'+table,async()=>{
          const {body:parsed,image_urls}=await readDataBody(request,session,context.application.id,context.user.id,table);
          reqPayload=parsed;
          const {id:bodyId,__version:version,__children:rawChildren,...updates}=parsed;
          const rawId=url.searchParams.get('id')??bodyId;
          const id=Number(rawId);
          if(!Number.isSafeInteger(id)||id<1)throw new AuthError('กรุณาระบุรหัสแถว (id) ที่ต้องการแก้ไข',400);
          const changes=Object.keys(updates).length>0;
          let snapshot:Record<string,Value>|undefined;
          if(version!==undefined||!changes){
            const {columns}=await systemManagedTableColumns(session,context.application.id,table);
            const {row:current}=await managedMutationRow(session,context,table,columns,id,'update','update');
            // /api/data sends a version of the normalized values, including Ref, List and Yes/No.
            snapshot={id,...Object.fromEntries(columns.filter(column=>!column.is_virtual)
              .map(column=>[column.name,normalizeValue(column,current[column.name])]))};
            assertRowVersion(table,columns,snapshot,version);
            if(!changes)await saveManagedTableChildren(session,context,table,columns,id,rawChildren);
          }
          const row=changes?await updateManagedActionRow(session,context,table,id,updates,rawChildren):snapshot;
          const action=formView?await runFormSavedSystemAction(session,context,table,id,formView):undefined;
          return {ok:true,id,row,...(Object.keys(image_urls).length?{image_urls}:{}),...(action?{action}:{})};
        }));
        void recordSystemUsage(database,{appId,actor,event:'update',target:table,status:200,request:reqPayload,durationMs:performance.now()-started});
        return authJsonResponse(request,updated,token);
      }catch(error){
        if(actor){const info=usageErrorInfo(error);void recordSystemUsage(database,{appId,actor,event:'update',target:table,status:info.status,errorDetail:info.detail,request:reqPayload,durationMs:performance.now()-started});}
        return authFailure(error);
      }
    },

    async patchData(request:Request,table:string){
      const started=performance.now();
      let actor:{id:number;name:string}|undefined,appId:string|null=null,reqPayload:unknown;
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        actor=context.user;appId=context.application.id;
        if(!tableAccess(context.access,table).update)throw new AuthError('ไม่มีสิทธิ์แก้ไขข้อมูลในตารางนี้',403);
        const body=await request.json().catch(()=>{throw new AuthError('ข้อมูลคำขอไม่ถูกต้อง',400);});
        reqPayload=body;
        if(!body||typeof body!=='object'||Array.isArray(body))throw new AuthError('ข้อมูลคำขอไม่ถูกต้อง',400);
        const rawIds=(body as Record<string,unknown>).ids;
        const rawUpdates=(body as Record<string,unknown>).updates;
        const rawVersions=(body as Record<string,unknown>).versions;
        if(!Array.isArray(rawIds)||!rawIds.length||rawIds.length>100)throw new AuthError('กรุณาเลือกแถวที่ต้องการแก้ไข 1–100 รายการ',400);
        const ids=[...new Set(rawIds.map(Number))];
        if(ids.some(id=>!Number.isSafeInteger(id)||id<1))throw new AuthError('รหัสแถวไม่ถูกต้อง',400);
        if(!rawUpdates||typeof rawUpdates!=='object'||Array.isArray(rawUpdates))throw new AuthError('กรุณาระบุคอลัมน์และค่าที่ต้องการแก้ไข',400);
        const updateEntries=Object.entries(rawUpdates as Record<string,unknown>).filter(([k])=>IDENT.test(k)&&k!=='id');
        if(!updateEntries.length||updateEntries.length>20)throw new AuthError('กรุณาเลือกคอลัมน์ที่ต้องการแก้ไข 1–20 คอลัมน์',400);
        const updates=Object.fromEntries(updateEntries);
        const versions=rawVersions&&typeof rawVersions==='object'&&!Array.isArray(rawVersions)?(rawVersions as Record<string,unknown>):{};
        const results:{id:number;ok:boolean;error?:string}[]=[];
        let success=0,failed=0;
        for(const id of ids){
          try{
            await database.transaction(async session=>withAuditActor(context.user,'/api/data/'+table+'#bulk-edit',async()=>{
              const v=versions[String(id)];
              if(typeof v==='string'&&v){
                const {columns}=await systemManagedTableColumns(session,context.application.id,table);
                const {row:current}=await managedMutationRow(session,context,table,columns,id,'update','update');
                const snapshot={id,...Object.fromEntries(columns.filter(column=>!column.is_virtual).map(column=>[column.name,normalizeValue(column,current[column.name])]))};
                assertRowVersion(table,columns,snapshot,v);
              }
              await updateManagedActionRow(session,context,table,id,updates);
            }));
            success++;
            results.push({id,ok:true});
          }catch(rowErr){
            failed++;
            const msg=rowErr instanceof Error?rowErr.message:'แก้ไขแถวนี้ไม่สำเร็จ';
            results.push({id,ok:false,error:msg});
          }
        }
        const firstErr=results.find(r=>!r.ok)?.error;
        void recordSystemUsage(database,{appId,actor,event:'update',target:`${table} (${success}/${ids.length})`,status:failed>0&&success===0?400:200,errorDetail:firstErr,request:{ids_count:ids.length,updates},durationMs:performance.now()-started});
        return authJsonResponse(request,{ok:true,total:ids.length,success,failed,results},token);
      }catch(error){
        if(actor){const info=usageErrorInfo(error);void recordSystemUsage(database,{appId,actor,event:'update',target:table,status:info.status,errorDetail:info.detail,request:reqPayload,durationMs:performance.now()-started});}
        return authFailure(error);
      }
    },

    async deleteData(request:Request,table:string){
      const started=performance.now();
      let actor:{id:number;name:string}|undefined,appId:string|null=null,targetId='';
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,true);
        actor=context.user;appId=context.application.id;
        let rawId:unknown=url.searchParams.get('id');
        if(rawId===null){
          try{const b=await request.json() as Record<string,unknown>;rawId=b?.id;}catch{/* ignore */}
        }
        const id=Number(rawId);
        if(!Number.isSafeInteger(id)||id<1)throw new AuthError('กรุณาระบุรหัสแถว (id) ที่ต้องการลบ',400);
        targetId=String(id);

        const deleted=await database.transaction(async session=>withAuditActor(context.user,'/api/data/'+table,async()=>{
          return deleteManagedTableRow(session,context,table,id,{execute:true});
        }));
        void recordSystemUsage(database,{appId,actor,event:'delete',target:`${table}#${id}`,status:200,durationMs:performance.now()-started});
        return authJsonResponse(request,{ok:true,id,deleted},token);
      }catch(error){
        if(actor){const info=usageErrorInfo(error);void recordSystemUsage(database,{appId,actor,event:'delete',target:targetId?`${table}#${targetId}`:table,status:info.status,errorDetail:info.detail,durationMs:performance.now()-started});}
        return authFailure(error);
      }
    },

    async viewData(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,false);
        if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const sliceName=url.searchParams.get('slice');
          let sliceExpr='';
          if(sliceName&&IDENT.test(sliceName)){
            const slice=(await session.execute({
              kind:'select',table:applicationTable(context.application.id,'_slices'),
              columns:['filter_expr'],filters:[eq('name',sliceName),eq('table_name',table)],limit:1,
            })).rows[0];
            sliceExpr=String(slice?.filter_expr||'').trim();
          }
          const startCol=url.searchParams.get('start_column')||'';
          const endCol=url.searchParams.get('end_column')||'';
          const extraCols=(url.searchParams.get('columns')||'').split(',').map(s=>s.trim()).filter(s=>IDENT.test(s));
          const labelCol=labelTextColumn(columns);
          const imgCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
          const needed:string[]=[...new Set([...(labelCol?[labelCol]:[]),...(imgCol?[imgCol]:[]),...(startCol?[startCol]:[]),...(endCol?[endCol]:[]),...extraCols])];
          let sqlSlicePlan:SliceSqlPlan|null=null;
          if(sliceExpr){
            const evalOpts=await expressionEvalOptions(session,context,table,columns);
            sqlSlicePlan=compileSliceToSqlFilters(sliceExpr,columns,{
              userEmail:evalOpts.userEmail,
              userId:evalOpts.userId,
              userRole:evalOpts.userRole,
              userRoleKey:evalOpts.userRoleKey,
              now:evalOpts.now,
            });
            if(sqlSlicePlan?.mode==='none')return {rows:[],total:0};
            if(!sqlSlicePlan){
              try{needed.push(...references(sliceExpr));}catch{/* ignore */}
            }
          }
          const physical=columns.filter(c=>!c.is_virtual);
          const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
          const allowedFn=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
          const baseFilters:DatabaseFilter[]=sqlSlicePlan?.mode==='filters'?[...sqlSlicePlan.filters]:[];
          const virtualsToRun=neededVirtualColumns(columns,needed);
          const neededPhysSet=extraCols.length&&!readRule
            ? new Set<string>([...needed,...virtualsToRun.flatMap(vc=>{try{return references(vc.virtual_expr||'');}catch{return [];}})])
            : null;
          const selectCols=neededPhysSet
            ? physical.filter(c=>neededPhysSet.has(c.name))
            : physical;
          const rawAll:Record<string,unknown>[]=[];
          const MAX_VIEW_ROWS=100000;
          let afterId=0;
          for(;;){
            const batch=(await session.execute({
              kind:'select',table:'t_'+table,
              columns:['id',...selectCols.map(c=>c.name)],
              textColumns:['id',...selectCols.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
              filters:[...baseFilters,...(afterId>0?[{column:'id',operator:'gt' as const,value:afterId}]:[])],
              order:[{column:'id'}],
              limit:1000,
            })).rows;
            if(!batch.length)break;
            rawAll.push(...batch);
            afterId=Number(batch[batch.length-1].id);
            if(batch.length<1000||rawAll.length>=MAX_VIEW_ROWS)break;
          }
          const visibleRaw=allowedFn?rawAll.filter(allowedFn):rawAll;
          const reader=virtualsToRun.length||(sliceExpr&&!sqlSlicePlan)?systemExpressionReader(session,context):null;
          const evalOpts=virtualsToRun.length||(sliceExpr&&!sqlSlicePlan)?await expressionEvalOptions(session,context,table,columns):null;
          const evaluated:Record<string,Value>[]=[];
          for(const raw of visibleRaw){
            const row:Record<string,Value>={
              id:Number(raw.id),
              ...Object.fromEntries(selectCols.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
            };
            if(virtualsToRun.length&&reader&&evalOpts){
              for(const vc of virtualsToRun){
                try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
                catch{row[vc.name]=null;}
              }
            }
            if(sliceExpr&&!sqlSlicePlan&&reader&&evalOpts){
              try{
                if(!asBoolean(await evaluateAsyncExpression(sliceExpr,row,reader,evalOpts)))continue;
              }catch{continue;}
            }
            evaluated.push(row);
          }
          const refColsNeeded=extraCols.length
            ? columns.filter(c=>needed.includes(c.name))
            : columns;
          const refLabels=await resolveRefLabelsForRows(session,context,refColsNeeded,evaluated,reader??systemExpressionReader(session,context));
          let rows:Record<string,unknown>[]=evaluated.map(row=>{
            const enriched:Record<string,unknown>={
              ...row,
              __label:labelCol&&row[labelCol]!=null?String(row[labelCol]):String(row.id),
              ...(imgCol&&typeof row[imgCol]==='string'?{__image:row[imgCol]}:{}),
            };
            applyRefLabels(enriched,row,refLabels);
            return enriched;
          });
          const from=url.searchParams.get('from')||'';
          const to=url.searchParams.get('to')||'';
          if(startCol&&from&&to){
            rows=rows.filter(r=>{
              const e=eventDays(r as {id:number;[key:string]:unknown},{calendar_start:startCol,calendar_end:endCol});
              return !!e&&e.start<to&&e.end>=from;
            });
          }
          return {rows,total:rows.length};
        });
        return authJsonResponse(request,data,token);
      }catch(error){
        if(error instanceof FormulaError)return authFailure(new AuthError(error.message,400));
        if(!(error instanceof AuthError))console.error('[expression-data] internal error:',error);
        return authFailure(error);
      }
    },

    async refOptions(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        let body:Record<string,unknown>={};
        try{
          const parsed=await request.json();
          if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))body=parsed as Record<string,unknown>;
        }catch{/* empty body allowed */}
        const q=typeof body.query==='string'?body.query.trim().toLowerCase():(typeof body.q==='string'?body.q.trim().toLowerCase():'');
        const limit=Math.max(1,Math.min(100,Number(body.limit??30)));
        const cursor=Math.max(0,Number(body.cursor??body.offset??0));
        const selectedIds=Array.isArray(body.selectedIds)?new Set(body.selectedIds.map(v=>String(v))):new Set<string>();
        const selectedOnly=Boolean(body.selectedOnly);
        const allowedList=Array.isArray(body.allowedIds)?[...new Set(body.allowedIds.map(v=>String(v)))]:null;

        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const labelCol=labelTextColumn(columns);
          const imageCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
          const labelVirtualNeeds=[...(labelCol?[labelCol]:[]),...(imageCol?[imageCol]:[])];
          const allRows:Record<string,unknown>[]=[];
          if(!selectedOnly){
            if(allowedList!==null){
              const numericAllowed=allowedList.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0);
              for(let i=0;i<numericAllowed.length;i+=500){
                const chunk=numericAllowed.slice(i,i+500);
                const batch=await loadVisibleRows(session,context,table,columns,chunk.length,{
                  filters:[{column:'id',operator:'in',values:chunk}],
                  onlyVirtuals:labelVirtualNeeds,
                  skipRefLabels:true,
                  ascending:true,
                });
                allRows.push(...batch);
              }
            }else{
              const maxScan=q?5000:1000;
              let afterId:number|undefined;
              while(allRows.length<maxScan){
                const batch=await loadVisibleRows(session,context,table,columns,Math.min(1000,maxScan-allRows.length),{
                  ...(afterId!==undefined?{filters:[{column:'id',operator:'gt',value:afterId}]}:{}),
                  onlyVirtuals:labelVirtualNeeds,
                  skipRefLabels:true,
                  ascending:true,
                });
                if(!batch.length)break;
                allRows.push(...batch);
                if(batch.length<1000)break;
                afterId=Number(batch[batch.length-1].id);
                if(!Number.isSafeInteger(afterId)||afterId<1)break;
              }
            }
          }
          const mapped=allRows.map(row=>({
            id:Number(row.id),
            label:String(labelCol&&row[labelCol]!=null?row[labelCol]:row.id),
            __label:String(labelCol&&row[labelCol]!=null?row[labelCol]:row.id),
            __image:imageCol&&typeof row[imageCol]==='string'?String(row[imageCol]):null,
          }));
          const mappedById=new Map(mapped.map(item=>[String(item.id),item]));
          const missingSelectedIds=[...selectedIds].filter(id=>!mappedById.has(id)&&Number.isSafeInteger(Number(id))&&Number(id)>0).map(Number);
          if(missingSelectedIds.length){
            const fetchedRows=await loadVisibleRows(session,context,table,columns,200,{
              filters:[{column:'id',operator:'in',values:missingSelectedIds.slice(0,200)}],
              onlyVirtuals:labelVirtualNeeds,
              skipRefLabels:true,
              ascending:true,
            });
            for(const r of fetchedRows){
              const lbl=String(labelCol&&r[labelCol]!=null?r[labelCol]:r.id);
              mappedById.set(String(r.id),{id:Number(r.id),label:lbl,__label:lbl,__image:imageCol&&typeof r[imageCol]==='string'?String(r[imageCol]):null});
            }
          }
          const selected=selectedIds.size?[...selectedIds].map(id=>mappedById.get(id)).filter((item):item is NonNullable<typeof item>=>Boolean(item)):[];
          if(selectedOnly){
            return {rows:[],selected,nextCursor:null,items:[],total:0,has_more:false};
          }
          const ordered=allowedList!==null
            ? allowedList.map(id=>mappedById.get(id)).filter((item):item is NonNullable<typeof item>=>Boolean(item))
            : mapped;
          const filtered=ordered.filter(item=>!q||item.__label.toLowerCase().includes(q)||String(item.id)===q);
          const pageRows=filtered.slice(cursor,cursor+limit);
          const hasMore=cursor+limit<filtered.length;
          return {
            rows:pageRows,
            selected,
            nextCursor:hasMore?cursor+limit:null,
            items:pageRows,
            total:filtered.length,
            has_more:hasMore,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){
        if(error instanceof FormulaError)return authFailure(new AuthError(error.message,400));
        if(!(error instanceof AuthError))console.error('[expression-data] internal error:',error);
        return authFailure(error);
      }
    },

    async listOptions(request:Request,table:string,keys?:unknown){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,keys!==undefined);
        if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        const mode=url.searchParams.get('mode');
        const owner=url.searchParams.get('owner');
        const column=url.searchParams.get('column');
        const ownerId=url.searchParams.get('id');
        const q=(url.searchParams.get('q')||'').trim().toLowerCase();
        const limitParam=url.searchParams.get('limit');
        const rawLimit=limitParam!==null?Number(limitParam):(mode==='related'||mode==='list'?5:30);
        const limit=rawLimit===0?0:Math.max(1,Math.min(100,Number.isFinite(rawLimit)?rawLimit:30));
        const pageParam=Math.max(1,Number(url.searchParams.get('page')||1));
        const offsetParam=url.searchParams.has('offset')?Math.max(0,Number(url.searchParams.get('offset')||0)):(limit?((pageParam-1)*limit):0);

        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const labelCol=labelTextColumn(columns);
          const imageCol=columns.find(c=>c.type==='image'&&c.is_label)?.name??null;
          const keyCol=columns.find(c=>c.is_key&&!c.is_virtual)?.name??'id';
          const viewName=url.searchParams.get('view');
          let inlineViewCols:Column[]|undefined;
          const rights=tableAccess(context.access,table);
          let actionNames:string[]=[];
          if(viewName&&IDENT.test(viewName)){
            const vRow=(await session.execute({
              kind:'select',table:applicationTable(context.application.id,'_views'),
              columns:['name','columns_json'],filters:[eq('name',viewName)],limit:1,
            })).rows[0];
            const viewColList=vRow?(JSON.parse(String(vRow.columns_json||'[]')) as string[]):[];
            inlineViewCols=visibleColumns(columns,viewColList);
            const actRows=(await session.execute({
              kind:'select',table:applicationTable(context.application.id,'_actions'),
              columns:['name'],filters:[eq('table_name',table)],limit:100,
            })).rows;
            actionNames=actRows.map(a=>String(a.name));
          }
          const neededListVirtuals=[
            ...(labelCol?[labelCol]:[]),
            ...(imageCol?[imageCol]:[]),
            ...(inlineViewCols?inlineViewCols.map(c=>c.name):[]),
          ];
          let visible:Record<string,unknown>[]=[];
          if(mode==='related'&&owner&&column&&ownerId&&IDENT.test(owner)&&IDENT.test(column)){
            const targetId=Number(ownerId);
            if(Number.isSafeInteger(targetId)&&targetId>0){
              const linkCol=columns.find(c=>c.name===column);
              if(linkCol?.is_virtual){
                const loaded=await loadVisibleRows(session,context,table,columns,1000,{
                  onlyVirtuals:[...neededListVirtuals,column],
                });
                visible=loaded.filter(r=>Number(r[column])===targetId);
              }else{
                visible=await loadVisibleRows(session,context,table,columns,1000,{
                  filters:[{column,operator:'eq',value:targetId}],
                  onlyVirtuals:neededListVirtuals,
                });
              }
            }
          }else if(mode==='list'&&owner&&column&&ownerId&&IDENT.test(owner)&&IDENT.test(column)){
            if(!tableAccess(context.access,owner).read)throw new AuthError('ไม่มีสิทธิ์ดูตารางต้นทาง',403);
            const {columns:ownerCols}=await systemManagedTableColumns(session,context.application.id,owner);
            const ownerRow=await loadNormalizedRow(session,owner,ownerCols,Number(ownerId));
            let rawList=ownerRow?.[column];
            const ownerListCol=ownerCols.find(c=>c.name===column);
            if(ownerRow&&ownerListCol?.is_virtual&&ownerListCol.virtual_expr?.trim()){
              const ownerReader=systemExpressionReader(session,context);
              const ownerEvalOpts=await expressionEvalOptions(session,context,owner,ownerCols);
              const depVirtuals=neededVirtualColumns(ownerCols,[column]);
              const evalRow:Record<string,Value>={...ownerRow};
              for(const vc of depVirtuals){
                try{evalRow[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,evalRow,ownerReader,ownerEvalOpts));}
                catch{evalRow[vc.name]=null;}
              }
              rawList=evalRow[column];
            }
            const idList=Array.isArray(rawList)?rawList.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[];
            if(idList.length){
              visible=await loadVisibleRows(session,context,table,columns,1000,{
                filters:[{column:'id',operator:'in',values:idList.slice(0,500)}],
                onlyVirtuals:neededListVirtuals,
              });
            }
          }else if(Array.isArray(keys)){
            const numericIds=keys.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0);
            if(numericIds.length&&numericIds.length===keys.length){
              visible=await loadVisibleRows(session,context,table,columns,1000,{
                filters:[{column:'id',operator:'in',values:numericIds.slice(0,500)}],
                onlyVirtuals:neededListVirtuals,
              });
            }else if(keys.length){
              visible=await loadVisibleRows(session,context,table,columns,1000,{onlyVirtuals:neededListVirtuals,ascending:true});
            }
          }else{
            visible=await loadVisibleRows(session,context,table,columns,1000,{onlyVirtuals:neededListVirtuals,ascending:true});
          }

          const keySet=Array.isArray(keys)?new Set(keys.map(k=>String(k))):null;
          const mapped=visible
            .map(row=>({
              id:Number(row.id),
              key:String(row[keyCol]??row.id),
              business_key:keyCol!=='id'?String(row[keyCol]??''):null,
              label:String(labelCol&&row[labelCol]!=null?row[labelCol]:row.id),
              image:imageCol&&typeof row[imageCol]==='string'?String(row[imageCol]):null,
              values:row,
              ...(inlineViewCols?{permissions:{update:rights.update,delete:rights.delete},allowedActions:actionNames}:{}),
            }))
            .filter(item=>keySet?keySet.has(String(item.key))||keySet.has(String(item.id)):(!q||item.label.toLowerCase().includes(q)||String(item.key).toLowerCase().includes(q)));

          const total=mapped.length;
          const pages=limit?Math.max(1,Math.ceil(total/limit)):1;
          const page=Math.min(pageParam,pages);
          const sliced=limit?mapped.slice(offsetParam,offsetParam+limit):mapped;
          return {
            rows:sliced,
            items:sliced,
            total,
            page,
            pages,
            limit,
            has_more:limit>0&&offsetParam+limit<total,
            ...(mode==='related'?{can_add:rights.create}:{}),
            ...(inlineViewCols?{columns:inlineViewCols,source_columns:columns}:{}),
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){
        if(error instanceof FormulaError)return authFailure(new AuthError(error.message,400));
        if(!(error instanceof AuthError))console.error('[expression-data] internal error:',error);
        return authFailure(error);
      }
    },

    async expressionData(request:Request){
      try{
        const isPost=request.method==='POST';
        const {token,url,context}=await resolveContext(request,isPost);
        const canCacheExpr=!isPost&&!url.searchParams.has('refresh_source');
        const exprCacheKey=canCacheExpr
          ? `expr:${context.application.id}:${context.access.owner||context.access.builder?'r:'+(context.access.applicationRole?.name||context.user.role):'u:'+context.user.id}:${url.search}`
          : '';
        if(exprCacheKey){
          const hit=serverCache.dataPages.get(exprCacheKey);
          if(hit!==undefined)return authJsonResponse(request,hit,token);
        }
        if(!isPost){
          const table=url.searchParams.get('table');
          const singleSource=url.searchParams.get('source');
          const extraParam=url.searchParams.get('extra_sources');
          const parentIdsParam=url.searchParams.get('related_parent_ids');
          const refScopeIdsParam=url.searchParams.get('ref_scope_ids');
          const onlyTablesParam=url.searchParams.get('only_tables');
          const formFiltersParam=url.searchParams.get('form_ref_values');
          const formFiltersOnly=url.searchParams.get('form_ref_only')==='1';
          const formValues=new Map<string,(number|null)[]>();
          if(formFiltersParam!==null){
            try{
              if(formFiltersParam.length>3000)throw new Error();
              const input:unknown=JSON.parse(formFiltersParam);
              if(!input||typeof input!=='object'||Array.isArray(input))throw new Error();
              const entries=Object.entries(input);
              if(entries.length>20)throw new Error();
              for(const [key,values] of entries){
                if(!IDENT.test(key)||!Array.isArray(values)||values.length<1||values.length>2||
                   values.some(value=>value!==null&&(!Number.isSafeInteger(value)||value<1)))throw new Error();
                formValues.set(key,[...new Set(values)]);
              }
            }catch{throw new AuthError('ข้อมูล Ref สำหรับสูตรในฟอร์มไม่ถูกต้อง',400);}
          }
          let refScopeIds:Record<string,number>={};
          if(refScopeIdsParam){
            try{
              const parsed=JSON.parse(refScopeIdsParam);
              if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
                for(const [k,v] of Object.entries(parsed)){
                  const n=Number(v);
                  if(IDENT.test(k)&&Number.isSafeInteger(n)&&n>0)refScopeIds[k]=n;
                }
              }
            }catch{/* ignore */}
          }
          let onlyTables:Set<string>|undefined;
          if(onlyTablesParam){
            try{
              const parsed=JSON.parse(onlyTablesParam);
              if(Array.isArray(parsed)&&parsed.length){
                onlyTables=new Set(parsed.filter((s):s is string=>typeof s==='string'&&(IDENT.test(s)||isSystemFormulaTable(s))));
              }
            }catch{/* ignore */}
          }
          let extraSources:string[]=[];
          if(extraParam){
            try{
              const parsed=JSON.parse(extraParam);
              if(Array.isArray(parsed))extraSources=parsed.filter((s):s is string=>typeof s==='string'&&!!s.trim());
            }catch{/* ignore */}
          }
          let parentIds:number[]|undefined;
          if(parentIdsParam!==null){
            try{
              const parsed=JSON.parse(parentIdsParam);
              if(Array.isArray(parsed)){
                parentIds=parsed.map(Number).filter(id=>Number.isSafeInteger(id)&&id>0);
              }
            }catch{/* ignore */}
          }
          const data=await database.transaction(async session=>{
            const snapshot:Record<string,ExpressionTable>=Object.create(null);
            const reader=systemExpressionReader(session,context);
            const sources:string[]=[];
            let ownerColumns:Column[]=[];
            if(singleSource!==null){
              if(singleSource.trim())sources.push(singleSource);
            }
            if(table&&IDENT.test(table)&&tableAccess(context.access,table).read){
              const {definition,columns}=await systemManagedTableColumns(session,context.application.id,table);
              ownerColumns=columns;
              const isDisplay=url.searchParams.get('display')==='1';
              const fieldsParam=url.searchParams.get('fields');
              let projectedFields:Set<string>|undefined;
              if(fieldsParam){
                try{
                  const parsed=JSON.parse(fieldsParam);
                  if(Array.isArray(parsed))projectedFields=new Set(parsed.filter((f):f is string=>typeof f==='string'));
                }catch{/* ignore */}
              }
              if(singleSource===null){
                const targetCols=projectedFields?columns.filter(c=>projectedFields!.has(c.name)):columns;
                for(const col of targetCols){
                  if(isDisplay&&projectedFields){
                    if(['enum','enumlist'].includes(col.type)&&col.valid_if?.trim())sources.push(col.valid_if);
                  }else{
                    for(const field of FORMULA_FIELDS){
                      const expr=col[field];
                      if(typeof expr==='string'&&expr.trim())sources.push(expr);
                    }
                  }
                }
                if(!isDisplay&&typeof definition.create_if==='string'&&definition.create_if.trim())sources.push(definition.create_if);
                if(!projectedFields){
                  const childCols=(await session.execute({
                    kind:'select',table:'_columns',
                    columns:['table_name','name','part_add_if','part_show_if','part_valid_if'],
                    filters:[eq('ref_table',table)],limit:200,
                  })).rows;
                  for(const c of childCols){
                    for(const f of ['part_add_if','part_show_if','part_valid_if'] as const){
                      const expr=c[f];
                      if(typeof expr==='string'&&expr.trim())sources.push(expr);
                    }
                  }
                }
                const actions=(await session.execute({
                  kind:'select',table:applicationTable(context.application.id,'_actions'),
                  columns:['condition_expr','values_json'],filters:[eq('table_name',table)],limit:200,
                })).rows;
                for(const a of actions){
                  if(typeof a.condition_expr==='string'&&a.condition_expr.trim())sources.push(a.condition_expr);
                  if(!projectedFields&&typeof a.values_json==='string'&&a.values_json.trim()){
                    try{
                      const vals=JSON.parse(a.values_json);
                      if(vals&&typeof vals==='object'){
                        for(const v of Object.values(vals))if(typeof v==='string'&&v.trim())sources.push(v);
                      }
                    }catch{/* ignore */}
                  }
                }
                const slices=(await session.execute({
                  kind:'select',table:applicationTable(context.application.id,'_slices'),
                  columns:['filter_expr'],filters:[eq('table_name',table)],limit:200,
                })).rows;
                for(const s of slices){
                  if(typeof s.filter_expr==='string'&&s.filter_expr.trim())sources.push(s.filter_expr);
                }
              }
            }
            sources.push(...extraSources);

            const neededTables=new Map<string,Set<string>>();
            const addNeed=(tbl:string,col?:string)=>{
              if(!isSystemFormulaTable(tbl)&&(!IDENT.test(tbl)||!tableAccess(context.access,tbl).read))return;
              let set=neededTables.get(tbl);
              if(!set){set=new Set<string>();neededTables.set(tbl,set);}
              if(col&&col!=='id')set.add(col);
            };
            const relatedTables=new Map<string,{refColumn?:string;columns:Set<string>}>();
            const physicalRefs=new Set(ownerColumns.filter(c=>c.type==='ref'&&!c.is_virtual&&formValues.has(c.name)).map(c=>c.name));
            const formReads=new Map<string,Set<string>>();

            const visitedExprs=new Set<string>();
            const queue:{source:string;cols:Column[];isOwner:boolean}[]=sources.map(s=>({source:s,cols:ownerColumns,isOwner:true}));
            const schemaCache=new Map<string,Column[]>();
            if(table&&ownerColumns.length)schemaCache.set(table,ownerColumns);
            const getCols=async(tbl:string)=>{
              let cached=schemaCache.get(tbl);
              if(!cached){
                if(isSystemFormulaTable(tbl)){cached=systemFormulaColumns(tbl)||[];}
                else{
                  try{cached=(await systemManagedTableColumns(session,context.application.id,tbl)).columns;}
                  catch{cached=[];}
                }
                schemaCache.set(tbl,cached);
              }
              return cached;
            };

            while(queue.length){
              const {source,cols,isOwner}=queue.shift()!;
              const trimmed=source.trim();
              if(!trimmed||visitedExprs.has(trimmed))continue;
              visitedExprs.add(trimmed);
              let tRefs:ReturnType<typeof tableReferences>=[];
              let dRefs:ReturnType<typeof directTableReferences>=[];
              let rRefs:ReturnType<typeof relatedReferences>=[];
              let pRefs:ReturnType<typeof referencePaths>=[];
              let sPlans:ReturnType<typeof parentSelectReferences>=[];
              let uRefs:ReturnType<typeof unboundedTableReferences>=[];
              try{tRefs=tableReferences(trimmed,false);}catch{/* ignore */}
              try{dRefs=directTableReferences(trimmed);}catch{/* ignore */}
              try{rRefs=relatedReferences(trimmed);}catch{/* ignore */}
              try{pRefs=referencePaths(trimmed);}catch{/* ignore */}
              try{sPlans=parentSelectReferences(trimmed);}catch{/* ignore */}
              try{uRefs=unboundedTableReferences(trimmed);}catch{/* ignore */}

              const directSet=new Set(dRefs.map(r=>r.table));
              let formRefs:string[]=[];
              if(table&&physicalRefs.size&&isOwner){
                try{formRefs=formRefSelects(trimmed,table,physicalRefs);}catch{/* Formula validation handles syntax errors. */}
              }
              const ownerRefs=table?tRefs.filter(ref=>ref.table===table):[];
              for(const field of formRefs){
                let fields=formReads.get(field);
                if(!fields){fields=new Set();formReads.set(field,fields);}
                for(const ref of ownerRefs)fields.add(ref.column);
              }
              const formScoped=formRefs.length>0&&dRefs.filter(ref=>ref.table===table).length===formRefs.length;
              const unboundedSet=new Set(uRefs.map(r=>r.table));
              const scopedTables=new Set<string>();
              if(isOwner&&table&&parentIds!==undefined){
                for(const rel of rRefs){
                  if(!IDENT.test(rel.table)||!tableAccess(context.access,rel.table).read)continue;
                  let entry=relatedTables.get(rel.table);
                  if(!entry){entry={refColumn:rel.refColumn,columns:new Set()};relatedTables.set(rel.table,entry);}
                  if(rel.column&&rel.column!=='id')entry.columns.add(rel.column);
                  if(!directSet.has(rel.table))scopedTables.add(rel.table);
                }
                for(const plan of sPlans){
                  if(plan.ownerTable||unboundedSet.has(plan.table))continue;
                  if(!IDENT.test(plan.table)||!tableAccess(context.access,plan.table).read)continue;
                  const refCol=plan.refColumns[0];
                  if(!refCol)continue;
                  let entry=relatedTables.get(plan.table);
                  if(!entry){entry={refColumn:refCol,columns:new Set()};relatedTables.set(plan.table,entry);}
                  if(plan.column&&plan.column!=='id')entry.columns.add(plan.column);
                  scopedTables.add(plan.table);
                }
              }

              for(const ref of tRefs){
                if(formScoped&&ref.table===table)continue;
                if(scopedTables.has(ref.table)){
                  const entry=relatedTables.get(ref.table);
                  if(entry&&ref.column&&ref.column!=='id')entry.columns.add(ref.column);
                }else{
                  addNeed(ref.table,ref.column);
                }
              }
              for(const rel of rRefs){
                if(!IDENT.test(rel.table)||!tableAccess(context.access,rel.table).read)continue;
                if(!(isOwner&&table&&parentIds!==undefined)){
                  addNeed(rel.table,rel.column);
                }
              }
              for(const p of pRefs){
                const targetCols=p.table?await getCols(p.table):cols;
                const refCol=targetCols.find(c=>c.name===p.column);
                if(refCol?.type==='ref'&&refCol.ref_table){
                  addNeed(refCol.ref_table,p.property);
                }
              }
            }

            if(table){
              for(const [field,fields] of formReads){
                for(const value of formValues.get(field)??[]){
                  const data=await reader.filteredTable!(table,[...fields],field,value);
                  if(data)snapshot[formRefSnapshotKey(table,field,value)]=data;
                }
              }
            }
            if(formFiltersOnly)return snapshot;

            // Load related / parent-scoped SELECT tables with parentIds scope first
            for(const [relTbl,info] of relatedTables){
              if(neededTables.has(relTbl))continue;
              try{
                const tblCols=await getCols(relTbl);
                const data=await systemExpressionReader(session,context).related!(relTbl,[...info.columns][0]||'id',{
                  ownerTable:table!,
                  parentIds:parentIds??[],
                  refColumn:info.refColumn,
                  columns:[...info.columns],
                });
                const imgCol=labelImageColumn(tblCols);
                const labelImages=imgCol?Object.fromEntries(data.rows.filter(r=>r[data.key]!=null&&typeof r[imgCol]==='string'&&r[imgCol]).map(r=>[String(r[data.key]),String(r[imgCol])])):{};
                snapshot[relTbl]={...data,labelImages};
              }catch{/* ignore */}
            }

            // Load direct / referenced tables (and queue their virtual column dependencies)
            const loadedTables=new Set<string>();
            for(let pass=0;pass<3;pass++){
              const pending=[...neededTables.entries()].filter(([t])=>!loadedTables.has(t)&&(!onlyTables||onlyTables.has(t)));
              if(!pending.length)break;
              for(const [tbl,colSet] of pending){
                loadedTables.add(tbl);
                try{
                  const tblCols=await getCols(tbl);
                  const reqCols=colSet.size?[...colSet]:undefined;
                  const scopedId=refScopeIds[tbl];
                  let data:ExpressionTable;
                  let partialVirtuals=false;
                  if(scopedId){
                    data=await systemExpressionReader(session,context).readRow(tbl,scopedId,reqCols);
                  }else{
                    const requestedVirtuals=tblCols.filter(c=>c.is_virtual&&c.virtual_expr?.trim()&&(!reqCols||reqCols.includes(c.name)));
                    const hasHeavyVirtual=requestedVirtuals.some(vc=>{
                      try{
                        return tableReferences(vc.virtual_expr!,false).length>0||relatedReferences(vc.virtual_expr!).length>0||referencePaths(vc.virtual_expr!).length>0;
                      }catch{return false;}
                    });
                    let skipFullVirtualScan=false;
                    if(hasHeavyVirtual&&!isSystemFormulaTable(tbl)){
                      const cnt=Number((await session.execute({kind:'countRows',table:'t_'+tbl})).rows[0]?.count??0);
                      if(cnt>200)skipFullVirtualScan=true;
                    }
                    const runPartialVirtualFallback=async()=>{
                      partialVirtuals=true;
                      const physSet=new Set(tblCols.filter(c=>!c.is_virtual).map(c=>c.name));
                      const physReq=reqCols?reqCols.filter(c=>c==='id'||physSet.has(c)):[];
                      const baseData=await systemExpressionReader(session,context).table(tbl,physReq.length?physReq:['id']);
                      if(requestedVirtuals.length){
                        const evalOpts=await expressionEvalOptions(session,context,tbl,tblCols);
                        const recentStart=Math.max(0,baseData.rows.length-25);
                        for(let i=0;i<baseData.rows.length;i++){
                          const r=baseData.rows[i];
                          if(i<recentStart){
                            for(const vc of requestedVirtuals)r[vc.name]=['list','enumlist'].includes(vc.type)?[]:null;
                          }else{
                            const rowReader=systemExpressionReader(session,context);
                            for(const vc of requestedVirtuals){
                              try{r[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,r,rowReader,evalOpts));}
                              catch{r[vc.name]=['list','enumlist'].includes(vc.type)?[]:null;}
                            }
                          }
                        }
                        return {...baseData,columns:[...new Set([...baseData.columns,...requestedVirtuals.map(c=>c.name)])]};
                      }
                      return baseData;
                    };
                    if(skipFullVirtualScan){
                      data=await runPartialVirtualFallback();
                    }else{
                      try{
                        data=await systemExpressionReader(session,context).table(tbl,reqCols);
                      }catch{
                        data=await runPartialVirtualFallback();
                      }
                    }
                  }
                  const imgCol=labelImageColumn(tblCols);
                  const labelImages=imgCol?Object.fromEntries(data.rows.filter(r=>r[data.key]!=null&&typeof r[imgCol]==='string'&&r[imgCol]).map(r=>[String(r[data.key]),String(r[imgCol])])):{};
                  snapshot[tbl]={...data,labelImages,refs:refTablesOf(tblCols),relatedRefs:refTablesOf(tblCols),...(partialVirtuals?{partialVirtuals:true}:{})};
                  for(const c of tblCols){
                    if(c.is_virtual&&c.virtual_expr?.trim()&&data.columns.includes(c.name)){
                      try{
                        for(const tr of tableReferences(c.virtual_expr,false))addNeed(tr.table,tr.column);
                        for(const pr of referencePaths(c.virtual_expr)){
                          const rc=tblCols.find(x=>x.name===pr.column);
                          if(rc?.type==='ref'&&rc.ref_table)addNeed(rc.ref_table,pr.property);
                        }
                      }catch{/* ignore */}
                    }
                  }
                }catch{/* ignore tables exceeding 10k safety cap or inaccessible */}
              }
            }

            if(exprCacheKey){
              const depTags=new Set<string>(table?[`tbl:${table}`]:[]);
              for(const t of loadedTables)depTags.add(`tbl:${t}`);
              for(const t of relatedTables.keys())depTags.add(`tbl:${t}`);
              for(const t of Object.keys(snapshot)){
                if(IDENT.test(t))depTags.add(`tbl:${t}`);
              }
              serverCache.dataPages.set(exprCacheKey,snapshot,60_000,[...depTags]);
            }
            return snapshot;
          });
          return authJsonResponse(request,data,token);
        }

        const parsed:unknown=await request.json();
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('ข้อมูลทดสอบสูตรไม่ถูกต้อง',400);
        const body=parsed as Record<string,unknown>;
        const source=typeof body.source==='string'?body.source:'';
        const rawColumns=Array.isArray(body.columns)?body.columns as Record<string,unknown>[]:[];
        const table=typeof body.table==='string'&&body.table.trim()?body.table.trim():undefined;
        const rowId=body.rowId!=null&&body.rowId!==''?Number(body.rowId):undefined;
        const profile=body.profile===true;
        const sampleFields=Array.isArray(body.sampleFields)?body.sampleFields.filter((f):f is string=>typeof f==='string'&&f.length<=100):undefined;
        const sampleRefs=body.sampleRefs&&typeof body.sampleRefs==='object'&&!Array.isArray(body.sampleRefs)?body.sampleRefs as Record<string,unknown>:undefined;
        if(rawColumns.length>200)throw new AuthError('ข้อมูลทดสอบสูตรไม่ถูกต้อง',400);
        if(rowId!==undefined&&(!Number.isSafeInteger(rowId)||rowId<1))throw new AuthError('รหัสแถวที่ใช้ทดสอบต้องเป็นจำนวนเต็มบวก',400);
        if(source.trim()){
          try{parseExpression(source);}
          catch(err){
            if(err instanceof FormulaError)throw new AuthError(err.message,400);
            throw err;
          }
        }

        const started=performance.now();
        const metrics=readMetrics();
        const snapshot=await database.transaction(async session=>{
          const out:Record<string,ExpressionTable>=Object.create(null);
          let ownerColumns:Column[]=[];
          if(table){
            if(!IDENT.test(table))throw new AuthError('ไม่พบตารางที่ใช้ทดสอบสูตร',404);
            if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์เข้าถึงตารางนี้',403);
            ({columns:ownerColumns}=await systemManagedTableColumns(session,context.application.id,table));
            if(rowId!==undefined){
              const loaded=await loadNormalizedRow(session,table,ownerColumns,rowId);
              if(!loaded)throw new AuthError('ไม่พบแถวที่ใช้ทดสอบ หรือไม่มีสิทธิ์อ่าน',403);
            }
          }
          const safeCols:Column[]=rawColumns.length
            ?rawColumns.map(c=>({
              ...(ownerColumns.find(o=>o.name===String(c.name||''))||{}),
              name:String(c.name||''),
              label:String(c.label||c.name||''),
              type:String(c.type||'text') as Column['type'],
              ref_table:typeof c.ref_table==='string'&&c.ref_table?c.ref_table:null,
            } as Column))
            :ownerColumns;
          const refScopeIds:Record<string,number>={};
          if(sampleRefs){
            for(const [colName,val] of Object.entries(sampleRefs)){
              const n=Number(val);
              if(!Number.isSafeInteger(n)||n<1)continue;
              const colDef=safeCols.find(c=>c.name===colName&&c.type==='ref'&&c.ref_table);
              if(colDef?.ref_table)refScopeIds[colDef.ref_table]=n;
            }
          }
          const dependencies=formulaInputColumns(source,ownerColumns,[],sampleFields?new Set<string>(sampleFields):undefined)
            .map(c=>c.is_virtual?c.virtual_expr:sampleFields?.includes(c.name)?undefined:c.default_expr)
            .filter((s):s is string=>typeof s==='string'&&!!s.trim());
          const sources=[source,...dependencies].filter(s=>s.trim());

          const neededTables=new Map<string,Set<string>>();
          const addNeed=(tbl:string,col?:string)=>{
            if(!isSystemFormulaTable(tbl)&&(!IDENT.test(tbl)||!tableAccess(context.access,tbl).read))return;
            let set=neededTables.get(tbl);
            if(!set){set=new Set<string>();neededTables.set(tbl,set);}
            if(col&&col!=='id')set.add(col);
          };
          const relatedTables=new Map<string,{refColumn?:string;columns:Set<string>}>();
          const visitedExprs=new Set<string>();
          const queue:{source:string;cols:Column[];isOwner:boolean}[]=sources.map(s=>({source:s,cols:safeCols,isOwner:true}));
          const schemaCache=new Map<string,Column[]>();
          if(table&&ownerColumns.length)schemaCache.set(table,ownerColumns);
          const getCols=async(tbl:string)=>{
            let cached=schemaCache.get(tbl);
            if(!cached){
              if(isSystemFormulaTable(tbl)){cached=systemFormulaColumns(tbl)||[];}
              else{
                try{cached=(await systemManagedTableColumns(session,context.application.id,tbl)).columns;}
                catch{cached=[];}
              }
              schemaCache.set(tbl,cached);
            }
            return cached;
          };

          while(queue.length){
            const {source:expr,cols,isOwner}=queue.shift()!;
            const trimmed=expr.trim();
            if(!trimmed||visitedExprs.has(trimmed))continue;
            visitedExprs.add(trimmed);
            let tRefs:ReturnType<typeof tableReferences>=[];
            let dRefs:ReturnType<typeof directTableReferences>=[];
            let rRefs:ReturnType<typeof relatedReferences>=[];
            let pRefs:ReturnType<typeof referencePaths>=[];
            let sPlans:ReturnType<typeof parentSelectReferences>=[];
            let uRefs:ReturnType<typeof unboundedTableReferences>=[];
            try{tRefs=tableReferences(trimmed,false);}catch{/* ignore */}
            try{dRefs=directTableReferences(trimmed);}catch{/* ignore */}
            try{rRefs=relatedReferences(trimmed);}catch{/* ignore */}
            try{pRefs=referencePaths(trimmed);}catch{/* ignore */}
            try{sPlans=parentSelectReferences(trimmed);}catch{/* ignore */}
            try{uRefs=unboundedTableReferences(trimmed);}catch{/* ignore */}

            const directSet=new Set(dRefs.map(r=>r.table));
            const unboundedSet=new Set(uRefs.map(r=>r.table));
            const scopedTables=new Set<string>();
            if(isOwner&&table&&rowId!==undefined){
              for(const rel of rRefs){
                if(!IDENT.test(rel.table)||!tableAccess(context.access,rel.table).read)continue;
                let entry=relatedTables.get(rel.table);
                if(!entry){entry={refColumn:rel.refColumn,columns:new Set()};relatedTables.set(rel.table,entry);}
                if(rel.column&&rel.column!=='id')entry.columns.add(rel.column);
                if(!directSet.has(rel.table))scopedTables.add(rel.table);
              }
              for(const plan of sPlans){
                if(plan.ownerTable||unboundedSet.has(plan.table))continue;
                if(!IDENT.test(plan.table)||!tableAccess(context.access,plan.table).read)continue;
                const refCol=plan.refColumns[0];
                if(!refCol)continue;
                let entry=relatedTables.get(plan.table);
                if(!entry){entry={refColumn:refCol,columns:new Set()};relatedTables.set(plan.table,entry);}
                if(plan.column&&plan.column!=='id')entry.columns.add(plan.column);
                scopedTables.add(plan.table);
              }
            }
            for(const ref of tRefs){
              if(scopedTables.has(ref.table)){
                const entry=relatedTables.get(ref.table);
                if(entry&&ref.column&&ref.column!=='id')entry.columns.add(ref.column);
              }else{
                addNeed(ref.table,ref.column);
              }
            }
            for(const rel of rRefs){
              if(!IDENT.test(rel.table)||!tableAccess(context.access,rel.table).read)continue;
              if(!(isOwner&&table&&rowId!==undefined))addNeed(rel.table,rel.column);
            }
            for(const p of pRefs){
              const targetCols=p.table?await getCols(p.table):cols;
              const refCol=targetCols.find(c=>c.name===p.column);
              if(refCol?.type==='ref'&&refCol.ref_table)addNeed(refCol.ref_table,p.property);
            }
          }

          const recordLoad=(tbl:string,rowsCount:number)=>{
            metrics.dataLoads++;
            metrics.rowsLoaded+=rowsCount;
            metrics.rowsByTable[tbl]=(metrics.rowsByTable[tbl]||0)+rowsCount;
          };

          for(const [relTbl,info] of relatedTables){
            if(neededTables.has(relTbl))continue;
            try{
              const tblCols=await getCols(relTbl);
              const data=await systemExpressionReader(session,context).related!(relTbl,[...info.columns][0]||'id',{
                ownerTable:table!,
                parentIds:rowId!==undefined?[rowId]:[],
                refColumn:info.refColumn,
                columns:[...info.columns],
              });
              recordLoad(relTbl,data.rows.length);
              const imgCol=labelImageColumn(tblCols);
              const labelImages=imgCol?Object.fromEntries(data.rows.filter(r=>r[data.key]!=null&&typeof r[imgCol]==='string'&&r[imgCol]).map(r=>[String(r[data.key]),String(r[imgCol])])):{};
              out[relTbl]={...data,labelImages,refs:refTablesOf(tblCols),relatedRefs:refTablesOf(tblCols)};
            }catch{/* ignore */}
          }

          const loadedTables=new Set<string>();
          for(let pass=0;pass<3;pass++){
            const pending=[...neededTables.entries()].filter(([t])=>!loadedTables.has(t));
            if(!pending.length)break;
            for(const [tbl,colSet] of pending){
              loadedTables.add(tbl);
              try{
                const tblCols=await getCols(tbl);
                const reqCols=colSet.size?[...colSet]:undefined;
                const scopedId=refScopeIds[tbl];
                let data:ExpressionTable;
                if(scopedId){
                  data=await systemExpressionReader(session,context).readRow(tbl,scopedId,reqCols);
                }else{
                  try{
                    data=await systemExpressionReader(session,context).table(tbl,reqCols);
                  }catch{
                    const physSet=new Set(tblCols.filter(c=>!c.is_virtual).map(c=>c.name));
                    const physReq=reqCols?reqCols.filter(c=>c==='id'||physSet.has(c)):[];
                    data=await systemExpressionReader(session,context).table(tbl,physReq.length?physReq:['id']);
                  }
                }
                recordLoad(tbl,data.rows.length);
                const imgCol=labelImageColumn(tblCols);
                const labelImages=imgCol?Object.fromEntries(data.rows.filter(r=>r[data.key]!=null&&typeof r[imgCol]==='string'&&r[imgCol]).map(r=>[String(r[data.key]),String(r[imgCol])])):{};
                out[tbl]={...data,labelImages,refs:refTablesOf(tblCols),relatedRefs:refTablesOf(tblCols)};
                for(const c of tblCols){
                  if(c.is_virtual&&c.virtual_expr?.trim()&&data.columns.includes(c.name)){
                    try{
                      for(const tr of tableReferences(c.virtual_expr,false))addNeed(tr.table,tr.column);
                      for(const pr of referencePaths(c.virtual_expr)){
                        const rc=tblCols.find(x=>x.name===pr.column);
                        if(rc?.type==='ref'&&rc.ref_table)addNeed(rc.ref_table,pr.property);
                      }
                    }catch{/* ignore */}
                  }
                }
              }catch{/* ignore */}
            }
          }
          let evaluatedValue:unknown=undefined;
          let hasEvaluatedValue=false;
          if(body.columns===undefined&&source.trim()){
            try{
              const evalRow=table&&rowId!==undefined?((await loadNormalizedRow(session,table,ownerColumns,rowId))??{}):{};
              const evalOpts=await expressionEvalOptions(session,context,table||'',ownerColumns);
              evaluatedValue=await evaluateAsyncExpression(source,evalRow as Record<string,Value>,systemExpressionReader(session,context),evalOpts);
              hasEvaluatedValue=true;
            }catch{/* fall back to snapshot only */}
          }
          return {out,hasEvaluatedValue,evaluatedValue};
        });
        const payload=profile
          ?{data:snapshot.out,performance:{...metrics,loadMs:performance.now()-started},...(snapshot.hasEvaluatedValue?{ok:true,value:snapshot.evaluatedValue}:{})}
          :(snapshot.hasEvaluatedValue?{...snapshot.out,ok:true,value:snapshot.evaluatedValue}:snapshot.out);
        return authJsonResponse(request,payload,token);
      }catch(error){
        if(error instanceof FormulaError)return authFailure(new AuthError(error.message,400));
        if(!(error instanceof AuthError))console.error('[expression-data] internal error:',error);
        return authFailure(error);
      }
    },
  };
}
