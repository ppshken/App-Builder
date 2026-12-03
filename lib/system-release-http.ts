import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {applicationTable} from './application-context';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import type {DatabaseSession,DatabaseValue,UniversalDatabase} from './database-core';
import {DRAFT_COOKIE,draftCookie} from './draft-cookie';
import {parseExpression} from './expression';
import {protectedRequestIdentityOptions} from './request-identity';
import {applicationEq as eq} from './system-application-access';
import {ReleaseRevisionChangedError,systemReleaseRevisionStamp} from './system-release-revisions';
import {SystemRequestIdentity} from './system-request-identity';
import {applyStructurePlan,changesExistingStructure,parseStructurePlan,removesStructure,type StructureChange,type StructureImpact} from './system-release-structure';
import type {ManagedRuntimeContext} from './system-managed-runtime';
import type {SystemPlatformBackupConfig} from './system-platform-http';
import {exportSystemAppBackup} from './system-app-backup';
import {writeSystemRecoveryFile} from './system-deletion-recovery-store';

const SNAPSHOT_TABLES=['_slices','_views','_actions','_automations','_app_settings'] as const;
const DELETE_ORDER=['_views','_slices','_actions','_automations'] as const;
const INSERT_ORDER=['_slices','_views','_actions','_automations'] as const;

type ConfigSnapshot=Record<string,Record<string,unknown>[]>;

function stagingCheckpoint(label: unknown, raw: unknown): true | ConfigSnapshot | false {
  if(typeof raw!=='string')return false;
  try {
    const parsed=JSON.parse(raw);
    if(parsed?.__staging_checkpoint===true)return true;
    // Earlier Staging releases stored their pre-publish configuration in before_json.
    if(typeof label==='string'&&label.startsWith('เผยแพร่จาก Dev: ')&&
      [...SNAPSHOT_TABLES,'_pdf_templates'].every(table=>Array.isArray(parsed?.[table])))return parsed;
  } catch {/* invalid checkpoint */}
  return false;
}
type DraftMeta={__draft:true;status:'draft'|'published'|'archived';base_stamp:string;updated_at:number;base_config?:ConfigSnapshot;
  structure?:StructureChange[];structure_rehearsal?:{stamp:string;expires_at:number}};

function parseDraftMeta(raw:unknown):DraftMeta|null{
  if(typeof raw!=='string'||!raw.startsWith('{'))return null;
  try{
    const parsed=JSON.parse(raw) as Partial<DraftMeta>;
    if(parsed.__draft===true&&typeof parsed.status==='string')return parsed as DraftMeta;
    return null;
  }catch{return null;}
}
function backupFileOf(raw:unknown){
  if(typeof raw!=='string')return undefined;
  try{
    const file=JSON.parse(raw)?.__structure_backup_file;
    return typeof file==='string'&&/^before-publish-(?:default|a_[a-f0-9]{24})-[a-f0-9-]{36}\.pgbackup$/.test(file)?file:undefined;
  }catch{return undefined;}
}

function diffConfigSnapshots(live:ConfigSnapshot,draft:ConfigSnapshot){
  const diff:Record<string,{added:number;removed:number;changed:number}>={};
  for(const logical of SNAPSHOT_TABLES){
    const key=logical==='_app_settings'?'id':'name';
    const liveMap=new Map((live[logical]??[]).map(row=>[String(row[key]),JSON.stringify(row)]));
    const draftMap=new Map((draft[logical]??[]).map(row=>[String(row[key]),JSON.stringify(row)]));
    let added=0,removed=0,changed=0;
    for(const [id,val] of draftMap){
      if(!liveMap.has(id))added++;
      else if(liveMap.get(id)!==val)changed++;
    }
    for(const id of liveMap.keys())if(!draftMap.has(id))removed++;
    diff[logical]={added,removed,changed};
  }
  return diff;
}

function rebaseConfig(base:ConfigSnapshot,live:ConfigSnapshot,draft:ConfigSnapshot){
  const merged:ConfigSnapshot={};
  for(const table of SNAPSHOT_TABLES){
    const key=table==='_app_settings'?'id':'name';
    const byKey=(snapshot:ConfigSnapshot)=>new Map((snapshot[table]??[]).map(row=>[String(row[key]),row]));
    const original=byKey(base),current=byKey(live),edited=byKey(draft);
    const keys=new Set([...original.keys(),...current.keys(),...edited.keys()]);
    const rows:Record<string,unknown>[]=[];
    for(const id of keys){
      const before=original.get(id),now=current.get(id),after=edited.get(id);
      let result:Record<string,unknown>|undefined;
      if(isDeepStrictEqual(after,before))result=now;
      else if(isDeepStrictEqual(now,before)||isDeepStrictEqual(now,after))result=after;
      else throw new AuthError('เวอร์ชันจริงและฉบับร่างแก้รายการเดียวกัน กรุณาตรวจข้อขัดแย้งที่ '+table+' / '+id,409);
      if(result)rows.push(result);
    }
    merged[table]=rows;
  }
  return merged;
}

