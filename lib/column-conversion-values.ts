import {normalizeValue,type Column} from './columns';
import {normalizeDateTime} from './datetime';
import type {Value} from './expression';

function decimalIdentity(text:string){
 const match=/^([+-]?)(\d*\.?\d+)(?:[eE]([+-]?\d+))?$/.exec(text);if(!match)throw Error("ต้องเป็นตัวเลข เช่น 1250 หรือ 12.50 ห้ามมีข้อความหรือเครื่องหมายคั่นหลักพัน");
 const parts=match[2].split("."),exponent=Number(match[3]||0)-(parts[1]?.length||0);let digits=parts.join("").replace(/^0+/,""),power=exponent;
 if(!digits)return "0";if(!Number.isSafeInteger(power))throw Error("ตัวเลขละเอียดหรือใหญ่เกินกว่าชนิดข้อมูลนี้เก็บได้");
 while(digits.endsWith("0")){digits=digits.slice(0,-1);power++;}return `${match[1]==="-"?"-":""}${digits}e${power}`;
}
const TEMPORAL_TYPES=new Set(['date','datetime','time','duration']);
const MEDIA_TYPES=new Set(['image','file','signature']);
const YESNO_BLOCKED_TARGETS=new Set(['ref','rating','price','percent']);

// Explicit conversions only: no SQLite CAST, guessing comma-separated lists, or discarding list items.
export function convertValue(source:Column,target:Column,raw:unknown,resolveRef?:(value:unknown)=>number):Value{
 if(TEMPORAL_TYPES.has(source.type)&&target.type==='phone')throw Error("ไม่สามารถแปลงข้อมูลวัน/เวลาเป็นเบอร์โทรศัพท์ได้");
 if(source.type==='yesno'&&YESNO_BLOCKED_TARGETS.has(target.type))throw Error(`ไม่สามารถแปลงค่า ใช่/ไม่ใช่ เป็นชนิด ${target.type} ได้โดยตรง เพื่อป้องกันความหมายของข้อมูลผิดพลาด`);
 let value=normalizeValue(source,raw);
 if(MEDIA_TYPES.has(source.type)&&source.type!==target.type&&value!=null&&value!==''){
  throw Error("คอลัมน์รูปภาพ/ไฟล์/ลายเซ็นที่มีข้อมูลอยู่แล้วไม่สามารถแปลงเป็นชนิดอื่นได้ เพื่อป้องกันไฟล์สูญหาย");
 }
 if(source.type==='phone'&&['number','decimal','price','percent','rating'].includes(target.type)&&typeof value==='string'&&/^0\d+/.test(value.trim())){
  throw Error("เบอร์โทรศัพท์ขึ้นต้นด้วยเลข 0 หากแปลงเป็นตัวเลขจะทำให้เลข 0 นำหน้าหาย กรุณาเก็บเป็นข้อความหรือเบอร์โทร");
 }
 if(["text","longtext"].includes(target.type))return normalizeValue(target,value==null?null:Array.isArray(value)?JSON.stringify(value):String(value));
 if(value==null||(Array.isArray(value)&&!value.length))return ["enumlist","list"].includes(target.type)?[]:null;
 if(["enumlist","list"].includes(target.type)){
  let items:unknown=value;if(!Array.isArray(items)){if(typeof items==="string"&&items.trim().startsWith("[")){try{items=JSON.parse(items);}catch{throw Error("รายการ JSON ไม่ถูกต้อง กรุณาแก้ข้อมูลต้นฉบับ");}}else items=[String(items)];}
  return normalizeValue(target,items);
 }
 if(Array.isArray(value)){if(value.length!==1)throw Error("มีหลายรายการ จึงแปลงเป็นค่าเดียวไม่ได้ กรุณาเลือกชนิด List หรือเก็บไว้ในคอลัมน์เดิม");value=value[0];}
 if(target.type==="ref"&&resolveRef)return resolveRef(value);
 if(["number","decimal","price","percent","rating","user"].includes(target.type)){
  if(typeof value==="string"){
   const text=value.trim(),identity=decimalIdentity(text),number=Number(text);
   if(!Number.isFinite(number)||Number.isInteger(number)&&!Number.isSafeInteger(number)||decimalIdentity(String(number))!==identity)throw Error("ตัวเลขใหญ่หรือละเอียดเกินกว่าจะเก็บครบ กรุณาเก็บเป็นข้อความ");
   value=number;
  }
  return normalizeValue(target,value);
 }
 if(target.type==="yesno"&&typeof value==="string"){
  const text=value.trim().toLocaleLowerCase();if(["true","yes","ใช่","1"].includes(text))value=1;else if(["false","no","ไม่ใช่","0"].includes(text))value=0;
 }
 if(target.type==="time"&&source.type==="datetime"&&typeof value==="string")value=normalizeDateTime(value).slice(11,19);
 if(target.type==="datetime"&&typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value))value=normalizeDateTime(value+"T00:00:00+07:00");
 if(target.type==="date"&&typeof value==="string"&&value.includes("T"))value=normalizeDateTime(value).slice(0,10);
 if(target.type==="enum"&&typeof value==="number")value=String(value);
 return normalizeValue(target,value);
}
