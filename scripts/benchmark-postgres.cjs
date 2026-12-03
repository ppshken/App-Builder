'use strict';
/**
 * High-volume PostgreSQL 17 migration & query benchmark.
 * Usage: node scripts/benchmark-postgres.cjs [--rows 25000] [--batch 500]
 */
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const Database=require('better-sqlite3');
const {performance}=require('node:perf_hooks');

const root=path.resolve(__dirname,'..');
const args=process.argv.slice(2);
function flag(name,fallback){
  const idx=args.indexOf(name);
  return idx>=0&&args[idx+1]?Number(args[idx+1]):fallback;
}
const TOTAL_ROWS=Math.max(1000,flag('--rows',25000));
const BATCH_SIZE=Math.max(100,Math.min(500,flag('--batch',500)));

function freePort(){
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});
    server.on('error',reject);
  });
}

function compile(outDir){
  const tsc=path.join(root,'node_modules','typescript','bin','tsc');
  const files=[
    'lib/postgres-adapter.ts',
    'lib/database-sqlite.ts',
    'lib/managed-schema.ts',
    'lib/managed-data-migration.ts',
  ].map(file=>path.join(root,file));
  execFileSync(process.execPath,[tsc,'--target','ES2022','--module','commonjs','--moduleResolution','node','--esModuleInterop','--strict','--skipLibCheck','--outDir',outDir,...files],{stdio:'inherit'});
}

function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms));}

