import {databaseTrimSql} from './database-whitespace';
/** Internal database contract. Never accept these objects directly from an HTTP request. */
export type DatabaseProvider = 'sqlite' | 'postgresql';
export type DatabaseValue = string | number | bigint | boolean | null | Uint8Array;
export type DatabaseFilter =
  | {column: string; operator: 'eq' | 'asciiEq' | 'asciiContains' | 'ne' | 'neOrNull' | 'isEmpty' | 'isNotEmpty' | 'lt' | 'lte' | 'gt' | 'gte'; value: DatabaseValue}
  | {column: string; operator: 'in'; values: DatabaseValue[]};
export type DatabaseSchemaCommand =
  | {kind:'createTable';table:string;columns:{name:string;type:'text'|'integer'|'bigint'|'real'|'binary';nullable?:boolean;identity?:boolean;default?:string|number;allowedValues?:(string|number)[]}[];primaryKey:string[];unique?:string[][];foreignKeys?:{columns:string[];table:string;referencedColumns:string[];onDelete:'CASCADE'|'RESTRICT'|'NO ACTION'}[];requiresNonNull?:{whenColumn:string;equals:number;column:string}[]}
  | {kind:'createIndex';table:string;name:string;columns:string[];unique?:boolean;asciiCaseInsensitive?:boolean;caseInsensitiveColumns?:string[];nonEmptyColumn?:string;nonBlankColumn?:string};
export type DatabaseQuery =
  | DatabaseSchemaCommand
  | {kind:'addColumn';table:string;column:{name:string;type:'text'|'integer'|'bigint'|'real';nullable?:boolean;default?:string|number;refTable?:string}}
  | {kind:'renameColumn';table:string;from:string;to:string}
  | {kind:'renameManagedTable';table:string;to:string}
  | {kind:'replaceColumnStorage';table:string;column:string;temporary:string;type:'text'|'real'|'integer'|'bigint';previousRef?:string;nextRef?:string}
  | {kind:'managedCustomTriggers';table:string}
  | {kind:'dropColumn';table:string;column:string}
  | {kind:'dropTable';table:string}
  | {kind:'migrationLock'}
  | {kind:'authAttemptLock'}
  | {kind:'installSystemHooks'}
  | {kind:'releaseRevisionState';tables:string[]}
  | {kind:'releaseWriteFence'}
  | {kind:'lockManagedListSources';tables:string[]}
  | {kind:'listReferenceCheck';table:string;column:string;ids:number[];excludedRowIds:number[]}
  | {kind:'dropApplicationConfig';appId:string}
  | {kind:'assertEmptySchema'}
  | {kind:'createManagedSchema';tables:Extract<DatabaseSchemaCommand,{kind:'createTable'}>[];indexes:Extract<DatabaseSchemaCommand,{kind:'createIndex'}>[]}
  | {kind:'managedImportMode';tables:Extract<DatabaseSchemaCommand,{kind:'createTable'}>[];enabled:boolean}
  | {kind:'columnNames';table:string}
  | {kind:'identityState';table:string;column:string}
  | {kind:'setIdentityFloor';table:string;column:string;floor:string}
  | {kind:'tableExists';table:string}
  | {kind:'pgServerStats'}
  | {kind:'pgTableStats'}
  | {kind:'pgMediaSummary'}
  | {kind:'countRows';table:string;filters?:DatabaseFilter[];anyOf?:DatabaseFilter[][]}
  | {kind:'aggregate';table:string;fn:'COUNT'|'SUM'|'MAX'|'MIN';column?:string;filters?:DatabaseFilter[];anyOf?:DatabaseFilter[][]}
  | {kind: 'select'; table: string; columns: string[]; textColumns?:string[]; filters?: DatabaseFilter[]; anyOf?: DatabaseFilter[][]; order?: {column: string; descending?: boolean}[]; limit: number; offset?: number; lock?:'update'}
  | {kind: 'insert'; table: string; values: Record<string, DatabaseValue>; returning?:string[]}
  | {kind:'insertMany';table:string;columns:string[];rows:DatabaseValue[][]}
  | {kind:'updateColumnValues';table:string;column:string;type:'text'|'real'|'integer';rows:{id:string;value:string|number}[]}
  | {kind: 'update'; table: string; values: Record<string, DatabaseValue>; filters: DatabaseFilter[]}
  | {kind: 'delete'; table: string; filters: DatabaseFilter[]};
