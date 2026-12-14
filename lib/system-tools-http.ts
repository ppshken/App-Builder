import os from 'node:os';
import {existsSync,readdirSync,readFileSync,statfsSync,statSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {getAutomationJobLimiter,getPdfRenderLimiter} from './concurrency-limiter';
import {getMediaStorageConfig} from './media-storage-adapter';
import {auditRetentionDays,usageRetentionDays} from './system-log-retention';
import {tableAccess} from './access';
import {applicationTable,validApplicationId} from './application-context';
import {evaluateAsyncExpression} from './async-expression';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import {IDENT,SQLTYPE,normalizeValue,type Column} from './columns';
import type {ConversionReport} from './column-conversion';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {asBoolean,references,type Value} from './expression';
import {attachmentHeaders} from './file-storage';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {exportSystemAppBackup,importSqliteAppBackup,inspectSystemAppBackup,isSqliteBackupBuffer,MAX_SYSTEM_APP_BACKUP_BYTES,openSystemAppBackup,restoreSystemAppBackup,systemAppBackupPlan} from './system-app-backup';
import {applySystemColumnCopy,applySystemColumnReplace,inspectSystemColumnCopy,inspectSystemColumnReplace,planSystemColumnCopy,type RefMatchMode} from './system-column-conversion';
import {recordSystemUsage} from './system-usage-repository';
import {systemExpressionReader} from './system-expression-reader';
import {readSystemMedia} from './system-media-store';
import {systemListCardLibrary,useSystemListCard} from './system-list-card-library';
import {systemBackupRetentionPolicy,updateSystemBackupRetentionPolicy} from './system-server-settings';
import {cleanSystemBackupRetention,retentionPreviewToken,systemRetentionInventory,systemRetentionLastRun} from './system-backup-retention';
import {expressionEvalOptions} from './system-managed-form';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import type {SystemPlatformBackupConfig} from './system-platform-http';
import {SystemRequestIdentity} from './system-request-identity';
import {systemReleaseRevisionStamp} from './system-release-revisions';
import {systemTraffic} from './system-metrics';
import {systemViewExpressions} from './system-view-expressions';
import type {AppView} from './views';
import {rowVersion} from './row-version';
import {parseRawQuery,validateRawSelect,type RawColumn,type RawQuery} from './raw-query';

function matchesRawQuery(row:Record<string,unknown>,query:RawQuery,columns:RawColumn[]):boolean{
  if(query.ids?.length&&!query.ids.includes(Number(row.id)))return false;
  if(query.search?.trim()){
    const needle=query.search.trim().toLowerCase();
    const hit=columns.some(c=>{const v=row[c.name];return v!=null&&String(v).toLowerCase().includes(needle);});
    if(!hit)return false;
  }
  const filters=query.filters||[];
  if(!filters.length)return true;
  const check=(f:{column:string;op:string;value?:string;value2?:string})=>{
    const raw=row[f.column];
    if(f.op==='null')return raw===null||raw===undefined;
    if(f.op==='notnull')return raw!==null&&raw!==undefined;
    if(f.op==='empty')return raw==='';
    if(f.op==='notempty')return raw!==null&&raw!==undefined&&raw!=='';
    if(raw===null||raw===undefined)return false;
    const str=String(raw),val=String(f.value??'');
    if(f.op==='contains')return str.toLowerCase().includes(val.toLowerCase());
    if(f.op==='starts')return str.toLowerCase().startsWith(val.toLowerCase());
    if(f.op==='ends')return str.toLowerCase().endsWith(val.toLowerCase());
    const colType=columns.find(c=>c.name===f.column)?.type||'';
    const numeric=/INT|REAL|FLOA|DOUB|NUM|DEC|BOOL/i.test(colType);
    const a=numeric?Number(raw):str,b=numeric?Number(val):val;
    if(f.op==='eq')return a===b;
    if(f.op==='ne')return a!==b;
    if(f.op==='gt')return a>b;
    if(f.op==='gte')return a>=b;
    if(f.op==='lt')return a<b;
    if(f.op==='lte')return a<=b;
    if(f.op==='between'){
      const b2=numeric?Number(f.value2??''):String(f.value2??'');
      return a>=b&&a<=b2;
    }
    return true;
  };
  return query.join==='or'?filters.some(check):filters.every(check);
}

function csvCell(value:unknown){
  if(value===null||value===undefined)return '';
  let s=typeof value==='object'?JSON.stringify(value):String(value);
  if(/^[=+\-@\t\r]/.test(s))s="'"+s;
  return /[",\r\n]/.test(s)?'"'+s.replaceAll('"','""')+'"':s;
}

const appBackupStages='_system_app_backup_stages';
async function boundedBackupBody(request:Request,limit:number){
  const tooLarge=()=>new AuthError('ไฟล์สำรองรายแอปใหญ่เกินขนาดที่รองรับ',413);
  if(Number(request.headers.get('content-length'))>limit)throw tooLarge();
  const reader=request.body?.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  if(reader)try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>limit){void reader.cancel().catch(()=>{});throw tooLarge();}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return new Uint8Array(Buffer.concat(chunks,size));
}

async function loadTableRows(session:DatabaseSession,context:ManagedRuntimeContext,table:string,columns:Column[],limit=1000){
  const physical=columns.filter(c=>!c.is_virtual);
  const raw=(await session.execute({
    kind:'select',table:'t_'+table,
    columns:['id',...physical.map(c=>c.name)],
    textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
    order:[{column:'id',descending:true}],
    limit:Math.min(1000,Math.max(1,limit)),
  })).rows;
  const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
  const allowed=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
  const visible=allowed?raw.filter(allowed):raw;
  return visible.map(row=>({
    id:Number(row.id),
    ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,row[c.name])])),
  })) as Record<string,Value>[];
}

