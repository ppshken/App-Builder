"use client";
import { useAppSettings } from "./AppSettingsProvider";
import type { AppSettings } from "@/lib/app-settings";
import AppIcon from "./AppIcon";
export default function AppLoading({ settings: sample, compact = false }: {settings?:AppSettings;compact?:boolean}) {
  const {settings:saved}=useAppSettings(), settings=sample || saved;
  const variant=settings.header?.appearance?.empty_state?.loading_variant||"default";
  if(variant==="skeleton"&&!compact){
    return <div className="app-loading-skeleton" role="status" aria-live="polite" aria-busy="true" aria-label={settings.loading_text}>
      <span className="sk-bar sk-title"/><span className="sk-bar sk-row"/><span className="sk-bar sk-row"/><span className="sk-bar sk-row short"/>
    </div>;
  }
  if(variant==="top_bar"){
    return <div className={`app-loading app-loading-topbar ${compact?"compact":""}`} role="status" aria-live="polite" aria-busy="true" aria-label={settings.loading_text}>
      <span className="app-loading-track"><span className="app-loading-bar"/></span>
      {!compact&&<span>{settings.loading_text}</span>}
    </div>;
  }
  if(variant==="brand"){
    return <div className={`app-loading app-loading-brand ${compact?"compact":""}`} role="status" aria-live="polite" aria-busy="true" aria-label={settings.loading_text}>
      <span className="app-loading-brand-icon"><AppIcon settings={settings}/></span>
      <span>{settings.loading_text}</span>
    </div>;
  }
  return <div className={`app-loading ${compact?"compact":""}`} role="status" aria-live="polite" aria-busy="true" aria-label={settings.loading_text} data-loading-style={settings.loading_style}>
    {settings.loading_style!=="text" && <span className="app-loading-spinner" aria-hidden="true"/>}
    {settings.loading_style!=="spinner" && <span>{settings.loading_text}</span>}
  </div>;
}