function validateDraftConfig(draft:ConfigSnapshot,ownedTables:Set<string>){
  const errors:string[]=[];
  const checkExpr=(expr:unknown,label:string)=>{
    if(typeof expr!=='string'||!expr.trim())return;
    try{parseExpression(expr);}catch(error){errors.push(label+': '+(error as Error).message);}
  };
  for(const view of draft._views??[]){
    const kind=String(view.kind??'table');
    const table=String(view.table_name??'');
    if(!['dashboard','custom'].includes(kind)&&table&&!ownedTables.has(table)){
      errors.push('View '+String(view.name)+' อ้างอิงตารางที่ไม่มีอยู่: '+table);
    }
    checkExpr(view.show_if,'View '+String(view.name)+' show_if');
  }
  for(const slice of draft._slices??[]){
    const table=String(slice.table_name??'');
    if(!ownedTables.has(table))errors.push('Slice '+String(slice.name)+' อ้างอิงตารางที่ไม่มีอยู่: '+table);
    checkExpr(slice.filter_expr,'Slice '+String(slice.name)+' filter_expr');
  }
  for(const action of draft._actions??[]){
    const table=String(action.table_name??'');
    if(!ownedTables.has(table))errors.push('Action '+String(action.name)+' อ้างอิงตารางที่ไม่มีอยู่: '+table);
    checkExpr(action.condition_expr,'Action '+String(action.name)+' condition_expr');
    if(typeof action.values_json==='string'&&action.values_json.trim()){
      try{
        const values=JSON.parse(action.values_json) as Record<string,unknown>;
        for(const [col,expr] of Object.entries(values))checkExpr(expr,'Action '+String(action.name)+' ['+col+']');
      }catch{errors.push('Action '+String(action.name)+' values_json ไม่ถูกต้อง');}
    }
  }
  for(const wf of draft._automations??[]){
    const table=String(wf.table_name??'');
    if(!ownedTables.has(table))errors.push('Automation '+String(wf.name)+' อ้างอิงตารางที่ไม่มีอยู่: '+table);
    if(typeof wf.config_json==='string'&&wf.config_json.trim()){
      try{
        const cfg=JSON.parse(wf.config_json) as {condition_expr?:unknown};
        checkExpr(cfg.condition_expr,'Automation '+String(wf.name)+' condition_expr');
      }catch{errors.push('Automation '+String(wf.name)+' config_json ไม่ถูกต้อง');}
    }
  }
  return errors;
}

async function appOwnedTables(session:DatabaseSession,appId:string){
  const tables:string[]=[];
  for(let offset=0;;offset+=200){
    const {rows}=await session.execute({
      kind:'select',table:'_tables',columns:['name'],
      filters:[eq('owner_app_id',appId),eq('source_kind','INTERNAL_DATABASE')],
      order:[{column:'name'}],limit:200,offset,
    });
    tables.push(...rows.map(row=>String(row.name)));
    if(rows.length<200)return tables;
  }
}

async function appSharedTables(session:DatabaseSession,appId:string){
  const shared=new Set<string>();
  for(const [table,col,extra] of [
    ['_table_shares','target_app_id',[] as ReturnType<typeof eq>[]],
    ['_application_datasets','app_id',[eq('can_read',1)]],
  ] as const){
    for(let offset=0;;offset+=200){
      const {rows}=await session.execute({
        kind:'select',table,columns:['table_name'],
        filters:[eq(col,appId),...extra],
        limit:200,offset,
      });
      for(const row of rows)shared.add(String(row.table_name));
      if(rows.length<200)break;
    }
  }
  return shared;
}

