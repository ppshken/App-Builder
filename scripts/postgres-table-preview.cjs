const {createServer}=require('node:http');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createSystemTablePreview,tablePreviewLanding}=require('../.test-build/system-table-preview');
const {seedSystemTableFixture}=require('../tests/system-table-page-contract.cjs');

/** Loopback-only server for the disposable PostgreSQL fixture, never the live app database. */
async function startTablePreview(database){
  const accounts=await seedSystemTableFixture(database);
  const preview=createSystemTablePreview(database);
  const refPicker=readFileSync(join(__dirname,'postgres-table-ref.js'));
  let origin,sessionCookie;
  const server=createServer(async(request,response)=>{
    try{
      const address=new URL(origin);
      if(request.headers.host!==address.host||!request.url?.startsWith('/')||request.url.startsWith('//')){
        response.writeHead(400).end();
        return;
      }
      const url=new URL(request.url,origin);
      if(url.origin!==origin){response.writeHead(400).end();return;}
      if(url.pathname==='/'&&request.method==='GET'){
        response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}).end(tablePreviewLanding());
        return;
      }
      if(url.pathname==='/demo-session'&&request.method==='POST'){
        if(request.headers.origin!==origin){response.writeHead(403).end();return;}
        let body='';
        for await(const part of request){
          body+=part.toString('utf8');
          if(body.length>256){response.writeHead(413).end();return;}
        }
        const account=new URLSearchParams(body).get('account');
        if(account!=='reader'&&account!=='owner'){response.writeHead(400).end();return;}
        response.writeHead(303,{
          location:'/table?view=inbox_view&page_size=1',
          'set-cookie':sessionCookie+'='+accounts[account]+'; Path=/; HttpOnly; SameSite=Strict',
          'cache-control':'no-store',
        }).end();
        return;
      }
      const submitForm=(url.pathname==='/form'||url.pathname==='/ref')&&request.method==='POST';
      const submitDelete=url.pathname==='/table'&&url.searchParams.get('intent')==='delete'&&request.method==='POST';
      if(url.pathname==='/ref-picker.js'&&request.method==='GET'){
        response.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}).end(refPicker);
        return;
      }
      if((url.pathname==='/table'||url.pathname==='/form'||url.pathname==='/ref')&&request.method==='GET'||submitForm||submitDelete){
        // Browser cookies are shared across ports, so use a dedicated name for this preview only.
        const demoCookie=request.headers.cookie?.split(';').map(part=>part.trim()).find(part=>part.startsWith(sessionCookie+'='));
        const token=demoCookie?.slice(sessionCookie.length+1)||'';
        const cookie=/^[A-Za-z0-9_-]{43}$/.test(token)?'nocode_session='+token:'';
        const headersIn={cookie};
        let body;
        if(submitForm||submitDelete){
          if(request.headers.origin!==origin){response.writeHead(403).end();return;}
          let encoded='';
          for await(const chunk of request){
            encoded+=chunk.toString('utf8');
            if(encoded.length>(submitDelete?256:32768)){response.writeHead(413).end();return;}
          }
          const params=new URLSearchParams(encoded);
          headersIn.origin=origin;
          if(submitDelete){
            const version=params.get('__version');
            if(params.size!==1||!version||!/^[A-Za-z0-9_.-]{1,160}$/.test(version)){response.writeHead(400).end();return;}
            headersIn['x-nocode-row-version']=version;
          }else{
            const values=Object.create(null);
            for(const [key,value] of params){
              const list=key.endsWith('[]'),name=list?key.slice(0,-2):key;
              if(Object.hasOwn(values,name)&&(!list||!Array.isArray(values[name]))){response.writeHead(400).end();return;}
              if(list)(values[name]??=[]).push(value);
              else values[name]=value;
            }
            body=JSON.stringify(values);
            headersIn['content-type']='application/json';
          }
        }
        const result=await preview(new Request(url,{method:request.method,headers:headersIn,body}));
        const headers=Object.fromEntries(result.headers.entries());
        delete headers['set-cookie'];
        const cookies=result.headers.getSetCookie().filter(value=>value.startsWith('nocode_session='))
          .map(value=>value.replace(/^nocode_session=/,sessionCookie+'='));
        if(cookies.length)headers['set-cookie']=cookies;
        response.writeHead(result.status,headers).end(await result.text());
        return;
      }
      response.writeHead(404).end();
    }catch{
      if(!response.headersSent)response.writeHead(500);
      response.end();
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  const port=server.address().port;
  origin='http://127.0.0.1:'+port;
  sessionCookie='builder_pg_preview_'+port;
  return {origin,close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}

module.exports={startTablePreview};
