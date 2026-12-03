'use client';
import {useEffect,useMemo,useState} from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import {useSearchParams} from 'next/navigation';
import {useAuth} from '../components/AuthProvider';
import AppIcon from '../components/AppIcon';
import Icon,{type IconName} from '../components/Icon';
import DraftBanner from '../components/DraftBanner';
import SearchSelect from '../components/SearchSelect';
import ApplicationAccessEditor from './ApplicationAccessEditor';
import type {Application} from '@/lib/applications';

const AppOperationsManager=dynamic(()=>import('./AppOperationsManager'));
const CentralOverviewOps=dynamic(()=>import('./CentralOverviewOps'));
const ApplicationRolesEditor=dynamic(()=>import('./ApplicationRolesEditor'));
const UsersManager=dynamic(()=>import('../users/UsersManager'),{loading:()=> <p role="status">กำลังโหลดผู้ใช้…</p>});
const BackupManager=dynamic(()=>import('../backups/BackupManager'),{loading:()=> <p role="status">กำลังโหลดข้อมูลสำรอง…</p>});
const AuditLogManager=dynamic(()=>import('../audit-log/AuditLogManager'),{loading:()=> <p role="status">กำลังโหลดประวัติ…</p>});

const SECTIONS:{id:string;label:string;icon:IconName}[]=[
  {id:'overview',label:'ภาพรวม',icon:'grid'},
  {id:'users',label:'บัญชีผู้ใช้และ Builder',icon:'users'},
  {id:'members',label:'ผู้ใช้รายแอป',icon:'users'},
  {id:'datasets',label:'ตารางข้อมูลทั้งหมด',icon:'database'},
  {id:'access',label:'แอปและการเชื่อมต่อ',icon:'settings'},
  {id:'audit',label:'ประวัติการแก้ไข',icon:'clock'},
  {id:'backups',label:'สำรองทั้งระบบ',icon:'folder'},
  {id:'app-backups',label:'สำรองแยกแอป',icon:'database-backup'},
  {id:'files',label:'ไฟล์และรูปภาพ',icon:'image'},
  {id:'usage',label:'ประวัติใช้งานแอป',icon:'clock'},
];

type TableItem={
  name:string;label:string;owner_app_id:string;
  source_kind?:string;rows?:number;
  data_bytes?:number|null;index_bytes?:number|null;total_bytes?:number|null;index_count?:number|null;
};
type DatasetGrant={
  app_id:string;table_name:string;
  can_read:number;can_create?:number;can_update?:number;can_delete?:number;can_export?:number;
};
type Overview={
  apps:Application[];
  tables:TableItem[];
  datasets:DatasetGrant[];
  users:{total:number;active:number};
  roles:number;
};

const fmtInt=(n:number|null|undefined)=>n===null||n===undefined||!Number.isFinite(n)?'—':new Intl.NumberFormat('th-TH',{maximumFractionDigits:0}).format(n);
function fmtBytes(n:number|null|undefined){
  if(n===null||n===undefined||!Number.isFinite(n))return '—';
  if(n<=0)return '0 B';
  const units=['B','KB','MB','GB','TB'];
  const i=Math.min(4,Math.floor(Math.log(n)/Math.log(1024)));
  return new Intl.NumberFormat('th-TH',{maximumFractionDigits:i>=2?2:1}).format(n/1024**i)+' '+units[i];
}
function grantSummary(g:DatasetGrant){
  const flags:string[]=[];
  if(g.can_read)flags.push('อ่าน');
  if(g.can_create)flags.push('เพิ่ม');
  if(g.can_update)flags.push('แก้ไข');
  if(g.can_delete)flags.push('ลบ');
  if(g.can_export)flags.push('ส่งออก');
  return flags.join(', ');
}
function grantBadges(g:DatasetGrant){
  const list:[string,boolean,string][]=[
    ['R',!!g.can_read,'อ่าน'],
    ['C',!!g.can_create,'เพิ่ม'],
    ['U',!!g.can_update,'แก้ไข'],
    ['D',!!g.can_delete,'ลบ'],
    ['E',!!g.can_export,'ส่งออก'],
  ];
  return list.filter(([,on])=>on);
}

