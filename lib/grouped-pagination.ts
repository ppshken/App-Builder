import {db} from './db';
import type {Column} from './columns';
import type {expressionContext} from './expression-context';
import {withReferenceLabels} from './reference-labels';
import {groupAtPath,type GroupLevel} from './view-groups';
import {groupingTree,groupLeaves} from './grouped-view-page';
export {parseGrouping,groupedMemoryPage} from './grouped-view-page';
type Row=Record<string,any>;
export function sqlGroupingSupported(levels:GroupLevel[],cols:Column[]){return levels.every(l=>l.column==='id'||cols.some(c=>c.name===l.column&&!c.is_virtual&&['text','longtext','number','decimal','ref','yesno'].includes(c.type)));}
export function groupedSqlPage(table:string,cols:Column[],levels:GroupLevel[],path:string[],where:string,args:any[],sort:string,direction:string,requested:number,size:number,now:Date,email:string,context:ReturnType<typeof expressionContext>,rowFields="*"){
 // Identifiers come only from validated column metadata. All values are bound.
 const fields=levels.map(l=>'"'+l.column+'"').join(',');
 let summaries=db.prepare('SELECT '+fields+',COUNT(*) __group_count,MIN(id) id FROM "t_'+table+'" WHERE '+where+' GROUP BY '+fields).all(...args) as Row[];
 summaries=withReferenceLabels(table,cols.filter(c=>levels.some(l=>l.column===c.name)),summaries,now,email,context);
 const groups=groupingTree(summaries,levels,cols,true),selected=groupAtPath(groups,path),validPath=selected?path:[],leaves=groupLeaves(selected?[selected]:groups),total=leaves.reduce((sum,n)=>sum+(n.count||0),0),page=Math.min(requested,Math.max(1,Math.ceil(total/size)));
 let skip=(page-1)*size,remaining=size;const rows:Row[]=[];
 for(const leaf of leaves){const count=leaf.count||0;if(skip>=count){skip-=count;continue;}if(!remaining)break;
  const values:any[]=[],conditions=leaf.path.map((key,i)=>{const value=JSON.parse(key),column='"'+levels[i].column+'"';if(value===null)return '('+column+" IS NULL OR "+column+"='')";values.push(value);return column+' IS ?';});
  const take=Math.min(remaining,count-skip);
  rows.push(...db.prepare('SELECT '+rowFields+' FROM "t_'+table+'" WHERE ('+where+') AND '+conditions.join(' AND ')+' ORDER BY "'+sort+'" '+direction+',id '+direction+' LIMIT ? OFFSET ?').all(...args,...values,take,skip) as Row[]);
  remaining-=take;skip=0;
 }
 return {rows,total,page,groups,group_path:validPath,group_total:groups.reduce((sum,n)=>sum+(n.count||0),0)};
}
