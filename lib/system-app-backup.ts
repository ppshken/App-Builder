import {createHash,randomUUID} from 'node:crypto';
import {rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {transformApplicationRow} from './application-clone-config';
import {APPLICATION_CONFIG_TABLES,applicationTable,validApplicationId} from './application-context';
import {AuthError} from './auth-error';
import type {AuthUser} from './auth';
import type {Column} from './columns';
import type {DatabaseSchemaCommand,DatabaseSession,DatabaseValue} from './database-core';
import {normalizeTransferRow,type TransferCell} from './database-transfer-values';
import {planManagedSchema} from './managed-schema';
import {scanManagedTransfer} from './managed-transfer-scan';
import {decryptPostgresSecret,encryptPostgresSecret} from './postgres-secrets';
import {applicationEq as eq} from './system-application-access';
import {systemApplicationCard} from './system-application-catalog';
import {provisionNamedSystemApplication} from './system-application-management';
import {readSystemMedia,writeSystemMedia,type SystemMediaRecord} from './system-media-store';
import {SYSTEM_FOUNDATION_BASE_MIGRATIONS} from './system-metadata-schema';
import {systemMetadataRows} from './system-metadata-reader';

type Values=Record<string,DatabaseValue>;
type Definition=Extract<DatabaseSchemaCommand,{kind:'createTable'}>;
type ArchiveTable={metadata:Values;columns:Values[];rows:TransferCell[][];floor:string};
type Account={id:string;email:string;username:string};
type ArchivedMedia=Omit<SystemMediaRecord,'data'>&{base64:string;sha256:string};
type Archive={
  version:1;schema:string;source:{id:string;label:string;description:string};tables:ArchiveTable[];
  config:Record<string,Values[]>;accounts:Account[];media:ArchivedMedia[];
};

const configNames=APPLICATION_CONFIG_TABLES.filter(name=>!['_table_overlays','_automation_jobs','_app_versions','_user_setting_values','_role_actions'].includes(name));
const roleNames=['_application_local_roles','_application_role_tables','_application_role_actions','_application_role_rows','_application_members'];
const definitions=new Map(SYSTEM_FOUNDATION_BASE_MIGRATIONS.flatMap(migration=>migration.commands)
  .filter((command):command is Definition=>command.kind==='createTable').map(command=>[command.table,command]));
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const definition=(table:string)=>definitions.get(table)!;
const schema=sha(JSON.stringify(['_tables','_columns',...configNames,...roleNames].map(definition)));
const mediaPattern=/\/api\/(images|files)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?![\w-])/gi;
const maxRows=250000;
const maxPlainBytes=128*1024*1024;
export const MAX_SYSTEM_APP_BACKUP_BYTES=180*1024*1024;
const envelopeScope='system-application-backup';
const SQLITE_MAGIC=Buffer.from('SQLite format 3\0','ascii');

export function isSqliteBackupBuffer(buffer:Buffer){
  return buffer.length>=16&&buffer.subarray(0,16).equals(SQLITE_MAGIC);
}

