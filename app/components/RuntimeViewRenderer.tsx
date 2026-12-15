"use client";
import {useDashboardLayout} from './useDashboardLayout';
import {dashboardPanelSpan} from '@/lib/dashboard-layout';
import {clearRuntimeCache} from '@/lib/runtime-cache';
import CustomRuntimeView from './CustomRuntimeView';
import DashboardFilterBar, {type DashboardAppliedFilter, type DashboardCrossFilter} from './DashboardFilterBar';
import DashboardKpiRow from './DashboardKpiRow';
import Icon from './Icon';
import {useCallback,useEffect,useMemo,useRef,useState,type MutableRefObject} from 'react';
import RuntimeTable from './RuntimeTable';
import SpecialRuntimeView from './SpecialRuntimeView';
import RuntimeKanban from './RuntimeKanban';
import RuntimeGallery from './RuntimeGallery';
import RuntimeTimeline from './RuntimeTimeline';
import RuntimePivot from './RuntimePivot';
import {AppView} from '@/lib/views';
import {useAppSettings} from './AppSettingsProvider';
import {displaySettings} from '@/lib/view-display';

type Props=React.ComponentProps<typeof RuntimeTable>&{
  views:AppView[];
  dataRevision?:number;
  dashboardFilters?:DashboardAppliedFilter[];
  dashboardFilterColumns?:string[];
  dashboardSharedColumns?:string[];
  dashboardExportRef?:MutableRefObject<(()=>void)|null>;
  onDashboardCrossFilter?:(column:string,value:string,label:string)=>void;
};

