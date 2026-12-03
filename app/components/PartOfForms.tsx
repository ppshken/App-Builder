"use client";
import {createUuid} from "@/lib/uuid";

import {useEffect,useState} from "react";
import {asBoolean,evaluateExpression,type ExpressionOptions} from "@/lib/expression";
import {labelTextColumn,type Column} from "@/lib/columns";
import type {ChildGroup,ChildDraft} from "@/lib/part-of-records";
import {relatedInlineView,relatedTitle,tableFormView,type AppView} from "@/lib/views";
import {tableAccess} from "@/lib/access";
import {useAuth} from "./AuthProvider";
import InlineRelated from "./InlineRelated";
import type {ListItem} from "./PagedList";
import RuntimeTable from "./RuntimeTable";
import Icon from "./Icon";
import AppLoading from "./AppLoading";
import type {RelatedDisplay} from "@/lib/view-display";
type Table={name:string;label:string;columns:Column[]};
export default function PartOfForms({table,tables,parent,groups,busy,options,onChange,onValidation,only,views=[],related={},hiddenViews=[]}:{onValidation?:(key:string,error:string)=>void;only?:{table:string;column:string};hiddenViews?:string[];related?:Record<string,RelatedDisplay>;views?:AppView[];table:string;tables:Table[];parent:Record<string,any>;groups:ChildGroup[];busy:boolean;options:ExpressionOptions;onChange:(groups:ChildGroup[])=>void}){return <div className="part-of-groups">{tables.flatMap(child=>child.columns.filter(c=>(!only||only.table===child.name&&only.column===c.name)&&(c.is_part_of||c.related_required)&&c.ref_table===table&&related[child.name+":"+c.name]?.visible!==false&&(!related[child.name+":"+c.name]?.view||!!relatedInlineView(views,child.name,c.name,related[child.name+":"+c.name]?.view))&&!hiddenViews.includes(relatedInlineView(views,child.name,c.name,related[child.name+":"+c.name]?.view)?.name||"")).map(link=><PartGroup onValidation={onValidation} key={child.name+':'+link.name} child={child} tables={tables} formView={tableFormView(views,child.name,hiddenViews)} title={relatedTitle(child.label+" · "+link.label,related[child.name+":"+link.name]?.title)} view={relatedInlineView(views,child.name,link.name,related[child.name+":"+link.name]?.view)} link={link} parent={parent} group={groups.find(g=>g.table===child.name&&g.column===link.name)} busy={busy} options={options} onChange={group=>onChange([...groups.filter(g=>g.table!==child.name||g.column!==link.name),group])}/>))}</div>;}
function PartGroup({child,tables,link,parent,group,busy,options,onChange,view,title,formView,onValidation}:{onValidation?:(key:string,error:string)=>void;formView?:AppView;title:string;view?:AppView;child:Table;tables:Table[];link:Column;parent:Record<string,any>;group?:ChildGroup;busy:boolean;options:ExpressionOptions;onChange:(group:ChildGroup)=>void}){
 const {access}=useAuth(),rights=tableAccess(access,child.name),[rows,setRows]=useState<any[]>([]),[total,setTotal]=useState(0),[page,setPage]=useState(1),[loading,setLoading]=useState(false),[error,setError]=useState(""),[editing,setEditing]=useState<ChildDraft|null>(null),[nestedImageMap,setNestedImageMap]=useState<Record<number,string[]>>({});const drafts=group?.records||[];
 const nestedImageTables=tables.flatMap(t=>{const imgCols=t.columns.filter(c=>c.type==='image');if(!imgCols.length)return [];return t.columns.filter(c=>c.type==='ref'&&!c.is_virtual&&c.ref_table===child.name).map(refCol=>({table:t.name,refColumn:refCol.name,imageColumns:imgCols.map(c=>c.name)}));});
 useEffect(()=>{setRows([]);setTotal(0);setPage(1);setNestedImageMap({});},[parent.id,child.name]);
 useEffect(()=>{if(!parent.id||!rights.read)return;const controller=new AbortController();setLoading(true);const filters=encodeURIComponent(JSON.stringify([{column:link.name,op:"eq",value:String(parent.id)}]));fetch('/api/data/'+child.name+'?page='+page+'&page_size=10&sort='+encodeURIComponent(view?.sort_column||'id')+'&dir='+(view?.sort_dir||'asc')+'&filters='+filters,{signal:controller.signal}).then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);if(!controller.signal.aborted){setRows(j.rows);setTotal(j.total);setError("");}}).catch(e=>{if(!controller.signal.aborted)setError(e.message);}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[parent.id,child.name,link.name,page,rights.read,view?.sort_column,view?.sort_dir]);
 useEffect(()=>{
  if(!rows.length||!nestedImageTables.length){setNestedImageMap({});return;}
  const controller=new AbortController();
  const ids=rows.map(r=>Number(r.id)).filter(n=>Number.isSafeInteger(n)&&n>0);
  if(!ids.length)return;
  Promise.all(nestedImageTables.map(async nt=>{
    if(!tableAccess(access,nt.table).read)return [];
    const results=await Promise.all(ids.map(async cid=>{
      try{
        const filters=encodeURIComponent(JSON.stringify([{column:nt.refColumn,op:'eq',value:String(cid)}]));
        const r=await fetch('/api/data/'+nt.table+'?page=1&page_size=6&filters='+filters,{signal:controller.signal});
        if(!r.ok)return [cid,[]] as const;
        const j=await r.json();
        const urls:string[]=[];
        for(const item of (j.rows||[])){for(const ic of nt.imageColumns){if(typeof item[ic]==='string'&&item[ic])urls.push(item[ic]);}}
        return [cid,urls] as const;
      }catch{return [cid,[]] as const;}
    }));
    return results;
  })).then(groups=>{
    if(controller.signal.aborted)return;
    const map:Record<number,string[]>={};
    for(const grp of groups)for(const [cid,urls] of grp){if(urls.length)map[cid]=[...(map[cid]||[]),...urls];}
    setNestedImageMap(map);
  }).catch(()=>{});
  return()=>controller.abort();
 },[rows,child.name]);
 const nestedImagesFor=(record:ChildDraft)=>{
  const urls:string[]=[];
  const childGroups=Array.isArray(record.values?.__children)?(record.values.__children as ChildGroup[]):[];
  for(const cg of childGroups){
    const tbl=tables.find(t=>t.name===cg.table);
    const imgCols=tbl?tbl.columns.filter(c=>c.type==='image').map(c=>c.name):[];
    for(const rec of (cg.records||[])){
      if(rec.deleted)continue;
      for(const ic of imgCols){
        const v=rec.values?.[ic];
        if(typeof v==='string'&&v)urls.push(v);
      }
    }
  }
  if(record.id&&nestedImageMap[record.id]){
    for(const u of nestedImageMap[record.id])if(!urls.includes(u))urls.push(u);
  }
  return urls;
 };
 const newItems=drafts.filter(r=>!r.id&&!r.deleted),deleted=drafts.filter(r=>r.id&&r.deleted),count=Math.max(0,total-deleted.length)+newItems.length;
 const condition=(source:string|null|undefined,n=count)=>!source?.trim()||asBoolean(evaluateExpression(source,{...parent,_THIS:Array.from({length:n},(_,i)=>String(i+1))},options));let visible=true,addAllowed=true,valid=true,nextValid=true,formulaError="";try{visible=link.related_required?true:condition(link.part_show_if);addAllowed=condition(link.part_add_if);valid=condition(link.part_valid_if);nextValid=condition(link.part_valid_if,count+1);}catch(e){formulaError=(e as Error).message;addAllowed=false;}
 const stepError=!rights.read||!visible?'':loading?'กำลังโหลดรายการลูก':error||formulaError||(!valid?(link.part_invalid_value_error?.trim()||'รายการลูกไม่ผ่านเงื่อนไข'):(link.related_required&&count===0?'กรุณาเพิ่มรายการลูกอย่างน้อย 1 รายการ':''));
 const validationKey='related:'+child.name+':'+link.name;
 useEffect(()=>{onValidation?.(validationKey,stepError);},[onValidation,validationKey,stepError]);
 useEffect(()=>()=>onValidation?.(validationKey,''),[onValidation,validationKey]);
 if(!rights.read||!visible)return null;
 const change=(records:ChildDraft[])=>onChange({table:child.name,column:link.name,records});
 const shown=(row:Record<string,any>)=>({...row.__display,...row});
 const label=(row:Record<string,any>)=>String(shown(row)[labelTextColumn(child.columns)]??row.__label??"รายการใหม่");
 const showRows=[...rows.map(row=>drafts.find(d=>d.id===row.id)||{key:'row-'+row.id,id:row.id,values:row,deleted:false}),...newItems].filter(row=>!row.deleted);
 const draftView:AppView={name:'part_form',label:child.label+' · รายการลูก',table_name:child.name,kind:'form',position:'ref',pos:0,columns:[],sort_column:'id',sort_dir:'asc',display:{}};
 return <section className="part-of-group" aria-label={'รายการลูก '+child.label}><div className="part-of-heading"><h3>{title}{link.related_required?" *":""}</h3><span className="badge">{count} รายการ</span>{rights.create&&<button type="button" disabled={busy||loading||!addAllowed||!!formulaError||(valid&&!nextValid)||newItems.length>=200} onClick={()=>setEditing({key:createUuid(),values:{}})}><Icon name="plus"/>เพิ่มรายการลูก</button>}</div><small className="hint">รายการใหม่และการแก้ไขจะบันทึกเมื่อกดบันทึกฟอร์มแม่</small>{loading&&<AppLoading compact/>}{(error||formulaError)&&<p className="err" role="alert">{error||formulaError}</p>}{!!link.related_required&&!loading&&count===0&&<p className="hint">บังคับเพิ่มข้อมูลอย่างน้อย 1 รายการก่อนบันทึก</p>}{!valid&&<p className="err" role="status">{link.part_invalid_value_error?.trim()||"รายการลูกไม่ผ่าน Valid_If กรุณาตรวจจำนวนรายการหรือเงื่อนไข"}</p>}{valid&&!nextValid&&addAllowed&&<p className="hint">เพิ่มครบจำนวนที่เงื่อนไขอนุญาตแล้ว</p>}<div className="part-of-records"><InlineRelated view={view||{...draftView,name:'part_inline',kind:'list',position:'inline',columns:child.columns.filter(c=>c.name!==link.name).map(c=>c.name)}} title={title} owner={link.ref_table!} id={parent.id||0} column={link.name} limit={10} draftBusy={busy} draftColumns={child.columns} draftRows={showRows.map((record,i)=>{const nestedImgs=nestedImagesFor(record);return {id:record.id??-(i+1),key:record.key,label:label(record.values),image:shown(record.values).__image||shown(record.values)[child.columns.find(c=>c.is_label&&c.type==='image')?.name||'']||nestedImgs[0],values:{...shown(record.values),__pending:!record.id,__nested_images:nestedImgs},permissions:{update:(!record.id||rights.update)&&record.values.__permissions?.update!==false,delete:(!record.id||rights.delete)&&record.values.__permissions?.delete!==false}};})} onDraftEdit={row=>setEditing(showRows.find(r=>r.key===row.key)!)} onDraftRemove={row=>{const record=showRows.find(r=>r.key===row.key)!;change(record.id?[...drafts.filter(d=>d.id!==record.id),{...record,deleted:true}]:drafts.filter(d=>d.key!==record.key));}}/></div>{total>10&&<div className="row part-of-pager"><button type="button" disabled={busy||loading||page===1} onClick={()=>setPage(page-1)}>ก่อนหน้า</button><small>หน้า {page} / {Math.ceil(total/10)}</small><button type="button" disabled={busy||loading||page>=Math.ceil(total/10)} onClick={()=>setPage(page+1)}>ถัดไป</button></div>}{!count&&!loading&&<p className="hint">ยังไม่มีรายการลูก</p>}
 {editing&&<RuntimeTable key={editing.key} table={child.name} draftExpressionScope={{table:child.name,column:link.name,parentId:parent.id||null,editingKey:editing.key,records:drafts}} runtimeView={formView||draftView} draftValues={{...editing.values,...(editing.id?{id:editing.id}:{}),[link.name]:parent.id||null}} parentLink={link.name} onDraftSaved={(values,options)=>{const record={...editing,values:{...editing.values,...values},deleted:false};change([...drafts.filter(d=>d.key!==record.key),record]);setEditing(options?.reopen?{key:createUuid(),values:{}}:null);}} onReturn={()=>setEditing(null)}/>}
 </section>;
}
