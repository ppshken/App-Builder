export function identityFloor(value:string){
  if(typeof value!=='string'||value.length>19||!/^(0|[1-9]\d*)$/.test(value)||BigInt(value)>9223372036854775807n)throw new Error('Invalid identity floor');
  return BigInt(value);
}
