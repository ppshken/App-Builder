"use client";
import {useState} from 'react';
import type {Column} from '@/lib/columns';
import {AUTO_NUMBER_DEFAULTS,autoNumberText,normalizeAutoNumber,previewAutoNumberPrefix,type AutoNumberConfig} from '@/lib/auto-number';
import FormulaEditor from './FormulaEditor';
import ExpressionAssistant from './ExpressionAssistant';

export default function AutoNumberSettings({column,columns=[],tables=[],onChange,busy,prefix}:{
  column:Column;
  columns?:Column[];
  tables?:{name:string;label:string;columns?:Column[]}[];
  onChange:(patch:Partial<Column>)=>void;
  busy:boolean;
  prefix:string;
}){
  const [assistantOpen,setAssistantOpen]=useState(false);
  const config=column.auto_number;
  const mode=config?.prefix_mode==='formula'?'formula':'text';
  let error='',example='';
  try{
    const normalized=normalizeAutoNumber(config,column);
    if(normalized){
      let resolved=normalized.prefix;
      if(normalized.prefix_mode==='formula'&&normalized.prefix_expr?.trim()){
        try{resolved=previewAutoNumberPrefix(normalized);}catch{resolved='<ผลลัพธ์จากสูตร>';}
      }
      example=autoNumberText(normalized,normalized.start,resolved);
    }
  }catch(e){error=(e as Error).message;}

  const patch=(value:Partial<AutoNumberConfig>)=>onChange({auto_number:{...AUTO_NUMBER_DEFAULTS,...config,...value}});
  const baseTag=(config?.prefix||'DOC-').replace(/"/g,'\\"');
  const applyPreset=(dateFmt:'YYYYMMDD'|'YYYYMM'|'YYYY')=>{
    const sep=baseTag.endsWith('-')||baseTag.endsWith('/')||!baseTag?'':'-';
    patch({prefix_mode:'formula',prefix_expr:`CONCATENATE("${baseTag}${sep}", TEXT(TODAY(), "${dateFmt}"), "-")`});
  };

  return <section className="settings-section auto-number-settings" aria-label="ตั้งค่าเลขรันอัตโนมัติ">
    <label className="toggle-setting"><span>เลขรันอัตโนมัติ<small>ระบบสร้างเลขไม่ซ้ำตอนบันทึก และคงเลขเดิมเมื่อแก้ไขรายการ</small></span><input className="switch" type="checkbox" aria-label="เลขรันอัตโนมัติ" disabled={busy} checked={!!config} onChange={e=>onChange(e.target.checked?{auto_number:{...AUTO_NUMBER_DEFAULTS},is_editable:false,is_unique:true,default_expr:'',reset_on_edit:false,reset_columns:[],scan_enabled:false,editable_if:''}:{auto_number:null,is_editable:true})}/></label>
    {config&&<>
      <div className="field">
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap',marginBottom:4}}>
          <label htmlFor={prefix+'-auto-prefix'} style={{margin:0}}>ข้อความนำหน้า</label>
          <div className="detail-border-sides-pills" role="group" aria-label="โหมดข้อความนำหน้า">
            <button type="button" disabled={busy} aria-pressed={mode==='text'} onClick={()=>patch({prefix_mode:'text'})}>ข้อความคงที่</button>
            <button type="button" disabled={busy} aria-pressed={mode==='formula'} onClick={()=>patch({prefix_mode:'formula',prefix_expr:config.prefix_expr?.trim()||`CONCATENATE("${baseTag}", TEXT(TODAY(), "YYYYMMDD"), "-")`})}>สูตรคำนวณ</button>
          </div>
        </div>
        {mode==='text'?(
          <input id={prefix+'-auto-prefix'} disabled={busy} maxLength={40} value={config.prefix} placeholder="เช่น INSPT-" onChange={e=>patch({prefix:e.target.value})}/>
        ):(
          <>
            <div className="formula-input">
              <FormulaEditor id={prefix+'-auto-prefix'} columns={columns} tables={tables} compact rows={2} disabled={busy} value={config.prefix_expr||''} placeholder='CONCATENATE("INSPT-", TEXT(TODAY(), "YYYYMMDD"), "-")' onChange={e=>patch({prefix_expr:e.target.value})} spellCheck={false}/>
              <button type="button" className="formula-trigger" disabled={busy} aria-label="เขียนสูตรข้อความนำหน้า" onClick={()=>setAssistantOpen(true)}>ƒ</button>
            </div>
            <div className="detail-border-sides-pills" style={{marginTop:6}} aria-label="สูตรสำเร็จรูปตามวันที่">
              <button type="button" disabled={busy} onClick={()=>applyPreset('YYYYMMDD')}>รายวัน (YYYYMMDD)</button>
              <button type="button" disabled={busy} onClick={()=>applyPreset('YYYYMM')}>รายเดือน (YYYYMM)</button>
              <button type="button" disabled={busy} onClick={()=>applyPreset('YYYY')}>รายปี (YYYY)</button>
            </div>
            <small className="hint" style={{display:'block',marginTop:4}}>เมื่อผลลัพธ์ข้อความนำหน้าเปลี่ยน (เช่น ขึ้นวันใหม่/เดือนใหม่/ปีใหม่) ระบบจะเริ่มนับจากเลขเริ่มต้นใหม่อัตโนมัติ</small>
          </>
        )}
      </div>
      <div className="field"><label htmlFor={prefix+'-auto-suffix'}>ข้อความต่อท้าย</label><input id={prefix+'-auto-suffix'} disabled={busy} maxLength={40} value={config.suffix} placeholder="ไม่จำเป็น" onChange={e=>patch({suffix:e.target.value})}/></div>
      <div className="designer-control-pair"><label htmlFor={prefix+'-auto-digits'}>จำนวนหลักขั้นต่ำ<input id={prefix+'-auto-digits'} type="number" min={1} max={16} step={1} disabled={busy} value={Number.isFinite(config.digits)?config.digits:''} onChange={e=>patch({digits:e.target.value===''?NaN:Number(e.target.value)})}/></label><label htmlFor={prefix+'-auto-start'}>เลขเริ่มต้น<input id={prefix+'-auto-start'} type="number" min={1} max={Number.MAX_SAFE_INTEGER-1} step={1} disabled={busy} value={Number.isFinite(config.start)?config.start:''} onChange={e=>patch({start:e.target.value===''?NaN:Number(e.target.value)})}/></label></div>
      {error?<p className="err" role="status">{error}</p>:<p className="hint">ตัวอย่างรูปแบบ: <strong>{example}</strong></p>}
      <p className="hint">ตัวอย่างไม่ใช่เลขที่จองไว้ · นับแยกตามข้อความนำหน้าและต่อท้าย · จำนวนหลักจะเพิ่มได้โดยไม่ตัดเลข · ไม่เติมย้อนหลังให้ข้อมูลเดิม</p>
    </>}
    {assistantOpen&&config&&<ExpressionAssistant column={{...column,default_expr:config.prefix_expr||''}} columns={columns} tables={tables} field="default_expr" contextLabel="สูตรข้อความนำหน้าเลขรันอัตโนมัติ" applyLabel="ใช้สูตรนี้" onClose={()=>setAssistantOpen(false)} onApply={value=>{patch({prefix_mode:'formula',prefix_expr:value});setAssistantOpen(false);}}/>}
  </section>;
}
