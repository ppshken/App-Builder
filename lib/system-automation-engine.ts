import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {tableAccess} from './access';
import {traceAction} from './action-trace';
import {applicationTable} from './application-context';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {IDENT,normalizeValue,type Column} from './columns';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {evaluateAsyncExpression,type AsyncExpressionReader} from './async-expression';
import {asBoolean,references,type Value} from './expression';
import {renderPdf} from './pdf-document';
import {getAutomationJobLimiter} from './concurrency-limiter';
import type {PushTransport} from './push-notifications';
import {SystemAccountRepository} from './system-account-repository';
import {applicationEq as eq} from './system-application-access';
import {systemApplicationScope} from './system-application-scope';
import {SystemAuthorization} from './system-authorization';
import {systemExpressionReader} from './system-expression-reader';
import {saveSystemFile} from './system-files-http';
import {expressionEvalOptions,loadNormalizedRow,updateManagedActionRow} from './system-managed-form';
import {systemManagedTableColumns,systemRowPredicate,type ManagedRuntimeContext} from './system-managed-runtime';
import {buildSystemPdfReport,loadSystemPdfTemplate} from './system-pdf-report';
import {deliverSystemPush} from './system-push-delivery';
import {parseNotifyTargets,sendChannelNotification} from './notification-channels';
import {dispatchInAppNotification} from './in-app-notifications';
import {systemViewExpressions} from './system-view-expressions';
import {executeSystemAction} from './system-action-engine';
import {webhookUrl,type Workflow,type WorkflowStep} from './workflow-config';

const suppression=new AsyncLocalStorage<boolean>();
export function withoutSystemWorkflows<T>(work:()=>Promise<T>):Promise<T>{return suppression.run(true,work);}
export function systemWorkflowSuppressed(){return !!suppression.getStore();}

export type SystemAutomationJob={
  id:string;
  automation_name:string;
  label:string;
  table_name:string;
  row_id:number;
  actor_id:number;
  event:string;
  status:string;
  next_step:number;
  attempts:number;
  config_json:string;
  row_json:string;
  outputs_json:string;
  error:string;
};

type JobOutput={step:number;kind:string;message:string;status?:number;file_url?:string;recipients?:number;
  delivery?:{sent:number;skipped:number;expired:number;failed:number;unknown:number}};
export type SystemPushDelivery={appId:string;recipients:{id:number;email:string}[];title:string;body:string;viewName:string;tableName:string;rowId:number;url:string};
export type SystemAutomationRunOptions={
  fetchFn?:typeof fetch;
  pushFn?:(delivery:SystemPushDelivery)=>Promise<void>|void;
  pushTransport?:PushTransport;
  pdfRenderer?:(html:string,orientation:'portrait'|'landscape')=>Promise<Buffer>;
  allowedOrigins?:string[];
  now?:number;
};

function readResponsePath(value:unknown,path:string){
  let result=value;
  for(const key of path.split('.')){
    if(!result||typeof result!=='object'||!Object.hasOwn(result,key)||['__proto__','constructor','prototype'].includes(key)){
      throw new AuthError('ไม่พบช่อง JSON ที่กำหนด: '+path,422);
    }
    result=(result as Record<string,unknown>)[key];
  }
  return result;
}

function assertAllowedWebhookUrl(url:string,allowedOrigins?:string[]){
  let target:string;
  try{target=webhookUrl(url);}catch(error){throw new AuthError((error as Error).message,422);}
  const origin=new URL(target).origin;
  const allowed=allowedOrigins??(process.env.NOCODE_WEBHOOK_ORIGINS||'').split(',').map(item=>item.trim()).filter(Boolean);
  if(!allowed.includes(origin)){
    throw new AuthError('ยังไม่อนุญาตปลายทาง API นี้ กรุณาเพิ่ม '+origin+' ใน NOCODE_WEBHOOK_ORIGINS ของ .env.local แล้วเริ่มเซิร์ฟเวอร์ใหม่',403);
  }
  return target;
}