export function importSqliteAppBackup(buffer:Buffer,key:string):{archive:Archive;envelope:string}{
  if(!isSqliteBackupBuffer(buffer))throw new AuthError('ไฟล์ไม่ใช่ฐานข้อมูล SQLite ที่ถูกต้อง',422);
  if(buffer.length>MAX_SYSTEM_APP_BACKUP_BYTES)throw new AuthError('ไฟล์สำรองรายแอปใหญ่เกินขนาดที่รองรับ',413);
  const tmpPath=join(tmpdir(),'app-sqlite-import-'+randomUUID()+'.db');
  writeFileSync(tmpPath,buffer,{mode:0o600});
  let db:Database.Database|undefined;
  try{
    db=new Database(tmpPath,{readonly:true,fileMustExist:true});
    const existing=new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]).map(r=>r.name));
    if(!existing.has('_applications')||!existing.has('_tables')||!existing.has('_columns')){
      throw new AuthError('ไฟล์ SQLite ไม่ใช่ไฟล์สำรองรายแอปของระบบ',422);
    }
    const apps=db.prepare('SELECT id,label,description FROM _applications').all() as {id:string;label:string;description:string}[];
    if(apps.length!==1||apps[0].id!=='default'){
      throw new AuthError('กรุณาเลือกไฟล์สำรองรายแอป (.app.db) ไม่ใช่ไฟล์สำรองทั้งระบบ',422);
    }
    const appRow=apps[0];
    const readTableRows=(table:string,logical:string,whereClause='',params:unknown[]=[]):Values[]=>{
      if(!existing.has(table))return [];
      const tableCols=new Set((db!.prepare('PRAGMA table_info("'+table+'")').all() as {name:string}[]).map(c=>c.name));
      const targetCols=definition(logical).columns.map(c=>c.name).filter(c=>tableCols.has(c));
      if(!targetCols.length)return [];
      const sql='SELECT '+targetCols.map(c=>'"'+c+'"').join(',')+' FROM "'+table+'"'+(whereClause?' WHERE '+whereClause:'');
      return db!.prepare(sql).all(...params) as Values[];
    };
    const config:Archive['config']=Object.create(null);
    for(const logical of configNames){
      config[logical]=readTableRows(logical,logical);
    }
    for(const logical of roleNames){
      config[logical]=readTableRows(logical,logical,'app_id=?',['default']);
    }
    const appSettingsLabel=config._app_settings?.[0]?.name;
    const source={
      id:'default',
      label:String(appSettingsLabel||appRow.label||'แอปที่นำเข้า'),
      description:String(appRow.description??''),
    };
    const rawTables=readTableRows('_tables','_tables').sort((a,b)=>String(a.name).localeCompare(String(b.name)));
    if(rawTables.length>200)throw new AuthError('ไฟล์สำรองรายแอปมีจำนวนตารางเกิน 200 ตาราง',422);
    const tableNames=new Set(rawTables.map(t=>String(t.name)));
    const stagedTables:{metadata:Values;name:string;columns:Values[]}[]=[];
    for(const tableMeta of rawTables){
      const name=String(tableMeta.name);
      if(String(tableMeta.source_kind||'INTERNAL_DATABASE')!=='INTERNAL_DATABASE'){
        throw new AuthError('ยังไม่รองรับการนำเข้าตารางภายนอกจากไฟล์ .app.db: '+name,409);
      }
      const columns=readTableRows('_columns','_columns','table_name=?',[name])
        .sort((a,b)=>Number(a.pos??0)-Number(b.pos??0)||Number(a.id??0)-Number(b.id??0));
      if(columns.some(c=>c.ref_table&&!tableNames.has(String(c.ref_table)))){
        throw new AuthError('พบคอลัมน์อ้างอิงตารางที่อยู่นอกชุดสำรองในตาราง '+name,409);
      }
      stagedTables.push({metadata:tableMeta,name,columns});
    }
    const planned=stagedTables.length
      ? planManagedSchema(stagedTables.map(t=>({name:t.name,columns:t.columns as unknown as Column[]}))).tables
      : [];
    const tables:ArchiveTable[]=[];
    let totalRowCount=0;
    for(const [index,staged] of stagedTables.entries()){
      const {metadata:tableMeta,name,columns}=staged;
      const physicalCols=planned[index].columns.map(c=>c.name);
      const rows:TransferCell[][]=[];
      let floor='0';
      if(existing.has('t_'+name)){
        const physRows=db.prepare('SELECT '+physicalCols.map(c=>'"'+c+'"').join(',')+' FROM "t_'+name+'" ORDER BY id').all() as Record<string,unknown>[];
        totalRowCount+=physRows.length;
        if(totalRowCount>maxRows)throw new AuthError('ไฟล์สำรองรายแอปมีจำนวนแถวรวมเกิน '+maxRows.toLocaleString()+' แถว',413);
        for(const r of physRows){
          rows.push(physicalCols.map(col=>{
            const v=r[col];
            if(v===undefined||v===null)return null;
            if(v instanceof Uint8Array)return Buffer.from(v).toString('base64');
            if(typeof v==='boolean')return v?1:0;
            if(typeof v==='string'||typeof v==='number')return v;
            return String(v);
          }));
        }
        if(existing.has('sqlite_sequence')){
          const seq=db.prepare('SELECT seq FROM sqlite_sequence WHERE name=?').get('t_'+name) as {seq?:number}|undefined;
          if(seq?.seq!==undefined&&seq.seq!==null)floor=String(seq.seq);
        }
        if(floor==='0'&&physRows.length){
          floor=String(physRows[physRows.length-1].id??0);
        }
      }
      tables.push({metadata:tableMeta,columns,rows,floor});
    }
    const accounts:Account[]=existing.has('_users')
      ? (db.prepare('SELECT id,email,username FROM _users').all() as {id:unknown;email:unknown;username:unknown}[])
          .map(u=>({id:String(u.id),email:String(u.email??''),username:String(u.username??'')}))
      : [];
    const catalogMap=new Map<string,{folder:string;original_name:string;created_at:number|null}>();
    if(existing.has('_media_catalog')){
      for(const row of db.prepare('SELECT kind,id,folder,original_name,created_at FROM _media_catalog').all() as Record<string,unknown>[]){
        catalogMap.set(String(row.kind)+':'+String(row.id),{
          folder:String(row.folder??''),
          original_name:String(row.original_name??''),
          created_at:row.created_at==null?null:Number(row.created_at),
        });
      }
    }
    const media:ArchivedMedia[]=[];
    if(existing.has('_images')){
      for(const row of db.prepare('SELECT id,mime,data FROM _images').all() as {id:string;mime:string;data:Buffer}[]){
        if(!row.data)continue;
        const data=Buffer.from(row.data);
        const meta=catalogMap.get('image:'+row.id);
        media.push({
          kind:'image',id:String(row.id),name:meta?.original_name||String(row.id),
          mime:String(row.mime||'image/png'),size:data.length,app_id:'default',user_id:null,
          table_name:'',column_name:'',purpose:'',folder:meta?.folder||'',
          created_at:meta?.created_at??null,sha256:sha(data),base64:data.toString('base64'),
        });
      }
    }
    if(existing.has('_files')){
      for(const row of db.prepare('SELECT id,name,mime,data FROM _files').all() as {id:string;name:string;mime:string;data:Buffer}[]){
        if(!row.data)continue;
        const data=Buffer.from(row.data);
        const meta=catalogMap.get('file:'+row.id);
        media.push({
          kind:'file',id:String(row.id),name:String(row.name||meta?.original_name||row.id),
          mime:String(row.mime||'application/octet-stream'),size:data.length,app_id:'default',user_id:null,
          table_name:'',column_name:'',purpose:'',folder:meta?.folder||'',
          created_at:meta?.created_at??null,sha256:sha(data),base64:data.toString('base64'),
        });
      }
    }
    const archive:Archive={version:1,schema,source,tables,config,accounts,media};
    const clear=JSON.stringify(archive);
    if(Buffer.byteLength(clear)>maxPlainBytes)throw new AuthError('ไฟล์สำรองรายแอปมีขนาดเกิน 32 MB ก่อนเข้ารหัส',413);
    const envelope=encryptPostgresSecret(clear,key,envelopeScope,'v1');
    return {archive,envelope};
  }catch(error){
    if(error instanceof AuthError)throw error;
    throw new AuthError('อ่านไฟล์สำรอง SQLite (.app.db) ไม่สำเร็จ: '+(error instanceof Error?error.message:'ไฟล์เสียหาย'),422);
  }finally{
    try{db?.close();}catch{/* ignore */}
    try{rmSync(tmpPath,{force:true});}catch{/* ignore */}
  }
}

