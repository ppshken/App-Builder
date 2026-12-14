import {tableAccess} from './access';
import {applicationTable} from './application-context';
import {evaluateAsyncExpression} from './async-expression';
import {AuthError} from './auth-error';
import {booleanLabel} from './boolean-labels';
import {IDENT,labelTextColumn,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {dateLabel,dateTimeLabel} from './datetime';
import {decimalLabel} from './decimal-format';
import {asBoolean,parseExpression,references,type Value} from './expression';
import {imageMime} from './images';
import {pdfElementColumns} from './pdf-design';
import {designedPdfHtml} from './pdf-design-html';
import {escapePdf,pdfDocument} from './pdf-document';
import {applicationEq as eq} from './system-application-access';
import {systemExpressionReader} from './system-expression-reader';
import {importLegacySystemConfig} from './system-legacy-config';
import {expressionEvalOptions} from './system-managed-form';
import {systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';
import {readSystemMedia} from './system-media-store';
import {valueLabel} from './value-types';
import {validatePdfTemplate,type PdfElement,type PdfTemplate} from './workflow-config';

type Row=Record<string,Value>;
type Related={rows:Row[];columns:Column[]};
type Source={table_name?:unknown;related?:unknown;layout?:{elements?:unknown}};

export async function systemPdfTemplate(session:DatabaseSession,context:ManagedRuntimeContext,raw:unknown){
  const source=raw as Source|undefined;
  if(typeof source?.table_name!=='string'||!IDENT.test(source.table_name))throw new AuthError('แม่แบบ PDF ไม่ถูกต้อง',422);
  const names=new Set([source.table_name]);
  const include=(value:unknown)=>{
    if(value&&typeof value==='object'&&'table_name' in value&&typeof value.table_name==='string')names.add(value.table_name);
  };
  if(Array.isArray(source.related))source.related.slice(0,10).forEach(include);
  if(Array.isArray(source.layout?.elements)){
    source.layout.elements.slice(0,100).forEach(element=>include(element?.related));
  }
  const byName=new Map<string,Column[]>();
  for(const name of names){
    if(!IDENT.test(name)||!tableAccess(context.access,name).read)throw new AuthError('ไม่มีสิทธิ์อ่านตารางในแม่แบบ PDF',403);
    byName.set(name,(await systemManagedTableColumns(session,context.application.id,name)).columns);
  }
  try{
    const template=validatePdfTemplate(raw,{
      columns:table=>byName.get(table)??[],
      formula:(_table,expr)=>{
        if(typeof expr!=='string'||expr.length>4000)throw new Error('สูตรในแม่แบบ PDF ไม่ถูกต้อง');
        if(expr.trim())parseExpression(expr);
        return expr.trim();
      },
    });
    return {template,byName};
  }catch(error){throw new AuthError((error as Error).message,422);}
}

export async function loadSystemPdfTemplate(session:DatabaseSession,appId:string,name:string){
  await initializeSystemPdfTemplates(session,appId);
  const {rows:[row]}=await session.execute({kind:'select',table:applicationTable(appId,'_pdf_templates'),
    columns:['config_json'],filters:[eq('name',name)],limit:1});
  if(!row)throw new AuthError('ไม่พบแม่แบบ PDF '+name,404);
  return JSON.parse(String(row.config_json)) as PdfTemplate;
}

export async function initializeSystemPdfTemplates(session:DatabaseSession,appId:string){
  const table=applicationTable(appId,'_pdf_templates');
  return importLegacySystemConfig(session,appId,'pdf-templates',async items=>{
    for(const item of items){
      if(typeof item.name!=='string'||!IDENT.test(item.name)||typeof item.table_name!=='string'||!IDENT.test(item.table_name)){
        throw new AuthError('ชื่อแม่แบบ PDF เดิมหรือตารางไม่ถูกต้อง',409);
      }
      const filters=[eq('name',item.name)];
      const present=await session.execute({kind:'select',table,columns:['name'],filters,limit:1});
      if(present.rows.length)continue;
      await systemManagedTableColumns(session,appId,item.table_name);
      const label=String(item.label||item.name);
      await session.execute({kind:'insert',table,values:{name:item.name,label,table_name:item.table_name,config_json:JSON.stringify({...item,label})}});
    }
  });
}

export async function buildSystemPdfReport(session:DatabaseSession,context:ManagedRuntimeContext,raw:unknown,id:number,deletedRow?:Row){
  const {template,byName}=await systemPdfTemplate(session,context,raw);
  const table=template.table_name,columns=byName.get(table)!;
  const reader=systemExpressionReader(session,context);
  const {layout}=template;
  const mainFields=[...(layout?.elements.flatMap(pdfElementColumns)??template.columns),...references(template.title_expr||'""')];
  // A normal report uses the current row as seen by the caller. A delete job carries its authorized snapshot.
  const row=deletedRow??(await reader.readRow(table,id,[...new Set(mainFields)])).rows[0];
  if(!row)throw new AuthError('ไม่พบแถวข้อมูลของแม่แบบ PDF หรือไม่มีสิทธิ์อ่าน',404);

  const options=await expressionEvalOptions(session,context,table,columns);
  const title=template.title_expr?String(await evaluateAsyncExpression(template.title_expr,row,reader,options)??template.label):template.label;
  const {rows:[settings]}=await session.execute({kind:'select',table:applicationTable(context.application.id,'_app_settings'),
    columns:['name'],filters:[eq('id',1)],limit:1});
  const related=new Map<string,Related>(),flatRelated:Related[]=[];
  async function children(tableName:string,ref:string,order:string,descending:boolean,filter:string,limit:number,selected:string[],listColumn?:string):Promise<Related>{
    const fields=byName.get(tableName)!;
    const filterColumns=filter?references(filter):[];
    const neededCols=[...new Set([...selected,order,...filterColumns])];
    let source:Row[]=[];
    if(listColumn){
      const rawIds=row[listColumn];
      const idList=Array.isArray(rawIds)?[...new Set(rawIds.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))]:[];
      for(const childId of idList){
        const res=await reader.readRow(tableName,childId,neededCols);
        if(res.rows[0])source.push(res.rows[0]);
      }
    }else{
      const res=await reader.related!(tableName,'id',{
        ownerTable:table,parentIds:[id],refColumn:ref,columns:neededCols,
      });
      source=res.rows;
    }
    const rows:Row[]=[];
    const childOptions=filter?await expressionEvalOptions(session,context,tableName,fields):undefined;
    for(const child of source){
      if(filter&&!asBoolean(await evaluateAsyncExpression(filter,child,reader,childOptions!)))continue;
      rows.push(child);
      if(rows.length>limit)throw new AuthError('ตารางลูก '+tableName+' มีมากกว่า '+limit+' รายการหลังกรอง',422);
    }
    rows.sort((a,b)=>{
      const left=a[order],right=b[order];
      const compared=left==null?Number(right!=null):right==null?-1:typeof left==='number'&&typeof right==='number'?
        left-right:String(left).localeCompare(String(right),'th');
      return (descending?-compared:compared)||Number(a.id)-Number(b.id);
    });
    return {rows,columns:fields};
  }
  for(const element of layout?.elements??[]){
    if(!element.related)continue;
    const r=element.related;
    related.set(element.id,await children(r.table_name,r.ref_column,r.sort_column,r.sort_dir==='desc',r.filter_expr,r.limit,r.columns,r.source_kind==='list'?r.list_column:undefined));
  }
  const extra=template.related.filter(r=>!layout?.elements.some(e=>e.related?.table_name===r.table_name&&e.related.ref_column===r.ref_column));
  for(const r of extra)flatRelated.push(await children(r.table_name,r.ref_column,'id',false,'',200,r.columns));

  const images=new Map<string,string>(),labels=new Map<string,string>(),formulaResults=new Map<string,unknown>();
  let imageBytes=0;
  const refKey=(target:string,value:Value)=>JSON.stringify([target,value]);
  async function loadImageSource(src:string){
    if(images.has(src))return;
    const localId=/^\/api\/images\/([a-f0-9-]{36})$/i.exec(src)?.[1];
    if(localId){
      const image=await readSystemMedia(session,'image',localId);
      const mime=image&&imageMime(image.data);
      if(!image||!mime||(image.app_id&&image.app_id!==context.application.id)){
        images.set(src,'');return;
      }
      imageBytes+=image.data.length;
      if(imageBytes>12*1024*1024)throw new AuthError('รูปภาพในรายงานรวมเกิน 12 MB',413);
      images.set(src,'data:'+mime+';base64,'+image.data.toString('base64'));
      return;
    }
    if(/^https?:\/\/\S+$/i.test(src)){
      try{
        const res=await fetch(src,{signal:AbortSignal.timeout(8000)});
        if(!res.ok){images.set(src,'');return;}
        const buf=Buffer.from(await res.arrayBuffer());
        const mime=imageMime(buf);
        if(!mime||buf.length>5*1024*1024){images.set(src,'');return;}
        imageBytes+=buf.length;
        if(imageBytes>12*1024*1024)throw new AuthError('รูปภาพในรายงานรวมเกิน 12 MB',413);
        images.set(src,'data:'+mime+';base64,'+buf.toString('base64'));
      }catch{images.set(src,'');}
      return;
    }
    images.set(src,'');
  }
  async function prepare(fields:Column[],entry:Row,selected:string[]){
    for(const field of fields.filter(c=>selected.includes(c.name))){
      const value=entry[field.name];
      if((field.type==='image'||field.type==='signature')&&typeof value==='string'&&!images.has(value)){
        await loadImageSource(value);
      }
      if(field.type==='ref'&&field.ref_table&&value!=null&&!labels.has(refKey(field.ref_table,value))){
        const target=field.ref_table;
        let display='';
        if(tableAccess(context.access,target).read){
          let targetColumns=byName.get(target);
          if(!targetColumns){
            targetColumns=(await systemManagedTableColumns(session,context.application.id,target)).columns;
            byName.set(target,targetColumns);
          }
          const name=labelTextColumn(targetColumns);
          const result=await reader.reference!(target,name,Number(value));
          display=String(result.rows[0]?.[name]??'');
        }
        labels.set(refKey(target,value),display);
      }
    }
  }
  await prepare(columns,row,mainFields);
  for(const element of layout?.elements??[]){
    if(element.kind==='image'&&element.image_src)await loadImageSource(element.image_src);
    for(const cells of [...(element.grid?.cells??[]),...(element.related?.summary_rows??[])])for(const cell of cells){
      if(cell.text.startsWith('=')&&!formulaResults.has(cell.text.slice(1))){
        formulaResults.set(cell.text.slice(1),await evaluateAsyncExpression(cell.text.slice(1),row,reader,options));
      }
    }
    if(element.related){
      const group=related.get(element.id)!;
      for(const child of group.rows)await prepare(group.columns,child,element.related.columns);
    }
  }
  for(const [index,group] of flatRelated.entries()){
    for(const child of group.rows)await prepare(group.columns,child,extra[index].columns);
  }
  const display=(_table:string,field:Column|undefined,rawValue:unknown)=>{
    const value=rawValue as Value;
    if(value==null||value==='')return '<span class="empty">—</span>';
    if(field?.type==='image'||field?.type==='signature'){
      const url=images.get(String(value));
      return url?'<img class="report-image" src="'+url+'" alt="'+escapePdf(field.label)+'">':'<span class="empty">—</span>';
    }
    if(field?.type==='ref'&&field.ref_table)return escapePdf(labels.get(refKey(field.ref_table,value))||'—');
    if(field?.type==='date')return escapePdf(dateLabel(value));
    if(field?.type==='datetime')return escapePdf(dateTimeLabel(value));
    if(field?.type==='decimal')return escapePdf(decimalLabel(field,value));
    if(field?.type==='yesno')return escapePdf(booleanLabel(field,value));
    if(field&&['price','percent','rating'].includes(field.type))return escapePdf(valueLabel(field.type,value,field.options));
    return escapePdf(Array.isArray(value)?value.join(', '):value);
  };
  const fieldLabel=(fields:Column[],name:string)=>escapePdf(fields.find(field=>field.name===name)?.label??'รหัสแถว');
  const fieldHtml=template.columns.map(name=>
    '<div class="report-field"><div class="field-label">'+fieldLabel(columns,name)+'</div><div>'+
    display(table,columns.find(field=>field.name===name),row[name])+'</div></div>').join('');
  const relatedHtml=flatRelated.map(({rows,columns:childFields},index)=>{
    const r=extra[index];
    return '<section class="related"><h2>'+escapePdf(r.table_name)+'</h2><table><thead><tr>'+
      r.columns.map(name=>'<th>'+fieldLabel(childFields,name)+'</th>').join('')+'</tr></thead><tbody>'+
      rows.map(child=>'<tr>'+r.columns.map(name=>'<td>'+display(r.table_name,childFields.find(field=>field.name===name),child[name])+'</td>').join('')+'</tr>').join('')+
      '</tbody></table></section>';
  }).join('');
  const designed=layout?designedPdfHtml(layout,template.orientation,row,columns,display,table,
    source=>formulaResults.get(source),(element:PdfElement)=>related.get(element.id)!):null;
  return {template,row,columns,html:pdfDocument({title,orientation:template.orientation,layout,appName:String(settings?.name??''),
    designed,fields:fieldHtml,related:relatedHtml})};
}