function bangkokTimeLabel(){
  const d=new Date(Date.now()+7*60*60*1000);
  return `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
}

function Dashboard(props:Props){
 const v=props.runtimeView!,{settings}=useAppSettings(),d=displaySettings(v.display,settings.display_defaults.dashboard),layout=useDashboardLayout(d);
 const [tab,setTab]=useState(''),[search,setSearch]=useState(''),[filtersByView,setFiltersByView]=useState<Record<string,DashboardAppliedFilter[]>>({});
 const [mobileFilterOpen,setMobileFilterOpen]=useState(false),[activeFilterCount,setActiveFilterCount]=useState(0);
 const [crossFilter,setCrossFilter]=useState<DashboardCrossFilter|null>(null);
 const [localRevision,setLocalRevision]=useState(0);
 const [updatedAt,setUpdatedAt]=useState(()=>bangkokTimeLabel());
 const exportRefs=useRef<Record<string,MutableRefObject<(()=>void)|null>>>({});
 const getExportRef=(name:string)=>{if(!exportRefs.current[name])exportRefs.current[name]={current:null};return exportRefs.current[name];};

 const children=useMemo(()=>d.dashboard_views.flatMap(name=>{const found=props.views.find(x=>x.name===name&&['list','table','map','chart','calendar'].includes(x.kind)&&x.position!=='inline');return found?[found]:[];}),[d.dashboard_views,props.views]);
 const panelSpans=children.map(child=>dashboardPanelSpan(d.dashboard_panel_sizes[child.name],layout));
 const fitGrid=layout.mode==='grid'&&children.length>0
   &&children.every(child=>child.kind==='list'||child.kind==='table')
   &&panelSpans.reduce((width,span)=>width+span.columns,0)<=layout.columns;
 const fitHeight=(layout.mode==='tabs'||fitGrid)&&layout.availableHeight>0;
 const [settledSearch,setSettledSearch]=useState(search);
 useEffect(()=>{const timer=setTimeout(()=>setSettledSearch(search),250);return ()=>clearTimeout(timer);},[search]);

 const filterColsByView=useMemo(()=>{
  const map:Record<string,string[]>={};
  const add=(vn:string,col:string)=>{if(!vn||!col)return;if(!map[vn])map[vn]=[];if(!map[vn].includes(col))map[vn].push(col);};
  if(d.dashboard_filters_enabled){
    if(d.dashboard_date_filter?.enabled){for(const t of d.dashboard_date_filter.targets||[])add(t.view,t.column);}
    for(const df of d.dashboard_dropdown_filters||[]){for(const t of df.targets||[])add(t.view,t.column);}
  }
  if(crossFilter){
    for(const child of children){if(child.table_name===crossFilter.table)add(child.name,crossFilter.column);}
  }
  return map;
 },[d.dashboard_filters_enabled,d.dashboard_date_filter,d.dashboard_dropdown_filters,crossFilter,children]);

 // Union columns per (table + slice) across all Chart panels & Global KPI cards so runtimeJSON deduplicates into 1 fetch!
 const sharedColsByKey=useMemo(()=>{
  const sets:Record<string,Set<string>>={};
  const addCols=(table:string,slice:string,cols:string[])=>{
    const key=`${table}::${slice}`;
    if(!sets[key])sets[key]=new Set<string>();
    for(const c of cols)if(c)sets[key].add(c);
  };
  for(const child of children){
    const keySlice=child.slice_name||'';
    const fCols=filterColsByView[child.name]||[];
    if(child.kind==='chart'){
      const cd=displaySettings(child.display,settings.display_defaults.chart);
      addCols(child.table_name,keySlice,[cd.chart_category,cd.chart_series,cd.chart_value,...(cd.chart_kpi_cards||[]).map(k=>k.column||''),...(cd.chart_modal_columns||[]),...fCols]);
    }else if(fCols.length){
      addCols(child.table_name,keySlice,fCols);
    }
  }
  for(const card of d.dashboard_kpi_cards||[]){
    const target=children.find(c=>c.name===card.view);
    if(target)addCols(target.table_name,target.slice_name||'',[card.column||'',...(filterColsByView[target.name]||[])]);
  }
  const out:Record<string,string[]>={};
  for(const [k,s] of Object.entries(sets))out[k]=[...s].sort();
  return out;
 },[children,filterColsByView,d.dashboard_kpi_cards,settings.display_defaults.chart]);

 const hasDashboardFilters=Boolean(d.dashboard_filters_enabled&&((d.dashboard_date_filter?.enabled&&(d.dashboard_date_filter.targets||[]).some(t=>t.view&&t.column))||(d.dashboard_dropdown_filters||[]).some(f=>(f.targets||[]).some(t=>t.view&&t.column))));
 const handleFiltersChange=useCallback((next:Record<string,DashboardAppliedFilter[]>)=>setFiltersByView(next),[]);
 const handleCrossFilter=useCallback((child:AppView,column:string,value:string,label:string)=>{
  setCrossFilter(prev=>prev&&prev.sourceView===child.name&&prev.column===column&&prev.value===value?null:{sourceView:child.name,table:child.table_name,column,value,label});
 },[]);
 const handleRefreshAll=()=>{clearRuntimeCache("data");setLocalRevision(n=>n+1);setUpdatedAt(bangkokTimeLabel());};

 const searchViews=d.dashboard_search_views||[];
 const hiddenHeaders=d.dashboard_hidden_headers||[];
 const combinedRevision=(props.dataRevision||0)+localRevision;
 const selected=children.find(x=>x.name===tab)||children[0];

 useEffect(()=>props.onReady?.(),[props.onReady]);
 useEffect(()=>{props.onScreenChange?.(v.name,false);},[v.name,props.onScreenChange]);

 return <section ref={layout.ref} className="dashboard-view" aria-label={v.label} data-dashboard-layout={layout.mode} data-dashboard-columns={layout.columns} data-dashboard-fit={fitHeight||undefined}>
 <div className="dashboard-sticky-bar">
 <div className="dashboard-search-row">
 <div className="dashboard-search search-box"><Icon name="search"/><input aria-label="ค้นหาทุก View ใน Dashboard" placeholder="ค้นหาข้อมูลทุก View ใน Dashboard…" value={search} onChange={e=>setSearch(e.target.value)}/></div>
 {hasDashboardFilters&&<button type="button" className={"dashboard-mobile-filter-btn"+(mobileFilterOpen||activeFilterCount>0?" is-active":"")} aria-expanded={mobileFilterOpen} aria-label="เปิดตัวกรองข้อมูล" onClick={()=>setMobileFilterOpen(o=>!o)}><Icon name="filter" width="15" height="15"/><span>Filter</span>{activeFilterCount>0&&<span className="dashboard-filter-count">{activeFilterCount}</span>}</button>}
 {d.dashboard_show_refresh!==false&&<button type="button" className="dashboard-tool-btn" title={`อัปเดตล่าสุด ${updatedAt} · กดเพื่อรีเฟรชทุก Panel`} aria-label="รีเฟรชข้อมูล Dashboard" onClick={handleRefreshAll}><Icon name="refresh" width="15" height="15"/><span className="dashboard-updated-at">{updatedAt}</span></button>}
 {d.dashboard_show_print&&<button type="button" className="dashboard-tool-btn" title="พิมพ์หรือบันทึกเป็น PDF" aria-label="พิมพ์รายงาน Dashboard" onClick={()=>window.print()}><Icon name="download" width="15" height="15"/><span>PDF</span></button>}
 </div>
 {(hasDashboardFilters||crossFilter)&&<DashboardFilterBar dashboardId={v.name} dateFilter={d.dashboard_date_filter} dropdownFilters={d.dashboard_dropdown_filters} views={children} email={props.previewEmail||''} revision={combinedRevision} mobileOpen={mobileFilterOpen} crossFilter={crossFilter} onClearCrossFilter={()=>setCrossFilter(null)} onActiveCountChange={setActiveFilterCount} onFiltersChange={handleFiltersChange}/>}
 </div>

 {(d.dashboard_kpi_cards||[]).length>0&&<DashboardKpiRow cards={d.dashboard_kpi_cards} views={children} filtersByView={filtersByView} sharedColsByKey={sharedColsByKey} search={settledSearch} searchViews={searchViews} email={props.previewEmail||''} revision={combinedRevision}/>}

 {!children.length&&<p className="empty-state">ยังไม่มีหน้าที่แสดงได้ กรุณาเลือก View และตรวจสิทธิ์หรือ Show_If</p>}
 {layout.mode==='tabs'&&children.length>0&&<nav className="dashboard-tabs" aria-label="หน้าในแดชบอร์ด">{children.map(x=><button type="button" key={x.name} aria-current={selected?.name===x.name?'page':undefined} onClick={()=>setTab(x.name)}>{x.label}</button>)}</nav>}
 <div className={'dashboard-panels layout-'+layout.mode} style={{gap:d.dashboard_gap,gridTemplateColumns:`repeat(${layout.columns},minmax(0,1fr))`,height:fitHeight?layout.availableHeight:undefined,gridAutoRows:layout.mode==='tabs'||fitHeight?'minmax(0,1fr)':`minmax(${d.dashboard_height}px,auto)`} as React.CSSProperties}>
 {(layout.mode==='tabs'?(selected?[selected]:[]):children).map(child=>{
  const span=dashboardPanelSpan(d.dashboard_panel_sizes[child.name],layout);
  const hideHeader=hiddenHeaders.includes(child.name);
  const isChart=child.kind==='chart';
  const chartExpRef=isChart&&!hideHeader?getExportRef(child.name):undefined;
  const childSearch=!searchViews.length||searchViews.includes(child.name)?settledSearch:'';
  const sharedKey=`${child.table_name}::${child.slice_name||''}`;
  const isTabs=layout.mode==='tabs';
  const isTreemap=isChart&&(child.display?.chart_type==='treemap');
  const childFilters=(d.dashboard_filters_enabled||crossFilter)?(filtersByView[child.name]||[]):[];
  const expandChild=()=>{
    const seed:Record<string,unknown>={};
    if(childFilters.length)seed.__dashboard_filters=childFilters;
    if(childSearch)seed.__dashboard_search=childSearch;
    if(childFilters.length||childSearch)seed.__dashboard_source=v.label;
    props.onNavigate?.(child,undefined,Object.keys(seed).length?seed:undefined,v);
  };
  return <article className={`dashboard-panel ${isChart&&!isTabs?'is-chart-panel':''}`} key={child.name} data-dashboard-panel={child.name} style={{height:isTabs||fitHeight?'100%':(isChart?'auto':`${d.dashboard_height*span.rows}px`),minHeight:!isTabs&&isChart?`${d.dashboard_height}px`:undefined,gridColumn:'span '+span.columns,gridRow:'span '+span.rows}}>
  {!hideHeader&&<header className="dashboard-panel-heading">
    <button type="button" className="dashboard-panel-title" onClick={expandChild} title={child.label}>{child.label}</button>
    <div className="dashboard-panel-actions">
      {isChart&&!isTreemap&&<button type="button" className="dashboard-panel-svg-btn" title="ดาวน์โหลดรูปกราฟ (SVG)" aria-label={`ดาวน์โหลด SVG ${child.label}`} onClick={()=>chartExpRef?.current?.()}><Icon name="download" width="13" height="13"/>SVG</button>}
      <button type="button" className="icon-button dashboard-panel-expand" aria-label={`เปิด View ${child.label}`} title={`เปิดหน้า ${child.label}`} onClick={expandChild}><Icon name="expand" width="18" height="18"/></button>
    </div>
  </header>}
  <div className="dashboard-panel-body"><RuntimeViewRenderer {...props} dataRevision={combinedRevision} dashboardSearch={childSearch} dashboardFilters={(d.dashboard_filters_enabled||crossFilter)?filtersByView[child.name]:undefined} dashboardFilterColumns={filterColsByView[child.name]} dashboardSharedColumns={isChart?sharedColsByKey[sharedKey]:undefined} dashboardExportRef={chartExpRef} onDashboardCrossFilter={d.dashboard_cross_filter&&isChart?(col,val,lbl)=>handleCrossFilter(child,col,val,lbl):undefined} onNavigate={(next,id,values)=>props.onNavigate?.(next,id,values,v)} onOpenReference={(table,id,kind)=>props.onOpenReference?.(table,id,kind,v)} table={child.table_name} runtimeView={child} initialRow={undefined} initialValues={undefined} onReady={undefined} registerNavigationGuard={undefined} onScreenChange={undefined}/></div>
  </article>;})}</div>
 </section>;
}

export default function RuntimeViewRenderer(props:Props){return props.runtimeView?.kind==='custom'?<CustomRuntimeView {...props} renderEmbedded={child=><RuntimeViewRenderer {...props} table={child.table_name} runtimeView={child} initialRow={undefined} initialValues={undefined} onReady={undefined} registerNavigationGuard={undefined} onScreenChange={undefined} onNavigate={(next,id,values)=>props.onNavigate?.(next,id,values,props.runtimeView)} onOpenReference={(table,id,kind)=>props.onOpenReference?.(table,id,kind,props.runtimeView)}/>}/>:  props.runtimeView?.kind==='dashboard'?<Dashboard {...props}/>:props.runtimeView?.kind==='kanban'?<RuntimeKanban {...props}/>:props.runtimeView?.kind==='gallery'?<RuntimeGallery {...props}/>:props.runtimeView?.kind==='timeline'?<RuntimeTimeline {...props}/>:props.runtimeView?.kind==='pivot'?<RuntimePivot {...props}/>:['map','chart','calendar'].includes(props.runtimeView?.kind||'')?<SpecialRuntimeView {...props}/>:<RuntimeTable {...props}/>;}
