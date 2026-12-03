import {normalizeValue,type Column} from './columns';
import type {DatabaseFilter,DatabaseValue} from './database-core';
import {parseExpression,type Value} from './expression';

type Node=ReturnType<typeof parseExpression>;
export type SliceSqlPlan=
  | {mode:'all'}
  | {mode:'none'}
  | {mode:'filters';filters:DatabaseFilter[]};

export type SliceSqlActor={
  userEmail?:string;
  userId?:number;
  userRole?:string;
  userRoleKey?:string;
  now?:Date;
  resolveOuter?:(name:string)=>Value;
};

const NUMERIC_TYPES=new Set(['number','decimal','price','percent','rating','yesno','ref','user']);
const LIST_TYPES=new Set(['list','enumlist']);

function bangkokToday(now:Date):string{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const y=parts.find(p=>p.type==='year')?.value||'1970';
  const m=parts.find(p=>p.type==='month')?.value||'01';
  const d=parts.find(p=>p.type==='day')?.value||'01';
  return `${y}-${m}-${d}`;
}

function addDays(isoDate:string,days:number):string{
  const d=new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}

/**
 * Conservatively compiles a Slice filter_expr into parameterized DatabaseFilter[]
 * for PostgreSQL / SQLite pushdown. Returns null if any part requires the JS interpreter
 * (e.g. OR, SELECT, Related, virtual columns, complex functions).
 */
export function compileSliceToSqlFilters(source:string,columns:Column[],actor:SliceSqlActor={}):SliceSqlPlan|null{
  const trimmed=source.trim();
  if(!trimmed)return {mode:'all'};
  let ast:Node;
  try{ast=parseExpression(trimmed);}catch{return null;}
  return compileSliceNodeToSqlFilters(ast,columns,actor);
}

