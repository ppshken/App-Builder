import {AuthError} from './auth-error';
export function emailAddress(value:unknown){if(typeof value!=="string" || value.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))throw new AuthError("กรุณากรอกอีเมลให้ถูกต้อง");return value.trim().toLowerCase();}
export function optionalEmail(value:unknown){return value==null||typeof value==='string'&&!value.trim()?null:emailAddress(value);}
export function validPassword(value:unknown){if(typeof value!=="string"||value.length<4||value.length>128)throw new AuthError("รหัสผ่านต้องมีความยาว 4–128 ตัวอักษร");return value;}
