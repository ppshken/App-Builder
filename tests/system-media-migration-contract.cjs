const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const Sqlite=require('better-sqlite3');
const {initializeSystemFoundation}=require('../.test-build/system-foundation-startup');
const {findSystemMedia}=require('../.test-build/system-media-store');
const {migrateMedia}=require('../scripts/migrate-media-to-postgres.cjs');

module.exports=async database=>{
  await initializeSystemFoundation(database);
  const root=fs.mkdtempSync(join(tmpdir(),'builder-media-test-'));
  const sqlitePath=join(root,'media.db'),mediaDir=join(root,'legacy');
  const imageId=randomUUID(),fileId=randomUUID();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0XQAAAAASUVORK5CYII=','base64');
  const bytes=Buffer.from('synthetic file');
  try{
    const raw=new Sqlite(sqlitePath);
    try{
      raw.exec('CREATE TABLE _images(id TEXT PRIMARY KEY,mime TEXT,data BLOB); CREATE TABLE _media_catalog(kind TEXT,id TEXT,app_id TEXT,user_id INTEGER,created_at INTEGER,folder TEXT,original_name TEXT)');
      raw.prepare('INSERT INTO _images VALUES(?,?,?)').run(imageId,'image/png',png);
      raw.prepare('INSERT INTO _media_catalog VALUES(?,?,?,?,?,?,?)').run('image',imageId,'default',2,1700000000000,'inspections/1','camera.png');
    }finally{raw.close();}
    fs.mkdirSync(join(mediaDir,'images'),{recursive:true});
    fs.writeFileSync(join(mediaDir,'images',imageId+'.bin'),png);
    fs.writeFileSync(join(mediaDir,'images',imageId+'.meta.json'),JSON.stringify({name:'copy.png',mime:'image/png'}));
    fs.writeFileSync(join(mediaDir,fileId+'.bin'),bytes);
    fs.writeFileSync(join(mediaDir,fileId+'.meta.json'),JSON.stringify({name:'note.txt',mime:'text/plain',app_id:'default'}));

    const run=mode=>migrateMedia({database,sqlitePath,mediaDir,mode});
    assert.deepEqual(await run('dry-run'),{mode:'dry-run',source:2,matched:0,missing:2,conflicts:0,inserted:0,ok:true});
    assert.equal(await findSystemMedia(database,'image',imageId),null);
    assert.equal((await run('verify')).ok,false);
    assert.equal((await run('execute')).inserted,2);
    const photo=await findSystemMedia(database,'image',imageId);
    assert.deepEqual(photo.data,png);
    assert.equal(photo.folder,'inspections/1');
    assert.equal(photo.name,'camera.png');
    assert.deepEqual((await findSystemMedia(database,'file',fileId)).data,bytes);
    assert.equal((await run('verify')).matched,2);
    assert.equal((await run('execute')).inserted,0);

    fs.writeFileSync(join(mediaDir,fileId+'.bin'),'different bytes');
    const fresh=randomUUID();
    fs.writeFileSync(join(mediaDir,fresh+'.bin'),'new file');
    fs.writeFileSync(join(mediaDir,fresh+'.meta.json'),JSON.stringify({name:'new.txt'}));
    const collision=await run('execute');
    assert.equal(collision.ok,false);
    assert.equal(collision.conflicts,1);
    assert.equal(await findSystemMedia(database,'file',fresh),null);
    assert.deepEqual((await findSystemMedia(database,'file',fileId)).data,bytes);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
};
