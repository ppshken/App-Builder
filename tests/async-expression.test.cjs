const {test}=require('node:test');
const assert=require('node:assert/strict');
const {evaluateExpression}=require('../.test-build/expression');
const {evaluateAsyncExpression}=require('../.test-build/async-expression');
const data={columns:['id','score','created'],key:'id',rows:[{id:1,score:4,created:1},{id:2,score:8,created:2}],labels:{},refs:{}};
test('async formulas match synchronous SELECT, aggregation, ordering and references',async()=>{
  for(const formula of ['SUM(SELECT(items[score], [score] > 4))','INDEX(ORDERBY(items[id],[created],TRUE),1)','[parent].[score]']){
    const options={refTables:{parent:'items'},now:new Date('2026-11-30T00:00:00Z')};
    const row={parent:2};
    const expected=evaluateExpression(formula,row,{...options,getTable:()=>data,getReferenceTable:()=>data});
    const actual=await evaluateAsyncExpression(formula,row,{table:async()=>data,reference:async()=>data},options);
    assert.deepEqual(actual,expected);
  }
});
test('async evaluation preserves lazy branches and request-local reuse',async()=>{
  let reads=0;
  const reader={table:async()=>{reads++;return data;}};
  assert.equal(await evaluateAsyncExpression('IF(TRUE,7,SUM(items[score]))',{},reader),7);
  assert.equal(reads,0);
  assert.equal(await evaluateAsyncExpression('SUM(items[score])+SUM(items[score])',{},reader),24);
  assert.equal(reads,1);
});
test('async evaluation propagates denial and enforces budgets and cancellation',async()=>{
  await assert.rejects(evaluateAsyncExpression('SUM(items[score])',{}, {table:async()=>{throw new Error('denied');}}),/denied/);
  await assert.rejects(evaluateAsyncExpression('SUM(items[score])',{}, {table:async()=>data},{},{maxRows:1}),/จำนวนแถว/);
  const controller=new AbortController();controller.abort();let called=false;
  await assert.rejects(evaluateAsyncExpression('SUM(items[score])',{}, {table:async()=>{called=true;return data;}},{},{signal:controller.signal}));
  assert.equal(called,false);
});
