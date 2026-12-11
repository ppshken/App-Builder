"use client";
import SearchSelect from "@/app/components/SearchSelect";
import { useEffect, useMemo, useRef, useState } from "react";
import type {RowAction} from "@/lib/automation";
import {themeColors, type AppSettings} from "@/lib/app-settings";
import { withViewDraft, AppView } from "@/lib/views";
import { useAppSettings } from "./AppSettingsProvider";
import Icon, { IconName } from "./Icon";

const DEVICE_SPECS = {
  mobile:  { w: 393, h: 852, bezelX: 24, bezelY: 24, topChrome: 34, bottomChrome: 18 },
  tablet:  { w: 820, h: 1180, bezelX: 28, bezelY: 28, topChrome: 0, bottomChrome: 16 },
  desktop: { w: 1600, h: 900, bezelX: 4, bezelY: 36, topChrome: 32, bottomChrome: 0 },
} as const;

export default function DesignerPreview({ fullscreenRequest=0,onReturnToDesigner,showViewPicker=true,actionDraft=null,settingsDraft=null,draft, dirty, views, selected, revision, onSelect, onOpenSettings }: { fullscreenRequest?:number;onReturnToDesigner?:()=>void;showViewPicker?:boolean; actionDraft?:RowAction|null; settingsDraft?:AppSettings|null; draft:AppView|null; dirty:boolean; views: AppView[]; selected: string; revision: number; onOpenSettings?: (name: string) => void; onSelect: (name: string) => void }) {
  const { settings: savedAppSettings, systemDark } = useAppSettings();
  const [device, setDevice] = useState("mobile"), [rotated, setRotated] = useState(false), [refresh, setRefresh] = useState(0), [size, setSize] = useState({ width: 340, height: 550 }), [active, setActive] = useState(selected);
  useEffect(()=>{if(fullscreenRequest)setDevice("responsive");},[fullscreenRequest]);
  const [draftError,setDraftError]=useState(""),[draftHidden,setDraftHidden]=useState(false);
  const actionSnapshot=useRef<RowAction|null>(actionDraft);actionSnapshot.current=actionDraft;
  const sendAction=()=>frame.current?.contentWindow?.postMessage({type:"nocode:action-preview-draft",action:actionSnapshot.current},location.origin);
  useEffect(()=>{sendAction();},[actionDraft]);
  const settingsSnapshot=useRef<AppSettings|null>(settingsDraft);settingsSnapshot.current=settingsDraft;
  const sendSettings=()=>{if(settingsSnapshot.current)frame.current?.contentWindow?.postMessage({type:"nocode:settings-preview-draft",settings:settingsSnapshot.current},location.origin);};
  useEffect(()=>{if(settingsDraft)sendSettings();},[settingsDraft]);
  const snapshot=useRef<any>(null);
  const sendDraft=()=>frame.current?.contentWindow?.postMessage({type:"nocode:preview-draft",...snapshot.current},location.origin);
  useEffect(()=>{const controller=new AbortController();const timer=setTimeout(async()=>{if(!dirty||!draft){snapshot.current={view:null};setDraftError("");setDraftHidden(false);sendDraft();return;}try{const r=await fetch("/api/views/preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(draft),signal:controller.signal}),j=await r.json();if(!r.ok)throw Error(j.error);snapshot.current=j;setDraftError("");setDraftHidden(!j.visible);sendDraft();}catch(e){if(!controller.signal.aborted)setDraftError((e as Error).message);}},250);return()=>{clearTimeout(timer);controller.abort();};},[draft,dirty]);
  const [activeRow, setActiveRow] = useState<number | undefined>();
  const [reload, setReload] = useState<{ selected: string; revision: number; url: string } | null>(null);
  const area = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => { const el = area.current; if (!el) return; const observer = new ResizeObserver(entries => { const rect = entries[0].contentRect, next = { width: Math.floor(rect.width), height: Math.floor(rect.height) }; setSize(previous => previous.width === next.width && previous.height === next.height ? previous : next); }); observer.observe(el); return () => observer.disconnect(); }, []);
  useEffect(() => { setActive(selected); setActiveRow(undefined); }, [selected, revision]);
  useEffect(() => {
    const receive = (event: MessageEvent) => { if(event.origin===location.origin&&event.source===frame.current?.contentWindow&&(event.data?.type==="nocode:preview-ready"||event.data?.type==="nocode:action-preview-ready"||event.data?.type==="nocode:settings-preview-ready")){sendDraft();sendAction();if(settingsSnapshot.current)sendSettings();return;} if (event.origin === location.origin && event.source === frame.current?.contentWindow && event.data?.type === "nocode:preview-view" && (views.some(v => v.name === event.data.name)||draft?.name===event.data.name)) { setActive(event.data.name); setActiveRow(Number.isSafeInteger(event.data.row) && event.data.row > 0 ? event.data.row : undefined); } };
    window.addEventListener("message", receive); return () => window.removeEventListener("message", receive);
  }, [views,draft?.name]);

  const isResponsive = device === "responsive";
  const spec = DEVICE_SPECS[(device === "tablet" || device === "desktop" ? device : "mobile")];
  const screenW = isResponsive ? Math.max(280, size.width - 16) : (device === "tablet" && rotated ? spec.h : spec.w);
  const screenH = isResponsive ? Math.max(200, size.height - 16) : (device === "tablet" && rotated ? spec.w : spec.h);
  const totalW = isResponsive ? screenW : screenW + spec.bezelX;
  const totalH = isResponsive ? screenH : screenH + spec.bezelY;
  const availW = Math.max(140, size.width - 12);
  const availH = Math.max(140, size.height - 12);
  const scale = isResponsive ? 1 : Math.min(1, Math.max(0.15, Math.min(availW / totalW, availH / totalH)));
  const iframeH = isResponsive ? screenH : Math.max(100, screenH - spec.topChrome - spec.bottomChrome);

  const url = selected ? `/run?view=${encodeURIComponent(selected)}` : "/run";
  const activeUrl = active ? `/run?view=${encodeURIComponent(active)}${activeRow ? `&row=${activeRow}` : ""}` : "/run";
  const source = reload?.selected === selected && reload?.revision === revision ? reload.url : url;
  // Selecting a View navigates inside the existing app; only refresh/save remounts it.
  const sourceUrl = useMemo(()=>source,[revision,refresh,!!selected,!!settingsDraft]);
  useEffect(()=>{if(selected)frame.current?.contentWindow?.postMessage({type:"nocode:preview-navigate",name:selected},location.origin);},[selected]);
  const previewViews=withViewDraft(views,dirty?draft:null);
  const current = previewViews.find(v => v.name === active);
  const showFrame = Boolean(selected || (draft && dirty) || settingsDraft);
  const previewApp = settingsDraft || savedAppSettings;
  const appDark = previewApp.mode === "dark" || (previewApp.mode === "auto" && systemDark);
  const appHeaderStyle = previewApp.header?.appearance?.theme?.header_style || "plain";
  const appPalette = themeColors(previewApp, appDark);
  const mockupSurfaceBg = appDark ? "#181818" : "#ffffff";
  const mockupSurfaceInk = appDark ? "#e5ebf6" : "#111827";
  const mockupStatusBg = appHeaderStyle === "accent" ? appPalette.button : mockupSurfaceBg;
  const mockupStatusInk = appHeaderStyle === "accent" ? appPalette.buttonText : mockupSurfaceInk;
  const mockupHomeBar = appDark ? "rgba(229, 235, 246, 0.36)" : "rgba(17, 24, 39, 0.28)";
  const mockupStyle = {
    width: totalW,
    height: totalH,
    transform: `scale(${scale})`,
    "--mockup-status-bg": mockupStatusBg,
    "--mockup-status-ink": mockupStatusInk,
    "--mockup-home-bg": mockupSurfaceBg,
    "--mockup-home-bar": mockupHomeBar,
  } as React.CSSProperties;

  return <aside className={`designer-preview preview-device-${device} ${["desktop","responsive"].includes(device) ? "preview-fullscreen" : ""}`} aria-label="ตัวอย่างแอป">
    <div className="designer-preview-toolbar">
      {fullscreenRequest>0&&['desktop','responsive'].includes(device)&&onReturnToDesigner&&<button type="button" onClick={()=>{setDevice('mobile');onReturnToDesigner();}}>กลับไปออกแบบ</button>}
      <div className="device-switch" role="group" aria-label="ขนาดหน้าจอ Preview">
        {fullscreenRequest>0&&onReturnToDesigner&&<button type="button" aria-label="พรีวิวตามขนาดหน้าต่าง" aria-pressed={device==='responsive'} onClick={()=>setDevice('responsive')}>เต็มหน้าต่าง</button>}
        {([["mobile", "iPhone (393×852)", "phone"], ["tablet", "iPad (820×1180)", "tablet"], ["desktop", "คอมพิวเตอร์ (1600×900)", "monitor"]] as [string, string, IconName][]).map(([value, label, icon]) => <button key={value} className="icon-button" title={label} aria-label={label} aria-pressed={device === value} onClick={() => setDevice(value)}><Icon name={icon}/></button>)}
        {device === "tablet" && <button type="button" className="icon-button" title={rotated ? "สลับแนวตั้ง" : "หมุนแนวนอน"} aria-label={rotated ? "สลับแนวตั้ง" : "หมุนแนวนอน"} aria-pressed={rotated} onClick={() => setRotated(r => !r)}><Icon name="refresh" width="16" height="16"/></button>}
      </div>
      {!isResponsive && <span className="preview-dim-badge" title="ขนาดหน้าจออุปกรณ์จริงและอัตราส่วนการย่อ">{screenW}×{screenH} · {Math.round(scale * 100)}%</span>}
      <button className="icon-button" title="โหลดตัวอย่างใหม่" aria-label="โหลดตัวอย่างใหม่" onClick={() => { setReload({ selected, revision, url: activeUrl }); setRefresh(n => n + 1); }}><Icon name="refresh"/></button>
      <a className="icon-button button" href={activeUrl} target="_blank" rel="noreferrer" aria-label="เปิดแอปในแท็บใหม่" title="เปิดแอปในแท็บใหม่"><Icon name="external"/></a>
    </div>
    <div className="designer-preview-content">
      {showViewPicker&&<div className="field preview-view-picker"><label htmlFor="designer-preview-view">View ที่เปิดใน Preview</label><SearchSelect id="designer-preview-view" value={active} onChange={e => { setReload(null); onSelect(e.target.value); }} disabled={!previewViews.length}>{previewViews.map(v => <option key={v.name} value={v.name}>{v.label}</option>)}</SearchSelect></div>}
      <div className="designer-preview-stage" ref={area}>
        {showFrame ? (
          <div className="device-mockup-scale-box" style={{ width: Math.round(totalW * scale), height: Math.round(totalH * scale) }}>
            <div className={`designer-preview-frame device-mockup-${device} ${rotated && device === "tablet" ? "is-landscape" : ""}`} style={mockupStyle}>
              {device === "tablet" && <span className="mockup-ipad-camera" aria-hidden="true"/>}
              <div className="mockup-screen-shell">
                {device === "mobile" && (
                  <div className="mockup-iphone-statusbar" aria-hidden="true">
                    <span className="mockup-time">9:41</span>
                    <span className="mockup-dynamic-island"><span className="mockup-camera-lens"/></span>
                    <span className="mockup-status-icons">
                      <svg width="16" height="11" viewBox="0 0 16 11" fill="currentColor"><rect x="0" y="7" width="2.5" height="4" rx="0.6"/><rect x="4" y="5" width="2.5" height="6" rx="0.6"/><rect x="8" y="2.5" width="2.5" height="8.5" rx="0.6"/><rect x="12" y="0" width="2.5" height="11" rx="0.6"/></svg>
                      <svg width="20" height="11" viewBox="0 0 22 11" fill="none"><rect x="0.7" y="1" width="17.6" height="9" rx="2.4" stroke="currentColor" strokeWidth="1.2"/><rect x="2.4" y="2.6" width="14.2" height="5.8" rx="1.2" fill="currentColor"/><path d="M19.8 3.8v3.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
                    </span>
                  </div>
                )}
                {device === "desktop" && (
                  <div className="mockup-desktop-bar" aria-hidden="true">
                    <span className="mockup-dots"><i/><i/><i/></span>
                    <span className="mockup-url-pill">{activeUrl}</span>
                  </div>
                )}
                <div className="mockup-screen-viewport" style={{ width: screenW, height: iframeH }}>
                  <iframe allow="geolocation" ref={frame} key={`${revision}-${refresh}`} title="ตัวอย่างแอป" src={sourceUrl} style={{ width: screenW, height: iframeH }}/>
                </div>
                {(device === "mobile" || device === "tablet") && (
                  <div className="mockup-home-bar" aria-hidden="true"><span/></div>
                )}
              </div>
            </div>
          </div>
        ) : <div className="preview-placeholder"><Icon name="phone" width="40" height="40"/><p>สร้าง View เพื่อดูตัวอย่างแอป</p></div>}
      </div>
      {draftError&&<p className="err" role="alert">ยังแสดงการตั้งค่าล่าสุดไม่ได้: {draftError}</p>}
      {draftHidden&&<p className="hint">View ที่แก้ไขถูกซ่อนตาม Show_If</p>}
      <p className="designer-preview-context">View: {current ? (onOpenSettings ? <button className="preview-settings-link" title="เปิดการตั้งค่าของ View นี้" aria-label={`ตั้งค่า View ที่แสดง ${current.label}`} onClick={() => onOpenSettings(current.name)}>{current.label}<Icon name="settings" width="12" height="12"/></button> : <strong>{current.label}</strong>) : <strong>—</strong>}<span>ตาราง: <strong>{current?.table_name || "—"}</strong></span></p>
      <p className="designer-preview-note">รูปแบบที่แก้ไขแสดงก่อนบันทึก · Preview ใช้ข้อมูลจริง การเพิ่ม แก้ไข หรือลบข้อมูลจะบันทึกลงแอป</p>
    </div>
  </aside>;
}
