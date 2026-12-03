// อ่านเฉพาะ schema ที่สร้างใหม่ในหน่วยความจำ ไม่เปิด data.db ของผู้ใช้
const fs=require('node:fs'),path=require('node:path'),Database=require('better-sqlite3');
const root=path.join(__dirname,'..');
const {initializeDatabase}=require(path.join(root,'.test-build/schema.js'));
const {APPLICATION_CONFIG_TABLES}=require(path.join(root,'.test-build/application-context.js'));
const database=new Database(':memory:');
const tables=['_applications','_tables','_columns','_slices','_views','_actions','_app_settings','_application_datasets','_application_roles','_application_local_roles','_application_members','_application_role_tables','_application_role_actions','_application_role_rows','_builder_security','_application_builders','_role_tables','_role_actions','_role_row_rules'];
tables.push('_audit_log','_release_data_versions');
for(const table of APPLICATION_CONFIG_TABLES)if(!tables.includes(table))tables.push(table);
const expectedChecks={_app_settings:1,_application_local_roles:1,_application_members:2,_application_role_rows:1,_builder_security:2};
function defaultValue(raw){if(raw==null)return undefined;if(/^'(?:[^']|'')*'$/.test(raw))return raw.slice(1,-1).replaceAll("''","'");if(/^-?\d+(?:\.\d+)?$/.test(raw))return Number(raw);throw new Error('Unsupported metadata default');}
try{
 initializeDatabase(database,':memory:');
 const commands=[],signatures=[];
 for(const table of tables){
  const sql=database.prepare('SELECT sql FROM sqlite_master WHERE type=? AND name=?').get('table',table).sql;
  if((sql.match(/\bCHECK\s*\(/gi)||[]).length!==(expectedChecks[table]??0))throw new Error('Unreviewed metadata CHECK constraint: '+table);
  const source=database.pragma('table_info('+table+')');
  const columns=source.map(column=>{
   const types={TEXT:'text',INTEGER:'integer',REAL:'real'};if(!types[column.type])throw new Error('Unsupported metadata type');
   const type=column.type==='INTEGER'&&(column.name.endsWith('_at')||column.name.endsWith('_id')||column.name==='owner'||column.name==='revision')?'bigint':types[column.type];
   const result={name:column.name,type};
   if(!column.notnull&&!column.pk)result.nullable=true;
   if(column.pk&&column.type==='INTEGER'&&/AUTOINCREMENT/i.test(sql))result.identity=true;
   const value=defaultValue(column.dflt_value);if(value!==undefined)result.default=value;
   if(table==='_app_settings'&&column.name==='id'||table==='_builder_security'&&column.name==='id')result.allowedValues=[1];
   if(table==='_builder_security'&&column.name==='separated'||table==='_application_members'&&column.name==='can_use'||table==='_application_local_roles'&&column.name==='auto_grant')result.allowedValues=[0,1];
   if(table==='_application_role_rows'&&column.name==='operation')result.allowedValues=['read','create','update','delete'];
   return result;
  });
  const groups=new Map();for(const key of database.pragma('foreign_key_list('+table+')')){if(key.on_update!=='NO ACTION'||!['NO ACTION','RESTRICT','CASCADE'].includes(key.on_delete))throw new Error('Unreviewed metadata foreign key');const group=groups.get(key.id)||[];group.push(key);groups.set(key.id,group);}
  const foreignKeys=[...groups.values()].map(group=>{group.sort((a,b)=>a.seq-b.seq);return {columns:group.map(key=>key.from),table:group[0].table,referencedColumns:group.map(key=>key.to),onDelete:group[0].on_delete};});
  const command={kind:'createTable',table,columns,primaryKey:source.filter(column=>column.pk).sort((a,b)=>a.pk-b.pk).map(column=>column.name),foreignKeys};
  if(table==='_application_members')command.requiresNonNull=[{whenColumn:'can_use',equals:1,column:'role_name'}];
  commands.push(command);
  const indexes=database.pragma('index_list('+table+')').filter(index=>index.origin!=='pk').sort((a,b)=>a.name.localeCompare(b.name));
  for(const [index,indexInfo] of indexes.entries()){
   if(indexInfo.partial)throw new Error('Unreviewed partial metadata index');
   const fields=database.pragma('index_xinfo('+indexInfo.name+')').filter(field=>field.key);
   if(fields.some(field=>!field.name||field.desc||!['BINARY','NOCASE'].includes(field.coll)))throw new Error('Unreviewed expression metadata index');
   commands.push({kind:'createIndex',table,name:'_md'+index+'_'+table,columns:fields.map(field=>field.name),unique:!!indexInfo.unique,caseInsensitiveColumns:fields.filter(field=>field.coll==='NOCASE').map(field=>field.name)});
  }
  signatures.push({table,sql});
 }
 const content=JSON.stringify({commands,signatures},null,2)+'\n',target=path.join(root,'lib/system-metadata-snapshot.json');
 if(process.argv.includes('--write'))fs.writeFileSync(target,content,'utf8');
 else if(!fs.existsSync(target)||fs.readFileSync(target,'utf8')!==content)throw new Error('System metadata snapshot differs from the canonical SQLite schema');
 console.log('PASS: canonical metadata snapshot ('+tables.length+' tables)');
}finally{database.close();}
