import {developmentAccess} from '@/lib/development-workspace';
import {draftManifest,isDevelopmentDraft} from '@/lib/releases';
import {BUILDER_THEME_COOKIE,normalizeBuilderMode,STANDARD_SETTINGS,usesBuilderDarkMode,usesStandardTheme} from "@/lib/standard-theme";
import {pwaBrand} from '@/lib/pwa-server';
import {pwaBase} from '@/lib/pwa';
import {applicationCookie,withApplication} from '@/lib/application-context';
import {legacyRequestIdentity} from '@/lib/legacy-request-identity';
import {readSystemAppSettings} from '@/lib/system-application-catalog';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
import {systemExpressionUser} from '@/lib/system-user-settings';
import RealtimeSync from "./components/RealtimeSync";
import {withDatabase} from "@/lib/db";
import {DRAFT_COOKIE,openDraft} from "@/lib/releases";
import "leaflet/dist/leaflet.css";
import {landingPage} from "@/lib/landing-page";
import {readAppSettings} from "@/lib/settings-server";
import {fontFamily,themeColors} from "@/lib/app-settings";
import type {CSSProperties} from "react";
import {headers,cookies} from "next/headers";
import {redirect} from "next/navigation";
import {SESSION_COOKIE} from "@/lib/auth";
import {expressionUser} from "@/lib/user-settings";
import {accessFor} from "@/lib/permissions";
import {NO_ACCESS} from "@/lib/access";
import AuthProvider from "./components/AuthProvider";
import "./fonts.css";
import "./globals.css";
import "./runtime-layout.css";
import ImagePreviewProvider from "./components/ImagePreviewProvider";
import AppShell from "./components/AppShell";
import AppSettingsProvider from "./components/AppSettingsProvider";
export async function generateMetadata(){const id=(await headers()).get('x-nocode-pwa'),brand=id?await pwaBrand(id):null;return brand?{title:brand.name,manifest:pwaBase(id!)+ 'manifest.webmanifest',appleWebApp:{capable:true,title:brand.name,statusBarStyle:'default' as const},icons:{apple:pwaBase(id!)+'icon/192'}}:{title:'App Builder',icons:{icon:'/builder-logo.png',apple:'/builder-logo.png'}};}
export default async function Root({ children }: { children: React.ReactNode }) {
  const requestHeaders=await headers(),requestCookies=await cookies();
  const pwa=requestHeaders.get("x-nocode-pwa"),path=requestHeaders.get("x-nocode-path") || "/";
  const page=path.split('?')[0],selectedApp=pwa||applicationCookie(requestCookies.toString());
  if(page.startsWith('/public/')){
    return (
      <html lang="th" suppressHydrationWarning>
        <body>{children}</body>
      </html>
    );
  }
  const universalPg=isUniversalPostgresRuntime();
  const runtime=universalPg?await getSystemRuntime():null;
  const identityOptions={appId:page==='/login'?undefined:selectedApp,allowUnavailableApp:true,platformAccess:page==='/apps',includeSetup:true};
  const {user,needsSetup,application:liveApplication,access:liveAccess}=runtime
    ?await runtime.identity.resolve(requestCookies.get(SESSION_COOKIE)?.value||'',identityOptions)
    :await legacyRequestIdentity(requestCookies.get(SESSION_COOKIE)?.value||'',identityOptions);
  let application=liveApplication,access=liveAccess;
  if(page!=="/login"&&!user)redirect((pwa?pwaBase(pwa)+"login":"/login")+"?next="+encodeURIComponent(pwa?pwaBase(pwa)+new URL(path,"http://local").search:path));
  if(user&&page==='/apps'&&new URL(path,'http://local').searchParams.get('tab')==='central'&&user.role!=='owner')redirect('/apps');
  if(user&&page!=='/login'&&page!=='/apps'&&!application)redirect('/apps');
  const requested=new URL(path,'http://local').searchParams.get('app');
  if(!pwa&&user&&page==='/run'&&requested&&requested!==application?.id)redirect('/apps?open='+encodeURIComponent(requested)+'&next='+encodeURIComponent(path));
  if(page==="/login"&&user)redirect(pwa?pwaBase(pwa):landingPage(user));
  if(user&&page!=="/login"&&page!=="/run"&&page!=="/apps"&&page!=="/"&&(!access.builder||((page==="/users"||page==="/backups"||page==="/audit-log")&&!access.owner)))redirect("/run");
  const scoped=<T,>(work:()=>T)=>application?withApplication(application,work):work();
  let settings=runtime?await readSystemAppSettings(runtime.database,application?.id||'default',!user||!application):scoped(()=>readAppSettings(!user||!application));if(pwa&&!user){const brand=await pwaBrand(pwa);if(brand)settings={...settings,name:brand.name,icon_image:pwaBase(pwa)+"icon/192"};}const draftId=runtime||pwa?undefined:requestCookies.get(DRAFT_COOKIE)?.value;
  if(draftId&&user&&access.builder&&page!=="/login"&&page!=="/releases"){try{const draft=scoped(()=>openDraft(draftId,user.id));try{const manifest=scoped(()=>draftManifest(draftId,user.id));if(isDevelopmentDraft(manifest)&&application){const development=developmentAccess(draft,application,access);application=development.application;access=development.access;}settings=scoped(()=>withDatabase(draft,()=>readAppSettings()));}finally{draft.close();}}catch{}}
  const builderMode=normalizeBuilderMode(requestCookies.get(BUILDER_THEME_COOKIE)?.value);
  const isBuilder=usesBuilderDarkMode(page);
  const appearance=usesStandardTheme(page)?(isBuilder?{...STANDARD_SETTINGS,mode:builderMode}:STANDARD_SETTINGS):settings;
  const dark=appearance.mode==="dark",colors=themeColors(appearance,dark);
  const style={"--accent":colors.accent,"--accent-soft":colors.soft,"--brand-color":colors.button,"--brand-contrast":colors.buttonText,"--app-font-family":fontFamily(page==="/login"||page==="/apps"||page==="/"?"noto-sans-thai":appearance.font),"--app-font-weight":String(appearance.font_weight),"--font-scale":String(appearance.font_size/14)} as CSSProperties;
  const palettes=JSON.stringify({light:themeColors(appearance,false),dark:themeColors(appearance,true)}).replace(/</g,"\\u003c");
  const bootstrap=`(()=>{const root=document.documentElement,dark=matchMedia('(prefers-color-scheme:dark)').matches,palette=(${palettes})[dark?'dark':'light'];root.dataset.mode=dark?'dark':'light';for(const [key,value] of Object.entries({'--accent':palette.accent,'--accent-soft':palette.soft,'--brand-color':palette.button,'--brand-contrast':palette.buttonText}))root.style.setProperty(key,value);})();`;
  const plainAccess=JSON.parse(JSON.stringify(access));
  const plainSettings=JSON.parse(JSON.stringify(settings));
  const plainUser=user?JSON.parse(JSON.stringify(user)):null;
  const formulaUser=user&&application
    ?runtime?await systemExpressionUser(runtime.database,application.id,user,access):scoped(()=>expressionUser(user))
    :{};
  return (
    <html lang="th" data-mode={dark?"dark":"light"} style={style} suppressHydrationWarning><head>{appearance.mode==="auto"&&<script dangerouslySetInnerHTML={{__html:bootstrap}}/>}</head><body>
      <AuthProvider initialApplication={application?.id||'default'} initialWorkspace={access.builder?(draftId||"live"):"live"} user={plainUser} needsSetup={needsSetup} access={plainAccess} expressionUser={formulaUser}><RealtimeSync/><AppSettingsProvider initialSettings={plainSettings} initialBuilderMode={builderMode}><ImagePreviewProvider><AppShell>{children}</AppShell></ImagePreviewProvider></AppSettingsProvider></AuthProvider>
    </body></html>
  );
}
