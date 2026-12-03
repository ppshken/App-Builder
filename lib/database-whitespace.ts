export const JS_TRIM_CODEPOINTS=[9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279] as const;
export function databaseTrimSql(provider:'sqlite'|'postgresql',identifier:string){
  return provider==='sqlite'?`TRIM(CAST(${identifier} AS TEXT),char(${JS_TRIM_CODEPOINTS.join(',')}))`:`btrim(CAST(${identifier} AS TEXT),${JS_TRIM_CODEPOINTS.map(code=>'chr('+code+')').join('||')})`;
}
