import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tableAccess} from './access';
import {appSettingsFromRow} from './app-settings-record';
import {applicationTable,validApplicationId} from './application-context';
import {withAuditActor} from './audit-context';
import {AuthError} from './auth-error';
import {authFailure,authJsonResponse} from './auth-http-response';
import {assertSameOrigin,cookieToken} from './auth-request';
import {IDENT} from './columns';
import type {DatabaseSession,UniversalDatabase} from './database-core';
import {pushConfiguration,pushEndpointHash} from './push-notifications';
import {protectedRequestIdentityOptions} from './request-identity';
import {executeSystemAction} from './system-action-engine';
import {applicationEq as eq} from './system-application-access';
import {inspectSystemFoundationBackup,restoreSystemFoundationBackup} from './system-foundation-backup';
import {readSystemBrandImage} from './system-images-http';
import {findSystemPublicAppSettings} from './system-application-catalog';
import type {ManagedRuntimeContext} from './system-managed-runtime';
import {buildSystemPdfReport,initializeSystemPdfTemplates,systemPdfTemplate} from './system-pdf-report';
import {inspectPdfPreview} from './pdf-document';
import {SystemRequestIdentity} from './system-request-identity';
import {lockSystemApplication} from './system-legacy-config';
import {registerSystemPush,systemPushSubscription} from './system-push-subscriptions';

export type SystemPlatformBackupConfig={
  directory:string;
  encryptionKey:string;
};

type StoredPdfTemplate={name:string;label:string;table_name:string;title_expr:string;columns:string[];orientation:'portrait'|'landscape';related:unknown[];layout?:unknown};

const pdfValues=(template:StoredPdfTemplate)=>({name:template.name,label:template.label,table_name:template.table_name,config_json:JSON.stringify(template)});

