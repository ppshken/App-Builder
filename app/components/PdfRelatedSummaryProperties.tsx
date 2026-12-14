"use client";
import {useState} from 'react';
import Icon from './Icon';
import SearchSelect from './SearchSelect';
import WorkflowFormula from './WorkflowFormula';
import type {Column} from '@/lib/columns';
import type {PdfRelated,PdfSummaryCell} from '@/lib/pdf-design';
import type {PdfSourceTable} from './PdfTableProperties';

type Align='left'|'center'|'right';
type VAlign='top'|'middle'|'bottom';
type SourceMode='text'|'column'|'formula';
const ALIGNS:Align[]=['left','center','right'];
const VALIGNS:VAlign[]=['top','middle','bottom'];
const ALIGN_LABELS:Record<Align,string>={left:'ซ้าย',center:'กลาง',right:'ขวา'};
const VALIGN_LABELS:Record<VAlign,string>={top:'บน',middle:'กลาง',bottom:'ล่าง'};

function inferSourceMode(cell:PdfSummaryCell):SourceMode{
  if(cell.total_column)return 'column';
  const trimmed=cell.text.trim();
  if(trimmed.startsWith('='))return 'formula';
  if(/^\[[a-z][a-z0-9_]{0,40}\]$/.test(trimmed))return 'column';
  return 'text';
}

function columnSelectValue(cell:PdfSummaryCell):string{
  if(cell.total_column)return 'sum:'+cell.total_column;
  const m=/^\[([a-z][a-z0-9_]{0,40})\]$/.exec(cell.text.trim());
  return m?'parent:'+m[1]:'';
}

