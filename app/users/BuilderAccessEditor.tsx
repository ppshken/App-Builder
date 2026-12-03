'use client';
import {useState} from 'react';
import AppIcon from '../components/AppIcon';
import type {IconName} from '../components/Icon';
import SearchSelect from '../components/SearchSelect';
import ConfirmDialog from '../components/ConfirmDialog';

export type BuilderSecurity={
  separated:boolean;
  apps:{id:string;label:string;icon?:string;icon_image?:string;icon_color?:string}[];
  builders:{app_id:string;user_id:number}[];
  basic_role?:string;
};

export default function BuilderAccessEditor({security,users,busy,onSave,error}:{
  security:BuilderSecurity;
  users:{id:number;name:string;email:string;username?:string;department?:string;role:string;active:number}[];
  busy:boolean;
  error?:string;
  onSave:(body:Record<string,unknown>,message:string)=>Promise<boolean>;
}){
  const [app,setApp]=useState(security.apps[0]?.id||'');
  const [confirm,setConfirm]=useState(false);
  const [query,setQuery]=useState('');
  const [onlyDevelopers,setOnlyDevelopers]=useState(true);
  const [pending,setPending]=useState<Record<string,boolean>>({});

  const selectedApp=security.apps.find(a=>a.id===app);
  const devCount=users.filter(u=>u.role==='developer').length;
  const assignedCount=security.builders.filter(b=>b.app_id===app).length;

  const filteredUsers=users.filter(u=>{
    if(onlyDevelopers&&u.role!=='developer'&&u.role!=='owner')return false;
    const hay=[String(u.id),u.name,u.email,u.username||'',u.department||''].join(' ').toLowerCase();
    return hay.includes(query.trim().toLowerCase());
  });

  return <div className="builder-access-editor">
    <p className="hint">เลือกแอปเพื่อกำหนดสิทธิ์ให้บัญชีประเภท <strong>นักพัฒนา</strong> · นักพัฒนาจะจัดการได้ทุกอย่างของแอปที่กำหนด รวมถึงเพิ่มบทบาทและกำหนดผู้ใช้รายแอป · <a href="/apps?tab=central&section=members">ไปที่ผู้ใช้รายแอป</a></p>
    {!security.separated?(
      <section className="application-dataset">
        <div>
          <h3>ย้ายสิทธิ์เดิมเป็นสิทธิ์รายแอป</h3>
          <p>คัดลอกสิทธิ์ตาราง กฎแถว และ Action ของผู้ใช้เดิมไปยังแต่ละแอป พร้อมแยกผู้พัฒนาแอปออกมา บัญชีและข้อมูลเดิมยังอยู่ครบ</p>
          <p className="hint">หลังย้าย ผู้ใช้ใหม่ต้องได้รับบทบาทในแอปก่อนเข้าใช้งาน เจ้าของ Builder ยังจัดการได้ทุกส่วน</p>
          <button className="primary" disabled={busy} onClick={()=>setConfirm(true)}>ย้ายสิทธิ์เดิมและแยกการจัดการ</button>
        </div>
      </section>
    ):(
      <>
        <div className="builder-app-picker-bar">
          {selectedApp&&<span className="central-app-badge-icon is-sm" style={selectedApp.icon_color?{color:selectedApp.icon_color}:undefined}>
            <AppIcon settings={{icon:(selectedApp.icon||'grid') as IconName,icon_image:selectedApp.icon_image||''}} applicationId={selectedApp.id}/>
          </span>}
          <div className="field" style={{flex:1,margin:0}}>
            <label htmlFor="builder-access-app">แอปที่ต้องการกำหนดนักพัฒนา</label>
            <SearchSelect id="builder-access-app" disabled={busy} value={app} onChange={e=>setApp(e.target.value)}>
              {security.apps.map(a=><option value={a.id} key={a.id}>{a.label}</option>)}
            </SearchSelect>
          </div>
          <span className="badge blue">นักพัฒนาในแอปนี้: {assignedCount} คน</span>
        </div>

        <p className="field-help">นักพัฒนาที่ได้รับสิทธิ์ในแอปนี้สามารถจัดการโครงสร้างตาราง View สูตร Action การตั้งค่า รวมถึงสร้าง/แก้ไขบทบาทและกำหนดผู้ใช้รายแอปของแอปนี้ได้</p>

        <div className="builder-access-filters">
          <input aria-label="ค้นหานักพัฒนา" placeholder="ค้นหา ID, ชื่อ, อีเมล หรือแผนก…" value={query} onChange={e=>setQuery(e.target.value)}/>
          <label className="users-check" style={{margin:0}}>
            <input type="checkbox" checked={onlyDevelopers} onChange={e=>setOnlyDevelopers(e.target.checked)}/>
            แสดงเฉพาะนักพัฒนา ({devCount} บัญชี)
          </label>
        </div>

        <div className="application-app-members">
          {filteredUsers.map(u=>{
            const isOwner=u.role==='owner';
            const isDev=u.role==='developer';
            const checked=pending[app+':'+u.id]??security.builders.some(g=>g.app_id===app&&g.user_id===u.id);
            return <article key={u.id}>
              <div>
                <strong><span className="builder-user-id">#{u.id}</span> {u.name} {isDev&&<span className="badge purple">นักพัฒนา</span>}</strong>
                <small>{u.username||u.email}{u.department?' · '+u.department:''}{!u.active?' · ปิดบัญชี':''}</small>
              </div>
              {isOwner?<span className="badge blue">เจ้าของ Builder · ทุกแอป</span>:(
                <label className="users-check">
                  <input type="checkbox" disabled={busy||!app} aria-label={'พัฒนาแอป '+u.name} checked={checked} onChange={async e=>{
                    const key=app+':'+u.id,value=e.target.checked;
                    setPending(p=>({...p,[key]:value}));
                    try{await onSave({op:'set_application_builder',app_id:app,user_id:u.id,can_manage:value},'บันทึกสิทธิ์นักพัฒนาแอปแล้ว');}
                    finally{setPending(p=>{const next={...p};delete next[key];return next;});}
                  }}/>
                  พัฒนาแอปนี้
                </label>
              )}
            </article>;
          })}
          {!filteredUsers.length&&<p className="hint" style={{padding:'12px 0'}}>
            {onlyDevelopers&&devCount===0?'ยังไม่มีบัญชีประเภท “นักพัฒนา” — เปลี่ยนประเภทบัญชีผู้ใช้เป็น “นักพัฒนา” ในแท็บ ผู้ใช้ ก่อนกำหนดสิทธิ์ที่นี่':'ไม่พบบัญชีที่ตรงเงื่อนไข'}
          </p>}
        </div>
      </>
    )}
    {confirm&&<ConfirmDialog titleId="builder-migrate-title" busy={busy} onCancel={()=>setConfirm(false)}>
      <h2 id="builder-migrate-title">แยกสิทธิ์ Builder และสิทธิ์รายแอป</h2>
      <p>รักษาสิทธิ์ของผู้ใช้เดิมและการตั้งค่ารายแอปที่กำหนดไว้แล้ว ระบบจะสำรองข้อมูลก่อนย้าย เมื่อสำเร็จจะหยุดใช้สิทธิ์ข้อมูลจากบทบาทส่วนกลาง</p>
      <div className="row">
        {error&&<p className="err" role="alert">{error}</p>}
        <button disabled={busy} onClick={()=>setConfirm(false)}>ยกเลิก</button>
        <button className="primary" disabled={busy} onClick={async()=>{if(await onSave({op:'separate_builder_security'},'ย้ายสิทธิ์เรียบร้อยแล้ว จัดการสิทธิ์ข้อมูลที่ผู้ใช้รายแอปได้เลย'))setConfirm(false);}}>ยืนยันย้ายสิทธิ์</button>
      </div>
    </ConfirmDialog>}
  </div>;
}
