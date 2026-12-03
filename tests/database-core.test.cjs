const {test}=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const {sqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
const {compileDatabaseQuery}=require('../.test-build/database-core.js');
const contract=require('./database-contract.cjs');
test('SQLite runs universal CRUD and transaction contract',async()=>{
 const raw=new Database(':memory:');
 raw.exec('CREATE TABLE adapter_contract(id INTEGER PRIMARY KEY,label TEXT,enabled INTEGER NOT NULL)');
 raw.exec("CREATE TABLE _users(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,active INTEGER,created_at INTEGER,username TEXT,nickname TEXT,department TEXT,password_hash TEXT); INSERT INTO _users VALUES(1,'Test',NULL,'user',1,0,'contract-user','Test','QA','never-return-this')");
 raw.exec('CREATE TABLE _sessions(token_hash TEXT PRIMARY KEY,user_id INTEGER REFERENCES _users(id),created_at INTEGER,last_seen INTEGER,expires_at INTEGER); CREATE TABLE _user_profiles(user_id INTEGER PRIMARY KEY,avatar TEXT)');
 raw.exec('CREATE TABLE _application_members(app_id TEXT,user_id INTEGER,role_name TEXT,can_use INTEGER,PRIMARY KEY(app_id,user_id)); CREATE TABLE _application_local_roles(app_id TEXT,name TEXT,label TEXT,auto_grant INTEGER,PRIMARY KEY(app_id,name)); CREATE TABLE _application_builders(app_id TEXT,user_id INTEGER,PRIMARY KEY(app_id,user_id))');
 raw.exec('CREATE TABLE _application_role_tables(app_id TEXT,role_name TEXT,table_name TEXT,can_read INTEGER,can_create INTEGER,can_update INTEGER,can_delete INTEGER,can_export INTEGER,PRIMARY KEY(app_id,role_name,table_name)); CREATE TABLE _application_role_actions(app_id TEXT,role_name TEXT,action_name TEXT,PRIMARY KEY(app_id,role_name,action_name)); CREATE TABLE _application_role_rows(app_id TEXT,role_name TEXT,table_name TEXT,operation TEXT,expression TEXT,PRIMARY KEY(app_id,role_name,table_name,operation))');
 const adapter=sqliteDatabaseAdapter(raw,true);
 try {
  await contract(adapter);
  const legacy=require('../.test-build/auth.js');
  const {SystemSessionRepository}=require('../.test-build/system-session-repository.js');
  const sessions=new SystemSessionRepository(adapter),now=2000000000000;
  const oldSession=legacy.createSession({id:1,name:'Test',email:'',role:'user'},raw,now);
  assert.deepEqual(await sessions.user(oldSession.token,now+1000),legacy.sessionUser(oldSession.token,raw,now+1000));
  const newSession=await sessions.create(1,now);
  assert.deepEqual(await sessions.user(newSession.token,now+1000),legacy.sessionUser(newSession.token,raw,now+1000));
  const legacyMembership=require('../.test-build/application-membership.js');
  const {SystemMembershipRepository}=require('../.test-build/system-membership-repository.js');
  const membership=new SystemMembershipRepository(adapter);
  for(const appId of ['app-a','app-b','app-c']) assert.deepEqual(await membership.member(appId,1),legacyMembership.applicationMember(raw,appId,1));
 } finally {await adapter.close();}
});
test('System database configuration preserves SQLite default and rejects bad settings',()=>{
 const {systemDatabaseConfiguration}=require('../.test-build/database-config.js');
 assert.equal(systemDatabaseConfiguration({}).provider,'sqlite');
 assert.equal(systemDatabaseConfiguration({SYSTEM_DB_PROVIDER:'postgresql',SYSTEM_DATABASE_URL:'postgresql://localhost/test'}).provider,'postgresql');
 for(const env of [{SYSTEM_DB_PROVIDER:'mysql'},{SYSTEM_DB_PROVIDER:'postgresql'},{DATABASE_POOL_MAX:'NaN'},{DATABASE_QUERY_TIMEOUT:'0'}]) assert.throws(()=>systemDatabaseConfiguration(env));
});
test('Identity schema boots on SQLite with real constraints and cascade semantics',async()=>{
 const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');const database=sqliteDatabaseAdapter(raw,true);
 try{await require('./identity-schema-contract.cjs')(database);}finally{await database.close();}
});
test('System login authenticates and serializes concurrent attempts on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-login-contract.cjs')(database);}finally{await database.close();}
});
test('System owner setup and profile HTTP work on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-account-http-contract.cjs')(database);}finally{await database.close();}
});
test('System request identity resolves app membership and shared table ceilings on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-request-identity-contract.cjs')(database);}finally{await database.close();}
});
test('Managed Table View enforces row rules and paginates visible data on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-table-page-contract.cjs')(database);}finally{await database.close();}
});
test('System Action Engine runs set, copy, add, delete, grouped and rollback on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-action-contract.cjs')(database);}finally{await database.close();}
});
test('System Automation Engine runs save-time triggers, parent_ref, watch_columns and job queue on SQLite',async()=>{
 const database=sqliteDatabaseAdapter(new Database(':memory:'),true);
 try{await require('./system-automation-contract.cjs')(database);}finally{await database.close();}
});
test('System metadata foundation boots on SQLite and enforces real application constraints',async()=>{
 const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');const database=sqliteDatabaseAdapter(raw,true);
 try{await require('./foundation-schema-contract.cjs')(database);}finally{await database.close();}
});
test('Managed storage creates physical schemas and enforces CRUD constraints on SQLite',async()=>{
 const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');const database=sqliteDatabaseAdapter(raw,true);
 try{await require('./managed-schema-contract.cjs')(database);}finally{await database.close();}
});
test('Managed data migration verifies batches and retries lost commit acknowledgements on SQLite',async()=>{
 const a=new Database(':memory:'),b=new Database(':memory:');a.pragma('foreign_keys=ON');b.pragma('foreign_keys=ON');
 const source=sqliteDatabaseAdapter(a,true),target=sqliteDatabaseAdapter(b,true);
 try{await require('./managed-migration-contract.cjs')(source,target);}finally{await source.close();await target.close();}
});
test('Encrypted foundation backup round-trips SQLite and rejects corruption or populated targets',async()=>{
 const raw=new Database(':memory:'),copy=new Database(':memory:');raw.pragma('foreign_keys=ON');copy.pragma('foreign_keys=ON');
 const source=sqliteDatabaseAdapter(raw,true),target=sqliteDatabaseAdapter(copy,true);
 try{await require('./foundation-schema-contract.cjs')(source);await require('./foundation-backup-contract.cjs')(source,target);}finally{await source.close();await target.close();}
});
test('SQLite release stamps preserve legacy format and reject removed or replaced tracking triggers',async()=>{
 const raw=new Database(':memory:');raw.pragma('foreign_keys=ON');const database=sqliteDatabaseAdapter(raw,true);
 try{
  const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup.js');
  const {systemReleaseRevisionStamp}=require('../.test-build/system-release-revisions.js');
  const {releaseRevisionStamp,releaseRevisionTriggers}=require('../.test-build/release-data-revisions.js');
  await initializeSystemFoundation(database);
  assert.equal(await systemReleaseRevisionStamp(database,[]),releaseRevisionStamp(raw,[]));
  const trigger=releaseRevisionTriggers('_users')[0].name;
  raw.exec('DROP TRIGGER "'+trigger+'"');await assert.rejects(systemReleaseRevisionStamp(database,[]));
  raw.exec('CREATE TRIGGER "'+trigger+'" AFTER INSERT ON _users BEGIN SELECT 1; END');await assert.rejects(systemReleaseRevisionStamp(database,[]));
  // The legacy installer preserves existing triggers; explicit test-only removal precedes repair.
  raw.exec('DROP TRIGGER "'+trigger+'"');
  await database.execute({kind:'installSystemHooks'});assert.ok(await systemReleaseRevisionStamp(database,[]));
 }finally{await database.close();}
});
test('System foundation runtime provisions and reopens an isolated SQLite file',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'builder-foundation-')),file=path.join(folder,'system.db');
 const {openSystemFoundation}=require('../.test-build/system-foundation-runtime.js');
 let runtime;
 try{
  runtime=await openSystemFoundation({NOCODE_DB_PATH:file},{approvedHosts:[]});
  assert.equal(runtime.database.provider,'sqlite');assert.equal(runtime.migration.applied.length,10);await runtime.close();runtime=undefined;
  runtime=await openSystemFoundation({NOCODE_DB_PATH:file},{approvedHosts:[]});assert.deepEqual(runtime.migration.applied,[]);
 }finally{if(runtime)await runtime.close();if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(folder);}
});
test('System runtime singleton runs end-to-end setup, apps, settings and logout on SQLite',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'builder-runtime-')),file=path.join(folder,'runtime.db');
 try{await require('./system-runtime-contract.cjs')({NOCODE_DB_PATH:file});}
 finally{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(folder);}
});
test('Identity startup refuses to adopt legacy tables without a migration ledger',async()=>{
 for(const table of ['_users','_roles','_sessions','_user_profiles','_auth_attempts']){
  const raw=new Database(':memory:');raw.exec('CREATE TABLE '+table+'(id INTEGER PRIMARY KEY)');const database=sqliteDatabaseAdapter(raw,true);
  try{const {initializeSystemIdentity}=require('../.test-build/system-identity-startup.js');await assert.rejects(initializeSystemIdentity(database),/explicit adoption/);assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='_system_database_migrations'").get().n,0);}finally{await database.close();}
 }
});
test('SQLite async transaction excludes interleaved outside writes',async()=>{
 const raw=new Database(':memory:'); raw.exec('CREATE TABLE adapter_contract(id INTEGER PRIMARY KEY,label TEXT,enabled INTEGER)');
 const adapter=sqliteDatabaseAdapter(raw,true);
 let release, entered;
 const enteredPromise=new Promise(resolve=>entered=resolve), gate=new Promise(resolve=>release=resolve);
 const transaction=adapter.transaction(async tx=>{
  await tx.execute({kind:'insert',table:'adapter_contract',values:{id:1,label:'rollback',enabled:1}});
  entered(); await gate; throw new Error('rollback');
 });
 const rejected=assert.rejects(transaction,/rollback/); await enteredPromise;
 const outside=adapter.execute({kind:'insert',table:'adapter_contract',values:{id:2,label:'survives',enabled:1}});
 release(); await rejected; await outside;
 const result=await adapter.execute({kind:'select',table:'adapter_contract',columns:['id'],limit:10});
 assert.deepEqual(result.rows,[{id:2}]); await adapter.close();
});
test('Universal compiler rejects injection identifiers and unbounded queries',()=>{
 assert.throws(()=>compileDatabaseQuery('postgresql',{kind:'select',table:'users;drop',columns:['id'],limit:10}));
 assert.throws(()=>compileDatabaseQuery('sqlite',{kind:'select',table:'users',columns:['id'],limit:1001}));
 assert.throws(()=>compileDatabaseQuery('postgresql',{kind:'update',table:'users',values:{name:'x'},filters:[]}));
 const query=compileDatabaseQuery('postgresql',{kind:'update',table:'users',values:{name:'new'},filters:[{column:'id',operator:'eq',value:42}]});
 assert.match(query.text,/SET "name" = \$2 WHERE "id" = \$1/); assert.deepEqual(query.values,[42,'new']);
 assert.throws(()=>compileDatabaseQuery('sqlite',{kind:'createTable',table:'invalid',columns:[{name:'id',type:'text'},{name:'id',type:'text'}],primaryKey:['id']}));
 assert.throws(()=>compileDatabaseQuery('postgresql',{kind:'createTable',table:'invalid',columns:[{name:'id',type:'text'}],primaryKey:['missing']}));
 assert.throws(()=>compileDatabaseQuery('postgresql',{kind:'createTable',table:'invalid',columns:[{name:'id',type:'text',nullable:true}],primaryKey:['id']}));
});
test('Connection manager isolates scopes, deduplicates opens and closes late connections',async()=>{
 const {DatabaseConnectionManager}=require('../.test-build/database-manager.js');
 const manager=new DatabaseConnectionManager();let opens=0,closes=0,release;
 const scope={kind:'managed',appId:'a',sourceId:'main'};
 const gate=new Promise(resolve=>release=resolve);
 manager.register(scope,async()=>{opens++;await gate;return {provider:'sqlite',close:async()=>{closes++;}};});
 const first=manager.resolve(scope),second=manager.resolve(scope);
 await assert.rejects(manager.resolve({...scope,appId:'b'}));
 const closing=manager.close(); release();
 assert.equal(await first,await second);await closing;
 assert.equal(opens,1);assert.equal(closes,1);
 await assert.rejects(manager.resolve(scope),/closed/);
});
test('Connection manager allows retry after failed open',async()=>{
 const {DatabaseConnectionManager}=require('../.test-build/database-manager.js');
 const manager=new DatabaseConnectionManager();let attempts=0;
 manager.register({kind:'system'},async()=>{if(++attempts===1)throw new Error('offline');return {close:async()=>{}};});
 await assert.rejects(manager.resolve({kind:'system'}),/offline/);
 assert.ok(await manager.resolve({kind:'system'}));await manager.close();
});
