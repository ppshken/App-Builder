import ExcelJS from 'exceljs';
import {tableAccess} from './access';
import {evaluateAsyncExpression} from './async-expression';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import {IDENT,labelTextColumn,normalizeValue,type Column} from './columns';
import type {DatabaseSession,DatabaseValue,UniversalDatabase} from './database-core';
import {matchesFilters,parseFilters} from './data-filters';
import type {Value} from './expression';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {recordSystemWorkflowEvent} from './system-automation-engine';
import {systemExpressionReader} from './system-expression-reader';
import {expressionEvalOptions} from './system-managed-form';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import {SystemRequestIdentity} from './system-request-identity';

const MAX_EXCEL_BYTES=10*1024*1024;
const MAX_IMPORT_ROWS=5000;
const MAX_EXPORT_ROWS=10000;

async function buildRefLabelMap(session:DatabaseSession,context:ManagedRuntimeContext,cols:Column[]){
  const refTables=[...new Set(cols.filter(c=>c.type==='ref'&&c.ref_table).map(c=>c.ref_table!))];
  const map=new Map<string,Map<string,string>>();
  for(const rt of refTables){
    if(!tableAccess(context.access,rt).read)continue;
    const {columns:refCols}=await systemManagedTableColumns(session,context.application.id,rt);
    const labelColName=labelTextColumn(refCols);
    const labelCol=labelColName?refCols.find(c=>c.name===labelColName&&!c.is_virtual):undefined;
    const selectCols=labelCol?['id',labelCol.name]:['id'];
    const entries=new Map<string,string>();
    for(let off=0;off<MAX_EXPORT_ROWS;off+=1000){
      const batch=(await session.execute({
        kind:'select',table:'t_'+rt,columns:selectCols,textColumns:['id'],order:[{column:'id'}],limit:1000,offset:off,
      })).rows;
      for(const r of batch){
        const idStr=String(r.id);
        const text=labelCol&&r[labelCol.name]!=null&&String(r[labelCol.name]).trim()?String(r[labelCol.name]):`#${idStr}`;
        entries.set(idStr,text);
      }
      if(batch.length<1000)break;
    }
    map.set(rt,entries);
  }
  return map;
}

function cellToPrimitive(value:unknown):unknown{
  if(value==null)return null;
  if(typeof value==='object'){
    if(value instanceof Date)return value.toISOString().slice(0,10);
    const obj=value as Record<string,unknown>;
    if(Object.hasOwn(obj,'result'))return obj.result??null;
    if(Object.hasOwn(obj,'text'))return String(obj.text??'');
    if(Array.isArray(obj.richText))return (obj.richText as {text?:string}[]).map(p=>p.text??'').join('');
    return String(value);
  }
  return value;
}

