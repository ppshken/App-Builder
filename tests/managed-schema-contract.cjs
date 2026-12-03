const assert=require('node:assert/strict');
module.exports=async function managedSchemaContract(database){
 const {createManagedSchema}=require('../.test-build/managed-schema.js');
 const column=(name,type,extra={})=>({name,label:name,type,...extra});
 await createManagedSchema(database,[
  {name:'managed_parents',columns:[column('code','text',{is_key:true}),column('price','price'),column('flag','yesno'),column('computed','decimal',{is_virtual:1,virtual_expr:'1'})]},
  {name:'managed_children',columns:[column('parent_id','ref',{ref_table:'managed_parents'}),column('serial','text',{is_unique:true}),column('amount','number')]},
 ]);
 const fields=(await database.execute({kind:'columnNames',table:'t_managed_parents'})).rows.map(row=>row.name);
 assert.deepEqual(fields,['id','code','price','flag']);
 const insert=(table,values)=>database.execute({kind:'insert',table,values});
 await insert('t_managed_parents',{id:3000000000,code:'P1',price:12.25,flag:null});
 await insert('t_managed_children',{parent_id:'3000000000',serial:'S1',amount:1.5});
 const child=(await database.execute({kind:'select',table:'t_managed_children',columns:['id','parent_id','amount'],textColumns:['id','parent_id'],limit:10})).rows[0];
 assert.equal(child.parent_id,'3000000000');assert.equal(child.amount,1.5);
 await database.execute({kind:'insertMany',table:'t_managed_parents',columns:['id','code'],rows:[[2,'P2'],[10,'P10'],[100,'P100']]});
 assert.deepEqual((await database.execute({kind:'select',table:'t_managed_parents',columns:['id'],textColumns:['id'],order:[{column:'id'}],limit:10})).rows.map(row=>row.id),['2','10','100','3000000000']);
 await assert.rejects(insert('t_managed_children',{parent_id:999,serial:'bad'}));
 await assert.rejects(insert('t_managed_children',{parent_id:'3000000000',serial:'S1'}));
 for(const serial of ['',null,'\t\u00a0\u3000','\t\u00a0\u3000'])await insert('t_managed_children',{parent_id:'3000000000',serial});
 await database.execute({kind:'update',table:'t_managed_children',values:{amount:3.75},filters:[{column:'serial',operator:'eq',value:'S1'}]});
 assert.equal((await database.execute({kind:'select',table:'t_managed_children',columns:['amount'],filters:[{column:'serial',operator:'eq',value:'S1'}],limit:1})).rows[0].amount,3.75);
 await assert.rejects(database.execute({kind:'delete',table:'t_managed_parents',filters:[{column:'id',operator:'eq',value:3000000000}]}));
 await assert.rejects(createManagedSchema(database,[{name:'managed_parents',columns:[]}]),/already exists/);
 await createManagedSchema(database,[{name:'managed_extra',columns:[column('parent','ref',{ref_table:'managed_parents'})]}],['managed_parents']);
 await createManagedSchema(database,[{name:'managed_cycle_a',columns:[column('other','ref',{ref_table:'managed_cycle_b'})]},{name:'managed_cycle_b',columns:[column('other','ref',{ref_table:'managed_cycle_a'})]}]);
 await insert('t_managed_cycle_a',{id:1,other:null});await insert('t_managed_cycle_b',{id:1,other:1});
 await database.execute({kind:'update',table:'t_managed_cycle_a',values:{other:1},filters:[{column:'id',operator:'eq',value:1}]});
 await assert.rejects(createManagedSchema(database,[{name:'missing_reference',columns:[column('parent','ref',{ref_table:'not_connected'})]}]),/resolved table/);
 const failed={...database,transaction:operation=>database.transaction(session=>operation({execute:async query=>{const result=await session.execute(query);if(query.kind==='createManagedSchema')throw new Error('injected managed schema failure');return result;}}))};
 await assert.rejects(createManagedSchema(failed,[{name:'managed_rollback',columns:[column('name','text')]}]),/injected managed schema failure/);
 assert.equal(Number((await database.execute({kind:'tableExists',table:'t_managed_rollback'})).rows[0].count),0);
 await createManagedSchema(database,[{name:'negative_ids',columns:[column('label','text')]}]);
 await insert('t_negative_ids',{id:-5,label:'Negative explicit key'});
 assert.equal((await database.transaction(session=>session.execute({kind:'identityState',table:'t_negative_ids',column:'id'}))).rows[0].floor,'0');
};
