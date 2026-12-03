import {asBoolean,isBlank,type Value} from './expression';

/** The same list membership rules used by formState, usable after async evaluation. */
export function formulaChoiceResult(type:string,current:Value,result:Value){
  if(!Array.isArray(result)||!['enum','enumlist','list','ref'].includes(type))return {valid:asBoolean(result),choices:undefined};
  if(type==='ref'&&result.some(value=>!value.trim()||!Number.isSafeInteger(Number(value))||Number(value)<1))throw new Error('Valid_If ของ Ref ต้องคืนรายการ id ที่ถูกต้อง');
  const choices=[...new Set(result.map(value=>type==='ref'?String(Number(value)):String(value)))];
  const valid=type==='enum'||type==='ref'?isBlank(current)||choices.includes(String(current))
    :Array.isArray(current)&&current.every(value=>choices.includes(value));
  return {valid,choices};
}