async function metadata(session:DatabaseSession,table:string,logical=table,filters:Parameters<typeof systemMetadataRows>[3]=[]){
  const def=definition(logical);
  return await systemMetadataRows(session,table,def.columns.map(column=>column.name),filters,def.primaryKey) as Values[];
}

export async function systemAppBackupPlan(session:DatabaseSession,appId:string){
  if(!validApplicationId(appId))throw new AuthError('รหัสแอปไม่ถูกต้อง');
  const {rows:[app]}=await session.execute({kind:'select',table:'_applications',columns:['id','label','description'],filters:[eq('id',appId)],limit:1});
  if(!app)throw new AuthError('ไม่พบแอป',404);
  const {rows:[settings]}=await session.execute({kind:'select',table:applicationTable(appId,'_app_settings'),
    columns:['name'],filters:[eq('id',1)],limit:1});
  const owned=await metadata(session,'_tables','_tables',[eq('owner_app_id',appId)]);
  const ownedNames=new Set(owned.map(table=>String(table.name)));
  const datasetShared=(await systemMetadataRows(session,'_application_datasets',['table_name'],[eq('app_id',appId)],['table_name']))
    .map(grant=>String(grant.table_name));
  const tableShared=(await session.execute({
    kind:'select',table:'_table_shares',columns:['table_name'],filters:[eq('target_app_id',appId)],limit:200,
  })).rows.map(r=>String(r.table_name));
  const sharedNames=[...new Set([...datasetShared,...tableShared])].filter(name=>!ownedNames.has(name));
  const internalOwned=owned.filter(table=>String(table.source_kind||'INTERNAL_DATABASE')==='INTERNAL_DATABASE'&&!table.source_id);
  const supported=internalOwned.length<=200;
  const tables=[];
  for(const table of internalOwned){
    const name=String(table.name);
    const rows=Number((await session.execute({kind:'countRows',table:'t_'+name})).rows[0].count);
    tables.push({name,label:String(table.label),rows,shared:false});
  }
  for(const sharedName of sharedNames){
    const tbl=(await session.execute({kind:'select',table:'_tables',columns:['name','label'],filters:[eq('name',sharedName)],limit:1})).rows[0];
    if(tbl){
      const rows=Number((await session.execute({kind:'countRows',table:'t_'+sharedName})).rows[0]?.count??0);
      tables.push({name:sharedName,label:String(tbl.label||sharedName),rows,shared:true});
    }
  }
  const ownedTotal=tables.filter(t=>!t.shared).reduce((sum,table)=>sum+table.rows,0);
  const mediaCountRes=await session.execute({kind:'aggregate',table:'_system_media',fn:'COUNT',filters:[eq('app_id',appId)]});
  const mediaBytesRes=await session.execute({kind:'aggregate',table:'_system_media',fn:'SUM',column:'size',filters:[eq('app_id',appId)]});
  const mediaCount=Number(mediaCountRes.rows[0]?.value??0);
  const mediaBytes=Number(mediaBytesRes.rows[0]?.value??0);
  return {
    app:{id:appId,label:String(settings?.name||app.label),description:String(app.description??'')},
    tables,
    metadata:internalOwned,
    sharedNames,
    mediaCount,
    mediaBytes,
    recommendSkipMedia:mediaBytes>64*1024*1024,
    supported:supported&&ownedTotal<=maxRows,
    reason:supported?(ownedTotal>maxRows?`สำรองรายแอปได้สูงสุด ${maxRows.toLocaleString()} แถวต่อไฟล์`:''):'จำนวนตารางเกิน 200 ตารางต่อแอป',
  };
}

