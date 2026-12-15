import {tableAccess,type AppAccess} from './access';
import {traceAction} from './action-trace';
import {actionPermission,communicationUrl,safeActionUrl,type ActionConfig,type ActionKind} from './action-config';
import {appResourceUrl} from './pwa';
import {applicationTable} from './application-context';
import {AuthError} from './auth-error';
import {IDENT,normalizeValue,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {evaluateAsyncExpression,type AsyncExpressionReader} from './async-expression';
import {asBoolean,references,type Value} from './expression';
import {applicationEq as eq} from './system-application-access';
import {enqueueSystemManualWorkflow,simulateSystemWorkflow} from './system-automation-engine';
import {renderPdf} from './pdf-document';
import {buildSystemPdfReport,loadSystemPdfTemplate} from './system-pdf-report';
import {saveSystemFile} from './system-files-http';
import {systemExpressionReader} from './system-expression-reader';
import {deleteManagedTableRow} from './system-managed-delete';
import {expressionEvalOptions,insertManagedActionRow,prepareManagedActionInsert,updateManagedActionRow} from './system-managed-form';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';

export type SystemActionResult={ok:true;id?:string;deleted?:boolean;skipped?:boolean;url?:string;url_target?:'_blank'|'_self';copy_text?:string;job_id?:string;message?:string;previewOnly?:true;navigate?:{name:string;id?:number;initialValues?:Record<string,unknown>}};

type StoredAction={
  name:string;
  label:string;
  table_name:string;
  kind:ActionKind;
  condition_expr:string;
  values:Record<string,string>;
  config:ActionConfig;
};

const DATA_ACTION_KINDS=new Set(['set','add','copy','delete','add_to_table','execute_on_rows','call_webhook']);
const SUPPORTED_KINDS=new Set(['set','modal_input','add_to_table','execute_on_rows','export_pdf','copy_text','open_map','open_file','call_webhook','add','copy','delete','grouped','automation','open_url','call','sms','email','open_view','edit_form','new_form','open_detail']);

function canExecuteSystemAction(access:AppAccess,action:{name:string;table_name:string;kind:string}){
  const rights=tableAccess(access,action.table_name);
  return rights.read&&rights[actionPermission(action.kind)]&&(access.owner||access.builder||access.actions.includes(action.name));
}

async function loadAction(session:DatabaseSession,appId:string,name:string):Promise<StoredAction|null>{
  if(!IDENT.test(name))throw new AuthError('ชื่อ Action ไม่ถูกต้อง');
  const row=(await session.execute({
    kind:'select',table:applicationTable(appId,'_actions'),
    columns:['name','label','table_name','kind','condition_expr','values_json','config_json'],
    filters:[eq('name',name)],limit:1,
  })).rows[0];
  if(!row)return null;
  const table_name=String(row.table_name??''),kind=String(row.kind??'') as ActionKind;
  if(!IDENT.test(table_name))throw new AuthError('ตารางของ Action ไม่ถูกต้อง',409);
  let values:Record<string,string>={},config:ActionConfig={};
  try{
    const parsedValues:unknown=JSON.parse(String(row.values_json||'{}'));
    if(!parsedValues||typeof parsedValues!=='object'||Array.isArray(parsedValues))throw new Error();
    values=parsedValues as Record<string,string>;
    const parsedConfig:unknown=JSON.parse(String(row.config_json||'{}'));
    if(!parsedConfig||typeof parsedConfig!=='object'||Array.isArray(parsedConfig))throw new Error();
    config=parsedConfig as ActionConfig;
  }catch{throw new AuthError('การตั้งค่า Action ไม่ถูกต้อง',409);}
  return {name:String(row.name),label:String(row.label??row.name),table_name,kind,condition_expr:String(row.condition_expr||'TRUE'),values,config};
}

async function computeVirtualColumns(
  row:Record<string,Value>,
  columns:Column[],
  reader:AsyncExpressionReader,
  evalOptions:Awaited<ReturnType<typeof expressionEvalOptions>>,
){
  const virtuals=columns.filter(column=>column.is_virtual);
  if(!virtuals.length)return row;
  const computed:Record<string,Value>={...row};
  const visiting=new Set<string>(),done=new Set<string>();
  async function resolve(name:string):Promise<void>{
    if(done.has(name)||name==='id')return;
    if(visiting.has(name))throw new AuthError('สูตรคอลัมน์คำนวณอ้างอิงวนกัน',409);
    const column=virtuals.find(item=>item.name===name);
    if(!column)return;
    if(!column.virtual_expr?.trim())throw new AuthError('คอลัมน์คำนวณยังไม่มีสูตร',409);
    visiting.add(name);
    for(const dep of references(column.virtual_expr))await resolve(dep);
    const result=await evaluateAsyncExpression(column.virtual_expr,computed,reader,evalOptions);
    computed[name]=normalizeValue(column,result);
    visiting.delete(name);done.add(name);
  }
  for(const column of virtuals)await resolve(column.name);
  return computed;
}

async function evalFormula(
  source:string,
  row:Record<string,Value>,
  reader:AsyncExpressionReader,
  evalOptions:Awaited<ReturnType<typeof expressionEvalOptions>>,
  label:string,
  extra?:{referenceListTable?:string},
){
  try{return await evaluateAsyncExpression(source,row,reader,extra?{...evalOptions,...extra}:evalOptions);}
  catch(error){
    if(error instanceof AuthError)throw error;
    throw new AuthError('ประเมินสูตร '+label+' ไม่สำเร็จ กรุณาตรวจสูตร',422);
  }
}

export async function executeSystemAction(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  name:string,
  id:number,
  sliceName?:string|null,
  depth=0,
  simulate=false,
  workflowTarget?:{table:string;parent:boolean},
  inputValues?:Record<string,unknown>,
):Promise<SystemActionResult>{
  if(depth>2)throw new AuthError('Action ซ้อนกันลึกเกินไป (สูงสุด 2 ชั้น)',400);
  if(!Number.isSafeInteger(id)||id<1)throw new AuthError('กรุณาเลือกแถวข้อมูล');
  const action=await loadAction(session,context.application.id,name);
  if(!action)throw new AuthError('ไม่พบ Action',404);
  if(workflowTarget&&(action.table_name!==workflowTarget.table||!(workflowTarget.parent?action.kind==='set':DATA_ACTION_KINDS.has(action.kind)||action.kind==='grouped'))){
    throw new AuthError('Action ของ Automation ไม่ตรงกับตารางหรือชนิดที่กำหนด',409);
  }
  if(!SUPPORTED_KINDS.has(action.kind))throw new AuthError('Action ประเภทนี้ยังไม่รองรับในรุ่นทดสอบ',409);
  if(!canExecuteSystemAction(context.access,action))throw new AuthError('ไม่มีสิทธิ์ใช้งาน Action นี้',403);

  const table=action.table_name;
  const {columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);

  const lock=['set','modal_input','delete','grouped'].includes(action.kind)?'update':undefined;
  const raw=(await session.execute({
    kind:'select',table:'t_'+table,columns:['id',...physical.map(column=>column.name)],
    textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
    filters:[eq('id',id)],limit:1,lock,
  })).rows[0];
  if(!raw)throw new AuthError('ไม่พบแถวข้อมูล อาจถูกลบไปแล้ว',404);

  const {access,user}=context;
  const readRule=access.owner||access.builder?'':access.rowRules?.[table+':read'];
  if(readRule){
    const canSee=await systemRowPredicate(session,readRule,physical,user,access);
    if(!canSee(raw))throw new AuthError('ไม่พบแถวข้อมูล อาจถูกลบไปแล้ว',404);
  }
  const op=['copy','add','new_form','grouped'].includes(action.kind)?'read':actionPermission(action.kind);
  if(op==='update'||op==='delete'){
    const opRule=access.owner||access.builder?'':access.rowRules?.[table+':'+op];
    if(opRule){
      const canMutate=await systemRowPredicate(session,opRule,physical,user,access);
      if(!canMutate(raw))throw new AuthError('ไม่มีสิทธิ์ทำรายการกับแถวนี้ตามเงื่อนไขระดับแถว',403);
    }
  }

  const now=new Date();
  const reader=systemExpressionReader(session,context);
  const evalOptions=await expressionEvalOptions(session,context,table,columns,now);
  const baseRow:Record<string,Value>={id,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))};
  const row=await computeVirtualColumns(baseRow,columns,reader,evalOptions);

  if(sliceName){
    if(!IDENT.test(sliceName))throw new AuthError('ชื่อ Slice ไม่ถูกต้อง');
    const slice=(await session.execute({
      kind:'select',table:applicationTable(context.application.id,'_slices'),columns:['name','table_name','filter_expr'],
      filters:[eq('name',sliceName),eq('table_name',table)],limit:1,
    })).rows[0];
    if(!slice)throw new AuthError('ไม่พบ Slice ของตารางนี้ กรุณาเลือก Slice ใหม่',404);
    const inSlice=asBoolean(await evalFormula(String(slice.filter_expr||'TRUE'),row,reader,evalOptions,'Slice '+sliceName));
    if(!inSlice)throw new AuthError('แถวนี้ไม่อยู่ใน Slice ที่เปิดอยู่',403);
  }

  const passed=asBoolean(await evalFormula(action.condition_expr,row,reader,evalOptions,'เงื่อนไข Action '+action.label));
  if(simulate)traceAction({kind:'condition',label:action.label,formula:action.condition_expr,table,row_id:id,passed});
  if(!passed)throw new AuthError('แถวนี้ไม่ตรงเงื่อนไขของ Action กรุณาโหลดข้อมูลใหม่',409);

  const customToast=async(targetRow:Record<string,Value>=row):Promise<string|undefined>=>{
    const expr=typeof action.config.toast_message_expr==='string'?action.config.toast_message_expr.trim():'';
    if(!expr)return undefined;
    const val=await evalFormula(expr,targetRow,reader,evalOptions,'ข้อความแจ้งเตือนสำเร็จ');
    const txt=val==null?'':String(val).trim();
    return txt||undefined;
  };

  if(action.kind==='automation'){
    if(simulate){
      await simulateSystemWorkflow(session,context,action.config.automation_name||'',id,true);
      return {ok:true};
    }
    const jobId=await enqueueSystemManualWorkflow(session,context,action.config.automation_name||'',id);
    return {ok:true,job_id:jobId,message:(await customToast())||'เพิ่มงาน Automation ในคิวแล้ว'};
  }

  if(action.kind==='copy_text'){
    const value=await evalFormula(action.config.text_expr||'""',row,reader,evalOptions,'ข้อความที่จะคัดลอก');
    const text=value==null?'':String(value);
    return {ok:true,copy_text:text,message:(await customToast())||'คัดลอกข้อความแล้ว'};
  }

  if(action.kind==='open_map'){
    const value=await evalFormula(action.config.map_expr||'""',row,reader,evalOptions,'พิกัดหรือที่อยู่แผนที่');
    const q=String(value??'').trim();
    if(!q)throw new AuthError('ไม่พบข้อมูลพิกัดหรือที่อยู่สำหรับเปิดแผนที่',422);
    return {ok:true,url:`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`,url_target:'_blank'};
  }

  if(action.kind==='open_file'){
    const fileColName=typeof action.config.file_column==='string'?action.config.file_column.trim():'';
    const fileCol=columns.find(c=>c.name===fileColName&&c.type==='file');
    if(!fileCol)throw new AuthError('Action ยังไม่ได้เลือกคอลัมน์ชนิดไฟล์ที่ถูกต้อง',400);
    const rawVal=row[fileCol.name];
    const filePath=rawVal==null?'':String(rawVal).trim();
    if(!filePath)throw new AuthError(`แถวนี้ยังไม่มีไฟล์ในคอลัมน์ "${fileCol.label}"`,422);
    let url='';
    if(/^\/api\/(files|images)\/[a-zA-Z0-9-]+(?:[?#]|$)/.test(filePath)){
      url=appResourceUrl(filePath,context.application.id);
    }else{
      try{url=safeActionUrl(filePath);}
      catch(error){throw new AuthError((error as Error).message,422);}
    }
    return {ok:true,url,url_target:action.config.url_target==='_self'?'_self':'_blank',message:await customToast()};
  }

  if(action.kind==='export_pdf'){
    const tplName=typeof action.config.pdf_template==='string'?action.config.pdf_template.trim():'';
    if(!tplName)throw new AuthError('Action ยังไม่ได้เลือกแม่แบบ PDF',400);
    const template=await loadSystemPdfTemplate(session,context.application.id,tplName);
    if(template.table_name!==table)throw new AuthError('แม่แบบ PDF ต้องใช้ตารางเดียวกับ Action',422);
    const report=await buildSystemPdfReport(session,context,template,id);
    const rawName=action.config.pdf_filename_expr?.trim()
      ?String(await evalFormula(action.config.pdf_filename_expr,row,reader,evalOptions,'ชื่อไฟล์ PDF')??'')
      :'';
    const filename=(rawName.trim()||`${tplName}_${id}`).replace(/\.pdf$/i,'')+'.pdf';
    if(simulate)return {ok:true,message:'ตัวอย่าง: สร้างไฟล์ '+filename};
    const pdfBytes=await renderPdf(report.html,report.template.orientation);
    const saved=await saveSystemFile(session,filename,pdfBytes,{app_id:context.application.id,user_id:context.user.id,table});
    return {ok:true,url:saved.url,url_target:'_blank',message:(await customToast())||'สร้างไฟล์ PDF เรียบร้อยแล้ว'};
  }

  if(action.kind==='call_webhook'){
    const rawUrl=await evalFormula(action.config.webhook_url_expr||'""',row,reader,evalOptions,'URL Webhook');
    let targetUrl='';
    try{targetUrl=safeActionUrl(rawUrl);}catch(error){throw new AuthError((error as Error).message,422);}
    if(!/^https?:\/\//i.test(targetUrl))throw new AuthError('Webhook URL ต้องขึ้นต้นด้วย https:// หรือ http://',422);
    const method=(['GET','POST','PUT','PATCH'].includes(String(action.config.webhook_method||'POST'))?action.config.webhook_method:'POST') as string;
    const headers:Record<string,string>={'Content-Type':'application/json'};
    if(action.config.webhook_headers_json?.trim()){
      try{
        const parsed=JSON.parse(action.config.webhook_headers_json);
        if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)){
          for(const [k,v] of Object.entries(parsed))if(typeof v==='string')headers[k]=v;
        }
      }catch{throw new AuthError('Header ของ Webhook ไม่ถูกต้อง',422);}
    }
    let bodyStr:string|undefined;
    if(method!=='GET'){
      if(action.config.webhook_body_expr?.trim()){
        const bVal=await evalFormula(action.config.webhook_body_expr,row,reader,evalOptions,'เนื้อหา Webhook');
        bodyStr=typeof bVal==='string'?bVal:JSON.stringify(bVal??{});
      }else{
        bodyStr=JSON.stringify({action:action.name,table,id,row});
      }
    }
    if(simulate)return {ok:true,message:`ตัวอย่าง: ${method} ${targetUrl}`};
    try{
      const res=await fetch(targetUrl,{method,headers,body:bodyStr,signal:AbortSignal.timeout(15000)});
      if(!res.ok)throw new AuthError(`Webhook ตอบกลับรหัส ${res.status}`,502);
    }catch(error){
      if(error instanceof AuthError)throw error;
      throw new AuthError('เรียก Webhook ไม่สำเร็จ: '+(error as Error).message,502);
    }
    return {ok:true,message:(await customToast())||'เรียก Webhook สำเร็จ'};
  }

  if(action.kind==='add_to_table'){
    const targetTable=typeof action.config.target_table==='string'?action.config.target_table.trim():'';
    if(!IDENT.test(targetTable))throw new AuthError('ยังไม่ได้เลือกตารางปลายทาง',400);
    if(!tableAccess(access,targetTable).create)throw new AuthError('ไม่มีสิทธิ์เพิ่มข้อมูลในตารางปลายทาง',403);
    const {columns:tCols}=await systemManagedTableColumns(session,context.application.id,targetTable);
    const tPhys=tCols.filter(c=>!c.is_virtual);
    const body:Record<string,unknown>={};
    const tv=action.config.target_values&&typeof action.config.target_values==='object'&&!Array.isArray(action.config.target_values)?action.config.target_values:{};
    for(const [colName,expr] of Object.entries(tv)){
      if(typeof expr!=='string'||!expr.trim())continue;
      const column=tPhys.find(c=>c.name===colName);
      if(!column)throw new AuthError('ไม่พบคอลัมน์ปลายทาง: '+colName,400);
      const extra=column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:undefined;
      body[colName]=await evalFormula(expr,row,reader,evalOptions,column.label,extra);
    }
    if(simulate){
      const {values}=await prepareManagedActionInsert(session,context,targetTable,body);
      traceAction({kind:'mutation',label:action.label,table:targetTable,after:values,status:'planned'});
      return {ok:true,previewOnly:true};
    }
    const created=await insertManagedActionRow(session,context,targetTable,body);
    return {ok:true,id:created.id,message:(await customToast())||`เพิ่มข้อมูลลง ${targetTable} แล้ว`};
  }

  if(action.kind==='execute_on_rows'){
    const targetTable=typeof action.config.target_table==='string'?action.config.target_table.trim():'';
    const targetAction=typeof action.config.target_action==='string'?action.config.target_action.trim():'';
    if(!IDENT.test(targetTable)||!IDENT.test(targetAction))throw new AuthError('กรุณากำหนดตารางและ Action ปลายทาง',400);
    const rawIds=await evalFormula(action.config.target_rows_expr||'""',row,reader,evalOptions,'สูตรเลือกแถวปลายทาง');
    const list=Array.isArray(rawIds)?rawIds:rawIds==null||rawIds===''?[]:[rawIds];
    const ids=[...new Set(list.map(v=>Number(v)).filter(n=>Number.isSafeInteger(n)&&n>=1))].slice(0,200);
    let ran=0;
    for(const targetId of ids){
      await executeSystemAction(session,context,targetAction,targetId,null,depth+1,simulate);
      ran++;
    }
    return {ok:true,message:(await customToast())||`ทำรายการกับ ${ran} แถวเรียบร้อยแล้ว`};
  }

  if(action.kind==='modal_input'){
    const fields=Array.isArray(action.config.input_columns)?action.config.input_columns:[];
    if(!fields.length)throw new AuthError('Action Modal Input ยังไม่ได้กำหนดคอลัมน์',400);
    const supplied=inputValues||{};
    const updates:Record<string,unknown>={};
    const candidate:Record<string,Value>={...baseRow};
    for(const f of fields){
      const column=physical.find(item=>item.name===f.column);
      if(!column)throw new AuthError('ไม่พบคอลัมน์ใน Modal: '+f.column,400);
      const val=Object.hasOwn(supplied,f.column)?supplied[f.column]:baseRow[f.column];
      const empty=val===null||val===undefined||val===''||(Array.isArray(val)&&!val.length);
      if(f.required&&empty)throw new AuthError(`กรุณากรอก "${column.label}"`,422);
      updates[f.column]=val;
      try{candidate[f.column]=normalizeValue(column,val);}
      catch{throw new AuthError('ค่าไม่ถูกต้องสำหรับ '+column.label,422);}
    }
    for(const [columnName,expr] of Object.entries(action.values)){
      const column=physical.find(item=>item.name===columnName);
      if(!column)throw new AuthError('Action อ้างอิงคอลัมน์ที่แก้ไขไม่ได้ กรุณาแก้การตั้งค่า Action');
      const inputRow=await computeVirtualColumns(candidate,columns,reader,evalOptions);
      const extra=column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:undefined;
      const evaluated=await evalFormula(expr,inputRow,reader,evalOptions,column.label,extra);
      updates[columnName]=evaluated;
      try{candidate[columnName]=normalizeValue(column,evaluated);}
      catch{throw new AuthError('ค่าไม่ถูกต้องสำหรับ '+column.label,422);}
    }
    if(!simulate)await updateManagedActionRow(session,context,table,id,updates);
    return {ok:true,id:String(id),message:await customToast(candidate)};
  }

  if(action.kind==='grouped'){
    const names=action.config.actions;
    if(!Array.isArray(names)||!names.length||names.length>10||new Set(names).size!==names.length){
      throw new AuthError('เลือก Action ไม่ซ้ำกัน 1–10 รายการ',400);
    }
    let lastKind:ActionKind|undefined;
    for(let index=0;index<names.length;index++){
      const childName=names[index];
      if(typeof childName!=='string'||childName===action.name)throw new AuthError('Action ย่อยไม่ถูกต้อง',400);
      const child=await loadAction(session,context.application.id,childName);
      if(!child||child.table_name!==table||!DATA_ACTION_KINDS.has(child.kind)||(child.kind==='delete'&&index!==names.length-1)){
        throw new AuthError('Action ย่อยต้องเป็นการเปลี่ยน/เพิ่ม/คัดลอกข้อมูลในตารางเดียวกัน และลบได้เฉพาะขั้นตอนสุดท้าย',400);
      }
      if(!canExecuteSystemAction(access,child))throw new AuthError('ไม่มีสิทธิ์ใช้งาน Action ย่อย '+child.label,403);
      const result=await executeSystemAction(session,context,child.name,id,sliceName,depth+1,simulate);
      if(result.previewOnly){
        for(const remaining of names.slice(index+1))traceAction({kind:'action',label:remaining,status:'unknown',after:'ต้องรอผลการเพิ่มแถวก่อน'});
        return result;
      }
      lastKind=child.kind;
    }
    return {ok:true,deleted:lastKind==='delete',message:await customToast()};
  }

  if(action.kind==='open_view'||action.kind==='edit_form'||action.kind==='new_form'||action.kind==='open_detail'){
    const viewName=typeof action.config.view_name==='string'?action.config.view_name.trim():'';
    if(!viewName)throw new AuthError('Action ยังไม่ได้เลือก View ปลายทาง',400);
    if(action.kind==='open_view')return {ok:true,navigate:{name:viewName}};
    if(action.kind==='edit_form')return {ok:true,navigate:{name:viewName,id}};
    if(action.kind==='open_detail'){
      let targetId=id;
      if(action.config.row_expr?.trim()){
        const v=await evalFormula(action.config.row_expr,row,reader,evalOptions,'แถวปลายทางของ Action '+action.label);
        const n=Number(v);
        if(Number.isSafeInteger(n)&&n>=1)targetId=n;
      }
      return {ok:true,navigate:{name:viewName,id:targetId}};
    }
    const initialValues:Record<string,unknown>={};
    const rawInit=action.config.initial_values&&typeof action.config.initial_values==='object'&&!Array.isArray(action.config.initial_values)?action.config.initial_values as Record<string,string>:{};
    for(const [k,expr] of Object.entries(rawInit)){
      if(typeof expr==='string'&&expr.trim()){
        initialValues[k]=await evalFormula(expr,row,reader,evalOptions,'ค่าเริ่มต้น '+k);
      }
    }
    return {ok:true,navigate:{name:viewName,initialValues}};
  }

  if(action.kind==='call'||action.kind==='sms'||action.kind==='email'){
    const value=await evalFormula(action.config.url_expr||'""',row,reader,evalOptions,'ลิงก์ของ Action '+action.label);
    try{return {ok:true,url:communicationUrl(action.kind,value)};}
    catch(error){throw new AuthError((error as Error).message,422);}
  }
  if(action.kind==='open_url'){
    const value=await evalFormula(action.config.url_expr||'""',row,reader,evalOptions,'URL ของ Action '+action.label);
    try{return {ok:true,url:safeActionUrl(value),url_target:action.config.url_target==='_self'?'_self':'_blank'};}
    catch(error){throw new AuthError((error as Error).message,422);}
  }

  if(action.kind==='delete'){
    const deletion=await deleteManagedTableRow(session,context,table,id,{execute:true});
    if(simulate)traceAction({kind:'mutation',label:action.label,table,row_id:id,before:baseRow,after:{deleted:true,child_count:deletion.childCount}});
    return {ok:true,deleted:true,message:await customToast()};
  }

  if(action.kind==='copy'||action.kind==='add'){
    const body:Record<string,unknown>=action.kind==='copy'
      ?Object.fromEntries(physical.filter(column=>column.is_editable!==false&&column.is_editable!==0&&!column.is_key&&!column.is_unique).map(column=>[column.name,baseRow[column.name]]))
      :{};
    for(const [columnName,expr] of Object.entries(action.values)){
      const column=physical.find(item=>item.name===columnName);
      if(!column)throw new AuthError('Action อ้างอิงคอลัมน์ที่แก้ไขไม่ได้ กรุณาแก้การตั้งค่า Action');
      const extra=column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:undefined;
      body[columnName]=await evalFormula(expr,row,reader,evalOptions,column.label,extra);
    }
    if(simulate){
      const {values}=await prepareManagedActionInsert(session,context,table,body);
      traceAction({kind:'mutation',label:action.label,table,after:values,status:'planned'});
      return {ok:true,previewOnly:true};
    }
    const created=await insertManagedActionRow(session,context,table,body);
    return {ok:true,id:created.id,message:await customToast()};
  }

  // kind === 'set'
  const updates:Record<string,unknown>={};
  const candidate:Record<string,Value>={...baseRow};
  for(const [columnName,expr] of Object.entries(action.values)){
    const column=physical.find(item=>item.name===columnName);
    if(!column)throw new AuthError('Action อ้างอิงคอลัมน์ที่แก้ไขไม่ได้ กรุณาแก้การตั้งค่า Action');
    const inputRow=action.config.value_mode==='sequential'?await computeVirtualColumns(candidate,columns,reader,evalOptions):row;
    const extra=column.type==='list'&&column.ref_table?{referenceListTable:column.ref_table}:undefined;
    const evaluated=await evalFormula(expr,inputRow,reader,evalOptions,column.label,extra);
    const tracedInput=simulate?{...inputRow}:undefined;
    updates[columnName]=evaluated;
    try{candidate[columnName]=normalizeValue(column,evaluated);}
    catch{throw new AuthError('ค่าไม่ถูกต้องสำหรับ '+column.label,422);}
    if(tracedInput)traceAction({kind:'column',label:column.label,table,row_id:id,column:columnName,formula:expr,before:tracedInput[columnName],after:candidate[columnName],input:tracedInput,status:action.config.value_mode||'snapshot'});
  }
  await updateManagedActionRow(session,context,table,id,updates);
  return {ok:true,id:String(id),message:await customToast(candidate)};
}