export function createSystemExcelHttp(database:UniversalDatabase){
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
    async exportWorkbook(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {url,context}=await resolveContext(request,false);
        const templateOnly=url.searchParams.get('template')==='1';
        const refMode=url.searchParams.get('references')||'ids';
        const searchQ=(url.searchParams.get('q')||'').trim().toLowerCase();
        const rawFilters=url.searchParams.get('filters');
        const rights=tableAccess(context.access,table);
        if(!rights.read||(!templateOnly&&!rights.export))throw new AuthError('ไม่มีสิทธิ์ส่งออกข้อมูลของตารางนี้',403);

        const {columns,rows,refLabels}=await database.transaction(async session=>{
          const {columns:allCols}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=allCols.filter(c=>!c.is_virtual);
          const requested=url.searchParams.get('columns')?.split(',').map(s=>s.trim()).filter(Boolean);
          const selected=requested?.length
            ?requested.map(name=>allCols.find(c=>c.name===name)).filter((c):c is Column=>!!c)
            :(templateOnly?physical:allCols);
          if(templateOnly)return {columns:selected,rows:[] as Record<string,unknown>[],refLabels:new Map<string,Map<string,string>>()};

          const filters=rawFilters?parseFilters(rawFilters,allCols):[];
          const rawRows:Record<string,unknown>[]=[];
          for(let off=0;off<MAX_EXPORT_ROWS;off+=1000){
            const batch=(await session.execute({
              kind:'select',table:'t_'+table,
              columns:['id',...physical.map(c=>c.name)],
              textColumns:['id',...physical.filter(c=>['ref','user'].includes(c.type)).map(c=>c.name)],
              order:[{column:'id'}],limit:1000,offset:off,
            })).rows;
            rawRows.push(...batch);
            if(batch.length<1000)break;
          }
          const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
          const allowed=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):null;
          const visible=allowed?rawRows.filter(allowed):rawRows;
          const virtuals=selected.filter(c=>c.is_virtual&&c.virtual_expr?.trim());
          const reader=virtuals.length?systemExpressionReader(session,context):null;
          const evalOpts=virtuals.length?await expressionEvalOptions(session,context,table,allCols):null;
          const refLabelMap=refMode!=='ids'?await buildRefLabelMap(session,context,selected):new Map<string,Map<string,string>>();

          const out:Record<string,unknown>[]=[];
          for(const raw of visible){
            const row:Record<string,Value>={
              id:Number(raw.id),
              ...Object.fromEntries(physical.map(c=>[c.name,normalizeValue(c,raw[c.name])])),
            };
            if(virtuals.length&&reader&&evalOpts){
              for(const vc of virtuals){
                try{row[vc.name]=await evaluateAsyncExpression(vc.virtual_expr!,row,reader,evalOpts);}
                catch{row[vc.name]=null;}
              }
            }
            if(filters.length&&!matchesFilters(row,filters,allCols))continue;
            if(searchQ&&!Object.values(row).some(v=>v!=null&&String(v).toLowerCase().includes(searchQ)))continue;
            out.push(row);
          }
          return {columns:selected,rows:out,refLabels:refLabelMap};
        });

        const wb=new ExcelJS.Workbook();
        const ws=wb.addWorksheet(table.slice(0,31));
        const sheetCols:{header:string;key:string;width:number}[]=[];
        if(!templateOnly)sheetCols.push({header:refMode==='labels'?'ID':'id',key:'id',width:10});
        for(const col of columns){
          if(refMode==='labels'){
            sheetCols.push({header:col.label||col.name,key:col.name,width:18});
          }else if(refMode==='both'&&col.type==='ref'&&col.ref_table){
            sheetCols.push({header:col.name,key:col.name,width:14});
            sheetCols.push({header:(col.label||col.name)+' (ชื่อ)',key:col.name+'__label',width:22});
          }else{
            sheetCols.push({header:templateOnly||refMode==='ids'?col.name:(col.label||col.name),key:col.name,width:18});
          }
        }
        ws.columns=sheetCols;
        for(const row of rows){
          const record:Record<string,unknown>={id:row.id};
          for(const col of columns){
            const val=row[col.name];
            if(col.type==='ref'&&col.ref_table&&refMode!=='ids'){
              const labelText=val!=null?refLabels.get(col.ref_table)?.get(String(val))??String(val):'';
              if(refMode==='labels'){
                record[col.name]=labelText;
              }else{
                record[col.name]=val??'';
                record[col.name+'__label']=labelText;
              }
            }else{
              record[col.name]=Array.isArray(val)?val.join(', '):(val??'');
            }
          }
          ws.addRow(record);
        }
        const buffer=Buffer.from(await wb.xlsx.writeBuffer());
        return new Response(new Uint8Array(buffer),{
          headers:{
            'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition':'attachment; filename="'+table+'.xlsx"',
            'X-Exported-Rows':String(rows.length),
          },
        });
      }catch(error){return authFailure(error);}
    },

    async importWorkbook(request:Request,table:string){
      try{
        if(!IDENT.test(table))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
        const {token,context}=await resolveContext(request,true);
        const rights=tableAccess(context.access,table);
        const contentLen=Number(request.headers.get('content-length')||0);
        if(contentLen>MAX_EXCEL_BYTES+262144)throw new AuthError('ไฟล์ Excel ต้องไม่เกิน 10 MB',413);

        const form=await request.formData();
        const file=form.get('file');
        if(!file||typeof file==='string'||!file.name.toLowerCase().endsWith('.xlsx')){
          throw new AuthError('เลือกไฟล์ Excel .xlsx',400);
        }
        if(file.size>MAX_EXCEL_BYTES)throw new AuthError('ไฟล์ Excel ต้องไม่เกิน 10 MB',413);
        const mode=String(form.get('mode')||'append')==='update'?'update':'append';
        if(!rights.read||(mode==='append'&&!rights.create)||(mode==='update'&&!rights.update)){
          throw new AuthError('ไม่มีสิทธิ์นำเข้าข้อมูลของตารางนี้',403);
        }
        const sheetName=String(form.get('sheet')||'');
        const commit=form.get('phase')==='commit';

        const wb=new ExcelJS.Workbook();
        const buf=Buffer.from(await file.arrayBuffer());
        await wb.xlsx.load(buf as unknown as ArrayBuffer);
        const sheets=wb.worksheets.map(s=>s.name);
        const ws=sheetName?wb.getWorksheet(sheetName):wb.worksheets[0];
        if(!ws)throw new AuthError('ไม่พบชีตในไฟล์ Excel',400);
        const activeSheet=ws.name;

        const headerRow=ws.getRow(1);
        const headers:string[]=[];
        headerRow.eachCell((cell,colNum)=>{
          headers[colNum-1]=String(cellToPrimitive(cell.value)??'').trim();
        });
        if(!headers.some(Boolean))throw new AuthError('ไม่พบหัวคอลัมน์ในแถวที่ 1',400);

        const rawRows:Record<string,unknown>[]=[];
        for(let r=2;r<=ws.rowCount;r++){
          const row=ws.getRow(r);
          const item:Record<string,unknown>={};
          let nonEmpty=false;
          for(let c=0;c<headers.length;c++){
            const h=headers[c];
            if(!h)continue;
            const v=cellToPrimitive(row.getCell(c+1).value);
            if(v!=null&&String(v).trim()!=='')nonEmpty=true;
            item[h]=v;
          }
          if(nonEmpty){
            rawRows.push(item);
            if(rawRows.length>MAX_IMPORT_ROWS)throw new AuthError('นำเข้าได้ไม่เกิน 5,000 แถวต่อครั้ง',400);
          }
        }

        const report=await database.transaction(async session=>{
          const {columns}=await systemManagedTableColumns(session,context.application.id,table);
          const physical=columns.filter(c=>!c.is_virtual);
          const headerToCol=new Map<string,Column>();
          for(const col of physical){
            headerToCol.set(col.name.toLowerCase(),col);
            if(col.label)headerToCol.set(col.label.trim().toLowerCase(),col);
          }
          const matchedCols=physical.filter(col=>headers.some(h=>h&&headerToCol.get(h.toLowerCase())?.name===col.name));
          const displayCols=matchedCols.length?matchedCols:physical;

          const errors:{row:number;column:string;message:string}[]=[];
          const prepared:{id?:number;values:Record<string,DatabaseValue>}[]=[];
          const reader=systemExpressionReader(session,context);
          const evalOpts=await expressionEvalOptions(session,context,table,columns);

          for(const [idx,raw] of rawRows.entries()){
            const excelRowNum=idx+2;
            const values:Record<string,DatabaseValue>={};
            let rowId:number|undefined;
            if(mode==='update'){
              const rawId=raw.id??raw.ID??raw.Id;
              const numId=Number(rawId);
              if(!Number.isSafeInteger(numId)||numId<1){
                errors.push({row:excelRowNum,column:'id',message:'โหมดแก้ไขต้องระบุคอลัมน์ id เป็นจำนวนเต็มบวก'});
              }else{
                const exists=(await session.execute({kind:'select',table:'t_'+table,columns:['id'],filters:[eq('id',numId)],limit:1})).rows[0];
                if(!exists)errors.push({row:excelRowNum,column:'id',message:`ไม่พบแถว id=${numId} ในตาราง`});
                else rowId=numId;
              }
            }
            for(const col of physical){
              let inputVal:unknown=undefined;
              let hasCol=false;
              for(const [h,v] of Object.entries(raw)){
                if(headerToCol.get(h.toLowerCase())?.name===col.name){inputVal=v;hasCol=true;break;}
              }
              if(mode==='update'&&!hasCol)continue;
              if(mode==='append'&&(inputVal===undefined||inputVal===null||inputVal==='')&&col.default_expr?.trim()){
                inputVal=await evaluateAsyncExpression(col.default_expr,values as Record<string,Value>,reader,evalOpts);
              }
              try{
                const norm=normalizeValue(col,inputVal??null);
                if(col.required&&(norm===null||norm==='')){
                  errors.push({row:excelRowNum,column:col.name,message:'กรุณากรอก '+col.label});
                }else if(col.type==='enum'&&norm!=null&&norm!==''&&col.options?.trim()){
                  const opts=col.options.split(',').map(s=>s.trim()).filter(Boolean);
                  if(opts.length&&!opts.includes(String(norm))){
                    errors.push({row:excelRowNum,column:col.name,message:`ค่า "${norm}" ไม่อยู่ในตัวเลือกของ ${col.label}`});
                  }
                }
                values[col.name]=Array.isArray(norm)?JSON.stringify(norm):(norm as DatabaseValue);
              }catch(err){
                errors.push({row:excelRowNum,column:col.name,message:err instanceof Error?err.message:'ค่าไม่ถูกต้อง'});
              }
            }
            prepared.push({id:rowId,values});
          }

          const valid=errors.length===0&&rawRows.length>0;
          if(rawRows.length===0)errors.push({row:1,column:'',message:'ไม่พบแถวข้อมูลในชีตที่เลือก'});
          const reportCols=[...(mode==='update'?[{name:'id',label:'ID'}]:[]),...displayCols.map(c=>({name:c.name,label:c.label}))];
          const samples=prepared.slice(0,10).map(p=>({...p.values,...(p.id!==undefined?{id:p.id}:{})}));
          if(!commit||!valid){
            return {
              valid,committed:false,sheet:activeSheet,sheets,total:rawRows.length,
              created:0,updated:0,imported:0,
              columns:reportCols,samples,issues:errors.slice(0,100),errors:errors.slice(0,100),preview:samples,
            };
          }

          let created=0,updated=0;
          await withAuditActor(context.user,'/api/excel/'+table,async()=>{
            for(const item of prepared){
              if(mode==='update'&&item.id!==undefined){
                if(Object.keys(item.values).length){
                  await session.execute({kind:'update',table:'t_'+table,values:item.values,filters:[eq('id',item.id)]});
                }
                await recordSystemWorkflowEvent(session,context,table,'update',{id:item.id,...item.values});
                updated++;
              }else{
                const inserted=await session.execute({kind:'insert',table:'t_'+table,values:item.values,returning:['id']});
                const id=Number(inserted.rows[0]?.id);
                await recordSystemWorkflowEvent(session,context,table,'create',{id,...item.values});
                created++;
              }
            }
          });
          return {
            valid:true,committed:true,sheet:activeSheet,sheets,total:rawRows.length,
            created,updated,imported:created+updated,
            columns:reportCols,samples,issues:[],errors:[],
          };
        });

        return authJsonResponse(request,report,token);
      }catch(error){return authFailure(error);}
    },
  };
}