(async()=>{
  const workDir=fs.mkdtempSync(path.join(os.tmpdir(),'nocode-pg-bench-'));
  const compiledDir=path.join(root,'.bench-build');
  fs.rmSync(compiledDir,{recursive:true,force:true});
  const sqliteFile=path.join(workDir,'source.db');
  const containerName='nocode-pg-bench-'+randomBytes(4).toString('hex');
  const password=randomBytes(12).toString('hex');
  let started=false;
  try{
    console.log(`Compiling TypeScript modules...`);
    compile(compiledDir);
    const {PostgresAdapter}=require(path.join(compiledDir,'postgres-adapter.js'));
    const {sqliteDatabaseAdapter}=require(path.join(compiledDir,'database-sqlite.js'));
    const {createManagedSchema}=require(path.join(compiledDir,'managed-schema.js'));
    const {migrateManagedData}=require(path.join(compiledDir,'managed-data-migration.js'));

    const port=await freePort();
    console.log(`Starting disposable TLS PostgreSQL 17 container on 127.0.0.1:${port}...`);
    execFileSync('docker',[
      'run','-d','--rm','--name',containerName,
      '--tmpfs','/var/lib/postgresql/data:rw,size=1g',
      '-e','POSTGRES_PASSWORD='+password,
      '-e','POSTGRES_DB=bench',
      '-p',`127.0.0.1:${port}:5432`,
      'postgres:17','bash','-ec',
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/server.key -out /tmp/server.crt -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 >/dev/null 2>&1; chown postgres:postgres /tmp/server.key /tmp/server.crt; chmod 600 /tmp/server.key; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key',
    ],{stdio:'pipe'});
    started=true;

    // Wait for Postgres ready
    for(let attempt=0;attempt<60;attempt++){
      try{
        execFileSync('docker',['exec',containerName,'pg_isready','-h','127.0.0.1','-p','5432','-U','postgres','-d','bench'],{stdio:'pipe'});
        break;
      }catch{
        if(attempt===59)throw new Error('PostgreSQL container did not become ready in time');
        await sleep(400);
      }
    }
    const ca=execFileSync('docker',['exec',containerName,'cat','/tmp/server.crt'],{encoding:'utf8'}).trim();

    // Seed SQLite source with TOTAL_ROWS rows
    const columns=[
      {name:'code',label:'Code',type:'text',is_key:1,is_label:1,required:1},
      {name:'category',label:'Category',type:'enum',options:'A,B,C,D,E'},
      {name:'amount',label:'Amount',type:'decimal'},
      {name:'note',label:'Note',type:'text'},
    ];
    const sourceRaw=new Database(sqliteFile);
    sourceRaw.pragma('foreign_keys=ON');
    const sourceDb=sqliteDatabaseAdapter(sourceRaw,true);
    await createManagedSchema(sourceDb,[{name:'ledger',columns}]);

    const seedStart=performance.now();
    const categories=['A','B','C','D','E'];
    const insertStmt=sourceRaw.prepare('INSERT INTO "t_ledger" ("id","code","category","amount","note") VALUES (?,?,?,?,?)');
    const seedTx=sourceRaw.transaction(()=>{
      for(let i=1;i<=TOTAL_ROWS;i++){
        insertStmt.run(i,`INV-${String(i).padStart(7,'0')}`,categories[i%categories.length],(i%1000)+0.5,`Benchmark row #${i}`);
      }
    });
    seedTx();
    const seedMs=performance.now()-seedStart;
    console.log(`Seeded SQLite source: ${TOTAL_ROWS.toLocaleString()} rows in ${seedMs.toFixed(0)} ms`);

    // Open PostgreSQL target and run batch migration + SHA-256 verification
    const pgAdapter=new PostgresAdapter({
      host:'127.0.0.1',
      port,
      database:'bench',
      user:'postgres',
      password,
      ca,
      maxPoolSize:6,
    },['127.0.0.1']);
    const targetDb=pgAdapter.universal('public');
    try{
      const migStart=performance.now();
      const result=await migrateManagedData(sourceDb,targetDb,{
        migrationId:'bench-'+Date.now(),
        sourceIdentity:'sqlite:bench-source',
        targetIdentity:'postgresql:bench-target',
        tables:[{name:'ledger',columns}],
      });
      const migMs=performance.now()-migStart;
      assert.equal(result.rows,TOTAL_ROWS);
      assert.equal(result.verified,true);
      const rowsPerSec=Math.round((TOTAL_ROWS/migMs)*1000);
      const projected1MMin=((1_000_000/rowsPerSec)/60).toFixed(2);
      console.log(`PostgreSQL 17 Migration: ${TOTAL_ROWS.toLocaleString()} rows in ${migMs.toFixed(0)} ms (${rowsPerSec.toLocaleString()} rows/sec) · SHA-256 verified: ${result.verified}`);
      console.log(`Projected 1,000,000-row migration time at measured throughput: ~${projected1MMin} min`);

      // Benchmark paginated queries on PostgreSQL 17
      const measure=async(label,fn)=>{
        const t0=performance.now();
        const out=await fn();
        const ms=performance.now()-t0;
        console.log(`  Query [${label}]: ${ms.toFixed(1)} ms (rows=${out.rows.length})`);
        return ms;
      };
      await measure('Page 1 (limit 50, order id desc)',()=>targetDb.execute({
        kind:'select',table:'t_ledger',columns:['id','code','category','amount'],order:[{column:'id',descending:true}],limit:50,offset:0,
      }));
      await measure('Deep page (offset 10,000, limit 50)',()=>targetDb.execute({
        kind:'select',table:'t_ledger',columns:['id','code','category','amount'],order:[{column:'id',descending:true}],limit:50,offset:Math.min(10000,TOTAL_ROWS-50),
      }));
      await measure('Indexed key lookup (code = INV-0012345)',()=>targetDb.execute({
        kind:'select',table:'t_ledger',columns:['id','code','category','amount'],filters:[{column:'code',operator:'eq',value:`INV-${String(Math.min(12345,TOTAL_ROWS)).padStart(7,'0')}`}],limit:1,
      }));
      await measure('Filtered count (category = C)',()=>targetDb.execute({
        kind:'countRows',table:'t_ledger',filters:[{column:'category',operator:'eq',value:'C'}],
      }));
      console.log('BENCHMARK_OK');
    }finally{
      await pgAdapter.disconnect();
      await sourceDb.close();
    }
  }finally{
    if(started){
      try{execFileSync('docker',['rm','-f',containerName],{stdio:'pipe'});}catch{}
    }
    fs.rmSync(compiledDir,{recursive:true,force:true});
    fs.rmSync(workDir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exit(1);});