export function createSystemToolsHttp(database:UniversalDatabase,backupConfig?:SystemPlatformBackupConfig){
  const identity=new SystemRequestIdentity(database);
  const conversions=new Map<string,{scope:string;source:Column;target:Column;mode:ConversionReport['mode'];refMatch:RefMatchMode;revision:string;expires:number}>();
  const rawJobs=new Map<string,{id:string;table:string;userId:number;state:string;format:string;filename:string;mime:string;content:Buffer;processed:number;bytes:number;snapshotAt:number;elapsedMs:number;expires:number}>();

  async function resolveContext(request:Request,write:boolean){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,options);
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const application=resolved.application??{id:'default',label:'default',description:'',is_default:true};
    return {token,url,context:{user:resolved.user,application,access:resolved.access} as ManagedRuntimeContext};
  }

  return {
    async viewsPreview(request:Request){
      try{
        const {token,context}=await resolveContext(request,true);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ทดสอบ View ได้',403);
        const body=await request.json() as Record<string,unknown>;
        const kind=typeof body.kind==='string'?body.kind.trim():'table';
        const isSpecial=['dashboard','custom'].includes(kind);
        const table=isSpecial?'':(typeof body.table_name==='string'?body.table_name.trim():'');
        if(!isSpecial&&!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const name=typeof body.name==='string'&&IDENT.test(body.name.trim())?body.name.trim():'preview_view';
        const label=typeof body.label==='string'&&body.label.trim()?body.label.trim():name;
        const position=typeof body.position==='string'?body.position:'primary';
        const columns=isSpecial?[]:(Array.isArray(body.columns)?body.columns.filter((c):c is string=>typeof c==='string'):[]);
        const display=body.display&&typeof body.display==='object'&&!Array.isArray(body.display)?body.display:{};
        const showIf=typeof body.show_if==='string'?body.show_if:'';
        const email=(request.headers.get('x-nocode-preview-email')||context.user.email||'').toLowerCase();
        const rawView={
          name,label,table_name:table,kind,position,
          columns,
          sort_column:typeof body.sort_column==='string'&&body.sort_column.trim()?body.sort_column.trim():'id',
          sort_dir:body.sort_dir==='asc'?'asc':'desc',
          slice_name:isSpecial?null:(typeof body.slice_name==='string'&&body.slice_name.trim()?body.slice_name.trim():null),
          group_column:isSpecial?'':(typeof body.group_column==='string'?body.group_column:''),
          group_dir:body.group_dir==='desc'?'desc':'asc',
          show_if:showIf,
          display,
          pos:Number.isFinite(Number(body.pos))?Number(body.pos):0,
          icon:typeof body.icon==='string'?body.icon:'',
          menu_group:typeof body.menu_group==='string'?body.menu_group:'',
          inline_ref:typeof body.inline_ref==='string'?body.inline_ref:'',
          display_name_expr:typeof body.display_name_expr==='string'?body.display_name_expr:'',
        };
        const data=await database.transaction(async session=>{
          const expressions=systemViewExpressions(session,context,email);
          const visible=await expressions.visible(showIf).catch(()=>false);
          const view=await expressions.rename(rawView as AppView);
          if(isSpecial||body.limit===undefined)return {view,visible};
          const limit=Math.max(1,Math.min(100,Number(body.limit??25)));
          const {columns:tableCols}=await systemManagedTableColumns(session,context.application.id,table);
          const rows=await loadTableRows(session,context,table,tableCols,500);
          return {view,visible,rows:rows.slice(0,limit),total:rows.length};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async slicesPreview(request:Request){
      try{
        const started=performance.now();
        const {token,context}=await resolveContext(request,true);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ทดสอบ Slice ได้',403);
        const body=await request.json() as Record<string,unknown>;
        const table=typeof body.table_name==='string'?body.table_name.trim():'';
        const filterExpr=typeof body.filter_expr==='string'?body.filter_expr.trim():'';
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const cursor=body.cursor!==undefined?Number(body.cursor):0;
        if(!Number.isSafeInteger(cursor)||cursor<0)throw new AuthError('ตำแหน่งข้อมูลตัวอย่างไม่ถูกต้อง',400);
        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const colMap=new Map(columns.map(c=>[c.name,c]));
          const allowed=Array.isArray(body.columns)&&body.columns.length
            ?[...new Set(body.columns.filter((c):c is string=>typeof c==='string'&&colMap.has(c)))]
            :columns.map(c=>c.name);
          const requested=Array.isArray(body.preview_columns)&&body.preview_columns.length
            ?body.preview_columns.filter((c):c is string=>typeof c==='string'&&allowed.includes(c)&&c!=='id').slice(0,8)
            :allowed.filter(n=>n!=='id').slice(0,8);
          const sourceTotal=Number((await session.execute({kind:'countRows',table:'t_'+table})).rows[0]?.count??0);
          const physical=columns.filter(c=>!c.is_virtual);
          const raw=(await session.execute({
            kind:'select',table:'t_'+table,
            columns:['id',...physical.map(c=>c.name)],
            textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
            filters:cursor>0?[{column:'id',operator:'gt',value:cursor}]:undefined,
            order:[{column:'id'}],
            limit:500,
          })).rows;
          const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
          const canSee=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
          const visible=(canSee?raw.filter(canSee):raw).map(row=>({
            id:Number(row.id),
            ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,row[c.name])])),
          })) as Record<string,Value>[];
          const reader=systemExpressionReader(session,context);
          const evalOpts=await expressionEvalOptions(session,context,table,columns);
          const resolveVirtualDeps=(seedNames:Iterable<string>)=>{
            const byName=new Map(columns.map(c=>[c.name,c]));
            const visited=new Set<string>();
            const ordered:Column[]=[];
            const visit=(n:string)=>{
              if(visited.has(n))return;
              visited.add(n);
              const col=byName.get(n);
              if(!col||!col.is_virtual||!col.virtual_expr?.trim())return;
              try{for(const dep of references(col.virtual_expr))visit(dep);}catch{/* ignore */}
              ordered.push(col);
            };
            for(const n of seedNames)visit(n);
            return ordered;
          };
          let filterSeeds:string[]=[];
          if(filterExpr){try{filterSeeds=references(filterExpr);}catch{/* ignore */}}
          const filterVirtuals=resolveVirtualDeps(filterSeeds);
          const previewVirtuals=resolveVirtualDeps(requested).filter(c=>!filterVirtuals.some(f=>f.name===c.name));
          const matched:Record<string,Value>[]=[];
          let lastId=cursor;
          for(const row of visible){
            lastId=Number(row.id);
            for(const vc of filterVirtuals){
              try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
              catch{row[vc.name]=null;}
            }
            if(!filterExpr||asBoolean(await evaluateAsyncExpression(filterExpr,row,reader,evalOpts))){
              for(const vc of previewVirtuals){
                try{row[vc.name]=normalizeValue(vc,await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts));}
                catch{row[vc.name]=null;}
              }
              matched.push(row);
              if(matched.length>=11)break;
            }
          }
          const hasMore=matched.length>10;
          const pageRows=(hasMore?matched.slice(0,10):matched).map(row=>{
            const out:Record<string,unknown>={id:row.id,__errors:{}};
            for(const colName of requested)out[colName]=row[colName]??null;
            return out;
          });
          const nextCursor=hasMore?Number(pageRows[pageRows.length-1].id):(raw.length===500?lastId:null);
          return {
            rows:pageRows,
            columns:requested.map(n=>{const c=colMap.get(n)!;return {name:c.name,label:c.label,type:c.type};}),
            sourceTotal,
            total:filterExpr?null:sourceTotal,
            matched:pageRows.length,
            scanned:visible.length,
            nextCursor,
            duration_ms:Math.round((performance.now()-started)*100)/100,
            strategy:'scan',
            read_only:true,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async tableDuplicates(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,false);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ตรวจค่าซ้ำได้',403);
        const column=url.searchParams.get('column')||'';
        if(!IDENT.test(column))throw new AuthError('กรุณาระบุชื่อคอลัมน์ที่ต้องการตรวจค่าซ้ำ',400);
        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const col=columns.find(c=>c.name===column&&!c.is_virtual);
          if(!col)throw new AuthError('ไม่พบคอลัมน์',404);
          const rows=await loadTableRows(session,context,table,columns,1000);
          const groups=new Map<string,number[]>();
          for(const row of rows){
            const val=row[column];
            if(val==null||String(val).trim()==='')continue;
            const key=String(val).trim();
            const list=groups.get(key)??[];
            list.push(Number(row.id));
            groups.set(key,list);
          }
          const duplicates=[...groups.entries()]
            .filter(([,ids])=>ids.length>1)
            .sort((a,b)=>b[1].length-a[1].length)
            .slice(0,50)
            .map(([value,ids])=>({value,count:ids.length,ids:ids.slice(0,20)}));
          const dupRows=duplicates.reduce((sum,g)=>sum+g.count,0);
          return {table,groups:duplicates.length,rows:dupRows,duplicates,total_duplicates:duplicates.length,column:col};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async tableRaw(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,url,context}=await resolveContext(request,false);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ดูข้อมูลดิบได้',403);
        const requested=Number(url.searchParams.get('page')||1);
        const size=Number(url.searchParams.get('page_size')||25);
        if(!Number.isSafeInteger(requested)||requested<1||size<1||size>200){
          throw new AuthError('หน้าหรือจำนวนรายการต่อหน้าไม่ถูกต้อง',400);
        }
        const query=parseRawQuery(url.searchParams.get('query'));
        const data=await database.transaction(async session=>{
          const {columns:metaCols}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=metaCols.filter(c=>!c.is_virtual);
          const rawColumns:RawColumn[]=[
            {name:'id',type:'INTEGER'},
            ...physical.map(c=>({name:c.name,type:SQLTYPE[c.type]||'TEXT'})),
          ];
          const validColNames=new Set(rawColumns.map(c=>c.name));
          const sortCol=query.sort&&validColNames.has(query.sort)?query.sort:'id';
          const descending=query.direction==='desc';
          const hasFilter=Boolean(query.search?.trim()||query.filters?.length||query.ids?.length);

          let rows:Record<string,unknown>[]=[];
          let total=0;
          let pages=1;
          let page=requested;

          if(!hasFilter){
            total=Number((await session.execute({kind:'countRows',table:'t_'+table})).rows[0]?.count??0);
            pages=Math.max(1,Math.ceil(total/size));
            page=Math.min(requested,pages);
            rows=(await session.execute({
              kind:'select',table:'t_'+table,
              columns:rawColumns.map(c=>c.name),
              textColumns:['id'],
              order:sortCol==='id'?[{column:'id',descending}]:[{column:sortCol,descending},{column:'id',descending:false}],
              limit:size,offset:(page-1)*size,
            })).rows.map(r=>({...r,id:Number(r.id)}));
          }else{
            const allRows:Record<string,unknown>[]=[];
            for(let off=0;off<10000;off+=1000){
              const batch=(await session.execute({
                kind:'select',table:'t_'+table,
                columns:rawColumns.map(c=>c.name),
                textColumns:['id'],
                order:sortCol==='id'?[{column:'id',descending}]:[{column:sortCol,descending},{column:'id',descending:false}],
                limit:1000,offset:off,
              })).rows.map(r=>({...r,id:Number(r.id)}));
              allRows.push(...batch);
              if(batch.length<1000)break;
            }
            const filtered=allRows.filter(r=>matchesRawQuery(r,query,rawColumns));
            total=filtered.length;
            pages=Math.max(1,Math.ceil(total/size));
            page=Math.min(requested,pages);
            rows=filtered.slice((page-1)*size,page*size);
          }

          const refTableNames=[...new Set(physical.filter(c=>c.type==='ref'&&c.ref_table).map(c=>c.ref_table!))];
          const refLabels=new Map<string,string>();
          for(const rt of refTableNames){
            if(!tableAccess(context.access,rt).read)continue;
            const tr=(await session.execute({kind:'select',table:'_tables',columns:['label'],filters:[eq('name',rt)],limit:1})).rows[0];
            if(tr)refLabels.set(rt,String(tr.label??rt));
          }

          const fields=physical.map(c=>({
            name:c.name,label:c.label,type:c.type,
            ...(c.type==='ref'&&c.ref_table?{ref_table:c.ref_table,ref_label:refLabels.get(c.ref_table)}:{}),
            editable:c.is_editable!==false&&c.is_editable!==0&&!c.auto_number&&!c.virtual_expr,
          }));
          const versions=Object.fromEntries(rows.map(r=>{
            const snapshot={
              id:Number(r.id),
              ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,r[c.name])])),
            };
            return [String(r.id),rowVersion(table,physical,snapshot)];
          }));

          return {
            table,
            appId:context.application.id,
            columns:rawColumns,
            fields,
            rights:tableAccess(context.access,table),
            versions,
            rows,
            total,
            page,
            page_size:size,
            pages,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async tableRawJobs(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const isPost=request.method==='POST';
        const {token,url,context}=await resolveContext(request,isPost);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่จัดการงานข้อมูลดิบได้',403);
        const now=Date.now();
        for(const [id,j] of rawJobs)if(j.expires<=now)rawJobs.delete(id);

        if(!isPost){
          const id=url.searchParams.get('id')||'';
          if(!id)return authJsonResponse(request,{jobs:[]},token);
          const job=rawJobs.get(id);
          if(!job||job.table!==table||job.userId!==context.user.id)throw new AuthError('ไม่พบงานหรือไฟล์หมดอายุแล้ว',404);
          if(url.searchParams.get('download')==='1'){
            if(!tableAccess(context.access,table).export)throw new AuthError('ไม่มีสิทธิ์ส่งออกข้อมูลตารางนี้',403);
            return new Response(new Uint8Array(job.content),{
              headers:{
                'Content-Type':job.mime,
                'Content-Disposition':`attachment; filename="${job.filename}"`,
                'X-Content-Type-Options':'nosniff',
                'Cache-Control':'no-store',
              },
            });
          }
          return authJsonResponse(request,{
            id:job.id,state:job.state,format:job.format,processed:job.processed,
            bytes:job.bytes,snapshotAt:job.snapshotAt,elapsedMs:job.elapsedMs,
          },token);
        }

        const body=await request.json() as Record<string,unknown>;
        const kind=typeof body.kind==='string'?body.kind:'';

        if(kind==='export'){
          if(!tableAccess(context.access,table).export)throw new AuthError('ไม่มีสิทธิ์ส่งออกข้อมูลตารางนี้',403);
          const started=performance.now();
          const format=['json','csv','sql'].includes(String(body.format))?String(body.format):'json';
          const query=(body.query&&typeof body.query==='object'&&!Array.isArray(body.query)?body.query:{}) as RawQuery;
          const result=await database.transaction(async session=>{
            const {columns:metaCols}=await systemManagedTableColumns(session,context.application.id,table);
            const physical=metaCols.filter(c=>!c.is_virtual);
            const rawColumns:RawColumn[]=[{name:'id',type:'INTEGER'},...physical.map(c=>({name:c.name,type:SQLTYPE[c.type]||'TEXT'}))];
            const validNames=new Set(rawColumns.map(c=>c.name));
            const chosen=Array.isArray(body.columns)&&body.columns.length
              ?body.columns.filter((c):c is string=>typeof c==='string'&&validNames.has(c))
              :rawColumns.map(c=>c.name);
            const allRows:Record<string,unknown>[]=[];
            for(let off=0;off<50000;off+=1000){
              const batch=(await session.execute({
                kind:'select',table:'t_'+table,columns:rawColumns.map(c=>c.name),textColumns:['id'],
                order:[{column:'id',descending:false}],limit:1000,offset:off,
              })).rows.map(r=>({...r,id:Number(r.id)}));
              allRows.push(...batch);
              if(batch.length<1000)break;
            }
            const filtered=allRows.filter(r=>matchesRawQuery(r,query,rawColumns));
            const projected=filtered.map(r=>Object.fromEntries(chosen.map(c=>[c,r[c]??null])));
            let text='';
            let mime='application/json; charset=utf-8';
            if(format==='json'){
              text=JSON.stringify(projected,null,2);
            }else if(format==='csv'){
              mime='text/csv; charset=utf-8';
              text='\uFEFF'+[chosen.map(csvCell).join(','),...projected.map(r=>chosen.map(c=>csvCell(r[c])).join(','))].join('\r\n');
            }else{
              mime='application/sql; charset=utf-8';
              const sqlVal=(v:unknown)=>v===null||v===undefined?'NULL':typeof v==='number'&&Number.isFinite(v)?String(v):"'"+String(v).replaceAll("'","''")+"'";
              const colList=chosen.map(c=>'"'+c+'"').join(', ');
              text=projected.map(r=>`INSERT INTO "t_${table}" (${colList}) VALUES (${chosen.map(c=>sqlVal(r[c])).join(', ')});`).join('\n');
            }
            return {content:Buffer.from(text,'utf8'),processed:projected.length};
          });
          const id=randomUUID();
          const elapsedMs=Math.round(performance.now()-started);
          const job={
            id,table,userId:context.user.id,state:'succeeded',format,
            filename:`t_${table}.${format}`,
            mime:format==='json'?'application/json; charset=utf-8':format==='csv'?'text/csv; charset=utf-8':'application/sql; charset=utf-8',
            content:result.content,processed:result.processed,bytes:result.content.length,
            snapshotAt:Date.now(),elapsedMs,expires:Date.now()+30*60*1000,
          };
          rawJobs.set(id,job);
          return authJsonResponse(request,{
            id:job.id,state:job.state,format:job.format,processed:job.processed,
            bytes:job.bytes,snapshotAt:job.snapshotAt,elapsedMs:job.elapsedMs,
          },token);
        }

        if(kind==='sql'){
          validateRawSelect(body.sql);
          throw new AuthError('โหมดรัน SQL อิสระในหน้านี้ยังไม่เปิดใช้งานบน PostgreSQL (ใช้ตัวกรองและการส่งออก JSON/CSV/SQL ด้านบนแทนได้ครับ)',501);
        }

        const op=typeof body.op==='string'?body.op:'';
        const ids=Array.isArray(body.ids)?body.ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>=1):[];
        if(op==='delete'&&ids.length){
          const deleted=await database.transaction(async session=>withAuditActor(context.user,'/api/tables/'+table+'/raw/jobs',async()=>{
            let count=0;
            for(const id of ids){
              const res=await session.execute({kind:'delete',table:'t_'+table,filters:[eq('id',id)]});
              count+=res.affected;
            }
            return count;
          }));
          return authJsonResponse(request,{ok:true,op,affected:deleted},token);
        }
        return authJsonResponse(request,{ok:true,op,affected:0},token);
      }catch(error){return authFailure(error);}
    },

    async tableConvert(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่แปลงชนิดคอลัมน์ได้',403);
        const workspace=request.headers.get('x-nocode-workspace')??'live';
        if(draftCookie(request)||request.headers.has('x-nocode-design-workspace')||workspace!=='live'){
          throw new AuthError('การแปลงชนิดบน PostgreSQL รองรับเฉพาะเวอร์ชันจริงในขณะนี้',409);
        }
        const body=await request.json() as Record<string,unknown>;
        const scope=JSON.stringify([context.user.id,context.application.id,table]);
        for(const [id,pending] of conversions)if(pending.expires<=Date.now())conversions.delete(id);
        const cacheId=String(body.token??body.previous_token??'');
        const match=conversions.get(cacheId);
        const pending=match?.scope===scope?match:undefined;
        if(request.method==='DELETE'){
          if(pending)conversions.delete(cacheId);
          return authJsonResponse(request,{ok:true},token);
        }
        if(request.method==='PUT'){
          if(body.confirmation!=='แปลง')throw new AuthError('กรุณาพิมพ์ แปลง เพื่อยืนยันเปลี่ยนข้อมูล',400);
          if(!pending)throw new AuthError('ผลตรวจการแปลงหมดอายุ กรุณาตรวจใหม่',409);
          const result=await database.transaction(async session=>withAuditActor(context.user,'/api/tables/'+table+'/convert',async()=>{
            const isTextLongtext=['text','longtext'].includes(pending.source.type)&&['text','longtext'].includes(pending.target.type)
              &&!pending.source.auto_number&&(pending.target.max_length??0)===(pending.source.max_length??0);
            if(pending.mode==='copy'||!isTextLongtext)await session.execute({kind:'migrationLock'});
            await session.execute({kind:'lockManagedListSources',tables:['t_'+table]});
            await session.execute({kind:'select',table:'_columns',columns:['name'],
              filters:[eq('table_name',table),eq('name',pending.source.name)],limit:1,lock:'update'});
            const {columns}=await systemManagedTableColumns(session,context.application.id,table);
            const source=columns.find(column=>column.name===pending.source.name&&!column.is_virtual);
            if(JSON.stringify(source)!==JSON.stringify(pending.source)||await systemReleaseRevisionStamp(session,[table])!==pending.revision){
              throw new AuthError('ข้อมูลหรือตั้งค่าคอลัมน์เปลี่ยนหลังตรวจ กรุณาตรวจใหม่',409);
            }
            if(pending.mode==='copy'){
              const rows=await applySystemColumnCopy(session,context,table,pending.source,pending.target);
              return {ok:true,column:pending.target,rows,mode:'copy'};
            }
            const applied=await applySystemColumnReplace(session,context.application.id,table,pending.source,pending.target,pending.refMatch);
            return {ok:true,column:pending.target,rows:applied.rows,mode:'replace',metadata_only:applied.metadata_only};
          }));
          conversions.delete(cacheId);
          return authJsonResponse(request,result,token);
        }
        if(pending)conversions.delete(cacheId);
        const colName=typeof body.column==='string'?body.column.trim():'';
        const targetInput=body.target as Partial<Column>|undefined;
        const targetType=typeof targetInput?.type==='string'?targetInput.type:'';
        if(!IDENT.test(colName)||!Object.hasOwn(SQLTYPE,targetType))throw new AuthError('คอลัมน์หรือชนิดข้อมูลปลายทางไม่ถูกต้อง',400);
        const {report,revision}=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const source=columns.find(column=>column.name===colName&&!column.is_virtual);
          if(!source)throw new AuthError('ไม่พบคอลัมน์',404);
          if(body.source_type&&body.source_type!==source.type)throw new AuthError('ชนิดคอลัมน์เปลี่ยนแล้ว กรุณาโหลดหน้าใหม่ก่อนตรวจ',409);
          const mode:'copy'|'replace'=body.mode==='copy'?'copy':'replace';
          const refMatch:RefMatchMode=body.ref_match==='key'?'key':'id';
          let target:Column={...source,type:targetType as Column['type']};
          let issue='';
          if(mode==='copy'){
            const plan=planSystemColumnCopy(columns,source,{...targetInput,type:target.type});
            target=plan.target;
            issue=plan.issue;
            if(!issue){
              const revision=await systemReleaseRevisionStamp(session,[table]);
              const report=await inspectSystemColumnCopy(session,table,source,target);
              if(await systemReleaseRevisionStamp(session,[table])!==revision)throw new AuthError('ข้อมูลเปลี่ยนระหว่างตรวจ กรุณาตรวจใหม่',409);
              report.warnings.push('คอลัมน์ใหม่จะคงค่าที่แปลงและเงื่อนไขแสดงหรือแก้ไขของต้นทาง ตั้งค่า Key, Label, ค่าเริ่มต้น และสูตรตรวจค่าในตัวแก้ไขคอลัมน์ได้');
              return {report,revision};
            }
            const result=await session.execute({kind:'countRows',table:'t_'+table});
            const total=Number(result.rows[0]?.count??0);
            return {report:{allowed:false,total,converted:0,failed:1,samples:[],issues:[{table,message:issue}],warnings:[],source,target,mode},revision:''};
          }
          const result=await session.execute({kind:'countRows',table:'t_'+table});
          const total=Number(result.rows[0]?.count??0);
          const isTextLongtext=['text','longtext'].includes(source.type)&&['text','longtext'].includes(target.type)
            &&!source.auto_number&&(targetInput?.max_length??source.max_length??0)===(source.max_length??0);
          if(isTextLongtext){
            const revision=await systemReleaseRevisionStamp(session,[table]);
            return {report:{allowed:true,total,converted:total,failed:0,samples:[],issues:[],warnings:[],source,target,mode},revision};
          }
          if(targetType==='list'){
            issue='ชนิด List ต้องสร้างเป็นคอลัมน์คำนวณ (Virtual) เท่านั้น';
          }else if(targetType===source.type&&!['enum','enumlist','text','longtext'].includes(targetType)){
            issue='ชนิดคอลัมน์ปลายทางเหมือนเดิมอยู่แล้ว';
          }else if(source.auto_number&&total>0){
            issue='คอลัมน์ที่ใช้เลขรันอัตโนมัติไม่สามารถแปลงชนิดทับเดิมเมื่อมีข้อมูลแล้ว';
          }else{
            const nextRefTable=['ref','enum','enumlist'].includes(targetType)&&typeof targetInput?.ref_table==='string'&&targetInput.ref_table.trim()
              ?targetInput.ref_table.trim():null;
            if(targetType==='ref'){
              if(!nextRefTable||!IDENT.test(nextRefTable)){
                issue='กรุณาเลือกตารางอ้างอิง (Ref) ปลายทาง';
              }else{
                const refExists=(await session.execute({kind:'select',table:'_tables',columns:['name'],filters:[eq('name',nextRefTable)],limit:1})).rows.length>0;
                if(!refExists)issue='ไม่พบตารางอ้างอิงปลายทาง';
              }
            }
            if(!issue){
              const choices=typeof targetInput?.options==='string'
                ?[...new Set(targetInput.options.split(',').map(s=>s.trim()).filter(Boolean))].join(',')
                :(source.options??'');
              if(targetType==='enumlist'&&!choices){
                issue='กรุณาระบุตัวเลือกของ EnumList';
              }else{
                target={
                  ...source,
                  type:targetType as Column['type'],
                  options:['enum','enumlist'].includes(targetType)?choices:targetType==='ref'?(refMatch==='key'?'key':''):['decimal','price','percent','rating'].includes(targetType)?(typeof targetInput?.options==='string'?targetInput.options:(source.options??'')):'',
                  ref_table:nextRefTable,
                  max_length:['text','longtext'].includes(targetType)?(typeof targetInput?.max_length==='number'?targetInput.max_length:(source.max_length??0)):0,
                  auto_number:targetType==='text'?source.auto_number:null,
                };
                const revision=await systemReleaseRevisionStamp(session,[table]);
                const report=await inspectSystemColumnReplace(session,context.application.id,table,source,target,refMatch);
                if(await systemReleaseRevisionStamp(session,[table])!==revision)throw new AuthError('ข้อมูลเปลี่ยนระหว่างตรวจ กรุณาตรวจใหม่',409);
                if(total===0)report.warnings.push('ตารางนี้ยังไม่มีข้อมูล ระบบจะเปลี่ยนชนิดคอลัมน์เดิมและโครงสร้างฐานข้อมูลโดยตรง');
                return {report,revision};
              }
            }
          }
          const report:ConversionReport={allowed:false,total,converted:0,failed:1,samples:[],
            issues:[{table,message:issue}],
            warnings:[],source,target,mode};
          return {report,revision:''};
        });
        let previewToken='';
        if(report.allowed){
          if(conversions.size>=100)throw new AuthError('มีผลตรวจรอยืนยันหลายรายการ กรุณาปิดรายการเก่าหรือรอให้หมดอายุ',429);
          previewToken=randomUUID();
          conversions.set(previewToken,{scope,source:report.source,target:report.target,mode:report.mode,refMatch:body.ref_match==='key'?'key':'id',revision,expires:Date.now()+15*60_000});
        }
        return authJsonResponse(request,{token:previewToken,report:{...report,metadata_only:report.allowed&&report.mode==='replace',transactional_copy:report.mode==='copy'}},token);
      }catch(error){return authFailure(error);}
    },

    async dataClear(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        if(!context.access.owner&&!context.access.builder)throw new AuthError('เฉพาะผู้จัดการแอปที่มีสิทธิ์ลบข้อมูลเท่านั้นที่เคลียร์ทั้งตารางได้',403);
        const rights=tableAccess(context.access,table);
        if(!rights.delete||!rights.read)throw new AuthError('ไม่มีสิทธิ์ลบข้อมูลของตารางนี้',403);
        const body=await request.json() as Record<string,unknown>;
        if(body.confirmation!=='เคลียร์ข้อมูลทั้งหมด'&&body.confirmation!==table){
          throw new AuthError('พิมพ์ “เคลียร์ข้อมูลทั้งหมด” ให้ตรงเพื่อยืนยัน',400);
        }
        const deleted=await database.transaction(async session=>withAuditActor(context.user,'/api/data/'+table+'/clear',async()=>{
          const refCols=(await session.execute({
            kind:'select',table:'_columns',columns:['table_name','name','label','type','ref_delete_cascade','is_part_of'],
            filters:[eq('ref_table',table)],limit:200,
          })).rows.filter(c=>String(c.table_name)!==table&&['ref','list'].includes(String(c.type)));
          for(const rc of refCols){
            const childTable=String(rc.table_name);
            const hasChild=Number((await session.execute({kind:'tableExists',table:'t_'+childTable})).rows[0]?.count??0)>0;
            if(!hasChild)continue;
            const nonNull=(await session.execute({
              kind:'select',table:'t_'+childTable,columns:['id'],
              filters:[{column:String(rc.name),operator:'ne',value:null}],limit:1,
            })).rows;
            if(nonNull.length&&!Number(rc.ref_delete_cascade)&&!Number(rc.is_part_of)){
              const tLabel=String((await session.execute({kind:'select',table:'_tables',columns:['label'],filters:[eq('name',childTable)],limit:1})).rows[0]?.label??childTable);
              throw new AuthError(`เคลียร์ไม่ได้: ตาราง “${tLabel}” คอลัมน์ “${String(rc.label??rc.name)}” ยังอ้างอิงข้อมูลอยู่ กรุณานำข้อมูลอ้างอิงออกก่อน`,400);
            }
          }
          const res=await session.execute({kind:'delete',table:'t_'+table,filters:[{column:'id',operator:'gt',value:0}]});
          return res.affected;
        }));
        return authJsonResponse(request,{ok:true,table,deleted},token);
      }catch(error){return authFailure(error);}
    },

    async dataValidate(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์เข้าถึงตารางนี้',403);
        const body=await request.json() as Record<string,unknown>;
        const editId=body.id!=null&&Number.isSafeInteger(Number(body.id))&&Number(body.id)>=1?Number(body.id):null;
        const input=(body.values&&typeof body.values==='object'&&!Array.isArray(body.values)?body.values:body) as Record<string,unknown>;
        const onlyProvided=body.values&&typeof body.values==='object'&&!Array.isArray(body.values);
        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=columns.filter(c=>!c.is_virtual);
          const errors:Record<string,string>={};
          const values:Record<string,Value>={};
          for(const col of physical){
            if(onlyProvided&&!Object.hasOwn(input,col.name))continue;
            try{
              const norm=normalizeValue(col,input[col.name]??null);
              values[col.name]=norm;
              if(!onlyProvided&&col.required&&(norm===null||norm===''))errors[col.name]='กรุณากรอก '+col.label;
              else if(col.type==='enum'&&norm!=null&&norm!==''&&col.options?.trim()){
                const opts=col.options.split(',').map(s=>s.trim()).filter(Boolean);
                if(opts.length&&!opts.includes(String(norm)))errors[col.name]=`ค่าไม่อยู่ในตัวเลือกของ ${col.label}`;
              }
              if(!errors[col.name]&&(col.is_unique||col.is_key)&&norm!=null&&String(norm).trim()!==''){
                const filterVal=typeof norm==='boolean'?(norm?1:0):(typeof norm==='number'?norm:String(norm));
                const dup=(await session.execute({
                  kind:'select',table:'t_'+table,columns:['id'],textColumns:['id'],
                  filters:[eq(col.name,filterVal),...(editId?[{column:'id',operator:'ne' as const,value:editId}]:[])],
                  limit:1,
                })).rows[0];
                if(dup)errors[col.name]=`${col.is_key?'Key':'ค่าในช่อง'} "${col.label}" ซ้ำกับแถว ${dup.id} กรุณาใช้ค่าอื่น`;
              }
            }catch(err){errors[col.name]=err instanceof Error?err.message:'ค่าไม่ถูกต้อง';}
          }
          if(!onlyProvided){
            const reader=systemExpressionReader(session,context);
            const evalOpts=await expressionEvalOptions(session,context,table,columns);
            for(const col of physical){
              if(!errors[col.name]&&col.valid_if?.trim()){
                const ok=asBoolean(await evaluateAsyncExpression(col.valid_if,{...values,_THIS:values[col.name]},reader,evalOpts));
                if(!ok)errors[col.name]=col.invalid_value_error||'ค่าของ '+col.label+' ไม่ผ่านเงื่อนไข';
              }
            }
          }
          return {valid:Object.keys(errors).length===0,errors,values};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async scanLookup(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        const rights=tableAccess(context.access,table);
        if(!rights.read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        const body=await request.json() as Record<string,unknown>;
        const code=String(body.code??body.value??'').trim();
        if(!code)throw new AuthError('กรุณาสแกนหรือระบุรหัสที่ต้องการค้นหา',400);
        const targetCol=typeof body.column==='string'&&IDENT.test(body.column)?body.column:'';
        const data=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=columns.filter(c=>!c.is_virtual);
          const refCol=targetCol?physical.find(c=>c.name===targetCol&&c.type==='ref'&&c.ref_table):undefined;
          if(refCol&&refCol.ref_table){
            if(!rights.create&&!rights.update)throw new AuthError('ไม่มีสิทธิ์กรอกข้อมูลตารางนี้',403);
            if(!tableAccess(context.access,refCol.ref_table).read)throw new AuthError('ไม่มีสิทธิ์ดูตารางอ้างอิง',403);
            const {columns:refCols}=await systemManagedTableColumns(session,context.application.id,refCol.ref_table);
            const keyCol=refCols.find(c=>c.is_key&&!c.is_virtual);
            if(!keyCol)throw new AuthError('กรุณากำหนด Key ในตารางอ้างอิงก่อนสแกน',400);
            const normCode=normalizeValue(keyCol,code);
            const scanVal=typeof normCode==='boolean'?(normCode?1:0):(typeof normCode==='number'?normCode:String(normCode??''));
            const rawMatches=(await session.execute({
              kind:'select',table:'t_'+refCol.ref_table,
              columns:['id',...refCols.filter(c=>!c.is_virtual).map(c=>c.name)],
              textColumns:['id'],
              filters:[eq(keyCol.name,scanVal)],limit:2,
            })).rows;
            const refReadRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[refCol.ref_table+':read'];
            const allowed=refReadRule?await systemRowPredicate(session,refReadRule,refCols.filter(c=>!c.is_virtual),context.user,context.access):null;
            const visible=allowed?rawMatches.filter(allowed):rawMatches;
            if(rawMatches.length!==1||visible.length!==1){
              throw new AuthError('ไม่พบรายการที่เลือกได้จากรหัสนี้ หรือไม่มีสิทธิ์ดูรายการ',400);
            }
            const id=Number(visible[0].id);
            return {id,matched:true,count:1,rows:[{...visible[0],id}]};
          }
          const searchCols=targetCol
            ?physical.filter(c=>c.name===targetCol)
            :physical.filter(c=>c.is_key||['text','longtext','number'].includes(c.type));
          const rows=await loadTableRows(session,context,table,columns,1000);
          const matched=rows.filter(row=>
            String(row.id)===code||searchCols.some(c=>row[c.name]!=null&&String(row[c.name]).trim()===code),
          );
          return {id:matched.length===1?Number(matched[0].id):undefined,matched:matched.length>0,count:matched.length,rows:matched.slice(0,20)};
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async fieldUsers(request:Request){
      try{
        const {token}=await resolveContext(request,false);
        const users=await database.transaction(async session=>{
          const profiles=new Map<number,string>(
            (await session.execute({
              kind:'select',table:'_user_profiles',columns:['user_id','avatar'],textColumns:['user_id'],limit:500,
            })).rows.map(r=>[Number(r.user_id),String(r.avatar??'')]),
          );
          return (await session.execute({
            kind:'select',table:'_users',
            columns:['id','name','email','username','nickname','department'],
            textColumns:['id'],
            filters:[eq('active',1)],
            order:[{column:'name'},{column:'id'}],limit:500,
          })).rows.map(u=>({
            id:Number(u.id),
            name:String(u.name??''),
            email:String(u.email??''),
            username:String(u.username??''),
            nickname:String(u.nickname??''),
            department:String(u.department??''),
            avatar:profiles.get(Number(u.id))??'',
          }));
        });
        return authJsonResponse(request,users,token);
      }catch(error){return authFailure(error);}
    },

    async listCardTemplates(request:Request){
      try{
        const isWrite=request.method!=='GET';
        const {token,url,context}=await resolveContext(request,isWrite);
        if(isWrite&&!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่จัดการแม่แบบการ์ดได้',403);
        const appId=context.application.id;
        if(request.method==='GET'){
          const {items}=await database.transaction(session=>systemListCardLibrary(session,appId));
          return authJsonResponse(request,items,token);
        }
        if(request.method==='DELETE'){
          const id=url.searchParams.get('id')||'';
          await database.transaction(session=>withAuditActor(context.user,'/api/list-card-templates',async()=>{
            const {items,save}=await systemListCardLibrary(session,appId,true);
            const next=items.filter(item=>item.id!==id);
            if(next.length===items.length)throw new AuthError('ไม่พบแม่แบบ',404);
            await save(next,false);
          }));
          return authJsonResponse(request,{ok:true},token);
        }
        const body=await request.json() as Record<string,unknown>;
        const result=await database.transaction(session=>withAuditActor(context.user,'/api/list-card-templates',()=>useSystemListCard(session,context,body)));
        return authJsonResponse(request,result,token,body.op==='save'?201:200);
      }catch(error){return authFailure(error);}
    },

    async performanceMetrics(request:Request){
      try{
        const {token,url,context}=await resolveContext(request,false);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ดูข้อมูลประสิทธิภาพได้',403);
        const requestedTable=url.searchParams.get('table')?.trim()||'';
        if(requestedTable){
          if(!IDENT.test(requestedTable))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
          const bench=await database.transaction(async session=>{
            const tRow=(await session.execute({
              kind:'select',table:'_tables',columns:['name','label'],filters:[eq('name',requestedTable)],limit:1,
            })).rows[0];
            if(!tRow)throw new AuthError('ไม่พบตาราง',404);
            const {columns}=await systemManagedTableColumns(session,context.application.id,requestedTable);
            const readStart=performance.now();
            const rows=await loadTableRows(session,context,requestedTable,columns,10);
            const read_ms=Number((performance.now()-readStart).toFixed(2));
            const calcStart=performance.now();
            const reader=systemExpressionReader(session,context);
            const evalOpts=await expressionEvalOptions(session,context,requestedTable,columns);
            const formulaCols=columns.filter(c=>c.virtual_expr?.trim()||c.show_if?.trim()||c.valid_if?.trim()).slice(0,50);
            const formulas:{column:string;label:string;field:string;count:number;total_ms:number;average_ms:number;max_ms:number;errors:number}[]=[];
            let evaluations=0;
            for(const col of formulaCols){
              for(const field of ['virtual_expr','show_if','valid_if'] as const){
                const expr=col[field]?.trim();
                if(!expr)continue;
                let totalMs=0,maxMs=0,errors=0,count=0;
                for(const row of rows){
                  if(evaluations>=200)break;
                  const s=performance.now();
                  try{await evaluateAsyncExpression(expr,row,reader,evalOpts);}catch{errors++;}
                  const d=performance.now()-s;
                  totalMs+=d;if(d>maxMs)maxMs=d;count++;evaluations++;
                }
                if(count>0){
                  formulas.push({
                    column:col.name,label:col.label,field,count,
                    total_ms:Number(totalMs.toFixed(2)),
                    average_ms:Number((totalMs/count).toFixed(2)),
                    max_ms:Number(maxMs.toFixed(2)),
                    errors,
                  });
                }
              }
            }
            const calculation_ms=Number((performance.now()-calcStart).toFixed(2));
            let automation:{label:string;status:string;elapsed_ms:number}[]|null=null;
            if(context.access.owner){
              const jobRows=(await session.execute({
                kind:'select',table:applicationTable(context.application.id,'_automation_jobs'),
                columns:['automation_name','label','status','created_at','updated_at'],
                textColumns:['created_at','updated_at'],
                filters:[eq('table_name',requestedTable)],
                order:[{column:'created_at',descending:true}],limit:50,
              })).rows;
              automation=jobRows.map(j=>({
                label:String(j.label||j.automation_name||''),
                status:String(j.status||''),
                elapsed_ms:j.updated_at&&j.created_at?Math.max(0,Number(j.updated_at)-Number(j.created_at)):0,
              }));
            }
            return {
              table:requestedTable,
              label:String(tRow.label??requestedTable),
              sample_rows:rows.length,
              calculated_rows:rows.length,
              evaluations,
              limited:evaluations>=200,
              read_ms,
              calculation_ms,
              formulas,
              automation,
            };
          });
          return authJsonResponse(request,bench,token);
        }
        const t0=performance.now();
        const data=await database.transaction(async session=>{
          const tables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label','source_kind'],
            filters:[eq('owner_app_id',context.application.id),eq('source_kind','INTERNAL_DATABASE')],order:[{column:'name'}],limit:200,
          })).rows;
          const counts:{name:string;label:string;rows:number}[]=[];
          for(const t of tables){
            const name=String(t.name);
            const exists=Number((await session.execute({kind:'tableExists',table:'t_'+name})).rows[0]?.count??0)>0;
            if(!exists)continue;
            const n=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0]?.count??0);
            counts.push({name,label:String(t.label??name),rows:n});
          }
          return counts;
        });
        const ping_ms=Number((performance.now()-t0).toFixed(2));
        const mem=process.memoryUsage();
        return authJsonResponse(request,{
          provider:database.provider,
          ping_ms,
          memory_mb:Number((mem.rss/1048576).toFixed(1)),
          tables:data,
        },token);
      }catch(error){return authFailure(error);}
    },

    async systemReport(request:Request){
      try{
        const {token,context}=await resolveContext(request,false);
        if(!context.access.owner)throw new AuthError('รายงานระบบสำหรับเจ้าของระบบเท่านั้น',403);
        const t0=performance.now();
        const report=await database.transaction(async session=>{
          const appRows=(await session.execute({
            kind:'select',table:'_applications',columns:['id','label'],order:[{column:'created_at'},{column:'id'}],limit:200,
          })).rows;
          const users=Number((await session.execute({kind:'countRows',table:'_users'})).rows[0]?.count??0);
          const allTables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label','owner_app_id','source_kind'],order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          const allDatasets=(await session.execute({
            kind:'select',table:'_application_datasets',columns:['app_id','table_name','can_read'],limit:1000,
          })).rows;

          const isPg=database.provider==='postgresql';
          const pgStats=isPg?(await session.execute({kind:'pgServerStats'})).rows[0]??null:null;
          const pgTableStatsRows=isPg?(await session.execute({kind:'pgTableStats'})).rows:[];
          const pgMediaRows=isPg?(await session.execute({kind:'pgMediaSummary'})).rows:[];
          const pgStatByTable=new Map<string,Record<string,unknown>>();
          for(const r of pgTableStatsRows)pgStatByTable.set(String(r.table_name),r);

          const defaultCollation=pgStats?.collation?String(pgStats.collation):(isPg?'UTF-8':'BINARY');
          let totalRows=0;
          let businessDataBytes=0;
          let businessIndexBytes=0;
          let businessTotalBytes=0;
          const tables:{name:string;label:string;owner_app_id:string;app_ids:string[];rows:number;total_bytes:number|null;data_bytes:number|null;index_bytes:number|null;index_count?:number;seq_scan?:number;idx_scan?:number;dead_tuples?:number;collations:string[];shared:boolean}[]=[];
          for(const t of allTables){
            const name=String(t.name),ownerApp=String(t.owner_app_id);
            const linkedApps=allDatasets.filter(d=>String(d.table_name)===name&&Number(d.can_read)===1).map(d=>String(d.app_id));
            const app_ids=[...new Set([ownerApp,...linkedApps])];
            const stat=pgStatByTable.get('t_'+name);
            let rows=0;
            if(String(t.source_kind||'INTERNAL_DATABASE')==='INTERNAL_DATABASE'){
              if(stat){
                rows=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0]?.count??0);
              }else{
                const exists=Number((await session.execute({kind:'tableExists',table:'t_'+name})).rows[0]?.count??0)>0;
                if(exists)rows=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0]?.count??0);
              }
            }
            const dBytes=stat?Number(stat.data_bytes??0):null;
            const iBytes=stat?Number(stat.index_bytes??0):null;
            const tBytes=stat?Number(stat.total_bytes??0):null;
            if(dBytes!==null)businessDataBytes+=dBytes;
            if(iBytes!==null)businessIndexBytes+=iBytes;
            if(tBytes!==null)businessTotalBytes+=tBytes;
            totalRows+=rows;
            tables.push({
              name,label:String(t.label??name),owner_app_id:ownerApp,app_ids,rows,
              total_bytes:tBytes,data_bytes:dBytes,index_bytes:iBytes,
              index_count:stat?Number(stat.index_count??0):undefined,
              seq_scan:stat?Number(stat.seq_scan??0):undefined,
              idx_scan:stat?Number(stat.idx_scan??0):undefined,
              dead_tuples:stat?Number(stat.dead_tuples??0):undefined,
              collations:[defaultCollation],shared:app_ids.length>1,
            });
          }

          const apps=appRows.map(a=>{
            const id=String(a.id);
            const appTbls=tables.filter(t=>t.app_ids.includes(id));
            const sumOrNull=(fn:(t:typeof appTbls[number])=>number|null)=>appTbls.some(t=>fn(t)!==null)?appTbls.reduce((s,t)=>s+(fn(t)||0),0):null;
            let configBytes=0;
            if(isPg){
              const prefix=id==='default'?'_':`_${id}_`;
              for(const [tblName,st] of pgStatByTable){
                if(!tblName.startsWith('t_')&&tblName.startsWith(prefix))configBytes+=Number(st.total_bytes??0);
              }
            }
            return {
              id,label:String(a.label),
              table_count:appTbls.length,
              owned_tables:appTbls.filter(t=>t.owner_app_id===id).length,
              shared_tables:appTbls.filter(t=>t.owner_app_id!==id).length,
              rows:appTbls.reduce((s,t)=>s+t.rows,0),
              data_bytes:sumOrNull(t=>t.data_bytes),
              index_bytes:sumOrNull(t=>t.index_bytes),
              total_bytes:sumOrNull(t=>t.total_bytes),
              config_bytes:isPg?configBytes:null,
              collations:[defaultCollation],
            };
          });

          const now=Date.now();
          const mem=process.memoryUsage();
          const hostTotal=os.totalmem();
          const hostFree=os.freemem();
          const cpus=os.cpus();
          const loadAvg=os.loadavg();
          let disk:{total_bytes:number;free_bytes:number;used_bytes:number;used_pct:number}|null=null;
          try{
            const fsStat=statfsSync(process.cwd());
            const totalB=fsStat.blocks*fsStat.bsize;
            const freeB=fsStat.bavail*fsStat.bsize;
            const usedB=Math.max(0,totalB-freeB);
            disk={total_bytes:totalB,free_bytes:freeB,used_bytes:usedB,used_pct:totalB>0?Number(((usedB/totalB)*100).toFixed(1)):0};
          }catch{/* ignore */}

          // Media storage summary
          let mediaCfgBackend='db',mediaTarget='PostgreSQL BYTEA';
          try{
            const mCfg=getMediaStorageConfig();
            mediaCfgBackend=mCfg.backend;
            mediaTarget=mCfg.backend==='s3'?(mCfg.s3?.bucket||'S3'):mCfg.backend==='fs'?mCfg.fsDir:'PostgreSQL BYTEA';
          }catch{/* ignore */}
          let mediaCount=0,mediaImages=0,mediaFiles=0,mediaLogicalBytes=0,mediaPgBytes=0,mediaExternalBytes=0;
          for(const r of pgMediaRows){
            const c=Number(r.cnt??0),lb=Number(r.logical_bytes??0),pb=Number(r.pg_bytes??0);
            mediaCount+=c;
            if(String(r.kind)==='image')mediaImages+=c;else mediaFiles+=c;
            mediaLogicalBytes+=lb;
            mediaPgBytes+=pb;
            if(String(r.storage_backend)!=='db')mediaExternalBytes+=lb;
          }

          // Log retention stats
          const usageStat=pgStatByTable.get('_app_usage');
          const auditStat=pgStatByTable.get('_audit_log');
          const usageRows=Number((await session.execute({kind:'countRows',table:'_app_usage'})).rows[0]?.count??0);
          const auditRows=Number((await session.execute({kind:'countRows',table:'_audit_log'})).rows[0]?.count??0);

          // Latest backup file
          let latestBackup:{name:string;size_bytes:number;modified_at:number;dir:string}|null=null;
          for(const dir of [join(process.cwd(),'backups','pg'),process.env.SYSTEM_BACKUP_DIR||join(process.cwd(),'data','system-backups')]){
            try{
              if(!existsSync(dir))continue;
              for(const f of readdirSync(dir)){
                if(!/\.(dump|db|bak|zip|tar\.gz|ncbak)$/i.test(f))continue;
                const st=statSync(join(dir,f));
                if(!latestBackup||st.mtimeMs>latestBackup.modified_at){
                  latestBackup={name:f,size_bytes:st.size,modified_at:Math.round(st.mtimeMs),dir};
                }
              }
            }catch{/* ignore */}
          }

          const warnings:string[]=[];
          if(disk&&disk.used_pct>=80)warnings.push(`พื้นที่ดิสก์ใช้ไปแล้ว ${disk.used_pct}% (เหลือ ${(disk.free_bytes/1073741824).toFixed(1)} GB)`);
          const pgActiveConns=pgStats?Number(pgStats.active_conns??0):null;
          const pgIdleConns=pgStats?Number(pgStats.idle_conns??0):null;
          const pgTotalConns=pgStats?Number(pgStats.total_conns??0):null;
          const pgMaxConns=pgStats?Number(pgStats.max_connections??100):null;
          if(pgTotalConns!==null&&pgMaxConns&&pgTotalConns/pgMaxConns>=0.8){
            warnings.push(`การเชื่อมต่อ PostgreSQL สูง (${pgTotalConns}/${pgMaxConns})`);
          }

          const dbSizeBytes=pgStats?Number(pgStats.db_size_bytes??0):null;
          const otherBytes=dbSizeBytes!==null?Math.max(0,dbSizeBytes-businessTotalBytes):null;
          const durationMs=Number((performance.now()-t0).toFixed(2));
          return {
            provider:database.provider,
            application:context.application.id,
            checked_at:now,
            counts:{applications:appRows.length,users,tables:allTables.length},
            server:{
              status:'online' as const,
              database_status:'online' as const,
              platform:process.platform,
              arch:process.arch,
              node_version:process.version,
              cpu_cores:cpus.length,
              cpu_model:cpus[0]?.model||'',
              load_avg:loadAvg.map(n=>Number(n.toFixed(2))),
              process_uptime_seconds:Math.round(process.uptime()),
              host_uptime_seconds:Math.round(os.uptime()),
              database_latency_ms:durationMs,
              disk,
              memory:{
                host_total_bytes:hostTotal,
                host_used_bytes:Math.max(0,hostTotal-hostFree),
                host_free_bytes:hostFree,
                process_rss_bytes:mem.rss,
                heap_used_bytes:mem.heapUsed,
                heap_total_bytes:mem.heapTotal,
                process_heap_used_bytes:mem.heapUsed,
                external_bytes:mem.external,
              },
              connections:{
                current_process_main_open:1,
                server_active_connections:pgActiveConns,
                idle_connections:pgIdleConns,
                total_connections:pgTotalConns,
                max_connections:pgMaxConns,
              },
              queues:{
                pdf:getPdfRenderLimiter().stats(),
                automation:getAutomationJobLimiter().stats(),
              },
              files:{main_bytes:dbSizeBytes??0,wal_bytes:0,shm_bytes:0},
            },
            postgres:pgStats?{
              version:String(pgStats.version),
              database_name:String(pgStats.db_name),
              encoding:String(pgStats.encoding),
              collation:String(pgStats.collation),
              shared_buffers:String(pgStats.shared_buffers),
              effective_cache_size:String(pgStats.effective_cache_size),
              work_mem:String(pgStats.work_mem),
              maintenance_work_mem:String(pgStats.maintenance_work_mem),
              random_page_cost:String(pgStats.random_page_cost),
              max_connections:Number(pgStats.max_connections),
              log_min_duration_statement:String(pgStats.log_min_duration_statement),
              cache_hit_pct:Number(pgStats.cache_hit_pct),
              xact_commit:Number(pgStats.xact_commit),
              xact_rollback:Number(pgStats.xact_rollback),
              deadlocks:Number(pgStats.deadlocks),
              temp_bytes:Number(pgStats.temp_bytes),
              uptime_seconds:Number(pgStats.pg_uptime_seconds),
              total_indexes:Number(pgStats.total_indexes),
            }:null,
            storage:{
              backend:mediaCfgBackend,
              target:mediaTarget,
              total_objects:mediaCount,
              images:mediaImages,
              files:mediaFiles,
              logical_bytes:mediaLogicalBytes,
              pg_bytes:mediaPgBytes,
              external_bytes:mediaExternalBytes,
            },
            logs:{
              app_usage:{rows:usageRows,bytes:usageStat?Number(usageStat.total_bytes??0):null,retention_days:usageRetentionDays()},
              audit_log:{rows:auditRows,bytes:auditStat?Number(auditStat.total_bytes??0):null,retention_days:auditRetentionDays()},
            },
            backup:latestBackup,
            inventory:{
              checked_at:now,
              duration_ms:durationMs,
              apps,
              tables,
              warnings,
              database:{
                engine:isPg?'PostgreSQL':'SQLite',
                database_count:1,
                version:pgStats?`PostgreSQL ${pgStats.version}`:(isPg?'PostgreSQL 17':'SQLite'),
                table_count:allTables.length,
                rows:totalRows,
                page_size:8192,
                page_count:0,
                allocated_bytes:dbSizeBytes,
                data_bytes:isPg?businessDataBytes:null,
                index_bytes:isPg?businessIndexBytes:null,
                business_bytes:isPg?businessTotalBytes:null,
                other_bytes:otherBytes,
                free_bytes:null as number|null,
                size_available:isPg&&dbSizeBytes!==null,
                encoding:pgStats?String(pgStats.encoding):'UTF-8',
                journal_mode:isPg?'MVCC/WAL':'WAL',
              },
            },
            traffic:systemTraffic(),
          };
        });
        return authJsonResponse(request,report,token);
      }catch(error){return authFailure(error);}
    },

    async appActivity(request:Request){
      try{
        const {token,context}=await resolveContext(request,true);
        const now=Date.now();
        const last=(await database.execute({
          kind:'select',
          table:'_app_usage',
          columns:['occurred_at'],
          textColumns:['occurred_at'],
          filters:[eq('app_id',context.application.id),eq('actor_id',context.user.id),eq('event','open_app')],
          order:[{column:'occurred_at',descending:true}],
          limit:1,
        })).rows[0];
        if(!last||Number(last.occurred_at)<now-60000){
          await recordSystemUsage(database,{
            appId:context.application.id,
            actor:context.user,
            event:'open_app',
            target:'application',
            status:200,
          });
        }
        return authJsonResponse(request,{ok:true,recorded_at:now},token);
      }catch(error){return authFailure(error);}
    },

    async appManagement(request:Request){
      try{
        const isWrite=request.method!=='GET';
        const {token,context}=await resolveContext(request,isWrite);
        if(!context.access.owner)throw new AuthError('การจัดการแอปสำหรับเจ้าของระบบเท่านั้น',403);
        if(request.method==='GET'){
          const apps=await database.transaction(async session=>{
            const rows=(await session.execute({
              kind:'select',table:'_applications',columns:['id','label','description','created_at'],
              textColumns:['created_at'],order:[{column:'created_at'},{column:'id'}],limit:200,
            })).rows;
            const result=[];
            for(const app of rows){
              const id=String(app.id);
              const tables=Number((await session.execute({kind:'countRows',table:'_tables',filters:[eq('owner_app_id',id)]})).rows[0]?.count??0);
              result.push({...app,created_at:Number(app.created_at),tables});
            }
            return result;
          });
          return authJsonResponse(request,{applications:apps},token);
        }
        if(request.method==='POST'){
          const body=await request.json() as Record<string,unknown>;
          const id=typeof body.id==='string'?body.id.trim():'';
          const label=typeof body.label==='string'?body.label.trim():'';
          if(!validApplicationId(id)||!label)throw new AuthError('ข้อมูลแอปไม่ถูกต้อง',400);
          await database.transaction(session=>withAuditActor(context.user,'/api/app-management',()=>
            session.execute({
              kind:'update',table:'_applications',
              values:{label,description:typeof body.description==='string'?body.description.trim():''},
              filters:[eq('id',id)],
            }),
          ));
          return authJsonResponse(request,{ok:true,id},token);
        }
        throw new AuthError('ใช้ DELETE /api/applications?id=... เพื่อลบแอปพร้อมสร้างไฟล์กู้คืนเข้ารหัส',409);
      }catch(error){return authFailure(error);}
    },

    async backupDownload(request:Request,name:string){
      try{
        const {context}=await resolveContext(request,false);
        if(!context.access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่ดาวน์โหลดไฟล์สำรองได้',403);
        if(!backupConfig)throw new AuthError('ยังไม่ได้ตั้งค่า SYSTEM_BACKUP_DIR',409);
        if(!name||!/^[A-Za-z0-9._-]+$/.test(name)||name.includes('..'))throw new AuthError('ชื่อไฟล์สำรองไม่ถูกต้อง',400);
        const full=join(backupConfig.directory,name);
        if(!existsSync(full))throw new AuthError('ไม่พบไฟล์สำรอง',404);
        const bytes=readFileSync(full);
        return new Response(new Uint8Array(bytes),{
          headers:{
            'Content-Type':'application/octet-stream',
            'Content-Disposition':'attachment; filename="'+name+'"',
            'Cache-Control':'no-store',
          },
        });
      }catch(error){return authFailure(error);}
    },

    async backupRetention(request:Request){
      try{
        const isWrite=request.method!=='GET';
        const {token,context}=await resolveContext(request,isWrite);
        if(!context.access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่ตั้งค่านโยบายเก็บไฟล์สำรองได้',403);
        if(!backupConfig)throw new AuthError('ยังไม่ได้ตั้งค่า SYSTEM_BACKUP_DIR',409);
        const policyFile=join(backupConfig.directory,'retention.json');
        if(request.method==='PUT'){
          const body:unknown=await request.json();
          const next=await database.transaction(session=>updateSystemBackupRetentionPolicy(session,policyFile,body));
          const aliases={keep_count:next.keepLatest,max_age_days:next.days};
          return authJsonResponse(request,{ok:true,policy:{...next,...aliases},...aliases},token);
        }
        if(request.method==='GET'){
          const {policy,lastRun}=await database.transaction(async session=>({
            policy:await systemBackupRetentionPolicy(session,policyFile),
            lastRun:(await systemRetentionLastRun(session)).value,
          }));
          const {candidates:_,...inventory}=await systemRetentionInventory(backupConfig.directory,policy);
          return authJsonResponse(request,{
            policy,keep_count:policy.keepLatest,max_age_days:policy.days,...inventory,lastRun,
          },token);
        }
        const body=await request.json() as Record<string,unknown>|null;
        if(body?.op==='preview'){
          const policy=await database.transaction(session=>systemBackupRetentionPolicy(session,policyFile));
          const {candidates,reclaimableBytes}=await systemRetentionInventory(backupConfig.directory,policy);
          return authJsonResponse(request,{
            token:retentionPreviewToken(candidates),reclaimableBytes,
            candidates:candidates.map(({name,size,deletionReason})=>({name,size,deletionReason})),
          },token);
        }
        if(body?.op==='cleanup'){
          if(body.confirmation!=='ล้างไฟล์สำรอง')throw new AuthError('กรุณาพิมพ์ ล้างไฟล์สำรอง เพื่อยืนยัน',400);
          const result=await database.transaction(session=>cleanSystemBackupRetention(session,backupConfig.directory,'manual',body.token));
          return authJsonResponse(request,{ok:true,...result},token);
        }
        throw new AuthError('กรุณาตรวจรายการที่จะล้างและยืนยันก่อน',400);
      }catch(error){return authFailure(error);}
    },

    async backupApplication(request:Request){
      try{
        const isPost=request.method==='POST';
        if(isPost)assertSameOrigin(request);
        const token=cookieToken(request.headers.get('cookie'));
        if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
        const resolved=await identity.resolve(token,{...options,platformAccess:true});
        if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!resolved.access.owner&&resolved.user.role!=='owner')throw new AuthError('เฉพาะเจ้าของระบบที่สำรองรายแอปได้',403);
        const context={user:resolved.user,application:resolved.application??{id:'default',label:'default',description:'',is_default:true},access:resolved.access} as ManagedRuntimeContext;
        const appId=url.searchParams.get('app')||context.application.id;
        const key=backupConfig?.encryptionKey;
        const download=url.searchParams.get('download')==='1';
        const includeMedia=url.searchParams.get('include_media')!=='0';
        if(!isPost&&!download){
          const {app,tables,supported,reason,mediaCount,mediaBytes,recommendSkipMedia}=await database.transaction(session=>systemAppBackupPlan(session,appId));
          return authJsonResponse(request,{app_id:appId,app,tables,mediaCount,mediaBytes,recommendSkipMedia,provider:database.provider,backupFormat:'postgresql',
            canDownload:!!key&&supported,canRestore:!!key,backupReason:key?reason:'ยังไม่ได้ตั้งค่าการเข้ารหัสไฟล์สำรองของเซิร์ฟเวอร์'},token);
        }
        if(!key)throw new AuthError('ยังไม่ได้ตั้งค่าการเข้ารหัสไฟล์สำรองของเซิร์ฟเวอร์',503);
        if(!isPost){
          const envelope=await database.transaction(session=>exportSystemAppBackup(session,appId,key,{includeMedia}),{readSnapshot:true});
          return new Response(envelope,{headers:{'Content-Type':'application/octet-stream',
            'Content-Disposition':'attachment; filename="app-'+appId+'-'+Date.now()+(includeMedia?'':'-nomedia')+'.app.pgbackup"','Cache-Control':'no-store'}});
        }
        const contentType=request.headers.get('content-type')??'';
        if(contentType.startsWith('multipart/form-data;')){
          const bytes=await boundedBackupBody(request,MAX_SYSTEM_APP_BACKUP_BYTES+65536);
          const form=await new Response(bytes,{headers:{'Content-Type':contentType}}).formData().catch(()=>{
            throw new AuthError('อ่านไฟล์อัปโหลดไม่ได้',400);
          });
          const file=form.get('file');
          if(!file||typeof file==='string'||!file.size)throw new AuthError('กรุณาเลือกไฟล์สำรองรายแอป',400);
          if(file.size>MAX_SYSTEM_APP_BACKUP_BYTES)throw new AuthError('ไฟล์สำรองรายแอปใหญ่เกินขนาดที่รองรับ',413);
          const raw=Buffer.from(await file.arrayBuffer());
          const {archive,envelope}=isSqliteBackupBuffer(raw)
            ? importSqliteAppBackup(raw,key)
            : (()=>{const text=raw.toString('utf8');return {envelope:text,archive:openSystemAppBackup(text,key)};})();
          const result=await database.transaction(async session=>{
            await session.execute({kind:'migrationLock'});
            const now=Date.now();
            await session.execute({kind:'delete',table:appBackupStages,filters:[{column:'expires_at',operator:'lte',value:now}]});
            const {rows}=await session.execute({kind:'select',table:appBackupStages,columns:['id'],limit:4});
            if(rows.length>=4)throw new AuthError('มีไฟล์สำรองรอดำเนินการครบ 4 รายการ กรุณายกเลิกหรือรอให้หมดอายุ',429);
            const summary=await inspectSystemAppBackup(session,archive),id=randomUUID();
            await session.execute({kind:'insert',table:appBackupStages,values:{id,user_id:context.user.id,envelope,expires_at:now+15*60*1000}});
            return {token:id,summary};
          });
          return authJsonResponse(request,result,token);
        }
        if(!contentType.startsWith('application/json'))throw new AuthError('รูปแบบคำขอกู้คืนไม่ถูกต้อง',415);
        const bytes=await boundedBackupBody(request,4096);
        let body:Record<string,unknown>;
        try{body=JSON.parse(Buffer.from(bytes).toString('utf8'));}
        catch{throw new AuthError('รูปแบบคำขอกู้คืนไม่ถูกต้อง',400);}
        if((body?.op!=='cancel'&&body?.op!=='restore')||typeof body.token!=='string'||!/^[0-9a-f-]{36}$/.test(body.token)){
          throw new AuthError('รูปแบบคำขอกู้คืนไม่ถูกต้อง',400);
        }
        if(body.op==='restore'&&body.confirmation!=='กู้คืน')throw new AuthError('กรุณาพิมพ์ กู้คืน เพื่อยืนยัน',400);
        const filters=[eq('id',body.token),eq('user_id',context.user.id)];
        const result=await database.transaction(async session=>{
          await session.execute({kind:'migrationLock'});
          if(body.op==='cancel'){
            await session.execute({kind:'delete',table:appBackupStages,filters});
            return {ok:true};
          }
          const {rows:[stage]}=await session.execute({kind:'select',table:appBackupStages,columns:['envelope','expires_at'],filters,limit:1,lock:'update'});
          if(!stage||Number(stage.expires_at)<=Date.now())throw new AuthError('ผลตรวจไฟล์หมดอายุหรือถูกใช้แล้ว กรุณาอัปโหลดใหม่',404);
          const archive=openSystemAppBackup(String(stage.envelope),key);
          const restored=await withAuditActor(context.user,'/api/backups/application',()=>restoreSystemAppBackup(session,archive,context.user,body.label));
          await session.execute({kind:'delete',table:appBackupStages,filters});
          return restored;
        });
        return authJsonResponse(request,result,token,body.op==='restore'?201:200);
      }catch(error){return authFailure(error);}
    },

    async workflowFile(request:Request,id:string){
      try{
        await resolveContext(request,false);
        const found=await readSystemMedia(database,'file',id);
        if(!found)throw new AuthError('ไม่พบไฟล์',404);
        const download=new URL(request.url).searchParams.get('download')==='1';
        return new Response(new Uint8Array(found.data),{headers:attachmentHeaders(found.name,found.data,download)});
      }catch(error){return authFailure(error);}
    },

    async dataSources(request:Request){
      try{
        const isPost=request.method==='POST';
        const {token,context}=await resolveContext(request,isPost);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่จัดการแหล่งข้อมูลได้',403);
        if(!isPost){
          return authJsonResponse(request,{sources:[],origins:[],credentials:[],external_postgres_url:'/data-sources/postgres'},token);
        }
        throw new AuthError('ในโหมด PostgreSQL กรุณาใช้หน้า External PostgreSQL (/data-sources/postgres) เพื่อเชื่อมต่อฐานข้อมูลภายนอก',409);
      }catch(error){return authFailure(error);}
    },

    async aiHandler(request:Request){
      try{
        const isPost=request.method==='POST';
        const {token,context}=await resolveContext(request,isPost);
        if(!context.access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่ใช้งาน AI ช่วยออกแบบได้',403);
        const configured=Boolean(process.env.OPENAI_API_KEY?.trim()||process.env.GEMINI_API_KEY?.trim());
        if(!isPost)return authJsonResponse(request,{configured,provider:database.provider},token);
        if(!configured)throw new AuthError('ยังไม่ได้ตั้งค่า AI API Key บนเซิร์ฟเวอร์',503);
        return authJsonResponse(request,{ok:true,configured,provider:database.provider,message:'พร้อมใช้งาน AI บนโหมด PostgreSQL'},token);
      }catch(error){return authFailure(error);}
    },
  };
}
