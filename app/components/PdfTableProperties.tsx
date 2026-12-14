"use client";
import {useState} from 'react';
import Icon from './Icon';
import SearchSelect from './SearchSelect';
import WorkflowFormula from './WorkflowFormula';
import {resizePdfGrid,pdfRelatedPageSize,type PdfElement,type PdfRelated} from '@/lib/pdf-design';
import type {Column} from '@/lib/columns';

export type PdfSourceTable={name:string;label:string;columns:Column[]};
type Align='left'|'center'|'right';
type VAlign='top'|'middle'|'bottom';
const ALIGN_LABELS:Record<Align,string>={left:'ซ้าย',center:'กลาง',right:'ขวา'};
const VALIGN_LABELS:Record<VAlign,string>={top:'บน',middle:'กลาง',bottom:'ล่าง'};
const ALIGNS:Align[]=['left','center','right'];
const VALIGNS:VAlign[]=['top','middle','bottom'];

import PdfRelatedSummaryProperties from './PdfRelatedSummaryProperties';

export default function PdfTableProperties({element:e,columns,tables,parent,onChange}:{element:PdfElement;columns:Column[];tables:PdfSourceTable[];parent:string;onChange:(p:Partial<PdfElement>)=>void}){
  const [selected,setSelected]=useState({row:0,col:0});
  const [expandedCol,setExpandedCol]=useState<string|null>(null);
  const [colQuery,setColQuery]=useState('');
  const [dragIndex,setDragIndex]=useState<number|null>(null);
  const [dragOverIndex,setDragOverIndex]=useState<number|null>(null);

  if(e.kind==='table'&&e.grid){
    const g=e.grid,at=g.cells[selected.row]?.[selected.col]?selected:{row:0,col:0},cell=g.cells[at.row][at.col];
    const patch=(p:Partial<typeof g>)=>onChange({grid:{...g,...p}});
    const patchCell=(p:Partial<typeof cell>)=>patch({cells:g.cells.map((r,i)=>r.map((c,j)=>i===at.row&&j===at.col?{...c,...p}:c))});
    return (
      <details open className="pdf-properties-group">
        <summary>จัดการตาราง</summary>
        <div className="pdf-property-pair">
          <label>แถว<input aria-label="จำนวนแถวตาราง" type="number" min={1} max={30} value={g.rows} onChange={ev=>{const n=Number(ev.target.value);if(Number.isInteger(n)&&n>=1&&n<=30)onChange({grid:resizePdfGrid(g,n,g.cols)});}}/></label>
          <label>คอลัมน์<input aria-label="จำนวนคอลัมน์ตาราง" type="number" min={1} max={12} value={g.cols} onChange={ev=>{const n=Number(ev.target.value);if(Number.isInteger(n)&&n>=1&&n<=12)onChange({grid:resizePdfGrid(g,g.rows,n)});}}/></label>
        </div>
        <label>ความสูงแถวเท่ากัน (mm)<input aria-label="ความสูงแถวตาราง" type="number" min={1} max={100} step={0.5} value={Number((e.height/g.rows).toFixed(2))} onChange={ev=>{const n=Number(ev.target.value);if(Number.isFinite(n)&&n>=1&&n<=100)onChange({height:n*g.rows,grid:{...g,heights:Array(g.rows).fill(1)}});}}/></label>
        <label>แถวหัวตาราง<input type="number" min={0} max={Math.min(3,g.rows)} value={g.header_rows} onChange={ev=>patch({header_rows:Math.max(0,Math.min(3,g.rows,Number(ev.target.value)))})}/></label>
        <div className="pdf-cell-picker" style={{gridTemplateColumns:'repeat('+g.cols+',minmax(0,1fr))'}}>
          {g.cells.flatMap((row,r)=>row.map((_c,c)=><button type="button" aria-label={'เลือกช่อง '+(r+1)+'-'+(c+1)} aria-pressed={at.row===r&&at.col===c} key={r+':'+c} onClick={()=>setSelected({row:r,col:c})}>{r+1}:{c+1}</button>))}
        </div>
        <label>ข้อความช่อง {at.row+1}:{at.col+1}<textarea aria-label="ข้อความช่องตาราง" rows={2} value={cell.text} onChange={ev=>patchCell({text:ev.target.value})}/></label>
        <small className="hint">ใช้ [ชื่อคอลัมน์] แทรกข้อมูล หรือขึ้นต้น = เพื่อคำนวณสูตร เช่น =[amount] * 2</small>
        <SearchSelect aria-label="แทรกข้อมูลในช่องตาราง" value="" onChange={ev=>{if(ev.target.value)patchCell({text:cell.text+'['+ev.target.value+']'});}}>
          <option value="">แทรกข้อมูล...</option>
          <option value="id">รหัสแถว</option>
          {columns.map(c=><option value={c.name} key={c.name}>{c.label}</option>)}
        </SearchSelect>
        <div className="pdf-property-pair">
          <label>รวมคอลัมน์<input aria-label="รวมคอลัมน์" type="number" min={1} max={g.cols-at.col} value={cell.colSpan||1} onChange={ev=>patchCell({colSpan:Math.min(g.cols-at.col,Math.max(1,Number(ev.target.value)))})}/></label>
          <label>รวมแถว<input aria-label="รวมแถว" type="number" min={1} max={g.rows-at.row} value={cell.rowSpan||1} onChange={ev=>patchCell({rowSpan:Math.min(g.rows-at.row,Math.max(1,Number(ev.target.value)))})}/></label>
        </div>
        <button type="button" onClick={()=>patchCell({colSpan:1,rowSpan:1})}>แยกช่องนี้</button>
        <small className="hint">ข้อความในช่องที่ถูกครอบจะกลับมาเมื่อแยกช่อง</small>
        <label className="pdf-property-check"><input type="checkbox" checked={!!cell.bold} onChange={ev=>patchCell({bold:ev.target.checked})}/>ตัวหนาช่องนี้</label>
        <SearchSelect aria-label="จัดข้อความช่องตาราง" value={cell.align||e.align} onChange={ev=>patchCell({align:ev.target.value as typeof cell.align})}>
          <option value="left">ซ้าย</option>
          <option value="center">กลาง</option>
          <option value="right">ขวา</option>
        </SearchSelect>
        <details>
          <summary>สัดส่วนและเส้นตาราง</summary>
          <div className="pdf-property-pair">
            {g.widths.map((n,i)=><label key={i}>กว้างคอลัมน์ {i+1}<input aria-label={'สัดส่วนคอลัมน์ '+(i+1)} type="number" min={0.1} max={100} step={0.1} value={n} onChange={ev=>patch({widths:g.widths.map((v,j)=>j===i?Math.max(0.1,Math.min(100,Number(ev.target.value))):v)})}/></label>)}
            {g.heights.map((n,i)=><label key={'r'+i}>สูงแถว {i+1}<input type="number" min={0.1} max={100} step={0.1} value={n} onChange={ev=>patch({heights:g.heights.map((v,j)=>j===i?Math.max(0.1,Math.min(100,Number(ev.target.value))):v)})}/></label>)}
          </div>
          <label>เส้น<SearchSelect value={g.border_style} onChange={ev=>patch({border_style:ev.target.value as typeof g.border_style})}><option value="solid">เส้นทึบ</option><option value="dashed">เส้นประ</option><option value="none">ไม่มีเส้น</option></SearchSelect></label>
          <label>สีเส้น<input type="color" value={g.border_color} onChange={ev=>patch({border_color:ev.target.value})}/></label>
          <label>สีหัวตาราง<input type="color" value={g.header_background} onChange={ev=>patch({header_background:ev.target.value})}/></label>
          <label>ระยะขอบช่อง (mm)<input type="number" min={0} max={5} step={0.5} value={g.padding} onChange={ev=>patch({padding:Math.max(0,Math.min(5,Number(ev.target.value)))})}/></label>
        </details>
      </details>
    );
  }

  if(e.kind==='related'&&e.related){
    const r=e.related;
    const source=tables.find(t=>t.name===r.table_name);
    const cols=source?.columns||[];
    const patch=(p:Partial<PdfRelated>)=>onChange({related:{...r,...p}});
    const refLinks=tables.flatMap(t=>t.columns.filter(c=>c.type==='ref'&&c.ref_table===parent).map(c=>({kind:'ref' as const,table:t,col:c})));
    const listLinks=columns.filter(c=>c.type==='list'&&c.ref_table).flatMap(c=>{const t=tables.find(x=>x.name===c.ref_table);return t?[{kind:'list' as const,table:t,col:c}]:[];});
    const links=[...refLinks,...listLinks];
    const currentKey=r.source_kind==='list'?'list:'+r.table_name+':'+(r.list_column||''):'ref:'+r.table_name+':'+r.ref_column;

    const cleanMap=<T,>(map:Record<string,T>|undefined,keep:string[])=>
      map?Object.fromEntries(Object.entries(map).filter(([k])=>keep.includes(k))):undefined;

    const toggleColumn=(colName:string,checked:boolean)=>{
      const names=checked?[...r.columns,colName]:r.columns.filter(n=>n!==colName);
      if(!names.length||names.length>12)return;
      patch({
        columns:names,
        widths:names.map(n=>r.widths[r.columns.indexOf(n)]||1),
        labels:Object.fromEntries(Object.entries(r.labels).filter(([n])=>names.includes(n))),
        header_aligns:cleanMap(r.header_aligns,names),
        cell_aligns:cleanMap(r.cell_aligns,names),
        vertical_aligns:cleanMap(r.vertical_aligns,names),
        images:Object.fromEntries(Object.entries(r.images||{}).filter(([n])=>names.includes(n))),
      });
      if(!checked&&expandedCol===colName)setExpandedCol(null);
    };

    const moveColumn=(from:number,to:number)=>{
      if(from===to||from<0||to<0||from>=r.columns.length||to>=r.columns.length)return;
      const names=[...r.columns],widths=[...r.widths];
      const [movedName]=names.splice(from,1);
      const [movedWidth]=widths.splice(from,1);
      names.splice(to,0,movedName);
      widths.splice(to,0,movedWidth);
      patch({columns:names,widths});
    };

    const allPickable=[{name:'id',label:'รหัสแถว'} as Column,...cols];
    const filteredPickable=colQuery.trim()
      ?allPickable.filter(c=>(c.label+' '+c.name).toLowerCase().includes(colQuery.trim().toLowerCase()))
      :allPickable;

    return (
      <details open className="pdf-properties-group">
        <summary>จัดการตารางลูก</summary>
        <label>
          ตารางและช่องอ้างอิง
          <SearchSelect aria-label="ตารางลูกต้นทาง" value={currentKey} onChange={ev=>{
            const [kind,name,col]=ev.target.value.split(':'),t=tables.find(t=>t.name===name)!;
            const names=t.columns.filter(c=>kind==='list'||c.name!==col).slice(0,3).map(c=>c.name);
            setExpandedCol(null);
            patch({
              source_kind:kind==='list'?'list':'ref',
              list_column:kind==='list'?col:undefined,
              table_name:name,
              ref_column:kind==='ref'?col:'',
              columns:names.length?names:['id'],
              labels:{},
              header_aligns:{},
              cell_aligns:{},
              vertical_aligns:{},
              widths:Array(Math.max(1,names.length)).fill(1),
              filter_expr:'',
              sort_column:'id',
              images:{},
            });
          }}>
            {links.map(l=><option key={l.kind+':'+l.table.name+':'+l.col.name} value={l.kind+':'+l.table.name+':'+l.col.name}>{l.kind==='list'?`List: ${l.col.label} → ${l.table.label}`:`${l.table.label} · ${l.col.label}`}</option>)}
          </SearchSelect>
        </label>
        <label>
          รูปแบบ
          <SearchSelect aria-label="รูปแบบตารางลูก" value={r.mode} onChange={ev=>patch({mode:ev.target.value as typeof r.mode})}>
            <option value="table">ตาราง · 1 รายการต่อแถว</option>
            <option value="grid">การ์ด · หลายรายการต่อแถว</option>
          </SearchSelect>
        </label>
        <div className="pdf-property-pair">
          <label>แถวหน้าแรก<input aria-label="แถวตารางลูกต่อหน้า" type="number" min={1} max={30} value={r.rows_per_page} onChange={ev=>patch({rows_per_page:Math.min(30,Math.max(1,Number(ev.target.value)))})}/></label>
          <label>แถวหน้าถัดไป<input aria-label="แถวตารางลูกหน้าถัดไป" type="number" min={0} max={100} value={r.continuation_rows??r.rows_per_page} onChange={ev=>patch({continuation_rows:Math.min(100,Math.max(0,Math.floor(Number(ev.target.value))))})}/><small>0 = เติมพื้นที่กระดาษอัตโนมัติ</small></label>
          <label>สูงแถว (mm)<input aria-label="ความสูงแถวตารางลูก" type="number" min={8} max={100} value={r.row_height} onChange={ev=>patch({row_height:Math.min(100,Math.max(8,Number(ev.target.value)))})}/></label>
          {r.mode==='grid'&&<label>การ์ดต่อแถว<input type="number" min={1} max={4} value={r.grid_columns} onChange={ev=>patch({grid_columns:Math.max(1,Math.min(4,Number(ev.target.value)))})}/></label>}
        </div>
        <small className="hint">หน้าแรกรองรับ {pdfRelatedPageSize(e)} รายการ · จำนวนแถวถูกจำกัดด้วยความสูงกรอบและหัวตาราง · หน้าถัดไป {r.continuation_rows===0?'เติมพื้นที่อัตโนมัติ':(r.continuation_rows??r.rows_per_page)+' แถว'} · เฉพาะหัว/ท้ายที่เปิดแสดงทุกหน้าจะซ้ำ</small>
        <button type="button" onClick={()=>onChange({height:r.row_height*(r.rows_per_page+(r.mode==='table'?Number(r.show_header)+(r.summary_rows?.length??0):0))})}>ปรับความสูงกรอบตามแถวหน้าแรก</button>
        <label className="pdf-property-check"><input type="checkbox" checked={r.show_header} onChange={ev=>patch({show_header:ev.target.checked})}/>แสดงหัวข้อ</label>

        {r.mode==='table'&&<PdfRelatedSummaryProperties related={r} parentColumns={columns} childColumns={cols} tables={tables} patch={patch}/>}

        <details open className="pdf-related-section">
          <summary>เลือกคอลัมน์ ({r.columns.length}/12)</summary>
          {allPickable.length>6&&(
            <input type="search" className="pdf-col-search" placeholder="ค้นหาคอลัมน์..." value={colQuery} onChange={ev=>setColQuery(ev.target.value)}/>
          )}
          <div className="pdf-col-checklist">
            {filteredPickable.map(c=>{
              const checked=r.columns.includes(c.name);
              const disabled=(r.columns.length===1&&checked)||(r.columns.length>=12&&!checked);
              return (
                <label className={'pdf-property-check'+(checked?' is-checked':'')} key={c.name}>
                  <input type="checkbox" checked={checked} disabled={disabled} onChange={ev=>toggleColumn(c.name,ev.target.checked)}/>
                  <span>{c.label}</span>
                </label>
              );
            })}
            {!filteredPickable.length&&<small className="hint">ไม่พบคอลัมน์ที่ค้นหา</small>}
          </div>
        </details>

        <details open className="pdf-related-section">
          <summary>หัวข้อ ลำดับ และจัดตำแหน่ง ({r.columns.length})</summary>
          <div className="pdf-col-list-toolbar">
            <small className="hint">ลาก ⋮⋮ เพื่อเรียงลำดับ · คลิกแถวเพื่อขยายปรับค่า</small>
            <button type="button" className="pdf-mini-btn" onClick={()=>patch({widths:r.columns.map(()=>1)})}>สัดส่วนเท่ากัน</button>
          </div>
          <div className="pdf-col-sortable-list" role="list">
            {r.columns.map((n,i)=>{
              const colMeta=cols.find(c=>c.name===n);
              const defaultLabel=colMeta?.label||'รหัสแถว';
              const displayTitle=r.labels[n]?.trim()||defaultLabel;
              const hAlign:Align=r.header_aligns?.[n]||e.align;
              const cAlign:Align=r.cell_aligns?.[n]||e.align;
              const vAlign:VAlign=r.vertical_aligns?.[n]||r.vertical_align||'top';
              const isOpen=expandedCol===n;
              const isDragging=dragIndex===i;
              const isDropTarget=dragOverIndex===i&&dragIndex!==null&&dragIndex!==i;
              return (
                <div
                  key={n}
                  role="listitem"
                  className={'pdf-col-item'+(isOpen?' is-open':'')+(isDragging?' is-dragging':'')+(isDropTarget?' is-drop-target':'')}
                  draggable
                  onDragStart={ev=>{
                    setDragIndex(i);
                    ev.dataTransfer.effectAllowed='move';
                    try{ev.dataTransfer.setData('text/plain',String(i));}catch{}
                  }}
                  onDragOver={ev=>{
                    ev.preventDefault();
                    ev.dataTransfer.dropEffect='move';
                    if(dragOverIndex!==i)setDragOverIndex(i);
                  }}
                  onDragLeave={()=>{if(dragOverIndex===i)setDragOverIndex(null);}}
                  onDrop={ev=>{
                    ev.preventDefault();
                    const from=dragIndex;
                    setDragIndex(null);
                    setDragOverIndex(null);
                    if(from!==null&&from!==i)moveColumn(from,i);
                  }}
                  onDragEnd={()=>{setDragIndex(null);setDragOverIndex(null);}}
                >
                  <div className="pdf-col-item-head">
                    <span className="pdf-col-grip" title="ลากเพื่อจัดลำดับ" aria-hidden="true">⋮⋮</span>
                    <span className="pdf-col-order">{i+1}</span>
                    <button
                      type="button"
                      className="pdf-col-toggle"
                      aria-expanded={isOpen}
                      onClick={()=>setExpandedCol(isOpen?null:n)}
                    >
                      <span className="pdf-col-title-wrap">
                        <strong className="pdf-col-title">{displayTitle}</strong>
                        <small className="pdf-col-meta">กว้าง {r.widths[i]} · หัว:{ALIGN_LABELS[hAlign]} · ข้อมูล:{ALIGN_LABELS[cAlign]} · แนวตั้ง:{VALIGN_LABELS[vAlign]}</small>
                      </span>
                      <Icon name="chevron" width="13" height="13" style={{transform:isOpen?'rotate(90deg)':'rotate(0deg)',transition:'transform .15s'}}/>
                    </button>
                    <div className="pdf-col-quick-actions">
                      <button type="button" className="pdf-icon-micro" title="เลื่อนขึ้น" aria-label={'เลื่อน '+defaultLabel+' ขึ้น'} disabled={i===0} onClick={()=>moveColumn(i,i-1)}>↑</button>
                      <button type="button" className="pdf-icon-micro" title="เลื่อนลง" aria-label={'เลื่อน '+defaultLabel+' ลง'} disabled={i===r.columns.length-1} onClick={()=>moveColumn(i,i+1)}>↓</button>
                      <button type="button" className="pdf-icon-micro danger-text" title="เอาคอลัมน์นี้ออก" aria-label={'เอา '+defaultLabel+' ออก'} disabled={r.columns.length<=1} onClick={()=>toggleColumn(n,false)}>×</button>
                    </div>
                  </div>
                  {isOpen&&(
                    <div className="pdf-col-item-body">
                      <div className="pdf-property-pair">
                        <label>
                          ชื่อหัวข้อ
                          <input aria-label={'หัวตาราง '+n} maxLength={100} value={r.labels[n]??''} placeholder={defaultLabel} onChange={ev=>patch({labels:{...r.labels,[n]:ev.target.value}})}/>
                        </label>
                        <label>
                          สัดส่วนความกว้าง
                          <input aria-label={'สัดส่วนคอลัมน์ '+n} type="number" min={0.1} max={100} step={0.1} value={r.widths[i]} onChange={ev=>patch({widths:r.widths.map((v,j)=>j===i?Math.max(0.1,Math.min(100,Number(ev.target.value))):v)})}/>
                        </label>
                      </div>
                      <div className="pdf-align-field">
                        <span>จัดตำแหน่งหัวข้อ</span>
                        <div className="pdf-align-segment" role="group" aria-label={'จัดตำแหน่งหัวข้อ '+defaultLabel}>
                          {ALIGNS.map(a=>(
                            <button key={a} type="button" aria-pressed={hAlign===a} onClick={()=>patch({header_aligns:{...(r.header_aligns||{}),[n]:a}})}>{ALIGN_LABELS[a]}</button>
                          ))}
                        </div>
                      </div>
                      <div className="pdf-align-field">
                        <span>จัดตำแหน่งข้อมูล</span>
                        <div className="pdf-align-segment" role="group" aria-label={'จัดตำแหน่งข้อมูล '+defaultLabel}>
                          {ALIGNS.map(a=>(
                            <button key={a} type="button" aria-pressed={cAlign===a} onClick={()=>patch({cell_aligns:{...(r.cell_aligns||{}),[n]:a}})}>{ALIGN_LABELS[a]}</button>
                          ))}
                        </div>
                      </div>
                      <div className="pdf-align-field">
                        <span>จัดแนวตั้งในช่อง</span>
                        <div className="pdf-align-segment" role="group" aria-label={'จัดแนวตั้งในช่อง '+defaultLabel}>
                          {VALIGNS.map(v=>(
                            <button key={v} type="button" aria-pressed={vAlign===v} onClick={()=>patch({vertical_aligns:{...(r.vertical_aligns||{}),[n]:v}})}>{VALIGN_LABELS[v]}</button>
                          ))}
                        </div>
                      </div>
                      {['image','signature'].includes(colMeta?.type||'')&&(
                        <div className="pdf-property-pair">
                          <label>
                            การแสดงรูป
                            <SearchSelect aria-label={'รูปแบบรูป '+n} value={r.images?.[n]?.fit||'contain'} onChange={ev=>patch({images:{...r.images,[n]:{height:r.images?.[n]?.height||Math.max(1,r.row_height-r.padding*2),fit:ev.target.value as 'contain'|'cover'}}})}>
                              <option value="contain">เต็มรูป · Contain</option>
                              <option value="cover">เต็มกรอบ · Cover</option>
                            </SearchSelect>
                          </label>
                          <label>
                            สูงรูป (mm)
                            <input aria-label={'ความสูงรูป '+n} type="number" min={1} max={100} value={r.images?.[n]?.height||Math.max(1,r.row_height-r.padding*2)} onChange={ev=>patch({images:{...r.images,[n]:{fit:r.images?.[n]?.fit||'contain',height:Math.min(100,Math.max(1,Number(ev.target.value)))}}})}/>
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </details>

        <details className="pdf-related-section">
          <summary>จัดรูปแบบตาราง กรอง และเรียง</summary>
          <div className="pdf-property-pair">
            <label>สีพื้นหัวตาราง<input type="color" value={r.header_background} onChange={ev=>patch({header_background:ev.target.value})}/></label>
            <label>สีตัวอักษรหัวตาราง<input type="color" value={r.header_color||e.color||'#17243a'} onChange={ev=>patch({header_color:ev.target.value})}/></label>
          </div>
          <label className="pdf-property-check">
            <input type="checkbox" checked={r.header_bold!==false} onChange={ev=>patch({header_bold:ev.target.checked})}/>
            ตัวหนาหัวตาราง
          </label>
          <div className="pdf-property-pair">
            <label className="pdf-property-check" style={{alignSelf:'center'}}>
              <input type="checkbox" checked={!!(r.zebra_background&&r.zebra_background!=='transparent')} onChange={ev=>patch({zebra_background:ev.target.checked?'#f8fafc':''})}/>
              สลับสีแถวคู่/คี่
            </label>
            {r.zebra_background&&r.zebra_background!=='transparent'&&(
              <label>สีแถวสลับ<input type="color" value={r.zebra_background} onChange={ev=>patch({zebra_background:ev.target.value})}/></label>
            )}
          </div>
          <div className="pdf-property-pair">
            <label>สีเส้น<input type="color" value={r.border_color} onChange={ev=>patch({border_color:ev.target.value})}/></label>
            <label>ระยะขอบ (mm)<input type="number" min={0} max={5} step={0.5} value={r.padding} onChange={ev=>patch({padding:Math.min(5,Math.max(0,Number(ev.target.value)))})}/></label>
          </div>
          <WorkflowFormula label="กรองรายการลูก" value={r.filter_expr} columns={cols} tables={tables} resultType="boolean" onChange={filter_expr=>patch({filter_expr})}/>
          <div className="pdf-property-pair">
            <label>
              เรียงตาม
              <SearchSelect aria-label="เรียงตารางลูก" value={r.sort_column} onChange={ev=>patch({sort_column:ev.target.value})}>
                <option value="id">รหัสแถว</option>
                {cols.filter(c=>!c.is_virtual).map(c=><option value={c.name} key={c.name}>{c.label}</option>)}
              </SearchSelect>
            </label>
            <label>
              ทิศทาง
              <SearchSelect aria-label="ทิศทางเรียงตารางลูก" value={r.sort_dir} onChange={ev=>patch({sort_dir:ev.target.value as typeof r.sort_dir})}>
                <option value="asc">น้อยไปมาก</option>
                <option value="desc">มากไปน้อย</option>
              </SearchSelect>
            </label>
          </div>
          <label>จำนวนสูงสุด<input type="number" min={1} max={1000} value={r.limit} onChange={ev=>patch({limit:Math.min(1000,Math.max(1,Number(ev.target.value)))})}/></label>
        </details>
      </details>
    );
  }
  return null;
}
