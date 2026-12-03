const assert=require('node:assert/strict');
const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup');
const {migrateSystemDatabase}=require('../.test-build/database-migrations');
const {SYSTEM_FOUNDATION_BASE_MIGRATIONS}=require('../.test-build/system-metadata-schema');
const {createSystemLogin}=require('../.test-build/system-login');
const {createSystemAuthHttp}=require('../.test-build/system-auth-http');
const {hashPassword}=require('../.test-build/password');
const {SystemSessionRepository}=require('../.test-build/system-session-repository');
const {tokenHash}=require('../.test-build/auth-attempt-policy');

module.exports=async database=>{
  // Verify upgrade from a database already provisioned with migrations 001 and 002.
  await migrateSystemDatabase(database,SYSTEM_FOUNDATION_BASE_MIGRATIONS);
  assert.deepEqual((await initializeSystemFoundation(database)).applied,['003_system_usage','004_shared_dataset_grants','005_system_media','006_system_runtime_config','007_system_push_delivery','008_system_server_config','009_system_app_backup_stages','010_system_media_external_storage']);
  const password='test-only-password';
  const password_hash=await hashPassword(password);
  await database.execute({kind:'insert',table:'_users',values:{
    id:12,name:'Login fixture',role:'owner',username:'BuildUser',email:'Builder@Example.test',password_hash,created_at:Date.now(),
  }});
  const login=createSystemLogin(database);
  const session=await login({username:' BUILDUSER ',password});
  const byEmail=await login({email:'builder@example.TEST',password});
  assert.deepEqual(session.user,{id:12,name:'Login fixture',role:'owner',username:'BuildUser',email:'Builder@Example.test'});
  assert.deepEqual(await new SystemSessionRepository(database).user(byEmail.token),session.user);
  const scope=tokenHash('user:12');
  const expiresAt=Date.now()+60_000;
  await database.execute({kind:'insert',table:'_auth_attempts',values:{scope,count:4,expires_at:expiresAt}});
  const concurrent=await Promise.allSettled([
    login({username:'builduser',password:'wrong'}),
    login({email:'builder@example.test',password:'wrong'}),
  ]);
  assert.ok(concurrent.every(result=>result.status==='rejected'));
  assert.deepEqual(concurrent.map(result=>result.reason.status).sort(),[401,429]);
  const filters=[{column:'scope',operator:'eq',value:scope}];
  const attempt=(await database.execute({kind:'select',table:'_auth_attempts',columns:['count','expires_at'],filters,limit:1})).rows[0];
  assert.equal(Number(attempt.count),5);
  assert.equal(Number(attempt.expires_at),expiresAt);
  await assert.rejects(login({username:'builduser',password}),{status:429});
  const global=[{column:'scope',operator:'eq',value:'global'}];
  assert.equal(Number((await database.execute({kind:'select',table:'_auth_attempts',columns:['count'],filters:global,limit:1})).rows[0].count),3);
  await database.execute({kind:'update',table:'_auth_attempts',filters,values:{expires_at:Date.now()-1}});
  await login({username:'builduser',password});
  assert.equal((await database.execute({kind:'select',table:'_auth_attempts',columns:['count'],filters,limit:1})).rows.length,0);
  await database.execute({kind:'update',table:'_auth_attempts',filters:global,values:{count:20}});
  await assert.rejects(login({username:'builduser',password}),{status:429});
  await database.execute({kind:'delete',table:'_auth_attempts',filters:global});
  await database.execute({kind:'insert',table:'_users',values:{
    id:13,name:'Ambiguous fixture',role:'owner',username:'builder@example.test',password_hash,created_at:Date.now(),
  }});
  await assert.rejects(login({email:'builder@example.test',password}),{status:401});
  const {rows:events}=await database.execute({
    kind:'select',table:'_app_usage',
    columns:['actor_id','actor_name','app_id','target','event','status','occurred_at','request_json','error_detail'],
    order:[{column:'id'}],limit:20,
  });
  assert.deepEqual(events.map(({event,status})=>[event,Number(status)]),[['login',200],['login',200],['login_failed',401],['login',200]]);
  for(const row of events){
    assert.equal(Number(row.actor_id),12);
    assert.equal(row.actor_name,'Login fixture');
    assert.equal(row.app_id,null);
    assert.equal(row.target,'login');
    assert.ok(Number(row.occurred_at)>0);
    assert.equal(row.request_json,'');
    assert.equal(row.error_detail,'');
  }

  const http=createSystemAuthHttp(database);
  const request=(path,{token='',origin,body,method='GET'}={})=>new Request('https://builder.example.test/api/auth/'+path,{
    method,
    headers:{...(token?{cookie:'nocode_session='+token}:{}),...(origin?{origin}:{})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const response=await http.login(request('login',{method:'POST',body:{username:'builduser',password}}));
  assert.equal(response.status,200);
  assert.equal((await response.json()).redirectTo,'/apps');
  assert.equal(response.headers.get('cache-control'),'no-store');
  const loginCookie=response.headers.getSetCookie()[0];
  assert.match(loginCookie,/; Secure/i);
  assert.match(loginCookie,/; HttpOnly/i);
  const token=loginCookie.split(';')[0].slice('nocode_session='.length);
  const status=await http.session(request('session',{token}));
  const current=await status.json();
  assert.equal(current.user.id,12);
  assert.equal(current.needsSetup,false);
  assert.equal(current.access.owner,true);
  assert.match(status.headers.get('set-cookie'),/Max-Age=2592000/);

  const other=await new SystemSessionRepository(database).create(13);
  assert.equal((await http.logout(request('logout?all=1',{method:'POST',token,origin:'https://other.example.test'}))).status,403);
  const single=await http.logout(request('logout',{method:'POST',token}));
  assert.equal(single.status,200);
  assert.match(single.headers.get('set-cookie'),/Max-Age=0/);
  const ended=await http.session(request('session',{token}));
  assert.equal((await ended.json()).user,null);
  assert.equal(ended.headers.get('set-cookie'),null);
  assert.equal((await (await http.session(request('session',{token:byEmail.token}))).json()).user.id,12);
  assert.equal((await http.logout(request('logout?all=1',{method:'POST'}))).status,401);
  assert.equal((await http.logout(request('logout?all=1',{method:'POST',token:byEmail.token}))).status,200);
  assert.equal((await (await http.session(request('session',{token:session.token}))).json()).user,null);
  assert.equal((await (await http.session(request('session',{token:other.token}))).json()).user.id,13);
  const logoutHistory=await database.execute({kind:'countRows',table:'_app_usage',filters:[{column:'event',operator:'eq',value:'logout'}]});
  assert.equal(Number(logoutHistory.rows[0].count),2);
};
