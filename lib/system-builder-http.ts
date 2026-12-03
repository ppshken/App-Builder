import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {draftCookie} from './draft-cookie';
import {protectedRequestIdentityOptions} from './request-identity';
import {
  cancelSystemWorkflowJob,clearSystemWorkflowJobs,createSystemTable,deleteSystemAction,deleteSystemSlice,deleteSystemTable,deleteSystemView,deleteSystemWorkflow,
  listSystemActions,listSystemRuntimeViews,listSystemSlices,listSystemTables,listSystemViews,listSystemWorkflowJobs,listSystemWorkflows,
  reorderSystemViews,retrySystemWorkflowJob,runSystemWorkflowManual,saveSystemAction,saveSystemSlice,saveSystemTableDecorations,saveSystemView,saveSystemWorkflow,systemWorkflowActivity,updateSystemTable,
} from './system-builder-metadata';
import {executeSystemAction} from './system-action-engine';
import type {ManagedRuntimeContext} from './system-managed-runtime';
import {SystemRequestIdentity} from './system-request-identity';

async function jsonObject(request:Request){
  const parsed:unknown=await request.json();
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบข้อมูลไม่ถูกต้อง กรุณาส่งข้อมูลเป็น JSON object');
  return parsed as Record<string,unknown>;
}

export function createSystemBuilderHttp(database:UniversalDatabase){
  const identity=new SystemRequestIdentity(database);
  async function run<T>(request:Request,source:string,write:boolean,operation:(session:DatabaseSession,context:ManagedRuntimeContext)=>Promise<T>,status=200){
    try{
      if(write)assertSameOrigin(request);
      const token=cookieToken(request.headers.get('cookie'));
      if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
      const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
      if(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??'')){
        throw new AuthError('Builder API บน PostgreSQL รองรับเฉพาะเวอร์ชันจริงในรุ่นนี้',409);
      }
      const data=await database.transaction(async session=>{
        const {user,application,access}=await identity.resolveInSession(session,token,options);
        if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const context={user,application,access};
        return write?withAuditActor(user,source,()=>operation(session,context)):operation(session,context);
      });
      return authJsonResponse(request,data,token,status);
    }catch(error){return authFailure(error);}
  }

  return {
    listTables:(request:Request)=>run(request,'/api/tables',false,listSystemTables),
    createTable:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/tables',true,(session,context)=>createSystemTable(session,context,body),201);
    },
    patchTable:async(request:Request,tableName:string)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/tables/'+tableName,true,(session,context)=>updateSystemTable(session,context,tableName,body));
    },
    deleteTable:(request:Request,tableName:string)=>run(request,'/api/tables/'+tableName,true,(session,context)=>deleteSystemTable(session,context,tableName)),
    listViews:(request:Request)=>{
      const url=new URL(request.url);
      if(url.searchParams.get('runtime')==='1'){
        const previewEmail=request.headers.get('x-nocode-preview-email')||'';
        return run(request,'/api/views',false,(session,context)=>listSystemRuntimeViews(session,context,previewEmail));
      }
      return run(request,'/api/views',false,listSystemViews);
    },
    createView:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      if(body.op==='reorder')return run(request,'/api/views',true,(session,context)=>reorderSystemViews(session,context,body));
      if(body.op==='table_decorations')return run(request,'/api/views',true,(session,context)=>saveSystemTableDecorations(session,context,body));
      return run(request,'/api/views',true,(session,context)=>saveSystemView(session,context,body,false),201);
    },
    updateView:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/views',true,(session,context)=>saveSystemView(session,context,body,true));
    },
    deleteView:(request:Request)=>run(request,'/api/views',true,(session,context)=>deleteSystemView(session,context,new URL(request.url).searchParams.get('name')??'')),
    listSlices:(request:Request)=>run(request,'/api/slices',false,listSystemSlices),
    createSlice:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/slices',true,(session,context)=>saveSystemSlice(session,context,body,false),201);
    },
    updateSlice:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/slices',true,(session,context)=>saveSystemSlice(session,context,body,true));
    },
    deleteSlice:(request:Request)=>run(request,'/api/slices',true,(session,context)=>deleteSystemSlice(session,context,new URL(request.url).searchParams.get('name')??'')),
    listActions:(request:Request)=>run(request,'/api/actions',false,listSystemActions),
    createAction:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      if(body.op==='execute'){
        const slice=typeof body.slice==='string'?body.slice:typeof body.slice_name==='string'?body.slice_name:null;
        const inputValues=body.input_values&&typeof body.input_values==='object'&&!Array.isArray(body.input_values)?body.input_values as Record<string,unknown>:undefined;
        return run(request,'/api/actions',true,(session,context)=>executeSystemAction(
          session,context,String(body.name??''),Number(body.id),slice,0,false,undefined,inputValues,
        ));
      }
      return run(request,'/api/actions',true,(session,context)=>saveSystemAction(session,context,body,false),201);
    },
    updateAction:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/actions',true,(session,context)=>saveSystemAction(session,context,body,true));
    },
    deleteAction:(request:Request)=>run(request,'/api/actions',true,(session,context)=>deleteSystemAction(session,context,new URL(request.url).searchParams.get('name')??'')),
    listWorkflows:(request:Request)=>{
      const url=new URL(request.url);
      if(url.searchParams.get('activity')==='1'){
        return run(request,'/api/workflows',false,systemWorkflowActivity);
      }
      if(url.searchParams.get('history')==='1'){
        const page=Number(url.searchParams.get('page')??1);
        const q=url.searchParams.get('q')??'';
        const status=url.searchParams.get('status')??'';
        const automation=url.searchParams.get('automation')??'';
        return run(request,'/api/workflows',false,(session,context)=>listSystemWorkflowJobs(session,context,page,20,{q,status,automation}));
      }
      const runtimeOnly=url.searchParams.get('runtime')==='1';
      return run(request,'/api/workflows',false,(session,context)=>listSystemWorkflows(session,context,runtimeOnly));
    },
    postWorkflow:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      if(body.op==='run')return run(request,'/api/workflows',true,(session,context)=>runSystemWorkflowManual(session,context,String(body.name??''),Number(body.id)));
      if(body.op==='retry')return run(request,'/api/workflows',true,(session,context)=>retrySystemWorkflowJob(session,context,String(body.id??''),body.confirmation));
      if(body.op==='cancel')return run(request,'/api/workflows',true,(session,context)=>cancelSystemWorkflowJob(session,context,String(body.id??'')));
      if(body.op==='clear_history')return run(request,'/api/workflows',true,(session,context)=>clearSystemWorkflowJobs(session,context,String(body.scope??'completed')));
      return run(request,'/api/workflows',true,(session,context)=>saveSystemWorkflow(session,context,body,false),201);
    },
    updateWorkflow:async(request:Request)=>{
      let body:Record<string,unknown>;
      try{body=await jsonObject(request);}catch(error){return authFailure(error);}
      return run(request,'/api/workflows',true,(session,context)=>saveSystemWorkflow(session,context,body,true));
    },
    deleteWorkflow:(request:Request)=>run(request,'/api/workflows',true,(session,context)=>deleteSystemWorkflow(session,context,new URL(request.url).searchParams.get('name')??'')),
  };
}
