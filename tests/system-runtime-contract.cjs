const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {getSystemRuntime,isUniversalPostgresRuntime,resetSystemRuntime}=require('../.test-build/system-runtime');
const {drainAllSystemAutomations}=require('../.test-build/system-automation-engine');

module.exports=async env=>{
  assert.equal(isUniversalPostgresRuntime({}),false);
  assert.equal(isUniversalPostgresRuntime({SYSTEM_DB_PROVIDER:'sqlite'}),false);
  assert.equal(isUniversalPostgresRuntime({SYSTEM_DB_PROVIDER:'postgresql'}),true);

  const backupDir=fs.mkdtempSync(path.join(os.tmpdir(),'builder-rt-backup-'));
  const runtimeEnv={...env,SYSTEM_BACKUP_DIR:backupDir,SYSTEM_BACKUP_KEY:randomBytes(32).toString('hex')};

  await resetSystemRuntime();
  try{
    const [first,second]=await Promise.all([getSystemRuntime(runtimeEnv),getSystemRuntime(runtimeEnv)]);
    assert.equal(first,second);
    const runtime=first;
    // Setup initial owner via localhost
    const setupRes=await runtime.auth.setup(new Request('http://127.0.0.1:3000/api/auth/setup',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000','content-type':'application/json'},
      body:JSON.stringify({name:'Runtime Owner',username:'pgowner',password:'StrongPass123!'}),
    }));
    assert.equal(setupRes.status,200);
    const cookieHeader=setupRes.headers.getSetCookie().find(item=>item.startsWith('nocode_session='));
    assert.ok(cookieHeader);
    const sessionCookie=cookieHeader.split(';')[0];

    // Session check
    const sessionRes=await runtime.auth.session(new Request('http://127.0.0.1:3000/api/auth/session',{headers:{cookie:sessionCookie}}));
    assert.equal(sessionRes.status,200);
    const sessionData=await sessionRes.json();
    assert.equal(sessionData.user.username,'pgowner');
    assert.equal(sessionData.needsSetup,false);

    // Applications list + create + update + select + settings update/read
    const listRes=await runtime.applications.list(new Request('http://127.0.0.1:3000/api/applications',{headers:{cookie:sessionCookie}}));
    assert.equal(listRes.status,200);
    assert.equal((await listRes.json()).length,1);

    const createAppRes=await runtime.applications.create(new Request('http://127.0.0.1:3000/api/applications',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie,'content-type':'application/json'},
      body:JSON.stringify({label:'PG Runtime App',description:'End-to-end singleton test'}),
    }));
    assert.equal(createAppRes.status,201);
    const createdApp=await createAppRes.json();
    assert.equal(createdApp.label,'PG Runtime App');

    const updateAppRes=await runtime.applications.update(new Request('http://127.0.0.1:3000/api/applications',{
      method:'PUT',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie,'content-type':'application/json'},
      body:JSON.stringify({id:createdApp.id,label:'PG Runtime Renamed',description:'Renamed description'}),
    }));
    assert.equal(updateAppRes.status,200);
    assert.equal((await updateAppRes.json()).label,'PG Runtime Renamed');

    const selectAppRes=await runtime.applications.select(new Request('http://127.0.0.1:3000/api/applications',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie,'content-type':'application/json'},
      body:JSON.stringify({op:'select',id:createdApp.id}),
    }));
    assert.equal(selectAppRes.status,200);
    assert.ok(selectAppRes.headers.getSetCookie().some(item=>item.startsWith('nocode_app='+createdApp.id)));

    const updateSettingsRes=await runtime.applications.updateSettings(new Request('http://127.0.0.1:3000/api/settings',{
      method:'PUT',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie+'; nocode_app='+createdApp.id,'content-type':'application/json'},
      body:JSON.stringify({name:'Updated PG Brand'}),
    }));
    assert.equal(updateSettingsRes.status,200);

    const getSettingsRes=await runtime.applications.settings(new Request('http://127.0.0.1:3000/api/settings',{
      headers:{cookie:sessionCookie+'; nocode_app='+createdApp.id},
    }));
    assert.equal(getSettingsRes.status,200);
    assert.equal((await getSettingsRes.json()).name,'Updated PG Brand');

    // Full Builder -> Runtime flow on the new app (Table -> Slice -> View -> Action -> Form Create -> Action Run -> Table Read)
    const appCookie=sessionCookie+'; nocode_app='+createdApp.id;
    const postHeaders={origin:'http://127.0.0.1:3000',cookie:appCookie,'content-type':'application/json'};
    const createTableRes=await runtime.builder.createTable(new Request('http://127.0.0.1:3000/api/tables',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'orders',label:'คำสั่งซื้อ',columns:[
        {name:'title',label:'หัวข้อ',type:'text',required:true,is_label:true},
        {name:'amount',label:'ยอดเงิน',type:'number'},
        {name:'status',label:'สถานะ',type:'enum',options:'รอดำเนินการ,อนุมัติ'},
      ]}),
    }));
    assert.equal(createTableRes.status,201);
    const tablesRes=await runtime.builder.listTables(new Request('http://127.0.0.1:3000/api/tables',{headers:{cookie:appCookie}}));
    assert.equal(tablesRes.status,200);
    assert.equal((await tablesRes.json()).length,1);

    const createSliceRes=await runtime.builder.createSlice(new Request('http://127.0.0.1:3000/api/slices',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'approved_orders',label:'อนุมัติแล้ว',table_name:'orders',filter_expr:'[status] = "อนุมัติ"',columns:['title','amount','status']}),
    }));
    assert.equal(createSliceRes.status,201);

    const createViewRes=await runtime.builder.createView(new Request('http://127.0.0.1:3000/api/views',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'approved_orders_view',label:'รายการอนุมัติ',table_name:'orders',kind:'table',position:'primary',slice_name:'approved_orders',columns:['title','amount','status']}),
    }));
    assert.equal(createViewRes.status,201);

    const createActionRes=await runtime.builder.createAction(new Request('http://127.0.0.1:3000/api/actions',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'approve_order',label:'อนุมัติ',table_name:'orders',kind:'set',condition_expr:'[status] <> "อนุมัติ"',values:{status:'"อนุมัติ"'}}),
    }));
    assert.equal(createActionRes.status,201);

    // Insert row via Form API
    const formCreateRes=await runtime.form(new Request('http://127.0.0.1:3000/api/runtime/form?view=orders_form',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({title:'PO-001',amount:2500,status:'รอดำเนินการ'}),
    }));
    assert.equal(formCreateRes.status,201);
    const orderId=Number((await formCreateRes.json()).id);

    // Before Action: approved_orders_view has 0 rows
    const beforeSlice=await (await runtime.table(new Request('http://127.0.0.1:3000/api/runtime/table?view=approved_orders_view',{headers:{cookie:appCookie}}))).json();
    assert.equal(beforeSlice.total,0);

    // Run Action -> status becomes อนุมัติ -> appears in approved_orders_view
    const runActRes=await runtime.action(new Request('http://127.0.0.1:3000/api/runtime/action',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({action:'approve_order',id:orderId}),
    }));
    assert.equal(runActRes.status,200);
    const afterSlice=await (await runtime.table(new Request('http://127.0.0.1:3000/api/runtime/table?view=approved_orders_view',{headers:{cookie:appCookie}}))).json();
    assert.equal(afterSlice.total,1);
    assert.equal(afterSlice.rows[0].title,'PO-001');
    assert.equal(afterSlice.rows[0].status,'อนุมัติ');

    // Workflow Builder API + Multi-app Background Worker Drain
    const createWfRes=await runtime.builder.postWorkflow(new Request('http://127.0.0.1:3000/api/workflows',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'auto_approve_large',label:'อนุมัติยอดสูงอัตโนมัติ',table_name:'orders',event:'create',execution:'background',condition_expr:'[amount] >= 5000',steps:[{kind:'action',action_name:'approve_order'}]}),
    }));
    assert.equal(createWfRes.status,201);
    const largeOrderRes=await runtime.form(new Request('http://127.0.0.1:3000/api/runtime/form?view=orders_form',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({title:'PO-002',amount:6000,status:'รอดำเนินการ'}),
    }));
    assert.equal(largeOrderRes.status,201);
    const drained=await drainAllSystemAutomations(runtime.database);
    assert.equal(drained.processed,1);
    const afterWorker=await (await runtime.table(new Request('http://127.0.0.1:3000/api/runtime/table?view=approved_orders_view',{headers:{cookie:appCookie}}))).json();
    assert.equal(afterWorker.total,2);
    const historyRes=await runtime.builder.listWorkflows(new Request('http://127.0.0.1:3000/api/workflows?history=1',{headers:{cookie:appCookie}}));
    assert.equal(historyRes.status,200);
    const history=await historyRes.json();
    assert.equal(history.total,1);
    assert.equal(history.rows[0].status,'succeeded');
    assert.equal((await runtime.builder.deleteWorkflow(new Request('http://127.0.0.1:3000/api/workflows?name=auto_approve_large',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);

    // Deleting slice while view uses it is blocked (409); test Release snapshot + restore with revision guard
    const relList1=await (await runtime.releases.list(new Request('http://127.0.0.1:3000/api/releases',{headers:{cookie:appCookie}}))).json();
    assert.equal(typeof relList1.revision_stamp,'string');
    const snapRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'snapshot',label:'Before cleanup',expected_stamp:relList1.revision_stamp}),
    }));
    assert.equal(snapRes.status,201);
    const snap=await snapRes.json();

    assert.equal((await runtime.builder.deleteSlice(new Request('http://127.0.0.1:3000/api/slices?name=approved_orders',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,409);
    assert.equal((await runtime.builder.deleteView(new Request('http://127.0.0.1:3000/api/views?name=approved_orders_view',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);
    assert.equal((await runtime.builder.deleteSlice(new Request('http://127.0.0.1:3000/api/slices?name=approved_orders',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);

    // Stale revision stamp must be rejected with 409
    assert.equal((await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'restore',version_id:snap.id,expected_stamp:relList1.revision_stamp,confirmation:'กู้คืนเวอร์ชัน'}),
    }))).status,409);

    // Fresh revision stamp restores deleted view & slice atomically
    const relList2=await (await runtime.releases.list(new Request('http://127.0.0.1:3000/api/releases',{headers:{cookie:appCookie}}))).json();
    const restoreRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'restore',version_id:snap.id,expected_stamp:relList2.revision_stamp,confirmation:'กู้คืนเวอร์ชัน'}),
    }));
    assert.equal(restoreRes.status,200);
    const restoredSliceView=await (await runtime.table(new Request('http://127.0.0.1:3000/api/runtime/table?view=approved_orders_view',{headers:{cookie:appCookie}}))).json();
    assert.equal(restoredSliceView.total,2);

    // Draft -> Update -> Rehearse -> Publish + Archive workflow
    const draftCreateRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'create_draft',label:'Draft v2'}),
    }));
    assert.equal(draftCreateRes.status,201);
    const createdDraft=await draftCreateRes.json();
    const draftRehearseRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'rehearse',draft_id:createdDraft.id}),
    }));
    assert.equal(draftRehearseRes.status,200);
    const rehearsedDraft=await draftRehearseRes.json();
    assert.equal(rehearsedDraft.ok,true);
    assert.equal(rehearsedDraft.drift,false);
    // Publish with stale stamp fails (409)
    assert.equal((await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'publish',draft_id:createdDraft.id,expected_stamp:'stale-stamp',confirmation:'เผยแพร่'}),
    }))).status,409);
    // Publish with fresh stamp succeeds (200)
    const publishRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'publish',draft_id:createdDraft.id,expected_stamp:rehearsedDraft.revision_stamp,confirmation:'เผยแพร่'}),
    }));
    assert.equal(publishRes.status,200);
    // Archive another draft after rebasing it
    const draft2=await (await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'create_draft',label:'Draft to rebase & archive'}),
    }))).json();
    const rebaseRes=await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'rebase_draft',draft_id:draft2.id}),
    }));
    assert.equal(rebaseRes.status,200);
    assert.equal((await rebaseRes.json()).drift,false);
    assert.equal((await runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({op:'archive_draft',draft_id:draft2.id}),
    }))).status,200);

    const releaseRequest=async body=>runtime.releases.mutate(new Request('http://127.0.0.1:3000/api/releases',{
      method:'POST',headers:postHeaders,body:JSON.stringify(body),
    }));
    const driftDraft=await (await releaseRequest({op:'create_draft',label:'Live edit regression'})).json();
    assert.equal((await runtime.applications.updateSettings(new Request('http://127.0.0.1:3000/api/settings',{
      method:'PUT',headers:postHeaders,body:JSON.stringify({name:'Live edit after creating draft'}),
    }))).status,200);
    const readLiveName=async()=> (await (await runtime.applications.settings(new Request('http://127.0.0.1:3000/api/settings',{
      headers:{cookie:appCookie},
    }))).json()).name;
    const driftReport=await (await releaseRequest({op:'rehearse',draft_id:driftDraft.id})).json();
    assert.equal(driftReport.drift,true);
    const publishDrift=stamp=>releaseRequest({op:'publish',draft_id:driftDraft.id,expected_stamp:stamp,confirmation:'เผยแพร่'});
    assert.equal((await publishDrift(driftReport.revision_stamp)).status,409);
    assert.equal(await readLiveName(),'Live edit after creating draft');
    const rebaseLiveEdit=await releaseRequest({op:'rebase_draft',draft_id:driftDraft.id});
    assert.equal(rebaseLiveEdit.status,200);
    assert.equal((await publishDrift((await rebaseLiveEdit.json()).revision_stamp)).status,200);
    assert.equal(await readLiveName(),'Live edit after creating draft');
    const conflictDraft=await (await releaseRequest({op:'create_draft',label:'Conflicting edit regression'})).json();
    assert.equal((await releaseRequest({op:'update_draft',draft_id:conflictDraft.id,
      config:{_app_settings:[{id:1,name:'Draft name'}]},
    })).status,200);
    assert.equal((await runtime.applications.updateSettings(new Request('http://127.0.0.1:3000/api/settings',{
      method:'PUT',headers:postHeaders,body:JSON.stringify({name:'Another live edit'}),
    }))).status,200);
    assert.equal((await releaseRequest({op:'rebase_draft',draft_id:conflictDraft.id})).status,409);
    assert.equal(await readLiveName(),'Another live edit');
    assert.equal((await runtime.applications.updateSettings(new Request('http://127.0.0.1:3000/api/settings',{
      method:'PUT',headers:postHeaders,body:JSON.stringify({name:'Updated PG Brand'}),
    }))).status,200);

    // Managed Table Schema Evolution (ALTER TABLE ADD COLUMN) + File Upload/Download + PDF & Push Automation
    const prevUploadDir=process.env.SYSTEM_UPLOAD_DIR;
    process.env.SYSTEM_UPLOAD_DIR=path.join(backupDir,'uploads');
    try{
      assert.equal((await runtime.builder.patchTable(new Request('http://127.0.0.1:3000/api/tables/orders',{
        method:'PATCH',headers:postHeaders,
        body:JSON.stringify({op:'add_column',column:{name:'pdf_file',label:'ใบสั่งซื้อ PDF',type:'file'}}),
      }),'orders')).status,200);
      assert.equal((await runtime.builder.patchTable(new Request('http://127.0.0.1:3000/api/tables/orders',{
        method:'PATCH',headers:postHeaders,
        body:JSON.stringify({op:'edit_column',name:'pdf_file',label:'เอกสาร PDF'}),
      }),'orders')).status,200);

      // Direct file upload + download
      const form=new FormData();
      form.append('table','orders');
      form.append('column','pdf_file');
      form.append('file',new Blob(['hello universal file'],{type:'text/plain'}),'sample.txt');
      const uploadRes=await runtime.files.upload(new Request('http://127.0.0.1:3000/api/files',{
        method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie},body:form,
      }));
      assert.equal(uploadRes.status,200);
      const uploaded=await uploadRes.json();
      assert.ok(uploaded.url.startsWith('/api/files/'));
      const fileId=uploaded.url.slice('/api/files/'.length);
      const downloadRes=await runtime.files.download(new Request('http://127.0.0.1:3000'+uploaded.url,{headers:{cookie:appCookie}}),fileId);
      assert.equal(downloadRes.status,200);
      assert.equal(await downloadRes.text(),'hello universal file');
      const storedFile=await require('../.test-build/system-media-store').findSystemMedia(runtime.database,'file',fileId);
      assert.equal(storedFile.data.toString(),'hello universal file');
      assert.equal(storedFile.app_id,createdApp.id);
      assert.equal(fs.existsSync(path.join(process.env.SYSTEM_UPLOAD_DIR,fileId+'.bin')),false);

      // Automation with PDF + Push steps
      fs.mkdirSync(process.env.SYSTEM_UPLOAD_DIR,{recursive:true});
      const legacyPdf=path.join(process.env.SYSTEM_UPLOAD_DIR,'pdf-templates-'+createdApp.id+'.json');
      fs.writeFileSync(legacyPdf,JSON.stringify([{name:'old_pdf',label:'Old PDF',table_name:'orders',columns:['title'],orientation:'portrait',related:[],title_expr:''}]));
      const orderPdfTemplate={
        name:'order_doc',label:'ใบตรวจสอบคำสั่งซื้อ',table_name:'orders',title_expr:'[title]',
        columns:[],orientation:'landscape',related:[],
        layout:{margin_mm:13,elements:[
          {id:'heading',kind:'text',x:0,y:0,width:120,height:15,text:'ใบตรวจสอบคำสั่งซื้อ',
            column:'',fontSize:14,color:'#000000',background:'transparent',align:'left',bold:true},
          {id:'title',kind:'field',x:0,y:18,width:120,height:15,text:'',
            column:'title',fontSize:14,color:'#000000',background:'transparent',align:'left',bold:true},
        ]},
      };
      const templateRequest=(method,body,query='')=>runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates'+query,{
        method,headers:postHeaders,...(body?{body:JSON.stringify(body)}:{}),
      }));
      const templateSave=await templateRequest('POST',orderPdfTemplate);
      assert.equal(templateSave.status,201,templateSave.status!==201?await templateSave.text():undefined);
      const pdfPushWfRes=await runtime.builder.postWorkflow(new Request('http://127.0.0.1:3000/api/workflows',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({
          name:'order_pdf_push',label:'สร้าง PDF และแจ้งเตือน',table_name:'orders',enabled:true,
          event:'create',execution:'background',condition_expr:'[amount] >= 9000',
          steps:[
            {kind:'pdf',template_name:'order_doc',filename_expr:'CONCATENATE("order_",[title])',output_column:'pdf_file'},
            {kind:'push',recipients_expr:'"pgowner"',title_expr:'CONCATENATE("New Order ",[title])',body_expr:'[status]',view_name:''},
          ],
        }),
      }));
      assert.equal(pdfPushWfRes.status,201);
      const bigOrderRes=await runtime.form(new Request('http://127.0.0.1:3000/api/runtime/form?view=orders_form',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({title:'PO-900',amount:9500,status:'รอดำเนินการ'}),
      }));
      assert.equal(bigOrderRes.status,201);
      const bigOrderId=(await bigOrderRes.json()).id;
      const deliveries=[];
      const drainedPdfPush=await drainAllSystemAutomations(runtime.database,{pushFn:(d)=>deliveries.push(d)});
      assert.equal(drainedPdfPush.processed,1);
      assert.equal(deliveries.length,1);
      assert.equal(deliveries[0].title,'New Order PO-900');
      assert.equal(deliveries[0].recipients.length,1);
      assert.equal(deliveries[0].recipients[0].email,'pgowner');
      const savedRow=(await runtime.database.execute({
        kind:'select',table:'t_orders',columns:['pdf_file'],filters:[{column:'id',operator:'eq',value:bigOrderId}],limit:1,
      })).rows[0];
      assert.ok(String(savedRow.pdf_file).startsWith('/api/files/'));
      const pdfId=String(savedRow.pdf_file).slice('/api/files/'.length);
      const pdfDl=await runtime.files.download(new Request('http://127.0.0.1:3000'+savedRow.pdf_file,{headers:{cookie:appCookie}}),pdfId);
      assert.equal(pdfDl.status,200);
      assert.match(await pdfDl.text(),/^%PDF-1\./);
      const generatedPdf=(await require('../.test-build/system-media-store').findSystemMedia(runtime.database,'file',pdfId)).data.toString('latin1');
      assert.match(generatedPdf,/\/MediaBox\s*\[0 0 84[0-9](?:\.\d+)? 59[0-9](?:\.\d+)?\]/);
      const layoutPreview=await (await templateRequest('POST',{op:'preview',id:bigOrderId,template:orderPdfTemplate})).json();
      assert.match(layoutPreview.html,/class="designed-page"/);
      assert.match(layoutPreview.html,/ใบตรวจสอบคำสั่งซื้อ/);
      assert.match(layoutPreview.html,/PO-900/);
      assert.equal((await runtime.builder.deleteWorkflow(new Request('http://127.0.0.1:3000/api/workflows?name=order_pdf_push',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);
      assert.equal((await templateRequest('DELETE',undefined,'?name=order_doc')).status,200);

      // Group 1: Universal Images upload + download (valid 1x1 PNG)
      const png1x1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0XQAAAAASUVORK5CYII=','base64');
      const imgForm=new FormData();
      imgForm.append('file',new Blob([png1x1],{type:'image/png'}),'dot.png');
      const imgUpRes=await runtime.images.upload(new Request('http://127.0.0.1:3000/api/images',{
        method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie},body:imgForm,
      }));
      assert.equal(imgUpRes.status,200);
      const imgUploaded=await imgUpRes.json();
      assert.ok(imgUploaded.url.startsWith('/api/images/'));
      const imgId=imgUploaded.url.slice('/api/images/'.length);
      const imgDlRes=await runtime.images.download(new Request('http://127.0.0.1:3000'+imgUploaded.url,{headers:{cookie:appCookie}}),imgId);
      assert.equal(imgDlRes.status,200);
      assert.equal(imgDlRes.headers.get('content-type'),'image/png');
      assert.deepEqual(Buffer.from(await imgDlRes.arrayBuffer()),png1x1);
      assert.equal(fs.existsSync(path.join(process.env.SYSTEM_UPLOAD_DIR,'images',imgId+'.bin')),false);

      // Group 1: Admin APIs (application-access, users CRUD, user-settings, audit-log, readiness)
      const accessRes=await runtime.admin.applicationAccess(new Request('http://127.0.0.1:3000/api/application-access',{headers:{cookie:appCookie}}));
      assert.equal(accessRes.status,200);
      assert.equal((await accessRes.json()).owner,true);

      const createUserRes=await runtime.admin.mutateUsers(new Request('http://127.0.0.1:3000/api/users',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'create_user',name:'Staff One',username:'staff1',email:'staff1@example.com',password:'StaffPass123!',role:'owner'}),
      }));
      assert.equal(createUserRes.status,200);
      const createdUserId=(await createUserRes.json()).id;
      const listUsersData=await (await runtime.admin.listUsers(new Request('http://127.0.0.1:3000/api/users',{headers:{cookie:appCookie}}))).json();
      assert.ok(listUsersData.users.some(u=>u.id===createdUserId&&u.username==='staff1'));
      assert.equal((await runtime.admin.mutateUsers(new Request('http://127.0.0.1:3000/api/users',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'update_user',id:createdUserId,department:'QA'}),
      }))).status,200);
      assert.equal((await runtime.admin.mutateUsers(new Request('http://127.0.0.1:3000/api/users',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'delete_user',id:createdUserId}),
      }))).status,200);

      const usRes=await runtime.admin.getUserSettings(new Request('http://127.0.0.1:3000/api/user-settings',{headers:{cookie:appCookie}}));
      assert.equal(usRes.status,200);
      assert.equal((await usRes.json()).expressionUser.username,'pgowner');
      const changeUserSetting=(method,body,headers=postHeaders)=>{
        const request=new Request('http://127.0.0.1:3000/api/user-settings',{
          method,headers,...(body===undefined?{}:{body:JSON.stringify(body)}),
        });
        if(method==='GET')return runtime.admin.getUserSettings(request);
        if(method==='PUT')return runtime.admin.saveUserSettings(request);
        return runtime.admin.manageUserSettings(request);
      };
      const scopedSetting={name:'preferred_branch',op:'create',label:'สาขา',type:'enum',options:['A','B'],default_value:'A'};
      assert.equal((await changeUserSetting('POST',scopedSetting)).status,200);
      assert.equal((await changeUserSetting('POST',{...scopedSetting,name:'express',type:'yesno',options:[],default_value:true})).status,200);
      const defaults=(await (await changeUserSetting('GET')).json());
      assert.equal(defaults.values.preferred_branch,'A');
      assert.deepEqual(defaults.definitions.find(def=>def.name==='preferred_branch').options,['A','B']);
      assert.equal((await changeUserSetting('PUT',{values:{preferred_branch:'B',express:false}})).status,200);
      assert.equal((await changeUserSetting('PUT',{values:{express:true,preferred_branch:'unknown'}})).status,400);
      const savedSettings=await (await changeUserSetting('GET')).json();
      assert.deepEqual(savedSettings.values,{preferred_branch:'B',express:false});
      assert.deepEqual(savedSettings.expressionUser.userSettings,savedSettings.values);
      assert.deepEqual((await (await changeUserSetting('GET',undefined,{...postHeaders,cookie:sessionCookie})).json()).values,{});
      assert.equal((await changeUserSetting('POST',{...scopedSetting,op:'update',options:['A']})).status,400);
      assert.equal((await changeUserSetting('PUT',{values:{express:null}})).status,200);
      assert.equal((await (await changeUserSetting('GET')).json()).values.express,null);
      const userFormula=await (await runtime.legacyData.expressionData(new Request('http://127.0.0.1:3000/api/expression-data',{
        method:'POST',headers:postHeaders,body:JSON.stringify({source:'USERSETTINGS("preferred_branch")',table:'orders'}),
      }))).json();
      assert.equal(userFormula.value,'B');
      assert.equal((await runtime.builder.patchTable(new Request('http://127.0.0.1:3000/api/tables/orders',{
        method:'PATCH',headers:postHeaders,body:JSON.stringify({op:'edit_column',name:'title',default_expr:'USERSETTINGS("preferred_branch")'}),
      }),'orders')).status,200);
      const formulaDefaults=await runtime.legacyData.getData(new Request('http://127.0.0.1:3000/api/data/orders?defaults=1',{
        headers:{cookie:appCookie},
      }),'orders');
      assert.equal((await formulaDefaults.json()).values.title,'B');
      const preferenceView={name:'preferred_orders',label:'Preferred orders',table_name:'orders',kind:'table',position:'menu',
        show_if:'AND(USERSETTINGS("preferred_branch") = "B", COUNT(orders[id]) > 0)',
        display:{display_name_mode:'formula',display_name_expr:'CONCATENATE("Branch ", USERSETTINGS("preferred_branch"))'},
      };
      const viewForUser=await runtime.builder.createView(new Request('http://127.0.0.1:3000/api/views',{
        method:'POST',headers:postHeaders,body:JSON.stringify(preferenceView),
      }));
      assert.equal(viewForUser.status,201);
      const readViews=async()=> (await runtime.builder.listViews(new Request('http://127.0.0.1:3000/api/views?runtime=1',{
        headers:{cookie:appCookie},
      }))).json();
      assert.equal((await readViews()).views.find(view=>view.name==='preferred_orders').label,'Branch B');
      const preferencePreview=await (await runtime.tools.viewsPreview(new Request('http://127.0.0.1:3000/api/views/preview',{
        method:'POST',headers:postHeaders,body:JSON.stringify(preferenceView),
      }))).json();
      assert.equal(preferencePreview.visible,true);
      assert.equal(preferencePreview.view.label,'Branch B');
      assert.equal((await changeUserSetting('PUT',{values:{preferred_branch:'A'}})).status,200);
      assert.ok((await readViews()).hidden.includes('preferred_orders'));
      assert.equal((await changeUserSetting('POST',{op:'delete',name:'preferred_branch'})).status,400);
      assert.equal((await changeUserSetting('POST',{op:'delete',name:'express'})).status,200);

      const auditRes=await runtime.admin.auditLog(new Request('http://127.0.0.1:3000/api/audit-log?page=1&page_size=10',{headers:{cookie:appCookie}}));
      assert.equal(auditRes.status,200);
      assert.ok(Array.isArray((await auditRes.json()).rows));

      const readyRes=await runtime.admin.readiness(new Request('http://127.0.0.1:3000/api/readiness',{headers:{cookie:appCookie}}));
      assert.equal(readyRes.status,200);
      const readyData=await readyRes.json();
      assert.equal(readyData.ok,true);
      assert.ok(readyData.summary.tables>=1);

      // Group 1: Legacy Data & View Bridge (/api/data, /api/view-data, /api/ref-options, /api/lists, /api/expression-data)
      const dataPostRes=await runtime.legacyData.postData(new Request('http://127.0.0.1:3000/api/data/orders',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({title:'PO-BRIDGE',amount:1234,status:'รอดำเนินการ'}),
      }),'orders');
      assert.equal(dataPostRes.status,201);
      const bridgeId=(await dataPostRes.json()).id;
      const getRows=async query=>runtime.legacyData.getData(new Request('http://127.0.0.1:3000/api/data/orders'+query,{
        headers:{cookie:appCookie},
      }),'orders');
      assert.deepEqual(await (await getRows('?id='+bridgeId+'&slice=approved_orders')).json(),[]);
      assert.equal((await runtime.legacyData.putData(new Request('http://127.0.0.1:3000/api/data/orders',{
        method:'PUT',headers:postHeaders,
        body:JSON.stringify({id:bridgeId,status:'อนุมัติ'}),
      }),'orders')).status,200);
      const matchingRows=await (await getRows('?id='+bridgeId+'&slice=approved_orders')).json();
      assert.ok(Array.isArray(matchingRows));
      assert.equal(matchingRows[0].id,bridgeId);
      assert.ok(Array.isArray(await (await getRows('?q=PO-BRIDGE')).json()));
      assert.equal((await getRows('?id='+bridgeId+'&slice=missing_slice')).status,400);
      const dataPage=await (await runtime.legacyData.getData(new Request('http://127.0.0.1:3000/api/data/orders?page=1&page_size=5&q=PO-BRIDGE',{headers:{cookie:appCookie}}),'orders')).json();
      assert.equal(dataPage.total,1);
      assert.equal(dataPage.rows[0].status,'อนุมัติ');
      const vd=await (await runtime.legacyData.viewData(new Request('http://127.0.0.1:3000/api/view-data/orders',{headers:{cookie:appCookie}}),'orders')).json();
      assert.ok(vd.total>=4);
      const refOpts=await (await runtime.legacyData.refOptions(new Request('http://127.0.0.1:3000/api/ref-options/orders',{
        method:'POST',headers:postHeaders,body:JSON.stringify({q:'PO-BRIDGE',limit:10}),
      }),'orders')).json();
      assert.equal(refOpts.items.length,1);
      const listOpts=await (await runtime.legacyData.listOptions(new Request('http://127.0.0.1:3000/api/lists/orders?q=PO-BRIDGE',{headers:{cookie:appCookie}}),'orders')).json();
      assert.equal(listOpts.items.length,1);
      const exprEval=await (await runtime.legacyData.expressionData(new Request('http://127.0.0.1:3000/api/expression-data',{
        method:'POST',headers:postHeaders,body:JSON.stringify({source:'[amount] * 2',table:'orders',rowId:bridgeId}),
      }))).json();
      assert.equal(exprEval.ok,true);
      assert.equal(exprEval.value,2468);
      assert.equal((await runtime.legacyData.deleteData(new Request('http://127.0.0.1:3000/api/data/orders?id='+bridgeId,{
        method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie},
      }),'orders')).status,200);

      // Group 2: Branding, Push, Shared Tables, PDF Templates, Bulk Execute, Excel Export/Import
      const brandRes=await runtime.platform.branding(new Request('http://127.0.0.1:3000/api/branding?app='+createdApp.id));
      assert.equal(brandRes.status,200);
      assert.equal((await brandRes.json()).name,'Updated PG Brand');

      const sharp=require('sharp');
      const iconBytes=await sharp({create:{width:512,height:512,channels:4,background:'#b13462'}}).png().toBuffer();
      const iconForm=new FormData();
      iconForm.set('purpose','app_icon');
      iconForm.set('file',new Blob([iconBytes],{type:'image/png'}),'test-icon.png');
      const uploadIcon=await runtime.images.upload(new Request('http://127.0.0.1:3000/api/images',{
        method:'POST',headers:{cookie:appCookie,origin:'http://127.0.0.1:3000'},body:iconForm,
      }));
      assert.equal(uploadIcon.status,200);
      const {url:iconUrl}=await uploadIcon.json();
      const changeIcon=headers=>runtime.applications.updateSettings(new Request('http://127.0.0.1:3000/api/settings',{
        method:'PUT',headers,body:JSON.stringify({icon_image:iconUrl}),
      }));
      assert.equal((await changeIcon(postHeaders)).status,200);
      assert.equal((await changeIcon({...postHeaders,cookie:sessionCookie})).status,409);
      const publicIcon=await runtime.platform.appIcon(new Request('http://127.0.0.1:3000/api/app-icon?app='+createdApp.id+'&image='+iconUrl.split('/').pop()));
      assert.equal(publicIcon.status,200);
      assert.deepEqual(Buffer.from(await publicIcon.arrayBuffer()),iconBytes);
      const wrongIcon=await runtime.platform.appIcon(new Request('http://127.0.0.1:3000/api/app-icon?app=default&image='+iconUrl.split('/').pop()));
      assert.equal(wrongIcon.status,404);

      const pushGetRes=await runtime.platform.pushGet(new Request('http://127.0.0.1:3000/api/push',{headers:{cookie:appCookie}}));
      assert.equal(pushGetRes.status,200);
      assert.equal(typeof (await pushGetRes.json()).configured,'boolean');
      const keys=require('web-push').generateVAPIDKeys();
      const envKeys={NOCODE_PUSH_PUBLIC_KEY:keys.publicKey,NOCODE_PUSH_PRIVATE_KEY:keys.privateKey,NOCODE_PUSH_SUBJECT:'mailto:synthetic@example.test'};
      const previousEnv=Object.fromEntries(Object.keys(envKeys).map(key=>[key,process.env[key]]));
      const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/synthetic-test',keys:{p256dh:keys.publicKey,auth:randomBytes(16).toString('base64url')}};
      const pushPost=(data,headers=postHeaders)=>runtime.platform.pushPost(new Request('http://127.0.0.1:3000/api/push',{
        method:'POST',headers,body:JSON.stringify(data),
      }));
      try{
        Object.assign(process.env,envKeys);
        assert.equal((await pushPost({subscription})).status,200);
        assert.equal((await (await pushPost({op:'state',endpoint:subscription.endpoint})).json()).subscribed,true);
        assert.equal((await (await pushPost({op:'state',endpoint:subscription.endpoint},{...postHeaders,cookie:sessionCookie})).json()).subscribed,false);
        assert.equal(fs.existsSync(path.join(process.env.SYSTEM_UPLOAD_DIR,'push-subscriptions.json')),false);
      }finally{
        for(const [key,value] of Object.entries(previousEnv))if(value===undefined)delete process.env[key];else process.env[key]=value;
      }

      assert.equal((await runtime.platform.sharedTablesPost(new Request('http://127.0.0.1:3000/api/shared-tables',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'share',table:'orders',target_app_id:'default',can_create:true}),
      }))).status,200);
      const sharedInfo=await (await runtime.platform.sharedTablesGet(new Request('http://127.0.0.1:3000/api/shared-tables',{headers:{cookie:appCookie}}))).json();
      assert.ok(sharedInfo.outgoing.some(s=>s.table_name==='orders'&&s.target_app_id==='default'));
      assert.equal((await runtime.platform.sharedTablesPost(new Request('http://127.0.0.1:3000/api/shared-tables',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'disconnect',table:'orders',target_app_id:'default'}),
      }))).status,200);

      const initialPdfs=await Promise.all(Array.from({length:2},()=>runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates',{headers:{cookie:appCookie}}))));
      for(const result of initialPdfs){
        assert.equal(result.status,200);
        assert.deepEqual((await result.json()).map(template=>template.name),['old_pdf']);
      }
      assert.equal((await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates?name=old_pdf',{method:'DELETE',headers:postHeaders}))).status,200);
      assert.equal((await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({name:'order_tpl',label:'ใบสั่งซื้อ',table_name:'orders',columns:['title','amount'],orientation:'portrait'}),
      }))).status,201);
      const tplList=await (await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates',{headers:{cookie:appCookie}}))).json();
      assert.equal(tplList.length,1);
      const tplPrev=await (await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates',{
        method:'POST',headers:postHeaders,
        body:JSON.stringify({op:'preview',template:tplList[0],id:bigOrderId}),
      }))).json();
      assert.ok(tplPrev.html.includes('PO-900'));
      assert.equal((await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates?name=order_tpl',{
        method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie},
      }))).status,200);
      assert.deepEqual(await (await runtime.platform.pdfTemplates(new Request('http://127.0.0.1:3000/api/pdf-templates',{headers:{cookie:appCookie}}))).json(),[]);
      assert.ok(fs.existsSync(legacyPdf));

      const cards=(method='GET',body,query='')=>runtime.tools.listCardTemplates(new Request('http://127.0.0.1:3000/api/list-card-templates'+query,{
        method,headers:postHeaders,...(body?{body:JSON.stringify(body)}:{}),
      }));
      const layout={version:2,children:[{id:'order-title',type:'text',valueExpr:'[title]'}]};
      const legacyCards=path.join(process.env.SYSTEM_UPLOAD_DIR,'list-card-templates-'+createdApp.id+'.json');
      fs.writeFileSync(legacyCards,JSON.stringify([{id:'old-card',name:'Old Card',layout,table_name:'orders'}]));
      const initialCards=await cards();
      assert.equal(initialCards.status,200);
      assert.equal((await initialCards.json())[0].columns[0].name,'title');
      const toSave={op:'save',name:'Order Card',layout,table_name:'orders'};
      const concurrentCards=await Promise.all([cards('POST',toSave),cards('POST',toSave)]);
      assert.deepEqual(concurrentCards.map(result=>result.status).sort(),[201,409]);
      const card=await concurrentCards.find(result=>result.status===201).json();
      const appliedCard=await cards('POST',{op:'apply',id:card.id,mapping:{title:'status'},table_name:'orders'});
      assert.equal(appliedCard.status,200);
      assert.equal((await appliedCard.json()).layout.children[0].valueExpr,'[status]');
      assert.deepEqual((await (await cards()).json()).map(item=>item.name),['Old Card','Order Card']);
      assert.equal((await cards('DELETE',null,'?id=old-card')).status,200);
      assert.deepEqual((await (await cards()).json()).map(item=>item.id),[card.id]);

      const bulkOpts=await (await runtime.platform.bulkExecute(new Request('http://127.0.0.1:3000/api/actions/bulk-execute?view=orders_view',{headers:{cookie:appCookie}}))).json();
      assert.ok(bulkOpts.actions.some(a=>a.name==='approve_order'));
      const bulkRes=await (await runtime.platform.bulkExecute(new Request('http://127.0.0.1:3000/api/actions/bulk-execute',{
        method:'POST',headers:postHeaders,body:JSON.stringify({action:'approve_order',ids:[bigOrderId]}),
      }))).json();
      assert.equal(bulkRes.succeeded,1);

      const xlExport=await runtime.excel.exportWorkbook(new Request('http://127.0.0.1:3000/api/excel/orders?columns=title,amount,status',{headers:{cookie:appCookie}}),'orders');
      assert.equal(xlExport.status,200);
      assert.equal(Number(xlExport.headers.get('x-exported-rows')),3);
      const xlBuf=Buffer.from(await xlExport.arrayBuffer());
      const xlForm=new FormData();
      xlForm.append('file',new Blob([xlBuf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'orders.xlsx');
      const xlPreview=await (await runtime.excel.importWorkbook(new Request('http://127.0.0.1:3000/api/excel/orders',{
        method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie},body:xlForm,
      }),'orders')).json();
      assert.equal(xlPreview.valid,true);
      assert.equal(xlPreview.total,3);
      assert.equal(xlPreview.committed,false);

      // Group 3: Views/Slices preview, Duplicates, Raw, Convert, Validate, Scan, Field Users, Performance, System Report, Retention, App Backup
      const vp=await (await runtime.tools.viewsPreview(new Request('http://127.0.0.1:3000/api/views/preview',{
        method:'POST',headers:postHeaders,body:JSON.stringify({table_name:'orders',limit:5}),
      }))).json();
      assert.equal(vp.total,3);
      const sp=await (await runtime.tools.slicesPreview(new Request('http://127.0.0.1:3000/api/slices/preview',{
        method:'POST',headers:postHeaders,body:JSON.stringify({table_name:'orders',filter_expr:'[amount] >= 5000'}),
      }))).json();
      assert.equal(sp.matched,2);
      const dups=await (await runtime.tools.tableDuplicates(new Request('http://127.0.0.1:3000/api/tables/orders/duplicates?column=status',{headers:{cookie:appCookie}}),'orders')).json();
      assert.ok(dups.total_duplicates>=1);
      const rawData=await (await runtime.tools.tableRaw(new Request('http://127.0.0.1:3000/api/tables/orders/raw?page=1&page_size=10',{headers:{cookie:appCookie}}),'orders')).json();
      assert.equal(rawData.total,3);
      const convert=(method,body)=>runtime.tools.tableConvert(new Request('http://127.0.0.1:3000/api/tables/orders/convert',{
        method,headers:postHeaders,body:JSON.stringify(body),
      }),'orders');
      const conversion={column:'title',source_type:'text',mode:'replace',target:{type:'longtext'}};
      const preview=await convert('POST',conversion);
      assert.equal(preview.status,200);
      const {token,report}=await preview.json();
      assert.ok(token);
      assert.equal(report.allowed,true);
      assert.equal(report.total,3);
      assert.equal((await convert('PUT',{token,confirmation:'ผิด'})).status,400);
      const applied=await convert('PUT',{token,confirmation:'แปลง'});
      assert.equal(applied.status,200);
      assert.equal((await applied.json()).rows,3);
      assert.equal((await convert('PUT',{token,confirmation:'แปลง'})).status,409);
      const listTables=await (await runtime.builder.listTables(new Request('http://127.0.0.1:3000/api/tables',{
        headers:{cookie:appCookie},
      }))).json();
      assert.equal(listTables.find(table=>table.name==='orders').columns.find(column=>column.name==='title').type,'longtext');
      const valOk=await (await runtime.tools.dataValidate(new Request('http://127.0.0.1:3000/api/data/orders/validate',{
        method:'POST',headers:postHeaders,body:JSON.stringify({title:'PO-CHECK',amount:100,status:'อนุมัติ'}),
      }),'orders')).json();
      assert.equal(valOk.valid,true);
      const scan=await (await runtime.tools.scanLookup(new Request('http://127.0.0.1:3000/api/scan/orders',{
        method:'POST',headers:postHeaders,body:JSON.stringify({code:'PO-900'}),
      }),'orders')).json();
      assert.equal(scan.matched,true);
      const fu=await (await runtime.tools.fieldUsers(new Request('http://127.0.0.1:3000/api/field-users',{headers:{cookie:appCookie}}))).json();
      assert.ok(Array.isArray(fu)&&fu.some(u=>u.username==='pgowner'));
      const perf=await (await runtime.tools.performanceMetrics(new Request('http://127.0.0.1:3000/api/performance',{headers:{cookie:appCookie}}))).json();
      assert.ok(perf.tables.some(t=>t.name==='orders'&&t.rows===3));
      const rep=await (await runtime.tools.systemReport(new Request('http://127.0.0.1:3000/api/system-report',{headers:{cookie:appCookie}}))).json();
      assert.ok(rep.counts.tables>=1&&rep.counts.users>=1);
      const retentionPath=path.join(backupDir,'retention.json');
      const legacyRetention=JSON.stringify({enabled:false,keep_count:5,max_age_days:19});
      fs.writeFileSync(retentionPath,legacyRetention);
      const retention=(method='GET',body,headers=postHeaders)=>runtime.tools.backupRetention(new Request('http://127.0.0.1:3000/api/backups/retention',{
        method,headers,...(body?{body:JSON.stringify(body)}:{}),
      }));
      const initialRetention=await retention();
      assert.equal(initialRetention.status,200);
      assert.deepEqual((await initialRetention.json()).policy,{enabled:false,days:19,keepLatest:5,maxAutomaticFiles:0,maxAutomaticMB:0});
      const changes=await Promise.all([retention('PUT',{keep_count:10}),retention('PUT',{max_age_days:14})]);
      assert.deepEqual(changes.map(response=>response.status),[200,200]);
      assert.equal((await retention('PUT',{days:'bad value'})).status,400);
      assert.deepEqual((await (await retention()).json()).policy,{enabled:false,days:14,keepLatest:10,maxAutomaticFiles:0,maxAutomaticMB:0});
      assert.equal(fs.readFileSync(retentionPath,'utf8'),legacyRetention);
      const wfPdf=await runtime.tools.workflowFile(new Request('http://127.0.0.1:3000/api/workflows/files/'+pdfId,{headers:{cookie:appCookie}}),pdfId);
      assert.equal(wfPdf.status,200);

      const childTable=await runtime.builder.createTable(new Request('http://127.0.0.1:3000/api/tables',{
        method:'POST',headers:postHeaders,body:JSON.stringify({name:'review_order_children',label:'Order children',columns:[
          {name:'order_ref',label:'Order',type:'ref',ref_table:'orders',is_part_of:true},
          {name:'note',label:'Note',type:'text',required:true,valid_if:'[_THIS] <> "forbidden"'},
          {name:'photo',label:'Photo',type:'image'},
        ]}),
      }));
      assert.equal(childTable.status,201);
      const editChildren=(parent,records)=>runtime.legacyData.putData(new Request('http://127.0.0.1:3000/api/data/orders?id='+parent,{
        method:'PUT',headers:postHeaders,body:JSON.stringify({__children:[{table:'review_order_children',column:'order_ref',records}]}),
      }),'orders');
      assert.equal((await editChildren(orderId,[{values:{note:'forbidden'}}])).status,422);
      assert.equal((await editChildren(orderId,[{values:{note:'belongs to first order'}}])).status,200);
      const [child]=(await runtime.database.execute({kind:'select',table:'t_review_order_children',columns:['id','order_ref','note'],limit:2})).rows;
      assert.equal(Number(child.order_ref),orderId);
      assert.equal((await editChildren(bigOrderId,[{id:Number(child.id),values:{note:'must stay in first order'}}])).status,403);
      const [remainingChild]=(await runtime.database.execute({kind:'select',table:'t_review_order_children',columns:['order_ref','note'],limit:2})).rows;
      assert.equal(Number(remainingChild.order_ref),orderId);
      assert.equal(remainingChild.note,'belongs to first order');
      const pdfElements=[...orderPdfTemplate.layout.elements,{
        id:'children',kind:'related',x:0,y:43,width:120,height:22,text:'',column:'',
        fontSize:10,color:'#000000',background:'transparent',align:'left',bold:false,
        related:{table_name:'review_order_children',ref_column:'order_ref',columns:['note','photo'],labels:{},widths:[2,1],
          mode:'table',grid_columns:1,rows_per_page:1,continuation_rows:2,row_height:20,show_header:false,header_background:'#eeeeee',
          border_color:'#aaaaaa',padding:1,filter_expr:'',sort_column:'id',sort_dir:'asc',limit:5,images:{photo:{fit:'contain',height:12}}},
      }];
      const pdfWithChildren={...orderPdfTemplate,layout:{...orderPdfTemplate.layout,elements:pdfElements}};
      assert.equal((await templateRequest('POST',pdfWithChildren)).status,201);
      const newRows=[['ลูกลำดับสอง',imgUploaded.url],['ลูกลำดับสาม',null]];
      for(const [note,photo] of newRows)await runtime.database.execute({kind:'insert',table:'t_review_order_children',values:{order_ref:orderId,note,photo}});
      const relatedPreview=await (await templateRequest('POST',{op:'preview',id:orderId,template:pdfWithChildren})).json();
      assert.equal(relatedPreview.html.match(/class="designed-page"/g).length,2);
      assert.match(relatedPreview.html,/ลูกลำดับสาม/);
      assert.match(relatedPreview.html,/<img class="report-image" src="data:image\/png;base64,/);
      const {renderPdf}=require('../.test-build/pdf-document');
      const renderedPages=await renderPdf(relatedPreview.html,'landscape');
      assert.match(renderedPages.toString('latin1'),/\/Count 2\b/);
      assert.match(renderedPages.toString('latin1'),/\/Subtype \/Image/);
      await runtime.database.execute({kind:'delete',table:'t_review_order_children',filters:[{column:'id',operator:'gt',value:Number(child.id)}]});
      const backupWorkflow=await runtime.builder.postWorkflow(new Request('http://127.0.0.1:3000/api/workflows',{
        method:'POST',headers:postHeaders,body:JSON.stringify({
          name:'backup_manual',label:'Backup workflow',table_name:'orders',event:'manual',enabled:true,
          steps:[{kind:'pdf',template_name:'order_doc',filename_expr:'"backup"',output_column:'pdf_file'}],
        }),
      }));
      assert.equal(backupWorkflow.status,201,backupWorkflow.status!==201?await backupWorkflow.text():undefined);

      const backupUrl='http://127.0.0.1:3000/api/backups/application';
      const appBackup=(suffix='',init={headers:{cookie:appCookie}})=>runtime.tools.backupApplication(
        new Request(backupUrl+'?app='+createdApp.id+suffix,init));
      const backupPlan=await (await appBackup()).json();
      assert.equal(backupPlan.app_id,createdApp.id);
      assert.equal(backupPlan.canDownload,true,JSON.stringify(backupPlan));
      assert.equal(backupPlan.canRestore,true);
      assert.equal((await appBackup('',{headers:{}})).status,401);
      const backupDownload=await appBackup('&download=1');
      assert.equal(backupDownload.status,200,backupDownload.status!==200?await backupDownload.text():undefined);
      assert.match(backupDownload.headers.get('content-disposition'),/\.app\.pgbackup"/);
      const archive=Buffer.from(await backupDownload.arrayBuffer());
      assert.equal(archive.includes(Buffer.from('belongs to first order')),false);
      const stageBackup=bytes=>{
        const body=new FormData();
        body.set('file',new Blob([bytes]),'synthetic.app.pgbackup');
        return appBackup('',{method:'POST',headers:{cookie:appCookie,origin:'http://127.0.0.1:3000'},body});
      };
      assert.equal((await stageBackup(Buffer.from('invalid backup'))).status,422);
      const {decryptPostgresSecret,encryptPostgresSecret}=require('../.test-build/postgres-secrets');
      const backupKey=runtimeEnv.SYSTEM_BACKUP_KEY;
      const brokenArchive=JSON.parse(decryptPostgresSecret(archive.toString(),backupKey,'system-application-backup','v1'));
      const childArchive=brokenArchive.tables.find(table=>table.metadata.name==='review_order_children');
      const childRefIndex=1+childArchive.columns.filter(column=>!column.is_virtual).findIndex(column=>column.name==='order_ref');
      childArchive.rows[0][childRefIndex]='99999999';
      const brokenStage=await stageBackup(Buffer.from(encryptPostgresSecret(JSON.stringify(brokenArchive),backupKey,'system-application-backup','v1')));
      assert.equal(brokenStage.status,200);
      const brokenPrepared=await brokenStage.json();
      const brokenRestore=await appBackup('',{method:'POST',headers:postHeaders,body:JSON.stringify({
        op:'restore',token:brokenPrepared.token,label:'Must roll back',confirmation:'กู้คืน',
      })});
      assert.equal(brokenRestore.status,400);
      const {rows:partialApps}=await runtime.database.execute({kind:'select',table:'_applications',columns:['id'],
        filters:[{column:'label',operator:'eq',value:'Must roll back'}],limit:1});
      assert.deepEqual(partialApps,[]);
      assert.equal((await appBackup('',{method:'POST',headers:postHeaders,body:JSON.stringify({op:'cancel',token:brokenPrepared.token})})).status,200);
      const stage=await stageBackup(archive);
      assert.equal(stage.status,200,stage.status!==200?await stage.text():undefined);
      const prepared=await stage.json();
      assert.ok(prepared.summary.tables.some(table=>table.name==='review_order_children'&&table.rows===1));
      assert.ok(prepared.summary.files>=1);
      assert.ok(prepared.summary.images>=1);
      const restoreBackup=(label,confirmation='กู้คืน')=>appBackup('',{method:'POST',headers:postHeaders,body:JSON.stringify({
        op:'restore',token:prepared.token,label,confirmation,
      })});
      assert.equal((await restoreBackup('Synthetic recovered', 'mistyped')).status,400);
      assert.equal((await restoreBackup(backupPlan.app.label)).status,400);
      const concurrentRestores=await Promise.all([restoreBackup('Synthetic recovered'),restoreBackup('Synthetic recovered')]);
      assert.deepEqual(concurrentRestores.map(response=>response.status).sort(),[201,404]);
      const restored=concurrentRestores.find(response=>response.status===201);
      assert.equal(restored.status,201,restored.status!==201?await restored.text():undefined);
      const recovered=await restored.json();
      assert.notEqual(recovered.app.id,createdApp.id);
      const {orders:restoredOrders,review_order_children:restoredChildren}=recovered.table_mapping;
      const select=(table,columns,filters=[])=>runtime.database.execute({kind:'select',table,columns,filters,limit:20});
      const [childCopy]=(await select('t_'+restoredChildren,['id','order_ref','note'])).rows;
      assert.equal(Number(childCopy.id),Number(child.id));
      assert.equal(Number(childCopy.order_ref),orderId);
      assert.equal(childCopy.note,remainingChild.note);
      const [restoredRef]=(await select('_columns',['ref_table'],[{column:'table_name',operator:'eq',value:restoredChildren},
        {column:'name',operator:'eq',value:'order_ref'}])).rows;
      assert.equal(restoredRef.ref_table,restoredOrders);
      const [orderCopy]=(await select('t_'+restoredOrders,['id','pdf_file'],[{column:'id',operator:'eq',value:bigOrderId}])).rows;
      assert.notEqual(orderCopy.pdf_file,savedRow.pdf_file);
      const {findSystemMedia}=require('../.test-build/system-media-store');
      const files=await Promise.all([findSystemMedia(runtime.database,'file',pdfId),findSystemMedia(runtime.database,'file',orderCopy.pdf_file.split('/').pop())]);
      assert.equal(files[1].app_id,recovered.app.id);
      assert.deepEqual(files[1].data,files[0].data);
      const restoredCookie=sessionCookie+'; nocode_app='+recovered.app.id;
      const restoredPdf=await runtime.files.download(new Request('http://127.0.0.1:3000'+orderCopy.pdf_file,{headers:{cookie:restoredCookie}}),files[1].id);
      assert.equal(restoredPdf.status,200);
      const configPrefix='_'+recovered.app.id;
      const {rows:[settingsCopy]}=await select(configPrefix+'_app_settings',['icon_image']);
      const restoredImage=await findSystemMedia(runtime.database,'image',settingsCopy.icon_image.split('/').pop());
      const originalImage=await findSystemMedia(runtime.database,'image',iconUrl.split('/').pop());
      assert.notEqual(restoredImage.id,originalImage.id);
      assert.deepEqual(restoredImage.data,originalImage.data);
      const {rows:automationsCopy}=await select(configPrefix+'_automations',['enabled','config_json']);
      assert.ok(automationsCopy.length);
      assert.ok(automationsCopy.every(row=>Number(row.enabled)===0&&JSON.parse(row.config_json).enabled===false));
      assert.equal((await restoreBackup('Duplicate recovery')).status,404);
    }finally{
      if(prevUploadDir===undefined)delete process.env.SYSTEM_UPLOAD_DIR;
      else process.env.SYSTEM_UPLOAD_DIR=prevUploadDir;
    }

    assert.equal((await runtime.builder.deleteView(new Request('http://127.0.0.1:3000/api/views?name=approved_orders_view',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);
    assert.equal((await runtime.builder.deleteSlice(new Request('http://127.0.0.1:3000/api/slices?name=approved_orders',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);
    assert.equal((await runtime.builder.deleteAction(new Request('http://127.0.0.1:3000/api/actions?name=approve_order',{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:appCookie}}))).status,200);

    // Copy scans beyond the old 1,000-row cap and preserves the source values.
    const createConversionTable=await runtime.builder.createTable(new Request('http://127.0.0.1:3000/api/tables',{
      method:'POST',headers:postHeaders,
      body:JSON.stringify({name:'conversion_input',label:'Conversion input',columns:[{name:'amount_text',label:'Amount text',type:'text'}]}),
    }));
    assert.equal(createConversionTable.status,201);
    const data=runtime.database;
    const legacyRow=(method,id,body)=>runtime.legacyData[method+'Data'](new Request('http://127.0.0.1:3000/api/data/conversion_input'+(id?'?id='+id:''),{
      method:method.toUpperCase(),headers:postHeaders,...(body?{body:JSON.stringify(body)}:{}),
    }),'conversion_input');
    await data.execute({kind:'update',table:'_columns',filters:[
      {column:'table_name',operator:'eq',value:'conversion_input'},{column:'name',operator:'eq',value:'amount_text'},
    ],values:{valid_if:'[_THIS] <> "forbidden"'}});
    assert.equal((await legacyRow('post',undefined,{amount_text:'forbidden'})).status,422);
    await data.execute({kind:'insertMany',table:'t_conversion_input',columns:['amount_text'],rows:[['12.50'],['bad'],[null]]});
    for(let batch=0;batch<3;batch++){
      await data.execute({kind:'insertMany',table:'t_conversion_input',columns:['amount_text'],rows:Array.from({length:333},()=>['1'])});
    }
    await data.execute({kind:'insert',table:'t_conversion_input',values:{amount_text:'invalid last row'}});
    const totalConversionRows=1003;
    const convertCopy=(method,body)=>runtime.tools.tableConvert(new Request('http://127.0.0.1:3000/api/tables/conversion_input/convert',{
      method,headers:postHeaders,body:JSON.stringify(body),
    }),'conversion_input');
    const copyRequest={column:'amount_text',source_type:'text',mode:'copy',target:{name:'amount_number',label:'Amount number',type:'decimal'}};
    const invalidCopy=await (await convertCopy('POST',copyRequest)).json();
    assert.equal(invalidCopy.report.allowed,false);
    assert.equal(invalidCopy.report.total,totalConversionRows);
    assert.equal(invalidCopy.report.failed,2);
    assert.deepEqual(invalidCopy.report.issues.map(issue=>issue.id),[2,totalConversionRows]);
    assert.equal(invalidCopy.token,'');
    await data.execute({kind:'update',table:'t_conversion_input',values:{amount_text:'27.5'},filters:[{column:'id',operator:'eq',value:totalConversionRows}]});
    await data.execute({kind:'update',table:'t_conversion_input',values:{amount_text:'9007199254740993'},filters:[{column:'id',operator:'eq',value:2}]});
    assert.equal((await (await convertCopy('POST',copyRequest)).json()).report.failed,1);
    await data.execute({kind:'update',table:'t_conversion_input',values:{amount_text:'2'},filters:[{column:'id',operator:'eq',value:2}]});
    const staleCopy=await (await convertCopy('POST',copyRequest)).json();
    assert.ok(staleCopy.token);
    await data.execute({kind:'update',table:'t_conversion_input',values:{amount_text:'3'},filters:[{column:'id',operator:'eq',value:2}]});
    assert.equal((await convertCopy('PUT',{token:staleCopy.token,confirmation:'แปลง'})).status,409);
    assert.ok(!(await data.execute({kind:'columnNames',table:'t_conversion_input'})).rows.some(column=>column.name==='amount_number'));
    const planCopy=await (await convertCopy('POST',copyRequest)).json();
    assert.equal(planCopy.report.converted,totalConversionRows);
    const appliedCopy=await convertCopy('PUT',{token:planCopy.token,confirmation:'แปลง'});
    assert.equal(appliedCopy.status,200);
    assert.equal((await appliedCopy.json()).mode,'copy');
    assert.equal((await convertCopy('PUT',{token:planCopy.token,confirmation:'แปลง'})).status,409);
    const copied=await data.execute({kind:'select',table:'t_conversion_input',columns:['amount_text','amount_number'],order:[{column:'id'}],limit:3});
    assert.deepEqual(copied.rows.map(row=>[row.amount_text,row.amount_number]),[['12.50',12.5],['3',3],[null,null]]);
    const last=await data.execute({kind:'select',table:'t_conversion_input',columns:['amount_text','amount_number'],filters:[{column:'id',operator:'eq',value:totalConversionRows}],limit:1});
    assert.deepEqual(last.rows.map(row=>[row.amount_text,row.amount_number]),[['27.5',27.5]]);
    assert.equal((await (await convertCopy('POST',copyRequest)).json()).report.allowed,false);
    const [viewed]=await (await legacyRow('get',1)).json();
    assert.match(viewed.__version,/^[a-f0-9]{64}$/);
    const competingUpdates=await Promise.all([
      legacyRow('put',1,{amount_text:'first edit',__version:viewed.__version}),
      legacyRow('put',1,{amount_text:'second edit',__version:viewed.__version}),
    ]);
    assert.deepEqual(competingUpdates.map(response=>response.status).sort(),[200,409]);
    assert.equal((await legacyRow('put',1,{amount_text:'third edit',__version:viewed.__version})).status,409);

    if(runtime.database.provider==='postgresql'){
      const draft=await (await releaseRequest({op:'create_draft',label:'Additive PostgreSQL structure'})).json();
      const changes=[
        {op:'create_table',table:'release_review',label:'Release review',columns:[{name:'title',type:'text'}]},
        {op:'add_column',table:'release_review',column:{name:'title_calc',type:'text',is_virtual:true,virtual_expr:'CONCATENATE([title], "!")'}},
        {op:'edit_virtual',table:'release_review',name:'title_calc',expression:'CONCATENATE([title], "!!")'},
        {op:'add_column',table:'conversion_input',column:{name:'release_ref',type:'ref',ref_table:'release_review'}},
      ];
      const change=structure=>releaseRequest({op:'update_draft',draft_id:draft.id,structure});
      const rehearse=()=>releaseRequest({op:'rehearse',draft_id:draft.id});
      const publish=stamp=>releaseRequest({op:'publish',draft_id:draft.id,expected_stamp:stamp,confirmation:'เผยแพร่'});
      const visible=async()=>Number((await data.execute({kind:'tableExists',table:'t_release_review'})).rows[0].count);
      assert.equal((await change([...changes,{op:'rename_column',table:'conversion_input'}])).status,400);
      assert.equal((await change([...changes,{op:'edit_virtual',table:'release_review',name:'title_calc',expression:'[missing]'}])).status,200);
      assert.equal(await visible(),0);
      const failed=await (await rehearse()).json();
      assert.equal(failed.ok,false,JSON.stringify(failed));
      assert.match(failed.errors.join(' '),/missing/);
      assert.equal(await visible(),0);
      assert.equal((await change(changes)).status,200);
      assert.equal((await publish(draft.base_stamp)).status,409);
      const ready=await (await rehearse()).json();
      assert.equal(ready.structure_rehearsed,true,JSON.stringify(ready));
      assert.equal(await visible(),0);
      await data.execute({kind:'update',table:'t_conversion_input',values:{amount_text:'changed during rehearsal'},
        filters:[{column:'id',operator:'eq',value:1}]});
      assert.equal((await publish(ready.revision_stamp)).status,409);
      assert.equal(await visible(),0);
      assert.equal((await releaseRequest({op:'rebase_draft',draft_id:draft.id})).status,200);
      const fresh=await (await rehearse()).json();
      assert.equal(fresh.structure_rehearsed,true,JSON.stringify(fresh));
      const published=await publish(fresh.revision_stamp);
      assert.equal(published.status,200,published.status!==200?await published.text():undefined);
      assert.equal(await visible(),1);
      const sourceBefore=(await data.execute({kind:'select',table:'t_conversion_input',columns:['amount_text','release_ref'],
        filters:[{column:'id',operator:'eq',value:1}],limit:1})).rows[0];
      assert.deepEqual(sourceBefore,{amount_text:'changed during rehearsal',release_ref:null});
      await assert.rejects(data.execute({kind:'update',table:'t_conversion_input',values:{release_ref:99999},
        filters:[{column:'id',operator:'eq',value:1}]}),error=>error.code==='23503');
      const publishedRows=(await data.execute({kind:'countRows',table:'t_release_review'})).rows;
      assert.equal(Number(publishedRows[0].count),0);
      const generatedView=(await runtime.builder.listViews(new Request('http://127.0.0.1:3000/api/views',{headers:{cookie:appCookie}})));
      assert.match(await generatedView.text(),/release_review_view/);
      assert.equal((await publish(fresh.revision_stamp)).status,409);

      const createReleaseTable=async(name,columns)=>{
        const response=await runtime.builder.createTable(new Request('http://127.0.0.1:3000/api/tables',{
          method:'POST',headers:postHeaders,body:JSON.stringify({name,label:name,columns}),
        }));
        assert.equal(response.status,201,response.status!==201?await response.text():undefined);
      };
      const title=[{name:'title',type:'text'}];
      await createReleaseTable('old_release_parent',title);
      await createReleaseTable('new_release_parent',title);
      await createReleaseTable('release_drop_sample',title);
      await createReleaseTable('release_edit_sample',[
        {name:'old_record_name',type:'text'},{name:'discard_note',type:'text'},
        {name:'conversion_text',type:'text'},{name:'state_text',type:'text'},
        {name:'legacy_ref',type:'ref',ref_table:'old_release_parent'},
      ]);
      const insert=(table,values)=>data.execute({kind:'insert',table:'t_'+table,values});
      await insert('old_release_parent',{id:1,title:'Old record'});
      await insert('new_release_parent',{id:5,title:'Matched record'});
      await insert('release_drop_sample',{title:'recover after deletion'});
      await insert('release_edit_sample',{id:7,old_record_name:'Existing name',discard_note:'Old note',conversion_text:'invalid',state_text:'Ready',legacy_ref:1});
      const advanced=await (await releaseRequest({op:'create_draft',label:'Existing data migration'})).json();
      const advancedPlan=[
        {op:'rename_table',table:'old_release_parent',new_name:'renamed_release_parent'},
        {op:'rename_column',table:'release_edit_sample',name:'old_record_name',new_name:'record_name'},
        {op:'drop_column',table:'release_edit_sample',name:'discard_note'},
        {op:'convert_column',table:'release_edit_sample',name:'conversion_text',type:'decimal'},
        {op:'convert_column',table:'release_edit_sample',name:'state_text',type:'enum',options:'Ready,Closed'},
        {op:'retarget_ref',table:'release_edit_sample',name:'legacy_ref',ref_table:'new_release_parent',mode:'mapping',mapping:[{from:'1',to:'5'}]},
        {op:'drop_table',table:'release_drop_sample'},
      ];
      const updateAdvanced=structure=>releaseRequest({op:'update_draft',draft_id:advanced.id,structure});
      const runAdvanced=async()=> (await (await releaseRequest({op:'rehearse',draft_id:advanced.id})).json());
      assert.equal((await updateAdvanced(advancedPlan)).status,200);
      const invalidValue=await runAdvanced();
      assert.match(invalidValue.errors.join(' '),/conversion_text.*7/);
      const tableExists=async name=>Number((await data.execute({kind:'tableExists',table:'t_'+name})).rows[0].count)===1;
      assert.equal(await tableExists('renamed_release_parent'),false);
      assert.equal(await tableExists('release_drop_sample'),true);
      const nativeColumns=async name=>(await data.execute({kind:'columnNames',table:'t_'+name})).rows.map(row=>row.name);
      assert.ok((await nativeColumns('release_edit_sample')).includes('discard_note'));
      await data.execute({kind:'update',table:'t_release_edit_sample',values:{conversion_text:'12.50'},filters:[{column:'id',operator:'eq',value:7}]});
      assert.equal((await releaseRequest({op:'rebase_draft',draft_id:advanced.id})).status,200);
      const noMatch=advancedPlan.map(item=>item.op==='retarget_ref'?{...item,mode:'keep_ids',mapping:undefined}:item);
      await updateAdvanced(noMatch);
      const missingRef=await runAdvanced();
      assert.match(missingRef.errors.join(' '),/new_release_parent/);
      await updateAdvanced(advancedPlan);
      const rehearsed=await runAdvanced();
      assert.equal(rehearsed.structure_rehearsed,true,JSON.stringify(rehearsed.errors));
      assert.equal(rehearsed.impacts.length,7);
      assert.ok(rehearsed.impacts.some(item=>item.op==='drop_column'&&item.rows===1));
      assert.equal(await tableExists('renamed_release_parent'),false);
      assert.ok((await nativeColumns('release_edit_sample')).includes('old_record_name'));
      const advancePublish=destructive_confirmation=>releaseRequest({op:'publish',draft_id:advanced.id,
        expected_stamp:rehearsed.revision_stamp,confirmation:'เผยแพร่',destructive_confirmation});
      assert.equal((await advancePublish('')).status,400);
      const advancedPublished=await advancePublish('ลบข้อมูล');
      assert.equal(advancedPublished.status,200,advancedPublished.status!==200?await advancedPublished.text():undefined);
      const savedRelease=await advancedPublished.json();
      assert.match(savedRelease.backup_file,/^before-publish-.*\.pgbackup$/);
      const backup=require('../.test-build/system-app-backup').openSystemAppBackup(
        fs.readFileSync(path.join(backupDir,savedRelease.backup_file),'utf8'),runtimeEnv.SYSTEM_BACKUP_KEY);
      assert.ok(backup.tables.some(item=>item.metadata.name==='release_drop_sample'&&item.rows.length===1));
      assert.equal(await tableExists('renamed_release_parent'),true);
      assert.equal(await tableExists('old_release_parent'),false);
      assert.equal(await tableExists('release_drop_sample'),false);
      assert.ok(!(await nativeColumns('release_edit_sample')).includes('discard_note'));
      const changedRow=(await data.execute({kind:'select',table:'t_release_edit_sample',
        columns:['id','record_name','conversion_text','state_text','legacy_ref'],limit:1})).rows[0];
      assert.equal(Number(changedRow.id),7);
      assert.equal(changedRow.record_name,'Existing name');
      assert.equal(changedRow.conversion_text,12.5);
      assert.equal(changedRow.state_text,'Ready');
      assert.equal(Number(changedRow.legacy_ref),5);
      await assert.rejects(data.execute({kind:'update',table:'t_release_edit_sample',values:{legacy_ref:1},
        filters:[{column:'id',operator:'eq',value:7}]}),error=>error.code==='23503');
      const listed=await (await runtime.releases.list(new Request('http://127.0.0.1:3000/api/releases',{headers:{cookie:appCookie}}))).json();
      assert.equal(listed.items.find(item=>item.id===savedRelease.checkpoint_id).backup_file,savedRelease.backup_file);
      const incompatibleRestore=await releaseRequest({op:'restore',version_id:snap.id,
        expected_stamp:listed.revision_stamp,confirmation:'กู้คืนเวอร์ชัน'});
      assert.equal(incompatibleRestore.status,409);
      const download=await runtime.tools.backupDownload(new Request('http://127.0.0.1:3000/api/backups/'+savedRelease.backup_file,
        {headers:{cookie:appCookie}}),savedRelease.backup_file);
      assert.equal(download.status,200);
      const releaseForm=new FormData();
      releaseForm.set('file',await download.blob(),savedRelease.backup_file);
      const appBackupUrl='http://127.0.0.1:3000/api/backups/application';
      const inspectedBackup=await runtime.tools.backupApplication(new Request(appBackupUrl,{
        method:'POST',headers:{cookie:appCookie,origin:'http://127.0.0.1:3000'},body:releaseForm,
      }));
      assert.equal(inspectedBackup.status,200);
      const recoveredRelease=await runtime.tools.backupApplication(new Request(appBackupUrl,{
        method:'POST',headers:postHeaders,body:JSON.stringify({op:'restore',label:'Recovery from structural release',
          token:(await inspectedBackup.json()).token,confirmation:'กู้คืน'}),
      }));
      assert.equal(recoveredRelease.status,201,recoveredRelease.status!==201?await recoveredRelease.text():undefined);
      const recoveredTables=(await recoveredRelease.json()).table_mapping;
      const {rows:[recoveredRow]}=await data.execute({kind:'select',table:'t_'+recoveredTables.release_drop_sample,columns:['title'],limit:1});
      assert.equal(recoveredRow.title,'recover after deletion');
      const {rows:[recoveredColumn]}=await data.execute({kind:'select',table:'t_'+recoveredTables.release_edit_sample,
        columns:['conversion_text','discard_note','legacy_ref'],limit:1});
      assert.deepEqual({...recoveredColumn,legacy_ref:Number(recoveredColumn.legacy_ref)},
        {conversion_text:'12.50',discard_note:'Old note',legacy_ref:1});
    }

    // Clone app + delete cloned app with encrypted recovery file
    const cloneAppRes=await runtime.applications.clone(new Request('http://127.0.0.1:3000/api/applications',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie,'content-type':'application/json'},
      body:JSON.stringify({op:'clone',id:createdApp.id,label:'PG Cloned App',mode:'shared',include_data:false}),
    }));
    assert.equal(cloneAppRes.status,201);
    const clonedApp=await cloneAppRes.json();
    assert.equal(clonedApp.label,'PG Cloned App');

    const removeAppRes=await runtime.applications.remove(new Request('http://127.0.0.1:3000/api/applications?id='+clonedApp.id,{
      method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie+'; nocode_app='+clonedApp.id},
    }));
    assert.equal(removeAppRes.status,200);
    assert.ok(removeAppRes.headers.getSetCookie().some(item=>item.startsWith('nocode_app=default')));
    const recoveryFiles=fs.readdirSync(backupDir).filter(name=>name.startsWith('before-delete-'+clonedApp.id+'-')&&name.endsWith('.encrypted'));
    assert.equal(recoveryFiles.length,1);
    const retentionRequest=(method='GET',body)=>runtime.tools.backupRetention(new Request('http://127.0.0.1:3000/api/backups/retention',{
      method,headers:postHeaders,...(body?{body:JSON.stringify(body)}:{}),
    }));
    const old=path.join(backupDir,'before-delete-'+clonedApp.id+'-11111111-1111-1111-1111-111111111111.encrypted');
    const manual=path.join(backupDir,'foundation-backup-legacy.encrypted');
    const past=new Date(Date.now()-45*86400_000);
    fs.writeFileSync(old,'synthetic old recovery');
    fs.writeFileSync(manual,'synthetic manual backup');
    for(const file of [old,manual])fs.utimesSync(file,past,past);
    const retentionPreview=async()=> (await (await retentionRequest('POST',{op:'preview'})).json());
    assert.equal((await retentionRequest('PUT',{days:7,keepLatest:1,enabled:false})).status,200);
    const previewOld=await retentionPreview();
    assert.deepEqual(previewOld.candidates.map(c=>c.name),[path.basename(old)]);
    const {cleanSystemBackupRetention}=require('../.test-build/system-backup-retention');
    const tick=now=>data.transaction(session=>cleanSystemBackupRetention(session,backupDir,'automatic',undefined,now));
    assert.equal(await tick(),null);
    assert.equal((await retentionRequest('PUT',{enabled:true})).status,200);
    const tickResults=await Promise.all([tick(),tick()]);
    assert.equal(tickResults.filter(Boolean).length,1);
    assert.equal(tickResults.find(Boolean).deleted,1);
    assert.equal(fs.existsSync(old),false);
    assert.equal(fs.existsSync(manual),true);
    assert.equal(fs.existsSync(path.join(backupDir,recoveryFiles[0])),true);
    assert.equal((await retentionRequest('POST',{op:'cleanup',token:previewOld.token,confirmation:'ล้างไฟล์สำรอง'})).status,409);
    assert.equal((await (await retentionRequest()).json()).lastRun.deleted,1);
    const olderAppRecovery=path.join(backupDir,'before-delete-a_eeeeeeeeeeeeeeeeeeeeeeee-11111111-1111-1111-1111-111111111111.encrypted');
    fs.writeFileSync(olderAppRecovery,'only recovery of another deleted synthetic app');
    fs.utimesSync(olderAppRecovery,past,past);
    const manualPreview=await retentionPreview();
    assert.deepEqual(manualPreview.candidates.map(c=>c.name),[path.basename(olderAppRecovery)]);
    const manualCleanup=await retentionRequest('POST',{op:'cleanup',token:manualPreview.token,confirmation:'ล้างไฟล์สำรอง'});
    assert.equal(manualCleanup.status,200);
    assert.equal((await manualCleanup.json()).deleted,1);
    assert.equal(fs.existsSync(manual),true);

    // Encrypted foundation backup API: create -> list -> inspect -> traversal guard -> delete
    const createBackupRes=await runtime.backups.create(new Request('http://127.0.0.1:3000/api/backups',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie},
    }));
    assert.equal(createBackupRes.status,201);
    const createdBackup=(await createBackupRes.json()).backup;
    assert.equal(createdBackup.scope,'system-foundation-only');
    assert.ok(createdBackup.tables>0&&createdBackup.rows>0);
    const listBackupsRes=await runtime.backups.listOrInspect(new Request('http://127.0.0.1:3000/api/backups',{headers:{cookie:sessionCookie}}));
    assert.equal(listBackupsRes.status,200);
    assert.ok((await listBackupsRes.json()).backups.some(item=>item.name===createdBackup.name));
    const inspectRes=await runtime.backups.listOrInspect(new Request('http://127.0.0.1:3000/api/backups?inspect='+encodeURIComponent(createdBackup.name),{headers:{cookie:sessionCookie}}));
    assert.equal(inspectRes.status,200);
    const inspected=await inspectRes.json();
    assert.equal(inspected.verified,true);
    assert.equal(inspected.scope,'system-foundation-only');
    assert.equal((await runtime.backups.listOrInspect(new Request('http://127.0.0.1:3000/api/backups?inspect=..%2Fevil.encrypted',{headers:{cookie:sessionCookie}}))).status,400);
    assert.equal((await runtime.backups.remove(new Request('http://127.0.0.1:3000/api/backups?name='+encodeURIComponent(createdBackup.name),{method:'DELETE',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie}}))).status,200);
    assert.equal((await runtime.backups.listOrInspect(new Request('http://127.0.0.1:3000/api/backups?inspect='+encodeURIComponent(createdBackup.name),{headers:{cookie:sessionCookie}}))).status,404);

    // Logout revokes session
    const logoutRes=await runtime.auth.logout(new Request('http://127.0.0.1:3000/api/auth/logout',{
      method:'POST',headers:{origin:'http://127.0.0.1:3000',cookie:sessionCookie,'content-type':'application/json'},
      body:JSON.stringify({}),
    }));
    assert.equal(logoutRes.status,200);
    assert.equal(Number((await runtime.database.execute({kind:'countRows',table:'_system_push_subscriptions'})).rows[0].count),0);
    const afterLogout=await runtime.auth.session(new Request('http://127.0.0.1:3000/api/auth/session',{headers:{cookie:sessionCookie}}));
    assert.equal((await afterLogout.json()).user,null);
  }finally{
    await resetSystemRuntime();
    fs.rmSync(backupDir,{recursive:true,force:true});
  }
};