export async function exportSystemAppBackup(session:DatabaseSession,appId:string,key:string,opts?:{includeMedia?:boolean}){
  const includeMedia=opts?.includeMedia!==false;
  await session.execute({kind:'migrationLock'});
  const plan=await systemAppBackupPlan(session,appId);
  if(!plan.supported)throw new AuthError(plan.reason,409);
  const config:Archive['config']=Object.create(null);
  let bytes=0;
  const budget=(value:unknown)=>{
    bytes+=Buffer.byteLength(JSON.stringify(value));
    if(bytes>maxPlainBytes)throw new AuthError('ไฟล์สำรองรายแอปมีขนาดเกิน 128 MB ก่อนเข้ารหัส · แนะนำให้ปิดตัวเลือก "รวมไฟล์รูปภาพ" แล้วสำรองโฟลเดอร์ media-objects แยก',413);
  };
  const urls=new Set<string>(),accountIds=new Set<string>();
  const scan=(value:unknown)=>{
    if(typeof value==='string')for(const match of value.matchAll(mediaPattern))urls.add(match[0].toLowerCase());
    else if(value&&typeof value==='object')for(const item of Object.values(value))scan(item);
  };
  for(const logical of configNames){
    const rows=await metadata(session,applicationTable(appId,logical),logical);
    budget(rows);scan(rows);config[logical]=rows;
  }
  for(const logical of roleNames){
    const rows=await metadata(session,logical,logical,[eq('app_id',appId)]);
    if(logical==='_application_members')for(const row of rows)accountIds.add(String(row.user_id));
    budget(rows);scan(rows);config[logical]=rows;
  }
  const tables:ArchiveTable[]=[],inputs=[];
  for(const table of plan.metadata){
    const name=String(table.name);
    const columns=(await metadata(session,'_columns','_columns',[eq('table_name',name)])).sort((a,b)=>Number(a.pos)-Number(b.pos)||Number(a.id)-Number(b.id));
    const row={metadata:table,columns,rows:[] as TransferCell[][],floor:'0'};
    budget(table);budget(columns);scan(columns);
    tables.push(row);
    inputs.push({name,columns:columns as unknown as Column[]});
  }
  const externalRefs=new Set<string>(plan.sharedNames);
  for(const item of tables){
    for(const col of item.columns){
      if(col.type==='ref'&&typeof col.ref_table==='string'&&col.ref_table&&!plan.metadata.some(m=>String(m.name)===col.ref_table)){
        externalRefs.add(col.ref_table);
      }
    }
  }
  const physical=inputs.length?planManagedSchema(inputs,[...externalRefs]).tables:[];
  for(const [index,table] of physical.entries()){
    const item=tables[index],columnNames=table.columns.map(column=>column.name);
    const actual=(await session.execute({kind:'columnNames',table:table.table})).rows.map(row=>String(row.name));
    if(actual.length!==columnNames.length||columnNames.some(name=>!actual.includes(name)))throw new AuthError('โครงสร้างตารางจริงเปลี่ยน กรุณาตรวจคอลัมน์ก่อนสำรอง',409);
    const users=new Set(item.columns.filter(column=>!column.is_virtual&&column.type==='user').map(column=>column.name));
    await scanManagedTransfer(session,table,async rows=>{
      budget(rows);scan(rows);
      for(const row of rows)for(const [index,value] of row.entries())if(value!==null&&users.has(columnNames[index]))accountIds.add(String(value));
      item.rows.push(...rows);
    });
    item.floor=String((await session.execute({kind:'identityState',table:table.table,column:'id'})).rows[0].floor);
  }
  const accounts:Account[]=[];
  const ids=[...accountIds];
  for(let offset=0;offset<ids.length;offset+=250){
    const {rows}=await session.execute({kind:'select',table:'_users',columns:['id','email','username'],textColumns:['id'],
      filters:[{column:'id',operator:'in',values:ids.slice(offset,offset+250)}],limit:250});
    for(const row of rows)accounts.push({id:String(row.id),email:String(row.email??''),username:String(row.username??'')});
  }
  budget(accounts);
  const media:ArchivedMedia[]=[];
  if(includeMedia){
    for(const url of urls){
      const [,kind,id]=url.match(new RegExp(mediaPattern.source,'i'))!;
      const found=await readSystemMedia(session,kind.toLowerCase()==='images'?'image':'file',id);
      if(!found)continue;
      const {data,...record}=found;
      if(bytes+Math.ceil(data.length/3)*4>maxPlainBytes){
        throw new AuthError('ไฟล์สำรองรายแอปมีขนาดเกิน 128 MB เมื่อรวมรูปภาพ · กรุณายกเลิกติ๊ก "รวมไฟล์รูปภาพ/ไฟล์แนบ" แล้วสำรองโฟลเดอร์ data/media-objects แยก',413);
      }
      const entry={...record,sha256:sha(data),base64:data.toString('base64')};
      budget(entry);media.push(entry);
    }
  }
  const archive:Archive={version:1,schema,source:plan.app,tables,config,accounts,media};
  const clear=JSON.stringify(archive);
  if(Buffer.byteLength(clear)>maxPlainBytes)throw new AuthError('ไฟล์สำรองรายแอปมีขนาดเกิน 128 MB ก่อนเข้ารหัส',413);
  return encryptPostgresSecret(clear,key,envelopeScope,'v1');
}