export type DatabaseResult = {rows: Record<string, unknown>[]; affected: number};
export interface DatabaseSession {
  execute(query: DatabaseQuery): Promise<DatabaseResult>;
  rehearse?<T>(operation:()=>Promise<T>):Promise<T>;
}
export interface UniversalDatabase extends DatabaseSession {
  readonly provider: DatabaseProvider;
  transaction<T>(operation: (session: DatabaseSession) => Promise<T>, options?:{readSnapshot:true}): Promise<T>;
  close(): Promise<void>;
}
export function databaseIdentifier(value: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value) || value.length > 63) throw new Error('Invalid database identifier');
  return '"' + value + '"';
}
export function managedListSourceTables(tables:string[]){
  if(!tables.length||tables.length>200||tables.some(table=>!/^t_[a-z][a-z0-9_]{0,40}$/.test(table)))throw new Error('Invalid managed List source tables');
  return [...new Set(tables)].sort();
}
const asciiFoldSql=(identifier:string)=>`translate(${identifier}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`;
export function compileDatabaseQuery(provider: DatabaseProvider, query: DatabaseQuery, schema?: string) {
  if(query.kind==='managedCustomTriggers'||query.kind==='renameManagedTable'||query.kind==='replaceColumnStorage'||query.kind==='dropApplicationConfig'||query.kind==='authAttemptLock'||query.kind==='installSystemHooks'||query.kind==='releaseRevisionState'||query.kind==='releaseWriteFence'||query.kind==='lockManagedListSources'||query.kind==='assertEmptySchema'||query.kind==='identityState'||query.kind==='setIdentityFloor'||query.kind==='createManagedSchema'||query.kind==='managedImportMode')throw new Error('System operation requires adapter execution');
  if(query.kind==='columnNames'){
    databaseIdentifier(query.table);
    return provider==='postgresql'?{text:`SELECT a.attname AS name FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,values:[schema??'public',query.table] as DatabaseValue[]}:{text:`SELECT name FROM pragma_table_info(?) ORDER BY cid`,values:[query.table] as DatabaseValue[]};
  }
  if(query.kind==='tableExists'){
    databaseIdentifier(query.table);
    return provider==='postgresql'?{text:"SELECT COUNT(*) AS count FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p','v','m')",values:[schema??'public',query.table] as DatabaseValue[]}:{text:`SELECT COUNT(*) AS count FROM ${schema?databaseIdentifier(schema)+'.':''}sqlite_master WHERE name=? AND type IN ('table','view')`,values:[query.table] as DatabaseValue[]};
  }
  if(query.kind==='migrationLock') return {text:provider==='postgresql'?"SELECT pg_catalog.pg_advisory_xact_lock(182632718, 1)":'SELECT 1',values:[] as DatabaseValue[]};
  if(query.kind==='pgServerStats'){
    if(provider!=='postgresql')return {text:'SELECT 1 WHERE 1=0',values:[] as DatabaseValue[]};
    return {text:`SELECT
      current_setting('server_version') AS version,
      current_database() AS db_name,
      pg_encoding_to_char(d.encoding) AS encoding,
      d.datcollate AS collation,
      pg_database_size(current_database())::bigint AS db_size_bytes,
      current_setting('shared_buffers') AS shared_buffers,
      current_setting('effective_cache_size') AS effective_cache_size,
      current_setting('work_mem') AS work_mem,
      current_setting('maintenance_work_mem') AS maintenance_work_mem,
      current_setting('random_page_cost') AS random_page_cost,
      current_setting('max_connections')::int AS max_connections,
      current_setting('log_min_duration_statement') AS log_min_duration_statement,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND state='active') AS active_conns,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND state='idle') AS idle_conns,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database()) AS total_conns,
      CASE WHEN (s.blks_hit + s.blks_read) > 0 THEN ROUND((s.blks_hit::numeric / (s.blks_hit + s.blks_read)) * 100, 2) ELSE 100 END AS cache_hit_pct,
      s.xact_commit::bigint AS xact_commit,
      s.xact_rollback::bigint AS xact_rollback,
      s.deadlocks::bigint AS deadlocks,
      s.temp_bytes::bigint AS temp_bytes,
      EXTRACT(EPOCH FROM (now() - pg_postmaster_start_time()))::bigint AS pg_uptime_seconds,
      (SELECT count(*)::int FROM pg_indexes WHERE schemaname=$1) AS total_indexes
    FROM pg_database d
    JOIN pg_stat_database s ON s.datname = d.datname
    WHERE d.datname = current_database()`,values:[schema??'public'] as DatabaseValue[]};
  }
  if(query.kind==='pgTableStats'){
    if(provider!=='postgresql')return {text:'SELECT 1 WHERE 1=0',values:[] as DatabaseValue[]};
    return {text:`SELECT
      c.relname AS table_name,
      pg_table_size(c.oid)::bigint AS data_bytes,
      pg_indexes_size(c.oid)::bigint AS index_bytes,
      pg_total_relation_size(c.oid)::bigint AS total_bytes,
      COALESCE(s.n_live_tup, 0)::bigint AS live_tuples,
      COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples,
      COALESCE(s.seq_scan, 0)::bigint AS seq_scan,
      COALESCE(s.idx_scan, 0)::bigint AS idx_scan,
      (SELECT count(*)::int FROM pg_index i WHERE i.indrelid = c.oid) AS index_count
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = $1 AND c.relkind IN ('r','p')`,values:[schema??'public'] as DatabaseValue[]};
  }
  if(query.kind==='pgMediaSummary'){
    if(provider!=='postgresql')return {text:'SELECT 1 WHERE 1=0',values:[] as DatabaseValue[]};
    return {text:`SELECT
      COALESCE(storage_backend, 'db') AS storage_backend,
      kind,
      count(*)::int AS cnt,
      COALESCE(sum(size), 0)::bigint AS logical_bytes,
      COALESCE(sum(octet_length(data)), 0)::bigint AS pg_bytes
    FROM "_system_media"
    GROUP BY COALESCE(storage_backend, 'db'), kind`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='createTable') {
    if(!query.columns.length||!query.primaryKey.length||new Set(query.columns.map(column=>column.name)).size!==query.columns.length||new Set(query.primaryKey).size!==query.primaryKey.length)throw new Error('Invalid table definition');
    const definitions=query.columns.map(column=>{
      const types={text:'TEXT',integer:'INTEGER',bigint:provider==='postgresql'?'BIGINT':'INTEGER',real:provider==='postgresql'?'DOUBLE PRECISION':'REAL',binary:provider==='postgresql'?'BYTEA':'BLOB'};
      if(!Object.hasOwn(types,column.type))throw new Error('Unsupported column type');
      if(column.identity&&(column.type!=='integer'||query.primaryKey.length!==1||query.primaryKey[0]!==column.name))throw new Error('Identity requires a single integer primary key');
      const identity=column.identity?(provider==='postgresql'?' GENERATED BY DEFAULT AS IDENTITY':' PRIMARY KEY AUTOINCREMENT'):'';
      const type=column.identity&&provider==='postgresql'?'BIGINT':types[column.type];
      let definition=databaseIdentifier(column.name)+' '+type+identity+(column.nullable?'':' NOT NULL');
      if(column.default!==undefined){
        if(column.identity||typeof column.default==='number'&&!Number.isSafeInteger(column.default))throw new Error('Invalid column default');
        definition+=' DEFAULT '+(typeof column.default==='string'?"'"+column.default.replace(/'/g,"''")+"'":column.default);
      }
      if(column.allowedValues){if(!column.allowedValues.length||column.allowedValues.some(value=>typeof value!=='string'&&!Number.isSafeInteger(value)))throw new Error('Invalid column check');definition+=' CHECK ('+databaseIdentifier(column.name)+' IN ('+column.allowedValues.map(value=>typeof value==='string'?"'"+value.replace(/'/g,"''")+"'":value).join(',')+'))';}
      return definition;
    });
    for(const name of query.primaryKey){const column=query.columns.find(column=>column.name===name);if(!column)throw new Error('Unknown primary key column');if(column.nullable)throw new Error('Primary key cannot be nullable');}
    if(provider!=='sqlite'||!query.columns.some(column=>column.identity))definitions.push('PRIMARY KEY ('+query.primaryKey.map(databaseIdentifier).join(', ')+')');
    const local=(columns:string[])=>{if(!columns.length||columns.some(name=>!query.columns.some(column=>column.name===name)))throw new Error('Unknown constraint column');return columns.map(databaseIdentifier).join(', ');};
    for(const columns of query.unique??[])definitions.push('UNIQUE ('+local(columns)+')');
    for(const key of query.foreignKeys??[]){
      if(key.columns.length!==key.referencedColumns.length||!['CASCADE','RESTRICT','NO ACTION'].includes(key.onDelete))throw new Error('Invalid foreign key');
      const referenced=(schema&&provider==='postgresql'?databaseIdentifier(schema)+'.':'')+databaseIdentifier(key.table);
      definitions.push('FOREIGN KEY ('+local(key.columns)+') REFERENCES '+referenced+' ('+key.referencedColumns.map(databaseIdentifier).join(', ')+') ON DELETE '+key.onDelete);
    }
    for(const check of query.requiresNonNull??[]){local([check.whenColumn,check.column]);if(!Number.isSafeInteger(check.equals))throw new Error('Invalid conditional check');definitions.push('CHECK ('+databaseIdentifier(check.whenColumn)+' <> '+check.equals+' OR '+databaseIdentifier(check.column)+' IS NOT NULL)');}
    const table=(schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.table);
    return {text:`CREATE TABLE IF NOT EXISTS ${table} (${definitions.join(', ')})`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='addColumn'){
    const types={text:'TEXT',integer:'INTEGER',bigint:provider==='postgresql'?'BIGINT':'INTEGER',real:provider==='postgresql'?'DOUBLE PRECISION':'REAL'};
    if(!Object.hasOwn(types,query.column.type))throw new Error('Unsupported column type');
    let definition=databaseIdentifier(query.column.name)+' '+types[query.column.type]+(query.column.nullable===false?' NOT NULL':'');
    if(query.column.default!==undefined){
      if(typeof query.column.default==='number'&&!Number.isSafeInteger(query.column.default))throw new Error('Invalid column default');
      definition+=' DEFAULT '+(typeof query.column.default==='string'?"'"+query.column.default.replace(/'/g,"''")+"'":query.column.default);
    }
    const table=(schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.table);
    if(query.column.refTable){
      const target=(provider==='postgresql'&&schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.column.refTable);
      definition+=' REFERENCES '+target+' ("id")';
    }
    const ifNotExists=provider==='postgresql'?'IF NOT EXISTS ':'';
    return {text:`ALTER TABLE ${table} ADD COLUMN ${ifNotExists}${definition}`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='renameColumn'){
    const table=(schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.table);
    return {text:`ALTER TABLE ${table} RENAME COLUMN ${databaseIdentifier(query.from)} TO ${databaseIdentifier(query.to)}`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='dropColumn'){
    const table=(schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.table);
    return {text:`ALTER TABLE ${table} DROP COLUMN ${databaseIdentifier(query.column)}`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='dropTable'){
    const table=(schema?databaseIdentifier(schema)+'.':'')+databaseIdentifier(query.table);
    return {text:`DROP TABLE IF EXISTS ${table}`,values:[] as DatabaseValue[]};
  }
  if(query.kind==='createIndex'){
    if(!query.columns.length)throw new Error('Empty index');
    if(query.caseInsensitiveColumns?.some(column=>!query.columns.includes(column)))throw new Error('Invalid index collation column');
    const columns=query.columns.map(column=>{const identifier=databaseIdentifier(column);return !(query.asciiCaseInsensitive||query.caseInsensitiveColumns?.includes(column))?identifier:provider==='sqlite'?identifier+' COLLATE NOCASE':asciiFoldSql(identifier);});
    // PostgreSQL indexes inherit the table schema; SQLite qualifies the index instead.
    const prefix=schema?databaseIdentifier(schema)+'.':'';
    const index=(provider==='sqlite'?prefix:'')+databaseIdentifier(query.name);
    const table=(provider==='postgresql'?prefix:'')+databaseIdentifier(query.table);
    if(query.nonEmptyColumn&&query.nonBlankColumn)throw new Error('Ambiguous index predicate');
    const predicate=query.nonBlankColumn?' WHERE '+databaseIdentifier(query.nonBlankColumn)+' IS NOT NULL AND '+databaseTrimSql(provider,databaseIdentifier(query.nonBlankColumn))+"<>''":query.nonEmptyColumn?' WHERE '+databaseIdentifier(query.nonEmptyColumn)+" IS NOT NULL AND "+databaseIdentifier(query.nonEmptyColumn)+" <> ''":'';
    return {text:`CREATE ${query.unique?'UNIQUE ':''}INDEX IF NOT EXISTS ${index} ON ${table} (${columns.join(', ')})${predicate}`,values:[] as DatabaseValue[]};
  }
  const values: DatabaseValue[] = [];
  const bind = (value: DatabaseValue) => {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid database number');
    values.push(provider === 'sqlite' && typeof value === 'boolean' ? Number(value) : value);
    return provider === 'postgresql' ? '$' + values.length : '?';
  };
  const table = (schema ? databaseIdentifier(schema) + '.' : '') + databaseIdentifier(query.table);
  if(query.kind==='listReferenceCheck'){
    const {ids,excludedRowIds}=query;
    if(!ids.length||ids.length>200||excludedRowIds.length>200||
      [...ids,...excludedRowIds].some(id=>!Number.isSafeInteger(id)||id<1))throw new Error('Invalid List reference check');
    managedListSourceTables([query.table]);
    const column='source.'+databaseIdentifier(query.column);
    const json=provider==='sqlite'?column:'CAST('+column+' AS JSON)';
    const invalidArray=provider==='sqlite'
      ?'WHEN json_valid('+json+')<>1 THEN 1 WHEN json_type('+json+")<>'array' THEN 1 "
      :'WHEN json_typeof('+json+")<>'array' THEN 1 ";
    const elements=provider==='sqlite'?'json_each('+json+') AS item':'json_array_elements_text('+json+') AS item(value)';
    const skipped=excludedRowIds.length?'WHEN source."id" IN ('+excludedRowIds.map(bind).join(', ')+') THEN 0 ':'';
    const targets=ids.map(id=>bind(String(id))).join(', ');
    const scalar=provider==='sqlite'?"item.type IN ('integer', 'text') AND ":'';
    const test='CASE '+skipped+'WHEN '+column+' IS NULL THEN 0 '+invalidArray+
      'WHEN EXISTS (SELECT 1 FROM '+elements+' WHERE '+scalar+'CAST(item.value AS TEXT) IN ('+targets+')) THEN 1 ELSE 0 END';
    return {text:'SELECT 1 AS blocked FROM '+table+' AS source WHERE '+test+' = 1 LIMIT 1',values};
  }
  if(query.kind==='insertMany'){
    if(!query.columns.length||new Set(query.columns).size!==query.columns.length||!query.rows.length||query.rows.length>500||query.rows.length*query.columns.length>20000||query.rows.some(row=>row.length!==query.columns.length))throw new Error('Invalid bounded insert batch');
    return {text:`INSERT INTO ${table} (${query.columns.map(databaseIdentifier).join(',')}) VALUES ${query.rows.map(row=>'('+row.map(bind).join(',')+')').join(',')}`,values};
  }
  if(query.kind==='updateColumnValues'){
    const {rows,column,type}=query;
    const types={text:'TEXT',real:provider==='postgresql'?'DOUBLE PRECISION':'REAL',integer:'INTEGER'};
    if(!Object.hasOwn(types,type)||column==='id'||!rows.length||rows.length>200||
      new Set(rows.map(row=>row.id)).size!==rows.length||
      rows.some(row=>!(/^-?\d+$/.test(row.id))||(type==='text'?typeof row.value!=='string':typeof row.value!=='number'||!Number.isFinite(row.value))))throw new Error('Invalid bounded column update');
    const target=databaseIdentifier(column);
    const cases=rows.map(({id,value})=>'WHEN '+bind(id)+' THEN CAST('+bind(value)+' AS '+types[type]+')').join(' ');
    const ids=rows.map(row=>bind(row.id)).join(', ');
    return {text:'UPDATE '+table+' SET '+target+' = CASE "id" '+cases+' END WHERE "id" IN ('+ids+')',values};
  }
  const filters = 'filters' in query ? query.filters ?? [] : [];
  const predicate = (filter:DatabaseFilter) => {
    const column = databaseIdentifier(filter.column);
    if(filter.operator==='in'){
      if(!filter.values.length||filter.values.length>500||filter.values.some(value=>value===null))throw new Error('Invalid IN filter');
      return column+' IN ('+filter.values.map(bind).join(', ')+')';
    }
    if(filter.operator==='asciiEq'){
      if(typeof filter.value!=='string')throw new Error('Case insensitive equality requires text');
      return provider==='sqlite'
        ? column+' COLLATE NOCASE = '+bind(filter.value)
        : asciiFoldSql(column)+' = '+bind(filter.value.replace(/[A-Z]/g,letter=>letter.toLowerCase()));
    }
    if(filter.operator==='asciiContains'){
      if(typeof filter.value!=='string')throw new Error('Case insensitive search requires text');
      const source='CAST('+column+' AS TEXT)';
      const value=bind(filter.value.replace(/[A-Z]/g,letter=>letter.toLowerCase()));
      return provider==='sqlite'
        ? 'instr(lower('+source+'), '+value+') > 0'
        : 'strpos('+asciiFoldSql(source)+', '+value+') > 0';
    }
    if(filter.operator==='isEmpty'){
      if(filter.value==='numeric')return column+' IS NULL';
      if(filter.value==='list')return '('+column+" IS NULL OR "+column+" = '' OR "+column+" = '[]')";
      return '('+column+" IS NULL OR "+column+" = '')";
    }
    if(filter.operator==='isNotEmpty'){
      if(filter.value==='numeric')return column+' IS NOT NULL';
      if(filter.value==='list')return '('+column+" IS NOT NULL AND "+column+" <> '' AND "+column+" <> '[]')";
      return '('+column+" IS NOT NULL AND "+column+" <> '')";
    }
    if(filter.operator==='neOrNull'){
      if(filter.value===null)return column+' IS NOT NULL';
      return '('+column+' IS NULL OR '+column+' <> '+bind(filter.value)+')';
    }
    const operators = {eq:'=',ne:'<>',lt:'<',lte:'<=',gt:'>',gte:'>='};
    if (!Object.hasOwn(operators, filter.operator)) throw new Error('Invalid filter operator');
    if (filter.value === null) {
      if(filter.operator==='eq')return column+' IS NULL';
      if(filter.operator==='ne')return column+' IS NOT NULL';
      throw new Error('Null requires equality or inequality');
    }
    return column + ' ' + operators[filter.operator] + ' ' + bind(filter.value);
  };
  const where=filters.map(predicate);
  if((query.kind==='select'||query.kind==='countRows'||query.kind==='aggregate')&&query.anyOf!==undefined){
    if(!query.anyOf.length||query.anyOf.length>64||query.anyOf.some(group=>!group.length||group.length>16))throw new Error('Invalid alternate filters');
    where.push('('+query.anyOf.map(group=>'('+group.map(predicate).join(' AND ')+')').join(' OR ')+')');
  }
  const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
  if(query.kind==='countRows')return {text:`SELECT COUNT(*) AS count FROM ${table}${clause}`,values};
  if(query.kind==='aggregate'){
    if(!['COUNT','SUM','MAX','MIN'].includes(query.fn))throw new Error('Invalid aggregate function');
    if(query.fn==='COUNT')return {text:`SELECT COUNT(*) AS value FROM ${table}${clause}`,values};
    if(!query.column)throw new Error('Aggregate requires column');
    const col=databaseIdentifier(query.column);
    const expr=query.fn==='SUM'?`COALESCE(SUM(${col}), 0)`:`${query.fn}(${col})`;
    return {text:`SELECT ${expr} AS value FROM ${table}${clause}`,values};
  }
  if (query.kind === 'select') {
    if(query.textColumns?.some(column=>!query.columns.includes(column)))throw new Error('Invalid text projection');
    if (!query.columns.length || !Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 1000 || !Number.isSafeInteger(query.offset ?? 0) || (query.offset ?? 0) < 0) throw new Error('Invalid bounded query');
    const order = (query.order ?? []).map(item => table+'.'+databaseIdentifier(item.column) + (item.descending ? ' DESC' : ' ASC'));
    const columns=query.columns.map(column=>query.textColumns?.includes(column)?'CAST('+databaseIdentifier(column)+' AS TEXT) AS '+databaseIdentifier(column):databaseIdentifier(column));
    const lock=provider==='postgresql'&&query.lock==='update'?' FOR UPDATE':'';
    return {text:`SELECT ${columns.join(', ')} FROM ${table}${clause}${order.length ? ' ORDER BY ' + order.join(', ') : ''} LIMIT ${bind(query.limit)} OFFSET ${bind(query.offset ?? 0)}${lock}`,values};
  }
  if (query.kind === 'delete') {
    if (!filters.length) throw new Error('Unbounded delete prohibited');
    return {text:`DELETE FROM ${table}${clause}`,values};
  }
  const entries = Object.entries(query.values);
  if (!entries.length) throw new Error('Empty database mutation');
  if (query.kind === 'insert') {
    const returning=query.returning?.length?' RETURNING '+query.returning.map(databaseIdentifier).join(', '):'';
    return {text:`INSERT INTO ${table} (${entries.map(([key])=>databaseIdentifier(key)).join(', ')}) VALUES (${entries.map(([,value])=>bind(value)).join(', ')})${returning}`, values};
  }
  if (!filters.length) throw new Error('Unbounded update prohibited');
  // Filters are bound first; numbered PostgreSQL parameters need not follow textual order.
  const assignments=entries.map(([key,value])=>databaseIdentifier(key)+' = '+bind(value));
  if (provider === 'sqlite') {
    // SQLite positional parameters follow textual order, unlike PostgreSQL numbered parameters.
    const filterValues=values.splice(0, values.length - entries.length); values.push(...filterValues);
  }
  return {text:`UPDATE ${table} SET ${assignments.join(', ')}${clause}`,values};
}
