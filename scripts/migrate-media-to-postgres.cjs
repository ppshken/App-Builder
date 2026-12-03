const {createHash}=require('node:crypto');
const {existsSync,readdirSync,lstatSync,readFileSync}=require('node:fs');
const {resolve,join}=require('node:path');
const Database=require('better-sqlite3');

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const byteLimit={image:5*1024*1024,file:20*1024*1024};

function* sqliteMedia(path){
  const db=new Database(path,{readonly:true,fileMustExist:true});
  const exists=table=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  try{
    const catalog=exists('_media_catalog');
    for(const [kind,table] of [['image','_images'],['file','_files']]){
      if(!exists(table))continue;
      const name=kind==='file'?'b.name':catalog?"coalesce(c.original_name,'')":"''";
      const keys=catalog?'c.app_id,c.user_id,c.created_at,c.folder':"'' AS app_id,NULL AS user_id,NULL AS created_at,'' AS folder";
      const join=catalog?' LEFT JOIN _media_catalog c ON c.kind=? AND c.id=b.id':'';
      const query=db.prepare('SELECT b.id,b.mime,length(b.data) AS size,CASE WHEN length(b.data) <= ? THEN b.data END AS data,'+name+' AS name,'+keys+' FROM '+table+' b'+join+' ORDER BY b.id');
      for(const row of query.iterate(byteLimit[kind],...(catalog?[kind]:[]))){
        yield {...row,kind,app_id:row.app_id||'',folder:row.folder||'',table_name:'',column_name:'',purpose:''};
      }
    }
  }finally{db.close();}
}

function* folderMedia(root,readLegacySystemMedia){
  if(!lstatSync(root).isDirectory())throw new Error('Media source must be a directory');
  for(const [kind,dir] of [['image',join(root,'images')],['file',root]]){
    if(!existsSync(dir))continue;
    if(!lstatSync(dir).isDirectory())throw new Error('Invalid media subdirectory');
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      if(!entry.isFile()||!entry.name.endsWith('.meta.json'))continue;
      const id=entry.name.slice(0,-'.meta.json'.length);
      const binary=join(dir,id+'.bin');
      if(!existsSync(binary))throw new Error('Media metadata has no matching binary');
      const stat=lstatSync(binary);
      if(!stat.isFile()||stat.size>byteLimit[kind])throw new Error('Media file is invalid or exceeds size limit');
      const row=readLegacySystemMedia(root,kind,id);
      if(!row)throw new Error('Invalid media metadata or identifier');
      yield row;
    }
  }
}

async function migrateMedia({database,sqlitePath,mediaDir,mode='dry-run'}){
  const {SYSTEM_MEDIA_ID,findSystemMedia,readLegacySystemMedia,writeSystemMedia}=require('../.test-build/system-media-store.js');
  const {imageMime}=require('../.test-build/images.js');
  const {attachmentContentType}=require('../.test-build/file-storage.js');
  if(database.provider!=='postgresql')throw new Error('Migration requires a PostgreSQL target');
  if(!sqlitePath&&!mediaDir)throw new Error('Specify a SQLite source or media directory');
  if(!['dry-run','execute','verify'].includes(mode))throw new Error('Unsupported media migration mode');

  function* sources(){
    if(sqlitePath)yield* sqliteMedia(sqlitePath);
    if(mediaDir)yield* folderMedia(mediaDir,readLegacySystemMedia);
  }
  function validated(row){
    if(typeof row.id!=='string'||!SYSTEM_MEDIA_ID.test(row.id)||!Buffer.isBuffer(row.data)||
      row.data.length!==row.size||!row.size||row.size>byteLimit[row.kind])throw new Error('Invalid media identifier or binary');
    const mime=row.kind==='image'?imageMime(row.data):attachmentContentType(row.name,row.data);
    if(!mime)throw new Error('Unsupported image content in source');
    return {...row,mime};
  }
  const report={mode,source:0,matched:0,missing:0,conflicts:0,inserted:0};
  const seen=new Map();
  for(const item of sources()){
    const row=validated(item),key=row.kind+':'+row.id,hash=digest(row.data);
    if(seen.has(key)){
      if(seen.get(key)!==hash)report.conflicts++;
      continue;
    }
    seen.set(key,hash);
    report.source++;
    const existing=await findSystemMedia(database,row.kind,row.id);
    if(!existing)report.missing++;
    else if(digest(existing.data)===hash)report.matched++;
    else report.conflicts++;
  }
  if(mode==='execute'&&!report.conflicts){
    const processed=new Set();
    for(const item of sources()){
      const row=validated(item),key=row.kind+':'+row.id,hash=digest(row.data);
      if(seen.get(key)!==hash)throw new Error('Source changed during media migration; verify the stable snapshot before retrying');
      if(processed.has(key))continue;
      processed.add(key);
      const created=await database.transaction(async session=>{
        await session.execute({kind:'migrationLock'});
        const current=await findSystemMedia(session,row.kind,row.id);
        if(current){
          if(digest(current.data)!==hash)throw new Error('Target media changed during migration');
          return false;
        }
        await writeSystemMedia(session,row);
        return true;
      });
      if(created)report.inserted++;
    }
    if(processed.size!==seen.size)throw new Error('Source changed during media migration; verify the stable snapshot before retrying');
  }
  return {...report,ok:report.conflicts===0&&(mode!=='verify'||report.missing===0)};
}

async function cli(){
  const args=process.argv.slice(2);
  const mode=args.includes('--execute')?'execute':args.includes('--verify')?'verify':'dry-run';
  const {PostgresAdapter}=require('../.test-build/postgres-adapter.js');
  const {systemDatabaseConfiguration}=require('../.test-build/database-config.js');
  if(process.env.SYSTEM_DB_PROVIDER!=='postgresql')throw new Error('Set SYSTEM_DB_PROVIDER=postgresql and configure the isolated target');
  const sqlitePath=process.env.MEDIA_SOURCE_SQLITE?resolve(process.env.MEDIA_SOURCE_SQLITE):undefined;
  const mediaDir=process.env.MEDIA_SOURCE_DIRECTORY?resolve(process.env.MEDIA_SOURCE_DIRECTORY):undefined;
  if(!sqlitePath&&!mediaDir)throw new Error('Set MEDIA_SOURCE_SQLITE or MEDIA_SOURCE_DIRECTORY');
  const hosts=(process.env.SYSTEM_DATABASE_APPROVED_HOSTS||'').split(',').map(value=>value.trim()).filter(Boolean);
  const ca=process.env.SYSTEM_DATABASE_CA_FILE?readFileSync(process.env.SYSTEM_DATABASE_CA_FILE,'utf8'):process.env.SYSTEM_DATABASE_CA?.replace(/\\n/g,'\n');
  const config=systemDatabaseConfiguration(process.env),url=new URL(config.connectionString);
  if(url.search||url.hash)throw new Error('PostgreSQL URL options must be configured explicitly');
  const adapter=new PostgresAdapter({
    host:url.hostname,port:Number(url.port||5432),database:decodeURIComponent(url.pathname.slice(1)),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
    ca,poolMax:config.poolMax,queryTimeoutMs:config.queryTimeoutMs,
  },hosts);
  const database=adapter.universal(process.env.SYSTEM_DATABASE_SCHEMA?.trim()||'public');
  try{
    const report=await migrateMedia({database,sqlitePath,mediaDir,mode});
    console.log(JSON.stringify(report,null,2));
    if(!report.ok)process.exitCode=1;
  }finally{await database.close();}
}

if(require.main===module)cli().catch(error=>{console.error('Media migration failed:',error.message);process.exitCode=1;});
module.exports={migrateMedia};