async function computeWorkflowRow(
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

async function workflowMatchesAsync(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  workflow:Workflow,
  columns:Column[],
  row:Record<string,Value>,
){
  const reader=systemExpressionReader(session,context);
  const options=await expressionEvalOptions(session,context,workflow.table_name,columns);
  const full=await computeWorkflowRow(row,columns,reader,options);
  return asBoolean(await evaluateAsyncExpression(workflow.condition_expr||'TRUE',full,reader,options));
}

async function insertAutomationJob(
  session:DatabaseSession,
  appId:string,
  workflow:Workflow,
  row:Record<string,unknown>,
  actorId:number,
  event:string,
  status:'queued'|'succeeded'|'failed',
  outputs:JobOutput[]=[],
  nextStep=0,
  attempts=0,
  error='',
){
  const id=randomUUID(),now=Date.now();
  const rowId=Number(row.id);
  await session.execute({
    kind:'insert',
    table:applicationTable(appId,'_automation_jobs'),
    values:{
      id,
      automation_name:workflow.name,
      label:workflow.label,
      table_name:workflow.table_name,
      row_id:Number.isSafeInteger(rowId)&&rowId>=0?rowId:0,
      actor_id:actorId,
      event,
      status,
      created_at:now,
      updated_at:now,
      next_step:nextStep,
      attempts,
      config_json:JSON.stringify({workflow,templates:{}}),
      row_json:JSON.stringify(row),
      outputs_json:JSON.stringify(outputs),
      error,
    },
  });
  return id;
}

async function executeWorkflowActionStep(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  workflow:Workflow,
  step:Extract<WorkflowStep,{kind:'action'}>,
  sourceRow:Record<string,unknown>,
  skipConditionMismatch:boolean,
  simulate=false,
){
  let targetTable=workflow.table_name;
  let targetId=Number(sourceRow.id);
  if(step.parent_ref){
    const {columns}=await systemManagedTableColumns(session,context.application.id,workflow.table_name);
    const ref=columns.find(column=>column.name===step.parent_ref&&column.type==='ref'&&!column.is_virtual&&column.ref_table);
    if(!ref?.ref_table)throw new AuthError('ไม่พบคอลัมน์ Ref ของตารางแม่ในขั้นตอน Automation',409);
    targetTable=ref.ref_table;
    targetId=Number(sourceRow[step.parent_ref]);
    if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('ไม่มี id ตารางแม่ใน Ref ที่เลือก',422);
  }
  if(!Number.isSafeInteger(targetId)||targetId<1)throw new AuthError('ไม่มี id แถวปลายทางของ Action',422);
  try{
    const result=await executeSystemAction(session,context,step.action_name,targetId,null,0,simulate,simulate?{table:targetTable,parent:!!step.parent_ref}:undefined);
    if(result.previewOnly)return 'planned';
    return step.parent_ref?'อัปเดตตารางแม่สำเร็จ · id '+targetId:'ทำ Action สำเร็จ';
  }catch(error){
    if(skipConditionMismatch&&error instanceof AuthError&&error.status===409&&error.message.includes('ไม่ตรงเงื่อนไขของ Action')){
      return 'ข้าม Action เพราะไม่ผ่านเงื่อนไข';
    }
    throw error;
  }
}

export async function recordSystemWorkflowEvent(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  table:string,
  event:'create'|'update'|'delete',
  rawRow:Record<string,unknown>,
  oldRow?:Record<string,unknown>,
){
  if(systemWorkflowSuppressed())return;
  const defs=(await session.execute({
    kind:'select',
    table:applicationTable(context.application.id,'_automations'),
    columns:['name','config_json'],
    filters:[eq('table_name',table),eq('event',event),eq('enabled',1)],
    order:[{column:'name'}],
    limit:200,
  })).rows;
  if(!defs.length)return;

  const {columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  const normalized:Record<string,Value>={
    id:rawRow.id==null?null:Number(rawRow.id),
    ...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,rawRow[column.name])])),
  };
  const normalizedOld:Record<string,Value>|undefined=oldRow?{
    id:oldRow.id==null?null:Number(oldRow.id),
    ...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,oldRow[column.name])])),
  }:undefined;

  for(const def of defs){
    const workflow=JSON.parse(String(def.config_json)) as Workflow;
    if(event==='update'&&normalizedOld){
      const watched=workflow.watch_columns?.length?workflow.watch_columns:physical.map(column=>column.name);
      if(!watched.some(name=>JSON.stringify(normalized[name])!==JSON.stringify(normalizedOld[name])))continue;
    }
    try{
      const matched=await workflowMatchesAsync(session,context,workflow,columns,normalized);
      if(!matched)continue;
      if(workflow.execution==='save'){
        const outputs:JobOutput[]=[];
        await withoutSystemWorkflows(async()=>{
          for(const [index,step] of workflow.steps.entries()){
            if(step.kind!=='action')throw new AuthError('ทำงานพร้อมบันทึกรองรับ Action เท่านั้น',409);
            const message=await executeWorkflowActionStep(session,context,workflow,step,normalized,true);
            outputs.push({step:index,kind:'action',message});
          }
        });
        await insertAutomationJob(session,context.application.id,workflow,normalized,context.user.id,event,'succeeded',outputs,workflow.steps.length,1,'');
      }else{
        await insertAutomationJob(session,context.application.id,workflow,normalized,context.user.id,event,'queued');
      }
    }catch(error){
      if(workflow.execution==='save'){
        const message=error instanceof Error?error.message:'ทำงานไม่สำเร็จ';
        const status=error instanceof AuthError?error.status:422;
        throw new AuthError('Automation '+workflow.label+' · '+message,status);
      }
      const message=error instanceof Error&&/[ก-๙]/.test(error.message)?error.message:'กรุณาตรวจสูตรและตารางที่อ้างอิง';
      await insertAutomationJob(session,context.application.id,workflow,normalized,context.user.id,event,'failed',[],0,0,'ตรวจเงื่อนไขไม่ได้: '+message);
    }
  }
}

export async function enqueueSystemManualWorkflow(
  session:DatabaseSession,
  context:ManagedRuntimeContext,
  name:string,
  rowId:number,
){
  if(!IDENT.test(name))throw new AuthError('ชื่อ Automation ไม่ถูกต้อง');
  if(!Number.isSafeInteger(rowId)||rowId<1)throw new AuthError('กรุณาระบุ id ของแถวเป็นจำนวนเต็มบวก');
  const def=(await session.execute({
    kind:'select',
    table:applicationTable(context.application.id,'_automations'),
    columns:['config_json'],
    filters:[eq('name',name),eq('event','manual'),eq('enabled',1)],
    limit:1,
  })).rows[0];
  if(!def)throw new AuthError('เลือก Automation แบบกดปุ่มที่เปิดใช้งานอยู่',404);
  const workflow=JSON.parse(String(def.config_json)) as Workflow;
  const {columns,normalized}=await workflowSampleRow(session,context,workflow.table_name,rowId);
  if(!await workflowMatchesAsync(session,context,workflow,columns,normalized))throw new AuthError('แถวนี้ไม่ตรงเงื่อนไข Automation',409);
  return insertAutomationJob(session,context.application.id,workflow,normalized,context.user.id,'manual','queued');
}

