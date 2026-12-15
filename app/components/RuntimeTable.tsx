"use client";
import {newFormSubmission} from '@/lib/form-submission-client';
import {checkCreateBeforeOpen} from '@/lib/create-preflight';
import ListCard from './ListCard';
import {useExcelColumns} from './useExcelColumns';
import {runtimeFields,viewExpressionSources} from "@/lib/view-projection";
import {expressionLookup} from "@/lib/expression-lookup";
import {requiredRefresh,type DataRefreshReceipt} from '@/lib/data-refresh';
import {createRefreshQueue} from '@/lib/refresh-queue';
import {decimalLabel} from '@/lib/decimal-format';
import {booleanLabel} from '@/lib/boolean-labels';

import ScannableField from './ScannableField';
import {scanCode} from '@/lib/barcode';
import {normalizeValue as normalizeScannedValue} from '@/lib/columns';

import {tableFormView} from "@/lib/views";
import useRealtimeRevision from "./useRealtimeRevision";
import GroupNavigation from "./GroupNavigation";
import {viewGroups,groupTree,groupAtPath,type GroupNode} from "@/lib/view-groups";
import RuntimeCloseButton from "./RuntimeCloseButton";
import type {NavigationGuard} from "./useRuntimeExit";
import ViewNotice from "./ViewNotice";
import {createUuid} from "@/lib/uuid";

import {detailItemOrder} from "@/lib/view-display";

import {useActionPreview} from "./useActionPreview";
import {withDraftExpressionRows,contextualFormDefaults,resetDependentRefChoices,type DraftExpressionScope} from "@/lib/draft-expression";
import {applyFormEditResets,editResetTriggered} from "@/lib/columns";
import SignatureField from "./SignatureField";
import UserField from "./UserField";
import {valueLabel} from "@/lib/value-types";
import AttachmentValue from "./AttachmentValue";
import PartOfForms from "./PartOfForms";
import type {ChildGroup} from "@/lib/part-of-records";

import DetailTabs from "./DetailTabs";
import FormTabs,{type FormTabsHandle} from "./FormTabs";
import DetailField from './DetailField';
import {detailEmpty} from '@/lib/detail-field-config';
import BulkActionToolbar from './BulkActionToolbar';
import BulkEditDialog from './BulkEditDialog';
import InlineCellEditor, { isInlineEditableColumn } from './InlineCellEditor';
import SeedFilterBanner from './SeedFilterBanner';
import { dashboardFiltersToDataFilters, readSeedDashboardFilters, readSeedDashboardSearch, readSeedDashboardSource } from '@/lib/dashboard-seed-filters';
import {toggleBulkRows,type BulkSelection} from '@/lib/bulk-action-config';
import {runtimeViewName} from "@/lib/view-names";
import DecoratedValue from "./DecoratedValue";
import SwipeableRecordCard from "./SwipeableRecordCard";
import { rowHighlightFor } from "@/lib/data-decoration";
import RecordLabel from "./RecordLabel";
import LocationField from "./LocationField";
import LocationMap from "./LocationMap";
import {parseCoordinates} from "@/lib/location";
import {prepareImage} from "@/lib/image-upload";
import {createPendingImages,submitFormWithImages} from '@/lib/pending-images';
import {PendingImagesContext,usePendingImages} from './PendingImagesProvider';

import {actionNavigationUrl} from "@/lib/action-navigation";
import ExcelTransfer from "./ExcelTransfer";
import ActionButton from "./ActionButton";
import TableRowActions,{type TableRowEntry} from "./TableRowActions";
import {actionPermission,appearance as actionAppearance} from "@/lib/action-config";
import {contrastRatio} from "@/lib/app-settings";

import {tableAccess} from "@/lib/access";
import {useAuth} from "./AuthProvider";
import TableTabs from "./TableTabs";
import {runtimeJSON, clearRuntimeCache,readRuntimeList,isRuntimeListStale,rememberRuntimeList,runtimeListEpoch,rememberRuntimeRow,runtimeRowSnapshot,publishRuntimeRow} from "@/lib/runtime-cache";
import ViewDataTabs from "./ViewDataTabs";
import ViewQuickFilters from "./ViewQuickFilters";
import RemoteRefChoice from "./RemoteRefChoice";
import ChoiceInput from "./ChoiceInput";
import SearchSelect from "@/app/components/SearchSelect";
import DataFilters from "./DataFilters";
import type {DataFilter} from "@/lib/data-filters";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef, useContext, useId } from "react";

import { useAppSettings } from "./AppSettingsProvider";
import PreviewImage from "./PreviewImage";
import InlineRelated from "./InlineRelated";
import PagedList from "./PagedList";
import type { RelatedList } from "@/lib/lists";
import Link from "next/link";
import AppLoading from "@/app/components/AppLoading";
import ConfirmDialog from "@/app/components/ConfirmDialog";
import RuntimeScreen from "@/app/components/RuntimeScreen";
import EditorDialog from "@/app/components/EditorDialog";
import UniformTable from "./UniformTable";
import Icon from "@/app/components/Icon";
import { Column, FORMULA_FIELDS, formState, enumListLabel, enumListImage, labelTextColumn, refTablesOf } from "@/lib/columns";
import { dateTimeInput, dateTimeLabel, dateLabel } from "@/lib/datetime";
import { displaySettings } from "@/lib/view-display";
import { AppView, visibleColumns, relatedInlineView, relatedTitle } from "@/lib/views";
import ActionInputModal from "./ActionInputModal";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import type { RowAction, Slice } from "@/lib/automation";
import { asBoolean, evaluateExpression, formRefSelects, formRefSnapshotKey, ExpressionTable } from "@/lib/expression";

function formRefValues(fields:string[],row:Record<string,unknown>,original?:Record<string,unknown>){
  const id=(value:unknown)=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};
  return fields.length?JSON.stringify(Object.fromEntries(fields.map(field=>[field,[...new Set(
    original?[id(row[field]),id(original[field])]:[id(row[field])],
  )]]))):'';
}
const formRefQuery=(values:string)=>values?'&form_ref_values='+encodeURIComponent(values):'';
type Table = { source_kind?:string;source_id?:string; name: string; label: string; columns: Column[]; related?: RelatedList[] };

