import {AuthError} from './auth-error';

export function applicationFields(label:unknown,description:unknown=''){
  if(typeof label!=='string'||!label.trim()||label.trim().length>100||typeof description!=='string'||description.length>500){
    throw new AuthError('กรอกชื่อแอป 1–100 ตัวอักษร และคำอธิบายไม่เกิน 500 ตัวอักษร');
  }
  return {label:label.trim(),description:description.trim()};
}