async function workflowSampleRow(session:DatabaseSession,context:ManagedRuntimeContext,table:string,rowId:number){
  if(!tableAccess(context.access,table).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
  const {columns}=await systemManagedTableColumns(session,context.application.id,table);
  const physical=columns.filter(column=>!column.is_virtual);
  const raw=(await session.execute({
    kind:'select',table:'t_'+table,columns:['id',...physical.map(column=>column.name)],
    textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
    filters:[eq('id',rowId)],limit:1,
  })).rows[0];
  if(!raw)throw new AuthError('ไม่พบแถวข้อมูล',404);
  const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[table+':read'];
  if(readRule){
    const allowed=await systemRowPredicate(session,readRule,physical,context.user,context.access);
    if(!allowed(raw))throw new AuthError('ไม่พบแถวข้อมูล',404);
  }
  const normalized:Record<string,Value>={id:rowId,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))};
  return {columns,normalized};
}

export async function simulateSystemWorkflow(
  session:DatabaseSession,context:ManagedRuntimeContext,name:string,id:number,manual=false,
){
  if(!IDENT.test(name))throw new AuthError('ชื่อ Automation ไม่ถูกต้อง');
  const def=(await session.execute({
    kind:'select',table:applicationTable(context.application.id,'_automations'),
    columns:['config_json','table_name','enabled','event','label'],filters:[eq('name',name)],limit:1,
  })).rows[0];
  if(!def)throw new AuthError('ไม่พบ Automation',404);
  if(manual&&(def.event!=='manual'||Number(def.enabled)!==1))throw new AuthError('เลือก Automation แบบกดปุ่มที่เปิดใช้งานอยู่',404);
  const workflow=JSON.parse(String(def.config_json)) as Workflow;
  if(!workflow||workflow.table_name!==def.table_name||!Array.isArray(workflow.steps)||workflow.steps.length<1||workflow.steps.length>10){
    throw new AuthError('การตั้งค่า Automation ไม่ถูกต้อง',409);
  }
  const {table_name:table,steps}=workflow;
  const {columns,normalized}=await workflowSampleRow(session,context,table,id);
  const label=String(def.label||name);
  traceAction({kind:'configuration',label:'สถานะ Automation',after:{enabled:Number(def.enabled)===1,event:def.event,execution:workflow.execution||'background'}});
  const formula=workflow.condition_expr||'TRUE';
  const passed=await workflowMatchesAsync(session,context,workflow,columns,normalized);
  traceAction({kind:'condition',label,table,row_id:id,formula,passed});
  if(!passed)return;

  let waiting=false;
  for(const step of steps){
    if(waiting){
      traceAction({kind:step.kind,label:'รอผลจากขั้นตอนก่อนหน้า',status:'unknown'});
      continue;
    }
    const row=await loadNormalizedRow(session,table,columns,id);
    if(!row)throw new AuthError('แถวถูกลบโดยขั้นตอนก่อนหน้า',409);
    if(step.kind==='action'){
      waiting=await executeWorkflowActionStep(session,context,workflow,step,row,true,true)==='planned';
      continue;
    }
    if(step.kind==='source'){
      traceAction({kind:'external',label:'แหล่งข้อมูลภายนอก',status:'planned',after:{source_id:step.source_id,operation:step.operation}});
      // A sync can change rows referenced by subsequent formulas.
      waiting=step.operation!=='fetch';
      continue;
    }
    const reader=systemExpressionReader(session,context);
    const options=await expressionEvalOptions(session,context,table,columns);
    const full=await computeWorkflowRow(row,columns,reader,options);
    const evaluate=(expr:string)=>evaluateAsyncExpression(expr,full,reader,options);
    if(step.kind==='webhook'){
      const payload:Record<string,Value>={};
      for(const [key,expr] of Object.entries(step.payload))payload[key]=await evaluate(expr);
      traceAction({kind:'webhook',label:'ส่ง API · '+step.method,status:'planned',after:payload});
      waiting=Object.keys(step.response_values).length>0;
    }else if(step.kind==='push'){
      traceAction({kind:'push',label:'Push Notification',status:'planned',after:{
        recipients:await evaluate(step.recipients_expr),title:await evaluate(step.title_expr),body:await evaluate(step.body_expr),
      }});
    }else if(step.kind==='notify'){
      traceAction({kind:'push',label:`แจ้งเตือน (${step.channel.toUpperCase()})`,status:'planned',after:{
        channel:step.channel,secret_key:step.secret_key,target:await evaluate(step.target_expr),title:await evaluate(step.title_expr),body:await evaluate(step.body_expr),
      }});
    }else if(step.kind==='pdf'){
      const filename=step.filename_expr.trim()?await evaluate(step.filename_expr):step.template_name+'_'+id;
      traceAction({kind:'pdf',label:step.template_name,status:'planned',after:{filename,output_column:step.output_column}});
      waiting=!!step.output_column;
    }else{
      throw new AuthError('พบขั้นตอน Automation ที่ไม่รองรับ',409);
    }
  }
}

export async function claimNextSystemAutomationJob(database:UniversalDatabase,appId:string):Promise<SystemAutomationJob|null>{
  const jobsTable=applicationTable(appId,'_automation_jobs');
  return database.transaction(async session=>{
    const row=(await session.execute({
      kind:'select',
      table:jobsTable,
      columns:['id','automation_name','label','table_name','row_id','actor_id','event','status','next_step','attempts','config_json','row_json','outputs_json','error'],
      textColumns:['row_id','actor_id'],
      filters:[eq('status','queued')],
      order:[{column:'created_at'},{column:'id'}],
      limit:1,
      lock:'update',
    })).rows[0];
    if(!row)return null;
    const id=String(row.id);
    const attempts=Number(row.attempts??0)+1;
    const claimed=await session.execute({
      kind:'update',
      table:jobsTable,
      values:{status:'running',attempts,updated_at:Date.now()},
      filters:[eq('id',id),eq('status','queued')],
    });
    if(claimed.affected!==1)return null;
    return {
      id,
      automation_name:String(row.automation_name),
      label:String(row.label),
      table_name:String(row.table_name),
      row_id:Number(row.row_id),
      actor_id:Number(row.actor_id),
      event:String(row.event),
      status:'running',
      next_step:Number(row.next_step??0),
      attempts,
      config_json:String(row.config_json),
      row_json:String(row.row_json),
      outputs_json:String(row.outputs_json||'[]'),
      error:String(row.error||''),
    };
  });
}

