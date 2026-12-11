"use client";
import {usePathname} from "next/navigation";
import {BUILDER_THEME_COOKIE,BUILDER_THEME_STORAGE,BuilderThemeMode,isRuntimePath,normalizeBuilderMode,STANDARD_SETTINGS,usesBuilderDarkMode,usesStandardTheme} from "@/lib/standard-theme";
import {useAuth} from "./AuthProvider";
import {pwaApplication} from "@/lib/pwa";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { fontFamily, themeColors, AppSettings, DEFAULT_SETTINGS } from "@/lib/app-settings";
const Context = createContext<{
  settings: AppSettings;
  systemDark: boolean;
  builderMode: BuilderThemeMode;
  setBuilderMode: (mode: BuilderThemeMode) => void;
  toggleBuilderMode: () => void;
  reload: () => Promise<void>;
}>({
  settings: DEFAULT_SETTINGS,
  systemDark: false,
  builderMode: "light",
  setBuilderMode: () => {},
  toggleBuilderMode: () => {},
  reload: async () => {},
});
export const useAppSettings = () => useContext(Context);
export default function AppSettingsProvider({
  children,
  initialSettings=DEFAULT_SETTINGS,
  initialBuilderMode="light",
}:{
  children:React.ReactNode;
  initialSettings?:AppSettings;
  initialBuilderMode?:BuilderThemeMode;
}) {
  const {user}=useAuth(),pathname=usePathname();
  const [settings,setSettings] = useState<AppSettings>(initialSettings);
  const [previewSettings,setPreviewSettings] = useState<AppSettings | null>(null);
  const [systemDark,setSystemDark] = useState(false);
  const [builderMode,setBuilderModeState] = useState<BuilderThemeMode>(initialBuilderMode);
  const persistBuilderMode = useCallback((mode: BuilderThemeMode) => {
    const next = normalizeBuilderMode(mode);
    setBuilderModeState(next);
    try {
      document.cookie = `${BUILDER_THEME_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
      localStorage.setItem(BUILDER_THEME_STORAGE, next);
    } catch {}
    window.dispatchEvent(new CustomEvent("nocode:builder-mode", { detail: next }));
  }, []);
  const toggleBuilderMode = useCallback(() => {
    persistBuilderMode(builderMode === "dark" ? "light" : "dark");
  }, [builderMode, persistBuilderMode]);
  async function reload() {
    // Guest PWA branding is supplied by the server for this installation.
    // The public branding endpoint describes the central app, not this PWA.
    if(!user&&pwaApplication(location.pathname))return;
    const r = await fetch(user?"/api/settings":"/api/branding"); const j = await r.json(); if (!r.ok) throw new Error(j.error); setSettings({...DEFAULT_SETTINGS,...j});
  }
  useEffect(()=>{
    const media=matchMedia("(prefers-color-scheme:dark)");
    const sync=()=>setSystemDark(media.matches);
    sync();
    media.addEventListener("change",sync);
    reload().catch(()=>{});
    const update=()=>reload().catch(()=>{});
    const onBuilderEvent=(e:Event)=>{const detail=(e as CustomEvent).detail;if(detail==="light"||detail==="dark")setBuilderModeState(detail);};
    window.addEventListener("nocode:settings",update);
    window.addEventListener("nocode:builder-mode",onBuilderEvent);
    const storage=(e:StorageEvent)=>{
      if(e.key==="nocode:settings")update();
      if(e.key===BUILDER_THEME_STORAGE&&e.newValue)setBuilderModeState(normalizeBuilderMode(e.newValue));
    };
    window.addEventListener("storage",storage);
    return()=>{media.removeEventListener("change",sync);window.removeEventListener("nocode:settings",update);window.removeEventListener("nocode:builder-mode",onBuilderEvent);window.removeEventListener("storage",storage);};
  },[user?.id]);
  useEffect(()=>{
    if(!isRuntimePath(pathname)||typeof window==="undefined"||window.parent===window){
      setPreviewSettings(null);
      return;
    }
    const receive=(event:MessageEvent)=>{
      if(event.origin!==location.origin||event.source!==window.parent||event.data?.type!=="nocode:settings-preview-draft")return;
      setPreviewSettings(event.data.settings?{...DEFAULT_SETTINGS,...event.data.settings}:null);
    };
    window.addEventListener("message",receive);
    window.parent.postMessage({type:"nocode:settings-preview-ready"},location.origin);
    return()=>window.removeEventListener("message",receive);
  },[pathname]);
  const effectiveSettings = isRuntimePath(pathname) && previewSettings ? previewSettings : settings;
  const isBuilder = usesBuilderDarkMode(pathname);
  const appearance = usesStandardTheme(pathname)
    ? (isBuilder ? { ...STANDARD_SETTINGS, mode: builderMode } : STANDARD_SETTINGS)
    : effectiveSettings;
  useEffect(()=>{
    const current=appearance;
    const dark=current.mode==="dark" || current.mode==="auto"&&matchMedia("(prefers-color-scheme:dark)").matches;
    const color=themeColors(current,dark), root=document.documentElement;
    const th=current.header?.appearance?.theme;
    const radMap={sharp:"4px",medium:"10px",rounded:"16px"};
    root.dataset.mode=dark?"dark":"light";
    root.dataset.themeRadius=th?.radius||"medium";
    root.dataset.themeSurface=th?.surface||"bordered";
    root.dataset.headerStyle=th?.header_style||"plain";
    root.dataset.sidebarStyle=th?.sidebar_style||"light";
    delete root.dataset.menuActive;
    delete root.dataset.fabStyle;
    root.style.setProperty("--app-radius",radMap[th?.radius||"medium"]);
    root.style.setProperty("--accent",color.accent);
    root.style.setProperty("--accent-soft",color.soft);
    root.style.setProperty("--brand-color",color.button);
    root.style.setProperty("--brand-contrast",color.buttonText);
    root.style.setProperty("--app-font-family",fontFamily(pathname==="/login"||pathname==="/apps"||pathname==="/"||!!pwaApplication(pathname)&&pathname.endsWith("/login")?"noto-sans-thai":current.font));
    root.style.setProperty("--app-font-weight",String(current.font_weight));
    root.style.setProperty("--font-scale",String(current.font_size/14));
    document.title=effectiveSettings.name||current.name;
  },[appearance,effectiveSettings.name,systemDark,pathname]);
  return <Context.Provider value={{settings:effectiveSettings,systemDark,builderMode,setBuilderMode:persistBuilderMode,toggleBuilderMode,reload}}>{children}</Context.Provider>;
}
export function settingsChanged(){window.dispatchEvent(new Event("nocode:settings"));try{localStorage.setItem("nocode:settings",String(Date.now()));}catch{}}