export function createSystemPlatformHttp(database:UniversalDatabase,backupConfig?:SystemPlatformBackupConfig){
  const identity=new SystemRequestIdentity(database);

  async function resolveAuth(request:Request,write=false){
    if(write)assertSameOrigin(request);
    const token=cookieToken(request.headers.get('cookie'));
    if(!token)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    const url=new URL(request.url),options=protectedRequestIdentityOptions(request,url);
    const resolved=await identity.resolve(token,options);
    if(!resolved.user)throw new AuthError('กรุณาเข้าสู่ระบบก่อนใช้งาน',401);
    return {token,url,...resolved};
  }

  return {
    async branding(request:Request){
      try{
        const url=new URL(request.url);
        const appId=url.searchParams.get('app')||'default';
        const safeApp=validApplicationId(appId)?appId:'default';
        const row=await database.transaction(async session=>{
          const cols=(await session.execute({kind:'columnNames',table:applicationTable(safeApp,'_app_settings')})).rows.map(r=>String(r.name));
          return (await session.execute({
            kind:'select',table:applicationTable(safeApp,'_app_settings'),columns:cols,
            filters:[eq('id',1)],limit:1,
          })).rows[0]??{name:'No-code Builder',icon:'grid',color:'blue',mode:'auto'};
        });
        const hydrated=appSettingsFromRow(row as Record<string,unknown>,true);
        return new Response(JSON.stringify(hydrated),{
          headers:{'Content-Type':'application/json','Cache-Control':'no-store'},
        });
      }catch(error){return authFailure(error);}
    },

    async appIcon(request:Request){
      try{
        const params=new URL(request.url).searchParams;
        const app=params.get('app')||'default';
        const settings=await database.transaction(session=>findSystemPublicAppSettings(session,app));
        if(!settings)throw new AuthError('ไม่พบแอป',404);
        const iconImage=settings.icon_image;
        if(!iconImage.startsWith('/api/images/'))throw new AuthError('ไม่พบไอคอนรูปภาพ',404);
        const id=iconImage.slice('/api/images/'.length);
        if(params.get('image')!==id)throw new AuthError('ไม่พบไอคอนรูปภาพ',404);
        const image=await readSystemBrandImage(database,app,iconImage);
        if(!image)throw new AuthError('ไม่พบไอคอนรูปภาพ',404);
        return new Response(new Uint8Array(image.data),{
          headers:{'Content-Type':image.mime,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'},
        });
      }catch(error){return authFailure(error);}
    },

    async realtime(request:Request){
      try{
        const {token,url}=await resolveAuth(request,false);
        const options=protectedRequestIdentityOptions(request,url);
        let stop=()=>{};
        const stream=new ReadableStream<Uint8Array>({
          start(controller){
            const encoder=new TextEncoder();
            let closed=false,last='',ticks=0;
            let timer:ReturnType<typeof setInterval>|undefined;
            let expiry:ReturnType<typeof setTimeout>|undefined;
            stop=()=>{
              if(closed)return;
              closed=true;
              if(timer)clearInterval(timer);
              if(expiry)clearTimeout(expiry);
              request.signal.removeEventListener('abort',stop);
              try{controller.close();}catch{/* ignore */}
            };
            const send=(event:string,data:unknown)=>{
              if(!closed)controller.enqueue(encoder.encode('event: '+event+'\ndata: '+JSON.stringify(data)+'\n\n'));
            };
            const tick=async()=>{
              if(closed)return;
              try{
                const resolved=await identity.resolve(token,options);
                if(!resolved.user){send('unauthorized',{});stop();return;}
                if(!resolved.application){send('application-denied',{});stop();return;}
                const appId=resolved.application.id;
                const snapshot=await database.transaction(async session=>{
                  const rtTables=(await session.execute({
                    kind:'select',table:'_tables',columns:['name'],
                    filters:[eq('realtime_enabled',1)],order:[{column:'name'}],limit:500,
                  })).rows.map(r=>String(r.name)).filter(name=>tableAccess(resolved.access,name).read);
                  const tables:Record<string,string>={};
                  if(rtTables.length){
                    const hasReleaseVersions=Number((await session.execute({kind:'tableExists',table:'_release_data_versions'})).rows[0]?.count??0)>0;
                    const revMap=new Map<string,string>();
                    if(hasReleaseVersions){
                      const revRows=(await session.execute({
                        kind:'select',table:'_release_data_versions',columns:['table_name','revision'],
                        textColumns:['revision'],limit:1000,
                      })).rows;
                      for(const r of revRows)revMap.set(String(r.table_name),String(r.revision??0));
                    }
                    for(const name of rtTables){
                      tables[name]='pg:'+(revMap.get('t_'+name)??revMap.get(name)??'0');
                    }
                  }
                  const versions=(await session.execute({
                    kind:'select',table:applicationTable(appId,'_app_versions'),
                    columns:['id','created_at'],textColumns:['created_at'],
                    order:[{column:'created_at',descending:true}],limit:1,
                  })).rows;
                  const release_revision=versions.length?String(versions[0].id)+':'+String(versions[0].created_at):'0:0';
                  const access_revision=createHash('sha256').update(JSON.stringify(resolved.access)).digest('hex');
                  return {tables,access_revision,release_revision};
                });
                const serialized=JSON.stringify(snapshot);
                if(serialized!==last){last=serialized;send('snapshot',snapshot);}
                else if(++ticks%15===0&&!closed)controller.enqueue(encoder.encode(': heartbeat\n\n'));
              }catch{stop();}
            };
            request.signal.addEventListener('abort',stop,{once:true});
            if(request.signal.aborted){stop();return;}
            void tick();
            if(!closed){
              timer=setInterval(()=>{void tick();},2000);
              expiry=setTimeout(stop,60000);
            }
          },
          cancel(){stop();},
        });
        return new Response(stream,{
          headers:{
            'Content-Type':'text/event-stream; charset=utf-8',
            'Cache-Control':'private, no-store, no-transform',
            'X-Accel-Buffering':'no',
            'Connection':'keep-alive',
          },
        });
      }catch(error){return authFailure(error);}
    },

    async pushGet(request:Request){
      try{
        const {token}=await resolveAuth(request,false);
        const config=pushConfiguration();
        return authJsonResponse(request,{configured:!!config,publicKey:config?.publicKey||''},token);
      }catch(error){return authFailure(error);}
    },

    async pushPost(request:Request){
      try{
        const {token,user,application}=await resolveAuth(request,true);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const appId=application.id;
        const body=await request.json() as Record<string,unknown>;
        if(body.op==='state'){
          if(typeof body.endpoint!=='string'||body.endpoint.length>3000)throw new AuthError('อุปกรณ์ไม่ถูกต้อง',400);
          const subscribed=await systemPushSubscription(database,appId,user.id,token,body.endpoint);
          return authJsonResponse(request,{subscribed},token);
        }
        if(!pushConfiguration())throw new AuthError('ยังไม่ได้ตั้งค่า VAPID บนเซิร์ฟเวอร์',503);
        await database.transaction(session=>registerSystemPush(session,appId,user.id,token,body.subscription));
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },

    async pushDelete(request:Request){
      try{
        const {token,user,application}=await resolveAuth(request,true);
        if(!application)throw new AuthError('กรุณาเลือกแอป');
        const body=await request.json() as Record<string,unknown>;
        if(typeof body.endpoint!=='string'||body.endpoint.length>3000)throw new AuthError('อุปกรณ์ไม่ถูกต้อง',400);
        await database.transaction(async session=>{
          await lockSystemApplication(session,application.id);
          await session.execute({kind:'delete',table:'_system_push_subscriptions',filters:[
            eq('app_id',application.id),eq('user_id',user.id),eq('endpoint_hash',pushEndpointHash(body.endpoint as string)),
          ]});
        });
        return authJsonResponse(request,{ok:true},token);
      }catch(error){return authFailure(error);}
    },

    async sharedTablesGet(request:Request){
      try{
        const {token,application,access}=await resolveAuth(request,false);
        if(!access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอป',403);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);
        const data=await database.transaction(async session=>{
          const apps=(await session.execute({
            kind:'select',table:'_applications',columns:['id','label'],order:[{column:'created_at'},{column:'id'}],limit:200,
          })).rows.map(a=>({id:String(a.id),label:String(a.label)}));
          const appLabel=new Map(apps.map(a=>[a.id,a.label]));

          const allTables=(await session.execute({
            kind:'select',table:'_tables',columns:['name','label','owner_app_id'],order:[{column:'label'},{column:'name'}],limit:500,
          })).rows;
          const allCols:Record<string,unknown>[]=[];
          for(let off=0;off<10000;off+=1000){
            const batch=(await session.execute({
              kind:'select',table:'_columns',columns:['table_name','name','label','type','ref_table','is_virtual'],
              order:[{column:'id'}],limit:1000,offset:off,
            })).rows;
            allCols.push(...batch);
            if(batch.length<1000)break;
          }
          const allShares=(await session.execute({
            kind:'select',table:'_table_shares',
            columns:['table_name','target_app_id','can_read','can_create','can_update','can_delete'],
            limit:500,
          })).rows;
          const allDatasets=(await session.execute({
            kind:'select',table:'_application_datasets',
            columns:['app_id','table_name','can_read','can_create','can_update','can_delete','can_export'],
            limit:1000,
          })).rows;

          const owned=allTables
            .filter(t=>String(t.owner_app_id)===application.id)
            .map(t=>({
              name:String(t.name),label:String(t.label),owner_app_id:String(t.owner_app_id),
              grants:allShares.filter(s=>String(s.table_name)===String(t.name)),
            }));
          const ownedNames=new Set(owned.map(r=>r.name));

          const incomingShares=allShares.filter(s=>String(s.target_app_id)===application.id);
          const incomingDatasets=allDatasets.filter(d=>String(d.app_id)===application.id);
          const tables=allTables
            .filter(t=>String(t.owner_app_id)!==application.id)
            .map(t=>{
              const name=String(t.name),ownerId=String(t.owner_app_id);
              const share=incomingShares.find(s=>String(s.table_name)===name);
              const ds=incomingDatasets.find(d=>String(d.table_name)===name);
              const read=Boolean(Number(ds?.can_read??share?.can_read??0));
              const rights={
                read,
                create:Boolean(Number(ds?.can_create??share?.can_create??0)),
                update:Boolean(Number(ds?.can_update??share?.can_update??0)),
                delete:Boolean(Number(ds?.can_delete??share?.can_delete??0)),
                export:Boolean(Number(ds?.can_export??(read?1:0))),
              };
              const cols=allCols
                .filter(c=>String(c.table_name)===name)
                .map(c=>({name:String(c.name),label:String(c.label),type:String(c.type),ref_table:c.ref_table?String(c.ref_table):null,is_virtual:Number(c.is_virtual)?1:0}));
              return {
                name,label:String(t.label),owner_app_id:ownerId,
                source_app:appLabel.get(ownerId)??ownerId,
                connected:Boolean(share||ds),
                readable:read,
                rights,
                columns:cols,
              };
            })
            .filter(t=>t.connected||t.readable||access.owner);

          return {
            apps,
            owned,
            tables,
            outgoing:allShares.filter(s=>ownedNames.has(String(s.table_name))),
            incoming:incomingShares,
          };
        });
        return authJsonResponse(request,data,token);
      }catch(error){return authFailure(error);}
    },

    async sharedTablesPost(request:Request){
      try{
        const {token,user,application,access}=await resolveAuth(request,true);
        if(!access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอป',403);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);
        const body=await request.json() as Record<string,unknown>;
        const op=typeof body.op==='string'?body.op:'';
        const tableName=typeof body.table==='string'?body.table.trim():'';
        if(op!=='import'&&!IDENT.test(tableName))throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);

        const result=await database.transaction(async session=>withAuditActor(user,'/api/shared-tables',async()=>{
          if(op==='share'){
            const targetApp=typeof body.target_app_id==='string'?body.target_app_id.trim():'';
            if(!validApplicationId(targetApp)||targetApp===application.id)throw new AuthError('แอปปลายทางไม่ถูกต้อง',400);
            const table=(await session.execute({
              kind:'select',table:'_tables',columns:['name','owner_app_id'],filters:[eq('name',tableName)],limit:1,
            })).rows[0];
            if(!table||String(table.owner_app_id)!==application.id)throw new AuthError('แชร์ได้เฉพาะตารางที่แอปนี้เป็นเจ้าของ',403);
            const target=(await session.execute({
              kind:'select',table:'_applications',columns:['id'],filters:[eq('id',targetApp)],limit:1,
            })).rows[0];
            if(!target)throw new AuthError('ไม่พบแอปปลายทาง',404);
            const r=(body.rights&&typeof body.rights==='object'&&!Array.isArray(body.rights)?body.rights:{}) as Record<string,unknown>;
            const canRead=r.read!==undefined?(r.read?1:0):1;
            const canCreate=canRead&&((r.create??body.can_create)?1:0);
            const canUpdate=canRead&&((r.update??body.can_update)?1:0);
            const canDelete=canRead&&((r.delete??body.can_delete)?1:0);
            await session.execute({kind:'delete',table:'_table_shares',filters:[eq('table_name',tableName),eq('target_app_id',targetApp)]});
            if(canRead){
              await session.execute({
                kind:'insert',table:'_table_shares',
                values:{
                  table_name:tableName,target_app_id:targetApp,
                  can_read:1,can_create:canCreate,can_update:canUpdate,can_delete:canDelete,
                },
              });
              const existingDataset=(await session.execute({
                kind:'select',table:'_application_datasets',columns:['table_name'],
                filters:[eq('app_id',targetApp),eq('table_name',tableName)],limit:1,
              })).rows[0];
              if(existingDataset){
                await session.execute({
                  kind:'update',table:'_application_datasets',
                  values:{can_read:1,can_create:canCreate,can_update:canUpdate,can_delete:canDelete},
                  filters:[eq('app_id',targetApp),eq('table_name',tableName)],
                });
              }
            }else{
              await session.execute({
                kind:'delete',table:'_application_datasets',
                filters:[eq('app_id',targetApp),eq('table_name',tableName)],
              });
            }
            return {ok:true,table:tableName,target_app_id:targetApp};
          }
          if(op==='import'){
            const list=Array.isArray(body.tables)?body.tables.filter((t):t is string=>typeof t==='string'&&IDENT.test(t)):[];
            if(!list.length)throw new AuthError('กรุณาเลือกตารางที่ต้องการนำเข้า',400);
            for(const t of list){
              const existingShare=(await session.execute({
                kind:'select',table:'_table_shares',columns:['table_name'],
                filters:[eq('table_name',t),eq('target_app_id',application.id)],limit:1,
              })).rows[0];
              if(!existingShare){
                await session.execute({
                  kind:'insert',table:'_table_shares',
                  values:{table_name:t,target_app_id:application.id,can_read:1,can_create:0,can_update:0,can_delete:0},
                });
              }
            }
            return {ok:true,imported:list};
          }
          if(op==='disconnect'){
            const targetApp=typeof body.target_app_id==='string'&&body.target_app_id.trim()?body.target_app_id.trim():application.id;
            await session.execute({kind:'delete',table:'_table_shares',filters:[eq('table_name',tableName),eq('target_app_id',targetApp)]});
            await session.execute({kind:'delete',table:'_application_datasets',filters:[eq('app_id',targetApp),eq('table_name',tableName)]});
            await session.execute({kind:'delete',table:applicationTable(targetApp,'_table_overlays'),filters:[eq('table_name',tableName)]});
            return {ok:true,table:tableName,target_app_id:targetApp};
          }
          if(['label','column','virtual','drop_virtual','regen_preview','regen'].includes(op)){
            const share=(await session.execute({
              kind:'select',table:'_table_shares',columns:['table_name'],
              filters:[eq('table_name',tableName),eq('target_app_id',application.id)],limit:1,
            })).rows[0];
            if(!share)throw new AuthError('ตารางนี้ไม่ได้เชื่อมเป็นตารางกลางในแอปนี้',404);
            const rawCols=(await session.execute({
              kind:'select',table:'_columns',columns:['id','name','label','type','ref_table','is_virtual','is_label'],
              textColumns:['id'],filters:[eq('table_name',tableName)],order:[{column:'pos'},{column:'id'}],limit:200,
            })).rows;
            const physicalSnap=rawCols.filter(c=>!Number(c.is_virtual)).map(c=>({
              id:Number(c.id),name:String(c.name),type:String(c.type),ref_table:c.ref_table?String(c.ref_table):null,
            }));
            const ovTable=applicationTable(application.id,'_table_overlays');
            const existingOv=(await session.execute({
              kind:'select',table:ovTable,columns:['config_json'],filters:[eq('table_name',tableName)],limit:1,
            })).rows[0];
            const overlay:{version:1;label?:string;snapshot:typeof physicalSnap;overrides:Record<string,Record<string,unknown>>;virtuals:Record<string,unknown>[]}=existingOv?.config_json
              ? JSON.parse(String(existingOv.config_json))
              : {version:1,snapshot:physicalSnap,overrides:{},virtuals:[]};
            overlay.version=1;
            if(!Array.isArray(overlay.snapshot)||!overlay.snapshot.length)overlay.snapshot=physicalSnap;
            if(!overlay.overrides||typeof overlay.overrides!=='object')overlay.overrides={};
            if(!Array.isArray(overlay.virtuals))overlay.virtuals=[];

            const saveOverlay=async()=>{
              const json=JSON.stringify(overlay);
              if(existingOv)await session.execute({kind:'update',table:ovTable,values:{config_json:json},filters:[eq('table_name',tableName)]});
              else await session.execute({kind:'insert',table:ovTable,values:{table_name:tableName,config_json:json}});
            };

            if(op==='label'){
              const lbl=typeof body.label==='string'?body.label.trim():'';
              if(!lbl||lbl.length>120)throw new AuthError('ชื่อตารางไม่ถูกต้อง',400);
              overlay.label=lbl;
              await saveOverlay();
              return {ok:true};
            }
            if(op==='column'){
              const colName=typeof body.name==='string'?body.name.trim():'';
              const target=rawCols.find(c=>String(c.name)===colName&&!Number(c.is_virtual));
              if(!target)throw new AuthError('ไม่พบคอลัมน์ต้นทาง',404);
              const cid=String(target.id);
              const nextLbl=typeof body.label==='string'&&body.label.trim()?body.label.trim():String(target.label);
              const isLbl=body.is_label?1:0;
              if(isLbl){
                for(const c of rawCols){
                  if(!Number(c.is_virtual)&&String(c.id)!==cid&&(String(c.type)==='image')===(String(target.type)==='image')){
                    overlay.overrides[String(c.id)]={...(overlay.overrides[String(c.id)]||{}),is_label:0};
                  }
                }
              }
              overlay.overrides[cid]={...(overlay.overrides[cid]||{}),label:nextLbl,is_label:isLbl};
              await saveOverlay();
              return {ok:true};
            }
            if(op==='virtual'){
              const col=(body.column&&typeof body.column==='object'?body.column:{}) as Record<string,unknown>;
              const orig=typeof body.original==='string'?body.original.trim():'';
              const vName=String(col.name||'').trim();
              const vLabel=String(col.label||'').trim();
              if(!IDENT.test(vName)||!vLabel)throw new AuthError('ชื่อคอลัมน์คำนวณไม่ถูกต้อง',400);
              if(rawCols.some(c=>String(c.name)===vName))throw new AuthError('ชื่อคอลัมน์ซ้ำกับคอลัมน์ของตารางต้นทาง',409);
              const entry={...col,name:vName,label:vLabel,is_virtual:1,is_key:0,is_unique:0,is_editable:0};
              const idx=overlay.virtuals.findIndex(v=>String(v.name)===(orig||vName));
              if(idx>=0)overlay.virtuals[idx]=entry;
              else overlay.virtuals.push(entry);
              await saveOverlay();
              return {ok:true};
            }
            if(op==='drop_virtual'){
              const vName=typeof body.name==='string'?body.name.trim():'';
              overlay.virtuals=overlay.virtuals.filter(v=>String(v.name)!==vName);
              await saveOverlay();
              return {ok:true};
            }
            if(op==='regen_preview'){
              const prevIds=new Set(overlay.snapshot.map(s=>Number(s.id)));
              const liveIds=new Set(physicalSnap.map(s=>Number(s.id)));
              const added=rawCols.filter(c=>!Number(c.is_virtual)&&!prevIds.has(Number(c.id))).map(c=>({name:String(c.name),label:String(c.label)}));
              const removed=overlay.snapshot.filter(s=>!liveIds.has(Number(s.id))).map(s=>({name:s.name,label:s.name}));
              const changed=physicalSnap.filter(s=>{const p=overlay.snapshot.find(x=>Number(x.id)===Number(s.id));return p&&(p.name!==s.name||p.type!==s.type||p.ref_table!==s.ref_table);}).map(s=>({name:s.name,label:s.name}));
              return {added,removed,changed,token:'pg_regen_ok'};
            }
            if(op==='regen'){
              overlay.snapshot=physicalSnap;
              await saveOverlay();
              return {ok:true};
            }
          }
          throw new AuthError('คำสั่ง Shared Tables ไม่ถูกต้อง',409);
        }));
        return authJsonResponse(request,result,token);
      }catch(error){return authFailure(error);}
    },

    async pdfTemplates(request:Request){
      try{
        const isWrite=request.method!=='GET';
        const {token,url,user,application,access}=await resolveAuth(request,isWrite);
        if(!access.builder)throw new AuthError('เฉพาะผู้พัฒนาแอปที่จัดการแม่แบบ PDF ได้',403);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);
        const appId=application.id,table=applicationTable(appId,'_pdf_templates');
        const initialize=(session:DatabaseSession)=>initializeSystemPdfTemplates(session,appId);

        if(request.method==='GET'){
          const list=await database.transaction(async session=>{
            await initialize(session);
            const items:StoredPdfTemplate[]=[];
            let after='';
            for(;;){
              const {rows}=await session.execute({kind:'select',table,columns:['name','config_json'],order:[{column:'name'}],filters:[{column:'name',operator:'gt',value:after}],limit:250});
              items.push(...rows.map(row=>JSON.parse(String(row.config_json)) as StoredPdfTemplate));
              if(rows.length<250)break;
              after=String(rows[rows.length-1].name);
            }
            return items.sort((a,b)=>a.label.localeCompare(b.label,'th')||a.name.localeCompare(b.name));
          });
          return authJsonResponse(request,list,token);
        }
        if(request.method==='DELETE'){
          const name=url.searchParams.get('name')||'';
          await database.transaction(session=>withAuditActor(user,'/api/pdf-templates',async()=>{
            await initialize(session);
            await lockSystemApplication(session,appId);
            const deleted=await session.execute({kind:'delete',table,filters:[eq('name',name)]});
            if(!deleted.affected)throw new AuthError('ไม่พบแม่แบบ PDF',404);
          }));
          return authJsonResponse(request,{ok:true},token);
        }

        const body=await request.json() as Record<string,unknown>;
        if(body.op==='preview'){
          const tpl=body.template as Partial<StoredPdfTemplate>|undefined;
          const id=Number(body.id);
          if(!tpl||typeof tpl.table_name!=='string'||!IDENT.test(tpl.table_name))throw new AuthError('แม่แบบ PDF ไม่ถูกต้อง',400);
          if(!Number.isSafeInteger(id)||id<1)throw new AuthError('ระบุ id ข้อมูลตัวอย่างเป็นจำนวนเต็มบวก',400);
          const report=await database.transaction(session=>buildSystemPdfReport(session,{application,user,access},tpl,id));
          const html=await inspectPdfPreview(report.html,report.template.orientation);
          return authJsonResponse(request,{html},token);
        }

        const name=typeof body.name==='string'?body.name.trim():'';
        const label=typeof body.label==='string'&&body.label.trim()?body.label.trim():name;
        const tableName=typeof body.table_name==='string'?body.table_name.trim():'';
        if(!IDENT.test(name)||!IDENT.test(tableName))throw new AuthError('ชื่อแม่แบบหรือตารางไม่ถูกต้อง',400);
        const orientation=body.orientation==='landscape'?'landscape':'portrait';
        const columns=Array.isArray(body.columns)?body.columns.map(String):[];
        const template:StoredPdfTemplate={
          name,label,table_name:tableName,
          title_expr:typeof body.title_expr==='string'?body.title_expr:'',
          columns,orientation,
          related:Array.isArray(body.related)?body.related:[],
          ...(body.layout?{layout:body.layout}:{}),
        };
        await database.transaction(session=>withAuditActor(user,'/api/pdf-templates',async()=>{
          await initialize(session);
          await lockSystemApplication(session,appId);
          const validated=await systemPdfTemplate(session,{application,user,access},template);
          const filters=[eq('name',name)];
          const exists=(await session.execute({kind:'select',table,columns:['name'],filters,limit:1})).rows.length>0;
          if(request.method==='POST'&&exists)throw new AuthError('มีแม่แบบ PDF ชื่อนี้อยู่แล้ว',409);
          if(request.method==='PUT'&&!exists)throw new AuthError('ไม่พบแม่แบบ PDF',404);
          const values=pdfValues(validated.template);
          if(exists)await session.execute({kind:'update',table,values,filters});
          else await session.execute({kind:'insert',table,values});
        }));
        return authJsonResponse(request,template,token,request.method==='POST'?201:200);
      }catch(error){return authFailure(error);}
    },

    async bulkExecute(request:Request){
      try{
        const isPost=request.method==='POST';
        const {token,url,user,application,access}=await resolveAuth(request,isPost);
        if(!application)throw new AuthError('กรุณาเลือกแอป',400);
        const context:ManagedRuntimeContext={user,application,access};
        const g=globalThis as typeof globalThis&{__sysBulkRuns?:Map<string,{status:string;processed:number;total:number;success:number;succeeded:number;failed:number;skipped:number;results:{rowId:number;id:number;status:'success'|'failed';ok:boolean;code?:string;error?:string}[];expires:number}>};
        const bulkRuns=g.__sysBulkRuns??=new Map();
        const now=Date.now();
        for(const [k,v] of bulkRuns)if(v.expires<now)bulkRuns.delete(k);

        if(!isPost){
          const idempotencyKey=url.searchParams.get('idempotencyKey')?.trim()||'';
          if(idempotencyKey){
            const key=`${application.id}:${user.id}:${idempotencyKey}`;
            const run=bulkRuns.get(key);
            return authJsonResponse(request,run?{status:run.status,processed:run.processed,total:run.total,success:run.success,failed:run.failed,skipped:run.skipped,results:run.results}:{status:'unknown',processed:0,total:0,success:0,failed:0,skipped:0,results:[]},token);
          }
          const viewName=url.searchParams.get('view')||'';
          const data=await database.transaction(async session=>{
            let tableName='';
            if(viewName&&IDENT.test(viewName)){
              const v=(await session.execute({
                kind:'select',table:applicationTable(application.id,'_views'),
                columns:['table_name'],filters:[eq('name',viewName)],limit:1,
              })).rows[0];
              tableName=String(v?.table_name||'');
            }
            const rows=(await session.execute({
              kind:'select',table:applicationTable(application.id,'_actions'),
              columns:['name','label','table_name','kind','confirmation','values_json'],
              filters:tableName?[eq('table_name',tableName)]:undefined,
              order:[{column:'label'},{column:'name'}],limit:200,
            })).rows
              .filter(a=>['set','delete','grouped','automation'].includes(String(a.kind))&&tableAccess(access,String(a.table_name)).read&&(access.owner||access.builder||access.actions.includes(String(a.name))))
              .map(a=>{
                let fields:string[]=[];
                try{
                  const parsed=JSON.parse(String(a.values_json||'{}'));
                  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))fields=Object.keys(parsed);
                }catch{}
                return {
                  name:String(a.name),
                  label:String(a.label??a.name),
                  table_name:String(a.table_name),
                  kind:String(a.kind),
                  confirmation:String(a.confirmation??''),
                  fields,
                };
              });
            return {dataEpoch:String(Date.now()),actions:rows};
          });
          return authJsonResponse(request,data,token);
        }

        const body=await request.json() as Record<string,unknown>;
        const idempotencyKey=typeof body.idempotencyKey==='string'?body.idempotencyKey.trim():'';
        const cacheKey=idempotencyKey?`${application.id}:${user.id}:${idempotencyKey}`:'';
        if(cacheKey&&bulkRuns.has(cacheKey)){
          const existing=bulkRuns.get(cacheKey)!;
          return authJsonResponse(request,existing,token,existing.status==='running'?202:200);
        }

        const actionName=typeof body.actionId==='string'?body.actionId.trim()
          :(typeof body.action==='string'?body.action.trim()
          :(typeof body.action_name==='string'?body.action_name.trim():''));
        const rawIds=Array.isArray(body.rowIds)?body.rowIds:body.ids;
        if(!IDENT.test(actionName))throw new AuthError('ชื่อ Action ไม่ถูกต้อง',400);
        if(!Array.isArray(rawIds)||!rawIds.length||rawIds.length>200)throw new AuthError('เลือกแถวสำหรับทำรายการชุดได้ 1–200 รายการ',400);
        const ids=[...new Set(rawIds.map(Number))];
        if(ids.some(id=>!Number.isSafeInteger(id)||id<1))throw new AuthError('รหัสแถวไม่ถูกต้อง',400);

        const state={
          status:'running',
          action:actionName,
          total:ids.length,
          success:0,
          succeeded:0,
          failed:0,
          skipped:0,
          processed:0,
          results:[] as {rowId:number;id:number;status:'success'|'failed';ok:boolean;code?:string;error?:string}[],
          expires:Date.now()+15*60_000,
        };
        if(cacheKey)bulkRuns.set(cacheKey,state);

        for(const id of ids){
          try{
            await database.transaction(session=>withAuditActor(user,'/api/actions/bulk-execute',()=>
              executeSystemAction(session,context,actionName,id),
            ));
            state.success++;
            state.succeeded++;
            state.results.push({rowId:id,id,status:'success',ok:true});
          }catch(error){
            state.failed++;
            const status=error instanceof AuthError?error.status:500;
            const code=status===403?'PERMISSION_DENIED':status===404?'ROW_NOT_FOUND':status===409?'ACTION_NOT_AVAILABLE':status===400||status===422?'VALIDATION_ERROR':'DATABASE_ERROR';
            state.results.push({rowId:id,id,status:'failed',ok:false,code,error:error instanceof Error?error.message:'ทำรายการไม่สำเร็จ'});
          }
          state.processed++;
        }
        state.status='completed';
        state.expires=Date.now()+15*60_000;
        return authJsonResponse(request,state,token);
      }catch(error){return authFailure(error);}
    },

    async backupRestore(request:Request){
      try{
        const {token,user,access}=await resolveAuth(request,true);
        if(!access.owner)throw new AuthError('เฉพาะเจ้าของระบบที่กู้คืนข้อมูลสำรองได้',403);
        const g=globalThis as typeof globalThis&{__sysPendingRestores?:Map<string,{name:string;envelope:string;userId:number;expires:number}>};
        const pendingRestores=g.__sysPendingRestores??=new Map();
        const now=Date.now();
        for(const [k,v] of pendingRestores)if(v.expires<now)pendingRestores.delete(k);

        if(request.method==='DELETE'){
          const body=await request.json().catch(()=>({})) as Record<string,unknown>;
          if(typeof body.token==='string')pendingRestores.delete(body.token);
          return authJsonResponse(request,{ok:true},token);
        }
        if(!backupConfig)throw new AuthError('ยังไม่ได้ตั้งค่า SYSTEM_BACKUP_DIR และ SYSTEM_BACKUP_KEY',409);

        const buildSummary=(info:ReturnType<typeof inspectSystemFoundationBackup>)=>{
          const viewCount=info.tables.filter(t=>t.name.endsWith('_views')).reduce((s,t)=>s+t.rows,0);
          const roleCount=info.tables.filter(t=>t.name.endsWith('_roles')&&t.name!=='_roles').reduce((s,t)=>s+t.rows,0);
          const appCount=info.tables.find(t=>t.name==='_applications')?.rows??1;
          const apps=Array.from({length:Math.max(1,appCount)},(_,i)=>({
            id:i===0?'default':`app_${i+1}`,
            label:i===0?'แอปหลัก':`แอป #${i+1}`,
            views:i===0?viewCount:0,
          }));
          return {
            apps,
            roles:roleCount,
            rows:info.totalRows,
            views:viewCount,
            images:0,
            files:0,
            tables:info.tables.map(t=>({name:t.name,label:t.name,rows:t.rows})),
          };
        };

        const contentType=request.headers.get('content-type')||'';
        if(contentType.includes('multipart/form-data')){
          const form=await request.formData();
          const file=form.get('file');
          if(!file||typeof file==='string')throw new AuthError('กรุณาเลือกไฟล์สำรอง',400);
          const envelope=await file.text();
          let info:ReturnType<typeof inspectSystemFoundationBackup>;
          try{info=inspectSystemFoundationBackup(envelope,backupConfig.encryptionKey);}
          catch{throw new AuthError('ไฟล์สำรองไม่ถูกต้องหรือไม่ใช่ไฟล์สำรอง PostgreSQL ที่เข้ารหัสด้วยคีย์นี้',400);}
          const restoreToken=randomUUID();
          pendingRestores.set(restoreToken,{name:file.name,envelope,userId:user.id,expires:Date.now()+15*60_000});
          return authJsonResponse(request,{ok:true,token:restoreToken,name:file.name,summary:buildSummary(info),...info},token);
        }

        const body=await request.json() as Record<string,unknown>;
        const op=typeof body.op==='string'?body.op:'inspect';

        if(op==='restore'){
          if(body.confirmation!=='กู้คืน'&&body.confirmation!=='กู้คืนข้อมูล'){
            throw new AuthError('กรุณายืนยันด้วยข้อความ กู้คืน',400);
          }
          let name='';
          let envelope='';
          if(typeof body.token==='string'&&body.token.trim()){
            const staged=pendingRestores.get(body.token.trim());
            if(!staged||staged.userId!==user.id)throw new AuthError('ผลตรวจไฟล์หมดอายุ กรุณาตรวจไฟล์ใหม่',409);
            name=staged.name;
            envelope=staged.envelope;
          }else{
            name=typeof body.name==='string'?body.name.trim():'';
            if(!name||!/^[A-Za-z0-9._-]+$/.test(name)||name.includes('..'))throw new AuthError('ชื่อไฟล์สำรองไม่ถูกต้อง',400);
            const fullPath=join(backupConfig.directory,name);
            if(!existsSync(fullPath))throw new AuthError('ไม่พบไฟล์สำรอง',404);
            envelope=readFileSync(fullPath,'utf8');
          }
          const restored=await withAuditActor(user,'/api/backups/restore',()=>
            restoreSystemFoundationBackup(database,envelope,backupConfig.encryptionKey),
          );
          if(typeof body.token==='string')pendingRestores.delete(body.token.trim());
          return authJsonResponse(request,{ok:true,name,restored,redirect:'/login'},token);
        }

        const name=typeof body.name==='string'?body.name.trim():'';
        if(!name||!/^[A-Za-z0-9._-]+$/.test(name)||name.includes('..'))throw new AuthError('ชื่อไฟล์สำรองไม่ถูกต้อง',400);
        const fullPath=join(backupConfig.directory,name);
        if(!existsSync(fullPath))throw new AuthError('ไม่พบไฟล์สำรอง',404);
        const envelope=readFileSync(fullPath,'utf8');

        if(op==='inspect'){
          const info=inspectSystemFoundationBackup(envelope,backupConfig.encryptionKey);
          const restoreToken=randomUUID();
          pendingRestores.set(restoreToken,{name,envelope,userId:user.id,expires:Date.now()+15*60_000});
          return authJsonResponse(request,{ok:true,token:restoreToken,name,summary:buildSummary(info),...info},token);
        }
        throw new AuthError('คำสั่งกู้คืนรองรับ inspect และ restore',400);
      }catch(error){return authFailure(error);}
    },
  };
}
