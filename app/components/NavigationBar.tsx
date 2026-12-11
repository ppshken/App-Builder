"use client";
import {forwardRef,useEffect,useState,type CSSProperties} from "react";
import Icon from "./Icon";
import type {IconName} from "@/lib/icons";
import {navigationHeight,featuredNavigationItem,type NavigationSettings} from "@/lib/navigation";
export type NavigationItem={name:string;label:string;icon:IconName;badge?:number|null;badgeColor?:string};
const NavigationBar=forwardRef<HTMLDivElement,{items:NavigationItem[];active:string;settings:NavigationSettings;onSelect?:(name:string)=>void;className?:string;staticPreview?:boolean;mobile?:boolean;label?:string}>(function NavigationBar({items,active,settings,onSelect,className="",staticPreview=false,mobile=false,label="Primary Navigation"},ref){
 const [moreOpen,setMoreOpen]=useState(false);
 const hasOverflow=mobile&&!staticPreview&&items.length>5;
 const visibleItems=hasOverflow?items.slice(0,4):items;
 const overflowItems=hasOverflow?items.slice(4):[];
 const overflowActive=overflowItems.some(i=>i.name===active);
 const overflowBadgeCount=overflowItems.reduce((sum,i)=>sum+(typeof i.badge==="number"?i.badge:0),0);
 useEffect(()=>{if(!hasOverflow)setMoreOpen(false);},[hasOverflow]);
 useEffect(()=>{
  if(!moreOpen)return;
  const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape")setMoreOpen(false);};
  window.addEventListener("keydown",onKey);
  return()=>window.removeEventListener("keydown",onKey);
 },[moreOpen]);
 const featured=settings.style.startsWith("raised")?featuredNavigationItem(visibleItems.map(i=>i.name),settings):"";
 const classes="app-navigation nav-style-"+settings.style+" nav-labels-"+settings.labels+" nav-surface-"+settings.surface+" nav-density-"+settings.density+" "+className;
 return <><div ref={ref} role={staticPreview?undefined:"navigation"} aria-label={staticPreview?undefined:label} className={classes} style={staticPreview?undefined:{"--app-navigation-height":navigationHeight(settings)+"px"} as CSSProperties} hidden={!items.length}>{visibleItems.map(item=>{
  const current=item.name===active,hasBadge=typeof item.badge==="number",badgeText=hasBadge?(item.badge!>99?"99+":String(item.badge)):"",content=<><span className="nav-icon"><Icon name={item.icon}/>{hasBadge&&<span className={"nav-icon-badge badge-tone-"+(item.badgeColor||"neutral")}>{badgeText}</span>}</span><span className="nav-label">{item.label}</span></>;
  return staticPreview?<span key={item.name} className="app-nav-item" aria-current={current?"page":undefined} data-featured={item.name===featured?"true":undefined}>{content}</span>:<button type="button" key={item.name} className="app-nav-item" aria-label={hasBadge?`${item.label} (${item.badge})`:item.label} title={hasBadge?`${item.label} (${item.badge})`:item.label} aria-current={current?"page":undefined} data-featured={item.name===featured?"true":undefined} onClick={()=>{setMoreOpen(false);onSelect?.(item.name);}}>{content}</button>;
 })}{hasOverflow&&<button type="button" className="app-nav-item app-nav-more-btn" aria-label="เพิ่มเติม" title="เพิ่มเติม" aria-haspopup="dialog" aria-expanded={moreOpen} aria-current={overflowActive?"page":undefined} onClick={()=>setMoreOpen(v=>!v)}><span className="nav-icon"><Icon name="grid"/>{overflowBadgeCount>0&&<span className="nav-icon-badge badge-tone-neutral">{overflowBadgeCount>99?"99+":String(overflowBadgeCount)}</span>}</span><span className="nav-label">เพิ่มเติม</span></button>}</div>
 {moreOpen&&hasOverflow&&<div className="nav-more-backdrop" onClick={()=>setMoreOpen(false)}><div className="nav-more-sheet" role="dialog" aria-modal="true" aria-label="เมนูเพิ่มเติม" onClick={e=>e.stopPropagation()}><div className="nav-more-header"><strong>เมนูเพิ่มเติม</strong><button type="button" className="icon-button" aria-label="ปิดเมนูเพิ่มเติม" onClick={()=>setMoreOpen(false)}><Icon name="close" width="18" height="18"/></button></div><div className="nav-more-grid">{overflowItems.map(item=>{const current=item.name===active,hasBadge=typeof item.badge==="number",badgeText=hasBadge?(item.badge!>99?"99+":String(item.badge)):"";return <button type="button" key={item.name} className={`nav-more-item ${current?"is-active":""}`} aria-current={current?"page":undefined} onClick={()=>{setMoreOpen(false);onSelect?.(item.name);}}><span className="nav-more-icon"><Icon name={item.icon} width="22" height="22"/>{hasBadge&&<span className={"nav-icon-badge badge-tone-"+(item.badgeColor||"neutral")}>{badgeText}</span>}</span><span className="nav-more-label">{item.label}</span></button>;})}</div></div></div>}</>;
});
export default NavigationBar;
