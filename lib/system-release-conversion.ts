import {randomBytes} from 'node:crypto';
import {AuthError} from './auth-error';
import {convertValue} from './column-conversion-values';
import {SQLTYPE,type Column} from './columns';
import type {DatabaseSession} from './database-core';
import {applicationEq as eq} from './system-application-access';
import {assertNoRefFormulaUse,assertUnusedStructure} from './system-release-dependencies';

export type RefIdMapping={from:string;to:string};
type Conversion={type:string;options?:string;refTable?:string;mapping?:RefIdMapping[]};
const textTypes=new Set(['text','longtext','enum']);
const batchSize=200,maxRows=10000;
export function releaseRefId(value:unknown){
  const id=typeof value==='number'&&Number.isSafeInteger(value)?String(value):value;
  if(typeof id!=='string'||!/^[1-9][0-9]{0,18}$/.test(id)||BigInt(id)>9223372036854775807n){
    throw new AuthError('รหัส Ref ต้องเป็นจำนวนเต็มบวกที่เก็บได้',422);
  }
  return id;
}

export async function migrateReleaseColumn(session:DatabaseSession,appId:string,table:string,source:Column,input:Conversion){
  const isRetarget=source.type==='ref'&&input.type==='ref'&&source.ref_table!==input.refTable;
  if(source.is_virtual||source.is_key||source.is_unique||source.auto_number||source.is_part_of||source.ref_delete_cascade){
    throw new AuthError('คอลัมน์ '+source.name+' ใช้การตั้งค่าพิเศษ กรุณาตรวจ Key ความไม่ซ้ำ เลขรัน หรือรายการลูกก่อนเปลี่ยนชนิดหรือ Ref',422);
  }
  if(source.type===input.type&&!isRetarget&&input.options===undefined)throw new AuthError('ชนิดข้อมูลและปลายทางยังเหมือนเดิม',422);
  if(['date','datetime','time','duration'].includes(source.type)&&input.type==='phone'){
    throw new AuthError('ไม่สามารถแปลงข้อมูลวัน/เวลาเป็นเบอร์โทรศัพท์ได้',422);
  }
  if(source.type==='yesno'&&['ref','rating','price','percent'].includes(input.type)){
    throw new AuthError(`ไม่สามารถแปลงค่า ใช่/ไม่ใช่ เป็นชนิด ${input.type} ได้โดยตรง เพื่อป้องกันความหมายของข้อมูลผิดพลาด`,422);
  }
  if(input.type==='user'&&source.type!=='user'){
    throw new AuthError('การเปลี่ยนเป็น User ต้องตรวจจับคู่บัญชีผู้ใช้งานแยกจากรหัส Ref',422);
  }
  if(input.type==='ref'&&!input.refTable)throw new AuthError('กรุณาระบุตารางอ้างอิง',422);
  if(source.ref_table&&source.type!=='ref')throw new AuthError('คอลัมน์ List หรือ Enum ที่อ้างอิงตารางต้องใช้แผนย้ายรายการโดยเฉพาะ',422);
  const textCompatible=textTypes.has(source.type)&&textTypes.has(input.type);
  if(!isRetarget&&!textCompatible){
    if(source.default_expr||source.valid_if)throw new AuthError('กรุณาปรับสูตรค่าเริ่มต้นหรือตรวจค่าของคอลัมน์ '+source.name+' ก่อนแปลงชนิด',422);
    await assertUnusedStructure(session,appId,table,source.name);
  }
  if(source.type==='ref'){
    if(source.default_expr||source.valid_if)throw new AuthError('กรุณาปรับสูตรค่าเริ่มต้นหรือตรวจค่าของ Ref '+source.name+' ก่อนย้ายปลายทาง',422);
    await assertNoRefFormulaUse(session,appId,table,source.name);
  }
  const choices=input.options===undefined?String(source.options??''):[...new Set(input.options.split(',').map(item=>item.trim()).filter(Boolean))].join(',');
  if(['enum','enumlist'].includes(input.type)&&!choices)throw new AuthError('กรุณาระบุตัวเลือกสำหรับ Enum หรือ EnumList',422);
  const options=['enum','enumlist'].includes(input.type)?choices:source.type===input.type?String(source.options??''):'';
  const maxLength=textCompatible&&['text','longtext'].includes(input.type)?Number(source.max_length??0)||undefined:undefined;
  const target:Column={...source,type:input.type,options,ref_table:input.refTable??null,max_length:maxLength};
  const physical='t_'+table,temporary='release_'+randomBytes(8).toString('hex');
  await session.execute({kind:'addColumn',table:physical,column:{name:temporary,type:'text',nullable:true}});
  const count=Number((await session.execute({kind:'countRows',table:physical})).rows[0].count);
  if(count>maxRows)throw new AuthError('แผนแปลงชนิดตรวจข้อมูลได้ไม่เกิน 10,000 แถวต่อตาราง',409);
  const map=input.mapping&&new Map(input.mapping.map(pair=>[pair.from,pair.to]));
  const applied=new Set<string>();
  let after:string|undefined,changed=0;
  for(;;){
    const {rows}=await session.execute({kind:'select',table:physical,columns:['id',source.name],
      textColumns:['id',...(source.type==='ref'?[source.name]:[])],
      filters:after===undefined?undefined:[{column:'id',operator:'gt',value:after}],order:[{column:'id'}],limit:batchSize});
    const writes:{id:string;value:string}[]=[],refs=new Map<string,string>();
    for(const row of rows){
      const id=String(row.id),raw=row[source.name];
      try{
        let value;
        if(input.type==='ref'&&raw!=null&&raw!==''){
          const result=source.type==='ref'?releaseRefId(raw):
            convertValue(source,target,raw,item=>item as number);
          if(result==null){
            if(source.required)throw new Error('ค่าที่ต้องกรอกจะแปลงเป็นค่าว่าง');
            continue;
          }
          const from=releaseRefId(result);
          if(map&&!map.has(from))throw new Error('ยังไม่มีรหัสปลายทางสำหรับรหัสเดิม '+from);
          if(map)applied.add(from);
          value=map?.get(from)??from;
          if(!refs.has(value))refs.set(value,id);
        }else{
          value=convertValue(source,target,raw);
        }
        if(source.required&&(value==null||value===''||Array.isArray(value)&&!value.length)){
          throw new Error('ค่าที่ต้องกรอกจะแปลงเป็นค่าว่าง');
        }
        if(value==null){if(raw!=null)changed++;continue;}
        writes.push({id,value:Array.isArray(value)?JSON.stringify(value):typeof value==='boolean'?String(Number(value)):String(value)});
        if(raw!=null&&String(raw)!==writes[writes.length-1].value)changed++;
      }catch(error){throw new AuthError(table+'.'+source.name+' · รหัสแถว '+id+' · '+(error as Error).message,422);}
    }
    if(refs.size){
      const found=await session.execute({kind:'select',table:'t_'+input.refTable,columns:['id'],textColumns:['id'],
        filters:[{column:'id',operator:'in',values:[...refs.keys()]}],limit:refs.size});
      const ids=new Set(found.rows.map(row=>String(row.id)));
      const missing=[...refs].find(([id])=>!ids.has(id));
      if(missing)throw new AuthError(table+'.'+source.name+' · รหัสแถว '+missing[1]+' · ไม่พบรหัส '+missing[0]+' ในตาราง '+input.refTable,422);
    }
    if(writes.length)await session.execute({kind:'updateColumnValues',table:physical,column:temporary,type:'text',rows:writes});
    if(rows.length<batchSize)break;
    after=String(rows[rows.length-1].id);
  }
  if(map&&applied.size!==map.size)throw new AuthError('มีรหัสต้นทางในรายการจับคู่ที่ไม่พบในข้อมูลปัจจุบัน',422);
  const type=SQLTYPE[input.type]==='TEXT'?'text':SQLTYPE[input.type]==='REAL'?'real':['ref','user'].includes(input.type)?'bigint':'integer';
  await session.execute({kind:'replaceColumnStorage',table:physical,column:source.name,temporary,type,
    previousRef:source.type==='ref'&&source.ref_table?'t_'+source.ref_table:undefined,
    nextRef:input.refTable?'t_'+input.refTable:undefined});
  await session.execute({kind:'update',table:'_columns',
    values:{type:input.type,ref_table:input.refTable??null,options,max_length:maxLength??0,...(input.type!=='ref'?{ref_allow_add:0}:{}),
      ...(target.type!=='image'?{image_path:''}:{}),...(target.type!=='file'?{file_path:''}:{})},
    filters:[eq('table_name',table),eq('name',source.name)]});
  return {rows:count,changed};
}
