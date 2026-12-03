const assert=require('node:assert/strict');
const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup');
const {createSystemAuthHttp}=require('../.test-build/system-auth-http');
const {SystemSessionRepository}=require('../.test-build/system-session-repository');

module.exports=async database=>{
  await initializeSystemFoundation(database);
  const http=createSystemAuthHttp(database);
  const makeRequest=(path,method='GET',input,token,host='localhost',draft=false)=>new Request('http://'+host+'/api/auth/'+path,{
    method,body:input===undefined?undefined:JSON.stringify(input),
    headers:token?{cookie:'nocode_session='+token+(draft?'; nocode_draft=fixture':'')}:{},
  });
  const owner={name:' Test Owner ',username:'owner-fixture',password:'fixture-before',nickname:'Owner',department:'QA'};
  assert.equal((await http.setup(makeRequest('setup','POST',owner,undefined,'example.test'))).status,403);
  assert.equal((await (await http.session(makeRequest('session'))).json()).needsSetup,true);
  const requests=await Promise.all([http.setup(makeRequest('setup','POST',owner)),http.setup(makeRequest('setup','POST',owner))]);
  assert.deepEqual(requests.map(response=>response.status).sort(),[200,409]);
  const created=requests.find(response=>response.ok),{user}=await created.json();
  const token=created.headers.getSetCookie()[0].split(';')[0].slice('nocode_session='.length);
  assert.ok(Number.isSafeInteger(user.id)&&user.id>0);
  assert.equal(user.name,'Test Owner');
  assert.equal(user.email,'');
  assert.equal(user.password_hash,undefined);
  assert.equal(Number((await database.execute({kind:'countRows',table:'_users'})).rows[0].count),1);
  const edit={op:'profile',name:' Test Owner Updated ',nickname:'Updated',avatar:'data:image/png;base64,AAAA',department:'Ignored',username:'ignored'};
  assert.equal((await http.updateProfile(makeRequest('profile','PATCH',edit,token,'localhost',true))).status,409);
  const updated=await http.updateProfile(makeRequest('profile','PATCH',edit,token));
  assert.equal(updated.status,200);
  const {user:profile,roleLabel}=await updated.json();
  assert.equal(profile.name,'Test Owner Updated');
  assert.equal(profile.avatar,edit.avatar);
  assert.equal(profile.username,owner.username);
  assert.equal(profile.department,owner.department);
  assert.ok(roleLabel);
  assert.equal((await http.profile(makeRequest('profile'))).status,401);

  const sessions=new SystemSessionRepository(database);
  const other=await sessions.create(user.id);
  const change={op:'password',currentPassword:'incorrect',password:'fixture-after'};
  assert.equal((await http.updateProfile(makeRequest('profile','PATCH',change,token))).status,401);
  assert.ok(await sessions.user(other.token));
  change.currentPassword=owner.password;
  assert.equal((await http.updateProfile(makeRequest('profile','PATCH',change,token))).status,200);
  assert.equal(await sessions.user(other.token),null);
  assert.ok(await sessions.user(token));
  assert.equal((await http.login(makeRequest('login','POST',{username:owner.username,password:owner.password}))).status,401);
  assert.equal((await http.login(makeRequest('login','POST',{username:owner.username,password:change.password}))).status,200);
};
