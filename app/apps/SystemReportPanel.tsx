'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import Link from 'next/link';
import Icon from '../components/Icon';
import SearchSelect from '../components/SearchSelect';
import type {SystemReport} from '@/lib/system-report';
import type {RequestCounts} from '@/lib/system-metrics';
import './system-report.css';

type FullTableItem = SystemReport['inventory']['tables'][number] & {
  index_count?:number;seq_scan?:number;idx_scan?:number;dead_tuples?:number;
};

type FullSystemReport = Omit<SystemReport,'server'|'inventory'> & {
  provider?:string;
  counts?:{applications:number;users:number;tables:number};
  server:Omit<SystemReport['server'],'memory'|'connections'>&{
    cpu_cores?:number;
    cpu_model?:string;
    load_avg?:number[];
    disk?:{total_bytes:number;free_bytes:number;used_bytes:number;used_pct:number}|null;
    memory:SystemReport['server']['memory']&{process_heap_used_bytes?:number;external_bytes?:number};
    connections:SystemReport['server']['connections']&{idle_connections?:number|null;total_connections?:number|null;max_connections?:number|null};
    queues?:{
      pdf:{name:string;active:number;queued:number;maxConcurrency:number;maxQueue:number};
      automation:{name:string;active:number;queued:number;maxConcurrency:number;maxQueue:number};
    };
  };
  postgres?:{
    version:string;database_name:string;encoding:string;collation:string;
    shared_buffers:string;effective_cache_size:string;work_mem:string;maintenance_work_mem:string;
    random_page_cost:string;max_connections:number;log_min_duration_statement:string;
    cache_hit_pct:number;xact_commit:number;xact_rollback:number;deadlocks:number;
    temp_bytes:number;uptime_seconds:number;total_indexes:number;
  }|null;
  storage?:{
    backend:string;target:string;total_objects:number;images:number;files:number;
    logical_bytes:number;pg_bytes:number;external_bytes:number;
  };
  logs?:{
    app_usage:{rows:number;bytes:number|null;retention_days:number};
    audit_log:{rows:number;bytes:number|null;retention_days:number};
  };
  backup?:{name:string;size_bytes:number;modified_at:number;dir:string}|null;
  inventory:Omit<SystemReport['inventory'],'tables'|'database'>&{
    tables:FullTableItem[];
    database:SystemReport['inventory']['database']&{engine?:string};
  };
};

const fmtNum=(n:number|null|undefined,digits=1)=>n===null||n===undefined||!Number.isFinite(n)?'—':new Intl.NumberFormat('th-TH',{maximumFractionDigits:digits}).format(n);
const fmtInt=(n:number|null|undefined)=>fmtNum(n,0);
function fmtBytes(n:number|null|undefined){
  if(n===null||n===undefined||!Number.isFinite(n))return '—';
  if(n<=0)return '0 B';
  const units=['B','KB','MB','GB','TB'];
  const i=Math.min(4,Math.floor(Math.log(n)/Math.log(1024)));
  return fmtNum(n/1024**i,i>=2?2:1)+' '+units[i];
}
function fmtUptime(sec:number|null|undefined){
  if(!sec||sec<0)return '—';
  const d=Math.floor(sec/86400),h=Math.floor((sec%86400)/3600),m=Math.floor((sec%3600)/60);
  if(d>0)return `${d} วัน ${h} ชม. ${m} นาที`;
  if(h>0)return `${h} ชม. ${m} นาที`;
  return `${m} นาที`;
}
const fmtClock=(n:number)=>new Date(n).toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const fmtDateTime=(n:number)=>new Date(n).toLocaleString('th-TH',{dateStyle:'medium',timeStyle:'short'});
const zero=():RequestCounts=>({requests:0,errors:0,reads:0,writes:0,duration_ms:0});
function sumCounts(list:RequestCounts[]){
  return list.reduce((a,b)=>({requests:a.requests+b.requests,errors:a.errors+b.errors,reads:a.reads+b.reads,writes:a.writes+b.writes,duration_ms:a.duration_ms+b.duration_ms}),zero());
}