export function compileSliceNodeToSqlFilters(ast:Node,columns:Column[],actor:SliceSqlActor={}):SliceSqlPlan|null{
  const now=actor.now??new Date();
  const today=bangkokToday(now);

  const physicalCol=(n:Node):Column|null=>{
    if(n.kind!=='column')return null;
    if(n.name==='id')return {name:'id',label:'id',type:'number',is_virtual:0} as Column;
    const col=columns.find(c=>c.name===n.name);
    if(!col||col.is_virtual)return null;
    return col;
  };

  const evalStatic=(n:Node):{ok:true;value:string|number|boolean|null}|{ok:false}=>{
    if(n.kind==='literal'&&!Array.isArray(n.value))return {ok:true,value:n.value};
    if(n.kind==='outer'&&actor.resolveOuter){
      try{
        const v=actor.resolveOuter(n.name);
        if(!Array.isArray(v))return {ok:true,value:v};
      }catch{return {ok:false};}
    }
    if(n.kind==='unary'&&n.value.kind==='literal'&&typeof n.value.value==='number'){
      return {ok:true,value:(n.op==='-'?-1:1)*n.value.value};
    }
    if(n.kind==='call'){
      if(n.name==='USEREMAIL'&&n.args.length===0)return {ok:true,value:actor.userEmail??''};
      if(n.name==='USERID'&&n.args.length===0)return {ok:true,value:actor.userId??null};
      if(n.name==='USERROLE'&&n.args.length===0)return {ok:true,value:actor.userRole??''};
      if(n.name==='USERROLEKEY'&&n.args.length===0)return {ok:true,value:actor.userRoleKey??''};
      if(n.name==='TODAY'&&n.args.length===0)return {ok:true,value:today};
    }
    if(n.kind==='binary'&&(n.op==='+'||n.op==='-')){
      const left=evalStatic(n.left),right=evalStatic(n.right);
      if(left.ok&&right.ok&&typeof left.value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(left.value)&&typeof right.value==='number'&&Number.isInteger(right.value)){
        return {ok:true,value:addDays(left.value,n.op==='+'?right.value:-right.value)};
      }
      if(left.ok&&right.ok&&typeof left.value==='number'&&typeof right.value==='number'){
        return {ok:true,value:n.op==='+'?left.value+right.value:left.value-right.value};
      }
    }
    return {ok:false};
  };

  const emptyKind=(col:Column):'list'|'numeric'|'text'=>
    LIST_TYPES.has(col.type)?'list':NUMERIC_TYPES.has(col.type)?'numeric':'text';

  const coerceForColumn=(col:Column,val:string|number|boolean|null):DatabaseValue|undefined=>{
    if(val===null||val==='')return null;
    try{
      const norm=normalizeValue(col,val);
      if(Array.isArray(norm))return JSON.stringify(norm);
      return norm;
    }catch{return undefined;}
  };

  const compile=(n:Node):SliceSqlPlan|null=>{
    // Static boolean literals
    if(n.kind==='literal'&&(typeof n.value==='boolean'||n.value===0||n.value===1)){
      return n.value?{mode:'all'}:{mode:'none'};
    }
    // Single yesno column as truthy check
    const boolCol=physicalCol(n);
    if(boolCol&&boolCol.type==='yesno'){
      return {mode:'filters',filters:[{column:boolCol.name,operator:'eq',value:1}]};
    }
    if(n.kind==='call'){
      if(n.name==='AND'){
        const combined:DatabaseFilter[]=[];
        for(const arg of n.args){
          const sub=compile(arg);
          if(!sub)return null;
          if(sub.mode==='none')return {mode:'none'};
          if(sub.mode==='filters')combined.push(...sub.filters);
        }
        return combined.length?{mode:'filters',filters:combined}:{mode:'all'};
      }
      if(n.name==='IF'&&n.args.length===3){
        // Common pattern: IF(ISBLANK([col]), FALSE, [col] <= ...)
        if(n.args[0].kind==='call'&&n.args[0].name==='ISBLANK'&&n.args[1].kind==='literal'&&n.args[1].value===false){
          const col=physicalCol(n.args[0].args[0]);
          const thenNotBlank=compile(n.args[2]);
          if(col&&thenNotBlank){
            if(thenNotBlank.mode==='none')return {mode:'none'};
            const notEmpty:DatabaseFilter={column:col.name,operator:'isNotEmpty',value:emptyKind(col)};
            return {mode:'filters',filters:thenNotBlank.mode==='all'?[notEmpty]:[notEmpty,...thenNotBlank.filters]};
          }
        }
        return null;
      }
      if(n.name==='ISBLANK'||n.name==='ISNOTBLANK'){
        const wantBlank=n.name==='ISBLANK';
        const col=physicalCol(n.args[0]);
        if(col){
          return {mode:'filters',filters:[{column:col.name,operator:wantBlank?'isEmpty':'isNotEmpty',value:emptyKind(col)}]};
        }
        const st=evalStatic(n.args[0]);
        if(st.ok){
          const blank=st.value===null||st.value==='';
          return (wantBlank?blank:!blank)?{mode:'all'}:{mode:'none'};
        }
        return null;
      }
      if(n.name==='IN'&&n.args.length===2){
        const col=physicalCol(n.args[0]);
        if(!col||LIST_TYPES.has(col.type))return null;
        if(n.args[1].kind==='call'&&n.args[1].name==='LIST'){
          const vals:DatabaseValue[]=[];
          for(const item of n.args[1].args){
            const st=evalStatic(item);
            if(!st.ok)return null;
            const coerced=coerceForColumn(col,st.value);
            if(coerced===undefined||coerced===null)return null;
            vals.push(coerced);
          }
          if(!vals.length)return {mode:'none'};
          return {mode:'filters',filters:[{column:col.name,operator:'in',values:vals}]};
        }
        return null;
      }
      return null;
    }
    if(n.kind==='binary'&&['=','==','<>','!=','<','<=','>','>='].includes(n.op)){
      const leftCol=physicalCol(n.left);
      const rightCol=physicalCol(n.right);
      if(leftCol&&rightCol)return null;
      const col=leftCol||rightCol;
      if(!col||LIST_TYPES.has(col.type))return null;
      const st=evalStatic(leftCol?n.right:n.left);
      if(!st.ok)return null;
      const flipped=!leftCol;
      const op=flipped
        ?(n.op==='<'?'>':n.op==='<='?'>=':n.op==='>'?'<':n.op==='>='?'<=':n.op)
        :n.op;
      const blank=st.value===null||st.value==='';
      if(op==='='||op==='=='){
        if(blank)return {mode:'filters',filters:[{column:col.name,operator:'isEmpty',value:emptyKind(col)}]};
        const coerced=coerceForColumn(col,st.value);
        if(coerced===undefined)return {mode:'none'};
        return {mode:'filters',filters:[{column:col.name,operator:'eq',value:coerced}]};
      }
      if(op==='<>'||op==='!='){
        if(blank)return {mode:'filters',filters:[{column:col.name,operator:'isNotEmpty',value:emptyKind(col)}]};
        const coerced=coerceForColumn(col,st.value);
        if(coerced===undefined)return {mode:'all'};
        return {mode:'filters',filters:[{column:col.name,operator:'neOrNull',value:coerced}]};
      }
      if(blank)return {mode:'none'};
      const coerced=coerceForColumn(col,st.value);
      if(coerced===undefined||coerced===null)return null;
      const dbOp=op==='<'?'lt':op==='<='?'lte':op==='>'?'gt':'gte';
      return {mode:'filters',filters:[{column:col.name,operator:dbOp,value:coerced}]};
    }
    return null;
  };

  return compile(ast);
}
