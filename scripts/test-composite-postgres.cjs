const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');

const root=path.join(__dirname,'..');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'builder-composite-'));
const container='builder-composite-'+randomBytes(6).toString('hex');
const password=randomBytes(24).toString('hex');
const sleep=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const docker=args=>execFileSync('docker',args,{encoding:'utf8',timeout:90_000,
  env:{...process.env,POSTGRES_PASSWORD:password}});

async function run(){
  let server;
  try{
    docker(['run','--detach','--rm','--name',container,'--tmpfs','/var/lib/postgresql/data:rw','--publish','127.0.0.1::5432',
      '--env','POSTGRES_PASSWORD','--env','POSTGRES_DB=composite','postgres:17','bash','-ec',
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/server.key -out /tmp/server.crt -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 >/dev/null 2>&1; chown postgres:postgres /tmp/server.key /tmp/server.crt; chmod 600 /tmp/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key']);
    const dbPort=Number(docker(['port',container,'5432/tcp']).trim().split(':').pop());
    let ca='';
    for(let i=0;i<40&&!ca;i++){
      try{ca=docker(['exec',container,'cat','/tmp/server.crt']);}catch{await sleep(500);}
    }
    assert.ok(ca);
    const caPath=path.join(directory,'pg-ca.pem');
    fs.writeFileSync(caPath,ca);
    const socket=net.createServer();
    socket.listen(0,'127.0.0.1');
    await once(socket,'listening');
    const port=socket.address().port;
    await new Promise(resolve=>socket.close(resolve));
    const base='http://127.0.0.1:'+port;
    const vapid=require('web-push').generateVAPIDKeys();
    server=spawn(process.execPath,['scripts/test-server.cjs'],{cwd:root,stdio:'inherit',env:{...process.env,
      SYSTEM_DB_PROVIDER:'postgresql',SYSTEM_DATABASE_SCHEMA:'public',SYSTEM_DATABASE_APPROVED_HOSTS:'127.0.0.1',
      SYSTEM_DATABASE_URL:'postgresql://postgres:'+password+'@127.0.0.1:'+dbPort+'/composite',SYSTEM_DATABASE_CA_FILE:caPath,
      SYSTEM_BACKUP_DIR:path.join(directory,'backups'),SYSTEM_BACKUP_KEY:randomBytes(32).toString('hex'),
      SYSTEM_UPLOAD_DIR:path.join(directory,'uploads'),NOCODE_DB_PATH:path.join(directory,'integration-composite.db'),
      NOCODE_TEST_DB:path.join(directory,'integration-composite.db'),NOCODE_TEST_PRODUCTION:'1',NOCODE_TEST_PORT:String(port),
      NOCODE_PUSH_PUBLIC_KEY:vapid.publicKey,NOCODE_PUSH_PRIVATE_KEY:vapid.privateKey,NOCODE_PUSH_SUBJECT:'mailto:synthetic@example.test',
    }});
    let healthy=false;
    for(let i=0;i<80&&!healthy;i++){
      if(server.exitCode!==null)throw Error('เซิร์ฟเวอร์ทดสอบปิดก่อนพร้อมใช้งาน');
      try{healthy=(await fetch(base+'/api/health',{signal:AbortSignal.timeout(1500)})).ok;}catch{}
      if(!healthy)await sleep(500);
    }
    assert.ok(healthy);
    let session='',appId='';
    async function call(url,{method='GET',data,form,status=200,binary=false,anonymous=false}={}){
      const cookie=anonymous?'':session+(appId?'; nocode_app='+appId:'');
      const response=await fetch(base+url,{method,headers:{cookie,origin:base,...(data?{'content-type':'application/json'}:{})},
        body:form??(data?JSON.stringify(data):undefined),signal:AbortSignal.timeout(60000)});
      if(status!==response.status)throw Error(method+' '+url+' ได้ '+response.status+' คาด '+status+' '+(await response.text()).slice(0,450));
      for(const value of response.headers.getSetCookie()){
        if(value.startsWith('nocode_session='))session=value.split(';')[0];
      }
      return binary?Buffer.from(await response.arrayBuffer()):response.json();
    }
    const post=(url,data,status=201)=>call(url,{method:'POST',data,status});
    await post('/api/auth/setup',{name:'เจ้าของแอปทดสอบ',username:'composite_owner',password:randomBytes(18).toString('hex')},200);
    if(process.argv.includes('--functional')){
      const database=new (require('pg').Client)({host:'127.0.0.1',port:dbPort,database:'composite',user:'postgres',password,ssl:{ca}});
      await database.connect();
      try{
        const selected=process.argv.filter(arg=>/^TC-[0-9]{3}$/.test(arg));
        const results=await require('./functional-builder-cases.cjs')({call,post,base,database,
          selectApp:id=>{appId=id;},cookies:()=>session+'; nocode_app='+appId,selected:selected.length?selected:null});
        if(process.env.BUILDER_QA_RESULTS)fs.writeFileSync(process.env.BUILDER_QA_RESULTS,JSON.stringify(results,null,2)+'\n');
        console.log('BUILDER_FUNCTIONAL_RESULTS '+JSON.stringify(results));
        if(results.cases.some(row=>row.status==='FAIL'))process.exitCode=1;
        return;
      }finally{await database.end();}
    }
    const app=await post('/api/applications',{label:'ศูนย์แจ้งซ่อมจำลอง'});
    appId=app.id;
    const table=(name,columns)=>post('/api/tables',{name,label:name,columns});
    const text=(name,extra={})=>({name,type:'text',...extra});
    await table('repair_shop_old',[text('name')]);
    await table('repair_shop_new',[text('name')]);
    await table('repair_scratch',[text('memo')]);
    await table('repair_requests',[
      text('title',{required:true}),text('state'),text('old_note'),text('scratch_note'),
      {name:'shop',type:'ref',ref_table:'repair_shop_old'},
      {name:'amount',type:'decimal',valid_if:'[_THIS] > 0'},
      {name:'grand_total',type:'decimal',is_virtual:true,virtual_expr:'[amount] * 2'},
      {name:'urgent',type:'yesno'},{name:'reported_on',type:'date'},
      {name:'work_location',type:'latlong'},
      {name:'tags',type:'enumlist',options:'ไฟฟ้า,ตัวถัง'},
      {name:'pdf_file',type:'file'},
    ]);
    await table('repair_parts',[{name:'request_id',type:'ref',ref_table:'repair_requests',is_part_of:true},text('part',{required:true})]);
    const from=Number((await post('/api/data/repair_shop_old',{name:'อู่เดิม'})).id);
    await post('/api/data/repair_shop_new',{name:'ข้อมูลตัวอย่างอีกอู่'});
    const to=Number((await post('/api/data/repair_shop_new',{name:'อู่ที่จับคู่'})).id);
    await post('/api/data/repair_scratch',{memo:'ยังอ่านได้จากไฟล์สำรอง'});
    const formUrl='/api/runtime/form?view=repair_requests_form';
    await post(formUrl,{title:'ไม่ผ่านเงื่อนไข',amount:0},422);
    const repair=Number((await post(formUrl,{
      title:'ซ่อมระบบไฟ',amount:12.5,state:'open',shop:from,old_note:'รักษาข้อความเดิม',
      scratch_note:'ลบเมื่อเผยแพร่',reported_on:'2026-12-02',tags:['ไฟฟ้า'],work_location:'13.75,100.50',
      __children:[{table:'repair_parts',column:'request_id',records:[{values:{part:'ฟิวส์'}}]}],
    })).id);
    const rowUrl='/api/data/repair_requests?id='+repair;
    const [record]=await call(rowUrl);
    assert.equal(record.urgent,null);
    assert.equal((await call('/api/data/repair_parts'))[0].request_id,repair);
    await post('/api/slices',{name:'open_repairs',table_name:'repair_requests',filter_expr:'[state] = "open"'});
    const view=(name,kind,extra={})=>post('/api/views',{name,label:name,kind,position:'primary',...extra});
    await view('open_repair_table','table',{table_name:'repair_requests',slice_name:'open_repairs',columns:['title','state','grand_total']});
    await view('repair_cards','card',{table_name:'repair_requests',columns:['title','amount']});
    await view('repair_calendar','calendar',{table_name:'repair_requests',columns:['title','reported_on'],display:{calendar_start_col:'reported_on'}});
    await view('repair_map','map',{table_name:'repair_requests',columns:['title','work_location'],display:{map_latlong_col:'work_location'}});
    await view('repair_chart','chart',{table_name:'repair_requests',columns:['state','amount']});
    const panels=['open_repair_table','repair_cards','repair_calendar','repair_map','repair_chart'];
    await view('repair_board','dashboard',{display:{dashboard_views:panels}});
    const openView=await call('/api/runtime/table?view=open_repair_table');
    assert.equal(openView.total,1);
    assert.equal(openView.rows[0].grand_total,25);
    const views=await call('/api/views');
    assert.deepEqual(views.find(item=>item.name==='repair_board').display.dashboard_views,panels);
    await call(rowUrl,{method:'PUT',data:{amount:15,__version:record.__version}});
    await call(rowUrl,{method:'PUT',data:{amount:99,__version:record.__version},status:409});
    await post('/api/actions',{name:'settle_repair',label:'ปิดงาน',table_name:'repair_requests',kind:'set',
      condition_expr:'[state] = "open"',values:{state:'"closed"'},config:{}});
    const tpl={name:'repair_report',label:'ใบแจ้งซ่อม',table_name:'repair_requests',title_expr:'[title]',columns:['title','state','grand_total'],
      orientation:'landscape',related:[{table_name:'repair_parts',ref_column:'request_id',columns:['part']}]};
    await post('/api/pdf-templates',tpl);
    const preview=await post('/api/pdf-templates',{op:'preview',template:tpl,id:repair},200);
    assert.match(preview.html,/ซ่อมระบบไฟ/);
    assert.match(preview.html,/ฟิวส์/);
    await post('/api/workflows',{name:'process_repair',label:'อนุมัติและสร้างเอกสาร',table_name:'repair_requests',event:'manual',
      enabled:true,condition_expr:'TRUE',execution:'background',steps:[
        {kind:'action',action_name:'settle_repair'},
        {kind:'pdf',template_name:tpl.name,filename_expr:'"repair-document"',output_column:'pdf_file'},
        {kind:'push',recipients_expr:'"composite_owner"',title_expr:'"ปิดงานซ่อม"',body_expr:'[title]',view_name:''},
      ]});
    assert.equal((await call('/api/push')).configured,true);
    const job=await post('/api/workflows',{op:'run',name:'process_repair',id:repair},200);
    let outcome;
    for(let i=0;i<50;i++){
      outcome=(await call('/api/workflows?history=1')).rows.find(item=>item.id===job.id);
      if(outcome&&['succeeded','failed'].includes(outcome.status))break;
      await sleep(400);
    }
    assert.equal(outcome?.status,'succeeded',outcome?.error);
    assert.equal(outcome.outputs[2].delivery.skipped,1);
    const [closed]=await call(rowUrl);
    assert.equal(closed.state,'closed');
    assert.match((await call(closed.pdf_file,{binary:true})).toString('latin1'),/^%PDF-1\./);
    assert.equal((await call('/api/runtime/table?view=open_repair_table')).total,0);
    const sheet=await call('/api/excel/repair_requests',{binary:true});
    assert.equal(sheet.subarray(0,2).toString(),'PK');
    const users=await call('/api/users');
    const readerPassword=randomBytes(18).toString('hex');
    const reader=await post('/api/users',{op:'create_user',name:'ผู้ตรวจจำลอง',username:'composite_reader',
      password:readerPassword,role:users.builder_security.basic_role},200);
    const access=data=>call('/api/applications',{method:'PUT',data:{id:appId,...data}});
    const role=await access({op:'app_role_create',label:'ดูงานที่ปิดแล้ว',
      tables:{repair_requests:{read:true}},row_rules:{'repair_requests:read':'[state] = "closed"'}});
    await access({op:'app_member',user_id:reader.id,can_use:true,role_name:role.name});
    const ownerSession=session;
    await call('/api/auth/login',{method:'POST',anonymous:true,data:{username:'composite_reader',password:readerPassword}});
    assert.equal((await call(rowUrl))[0].state,'closed');
    await call(rowUrl,{method:'PUT',data:{amount:1234},status:403});
    await call('/api/excel/repair_requests',{status:403});
    session=ownerSession;
    console.log('ผ่านฟอร์มแม่–ลูก, Slice, Table, Dashboard, Action, Automation และ PDF');

    const releases=(data,status=200)=>post('/api/releases',data,status);
    const draft=await releases({op:'create_draft',label:'ทดสอบเปลี่ยนโครงสร้าง'},201);
    await releases({op:'update_draft',draft_id:draft.id,structure:[
      {op:'rename_table',table:'repair_parts',new_name:'repair_materials'},
      {op:'rename_column',table:'repair_requests',name:'old_note',new_name:'note'},
      {op:'convert_column',table:'repair_requests',name:'state',type:'enum',options:'open,closed'},
      {op:'retarget_ref',table:'repair_requests',name:'shop',ref_table:'repair_shop_new',mode:'mapping',mapping:[{from,to}]},
      {op:'drop_column',table:'repair_requests',name:'scratch_note'},
      {op:'drop_table',table:'repair_scratch'},
    ]});
    const rehearsal=await releases({op:'rehearse',draft_id:draft.id});
    assert.equal(rehearsal.structure_rehearsed,true,JSON.stringify(rehearsal.errors));
    assert.ok((await call('/api/tables')).some(item=>item.name==='repair_scratch'));
    const publish={op:'publish',draft_id:draft.id,expected_stamp:rehearsal.revision_stamp,confirmation:'เผยแพร่'};
    await releases(publish,400);
    const published=await releases({...publish,destructive_confirmation:'ลบข้อมูล'});
    const [after]=await call(rowUrl);
    assert.equal(after.note,'รักษาข้อความเดิม');
    assert.equal(after.shop,to);
    assert.equal(after.scratch_note,undefined);
    assert.equal((await call('/api/data/repair_materials'))[0].request_id,repair);
    assert.ok(!(await call('/api/tables')).some(item=>item.name==='repair_scratch'));

    const oldArchive=await call('/api/backups/'+encodeURIComponent(published.backup_file),{binary:true});
    const upload=new FormData();
    upload.set('file',new Blob([oldArchive]),published.backup_file);
    const inspected=await call('/api/backups/application',{method:'POST',form:upload});
    assert.ok(inspected.summary.files>0);
    const recovered=await post('/api/backups/application',{op:'restore',token:inspected.token,label:'ศูนย์แจ้งซ่อมจากสำรอง',confirmation:'กู้คืน'});
    appId=recovered.app.id;
    const [restored]=await call('/api/data/'+recovered.table_mapping.repair_scratch);
    assert.equal(restored.memo,'ยังอ่านได้จากไฟล์สำรอง');
    assert.equal((await call('/app/'+app.id+'/manifest.webmanifest',{anonymous:true})).name,app.label);

    const settingsApp=await post('/api/applications',{label:'Staging release regression'});
    appId=settingsApp.id;
    await table('entries',[text('title')]);
    await post('/api/data/entries',{title:'live row'});
    const addEntriesView=name=>view(name,'table',{table_name:'entries',columns:['title']});
    const hasView=async name=>(await call('/api/views')).some(item=>item.name===name);
    const addEntriesTemplate=name=>post('/api/pdf-templates',{name,label:name,table_name:'entries',
      title_expr:'[title]',columns:['title'],orientation:'portrait'});
    const templates=async()=> (await call('/api/pdf-templates')).map(item=>item.name);
    await addEntriesTemplate('live_template');
    const staging=(data,status=200)=>post('/api/releases/staging',data,status);
    const staged=await staging({op:'create',label:'Staging regression',mode:'shared'},201);
    const staging_app_id=staged.staging_app_id;
    appId=staging_app_id;
    await addEntriesView('draft_entries');
    await addEntriesTemplate('draft_template');
    appId=settingsApp.id;
    const compare=()=>staging({op:'diff',staging_app_id});
    const promote=(review,status=200)=>staging({op:'publish',staging_app_id,
      expected_stamp:review.revision_stamp,confirmation:'เผยแพร่'},status);
    const stale=await compare();
    await addEntriesView('live_entries');
    await promote(stale,409);
    assert.equal(await hasView('live_entries'),true);
    assert.equal(await hasView('draft_entries'),false);

    // Resolve the intentional difference, keeping the live View in the staged configuration.
    appId=staging_app_id;
    await addEntriesView('live_entries');
    appId=settingsApp.id;
    const stagingChanged=await compare();
    appId=staging_app_id;
    await addEntriesView('another_draft_entries');
    appId=settingsApp.id;
    await promote(stagingChanged,409);
    assert.equal(await hasView('another_draft_entries'),false);
    const fresh=await compare();
    await staging({op:'publish',staging_app_id,confirmation:'เผยแพร่'},409);
    const stagingRelease=await promote(fresh);
    assert.equal(await hasView('live_entries'),true);
    assert.equal(await hasView('draft_entries'),true);
    assert.equal(await hasView('another_draft_entries'),true);
    assert.ok((await templates()).includes('draft_template'));
    await promote(fresh,409);
    const current=await call('/api/releases');
    const checkpoint=current.items.find(item=>item.id===stagingRelease.checkpoint_id);
    assert.equal(checkpoint?.staging_checkpoint,true);
    await releases({op:'restore',version_id:checkpoint.id,expected_stamp:current.revision_stamp,confirmation:'กู้คืนเวอร์ชัน'});
    assert.equal(await hasView('live_entries'),true);
    assert.equal(await hasView('draft_entries'),false);
    assert.equal(await hasView('another_draft_entries'),false);
    assert.ok((await templates()).includes('live_template'));
    assert.ok(!(await templates()).includes('draft_template'));
    assert.equal((await call('/api/data/entries'))[0].title,'live row');

    const checkpointDb=new (require('pg').Client)({host:'127.0.0.1',port:dbPort,database:'composite',
      user:'postgres',password,ssl:{ca}});
    const legacyId=require('node:crypto').randomUUID();
    assert.match(settingsApp.id,/^a_[a-f0-9]{24}$/);
    const versionTable='"_'+settingsApp.id+'_app_versions"';
    await checkpointDb.connect();
    try{
      // Simulate the checkpoint layout used before the fix.
      const baseline=(await checkpointDb.query('SELECT owner, config_json FROM '+versionTable+' WHERE id=$1',[checkpoint.id])).rows[0];
      const publishedConfig=JSON.parse(baseline.config_json);
      publishedConfig._views=publishedConfig._views.filter(item=>item.name!=='live_entries');
      await checkpointDb.query('INSERT INTO '+versionTable+' (id,owner,label,created_at,config_json,before_json) VALUES ($1,$2,$3,$4,$5,$6)',
        [legacyId,baseline.owner,'เผยแพร่จาก Dev: Legacy staging',Date.now(),JSON.stringify(publishedConfig),baseline.config_json]);
    }finally{
      await checkpointDb.end();
    }
    const versionWithLegacy=await call('/api/releases');
    assert.equal(versionWithLegacy.items.find(item=>item.id===legacyId)?.staging_checkpoint,true);
    await releases({op:'restore',version_id:legacyId,expected_stamp:versionWithLegacy.revision_stamp,confirmation:'กู้คืนเวอร์ชัน'});
    assert.equal(await hasView('live_entries'),true);
    assert.ok((await templates()).includes('live_template'));
    console.log('PG_STAGING_RELEASE_REGRESSION_OK');
    await post('/api/auth/logout',{},200);
    assert.equal((await call('/api/auth/session')).user,null);
    console.log('PG_COMPOSITE_REPAIR_APP_OK');
  }finally{
    if(server&&server.exitCode===null){
      server.kill();
      await once(server,'exit');
    }
    try{docker(['rm','--force',container]);}catch{}
    const resolved=path.resolve(directory);
    if(path.dirname(resolved)===path.resolve(os.tmpdir())&&path.basename(resolved).startsWith('builder-composite-')){
      fs.rmSync(resolved,{recursive:true,force:true});
    }
  }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