function RuntimeTableContent({ dataRefreshReceipt,realtimeActive=true,mapScope, dashboardSearch, dashboardFilters, draftExpressionScope, onDraftSaved,draftValues,parentLink, relatedForm=false, modalDialog=false, table, selectedRow, runtimeView, referenceViews = [], inlineViews = [], initialRow, initialValues, initialEdit = false, previewEmail: suppliedEmail = "", onOpenReference, onScreenChange, onReturn, onCloseDetails, onSavedDetail, onDataChange, onNavigate, successMessage = "", registerNavigationGuard, onReady, dataRevision = 0 }: {dataRefreshReceipt?:DataRefreshReceipt;realtimeActive?:boolean;mapScope?:string;dashboardSearch?:string;dashboardFilters?:DashboardAppliedFilter[];draftExpressionScope?:DraftExpressionScope;onDraftSaved?:(values:Record<string,any>,options?:{reopen?:boolean})=>void|Promise<void>;draftValues?:Record<string,any>;parentLink?:string; relatedForm?:boolean; modalDialog?:boolean; dataRevision?:number; onReady?:()=>void; table: string; selectedRow?:number; runtimeView?: AppView; referenceViews?: AppView[]; inlineViews?: AppView[]; initialRow?: number; initialValues?:Record<string,unknown>; initialEdit?: boolean; previewEmail?: string; onOpenReference?: (table: string, id: number, kind?:"detail"|"form",source?:AppView) => void; onScreenChange?: (name: string, open: boolean, id?: number,title?:string) => void; onReturn?: (message?: string) => void; onCloseDetails?: () => void; onSavedDetail?:(table:string,id:number,message:string)=>void; onNavigate?: (view: AppView, id?: number,values?:Record<string,unknown>,source?:AppView) => void; successMessage?: string; registerNavigationGuard?: (guard: NavigationGuard | null) => void; onDataChange?: (receipt?:DataRefreshReceipt) => void }) {
  const pendingImages=usePendingImages()!,imageFrame=useId(),formSubmission=useRef(newFormSubmission()),refSubmission=useRef(newFormSubmission());
  const {settings: appSettings} = useAppSettings();
  const {user,access,expressionUser,application,workspace}=useAuth(), baseRights=tableAccess(access,table), previewEmail=user?.email || suppliedEmail;
  const [allTables,setAllTables]=useState<Table[]>([]);
  const external=allTables.find(t=>t.name===table)?.source_kind==="EXTERNAL_REST_API",rights=external?{...baseRights,create:false,update:false,delete:false}:baseRights;
  const [excelOpen,setExcelOpen]=useState(false);
  const [clearOpen,setClearOpen]=useState(false),[clearConfirmation,setClearConfirmation]=useState(""),[clearError,setClearError]=useState("");
  async function clearAll(){if(busy||clearConfirmation!=="เคลียร์ข้อมูลทั้งหมด")return;setBusy(true);setClearError("");try{const r=await fetch(`/api/data/${table}/clear`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirmation:clearConfirmation})}),j=await r.json();if(!r.ok)throw Error(j.error);clearRuntimeCache("data");setClearOpen(false);setClearConfirmation("");setForm(null);setDetail(null);setSaved(`เคลียร์ข้อมูลทั้งหมดแล้ว ${j.deleted} รายการ · ID ใหม่เริ่มที่ 1`);await refreshAfterMutation();}catch(e){setClearError((e as Error).message);}finally{setBusy(false);}}
  const [relatedViews,setRelatedViews] = useState<AppView[]>([]), [hiddenInline,setHiddenInline] = useState<string[]>([]);
  const [savedRowActions, setRowActions] = useState<RowAction[]>([]), [sliceColumns, setSliceColumns] = useState<string[]>([]), [pendingAction, setPendingAction] = useState<{action:RowAction;row:any;confirmText?:string}|null>(null), [modalAction, setModalAction] = useState<{action:RowAction;row:any}|null>(null);
  const {actions:rowActions,isPreview:isPreviewAction}=useActionPreview(savedRowActions,table);
  const sliceQuery = runtimeView?.slice_name ? `&slice=${encodeURIComponent(runtimeView.slice_name)}` : "";
  const requestHeaders = { "x-nocode-preview-email": previewEmail };
  const knownRealtime=useRef<Record<string,string>>({});
  const realtimeRevision=useRealtimeRevision(table,realtimeActive,knownRealtime),refreshSource=useId(),externalDataRevision=dataRevision;
  dataRevision+=realtimeRevision;
  const nestedLevels=viewGroups(runtimeView),nestedMode=!!runtimeView&&['list','table'].includes(runtimeView.kind)&&nestedLevels.length>1;
  const stickyGroups=nestedMode&&dashboardSearch===undefined;
  const [groupSearchControls,setGroupSearchControls]=useState<HTMLDivElement|null>(null);
  useLayoutEffect(()=>{
    const panel=groupSearchControls?.parentElement;
    if(!stickyGroups||!groupSearchControls||!panel)return;
    const measure=()=>panel.style.setProperty('--runtime-group-controls-height',groupSearchControls.getBoundingClientRect().height+'px');
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(groupSearchControls);
    return()=>{observer.disconnect();panel.style.removeProperty('--runtime-group-controls-height');};
  },[stickyGroups,groupSearchControls]);
  const [groupPath,setGroupPath]=useState<string[]>([]),[groupAll,setGroupAll]=useState(false);
  const groupingKey=JSON.stringify(nestedLevels);
  const [serverGroups,setServerGroups]=useState<GroupNode<any>[]>([]),[groupTotal,setGroupTotal]=useState(0),[groupCounts,setGroupCounts]=useState<Record<string,number>>({});
  const [meta, setMeta] = useState<Table | null | false>(null), [rows, setRows] = useState<any[]>([]), [refs, setRefs] = useState<Record<string, any[]>>({});
  const [rowsLoading,setRowsLoading]=useState(true),[refreshVisible,setRefreshVisible]=useState(false), rowRequest=useRef(0);
  useEffect(()=>{setRefreshVisible(false);if(!rowsLoading)return;const timer=setTimeout(()=>setRefreshVisible(true),180);return()=>clearTimeout(timer);},[rowsLoading]);
  const [expressionTables, setExpressionTables] = useState<Record<string, ExpressionTable>>({});
  const equalityRows=useMemo(()=>expressionLookup(),[expressionTables,draftExpressionScope]);
  const expressionOptions = { getEqualityRows:equalityRows,enableSelectMemo:true, ...expressionUser, tableName:table, tables: withDraftExpressionRows(expressionTables,draftExpressionScope), refTables: meta ? refTablesOf(meta.columns) : {} };
  const scopedExpressions=useRef(false),listExpressionTables=useRef<Record<string,ExpressionTable>>({});
  const listDefaults=runtimeView?.kind==="table"?appSettings.display_defaults.table:appSettings.display_defaults.list;
  const listFields=meta&&!initialRow?runtimeFields(meta.columns,runtimeView,listDefaults,rowActions,sliceColumns):undefined;
  const fieldsKey=listFields?JSON.stringify(listFields):"";
  const fieldsQuery=fieldsKey?"&fields="+encodeURIComponent(fieldsKey):"";
  const expressionSources=(names?:string[])=>JSON.stringify(viewExpressionSources(Object.fromEntries(Object.entries(displaySettings(runtimeView?.display,listDefaults).data_styles||{}).filter(([column])=>!names||names.includes(column)))));
  const extraSources=expressionSources(listFields);
  const sourceQuery=fieldsQuery+((extraSources!=="[]"&&encodeURIComponent(extraSources).length<2000)?"&extra_sources="+encodeURIComponent(extraSources):"")+sliceQuery;
  async function fetchExpressionTables(displayOnly=false,parentIds:number[]=[form?.id||detail?.id||initialRow||draftValues?.id].filter(Boolean).map(Number),extraQuery="",signal?:AbortSignal) { const r = await fetch(`/api/expression-data?table=${encodeURIComponent(table)}${displayOnly ? "&display=1&ref_scope=1" : ""}${displayOnly&&!form&&!detail&&!initialRow?sourceQuery:""}&related_parent_ids=${encodeURIComponent(JSON.stringify(parentIds))}${extraQuery}`, { headers: requestHeaders,signal }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; }
  const requestedRelated=runtimeView?.position==='inline'?initialValues?.__related_scope as {owner?:string;id?:number;column?:string}|undefined:undefined;
  const relatedScope=requestedRelated&&typeof requestedRelated.owner==='string'&&/^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner)&&typeof requestedRelated.column==='string'&&/^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column)&&Number.isSafeInteger(requestedRelated.id)&&requestedRelated.id!>0?requestedRelated:undefined;
  const [dashboardLimit,setDashboardLimit]=useState(200),dashboardSentinel=useRef<HTMLDivElement>(null);
  const [tabFilter,setTabFilter]=useState<DataFilter|null>(null);
  const tabColumnName=runtimeView?.display?.tabs_column||'';
  const activeTabFilter=tabFilter?.column===tabColumnName?tabFilter:null;
  useEffect(()=>{setTabFilter(null);},[table,runtimeView?.name,tabColumnName]);
  const [quickFilters,setQuickFilters]=useState<DataFilter[]>([]);
  const quickFilterKey=JSON.stringify(runtimeView?.display?.filter_columns||[]);
  useEffect(()=>{const names:string[]=JSON.parse(quickFilterKey);setQuickFilters(old=>old.filter(f=>names.includes(f.column)));},[table,runtimeView?.name,quickFilterKey]);
  const [filters,setFilters]=useState<DataFilter[]>([]),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(25),[total,setTotal]=useState(0),[pages,setPages]=useState(1);
  const seededFiltersKey=JSON.stringify(readSeedDashboardFilters(initialValues));
  const seededSearch=readSeedDashboardSearch(initialValues);
  const seededSource=readSeedDashboardSource(initialValues);
  const [seedFilters,setSeedFilters]=useState<DashboardAppliedFilter[]>(()=>readSeedDashboardFilters(initialValues));
  useEffect(()=>{setSeedFilters(readSeedDashboardFilters(initialValues));setPage(1);},[seededFiltersKey]);
  const effectiveDashboardFilters=dashboardFilters ?? (seedFilters.length ? seedFilters : undefined);
  const convertedDashboardFilters:DataFilter[]=useMemo(()=>meta&&effectiveDashboardFilters?.length?dashboardFiltersToDataFilters(effectiveDashboardFilters,meta.columns):[],[effectiveDashboardFilters,meta]);
  const dashboardFilterSig=JSON.stringify(convertedDashboardFilters);
  useEffect(()=>{if(effectiveDashboardFilters!==undefined)setPage(1);},[dashboardFilterSig]);
  const activeFilters=JSON.stringify([...(activeTabFilter?[activeTabFilter]:[]),...quickFilters,...convertedDashboardFilters,...filters.filter(f=>["empty","not_empty"].includes(f.op)||f.value?.trim()),...(relatedScope?[{column:relatedScope.column!,op:"eq",value:String(relatedScope.id)}]:[])]);
  const [q, setQ] = useState(()=>dashboardSearch===undefined?seededSearch:""), [sort, setSort] = useState(runtimeView?.sort_column || "id"), [dir, setDir] = useState(runtimeView?.sort_dir || "desc");
  const [searchTerm,setSearchTerm]=useState(()=>dashboardSearch ?? seededSearch);
  useEffect(()=>{if(dashboardSearch===undefined&&seededSearch){setQ(seededSearch);setSearchTerm(seededSearch);setPage(1);}},[seededSearch,dashboardSearch]);
  const rowQueryKey=JSON.stringify([application,workspace,user?.id,runtimeView?.name,table,fieldsKey,sourceQuery,searchTerm,sort,dir,page,pageSize,groupingKey,nestedMode?groupPath:[],activeFilters,sliceQuery,mapScope,dashboardSearch===undefined,nestedMode,previewEmail]),currentRowQuery=useRef(rowQueryKey);currentRowQuery.current=rowQueryKey;
  const refreshEpoch=useRef({stamp:{data:externalDataRevision,realtime:realtimeRevision},list:0,detail:0});
  const refreshNeeded=requiredRefresh(refreshEpoch.current.stamp,{data:externalDataRevision,realtime:realtimeRevision},dataRefreshReceipt,{source:refreshSource,table,slice:runtimeView?.slice_name||'',recordId:initialRow,query:rowQueryKey});
  if(refreshNeeded.list)refreshEpoch.current.list++;if(refreshNeeded.detail)refreshEpoch.current.detail++;
  refreshEpoch.current.stamp={data:externalDataRevision,realtime:realtimeRevision};
  const listDataRevision=refreshEpoch.current.list,detailDataRevision=refreshEpoch.current.detail;
  useEffect(()=>{const timer=setTimeout(()=>{setSearchTerm(dashboardSearch ?? q);setPage(1);},dashboardSearch!==undefined?0:q?200:0);return()=>clearTimeout(timer);},[q,dashboardSearch]);
  const [bulkSelection,setBulkSelection]=useState<BulkSelection>({}),[bulkBusy,setBulkBusy]=useState(false);
  const [quickEditMode,setQuickEditMode]=useState(false);
  const [editingCell,setEditingCell]=useState<{rowId:number;col:string}|null>(null);
  const [savingCell,setSavingCell]=useState<string|null>(null);
  const [flashedCell,setFlashedCell]=useState<string|null>(null);
  const [editedCells,setEditedCells]=useState<Record<string,true>>({});
  const [bulkEditOpen,setBulkEditOpen]=useState(false);
  useEffect(()=>{const blocked=new Set(rows.filter(r=>!(rights.update&&r.__permissions?.update!==false||rights.delete&&r.__permissions?.delete!==false)).map(r=>String(r.id)));if(blocked.size)setBulkSelection(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!blocked.has(id))));},[rows]);
  const bulkConfig=runtimeView?.display?.bulk_actions;
  const bulkEnabled=runtimeView?.kind==='table'&&!!bulkConfig?.enabled&&(rights.update||rights.delete)&&!external&&!onDraftSaved;
  const bulkContext=JSON.stringify([application,workspace,user?.id,table,runtimeView?.name,q,dashboardSearch,searchTerm,activeFilters,groupPath,groupAll,bulkConfig]),lastBulkContext=useRef(bulkContext);
  useEffect(()=>{if(lastBulkContext.current!==bulkContext){setBulkSelection({});setEditingCell(null);lastBulkContext.current=bulkContext;}},[bulkContext]);
  const [signaturePending,setSignaturePending]=useState<Record<string,boolean>>({});
  const [gpsPending,setGpsPending]=useState<Record<string,boolean>>({});
  const [saveConflict,setSaveConflict]=useState(false),[reloadConflict,setReloadConflict]=useState(false);
  const [reopenPending,setReopenPending]=useState(false);
  const formTabsRef=useRef<FormTabsHandle>(null);
  const [formPartErrors,setFormPartErrors]=useState<Record<string,string>>({});
  const reportPartValidation=useCallback((key:string,error:string)=>setFormPartErrors(old=>{
    if ((old[key]||'')===error) return old;
    if (error) return {...old,[key]:error};
    const next={...old};delete next[key];return next;
  }),[]);
  const [formSession,setFormSession]=useState(0),[formStep,setFormStep]=useState({first:true,last:true});
  const reportFormStep=useCallback((next:{first:boolean;last:boolean})=>setFormStep(old=>old.first===next.first&&old.last===next.last?old:next),[]);
  const [form, setForm] = useState<Record<string, any> | null>(null), [formTime, setFormTime] = useState(new Date());
  const [err, setErr] = useState(""), [loadErr, setLoadErr] = useState(""), [busy, setBusy] = useState(false), [attempted, setAttempted] = useState(false);
  const [refCreate,setRefCreate]=useState<Column|null>(null);
  const createdReference=useRef<{column:string;table:string;id:number}|null>(null);
  const [childAdd,setChildAdd]=useState<{table:string;column:string;id:number;part:boolean}|null>(null),[relatedRevision,setRelatedRevision]=useState(0);
  const [deletion, setDeletion] = useState<number | null>(null);
  const [view, setView] = useState<"table" | "list">("table"), [detail, setDetail] = useState<any | null>(null);
  useEffect(()=>setDashboardLimit(200),[dashboardSearch]);
  useEffect(()=>{const el=dashboardSentinel.current;if(!el||dashboardSearch===undefined||rows.length<=1000)return;if(typeof IntersectionObserver==='undefined'){setDashboardLimit(rows.length);return;}const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))setDashboardLimit(n=>Math.min(rows.length,n+200));},{root:el.closest('.dashboard-panel-body'),rootMargin:'200px'});observer.observe(el);return()=>observer.disconnect();},[dashboardLimit,rows.length,dashboardSearch,meta,view]);
  const formView = runtimeView?.kind === "form" ? runtimeView : tableFormView([...referenceViews,...relatedViews],table,hiddenInline,runtimeView?.slice_name);
  const detailView = runtimeView?.kind === "detail" ? runtimeView : referenceViews.find(v => v.table_name === table && v.kind === "detail") || (!runtimeView ? relatedViews.find(v=>v.table_name===table && v.kind==="detail" && v.position==="ref") : undefined);
  const Screen = modalDialog ? EditorDialog : (onDraftSaved || runtimeView ? RuntimeScreen : EditorDialog);
  const initialDetailOpened = useRef(false);
  const editOrigin = useRef<any>(null),leaving=useRef(false);
  const openDetail = async (row: any) => { setSaved(""); if (onNavigate && detailView) {if(!row.__partial&&(detailView.slice_name||"")===(runtimeView?.slice_name||""))rememberRuntimeRow(table,row,previewEmail,detailView.slice_name||"");onNavigate(detailView, row.id);} else if(row.__partial){try{const response=await fetch(`/api/data/${table}?id=${row.id}${sliceQuery}`,{headers:requestHeaders}),data=await response.json();if(!response.ok||!data.length)throw Error(data.error||"ไม่พบข้อมูล");setDetail(data[0]);}catch(e){setErr((e as Error).message);}}else setDetail(row); };
  useLayoutEffect(() => { if (runtimeView) onScreenChange?.((form ? formView : detail ? detailView : runtimeView)?.name || runtimeView.name, !!(form || detail), form?.id || detail?.id,form ? (form.id?"แก้ไข · ":"เพิ่ม · ")+String(form.__label||formView?.label||runtimeView.label) : detail ? String(detail.__label??detailView?.label??runtimeView.label) : undefined); }, [runtimeView?.name, formView?.name, detailView?.name, !!form, !!detail, form?.id, detail?.id, detail?.__label,form?.__label,onScreenChange]);
  const [initialForm, setInitialForm] = useState(""), [discard, setDiscard] = useState(false), [saved, setSaved] = useState("");
  const pendingNavigation=useRef<(()=>void)|null>(null);
  const canLeave=useCallback<NavigationGuard>((proceed)=>{if(leaving.current)return true;if(busy)return false;if(form&&(JSON.stringify(form)!==initialForm||Object.values(signaturePending).some(Boolean))){pendingNavigation.current=proceed||null;setDiscard(true);return false;}return true;},[form,initialForm,busy,signaturePending]);
  useEffect(()=>{registerNavigationGuard?.(canLeave);return()=>registerNavigationGuard?.(null);},[canLeave,registerNavigationGuard]);
  useEffect(() => {
    const media = window.matchMedia("(max-width:760px)");
    const change = () => setView(runtimeView ? runtimeView.kind === "table" ? "table" : "list" : media.matches ? "list" : "table");
    change(); media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [runtimeView?.name,runtimeView?.kind]);
  useEffect(() => {
    let active = true;
    setMeta(null); setForm(null); setLoadErr("");setPage(1);setFilters([]);setQ("");setSearchTerm("");
    (async () => {
      const [all, visible, viewRegistry, actions, slices] = await Promise.all([
        runtimeJSON("/api/tables"),
        runtimeJSON("/api/views?runtime=1",previewEmail,15000), runtimeJSON("/api/views"),
        runtimeView ? runtimeJSON("/api/actions") : [], runtimeView ? runtimeJSON("/api/slices") : []
      ]);
      const m = all.find((t: Table) => t.name === table);
      if (!active) return;
      if (!m) { setMeta(false); return; }
      const selected=!initialRow?runtimeFields(m.columns,runtimeView,listDefaults,actions.filter((a:RowAction)=>a.table_name===table),slices.find((s:Slice)=>s.name===runtimeView?.slice_name)?.columns||[]):undefined;
      const projection=selected?"&fields="+encodeURIComponent(JSON.stringify(selected)):"",initialSources=expressionSources(selected);
      const isFormOnlyMount=draftValues!==undefined||runtimeView?.kind==="form";
      const expressionData=isFormOnlyMount?{}:await runtimeJSON(`/api/expression-data?table=${encodeURIComponent(table)}&display=1&ref_scope=1&related_parent_ids=${encodeURIComponent(JSON.stringify(initialRow?[Number(initialRow)]:[]))}${projection}${sliceQuery}${initialSources!=="[]"&&encodeURIComponent(initialSources).length<2000?"&extra_sources="+encodeURIComponent(initialSources):""}`,previewEmail,15000);if(!active)return;
      listExpressionTables.current=expressionData;scopedExpressions.current=Object.values(expressionData).some((t:any)=>!!t.related_scope||!!t.reference_scope);setAllTables(all);setExpressionTables(expressionData); setRelatedViews(viewRegistry.map((v:AppView)=>({...v,label:visible.views.find((resolved:AppView)=>resolved.name===v.name)?.label||runtimeViewName(v).label}))); setHiddenInline(visible.hidden);
      setRowActions(actions.filter((a:RowAction)=>a.table_name===table));
      setSliceColumns(slices.find((s:Slice)=>s.name===runtimeView?.slice_name)?.columns || []);
      setRefs({}); setMeta({...m,columns:m.columns.map((c:Column)=>c.ref_table&&!tableAccess(access,c.ref_table).read?{...c,is_editable:false}:c)});

    })().catch(e => { if (active) { setLoadErr(e.message || "โหลดตารางไม่ได้"); setMeta(false); } });
    return () => { active = false; };
  }, [table, previewEmail, runtimeView?.slice_name,runtimeView?.name,JSON.stringify([runtimeView?.columns,runtimeView?.display?.title_column,runtimeView?.display?.image_column,runtimeView?.display?.summary_columns,runtimeView?.display?.group_by,runtimeView?.group_column,runtimeView?.display?.list_card_enabled,runtimeView?.display?.list_card,viewExpressionSources(runtimeView?.display?.data_styles),viewExpressionSources(listDefaults?.data_styles),listDefaults?.title_column,listDefaults?.image_column,listDefaults?.summary_columns])]);
  useEffect(()=>{setGroupPath([]);setGroupAll(false);},[table,groupingKey,searchTerm,activeFilters]);
  const rowFlight=useRef<{key:string;promise:Promise<boolean>;signal?:AbortSignal}|undefined>(undefined),backgroundQueue=useRef<ReturnType<typeof createRefreshQueue>|undefined>(undefined);
  const load = useCallback(function read(signal?: AbortSignal,forceExternal=false,background=false):Promise<boolean> {
    if(signal?.aborted||currentRowQuery.current!==rowQueryKey)return Promise.resolve(false);
    const key=JSON.stringify([rowQueryKey,forceExternal]);
    const flight=rowFlight.current;if(flight?.key===key&&!flight.signal?.aborted)return background?flight.promise.then(()=>read(signal,forceExternal,true)):flight.promise;
    const ticket=++rowRequest.current;if(!background)setRowsLoading(true);
    const promise=(async()=>{
    try {
      const cacheable=!forceExternal&&!external&&!mapScope&&(runtimeView?.kind==="table"||runtimeView?.kind==="list");
      const epoch=runtimeListEpoch(),snapshot=cacheable&&!background?readRuntimeList(rowQueryKey):undefined;
      const cached=snapshot&&!!snapshot.expressions===scopedExpressions.current?snapshot:undefined;
      let j=cached?.payload,expressionData=cached?.expressions;
      if(cached){
        knownRealtime.current=cached.versions;
        if(isRuntimeListStale(rowQueryKey))setTimeout(()=>{void read(signal,false,true);},0);
      }
      else {
        const flatGroupCol=!nestedMode&&runtimeView&&["list","table"].includes(runtimeView.kind)?nestedLevels[0]?.column||"":"";
        const groupCountQuery=flatGroupCol?`&group_count_col=${encodeURIComponent(flatGroupCol)}`:"";
        const r = await fetch(`/api/data/${table}?q=${encodeURIComponent(searchTerm)}&sort=${sort}&dir=${dir}&page=${page}&page_size=${pageSize}${fieldsQuery}${groupCountQuery}${nestedMode?`&group_by=${encodeURIComponent(groupingKey)}&group_path=${encodeURIComponent(JSON.stringify(groupPath))}`:""}&filters=${encodeURIComponent(activeFilters)}${sliceQuery}${forceExternal?"&refresh_source=1":""}${mapScope?"&map_scope="+encodeURIComponent(mapScope):""}`, { signal, headers: requestHeaders }), payload = await r.json();
        if(!r.ok){if((r.status===401||r.status===403)&&ticket===rowRequest.current){clearRuntimeCache("data");setRows([]);setTotal(0);setServerGroups([]);setGroupTotal(0);setDetail(null);}throw new Error(payload.error);}
        if(signal?.aborted||ticket!==rowRequest.current||currentRowQuery.current!==rowQueryKey)return false;
        j=payload;
        if(scopedExpressions.current){const rows=Array.isArray(j)?j:j.rows;expressionData=await fetchExpressionTables(true,rows.map((row:any)=>Number(row.id)));}
        if(signal?.aborted||ticket!==rowRequest.current||currentRowQuery.current!==rowQueryKey)return false;
        rememberRead(r);
        if(cacheable)rememberRuntimeList(rowQueryKey,{payload:j,expressions:expressionData,versions:knownRealtime.current},epoch);
      }
      if(expressionData){listExpressionTables.current=expressionData;setExpressionTables(expressionData);}
      setRows(Array.isArray(j)?j:j.rows);setTotal(Array.isArray(j)?j.length:j.total);setPages(Array.isArray(j)?1:j.pages);setPage(Array.isArray(j)?1:j.page);setGroupCounts(!Array.isArray(j)&&j?.group_counts?j.group_counts:{});if(nestedMode){setServerGroups(j.groups||[]);setGroupTotal(j.group_total||0);if(j.group_path&&JSON.stringify(j.group_path)!==JSON.stringify(groupPath))setGroupPath(j.group_path);} setLoadErr("");return true;
    } catch (e) { if (!signal?.aborted&&ticket===rowRequest.current) setLoadErr(e instanceof Error ? e.message : "โหลดข้อมูลไม่ได้ กรุณาลองใหม่");return false; }
    finally {if(ticket===rowRequest.current)setRowsLoading(false);}
    })();rowFlight.current={key,promise,signal};void promise.finally(()=>{if(rowFlight.current?.promise===promise)rowFlight.current=undefined;});return promise;
  }, [rowQueryKey,mapScope,external,runtimeView?.kind,table, searchTerm, sort, dir, previewEmail, sliceQuery,page,pageSize,activeFilters,dashboardSearch===undefined,nestedMode]);
  function rememberRead(response:Response){try{const versions=JSON.parse(response.headers.get('X-Nocode-Realtime-Versions')||'{}');if(versions&&typeof versions==='object'&&!Array.isArray(versions))knownRealtime.current=versions;}catch{}}
  function notifyFresh(list:boolean,recordId?:number){onDataChange?.(list||recordId!==undefined?{source:refreshSource,table,slice:runtimeView?.slice_name||'',query:rowQueryKey,list,recordId}:undefined);}
  async function refreshAfterMutation(recordId?:number){const list=!initialRow&&runtimeView?.kind!=='form'?await load(undefined,false,true):false;notifyFresh(list,recordId);}
  useEffect(() => { const controller = new AbortController(); if (meta) { if (initialRow || runtimeView?.kind === "form") setRowsLoading(false); else load(controller.signal); } return () => controller.abort(); }, [meta, load, initialRow, runtimeView?.kind]);
  useEffect(()=>{const controller=new AbortController(),queue=createRefreshQueue(async()=>{if(meta&&!initialRow&&runtimeView?.kind!=='form')await load(controller.signal,false,true);},150,1500,1500);backgroundQueue.current=queue;return()=>{controller.abort();queue.dispose();if(backgroundQueue.current===queue)backgroundQueue.current=undefined;};},[meta,load,initialRow,runtimeView?.kind]);
  useEffect(()=>{const update=()=>backgroundQueue.current?.setActive(realtimeActive&&document.visibilityState!=='hidden');update();document.addEventListener('visibilitychange',update);return()=>document.removeEventListener('visibilitychange',update);},[realtimeActive,meta,load,initialRow,runtimeView?.kind]);
  const previousDataRevision=useRef(listDataRevision);useEffect(()=>{if(previousDataRevision.current!==listDataRevision){previousDataRevision.current=listDataRevision;backgroundQueue.current?.invalidate();}},[listDataRevision]);
  useEffect(()=>{const changed=(event:Event)=>{const d=(event as CustomEvent).detail;if(d.table!==table||d.email!==previewEmail)return;setRows(previous=>d.row?previous.map(row=>row.id===d.id?d.row:row):previous.filter(row=>row.id!==d.id));};window.addEventListener("nocode:row-change",changed);return()=>window.removeEventListener("nocode:row-change",changed);},[table,previewEmail]);
  const [uniqueResult,setUniqueResult]=useState<{signature:string;errors:Record<string,string>}>({signature:"",errors:{}});
  const originalRow = useMemo(() => initialForm ? JSON.parse(initialForm) : undefined, [initialForm]);
  const formRefFields=useMemo(()=>{
    if(!meta)return [];
    const refs=new Set(meta.columns.filter(c=>!c.is_virtual&&c.type==='ref').map(c=>c.name));
    const fields=new Set<string>();
    for(const column of meta.columns)for(const kind of FORMULA_FIELDS){
      const source=column[kind];
      if(!source?.trim())continue;
      try{for(const field of formRefSelects(source,table,refs))fields.add(field);}catch{/* Invalid formulas are reported by formState. */}
    }
    return fields.size>20?[]:[...fields].sort();
  },[meta,table]);
  const formFilterValues=form?formRefValues(formRefFields,form,form.id?originalRow:undefined):'';
  const supportsFormFilters=Object.keys(expressionTables).some(key=>key.startsWith('__form_ref:'));
  const pendingFormReset=useRef<{session:number;before:Record<string,any>;field:string}|null>(null);
  const filtersPending=!!formFilterValues&&supportsFormFilters&&Object.entries(JSON.parse(formFilterValues) as Record<string,(number|null)[]>)
    .some(([field,values])=>values.some(value=>!expressionTables[formRefSnapshotKey(table,field,value)]));
  useEffect(()=>{
    if(!filtersPending)return;
    const controller=new AbortController();
    fetchExpressionTables(false,[],formRefQuery(formFilterValues)+'&form_ref_only=1',controller.signal)
      .then(fresh=>{
        if(controller.signal.aborted)return;
        setExpressionTables(previous=>({
          ...Object.fromEntries(Object.entries(previous).filter(([key])=>!key.startsWith('__form_ref:'))),
          ...fresh,
        }));
      })
      .catch(error=>{if(!controller.signal.aborted)setErr(error.message);});
    return()=>controller.abort();
  },[filtersPending,formFilterValues,table,previewEmail,formSession]);
  useEffect(()=>{
    const pending=pendingFormReset.current;
    if(!pending||filtersPending)return;
    pendingFormReset.current=null;
    if(form&&meta&&pending.session===formSession)applyFormFieldChange(pending.field,pending.before,form,expressionOptions);
  },[filtersPending,expressionTables,form,formSession]);
  useLayoutEffect(()=>{pendingImages.setFrame(imageFrame,{form,initial:originalRow,draftValues});},[pendingImages,imageFrame,form,originalRow,draftValues]);
  useEffect(()=>()=>pendingImages.removeFrame(imageFrame),[pendingImages,imageFrame]);
  const state = useMemo<ReturnType<typeof formState>|null>(() => {
    if(!meta||!form)return null;
    const result=formState(meta.columns, form, formTime, previewEmail, expressionOptions, form.id ? originalRow : undefined);
    return filtersPending?{...result,errors:{},validation:{}}:result;
  }, [meta, form, formTime, previewEmail, expressionTables, expressionUser, initialForm, draftExpressionScope, filtersPending]);
  const uniqueDraft=meta&&form&&state&&meta.columns.some(c=>!c.is_virtual&&(c.is_unique||c.is_key))?JSON.stringify({id:form.id,values:Object.fromEntries(meta.columns.filter(c=>!c.is_virtual&&(c.is_unique||c.is_key)).map(c=>[c.name,state.row[c.name]]))}):"";
  const uniqueErrors=uniqueResult.signature===uniqueDraft?uniqueResult.errors:{};
  useEffect(()=>{if(!uniqueDraft)return;const controller=new AbortController(),timer=setTimeout(()=>{fetch('/api/data/'+table+'/validate',{method:"POST",signal:controller.signal,headers:{"Content-Type":"application/json"},body:uniqueDraft}).then(async r=>{const j=await r.json();if(r.ok&&!controller.signal.aborted)setUniqueResult({signature:uniqueDraft,errors:j.errors});}).catch(()=>{});},250);return()=>{clearTimeout(timer);controller.abort();};},[uniqueDraft,table]);
  useEffect(()=>{if(!form||!meta||!state||!initialForm||filtersPending)return;const initial=JSON.parse(initialForm);const locked=meta.columns.filter(c=>!c.is_virtual && !state.editable[c.name] && !(()=>{try{return editResetTriggered(c,meta.columns,initial,form);}catch{return false;}})() && JSON.stringify(form[c.name])!==JSON.stringify(initial[c.name]));if(locked.length)setForm(old=>old?{...old,...Object.fromEntries(locked.map(c=>[c.name,initial[c.name]]))}:old);},[form,meta,state,initialForm,filtersPending]);
  const createOpening=useRef(false),createAbort=useRef<AbortController|null>(null),[createChecking,setCreateChecking]=useState(false);
  useEffect(()=>()=>{createAbort.current?.abort();},[table,runtimeView?.name,realtimeActive]);
  const relatedCreateAbort=useRef<AbortController|null>(null),relatedCreateScope=useRef('');relatedCreateScope.current=JSON.stringify([application,workspace,table,runtimeView?.name,realtimeActive,detail?.id]);
  useEffect(()=>()=>{relatedCreateAbort.current?.abort();},[application,workspace,table,runtimeView?.name,realtimeActive,detail?.id]);
  async function add(reopening=false) {
    if(!meta||busy||createOpening.current)return;
    if(draftValues?.id ? !rights.update : !rights.create){setErr("ไม่มีสิทธิ์บันทึกข้อมูลในตารางนี้");return;}

    createOpening.current=true;const controller=new AbortController();createAbort.current=controller;setCreateChecking(true);setErr("");
    try {
      if(!draftValues?.id&&!reopening){await checkCreateBeforeOpen(table,requestHeaders,controller.signal);if(controller.signal.aborted)return;if(onNavigate&&formView&&runtimeView?.kind!=="form"){onNavigate(formView);return;}}
      editOrigin.current=null;leaving.current=false;setBusy(true);setAttempted(false);
      const refScopeIds:Record<string,number>={};
      const seedScope={...(initialValues||{}),...(draftValues||{})};
      if(meta){
        for(const col of meta.columns){
          if(col.type==='ref'&&col.ref_table&&!col.is_virtual){
            const n=Number(seedScope[col.name]);
            if(Number.isSafeInteger(n)&&n>0)refScopeIds[col.ref_table]=n;
          }
        }
      }
      const scopedKeys=Object.keys(refScopeIds);
      const isDeltaReopen=reopening&&scopedKeys.length>0&&Object.keys(expressionTables).length>0;
      const formScope=formRefQuery(formRefValues(formRefFields,{...initialValues,...draftValues}));
      const exprExtra=(scopedKeys.length?`&ref_scope_ids=${encodeURIComponent(JSON.stringify(refScopeIds))}`:"")+(isDeltaReopen?`&only_tables=${encodeURIComponent(JSON.stringify(scopedKeys))}`:"")+formScope;
      const [defaults,fetchedExpressionData] = await Promise.all([draftValues?.id ? Promise.resolve({values:{}}) : fetch(`/api/data/${table}?defaults=1`, { headers: requestHeaders }).then(async r=>{const j=await r.json();if(!r.ok)throw new Error(j.error);return j;}),fetchExpressionTables(false,draftValues?.id?[Number(draftValues.id)]:[],exprExtra)]);
      const expressionData=isDeltaReopen?{...expressionTables,...fetchedExpressionData}:fetchedExpressionData;
      const j=defaults;formSubmission.current=newFormSubmission(j.submission_context);setExpressionTables(expressionData);
      const supplied={...Object.fromEntries(Object.entries(initialValues||{}).filter(([name])=>meta&&meta.columns.some(c=>c.name===name&&!c.is_virtual&&c.is_editable!==false&&c.is_editable!==0))),...(draftValues||{})},now=new Date();const opened=draftValues?.id?{...j.values,...supplied}:contextualFormDefaults(meta.columns,j.values,supplied,now,previewEmail,{...expressionUser,tables:withDraftExpressionRows(expressionData,draftExpressionScope)});setFormTime(now); setFormSession(n=>n+1);setFormPartErrors({}); setForm(opened); setInitialForm(JSON.stringify(opened));setReopenPending(false);setSaveConflict(false); setSaved("");return true;
    } catch (e) { if(!controller.signal.aborted)setErr((reopening?"บันทึกข้อมูลแล้ว แต่เปิดฟอร์มใหม่ไม่ได้ · ":"")+(e instanceof Error ? e.message : "เปิดฟอร์มไม่ได้ กรุณาตรวจสูตรค่าเริ่มต้น"));return false; }
    finally {createOpening.current=false;setCreateChecking(false);if(!leaving.current)setBusy(false); }
  }
  async function save() {
    if (!form || !state || !meta || reopenPending) return;
    if(filtersPending)return setErr("กำลังโหลดข้อมูลอ้างอิงสำหรับสูตร กรุณารอสักครู่");
    setAttempted(true); setErr("");
    if(Object.values(signaturePending).some(Boolean))return setErr("กรุณากดใช้ลายเซ็นหรือล้างลายเซ็นก่อนบันทึก");
    if(Object.values(gpsPending).some(Boolean))return setErr("กำลังหาตำแหน่ง กรุณารอให้ได้พิกัดก่อนบันทึก");
    const missingGps=meta.columns.find(c=>c.gps_auto&&!c.is_virtual&&state.editable[c.name]&&!parseCoordinates(form[c.name]));
    if(missingGps)return setErr(`กรุณาดึงตำแหน่งของ "${missingGps.label}" ก่อนบันทึก หากยังไม่ได้อนุญาตให้เปิดสิทธิ์ตำแหน่งในเบราว์เซอร์`);
    const relevant=(errors:Record<string,string>)=>Object.entries(errors).find(([name])=>!onDraftSaved||name!==parentLink)?.[1];
    const error = relevant(state.errors) || relevant(uniqueErrors) || relevant(state.validation) || (onDraftSaved ? relevant(formPartErrors) : undefined);
    if (error) {formTabsRef.current?.showErrors(Object.entries({...state.errors,...uniqueErrors,...state.validation,...formPartErrors}).filter(([,message])=>!!message).map(([key])=>key));return setErr(error);}
    setBusy(true);
    try {
      const body = Object.fromEntries(meta.columns.filter(c => !c.is_virtual && state.editable[c.name] && (!onDraftSaved||c.name!==parentLink)).map(c => [c.name, state.row[c.name]]));
      if(form.id&&form.__version)body.__version=form.__version;
      if(form.__children)body.__children=form.__children;
      if(onDraftSaved){const preview={...state.row};for(const c of meta.columns.filter(c=>c.type==='ref')){const target=refs[c.name]?.find(r=>String(r.id)===String(state.row[c.name]));if(target){preview[c.name+'__label']=target.__label;preview[c.name+'__image']=target.__image;}}await onDraftSaved({...body,__display:preview,...(formView&&relatedViews.some(v=>v.name===formView.name)?{__form_view:formView.name}:{})},{reopen:!relatedForm&&!!formDisplay.form_reopen});return;}
      const r = await submitFormWithImages(`/api/data/${table}${form.id ? `?id=${form.id}` : ""}${formView&&relatedViews.some(v=>v.name===formView.name)?`${form.id?"&":"?"}form_view=${encodeURIComponent(formView.name)}`:""}`,form.id?"PUT":"POST",body,requestHeaders,pendingImages,formSubmission.current), j = await r.json();
      if (!r.ok) { if(r.status===409&&form.id)setSaveConflict(true);if(j.errors){setUniqueResult({signature:uniqueDraft,errors:j.errors});formTabsRef.current?.showErrors(Object.keys(j.errors));}throw new Error(j.error); }
      clearRuntimeCache("data");
      let savedRow:Record<string,any>|undefined;
      // Reuse the saved record for detail/edit returns. A newly created row that
      // reopens the form needs fresh defaults and expressions, not this read.
      if(!j.action?.deleted&&!(formDisplay.form_reopen&&rights.create&&!form.id)){try{const latest=await fetch('/api/data/'+table+'?id='+Number(j.id||form.id),{headers:requestHeaders});const fresh=await latest.json();if(latest.ok&&fresh.length){savedRow=fresh[0];rememberRead(latest);publishRuntimeRow(table,Number(j.id||form.id),previewEmail,fresh[0]);}}catch{/* Background revalidation still reconciles the view. */}}
      if(j.action?.url){leaving.current=true;location.assign(j.action.url);return;}
      if(j.action?.navigate){const target=relatedViews.find(v=>v.name===j.action.navigate.name);if(target&&onNavigate){leaving.current=true;onDataChange?.();onNavigate(target,j.action.navigate.id,j.action.navigate.initialValues);}else{leaving.current=true;location.assign(actionNavigationUrl(j.action.navigate.name,j.action.navigate.id,j.action.navigate.initialValues));}return;}
      if(formDisplay.form_reopen&&rights.create){editOrigin.current=null;setReopenPending(true);onDataChange?.();const opened=await add(true);setSaved(opened?"บันทึกข้อมูลแล้ว · พร้อมเพิ่มรายการใหม่":"บันทึกข้อมูลแล้ว");return;}
      if(j.action?.deleted){setForm(null);setDetail(null);if(onReturn){onDataChange?.();leaving.current=true;onReturn("บันทึกและทำ Action แล้ว");}else{setSaved("บันทึกและทำ Action แล้ว");await refreshAfterMutation();}return;}
      if(formDisplay.form_after_save==="detail") {
        const id=Number(j.id||form.id),message="บันทึกข้อมูลแล้ว";
        if(onSavedDetail&&runtimeView?.kind==="form"){leaving.current=true;onDataChange?.();onSavedDetail(table,id,message);return;}
        editOrigin.current=null;setForm(null);setSaved(message);let freshRecordId:number|undefined;
        try{let row=savedRow;if(!row){const response=await fetch("/api/data/"+table+"?id="+id,{headers:requestHeaders}),fresh=await response.json();if(!response.ok||!fresh.length)throw Error("บันทึกแล้ว แต่เปิดรายละเอียดไม่ได้ ข้อมูลอาจไม่อยู่ในสิทธิ์ที่ดูได้");rememberRead(response);row=fresh[0];}setDetail(row);if(!sliceQuery)freshRecordId=id;}catch(e){setDetail(null);setErr((e as Error).message);}
        await refreshAfterMutation(freshRecordId);return;
      }
      if (editOrigin.current) { if(savedRow&&!sliceQuery)setDetail(savedRow);else {const response = await fetch(`/api/data/${table}?id=${form.id}${sliceQuery}`, { headers: requestHeaders }); const fresh = await response.json(); if (response.ok && fresh.length) setDetail(fresh[0]); else setDetail({ ...editOrigin.current, ...body });} editOrigin.current = null; }
      if(runtimeView?.kind==="form"&&onReturn){leaving.current=true;setSaved("บันทึกข้อมูลแล้ว");onDataChange?.();onReturn("บันทึกข้อมูลแล้ว");return;}
      setForm(null); setSaved("บันทึกข้อมูลแล้ว"); await refreshAfterMutation(); if (runtimeView?.kind === "form" && onNavigate) onReturn?.("บันทึกข้อมูลแล้ว");
    } catch (e) { setErr(e instanceof Error ? e.message : "บันทึกไม่ได้ กรุณาลองใหม่"); }
    finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/data/${table}?id=${deletion}`, { method: "DELETE", headers: requestHeaders }), j = await r.json();
      if (!r.ok) throw new Error(j.error); clearRuntimeCache("data");publishRuntimeRow(table,Number(deletion),previewEmail); if(runtimeView&&(initialRow||["detail","form"].includes(runtimeView.kind))&&onReturn){leaving.current=true;setDeletion(null);onDataChange?.();onReturn("ลบข้อมูลแล้ว");return;} setDeletion(null); setDetail(null); setForm(null); setSaved("ลบข้อมูลแล้ว"); await refreshAfterMutation(); if (runtimeView && ["detail", "form"].includes(runtimeView.kind)) onReturn?.("ลบข้อมูลแล้ว");
    } catch (e) { setErr(e instanceof Error ? e.message : "ลบข้อมูลไม่ได้"); }
    finally { setBusy(false); }
  }
  const closeForm = () => {
    if (busy) return;
    if(reopenPending){setReopenPending(false);setForm(null);setErr("");onReturn?.("บันทึกข้อมูลแล้ว");return;}
    if (!leaving.current && (JSON.stringify(form) !== initialForm || Object.values(signaturePending).some(Boolean))) { setDiscard(true); return; }
    if((onDraftSaved||runtimeView?.kind==="form"&&!editOrigin.current)&&onReturn){leaving.current=true;onReturn();return;}
    setForm(null);setExpressionTables(listExpressionTables.current); setErr(""); if (editOrigin.current) { setDetail(editOrigin.current); editOrigin.current = null; } else if (runtimeView?.kind === "form") onReturn?.();
  };
  const editRow = async (row: any) => {
    if (!meta) return;
    if(!rights.update||row.__permissions?.update===false){openDetail(row);return;}
    if (onNavigate && formView && runtimeView?.kind !== "form") { onNavigate(formView, row.id); return; }
    editOrigin.current = detail;leaving.current=false;
    setBusy(true); setErr("");
    try { if(row.__partial){const response=await fetch(`/api/data/${table}?id=${row.id}${sliceQuery}`,{headers:requestHeaders}),data=await response.json();if(!response.ok||!data.length)throw Error(data.error||"ไม่พบข้อมูล");row=data[0];}
    const refScopeIds:Record<string,number>={};
    for(const col of meta.columns){
      if(col.type==='ref'&&col.ref_table&&!col.is_virtual){
        const n=Number(row[col.name]);
        if(Number.isSafeInteger(n)&&n>0)refScopeIds[col.ref_table]=n;
      }
    }
    const scopedExtra=(Object.keys(refScopeIds).length?`&ref_scope_ids=${encodeURIComponent(JSON.stringify(refScopeIds))}`:"")+formRefQuery(formRefValues(formRefFields,row));
    const expressionData=await fetchExpressionTables(false,[Number(row.id)],scopedExtra);setExpressionTables(expressionData);
    const value = Object.fromEntries(["id", "__version", ...meta.columns.filter(c => !c.is_virtual).map(c => c.name)].map(k => [k, row[k]]));
    setSaveConflict(false);setErr(""); setAttempted(false); setFormTime(new Date()); setFormSession(n=>n+1); setForm(value); setInitialForm(JSON.stringify(value)); setDetail(null); setSaved("");
    } catch(e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  useEffect(() => { if (runtimeView) { setSort(runtimeView.sort_column); setDir(runtimeView.sort_dir); } }, [runtimeView?.name, runtimeView?.sort_column, runtimeView?.sort_dir]);
  useEffect(()=>{if(!realtimeRevision||form||scopedExpressions.current&&!detail&&!initialRow)return;let active=true;fetchExpressionTables(true,detail?.id?[Number(detail.id)]:rows.map((r:any)=>Number(r.id))).then(data=>{if(active)setExpressionTables(data);}).catch(()=>{});return()=>{active=false;};},[realtimeRevision]);
  useEffect(()=>{if(!realtimeRevision||!detail?.id||form||leaving.current||runtimeView?.kind==='detail'&&initialRow)return;const controller=new AbortController();fetch('/api/data/'+table+'?id='+detail.id+sliceQuery,{signal:controller.signal,headers:requestHeaders}).then(async r=>{const fresh=await r.json();if(!r.ok){if(r.status===403)setDetail(null);return;}if(!controller.signal.aborted)setDetail(fresh[0]||null);}).catch(()=>{});return()=>controller.abort();},[realtimeRevision]);
  useEffect(() => {
    if (!initialRow || !meta || leaving.current) return;
    const controller = new AbortController();
    if(runtimeView?.kind!=="form"&&!initialEdit){const cached=runtimeRowSnapshot(table,initialRow,previewEmail,runtimeView?.slice_name||"");if(cached)setDetail(cached);}
    fetch(`/api/data/${table}?id=${initialRow}${sliceQuery}`, { signal: controller.signal, headers: requestHeaders }).then(async r => {
      const j = await r.json(); if (controller.signal.aborted || leaving.current) return; if (!r.ok) throw new Error(j.error);rememberRead(r);
      if (!j.length) throw new Error("ไม่พบแถวที่อ้างอิง อาจถูกลบไปแล้ว"); if (runtimeView?.kind === "form" || initialEdit) await editRow(j[0]); else setDetail(j[0]);
    }).catch(e => { if (!controller.signal.aborted && !leaving.current) {setDetail(null);setLoadErr(e.message);} });
    return () => controller.abort();
  }, [initialRow, initialEdit, table, previewEmail, !!meta, runtimeView?.kind==="detail"?detailDataRevision:0]);
  useEffect(() => { if (meta && runtimeView?.kind === "form" && !initialRow) add(); }, [!!meta, runtimeView?.name]);
  useEffect(() => { if (runtimeView?.kind === "detail" && !initialRow && rows.length && !initialDetailOpened.current) { initialDetailOpened.current = true; setDetail(rows[0]); } }, [runtimeView?.kind, initialRow, rows]);
  const ready=meta===false||!!meta&&(runtimeView?.kind==="form"?!!form||!!err||!!loadErr:initialRow||runtimeView?.kind==="detail"?!!detail||!!loadErr||(!initialRow&&!rowsLoading&&rows.length===0):!rowsLoading);
  useEffect(()=>{if(ready)onReady?.();},[ready,onReady]);
  const closeDetail = () => { if (busy) return; if(runtimeView?.kind==="detail"&&onReturn){onReturn();return;}setDetail(null);setExpressionTables(listExpressionTables.current); };
  const excelSpecs = useMemo(() => {
    if (!meta) return [];
    const sc = visibleColumns(meta.columns, sliceColumns);
    const cols = runtimeView
      ? visibleColumns(sc, runtimeView.columns)
      : [{ name: "id", label: "id · รหัสภายใน", type: "number" as const, is_editable: false }, ...meta.columns];
    return [
      { key: "__bulk", label: "", fixedWidth: 38 },
      ...cols.map((c) => ({
        key: c.name,
        label: c.label,
        type: c.type,
        sampleValues: rows.slice(0, 20).map((r) => (c.type === "ref" ? r[c.name + "__label"] ?? r[c.name] : r[c.name])),
      })),
      { key: "__actions", label: "จัดการ", fixedWidth: 104 },
    ];
  }, [meta, sliceColumns, runtimeView, rows]);
  const excelCols = useExcelColumns((runtimeView ? runtimeView.name + ":" : "builder:") + table, excelSpecs);
  // A child editor never renders the table list while metadata/defaults load.
  if (onDraftSaved && !form && !loadErr && !err && meta!==false) return <div className="runtime-navigation-loading"><AppLoading compact/></div>;
  if (onDraftSaved && !form) return <Screen className={modalDialog ? "" : "runtime-child-screen"} title={runtimeView?.label||"รายการลูก"} busy={busy} onClose={()=>onReturn?.()}>
    {loadErr||err||meta===false?<ViewNotice status="error" floating={!!runtimeView&&!modalDialog}>{loadErr||err||"ไม่พบตารางนี้"}</ViewNotice>:<AppLoading/>}
    {meta&&err&&<button type="button" disabled={busy} onClick={()=>add()}>ลองเปิดฟอร์มอีกครั้ง</button>}
  </Screen>;
  // A failed record route stays a record screen; never expose a second collection behind it.
  if (runtimeView && initialRow && loadErr && !detail && !form) return <RuntimeScreen consolidateHeader title={runtimeView.label} busy={busy} onClose={()=>onReturn?.()}><ViewNotice status="error" floating={false}>{loadErr}</ViewNotice></RuntimeScreen>;
  if (meta === null) return <AppLoading/>;
  if (meta === false) return <><p>{loadErr || "ไม่พบตารางนี้"}</p><Link href="/">กลับหน้าหลัก</Link></>;
  const sourceCols = visibleColumns(meta.columns, sliceColumns);
  const internalId: Column = {name:"id",label:"id · รหัสภายใน",type:"number",is_editable:false};
  const displayCols = runtimeView ? visibleColumns(sourceCols, runtimeView.columns) : [internalId,...meta.columns];
  const listDisplay = displaySettings(runtimeView?.display, runtimeView ? appSettings.display_defaults[runtimeView.kind === "table" ? "table" : "list"] : {...appSettings.display_defaults.list,...appSettings.display_defaults.table}), detailDisplay = displaySettings(detailView?.display, appSettings.display_defaults.detail), formDisplay = displaySettings(formView?.display, appSettings.display_defaults.form);
  // Inline tables use the same button selector in embedded, standalone and preview views.
  if (runtimeView?.position === "inline" && runtimeView.kind === "table") {
    listDisplay.table_show_edit = ["edit", "both"].includes(listDisplay.list_buttons);
    listDisplay.table_show_delete = false;
    listDisplay.table_show_actions = ["actions", "both"].includes(listDisplay.list_buttons);
  }
  const detailCols = runtimeView ? visibleColumns(sourceCols, detailView?.columns || []) : [internalId,...visibleColumns(sourceCols, detailView?.columns || [])], configuredFormCols = visibleColumns(sourceCols, formView?.columns || []);
  const formCols = [...configuredFormCols, ...meta.columns.filter(c => state && state.visible[c.name] && (state.required[c.name] || state.validation[c.name] || state.errors[c.name]) && !configuredFormCols.some(f => f.name === c.name))];
  const relatedDisplay = displaySettings((runtimeView ? detailView : relatedViews.find(v=>v.table_name===table && v.kind==="detail" && v.position==="ref"))?.display).related;
  const formRelatedDisplay = {...relatedDisplay,...formDisplay.related};
  async function refreshParentDetail(){if(!detail?.id)return false;try{const response=await fetch('/api/data/'+table+'?id='+detail.id+sliceQuery,{headers:requestHeaders}),rows=await response.json();if(!response.ok)throw Error(rows.error);rememberRead(response);if(rows.length){if(scopedExpressions.current)setExpressionTables(await fetchExpressionTables(true,[Number(detail.id)]));setDetail(rows[0]);return true;}setDetail(null);return false;}catch(e){setErr('บันทึกแล้ว แต่โหลดรายละเอียดล่าสุดไม่ได้ · '+(e as Error).message);return false;}}
  async function refreshRelatedChange(message?:string){if(message)setSaved(message);const id=detail?.id,record=await refreshParentDetail();if(!onDataChange)setRelatedRevision(n=>n+1);await refreshAfterMutation(record?id:undefined);}
  const addRelated=(r:RelatedList)=>{if(!detail)return;const column=allTables.find(t=>t.name===r.table)?.columns.find(c=>c.name===r.column);if(!column||!tableAccess(access,r.table).create||column.is_part_of&&(!rights.update||detail.__permissions?.update===false))return;try{if(column.is_part_of&&column.part_add_if?.trim()&&!asBoolean(evaluateExpression(column.part_add_if,detail,{...expressionOptions,userEmail:previewEmail})))return;}catch{return;}return async()=>{relatedCreateAbort.current?.abort();const controller=new AbortController(),scope=relatedCreateScope.current;relatedCreateAbort.current=controller;try{await checkCreateBeforeOpen(r.table,requestHeaders,controller.signal);if(controller.signal.aborted||scope!==relatedCreateScope.current)return;setChildAdd({table:r.table,column:r.column,id:detail.id,part:!!column.is_part_of});}catch(e){if(!controller.signal.aborted&&scope===relatedCreateScope.current)setErr((e as Error).message);}finally{if(relatedCreateAbort.current===controller)relatedCreateAbort.current=null;}};};
  const coverColumn = detailDisplay.detail_cover_column === "__auto__" ? detailCols.find(c=>c.type==="image") : sourceCols.find(c=>c.type==="image" && c.name===detailDisplay.detail_cover_column);
  const coverSrc = detailDisplay.detail_image_mode === "cover" && coverColumn && detail?.[coverColumn.name] && !detail.__errors?.[coverColumn.name] ? detail[coverColumn.name] : "";
  const renderedDetailCols = detailCols.filter(c=>!(coverSrc && c.name===coverColumn?.name) && !((detailDisplay.detail_fields[c.name]?.hide_empty??detailDisplay.detail_hide_empty) && !detail?.__errors?.[c.name] && detailEmpty(detail?.[c.name])));
  const detailPageStyle = { "--detail-padding": `${detailDisplay.detail_padding}px`, "--detail-spacing": `${detailDisplay.detail_row_spacing}px`, "--detail-line-height": detailDisplay.detail_line_height, "--detail-cover-height": `${detailDisplay.detail_cover_height}px`, "--detail-image-radius": `${detailDisplay.detail_image_radius}px` } as React.CSSProperties;
  const show = (c: Column, row: any) => c.type === "decimal" ? decimalLabel(c,row[c.name]) : ["price","percent","rating"].includes(c.type) ? valueLabel(c.type,row[c.name],c.options) : c.type === "date" ? dateLabel(row[c.name]) : c.type === "datetime" ? dateTimeLabel(row[c.name]) : c.type === "image" ? row[c.name] ? "รูปภาพ" : "" : c.type === "list" ? `${row[`${c.name}__labels`]?.join(" · ") || (row[c.name] || []).slice(0,c.list_limit || undefined).join(" · ")}${(c.list_limit && row[c.name]?.length > c.list_limit) ? ` · อีก ${row[c.name].length-c.list_limit} รายการ` : ""}` : c.type === "enumlist" ? (row[c.name] || []).map((v: string) => enumListLabel(c, v, expressionOptions)).join(" · ") : c.type === "ref" ? row[`${c.name}__label`] ?? refs[c.name]?.find(r => r.id === row[c.name])?.__label ?? "" : c.type === "yesno" ? booleanLabel(c,row[c.name]) : row[c.name] ?? "";
  const baseDisplay = (c: Column, row: any) => { const value = show(c, row); if(["user","price","percent","rating","color","signature","file","phone","email","url"].includes(c.type))return <AttachmentValue column={c} value={row[c.name]}/>; if (c.type === "longtext") return <span className="longtext-value">{c.name===labelTextColumn(meta.columns)?<RecordLabel text={value||"—"} image={row.__image}/>:value || "—"}</span>; if (c.type === "image" && row[c.name]) return <PreviewImage className="data-image" src={row[c.name]} alt={c.label} loading="lazy"/>; if(c.type==="ref")return <RecordLabel text={value||"—"} image={row[`${c.name}__image`]}/>;if(c.type==="enum"&&c.ref_table)return <RecordLabel text={enumListLabel(c,String(row[c.name]??""),expressionOptions)||"—"} image={enumListImage(c,String(row[c.name]??""),expressionOptions)}/>;if(c.type==="list"&&!c.ref_table)return <span className="row-label-list enumlist-value-list">{(Array.isArray(row[c.name])?row[c.name]:[]).map((v:unknown,i:number)=><RecordLabel key={i} text={String(v)}/>)}</span>;if(c.type==="enumlist")return <span className="row-label-list enumlist-value-list">{(row[c.name]||[]).map((v:string)=><RecordLabel key={v} text={enumListLabel(c,v,expressionOptions)} image={enumListImage(c,v,expressionOptions)}/>)}</span>;if(c.name===labelTextColumn(meta.columns)&&c.type!=="image")return <RecordLabel text={value===""?"—":value} image={row.__image}/>;return value === "" ? "—" : value; };
  const nestedTree=nestedMode?serverGroups:[];
  const activeGroup=groupAtPath(nestedTree,groupPath),validGroupPath=activeGroup?groupPath:[];
  const groupColumn = nestedMode?nestedLevels[nestedLevels.length-1].column:runtimeView && ["list", "table"].includes(runtimeView.kind) ? nestedLevels[0]?.column || "" : "";
  const groupMeta = meta.columns.find(c => c.name === groupColumn);
  const groups: { key: string; label: string; value: any; rows: any[]; count?:number }[] = [];
  if(nestedMode){
    const leaves=(nodes:GroupNode<any>[]):void=>{for(const n of nodes){if(n.children.length)leaves(n.children);else{const visible=n.rows;if(visible.length)groups.push({key:n.key,label:n.label,value:n.value,rows:visible,count:groupAtPath(nestedTree,n.path)?.count??n.rows.length});}}};leaves(groupTree(rows,nestedLevels,(row,col)=>row[col],(row,col)=>{const c=meta.columns.find(c=>c.name===col);return String(c?show(c,row):row[col]??'ไม่ระบุ');},col=>meta.columns.find(c=>c.name===col)?.type!=='ref'));
  }else if (groupColumn && ["list", "table"].includes(runtimeView!.kind)) {
    const byKey = new Map<string, typeof groups[number]>();
    for (const row of rows) {
      const value = row[groupColumn], key = value == null || value === "" || Array.isArray(value) && !value.length ? "empty" : JSON.stringify(value);
      if (!byKey.has(key)) byKey.set(key, { key, value, label: key === "empty" ? "ไม่ระบุ" : String(groupMeta ? show(groupMeta, row) : value), rows: [], count: groupCounts[key] });
      byKey.get(key)!.rows.push(row);
    }
    groups.push(...byKey.values());
    groups.sort((a, b) => (typeof a.value === "number" && typeof b.value === "number" && groupMeta?.type !== "ref" ? a.value - b.value : a.label.localeCompare(b.label, "th", { numeric: true })) * (nestedLevels[0]?.direction === "desc" ? -1 : 1));
  } else groups.push({ key: "all", label: "", value: null, rows });
  const renderLimit=dashboardSearch!==undefined&&rows.length>1000?dashboardLimit:rows.length;
  let renderOffset=0;const renderedGroups=groups.map(group=>{const visibleRows=group.rows.slice(0,Math.max(0,renderLimit-renderOffset));renderOffset+=group.rows.length;return {...group,visibleRows};}).filter(group=>group.visibleRows.length);
  const selectGroup=(path:string[])=>{setGroupPath(path);setGroupAll(false);setPage(1);};
  const groupNodeLabel=(node:GroupNode<any>)=><DecoratedValue column={node.column} row={node.rows[0]||{}} config={listDisplay.data_styles[node.column]||(meta.columns.find(c=>c.name===node.column)?.type==='ref'?node.rows[0]?.[node.column+'__decoration']:undefined)} options={{...expressionOptions,refTables:refTablesOf(meta.columns),userEmail:previewEmail}}>{node.label}</DecoratedValue>;
  const titleCol = sourceCols.find(c => c.name === listDisplay.title_column);
  const groupLabel=(group:typeof groups[number])=><DecoratedValue column={groupColumn} row={group.rows[0]||{}} config={listDisplay.data_styles[groupColumn]||(groupMeta?.type==="ref"?group.rows[0]?.[`${groupColumn}__decoration`]:undefined)} options={{...expressionOptions,refTables:refTablesOf(meta.columns),userEmail:previewEmail}}>{group.label}</DecoratedValue>;
  const display = (c:Column,row:any,appearance=listDisplay) => <DecoratedValue column={c.name} row={row} config={appearance.data_styles[c.name]||(c.type==="ref"?row[`${c.name}__decoration`]:undefined)} options={{...expressionOptions,refTables:refTablesOf(meta.columns),userEmail:previewEmail}}>{baseDisplay(c,row)}</DecoratedValue>;
  const rowHighlightStyle = (row:any): React.CSSProperties | undefined => {
    const hl = rowHighlightFor(row, listDisplay.data_styles, { ...expressionOptions, userEmail: previewEmail });
    if (!hl.background && !hl.accent) return undefined;
    return { ...(hl.background ? { background: hl.background } : {}), ...(hl.accent ? { boxShadow: `inset 4px 0 0 ${hl.accent}` } : {}) };
  };
  const emptyCfg = appSettings.header?.appearance?.empty_state;
  const listTitle = (row: any) => titleCol ? String(show(titleCol, row) || "—") : String(row.__label ?? `รายการที่ ${row.id}`);
  const summaryCols = listDisplay.summary_columns === null ? displayCols.filter(c => !c.is_label && c.type !== "image").slice(0, 3) : visibleColumns(sourceCols, listDisplay.summary_columns).filter(c => listDisplay.summary_columns!.includes(c.name));
  const imageCol = listDisplay.image_column === "__auto__" ? displayCols.find(c=>c.type==="image"&&c.is_label)||displayCols.find(c => c.type === "image") : sourceCols.find(c => c.name === listDisplay.image_column && c.type === "image");
  const compactLabelImage = !!imageCol?.is_label || listDisplay.image_column==="__auto__"&&meta.columns.some(c=>c.is_label&&c.type==="image");
  function applyFormFieldChange(name:string,before:Record<string,any>,next:Record<string,any>,context=expressionOptions){
    if(!meta)return;
    const now=new Date();
    try{
      const result=applyFormEditResets(meta.columns,originalRow??before,before,next,now,previewEmail,context);
      setForm(resetDependentRefChoices(meta.columns,result.row,name,now,previewEmail,context));
      if(result.reset.size)setFormTime(now);
    }catch(e){setForm(next);setErr((e as Error).message);}
  }
  function updateFormField(name:string,value:any,context=expressionOptions){
    if(!form||!meta)return;
    setErr("");
    const next={...form,[name]:value};
    if(supportsFormFilters&&formRefFields.includes(name)&&!context.tables[formRefSnapshotKey(table,name,next[name])]){
      const pending=pendingFormReset.current;
      pendingFormReset.current={session:formSession,before:pending?.session===formSession?pending.before:form,field:name};
      setForm(next);
      return;
    }
    pendingFormReset.current=null;
    applyFormFieldChange(name,form,next,context);
    const changedCol=meta.columns.find(c=>c.name===name);
    const refId=value!=null&&value!==""?Number(value):NaN;
    if(changedCol?.type==="ref"&&changedCol.ref_table&&Number.isSafeInteger(refId)&&refId>0&&tableAccess(access,changedCol.ref_table).read){
      const existingTable=context.tables[changedCol.ref_table];
      const existingRow=existingTable?.rows?.find((r:any)=>Number(r.id)===refId);
      const derefProps=new Set<string>();
      for(const col of meta.columns){
        for(const field of FORMULA_FIELDS){
          const src=col[field];
          if(!src)continue;
          const re=new RegExp(`\\[${name}\\]\\.\\[([a-zA-Z0-9_]+)\\]`,"g");
          let m:RegExpExecArray|null;
          while((m=re.exec(src)))derefProps.add(m[1]);
        }
      }
      const missingDeref=!existingRow||((existingTable as any)?.partialVirtuals&&!(existingRow as any).__hydrated)||[...derefProps].some(p=>!existingTable?.columns?.includes(p)||existingRow[p]===undefined);
      if(missingDeref){
        const refTable=changedCol.ref_table;
        void fetch(`/api/data/${encodeURIComponent(refTable)}?id=${refId}`,{headers:requestHeaders,cache:"no-store"})
          .then(async r=>{const items=await r.json();return r.ok&&Array.isArray(items)?items.find((row:any)=>Number(row.id)===refId):null;})
          .then(found=>{
            if(!found)return;
            const foundCols=Object.keys(found).filter(k=>!k.startsWith("__"));
            const hydratedFound={...found,__hydrated:true};
            setExpressionTables(old=>{
              const src=old[refTable]||{columns:foundCols,key:"id",rows:[],labels:{}};
              const mergedCols=[...new Set([...(src.columns||[]),...foundCols])];
              const mergedRows=[...(src.rows||[]).filter((r:any)=>Number(r.id)!==refId),hydratedFound];
              const mergedLabels={...(src.labels||{}),[String(refId)]:String(found.__label??refId)};
              const updated={...old,[refTable]:{...src,columns:mergedCols,rows:mergedRows,labels:mergedLabels}};
              const freshContext={...expressionOptions,tables:withDraftExpressionRows(updated,draftExpressionScope)};
              setForm(curr=>{
                if(!curr||Number(curr[name])!==refId)return curr;
                try{
                  const now=new Date();
                  const reset=applyFormEditResets(meta.columns,originalRow??form,form,curr,now,previewEmail,freshContext);
                  return resetDependentRefChoices(meta.columns,reset.row,name,now,previewEmail,freshContext);
                }catch{return curr;}
              });
              return updated;
            });
          })
          .catch(()=>{});
      }
    }
  }
  const input = (c: Column) => {
    const id = onDraftSaved?`data-part-${table}-${c.name}`:`data-${c.name}`, value = form![c.name], error = state!.errors[c.name] || uniqueErrors[c.name] || (attempted ? state!.validation[c.name] : "");
    const set = (v: any) => updateFormField(c.name,v);
    const common = { id, disabled: busy || reopenPending || filtersPending&&!formRefFields.includes(c.name) || !state!.editable[c.name] || relatedForm&&c.name===parentLink, "aria-required": state!.required[c.name], "aria-invalid": !!error, "aria-describedby": [error ? `${id}-error` : "", runtimeView && formDisplay.form_fields[c.name]?.help ? `${id}-help` : ""].filter(Boolean).join(" ") || undefined };
    if (c.is_virtual && c.type !== "list") return <output className="computed" id={id} aria-live="polite">{error ? "คำนวณไม่ได้" : display(c, state!.row)}</output>;
    if(c.type==='user')return <UserField id={id} value={value} disabled={common.disabled} onChange={set}/>;
    if(c.type==='rating')return <div role="group" aria-label={c.label} className="rating-input">{[1,2,3,4,5].map(n=><button type="button" key={n} disabled={common.disabled} aria-label={n+' ดาว'} aria-pressed={Number(value)>=n} onClick={()=>set(Number(value)===n?0:n)} style={{color:Number(value)>=n?'#d97706':undefined}}>{Number(value)>=n?'★':'☆'}</button>)}<button type="button" disabled={common.disabled} onClick={()=>set(null)}>ล้าง</button></div>;
    if(['price','percent'].includes(c.type))return <div className="row"><input {...common} type="number" inputMode="decimal" step="any" min={c.type==='percent'?0:undefined} max={c.type==='percent'?100:undefined} value={value==null||value===''?'':c.type==='percent'?Number((Number(value)*100).toPrecision(12)):value} onChange={e=>set(e.target.value===''?null:c.type==='percent'?Number(e.target.value)/100:e.target.value)}/><span>{c.type==='price'?'฿':'%'}</span></div>;
    if (c.type === "list") { const selected = Array.isArray(value) ? value : []; if(c.is_virtual){ const listInline=c.ref_table?(relatedViews.find(v=>v.table_name===c.ref_table&&v.position==="inline"&&!hiddenInline.includes(v.name))||relatedViews.find(v=>v.table_name===c.ref_table&&["table","list"].includes(v.kind))):undefined; const rawVals=(Array.isArray(state!.row[c.name])?(state!.row[c.name] as unknown[]).map(String):[]); return listInline&&c.ref_table?<InlineRelated view={{...listInline,display:{...listInline.display,list_buttons:"none",row_click:"none"}}} title={c.label} owner={table} id={Number(form?.id||0)} column={c.name} limit={c.list_limit??5} email={previewEmail} dataRevision={dataRevision} listValues={rawVals}/>:<PagedList refreshRevision={dataRevision} title={c.label} table={c.ref_table || undefined} values={rawVals} limit={c.list_limit ?? 5} email={previewEmail} onOpen={onOpenReference}/>; } if(c.ref_table) return <PagedList refreshRevision={dataRevision} title={c.label} table={c.ref_table} values={state!.choices[c.name]} limit={c.list_limit ?? 5} email={previewEmail} selectValues={selected} onSelect={set} disabled={common.disabled}/>; return <><textarea {...common} rows={4} value={typeof value === "string" ? value : JSON.stringify(value || [])} onChange={e=>set(e.target.value)}/><small className="hint">กรอกรายการ เช่น ["ค่าแรก","ค่าที่สอง"] หรือกำหนดสูตรค่าเริ่มต้นในคอลัมน์</small></>; }
    if(c.type === "latlong") return <LocationField id={id} label={c.label} value={value} auto={!!c.gps_auto} newRow={!form!.id} editable={!!state!.editable[c.name]} disabled={busy} required={common["aria-required"]} invalid={common["aria-invalid"]} describedBy={common["aria-describedby"]} onChange={set} onStatus={status=>setGpsPending(old=>old[c.name]===status.pending?old:{...old,[c.name]:status.pending})}/>;
    if(c.type === "color")return <div className="color-field"><input type="color" aria-label={"เลือกสี "+c.label} disabled={common.disabled} value={/^#[a-f0-9]{6}$/i.test(value||"")?value:"#2563eb"} onChange={e=>set(e.target.value)}/><input {...common} placeholder="#2563EB" maxLength={7} value={value??""} onChange={e=>set(e.target.value)}/><button type="button" disabled={common.disabled||!value} onClick={()=>set(null)}>ล้างสี</button></div>;
    if(c.type === "signature")return !state!.editable[c.name]?<AttachmentValue column={c} value={value}/>:<SignatureField id={id} label={c.label} value={value} disabled={common.disabled} table={table} column={c.name} onChange={set} onBusy={setBusy} onError={setErr} onPending={pending=>setSignaturePending(old=>old[c.name]===pending?old:{...old,[c.name]:pending})}/>;
    if(c.type === "file")return <div className="file-field">{value&&<AttachmentValue column={c} value={value}/>}<div className="row"><button type="button" disabled={common.disabled} onClick={()=>document.getElementById(id)?.click()}>{value?"เปลี่ยนไฟล์":"เลือกไฟล์"}</button>{value&&<button type="button" disabled={common.disabled} onClick={()=>set(null)}>นำไฟล์ออก</button>}</div><input {...common} type="file" className="sr-only" tabIndex={-1} onChange={async e=>{const file=e.target.files?.[0];e.target.value="";if(!file)return;setBusy(true);setErr("");try{if(file.size>20*1024*1024)throw Error("ไฟล์ต้องมีขนาดไม่เกิน 20 MB");const body=new FormData();body.append("file",file);body.append("table",table);body.append("column",c.name);const r=await fetch("/api/files",{method:"POST",body}),j=await r.json();if(!r.ok)throw Error(j.error);set(j.url);}catch(e){setErr((e as Error).message);}finally{setBusy(false);}}}/><small className="hint">ไฟล์ไม่เกิน 20 MB · เปิดในแท็บใหม่เมื่อเบราว์เซอร์รองรับ</small></div>;
    if (c.type === "image") return <div className="image-field">{value && <PreviewImage className="image-field-preview" src={value} alt={c.label}/>}<div className={"row image-field-buttons "+(!value?"image-field-empty":"")}><button type="button" className={!value?"image-capture-button":undefined} aria-label={value?"เปลี่ยนรูปภาพ":appSettings.image_allow_gallery?"เลือกรูปภาพ":"ถ่ายรูปภาพ"} title={value?"เปลี่ยนรูปภาพ":appSettings.image_allow_gallery?"เลือกรูปภาพหรือถ่ายภาพ":"ถ่ายรูปภาพ"} disabled={common.disabled} onClick={() => document.getElementById(id)?.click()}>{value?"เปลี่ยนรูปภาพ":<Icon name="camera-solid" width="24" height="24"/>}</button>{value && <button type="button" disabled={common.disabled} onClick={() => set(null)}>นำรูปภาพออก</button>}</div><input {...common} className="sr-only" tabIndex={-1} type="file" capture={appSettings.image_allow_gallery?undefined:"environment"} accept={appSettings.image_allow_gallery?"image/jpeg,image/png,image/webp,image/gif":"image/*"} onChange={async e => {
      const file = e.target.files?.[0]; e.target.value = ""; if (!file) return;

      setBusy(true); setErr(""); try { const prepared=await prepareImage(file,appSettings);set(pendingImages.add(table,c.name,prepared)); } catch(e) { setErr((e as Error).message); } finally { setBusy(false); }
    }}/>{pendingImages.isLocal(value)&&<small className="hint">รูปตัวอย่างในเครื่อง · อัปโหลดพร้อมบันทึกข้อมูล</small>}<small className="hint">JPG, PNG, WebP หรือ GIF · ไม่เกิน {appSettings.image_max_mb} MB หลังปรับขนาด{appSettings.image_max_edge>0?` · ด้านยาวไม่เกิน ${appSettings.image_max_edge} px`:""}</small></div>;
    if(c.type==="enum"&&!c.options?.trim()&&!c.ref_table&&!Object.hasOwn(state!.choices,c.name))return <><input {...common} type="text" value={value??""} onChange={e=>set(e.target.value)}/><small className="hint">ยังไม่ได้กำหนดรายการตัวเลือก · พิมพ์ค่าได้เอง</small></>;
    const scannable=(control:React.ReactNode)=>c.scan_enabled&&!c.is_virtual&&['text','ref'].includes(c.type)?<ScannableField label={c.label} disabled={!!common.disabled} onResult={async(raw,signal)=>{const code=scanCode(raw);if(c.type==='text'){normalizeScannedValue(c,code);if(!signal.aborted)set(code);return;}const response=await fetch('/api/scan/'+table,{method:'POST',signal,headers:{'Content-Type':'application/json',...requestHeaders},body:JSON.stringify({column:c.name,code})}),result=await response.json();if(!response.ok)throw Error(result.error);const selected=await fetch('/api/data/'+c.ref_table+'?id='+result.id,{signal,headers:requestHeaders,cache:'no-store'}),items=await selected.json();if(!selected.ok)throw Error(items.error);const found=items.find((r:any)=>Number(r.id)===Number(result.id));if(!found)throw Error('ไม่พบรายการที่เลือกได้จากรหัสนี้ หรือไม่มีสิทธิ์ดูรายการ');const source=expressionTables[c.ref_table!]||{columns:Object.keys(found).filter(n=>!n.startsWith('__')),key:'id',rows:[],labels:{}},nextTables={...expressionTables,[c.ref_table!]:{...source,rows:[...source.rows.filter((r:any)=>Number(r.id)!==Number(found.id)),found],labels:{...source.labels,[String(found.id)]:String(found.__label??found.id)}}},context={...expressionOptions,tables:withDraftExpressionRows(nextTables,draftExpressionScope)},next=formState(meta!.columns,{...form,[c.name]:String(found.id)},new Date(),previewEmail,context,originalRow);if(next.errors[c.name]||next.validation[c.name])throw Error(next.errors[c.name]||next.validation[c.name]);if(signal.aborted)return;setRefs(old=>({...old,[c.name]:[...(old[c.name]||[]).filter(r=>Number(r.id)!==Number(found.id)),found]}));setExpressionTables(nextTables);updateFormField(c.name,String(found.id),context);}}>{control}</ScannableField>:control;
    if (["enum","enumlist","ref"].includes(c.type)) {
      const allowed=state!.choices[c.name]||[];
      const selected:string[]=c.type==="enumlist"?value||[]:value==null||value===""?[]:[String(value)];
      const options=c.type==="ref"?(refs[c.name]||[]).filter(r=>!Object.hasOwn(state.choices,c.name)||allowed.includes(String(r.id))||selected.includes(String(r.id))).sort((a,b)=>Object.hasOwn(state.choices,c.name)?(allowed.indexOf(String(a.id))<0?Infinity:allowed.indexOf(String(a.id)))-(allowed.indexOf(String(b.id))<0?Infinity:allowed.indexOf(String(b.id))):0).map(r=>({value:String(r.id),label:r.__label,image:r.__image||undefined,disabled:Object.hasOwn(state.choices,c.name)&&!allowed.includes(String(r.id))})): [...new Set([...allowed,...selected])].map(o=>({value:o,label:enumListLabel(c,o,expressionOptions),image:enumListImage(c,o,expressionOptions),disabled:!allowed.includes(o)}));
      const choiceProps={onCreate:c.type==="ref"&&c.ref_allow_add&&c.ref_table&&!common.disabled&&tableAccess(access,c.ref_table).create&&relatedViews.some(v=>v.table_name===c.ref_table&&v.kind==="form"&&v.position==="ref"&&!hiddenInline.includes(v.name))?()=>{createdReference.current=null;refSubmission.current=newFormSubmission(formSubmission.current.context);setRefCreate(c);}:undefined,id,label:c.label,options,selected,multiple:c.type==="enumlist",mode:c.input_mode||"dropdown",limit:c.button_limit??5,disabled:common.disabled,describedBy:common["aria-describedby"],invalid:common["aria-invalid"],required:common["aria-required"],onChange:(values:string[])=>set(c.type==="enumlist"?values:values[0]??null)};
      return scannable(c.type==='ref'&&c.ref_table&&tableAccess(access,c.ref_table).read?<RemoteRefChoice key={c.name} {...choiceProps} table={c.ref_table} headers={requestHeaders} allowedIds={Object.hasOwn(state.choices,c.name)?allowed:undefined}/>:<ChoiceInput {...choiceProps}/>);
    }
    if(c.type==="duration")return <input {...common} type="text" inputMode="text" placeholder="HH:MM:SS เช่น 01:30:00" value={value??""} onChange={e=>set(e.target.value)}/>;
    if (c.type === "yesno") {
      const selected = value == null || value === "" ? null : value === true || value === 1 || value === "1" || value === "true";
      return <div id={id} className="form-yesno-buttons" role="group" aria-labelledby={id+"-label"}
        aria-invalid={common["aria-invalid"]} aria-describedby={common["aria-describedby"]}>
        {[true, false].map(choice => <button key={String(choice)} type="button" disabled={common.disabled}
          aria-pressed={selected === choice} onClick={() => set(selected === choice ? null : choice)}>
          {booleanLabel(c, choice)}
        </button>)}
      </div>;
    }
    if (c.type === "longtext" || (runtimeView && c.type === "text" && formDisplay.form_fields[c.name]?.multiline)) return <textarea {...common} maxLength={c.max_length || undefined} rows={4} placeholder={formDisplay.form_fields[c.name]?.placeholder} value={value ?? ""} onChange={e => set(e.target.value)}/>;
    if (c.type === "date") {
      const hasVal = value !== null && value !== undefined && String(value).trim() !== "";
      return scannable(<div className={"form-date-field" + (hasVal ? "" : " is-empty")}><input {...common} type="date" value={value ?? ""} onChange={e => set(e.target.value)} />{!hasVal && <span className="form-date-placeholder" aria-hidden="true">วว/ดด/ปปปป</span>}<span className="form-date-icon" aria-hidden="true"><Icon name="calendar" width="16" height="16"/></span></div>);
    }
    return scannable(<input {...common} maxLength={["text","longtext"].includes(c.type)?c.max_length || undefined:({phone:64,email:254,url:2048} as Record<string,number>)[c.type]} placeholder={c.auto_number ? "สร้างเลขอัตโนมัติเมื่อบันทึก" : runtimeView ? formDisplay.form_fields[c.name]?.placeholder : undefined} type={["number", "decimal"].includes(c.type) ? "number" : c.type === "phone" ? "tel" : c.type === "email" ? "email" : c.type === "url" ? "url" : c.type === "time" ? "time" : c.type === "datetime" ? "datetime-local" : "text"} autoCapitalize={["phone","email","url"].includes(c.type)?"none":undefined} spellCheck={["phone","email","url"].includes(c.type)?false:undefined} inputMode={c.type === "decimal" ? "decimal" : c.type === "phone" ? "tel" : c.type === "email" ? "email" : c.type === "url" ? "url" : undefined} step={c.type === "time" ? "1" : ["number", "decimal"].includes(c.type) || c.type === "datetime" ? "any" : undefined} value={c.type === "datetime" ? dateTimeInput(value) : value ?? ""} onChange={e => set(e.target.value)} />);
  };
  async function performAction(action:RowAction,row:any,inputValues?:Record<string,unknown>) {
    setBusy(true);setErr("");
    const navOnly=["open_view","edit_form","new_form","open_detail","open_url","open_map","open_file","call","sms","email"].includes(action.kind);
    try { const r=await fetch("/api/actions",{method:"POST",headers:{"Content-Type":"application/json",...(navOnly?{"x-nocode-nav-action":"1"}:{}),...requestHeaders},body:JSON.stringify({op:"execute",name:action.name,id:row.id,slice_name:runtimeView?.slice_name,...(inputValues?{input_values:inputValues}:{})})}),j=await r.json();if(!r.ok)throw new Error(j.error);setPendingAction(null);setModalAction(null);if(typeof j.copy_text==="string"){try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(j.copy_text);else{const ta=document.createElement("textarea");ta.value=j.copy_text;document.body.appendChild(ta);ta.select();document.execCommand("copy");ta.remove();}}catch{}setSaved(j.message||"คัดลอกข้อความแล้ว");return;}if(j.url){if(j.url_target==="_blank"){window.open(j.url,"_blank","noopener,noreferrer");if(j.message)setSaved(j.message);}else location.assign(j.url);return;}if(j.navigate){const target=relatedViews.find(v=>v.name===j.navigate.name);if(target&&onNavigate){leaving.current=true;onNavigate(target,j.navigate.id,j.navigate.initialValues);}else location.assign(actionNavigationUrl(j.navigate.name,j.navigate.id,j.navigate.initialValues));return;}clearRuntimeCache("data"); const message = j.message || `ทำรายการ ${action.label} แล้ว`;if((action.kind === "delete" || j.deleted)&&runtimeView&&(initialRow||["detail","form"].includes(runtimeView.kind))&&onReturn){leaving.current=true;publishRuntimeRow(table,Number(row.id),previewEmail);onDataChange?.();onReturn(message);return;}let freshRecordId:number|undefined;setSaved(message); if (action.kind === "delete" || j.deleted) setDetail(null); else if (detail?.id === row.id) { const response = await fetch(`/api/data/${table}?id=${row.id}${sliceQuery}`, {headers:requestHeaders}); const fresh = await response.json(); if(response.ok && fresh.length){rememberRead(response);setDetail(fresh[0]);freshRecordId=Number(row.id);} } await refreshAfterMutation(freshRecordId);if((action.kind === "delete" || j.deleted) && runtimeView && ["form","detail"].includes(runtimeView.kind))onReturn?.(message); } catch(e){setErr((e as Error).message);}finally{setBusy(false);}
  }
  const actionAllowed=(action:RowAction,row:any)=>{if(["set","modal_input","delete","edit_form"].includes(action.kind)&&row.__permissions?.[actionPermission(action.kind)]===false)return false;try{return asBoolean(evaluateExpression(action.condition_expr,row,{...expressionOptions,userEmail:previewEmail}));}catch{return false;}};
  const renderFormRelated=(r:RelatedList)=>{
    if(!form||!state)return null;
    const config=formRelatedDisplay[r.table+":"+r.column]||{},link=allTables.find(t=>t.name===r.table)?.columns.find(c=>c.name===r.column);
    if(!link||config.visible===false&&!link.related_required)return null;
    const inline=relatedInlineView(relatedViews.filter(v=>v.position==="inline"),r.table,r.column,config.view);
    const hidden=runtimeView&&!onDraftSaved?relatedViews.filter(v=>v.position==="inline"&&!inlineViews.some(a=>a.name===v.name)).map(v=>v.name):hiddenInline;
    if(!link.related_required&&(config.view&&!inline||inline&&hidden.includes(inline.name)))return null;
    if(link.is_part_of||link.related_required)return <PartOfForms onValidation={onDraftSaved||formDisplay.form_tabs_enabled?reportPartValidation:undefined} only={{table:r.table,column:r.column}} related={link.related_required?{...formRelatedDisplay,[r.table+":"+r.column]:{...config,visible:true,view:inline&&!hidden.includes(inline.name)?inline.name:undefined}}:formRelatedDisplay} views={relatedViews} hiddenViews={link.related_required?[]:hidden} table={table} tables={allTables} parent={state.row} groups={(form.__children||[]) as ChildGroup[]} busy={busy} options={{...expressionOptions,userEmail:previewEmail}} onChange={__children=>setForm(old=>old?{...old,__children}:old)}/>;
    const title=relatedTitle(r.label,config.title);
    if(!form.id)return <section><h3>{title}</h3><p className="hint">บันทึกข้อมูลแม่ก่อนเพื่อแสดงรายการที่อ้างอิงผ่าน Ref</p></section>;
    return inline?<InlineRelated view={{...inline,display:{...inline.display,list_buttons:"none",row_click:"none"}}} title={title} owner={table} id={form.id} column={r.column} limit={config.limit??r.list_limit} email={previewEmail} dataRevision={dataRevision+relatedRevision}/>:<PagedList title={title} table={r.table} query={"mode=related&owner="+table+"&id="+form.id+"&column="+r.column} limit={config.limit??r.list_limit} email={previewEmail} refreshRevision={dataRevision+relatedRevision}/>;
  };
  const renderRelatedDetail=(r:NonNullable<Table["related"]>[number])=>{const config=relatedDisplay[`${r.table}:${r.column}`]||{};if(config.visible===false)return null;const options=relatedViews.filter(v=>v.position==="inline"),inline=relatedInlineView(options,r.table,r.column,config.view),title=relatedTitle(r.label,config.title);if(config.view && !inline || inline && (runtimeView ? !inlineViews.some(v=>v.name===inline.name) : hiddenInline.includes(inline.name)))return null;return inline?<InlineRelated parentRefresh onAdd={addRelated(r)} dataRevision={dataRevision+relatedRevision} key={`${r.table}:${r.column}:${detail.id}`} view={inline} title={title} owner={table} id={detail.id} column={r.column} limit={config.limit??r.list_limit} email={previewEmail} onOpen={onOpenReference} onNavigate={(name,id,values)=>{const target=relatedViews.find(v=>v.name===name);if(target&&onNavigate)onNavigate(target,id,values);else location.assign(actionNavigationUrl(name,id,values));}} onChange={refreshRelatedChange}/>:<PagedList onAdd={addRelated(r)} refreshRevision={dataRevision+relatedRevision} key={`${r.table}:${r.column}:${detail.id}`} title={title} table={r.table} query={`mode=related&owner=${table}&id=${detail.id}&column=${r.column}`} limit={config.limit??r.list_limit} email={previewEmail} onOpen={onOpenReference}/>;};
  const triggerAction=(action:RowAction,row:any)=>{if(busy)return;if(isPreviewAction(action)){setSaved("กรุณากดบันทึก Action ก่อนทดลองกดปุ่มนี้");return;}setErr("");if(!actionAllowed(action,row)){setErr("แถวนี้ไม่ตรงเงื่อนไขของ Action กรุณาเลือกแถวอื่นหรือโหลดข้อมูลใหม่");return;}if(action.kind==="modal_input"){setModalAction({action,row});return;}let confirmText=action.confirmation||"";if(action.config?.confirmation_expr?.trim()){try{const evaluated=evaluateExpression(action.config.confirmation_expr,row,{...expressionOptions,userEmail:previewEmail});if(evaluated!=null&&String(evaluated).trim())confirmText=String(evaluated).trim();}catch{}}if(confirmText||["delete","grouped"].includes(action.kind))setPendingAction({action,row,confirmText});else performAction(action,row);};
  const rowClick=(row:any)=>{if(busy)return;setErr("");switch(runtimeView ? listDisplay.row_click : "detail"){case "detail":openDetail(row);break;case "edit":editRow(row);break;case "delete":if(rights.delete&&row.__permissions?.delete!==false)setDeletion(row.id);else openDetail(row);break;case "action":{const action=rowActions.find(a=>a.name===listDisplay.row_action);if(action)triggerAction(action,row);else setErr("ไม่พบ Action ที่ตั้งไว้ กรุณาตรวจการคลิกแถวใน View");break;}}};
  const rowClickLabel = runtimeView ? {detail:"ดูรายละเอียด",edit:"แก้ไข",delete:"ลบ",action:rowActions.find(a=>a.name===listDisplay.row_action)?.label || "เรียก Action",none:""}[listDisplay.row_click] : "ดูรายละเอียด";
  const tableRowEntries=(row:any):TableRowEntry[]=>[
    ...((!runtimeView||listDisplay.table_show_edit)&&rights.update&&row.__permissions?.update!==false?[{id:'edit',label:'แก้ไข',icon:'edit' as const,run:()=>editRow(row)}]:[]),
    ...((!runtimeView||listDisplay.table_show_delete)&&rights.delete&&row.__permissions?.delete!==false?[{id:'delete',label:'ลบ',icon:'trash' as const,danger:true,run:()=>{setErr('');setDeletion(row.id);}}]:[]),
    ...(runtimeView&&listDisplay.table_show_actions?rowActions.filter(a=>(a.appearance?.position||'inline')==='inline'&&actionAllowed(a,row)).map(action=>({id:'action:'+action.name,label:action.label,action,run:()=>triggerAction(action,row)})):[])
  ];
  const inlineEditAvailable = (!runtimeView || (runtimeView.kind === 'table' && listDisplay.table_inline_edit !== false)) && rights.update && !external && !relatedForm && !onDraftSaved && dashboardSearch === undefined;
  const bulkEditAvailable = (!runtimeView || (runtimeView.kind === 'table' && listDisplay.table_bulk_edit !== false)) && rights.update && !external && !relatedForm && !onDraftSaved && dashboardSearch === undefined;
  const showSelectionCheckboxes = bulkEnabled || (bulkEditAvailable && quickEditMode);
  const maxBulkSelect = bulkConfig?.max_selection ?? 100;
  const bulkPageRows=renderedGroups.flatMap(g=>g.visibleRows).filter(row=>(rights.update&&row.__permissions?.update!==false||rights.delete&&row.__permissions?.delete!==false)&&typeof row.__version==='string');
  const bulkAll=bulkPageRows.length>0&&bulkPageRows.every(row=>Object.hasOwn(bulkSelection,row.id));
  const selectedBulkIds=Object.keys(bulkSelection).map(Number).filter(id=>Number.isSafeInteger(id)&&id>0);
  async function commitInlineEdit(row:any,col:Column,nextValue:unknown){
    const key=row.id+':'+col.name;
    setEditingCell(null);
    setSavingCell(key);
    setErr('');
    try{
      const payload:Record<string,unknown>={[col.name]:nextValue};
      if(row.__version)payload.__version=row.__version;
      const res=await fetch('/api/data/'+encodeURIComponent(table)+'?id='+row.id,{
        method:'PUT',
        headers:{'Content-Type':'application/json',...requestHeaders},
        body:JSON.stringify(payload),
      });
      const json=await res.json();
      if(!res.ok)throw new Error(json.error||'ไม่สามารถบันทึกการแก้ไขได้');
      if(json.row&&typeof json.row==='object'){
        setRows(old=>old.map(r=>r.id===row.id?{...r,...json.row}:r));
      }
      setFlashedCell(key);
      setEditedCells(old=>({...old,[key]:true}));
      setTimeout(()=>setFlashedCell(cur=>cur===key?null:cur),900);
      clearRuntimeCache('data');
      void refreshAfterMutation();
    }catch(e){
      setErr(e instanceof Error?e.message:'ไม่สามารถบันทึกการแก้ไขได้');
    }finally{
      setSavingCell(cur=>cur===key?null:cur);
    }
  }
  const renderEditableCell=(c:Column,row:any,i:number,isExcel:boolean)=>{
    const cellKey=row.id+':'+c.name;
    const canInline=quickEditMode&&inlineEditAvailable&&isInlineEditableColumn(c)&&row.__permissions?.update!==false;
    const isEditing=canInline&&editingCell?.rowId===row.id&&editingCell?.col===c.name;
    const isSaving=savingCell===cellKey;
    const isSaved=flashedCell===cellKey;
    const isEdited=quickEditMode&&!!editedCells[cellKey];
    const tdClass=[
      canInline?'inline-editable-cell':'',
      isEditing?'is-inline-editing':'',
      isSaving?'is-inline-saving':'',
      isEdited?'is-inline-edited':'',
      isSaved?'is-inline-saved':'',
    ].filter(Boolean).join(' ')||undefined;
    return (
      <td
        key={c.name}
        title={isEditing?undefined:cellTitle(c,row)}
        className={tdClass}
        onClick={canInline&&!isEditing?(e)=>{e.stopPropagation();setEditingCell({rowId:row.id,col:c.name});}:undefined}
      >
        {isEditing?(
          <InlineCellEditor
            column={c}
            value={row[c.name]}
            busy={isSaving}
            onCommit={val=>void commitInlineEdit(row,c,val)}
            onCancel={()=>setEditingCell(null)}
          />
        ):row.__errors?.[c.name]?(
          <span className="table-error">{row.__errors[c.name]}</span>
        ):i===0&&rowClickLabel&&!quickEditMode?(
          <button
            className="record-link"
            disabled={busy}
            onClick={()=>rowClick(row)}
            aria-label={!isExcel?`${rowClickLabel==="ดูรายละเอียด"?rowClickLabel:"เมื่อคลิกแถว: "+rowClickLabel} ${row.__label??row.id}`:undefined}
          >
            {display(c,row)}
          </button>
        ):(
          display(c,row)
        )}
      </td>
    );
  };
  const quickBulkBar = bulkEditAvailable && showSelectionCheckboxes && selectedBulkIds.length > 0 && (
    <div className="bulk-edit-bar" role="toolbar" aria-label="แก้ไขพร้อมกันหลายแถว">
      <strong>เลือก {selectedBulkIds.length} รายการ</strong>
      <button type="button" className="primary" disabled={busy || bulkBusy} onClick={() => setBulkEditOpen(true)}>
        <Icon name="edit" width="14" height="14" />
        แก้ไขพร้อมกัน
      </button>
      {!bulkEnabled && (
        <button type="button" disabled={busy || bulkBusy} onClick={() => setBulkSelection({})}>
          ล้างที่เลือก
        </button>
      )}
    </div>
  );
  const bulkToolbar=bulkEnabled&&<BulkActionToolbar key={application+':'+workspace+':'+table+':'+runtimeView!.name} viewName={runtimeView!.name} tableLabel={meta.label} selection={bulkSelection} onSelection={setBulkSelection} busy={bulkBusy} onBusy={setBulkBusy} revision={dataRevision} onComplete={async()=>{clearRuntimeCache('data');await refreshAfterMutation();}}/>;
  const useExcelGrid = !runtimeView || listDisplay.table_style === "excel";
  const showActionsCol = !runtimeView || listDisplay.table_show_edit || listDisplay.table_show_delete || listDisplay.table_show_actions;
  const cellTitle=(c:Column,row:any)=>{const v=c.type==='ref'?(row[c.name+'__label']??row[c.name]):row[c.name];if(v===null||v===undefined||v==='')return undefined;return Array.isArray(v)?v.join(', '):String(v);};
  const actionButtons=(row:any,position:"primary"|"prominent"|"inline"="inline")=><div className={"runtime-row-actions action-position-"+position}>{rowActions.filter(a=>(a.appearance?.position||"inline")===position&&actionAllowed(a,row)).map(a=><ActionButton key={a.name} action={a} disabled={busy} onClick={()=>triggerAction(a,row)}/>)}</div>;
  return <div className={runtimeView ? `runtime-content runtime-kind-${runtimeView.kind} table-density-${listDisplay.table_density} ${listDisplay.table_wrap ? "table-wrap" : ""}` : "builder-data-content"}>
    <div className={dashboardSearch!==undefined&&!mapScope?"dashboard-record-shell":undefined} hidden={!!runtimeView && !!(form || detail)}>
    {excelOpen&&<ExcelTransfer table={table} rights={rights} columns={[{name:"id",label:"รหัสภายใน"},...sourceCols]} scope={new URLSearchParams({...(runtimeView?.slice_name?{slice:runtimeView.slice_name}:{}),q:searchTerm,filters:activeFilters,...(mapScope?{map_scope:mapScope}:{})}).toString()} onClose={()=>setExcelOpen(false)} onImported={async message=>{setExcelOpen(false);setSaved(message);clearRuntimeCache("data");await refreshAfterMutation();}}/>}<div className="page-heading"><div><div className="eyebrow">{runtimeView ? "แอปของฉัน" : "ข้อมูลตาราง"}</div><h1>{runtimeView?.label || meta.label}</h1><p>ดูข้อมูล ค้นหา และเพิ่มรายการได้จากหน้านี้</p></div>{!runtimeView&&(access.builder||access.owner)&&rights.delete&&<button className="clear-data-button" disabled={busy} onClick={()=>{setClearOpen(true);setClearConfirmation("");setClearError("");}}><Icon name="trash"/>เคลียร์ข้อมูลทั้งหมด</button>}{rights.create&&<button className={runtimeView ? "primary runtime-add" : "primary"} aria-label="เพิ่มข้อมูล" disabled={busy||createChecking} onClick={()=>add()}><Icon name="plus"/><span>เพิ่มข้อมูล</span></button>}</div>
    
    {!runtimeView && <TableTabs table={table} selected="data"/>}
    {busy && !rowsLoading && !form && !detail && !pendingAction && deletion===null && <AppLoading compact/>}
    {(saved || successMessage) && <ViewNotice status="success" floating={!!runtimeView}><Icon name="check"/>{saved || successMessage}</ViewNotice>}{loadErr && <ViewNotice status="error" floating={!!runtimeView}>{loadErr}</ViewNotice>}{err && !form && deletion === null && <ViewNotice status="error" floating={!!runtimeView}>{err}</ViewNotice>}
    {external&&!relatedForm&&<p className="hint external-data-notice">External API · อ่านอย่างเดียว · ค้นหา กรอง และเรียงเฉพาะข้อมูลที่ดึงมาแล้ว <button type="button" disabled={rowsLoading} onClick={()=>void load(undefined,true)}>Refresh API</button></p>}
    {relatedScope&&<div className="related-inline-page-header"><button type="button" className="icon-button" aria-label="กลับหน้ารายละเอียด" onClick={()=>onReturn?onReturn():history.back()}><Icon name="back"/></button><div><h2>{runtimeView?.label}</h2><p className="hint">รายการที่อ้างอิงกับข้อมูลที่เลือก</p></div></div>}
    <section className="panel data-panel" data-sticky-groups={stickyGroups||undefined} hidden={runtimeView?.kind === "form" && !!form}><div ref={stickyGroups?setGroupSearchControls:undefined} className="runtime-search-controls">{bulkConfig?.toolbar_position!=='bottom'&&bulkToolbar}{quickBulkBar}{dashboardSearch===undefined&&<div className="data-toolbar">{dashboardSearch===undefined&&<div className="search-box"><Icon name="search"/><input aria-label="ค้นหาข้อมูล" placeholder="ค้นหาข้อมูล…" value={q} onChange={e => setQ(e.target.value)}/></div>}{(inlineEditAvailable||bulkEditAvailable)&&<button type="button" className={"quick-edit-toggle"+(quickEditMode?" is-active":"")} aria-label={quickEditMode?"เสร็จสิ้นการแก้ไขเร็ว":"แก้ไขเร็ว"} aria-pressed={quickEditMode} title="คลิกเพื่อแก้ไขค่าในตารางโดยตรง หรือเลือกหลายแถวเพื่อแก้ไขพร้อมกัน" disabled={busy} onClick={()=>setQuickEditMode(v=>{if(v){setEditingCell(null);setEditedCells({});if(!bulkEnabled)setBulkSelection({});}return !v;})}><Icon name="edit" width="15" height="15"/><span>{quickEditMode?"เสร็จสิ้น":"แก้ไขเร็ว"}</span></button>}{runtimeView&&<div className="view-toggle" role="group" aria-label="มุมมองข้อมูล"><button aria-label="มุมมองตาราง" aria-pressed={view === "table"} onClick={() => setView("table")}><Icon name="table"/>ตาราง</button><button aria-label="มุมมองรายการ" aria-pressed={view === "list"} onClick={() => setView("list")}><Icon name="list"/>รายการ</button></div>}{(rights.export||rights.create||rights.update)&&<button className="excel-open" aria-label={rights.export?(rights.create||rights.update?"นำเข้า / ส่งออก Excel":"ส่งออก Excel"):"นำเข้า Excel"} title={rights.export?(rights.create||rights.update?"นำเข้า / ส่งออก Excel":"ส่งออก Excel"):"นำเข้า Excel"} disabled={busy} onClick={()=>setExcelOpen(true)}><Icon name="download"/><span>{rights.export?"Excel":"นำเข้า"}</span></button>}<DataFilters columns={sourceCols} filters={filters} onChange={v=>{setFilters(v);setPage(1);}}/></div>}
      {dashboardSearch===undefined&&seedFilters.length>0&&<SeedFilterBanner filters={seedFilters} source={seededSource} columns={meta.columns} onRemove={i=>{setSeedFilters(prev=>prev.filter((_,idx)=>idx!==i));setPage(1);}} onClearAll={()=>{setSeedFilters([]);setPage(1);}}/>}
      {runtimeView&&['table','list'].includes(runtimeView.kind)&&dashboardSearch===undefined&&sourceCols.some(c=>c.name===listDisplay.tabs_column)&&<ViewDataTabs radius={listDisplay.tabs_radius} key={table+':'+listDisplay.tabs_column} table={table} column={sourceCols.find(c=>c.name===listDisplay.tabs_column)!} value={activeTabFilter} onChange={v=>{setTabFilter(v);setPage(1);}} slice={runtimeView.slice_name||undefined} scope={JSON.stringify(relatedScope?[{column:relatedScope.column!,op:'eq',value:String(relatedScope.id)}]:[])} email={previewEmail} revision={dataRevision}/>}
      {runtimeView&&['table','list'].includes(runtimeView.kind)&&listDisplay.filter_columns.length>0&&dashboardSearch===undefined&&<ViewQuickFilters table={table} columns={listDisplay.filter_columns.flatMap(n=>{const c=sourceCols.find(c=>c.name===n);return c?[c]:[];})} filters={quickFilters} onChange={v=>{setQuickFilters(v);setPage(1);}} slice={runtimeView.slice_name||undefined} scope={JSON.stringify(relatedScope?[{column:relatedScope.column!,op:'eq',value:String(relatedScope.id)}]:[])} email={previewEmail} revision={dataRevision}/>}
      </div>{rowsLoading&&refreshVisible&&rows.length>0&&<div className="runtime-refresh-indicator"><AppLoading compact/></div>}<div className="data-caption"><span>{total} รายการ{(dashboardSearch ?? q) || filters.length || quickFilters.length || activeTabFilter || seedFilters.length ? "ที่พบ" : ""}</span><span>{runtimeView?.kind === "table" ? rowClickLabel ? `คลิกแถวเพื่อ${rowClickLabel}` : "ใช้ปุ่มในแถวเพื่อจัดการข้อมูล" : "กดชื่อรายการเพื่อดูรายละเอียด"}</span></div>
      <div className={nestedMode?"runtime-group-layout "+(groupAll||activeGroup&&!activeGroup.children.length?"group-show-records":"group-browsing"):"runtime-group-layout"}>{nestedMode&&<GroupNavigation showAll={groupAll} tree={nestedTree} path={validGroupPath} title={meta.columns.find(c=>c.name===nestedLevels[0]?.column)?.label||"กลุ่มข้อมูล"} total={groupTotal} onSelect={selectGroup} onAll={path=>{setGroupPath(path);setGroupAll(true);setPage(1);}} renderLabel={groupNodeLabel}/>}<div className="data-records-scroll">{rowsLoading && rows.length===0 ? <AppLoading/> : rows.length === 0 ? <div className="empty-state"><span className="empty-icon"><Icon name={(emptyCfg?.empty_icon||"table") as any} width="30" height="30"/></span><h2>{(dashboardSearch ?? q) || filters.length || quickFilters.length || activeTabFilter || seedFilters.length ? "ไม่พบข้อมูลที่ตรงเงื่อนไข" : (emptyCfg?.empty_title || "ตารางพร้อมใช้งานแล้ว")}</h2><p>{(dashboardSearch ?? q) || filters.length || quickFilters.length || activeTabFilter || seedFilters.length ? "ลองเปลี่ยนคำค้นหาหรือล้างตัวกรอง" : (emptyCfg?.empty_subtitle || "เพิ่มรายการแรก แล้วระบบจะจัดข้อมูลให้เป็นตาราง")}</p>{rights.create && !(dashboardSearch ?? q) && !filters.length && !quickFilters.length && !activeTabFilter && !seedFilters.length && <button className="primary" onClick={()=>add()}><Icon name="plus"/>เพิ่มข้อมูลแรก</button>}</div> : <>
      <div style={runtimeView&&!useExcelGrid?({"--table-row-padding":(listDisplay.table_row_padding ?? (listDisplay.table_density==="compact"?7:13))+"px","--table-line-height":listDisplay.table_line_height} as React.CSSProperties):undefined} className={useExcelGrid?`scroll record-table excel-grid-wrap ${quickEditMode?"is-quick-edit-mode":""} ${runtimeView && view === "list" ? "view-hidden" : ""}`:`scroll record-table configured-table-spacing table-style-${listDisplay.table_style} ${quickEditMode?"is-quick-edit-mode":""} ${view === "list" ? "view-hidden" : ""}`}>{useExcelGrid?<table className="excel-grid-table"><colgroup>{showSelectionCheckboxes&&<col style={{width:excelCols.getWidth('__bulk')}}/>}{displayCols.map(c=><col key={c.name} style={{width:excelCols.getWidth(c.name)}}/>)}{showActionsCol&&<col style={{width:excelCols.getWidth('__actions')}}/>}</colgroup><thead><tr>{showSelectionCheckboxes&&<th className="bulk-select-cell excel-select-col"><input type="checkbox" aria-label="เลือกทุกแถวในหน้านี้" checked={bulkAll} ref={el=>{if(el)el.indeterminate=!bulkAll&&bulkPageRows.some(r=>Object.hasOwn(bulkSelection,r.id));}} disabled={bulkBusy||rowsLoading||!bulkPageRows.length} onChange={e=>setBulkSelection(old=>toggleBulkRows(old,bulkPageRows,e.target.checked,maxBulkSelect))}/></th>}{displayCols.map(c=><th key={c.name} aria-sort={sort === c.name ? dir === "asc" ? "ascending" : "descending" : "none"} title={c.label}><button className="sort-button" onClick={() => { setDir(sort === c.name && dir === "asc" ? "desc" : "asc"); setSort(c.name);setPage(1); }}>{c.label}{c.is_key ? " · Key" : ""}{c.is_virtual ? " ƒ" : ""}{sort === c.name ? dir === "asc" ? " ↑" : " ↓" : ""}</button><span className={"excel-col-resizer"+(excelCols.resizingKey===c.name?" is-resizing":"")} onMouseDown={e=>excelCols.startResize(c.name,e)} onDoubleClick={e=>excelCols.resetWidth(c.name,e)} title="ลากเพื่อปรับขนาดคอลัมน์ · ดับเบิลคลิกรีเซ็ต"/></th>)}{showActionsCol&&<th className="excel-actions-col">จัดการ</th>}</tr></thead><tbody>{renderedGroups.map(group=><React.Fragment key={group.key}>{groupColumn && <tr className="record-group-row"><th colSpan={displayCols.length + (showSelectionCheckboxes?1:0) + (showActionsCol?1:0)}>{groupLabel(group)} <span className="badge runtime-group-count" title={(group.count??group.rows.length)+" รายการ"} aria-label={(group.count??group.rows.length)+" รายการ"}>{group.count??group.rows.length}</span></th></tr>}{group.visibleRows.map(row=><tr key={row.id} style={rowHighlightStyle(row)} aria-selected={selectedRow===row.id || undefined} className={(rowClickLabel && !quickEditMode ? "clickable-record-row" : "")+(selectedRow===row.id?" selected-record-row":"")} tabIndex={rowClickLabel && !quickEditMode ? 0 : undefined} onClick={e=>{if(quickEditMode)return;if(e.target instanceof Element&&e.target.closest("button,a,input,select,textarea"))return;rowClick(row);}}>{showSelectionCheckboxes&&<td className="bulk-select-cell excel-select-col"><input type="checkbox" aria-label={'เลือกแถว '+row.id} checked={Object.hasOwn(bulkSelection,row.id)} disabled={bulkBusy||!(rights.update&&row.__permissions?.update!==false||rights.delete&&row.__permissions?.delete!==false)||!row.__version||!Object.hasOwn(bulkSelection,row.id)&&Object.keys(bulkSelection).length>=maxBulkSelect} onChange={e=>setBulkSelection(old=>toggleBulkRows(old,[row],e.target.checked,maxBulkSelect))}/></td>}{displayCols.map((c,i)=>renderEditableCell(c,row,i,true))}{showActionsCol&&<td className="excel-actions-col"><TableRowActions entries={tableRowEntries(row)} style={runtimeView?listDisplay.table_action_style:"horizontal"} disabled={busy} rowLabel={String(row.__label??row.id)}/></td>}</tr>)}</React.Fragment>)}</tbody></table>:<UniformTable><thead><tr>{showSelectionCheckboxes&&<th className="bulk-select-cell"><input type="checkbox" aria-label="เลือกทุกแถวในหน้านี้" checked={bulkAll} ref={el=>{if(el)el.indeterminate=!bulkAll&&bulkPageRows.some(r=>Object.hasOwn(bulkSelection,r.id));}} disabled={bulkBusy||rowsLoading||!bulkPageRows.length} onChange={e=>setBulkSelection(old=>toggleBulkRows(old,bulkPageRows,e.target.checked,maxBulkSelect))}/></th>}{displayCols.map(c => <th key={c.name} aria-sort={sort === c.name ? dir === "asc" ? "ascending" : "descending" : "none"}><button className="sort-button" onClick={() => { setDir(sort === c.name && dir === "asc" ? "desc" : "asc"); setSort(c.name);setPage(1); }}>{c.label}{c.is_key ? " · Key" : ""}{c.is_virtual ? " ƒ" : ""}{sort === c.name ? dir === "asc" ? " ↑" : " ↓" : ""}</button></th>)}{(!runtimeView||listDisplay.table_show_edit||listDisplay.table_show_delete||listDisplay.table_show_actions)&&<th>จัดการ</th>}</tr></thead><tbody>{renderedGroups.map(group => <React.Fragment key={group.key}>{groupColumn && <tr className="record-group-row"><th colSpan={displayCols.length + (showSelectionCheckboxes?1:0) + ((!runtimeView||listDisplay.table_show_edit||listDisplay.table_show_delete||listDisplay.table_show_actions)?1:0)}>{groupLabel(group)} <span className="badge runtime-group-count" title={(group.count??group.rows.length)+" รายการ"} aria-label={(group.count??group.rows.length)+" รายการ"}>{group.count??group.rows.length}</span></th></tr>}{group.visibleRows.map(row => <tr key={row.id} style={rowHighlightStyle(row)} aria-selected={selectedRow===row.id || undefined} className={(rowClickLabel && !quickEditMode ? "clickable-record-row" : "")+(selectedRow===row.id?" selected-record-row":"")} tabIndex={rowClickLabel && !quickEditMode ? 0 : undefined} aria-label={rowClickLabel && !quickEditMode ? `${rowClickLabel}แถว ${row.__label ?? row.id}` : undefined} onClick={e=>{if(quickEditMode)return;if(e.target instanceof Element && e.target.closest("button,a,input,select,textarea"))return;rowClick(row);}} onKeyDown={e=>{if(!quickEditMode && e.target===e.currentTarget && rowClickLabel && ["Enter"," "].includes(e.key)){e.preventDefault();rowClick(row);}}}>{showSelectionCheckboxes&&<td className="bulk-select-cell"><input type="checkbox" aria-label={'เลือกแถว '+row.id} checked={Object.hasOwn(bulkSelection,row.id)} disabled={bulkBusy||!(rights.update&&row.__permissions?.update!==false||rights.delete&&row.__permissions?.delete!==false)||!row.__version||!Object.hasOwn(bulkSelection,row.id)&&Object.keys(bulkSelection).length>=maxBulkSelect} onChange={e=>setBulkSelection(old=>toggleBulkRows(old,[row],e.target.checked,maxBulkSelect))}/></td>}{displayCols.map((c, i) => renderEditableCell(c,row,i,false))}{(!runtimeView||listDisplay.table_show_edit||listDisplay.table_show_delete||listDisplay.table_show_actions)&&<td><TableRowActions entries={tableRowEntries(row)} style={listDisplay.table_action_style} disabled={busy} rowLabel={String(row.__label??row.id)}/></td>}</tr>)}</React.Fragment>)}</tbody></UniformTable>}</div>
      {runtimeView && <div style={{"--grid-columns":listDisplay.list_grid_columns,"--grid-mobile-columns":listDisplay.list_grid_mobile_columns,"--grid-gap":listDisplay.list_gap+"px"} as React.CSSProperties} className={`record-list ${runtimeView&&listDisplay.list_style==="grid"?"record-grid":""} ${view === "table" ? "mobile-record-list" : ""}`}>{renderedGroups.map(group => <React.Fragment key={group.key}>{groupColumn && <h2 className="record-group-heading">{groupLabel(group)}<span className="badge runtime-group-count" title={(group.count??group.rows.length)+" รายการ"} aria-label={(group.count??group.rows.length)+" รายการ"}>{group.count??group.rows.length}</span></h2>}{group.visibleRows.map(row => runtimeView?.kind==='list'&&listDisplay.list_card_enabled&&listDisplay.list_card?<article key={row.id} className={'record-card has-custom-card list-style-'+listDisplay.list_style+' '+(selectedRow===row.id?'selected-record-card':'')} style={{borderRadius:listDisplay.list_radius,marginBlock:listDisplay.list_style==='grid'?0:listDisplay.list_gap}}><ListCard layout={listDisplay.list_card!} row={row} columns={sourceCols} options={{...expressionOptions,refTables:refTablesOf(meta.columns),userEmail:previewEmail}} displayField={c=>display(c,row)} actions={rowActions.filter(a=>actionAllowed(a,row)).map(a=>a.name)} busy={busy} onDetail={()=>rowClick(row)} onAction={name=>{const action=rowActions.find(a=>a.name===name);if(action&&actionAllowed(action,row))triggerAction(action,row);}}/></article>:<SwipeableRecordCard key={row.id} enabled={!!runtimeView&&listDisplay.list_swipe_enabled===true} canEdit={!!runtimeView&&rights.update&&row.__permissions?.update!==false} canDelete={!!runtimeView&&rights.delete&&row.__permissions?.delete!==false} busy={busy} onEdit={()=>editRow(row)} onDelete={()=>{setErr("");setDeletion(row.id);}} style={{...(runtimeView ? {"--list-padding":listDisplay.list_padding+"px","--list-min-height":listDisplay.list_min_height+"px","--list-gap":listDisplay.list_gap+"px","--list-radius":listDisplay.list_radius+"px"} as React.CSSProperties : {}),...(rowHighlightStyle(row)||{})}} className={runtimeView ? `record-card ${selectedRow===row.id?"selected-record-card":""} ${compactLabelImage?"has-row-label-image":""} ${listDisplay.image_column === "" ? "list-no-image" : ""} list-style-${listDisplay.list_style} image-shape-${listDisplay.image_shape} image-size-${listDisplay.image_size}` : `record-card ${compactLabelImage?"has-row-label-image":""}`}><button className="record-card-main" aria-label={`${rowClickLabel || "ดูรายละเอียด"} ${row.__label ?? row.id}`} disabled={runtimeView && listDisplay.row_click === "none"} onClick={() => { if (!runtimeView || listDisplay.row_click !== "none") rowClick(row); }}>{(!runtimeView || listDisplay.image_column !== "") && !(compactLabelImage) && <span className="record-avatar">{imageCol && row[imageCol.name] ? display(imageCol, row) : listTitle(row).slice(0, 1)}</span>}<span className="record-text"><strong><DecoratedValue column={listDisplay.title_column==="__auto__"?labelTextColumn(meta.columns):listDisplay.title_column} row={row} config={listDisplay.data_styles[listDisplay.title_column==="__auto__"?labelTextColumn(meta.columns):listDisplay.title_column]} options={{...expressionOptions,userEmail:previewEmail}}><RecordLabel text={listTitle(row)} image={row.__image}/></DecoratedValue></strong><span className="record-summary">{summaryCols.map(c => <span key={c.name}>{listDisplay.show_summary_labels ? `${c.label}: ` : ""}{row.__errors?.[c.name] ? "คำนวณไม่ได้" : display(c,row)}</span>)}</span></span>{(!runtimeView || listDisplay.row_click !== "none") && <Icon name="chevron" width="17" height="17"/>}</button>{rights.update && row.__permissions?.update!==false && (!runtimeView || ["edit", "both"].includes(listDisplay.list_buttons)) && <button className="icon-button record-edit" disabled={busy} aria-label={`แก้ไขรายการ ${row.__label ?? row.id}`} onClick={() => editRow(row)}><Icon name="edit"/></button>}{runtimeView && ["actions", "both"].includes(listDisplay.list_buttons) && actionButtons(row)}</SwipeableRecordCard>)}</React.Fragment>)}</div>}</>}{renderLimit<rows.length&&<div ref={dashboardSentinel} className="dashboard-more-rows" role="status">แสดง {Math.min(renderLimit,rows.length)} จาก {rows.length} รายการ · เลื่อนเพื่อดูเพิ่มเติม</div>}
    </div>{groupColumn&&!nestedMode&&dashboardSearch===undefined&&!Object.keys(groupCounts).length&&<p className="hint">จัดกลุ่มเฉพาะรายการในหน้าที่กำลังดู</p>}</div>{bulkConfig?.toolbar_position==='bottom'&&bulkToolbar}{<div className="data-pagination"><label><span>ต่อหน้า</span> <SearchSelect aria-label="รายการต่อหน้า" value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,25,50,100].map(n=><option key={n} value={n}>{n}</option>)}</SearchSelect></label><span role="status" title={`หน้า ${page} / ${pages} · ทั้งหมด ${total} รายการ`}>หน้า {page} / {pages}<span className="pagination-total"> · {total} รายการ</span></span><div className="row"><button disabled={rowsLoading||page<=1} aria-label="หน้าก่อนหน้า" title="หน้าก่อนหน้า" onClick={()=>setPage(p=>p-1)}><Icon name="chevron" width="16" height="16" style={{transform:"rotate(180deg)"}}/></button><button disabled={rowsLoading||page>=pages} aria-label="หน้าถัดไป" title="หน้าถัดไป" onClick={()=>setPage(p=>p+1)}><Icon name="chevron" width="16" height="16"/></button></div></div>}
    </section>
    </div>
    {bulkEditOpen && bulkEditAvailable && selectedBulkIds.length > 0 && (
      <BulkEditDialog
        table={table}
        tableLabel={meta.label}
        columns={sourceCols}
        selectedIds={selectedBulkIds}
        versions={bulkSelection}
        headers={requestHeaders}
        onClose={() => setBulkEditOpen(false)}
        onSaved={async (summary) => {
          if (summary.success > 0) {
            setSaved(`อัปเดตพร้อมกันสำเร็จ ${summary.success} รายการ`);
            if (summary.failed === 0) setBulkSelection({});
            clearRuntimeCache('data');
            await refreshAfterMutation();
          }
        }}
      />
    )}
    {form && state && <Screen canLeave={canLeave} consolidateHeader={!!runtimeView} className={"runtime-form-actions runtime-form-actions-"+formDisplay.form_save_layout+(onDraftSaved?" runtime-child-screen":"")} title={runtimeView && formView?.label || (form.id ? "แก้ไขข้อมูล" : "เพิ่มข้อมูล")} subtitle={`${meta.label} · ช่องที่มี * จำเป็นต้องกรอก`} busy={busy} onClose={closeForm} footer={<>{!formStep.first&&<button type="button" disabled={busy} onClick={()=>formTabsRef.current?.previous()}>ก่อนหน้า</button>}<RuntimeCloseButton className="danger" disabled={busy} onClose={closeForm}>ยกเลิก</RuntimeCloseButton><button type="button" className="primary view-save-button" aria-label={busy?"กำลังบันทึก":!formStep.last?"ถัดไป":form.id?"บันทึกการแก้ไข":"บันทึกข้อมูล"} aria-busy={busy} disabled={busy||reopenPending||Object.values(gpsPending).some(Boolean)||Object.values(signaturePending).some(Boolean)} onClick={()=>{if(formTabsRef.current?.next()!==false)void save();}}><span className="view-save-label" aria-hidden={busy}><Icon name={formStep.last?"check":"chevron"}/>{!formStep.last?"ถัดไป":form.id ? "บันทึกการแก้ไข" : "บันทึกข้อมูล"}</span>{busy&&<span className="app-loading-spinner view-save-spinner" aria-hidden="true"/>}</button></>}>
      {meta.columns.filter(c=>c.gps_auto&&!c.is_virtual&&state.editable[c.name]&&(!formCols.some(f=>f.name===c.name)||!state.visible[c.name])).map(c=><LocationField key={c.name} hidden id={`gps-${c.name}`} label={c.label} value={form[c.name]} auto newRow={!form.id} editable disabled={busy} onChange={value=>updateFormField(c.name,value)} onStatus={status=>setGpsPending(old=>old[c.name]===status.pending?old:{...old,[c.name]:status.pending})}/>)}
      {busy&&<AppLoading compact/>}
      {reopenPending&&!busy&&<button type="button" onClick={()=>add(true)}>ลองเปิดฟอร์มใหม่อีกครั้ง</button>}
      {saved&&<ViewNotice status="success" floating={!!runtimeView}><Icon name="check"/>{saved}</ViewNotice>}
      {!runtimeView && <p className="hint internal-id-note">รหัสภายใน (id): <strong>{form.id ?? "ระบบสร้างเมื่อบันทึก"}</strong> · ใช้เชื่อม Ref และ List เปลี่ยนค่าไม่ได้</p>}
      <FormTabs key={table+":"+formSession} ref={formTabsRef} tabs={formDisplay.form_tabs_enabled?formDisplay.form_tabs:[]} appearance={formDisplay.form_tabs_style} busy={busy} onStepChange={reportFormStep} validate={keys=>{const error=keys.map(key=>formPartErrors[key]||state.errors[key]||uniqueErrors[key]||state.validation[key]).find(Boolean);if(error){setAttempted(true);setErr(error);return false;}setErr("");return true;}} className={`data-form configured-form form-label-${formDisplay.form_labels}`} style={{gridTemplateColumns:`repeat(${formDisplay.form_columns}, minmax(0, 1fr))`}} items={(()=>{const fields=formCols.filter(c => state.visible[c.name] && (!onDraftSaved || c.name !== parentLink || relatedForm)).map((c, i, visible) => { const error = state.errors[c.name] || uniqueErrors[c.name] || (attempted ? state.validation[c.name] : ""), field = runtimeView ? formDisplay.form_fields[c.name] || {} : {}, section = field.section?.trim(); return {key:c.name,node:<React.Fragment key={c.name}>{section && (i === 0 || section !== formDisplay.form_fields[visible[i - 1].name]?.section?.trim()) && <h3 className="form-section-heading">{section}</h3>}<div className={`field ${c.is_virtual ? "calculated-field" : ""}`} style={runtimeView && field.width === "full" ? { gridColumn: "1 / -1" } : undefined}><label id={(onDraftSaved?`data-part-${table}-${c.name}`:`data-${c.name}`) + "-label"} htmlFor={c.type==="yesno"?undefined:onDraftSaved?`data-part-${table}-${c.name}`:`data-${c.name}`}>{c.label}{state.required[c.name] ? " *" : ""}{!!c.is_virtual && <span className="badge blue">คำนวณอัตโนมัติ</span>}</label>{input(c)}{!c.is_virtual && !state.editable[c.name] && <small className="field-help">{c.ref_table&&!tableAccess(access,c.ref_table).read?"ไม่มีสิทธิ์ดูตารางอ้างอิง กรุณาติดต่อเจ้าของแอปหากต้องการเลือกข้อมูลช่องนี้":"อ่านอย่างเดียว · ใช้ค่าเริ่มต้นหรือเงื่อนไขการแก้ไขของคอลัมน์"}</small>}{field.help && <small className="field-help" id={`data-${c.name}-help`}>{field.help}</small>}{error && <div className="err" id={`data-${c.name}-error`} role="status">{error}</div>}</div></React.Fragment>}; }), related=(meta.related||[]).flatMap(r=>{const node=renderFormRelated(r),key="related:"+r.table+":"+r.column;return node?[{key,node:<div key={key} className="form-related-section" style={{gridColumn:"1 / -1",minWidth:0}}>{node}</div>}]:[];}),items=[...fields,...related];return detailItemOrder(items.map(item=>item.key),formDisplay.form_order).map(key=>items.find(item=>item.key===key)!);})()} />{err && <ViewNotice status="error" floating={!!runtimeView}>{err}</ViewNotice>}{saveConflict&&form?.id&&<button type="button" disabled={busy} onClick={()=>setReloadConflict(true)}><Icon name="refresh"/>โหลดข้อมูลล่าสุดเพื่อแก้ไขใหม่</button>}
    </Screen>}
    {detail && <Screen consolidateHeader={!!runtimeView} title={detailView?.label || "รายละเอียดข้อมูล"} subtitle={<RecordLabel text={String(detail.__label ?? `รายการที่ ${detail.id}`)} image={detail.__image}/>} busy={busy} onClose={closeDetail} actions={runtimeView ? <>{actionButtons(detail,"primary")}{rights.update&&detail.__permissions?.update!==false&&<button className="icon-button" aria-label="แก้ไขข้อมูล" title="แก้ไขข้อมูล" disabled={busy} onClick={() => editRow(detail)}><Icon name="edit"/></button>}{rights.delete&&detail.__permissions?.delete!==false&&<button className="icon-button danger" aria-label="ลบข้อมูล" title="ลบข้อมูล" disabled={busy} onClick={() => { setErr(""); setDeletion(detail.id); }}><Icon name="trash"/></button>}<RuntimeCloseButton className="icon-button" aria-label="ปิดหน้ารายละเอียด" title="ปิดหน้ารายละเอียด" disabled={busy} onClose={()=>{if(busy)return;if(onCloseDetails)onCloseDetails();else closeDetail();}}><Icon name="close"/></RuntimeCloseButton></> : undefined} footer={runtimeView ? undefined : <>{rights.delete&&detail.__permissions?.delete!==false&&<button className="danger" onClick={() => { setErr(""); setDeletion(detail.id); }}><Icon name="trash"/>ลบข้อมูล</button>}{rights.update&&detail.__permissions?.update!==false&&<button className="primary" onClick={() => editRow(detail)}><Icon name="edit"/>แก้ไขข้อมูล</button>}</>}><div className="detail-page" style={detailPageStyle}>{coverSrc && <figure className={`detail-cover detail-cover-fit-${detailDisplay.detail_image_fit}`}><PreviewImage src={coverSrc} alt={coverColumn!.label}/></figure>}{(saved || successMessage) && <ViewNotice status="success" floating={!!runtimeView}><Icon name="check"/>{saved || successMessage}</ViewNotice>}{err && <ViewNotice status="error" floating={!!runtimeView}>{err}</ViewNotice>}{busy && <AppLoading compact/>}{runtimeView && <>{actionButtons(detail,"prominent")}{actionButtons(detail)}</>}<DetailTabs key={table+":"+detail.id} tabs={detailDisplay.detail_tabs_enabled?detailDisplay.detail_tabs:[]} appearance={detailDisplay.detail_tabs_style} className={`detail-fields configured-detail detail-layout-${detailDisplay.detail_layout} detail-image-${detailDisplay.image_size} detail-style-${detailDisplay.detail_style} detail-separator-${detailDisplay.detail_separator} ${detailDisplay.detail_show_labels ? "" : "detail-labels-hidden"}`} style={{ gridTemplateColumns: `repeat(${detailDisplay.detail_columns===2||Object.values(detailDisplay.detail_fields).some(f=>f.width==='half')?2:1}, minmax(0, 1fr))` }} items={(()=>{const fields=renderedDetailCols.map(c => {const isRefList=c.type==="list"&&!!c.ref_table;const baseField=detailDisplay.detail_fields[c.name];const fieldCfg=isRefList?{...baseField,presentation:baseField?.presentation||"vertical",width:baseField?.width||"full"}:baseField;return {key:c.name,node:<DetailField key={detail.id+':'+c.name} name={c.name} label={c.label} field={fieldCfg} showLabels={detailDisplay.detail_show_labels} layout={detailDisplay.detail_layout} columns={detailDisplay.detail_columns} computed={!!c.is_virtual} value={detail[c.name]}>{detail.__errors?.[c.name] ? <span className="err">{detail.__errors[c.name]}</span> : c.type === "latlong"&&parseCoordinates(detail[c.name]) ? <div className="location-detail"><span>{detail[c.name]}</span><LocationMap value={detail[c.name]} label={"แผนที่ "+c.label}/></div> : c.type === "list" && c.ref_table ? (()=>{const listInline=relatedViews.find(v=>v.table_name===c.ref_table&&v.position==="inline"&&!hiddenInline.includes(v.name))||relatedViews.find(v=>v.table_name===c.ref_table&&["table","list"].includes(v.kind));const listQuery=`mode=list&owner=${table}&id=${detail.id}&column=${c.name}${listInline?`&view=${listInline.name}`:""}`;return listInline?<InlineRelated view={listInline} title={c.label} owner={table} id={detail.id} column={c.name} limit={c.list_limit??5} email={previewEmail} dataRevision={dataRevision+relatedRevision} onOpen={onOpenReference} onChange={refreshRelatedChange} onNavigate={(name,id,values)=>{const target=relatedViews.find(v=>v.name===name);if(target&&onNavigate)onNavigate(target,id,values);else location.assign(actionNavigationUrl(name,id,values));}} listQuery={listQuery}/>:<PagedList refreshRevision={dataRevision} title={c.label} table={c.ref_table || undefined} query={listQuery} limit={c.list_limit ?? 5} email={previewEmail} onOpen={onOpenReference}/>;})() : display(c, detail,detailDisplay)}</DetailField>};}),related=(meta.related||[]).flatMap(r=>{const node=renderRelatedDetail(r),key='related:'+r.table+':'+r.column;return node?[{key,node:<DetailField key={detail.id+':'+key} name={key} label={r.label} field={detailDisplay.detail_fields[key]} related>{node}</DetailField>}]:[];}),items=[...fields,...related];return detailItemOrder(items.map(item=>item.key),detailDisplay.detail_order).map(key=>items.find(item=>item.key===key)!);})()} /></div></Screen>}
    {refCreate&&<RuntimeTable key={"ref-create-"+refCreate.name} modalDialog={!runtimeView||modalDialog} table={refCreate.ref_table!} runtimeView={relatedViews.find(v=>v.table_name===refCreate.ref_table&&v.kind==="form"&&v.position==="ref"&&!hiddenInline.includes(v.name))} referenceViews={relatedViews.filter(v=>v.position==="ref")} inlineViews={relatedViews.filter(v=>v.position==="inline"&&!hiddenInline.includes(v.name))} previewEmail={previewEmail} draftValues={{}} onReturn={()=>setRefCreate(null)} onDraftSaved={async values=>{const link=refCreate;let id=createdReference.current?.column===link.name&&createdReference.current.table===link.ref_table?createdReference.current.id:undefined;if(!id){const response=await submitFormWithImages('/api/data/'+link.ref_table+(values.__form_view?'?form_view='+encodeURIComponent(values.__form_view):''),'POST',Object.fromEntries(Object.entries(values).filter(([name])=>!name.startsWith('__')||name==='__children')),requestHeaders,pendingImages,refSubmission.current),result=await response.json();if(!response.ok)throw Error(result.error);id=Number(result.id);if(!Number.isSafeInteger(id)||id<1)throw Error('บันทึกแล้ว แต่ไม่ได้รับรหัสแถวอ้างอิงที่ถูกต้อง');createdReference.current={column:link.name,table:link.ref_table!,id};}clearRuntimeCache('data');try{const [fresh,response]=await Promise.all([fetchExpressionTables(false,form?.id?[Number(form.id)]:[],formRefQuery(formFilterValues)),fetch('/api/data/'+link.ref_table+'?id='+id,{headers:requestHeaders,cache:'no-store'})]);const savedRows=await response.json();if(!response.ok)throw Error(savedRows.error);const savedRow=savedRows.find((row:any)=>Number(row.id)===id);if(!savedRow)throw Error('ไม่สามารถอ่านข้อมูลใหม่ได้ กรุณาตรวจสิทธิ์แถวของตารางอ้างอิง');setRefs(old=>{const next={...old};for(const column of meta?.columns||[]){if(column.type==='ref'&&column.ref_table===link.ref_table)next[column.name]=[...(old[column.name]||[]).filter(row=>Number(row.id)!==id),savedRow];}return next;});setExpressionTables(fresh);const context={...expressionOptions,tables:withDraftExpressionRows(fresh,draftExpressionScope)};setForm(old=>{if(!old||!meta)return old;const now=new Date(),next={...old,[link.name]:String(id)},reset=applyFormEditResets(meta.columns,initialForm?JSON.parse(initialForm):old,old,next,now,previewEmail,context);return resetDependentRefChoices(meta.columns,reset.row,link.name,now,previewEmail,context);});setFormTime(new Date());setRefCreate(null);createdReference.current=null;onDataChange?.();}catch(e){throw Error('เพิ่มข้อมูลอ้างอิงแล้ว แต่โหลดตัวเลือกไม่สำเร็จ กดบันทึกเพื่อลองโหลดใหม่โดยไม่เพิ่มข้อมูลซ้ำ: '+(e as Error).message);}}}/>}
    {childAdd&&<RuntimeTable key={childAdd.table+':'+childAdd.id} modalDialog={!runtimeView||modalDialog} table={childAdd.table} runtimeView={tableFormView(relatedViews,childAdd.table,hiddenInline)||{name:'related_add',label:'เพิ่มข้อมูล',table_name:childAdd.table,kind:'form',position:'ref',pos:0,columns:[],sort_column:'id',sort_dir:'asc',display:{}}} referenceViews={relatedViews.filter(v=>v.position==='ref')} inlineViews={relatedViews.filter(v=>v.position==='inline'&&!hiddenInline.includes(v.name))} draftValues={{[childAdd.column]:childAdd.id}} parentLink={childAdd.column} relatedForm onReturn={()=>setChildAdd(null)} onDraftSaved={async values=>{const body=childAdd.part?{__children:[{table:childAdd.table,column:childAdd.column,records:[{key:createUuid(),values}]}]}:{...values,[childAdd.column]:childAdd.id};const response=await submitFormWithImages('/api/data/'+(childAdd.part?table+'?id='+childAdd.id:childAdd.table+(values.__form_view?'?form_view='+encodeURIComponent(values.__form_view):'')),childAdd.part?'PUT':'POST',body,requestHeaders,pendingImages),result=await response.json();if(!response.ok)throw Error(result.error);clearRuntimeCache('data');await refreshRelatedChange('เพิ่มรายการลูกแล้ว');setChildAdd(null);}}/>}
    {modalAction && meta && <ActionInputModal table={table} action={modalAction.action} row={modalAction.row} columns={meta.columns} expressionOptions={expressionOptions} email={previewEmail} busy={busy} error={err} onCancel={()=>{setModalAction(null);setErr("");}} onSubmit={vals=>performAction(modalAction.action,modalAction.row,vals)}/>}
    {pendingAction && (()=>{const ac=actionAppearance(pendingAction.action.appearance,pendingAction.action.kind).color;const light=ac?contrastRatio(ac,"#172033")>contrastRatio(ac,"#ffffff"):false;return <ConfirmDialog titleId="execute-action" busy={busy} onCancel={()=>{setPendingAction(null);setErr("");}}><h2 id="execute-action">{pendingAction.action.label}</h2><p>{pendingAction.confirmText || pendingAction.action.confirmation || (pendingAction.action.kind==="grouped"?"ยืนยันทำทุกขั้นตอนในชุดนี้? ชุดอาจมีการลบข้อมูลตามที่ตั้งค่าไว้":"ยืนยันลบแถวนี้? การลบย้อนกลับไม่ได้")}</p>{err&&<p className="err" role="alert">{err}</p>}<div className="row"><button className={!ac?(pendingAction.action.kind==="delete"?"danger":"primary"):undefined} style={ac?{background:ac,borderColor:ac,color:light?"#172033":"#fff"}:undefined} disabled={busy} onClick={()=>performAction(pendingAction.action,pendingAction.row)}>ยืนยันทำรายการ</button><button autoFocus disabled={busy} onClick={()=>{setPendingAction(null);setErr("");}}>ยกเลิก</button></div></ConfirmDialog>;})()}
    {clearOpen&&<ConfirmDialog titleId="clear-table-title" busy={busy} onCancel={()=>setClearOpen(false)}><div className="clear-table-confirm"><h2 id="clear-table-title"><Icon name="trash"/>ยืนยันเคลียร์ข้อมูลทั้งหมด</h2><p>ลบข้อมูลทุกแถวในตาราง “{meta.label}” รวมรายการที่ไม่ได้แสดงจากการค้นหาและตัวกรอง พร้อมรีเซ็ต ID ให้ข้อมูลใหม่เริ่มที่ 1 การลบย้อนกลับไม่ได้</p><p>รายการลูกที่เปิด “ลบลูกตามแม่” หรือ Is a part of จะถูกลบตามด้วย ส่วน Ref ที่ไม่ได้เปิดยังป้องกันการลบ หากลบไม่สำเร็จจะย้อนกลับทั้งหมด</p><p>กรุณาสำรอง data.db ก่อนดำเนินการ</p><div className="field"><label htmlFor="clear-table-confirmation">พิมพ์ “เคลียร์ข้อมูลทั้งหมด” เพื่อยืนยัน</label><input id="clear-table-confirmation" autoComplete="off" disabled={busy} value={clearConfirmation} onChange={e=>setClearConfirmation(e.target.value)}/></div>{clearError&&<p className="err" role="alert">{clearError}</p>}<div className="row"><button className="clear-data-button" disabled={busy||clearConfirmation!=="เคลียร์ข้อมูลทั้งหมด"} onClick={clearAll}>{busy?"กำลังเคลียร์ข้อมูล…":"ยืนยันเคลียร์ข้อมูลทั้งหมด"}</button><button autoFocus disabled={busy} onClick={()=>setClearOpen(false)}>ยกเลิก</button></div></div></ConfirmDialog>}
    {deletion !== null && <ConfirmDialog titleId="delete-row-title" busy={busy} onCancel={() => setDeletion(null)}><h2 id="delete-row-title">ยืนยันลบข้อมูลแถวที่ {deletion}</h2><p>ข้อมูลแถวนี้จะถูกลบ ย้อนกลับไม่ได้{allTables.some(t=>t.columns.some(c=>(c.is_part_of||c.ref_delete_cascade)&&c.type==="ref"&&!c.is_virtual&&c.ref_table===table))?" · รายการลูกที่กำหนดให้ลบตามแถวนี้จะถูกลบด้วย":""}</p>{err && <p className="err" role="alert">{err}</p>}<div className="row"><button className="danger" disabled={busy} onClick={remove}>ยืนยันการลบ</button><button autoFocus disabled={busy} onClick={() => setDeletion(null)}>ยกเลิกการลบ</button></div></ConfirmDialog>}
    {reloadConflict&&<ConfirmDialog titleId="reload-conflict-title" busy={busy} onCancel={()=>setReloadConflict(false)}><h2 id="reload-conflict-title">โหลดข้อมูลล่าสุด</h2><p>ค่าที่กรอกและรายการลูกที่ยังไม่บันทึกจะถูกแทนที่ด้วยข้อมูลล่าสุด กรุณาคัดลอกค่าที่ต้องการเก็บก่อนโหลดใหม่</p><div className="row"><button autoFocus disabled={busy} onClick={()=>setReloadConflict(false)}>กลับไปดูค่าที่กรอก</button><button className="primary" disabled={busy} onClick={async()=>{setBusy(true);try{const r=await fetch('/api/data/'+table+'?id='+form!.id,{headers:requestHeaders}),rows=await r.json();if(!r.ok||!rows.length)throw Error(rows.error||'ไม่พบรายการล่าสุด อาจถูกลบหรือไม่มีสิทธิ์ดูแล้ว');await editRow(rows[0]);setReloadConflict(false);}catch(e){setErr((e as Error).message);setReloadConflict(false);}finally{setBusy(false);}}}>ยืนยันโหลดข้อมูลล่าสุด</button></div></ConfirmDialog>}
    {discard && <ConfirmDialog titleId="discard-row-title" busy={false} onCancel={() => {pendingNavigation.current=null;setDiscard(false);}}><h2 id="discard-row-title">ยังไม่ได้บันทึกข้อมูล</h2><p>ต้องการกลับไปกรอกต่อ หรือปิดโดยไม่บันทึก?</p><div className="row"><button className="primary" autoFocus onClick={() => {pendingNavigation.current=null;setDiscard(false);}}>กลับไปกรอกต่อ</button><button onClick={() => { setDiscard(false);const proceed=pendingNavigation.current;pendingNavigation.current=null;if(proceed){leaving.current=true;proceed();return;}if((onDraftSaved||runtimeView?.kind==="form"&&!editOrigin.current)&&onReturn){leaving.current=true;onReturn();return;} setForm(null); setErr(""); if (editOrigin.current) { setDetail(editOrigin.current); editOrigin.current = null; } else if (runtimeView?.kind === "form") onReturn?.(); }}>ปิดโดยไม่บันทึก</button></div></ConfirmDialog>}
  </div>;
}


// Nested child editors inherit their parent's local images until the owning
// save request succeeds. StrictMode cleanup must not dispose a remounted store.
export default function RuntimeTable(props:React.ComponentProps<typeof RuntimeTableContent>):React.JSX.Element {
  const existing=useContext(PendingImagesContext),owned=useRef<ReturnType<typeof createPendingImages>|null>(null),mounted=useRef(false);
  if(!existing&&!owned.current)owned.current=createPendingImages();
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;queueMicrotask(()=>{if(!mounted.current)owned.current?.dispose();});};},[]);
  const content=<RuntimeTableContent {...props}/>;
  return existing?content:<PendingImagesContext.Provider value={owned.current}>{content}</PendingImagesContext.Provider>;
}