export async function runFormSavedSystemAction(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  table:string,
  id:number,
  formViewName:string|null|undefined,
):Promise<SystemActionResult|undefined>{
  if(!formViewName||!IDENT.test(formViewName))return undefined;
  const viewRow=(await session.execute({
    kind:'select',
    table:applicationTable(context.application.id,'_views'),
    columns:['name','table_name','kind','display_json'],
    filters:[eq('name',formViewName)],
    limit:1,
  })).rows[0];
  if(!viewRow||String(viewRow.table_name)!==table||String(viewRow.kind)!=='form')return undefined;
  let actionName='';
  try{
    const display=JSON.parse(String(viewRow.display_json||'{}')) as Record<string,unknown>;
    actionName=typeof display.form_saved_action==='string'?display.form_saved_action.trim():'';
  }catch{return undefined;}
  if(!actionName||!IDENT.test(actionName))return undefined;
  const action=await loadAction(session,context.application.id,actionName);
  if(!action||action.table_name!==table)return undefined;
  if(!canExecuteSystemAction(context.access,action))return {ok:true,skipped:true};

  const {columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  const raw=(await session.execute({
    kind:'select',
    table:'t_'+table,
    columns:['id',...physical.map(column=>column.name)],
    textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
    filters:[eq('id',id)],
    limit:1,
  })).rows[0];
  if(!raw)return undefined;

  const now=new Date();
  const reader=systemExpressionReader(session,context);
  const evalOptions=await expressionEvalOptions(session,context,table,columns,now);
  const baseRow:Record<string,Value>={id,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))};
  const row=await computeVirtualColumns(baseRow,columns,reader,evalOptions);
  const passed=asBoolean(await evalFormula(action.condition_expr,row,reader,evalOptions,'เงื่อนไข Action '+action.label));
  if(!passed)return {ok:true,skipped:true};
  return executeSystemAction(session,context,actionName,id);
}
