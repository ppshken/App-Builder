const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

module.exports = async ({ call, post, selectApp, database, base, cookies, selected }) => {
  const result = [];
  const run = async (id, test, partial = false) => {
    if (selected && !selected.includes(id)) return;
    const start = performance.now();
    try {
      const actual = await test();
      result.push({ id, status: typeof partial==='string' ? partial : partial ? 'PARTIAL' : 'PASS', actual, ms: Math.round(performance.now() - start) });
    } catch (error) {
      result.push({ id, status: 'FAIL', actual: String(error.message).slice(0, 350), ms: Math.round(performance.now() - start) });
    }
  };
  const use = async (label, definitions) => {
    const app = await post('/api/applications', {label});
    selectApp(app.id);
    for (const [name, columns] of Object.entries(definitions)) await post('/api/tables', {name, label:name, columns});
    return app;
  };
  const col = (name, type = 'text', options = {}) => ({name,type,...options});
  const ref = (name, ref_table) => col(name, 'ref', {ref_table});
  const virtual = (name, virtual_expr, type = 'decimal') => col(name,type,{virtual_expr,is_virtual:true});
  const add = async (table, data) => Number((await post('/api/data/'+table,data)).id);
  const put = (table,id,data,status=200) => call('/api/data/'+table+'?id='+id,{method:'PUT',data,status});
  const get = async (table,id) => (await call('/api/data/'+table+'?id='+id))[0];
  const formula = (table, rowId, source, status=200) => post('/api/expression-data',{table,rowId,source},status);
  const value = async (table,id,source) => {
    try{return (await formula(table,id,source)).value;}
    catch(error){throw new Error(source+': '+error.message);}
  };

  async function inBrowser(test) {
    const {chromium,expect}=require('@playwright/test');
    const browser=await chromium.launch({channel:process.env.NOCODE_BROWSER_CHANNEL||'msedge',headless:true});
    try {
      const page=await browser.newPage();
      await page.context().addCookies(cookies().split('; ').map(part=>({name:part.slice(0,part.indexOf('=')),value:part.slice(part.indexOf('=')+1),url:base})));
      return await test(page,expect);
    } finally { await browser.close(); }
  }

  const inventory = await use('QA Inventory', {
    inv_categories:[col('status')],
    inv_products:[col('title','text',{required:true,is_unique:true}),col('status','text',{default_expr:'"Active"'}),col('quantity','number'),col('unit_price','decimal'),col('discount_percent','decimal'),col('note','text',{required_if:'[quantity] = 9',show_if:'[quantity] = 9'}),ref('category_id','inv_categories'),virtual('gross','[quantity] * [unit_price]')],
    inv_suppliers:[col('title')], inv_stock_in:[ref('product_id','inv_products'),col('qty','number')],
    inv_stock_out:[ref('product_id','inv_products'),col('qty','number')],
  });
  const catActive=await add('inv_categories',{status:'Active'});
  const catInactive=await add('inv_categories',{status:'Inactive'});
  const product=await add('inv_products',{title:'QA Product',quantity:3,unit_price:150,discount_percent:10,category_id:catActive});
  await run('TC-001',async()=>{
    const id=await add('inv_products',{title:'CRUD probe'});
    assert.equal((await get('inv_products',id)).status,'Active');
    await post('/api/data/inv_products',{status:'Active'},422);
    await put('inv_products',id,{title:'CRUD updated'});
    assert.equal((await database.query('SELECT title FROM t_inv_products WHERE id=$1',[id])).rows[0].title,'CRUD updated');
    await call('/api/data/inv_products?id='+id,{method:'DELETE'});
    assert.equal((await database.query('SELECT id FROM t_inv_products WHERE id=$1',[id])).rowCount,0);
    return 'Create, default, required validation, update, delete and SQL persistence verified. Duplicate action and unique rejection not covered.';
  },true);
  await run('TC-002',async()=>{
    assert.equal(await value('inv_products',product,'[quantity] * [unit_price]'),450);
    assert.equal(await value('inv_products',product,'([quantity] * [unit_price]) * (1 - ([discount_percent] / 100))'),405);
    assert.equal(await value('inv_products',product,'-2 * 0.5'),-1);
    return '450, 405 and -1; division by zero and null not covered.';
  },true);
  await run('TC-003',async()=>{
    assert.equal(await value('inv_products',product,'IF(AND([quantity] > 0, NOT(OR(FALSE, FALSE))), [quantity] * [unit_price], 0)'),450);
    assert.equal(await value('inv_products',product,'IFS(FALSE, 11, TRUE, 22)'),22);
    return 'Nested IF/AND/OR/NOT and IFS passed. SWITCH and mixed types not covered.';
  },true);
  if(!selected||selected.some(id=>['TC-004','TC-006','TC-026'].includes(id))){
    for(let start=1;start<100;start+=5)await Promise.all(Array.from({length:Math.min(5,100-start)},(_,offset)=>{
      const i=start+offset;
      return add('inv_products',{title:'Product '+i,status:i<70?'Active':'Inactive',category_id:i<70?catActive:catInactive});
    }));
  }
  await run('TC-004',async()=>{
    const read=()=>value('inv_products',product,'SELECT(inv_products[id], [status] = "Active")');
    const first=await read();
    assert.equal(first.length,70);
    assert.equal(new Set(first.map(String)).size,70);
    const expected=(await database.query("SELECT id FROM t_inv_products WHERE status='Active' ORDER BY id")).rows.map(r=>String(r.id));
    assert.deepEqual(first.map(String).sort(),expected.sort());
    await put('inv_products',product,{status:'Inactive'});
    assert.equal((await read()).length,69);
    return '70 unique active IDs agree with SQL, then 69 after update.';
  });
  await run('TC-006',async()=>{
    const nested='SELECT(inv_products[id], IN([category_id], SELECT(inv_categories[id], [status] = "Active")))';
    assert.equal((await value('inv_products',product,nested)).length,70);
    assert.deepEqual(await value('inv_products',product,nested.replace('"Active"','"Missing"')),[]);
    return 'Two-level SELECT and empty result verified; levels 3 and 5 not covered.';
  },true);
  await run('TC-026',async()=>{
    const source='COUNT(SELECT(inv_products[id], [status] = "Active"))';
    const measure=async()=>{const t=performance.now();await value('inv_products',product,source);return Math.round(performance.now()-t);};
    const first=await measure(), repeated=[];
    for(let i=0;i<10;i++)repeated.push(await measure());
    repeated.sort((a,b)=>a-b);
    return {rows:100,firstMs:first,p50Ms:repeated[4],p95Ms:repeated[9],p99Ms:repeated[9],samples:10};
  },true);

  await run('TC-017',async()=>{
    const form=(await call('/api/views')).find(view=>view.table_name==='inv_products'&&view.kind==='form');
    assert.ok(form);
    await call('/api/views',{method:'PUT',data:{...form,columns:['title','quantity','unit_price','gross']}});
    await inBrowser(async(page,expect)=>{
      await page.goto(base+'/run?view='+form.name);
      await page.locator('#data-title').fill('Cancelled browser form');
      await page.locator('#data-quantity').fill('2');
      await page.locator('#data-unit_price').fill('15');
      await expect(page.locator('#data-gross')).toHaveText('30');
      await page.locator('#data-quantity').fill('3');
      await expect(page.locator('#data-gross')).toHaveText('45');
      await page.getByRole('button',{name:'ยกเลิก',exact:true}).click();
    });
    assert.equal((await database.query('SELECT id FROM t_inv_products WHERE title=$1',['Cancelled browser form'])).rowCount,0);
    return 'Edge recalculated gross from 30 to 45 before Save; Cancel left no SQL row. Discount and tax inputs not covered.';
  },true);
  await run('TC-018',async()=>{
    await post('/api/data/inv_products',{title:'Missing conditional note',quantity:9},422);
    const id=await add('inv_products',{title:'Conditional note',quantity:9,note:'provided'});
    assert.equal((await get('inv_products',id)).note,'provided');
    return 'Required_If enforced by API when quantity is 9; Show_If and Editable_If matrix not covered.';
  },true);

  const sales=await use('QA Sales', {
    sale_customers:[col('name')],sale_products:[col('title'),col('price','decimal')],
    sale_orders:[ref('customer_id','sale_customers'),col('status')],
    sale_items:[ref('order_id','sale_orders'),ref('product_id','sale_products'),col('qty','number'),col('price','decimal'),virtual('line_total','[qty] * [price]')],
    sale_payments:[ref('order_id','sale_orders'),col('amount','decimal')],sale_promotions:[col('rate','decimal')],
  });
  const customer=await add('sale_customers',{name:'Customer A'});
  const p=await add('sale_products',{title:'Catalogue product',price:100});
  const order=await add('sale_orders',{customer_id:customer,status:'Pending'});
  const other=await add('sale_orders',{status:'Pending'});
  const item=await add('sale_items',{order_id:order,product_id:p,qty:2,price:100});
  await add('sale_items',{order_id:order,product_id:p,qty:3,price:50});
  await add('sale_items',{order_id:other,product_id:p,qty:10,price:100});
  await add('sale_payments',{order_id:order,amount:100});
  const related='SELECT(sale_items[id], [order_id] = [_THISROW].[id])';
  await run('TC-005',async()=>{
    assert.equal((await value('sale_orders',order,related)).length,2);
    assert.equal((await value('sale_orders',other,related)).length,1);
    return 'Two independent order contexts correct in expression API. Form and Action context not covered.';
  },true);
  await run('TC-007',async()=>{
    const backward='SELECT(sale_orders[id], IN([id], SELECT(sale_items[order_id], [product_id] = '+p+')))';
    assert.deepEqual((await value('sale_orders',order,backward)).map(Number).sort((a,b)=>a-b),[order,other]);
    return 'Product → order items → two matching orders. Category chain and repeated cache invalidation not covered.';
  },true);
  await run('TC-008',async()=>{
    const source='[customer_id].[name]';
    assert.equal(await value('sale_orders',order,source),'Customer A');
    assert.equal(await value('sale_orders',other,source),null);
    await put('sale_customers',customer,{name:'Customer B'});
    assert.equal(await value('sale_orders',order,source),'Customer B');
    return 'Correct, blank, refreshed references verified; deletion and invalid types not covered.';
  },true);
  await run('TC-009',async()=>{
    const source='[order_id].[customer_id].[name]';
    await formula('sale_items',item,source,400);
    return 'Two-hop syntax rejected with HTTP 400. Parser accepts one Ref hop per expression.';
  },'NOT SUPPORTED');
  await run('TC-010',async()=>{
    const rows='COUNT([Related_sale_items])';
    const added=[];
    for(let i=0;i<3;i++)added.push(await add('sale_items',{order_id:order,qty:0,price:1}));
    assert.equal(await value('sale_orders',order,rows),5);
    const sixth=await add('sale_items',{order_id:order,qty:0,price:1});
    assert.equal(await value('sale_orders',order,rows),6);
    await call('/api/data/sale_items?id='+sixth,{method:'DELETE'});
    assert.equal(await value('sale_orders',order,rows),5);
    return 'Related count 5 → 6 → 5; inline rendering not covered here.';
  },true);
  await run('TC-011',async()=>{
    const gross='SUM(SELECT(sale_items[line_total], [order_id] = [_THISROW].[id]))';
    const check=async expected=>{
      const sources=[gross,gross+' * 0.1',gross+' * 0.9',gross+' * 0.9 * 0.07',gross+' * 0.9 * 1.07',gross+' * 0.9 * 1.07 - 100'];
      for(const [i,source] of sources.entries())assert.ok(Math.abs(await value('sale_orders',order,source)-expected[i])<1e-8,'Incorrect financial layer '+(i+2));
    };
    assert.equal((await get('sale_items',item)).line_total,200);
    await check([350,35,315,22.05,337.05,237.05]);
    await put('sale_items',item,{qty:4});
    assert.equal((await get('sale_items',item)).line_total,400);
    await check([550,55,495,34.65,529.65,429.65]);
    return 'Expected two financial result sets through API, using dependent virtual amount; nested formulas evaluated in separate requests.';
  },true);
  await run('TC-015',async()=>{
    for(const [source,expected] of [['SUM(LIST(1,2,2))',5],['COUNT(LIST())',0],['MIN(1,3)',1],['MAX(1,3)',3],['ANY(LIST(1,9))','1']]){
      assert.equal(await value('sale_orders',order,source),expected,source);
    }
    await formula('sale_orders',order,'AVERAGE(LIST(1,3))',400);
    return 'SUM, COUNT, MIN, MAX and ANY verified. AVERAGE rejected; UNIQUE and SORT are also absent from the function registry.';
  },true);
  await run('TC-016',async()=>{
    await formula('sale_items',item,'LOOKUP([product_id], "sale_products", "id", "price")',400);
    assert.equal(Number(await value('sale_items',item,'ANY(SELECT(sale_products[price], [id] = [_THISROW].[product_id]))')),100);
    assert.equal(await value('sale_items',item,'ANY(SELECT(sale_products[price], [id] = 9999))'),null);
    return 'LOOKUP is unsupported; equivalent ANY/SELECT returns 100 for the known key and null when missing. Duplicate and nested cases not run.';
  },true);

  const inspection=await use('QA Inspection', {
    qa_inspection_types:[col('name')],qa_inspection_groups:[col('name'),ref('type_id','qa_inspection_types')],
    qa_inspection_items:[ref('group_id','qa_inspection_groups'),col('name')],
    qa_inspections:[ref('type_id','qa_inspection_types'),{...ref('group_id','qa_inspection_groups'),valid_if:'SELECT(qa_inspection_groups[id], [type_id] = [_THISROW].[type_id])'}],
    qa_inspection_results:[ref('inspection_id','qa_inspections'),col('passed','yesno')],
    qa_inspection_users:[col('name')],qa_inspection_roles:[col('name')],
  });
  await run('TC-014',async()=>{
    const t1=await add('qa_inspection_types',{name:'A'}),t2=await add('qa_inspection_types',{name:'B'});
    const a=await add('qa_inspection_groups',{name:'Group A',type_id:t1}),b=await add('qa_inspection_groups',{name:'Group B',type_id:t2});
    await add('qa_inspections',{type_id:t1,group_id:a});
    await post('/api/data/qa_inspections',{type_id:t1,group_id:b},422);
    return 'Valid group accepted and cross-type Ref rejected by API. Live dropdown refresh and EnumList not covered.';
  },true);

  const hr=await use('QA HR', {
    hr_departments:[col('name')],hr_positions:[col('name')],hr_employees:[col('name'),ref('department_id','hr_departments'),ref('position_id','hr_positions')],
    hr_leaves:[ref('employee_id','hr_employees'),col('status','text',{default_expr:'"Pending"'}),col('reason')],
    hr_approval_history:[ref('leave_id','hr_leaves'),col('status')],hr_users:[col('name')],hr_roles:[col('name')],
  });
  const leave=await add('hr_leaves',{reason:'Annual leave'});
  const write=await get('hr_leaves',leave);
  await run('TC-025',async()=>{
    const writes=await Promise.allSettled(['Approved','Declined'].map(status=>put('hr_leaves',leave,{status,__version:write.__version})));
    assert.equal(writes.filter(r=>r.status==='fulfilled').length,1);
    assert.match(writes.find(r=>r.status==='rejected').reason.message,/409/);
    return 'Only one of two concurrent versioned updates succeeds; 10–100 users not run.';
  },true);
  await run('TC-020',async()=>{
    await post('/api/actions',{name:'approve_leave',label:'Approve leave',table_name:'hr_leaves',kind:'set',condition_expr:'TRUE',values:{status:'"Approved"'},config:{}});
    await post('/api/workflows',{name:'process_leave',label:'Approve workflow',table_name:'hr_leaves',event:'manual',enabled:true,condition_expr:'TRUE',execution:'background',steps:[{kind:'action',action_name:'approve_leave'}]});
    return 'Action and workflow configured through Builder APIs; action through worker exercised in TC-022.';
  },true);
  await run('TC-022',async()=>{
    if(!(await call('/api/workflows')).some?.(w=>w.name==='process_leave')&&selected&&!selected.includes('TC-020')){
      await post('/api/actions',{name:'approve_leave',label:'Approve leave',table_name:'hr_leaves',kind:'set',condition_expr:'TRUE',values:{status:'"Approved"'},config:{}});
      await post('/api/workflows',{name:'process_leave',label:'Approve workflow',table_name:'hr_leaves',event:'manual',enabled:true,condition_expr:'TRUE',execution:'background',steps:[{kind:'action',action_name:'approve_leave'}]});
    }
    await put('hr_leaves',leave,{status:'Pending'});
    const job=await post('/api/workflows',{op:'run',name:'process_leave',id:leave},200);
    let row;
    for(let n=0;n<30;n++){
      row=(await call('/api/workflows?history=1')).rows.find(x=>x.id===job.id);
      if(row&&['succeeded','failed'].includes(row.status))break;
      await new Promise(resolve=>setTimeout(resolve,400));
    }
    assert.equal(row?.status,'succeeded');
    assert.equal((await database.query('SELECT status FROM t_hr_leaves WHERE id=$1',[leave])).rows[0].status,'Approved');
    return 'Manual trigger, background worker, action update, history and SQL verified; retry and duplicate triggers not covered in this app.';
  },true);

  await run('TC-027',async()=>{
    selectApp(inventory.id);
    const source='COUNT(SELECT(inv_products[id], [status] = "Active"))';
    const before=await value('inv_products',product,source);
    const fresh=await add('inv_products',{title:'Cache probe',status:'Active'});
    assert.equal(await value('inv_products',product,source),before+1);
    await call('/api/data/inv_products?id='+fresh,{method:'DELETE'});
    assert.equal(await value('inv_products',product,source),before);
    return 'Formula returns current count after insert and delete. Permission and settings cache not covered.';
  },true);

  const finance=await use('QA Finance', {
    fin_accounts:[col('name')],fin_transactions:[ref('account_id','fin_accounts'),col('amount','decimal')],
    fin_invoices:[ref('account_id','fin_accounts'),col('gross','decimal')],
    fin_items:[ref('invoice_id','fin_invoices'),col('amount','decimal')],fin_payments:[ref('invoice_id','fin_invoices'),col('amount','decimal')],
    fin_tax_rates:[col('rate','decimal')],fin_summary:[col('seed','decimal'),...Array.from({length:10},(_,i)=>virtual('level_'+(i+1),'['+(i===0?'seed':'level_'+i)+'] + 10'))],
  });
  await run('TC-012',async()=>{
    const id=await add('fin_summary',{seed:100});
    assert.equal((await get('fin_summary',id)).level_9,190);
    await put('fin_summary',id,{seed:200});
    assert.equal((await get('fin_summary',id)).level_9,290);
    return 'Nine dependent virtual columns recalculated from 190 to 290; depths 20 and 50 not run.';
  },true);
  await run('TC-013',async()=>{
    const response=await fetch(base+'/api/tables',{method:'POST',headers:{origin:base,cookie:cookies(),'content-type':'application/json'},
      body:JSON.stringify({name:'fin_cycle_probe',label:'Cycle guard',columns:[
        col('seed','decimal'),virtual('a','[b] + 1'),virtual('b','[c] + 1'),virtual('c','[a] + 1')]})});
    if(response.ok){
      const cycleRow=await get('fin_cycle_probe',await add('fin_cycle_probe',{seed:1}));
      const errors=Object.keys(cycleRow.__errors||{});
      assert.fail('Builder stored same-table cycle (HTTP '+response.status+'); computed error fields: '+(errors.join(', ')||'none'));
    }
    assert.equal(response.status,400);
    assert.ok(!(await call('/api/tables')).some(table=>table.name==='fin_cycle_probe'));
    return 'Same-table cycle rejected and no table published; cross-table cycle not covered.';
  },true);
  await run('TC-023',async()=>{
    const id=await add('fin_accounts',{name:'ไทย 🧾'});
    assert.equal((await get('fin_accounts',id)).name,'ไทย 🧾');
    const transaction=await add('fin_transactions',{account_id:id,amount:0.125});
    assert.equal((await get('fin_transactions',transaction)).amount,0.125);
    const blank=await add('fin_transactions',{account_id:id});
    assert.equal((await get('fin_transactions',blank)).amount,null);
    return 'Thai/emoji, nullable decimal and three decimal places survive HTTP persistence. Date/time boundaries not covered.';
  },true);
  await run('TC-024',async()=>{
    await call('/api/data/fin_accounts',{anonymous:true,status:401});
    return 'Anonymous request blocked; role matrix and cross-app formula access not run in this case.';
  },true);
  await run('TC-019',async()=>{
    const id=await add('fin_summary',{seed:100});
    assert.equal((await get('fin_summary',id)).level_10,200);
    const names=(await database.query("SELECT column_name FROM information_schema.columns WHERE table_name='t_fin_summary'")).rows.map(row=>row.column_name);
    assert.ok(names.includes('seed'));
    assert.ok(!names.includes('level_10'));
    return 'Virtual result is computed but absent from physical storage. Restart/import not covered.';
  },true);
  await run('TC-030',async()=>{
    const id=await add('fin_invoices',{gross:337.05});
    await post('/api/views',{name:'fin_invoices_audit',label:'QA Finance Runtime',kind:'table',position:'primary',table_name:'fin_invoices',columns:['gross']});
    assert.equal((await get('fin_invoices',id)).gross,337.05);
    const draft=await post('/api/releases',{op:'create_draft',label:'QA publication'},201);
    const review=await post('/api/releases',{op:'rehearse',draft_id:draft.id},200);
    assert.ok(review.ok);
    await post('/api/releases',{op:'publish',draft_id:draft.id,expected_stamp:review.revision_stamp,confirmation:'เผยแพร่'},200);
    await inBrowser(async(page,expect)=>{
      await page.goto(base+'/run?view=fin_invoices_audit');
      await expect(page.getByText('337.05',{exact:true}).first()).toBeVisible({timeout:15000});
      await page.reload();
      await expect(page.getByText('337.05',{exact:true}).first()).toBeVisible({timeout:15000});
      assert.equal((await database.query('SELECT gross FROM t_fin_invoices WHERE id=$1',[id])).rows[0].gross,337.05);
    });
    return 'Five apps created via Builder API; PostgreSQL publish, actual Edge runtime reload and stored finance row verified. Restart not covered.';
  },true);
  return { apps:[inventory,sales,inspection,hr,finance].length, tables:32, cases:result };
};