async function captureAppConfig(session:DatabaseSession,appId:string,includePdf=false){
  const snapshot:Record<string,Record<string,unknown>[]>={};
  for(const logical of (includePdf?[...SNAPSHOT_TABLES,'_pdf_templates']:SNAPSHOT_TABLES)){
    const physical=applicationTable(appId,logical);
    const cols=(await session.execute({kind:'columnNames',table:physical})).rows.map(row=>String(row.name));
    const orderCol=cols.includes('name')?'name':'id';
    const captured:ConfigSnapshot[string]=[];
    for(let offset=0;;offset+=1000){
      const {rows}=await session.execute({
        kind:'select',table:physical,columns:cols,order:[{column:orderCol}],limit:1000,offset,
      });
      captured.push(...rows);
      if(rows.length<1000)break;
    }
    snapshot[logical]=captured;
  }
  return snapshot;
}

async function restoreAppConfig(session:DatabaseSession,appId:string,snapshot:Record<string,Record<string,unknown>[]>){
  const pdfTables=Array.isArray(snapshot._pdf_templates)?['_pdf_templates']:[];
  for(const logical of [...DELETE_ORDER,...pdfTables]){
    const physical=applicationTable(appId,logical);
    await session.execute({kind:'delete',table:physical,filters:[{column:'name',operator:'ne',value:''}]});
  }
  for(const logical of [...INSERT_ORDER,...pdfTables]){
    const physical=applicationTable(appId,logical);
    const rows=snapshot[logical]??[];
    for(const row of rows){
      await session.execute({kind:'insert',table:physical,values:row as Record<string,DatabaseValue>});
    }
  }
  const settingsRows=snapshot._app_settings??[];
  if(settingsRows.length===1){
    const {id:_,...values}=settingsRows[0];
    await session.execute({
      kind:'update',table:applicationTable(appId,'_app_settings'),
      values:values as Record<string,DatabaseValue>,filters:[eq('id',1)],
    });
  }
}

async function appReleaseStamp(session:DatabaseSession,appId:string,tables:string[]){
  const base=await systemReleaseRevisionStamp(session,tables);
  const config=await captureAppConfig(session,appId);
  return createHash('sha256').update(JSON.stringify([base,config])).digest('hex');
}

async function withAppReleaseGuard<T>(database:UniversalDatabase,appId:string,tables:string[],expectedStamp:string,apply:(session:DatabaseSession)=>Promise<T>){
  return database.transaction(async session=>{
    await session.execute({kind:'migrationLock'});
    await session.execute({kind:'releaseWriteFence'});
    const currentTables=await appOwnedTables(session,appId);
    if(!isDeepStrictEqual(currentTables,tables)||await appReleaseStamp(session,appId,currentTables)!==expectedStamp)throw new ReleaseRevisionChangedError();
    return apply(session);
  });
}

async function applyDraft(session:DatabaseSession,context:ManagedRuntimeContext,
  before:ConfigSnapshot,draft:ConfigSnapshot,tables:string[],structure:StructureChange[]){
  const appId=context.application.id;
  const sharedTables=await appSharedTables(session,appId);
  if(changesExistingStructure(structure)){
    const errors=validateDraftConfig(draft,new Set([...tables,...sharedTables]));
    if(errors.length)throw new AuthError('ปรับการตั้งค่าที่อ้างชื่อใหม่ผ่านแผนโครงสร้างก่อน · '+errors[0],422);
    if(!isDeepStrictEqual(before,draft))await restoreAppConfig(session,appId,draft);
    const result=await applyStructurePlan(session,context,structure,tables);
    const target=await captureAppConfig(session,appId);
    const remaining=validateDraftConfig(target,new Set([...result.tables,...sharedTables]));
    if(remaining.length)throw new AuthError('การตั้งค่าหลังเปลี่ยนโครงสร้างไม่ถูกต้อง · '+remaining[0],422);
    return {nextTables:result.tables,target,impacts:result.impacts};
  }
  const nextTables=structure.length?(await applyStructurePlan(session,context,structure,tables)).tables:tables;
  const errors=validateDraftConfig(draft,new Set([...nextTables,...sharedTables]));
  if(errors.length)throw new AuthError('ร่างเวอร์ชันไม่ผ่านการตรวจสอบ · '+errors[0],422);
  let target=draft;
  if(structure.length){
    const { _views:views }=await captureAppConfig(session,appId);
    const names=new Set([...(before._views??[]),...(draft._views??[])].map(view=>String(view.name)));
    target={...draft,_views:[...(draft._views??[]),...views.filter(view=>!names.has(String(view.name)))]};
  }
  await restoreAppConfig(session,appId,target);
  return {nextTables,target,impacts:[] as StructureImpact[]};
}