function AppChip({app,fallbackId,size='sm',onClick,title}:{app?:Application;fallbackId:string;size?:'xs'|'sm'|'md';onClick?:()=>void;title?:string}){
  const label=app?.label||fallbackId;
  const inner=<>
    <span className={`central-app-badge-icon is-${size}`} style={app?.icon_color?{color:app.icon_color}:undefined}>
      {app?<AppIcon settings={{icon:app.icon||'grid',icon_image:app.icon_image||''}} applicationId={app.id}/>:<Icon name="grid" width="13" height="13"/>}
    </span>
    <span className="central-app-badge-name">{label}</span>
  </>;
  if(onClick){
    return <button type="button" className={`central-app-chip is-clickable is-${size}`} onClick={onClick} title={title||label}>{inner}</button>;
  }
  return <span className={`central-app-chip is-${size}`} title={title||label}>{inner}</span>;
}

export default function CentralManagement({onChoose}:{onChoose:(app:Application,path:string)=>Promise<void>}){
  const {access}=useAuth(),params=useSearchParams(),requested=params.get('section')||'overview',section=SECTIONS.some(s=>s.id===requested)?requested:'overview';
  const [data,setData]=useState<Overview>(),[error,setError]=useState(''),[query,setQuery]=useState(''),[ownerFilter,setOwnerFilter]=useState(''),[sharedOnly,setSharedOnly]=useState(false),[tableSort,setTableSort]=useState<'label'|'rows'|'size'|'links'>('rows'),[managing,setManaging]=useState<Application>(),[revision,setRevision]=useState(0);

  useEffect(()=>{
    if(!access.owner)return;
    const abort=new AbortController();
    fetch('/api/applications?overview=1',{signal:abort.signal,cache:'no-store'})
      .then(async r=>{const j=await r.json();if(!r.ok)throw Error(j.error);setData(j);setError('');})
      .catch(e=>{if(!abort.signal.aborted)setError((e as Error).message);});
    return()=>abort.abort();
  },[access.owner,revision,section]);

  useEffect(()=>{setQuery('');setOwnerFilter('');setSharedOnly(false);},[section]);

  const appMap=useMemo(()=>new Map((data?.apps||[]).map(a=>[a.id,a])),[data]);
  const grantsByTable=useMemo(()=>{
    const map=new Map<string,DatasetGrant[]>();
    for(const g of data?.datasets||[]){
      if(!g.can_read)continue;
      const list=map.get(g.table_name)||[];
      list.push(g);
      map.set(g.table_name,list);
    }
    return map;
  },[data]);

  if(!access.owner)return null;
  const roleApp=data?.apps.find(a=>a.id===params.get('app'))||data?.apps[0];
  const href=(id:string)=>'/apps?tab=central&section='+id;
  const appFor=(id:string)=>appMap.get(id);

  const totalRows=(data?.tables||[]).reduce((s,t)=>s+(t.rows||0),0);
  const totalBytes=(data?.tables||[]).reduce((s,t)=>s+(t.total_bytes||0),0);
  const sharedTableCount=(data?.tables||[]).filter(t=>(grantsByTable.get(t.name)||[]).some(g=>g.app_id!==t.owner_app_id)).length;
  const activeGrantsCount=(data?.datasets||[]).filter(g=>g.can_read).length;

  const filteredTables=(data?.tables||[])
    .filter(t=>{
      if(ownerFilter&&t.owner_app_id!==ownerFilter)return false;
      const links=(grantsByTable.get(t.name)||[]).filter(g=>g.app_id!==t.owner_app_id);
      if(sharedOnly&&!links.length)return false;
      const q=query.trim().toLocaleLowerCase();
      if(!q)return true;
      const ownerLabel=appFor(t.owner_app_id)?.label||'';
      const linkedLabels=links.map(g=>appFor(g.app_id)?.label||'').join(' ');
      return (t.label+' '+t.name+' '+ownerLabel+' '+linkedLabels).toLocaleLowerCase().includes(q);
    })
    .slice()
    .sort((a,b)=>{
      if(tableSort==='rows')return (b.rows||0)-(a.rows||0);
      if(tableSort==='size')return (b.total_bytes||0)-(a.total_bytes||0);
      if(tableSort==='links'){
        const la=(grantsByTable.get(a.name)||[]).filter(g=>g.app_id!==a.owner_app_id).length;
        const lb=(grantsByTable.get(b.name)||[]).filter(g=>g.app_id!==b.owner_app_id).length;
        return lb-la||(b.rows||0)-(a.rows||0);
      }
      return a.label.localeCompare(b.label,'th');
    });

  const filteredApps=(data?.apps||[]).filter(a=>{
    const q=query.trim().toLocaleLowerCase();
    if(!q)return true;
    return (a.label+' '+(a.description||'')+' '+a.id).toLocaleLowerCase().includes(q);
  });

  return <section className="central-management" aria-label="การจัดการข้อมูลส่วนกลาง">
    <p className="central-scope-note"><Icon name="users"/>สำหรับเจ้าของ Builder / Admin สูงสุด · ข้อมูลส่วนนี้ใช้ร่วมกันทั้งระบบ</p>
    <DraftBanner/>
    <nav className="central-navigation" aria-label="เมนูข้อมูลส่วนกลาง">
      {SECTIONS.map(s=><Link key={s.id} href={href(s.id)} aria-current={section===s.id?'page':undefined}><Icon name={s.icon}/>{s.label}</Link>)}
    </nav>
    {error&&<p className="err" role="alert">{error}</p>}

    {['app-backups','files','usage'].includes(section)?<AppOperationsManager key={section} mode={section==='app-backups'?'backups':section as 'files'|'usage'}/>
      :section==='users'?<UsersManager central/>
      :section==='backups'?<BackupManager/>
      :section==='audit'?<AuditLogManager/>
      :!data&&!error?<p role="status">กำลังโหลดข้อมูลส่วนกลาง…</p>
      :data&&<>
        {section==='members'?(
          <>
            <div className="field central-role-app-picker">
              <label htmlFor="central-role-app">เลือกแอปเพื่อจัดการบทบาท</label>
              <SearchSelect id="central-role-app" value={roleApp?.id||''} onChange={e=>{location.assign('/apps?tab=central&section=members&app='+encodeURIComponent(e.target.value));}}>
                {data.apps.map(app=><option value={app.id} key={app.id}>{app.label}</option>)}
              </SearchSelect>
            </div>
            {roleApp&&<ApplicationRolesEditor key={roleApp.id} app={roleApp}/>}
          </>
        ):section==='overview'?(
          <>
            <div className="central-stat-grid">
              {[[data.apps.length,'แอป'],[data.tables.length,'ตารางข้อมูล'],[data.users.total,'ผู้ใช้'],[data.roles,'บทบาท']].map(([value,label])=><div key={String(label)}><strong>{fmtInt(Number(value))}</strong><span>{label}</span></div>)}
            </div>
            <div className="central-tool-grid">
              {SECTIONS.filter(s=>s.id!=='overview').map(s=><Link key={s.id} href={href(s.id)}><Icon name={s.icon}/><strong>{s.label}</strong><Icon name="chevron"/></Link>)}
              <a
                href={process.env.NEXT_PUBLIC_PGADMIN_URL || (typeof window !== 'undefined' ? `${window.location.protocol}//${window.location.hostname}:5050` : 'http://127.0.0.1:5050')}
                target="_blank"
                rel="noopener noreferrer"
                title="เปิด pgAdmin 4 สำหรับจัดการฐานข้อมูล PostgreSQL"
              >
                <Icon name="database"/>
                <strong>pgAdmin 4 (ฐานข้อมูล PostgreSQL)</strong>
                <Icon name="external"/>
              </a>
            </div>
            <CentralOverviewOps tables={data.tables} apps={data.apps}/>
            <p className="hint">จัดการบัญชีและข้อมูลร่วมกันจากหน้านี้ ส่วน View, Action, Automation และค่าตั้งค่าผู้ใช้อยู่ในการตั้งค่าของแต่ละแอป</p>
          </>
        ):section==='datasets'?(
          <div className="central-redesign">
            <div className="central-kpi-strip">
              <article><span>ตารางข้อมูลทั้งหมด</span><strong>{fmtInt(data.tables.length)}</strong><small>ครอบคลุม {fmtInt(data.apps.length)} แอป</small></article>
              <article><span>ตารางที่แชร์ข้ามแอป</span><strong>{fmtInt(sharedTableCount)}</strong><small>{fmtInt(activeGrantsCount)} การเชื่อมต่อสิทธิ์</small></article>
              <article><span>จำนวนแถวข้อมูลรวม</span><strong>{fmtInt(totalRows)}</strong><small>ข้อมูลจริงใน PostgreSQL</small></article>
              <article><span>ขนาดข้อมูล + ดัชนีรวม</span><strong>{fmtBytes(totalBytes)}</strong><small>ไม่รวมไฟล์รูปภาพภายนอก</small></article>
            </div>

            <div className="central-toolbar-card">
              <div className="central-toolbar-title">
                <h2>ตารางข้อมูลทั้งหมด <small>({fmtInt(filteredTables.length)} / {fmtInt(data.tables.length)})</small></h2>
                <p className="hint">แสดงตารางทุกแอปพร้อมรูปแอปเจ้าของ แอปที่เชื่อมใช้งาน จำนวนแถว และขนาดจริง</p>
              </div>
              <div className="central-toolbar-controls">
                <div className="search-box">
                  <Icon name="search"/>
                  <input aria-label="ค้นหาตารางข้อมูล" placeholder="ค้นหาชื่อตาราง หรือชื่อแอป…" value={query} onChange={e=>setQuery(e.target.value)}/>
                </div>
                <SearchSelect aria-label="กรองตามแอปเจ้าของ" value={ownerFilter} onChange={e=>setOwnerFilter(e.target.value)}>
                  <option value="">ทุกแอปเจ้าของ ({data.apps.length})</option>
                  {data.apps.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
                </SearchSelect>
                <SearchSelect aria-label="เรียงตารางตาม" value={tableSort} onChange={e=>setTableSort(e.target.value as typeof tableSort)}>
                  <option value="rows">เรียงตามจำนวนแถว</option>
                  <option value="size">เรียงตามขนาดรวม</option>
                  <option value="links">เรียงตามการแชร์ข้ามแอป</option>
                  <option value="label">เรียงตามชื่อตาราง (ก–ฮ)</option>
                </SearchSelect>
                <label className="central-toggle-chip">
                  <input type="checkbox" checked={sharedOnly} onChange={e=>setSharedOnly(e.target.checked)}/>
                  เฉพาะตารางที่แชร์
                </label>
              </div>
            </div>

            <div className="scroll central-table-wrap central-rich-table">
              <table>
                <thead>
                  <tr>
                    <th>ตารางข้อมูล</th>
                    <th>แอปเจ้าของ</th>
                    <th>แอปที่เชื่อมใช้งาน</th>
                    <th>จำนวนแถว</th>
                    <th>ขนาดรวม</th>
                    <th>จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTables.map(t=>{
                    const owner=appFor(t.owner_app_id);
                    const linked=(grantsByTable.get(t.name)||[]).filter(g=>g.app_id!==t.owner_app_id);
                    const isExternal=t.source_kind&&t.source_kind!=='INTERNAL_DATABASE';
                    return <tr key={t.name}>
                      <td>
                        <div className="central-table-name">
                          <strong>{t.label}</strong>
                          <span className="central-table-meta">
                            <code>{t.name}</code>
                            {isExternal&&<span className="central-mini-badge is-ext">External API</span>}
                            {linked.length>0&&<span className="central-mini-badge is-shared">แชร์ {linked.length} แอป</span>}
                          </span>
                        </div>
                      </td>
                      <td>
                        <AppChip app={owner} fallbackId={t.owner_app_id} size="sm" onClick={()=>setOwnerFilter(cur=>cur===t.owner_app_id?'':t.owner_app_id)} title={`กรองตารางของ ${owner?.label||t.owner_app_id}`}/>
                      </td>
                      <td>
                        {linked.length?(
                          <div className="central-linked-chips">
                            {linked.map(g=>{
                              const targetApp=appFor(g.app_id);
                              return <AppChip key={g.app_id} app={targetApp} fallbackId={g.app_id} size="xs" title={`${targetApp?.label||g.app_id} · สิทธิ์: ${grantSummary(g)}`} onClick={()=>targetApp&&setManaging(targetApp)}/>;
                            })}
                          </div>
                        ):<span className="central-muted">—</span>}
                      </td>
                      <td className="central-num"><strong>{fmtInt(t.rows)}</strong></td>
                      <td className="central-num">
                        <strong>{fmtBytes(t.total_bytes)}</strong>
                        {t.index_count!=null&&<small>{fmtInt(t.index_count)} idx · Data {fmtBytes(t.data_bytes)}</small>}
                      </td>
                      <td>
                        <div className="central-row-actions">
                          <button type="button" disabled={!owner} onClick={()=>owner&&void onChoose(owner,'/t/'+encodeURIComponent(t.name))}><Icon name="eye" width="14" height="14"/>ดูข้อมูล</button>
                          <button type="button" className="primary" disabled={!owner} onClick={()=>owner&&void onChoose(owner,'/t/'+encodeURIComponent(t.name)+'/edit')}><Icon name="settings" width="14" height="14"/>โครงสร้าง</button>
                        </div>
                      </td>
                    </tr>;
                  })}
                </tbody>
              </table>
              {!filteredTables.length&&<p className="central-empty">ไม่พบตารางข้อมูลที่ตรงเงื่อนไข</p>}
            </div>
          </div>
        ):(
          /* section === 'access' : แอปและการเชื่อมต่อ */
          <div className="central-redesign">
            <div className="central-kpi-strip">
              <article><span>แอปทั้งหมด</span><strong>{fmtInt(data.apps.length)}</strong><small>เปิดใช้งาน {fmtInt(data.apps.filter(a=>a.status==='active').length)} แอป</small></article>
              <article><span>ตารางข้อมูลทั้งหมด</span><strong>{fmtInt(data.tables.length)}</strong><small>แชร์ข้ามแอป {fmtInt(sharedTableCount)} ตาราง</small></article>
              <article><span>การเชื่อมต่อตาราง (Grants)</span><strong>{fmtInt(activeGrantsCount)}</strong><small>สิทธิ์เข้าถึงข้ามแอป</small></article>
              <article><span>ผู้ใช้งาน / บทบาท</span><strong>{fmtInt(data.users.total)}</strong><small>ใช้งานอยู่ {fmtInt(data.users.active)} · {fmtInt(data.roles)} บทบาท</small></article>
            </div>

            <div className="central-toolbar-card">
              <div className="central-toolbar-title">
                <h2>แอปและการเชื่อมต่อ <small>({fmtInt(filteredApps.length)} แอป)</small></h2>
                <p className="hint">ดูภาพรวมแอป ตารางที่เป็นเจ้าของ ตารางที่เชื่อมข้ามแอป และจัดการสิทธิ์การเข้าถึงจากจุดเดียว</p>
              </div>
              <div className="central-toolbar-controls">
                <div className="search-box">
                  <Icon name="search"/>
                  <input aria-label="ค้นหาแอปและการเชื่อมต่อ" placeholder="ค้นหาชื่อแอป หรือคำอธิบาย…" value={query} onChange={e=>setQuery(e.target.value)}/>
                </div>
              </div>
            </div>

            <div className="central-connect-grid">
              {filteredApps.map(app=>{
                const ownedTables=data.tables.filter(t=>t.owner_app_id===app.id);
                const incomingGrants=data.datasets.filter(g=>g.app_id===app.id&&g.can_read&&!ownedTables.some(t=>t.name===g.table_name));
                const outgoingCount=data.datasets.filter(g=>g.can_read&&g.app_id!==app.id&&ownedTables.some(t=>t.name===g.table_name)).length;
                const appRows=ownedTables.reduce((s,t)=>s+(t.rows||0),0);
                const appBytes=ownedTables.reduce((s,t)=>s+(t.total_bytes||0),0);

                return <article key={app.id} className="central-connect-card">
                  <div className="central-connect-head">
                    <span className="central-connect-avatar" style={app.icon_color?{color:app.icon_color}:undefined}>
                      <AppIcon settings={{icon:app.icon||'grid',icon_image:app.icon_image||''}} applicationId={app.id}/>
                    </span>
                    <div className="central-connect-title">
                      <div className="central-connect-title-row">
                        <h3 title={app.label}>{app.label}</h3>
                        <span className={`central-status-dot ${app.status==='active'?'is-active':'is-draft'}`}>{app.status==='active'?'เปิดใช้งาน':'ฉบับร่าง'}</span>
                      </div>
                      <p>{app.description||(app.id==='default'?'แอปเริ่มต้นของระบบ':'ไม่มีคำอธิบาย')}</p>
                    </div>
                  </div>

                  <div className="central-connect-stats">
                    <div><span>ตารางของแอป</span><strong>{fmtInt(ownedTables.length)}</strong></div>
                    <div><span>เชื่อมจากแอปอื่น</span><strong>{fmtInt(incomingGrants.length)}</strong></div>
                    <div><span>แชร์ออกไป</span><strong>{fmtInt(outgoingCount)}</strong></div>
                    <div><span>ข้อมูลรวม</span><strong>{fmtInt(appRows)} <small>({fmtBytes(appBytes)})</small></strong></div>
                  </div>

                  <div className="central-connect-section">
                    <h4>ตารางที่เชื่อมจากแอปอื่น ({incomingGrants.length})</h4>
                    {incomingGrants.length?(
                      <ul className="central-grant-list">
                        {incomingGrants.slice(0,6).map(g=>{
                          const tbl=data.tables.find(t=>t.name===g.table_name);
                          const srcApp=tbl?appFor(tbl.owner_app_id):undefined;
                          return <li key={g.table_name}>
                            <div className="central-grant-left">
                              <strong>{tbl?.label||g.table_name}</strong>
                              {srcApp&&<AppChip app={srcApp} fallbackId={tbl?.owner_app_id||''} size="xs"/>}
                            </div>
                            <div className="central-grant-rights">
                              {grantBadges(g).map(([code,,lbl])=><span key={code} className="central-right-pill" title={lbl}>{code}</span>)}
                            </div>
                          </li>;
                        })}
                        {incomingGrants.length>6&&<li className="central-grant-more">+{incomingGrants.length-6} ตารางเพิ่มเติม (กด “ตารางและสิทธิ์” เพื่อดูทั้งหมด)</li>}
                      </ul>
                    ):<p className="central-grant-empty">ยังไม่ได้เชื่อมตารางจากแอปอื่น</p>}
                  </div>

                  <div className="central-connect-actions">
                    <button type="button" className="primary" onClick={()=>setManaging(app)}><Icon name="database" width="15" height="15"/>ตารางและสิทธิ์</button>
                    <button type="button" onClick={()=>void onChoose(app,'/settings')}><Icon name="settings" width="15" height="15"/>ตั้งค่าแอป</button>
                    <button type="button" onClick={()=>void onChoose(app,'/run')}><Icon name="chevron" width="15" height="15"/>เปิดแอป</button>
                  </div>
                </article>;
              })}
            </div>
            {!filteredApps.length&&<p className="central-empty">ไม่พบแอปที่ตรงเงื่อนไข</p>}
          </div>
        )}
      </>}
    {managing&&<ApplicationAccessEditor app={managing} onClose={()=>{setManaging(undefined);setRevision(r=>r+1);}} onCreateTable={()=>void onChoose(managing,'/data?new=1')}/>}
  </section>;
}