export default function PdfRelatedSummaryProperties({related,parentColumns,childColumns,tables,patch}:{
  related:PdfRelated;
  parentColumns:Column[];
  childColumns:Column[];
  tables:PdfSourceTable[];
  patch:(value:Partial<PdfRelated>)=>void;
}){
  const rows=related.summary_rows??[];
  const width=related.columns.length;
  const [openRow,setOpenRow]=useState<number|null>(rows.length?0:null);
  const [modeOverrides,setModeOverrides]=useState<Record<string,SourceMode>>({});

  const updateRow=(index:number,cells:PdfSummaryCell[])=>patch({
    summary_rows:rows.map((row,i)=>i===index?cells:row),
  });

  const childLabel=(name:string)=>related.labels?.[name]?.trim()||childColumns.find(c=>c.name===name)?.label||(name==='id'?'รหัสแถว':name);
  const parentLabel=(name:string)=>name==='id'?'รหัสแถว':(parentColumns.find(c=>c.name===name)?.label||name);

  const cellSummary=(cell:PdfSummaryCell)=>{
    if(cell.total_column)return 'รวมยอด '+childLabel(cell.total_column);
    const m=/^\[([a-z][a-z0-9_]{0,40})\]$/.exec(cell.text.trim());
    if(m)return '['+parentLabel(m[1])+']';
    if(cell.text.trim().startsWith('='))return 'สูตร';
    return cell.text.trim()||'ว่าง';
  };

  return (
    <details className="pdf-related-section">
      <summary>แถวว่างและสรุปท้ายตาราง {rows.length>0?`(${rows.length})`:''}</summary>
      <div className="pdf-related-settings">
        <section className="pdf-related-card" aria-label="แถวว่าง">
          <div className="pdf-related-card-header">
            <h4>แถวว่าง</h4>
            <span className="pdf-related-count">{related.fixed_rows?'เปิดใช้งาน':'ปิด'}</span>
          </div>
          <label className="pdf-property-check">
            <input type="checkbox" checked={related.fixed_rows??false} onChange={event=>patch({fixed_rows:event.target.checked})}/>
            <span>ล็อกจำนวนแถวและเติมแถวว่าง</span>
          </label>
          <small className="hint">เติมแถวว่างให้ครบตามจำนวนแถวที่ตั้งไว้สำหรับแต่ละหน้า</small>
          <label>
            เส้นแถวว่าง
            <SearchSelect aria-label="เส้นแถวว่าง" value={related.blank_rules??'grid'} onChange={event=>patch({blank_rules:event.target.value as PdfRelated['blank_rules']})}>
              <option value="grid">เส้นแนวตั้งและแนวนอน</option>
              <option value="vertical">เส้นแนวตั้งและขอบล่าง</option>
            </SearchSelect>
          </label>
        </section>

        <section className="pdf-related-card" aria-label="สรุปท้ายตาราง">
          <div className="pdf-related-card-header">
            <h4>สรุปท้ายตาราง</h4>
            <span className="pdf-related-count">{rows.length} / 12 แถว</span>
          </div>
          <small className="hint">แสดงต่อจากรายการลูกในหน้าสุดท้าย</small>
          <label>
            เส้นคั่นก่อนสรุป
            <SearchSelect aria-label="เส้นคั่นก่อนสรุป" value={related.summary_rule??'solid'} onChange={event=>patch({summary_rule:event.target.value as PdfRelated['summary_rule']})}>
              <option value="none">ไม่มี</option>
              <option value="solid">เส้นเดี่ยว</option>
              <option value="double">เส้นคู่</option>
            </SearchSelect>
          </label>

          {rows.length===0&&<small className="hint">เพิ่มแถวสำหรับยอดรวม ส่วนลด หรือหมายเหตุ</small>}

          <div className="pdf-col-sortable-list">
            {rows.map((cells,index)=>{
              const used=cells.reduce((sum,cell)=>sum+(cell.colSpan??1),0);
              const isOpen=openRow===index;
              const previewText=cells.map(cellSummary).join(' · ');
              return (
                <div key={index} className={'pdf-col-item'+(isOpen?' is-open':'')} role="group" aria-label={'แถวสรุป '+(index+1)}>
                  <div className="pdf-col-item-head">
                    <span className="pdf-col-order">{index+1}</span>
                    <button type="button" className="pdf-col-toggle" aria-expanded={isOpen} onClick={()=>setOpenRow(isOpen?null:index)}>
                      <span className="pdf-col-title-wrap">
                        <strong className="pdf-col-title">แถวสรุป {index+1}</strong>
                        <small className="pdf-col-meta">{cells.length} ช่อง ({used}/{width}) · {previewText}</small>
                      </span>
                      <Icon name="chevron" width="13" height="13" style={{transform:isOpen?'rotate(90deg)':'rotate(0deg)',transition:'transform .15s'}}/>
                    </button>
                    <div className="pdf-col-quick-actions">
                      <button type="button" className="pdf-icon-micro danger-text" title="ลบแถวสรุป" aria-label={'ลบแถวสรุป '+(index+1)} onClick={()=>{
                        patch({summary_rows:rows.filter((_,i)=>i!==index)});
                        if(openRow===index)setOpenRow(null);
                        else if(openRow!==null&&openRow>index)setOpenRow(openRow-1);
                      }}>×</button>
                    </div>
                  </div>

                  {isOpen&&(
                    <div className="pdf-col-item-body">
                      {cells.map((cell,column)=>{
                        const cellKey=index+':'+column;
                        const mode=modeOverrides[cellKey]??inferSourceMode(cell);
                        const span=cell.colSpan??1;
                        const maxSpan=Math.max(1,width-used+span);
                        const update=(change:Partial<PdfSummaryCell>)=>updateRow(index,cells.map((item,i)=>i===column?{...item,...change}:item));

                        const switchMode=(next:SourceMode)=>{
                          setModeOverrides(prev=>({...prev,[cellKey]:next}));
                          if(next==='text'){
                            const nextText=(cell.total_column||cell.text.trim().startsWith('=')||/^\[[a-z][a-z0-9_]{0,40}\]$/.test(cell.text.trim()))?'':cell.text;
                            update({total_column:undefined,text:nextText});
                          }else if(next==='column'){
                            if(!cell.total_column&&!/^\[[a-z][a-z0-9_]{0,40}\]$/.test(cell.text.trim())){
                              update({total_column:undefined,text:''});
                            }
                          }else if(next==='formula'){
                            const raw=cell.text.trim();
                            update({total_column:undefined,text:raw.startsWith('=')?raw:'='});
                          }
                        };

                        const handleColumnPick=(picked:string)=>{
                          if(!picked){
                            update({total_column:undefined,text:''});
                            return;
                          }
                          if(picked.startsWith('sum:')){
                            update({total_column:picked.slice(4),text:''});
                          }else if(picked.startsWith('parent:')){
                            update({total_column:undefined,text:'['+picked.slice(7)+']'});
                          }
                        };

                        return (
                          <div key={column} className="pdf-related-summary-cell">
                            <div className="pdf-related-card-header">
                              <strong>ช่อง {column+1}</strong>
                              {cells.length>1&&(
                                <button type="button" className="pdf-icon-micro danger-text" title="ลบช่องนี้" aria-label={'ลบช่อง '+(column+1)} onClick={()=>updateRow(index,cells.filter((_,i)=>i!==column))}>×</button>
                              )}
                            </div>

                            <div className="pdf-align-field">
                              <span>แหล่งข้อมูล</span>
                              <div className="pdf-align-segment" role="group" aria-label={'แหล่งข้อมูลช่อง '+(column+1)}>
                                <button type="button" aria-pressed={mode==='text'} onClick={()=>switchMode('text')}>ข้อความ</button>
                                <button type="button" aria-pressed={mode==='column'} onClick={()=>switchMode('column')}>คอลัมน์</button>
                                <button type="button" aria-pressed={mode==='formula'} onClick={()=>switchMode('formula')}>สูตร</button>
                              </div>
                            </div>

                            {mode==='text'&&(
                              <label>
                                ข้อความ
                                <input type="text" placeholder="เช่น ยอดรวมสุทธิ, หมายเหตุ" value={cell.text} onChange={event=>update({total_column:undefined,text:event.target.value})}/>
                              </label>
                            )}

                            {mode==='column'&&(
                              <label>
                                เลือกคอลัมน์
                                <SearchSelect aria-label={'เลือกคอลัมน์ช่อง '+(column+1)} value={columnSelectValue(cell)} onChange={event=>handleColumnPick(event.target.value)}>
                                  <option value="">เลือกคอลัมน์...</option>
                                  {related.columns.map(name=>(
                                    <option key={'sum:'+name} value={'sum:'+name}>รวมยอด (ตารางลูก) · {childLabel(name)}</option>
                                  ))}
                                  <option value="parent:id">คอลัมน์แม่ · รหัสแถว</option>
                                  {parentColumns.map(col=>(
                                    <option key={'parent:'+col.name} value={'parent:'+col.name}>คอลัมน์แม่ · {col.label}</option>
                                  ))}
                                </SearchSelect>
                              </label>
                            )}

                            {mode==='formula'&&(
                              <WorkflowFormula
                                label={'สูตรช่อง '+(column+1)}
                                value={cell.text.startsWith('=')?cell.text.slice(1):cell.text}
                                columns={parentColumns}
                                tables={tables}
                                onChange={expr=>update({total_column:undefined,text:expr.trim()?'='+expr.trim():''})}
                              />
                            )}

                            <div className="pdf-summary-cell-footer">
                              <label className="pdf-summary-span">
                                รวมช่อง
                                <input type="number" min={1} max={maxSpan} value={span} onChange={event=>update({colSpan:Math.max(1,Math.min(maxSpan,Math.floor(Number(event.target.value)||1)))})}/>
                              </label>
                              <div className="pdf-align-field">
                                <span>ตัวอักษร</span>
                                <button
                                  type="button"
                                  className="pdf-bold-toggle"
                                  aria-pressed={!!cell.bold}
                                  aria-label={'ตัวหนาช่อง '+(column+1)}
                                  onClick={()=>update({bold:!cell.bold})}
                                >
                                  <strong>B</strong> ตัวหนา
                                </button>
                              </div>
                            </div>
                            <div className="pdf-align-field">
                              <span>จัดตำแหน่งแนวนอน</span>
                              <div className="pdf-align-segment" role="group" aria-label={'จัดข้อความช่อง '+(column+1)}>
                                {ALIGNS.map(a=>(
                                  <button key={a} type="button" aria-pressed={(cell.align??'left')===a} onClick={()=>update({align:a})}>{ALIGN_LABELS[a]}</button>
                                ))}
                              </div>
                            </div>
                            <div className="pdf-align-field">
                              <span>จัดตำแหน่งแนวตั้ง</span>
                              <div className="pdf-align-segment" role="group" aria-label={'จัดแนวตั้งช่อง '+(column+1)}>
                                {VALIGNS.map(v=>(
                                  <button key={v} type="button" aria-pressed={(cell.valign??'top')===v} onClick={()=>update({valign:v})}>{VALIGN_LABELS[v]}</button>
                                ))}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                      <button type="button" className="pdf-mini-btn pdf-related-add-full" disabled={used>=width} onClick={()=>updateRow(index,[...cells,{text:'',align:'right',colSpan:1}])}>+ เพิ่มช่อง</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="pdf-mini-btn pdf-related-add-full"
            disabled={rows.length>=12||width===0}
            onClick={()=>{
              const nextRows=[...rows,width>1
                ?[{text:'',colSpan:width-1,align:'right' as const},{text:'',colSpan:1,align:'right' as const}]
                :[{text:'',colSpan:1,align:'right' as const}]];
              patch({summary_rows:nextRows});
              setOpenRow(nextRows.length-1);
            }}
          >
            + เพิ่มแถวสรุป
          </button>
        </section>
      </div>
    </details>
  );
}