async function resolveJobContext(database:UniversalDatabase,session:DatabaseSession,appId:string,actorId:number):Promise<ManagedRuntimeContext>{
  const account=await new SystemAccountRepository(session).findById(actorId);
  if(!account||!account.active)throw new AuthError('บัญชีที่สั่งงานถูกปิดหรือลบ กรุณาใช้บัญชีที่มีสิทธิ์สั่งใหม่',403);
  const app=(await session.execute({
    kind:'select',table:'_applications',columns:['id','label','description'],
    filters:[eq('id',appId)],limit:1,
  })).rows[0];
  if(!app)throw new AuthError('ไม่พบแอปของงาน Automation',404);
  const user={id:Number(account.id),name:String(account.name),email:String(account.email??''),role:String(account.role)};
  const access=await new SystemAuthorization(database).accessInSession(session,user,{id:appId});
  const application={id:String(app.id),name:String(app.label??app.id),description:String(app.description??''),is_default:app.id==='default'};
  return {user,application,access};
}

export async function processSystemAutomationJob(database:UniversalDatabase,appId:string,job:SystemAutomationJob,runOptions:SystemAutomationRunOptions={}){
  return getAutomationJobLimiter().run(()=>runSystemAutomationJob(database,appId,job,runOptions));
}

async function runSystemAutomationJob(database:UniversalDatabase,appId:string,job:SystemAutomationJob,runOptions:SystemAutomationRunOptions={}){
  const jobsTable=applicationTable(appId,'_automation_jobs');
  const automationsTable=applicationTable(appId,'_automations');
  const snapshot=JSON.parse(job.config_json) as {workflow:Workflow};
  const workflow=snapshot.workflow;
  const outputs=JSON.parse(job.outputs_json||'[]') as JobOutput[];

  const ensureRunning=async(session:DatabaseSession)=>{
    const current=(await session.execute({kind:'select',table:jobsTable,columns:['status','attempts','next_step'],filters:[eq('id',job.id)],limit:1})).rows[0];
    if(current?.status!=='running'||Number(current.attempts)!==job.attempts||Number(current.next_step)!==job.next_step)throw new AuthError('สถานะงานเปลี่ยนหรือถูกยกเลิก',409);
    const def=(await session.execute({kind:'select',table:automationsTable,columns:['enabled'],filters:[eq('name',job.automation_name)],limit:1})).rows[0];
    if(!def?.enabled)throw new AuthError('Automation ถูกปิดหรือลบ',409);
  };

  try{
    while(job.next_step<workflow.steps.length){
      const step=workflow.steps[job.next_step];
      if(step.kind==='action'){
        await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          if(!tableAccess(context.access,job.table_name).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
          const {columns}=await systemManagedTableColumns(session,appId,job.table_name);
          const storedRow=job.event==='delete'
            ?JSON.parse(job.row_json) as Record<string,unknown>
            :await loadNormalizedRow(session,job.table_name,columns,job.row_id);
          if(!storedRow)throw new AuthError('แถวข้อมูลถูกลบไปแล้ว',404);
          const message=await withAuditActor(context.user,(appId!=='default'?'app:'+appId+' ':'')+'automation',()=>
            withoutSystemWorkflows(()=>executeWorkflowActionStep(session,context,workflow,step,storedRow,false)),
          );
          outputs.push({step:job.next_step,kind:'action',message});
          const nextJson=JSON.stringify(outputs);
          const updated=await session.execute({
            kind:'update',table:jobsTable,
            values:{next_step:job.next_step+1,outputs_json:nextJson,updated_at:Date.now()},
            filters:[eq('id',job.id),eq('status','running'),eq('next_step',job.next_step)],
          });
          if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาตรวจประวัติ',409);
          job.next_step++;
          job.outputs_json=nextJson;
        });
      }else if(step.kind==='webhook'){
        const prepared=await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          if(!tableAccess(context.access,job.table_name).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
          const {columns}=await systemManagedTableColumns(session,appId,job.table_name);
          const storedRow=job.event==='delete'
            ?JSON.parse(job.row_json) as Record<string,Value>
            :await loadNormalizedRow(session,job.table_name,columns,job.row_id);
          if(!storedRow)throw new AuthError('แถวข้อมูลถูกลบไปแล้ว',404);
          const reader=systemExpressionReader(session,context);
          const evalOptions=await expressionEvalOptions(session,context,job.table_name,columns);
          const fullRow=await computeWorkflowRow(storedRow,columns,reader,evalOptions);
          const url=assertAllowedWebhookUrl(step.url,runOptions.allowedOrigins);
          const payload:Record<string,Value>={};
          for(const [key,expr] of Object.entries(step.payload)){
            payload[key]=await evaluateAsyncExpression(expr,fullRow,reader,evalOptions);
          }
          const body=JSON.stringify(payload);
          if(Buffer.byteLength(body)>1024*1024)throw new AuthError('ข้อมูลส่ง API เกิน 1 MB กรุณาลดช่องหรือขนาดข้อความ',413);
          const headers:Record<string,string>={'Content-Type':'application/json','Idempotency-Key':job.id+':'+job.next_step};
          if(step.bearer_env){
            if(['NOCODE_API_CREDENTIALS','NOCODE_PUSH_PRIVATE_KEY'].includes(step.bearer_env)){
              throw new AuthError('ใช้ค่าลับระบบเป็น Webhook ไม่ได้',403);
            }
            const token=process.env[step.bearer_env];
            if(!token||/[\r\n]/.test(token))throw new AuthError('ไม่พบค่าลับ '+step.bearer_env+' กรุณากำหนดใน .env.local แล้วเริ่มเซิร์ฟเวอร์ใหม่',409);
            headers.Authorization='Bearer '+token;
          }
          return {url,headers,body};
        });
        const transport=runOptions.fetchFn??fetch;
        let response:Response;
        try{
          response=await transport(prepared.url,{method:step.method,headers:prepared.headers,body:prepared.body,redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
        }catch{
          throw new AuthError('ส่ง API ไม่สำเร็จหรือหมดเวลา ปลายทางอาจรับข้อมูลแล้ว กรุณาตรวจก่อนกดทำใหม่',502);
        }
        if(!response.ok){
          await response.body?.cancel();
          throw new AuthError('API ปลายทางตอบ HTTP '+response.status+' กรุณาตรวจปลายทางก่อนทำใหม่',502);
        }
        let responseUpdates:Record<string,unknown>={};
        if(Object.keys(step.response_values).length){
          const reader=response.body?.getReader();
          if(!reader)throw new AuthError('API ไม่ส่งข้อมูล JSON กลับมา',502);
          const chunks:Uint8Array[]=[];
          let bytes=0;
          let parsed:unknown;
          try{
            for(;;){
              const chunk=await reader.read();
              if(chunk.done)break;
              bytes+=chunk.value.byteLength;
              if(bytes>1024*1024)throw new AuthError('ผลตอบกลับ API เกิน 1 MB',502);
              chunks.push(chunk.value);
            }
            try{parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
            catch{throw new AuthError('API ต้องตอบกลับเป็น JSON เพื่ออัปเดตคอลัมน์',502);}
          }finally{await reader.cancel().catch(()=>{});}
          responseUpdates=Object.fromEntries(Object.entries(step.response_values).map(([col,path])=>[col,readResponsePath(parsed,path)]));
        }else{
          await response.body?.cancel();
        }
        await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          if(Object.keys(responseUpdates).length){
            if(job.event==='delete')throw new AuthError('อัปเดตผลตอบกลับไม่ได้ เพราะแถวถูกลบแล้ว',409);
            await withAuditActor(context.user,(appId!=='default'?'app:'+appId+' ':'')+'automation',()=>
              withoutSystemWorkflows(()=>updateManagedActionRow(session,context,job.table_name,job.row_id,responseUpdates)),
            );
          }
          outputs.push({step:job.next_step,kind:'webhook',message:'ส่ง API สำเร็จ',status:response.status});
          const nextJson=JSON.stringify(outputs);
          const updated=await session.execute({
            kind:'update',table:jobsTable,
            values:{next_step:job.next_step+1,outputs_json:nextJson,updated_at:Date.now()},
            filters:[eq('id',job.id),eq('status','running'),eq('next_step',job.next_step)],
          });
          if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาตรวจประวัติ',409);
          job.next_step++;
          job.outputs_json=nextJson;
        });
      }else if(step.kind==='pdf'){
        const prepared=await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          if(!tableAccess(context.access,job.table_name).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
          const {columns}=await systemManagedTableColumns(session,appId,job.table_name);
          const storedRow=job.event==='delete'
            ?JSON.parse(job.row_json) as Record<string,Value>
            :await loadNormalizedRow(session,job.table_name,columns,job.row_id);
          if(!storedRow)throw new AuthError('แถวข้อมูลถูกลบไปแล้ว',404);
          const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[job.table_name+':read'];
          if(readRule&&!(await systemRowPredicate(session,readRule,columns.filter(column=>!column.is_virtual),context.user,context.access))(storedRow)){
            throw new AuthError('ไม่มีสิทธิ์อ่านแถวข้อมูลของแม่แบบ PDF',403);
          }
          const reader=systemExpressionReader(session,context);
          const evalOptions=await expressionEvalOptions(session,context,job.table_name,columns);
          const fullRow=await computeWorkflowRow(storedRow,columns,reader,evalOptions);
          const rawName=step.filename_expr.trim()?String(await evaluateAsyncExpression(step.filename_expr,fullRow,reader,evalOptions)??''):'';
          const baseName=(rawName.trim()||`${step.template_name}_${job.row_id}`).replace(/\.pdf$/i,'')+'.pdf';
          const template=await loadSystemPdfTemplate(session,appId,step.template_name);
          if(template.table_name!==job.table_name)throw new AuthError('แม่แบบ PDF ต้องใช้ตารางเดียวกับ Automation',422);
          const report=await buildSystemPdfReport(session,context,template,job.row_id,job.event==='delete'?fullRow:undefined);
          return {filename:baseName,html:report.html,orientation:report.template.orientation};
        });
        const pdfBytes=await (runOptions.pdfRenderer??renderPdf)(prepared.html,prepared.orientation);
        await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          const saved=await saveSystemFile(session,prepared.filename,pdfBytes,{app_id:appId,user_id:job.actor_id,table:job.table_name,column:step.output_column});
          if(step.output_column&&job.event!=='delete'){
            await withAuditActor(context.user,(appId!=='default'?'app:'+appId+' ':'')+'automation',()=>
              withoutSystemWorkflows(()=>updateManagedActionRow(session,context,job.table_name,job.row_id,{[step.output_column]:saved.url})),
            );
          }
          outputs.push({step:job.next_step,kind:'pdf',message:'สร้างไฟล์ PDF สำเร็จ: '+saved.name,file_url:saved.url});
          const nextJson=JSON.stringify(outputs);
          const updated=await session.execute({
            kind:'update',table:jobsTable,
            values:{next_step:job.next_step+1,outputs_json:nextJson,updated_at:Date.now()},
            filters:[eq('id',job.id),eq('status','running'),eq('next_step',job.next_step)],
          });
          if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาตรวจประวัติ',409);
          job.next_step++;
          job.outputs_json=nextJson;
        });
      }else if(step.kind==='push'){
        const readSource=async(session:DatabaseSession,context:ManagedRuntimeContext)=>{
          if(!tableAccess(context.access,job.table_name).read)return null;
          const {columns}=await systemManagedTableColumns(session,appId,job.table_name);
          const row=job.event==='delete'
            ?JSON.parse(job.row_json) as Record<string,Value>
            :await loadNormalizedRow(session,job.table_name,columns,job.row_id);
          if(!row)return null;
          const rule=!context.access.owner&&!context.access.builder&&context.access.rowRules?.[job.table_name+':read'];
          if(rule&&!(await systemRowPredicate(session,rule,columns.filter(column=>!column.is_virtual),context.user,context.access))(row))return null;
          const reader=systemExpressionReader(session,context);
          const options=await expressionEvalOptions(session,context,job.table_name,columns);
          const full=await computeWorkflowRow(row,columns,reader,options);
          return (expr:string)=>evaluateAsyncExpression(expr,full,reader,options);
        };
        const prepared=await database.transaction(async session=>{
          await ensureRunning(session);
          const {user}=await resolveJobContext(database,session,appId,job.actor_id);
          const application=await systemApplicationScope(session,user,appId);
          const access=await new SystemAuthorization(database).accessInSession(session,user,application);
          const evaluate=await readSource(session,{user,application,access});
          if(!evaluate)throw new AuthError('ไม่พบแถวข้อมูลหรือไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
          const rawRecipients=await evaluate(step.recipients_expr);
          const tokens=[...new Set((Array.isArray(rawRecipients)?rawRecipients:String(rawRecipients??'').split(/[,;\n]+/))
            .map(item=>String(item??'').trim().toLowerCase()).filter(Boolean))];
          if(tokens.length>100)throw new AuthError('Push ส่งถึงผู้ใช้ได้ไม่เกิน 100 คนต่อขั้นตอน');
          const anyOf=tokens.flatMap(token=>{
            const match=[{column:'username',operator:'asciiEq' as const,value:token},{column:'email',operator:'asciiEq' as const,value:token}].map(filter=>[filter]);
            const id=Number(token);
            return /^[1-9]\d*$/.test(token)&&Number.isSafeInteger(id)?[...match,[eq('id',id)]]:match;
          });
          if(!anyOf.length)return {recipients:[],title:'',body:''};
          const users=new Map<number,{id:number;email:string}>();
          for(let offset=0;offset<anyOf.length;offset+=16){
            const {rows}=await session.execute({
              kind:'select',table:'_users',columns:['id','username','email'],textColumns:['id'],
              filters:[eq('active',1)],anyOf:anyOf.slice(offset,offset+16),limit:101,
            });
            for(const row of rows)users.set(Number(row.id),{id:Number(row.id),email:String(row.email||row.username)});
            if(users.size>100)throw new AuthError('Push ส่งถึงผู้ใช้ได้ไม่เกิน 100 คนต่อขั้นตอน');
          }
          const recipients=[...users.values()];
          const title=runOptions.pushFn?String(await evaluate(step.title_expr)??''):'';
          const body=runOptions.pushFn?String(await evaluate(step.body_expr)??''):'';
          return {recipients,title,body};
        });
        const pushUrl='/app/'+appId+'/';
        let delivery:JobOutput['delivery'];
        if(runOptions.pushFn){
          await runOptions.pushFn({
            appId,recipients:prepared.recipients,title:prepared.title,body:prepared.body,
            viewName:step.view_name,tableName:job.table_name,rowId:job.row_id,url:pushUrl,
          });
        }else{
          delivery=await deliverSystemPush(database,{appId,jobId:job.id,step:job.next_step,recipients:prepared.recipients.map(user=>user.id)},
            async session=>{
              await ensureRunning(session);
              const heartbeat=await session.execute({kind:'update',table:jobsTable,values:{updated_at:Date.now()},
                filters:[eq('id',job.id),eq('status','running'),eq('attempts',job.attempts),eq('next_step',job.next_step)]});
              if(!heartbeat.affected)throw new AuthError('สถานะงาน Push เปลี่ยน',409);
            },
            async(session,userId)=>{
              const account=await new SystemAccountRepository(session).findById(userId);
              if(!account?.active)return null;
              const user={id:userId,name:String(account.name),email:String(account.email??''),role:String(account.role)};
              const application=await systemApplicationScope(session,user,appId);
              const access=await new SystemAuthorization(database).accessInSession(session,user,application);
              const context={user,application,access};
              const evaluate=await readSource(session,context);
              if(!evaluate)return null;
              let url=pushUrl;
              if(step.view_name){
                const {rows:[view]}=await session.execute({kind:'select',table:applicationTable(appId,'_views'),
                  columns:['name','show_if','kind','position'],filters:[eq('name',step.view_name),eq('table_name',job.table_name)],limit:1});
                if(view&&view.kind!=='form'&&view.position!=='inline'&&await systemViewExpressions(session,context,user.email).visible(view.show_if)){
                  url+='?view='+encodeURIComponent(step.view_name)+(job.event==='delete'?'':'&row='+job.row_id);
                }
              }
              const text=async(expr:string)=>{
                const value=await evaluate(expr);
                if(value==null)return '';
                if(typeof value==='object')throw new AuthError('สูตรข้อความ Push ต้องให้ค่าเดียว');
                return String(value);
              };
              return {title:(await text(step.title_expr)).trim(),body:await text(step.body_expr),url,tag:job.id+':'+job.next_step};
            },runOptions.pushTransport);
        }
        await database.transaction(async session=>{
          await ensureRunning(session);
          const message=delivery?`Push ส่งสำเร็จ ${delivery.sent} อุปกรณ์ · ข้าม ${delivery.skipped} · หมดอายุ ${delivery.expired} · ล้มเหลว ${delivery.failed} · ไม่ทราบผล ${delivery.unknown}`:'ทดสอบส่ง Push ผ่านตัวส่งที่กำหนด';
          outputs.push({step:job.next_step,kind:'push',message,recipients:prepared.recipients.length,...(delivery?{delivery}:{})});
          const nextJson=JSON.stringify(outputs);
          const updated=await session.execute({
            kind:'update',table:jobsTable,
            values:{next_step:job.next_step+1,outputs_json:nextJson,updated_at:Date.now()},
            filters:[eq('id',job.id),eq('status','running'),eq('attempts',job.attempts),eq('next_step',job.next_step)],
          });
          if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาตรวจประวัติ',409);
          job.next_step++;
          job.outputs_json=nextJson;
        });
      }else if(step.kind==='notify'){
        const prepared=await database.transaction(async session=>{
          await ensureRunning(session);
          const context=await resolveJobContext(database,session,appId,job.actor_id);
          const isSync=['sync_completed','sync_failed'].includes(job.event);
          if(!isSync&&!tableAccess(context.access,job.table_name).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
          const {columns}=isSync?{columns:[]}:await systemManagedTableColumns(session,appId,job.table_name);
          const row=(job.event==='delete'||isSync)
            ?(JSON.parse(job.row_json||'{}') as Record<string,Value>)
            :await loadNormalizedRow(session,job.table_name,columns,job.row_id);
          if(!row)throw new AuthError('ไม่พบแถวข้อมูลสำหรับส่งแจ้งเตือน',404);
          const reader=systemExpressionReader(session,context);
          const options=await expressionEvalOptions(session,context,job.table_name,columns);
          const full=isSync?row:await computeWorkflowRow(row,columns,reader,options);
          const evaluate=(expr:string)=>evaluateAsyncExpression(expr,full,reader,options);
          const rawTarget=await evaluate(step.target_expr);
          const title=step.title_expr.trim()?String(await evaluate(step.title_expr)??''):'';
          const body=String(await evaluate(step.body_expr)??'');
          return {targets:parseNotifyTargets(rawTarget),title,body};
        });
        let result:{ok:boolean;sent:number;errors:string[]};
        if(step.channel==='in_app'){
          result=await dispatchInAppNotification({
            appId,
            targets:prepared.targets,
            title:prepared.title||'การแจ้งเตือนใหม่',
            body:prepared.body,
            tableName:job.table_name,
            rowId:job.row_id||null,
            viewName:step.view_name,
          });
          if(!result.ok){
            throw new AuthError(`ส่งแจ้งเตือนเข้ากระดิ่งในแอปไม่สำเร็จ: ${result.errors[0]||'ตรวจสอบผู้รับ'}`,502);
          }
        }else{
          const baseUrl=(process.env.NEXT_PUBLIC_APP_URL||process.env.APP_BASE_URL||'').trim().replace(/\/$/,'');
          const actionUrl=baseUrl&&step.view_name
            ?`${baseUrl}/app/${encodeURIComponent(appId)}/?view=${encodeURIComponent(step.view_name)}${job.row_id?`&row=${job.row_id}`:''}`
            :'';
          result=await sendChannelNotification({
            channel:step.channel,
            secretKey:step.secret_key,
            targets:prepared.targets,
            title:prepared.title,
            body:prepared.body,
            actionUrl,
            lineFlex:step.line_flex,
          });
          if(!result.ok){
            throw new AuthError(`ส่งแจ้งเตือน ${step.channel.toUpperCase()} ไม่สำเร็จ: ${result.errors[0]||'ตรวจสอบ Token และผู้รับ'}`,502);
          }
        }
        await database.transaction(async session=>{
          await ensureRunning(session);
          const message=`ส่งแจ้งเตือน ${step.channel.toUpperCase()} สำเร็จ ${result.sent} ปลายทาง`;
          outputs.push({step:job.next_step,kind:'notify',message,recipients:result.sent});
          const nextJson=JSON.stringify(outputs);
          const updated=await session.execute({
            kind:'update',table:jobsTable,
            values:{next_step:job.next_step+1,outputs_json:nextJson,updated_at:Date.now()},
            filters:[eq('id',job.id),eq('status','running'),eq('attempts',job.attempts),eq('next_step',job.next_step)],
          });
          if(updated.affected!==1)throw new AuthError('สถานะงานเปลี่ยน กรุณาตรวจประวัติ',409);
          job.next_step++;
          job.outputs_json=nextJson;
        });
      }else{
        throw new AuthError('ขั้นตอน Automation ประเภทนี้ยังไม่รองรับในรุ่นทดสอบ',409);
      }
    }
    await database.transaction(async session=>{
      await ensureRunning(session);
      await session.execute({
        kind:'update',table:jobsTable,
        values:{status:'succeeded',error:'',updated_at:Date.now()},
        filters:[eq('id',job.id),eq('status','running')],
      });
    });
    return {status:'succeeded' as const};
  }catch(error){
    const message=error instanceof Error&&/[ก-๙]/.test(error.message)?error.message:'ทำงานไม่สำเร็จ กรุณาตรวจขั้นตอน สูตร และสิทธิ์ของผู้สั่งงาน';
    await database.execute({
      kind:'update',table:jobsTable,
      values:{status:'failed',error:message,updated_at:Date.now()},
      filters:[eq('id',job.id),eq('status','running'),eq('attempts',job.attempts)],
    });
    return {status:'failed' as const,error:message};
  }
}

