import {parseCoordinates} from './location';
import type {ViewDisplay} from './view-display';
const bangkokDateFormatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'});
const bangkokTimeFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export type DataRow=Record<string,any>;
export function calendarItemsByDay(rows:DataRow[],d:ViewDisplay,days:readonly string[]){
 const result=new Map(days.map(day=>[day,[] as DataRow[]]));
 for(const row of rows){const interval=eventDays(row,d);if(!interval)continue;
  for(const day of days)if(interval.start<=day&&interval.end>=day)result.get(day)!.push(row);
 }
 return result;
}
export function chartSourceRows(rows:DataRow[],ids:number[],limit:number){
 const selected=new Set(ids),result:DataRow[]=[];
 for(const row of rows){if(selected.has(row.id)){result.push(row);if(result.length>=limit)break;}}
 return result;
}
export function rowLabel(row:DataRow,column:string){return String(column?row[column+'__label']??row[column]??'':row.__label??row.id);}
function bucketCategoryLabel(row:DataRow,d:ViewDisplay){
  const col=d.chart_category||'';
  const bucket=d.chart_date_bucket||'none';
  if(bucket!=='none'&&col){
    const dk=dateKey(row[col]);
    if(dk){
      const [y,m]=dk.split('-');
      if(bucket==='year')return y;
      if(bucket==='month')return `${y}-${m}`;
      if(bucket==='quarter')return `${y} Q${Math.ceil(Number(m)/3)}`;
      if(bucket==='week'){
        const dt=new Date(dk+'T12:00:00Z');
        const diff=(dt.getUTCDay()+6)%7;
        dt.setUTCDate(dt.getUTCDate()-diff);
        return 'สัปดาห์ '+dt.toISOString().slice(0,10);
      }
      return dk;
    }
  }
  return rowLabel(row,col)||'ไม่มีค่า';
}
export function chartGroups(rows:DataRow[],d:ViewDisplay){
  const groups=new Map<string,{label:string;value:number;ids:number[];count:number}>();
  const agg=d.chart_aggregate||'count';
  for(const row of rows){
    const label=bucketCategoryLabel(row,d);
    const number=Number(row[d.chart_value||'']);
    if(agg!=='count'&&(row[d.chart_value||'']==null||row[d.chart_value||'']===''||!Number.isFinite(number)))continue;
    const g=groups.get(label)||{label,value:0,ids:[],count:0};
    g.ids.push(row.id);g.count++;
    switch(agg){
      case 'count':g.value=g.count;break;
      case 'min':g.value=g.count===1?number:Math.min(g.value,number);break;
      case 'max':g.value=g.count===1?number:Math.max(g.value,number);break;
      default:g.value+=number;
    }
    groups.set(label,g);
  }
  const result=[...groups.values()].map(g=>({...g,value:agg==='avg'?g.value/g.count:g.value}));
  result.sort((a,b)=>
    d.chart_sort==='label'?a.label.localeCompare(b.label,'th'):
    d.chart_sort==='label_desc'?b.label.localeCompare(a.label,'th'):
    d.chart_sort==='value_asc'?a.value-b.value||a.label.localeCompare(b.label,'th'):
    b.value-a.value||a.label.localeCompare(b.label,'th')
  );
  const limit=d.chart_limit||20;
  if(d.chart_other_bucket&&result.length>limit){
    const head=result.slice(0,Math.max(1,limit-1));
    const tail=result.slice(Math.max(1,limit-1));
    const otherIds=tail.flatMap(t=>t.ids);
    const otherCount=tail.reduce((s,t)=>s+t.count,0);
    const otherValue=agg==='avg'
      ? tail.reduce((s,t)=>s+t.value*t.count,0)/Math.max(1,otherCount)
      : agg==='min'?Math.min(...tail.map(t=>t.value))
      : agg==='max'?Math.max(...tail.map(t=>t.value))
      : tail.reduce((s,t)=>s+t.value,0);
    head.push({label:'อื่นๆ',value:otherValue,ids:otherIds,count:otherCount});
    return head;
  }
  return result.slice(0,limit);
}
export function chartSeriesGroups(rows:DataRow[],d:ViewDisplay){
  const agg=d.chart_aggregate||'count';
  const seriesCol=d.chart_series||'';
  if(!seriesCol)return null;
  const catMap=new Map<string,{label:string;total:number;count:number;ids:number[];series:Map<string,{value:number;count:number;ids:number[]}>}>();
  const seriesTotals=new Map<string,number>();
  for(const row of rows){
    const cat=bucketCategoryLabel(row,d);
    const ser=rowLabel(row,seriesCol)||'ไม่มีค่า';
    const number=Number(row[d.chart_value||'']);
    if(agg!=='count'&&(row[d.chart_value||'']==null||row[d.chart_value||'']===''||!Number.isFinite(number)))continue;
    let c=catMap.get(cat);
    if(!c){c={label:cat,total:0,count:0,ids:[],series:new Map()};catMap.set(cat,c);}
    c.ids.push(row.id);c.count++;
    let s=c.series.get(ser);
    if(!s){s={value:0,count:0,ids:[]};c.series.set(ser,s);}
    s.ids.push(row.id);s.count++;
    switch(agg){
      case 'count':s.value=s.count;break;
      case 'min':s.value=s.count===1?number:Math.min(s.value,number);break;
      case 'max':s.value=s.count===1?number:Math.max(s.value,number);break;
      default:s.value+=number;
    }
  }
  const categories=[...catMap.values()].map(c=>{
    const serObj:Record<string,{value:number;count:number;ids:number[]}>={};
    let total=0;
    for(const [k,s] of c.series){
      const val=agg==='avg'?s.value/s.count:s.value;
      serObj[k]={value:val,count:s.count,ids:s.ids};
      total+=val;
      seriesTotals.set(k,(seriesTotals.get(k)||0)+val);
    }
    return {label:c.label,total,count:c.count,ids:c.ids,series:serObj};
  });
  categories.sort((a,b)=>
    d.chart_sort==='label'?a.label.localeCompare(b.label,'th'):
    d.chart_sort==='label_desc'?b.label.localeCompare(a.label,'th'):
    d.chart_sort==='value_asc'?a.total-b.total||a.label.localeCompare(b.label,'th'):
    b.total-a.total||a.label.localeCompare(b.label,'th')
  );
  const seriesNames=[...seriesTotals.entries()].sort((a,b)=>b[1]-a[1]).slice(0,12).map(([k])=>k);
  return {categories:categories.slice(0,d.chart_limit||20),seriesNames};
}
export function dateKey(value:any){if(typeof value!=='string'||!value)return '';if(/^\d{4}-\d{2}-\d{2}$/.test(value))return Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value?value:'';const date=new Date(value);if(!Number.isFinite(date.getTime()))return '';return bangkokDateFormatter.format(date);}
export function shiftDate(key:string,days:number){const d=new Date(key+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
export function calendarRange(key:string,mode:string,weekStart=1){if(mode==='day')return {start:key,end:shiftDate(key,1)};if(mode==='week'){const start=shiftDate(key,-(new Date(key+'T12:00:00Z').getUTCDay()-weekStart+7)%7);return {start,end:shiftDate(start,7)};}const first=key.slice(0,7)+'-01',start=shiftDate(first,-(new Date(first+'T12:00:00Z').getUTCDay()-weekStart+7)%7);return {start,end:shiftDate(start,42)};}
export function eventDays(row:DataRow,d:ViewDisplay){const start=dateKey(row[d.calendar_start||'']),rawEnd=row[d.calendar_end||''],end=dateKey(rawEnd)||start;if(!start||rawEnd&&!dateKey(rawEnd)||end<start||typeof rawEnd==='string'&&rawEnd.includes('T')&&typeof row[d.calendar_start||'']==='string'&&row[d.calendar_start||''].includes('T')&&Date.parse(rawEnd)<Date.parse(row[d.calendar_start||'']))return null;let last=end;if(typeof rawEnd==='string'&&rawEnd.includes('T')&&bangkokTimeFormatter.format(new Date(rawEnd))==='00:00:00'&&end>start)last=shiftDate(end,-1);return {start,end:last};}
export function mapPoints(rows:DataRow[],d:ViewDisplay){return rows.flatMap(row=>{if(d.map_location){const p=parseCoordinates(row[d.map_location]);return p?[{row,...p,label:rowLabel(row,d.map_title||'')}]:[];}const a=row[d.map_lat||''],b=row[d.map_lng||''];if(a==null||b==null||a===''||b==='')return [];const lat=Number(a),lng=Number(b);return Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180?[{row,lat,lng,label:rowLabel(row,d.map_title||'')}]:[];});}
