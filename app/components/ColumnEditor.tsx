"use client";
import "./column-editor.css";
import DecimalPlacesEditor from './DecimalPlacesEditor';
import {booleanLabels} from '@/lib/boolean-labels';

import AutoNumberSettings from "./AutoNumberSettings";
import FormulaEditor from "@/app/components/FormulaEditor";
import SearchSelect from "@/app/components/SearchSelect";
import { useState } from "react";
import { Column, FORMULA_LABELS, FormulaField, formulaErrors, UNIQUE_TYPES } from "@/lib/columns";
import ExpressionAssistant from "./ExpressionAssistant";
import Icon from "./Icon";
import Link from "next/link";
export const TYPES = [["user","ผู้ใช้ (User)"],["price","ราคา (Price · THB)"],["percent","เปอร์เซ็นต์ (Percent)"],["rating","คะแนนดาว (Rating · 0–5)"],["time", "เวลา (Time)"], ["phone", "เบอร์โทร (Phone)"], ["email", "อีเมล (Email)"], ["url", "ลิงก์ (URL)"], ["duration", "ระยะเวลา (Duration)"], ["color", "สี (Color)"], ["signature", "ลายเซ็น (Signature)"], ["file", "ไฟล์ (File)"], ["text", "ข้อความ (Text)"], ["longtext", "ข้อความยาว (Longtext)"], ["number", "ตัวเลข (Number)"], ["decimal", "ทศนิยม (Decimal)"], ["date", "วันที่ (Date)"], ["datetime", "วัน–เวลา (DateTime)"], ["image", "รูปภาพ (Image)"], ["latlong", "พิกัด (LatLong)"], ["yesno", "ใช่/ไม่ใช่ (Yes/No)"], ["enum", "เลือกจากรายการ (Enum)"], ["enumlist", "เลือกได้หลายรายการ (EnumList)"], ["list", "รายการ (List)"], ["ref", "อ้างอิงตารางอื่น (Ref)"]];
export const typeName = (type: string) => TYPES.find(([name]) => name === type)?.[1] || type;
export const typeSymbol = (type: string) => ({ user:"ผู้ใช้",price:"฿",percent:"%",rating:"★",time:"เวลา",phone:"โทร",email:"@",url:"ลิงก์",duration:"ช่วงเวลา",color:"สี",signature:"เซ็น",file:"ไฟล์",text: "Ab", longtext: "¶", number: "123", decimal: "1.2", date: "วัน", datetime: "เวลา", image: "รูป", latlong: "พิกัด", yesno: "✓", enum: "≡", enumlist: "☑", list: "≡", ref: "↗" }[type] || "Ab");
export default function ColumnEditor({ column: c, onChange, columns, tables, prefix, existing = false, busy = false, hideKey = false, onCheckDuplicates,onChangeFormulaType }: {
  onChangeFormulaType?:(patch:Partial<Column>,source:string)=>void|Promise<void>; column: Column; onChange: (patch: Partial<Column>) => void; columns: Column[];
  tables: { name: string; label: string; columns?: Column[] }[]; prefix: string; existing?: boolean; busy?: boolean; hideKey?:boolean; onCheckDuplicates?:()=>void;
}) {
  const [imagePathAssistant,setImagePathAssistant]=useState(false);
  const [assistant, setAssistant] = useState<FormulaField | null>(null);
  const errors = formulaErrors(columns, Object.fromEntries(tables.filter(t => t.columns).map(t => [t.name, t.columns!]))), id = (field: string) => `${prefix}-${field}`;
  const formula = (field: FormulaField) => <div className="formula-setting" key={field}>
    <div className="setting-label"><label htmlFor={id(field)}>{FORMULA_LABELS[field]}</label><small>{field === "default_expr" ? "เติมให้ครั้งแรกเมื่อเพิ่มข้อมูล" : field === "show_if" ? "ให้ช่องนี้แสดงเมื่อเงื่อนไขเป็นจริง" : field === "editable_if" ? 'แก้ไขได้เมื่อเงื่อนไขเป็นจริง เช่น [status] <> "อนุมัติแล้ว"' : field === "required_if" ? "บังคับกรอกตามเงื่อนไข" : field === "valid_if" ? ["enum","enumlist"].includes(c.type) ? c.type==="enum" ? "ไม่จำเป็น · ใช้รายการตัวเลือกหรือตารางอ้างอิงที่ตั้งไว้ หรือพิมพ์ค่าเองเมื่อไม่กำหนดรายการ ใส่สูตรเมื่ออยากกรองตัวเลือก" : "ไม่จำเป็นเมื่อมีรายการตัวเลือกหรือตารางอ้างอิง ใส่สูตรเมื่ออยากกรองตัวเลือก" : "ตรวจค่าก่อนบันทึก" : "คำนวณจากช่องอื่นโดยอัตโนมัติ"}</small></div>
    <div className="formula-input"><FormulaEditor columns={columns} tables={tables} compact rows={2} id={id(field)} disabled={busy} value={c[field] || ""} placeholder={field === "virtual_expr" ? "กำหนดสูตรคำนวณ" : "ยังไม่ได้กำหนด"} aria-invalid={!!errors[`${c.name}.${field}`]} onChange={e => onChange({ [field]: e.target.value })} spellCheck={false}/><button className="formula-trigger" disabled={busy} aria-label={`เขียนสูตร ${FORMULA_LABELS[field]}`} onClick={() => setAssistant(field)}>ƒ</button></div>
    {errors[`${c.name}.${field}`] && <div className="err" role="status">{errors[`${c.name}.${field}`]}</div>}
  </div>;
  const sectionId = (name: string) => id('section-' + name);
  const sections = [['general','ข้อมูลทั่วไป'],['identity',hideKey?'Label':'Key และ Label'],['value','ค่าและสูตร'],['rules','เงื่อนไขฟอร์ม']];
  return <div className="column-editor-settings">
    <nav className="column-editor-nav" aria-label="ไปยังส่วนตั้งค่าคอลัมน์">
      {sections.map(([name,label]) => <button type="button" key={name} onClick={()=>{
        const section=document.getElementById(sectionId(name));
        section?.focus({preventScroll:true});
        section?.scrollIntoView({block:'start'});
      }}>{label}</button>)}
    </nav>
    <section id={sectionId('general')} tabIndex={-1} className="settings-section column-editor-card">
      <h3>ข้อมูลทั่วไป</h3>
      <div className="column-editor-basics">
      <div className="field"><label htmlFor={id("name")}>ชื่อในระบบ</label><input id={id("name")} disabled={existing || busy} value={c.name} onChange={e => onChange({ name: e.target.value })}/><small className="hint">ใช้ชื่อนี้อ้างในสูตร เช่น [{c.name || "qty"}] ขึ้นต้นด้วยอังกฤษพิมพ์เล็ก ตามด้วยตัวเลขหรือ _</small></div>
      <div className="field"><label htmlFor={id("label")}>ชื่อที่แสดง</label><input id={id("label")} disabled={busy} value={c.label} onChange={e => onChange({ label: e.target.value })} /></div>
      <div className="field column-editor-type"><label htmlFor={id("type")}>ชนิดข้อมูล{c.is_virtual ? "ของผลคำนวณ" : ""}</label><SearchSelect id={id("type")} value={c.type} disabled={busy || existing && !c.is_virtual} onChange={e => onChange({ type: e.target.value, ...((["yesno","decimal","price","percent"].includes(c.type)||["yesno","decimal","price","percent"].includes(e.target.value))?{options:""}:{}), auto_number:e.target.value==="text"?c.auto_number:null, scan_enabled:["text","ref"].includes(e.target.value)?c.scan_enabled:false,gps_auto:false, max_length:["text","longtext"].includes(e.target.value)?c.max_length??0:0, ...(!UNIQUE_TYPES.includes(e.target.value)?{is_unique:false}:{}), ...(!["text", "longtext", "number", "decimal", "enum"].includes(e.target.value) ? { is_key: false } : {}), ...(["enumlist", "list", "ref"].includes(e.target.value) ? { is_label: false } : {}) })}>{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SearchSelect>{["user","price","percent","rating","time","phone","email","url"].includes(c.type)&&<small className="field-help">{({user:"เลือกผู้ใช้ที่เปิดใช้งานและมีสิทธิ์เข้าแอป · เก็บ ID ผู้ใช้",price:"แสดงเงินบาท ค่าตั้งต้นทศนิยม 2 ตำแหน่ง · ไม่ปัดค่าที่จัดเก็บ",percent:"กรอก 25 คือ 25% · เก็บค่า 0.25 สำหรับสูตร · ช่วง 0–100%",rating:"เลือกดาวจำนวนเต็ม 0–5 · ค่าว่างต่างจาก 0 ดาว",time:"เวลาอย่างเดียว 00:00:00–23:59:59 · ไม่ใช่ระยะเวลา",phone:"เก็บเป็นข้อความ รักษาเลข 0 นำหน้า · รองรับ + รหัสประเทศและตัดช่องว่าง/ขีดออกเมื่อบันทึก",email:"ตรวจรูปแบบ name@example.com · กดเปิดแอพอีเมลได้",url:"รับเฉพาะ http:// หรือ https:// · กดเปิดเว็บไซต์ได้"} as Record<string,string>)[c.type]}</small>}{existing && <small className="hint">{c.is_virtual ? "เลือกเปลี่ยนชนิดผลคำนวณได้ด้านบน แล้วกดบันทึกการแก้ไข · ใช้ตัวช่วยสูตรเพื่อตรวจชนิดผลลัพธ์" : "เปลี่ยนชนิดในส่วนเปลี่ยนชื่อในระบบหรือลบคอลัมน์ด้านล่าง เพื่อตรวจค่าก่อนเปลี่ยนจริง"}</small>}</div>
      </div>
      {c.type==="text"&&!c.is_virtual&&<AutoNumberSettings column={c} columns={columns} tables={tables} onChange={onChange} busy={busy} prefix={prefix}/>}
      {["text","longtext"].includes(c.type) && <div className="field"><label htmlFor={id("max-length")}>จำนวนตัวอักษรสูงสุด</label><input id={id("max-length")} type="number" min={0} max={1000000} step={1} disabled={busy} value={c.max_length || ""} placeholder="ไม่จำกัด" onChange={e=>onChange({max_length:e.target.value === "" ? 0 : Number(e.target.value)})}/><small className="hint">เว้นว่างหรือใส่ 0 เพื่อไม่จำกัด นับรวมช่องว่างและการขึ้นบรรทัดใหม่ ไม่ตัดข้อความเดิมอัตโนมัติ</small></div>}
      {["enum", "enumlist"].includes(c.type) && <div className="field"><label htmlFor={id("options")}>ตัวเลือก คั่นด้วย ,</label><input id={id("options")} disabled={busy} value={c.options || ""} placeholder="เช่น รอดำเนินการ,เสร็จแล้ว" onChange={e => onChange({ options: e.target.value })}/><small className="hint">{c.type === "enumlist" ? "เลือกได้หลายค่าในช่องเดียว หากอ้างอิงตารางหรือใช้สูตร Valid_If ดึงตัวเลือก สามารถเว้นช่องนี้ว่างได้" : "เลือกได้หนึ่งค่า · เว้นตัวเลือก ตารางอ้างอิง และ Valid_If ได้ หากไม่กำหนดรายการจะพิมพ์ค่าเองได้"}</small></div>}
      {["ref","list","enum","enumlist"].includes(c.type) && (()=>{
        const refTarget = c.ref_table ? tables.find(t => t.name === c.ref_table) : undefined;
        const refKeyCol = refTarget?.columns?.find(col => col.is_key && !col.is_virtual);
        const refMatchVal = c.type === "ref" && c.options === "key" && refKeyCol ? "key" : "id";
        return <>
          <div className="field"><label htmlFor={id("ref")}>ตารางอ้างอิง</label><SearchSelect id={id("ref")} disabled={(existing && c.type === "ref") || busy} value={c.ref_table || ""} onChange={e => onChange({ ref_table: e.target.value, ...(c.type === "ref" ? { options: "" } : {}) })}><option value="">{c.type === "ref" ? "เลือกตาราง" : "ไม่อ้างอิงตาราง"}</option>{tables.map(t => <option key={t.name} value={t.name}>{t.label}</option>)}</SearchSelect></div>
          {c.type === "ref" && c.ref_table && (refKeyCol ? (
            <div className="field">
              <label htmlFor={id("ref-match")}>อ้างอิงข้อมูลด้วย</label>
              <SearchSelect id={id("ref-match")} disabled={busy} value={refMatchVal} onChange={e => onChange({ options: e.target.value === "key" ? "key" : "" })}>
                <option value="id">id ของแถวปลายทาง (ตั้งต้น)</option>
                <option value="key">Key ของตารางปลายทาง · {refKeyCol.label} ({refKeyCol.name})</option>
              </SearchSelect>
              <small className="hint">ตารางปลายทางมีคอลัมน์ Key ตั้งค่าไว้ สามารถเลือกจับคู่ด้วย Key หรือใช้ id ของแถวปลายทางได้</small>
            </div>
          ) : (
            <small className="hint" style={{ display: "block", marginTop: -4, marginBottom: 6 }}>ตารางปลายทางยังไม่ได้ตั้ง Key · อ้างอิงด้วย id ของแถวปลายทาง (ตั้งต้น)</small>
          ))}
        </>;
      })()}
      {["enum","enumlist","ref"].includes(c.type)&&!c.is_virtual&&<>
        <div className="field">
          <label>Input mode · รูปแบบการเลือก</label>
          <div className="input-mode-picker" role="radiogroup" aria-label="รูปแบบการเลือก Input mode">
            <button type="button" role="radio" aria-checked={(c.input_mode||"dropdown")==="dropdown"} className={"input-mode-card"+((c.input_mode||"dropdown")==="dropdown"?" is-active":"")} disabled={busy} onClick={()=>onChange({input_mode:"dropdown"})}>
              <span className="input-mode-preview" aria-hidden="true">
                <svg viewBox="0 0 88 44" width="88" height="44" fill="none">
                  <rect x="4" y="6" width="80" height="14" rx="4" stroke="currentColor" strokeWidth="1.5" opacity="0.75"/>
                  <rect x="10" y="11" width="38" height="4" rx="2" fill="currentColor" opacity="0.55"/>
                  <path d="M72 11.5L75 14.5L78 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  <rect x="4" y="23" width="80" height="16" rx="4" stroke="currentColor" strokeWidth="1.2" opacity="0.35"/>
                  <rect x="10" y="27" width="32" height="3" rx="1.5" fill="currentColor" opacity="0.4"/>
                  <rect x="10" y="33" width="46" height="3" rx="1.5" fill="currentColor" opacity="0.25"/>
                </svg>
              </span>
              <strong>Dropdown</strong>
              <small>รายการเลือกแบบดรอปดาวน์</small>
            </button>
            <button type="button" role="radio" aria-checked={c.input_mode==="button"} className={"input-mode-card"+(c.input_mode==="button"?" is-active":"")} disabled={busy} onClick={()=>onChange({input_mode:"button"})}>
              <span className="input-mode-preview" aria-hidden="true">
                <svg viewBox="0 0 88 44" width="88" height="44" fill="none">
                  <rect x="4" y="13" width="24" height="18" rx="5" fill="currentColor" opacity="0.88"/>
                  <rect x="10" y="20" width="12" height="4" rx="2" fill="var(--panel, #fff)"/>
                  <rect x="32" y="13" width="24" height="18" rx="5" stroke="currentColor" strokeWidth="1.5" opacity="0.55"/>
                  <rect x="38" y="20" width="12" height="4" rx="2" fill="currentColor" opacity="0.45"/>
                  <rect x="60" y="13" width="24" height="18" rx="5" stroke="currentColor" strokeWidth="1.5" opacity="0.55"/>
                  <rect x="66" y="20" width="12" height="4" rx="2" fill="currentColor" opacity="0.45"/>
                </svg>
              </span>
              <strong>Button</strong>
              <small>ปุ่มกดเลือกได้ทันที</small>
            </button>
            <button type="button" role="radio" aria-checked={c.input_mode==="chips"} className={"input-mode-card"+(c.input_mode==="chips"?" is-active":"")} disabled={busy} onClick={()=>onChange({input_mode:"chips"})}>
              <span className="input-mode-preview" aria-hidden="true">
                <svg viewBox="0 0 88 44" width="88" height="44" fill="none">
                  <rect x="4" y="8" width="28" height="12" rx="6" fill="currentColor" opacity="0.88"/>
                  <rect x="10" y="12.5" width="16" height="3" rx="1.5" fill="var(--panel, #fff)"/>
                  <rect x="36" y="8" width="22" height="12" rx="6" stroke="currentColor" strokeWidth="1.4" opacity="0.55"/>
                  <rect x="42" y="12.5" width="10" height="3" rx="1.5" fill="currentColor" opacity="0.45"/>
                  <rect x="4" y="24" width="32" height="12" rx="6" stroke="currentColor" strokeWidth="1.4" opacity="0.55"/>
                  <rect x="10" y="28.5" width="20" height="3" rx="1.5" fill="currentColor" opacity="0.45"/>
                  <rect x="40" y="24" width="14" height="12" rx="6" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2 2" opacity="0.7"/>
                  <path d="M47 27.5V32.5M44.5 30H49.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.8"/>
                </svg>
              </span>
              <strong>Chips</strong>
              <small>ชิปเรียงชิดซ้าย มีปุ่ม +</small>
            </button>
            <button type="button" role="radio" aria-checked={c.input_mode==="segmented"} className={"input-mode-card"+(c.input_mode==="segmented"?" is-active":"")} disabled={busy} onClick={()=>onChange({input_mode:"segmented"})}>
              <span className="input-mode-preview" aria-hidden="true">
                <svg viewBox="0 0 88 44" width="88" height="44" fill="none">
                  <rect x="4" y="12" width="80" height="20" rx="7" stroke="currentColor" strokeWidth="1.4" opacity="0.4"/>
                  <rect x="6" y="14" width="25" height="16" rx="5" fill="currentColor" opacity="0.88"/>
                  <rect x="12" y="20.5" width="13" height="3" rx="1.5" fill="var(--panel, #fff)"/>
                  <rect x="38" y="20.5" width="12" height="3" rx="1.5" fill="currentColor" opacity="0.45"/>
                  <rect x="63" y="20.5" width="12" height="3" rx="1.5" fill="currentColor" opacity="0.45"/>
                </svg>
              </span>
              <strong>Segmented</strong>
              <small>แถบสลับติดกัน</small>
            </button>
            <button type="button" role="radio" aria-checked={c.input_mode==="stack"} className={"input-mode-card"+(c.input_mode==="stack"?" is-active":"")} disabled={busy} onClick={()=>onChange({input_mode:"stack"})}>
              <span className="input-mode-preview" aria-hidden="true">
                <svg viewBox="0 0 88 44" width="88" height="44" fill="none">
                  <rect x="4" y="4" width="80" height="10" rx="4" fill="currentColor" opacity="0.16" stroke="currentColor" strokeWidth="1.4"/>
                  <circle cx="11" cy="9" r="2.5" fill="currentColor"/>
                  <rect x="18" y="7.5" width="38" height="3" rx="1.5" fill="currentColor" opacity="0.85"/>
                  <rect x="4" y="17" width="80" height="10" rx="4" stroke="currentColor" strokeWidth="1.2" opacity="0.4"/>
                  <circle cx="11" cy="22" r="2.5" stroke="currentColor" strokeWidth="1.2" opacity="0.5"/>
                  <rect x="18" y="20.5" width="46" height="3" rx="1.5" fill="currentColor" opacity="0.4"/>
                  <rect x="4" y="30" width="80" height="10" rx="4" stroke="currentColor" strokeWidth="1.2" opacity="0.4"/>
                  <circle cx="11" cy="35" r="2.5" stroke="currentColor" strokeWidth="1.2" opacity="0.5"/>
                  <rect x="18" y="33.5" width="30" height="3" rx="1.5" fill="currentColor" opacity="0.4"/>
                </svg>
              </span>
              <strong>Stack</strong>
              <small>รายการแนวตั้งเต็มแถว</small>
            </button>
          </div>
        </div>
        {["button","chips","segmented","stack"].includes(c.input_mode||"")&&<div className="field"><label htmlFor={id("button-limit")}>จำนวนตัวเลือกที่แสดง</label><SearchSelect id={id("button-limit")} disabled={busy} value={c.button_limit??5} onChange={e=>onChange({button_limit:Number(e.target.value)})}>{[1,2,3,4,5,6,7,8,9,10].map(n=><option key={n} value={n}>{n} รายการ</option>)}</SearchSelect><small className="hint">แสดงไม่เกิน {c.button_limit??5} รายการ ตัวเลือกที่เหลือเปิดจากปุ่ม {["chips","segmented"].includes(c.input_mode||"")?"“+”":"“เพิ่มเติม”"}</small></div>}
      </>}
      {c.type==="latlong"&&!c.is_virtual&&<label className="toggle-setting"><span>ใช้ตำแหน่งปัจจุบัน (GPS)<small>เพิ่มข้อมูล: ดึงอัตโนมัติและไม่ให้พิมพ์พิกัดเอง · แก้ข้อมูล: เก็บตำแหน่งเดิม กดดึงใหม่ได้ · ต้องอนุญาตตำแหน่งในเบราว์เซอร์</small></span><input className="switch" type="checkbox" disabled={busy} checked={!!c.gps_auto} onChange={e=>onChange({gps_auto:e.target.checked,...(e.target.checked?{default_expr:"",reset_on_edit:false,reset_columns:[]}:{})})}/></label>}
      {c.type==="file"&&!c.is_virtual&&<div className="field"><label htmlFor={id("file-path")}>Path โฟลเดอร์ไฟล์</label><input id={id("file-path")} value={c.file_path||""} disabled={busy} maxLength={160} placeholder="reports/inspection" onChange={e=>onChange({file_path:e.target.value})}/><small className="hint">เก็บใน uploads ข้าง data.db เช่น reports/inspection · เว้นว่างเพื่อเก็บเฉพาะในฐานข้อมูล · มีผลกับไฟล์ใหม่ ทั้งอัปโหลดและ PDF จาก Automation</small></div>}{c.type==="image"&&!c.is_virtual&&<div className="field"><label htmlFor={id("image-path")}>Path โฟลเดอร์รูปภาพ</label><div className="formula-input"><FormulaEditor id={id("image-path")} columns={columns} tables={tables} compact rows={2} value={c.image_path||""} disabled={busy} maxLength={2000} placeholder={'products/photos หรือ [inspection_id]'} onChange={e=>onChange({image_path:e.target.value})}/><button type="button" className="formula-trigger" disabled={busy} aria-label="เขียนสูตรโฟลเดอร์รูปภาพ" onClick={()=>setImagePathAssistant(true)}>ƒ</button></div><small className="hint">ใส่ path คงที่ หรือสูตร เช่น [inspection_id] หรือ CONCATENATE("inspection/", [inspection_id]) · ใช้ค่าของแถวที่บันทึกแล้ว รวม Ref ของรายการลูก · เว้นว่างใช้ค่าตั้งต้นของแอป · ผลลัพธ์ต้องเป็นชื่ออังกฤษ ตัวเลข _ หรือ - คั่นด้วย / ห้ามใช้ .. · รูปเดิมไม่ย้ายโฟลเดอร์</small></div>}
      {["decimal","price","percent"].includes(c.type)&&<DecimalPlacesEditor id={id("decimal-places")} options={c.options} busy={busy} onChange={options=>onChange({options})}/>}
      {c.type==="yesno"&&<><div className="field"><label htmlFor={id("true-label")}>ชื่อแสดงผล True</label><input id={id("true-label")} disabled={busy} maxLength={100} placeholder="ใช่" value={booleanLabels(c,false).true} onChange={e=>onChange({options:JSON.stringify({...booleanLabels(c,false),true:e.target.value})})}/></div><div className="field"><label htmlFor={id("false-label")}>ชื่อแสดงผล False</label><input id={id("false-label")} disabled={busy} maxLength={100} placeholder="ไม่ใช่" value={booleanLabels(c,false).false} onChange={e=>onChange({options:JSON.stringify({...booleanLabels(c,false),false:e.target.value})})}/><small className="hint">เปลี่ยนเฉพาะชื่อที่แสดง ค่าที่จัดเก็บและสูตรยังเป็น True/False</small></div></>}

      {!existing && <label className="toggle-setting"><span>ช่องคำนวณ<small>แสดงผลจากสูตร ไม่ต้องกรอกเอง</small></span><input className="switch" type="checkbox" disabled={busy} checked={!!c.is_virtual} onChange={e => onChange({ is_virtual: e.target.checked,auto_number:null,scan_enabled:e.target.checked?false:c.scan_enabled, reset_on_edit:false,reset_columns:[], gps_auto:false, is_unique: false, is_key: false, required: false, default_expr: "", virtual_expr: "", required_if: "" })} /></label>}
      {["ref","list","enum","enumlist"].includes(c.type) && <div className="field"><label htmlFor={id("list-limit")}>{c.type === "ref" ? "Related · จำนวนรายการต่อหน้า" : "จำนวนรายการต่อหน้า"}</label><SearchSelect id={id("list-limit")} value={c.list_limit ?? 5} disabled={busy} onChange={e=>onChange({list_limit:Number(e.target.value)})}>{[5,10,20,0].map(n=><option key={n} value={n}>{n ? n + " รายการ" : "ทั้งหมด"}</option>)}</SearchSelect><small className="hint">{c.type === "ref" ? "แสดงรายการที่อ้างถึงแถวในตารางต้นทาง ดึงเฉพาะหน้าที่เปิดดู" : "อ้างอิงด้วย Key ของตาราง (ใช้ id หากไม่ได้ตั้ง Key) ใช้ SELECT(ตาราง[คีย์], เงื่อนไข) เป็นสูตรคำนวณหรือค่าเริ่มต้นได้"}</small></div>}
    {c.type==="image"&&<p className="hint">รองรับรูปอัปโหลดและ URL รูปภาพจากสูตร เช่น [image_url] หรือ CONCATENATE("https://example.com/images/", [id], ".jpg") · ใช้ในสูตรคำนวณหรือค่าเริ่มต้น · URL ต้องเปิดเป็นรูปภาพได้โดยตรง</p>}
    </section>
    {c.type==="ref"&&!c.is_virtual&&<section className="settings-section column-editor-card"><h3>การอ้างอิงและรายการลูก</h3><label className="toggle-setting"><span>อนุญาตให้เพิ่มข้อมูลใหม่จากช่อง Ref<small>แสดงเพิ่มใหม่ในตัวเลือก เปิดฟอร์มตารางอ้างอิง บันทึกแล้วเลือกข้อมูลใหม่อัตโนมัติ · ข้อมูลอ้างอิงบันทึกทันที</small></span><input className="switch" type="checkbox" disabled={busy} checked={!!c.ref_allow_add} onChange={e=>onChange({ref_allow_add:e.target.checked})}/></label><label className="toggle-setting"><span>ลบลูกตามแม่<small>เมื่อลบแถวในตารางแม่ ให้ลบแถวที่อ้างอิงผ่าน Ref นี้ด้วย ใช้ได้โดยไม่เปิด Is a part of · ตรวจสิทธิ์ทุกแถวและย้อนกลับทั้งหมดหากลบไม่สำเร็จ</small></span><input className="switch" aria-label="ลบลูกตามแม่" type="checkbox" disabled={busy} checked={!!c.ref_delete_cascade} onChange={e=>onChange({ref_delete_cascade:e.target.checked})}/></label>{c.ref_table&&<p className="hint">ตั้งค่า Is a part of และเงื่อนไขที่ <Link href={"/t/"+c.ref_table+"/edit#related-settings"}>ตารางแม่ › รายการที่เกี่ยวข้อง</Link></p>}</section>}
    <section id={sectionId("identity")} tabIndex={-1} className="settings-section column-editor-card"><h3>{hideKey?"Label":"Key และ Label"}</h3>
      {["text","ref"].includes(c.type)&&!c.is_virtual&&<label className="toggle-setting"><span>สแกน Barcode / QR<small>{c.type==="ref"?"สแกนเพื่อจับคู่ Key ของตารางอ้างอิง โดยยังตรวจสิทธิ์และ Valid_If":"รับรหัสเป็นข้อความ รักษาเลขศูนย์นำหน้า และยังพิมพ์เองได้"}</small></span><input className="switch" type="checkbox" disabled={busy||!!c.auto_number} checked={!!c.scan_enabled} onChange={e=>onChange({scan_enabled:e.target.checked})}/></label>}
      {!hideKey&&<label className="toggle-setting"><span>Key · รหัสที่ใช้ในแอป<small>กำหนดและแก้ค่าได้ ห้ามว่าง ห้ามซ้ำ · ระบบเชื่อม Ref และ List ด้วย id</small></span><input className="switch" type="checkbox" disabled={busy || !!c.is_virtual || !["text", "longtext", "number", "decimal", "enum"].includes(c.type)} checked={!!c.is_key} onChange={e => onChange({ is_key: e.target.checked })}/></label>}
      <label className="toggle-setting"><span>{c.type==="image"?"Label · รูปภาพหน้าชื่อแถว":"Label · ข้อความที่แสดงของแถว"}<small>เลือกข้อความได้ 1 ช่อง และรูปภาพได้ 1 ช่อง รูปเล็กจะแสดงหน้าข้อความในรายการและตัวเลือกอ้างอิง</small></span><input className="switch" type="checkbox" disabled={busy || ["ref", "enumlist", "list", "signature", "file"].includes(c.type)} checked={!!c.is_label} onChange={e => onChange({ is_label: e.target.checked })}/></label>
    </section>
    <section id={sectionId("value")} tabIndex={-1} className="settings-section column-editor-card"><h3><Icon name="formula"/>ค่าและสูตร</h3>{c.auto_number?<p className="hint">เลขรันสร้างที่เซิร์ฟเวอร์เมื่อบันทึก ไม่ใช้สูตรค่าเริ่มต้นและไม่เปลี่ยนเมื่อแก้ไข</p>:c.gps_auto?<p className="hint">ค่าเริ่มต้นมาจากตำแหน่งของเครื่องเมื่อเปิดฟอร์มเพิ่มข้อมูล</p>:formula(c.is_virtual ? "virtual_expr" : "default_expr")}{!c.is_virtual&&!c.gps_auto&&!c.auto_number&&<><label className="toggle-setting"><span>Reset On Edit · คำนวณใหม่เมื่อแก้ไข<small>ใช้สูตรค่าเริ่มต้นใหม่เมื่อคอลัมน์ที่เฝ้าดูเปลี่ยนค่า ค่าที่กรอกเองในช่องนี้จะถูกแทนที่</small></span><input className="switch" type="checkbox" aria-label="Reset On Edit" disabled={busy} checked={!!c.reset_on_edit} onChange={e=>onChange({reset_on_edit:e.target.checked})}/></label>{!!c.reset_on_edit&&<fieldset className="reset-watch-fields"><legend>คอลัมน์ที่เฝ้าดู (เลือกอย่างน้อย 1 ช่อง)</legend>{columns.filter(col=>!col.is_virtual&&col.name!==c.name&&col.name!=="id").map(col=><label key={col.name}><input type="checkbox" disabled={busy} checked={(c.reset_columns||[]).includes(col.name)} onChange={e=>onChange({reset_columns:e.target.checked?[...(c.reset_columns||[]),col.name]:(c.reset_columns||[]).filter(name=>name!==col.name)})}/><span>{col.label} <small>[{col.name}]</small></span></label>)}<p className="hint">เปิดฟอร์มหรือบันทึกโดยไม่เปลี่ยนค่า จะไม่คำนวณใหม่ ระบบตรวจเงื่อนไขและค่าซ้ำหลังคำนวณ</p></fieldset>}{errors.reset_on_edit&&!!c.reset_on_edit&&<p className="err" role="status">{errors.reset_on_edit}</p>}</>}</section>
    <section id={sectionId("rules")} tabIndex={-1} className="settings-section column-editor-card column-editor-rules">
    <h3>เงื่อนไขฟอร์ม</h3>
    <details className="settings-section" open={c.is_editable === 0 || c.is_editable === false || !!c.editable_if || !!c.is_unique}><summary>การแก้ไขข้อมูล</summary><label className="toggle-setting"><span>อนุญาตให้แก้ไข<small>ปิดเพื่อให้อ่านอย่างเดียว ค่าของช่องใหม่จะใช้สูตรค่าเริ่มต้น · ช่องคำนวณแก้ไขเองไม่ได้</small></span><input className="switch" type="checkbox" disabled={busy || !!c.is_virtual || !!c.auto_number} checked={!c.is_virtual && c.is_editable !== 0 && c.is_editable !== false} onChange={e=>onChange({is_editable:e.target.checked})}/></label>{!c.is_virtual && c.is_editable !== 0 && c.is_editable !== false && !c.auto_number && formula("editable_if")}{!c.is_virtual&&UNIQUE_TYPES.includes(c.type)&&<><label className="toggle-setting"><span>ห้ามซ้ำ<small>เว้นว่างซ้ำได้หากไม่ได้ตั้งจำเป็น · ABC และ abc ถือว่าต่างกัน · Key ห้ามซ้ำอยู่แล้ว</small></span><input className="switch" type="checkbox" disabled={busy||!!c.is_key||!!c.auto_number} checked={!!c.is_unique||!!c.is_key} onChange={e=>onChange({is_unique:e.target.checked})}/></label>{onCheckDuplicates&&<button disabled={busy} onClick={onCheckDuplicates}>ตรวจข้อมูลซ้ำก่อนเปิดใช้</button>}</>}<p className="hint">เมื่อแก้แถวเดิม เงื่อนไขต้องผ่านทั้งข้อมูลเดิมและข้อมูลใหม่ เพื่อป้องกันการเปลี่ยนสถานะแล้วปลดล็อกช่องในครั้งเดียว</p></details>
    <details className="settings-section" open={!!c.show_if}><summary>การแสดงผล</summary>{formula("show_if")}</details>

    <details className="settings-section" open={!!c.required || !!c.required_if || !!c.valid_if}><summary>การตรวจข้อมูล</summary>
      {!c.is_virtual && <><label className="toggle-setting"><span>จำเป็นเสมอ<small>ต้องกรอกช่องนี้ก่อนบันทึก</small></span><input className="switch" type="checkbox" disabled={busy} checked={!!c.required} onChange={e => onChange({ required: e.target.checked })} /></label>{formula("required_if")}</>}{formula("valid_if")}<div className="field"><label htmlFor={id("invalid-value-error")}>Invalid value error · ข้อความเมื่อค่าไม่ถูกต้อง</label><textarea id={id("invalid-value-error")} rows={2} maxLength={1000} disabled={busy} value={c.invalid_value_error||""} placeholder="เช่น กรุณาระบุจำนวนระหว่าง 1–100" onChange={e=>onChange({invalid_value_error:e.target.value})}/><small className="hint">แสดงเมื่อไม่ผ่าน Valid_If หรือตัวเลือกที่กำหนด · เว้นว่างเพื่อใช้ข้อความของระบบ · กรอกเป็นข้อความปกติ</small></div>
    </details>

    </section>
    {imagePathAssistant&&<ExpressionAssistant column={{name:'image_folder',label:'โฟลเดอร์รูปภาพ',type:'text',default_expr:c.image_path||''}} columns={columns} tables={tables} field="default_expr" contextLabel="โฟลเดอร์รูปภาพของแถวนี้" onClose={()=>setImagePathAssistant(false)} onApply={value=>{onChange({image_path:value});setImagePathAssistant(false);}}/>}
    {assistant && <ExpressionAssistant onChangeType={existing?onChangeFormulaType:(patch)=>onChange(patch)} column={c} columns={columns} tables={tables} field={assistant} onClose={() => setAssistant(null)} onApply={value => { onChange({ [assistant]: value }); setAssistant(null); }}/>}
  </div>;
}
