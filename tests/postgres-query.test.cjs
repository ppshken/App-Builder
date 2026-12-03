const {test} = require('node:test');
const assert = require('node:assert/strict');
const {postgresPage, postgresRowKey, postgresIdentifier} = require('../.test-build/postgres-query.js');
const {encryptPostgresSecret, decryptPostgresSecret} = require('../.test-build/postgres-secrets.js');
const table = {schema:'public',name:'orders',columns:['id','status','tenant'],primaryKey:['tenant','id']};
test('PostgreSQL values remain parameters and identifiers are quoted',()=>{
 const query = postgresPage(table,{filters:{status:"'; DELETE FROM orders; --"}});
 assert.equal(query.values[0],"'; DELETE FROM orders; --");
 assert.ok(!query.text.includes('DELETE'));
 assert.match(query.text,/ORDER BY "tenant" ASC, "id" ASC LIMIT \$2 OFFSET \$3/);
 assert.equal(postgresIdentifier('a"b'),'"a""b"');
});
test('PostgreSQL rejects unknown columns and unbounded reads',()=>{
 for(const limit of [0,1001,Infinity,1.5]) assert.throws(()=>postgresPage(table,{limit}));
 assert.throws(()=>postgresPage(table,{order:[{column:'secret'}]}));
 assert.throws(()=>postgresPage(table,{filters:{secret:1}}));
});
test('PostgreSQL composite identity preserves UUID and bigint precision',()=>{
 const key=postgresRowKey(table,{tenant:'uuid-value',id:'9223372036854775807'});
 assert.deepEqual(JSON.parse(Buffer.from(key,'base64url').toString()),['uuid-value','9223372036854775807']);
 assert.notEqual(key,postgresRowKey(table,{tenant:'uuid-value',id:'9223372036854775806'}));
 assert.throws(()=>postgresRowKey(table,{tenant:'uuid-value',id:9007199254740992}));
 assert.throws(()=>postgresRowKey({...table,primaryKey:[]},{}));
});
test('PostgreSQL null filters use IS NULL without a bound value',()=>{
 const query=postgresPage(table,{filters:{status:null},limit:10,offset:20});
 assert.match(query.text,/"status" IS NULL/); assert.deepEqual(query.values,[10,20]);
});
test('PostgreSQL secrets are authenticated and bound to app and connection',()=>{
 const key='ab'.repeat(32), secret='isolated-test-password';
 const envelope=encryptPostgresSecret(secret,key,'app-a','conn-a');
 assert.ok(!envelope.includes(secret));
 assert.notEqual(envelope,encryptPostgresSecret(secret,key,'app-a','conn-a'));
 assert.equal(decryptPostgresSecret(envelope,key,'app-a','conn-a'),secret);
 assert.throws(()=>decryptPostgresSecret(envelope,key,'app-b','conn-a'));
 assert.throws(()=>decryptPostgresSecret(envelope,key,'app-a','conn-b'));
 assert.throws(()=>decryptPostgresSecret(envelope,'cd'.repeat(32),'app-a','conn-a'));
 assert.throws(()=>encryptPostgresSecret(secret,'short','app-a','conn-a'));
});