export async function enqueueDueSystemSchedules(database:UniversalDatabase,appId:string,now=Date.now()){
  const automationsTable=applicationTable(appId,'_automations');
  const due=(await database.execute({
    kind:'select',table:automationsTable,
    columns:['name','config_json','owner_id','next_run_at'],
    textColumns:['owner_id','next_run_at'],
    filters:[eq('event','schedule'),eq('enabled',1),{column:'next_run_at',operator:'lte',value:now}],
    order:[{column:'next_run_at'},{column:'name'}],
    limit:10,
  })).rows;
  let enqueued=0;
  for(const def of due){
    const workflow=JSON.parse(String(def.config_json)) as Workflow;
    const ownerId=Number(def.owner_id),previousRunAt=Number(def.next_run_at);
    const nextRunAt=now+Math.max(1,Number(workflow.interval_minutes||60))*60000;
    await database.transaction(async session=>{
      const claimed=await session.execute({
        kind:'update',table:automationsTable,
        values:{next_run_at:nextRunAt},
        filters:[eq('name',workflow.name),eq('next_run_at',previousRunAt),eq('enabled',1)],
      });
      if(claimed.affected!==1)return;
      try{
        const context=await resolveJobContext(database,session,appId,ownerId);
        if(!context.access.builder)throw new AuthError('บัญชีผู้พัฒนา Automation ไม่มีสิทธิ์แล้ว',403);
        if(!tableAccess(context.access,workflow.table_name).read)throw new AuthError('ไม่มีสิทธิ์ดูข้อมูลของตารางนี้',403);
        const {columns}=await systemManagedTableColumns(session,appId,workflow.table_name);
        const physical=columns.filter(column=>!column.is_virtual);
        const readRule=context.access.owner||context.access.builder?'':context.access.rowRules?.[workflow.table_name+':read']||'';
        const allowed=readRule?await systemRowPredicate(session,readRule,physical,context.user,context.access):()=>true;
        const selected:Record<string,Value>[]=[];
        let cursor=0,scanned=0;
        for(;;){
          const {rows}=await session.execute({
            kind:'select',table:'t_'+workflow.table_name,
            columns:['id',...physical.map(column=>column.name)],
            textColumns:['id',...physical.filter(column=>['ref','user'].includes(column.type)).map(column=>column.name)],
            filters:[{column:'id',operator:'gt',value:cursor}],
            order:[{column:'id'}],
            limit:200,
          });
          if(!rows.length)break;
          for(const raw of rows){
            if(++scanned>10000)throw new AuthError('งานตามเวลาตรวจข้อมูลได้ไม่เกิน 10,000 แถวต่อรอบ กรุณาแบ่งตาราง',409);
            cursor=Number(raw.id);
            if(!allowed(raw))continue;
            const normalized:Record<string,Value>={id:cursor,...Object.fromEntries(physical.map(column=>[column.name,normalizeValue(column,raw[column.name])]))};
            if(await workflowMatchesAsync(session,context,workflow,columns,normalized)){
              if(selected.length>=500)throw new AuthError('งานตามเวลามีข้อมูลตรงเงื่อนไขเกิน 500 แถว กรุณาแบ่งเงื่อนไขหรือตาราง',409);
              selected.push(normalized);
            }
          }
          if(rows.length<200)break;
        }
        for(const row of selected){
          await insertAutomationJob(session,appId,workflow,row,ownerId,'schedule','queued');
          enqueued++;
        }
      }catch(error){
        const message=error instanceof Error&&/[ก-๙]/.test(error.message)?error.message:'ตรวจงานตามเวลาไม่ได้';
        await insertAutomationJob(session,appId,workflow,{id:0},ownerId,'schedule','failed',[],0,0,message);
      }
    });
  }
  return {enqueued};
}