export function createSystemReleaseHttp(database:UniversalDatabase,backupConfig?:SystemPlatformBackupConfig){
  const identity=new SystemRequestIdentity(database);

  async function requireBuilder(request:Request,write:boolean,allowDraftCookie=false){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    if(!allowDraftCookie&&(draftCookie(request)||!['','live'].includes(request.headers.get('x-nocode-workspace')??''))){
      throw new AuthError('การจัดการเวอร์ชันรองรับเฉพาะเวอร์ชันจริง',409);
    }
    const {user,application,access}=await identity.resolve(token,options);
    if(!user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    if(!application)throw new AuthError('กรุณาเลือกแอป');
    if(!access.builder)throw new AuthError('ผู้พัฒนาแอปเท่านั้นที่จัดการเวอร์ชันได้',403);
    return {token,user,application,access};
  }

  function clearStaleDraftCookie<T extends {cookies:{set:(name:string,value:string,options:Record<string,unknown>)=>unknown}}>(res:T,request:Request){
    if(draftCookie(request)){
      res.cookies.set(DRAFT_COOKIE,'',{httpOnly:true,sameSite:'strict',path:'/',maxAge:0});
    }
    return res;
  }

  return {
    async list(request:Request){
      try{
        const {token,application,access}=await requireBuilder(request,false,database.provider==='postgresql');
        const data=await database.transaction(async session=>{
          const tables=await appOwnedTables(session,application.id);
          const revision_stamp=await appReleaseStamp(session,application.id,tables);
          const rows=(await session.execute({
            kind:'select',table:applicationTable(application.id,'_app_versions'),
            columns:['id','owner','label','created_at','before_json'],textColumns:['owner','created_at'],
            order:[{column:'created_at',descending:true},{column:'id',descending:true}],limit:100,
          })).rows;
          const items:{id:string;owner:number;label:string;created_at:number;backup_file?:string;staging_checkpoint?:true}[]=[];
          const drafts:{id:string;owner:number;label:string;created_at:number;updated_at:number;base_stamp:string;status:string}[]=[];
          const archived:{id:string;owner:number;label:string;created_at:number;updated_at:number;status:string}[]=[];
          for(const row of rows){
            const meta=parseDraftMeta(row.before_json);
            if(meta){
              if(meta.status==='draft'){
                drafts.push({
                  id:String(row.id),owner:Number(row.owner),label:String(row.label),
                  created_at:Number(row.created_at),updated_at:meta.updated_at,
                  base_stamp:meta.base_stamp,status:meta.status,
                });
              }else if(meta.status==='archived'){
                archived.push({
                  id:String(row.id),owner:Number(row.owner),label:String(row.label),
                  created_at:Number(row.created_at),updated_at:meta.updated_at,status:meta.status,
                });
              }
            }else{
              const backup=backupFileOf(row.before_json);
              items.push({id:String(row.id),owner:Number(row.owner),label:String(row.label),created_at:Number(row.created_at),
                ...(access.owner&&backup?{backup_file:backup}:{}),
                ...(stagingCheckpoint(row.label,row.before_json)?{staging_checkpoint:true as const}:{})});
            }
          }
          return {
            provider:database.provider,
            items,
            drafts,
            archived,
            revision_stamp,
            active:drafts[0]??null,
          };
        });
        return clearStaleDraftCookie(authJsonResponse(request,data,token),request);
      }catch(error){return authFailure(error);}
    },

    async mutate(request:Request){
      try{
        const parsed:unknown=await request.json();
        if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new AuthError('รูปแบบคำสั่งเวอร์ชันไม่ถูกต้อง');
        const body=parsed as Record<string,unknown>;
        const op=typeof body.op==='string'?body.op:'';
        const allowDraft=op==='live'||database.provider==='postgresql';
        const {token,user,application,access}=await requireBuilder(request,true,allowDraft);
        const context={user,application,access};
        if(op==='live'){
          const res=authJsonResponse(request,{ok:true},token);
          res.cookies.set(DRAFT_COOKIE,'',{httpOnly:true,sameSite:'strict',path:'/',maxAge:0});
          return res;
        }
        const versionsTable=applicationTable(application.id,'_app_versions');

        if(op==='snapshot'){
          const label=typeof body.label==='string'&&body.label.trim()?body.label.trim().slice(0,120):'Release Snapshot';
          const tables=await database.transaction(session=>appOwnedTables(session,application.id));
          const expectedStamp=typeof body.expected_stamp==='string'&&body.expected_stamp
            ?body.expected_stamp
            :await database.transaction(session=>appReleaseStamp(session,application.id,tables));
          const created=await withAppReleaseGuard(database,application.id,tables,expectedStamp,async session=>
            withAuditActor(user,'/api/releases',async()=>{
              const snapshot=await captureAppConfig(session,application.id);
              const id=randomUUID(),now=Date.now();
              await session.execute({
                kind:'insert',table:versionsTable,
                values:{id,owner:user.id,label,created_at:now,config_json:JSON.stringify(snapshot),before_json:'{}'},
              });
              const revision_stamp=await appReleaseStamp(session,application.id,tables);
              return {id,label,created_at:now,revision_stamp};
            }),
          );
          return authJsonResponse(request,created,token,201);
        }

        if(op==='restore'){
          const versionId=typeof body.version_id==='string'?body.version_id.trim():'';
          const expectedStamp=typeof body.expected_stamp==='string'?body.expected_stamp:'';
          if(!versionId)throw new AuthError('กรุณาระบุรหัสเวอร์ชันที่ต้องการกู้คืน');
          if(!expectedStamp)throw new AuthError('กรุณาระบุรหัสรุ่นข้อมูล (expected_stamp) ก่อนกู้คืน',409);
          if(body.confirmation!=='กู้คืนเวอร์ชัน')throw new AuthError('กรุณายืนยันด้วยข้อความ กู้คืนเวอร์ชัน');
          const tables=await database.transaction(session=>appOwnedTables(session,application.id));
          const restored=await withAppReleaseGuard(database,application.id,tables,expectedStamp,async session=>
            withAuditActor(user,'/api/releases',async()=>{
              const version=(await session.execute({
                kind:'select',table:versionsTable,columns:['id','label','config_json','created_at','before_json'],
                filters:[eq('id',versionId)],limit:1,
              })).rows[0];
              if(!version)throw new AuthError('ไม่พบเวอร์ชันที่ต้องการกู้คืน',404);
              const {rows:[laterStructure]}=await session.execute({kind:'select',table:versionsTable,columns:['id','before_json'],
                filters:[{column:'created_at',operator:'gte',value:String(version.created_at)},
                  {column:'before_json',operator:'asciiContains',value:'"__structure_backup_file":'}],
                order:[{column:'created_at',descending:true},{column:'id',descending:true}],limit:1});
              if(laterStructure&&laterStructure.id!==versionId&&backupFileOf(laterStructure.before_json)){
                throw new AuthError('เวอร์ชันนี้อยู่ก่อนการเปลี่ยนโครงสร้าง กรุณากู้จากไฟล์สำรองก่อนเผยแพร่เป็นแอปใหม่',409);
              }
              const staging=stagingCheckpoint(version.label,version.before_json);
              const target=typeof staging==='object'?staging:JSON.parse(String(version.config_json)) as ConfigSnapshot;
              const before=await captureAppConfig(session,application.id,Array.isArray(target._pdf_templates));
              await restoreAppConfig(session,application.id,target);
              const checkpointId=randomUUID(),now=Date.now();
              await session.execute({
                kind:'insert',table:versionsTable,
                values:{id:checkpointId,owner:user.id,label:'ก่อนกู้คืน: '+String(version.label),created_at:now,
                  config_json:JSON.stringify(staging?before:target),
                  before_json:JSON.stringify(staging?{__staging_checkpoint:true}:before)},
              });
              const revision_stamp=await appReleaseStamp(session,application.id,tables);
              return {ok:true,restored_id:versionId,checkpoint_id:checkpointId,revision_stamp};
            }),
          );
          return authJsonResponse(request,restored,token);
        }

        if(op==='create_draft'){
          const label=typeof body.label==='string'&&body.label.trim()?body.label.trim().slice(0,120):'Draft Release';
          const created=await database.transaction(async session=>
            withAuditActor(user,'/api/releases',async()=>{
              await session.execute({kind:'releaseWriteFence'});
              const tables=await appOwnedTables(session,application.id);
              const baseStamp=await appReleaseStamp(session,application.id,tables);
              const live=await captureAppConfig(session,application.id);
              const override=body.config&&typeof body.config==='object'&&!Array.isArray(body.config)?body.config as ConfigSnapshot:null;
              const config:ConfigSnapshot=override?{...live,...override}:live;
              const id=randomUUID(),now=Date.now();
              const meta:DraftMeta={__draft:true,status:'draft',base_stamp:baseStamp,updated_at:now,base_config:live};
              await session.execute({
                kind:'insert',table:versionsTable,
                values:{id,owner:user.id,label,created_at:now,config_json:JSON.stringify(config),before_json:JSON.stringify(meta)},
              });
              return {id,label,created_at:now,base_stamp:baseStamp,revision_stamp:baseStamp};
            }),
          );
          return authJsonResponse(request,created,token,201);
        }

        if(op==='update_draft'){
          const draftId=typeof body.draft_id==='string'?body.draft_id.trim():'';
          if(!draftId)throw new AuthError('กรุณาระบุรหัสร่าง (draft_id)');
          const structure=body.structure===undefined?undefined:parseStructurePlan(body.structure);
          if(structure&&database.provider!=='postgresql')throw new AuthError('แผนโครงสร้างนี้ใช้สำหรับ PostgreSQL',409);
          const updated=await database.transaction(async session=>
            withAuditActor(user,'/api/releases',async()=>{
              const row=(await session.execute({
                kind:'select',table:versionsTable,columns:['id','label','config_json','before_json'],
                filters:[eq('id',draftId)],limit:1,lock:'update',
              })).rows[0];
              if(!row)throw new AuthError('ไม่พบร่างเวอร์ชัน',404);
              const meta=parseDraftMeta(row.before_json);
              if(!meta||meta.status!=='draft')throw new AuthError('รายการนี้ไม่ใช่ร่างที่แก้ไขได้',409);
              const current=JSON.parse(String(row.config_json)) as ConfigSnapshot;
              const override=body.config&&typeof body.config==='object'&&!Array.isArray(body.config)?body.config as ConfigSnapshot:null;
              const nextConfig:ConfigSnapshot={...current,...override};
              if(body.app_name!==undefined){
                const name=typeof body.app_name==='string'?body.app_name.trim():'';
                if(!name||name.length>120)throw new AuthError('ชื่อแอปต้องมี 1–120 ตัวอักษร');
                const settings=nextConfig._app_settings?.[0];
                if(!settings)throw new AuthError('ฉบับร่างไม่มีการตั้งค่าแอป',409);
                nextConfig._app_settings=[{...settings,name}];
              }
              const nextLabel=typeof body.label==='string'&&body.label.trim()?body.label.trim().slice(0,120):String(row.label);
              const nextMeta:DraftMeta={...meta,updated_at:Date.now(),structure:structure??meta.structure,structure_rehearsal:undefined};
              await session.execute({
                kind:'update',table:versionsTable,
                values:{label:nextLabel,config_json:JSON.stringify(nextConfig),before_json:JSON.stringify(nextMeta)},
                filters:[eq('id',draftId)],
              });
              return {ok:true,id:draftId,label:nextLabel,updated_at:nextMeta.updated_at};
            }),
          );
          return authJsonResponse(request,updated,token);
        }

        if(op==='rehearse'){
          const draftId=typeof body.draft_id==='string'?body.draft_id.trim():'';
          if(!draftId)throw new AuthError('กรุณาระบุรหัสร่าง (draft_id)');
          const report=await database.transaction(async session=>{
            await session.execute({kind:'migrationLock'});
            const row=(await session.execute({
              kind:'select',table:versionsTable,columns:['id','label','config_json','before_json'],
              filters:[eq('id',draftId)],limit:1,lock:'update',
            })).rows[0];
            if(!row)throw new AuthError('ไม่พบร่างเวอร์ชัน',404);
            const meta=parseDraftMeta(row.before_json);
            if(!meta||meta.status!=='draft')throw new AuthError('รายการนี้ไม่ใช่ร่างที่กำลังพัฒนา',409);
            const tables=await appOwnedTables(session,application.id);
            const sharedTables=await appSharedTables(session,application.id);
            const revision_stamp=await appReleaseStamp(session,application.id,tables);
            const live=await captureAppConfig(session,application.id);
            const draft=JSON.parse(String(row.config_json)) as ConfigSnapshot;
            const structure=meta.structure??[];
            const drift=meta.base_stamp!==revision_stamp;
            const errors=validateDraftConfig(draft,new Set([...tables,...sharedTables,...structure.filter(change=>change.op==='create_table').map(change=>change.table)]));
            let expires_at=0,target=draft,impacts:StructureImpact[]=[];
            if(changesExistingStructure(structure)&&!backupConfig)errors.push('ตั้งค่าไฟล์สำรองรายแอปของเซิร์ฟเวอร์ก่อนเปลี่ยนโครงสร้างเดิม');
            if(structure.length&&!drift&&!errors.length){
              try{
                if(!session.rehearse)throw new AuthError('ระบบฐานข้อมูลนี้ยังซ้อมโครงสร้างไม่ได้',409);
                ({target,impacts}=await session.rehearse(async()=>{
                  if(changesExistingStructure(structure)&&backupConfig){
                    await exportSystemAppBackup(session,application.id,backupConfig.encryptionKey);
                  }
                  return applyDraft(session,context,live,draft,tables,structure);
                }));
                expires_at=Date.now()+15*60_000;
              }catch(error){
                errors.push(error instanceof AuthError?error.message:'ซ้อมโครงสร้างไม่สำเร็จ กรุณาตรวจชื่อที่ซ้ำหรือทดลองใหม่หลังตารางว่างจากงานอื่น');
              }
              await session.execute({kind:'update',table:versionsTable,filters:[eq('id',draftId)],
                values:{before_json:JSON.stringify({...meta,structure_rehearsal:expires_at?{stamp:revision_stamp,expires_at}:undefined})}});
            }
            const diff=diffConfigSnapshots(live,target);
            return {
              ok:errors.length===0,
              draft_id:draftId,
              label:String(row.label),
              app_name:String(draft._app_settings?.[0]?.name??''),
              drift,structure,impacts,structure_rehearsed:!!expires_at,structure_expires_at:expires_at,
              base_stamp:meta.base_stamp,
              revision_stamp,
              diff,
              errors,
            };
          });
          return authJsonResponse(request,report,token,report.ok||report.structure.length?200:422);
        }

        if(op==='publish'){
          const draftId=typeof body.draft_id==='string'?body.draft_id.trim():'';
          const expectedStamp=typeof body.expected_stamp==='string'?body.expected_stamp:'';
          if(!draftId)throw new AuthError('กรุณาระบุรหัสร่าง (draft_id)');
          if(!expectedStamp)throw new AuthError('กรุณาระบุรหัสรุ่นข้อมูล (expected_stamp) ก่อนเผยแพร่',409);
          if(body.confirmation!=='เผยแพร่')throw new AuthError('กรุณายืนยันด้วยข้อความ เผยแพร่');
          const tables=await database.transaction(session=>appOwnedTables(session,application.id));
          const published=await withAppReleaseGuard(database,application.id,tables,expectedStamp,async session=>
            withAuditActor(user,'/api/releases',async()=>{
              const row=(await session.execute({
                kind:'select',table:versionsTable,columns:['id','label','config_json','before_json'],
                filters:[eq('id',draftId)],limit:1,
              })).rows[0];
              if(!row)throw new AuthError('ไม่พบร่างเวอร์ชัน',404);
              const meta=parseDraftMeta(row.before_json);
              if(!meta||meta.status!=='draft')throw new AuthError('รายการนี้ไม่ใช่ร่างที่เผยแพร่ได้',409);
              if(meta.base_stamp!==expectedStamp)throw new AuthError('เวอร์ชันจริงเปลี่ยนหลังสร้างฉบับร่าง กรุณาอัปเดตฐานตั้งต้นและซ้อมใหม่ก่อนเผยแพร่',409);
              const draft=JSON.parse(String(row.config_json)) as ConfigSnapshot;
              const structure=meta.structure??[];
              if(structure.length&&(meta.structure_rehearsal?.stamp!==expectedStamp||meta.structure_rehearsal.expires_at<=Date.now())){
                throw new AuthError('กรุณาซ้อมแผนโครงสร้างอีกครั้งก่อนเผยแพร่',409);
              }
              if(removesStructure(structure)&&body.destructive_confirmation!=='ลบข้อมูล'){
                throw new AuthError('พิมพ์ ลบข้อมูล เพื่อยืนยันการลบตารางหรือคอลัมน์',400);
              }
              let backupFile:string|undefined;
              if(changesExistingStructure(structure)){
                if(!backupConfig)throw new AuthError('เซิร์ฟเวอร์ยังไม่ได้ตั้งค่าไฟล์สำรองรายแอป',409);
                backupFile='before-publish-'+application.id+'-'+randomUUID()+'.pgbackup';
                const envelope=await exportSystemAppBackup(session,application.id,backupConfig.encryptionKey);
                await writeSystemRecoveryFile(backupConfig.directory,backupFile,envelope);
              }
              const before=await captureAppConfig(session,application.id);
              const {nextTables,target}=await applyDraft(session,context,before,draft,tables,structure);
              const now=Date.now();
              const checkpointId=randomUUID();
              await session.execute({
                kind:'insert',table:versionsTable,
                values:{id:checkpointId,owner:user.id,label:'เผยแพร่: '+String(row.label),created_at:now,config_json:JSON.stringify(target),
                  before_json:JSON.stringify(backupFile?{...before,__structure_backup_file:backupFile}:before)},
              });
              const doneMeta:DraftMeta={...meta,status:'published',updated_at:now};
              await session.execute({
                kind:'update',table:versionsTable,
                values:{before_json:JSON.stringify(doneMeta)},
                filters:[eq('id',draftId)],
              });
              const revision_stamp=await appReleaseStamp(session,application.id,nextTables.sort());
              return {ok:true,published_id:draftId,checkpoint_id:checkpointId,revision_stamp,...(access.owner&&backupFile?{backup_file:backupFile}:{})};
            }),
          );
          return authJsonResponse(request,published,token);
        }

        if(op==='rebase_draft'){
          const draftId=typeof body.draft_id==='string'?body.draft_id.trim():'';
          if(!draftId)throw new AuthError('กรุณาระบุรหัสร่าง (draft_id)');
          const rebased=await database.transaction(async session=>
            withAuditActor(user,'/api/releases',async()=>{
              await session.execute({kind:'releaseWriteFence'});
              const row=(await session.execute({
                kind:'select',table:versionsTable,columns:['id','label','config_json','before_json'],
                filters:[eq('id',draftId)],limit:1,
              })).rows[0];
              if(!row)throw new AuthError('ไม่พบร่างเวอร์ชัน',404);
              const meta=parseDraftMeta(row.before_json);
              if(!meta||meta.status!=='draft')throw new AuthError('รายการนี้ไม่ใช่ร่างที่ Rebase ได้',409);
              const tables=await appOwnedTables(session,application.id);
              const currentStamp=await appReleaseStamp(session,application.id,tables);
              const live=await captureAppConfig(session,application.id);
              const draft=JSON.parse(String(row.config_json)) as ConfigSnapshot;
              const base=meta.base_config??(meta.base_stamp===currentStamp?live:null);
              if(!base)throw new AuthError('ฉบับร่างเดิมไม่มีสำเนาฐานตั้งต้นสำหรับรวมการแก้ไข กรุณาคัดลอกการแก้ไขไปฉบับร่างใหม่',409);
              const merged=rebaseConfig(base,live,draft);
              const newTables=(meta.structure??[]).filter(change=>change.op==='create_table').map(change=>change.table);
              const errors=validateDraftConfig(merged,new Set([...tables,...newTables]));
              if(errors.length)throw new AuthError('ร่างเวอร์ชันไม่ผ่านการตรวจสอบ: '+errors[0],422);
              const now=Date.now();
              const nextMeta:DraftMeta={...meta,base_stamp:currentStamp,updated_at:now,base_config:live,structure_rehearsal:undefined};
              await session.execute({
                kind:'update',table:versionsTable,
                values:{config_json:JSON.stringify(merged),before_json:JSON.stringify(nextMeta)},
                filters:[eq('id',draftId)],
              });
              const diff=diffConfigSnapshots(live,merged);
              return {ok:errors.length===0,draft_id:draftId,base_stamp:currentStamp,revision_stamp:currentStamp,drift:false,diff,errors};
            }),
          );
          return authJsonResponse(request,rebased,token,rebased.ok?200:422);
        }

        if(op==='archive_draft'){
          const draftId=typeof body.draft_id==='string'?body.draft_id.trim():'';
          if(!draftId)throw new AuthError('กรุณาระบุรหัสร่าง (draft_id)');
          const archived=await database.transaction(async session=>
            withAuditActor(user,'/api/releases',async()=>{
              const row=(await session.execute({
                kind:'select',table:versionsTable,columns:['id','before_json'],
                filters:[eq('id',draftId)],limit:1,
              })).rows[0];
              if(!row)throw new AuthError('ไม่พบร่างเวอร์ชัน',404);
              const meta=parseDraftMeta(row.before_json);
              if(!meta||meta.status!=='draft')throw new AuthError('รายการนี้ไม่ใช่ร่างที่จัดเก็บได้',409);
              const nextMeta:DraftMeta={...meta,status:'archived',updated_at:Date.now()};
              await session.execute({
                kind:'update',table:versionsTable,
                values:{before_json:JSON.stringify(nextMeta)},
                filters:[eq('id',draftId)],
              });
              return {ok:true,id:draftId,status:'archived'};
            }),
          );
          return authJsonResponse(request,archived,token);
        }

        throw new AuthError('คำสั่งเวอร์ชันรองรับ snapshot, restore, create_draft, update_draft, rehearse, publish และ archive_draft',409);
      }catch(error){
        if(error instanceof ReleaseRevisionChangedError)return authFailure(new AuthError(error.message,409));
        return authFailure(error);
      }
    },
  };
}
