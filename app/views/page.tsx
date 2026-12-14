"use client";
import ViewDisplayNameEditor from "@/app/components/ViewDisplayNameEditor";
import MenuOrderDialog from '@/app/components/MenuOrderDialog';
import EditorDialog from '@/app/components/EditorDialog';
import CustomPageDisplayEditor from '@/app/components/CustomPageDisplayEditor';
import CustomPageDesigner from '@/app/components/CustomPageDesigner';
import {emptyCustomPage} from '@/lib/custom-page';
import GroupByEditor from "@/app/components/GroupByEditor";
import {viewGroups} from "@/lib/view-groups";
import {viewNameError} from "@/lib/view-names";
import SearchSelect from "@/app/components/SearchSelect";
import AppLoading from "@/app/components/AppLoading";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Column } from "@/lib/columns";
import { INLINE_VIEW_KINDS, withViewDraft, menuViewGroups, AppView, VIEW_KINDS, VIEW_POSITIONS, VIEW_CATEGORIES, viewCategory, VIEW_ICONS, viewIcon } from "@/lib/views";
import IconPicker from "@/app/components/IconPicker";
import ViewConditionEditor from "@/app/components/ViewConditionEditor";
import ConfirmDialog from "@/app/components/ConfirmDialog";
import RelatedDisplayEditor from "@/app/components/RelatedDisplayEditor";
import type {RelatedList} from "@/lib/lists";
import DetailColumnEditor from '@/app/components/DetailColumnEditor';
import ColumnDragHandle from '@/app/components/ColumnDragHandle';
import ViewDisplayEditor from "@/app/components/ViewDisplayEditor";
import DesignerPreview from "@/app/components/DesignerPreview";
import Icon, { IconName } from "@/app/components/Icon";
import type { Slice } from "@/lib/automation";
import { useAuth } from "@/app/components/AuthProvider";
import { useAppSettings, settingsChanged } from "@/app/components/AppSettingsProvider";
import { aiViewDraft } from "@/lib/ai-view-draft";
import PublicFormManager from "@/app/components/PublicFormManager";
type Table = { name: string; label: string; columns: Column[]; related?: RelatedList[] };
const kindIcon = (kind: string): IconName => kind === "map" ? "map" : kind === "chart" ? "chart-bar" : kind === "calendar" ? "calendar" : kind === "timeline" ? "clock" : kind === "gallery" ? "image" : kind === "pivot" ? "table" : kind === "kanban" ? "folder" : ["dashboard","custom"].includes(kind) ? "grid" : kind === "table" ? "table" : kind === "form" ? "edit" : kind === "detail" ? "eye" : "list";
export default function ViewsPage() {
  const { workspace } = useAuth();
  const { settings: appSettings } = useAppSettings();
  const [groupMenuTarget, setGroupMenuTarget] = useState<string | null>(null);
  const [groupRenameMode, setGroupRenameMode] = useState(false);
  const [groupRenameValue, setGroupRenameValue] = useState("");
  const [groupIconTarget, setGroupIconTarget] = useState<string | null>(null);
  const [groupIconSaving, setGroupIconSaving] = useState(false);
  const [menuSubgroupsOpen, setMenuSubgroupsOpen] = useState<Record<string, boolean>>({});
  const [ordering,setOrdering]=useState<string|null>(null);
  const [publicFormsOpen,setPublicFormsOpen]=useState(false);
  const [designing,setDesigning]=useState(false),[customPreviewRequest,setCustomPreviewRequest]=useState(0);
  const [editorTab, setEditorTab] = useState("settings");
  const [slices, setSlices] = useState<Slice[]>([]);
  const [views, setViews] = useState<AppView[]>([]), [tables, setTables] = useState<Table[]>([]), [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState<AppView | null>(null), [original, setOriginal] = useState(""), [fresh, setFresh] = useState(false);
  const [err, setErr] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false), [deleting, setDeleting] = useState<AppView | null>(null), [query, setQuery] = useState("");
  const [preview, setPreview] = useState(""), [revision, setRevision] = useState(0), [mobileTab, setMobileTab] = useState("editor"), [discard, setDiscard] = useState(false);
  const pending = useRef<(() => void) | null>(null), editor = useRef<HTMLElement>(null);
  const discarding = useRef(false);
  const changed = !!draft && JSON.stringify(draft) !== original;
  const dirty = !!draft && (fresh || changed);
  const sidebarViews=withViewDraft(views,draft);
  const resetChanges = () => { if (busy || !changed || !original) return; const restored = JSON.parse(original) as AppView; setDraft(restored); setPreview(restored.name); setErr(""); setNotice(""); };
  async function load(onLoaded?: (views: AppView[], tables: Table[]) => void) {
    const results = await Promise.all([fetch("/api/views"), fetch("/api/tables"), fetch("/api/slices")]), [v, t, sl] = await Promise.all(results.map(r => r.json()));
    if (!results[0].ok || !results[1].ok || !results[2].ok) throw new Error(v.error || t.error || sl.error);
    setViews(v); setTables(t); setSlices(sl); setLoaded(true); onLoaded?.(v, t); return v as AppView[];
  }
  function open(v: AppView, isNew = false) { setPreview(v.name); discarding.current = false; setDraft({ ...v, columns: [...v.columns] }); setOriginal(JSON.stringify(v)); setFresh(isNew); setErr(""); setNotice(""); setMobileTab("editor"); setEditorTab("settings"); editor.current?.scrollTo(0, 0); }
  useEffect(() => {
    let active = true;
    load((views, tables) => {
      if (!active) return;
      const url = new URL(location.href), params = url.searchParams;
      const workspaceId = params.get("aiDraft");
      if (workspaceId) {
        const proposal = aiViewDraft(Object.fromEntries(params));
        for (const key of ["aiDraft", "label", "table", "kind"]) params.delete(key);
        history.replaceState(history.state, "", url);
        if (workspace !== "live" && workspace === workspaceId && proposal && tables.some(t => t.name === proposal.table)) {
          let index = 1;
          while (views.some(view => view.name === `view_${index}`)) index++;
          open({ name: `view_${index}`, label: proposal.label, table_name: proposal.table, kind: proposal.kind,
            position: "ref", pos: Math.min(9999, Math.max(0, ...views.map(view => view.pos)) + 1),
            columns: [], sort_column: "id", sort_dir: "desc" }, true);
          setNotice("ร่างจาก AI · ตรวจการตั้งค่าก่อนกดบันทึก View");
          return;
        }
      }
      const selected = views.find(view => view.name === params.get("view")) || views.find(view => view.position === "primary") || views[0];
      if (selected) open(selected);
      if (workspaceId) setErr("เปิดร่างจาก AI ไม่ได้ กรุณาตรวจพื้นที่พัฒนาและตารางต้นทาง");
    }).catch(e => { if (active) { setErr(e.message); setLoaded(true); } });
    return () => { active = false; };
  }, [workspace]);
  useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty && !discarding.current) { e.preventDefault(); e.returnValue = ""; } }; window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }, [dirty]);
  useEffect(()=>{ const intercept=(e:MouseEvent)=>{if(!dirty || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button!==0)return;const link=e.target instanceof Element?e.target.closest<HTMLAnchorElement>("a[href]"):null;if(!link||link.target==="_blank"||link.origin!==location.origin||link.pathname===location.pathname)return;e.preventDefault();e.stopPropagation();if(!busy){pending.current=()=>{location.href=link.href;};setDiscard(true);}};document.addEventListener("click",intercept,true);return()=>document.removeEventListener("click",intercept,true);},[dirty,busy]);
  useEffect(() => { if (fresh) document.getElementById("view-label")?.focus(); }, [fresh, draft?.name]);
  const update = (p: Partial<AppView>) => { setErr(""); setNotice(""); setDraft(d=>{if(!d)return d;const next={...d,...p};if(next.kind!=='list'||next.position==='inline'){const display={...next.display};delete display.list_card;delete display.list_card_enabled;next.display=display;}return next;}); };
  const guard = (action: () => void) => { if (busy) return; if (dirty) { pending.current = action; setDiscard(true); } else action(); };
  function add(position: string) {
    guard(() => { let i = 1; while (views.some(v => v.name === `view_${i}`)) i++; open({ name: `view_${i}`, label: "", table_name: (position === "inline" ? tables.find(t=>t.columns.some(c=>c.type==="ref" && !c.is_virtual)) : tables[0])?.name || "", inline_ref: position === "inline" ? tables.find(t=>t.columns.some(c=>c.type==="ref" && !c.is_virtual))?.columns.find(c=>c.type==="ref" && !c.is_virtual)?.name || "" : "", kind: position === "ref" ? "detail" : "table", position, pos: Math.min(9999, Math.max(0, ...views.map(v => v.pos)) + 1), columns: [], sort_column: "id", sort_dir: "desc" }, true); });
  }
  function copyView(){if(!draft)return;const source=structuredClone(draft);guard(()=>{let i=1;while(views.some(v=>v.name==='view_'+i))i++;let n=1,label='';do{label=source.label.slice(0,75)+' (สำเนา'+(n>1?' '+n:'')+')';n++;}while(viewNameError(label,views));open({...source,name:'view_'+i,label,system_generated:0,pos:Math.min(9999,Math.max(0,...views.map(v=>v.pos))+1)},true);setNotice('คัดลอก View แล้ว ตรวจสอบและกดบันทึก View เพื่อสร้าง');});}
  async function save() {
    if (!draft || busy || !dirty) return; const nameError=viewNameError(draft.label,views,fresh?undefined:views.find(v=>v.name===draft.name)); if(nameError){setErr(nameError);return;} setBusy(true); setErr(""); setNotice("");
    try {
      const r = await fetch("/api/views", { method: fresh ? "POST" : "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }), j = await r.json();
      if (!r.ok) throw new Error(j.error); const all = await load(), saved = all.find(v => v.name === (j.name || draft.name));
      if(!saved)throw Error("บันทึกแล้ว แต่โหลด View ไม่สำเร็จ กรุณาโหลดหน้าใหม่");
      setDraft(saved); setOriginal(JSON.stringify(saved)); setFresh(false); setPreview(saved.name); setRevision(n => n + 1); setNotice("บันทึก View แล้ว");
    } catch (e) { setErr((e as Error).message); editor.current?.scrollTo(0, 0); } finally { setBusy(false); }
  }
  async function remove() {
    if (!deleting) return; setBusy(true); setErr("");
    try { const r = await fetch(`/api/views?name=${deleting.name}`, { method: "DELETE" }), j = await r.json(); if (!r.ok) throw new Error(j.error); const all = await load(); setDeleting(null); if (all[0]) open(all[0]); else { setDraft(null); setOriginal(""); setFresh(false); } if (preview === deleting.name) setPreview(all[0]?.name || ""); setRevision(n => n + 1); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const sourceCols = tables.find(t => t.name === draft?.table_name)?.columns || [];
  const slice = slices.find(s => s.name === draft?.slice_name);
  const cols = slice?.columns.length ? sourceCols.filter(c => slice.columns.includes(c.name)) : sourceCols;
  const [tableGroups,setTableGroups]=useState<Record<string,boolean>>({});
  useEffect(()=>{if(draft)setTableGroups(previous=>({...previous,[viewCategory(draft)+":"+draft.table_name]:true}));},[draft?.name,draft?.position,draft?.table_name,draft?.system_generated]);
  const field = (title: string, help: string, control: React.ReactNode) => <div className="designer-setting"><div className="designer-setting-label"><h3>{title}</h3><p>{help}</p></div><div className="designer-setting-control">{control}</div></div>;
  function showPreview() { if (!draft) return; setPreview(draft.name); setMobileTab("preview"); }
  const leave = (event: React.MouseEvent, href: string) => { if (dirty) { event.preventDefault(); guard(() => { location.href = href; }); } };
  return <div className="view-designer">
    {publicFormsOpen&&<PublicFormManager tables={tables} onClose={()=>setPublicFormsOpen(false)}/>}
    {ordering&&<MenuOrderDialog position={ordering} views={views} onClose={()=>setOrdering(null)} onSaved={async()=>{const all=await load();const saved=all.find(v=>v.name===draft?.name);if(saved){setDraft(saved);setOriginal(JSON.stringify(saved));}setRevision(n=>n+1);setNotice("บันทึกลำดับเมนูแล้ว");}}/>}
    {groupMenuTarget!==null&&<ConfirmDialog titleId="group-menu-dialog-title" busy={groupIconSaving} onCancel={()=>{setGroupMenuTarget(null);setGroupRenameMode(false);}}>
      <div className="designer-group-modal-head">
        <h2 id="group-menu-dialog-title">{groupRenameMode?`เปลี่ยนชื่อกรุ๊ป · ${groupMenuTarget}`:`จัดการกรุ๊ป · ${groupMenuTarget}`}</h2>
        <button type="button" className="icon-button" aria-label="ปิดหน้าต่าง" title="ปิด" disabled={groupIconSaving} onClick={()=>{setGroupMenuTarget(null);setGroupRenameMode(false);}}><Icon name="close" width="16" height="16"/></button>
      </div>
      {!groupRenameMode?(
        <div className="designer-group-action-list">
          <button type="button" className="designer-group-action-item" disabled={groupIconSaving} onClick={()=>{const name=groupMenuTarget;setGroupMenuTarget(null);setGroupIconTarget(name);}}>
            <Icon name={(appSettings.navigation.menu_group_icons?.[groupMenuTarget] as IconName)||"folder"} width="18" height="18"/>
            <span><strong>เปลี่ยนไอคอน</strong><small>เลือกไอคอนแสดงหน้าชื่อกรุ๊ปบนเมนู</small></span>
          </button>
          <button type="button" className="designer-group-action-item" disabled={groupIconSaving} onClick={()=>{setGroupRenameValue(groupMenuTarget);setGroupRenameMode(true);}}>
            <Icon name="edit" width="18" height="18"/>
            <span><strong>เปลี่ยนชื่อกรุ๊ป</strong><small>อัปเดตชื่อกรุ๊ปในทุก View ที่ผูกกับกรุ๊ปนี้</small></span>
          </button>
        </div>
      ):(
        <div className="designer-group-rename-form">
          <label className="field">
            <span>ชื่อกรุ๊ปใหม่</span>
            <input autoFocus maxLength={100} disabled={groupIconSaving} value={groupRenameValue} placeholder="เช่น ข้อมูลการตรวจ" onChange={e=>setGroupRenameValue(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!groupIconSaving&&groupRenameValue.trim()&&groupRenameValue.trim()!==groupMenuTarget){(e.currentTarget.closest(".designer-group-rename-form")?.querySelector<HTMLButtonElement>("button.primary"))?.click();}}}/>
          </label>
          <div className="row">
            <button type="button" disabled={groupIconSaving} onClick={()=>setGroupRenameMode(false)}>ย้อนกลับ</button>
            <button type="button" className="primary" disabled={groupIconSaving||!groupRenameValue.trim()||groupRenameValue.trim()===groupMenuTarget} onClick={async()=>{
              const oldName=groupMenuTarget,newName=groupRenameValue.trim();
              if(!newName||newName===oldName)return;
              setGroupIconSaving(true);setErr("");
              try{
                const affected=views.filter(v=>v.position==="menu"&&(v.menu_group||"").trim()===oldName);
                for(const v of affected){
                  const r=await fetch("/api/views",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({...v,menu_group:newName})});
                  const j=await r.json();
                  if(!r.ok)throw Error(j.error||`เปลี่ยนชื่อกรุ๊ปใน View ${v.label} ไม่สำเร็จ`);
                }
                const oldIcon=appSettings.navigation.menu_group_icons?.[oldName];
                if(oldIcon){
                  const curRes=await fetch("/api/settings",{cache:"no-store"});
                  const cur=await curRes.json();
                  if(curRes.ok){
                    const nextIcons={...(cur.navigation?.menu_group_icons||{})};
                    delete nextIcons[oldName];
                    nextIcons[newName]=oldIcon;
                    await fetch("/api/settings",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({...cur,navigation:{...cur.navigation,menu_group_icons:nextIcons}})});
                    settingsChanged();
                  }
                }
                const all=await load();
                if(draft&&draft.position==="menu"&&(draft.menu_group||"").trim()===oldName){
                  const updated=all.find(v=>v.name===draft.name);
                  if(updated){setDraft(updated);setOriginal(JSON.stringify(updated));}
                }
                setRevision(n=>n+1);
                setNotice(`เปลี่ยนชื่อกรุ๊ปเป็น "${newName}" แล้ว (${affected.length} เมนู)`);
                setGroupMenuTarget(null);setGroupRenameMode(false);
              }catch(e){setErr((e as Error).message);}
              finally{setGroupIconSaving(false);}
            }}>{groupIconSaving?"กำลังบันทึก…":"บันทึก"}</button>
          </div>
        </div>
      )}
    </ConfirmDialog>}
    {groupIconTarget!==null&&<EditorDialog title={`ไอคอนกรุ๊ปเมนู · ${groupIconTarget}`} subtitle="แสดงหน้าชื่อกรุ๊ปบนแถบเมนูและ Header บนเดสก์ท็อป" onClose={()=>{if(!groupIconSaving)setGroupIconTarget(null);}} className="icon-picker-fullscreen">
      <IconPicker
        fullscreen
        value={appSettings.navigation.menu_group_icons?.[groupIconTarget] || ""}
        automatic="folder"
        disabled={groupIconSaving}
        onChange={async icon=>{
          setGroupIconSaving(true);
          setErr("");
          try{
            const curRes=await fetch("/api/settings",{cache:"no-store"});
            const cur=await curRes.json();
            if(!curRes.ok)throw Error(cur.error||"โหลดการตั้งค่าแอพไม่สำเร็จ");
            const nextIcons={...(cur.navigation?.menu_group_icons||{})};
            if(icon)nextIcons[groupIconTarget]=icon;
            else delete nextIcons[groupIconTarget];
            const saveRes=await fetch("/api/settings",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({...cur,navigation:{...cur.navigation,menu_group_icons:nextIcons}})});
            const saved=await saveRes.json();
            if(!saveRes.ok)throw Error(saved.error||"บันทึกไอคอนกรุ๊ปเมนูไม่สำเร็จ");
            settingsChanged();
            setRevision(n=>n+1);
            setNotice(icon?`ตั้งไอคอนให้กรุ๊ป "${groupIconTarget}" แล้ว`:`ล้างไอคอนกรุ๊ป "${groupIconTarget}" แล้ว`);
            setGroupIconTarget(null);
          }catch(e){setErr((e as Error).message);}
          finally{setGroupIconSaving(false);}
        }}
      />
    </EditorDialog>}
    <header className="designer-header"><h2 className="view-section-title">View</h2><div className="designer-save-state" role="status">{notice || (dirty ? "มีการแก้ไขที่ยังไม่บันทึก" : loaded ? "บันทึกการตั้งค่าแล้ว" : "กำลังโหลด…")}</div><button type="button" onClick={()=>setPublicFormsOpen(true)}><Icon name="external"/>ฟอร์มสาธารณะ</button><Link className="button" href="/readiness" onClick={e=>leave(e,"/readiness")}>ตรวจความพร้อมก่อนเผยแพร่</Link><button type="button" disabled={busy || !changed} onClick={resetChanges}>ย้อนกลับการแก้ไข</button><button className="primary view-save-button" aria-label={busy?"กำลังบันทึก":"บันทึก View"} aria-busy={busy} disabled={busy || !dirty} onClick={save}><span className="view-save-label" aria-hidden={busy}><Icon name="check"/>บันทึก View</span>{busy&&<span className="app-loading-spinner view-save-spinner" aria-hidden="true"/>}</button></header>
    <div className="designer-mobile-tabs" role="tablist" aria-label="พื้นที่จัดการ View">{[["views", "รายการ View"], ["editor", "ตั้งค่า View"], ["preview", "Preview"]].map(([key, label]) => <button key={key} role="tab" aria-selected={mobileTab === key} onClick={() => setMobileTab(key)}>{label}</button>)}</div>
    <aside className={`designer-view-list ${mobileTab === "views" ? "mobile-active" : ""}`} aria-label="รายการ View"><div className="designer-list-heading"><h1>Views</h1><span className="badge">{sidebarViews.length}</span></div><div className="designer-view-search"><Icon name="search" width="16" height="16"/><input aria-label="ค้นหา View" placeholder="ค้นหา View…" value={query} onChange={e => setQuery(e.target.value)}/></div>
      {!loaded ? <AppLoading compact/> : VIEW_CATEGORIES.map(([position, title]) => <section key={position} className="designer-nav-group"><div className="designer-group-heading"><h2>{title}</h2>{["primary","menu"].includes(position)&&<button type="button" className="icon-button" title={"จัดลำดับ "+title} aria-label={"จัดลำดับ "+title} disabled={busy||!views.some(v=>v.position===position)} onClick={()=>guard(()=>setOrdering(position))}><Icon name="list" width="16" height="16"/></button>}{position!=="system"&&<button className="icon-button" disabled={busy || position==="inline" && !tables.some(t=>t.columns.some(c=>c.type==="ref" && !c.is_virtual))} aria-label={`เพิ่ม ${title}`} title={`เพิ่ม ${title}`} onClick={() => add(position)}><Icon name="plus" width="17" height="17"/></button>}</div>
        {!["inline","system"].includes(position)?(()=>{const primaryAll=position==="primary"?sidebarViews.filter(v=>viewCategory(v)==="primary"):[];return menuViewGroups(sidebarViews.filter(v=>viewCategory(v)===position&&`${v.label} ${v.name} ${tables.find(t=>t.name===v.table_name)?.label||""} ${v.table_name}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))).map(group=>{const gIcon=group.name?(appSettings.navigation.menu_group_icons?.[group.name] as IconName|undefined):undefined;const isGroupOpen=!group.name||Boolean(query.trim())||Boolean(menuSubgroupsOpen[group.name]);const toggleGroup=()=>setMenuSubgroupsOpen(old=>({...old,[group.name]:!old[group.name]}));return <div key={group.name} className={`designer-menu-subgroup ${group.name?"has-group-head":""} ${isGroupOpen?"is-open":"is-collapsed"}`}>{group.name&&<div className="designer-menu-subgroup-head"><button type="button" className="designer-group-head-label" aria-expanded={isGroupOpen} onClick={toggleGroup}>{gIcon&&<Icon name={gIcon} width="14" height="14" className="designer-group-title-icon"/>}<span>{group.name}</span></button><div className="designer-group-head-actions"><button type="button" className="icon-button designer-group-icon-btn designer-group-chevron-btn" title={isGroupOpen?`ย่อกรุ๊ป ${group.name}`:`ขยายกรุ๊ป ${group.name}`} aria-label={isGroupOpen?`ย่อกรุ๊ป ${group.name}`:`ขยายกรุ๊ป ${group.name}`} aria-expanded={isGroupOpen} onClick={toggleGroup}><Icon name="chevron" width="13" height="13" style={{transform:isGroupOpen?"rotate(90deg)":"rotate(0deg)",transition:"transform 0.15s ease"}}/></button>{position==="menu"&&<button type="button" className="icon-button designer-group-icon-btn" title={`จัดการกรุ๊ป ${group.name}`} aria-label={`จัดการกรุ๊ปเมนู ${group.name}`} disabled={busy||groupIconSaving} onClick={()=>{setGroupRenameMode(false);setGroupMenuTarget(group.name);}}>⋮</button>}</div></div>}{isGroupOpen&&<div className={group.name?"designer-menu-subgroup-items":undefined}>{group.views.map(v=>{const inMore=position==="primary"&&primaryAll.length>5&&primaryAll.findIndex(x=>x.name===v.name)>=4;return <button key={v.name} className={`designer-view-item ${draft?.name===v.name?"selected":""}`} aria-label={`แก้ไข View ${v.label}`} aria-current={draft?.name===v.name?"page":undefined} disabled={busy} onClick={()=>{if(draft?.name!==v.name)guard(()=>open(v));}}><Icon name={viewIcon(v)} width="17" height="17"/><span>{v.label||v.name}</span>{inMore&&<small className="nav-more-tag" title="บนมือถือจะแสดงอยู่ในปุ่ม เพิ่มเติม">เพิ่มเติม</small>}</button>;})}</div>}</div>;});})():[...tables,{name:"",label:"หน้าจอไม่มีตาราง",columns:[]}].map(t=>{const matches=sidebarViews.filter(v=>viewCategory(v)===position&&v.table_name===t.name&&`${v.label} ${v.name} ${t.label} ${t.name}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));if(!matches.length)return null;const key=position+":"+t.name,expanded=query.trim()?true:!!tableGroups[key];return <div className="designer-table-group" key={t.name}><button type="button" className="designer-table-group-toggle" aria-expanded={expanded} aria-label={`กลุ่มตาราง ${t.label} · ${title}`} onClick={()=>setTableGroups(previous=>({...previous,[key]:!expanded}))}><Icon name="chevron" width="13" height="13" style={{transform:expanded?"rotate(90deg)":undefined}}/><Icon name="database" width="15" height="15"/><span>{t.label}<small>{t.name}</small></span><span className="badge">{matches.length}</span></button>{expanded&&<div className="designer-table-group-items">{matches.map(v=><button key={v.name} className={`designer-view-item ${draft?.name===v.name?"selected":""}`} aria-label={`แก้ไข View ${v.label}`} aria-current={draft?.name===v.name?"page":undefined} disabled={busy} onClick={()=>{if(draft?.name!==v.name)guard(()=>open(v));}}><Icon name={viewIcon(v)} width="17" height="17"/><span>{v.label||v.name}</span></button>)}</div>}</div>;})}
        {!sidebarViews.some(v => viewCategory(v) === position) && <p className="designer-list-empty">ยังไม่มี View</p>}
      </section>)}<div className="designer-list-footer"><Icon name="database" width="14" height="14"/><span>ก่อนเปลี่ยน View กรุณาปิดแอปและสำรอง data.db</span></div>
    </aside>
    <section ref={editor} className={`designer-editor ${mobileTab === "editor" ? "mobile-active" : ""}`} aria-label="ตั้งค่า View"><div className="designer-editor-heading"><h2>{draft ? fresh ? "เพิ่ม View" : draft.label : "ตั้งค่า View"}</h2><div className="designer-editor-tabs" role="tablist" aria-label="การตั้งค่าของ View"><button role="tab" aria-selected={editorTab === "settings"} onClick={() => setEditorTab("settings")}>การตั้งค่า View</button><button role="tab" aria-selected={editorTab === "display"} onClick={() => setEditorTab("display")} disabled={!draft}>รูปแบบหน้าจอ</button></div><button className="preview-jump" disabled={!draft || busy} onClick={showPreview}><Icon name="eye" width="16" height="16"/>แสดงใน Preview</button></div>
      {err && !deleting && <div className="error-banner designer-message" role="alert">{err}</div>}
      {draft ? <div className="designer-editor-body">
        {dirty && <p className="designer-draft-note">Preview แสดงค่าที่กำลังปรับ · กด “บันทึก View” เมื่อพอใจกับผลลัพธ์</p>}
        <div hidden={editorTab !== "settings"}>
        
        {field("ชื่อ View", "ชื่อสำหรับจัดการ View ในตัวสร้างแอพ ต้องไม่ซ้ำกับ View อื่น", <><label className="sr-only" htmlFor="view-label">ชื่อ View</label><input id="view-label" aria-invalid={!!viewNameError(draft.label,views,fresh?undefined:views.find(v=>v.name===draft.name))} disabled={busy} value={draft.label} placeholder="เช่น รายการงาน" onChange={e => update({ label: e.target.value })}/><small className="hint">ชื่อในระบบ: {draft.name}</small>{draft.label.trim() && viewNameError(draft.label,views,fresh?undefined:views.find(v=>v.name===draft.name)) && <small className="err" role="status">{viewNameError(draft.label,views,fresh?undefined:views.find(v=>v.name===draft.name))}</small>}</>)}
        {!["dashboard","custom"].includes(draft.kind)&&field(draft.kind==="dashboard"?"ตารางหลัก":"ตารางข้อมูล", draft.kind==="dashboard"?"ใช้สิทธิ์ของตารางนี้ในการเปิดแดชบอร์ด ส่วนข้อมูลมาจาก View ที่เลือก":"เลือกตารางที่ต้องการแสดงในหน้าจอนี้", <><label className="sr-only" htmlFor="view-table">ตารางข้อมูล</label><SearchSelect id="view-table" disabled={busy} value={draft.table_name} onChange={e => update({ table_name: e.target.value, inline_ref: draft.position==="inline" ? tables.find(t=>t.name===e.target.value)?.columns.find(c=>c.type==="ref" && !c.is_virtual)?.name || "" : "", slice_name: null, columns: [], sort_column: "id", group_column: "", display: {display_name:draft.display?.display_name} })}>{tables.map(t => <option value={t.name} key={t.name}>{t.label}</option>)}</SearchSelect></>)}
        {!["dashboard","custom"].includes(draft.kind)&&field("Slice", "กรองข้อมูลก่อนแสดงใน View", <><label className="sr-only" htmlFor="view-slice">Slice ของ View</label><SearchSelect id="view-slice" disabled={busy || draft.position==="inline" || draft.kind==="dashboard"} value={draft.slice_name || ""} onChange={e=>{const selected=slices.find(s=>s.name===e.target.value),allowed=new Set(selected?.columns.length?selected.columns:tables.find(t=>t.name===draft.table_name)?.columns.map(c=>c.name)||[]);const valid=(name:string)=>name.startsWith('related:')||allowed.has(name);update({slice_name:e.target.value||null,columns:[],sort_column:'id',group_column:'',display:{...draft.display,group_by:[],...(draft.display?.detail_fields?{detail_fields:Object.fromEntries(Object.entries(draft.display.detail_fields).filter(([name])=>valid(name)))}:{}),...(draft.display?.detail_order?{detail_order:draft.display.detail_order.filter(valid)}:{})}});}}><option value="">แสดงข้อมูลทั้งหมด</option>{slices.filter(s => s.table_name === draft.table_name).map(s => <option key={s.name} value={s.name}>{s.label}</option>)}</SearchSelect><Link href="/slices" onClick={e=>leave(e,"/slices")} className="hint">จัดการ Slice</Link></>)}
        {field("รูปแบบหน้าจอ", "เลือกรูปแบบที่เหมาะกับข้อมูล", <div className="designer-kind-picker" role="group" aria-label="รูปแบบหน้าจอ">{VIEW_KINDS.filter(([kind])=>draft.position!=="inline" || INLINE_VIEW_KINDS.includes(kind as (typeof INLINE_VIEW_KINDS)[number])).map(([kind, label]) => <button key={kind} disabled={busy} aria-pressed={draft.kind === kind} onClick={() => {if(kind===draft.kind)return;update({ kind, ...(["dashboard","custom"].includes(kind)?{table_name:"",slice_name:null,columns:[],sort_column:"id",group_column:""}:["dashboard","custom"].includes(draft.kind)?{table_name:tables[0]?.name||"",display:{display_name:draft.display?.display_name}}:{}), display: ["dashboard","custom"].includes(kind) || ["dashboard","custom"].includes(draft.kind) ? {display_name:draft.display?.display_name,...(kind==="custom"?{custom_page:emptyCustomPage()}:{})} : kind!=="detail" && kind!==draft.kind && (draft.kind==="detail"||draft.kind==="form"||draft.display?.related||draft.display?.detail_fields) ? {...draft.display,related:{},detail_fields:{},detail_order:[],detail_tabs:[],detail_tabs_enabled:false,...(kind!=="form"?{form_tabs:[],form_tabs_enabled:false,form_order:[]}: {})} : draft.display });}}><Icon name={kindIcon(kind)} width="24" height="24"/><span>{label}</span></button>)}</div>)}
        {draft.kind==="custom"&&field("ออกแบบหน้าจอ", "ลากวางองค์ประกอบ และตั้งค่าหน้าจอมือถือ แท็บเล็ต หรือเดสก์ท็อป", <button type="button" className="primary" disabled={busy} onClick={()=>setDesigning(true)}>เปิดตัวออกแบบ</button>)}
        {field("ตำแหน่งนำทาง", "กำหนดว่าผู้ใช้เปิด View จากที่ไหน", <>{viewCategory(draft)==="system"&&<p className="hint"><strong>System Generated</strong> · หน้าที่ระบบสร้างให้อัตโนมัติ เลือกตำแหน่งด้านล่างเพื่อเปลี่ยนเป็น View ที่จัดการเอง</p>}<div className="designer-position-picker" role="group" aria-label="ตำแหน่งนำทาง">{VIEW_POSITIONS.map(([position, title]) => <button key={position} disabled={busy} aria-pressed={viewCategory(draft) === position} onClick={() => update({ position, ...(draft.system_generated===1?{system_generated:0}:{}), ...(position==="inline" ? {kind:INLINE_VIEW_KINDS.includes(draft.kind as (typeof INLINE_VIEW_KINDS)[number])?draft.kind:"list",slice_name:null,inline_ref:sourceCols.find(c=>c.type==="ref" && !c.is_virtual)?.name || "",sort_column:"id",group_column:"",display:{...draft.display,custom_page:undefined,group_by:[],related:{}}} : {inline_ref:""}) })}>{title.replace(" Navigation", "").replace(" View", "")}</button>)}</div><small className="hint">{VIEW_POSITIONS.find(([p]) => p === draft.position)?.[2]}</small></>)}
        {draft.position === "inline" && field("Ref ของ Inline", "ใช้แสดง Related ในรายละเอียดของตารางที่ Ref นี้อ้างถึง", <SearchSelect aria-label="Ref ของ Inline" value={draft.inline_ref||""} disabled={busy} onChange={e=>update({inline_ref:e.target.value})}><option value="">เลือก Ref</option>{sourceCols.filter(c=>c.type==="ref" && !c.is_virtual).map(c=><option key={c.name} value={c.name}>{c.label} → {tables.find(t=>t.name===c.ref_table)?.label || c.ref_table}</option>)}</SearchSelect>)}
        {draft.position === "menu" && field("ชื่อกรุ๊ปเมนู", "View ที่ใช้ชื่อกรุ๊ปเดียวกันจะแสดงใต้หัวข้อเดียวกันในเมนู", <><label className="sr-only" htmlFor="view-menu-group">ชื่อกรุ๊ปเมนู</label><input id="view-menu-group" disabled={busy} maxLength={100} value={draft.menu_group||""} placeholder="เช่น ข้อมูลการตรวจ, ข้อมูลรถ" onChange={e=>update({menu_group:e.target.value})}/><small className="hint">เว้นว่างเพื่อแสดงเมนูโดยไม่มีหัวข้อกรุ๊ป</small></>)}
        <details className="designer-options" open><summary>ตัวเลือก View</summary>
          {!["dashboard","custom"].includes(draft.kind)&&field("เรียงข้อมูล", "เรียงตามคอลัมน์และทิศทางที่เลือก", <div className="designer-control-pair"><div><label className="sr-only" htmlFor="view-sort">เรียงตาม</label><SearchSelect id="view-sort" disabled={busy} value={draft.sort_column} onChange={e => update({ sort_column: e.target.value })}><option value="id">รหัสแถว</option>{cols.filter(c=>draft.position!=="inline" || !c.is_virtual).map(c => <option key={c.name} value={c.name}>{c.label}</option>)}</SearchSelect></div><div><label className="sr-only" htmlFor="view-dir">ทิศทาง</label><SearchSelect id="view-dir" disabled={busy} value={draft.sort_dir} onChange={e => update({ sort_dir: e.target.value })}><option value="asc">น้อยไปมาก</option><option value="desc">มากไปน้อย</option></SearchSelect></div></div>)}
          {!["dashboard","custom"].includes(draft.kind)&&field("จัดกลุ่มข้อมูล (Group By)", "เพิ่มกลุ่มซ้อนได้สูงสุด 5 ระดับ ลำดับบนคือกลุ่มหลัก", <GroupByEditor levels={viewGroups(draft)} cols={cols.filter(c=>draft.position!=="inline"||!c.is_virtual)} disabled={busy||!["table","list"].includes(draft.kind)} onChange={group_by=>update({group_column:group_by[0]?.column||"",group_dir:group_by[0]?.direction||"asc",display:{...draft.display,group_by}})}/>)}
          {field("ลำดับในเมนู", "เลขน้อยแสดงก่อน ใช้จัดลำดับภายในกลุ่ม", <><label className="sr-only" htmlFor="view-order">ลำดับในเมนู</label><input id="view-order" type="number" min="0" max="9999" disabled={busy} value={draft.pos} onChange={e => update({ pos: Number(e.target.value) })}/></>)}
          {!["dashboard","custom"].includes(draft.kind)&&field("คอลัมน์ที่แสดง", "อัตโนมัติแสดงทุกคอลัมน์ หรือเลือกและจัดลำดับเอง", draft.kind==='detail'?<DetailColumnEditor view={draft} cols={cols} related={tables.find(t=>t.name===draft.table_name)?.related||[]} busy={busy} onChange={update}/>:<><div className="designer-column-mode" role="group" aria-label="การจัดคอลัมน์"><button disabled={busy} aria-pressed={!draft.columns.length} onClick={() => update({ columns: [] })}>อัตโนมัติ</button><button disabled={busy} aria-pressed={!!draft.columns.length} onClick={() => { if (!draft.columns.length) update({ columns: cols.map(c => c.name) }); }}>กำหนดเอง</button></div>{!!draft.columns.length && <div className="designer-column-list view-column-picker" data-column-sort role="group" aria-label="เลือกและจัดลำดับคอลัมน์">{[...draft.columns.map(name=>cols.find(c=>c.name===name)).filter((c):c is Column=>!!c),...cols.filter(c=>!draft.columns.includes(c.name))].map(c=>{const index=draft.columns.indexOf(c.name),selected=index>=0;const move=(direction:number)=>{const next=index+direction;if(busy||!selected||next<0||next>=draft.columns.length)return;const columns=[...draft.columns];[columns[index],columns[next]]=[columns[next],columns[index]];update({columns});};return <div className="view-column-picker-row" key={c.name} data-column-key={selected?c.name:undefined}><ColumnDragHandle name={c.name} disabled={busy||!selected} onMove={target=>{const to=draft.columns.indexOf(target);if(to<0)return;const columns=[...draft.columns];columns.splice(to,0,...columns.splice(index,1));update({columns});}}/><label><input type="checkbox" disabled={busy} checked={selected} onChange={e=>update({columns:e.target.checked?[...draft.columns,c.name]:draft.columns.filter(n=>n!==c.name)})}/><span className="view-column-title"><span className="view-column-title-text">{selected?index+1+". ":""}{c.label}</span>{!!c.is_virtual&&<small className="computed-column-tag">คอลัมน์คำนวณ</small>}</span></label><button type="button" className="icon-button" aria-label={"เลื่อน "+c.name+" ขึ้น"} title="เลื่อนขึ้น" disabled={busy||!selected||index===0} onClick={()=>move(-1)}>↑</button><button type="button" className="icon-button" aria-label={"เลื่อน "+c.name+" ลง"} title="เลื่อนลง" disabled={busy||!selected||index===draft.columns.length-1} onClick={()=>move(1)}>↓</button></div>;})}</div>}</>)}
        </details>
        <details className="designer-options"><summary>การแสดงผล</summary>
        {field("ไอคอน", "แสดงข้างชื่อ View ในแถบนำทางและเมนู", <IconPicker value={draft.icon || ""} automatic={kindIcon(draft.kind)} disabled={busy} onChange={icon => update({ icon })}/>)}
        {field("ชื่อที่แสดง (Display Name)", "ชื่อในเมนูและหัวหน้า เลือกข้อความหรือสูตรได้ โดยไม่เปลี่ยนชื่อในระบบ", <ViewDisplayNameEditor value={draft.display||{}} label={draft.label} tables={tables} disabled={busy} onChange={patch=>update({display:{...draft.display,...patch}})}/>)}
        {["primary","menu"].includes(draft.position)&&!["dashboard","custom"].includes(draft.kind)&&field("ตัวเลขแจ้งเตือนหลังเมนู (Badge)", "แสดงตัวเลขจำนวนข้อมูลด้านหลังเมนูหรือมุมไอคอน (อัปเดตอัตโนมัติ)", <div style={{display:"flex",flexDirection:"column",gap:8}}>
          <SearchSelect aria-label="รูปแบบ Badge เมนู" disabled={busy} value={draft.display?.badge_mode||"none"} onChange={e=>update({display:{...draft.display,badge_mode:e.target.value as "none"|"view_rows"|"slice",...(e.target.value!=="slice"?{badge_slice:""}:{})}})}>
            <option value="none">ไม่แสดง</option>
            <option value="view_rows">นับจำนวนข้อมูลทั้งหมดของ View นี้</option>
            <option value="slice">นับจาก Slice เฉพาะ (เช่น งานค้าง / รออนุมัติ)</option>
          </SearchSelect>
          {draft.display?.badge_mode==="slice"&&<SearchSelect aria-label="Slice สำหรับนับ Badge" disabled={busy} value={draft.display?.badge_slice||""} onChange={e=>update({display:{...draft.display,badge_slice:e.target.value}})}>
            <option value="">-- เลือก Slice --</option>
            {slices.filter(s=>s.table_name===draft.table_name).map(s=><option key={s.name} value={s.name}>{s.label}</option>)}
          </SearchSelect>}
          {draft.display?.badge_mode&&draft.display.badge_mode!=="none"&&<div className="designer-control-pair">
            <SearchSelect aria-label="สีของ Badge เมนู" disabled={busy} value={draft.display?.badge_color||"neutral"} onChange={e=>update({display:{...draft.display,badge_color:e.target.value as "neutral"|"red"|"blue"|"amber"|"green"}})}>
              <option value="neutral">สีเทาเรียบ (ตามธีม)</option>
              <option value="red">สีแดง (เตือนด่วน)</option>
              <option value="blue">สีน้ำเงิน</option>
              <option value="amber">สีเหลืองอำพัน</option>
              <option value="green">สีเขียว</option>
            </SearchSelect>
            <label style={{display:"flex",alignItems:"center",gap:6,fontSize:12}}><input type="checkbox" disabled={busy} checked={draft.display?.badge_hide_zero!==false} onChange={e=>update({display:{...draft.display,badge_hide_zero:e.target.checked}})}/>ซ่อนเมื่อเป็น 0</label>
          </div>}
        </div>)}
        {field("แสดงเมื่อ (Show_If)", "สูตรเป็น TRUE จึงแสดง View ในแอป ว่าง = แสดงเสมอ", <ViewConditionEditor value={draft.show_if || ""} tables={tables} disabled={busy} onChange={show_if => update({ show_if })}/>)}
        </details>
        <details className="designer-options"><summary>การตั้งค่าเพิ่มเติม</summary><p className="hint">Reference View ใช้เปิดรายละเอียดและฟอร์ม ถ้ามีหลาย View ชนิดเดียวกันของตารางเดียวกัน จะใช้ View ลำดับน้อยที่สุด ฟอร์มตรวจทุกช่องก่อนบันทึก และแสดงช่องที่จำเป็นต้องกรอกเพิ่มให้</p><div className="designer-options-actions">{!fresh && <button className="danger" disabled={busy} onClick={() => { setErr(""); setDeleting(draft); }}><Icon name="trash"/>ลบ View นี้</button>}{!fresh&&<button type="button" disabled={busy} onClick={copyView}><Icon name="copy"/>Copy View</button>}<button disabled={busy || !dirty} onClick={() => guard(() => { const saved = views.find(v => v.name === draft.name); if (saved) open(saved); else if (views[0]) open(views[0]); else { setDraft(null); setFresh(false); } })}>ยกเลิกการแก้ไข</button></div></details>
        </div>
        {editorTab==="display"&&draft.kind==="custom"&&<CustomPageDisplayEditor value={draft.display?.custom_page} busy={busy} onDesign={()=>setDesigning(true)} onChange={custom_page=>update({display:{...draft.display,custom_page}})}/> }
        {editorTab === "display" && draft.kind!=="custom" && <><ViewDisplayEditor onDetailChange={update} related={tables.find(t=>t.name===draft.table_name)?.related||[]} views={views} view={draft} cols={cols} busy={busy} onChange={display => update({ display })} onColumns={columns => update({ columns })}/>{["detail","form"].includes(draft.kind) && <RelatedDisplayEditor view={draft} related={tables.find(t=>t.name===draft.table_name)?.related || []} views={views} busy={busy} onChange={related=>update({display:{...draft.display,related}})} onOpen={v=>guard(()=>{open(v);setEditorTab("display");})}/>}</>}
      </div> : !loaded ? <AppLoading/> : <div className="designer-empty"><Icon name="phone" width="42" height="42"/><h2>{loaded ? "เริ่มสร้างหน้าจอของแอป" : "กำลังโหลด View…"}</h2><p>เลือก View ทางซ้ายเพื่อแก้ไข หรือเพิ่ม View ใหม่</p>{loaded && !tables.length && <Link href="/data" className="button primary">จัดการตารางข้อมูล</Link>}</div>}
    </section>
    <div className={`designer-preview-pane ${mobileTab === "preview" ? "mobile-active" : ""}`}><DesignerPreview fullscreenRequest={customPreviewRequest} onReturnToDesigner={draft?.kind==='custom'?()=>setDesigning(true):undefined} showViewPicker={false} draft={draft} dirty={dirty} views={views} selected={preview} revision={revision} onSelect={setPreview} onOpenSettings={name=>{const target=views.find(v=>v.name===name);if(target)guard(()=>open(target));}}/></div>
    {designing&&draft?.kind==="custom"&&<EditorDialog title="ออกแบบหน้าจอ" subtitle={draft.label||"หน้ากำหนดเอง"} className="custom-designer-dialog" wide busy={busy} onClose={()=>setDesigning(false)} footer={<><span className="custom-builder-summary">{dirty?"มีการแก้ไขที่ยังไม่บันทึก":"บันทึกแล้ว"}</span><button type="button" disabled={busy} onClick={()=>setDesigning(false)}>กลับไปตั้งค่า View</button><button type="button" className="primary view-save-button" aria-label={busy?"กำลังบันทึก":"บันทึก View"} aria-busy={busy} disabled={busy||!dirty} onClick={save}><span className="view-save-label" aria-hidden={busy}><Icon name="check"/>บันทึก View</span>{busy&&<span className="app-loading-spinner view-save-spinner" aria-hidden="true"/>}</button></>}>{err&&<div className="error-banner" role="alert">{err}</div>}<CustomPageDesigner key={draft.name} value={draft.display?.custom_page} views={views} tables={tables} onPreview={()=>{setDesigning(false);setCustomPreviewRequest(n=>n+1);showPreview();}} busy={busy} onChange={custom_page=>update({display:{...draft.display,custom_page}})}/></EditorDialog>}
    {deleting && <ConfirmDialog titleId="delete-view" busy={busy} onCancel={() => setDeleting(null)}><h2 id="delete-view">ลบ View {deleting.label}</h2><p>ลบเฉพาะหน้าจอ ข้อมูลในตารางยังอยู่</p>{err && <p className="err" role="alert">{err}</p>}<div className="row"><button className="danger" disabled={busy} onClick={remove}>ยืนยันลบ View</button><button autoFocus disabled={busy} onClick={() => setDeleting(null)}>ยกเลิก</button></div></ConfirmDialog>}
    {discard && <ConfirmDialog titleId="discard-view" busy={false} onCancel={() => { setDiscard(false); pending.current = null; }}><h2 id="discard-view">ยังไม่ได้บันทึก View</h2><p>กลับไปบันทึกก่อน หรือทิ้งการแก้ไขแล้วไปต่อ</p><div className="row"><button className="primary" autoFocus onClick={() => { setDiscard(false); pending.current = null; }}>กลับไปแก้ต่อ</button><button onClick={() => { setDiscard(false); discarding.current = true; const action = pending.current; pending.current = null; action?.(); }}>ปิดโดยไม่บันทึก</button></div></ConfirmDialog>}
  </div>;
}
