const assert=require('node:assert/strict');
module.exports=async function migrationContract(database){
 const {migrateSystemDatabase}=require('../.test-build/database-migrations.js');
 const table=name=>({kind:'createTable',table:name,columns:[{name:'id',type:'integer'},{name:'label',type:'text',nullable:true}],primaryKey:['id']});
 const initial={id:'001_contract',commands:[table('migration_contract')]};
 assert.deepEqual((await migrateSystemDatabase(database,[initial])).applied,['001_contract']);
 assert.deepEqual((await migrateSystemDatabase(database,[initial])).applied,[]);
 await assert.rejects(migrateSystemDatabase(database,[{...initial,commands:[table('changed_contract')]}]),/has changed/);
 const bad={id:'002_contract',commands:[table('rolled_back_contract'),{...table('invalid_contract'),columns:[{name:'id',type:'unsupported'}]}]};
 await assert.rejects(migrateSystemDatabase(database,[initial,bad]),/Unsupported column type/);
 await assert.rejects(database.execute({kind:'select',table:'rolled_back_contract',columns:['id'],limit:1}));
 const valid={id:'002_contract',commands:[table('committed_contract')]};
 const results=await Promise.all([migrateSystemDatabase(database,[initial,valid]),migrateSystemDatabase(database,[initial,valid])]);
 assert.equal(results.reduce((total,result)=>total+result.applied.length,0),1);
 await assert.rejects(migrateSystemDatabase(database,[initial]),/unknown system migration/);
};
