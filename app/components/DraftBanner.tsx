"use client";
import {useEffect,useState} from 'react';
import Link from 'next/link';
import {clearRuntimeCache,invalidateRuntimeStorage} from '@/lib/runtime-cache';
import {useAuth} from './AuthProvider';
import './draft-banner.css';

type StagingBannerState={label:string;mode:string;prodAppId:string;prodLabel:string}|null;

export default function DraftBanner(){
 const {access}=useAuth();
 const [label,setLabel]=useState('');
 const [development,setDevelopment]=useState(false);
 const [staging,setStaging]=useState<StagingBannerState>(null);

 useEffect(()=>{
  if(!access.builder)return;
  let cancelled=false;
  fetch('/api/releases',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(j=>{
   if(cancelled||!j)return;
   if(j.provider==='postgresql'){
    // On PostgreSQL, Structure Plan drafts never switch the live workspace;
    // only show a banner when the builder is actively inside a Staging / Sandbox App.
    fetch('/api/releases/staging',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(st=>{
     if(cancelled)return;
     if(st?.is_staging&&st?.staging_of){
      setStaging({
       label:st.staging_of.label||'Staging',
       mode:st.staging_of.mode||'shared',
       prodAppId:st.staging_of.prod_app_id,
       prodLabel:st.staging_of.prod_label||'แอปจริง',
      });
     }else{
      setStaging(null);
     }
    }).catch(()=>{});
    return;
   }
   if(j.active){
    const active=j.items?.find((x:any)=>x.id===j.active);
    setLabel(active?.label||'ฉบับร่าง');
    setDevelopment(active?.workspace_mode==='development');
   }
  }).catch(()=>{});
  return()=>{cancelled=true;};
 },[access.builder]);

 if(staging){
  const isSandbox=staging.mode!=='shared';
  return <aside className="draft-banner draft-banner-compact" role="status"><details><summary title={staging.label}><span>{isSandbox?'Sandbox':'Staging'}</span><span className="draft-banner-label">{staging.label}</span></summary><div className="draft-banner-popover"><strong>{isSandbox?'พื้นที่พัฒนาโครงสร้าง (ตารางแยก)':'เวอร์ชันพัฒนา (Staging)'}: {staging.label}</strong><p>แยกจากแอปจริง “{staging.prodLabel}” · ยังไม่กระทบผู้ใช้จริง</p><Link href="/releases">ตรวจ Diff / เผยแพร่</Link><button onClick={async()=>{
   const r=await fetch('/api/applications',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'select',id:staging.prodAppId})});
   if(r.ok){
    clearRuntimeCache();
    await invalidateRuntimeStorage();
    try{localStorage.setItem('nocode:application',JSON.stringify({id:staging.prodAppId,at:Date.now()}));}catch{}
    location.assign('/releases');
   }
  }}>กลับแอปจริง</button></div></details></aside>;
 }

 if(!label)return null;
 return <aside className="draft-banner draft-banner-compact" role="status"><details><summary title={label}><span>{development?'พื้นที่พัฒนา':'ฉบับร่าง'}</span><span className="draft-banner-label">{label}</span></summary><div className="draft-banner-popover"><strong>{development?'พื้นที่พัฒนาโครงสร้าง':'ฉบับร่าง'}: {label}</strong><p>ข้อมูลทดลอง · ยังไม่เผยแพร่</p><Link href="/releases">จัดการเวอร์ชัน</Link><button onClick={async()=>{const r=await fetch('/api/releases',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'live'})});if(r.ok){try{localStorage.setItem('nocode:workspace',String(Date.now()));}catch{}if(development)location.assign('/data');else location.reload();}}}>กลับเวอร์ชันจริง</button></div></details></aside>;
}