export async function drainSystemAutomations(database:UniversalDatabase,appId:string,options:SystemAutomationRunOptions&{maxJobs?:number;staleAfterMs?:number}={}){
  const maxJobs=options.maxJobs??10;
  const staleAfterMs=options.staleAfterMs??5*60000;
  const now=options.now??Date.now();
  const jobsTable=applicationTable(appId,'_automation_jobs');
  await database.execute({
    kind:'update',table:jobsTable,
    values:{status:'failed',error:'เซิร์ฟเวอร์หยุดระหว่างทำงาน กรุณาตรวจผลก่อนทำใหม่',updated_at:now},
    filters:[eq('status','running'),{column:'updated_at',operator:'lt',value:now-staleAfterMs}],
  });
  await enqueueDueSystemSchedules(database,appId,now);
  let processed=0;
  for(;processed<maxJobs;processed++){
    const job=await claimNextSystemAutomationJob(database,appId);
    if(!job)break;
    await processSystemAutomationJob(database,appId,job,options);
  }
  return {processed};
}

export async function drainAllSystemAutomations(database:UniversalDatabase,options:SystemAutomationRunOptions&{maxJobs?:number;staleAfterMs?:number}={}){
  const apps=(await database.execute({
    kind:'select',table:'_applications',columns:['id'],order:[{column:'id'}],limit:200,
  })).rows;
  let processed=0;
  for(const app of apps){
    const result=await drainSystemAutomations(database,String(app.id),options);
    processed+=result.processed;
  }
  return {processed};
}

type WorkerState={timer?:ReturnType<typeof setInterval>;busy:boolean};
const globalSystemWorker=globalThis as typeof globalThis & {__nocodeSystemAutomationWorker?:WorkerState};

export function startSystemAutomationWorker(getDatabase:()=>Promise<UniversalDatabase>,intervalMs=2000){
  const state=globalSystemWorker.__nocodeSystemAutomationWorker??={busy:false};
  if(state.timer)return;
  const tick=async()=>{
    if(state.busy)return;
    state.busy=true;
    try{await drainAllSystemAutomations(await getDatabase());}
    catch(error){console.error('System automation worker:',error instanceof Error?error.message:'unknown');}
    finally{state.busy=false;}
  };
  state.timer=setInterval(()=>void tick(),intervalMs);
  state.timer.unref();
  void tick();
}
