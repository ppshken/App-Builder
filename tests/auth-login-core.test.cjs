const {test}=require('node:test');
const assert=require('node:assert/strict');
const {executeLogin}=require('../.test-build/auth-login-core');
const {AuthError}=require('../.test-build/auth-error');
const account={id:12,name:'Test',email:'',role:'user',username:'tester',password_hash:'fixture',active:1};
function fixture(user=account){const calls=[];return {calls,repository:{find:async id=>(calls.push(['find',id]),user),throttle:async id=>{calls.push(['throttle',id]);},record:async(u,event,status)=>{calls.push([event,status]);},clearAttempt:async id=>{calls.push(['clear',id]);},createSession:async u=>(calls.push(['session',u]),u)}};}
test('login normalizes identifier, preserves ordering and excludes credentials',async()=>{
 const f=fixture();const result=await executeLogin({username:' TESTER ',password:'test'},f.repository,async()=>true);
 assert.deepEqual(f.calls.map(c=>c[0]),['find','throttle','login','clear','session']);
 assert.equal(f.calls[0][1],'tester');assert.equal(f.calls[1][1],'user:12');assert.equal(result.password_hash,undefined);assert.equal(result.active,undefined);
});
test('unknown account still verifies dummy credentials without creating session',async()=>{
 const f=fixture(undefined); // Explicit absent account rather than fixture default.
 f.repository.find=async()=>undefined;let stored;
 await assert.rejects(executeLogin({email:'unknown',password:'test'},f.repository,async(p,s)=>(stored=s,false)),e=>e instanceof AuthError&&e.status===401);
 assert.match(stored,/^scrypt-v1:0{32}:0{128}$/);assert.deepEqual(f.calls,[['throttle','unknown']]);
});
test('disabled account cannot log in even with valid password',async()=>{
 const f=fixture({...account,active:0});await assert.rejects(executeLogin({username:'tester',password:'test'},f.repository,async()=>true),{status:401});
 assert.deepEqual(f.calls.map(c=>c[0]),['find','throttle','login_failed']);
});
test('throttle stops password verification and session creation',async()=>{
 const f=fixture();f.repository.throttle=async()=>{throw new AuthError('locked',429);};let verified=false;
 await assert.rejects(executeLogin({username:'tester',password:'test'},f.repository,async()=>(verified=true,true)),{status:429});assert.equal(verified,false);
});
test('invalid input never reaches storage',async()=>{
 const f=fixture();await assert.rejects(executeLogin({username:'',password:'test'},f.repository,async()=>true),{status:401});assert.deepEqual(f.calls,[]);
});