export function openSystemAppBackup(envelope:string,key:string):Archive{
  if(Buffer.byteLength(envelope)>MAX_SYSTEM_APP_BACKUP_BYTES)throw new AuthError('ไฟล์สำรองรายแอปใหญ่เกินขนาดที่รองรับ',413);
  let archive:Archive;
  try{archive=JSON.parse(decryptPostgresSecret(envelope,key,envelopeScope,'v1')) as Archive;}
  catch{throw new AuthError('ไฟล์สำรองรายแอปไม่ถูกต้องหรือใช้กุญแจเข้ารหัสคนละชุด',422);}
  if(archive?.version!==1||archive.schema!==schema||!validApplicationId(archive.source?.id)||
    !Array.isArray(archive.tables)||archive.tables.length>200||!Array.isArray(archive.accounts)||!Array.isArray(archive.media)||
    archive.tables.reduce((n,table)=>n+table.rows.length,0)>maxRows){
    throw new AuthError('รุ่นหรือโครงสร้างไฟล์สำรองรายแอปไม่รองรับ',422);
  }
  for(const item of archive.media){
    const data=Buffer.from(item.base64,'base64');
    if(data.length!==Number(item.size)||sha(data)!==item.sha256)throw new AuthError('ไฟล์แนบในสำเนาไม่ผ่านการตรวจ SHA-256',422);
  }
  return archive;
}