function Meter({pct,tone}:{pct:number;tone?:'ok'|'warn'|'danger'}){
  const clamped=Math.max(0,Math.min(100,Number.isFinite(pct)?pct:0));
  const resolved=tone||(clamped>=90?'danger':clamped>=80?'warn':'ok');
  return <div className="sr-meter" role="meter" aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100}><i className={`is-${resolved}`} style={{width:`${clamped}%`}}/></div>;
}

function AreaLineChart({values,label,unit}:{values:{at:number;value:number|null}[];label:string;unit:string}){
  const known=values.filter(v=>v.value!==null);
  const max=Math.max(1,...known.map(v=>v.value!));
  const x=(i:number)=>44+i/(Math.max(1,values.length-1))*696;
  const y=(v:number)=>152-v/max*122;
  const pts=values.flatMap((v,i)=>v.value===null?[]:[{cx:x(i),cy:y(v.value),at:v.at,val:v.value}]);
  const lineStr=pts.map(p=>`${p.cx},${p.cy}`).join(' ');
  const areaStr=pts.length>=2?`${pts[0].cx},152 ${lineStr} ${pts[pts.length-1].cx},152`:'';
  return <div className="system-line-chart">
    <svg viewBox="0 0 760 185" role="img" aria-label={`${label} · สูงสุด ${fmtNum(max)} ${unit}`}>
      <defs>
        <linearGradient id="srAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.26"/>
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01"/>
        </linearGradient>
      </defs>
      {[0,0.5,1].map(p=><g key={p}>
        <line x1="44" x2="740" y1={y(max*p)} y2={y(max*p)} className="system-grid-line"/>
        <text x="36" y={y(max*p)+4} textAnchor="end">{fmtNum(max*p)}</text>
      </g>)}
      {areaStr&&<polygon points={areaStr} fill="url(#srAreaGrad)"/>}
      {lineStr&&<polyline points={lineStr} fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>}
      {pts.map(p=><g key={p.at}>
        <circle cx={p.cx} cy={p.cy} r={pts.length===1?4:2} fill="var(--accent)"/>
        <rect x={p.cx-5} y="20" width="10" height="136" fill="transparent"><title>{fmtClock(p.at)} · {fmtNum(p.val)} {unit}</title></rect>
      </g>)}
      <text x="44" y="176">{values.length?fmtClock(values[0].at):''}</text>
      <text x="740" y="176" textAnchor="end">{values.length?fmtClock(values[values.length-1].at):''}</text>
    </svg>
    {!known.length&&<p className="hint">ยังไม่มีข้อมูลคำขอในช่วงเวลานี้</p>}
  </div>;
}

function Bars({items,format,onChoose}:{items:{id:string;label:string;value:number|null}[];format:(n:number|null)=>string;onChoose:(id:string)=>void}){
  const sorted=items.slice().sort((a,b)=>(b.value||0)-(a.value||0)).slice(0,8);
  const max=Math.max(1,...sorted.map(i=>i.value||0));
  return <div className="system-bars">
    {sorted.length?sorted.map(item=><button type="button" key={item.id} onClick={()=>onChoose(item.id)} title={`${item.label} · ${format(item.value)}`}>
      <span className="system-bar-label">{item.label}</span>
      <span className="system-bar-track"><i style={{width:`${(item.value||0)/max*100}%`}}/></span>
      <strong>{format(item.value)}</strong>
    </button>):<p className="hint">ยังไม่มีข้อมูล</p>}
  </div>;
}

