// สำรวจเฉพาะ source code ไม่เปิดฐานข้อมูล และไม่พิมพ์ข้อความใน source ที่อาจมีข้อมูลอ่อนไหว
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const patterns={
 driver:/better-sqlite3/,
 synchronousStatement:/\.prepare\(/,
 sqliteDialect:/sqlite_master|sqlite_sequence|INSERT OR IGNORE|AUTOINCREMENT|COLLATE NOCASE/,
 pragma:/\.pragma\(|\bPRAGMA\b/,
 fileSnapshot:/VACUUM INTO|ATTACH DATABASE|\.backup\(/,
 identity:/lastInsertRowid/,
 transaction:/\.transaction\(/,
};
const files=[];
function scan(folder){for(const item of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,item.name);if(item.isDirectory())scan(file);else if(/\.tsx?$/.test(item.name))files.push(file);}}
for(const directory of ['lib','app/api'])scan(path.join(root,directory));
const findings=files.sort().flatMap(file=>{
 const lines=fs.readFileSync(file,'utf8').split(/\r?\n/), categories={};
 for(const [name,pattern] of Object.entries(patterns)){
  const hits=[];lines.forEach((line,index)=>{if(pattern.test(line))hits.push(index+1);});
  if(hits.length)categories[name]=hits;
 }
 return Object.keys(categories).length?[{file:path.relative(root,file).replaceAll('\\','/'),categories}]:[];
});
console.log(JSON.stringify({scannedFiles:files.length,affectedFiles:findings.length,categories:Object.fromEntries(Object.keys(patterns).map(name=>[name,findings.filter(file=>file.categories[name]).length])),findings},null,2));
