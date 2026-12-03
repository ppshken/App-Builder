const {test}=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const {initializeDatabase}=require('../.test-build/schema.js');
const {sqliteDatabaseAdapter}=require('../.test-build/database-sqlite.js');
const {SystemAuthorization}=require('../.test-build/system-authorization.js');
const {accessFor}=require('../.test-build/permissions.js');
const {withDatabase}=require('../.test-build/db.js');
const {withApplication}=require('../.test-build/application-context.js');
const user={id:2,name:'Test',email:'',role:'staff'};
const rights={read:true,create:true,update:true,delete:true,export:true};
async function fixture(run){
 const raw=new Database(':memory:');initializeDatabase(raw,':memory:');
 raw.exec("INSERT INTO _roles VALUES('staff','Staff',1); INSERT INTO _users(id,name,email,password_hash,role,active,created_at) VALUES(2,'Test',NULL,'test','staff',1,0); INSERT INTO _tables(name,label) VALUES('cars','Cars'); INSERT INTO _role_tables VALUES('staff','cars',1,1,1,0,1); INSERT INTO _role_row_rules VALUES('staff','cars','read','TRUE')");
 const adapter=sqliteDatabaseAdapter(raw,true),authorization=new SystemAuthorization(adapter);
 const parity=async(account=user,application)=>withDatabase(raw,async()=>{
  const compare=async()=>{const expected=accessFor(account);const actual=await authorization.accessFor(account,application);assert.deepEqual(actual,expected);return actual;};
  return application?withApplication(application,compare):compare();
 });
 try{await run({raw,authorization,parity});}finally{await adapter.close();}
}
test('Async authorization matches legacy owner, anonymous, legacy roles and dataset ceilings',async()=>fixture(async({parity})=>{
 await parity(null);await parity({...user,role:'owner'});await parity();
 const access=await parity(user,{id:'default',datasets:{cars:{...rights,update:false}}});
 assert.equal(access.tables.cars.update,false);assert.equal(access.builder,true);
 await parity({...user,role:'missing'},{id:'default',datasets:{cars:rights}});
}));
test('Async authorization matches local grants, auto grants, row rules and disabled membership',async()=>fixture(async({raw,parity})=>{
 raw.exec("INSERT INTO _application_local_roles(app_id,name,label,auto_grant) VALUES('default','local','Local',0); INSERT INTO _application_members VALUES('default',2,'local',1); INSERT INTO _application_role_tables VALUES('default','local','cars',1,1,1,1,1); INSERT INTO _application_role_rows VALUES('default','local','cars','read','[id]>0')");
 const application={id:'default',datasets:{cars:{...rights,delete:false}}};
 const local=await parity(user,application);assert.equal(local.tables.cars.delete,false);assert.equal(local.rowRules['cars:read'],'[id]>0');
 raw.exec("UPDATE _application_local_roles SET auto_grant=1; INSERT INTO _actions(name,label,table_name,kind) VALUES('update_car','Update','cars','set'),('delete_car','Delete','cars','delete')");
 const auto=await parity(user,application);assert.deepEqual(auto.actions,['update_car']);
 raw.exec('UPDATE _application_members SET can_use=0');await parity(user,application);
}));
test('Separated Builder and missing membership match the legacy authorization boundary',async()=>fixture(async({raw,parity})=>{
 raw.exec('INSERT OR REPLACE INTO _builder_security VALUES(1,1)');
 const application={id:'default',datasets:{cars:rights}};
 const denied=await parity(user,application);assert.equal(denied.builder,false);
 raw.exec("INSERT INTO _application_builders VALUES('default',2)");
 const builder=await parity(user,application);assert.equal(builder.builder,true);assert.equal(builder.effectiveRole.label,'Staff');
}));
test('Legacy authorization routes action grants to the selected application configuration',async()=>fixture(async({raw,parity})=>{
 const {createApplicationConfig}=require('../.test-build/application-schema.js');
 const {applicationTable}=require('../.test-build/application-context.js');
 const id='a_'+'2'.repeat(24);
 raw.prepare('INSERT INTO _applications(id,label,created_at) VALUES(?,?,0)').run(id,'Parity application');
 createApplicationConfig(raw,id);
 raw.prepare('INSERT INTO _application_roles VALUES(?,?,1,0)').run(id,'staff');
 raw.exec("INSERT INTO _actions(name,label,table_name,kind) VALUES('default_action','Default','cars','set'); INSERT INTO _role_actions VALUES('staff','default_action')");
 raw.prepare('INSERT INTO "'+applicationTable(id,'_actions')+'"(name,label,table_name,kind) VALUES(?,?,?,?)').run('app_action','Application','cars','set');
 raw.prepare('INSERT INTO "'+applicationTable(id,'_role_actions')+'" VALUES(?,?)').run('staff','app_action');
 const result=await parity(user,{id,datasets:{cars:rights}});
 assert.deepEqual(result.actions,['app_action']);assert.equal(result.builder,false);
}));
