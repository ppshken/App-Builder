import {AuthError} from './auth-error';
import type {Value} from './expression';

export type SettingDefinition={name:string;label:string;type:'text'|'number'|'yesno'|'enum';options:string[];default_value:Value};

export function validSettingValue(definition:SettingDefinition,value:unknown):Value{
  if(value===null)return null;
  if(definition.type==='text'&&typeof value==='string'&&value.length<=1000)return value;
  if(definition.type==='number'&&typeof value==='number'&&Number.isFinite(value))return value;
  if(definition.type==='yesno'&&typeof value==='boolean')return value;
  if(definition.type==='enum'&&typeof value==='string'&&definition.options.includes(value))return value;
  throw new AuthError(`ค่า "${definition.label}" ไม่ตรงชนิดข้อมูลหรือตัวเลือกที่กำหนด`);
}

export function defineUserSetting(name:string,input:Record<string,unknown>,previous?:SettingDefinition):SettingDefinition{
  const {label,type,options}=input;
  if(typeof label!=='string'||!label.trim()||label.length>100||!['text','number','yesno','enum'].includes(String(type))){
    throw new AuthError('กรุณากรอกชื่อที่แสดงและเลือกชนิดข้อมูลให้ถูกต้อง');
  }
  if(typeof type!=='string'||previous&&previous.type!==type)throw new AuthError('เปลี่ยนชนิดของค่าตั้งค่าที่มีอยู่ไม่ได้ กรุณาสร้างชื่อใหม่');
  if(!Array.isArray(options)||options.length>100||options.some(value=>typeof value!=='string'||!value.trim()||value.length>100)){
    throw new AuthError('ตัวเลือกต้องเป็นข้อความไม่เกิน 100 รายการ');
  }
  const choices=[...new Set(options.map((value:string)=>value.trim()))];
  if(type==='enum'&&!choices.length)throw new AuthError('กรุณากำหนดตัวเลือกอย่างน้อยหนึ่งรายการ');
  const definition:SettingDefinition={name,label:label.trim(),type:type as SettingDefinition['type'],options:choices,default_value:null};
  definition.default_value=validSettingValue(definition,input.default_value??null);
  return definition;
}
