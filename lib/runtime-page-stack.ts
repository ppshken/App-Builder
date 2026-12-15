import type {AppView} from "./views";
export const isPageSource=(kind:string)=>["list","table","custom","map","chart","calendar","dashboard","kanban","gallery","timeline","pivot"].includes(kind);
export type PageEntry={view:string;row?:number;depth:number;title?:string};
export function readPageTrail(value:unknown):PageEntry[]{return Array.isArray(value)?value.filter(e=>e&&typeof e.view==="string"&&/^[a-z][a-z0-9_]{0,40}$/.test(e.view)&&Number.isSafeInteger(e.depth)&&e.depth>=0&&(e.row===undefined||Number.isSafeInteger(e.row)&&e.row>0)&&(e.title===undefined||typeof e.title==="string")).slice(-32):[];}
export function appendPageTrail(trail:PageEntry[],current:PageEntry,next:{view:AppView;row?:number},source?:AppView){
  if(!["detail","form"].includes(next.view.kind)&&!next.row){
    if(source&&source.name!==next.view.name){
      const entry:PageEntry={view:current.view||source.name,depth:current.depth,title:current.title||source.label};
      const idx=trail.findIndex(e=>e.view===entry.view&&!e.row);
      return (idx>=0?trail.slice(0,idx+1):[...trail,entry]).slice(-32);
    }
    return [];
  }
  if(source){
    const index=trail.findIndex(e=>e.view===source.name&&!e.row);
    if(index>=0)return trail.slice(0,index+1);
    if(trail.length>0&&source.name===current.view)return [...trail,{view:source.name,depth:current.depth,title:source.label}].slice(-32);
    return [{view:source.name,depth:current.depth,title:source.label}];
  }
  return [...trail,current].slice(-32);
}
export function pageStackOrigin(trail:PageEntry[],current:{view:AppView;row?:number},views:AppView[]){
  let rootIndex=-1;
  for(let i=trail.length-1;i>=0;i--){
    const e=trail[i];
    if(!e.row&&views.some(v=>v.name===e.view&&isPageSource(v.kind))){rootIndex=i;break;}
  }
  const root=rootIndex>=0?views.find(v=>v.name===trail[rootIndex].view):views.find(v=>v.table_name===current.view.table_name&&["list","table"].includes(v.kind)&&v.position!=="inline");
  if(!root)return;
  const selected=trail.slice(rootIndex+1).find(e=>e.row&&views.some(v=>v.name===e.view&&v.table_name===root.table_name));
  return {view:root,row:selected?.row||(current.view.table_name===root.table_name?current.row:undefined)};
}
