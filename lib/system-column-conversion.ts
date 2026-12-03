import {AuthError} from './auth-error';
import {convertValue} from './column-conversion-values';
import type {ConversionReport} from './column-conversion';
import {IDENT,normalizeMaxLength,SQLTYPE,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {normalizeDecimalOptions} from './decimal-format';
import {updateSystemTable} from './system-builder-metadata';
import type {ManagedRuntimeContext} from './system-managed-runtime';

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
  if(!copySourceTypes.has(source.type)||!localTypes.has(target.type)||(source.type!=='ref'&&source.ref_table)||input.ref_table||source.auto_number){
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

async function scanColumnCopy(session:DatabaseSession,table:string,source:Column,target:Column,write:boolean){
  const report:ConversionReport={allowed:true,total:0,converted:0,failed:0,samples:[],issues:[],warnings:[],source,target,mode:'copy'};
  const type=SQLTYPE[target.type]==='TEXT'?'text':SQLTYPE[target.type]==='INTEGER'?'integer':'real';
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
        const converted=convertValue(source,target,raw);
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
    if(updates.length)await session.execute({kind:'updateColumnValues',table:'t_'+table,column:target.name,type,rows:updates});
    if(rows.length<BATCH_SIZE)break;
    after=String(rows[rows.length-1].id);
  }
  report.allowed=report.failed===0;
  return report;
}

export function inspectSystemColumnCopy(session:DatabaseSession,table:string,source:Column,target:Column){
  return scanColumnCopy(session,table,source,target,false);
}

export async function applySystemColumnCopy(session:DatabaseSession,context:ManagedRuntimeContext,table:string,source:Column,target:Column){
  await updateSystemTable(session,context,table,{op:'add_column',column:target});
  return (await scanColumnCopy(session,table,source,target,true)).total;
}
