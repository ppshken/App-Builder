import {readStoredRuntime,storeRuntime,clearStoredRuntime} from "./runtime-storage";
// Browser-local shared reads: also deduplicate overlapping transition/StrictMode mounts.
let storageScope="",generation=0,listEpoch=0;
const listSnapshots=new Map<string,{value:RuntimeListSnapshot;freshUntil:number;expires:number}>();
const prefetchedViews=new Map<string,number>();
export type RuntimeListSnapshot={payload:any;expressions?:Record<string,import("./expression").ExpressionTable>;versions:Record<string,string>};
export function invalidateRuntimeLists(){listEpoch++;listSnapshots.clear();prefetchedViews.clear();}
export function runtimeListEpoch(){return listEpoch;}
export function readRuntimeList(key:string){
 if(!storageScope)return;
 const cached=listSnapshots.get(key);if(!cached)return;
 listSnapshots.delete(key);if(cached.expires<=Date.now())return;
 listSnapshots.set(key,cached);return cached.value;
}
export function isRuntimeListStale(key:string){
 const cached=listSnapshots.get(key);
 return !cached||cached.freshUntil<=Date.now();
}
export function rememberRuntimeList(key:string,value:RuntimeListSnapshot,epoch:number){
 if(!storageScope||epoch!==listEpoch)return;
 const rows=Array.isArray(value.payload)?value.payload:value.payload?.rows;
 if(!Array.isArray(rows)||rows.length>200||Object.values(value.expressions||{}).some(table=>table.rows.length>500))return;
 if(JSON.stringify(value).length>500_000)return;
 const now=Date.now();
 listSnapshots.delete(key);listSnapshots.set(key,{value,freshUntil:now+60_000,expires:now+300_000});
 while(listSnapshots.size>60)listSnapshots.delete(listSnapshots.keys().next().value!);
}
export function prefetchRuntimeView(view:{name?:string;table_name?:string;kind?:string;sort_column?:string;sort_dir?:string;slice_name?:string},email=""){
 if(typeof window==="undefined"||!view?.table_name||!["table","list","kanban"].includes(view.kind||""))return;
 const pKey=`${storageScope}:${view.name||view.table_name}:${email}`;
 const last=prefetchedViews.get(pKey)||0;
 if(Date.now()-last<30_000)return;
 prefetchedViews.set(pKey,Date.now());
 const sort=encodeURIComponent(view.sort_column||"id");
 const dir=encodeURIComponent(view.sort_dir||"desc");
 const slice=view.slice_name?`&slice=${encodeURIComponent(view.slice_name)}`:"";
 void fetch(`/api/data/${encodeURIComponent(view.table_name)}?q=&sort=${sort}&dir=${dir}&page=1&page_size=25&filters=%5B%5D${slice}`,{
  headers:{"x-nocode-preview-email":email},
  priority:"low" as RequestInit["priority"],
 }).catch(()=>{});
}
export function configureRuntimeStorage(scope:string){if(storageScope!==scope){storageScope=scope;entries.clear();recordSnapshots.clear();invalidateRuntimeLists();generation++;}}
export function invalidateRuntimeStorage(){generation++;invalidateRuntimeLists();return clearStoredRuntime();}
const entries = new Map<string, { expires: number; promise: Promise<any> }>();
const recordSnapshots=new Map<string,{row:any;expires:number}>();
export function rememberRuntimeRow(table:string,row:any,email:string,slice="") {
 const key=JSON.stringify([table,row.id,email,slice]);
 recordSnapshots.delete(key);recordSnapshots.set(key,{row,expires:Date.now()+60000});
 while(recordSnapshots.size>100)recordSnapshots.delete(recordSnapshots.keys().next().value!);
}
export function runtimeRowSnapshot(table:string,id:number,email:string,slice="") {
 const key=JSON.stringify([table,id,email,slice]),entry=recordSnapshots.get(key);
 if(!entry||entry.expires<Date.now()){recordSnapshots.delete(key);return undefined;}return entry.row;
}
export function publishRuntimeRow(table:string,id:number,email:string,row?:any) {
 if(typeof window!=="undefined")window.dispatchEvent(new CustomEvent("nocode:row-change",{detail:{table,id,email,row}}));
}
export function clearRuntimeCache(scope: "all" | "data" = "all") {
  recordSnapshots.clear();invalidateRuntimeStorage();
  if (scope === "all") { entries.clear(); return; }
  for (const key of entries.keys()) {
    const [url] = JSON.parse(key) as [string,string];
    if (url.startsWith("/api/view-data/") || url.startsWith("/api/data/") || url.startsWith("/api/expression-data") || url === "/api/views?runtime=1") entries.delete(key);
  }
}
export function runtimeJSON(url: string, email = "", maxAge = 60000): Promise<any> {
  const key = JSON.stringify([url, email]);
  const cached = entries.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;
  const entry = { expires: Infinity, promise: Promise.resolve() as Promise<any> };
  const epoch=generation,scope=storageScope;
  const persistent=!!scope&&maxAge>0&&/^\/api\/(?:data\/|view-data\/|expression-data)/.test(url);
  const network=()=>fetch(url, {headers: {"x-nocode-preview-email": email}}).then(async response => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "โหลดข้อมูลไม่ได้ กรุณาลองใหม่");
    entry.expires = Date.now() + maxAge;
    if(persistent&&epoch===generation&&scope===storageScope)void storeRuntime(scope,key,data,Date.now()+Math.min(maxAge,15000));
    return data;
  });
  entry.promise = (async()=>{if(persistent){const stored=await readStoredRuntime(scope,key);if(stored!==undefined&&epoch===generation&&scope===storageScope){entry.expires=Date.now()+1000;return stored;}}return network();})().catch(error => { if (entries.get(key) === entry) entries.delete(key); throw error; });
  if (entries.size >= 100) entries.delete(entries.keys().next().value!);
  entries.set(key, entry);
  return entry.promise;
}
if (typeof window !== "undefined") window.addEventListener("nocode:metadata", () => clearRuntimeCache());