export default function SystemReportPanel(){
  const [data,setData]=useState<FullSystemReport>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [auto,setAuto]=useState(true);
  const [app,setApp]=useState('');
  const [table,setTable]=useState('');
  const [query,setQuery]=useState('');
  const [limit,setLimit]=useState(50);
  const [metric,setMetric]=useState<'requests'|'errors'|'latency'>('requests');
  const [barMetric,setBarMetric]=useState<'size'|'rows'|'requests'>('size');
  const [tableSort,setTableSort]=useState<'size'|'rows'|'index'|'requests'>('size');
  const [activeTab,setActiveTab]=useState<'tables'|'apps'>('tables');
  const last=useRef(0);

  useEffect(()=>{
    const abort=new AbortController();
    let pending=false;
    async function load(force=false){
      if(pending)return;
      pending=true;setBusy(true);
      try{
        const r=await fetch('/api/system-report'+(force?'?refresh=1':''),{signal:abort.signal,cache:'no-store'});
        const j=await r.json();
        if(!r.ok)throw Error(j.error||'โหลดรายงานไม่ได้');
        if(!abort.signal.aborted){setData(j);setError('');last.current=Date.now();}
      }catch(e){
        if(!abort.signal.aborted)setError((e as Error).message);
      }finally{
        pending=false;
        if(!abort.signal.aborted)setBusy(false);
      }
    }
    const refresh=()=>void load(true);
    const visible=()=>{if(!document.hidden&&auto&&Date.now()-last.current>10000)void load();};
    window.addEventListener('system-report-refresh',refresh);
    document.addEventListener('visibilitychange',visible);
    void load();
    const timer=auto?window.setInterval(()=>{if(!document.hidden)void load();},15000):undefined;
    return()=>{abort.abort();if(timer)clearInterval(timer);window.removeEventListener('system-report-refresh',refresh);document.removeEventListener('visibilitychange',visible);};
  },[auto]);

  useEffect(()=>{setTable('');setLimit(50);},[app]);
  useEffect(()=>{
    if(!data)return;
    if(app&&!data.inventory.apps.some(a=>a.id===app))setApp('');
    if(table&&!data.inventory.tables.some(t=>t.name===table&&(!app||t.app_ids.includes(app))))setTable('');
  },[data,app,table]);
  useEffect(()=>setLimit(50),[query,table,tableSort]);

  const {appCounts,tableCounts,pairCounts}=useMemo(()=>{
    const ac=new Map<string,RequestCounts>(),tc=new Map<string,RequestCounts>(),pc=new Map<string,RequestCounts>();
    if(!data)return {appCounts:ac,tableCounts:tc,pairCounts:pc};
    for(const bucket of data.traffic.buckets){
      for(const group of bucket.groups){
        const add=(map:Map<string,RequestCounts>,key:string)=>map.set(key,sumCounts([map.get(key)||zero(),group]));
        if(group.app_id)add(ac,group.app_id);
        if(group.table){add(tc,group.table);if(group.app_id)add(pc,JSON.stringify([group.app_id,group.table]));}
      }
    }
    return {appCounts:ac,tableCounts:tc,pairCounts:pc};
  },[data]);

  if(!data){
    return <section className="system-report" aria-label="รายงานระบบและเซิร์ฟเวอร์">
      {error?<div className="err" role="alert">{error} <button onClick={()=>window.dispatchEvent(new Event('system-report-refresh'))}>ลองใหม่</button></div>:<p role="status">กำลังโหลดรายงานระบบและเซิร์ฟเวอร์…</p>}
    </section>;
  }

  const {inventory,server,traffic,postgres,storage,logs,backup}=data;
  const db=inventory.database,mem=server.memory,isPg=(data.provider||db.engine||'').toLowerCase().includes('postgres');
  const groupCounts=(appId:string,tableName='')=>(appId&&tableName?pairCounts.get(JSON.stringify([appId,tableName])):appId?appCounts.get(appId):tableName?tableCounts.get(tableName):sumCounts(traffic.buckets.map(b=>b.total)))||zero();

  const appTables=inventory.tables.filter(t=>!app||t.app_ids.includes(app));
  const filteredTables=appTables
    .filter(t=>(!table||t.name===table)&&(t.name+' '+t.label).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .slice()
    .sort((a,b)=>{
      if(tableSort==='rows')return (b.rows||0)-(a.rows||0);
      if(tableSort==='index')return (b.index_bytes||0)-(a.index_bytes||0);
      if(tableSort==='requests')return groupCounts(app,b.name).requests-groupCounts(app,a.name).requests;
      return (b.total_bytes||0)-(a.total_bytes||0)||(b.rows||0)-(a.rows||0);
    });

  const series=traffic.buckets.map(b=>{
    const c=app||table?sumCounts(b.groups.filter(g=>(!app||g.app_id===app)&&(!table||g.table===table))):b.total;
    return {at:b.at,value:b.at+60000<traffic.started_at?null:metric==='latency'?(c.requests?c.duration_ms/c.requests:null):metric==='errors'?c.errors:c.requests};
  });
  const counts=app||table?groupCounts(app,table):sumCounts(traffic.buckets.map(b=>b.total));
  const selectedApp=inventory.apps.find(a=>a.id===app);

  const hostRamPct=mem.host_total_bytes>0?(mem.host_used_bytes/mem.host_total_bytes)*100:0;
  const diskPct=server.disk?.used_pct??0;
  const connTotal=server.connections.total_connections??server.connections.server_active_connections??0;
  const connMax=server.connections.max_connections??postgres?.max_connections??100;
  const connPct=connMax>0?(connTotal/connMax)*100:0;
  const hasWarnings=inventory.warnings.length>0;

  const barValue=(item:{id?:string;name?:string;total_bytes:number|null;rows:number|null})=>
    barMetric==='size'?item.total_bytes:barMetric==='rows'?item.rows:groupCounts(item.id||app,item.name).requests;

  return <section className="system-report" aria-label="รายงานระบบและเซิร์ฟเวอร์">
    {/* Top Status Bar */}
    <div className="sr-hero-bar">
      <div className="sr-hero-left">
        <span className={`sr-status-pill ${error?'is-error':hasWarnings?'is-warn':'is-ok'}`}>
          <i/>{error?'เชื่อมต่อรายงานไม่ได้':hasWarnings?'ออนไลน์ · มีคำเตือน':'ระบบทำงานปกติ (Healthy)'}
        </span>
        <span className="sr-engine-pill">
          <Icon name="database" width="14" height="14"/>
          {postgres?`PostgreSQL ${postgres.version.split(' ')[0]}`:db.version}
        </span>
        {storage&&<span className="sr-engine-pill">Media: {storage.backend.toUpperCase()}</span>}
        <span className="sr-meta-time">อัปเดตล่าสุด {fmtClock(data.checked_at)} · Ping DB {fmtNum(server.database_latency_ms)} ms</span>
      </div>
      <div className="system-refresh">
        <label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>อัปเดตอัตโนมัติ (15 วินาที)</label>
        <button type="button" className="primary" disabled={busy} onClick={()=>window.dispatchEvent(new Event('system-report-refresh'))} aria-label="รีเฟรชรายงาน">
          {busy?<span className="app-loading-spinner"/>:<Icon name="refresh" width="15" height="15"/>}รีเฟรช
        </button>
      </div>
    </div>

    {error&&<p role="alert" className="err">{error} · กำลังแสดงข้อมูลล่าสุดที่โหลดสำเร็จ</p>}
    {hasWarnings&&<div className="system-warning" role="status"><strong>ข้อควรตรวจสอบ:</strong> {inventory.warnings.join(' · ')}</div>}

    {/* 6 KPI Hero Cards */}
    <div className="sr-kpi-grid">
      <article className="sr-card">
        <div className="sr-card-head"><span>เซิร์ฟเวอร์ &amp; CPU</span><Icon name="monitor" width="16" height="16"/></div>
        <strong className={error?'system-unavailable':'system-online'}>{error?'ออฟไลน์':'ออนไลน์'}</strong>
        <small>
          {server.platform} ({server.arch}) · Node {server.node_version}<br/>
          {server.cpu_cores?`${server.cpu_cores} Cores`:''}{server.load_avg?` · Load ${server.load_avg.join(' / ')}`:''}<br/>
          Uptime: {fmtUptime(server.process_uptime_seconds)}
        </small>
      </article>

      <article className="sr-card">
        <div className="sr-card-head"><span>หน่วยความจำ (RAM)</span><span className="sr-pct">{fmtNum(hostRamPct)}%</span></div>
        <strong>{fmtBytes(mem.host_used_bytes)} <small>/ {fmtBytes(mem.host_total_bytes)}</small></strong>
        <Meter pct={hostRamPct}/>
        <small>
          Process RSS: {fmtBytes(mem.process_rss_bytes)}<br/>
          V8 Heap: {fmtBytes(mem.heap_used_bytes??mem.process_heap_used_bytes)} / {fmtBytes(mem.heap_total_bytes??null)}
        </small>
      </article>

      <article className="sr-card">
        <div className="sr-card-head"><span>พื้นที่ดิสก์ (Disk)</span><span className={`sr-pct ${diskPct>=90?'is-danger':diskPct>=80?'is-warn':''}`}>{server.disk?`${fmtNum(diskPct)}%`:'—'}</span></div>
        <strong>{server.disk?fmtBytes(server.disk.used_bytes):'—'} <small>{server.disk?`/ ${fmtBytes(server.disk.total_bytes)}`:''}</small></strong>
        <Meter pct={diskPct}/>
        <small>{server.disk?`พื้นที่ว่างคงเหลือ ${fmtBytes(server.disk.free_bytes)}`:'ไม่รองรับการอ่านพื้นที่ดิสก์บนระบบนี้'}</small>
      </article>

      <article className="sr-card">
        <div className="sr-card-head"><span>ฐานข้อมูลหลัก ({isPg?'PostgreSQL':'SQLite'})</span>{postgres&&<span className={`sr-badge ${postgres.cache_hit_pct>=98?'is-ok':'is-warn'}`}>Cache Hit {fmtNum(postgres.cache_hit_pct)}%</span>}</div>
        <strong>{fmtBytes(db.allocated_bytes)}</strong>
        <small>
          {fmtInt(inventory.apps.length)} แอพ · {fmtInt(db.table_count)} ตาราง · {fmtInt(db.rows)} แถว<br/>
          {postgres?`Indexes ทั้งหมด ${fmtInt(postgres.total_indexes)} ตัว · Data ${fmtBytes(db.data_bytes)} / Index ${fmtBytes(db.index_bytes)}`:`Data ${fmtBytes(db.data_bytes)} · Index ${fmtBytes(db.index_bytes)}`}
        </small>
      </article>

      <article className="sr-card">
        <div className="sr-card-head"><span>การเชื่อมต่อ DB</span><span className="sr-pct">{isPg?`${fmtInt(connTotal)} / ${fmtInt(connMax)}`:'—'}</span></div>
        <strong>{isPg?`${fmtInt(server.connections.server_active_connections??0)} Active`:'SQLite Local'} <small>{isPg?`· ${fmtInt(server.connections.idle_connections??0)} Idle`:''}</small></strong>
        <Meter pct={isPg?connPct:0}/>
        <small>
          {postgres?`shared_buffers=${postgres.shared_buffers} · work_mem=${postgres.work_mem}`:`API กำลังทำงาน ${traffic.active_requests}`}<br/>
          {postgres?`random_page_cost=${postgres.random_page_cost} · slow_log=${postgres.log_min_duration_statement}`:''}
        </small>
      </article>

      <article className="sr-card">
        <div className="sr-card-head"><span>ไฟล์มีเดีย &amp; คิวงาน</span><span className="sr-badge is-ok">{storage?storage.backend.toUpperCase():'DB'}</span></div>
        <strong>{storage?fmtBytes(storage.logical_bytes):'—'} <small>{storage?`(${fmtInt(storage.total_objects)} ไฟล์)`:''}</small></strong>
        <small>
          {storage?`รูป ${fmtInt(storage.images)} · ไฟล์ ${fmtInt(storage.files)} · ใน PG: ${fmtBytes(storage.pg_bytes)}`:''}<br/>
          {server.queues?`PDF Queue: ${server.queues.pdf.active}/${server.queues.pdf.maxConcurrency} (รอ ${server.queues.pdf.queued}) · Auto: ${server.queues.automation.active}/${server.queues.automation.maxConcurrency}`:''}
        </small>
      </article>
    </div>

    {/* 3 Infrastructure Detail Strips */}
    <div className="sr-infra-grid">
      <article className="sr-infra-card">
        <h3><Icon name="database" width="15" height="15"/>ประสิทธิภาพฐานข้อมูล {isPg?'PostgreSQL 17':'SQLite'}</h3>
        <div className="sr-kv-list">
          <div><span>Data Size (ตารางธุรกิจ)</span><strong>{fmtBytes(db.data_bytes)}</strong></div>
          <div><span>Index Size (ดัชนีทั้งหมด)</span><strong>{fmtBytes(db.index_bytes)}</strong></div>
          <div><span>ตารางระบบ / Overhead</span><strong>{fmtBytes(db.other_bytes)}</strong></div>
          {postgres&&<>
            <div><span>Transactions (Commit / Rollback)</span><strong>{fmtInt(postgres.xact_commit)} / {fmtInt(postgres.xact_rollback)}</strong></div>
            <div><span>Deadlocks / Temp Disk</span><strong className={postgres.deadlocks>0?'system-error':''}>{fmtInt(postgres.deadlocks)} / {fmtBytes(postgres.temp_bytes)}</strong></div>
            <div><span>PostgreSQL Uptime</span><strong>{fmtUptime(postgres.uptime_seconds)}</strong></div>
            <div><span>Encoding / Collation</span><strong>{postgres.encoding} · {postgres.collation}</strong></div>
          </>}
        </div>
      </article>

      <article className="sr-infra-card">
        <h3><Icon name="folder" width="15" height="15"/>พื้นที่จัดเก็บสื่อ &amp; การล้าง Log อัตโนมัติ</h3>
        <div className="sr-kv-list">
          <div><span>โหมดจัดเก็บสื่อ (Media)</span><strong>{storage?`${storage.backend.toUpperCase()} (${storage.target})`:'—'}</strong></div>
          <div><span>ย้ายออกนอก DB / เหลือใน PG</span><strong>{storage?`${fmtBytes(storage.external_bytes)} / ${fmtBytes(storage.pg_bytes)}`:'—'}</strong></div>
          {logs&&<>
            <div><span>บันทึกการใช้งาน (_app_usage)</span><strong>{fmtInt(logs.app_usage.rows)} แถว ({fmtBytes(logs.app_usage.bytes)}) · เก็บ {logs.app_usage.retention_days} วัน</strong></div>
            <div><span>ประวัติการแก้ไข (_audit_log)</span><strong>{fmtInt(logs.audit_log.rows)} แถว ({fmtBytes(logs.audit_log.bytes)}) · เก็บ {logs.audit_log.retention_days>0?`${logs.audit_log.retention_days} วัน`:'ไม่ลบอัตโนมัติ'}</strong></div>
          </>}
          <div><span>ผู้ใช้งานทั้งหมดในระบบ</span><strong>{fmtInt(data.counts?.users)} บัญชี</strong></div>
        </div>
      </article>

      <article className="sr-infra-card">
        <div className="sr-infra-head">
          <h3><Icon name="check" width="15" height="15"/>การสำรองข้อมูล &amp; คิวประมวลผล</h3>
          <Link href="/backups" className="sr-inline-link">จัดการสำรองข้อมูล →</Link>
        </div>
        <div className="sr-kv-list">
          <div><span>ไฟล์สำรองล่าสุด</span><strong>{backup?backup.name:'ยังไม่มีไฟล์สำรองอัตโนมัติ'}</strong></div>
          <div><span>ขนาด / เวลาสำรอง</span><strong>{backup?`${fmtBytes(backup.size_bytes)} · ${fmtDateTime(backup.modified_at)}`:'—'}</strong></div>
          {server.queues&&<>
            <div><span>คิวสร้าง PDF (Playwright)</span><strong>ทำงาน {server.queues.pdf.active}/{server.queues.pdf.maxConcurrency} · รอคิว {server.queues.pdf.queued}/{server.queues.pdf.maxQueue}</strong></div>
            <div><span>คิว Automation</span><strong>ทำงาน {server.queues.automation.active}/{server.queues.automation.maxConcurrency} · รอคิว {server.queues.automation.queued}/{server.queues.automation.maxQueue}</strong></div>
          </>}
          <div><span>API กำลังประมวลผลขณะนี้</span><strong>{fmtInt(traffic.active_requests)} คำขอ</strong></div>
        </div>
      </article>
    </div>

    {/* Filter & Real-time API Traffic */}
    <div className="system-filter-row">
      <div>
        <label htmlFor="report-app">กรองตามแอพ</label>
        <SearchSelect id="report-app" value={app} onChange={e=>setApp(e.target.value)}>
          <option value="">ทุกแอพ ({inventory.apps.length})</option>
          {inventory.apps.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
        </SearchSelect>
      </div>
      <div>
        <label htmlFor="report-table">กรองตามตารางข้อมูล</label>
        <SearchSelect id="report-table" value={table} onChange={e=>setTable(e.target.value)}>
          <option value="">ทุกตาราง ({appTables.length})</option>
          {appTables.map(t=><option value={t.name} key={t.name}>{t.label}</option>)}
        </SearchSelect>
      </div>
      <p className="hint">{selectedApp?selectedApp.label:'ภาพรวมทั้งระบบ'} · ข้อมูลทราฟฟิกย้อนหลัง 60 นาที (เริ่มเก็บ {fmtClock(traffic.started_at)})</p>
    </div>

    <div className="system-traffic-summary">
      <span>คำขอ API ทั้งหมด <strong>{fmtInt(counts.requests)}</strong></span>
      <span>อ่าน (GET) <strong>{fmtInt(counts.reads)}</strong></span>
      <span>เขียน (POST/PUT/DEL) <strong>{fmtInt(counts.writes)}</strong></span>
      <span>HTTP ผิดพลาด <strong className={counts.errors?'system-error':''}>{fmtInt(counts.errors)}</strong></span>
      <span>เวลาตอบกลับเฉลี่ย <strong>{fmtNum(counts.requests?counts.duration_ms/counts.requests:0)} ms</strong></span>
    </div>

    <article className="system-chart-panel">
      <div className="system-panel-heading">
        <h2>ปริมาณการใช้งาน API{table?' · '+(appTables.find(t=>t.name===table)?.label||table):''}</h2>
        <div className="system-segments" aria-label="ประเภทกราฟ">
          {([['requests','คำขอ API'],['latency','เวลาตอบกลับ (ms)'],['errors','ข้อผิดพลาด']] as const).map(([key,label])=>
            <button key={key} aria-pressed={metric===key} onClick={()=>setMetric(key)}>{label}</button>
          )}
        </div>
      </div>
      <AreaLineChart values={series} label={metric==='latency'?'เวลาตอบกลับเฉลี่ยต่อนาที':metric==='errors'?'HTTP 4xx/5xx ต่อนาที':'คำขอ API ต่อนาที'} unit={metric==='latency'?'ms':'คำขอ/นาที'}/>
    </article>

    {/* Top 8 Comparisons */}
    <div className="system-panel-heading system-bar-heading">
      <h2>จัดอันดับแอพและตารางข้อมูล</h2>
      <div className="system-segments" aria-label="ข้อมูลเปรียบเทียบ">
        {([['size','ขนาดข้อมูล'],['rows','จำนวนแถว'],['requests','คำขอ API']] as const).map(([key,label])=>
          <button key={key} aria-pressed={barMetric===key} onClick={()=>setBarMetric(key)}>{label}</button>
        )}
      </div>
    </div>
    <div className="system-chart-grid">
      <article className="system-chart-panel">
        <h3>แอพ · สูงสุด 8 อันดับ</h3>
        <Bars items={inventory.apps.filter(a=>!app||a.id===app).map(a=>({id:a.id,label:a.label,value:barValue(a)}))} format={barMetric==='size'?fmtBytes:fmtInt} onChoose={id=>setApp(id)}/>
      </article>
      <article className="system-chart-panel">
        <h3>ตารางข้อมูล · สูงสุด 8 อันดับ</h3>
        <Bars items={appTables.filter(t=>!table||t.name===table).map(t=>({id:t.name,label:t.label,value:barValue(t)}))} format={barMetric==='size'?fmtBytes:fmtInt} onChoose={id=>setTable(id)}/>
      </article>
    </div>

    {/* Tabbed Inventory Tables */}
    <div className="system-panel-heading sr-inventory-head">
      <div className="system-segments" role="tablist" aria-label="มุมมองคลังข้อมูล">
        <button role="tab" aria-selected={activeTab==='tables'} aria-pressed={activeTab==='tables'} onClick={()=>setActiveTab('tables')}>ตารางข้อมูลทั้งหมด ({fmtInt(filteredTables.length)})</button>
        <button role="tab" aria-selected={activeTab==='apps'} aria-pressed={activeTab==='apps'} onClick={()=>setActiveTab('apps')}>สรุปแยกตามแอพ ({fmtInt(inventory.apps.length)})</button>
      </div>
      {activeTab==='tables'&&<div className="sr-table-tools">
        <div className="search-box"><Icon name="search"/><input aria-label="ค้นหาตารางในรายงาน" placeholder="ค้นหาชื่อตาราง…" value={query} onChange={e=>setQuery(e.target.value)}/></div>
        <SearchSelect aria-label="เรียงตารางตาม" value={tableSort} onChange={e=>setTableSort(e.target.value as typeof tableSort)}>
          <option value="size">เรียงตามขนาดรวม</option>
          <option value="rows">เรียงตามจำนวนแถว</option>
          <option value="index">เรียงตามขนาด Index</option>
          <option value="requests">เรียงตามคำขอ API</option>
        </SearchSelect>
      </div>}
    </div>

    {activeTab==='apps'?(
      <div className="system-table-wrap">
        <table>
          <thead><tr><th>แอพ</th><th>ตาราง</th><th>จำนวนแถว</th><th>Data Size</th><th>Index Size</th><th>ขนาดรวม</th><th>การตั้งค่าแอพ</th><th>API / 60 นาที</th></tr></thead>
          <tbody>
            {inventory.apps.filter(a=>!app||a.id===app).map(a=><tr key={a.id}>
              <td><button className="system-link" onClick={()=>setApp(a.id)}>{a.label}</button></td>
              <td>{fmtInt(a.table_count)}<small>ของแอพ {a.owned_tables} · ใช้ร่วม {a.shared_tables}</small></td>
              <td>{fmtInt(a.rows)}</td>
              <td>{fmtBytes(a.data_bytes)}</td>
              <td>{fmtBytes(a.index_bytes)}</td>
              <td><strong>{fmtBytes(a.total_bytes)}</strong></td>
              <td>{fmtBytes(a.config_bytes)}</td>
              <td>{fmtInt(groupCounts(a.id).requests)}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
    ):(
      <>
        <div className="system-table-wrap">
          <table>
            <thead><tr><th>ตาราง / แอพเจ้าของ</th><th>แถว</th><th>Data Size</th><th>Index Size</th><th>ขนาดรวม</th>{isPg&&<th>Indexes</th>}{isPg&&<th>Index Scan %</th>}{isPg&&<th>Dead Tuples</th>}<th>API / 60 นาที</th></tr></thead>
            <tbody>
              {filteredTables.slice(0,limit).map(t=>{
                const scans=(t.idx_scan||0)+(t.seq_scan||0);
                const idxPct=scans>0?Math.round(((t.idx_scan||0)/scans)*100):null;
                return <tr key={t.name}>
                  <td>
                    <button className="system-link" onClick={()=>setTable(t.name)}>{t.label}</button>
                    <small>{t.name} · {inventory.apps.find(a=>a.id===t.owner_app_id)?.label||t.owner_app_id}{t.app_ids.length>1?` · ใช้ร่วม ${t.app_ids.length} แอพ`:''}</small>
                  </td>
                  <td>{fmtInt(t.rows)}</td>
                  <td>{fmtBytes(t.data_bytes)}</td>
                  <td>{fmtBytes(t.index_bytes)}</td>
                  <td><strong>{fmtBytes(t.total_bytes)}</strong></td>
                  {isPg&&<td>{fmtInt(t.index_count)}</td>}
                  {isPg&&<td>{idxPct===null?'—':<span className={`sr-badge ${idxPct>=70?'is-ok':idxPct>=30?'is-warn':'is-muted'}`}>{idxPct}%</span>}</td>}
                  {isPg&&<td><span className={(t.dead_tuples||0)>5000?'system-error':''}>{fmtInt(t.dead_tuples)}</span></td>}
                  <td>{fmtInt(groupCounts(app,t.name).requests)}</td>
                </tr>;
              })}
            </tbody>
          </table>
          {!filteredTables.length&&<p className="system-empty">ไม่พบตารางข้อมูลที่ตรงเงื่อนไข</p>}
        </div>
        {filteredTables.length>limit&&<button className="system-load-more" onClick={()=>setLimit(n=>n+50)}>แสดงเพิ่ม 50 ตาราง ({fmtInt(Math.min(limit,filteredTables.length))}/{fmtInt(filteredTables.length)})</button>}
      </>
    )}
  </section>;
}
