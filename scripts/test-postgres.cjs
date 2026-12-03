// ฐานข้อมูลทดสอบชั่วคราวเท่านั้น: ไม่ mount ไฟล์หรือ volume ของระบบจริง
const {spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const assert = require('node:assert/strict');
const {PostgresAdapter} = require('../.test-build/postgres-adapter.js');
const contract = require('../tests/database-contract.cjs');
const name = 'builder-pg-test-' + randomBytes(6).toString('hex');
const password = randomBytes(24).toString('hex');
function docker(args, env) {
  const result = spawnSync('docker', args, {encoding:'utf8', env: {...process.env, ...env}, timeout:120000});
  if (result.status !== 0) {const error=new Error('Docker test command failed');error.dockerAction=args[0];throw error;}
  return result.stdout.trim();
}
async function main() {
  let adapter;
  const started = Date.now();
  const previewMode=process.argv.includes('--preview-table');
  let stop;
  const stopped=previewMode?new Promise(resolve=>{stop=resolve;}):undefined;
  if(previewMode){process.once('SIGINT',stop);process.once('SIGTERM',stop);}
  try {
    docker(['run','--detach','--rm','--name',name,'--tmpfs','/var/lib/postgresql/data:rw','--publish','127.0.0.1::5432','--env','POSTGRES_PASSWORD','--env','POSTGRES_DB=connector_test','postgres:17','bash','-ec',
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/server.key -out /tmp/server.crt -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 >/dev/null 2>&1; chown postgres:postgres /tmp/server.key /tmp/server.crt; chmod 600 /tmp/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key'], {POSTGRES_PASSWORD:password});
    let ready = false;
    for (let attempt=0; attempt<60; attempt++) {
      // The image starts a temporary Unix-socket server during initdb. Wait for the final TCP server.
      const check=spawnSync('docker',['exec',name,'pg_isready','-h','127.0.0.1','-p','5432','-U','postgres','-d','connector_test'],{encoding:'utf8'});
      if(check.status===0) { ready=true; break; }
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert.ok(ready,'PostgreSQL starts');
    const port=Number(docker(['port',name,'5432/tcp']).split(':').pop());
    const ca=docker(['exec',name,'cat','/tmp/server.crt']);
    adapter=new PostgresAdapter({host:'127.0.0.1',port,database:'connector_test',user:'postgres',password,ca},['127.0.0.1']);
    assert.deepEqual(await adapter.testConnection(),{connected:true});
    console.log('PASS: verified TLS connection');
    if(previewMode){
      await adapter.transaction(client=>client.query('CREATE SCHEMA table_preview'));
      const {startTablePreview}=require('./postgres-table-preview.cjs');
      const preview=await startTablePreview(adapter.universal('table_preview'));
      try{
        console.log('เปิด Table View ทดสอบที่ '+preview.origin+' (กด Ctrl+C เพื่อหยุด)');
        await stopped;
      }finally{await preview.close();}
      return;
    }
    await adapter.transaction(client=>client.query('CREATE SCHEMA managed_contract'));
    await require('../tests/managed-schema-contract.cjs')(adapter.universal('managed_contract'));
    console.log('PASS: managed schemas, numeric ID refs, nullable flags, fractional numbers, Unicode blank uniqueness and cyclic relations');
    await adapter.transaction(client=>client.query('CREATE SCHEMA copy_source; CREATE SCHEMA copy_target'));
    await require('../tests/managed-migration-contract.cjs')(adapter.universal('copy_source'),adapter.universal('copy_target'));
    console.log('PASS: managed data migration, cyclic refs, multi-page integrity, rollback and lost-acknowledgement retry');
    {
      const Database=require('better-sqlite3'),{sqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
      const {migrateManagedData}=require('../.test-build/managed-data-migration.js');
      const tables=require('../tests/managed-migration-contract.cjs').tables;
      const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');const sqlite=sqliteDatabaseAdapter(raw,true);
      try{
        const first=await migrateManagedData(adapter.universal('copy_source'),sqlite,{migrationId:'pg-to-sqlite',sourceIdentity:'pg-source',targetIdentity:'sqlite-copy',tables});
        await adapter.transaction(client=>client.query('CREATE SCHEMA copy_cross_target'));
        const second=await migrateManagedData(sqlite,adapter.universal('copy_cross_target'),{migrationId:'sqlite-to-pg',sourceIdentity:'sqlite-copy',targetIdentity:'pg-copy',tables});
        assert.equal(first.rows,2414);assert.equal(second.rows,2414);
        assert.deepEqual(second.tables,first.tables);
      }finally{await sqlite.close();}
      console.log('PASS: 2,414 managed rows PostgreSQL -> SQLite -> PostgreSQL with cyclic refs, negative/large IDs and matching digests');
    }
    await adapter.transaction(client=>client.query('CREATE SCHEMA identity_contract'));
    await require('../tests/identity-schema-contract.cjs')(adapter.universal('identity_contract'));
    console.log('PASS: identity startup, defaults, identity keys, uniqueness, foreign keys and cascades');
    await adapter.transaction(client=>client.query('CREATE SCHEMA login_contract'));
    await require('../tests/system-login-contract.cjs')(adapter.universal('login_contract'));
    console.log('PASS: PostgreSQL auth HTTP handlers, session revocation and persisted usage history');
    await adapter.transaction(client=>client.query('CREATE SCHEMA account_http_contract'));
    await require('../tests/system-account-http-contract.cjs')(adapter.universal('account_http_contract'));
    console.log('PASS: PostgreSQL concurrent owner setup, profile updates and password change');
    await adapter.transaction(client=>client.query('CREATE SCHEMA request_identity_contract'));
    await require('../tests/system-request-identity-contract.cjs')(adapter.universal('request_identity_contract'));
    console.log('PASS: PostgreSQL application settings, clone and deletion with encrypted recovery and preserved rows');
    await adapter.transaction(client=>client.query('CREATE SCHEMA managed_table_http'));
    await require('../tests/system-table-page-contract.cjs')(adapter.universal('managed_table_http'),{
      waitForListLock:async()=>{
        for(let attempt=0;attempt<30;attempt++){
          const waiting=await adapter.transaction(client=>client.query(
            "SELECT 1 FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1 LIMIT 1",
            ['LOCK TABLE %"t_list_source"%'],
          ));
          if(waiting.rowCount)return true;
          await new Promise(resolve=>setTimeout(resolve,30));
        }
        return false;
      },
    });
    console.log('PASS: PostgreSQL managed Table View, row authorization, precise IDs and concurrent List reference protection');
    await adapter.transaction(client=>client.query('CREATE SCHEMA managed_action_http'));
    await require('../tests/system-action-contract.cjs')(adapter.universal('managed_action_http'));
    console.log('PASS: PostgreSQL Action Engine (set snapshot/sequential, copy, add, delete, grouped rollback, slice and row rules)');
    await adapter.transaction(client=>client.query('CREATE SCHEMA managed_automation_engine'));
    await require('../tests/system-automation-contract.cjs')(adapter.universal('managed_automation_engine'));
    console.log('PASS: PostgreSQL Automation Engine (save-time atomic rollback, parent_ref, watch_columns, concurrent job claim and worker drain)');
    await adapter.transaction(client=>client.query('CREATE SCHEMA singleton_runtime_e2e'));
    await require('../tests/system-runtime-contract.cjs')({
      SYSTEM_DB_PROVIDER:'postgresql',
      SYSTEM_DATABASE_URL:`postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/connector_test`,
      SYSTEM_DATABASE_APPROVED_HOSTS:'127.0.0.1',
      SYSTEM_DATABASE_CA:ca,
      SYSTEM_DATABASE_SCHEMA:'singleton_runtime_e2e',
    });
    console.log('PASS: PostgreSQL SystemRuntime singleton end-to-end (setup, session, apps, settings, logout)');
    {
      // External PostgreSQL Management API test (test, tables, describe, preview, encrypted profiles, unapproved host)
      const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
      const extDir=fs.mkdtempSync(path.join(os.tmpdir(),'builder-ext-pg-'));
      const {openSystemRuntime}=require('../.test-build/system-runtime.js');
      const rt=await openSystemRuntime({
        SYSTEM_DB_PROVIDER:'postgresql',
        SYSTEM_DATABASE_URL:`postgresql://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/connector_test`,
        SYSTEM_DATABASE_APPROVED_HOSTS:'127.0.0.1',
        SYSTEM_DATABASE_CA:ca,
        SYSTEM_DATABASE_SCHEMA:'singleton_runtime_e2e',
        SYSTEM_BACKUP_DIR:extDir,
        SYSTEM_BACKUP_KEY:'ab'.repeat(32),
      });
      try{
        const loginRes=await rt.auth.login(new Request('http://127.0.0.1:3000/api/auth/login',{
          method:'POST',headers:{origin:'http://127.0.0.1:3000','content-type':'application/json'},
          body:JSON.stringify({username:'pgowner',password:'StrongPass123!'}),
        }));
        const cookie=loginRes.headers.getSetCookie().find(c=>c.startsWith('nocode_session=')).split(';')[0];
        const callExt=body=>rt.externalPostgres(new Request('http://127.0.0.1:3000/api/external-postgres',{
          method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie,'content-type':'application/json'},
          body:JSON.stringify(body),
        }));
        const baseConn={host:'127.0.0.1',port,database:'connector_test',user:'postgres',password};
        assert.equal((await callExt({...baseConn,host:'10.0.0.1',op:'test'})).status,403);
        assert.deepEqual(await (await callExt({...baseConn,op:'test'})).json(),{connected:true});
        const tbls=await (await callExt({...baseConn,op:'tables'})).json();
        assert.ok(tbls.tables.some(t=>t.schema==='singleton_runtime_e2e'&&t.name==='t_orders'));
        const desc=await (await callExt({...baseConn,op:'describe',schema:'singleton_runtime_e2e',table:'t_orders'})).json();
        assert.equal(desc.readOnly,false);
        const prev=await (await callExt({...baseConn,op:'preview',schema:'singleton_runtime_e2e',table:'t_orders',limit:5})).json();
        assert.equal(prev.rows.length,3);
        // Encrypted saved External PostgreSQL profile lifecycle
        const legacyPath=path.join(extDir,'external-postgres-profiles.json');
        const legacyId=require('node:crypto').randomUUID();
        const {encryptPostgresSecret}=require('../.test-build/postgres-secrets');
        const legacy=JSON.stringify([{
          id:legacyId,label:'Legacy profile',host:baseConn.host,port,database:baseConn.database,user:baseConn.user,
          schema:'singleton_runtime_e2e',createdAt:1,passwordEnvelope:encryptPostgresSecret(password,'ab'.repeat(32),'external-postgres',legacyId),
        }]);
        fs.writeFileSync(legacyPath,legacy);
        const initialLists=await Promise.all([callExt({op:'profiles_list'}),callExt({op:'profiles_list'})]);
        for(const initial of initialLists){
          assert.equal(initial.status,200);
          const view=await initial.json();
          assert.deepEqual(view.profiles.map(profile=>profile.id),[legacyId]);
          assert.equal(Object.hasOwn(view.profiles[0],'passwordEnvelope'),false);
        }
        const legacyPreview=await callExt({op:'preview',profile_id:legacyId,table:'t_orders',limit:5});
        assert.equal(legacyPreview.status,200);
        assert.equal((await legacyPreview.json()).rows.length,3);
        assert.equal((await callExt({op:'profiles_delete',id:legacyId})).status,200);
        const saveProfRes=await callExt({...baseConn,op:'profiles_save',label:'Local PG17',schema:'singleton_runtime_e2e'});
        assert.equal(saveProfRes.status,201);
        const savedProf=(await saveProfRes.json()).profile;
        assert.equal(savedProf.passwordEnvelope,undefined);
        const listProf=await (await callExt({op:'profiles_list'})).json();
        assert.ok(listProf.profiles.some(p=>p.id===savedProf.id));
        assert.ok(!listProf.profiles.some(p=>p.id===legacyId));
        const stored=(await rt.database.execute({kind:'select',table:'_system_external_postgres_profiles',columns:['password_envelope'],filters:[{column:'id',operator:'eq',value:savedProf.id}],limit:1})).rows[0];
        assert.match(stored.password_envelope,/^v1\./);
        assert.notEqual(stored.password_envelope,password);
        const testByProfile=await callExt({op:'test',profile_id:savedProf.id});
        assert.deepEqual(await testByProfile.json(),{connected:true});
        assert.equal((await callExt({op:'profiles_delete',id:savedProf.id})).status,200);
        assert.deepEqual((await (await callExt({op:'profiles_list'})).json()).profiles,[]);
        assert.equal(fs.readFileSync(legacyPath,'utf8'),legacy);
      }finally{await rt.close();fs.rmSync(extDir,{recursive:true,force:true});}
      console.log('PASS: External PostgreSQL Management API (test, discover, describe, preview, encrypted profiles, host allowlist)');
    }
    {
      // Full SQLite -> PostgreSQL Cutover CLI test (--dry-run, --execute, --verify)
      const Database=require('better-sqlite3');
      const {sqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
      const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup.js');
      const {createManagedSchema}=require('../.test-build/managed-schema.js');
      const {migrateSqliteToPostgres}=require('./migrate-to-postgres.cjs');
      const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');
      const sqlite=sqliteDatabaseAdapter(raw,true);
      try{
        await initializeSystemFoundation(sqlite);
        const cols=[{name:'title',label:'Title',type:'text',required:1},{name:'amount',label:'Amount',type:'number'}];
        await sqlite.execute({kind:'insert',table:'_tables',values:{name:'cutover_items',label:'Cutover Items',owner_app_id:'default',source_kind:'INTERNAL_DATABASE'}});
        for(const [pos,col] of cols.entries())await sqlite.execute({kind:'insert',table:'_columns',values:{table_name:'cutover_items',...col,pos}});
        await createManagedSchema(sqlite,[{name:'cutover_items',columns:cols}]);
        for(let i=0;i<500;i+=100){
          await sqlite.execute({kind:'insertMany',table:'t_cutover_items',columns:['title','amount'],rows:Array.from({length:100},(_,j)=>['Item '+(i+j),i+j])});
        }
        await adapter.transaction(client=>client.query('CREATE SCHEMA cutover_dry; CREATE SCHEMA cutover_live'));
        const dry=await migrateSqliteToPostgres({sourceDatabase:sqlite,targetDatabase:adapter.universal('cutover_dry'),mode:'dry-run',migrationId:'cli-dry-1'});
        assert.equal(dry.verified,true);assert.equal(dry.managedRows,500);
        const exec=await migrateSqliteToPostgres({sourceDatabase:sqlite,targetDatabase:adapter.universal('cutover_live'),mode:'execute',migrationId:'cli-live-1'});
        assert.equal(exec.verified,true);assert.equal(exec.managedRows,500);
        const verify=await migrateSqliteToPostgres({sourceDatabase:sqlite,targetDatabase:adapter.universal('cutover_live'),mode:'verify'});
        assert.equal(verify.matched,true);assert.equal(verify.tables[0].targetCount,500);
      }finally{await sqlite.close();}
      console.log('PASS: SQLite -> PostgreSQL Cutover CLI (--dry-run, --execute, --verify on 500 managed rows + foundation)');
    }
    if(process.argv.includes('--browser')){
      await adapter.transaction(client=>client.query('CREATE SCHEMA managed_table_browser'));
      try{await require('../tests/postgres-table-preview-browser.cjs')(adapter.universal('managed_table_browser'));}
      catch(error){assert.fail(error.message);}
      console.log('PASS: Chrome Table View on PostgreSQL, row visibility, Ref selection, create, edit, stale-write rejection and confirmed deletion');
    }
    await adapter.transaction(client=>client.query('CREATE SCHEMA media_migration'));
    await require('../tests/system-media-migration-contract.cjs')(adapter.universal('media_migration'));
    console.log('PASS: PostgreSQL media migration preserves legacy IDs and bytes, verifies and retries safely, and refuses collisions');
    docker(['exec',name,'pg_dump','-U','postgres','-d','connector_test','-t','media_migration._system_media','-Fc','-f','/tmp/media-restore.dump']);
    docker(['exec',name,'createdb','-U','postgres','media_restore_test']);
    docker(['exec',name,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','media_restore_test','-c','CREATE SCHEMA media_migration']);
    docker(['exec',name,'pg_restore','--exit-on-error','-U','postgres','-d','media_restore_test','/tmp/media-restore.dump']);
    const checksums=db=>docker(['exec',name,'psql','-At','-v','ON_ERROR_STOP=1','-U','postgres','-d',db,'-c',
      "SELECT kind,id,encode(sha256(data),'hex') FROM media_migration._system_media ORDER BY kind,id"]);
    assert.equal(checksums('connector_test').split('\n').length,2);
    assert.equal(checksums('media_restore_test'),checksums('connector_test'));
    console.log('PASS: PostgreSQL media pg_dump/pg_restore matches IDs and SHA-256 across isolated databases');
    await adapter.transaction(client=>client.query('CREATE SCHEMA foundation_contract'));
    await require('../tests/foundation-schema-contract.cjs')(adapter.universal('foundation_contract'));
    console.log('PASS: canonical application metadata foundation and real constraints');
    await adapter.transaction(client=>client.query('INSERT INTO foundation_contract.t_hook_data(id,value) VALUES(2,$1)',['Direct driver write']));
    assert.equal(Number((await adapter.universal('foundation_contract').execute({kind:'select',table:'_release_data_versions',columns:['revision'],filters:[{column:'table_name',operator:'eq',value:'t_hook_data'}],limit:1})).rows[0].revision),4);
    console.log('PASS: audit/cascade/actor isolation/rollback and native revision tracking including direct driver writes');
    const {systemReleaseRevisionStamp}=require('../.test-build/system-release-revisions.js');
    const {releaseRevisionTriggers}=require('../.test-build/release-data-revisions.js');
    const revisionDatabase=adapter.universal('foundation_contract');
    const stamp=()=>systemReleaseRevisionStamp(revisionDatabase,['hook_data']);
    const originalStamp=await stamp(),updateTrigger=releaseRevisionTriggers('t_hook_data').find(item=>item.name.endsWith('_update')).name;
    await adapter.transaction(client=>client.query('ALTER TABLE foundation_contract.t_hook_data DISABLE TRIGGER "'+updateTrigger+'"'));
    await assert.rejects(stamp());
    await adapter.transaction(client=>client.query('UPDATE foundation_contract.t_hook_data SET value=$1 WHERE id=1',['Changed while tracking disabled']));
    await adapter.transaction(client=>client.query('ALTER TABLE foundation_contract.t_hook_data ENABLE TRIGGER "'+updateTrigger+'"'));
    assert.notEqual(await stamp(),originalStamp);
    await adapter.transaction(client=>client.query('CREATE OR REPLACE FUNCTION foundation_contract._nocode_release_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$ BEGIN RETURN NULL; END $body$'));
    await assert.rejects(stamp());
    await revisionDatabase.execute({kind:'installSystemHooks'});
    await adapter.transaction(async client=>{
      await client.query('DROP TRIGGER "'+updateTrigger+'" ON foundation_contract.t_hook_data');
      await client.query('CREATE TRIGGER "'+updateTrigger+'" AFTER DELETE ON foundation_contract.t_hook_data FOR EACH ROW EXECUTE FUNCTION foundation_contract._nocode_release_revision()');
    });
    await assert.rejects(stamp());
    await revisionDatabase.execute({kind:'installSystemHooks'});
    await adapter.transaction(async client=>{
      await client.query('DROP TRIGGER "'+updateTrigger+'" ON foundation_contract.t_hook_data');
      await client.query('CREATE CONSTRAINT TRIGGER "'+updateTrigger+'" AFTER UPDATE ON foundation_contract.t_hook_data DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION foundation_contract._nocode_release_revision()');
    });
    await assert.rejects(stamp());
    await revisionDatabase.execute({kind:'installSystemHooks'});
    const schemaStamp=await stamp();
    await adapter.transaction(client=>client.query('ALTER TABLE foundation_contract.t_hook_data ADD COLUMN extra_value text'));
    assert.notEqual(await stamp(),schemaStamp);
    console.log('PASS: release stamps detect disabled/restored tracking, changed function, wrong trigger event and schema change');
    const {withSystemReleaseRevision}=require('../.test-build/system-release-revisions.js');
    let enter,release,writerCompleted=false;
    const entered=new Promise(resolve=>enter=resolve),gate=new Promise(resolve=>release=resolve);
    const expected=await stamp();
    const guarded=withSystemReleaseRevision(revisionDatabase,['hook_data'],expected,async session=>{
      enter();await gate;
      await session.execute({kind:'update',table:'t_hook_data',values:{value:'Guarded publication write'},filters:[{column:'id',operator:'eq',value:1}]});
    });
    await Promise.race([entered,guarded.then(()=>{throw new Error('Guard completed before entering commit callback');})]);
    const writer=revisionDatabase.execute({kind:'update',table:'t_hook_data',values:{value:'Concurrent writer after guard'},filters:[{column:'id',operator:'eq',value:1}]});
    writer.then(()=>{writerCompleted=true;},()=>{});
    try{
      let observedLock=false;
      for(let attempt=0;attempt<20;attempt++){
        const waiting=await adapter.transaction(client=>client.query("SELECT count(*)::integer AS count FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND wait_event_type='Lock'",['app-builder']));
        if(waiting.rows[0].count>0){observedLock=true;break;}
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      assert.ok(observedLock);assert.equal(writerCompleted,false);
    }finally{release();}
    await guarded;await writer;
    assert.equal((await revisionDatabase.execute({kind:'select',table:'t_hook_data',columns:['value'],filters:[{column:'id',operator:'eq',value:1}],limit:1})).rows[0].value,'Concurrent writer after guard');
    console.log('PASS: publication write fence blocks a real concurrent writer until commit');
    await adapter.transaction(client=>client.query('CREATE SCHEMA backup_contract'));
    await require('../tests/foundation-backup-contract.cjs')(revisionDatabase,adapter.universal('backup_contract'));
    console.log('PASS: encrypted foundation backup/restore with checksums, identity state and full rollback on invalid foreign keys');
    const Database=require('better-sqlite3'),{sqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
    const {exportSystemFoundationBackup,restoreSystemFoundationBackup}=require('../.test-build/system-foundation-backup.js');
    const {decryptPostgresSecret}=require('../.test-build/postgres-secrets.js');
    const rawCopy=new Database(':memory:');rawCopy.pragma('foreign_keys=ON');const sqliteCopy=sqliteDatabaseAdapter(rawCopy,true),backupKey='de'.repeat(32);
    try{
      const original=await exportSystemFoundationBackup(revisionDatabase,backupKey);
      const decoded=envelope=>JSON.parse(decryptPostgresSecret(envelope,backupKey,'system-foundation-backup','v1')).tables.map(table=>[table.name,table.digest,table.identityFloor]);
      await restoreSystemFoundationBackup(sqliteCopy,original.envelope,backupKey);
      const sqliteArchive=await exportSystemFoundationBackup(sqliteCopy,backupKey);assert.deepEqual(decoded(sqliteArchive.envelope),decoded(original.envelope));
      await adapter.transaction(client=>client.query('CREATE SCHEMA cross_restore_contract'));
      const finalCopy=adapter.universal('cross_restore_contract');await restoreSystemFoundationBackup(finalCopy,sqliteArchive.envelope,backupKey);
      assert.deepEqual(decoded((await exportSystemFoundationBackup(finalCopy,backupKey)).envelope),decoded(original.envelope));
    }finally{await sqliteCopy.close();}
    console.log('PASS: PostgreSQL -> SQLite -> PostgreSQL restores preserve row digests and identity floors');
    await adapter.transaction(client=>client.query('CREATE SCHEMA runtime_contract'));
    const {openSystemFoundation}=require('../.test-build/system-foundation-runtime.js');
    const runtimeEnv={SYSTEM_DB_PROVIDER:'postgresql',SYSTEM_DATABASE_URL:'postgresql://postgres:'+password+'@127.0.0.1:'+port+'/connector_test',DATABASE_POOL_MAX:'2',DATABASE_QUERY_TIMEOUT:'10000'};
    let runtime=await openSystemFoundation(runtimeEnv,{approvedHosts:['127.0.0.1'],certificateAuthority:ca,postgresSchema:'runtime_contract'});
    try{assert.equal(runtime.database.provider,'postgresql');assert.equal(runtime.migration.applied.length,10);}finally{await runtime.close();}
    runtime=await openSystemFoundation(runtimeEnv,{approvedHosts:['127.0.0.1'],certificateAuthority:ca,postgresSchema:'runtime_contract'});
    try{assert.deepEqual(runtime.migration.applied,[]);}finally{await runtime.close();}
    console.log('PASS: provider-configured PostgreSQL foundation startup and reopen');
    await adapter.transaction(async client=>{
      await client.query('CREATE TABLE orders (tenant text NOT NULL, id bigint NOT NULL, status text, amount numeric(30,10), PRIMARY KEY(tenant,id))');
      await client.query('CREATE TABLE adapter_contract(id integer PRIMARY KEY,label text,enabled boolean NOT NULL)');
      await client.query('CREATE TABLE _users(id integer PRIMARY KEY,name text,email text,role text,active integer,created_at bigint,username text,nickname text,department text,password_hash text)');
      await client.query("INSERT INTO _users VALUES(1,'Test',NULL,'user',1,0,'contract-user','Test','QA','never-return-this')");
      await client.query('CREATE TABLE _sessions(token_hash text PRIMARY KEY,user_id integer REFERENCES _users(id),created_at bigint,last_seen bigint,expires_at bigint)');
      await client.query('CREATE TABLE _user_profiles(user_id integer PRIMARY KEY,avatar text)');
      await client.query('CREATE TABLE _application_members(app_id text,user_id integer,role_name text,can_use integer,PRIMARY KEY(app_id,user_id)); CREATE TABLE _application_local_roles(app_id text,name text,label text,auto_grant integer,PRIMARY KEY(app_id,name)); CREATE TABLE _application_builders(app_id text,user_id integer,PRIMARY KEY(app_id,user_id))');
      await client.query('CREATE TABLE _application_role_tables(app_id text,role_name text,table_name text,can_read integer,can_create integer,can_update integer,can_delete integer,can_export integer,PRIMARY KEY(app_id,role_name,table_name)); CREATE TABLE _application_role_actions(app_id text,role_name text,action_name text,PRIMARY KEY(app_id,role_name,action_name)); CREATE TABLE _application_role_rows(app_id text,role_name text,table_name text,operation text,expression text,PRIMARY KEY(app_id,role_name,table_name,operation))');
      await client.query('CREATE VIEW order_view AS SELECT * FROM orders');
      await client.query('CREATE TABLE order_items (id uuid PRIMARY KEY, tenant text NOT NULL, order_id bigint NOT NULL, FOREIGN KEY (tenant,order_id) REFERENCES orders(tenant,id))');
      await client.query('CREATE MATERIALIZED VIEW order_snapshot AS SELECT * FROM orders');
      await client.query('INSERT INTO orders VALUES ($1,$2,$3,$4)',['tenant-a','9223372036854775807',"quote'; --",'12345678901234567890.1234567890']);
    });
    const tables=await adapter.tables();
    for(const [name,kind] of [['orders','r'],['order_view','v'],['order_snapshot','m']]) assert.ok(tables.some(item=>item.name===name&&item.kind===kind));
    console.log('PASS: discover table, view and materialized view');
    const description=await adapter.describe('public','orders');
    assert.deepEqual(description.primaryKey,['tenant','id']);
    assert.equal(description.readOnly,false);
    assert.equal(description.columns.find(item=>item.name==='amount').native_type,'numeric(30,10)');
    const child=await adapter.describe('public','order_items');
    assert.deepEqual(child.foreignKeys[0].columns,['tenant','order_id']);
    assert.deepEqual(child.foreignKeys[0].referenced_columns,['tenant','id']);
    assert.equal((await adapter.describe('public','order_view')).readOnly,true);
    await assert.rejects(adapter.describe('public',"orders'; DROP TABLE orders; --"));
    console.log('PASS: composite primary/foreign keys, native types and read-only views');
    await contract(adapter.universal());
    console.log('PASS: universal CRUD and transaction contract on PostgreSQL');
    const table={schema:'public',name:'orders',columns:['tenant','id','status','amount'],primaryKey:['tenant','id']};
    const rows=await adapter.read(table,{filters:{status:"quote'; --"},limit:10});
    assert.equal(rows.length,1); assert.equal(rows[0].id,'9223372036854775807'); assert.equal(rows[0].amount,'12345678901234567890.1234567890');
    console.log('PASS: parameterized read preserves bigint and numeric precision');
    await assert.rejects(adapter.transaction(async client=>{await client.query('DELETE FROM orders'); throw new Error('intentional rollback');}),/intentional rollback/);
    assert.equal((await adapter.read(table,{})).length,1);
    for(let i=0;i<8;i++) await assert.rejects(adapter.transaction(async()=>{throw new Error('rollback');}));
    assert.deepEqual(await adapter.testConnection(),{connected:true});
    console.log('PASS: rollback preserves rows and releases pooled connections');
    const untrusted=new PostgresAdapter({host:'127.0.0.1',port,database:'connector_test',user:'postgres',password},['127.0.0.1']);
    try { await assert.rejects(untrusted.testConnection()); } finally { await untrusted.disconnect(); }
    console.log('PASS: untrusted TLS certificate rejected');
    assert.throws(()=>new PostgresAdapter({host:'unapproved.invalid',port,database:'connector_test',user:'postgres',password},['127.0.0.1']));
    console.log('PASS: unapproved host rejected');
    console.log('PostgreSQL integration completed in '+(Date.now()-started)+' ms');
  } finally {
    if(adapter) await adapter.disconnect();
    // ลบเฉพาะ container ที่สร้างโดยรอบทดสอบนี้ ไม่มีการลบ volume
    spawnSync('docker',['rm','--force',name],{stdio:'ignore'});
  }
}
main().catch(error=>{console.error('FAIL: PostgreSQL integration', error.code || error.name, error.dockerAction?'docker:'+error.dockerAction:''); if(error.code==='ERR_ASSERTION') console.error(error.message); process.exitCode=1;});