async function resolveAccounts(session:DatabaseSession,accounts:Account[]){
  const mapped=new Map<string,{id:string;role:string}>();
  for(const account of accounts){
    const value=account.email||account.username;
    if(!value)continue;
    const filters=[{column:account.email?'email':'username',operator:'asciiEq' as const,value}];
    const {rows}=await session.execute({kind:'select',table:'_users',columns:['id','role'],textColumns:['id'],filters,limit:2});
    if(rows.length===1)mapped.set(account.id,{id:String(rows[0].id),role:String(rows[0].role)});
  }
  return mapped;
}

export async function inspectSystemAppBackup(session:DatabaseSession,archive:Archive){
  const mapped=await resolveAccounts(session,archive.accounts);
  const tables=archive.tables.map(item=>({name:String(item.metadata.name),label:String(item.metadata.label),rows:item.rows.length}));
  return {appName:archive.source.label,tables,rows:tables.reduce((n,table)=>n+table.rows,0),
    images:archive.media.filter(item=>item.kind==='image').length,files:archive.media.filter(item=>item.kind==='file').length,
    accounts:{matched:mapped.size,unmatched:archive.accounts.length-mapped.size}};
}

export async function restoreSystemAppBackup(session:DatabaseSession,archive:Archive,user:AuthUser,label:unknown){
  const app=await provisionNamedSystemApplication(session,label,archive.source.description);
  const accounts=await resolveAccounts(session,archive.accounts);
  const mapping:Record<string,string>=Object.create(null);
  for(const [index,item] of archive.tables.entries()){
    const name=String(item.metadata.name);
    const baseName=name.replace(/^c_[0-9a-f]{8}_\d+_/,'');
    mapping[name]='c_'+app.id.slice(2,10)+'_'+index+'_'+baseName.slice(0,24);
  }
  const mediaUrls=new Map<string,string>();
  for(const item of archive.media){
    const {base64,sha256:_,...meta}=item,id=randomUUID();
    const route='/api/'+(meta.kind==='image'?'images':'files')+'/';
    mediaUrls.set((route+meta.id).toLowerCase(),route+id);
    await writeSystemMedia(session,{...meta,id,app_id:app.id,user_id:user.id,table_name:mapping[meta.table_name]||'',data:Buffer.from(base64,'base64')});
  }
  const replaceMedia=(value:DatabaseValue)=>typeof value==='string'?value.replace(mediaPattern,url=>mediaUrls.get(url.toLowerCase())||url):value;
  const rewrite=(row:Values,logical:string)=>transformApplicationRow(
    Object.fromEntries(Object.entries(row).map(([key,value])=>[key,replaceMedia(value)])),mapping,logical) as Values;
  const entries=archive.tables.map(item=>{
    const name=mapping[String(item.metadata.name)];
    const columns=item.columns.map(({id:_,...values})=>rewrite(values,'_columns'));
    return {name,columns,source:item,values:{...rewrite(item.metadata,'_tables'),name,owner_app_id:app.id}};
  });
  if(entries.length){
    const restoredNames=new Set(entries.map(e=>e.name));
    const existingRefs=new Set<string>();
    for(const entry of entries){
      for(const col of entry.columns){
        if(col.type==='ref'&&typeof col.ref_table==='string'&&col.ref_table&&!restoredNames.has(col.ref_table)){
          existingRefs.add(col.ref_table);
        }
      }
    }
    const plan=planManagedSchema(entries.map(entry=>({name:entry.name,columns:entry.columns as unknown as Column[]})),[...existingRefs]);
    for(const entry of entries)await session.execute({kind:'insert',table:'_tables',values:entry.values});
    for(const entry of entries)for(const column of entry.columns)await session.execute({kind:'insert',table:'_columns',values:column});
    await session.execute({kind:'createManagedSchema',...plan});
    await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:true});
    for(const [index,table] of plan.tables.entries()){
      const {source,columns}=entries[index],users=new Set(columns.filter(column=>column.type==='user').map(column=>column.name));
      const names=table.columns.map(column=>column.name),hash=createHash('sha256');
      const size=Math.min(250,Math.floor(20000/names.length));
      for(let offset=0;offset<source.rows.length;offset+=size){
        const rows=source.rows.slice(offset,offset+size).map(row=>normalizeTransferRow(table,row.map((value,index)=>
          value!==null&&users.has(names[index])?accounts.get(String(value))?.id??null:replaceMedia(value))));
        for(const row of rows)hash.update(JSON.stringify(row)+'\n');
        await session.execute({kind:'insertMany',table:table.table,columns:names,rows});
      }
      await session.execute({kind:'setIdentityFloor',table:table.table,column:'id',floor:source.floor});
      const copied=await scanManagedTransfer(session,table,async()=>{});
      if(copied.rows!==source.rows.length||copied.digest!==hash.digest('hex'))throw new AuthError('ตรวจความครบถ้วนของแถวหลังการกู้คืนไม่ผ่าน',409);
    }
    await session.execute({kind:'managedImportMode',tables:plan.tables,enabled:false});
  }
  for(const logical of configNames)for(const item of archive.config[logical]??[]){
    const table=applicationTable(app.id,logical),row=rewrite(item,logical);
    if(logical==='_app_settings'){
      const {id:_,...values}=row;
      await session.execute({kind:'update',table,filters:[eq('id',1)],values:{...values,name:app.label}});
    }else{
      if(logical==='_automations'){
        Object.assign(row,{enabled:0,owner_id:user.id,next_run_at:0,
          config_json:JSON.stringify({...JSON.parse(String(row.config_json)),enabled:false})});
      }
      await session.execute({kind:'insert',table,values:row});
    }
  }
  for(const logical of roleNames)for(const item of archive.config[logical]??[]){
    const row={...rewrite(item,logical),app_id:app.id} as Values;
    if(logical==='_application_members'){
      const account=accounts.get(String(item.user_id));
      if(!account||account.role==='owner')continue;
      row.user_id=account.id;
    }
    await session.execute({kind:'insert',table:logical,values:row});
  }
  await session.execute({kind:'installSystemHooks'});
  return {app:await systemApplicationCard(session,app,true),table_mapping:mapping,
    accounts:{matched:accounts.size,unmatched:archive.accounts.length-accounts.size}};
}
