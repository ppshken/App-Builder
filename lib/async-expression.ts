import {evaluateExpression,parseExpression,type ExpressionOptions,type ExpressionTable,type RelatedReadScope,type Value} from './expression';

export type AsyncAggregateOp='COUNT'|'SUM'|'MIN'|'MAX';
export type AsyncAggregateContext={tableName?:string;now:Date;userEmail?:string;userId?:number;userRole?:string;userRoleKey?:string};

export type AsyncExpressionReader={
  table(name:string,columns?:string[]):Promise<ExpressionTable>;
  reference?(name:string,column:string,id:number):Promise<ExpressionTable>;
  related?(name:string,column:string,scope?:RelatedReadScope):Promise<ExpressionTable>;
  filteredTable?(name:string,columns:string[],filterColumn:string,filterValue:Value):Promise<ExpressionTable|undefined>;
  aggregate?(op:AsyncAggregateOp,input:ReturnType<typeof parseExpression>,outer:(name:string)=>Value,ctx:AsyncAggregateContext):Promise<number|null|undefined>;
};
type PendingRead=
  | {kind:'table';key:string;load:()=>Promise<ExpressionTable|undefined>}
  | {kind:'agg';key:string;load:()=>Promise<number|null|undefined>};

/** Request-local bridge for pure expressions. Data providers must enforce access before returning rows. */
export async function evaluateAsyncExpression(source:string,row:Record<string,Value>,reader:AsyncExpressionReader,
  options:Omit<ExpressionOptions,'getTable'|'getReferenceTable'|'getRelatedTable'|'getSelectTable'|'getFilteredTable'|'getAggregate'|'resolve'>={},
  limits:{maxReads?:number;maxRows?:number;signal?:AbortSignal}={}){
  const maxReads=limits.maxReads??500,maxRows=limits.maxRows??10000;
  if(!Number.isSafeInteger(maxReads)||maxReads<1||maxReads>1000||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>1000000)throw new Error('ขีดจำกัดการอ่านสูตรไม่ถูกต้อง');
  const node=parseExpression(source),cache=new Map<string,ExpressionTable|undefined>(),aggCache=new Map<string,number|null|undefined>(),countedRows=new Set<object>(),now=options.now??new Date();
  let pending:PendingRead|undefined,total=0;
  const suspended=Symbol('expression-read');
  const read=(key:string,load:()=>Promise<ExpressionTable>)=>{
    if(cache.has(key))return cache.get(key)!;
    pending={kind:'table',key,load};throw suspended;
  };
  const readOptional=(key:string,load:()=>Promise<ExpressionTable|undefined>)=>{
    if(cache.has(key))return cache.get(key);
    pending={kind:'table',key,load};throw suspended;
  };
  const readAggregate=(key:string,load:()=>Promise<number|null|undefined>)=>{
    if(aggCache.has(key))return aggCache.get(key);
    pending={kind:'agg',key,load};throw suspended;
  };
  const aggCtx:AsyncAggregateContext={tableName:options.tableName,now,userEmail:options.userEmail,userId:options.userId,userRole:options.userRole,userRoleKey:options.userRoleKey};
  for(;;){
    limits.signal?.throwIfAborted();pending=undefined;
    try{return evaluateExpression(node,row,{...options,now,
      getTable:(name,columns)=>read(JSON.stringify(['table',name,columns]),()=>reader.table(name,columns)),
      ...(reader.reference?{getReferenceTable:(name:string,column:string,id:number)=>read(JSON.stringify(['ref',name,column,id]),()=>reader.reference!(name,column,id))}:{}),
      ...(reader.related?{getRelatedTable:(name:string,column:string,scope?:RelatedReadScope)=>read(JSON.stringify(['related',name,column,scope]),()=>reader.related!(name,column,scope))}:{}),
      ...(reader.filteredTable?{getFilteredTable:(name:string,columns:string[],filterColumn:string,filterValue:Value)=>readOptional(JSON.stringify(['filtered',name,columns,filterColumn,filterValue]),()=>reader.filteredTable!(name,columns,filterColumn,filterValue))}:{}),
      ...(reader.aggregate?{getAggregate:(op,input,outer)=>readAggregate(op+':'+JSON.stringify(input),()=>reader.aggregate!(op,input,outer,aggCtx))}:{}),
    });}catch(error){if(error!==suspended)throw error;}
    const request=pending as PendingRead|undefined;
    if(!request||(cache.size+aggCache.size)>=maxReads)throw new Error('สูตรอ่านข้อมูลเกินขีดจำกัด');
    if(request.kind==='agg'){
      const value=await request.load();
      limits.signal?.throwIfAborted();
      aggCache.set(request.key,value);
    }else{
      const data=await request.load();
      limits.signal?.throwIfAborted();
      if(data&&!countedRows.has(data.rows)){
        countedRows.add(data.rows);
        total+=data.rows.length;
        if(total>maxRows)throw new Error('สูตรอ่านจำนวนแถวเกินขีดจำกัด');
      }
      cache.set(request.key,data);
    }
  }
}
