import {randomUUID} from 'node:crypto';
import {AuthError} from './auth-error';
import {convertValue} from './column-conversion-values';
import type {ConversionReport} from './column-conversion';
import {IDENT,normalizeMaxLength,SQLTYPE,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {normalizeDecimalOptions} from './decimal-format';
import {applicationEq as eq} from './system-application-access';
import {updateSystemTable} from './system-builder-metadata';
import {systemManagedTableColumns,type ManagedRuntimeContext} from './system-managed-runtime';

export type RefMatchMode='id'|'key';

export async function buildSystemRefResolver(
  session:DatabaseSession,
  appId:string,
  refTable:string,
  refMatch:RefMatchMode='id',
):Promise<(value:unknown)=>number>{
  const {columns:refCols}=await systemManagedTableColumns(session,appId,refTable);
  const keyCol=refMatch==='key'?refCols.find(c=>c.is_key&&!c.is_virtual):undefined;
  if(refMatch==='key'&&!keyCol){
    throw new AuthError(`ตารางอ้างอิง "${refTable}" ยังไม่ได้ตั้งคอลัมน์ Key กรุณาเลือกจับคู่ด้วย id หรือตั้ง Key ก่อน`,400);
  }
  const byId=new Set<number>();
  const byKey=new Map<string,number|'DUP'>();
  let after:string|undefined;
  for(;;){
    const {rows}=await session.execute({
      kind:'select',
      table:'t_'+refTable,
      columns:keyCol?['id',keyCol.name]:['id'],
      textColumns:['id'],
      order:[{column:'id'}],
      filters:after===undefined?undefined:[{column:'id',operator:'gt',value:after}],
      limit:500,
    });
    for(const r of rows){
      const id=Number(r.id);
      if(!Number.isSafeInteger(id)||id<1)continue;
      byId.add(id);
      if(keyCol){
        const rawKey=r[keyCol.name];
        if(rawKey!=null&&String(rawKey).trim()!==''){
          const k=String(rawKey).trim();
          byKey.set(k,byKey.has(k)?'DUP':id);
        }
      }
    }
    if(rows.length<500)break;
    after=String(rows[rows.length-1].id);
  }
  if(refMatch==='key'){
    return (value:unknown)=>{
      const k=String(value??'').trim();
      const matched=byKey.get(k);
      if(matched===undefined)throw new Error(`ไม่พบค่า Key "${k}" ในตาราง ${refTable}`);
      if(matched==='DUP')throw new Error(`พบค่า Key "${k}" ซ้ำกันในตาราง ${refTable}`);
      return matched;
    };
  }
  return (value:unknown)=>{
    const n=Number(value);
    if(!Number.isSafeInteger(n)||n<1||!byId.has(n))throw new Error(`ไม่พบรหัสแถว id=${String(value??'')} ในตาราง ${refTable}`);
    return n;
  };
}

export function managedStorageTypeOf(type:string):'text'|'real'|'integer'|'bigint'{
  const native=SQLTYPE[type];
  return native==='REAL'?'real':native==='INTEGER'?(['ref','user'].includes(type)?'bigint':'integer'):'text';
}

const localTypes=new Set<Column['type']>([
  'text','longtext','number','decimal','price','percent','rating','yesno','enum','enumlist','list',
  'date','datetime','time','phone','email','url','duration','color','latlong',
]);
const copySourceTypes=new Set<Column['type']>([...localTypes,'ref','user']);
const BATCH_SIZE=200;

export function planSystemColumnCopy(columns:Column[],source:Column,input:Partial<Column>&{type:Column['type']}){
  const name=typeof input.name==='string'?input.name.trim():'';
  const label=typeof input.label==='string'?input.label.trim():'';
  if(!IDENT.test(name)||name==='id'||!label||label.length>120)throw new AuthError('กรุณาระบุชื่อในระบบและชื่อที่แสดงของคอลัมน์ใหม่ให้ถูกต้อง');
  const choices=typeof input.options==='string'?[...new Set(input.options.split(',').map(option=>option.trim()).filter(Boolean))].join(','):'';
  const target:Column={
    name,label,type:input.type,required:0,show_if:source.show_if,editable_if:source.editable_if,is_editable:source.is_editable,
    options:['enum','enumlist'].includes(input.type)?choices:['decimal','price','percent'].includes(input.type)?normalizeDecimalOptions(input.options):'',
    max_length:normalizeMaxLength(input.type,['text','longtext'].includes(input.type)?input.max_length??0:0),
  };
  let issue='';
  const targetRefTable=['ref','list','enum','enumlist'].includes(input.type)&&typeof input.ref_table==='string'?input.ref_table.trim():'';
  if(!copySourceTypes.has(source.type)||!localTypes.has(target.type)||(source.type!=='ref'&&source.ref_table)||targetRefTable||source.auto_number){
    issue='รองรับการคัดลอกไปยังชนิดที่ไม่มีตารางอ้างอิง และคอลัมน์ต้นทางที่ไม่มีเลขรันอัตโนมัติ';
  }else if(columns.length>=100||columns.some(column=>column.name===name)){
    issue='ชื่อคอลัมน์ใหม่ซ้ำหรือมีครบ 100 คอลัมน์แล้ว';
  }else if(target.type==='enumlist'&&!choices){
    issue='กรุณาระบุตัวเลือกของ EnumList';
  }else if((input.default_expr||'')!==(source.default_expr||'')||(input.valid_if||'')!==(source.valid_if||'')){
    // The old dialog sends the source formulas by default. A copy keeps values
    // and access conditions; explicit new formulas need the column editor.
    if(input.default_expr||input.valid_if)issue='ตั้งสูตรของคอลัมน์ใหม่หลังคัดลอกข้อมูลเสร็จ';
  }
  return {target,issue};
}

function shown(value:unknown){
  const text=typeof value==='string'?value:JSON.stringify(value)??'ว่าง';
  return text.length>180?text.slice(0,180)+'…':text;
}

async function scanColumnConversion(session:DatabaseSession,table:string,source:Column,target:Column,mode:'copy'|'replace',writeColumn?:string,resolveRef?:(value:unknown)=>number){
  const report:ConversionReport={allowed:true,total:0,converted:0,failed:0,samples:[],issues:[],warnings:[],source,target,mode};
  const write=!!writeColumn;
  const storage=managedStorageTypeOf(target.type);
  const updateType: 'text'|'integer'|'real' = storage==='text'?'text':storage==='real'?'real':'integer';
  let after:string|undefined;
  for(;;){
    const {rows}=await session.execute({
      kind:'select',table:'t_'+table,columns:['id',source.name],
      textColumns:['id',...(['ref','user'].includes(source.type)?[source.name]:[])],
      order:[{column:'id'}],
      filters:after===undefined?undefined:[{column:'id',operator:'gt',value:after}],limit:BATCH_SIZE,
    });
    const updates:{id:string;value:string|number}[]=[];
    for(const row of rows){
      const id=String(row.id),raw=row[source.name];
      report.total++;
      try{
        const converted=convertValue(source,target,raw,resolveRef);
        report.converted++;
        if(write&&converted!==null)updates.push({id,value:Array.isArray(converted)?JSON.stringify(converted):typeof converted==='boolean'?Number(converted):converted});
        if(!write&&raw!=null&&report.samples.length<10&&Number.isSafeInteger(Number(id)))report.samples.push({id:Number(id),before:shown(raw),after:shown(converted)});
      }catch(error){
        const message=(error as Error).message;
        if(write)throw new AuthError(message,409);
        report.failed++;
        if(report.issues.length<20)report.issues.push({table,...(Number.isSafeInteger(Number(id))?{id:Number(id)}:{}),before:shown(raw),message});
      }
    }
    if(write&&updates.length)await session.execute({kind:'updateColumnValues',table:'t_'+table,column:writeColumn!,type:updateType,rows:updates});
    if(rows.length<BATCH_SIZE)break;
    after=String(rows[rows.length-1].id);
  }
  report.allowed=report.failed===0;
  return report;
}

export function inspectSystemColumnCopy(session:DatabaseSession,table:string,source:Column,target:Column){
  return scanColumnConversion(session,table,source,target,'copy');
}

export async function applySystemColumnCopy(session:DatabaseSession,context:ManagedRuntimeContext,table:string,source:Column,target:Column){
  await updateSystemTable(session,context,table,{op:'add_column',column:target});
  return (await scanColumnConversion(session,table,source,target,'copy',target.name)).total;
}

export async function inspectSystemColumnReplace(session:DatabaseSession,appId:string,table:string,source:Column,target:Column,refMatch:RefMatchMode='id'){
  const resolveRef=target.type==='ref'&&target.ref_table?await buildSystemRefResolver(session,appId,target.ref_table,refMatch):undefined;
  return scanColumnConversion(session,table,source,target,'replace',undefined,resolveRef);
}

export async function applySystemColumnReplace(session:DatabaseSession,appId:string,table:string,source:Column,target:Column,refMatch:RefMatchMode='id'){
  const prevStorage=managedStorageTypeOf(source.type);
  const nextStorage=managedStorageTypeOf(target.type);
  const prevRef=source.type==='ref'&&source.ref_table?'t_'+source.ref_table:undefined;
  const nextRef=target.type==='ref'&&target.ref_table?'t_'+target.ref_table:undefined;
  const storageChanged=prevStorage!==nextStorage||prevRef!==nextRef;
  const isTextLongtext=['text','longtext'].includes(source.type)&&['text','longtext'].includes(target.type)
    &&!source.auto_number&&(target.max_length??0)===(source.max_length??0);
  const resolveRef=target.type==='ref'&&target.ref_table?await buildSystemRefResolver(session,appId,target.ref_table,refMatch):undefined;

  let rowCount=0;
  if(isTextLongtext){
    rowCount=Number((await session.execute({kind:'countRows',table:'t_'+table})).rows[0]?.count??0);
  }else if(storageChanged){
    const tmpCol='__conv_tmp_'+randomUUID().replace(/-/g,'').slice(0,12);
    await session.execute({kind:'addColumn',table:'t_'+table,column:{name:tmpCol,type:nextStorage,nullable:true}});
    rowCount=(await scanColumnConversion(session,table,source,target,'replace',tmpCol,resolveRef)).total;
    await session.execute({
      kind:'replaceColumnStorage',
      table:'t_'+table,
      column:source.name,
      temporary:tmpCol,
      type:nextStorage,
      ...(prevRef?{previousRef:prevRef}:{}),
      ...(nextRef?{nextRef}:{}),
    });
  }else{
    rowCount=(await scanColumnConversion(session,table,source,target,'replace',source.name,resolveRef)).total;
  }

  const colTableFields=new Set((await session.execute({kind:'columnNames',table:'_columns'})).rows.map(r=>String(r.name)));
  const updateValues:Record<string,string|number|null>={type:target.type};
  if(!isTextLongtext){
    if(colTableFields.has('options'))updateValues.options=target.options??'';
    if(colTableFields.has('ref_table'))updateValues.ref_table=target.ref_table??null;
    if(colTableFields.has('max_length'))updateValues.max_length=target.max_length??0;
    if(target.type!=='text'&&colTableFields.has('auto_number_json'))updateValues.auto_number_json=null;
    if(target.type!=='ref'){
      if(colTableFields.has('is_part_of'))updateValues.is_part_of=0;
      if(colTableFields.has('ref_delete_cascade'))updateValues.ref_delete_cascade=0;
      if(colTableFields.has('ref_allow_add'))updateValues.ref_allow_add=0;
    }
  }
  await session.execute({kind:'update',table:'_columns',values:updateValues,filters:[eq('table_name',table),eq('name',source.name)]});
  return {rows:rowCount,metadata_only:isTextLongtext||(!storageChanged&&rowCount===0)};
}
