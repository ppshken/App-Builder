"use client";
import { useState } from 'react';
import ChartTypePicker from './ChartTypePicker';
import DashboardLayoutEditor from './DashboardLayoutEditor';
import IconPicker from './IconPicker';
import Icon from './Icon';
import SearchSelect from './SearchSelect';import type {AppView} from '@/lib/views';import type {Column} from '@/lib/columns';import {displaySettings,ViewDisplay} from '@/lib/view-display';
export default function SpecialViewEditor({view,cols,views=[],busy,onChange,defaultsMode=false,defaults}:{view:AppView;cols:Column[];views?:AppView[];busy:boolean;onChange:(d:ViewDisplay)=>void;defaultsMode?:boolean;defaults?:ViewDisplay}){const [kpiUploading,setKpiUploading]=useState<number|null>(null);const d=displaySettings(view.display,defaults),patch=(p:Partial<ViewDisplay>)=>onChange({...view.display,...p});const choice=(label:string,key:keyof ViewDisplay,options:(readonly [string|number,string])[])=> <div className="field"><label>{label}<SearchSelect aria-label={label} disabled={busy} value={String(d[key])} onChange={e=>patch({...(key==='map_location'?{map_lat:'',map_lng:''}:{}),[key]:['map_zoom','calendar_week_start','dashboard_columns'].includes(key)?Number(e.target.value):e.target.value})}>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</SearchSelect></label></div>;const column=(label:string,key:keyof ViewDisplay,types?:string[])=>!defaultsMode&&choice(label,key,[['','เลือกคอลัมน์'],...cols.filter(c=>!types||types.includes(c.type)).map(c=>[c.name,c.label] as const)]);const number=(label:string,key:keyof ViewDisplay,min:number,max:number)=> <div className="field"><label>{label}<input aria-label={label} type="number" min={min} max={max} disabled={busy} value={Number(d[key])} onChange={e=>patch({[key]:Number(e.target.value)})}/></label><small className="hint">{min}–{max}</small></div>;const toggle=(label:string,key:keyof ViewDisplay)=><label className="display-check"><input type="checkbox" checked={!!d[key]} disabled={busy} onChange={e=>patch({[key]:e.target.checked})}/>{label}</label>;
return <section className="special-view-settings"><h3>{({map:'ตั้งค่าแผนที่',chart:'ตั้งค่ากราฟ',calendar:'ตั้งค่าปฏิทิน',dashboard:'จัดหน้าแดชบอร์ด'} as any)[view.kind]}</h3>
{view.kind==='map'&&<>{!defaultsMode&&choice('View แสดงข้อมูลใต้แผนที่','map_data_view',[['','รายการตำแหน่งมาตรฐาน'],...views.filter(v=>v.name!==view.name&&v.table_name===view.table_name&&['table','list'].includes(v.kind)&&v.position!=='inline').map(v=>[v.name,v.label] as const)])}{column('พิกัด (Lat, Long)','map_location',['latlong'])}{column('รูปภาพของจุด (ไม่บังคับ)','map_image',['image'])}{!defaultsMode&&!d.map_location&&d.map_lat&&d.map_lng&&<p className="hint">แผนที่เดิมยังใช้พิกัดสองช่องได้ เลือกช่องชนิดพิกัดเพื่อเปลี่ยนมาใช้ช่องเดียว</p>}{column('ชื่อจุดบนแผนที่','map_title')}{choice('การวางแผนที่และรายการ','map_layout',[['split','แผนที่คู่รายการ · มือถือเรียงแนวตั้ง'],['stack','แผนที่เหนือรายการ'],['map_only','แผนที่อย่างเดียว']])}{choice('โทนพื้นแผนที่','map_style',[['standard','สีมาตรฐาน'],['muted','สีอ่อน'],['grayscale','ขาวดำ']])}{choice('รูปแบบหมุด','map_marker',[['pin','หมุด'],['dot','จุดวงกลม'],['number','หมายเลข']])}{number('ขนาดหมุด','map_marker_size',8,20)}<div className="field"><label>สีหมุด<input aria-label="สีหมุด" type="color" disabled={busy} value={d.map_marker_color||'#2563eb'} onChange={e=>patch({map_marker_color:e.target.value})}/></label><button type="button" disabled={busy||!d.map_marker_color} onClick={()=>patch({map_marker_color:''})}>ใช้สีธีมของแอป</button><small className="hint">{d.map_marker_color||'อัตโนมัติ · ใช้สีธีมของแอป'}</small></div>{number('ความโค้งมุมแผนที่','map_radius',0,24)}{toggle('แสดงพิกัดในรายการและป๊อปอัป','map_show_coordinates')}{toggle('แสดงสรุปจำนวนจุด','map_show_summary')}{toggle('ซูมด้วยล้อเมาส์','map_scroll_zoom')}{number('ระดับซูมแผนที่','map_zoom',1,19)}{number('ความสูงแผนที่','map_height',240,800)}{toggle('ปรับกรอบให้เห็นทุกจุดอัตโนมัติ','map_fit')}<p className="hint">พิกัดช่องเดียว เช่น 13.7097601,100.8135513 · ละติจูด −90 ถึง 90 · ลองจิจูด −180 ถึง 180 · แผนที่พื้นหลังใช้ OpenStreetMap ต้องเชื่อมต่ออินเทอร์เน็ต พิกัดที่ไม่ถูกต้องจะไม่แสดง</p></>}
{view.kind==='chart'&&<>
<details className="advanced-settings" open><summary>ข้อมูลและรูปแบบกราฟ</summary>
<div className="field"><label>รูปแบบกราฟ</label><ChartTypePicker value={d.chart_type} disabled={busy} onChange={chart_type=>patch({chart_type})}/></div>
{column('แบ่งกลุ่มหลักตาม (แกน X / หมวดหมู่)','chart_category')}
{['stacked_bar','grouped_bar'].includes(d.chart_type)&&column('แบ่งกลุ่มย่อย / ซีรีส์ (ไม่บังคับ)','chart_series')}
{(defaultsMode||cols.some(c=>(c.name===d.chart_category||c.name===d.chart_series)&&c.type==='user'))&&choice('รูปแบบแสดงผู้ใช้งานบนกราฟ','chart_user_display',[
  ['avatar_nickname_name','รูป + ชื่อเล่น + ชื่อจริง (ตั้งต้น)'],
  ['avatar_nickname','รูป + ชื่อเล่น'],
  ['avatar_name','รูป + ชื่อจริง'],
  ['avatar','เฉพาะรูปโปรไฟล์'],
  ['nickname_name','ชื่อเล่น + ชื่อจริง (ไม่มีรูป)'],
  ['nickname','เฉพาะชื่อเล่น'],
  ['name','เฉพาะชื่อจริง'],
])}
{choice('จัดกลุ่มวันที่อัตโนมัติ','chart_date_bucket',[['none','ไม่จัดกลุ่ม (ใช้ค่าตามจริง)'],['day','รายวัน (YYYY-MM-DD)'],['week','รายสัปดาห์'],['month','รายเดือน (YYYY-MM)'],['quarter','รายไตรมาส (Q1–Q4)'],['year','รายปี (YYYY)']])}
{choice('คำนวณยอดกราฟ','chart_aggregate',[['count','นับรายการ (Count)'],['sum','ผลรวม (Sum)'],['avg','ค่าเฉลี่ย (Average)'],['min','ค่าต่ำสุด (Min)'],['max','ค่าสูงสุด (Max)']])}
{d.chart_aggregate!=='count'&&column('คอลัมน์ค่าตัวเลข','chart_value',['number','decimal','price','percent','rating'])}
{choice('เรียงกลุ่มกราฟ','chart_sort',[['value_desc','ยอดมากไปน้อย'],['value_asc','ยอดน้อยไปมาก'],['label','ชื่อกลุ่ม ก→ฮ / A→Z'],['label_desc','ชื่อกลุ่ม ฮ→ก / Z→A']])}
{number('จำนวนกลุ่มกราฟสูงสุด','chart_limit',1,100)}
{toggle('รวมกลุ่มที่เกินจำนวนสูงสุดเป็น "อื่นๆ"','chart_other_bucket')}
</details>

<details className="advanced-settings" open><summary>สีสันและสไตล์สมัยใหม่</summary>
{choice('ชุดสีกราฟ (Palette)','chart_palette',[
  ['vibrant','สดใส Modern (Vibrant)'],
  ['theme','ตามสีธีมแอป (Theme)'],
  ['ocean','โทนน้ำทะเล (Ocean)'],
  ['sunset','โทนพระอาทิตย์ตก (Sunset)'],
  ['forest','โทนธรรมชาติ (Forest)'],
  ['pastel','พาสเทลนุ่มนวล (Pastel)'],
  ['monochrome','สีเดียวไล่เฉด (Monochrome)'],
])}
<div className="field"><label>สีหลักแบบกำหนดเอง (#RRGGBB)<span className="decoration-color-input"><input aria-label="สีกราฟ" placeholder="ใช้สีธีม/ชุดสีเมื่อเว้นว่าง" value={d.chart_color} maxLength={7} disabled={busy} onChange={e=>patch({chart_color:e.target.value})}/><input aria-label="เลือกสีกราฟ" type="color" disabled={busy} value={/^#[a-f0-9]{6}$/i.test(d.chart_color)?d.chart_color:'#3b82f6'} onChange={e=>patch({chart_color:e.target.value})}/><button type="button" disabled={busy||!d.chart_color} onClick={()=>patch({chart_color:''})}>ล้าง</button></span></label></div>
{toggle('ไล่เฉดสี (Gradient Fill)','chart_gradient')}
{['bar','horizontal','stacked_bar','grouped_bar'].includes(d.chart_type)&&number('ความโค้งมุมแท่ง (px)','chart_radius',0,20)}
{['line','area'].includes(d.chart_type)&&<>
  {choice('ลักษณะเส้นกราฟ','chart_curve',[['smooth','โค้งนุ่มนวล (Smooth)'],['linear','เส้นตรง (Linear)'],['step','ขั้นบันได (Step)']])}
  {number('ความหนาเส้น (px)','chart_stroke_width',1,6)}
  {toggle('แสดงจุดข้อมูลบนเส้น','chart_show_dots')}
</>}
{d.chart_type==='radar'&&number('ความหนาเส้น (px)','chart_stroke_width',1,6)}
{number('ความสูงกราฟ (px)','chart_height',240,800)}
</details>

<details className="advanced-settings"><summary>ตัวเลข ป้ายกำกับ แกน และเส้นเป้าหมาย</summary>
{toggle('แสดงยอดบนกราฟ','chart_labels')}
{toggle('แสดงเปอร์เซ็นต์สัดส่วน (%)','chart_show_percent')}
{choice('รูปแบบตัวเลข','chart_number_format',[['standard','ปกติ (1,250.50)'],['compact','ย่อ (1.2K / 3.5M)'],['currency','สกุลเงิน (฿1,250)'],['percent','เปอร์เซ็นต์ (85%)']])}
<div className="field"><label>คำนำหน้าตัวเลข (Prefix)<input aria-label="คำนำหน้าตัวเลข" maxLength={20} placeholder="เช่น ฿ หรือ $" disabled={busy} value={d.chart_value_prefix||''} onChange={e=>patch({chart_value_prefix:e.target.value})}/></label></div>
<div className="field"><label>หน่วยต่อท้ายตัวเลข (Suffix)<input aria-label="หน่วยต่อท้ายตัวเลข" maxLength={20} placeholder="เช่น คัน, คะแนน, บาท" disabled={busy} value={d.chart_value_suffix||''} onChange={e=>patch({chart_value_suffix:e.target.value})}/></label></div>
{toggle('แสดงเส้นกริดและสเกลแกน Y','chart_grid')}
<div className="field"><label>ชื่อแกน X (ไม่บังคับ)<input aria-label="ชื่อแกน X" maxLength={80} placeholder="เช่น เดือน / แผนก" disabled={busy} value={d.chart_x_title||''} onChange={e=>patch({chart_x_title:e.target.value})}/></label></div>
<div className="field"><label>ชื่อแกน Y (ไม่บังคับ)<input aria-label="ชื่อแกน Y" maxLength={80} placeholder="เช่น จำนวนรถ / คะแนนเฉลี่ย" disabled={busy} value={d.chart_y_title||''} onChange={e=>patch({chart_y_title:e.target.value})}/></label></div>
<div className="field"><label>ค่าเป้าหมาย / เส้นอ้างอิง (ใช้กับ Gauge ด้วย)<input aria-label="ค่าเป้าหมายกราฟ" type="number" step="any" placeholder="เว้นว่างหากไม่แสดง" disabled={busy} value={d.chart_target??''} onChange={e=>patch({chart_target:e.target.value===''?null:Number(e.target.value)})}/></label></div>
<div className="field"><label>ป้ายชื่อเส้นเป้าหมาย<input aria-label="ป้ายเส้นเป้าหมาย" maxLength={40} placeholder="เป้าหมาย" disabled={busy} value={d.chart_target_label||''} onChange={e=>patch({chart_target_label:e.target.value})}/></label></div>
</details>

<details className="advanced-settings"><summary>แถบสรุป KPI และคำอธิบายสี (Legend)</summary>
{toggle('แสดงแถบการ์ดสรุป KPI ด้านบน','chart_show_summary')}
{d.chart_show_summary&&!defaultsMode&&<div className="chart-kpi-editor">
  <div className="chart-kpi-editor-head">
    <strong>การ์ด KPI กำหนดเอง ({(d.chart_kpi_cards||[]).length}/8)</strong>
    <button type="button" className="primary" disabled={busy||(d.chart_kpi_cards||[]).length>=8} onClick={()=>patch({chart_kpi_cards:[...(d.chart_kpi_cards||[]),{label:'ยอดรวมรายการ',aggregate:'count',column:'',prefix:'',suffix:'',color:'#2563eb',color_end:'',style:'plain',accent_pos:'top',icon:'',icon_image:'',icon_position:'left',value_size:'md',align:'left'}]})}>+ เพิ่มการ์ด KPI</button>
  </div>
  {!(d.chart_kpi_cards||[]).length&&<small className="hint">ไม่กำหนด = แสดง 3 การ์ดอัตโนมัติ (ยอดรวม, เฉลี่ยต่อกลุ่ม, สูงสุด)</small>}
  {(d.chart_kpi_cards||[]).map((card,idx)=>{
    const updateCard=(p:Partial<typeof card>)=>patch({chart_kpi_cards:(d.chart_kpi_cards||[]).map((c,i)=>i===idx?{...c,...p}:c)});
    const numCols=cols.filter(c=>['number','decimal','price','percent','rating'].includes(c.type));
    const aggText={count:'Count',sum:'Sum',avg:'Avg',max:'Max',min:'Min'}[card.aggregate];
    async function uploadIcon(file:File){
      setKpiUploading(idx);
      try{
        const fd=new FormData();fd.set('file',file);fd.set('purpose','kpi_icon');
        const r=await fetch('/api/images',{method:'POST',body:fd}),j=await r.json();
        if(r.ok&&j.url)updateCard({icon_image:j.url});
      }finally{setKpiUploading(null);}
    }
    return <details className="chart-kpi-full-card" key={idx} open={idx===(d.chart_kpi_cards||[]).length-1}>
      <summary className="chart-kpi-full-summary">
        <span className="chart-kpi-swatch" style={{background:card.color||'var(--accent)'}}/>
        {card.icon_image?<img className="chart-kpi-mini-img" src={card.icon_image} alt=""/>:card.icon?<Icon name={card.icon as any} width="15" height="15"/>:null}
        <strong className="chart-kpi-sum-title">{card.label||`การ์ดที่ ${idx+1}`}</strong>
        <span className="badge">{aggText}</span>
        <button type="button" className="chart-kpi-del-btn" aria-label={`ลบการ์ดที่ ${idx+1}`} title="ลบการ์ด" disabled={busy} onClick={e=>{e.preventDefault();e.stopPropagation();patch({chart_kpi_cards:(d.chart_kpi_cards||[]).filter((_,i)=>i!==idx)});}}>×</button>
      </summary>
      <div className="chart-kpi-full-body">
        <div className="chart-kpi-grid-2">
          <div className="field"><label>ชื่อการ์ด<input aria-label={`ชื่อการ์ด KPI ${idx+1}`} maxLength={80} disabled={busy} value={card.label} placeholder="เช่น คะแนนเฉลี่ยรวม" onChange={e=>updateCard({label:e.target.value})}/></label></div>
          <div className="field"><label>วิธีสรุป<select aria-label={`วิธีสรุป KPI ${idx+1}`} disabled={busy} value={card.aggregate} onChange={e=>updateCard({aggregate:e.target.value as typeof card.aggregate,column:e.target.value==='count'?'':card.column})}><option value="count">นับรายการ (Count)</option><option value="sum">ผลรวม (Sum)</option><option value="avg">ค่าเฉลี่ย (Average)</option><option value="max">ค่าสูงสุด (Max)</option><option value="min">ค่าต่ำสุด (Min)</option></select></label></div>
        </div>
        {card.aggregate!=='count'&&<div className="field"><label>คอลัมน์ตัวเลข<select aria-label={`คอลัมน์ KPI ${idx+1}`} disabled={busy} value={card.column||''} onChange={e=>updateCard({column:e.target.value})}><option value="">ใช้คอลัมน์ค่าของกราฟ</option>{numCols.map(c=><option key={c.name} value={c.name}>{c.label}</option>)}</select></label></div>}
        <div className="chart-kpi-grid-2">
          <div className="field"><label>คำนำหน้า (Prefix)<input aria-label={`คำนำหน้า KPI ${idx+1}`} maxLength={20} disabled={busy} value={card.prefix||''} placeholder="เช่น ฿" onChange={e=>updateCard({prefix:e.target.value})}/></label></div>
          <div className="field"><label>หน่วยต่อท้าย (Suffix)<input aria-label={`หน่วย KPI ${idx+1}`} maxLength={20} disabled={busy} value={card.suffix||''} placeholder="เช่น คัน, คะแนน" onChange={e=>updateCard({suffix:e.target.value})}/></label></div>
        </div>
        <div className="chart-kpi-grid-2">
          <div className="field"><label>รูปแบบพื้นหลัง<select aria-label={`รูปแบบพื้นหลัง KPI ${idx+1}`} disabled={busy} value={card.style||'plain'} onChange={e=>updateCard({style:e.target.value as typeof card.style})}><option value="plain">พื้นขาว · แถบสี</option><option value="soft">พื้นสีอ่อน (Soft)</option><option value="gradient">พื้นหลังไล่เฉด (Gradient)</option><option value="filled">พื้นสีเต็มการ์ด (Filled)</option></select></label></div>
          <div className="field"><label>ตำแหน่งแถบสี<select aria-label={`ตำแหน่งแถบสี KPI ${idx+1}`} disabled={busy||['gradient','filled'].includes(card.style||'plain')} value={card.accent_pos||'top'} onChange={e=>updateCard({accent_pos:e.target.value as typeof card.accent_pos})}><option value="top">ด้านบน</option><option value="left">ด้านซ้าย</option><option value="right">ด้านขวา</option><option value="none">ไม่มีแถบสี</option></select></label></div>
        </div>
        <div className="chart-kpi-grid-2">
          <div className="field"><label>สีหลัก (#RRGGBB)<span className="decoration-color-input"><input aria-label={`สีหลัก KPI ${idx+1}`} maxLength={7} disabled={busy} placeholder="#2563eb" value={card.color||''} onChange={e=>updateCard({color:e.target.value})}/><input type="color" disabled={busy} value={/^#[a-f0-9]{6}$/i.test(card.color||'')?card.color!:'#2563eb'} onChange={e=>updateCard({color:e.target.value})}/></span></label></div>
          {card.style==='gradient'?<div className="field"><label>สีปลายทาง Gradient<span className="decoration-color-input"><input aria-label={`สีปลายทาง KPI ${idx+1}`} maxLength={7} disabled={busy} placeholder="อัตโนมัติ" value={card.color_end||''} onChange={e=>updateCard({color_end:e.target.value})}/><input type="color" disabled={busy} value={/^#[a-f0-9]{6}$/i.test(card.color_end||'')?card.color_end!:'#7c3aed'} onChange={e=>updateCard({color_end:e.target.value})}/></span></label></div>:<div className="field"><label>ขนาดตัวเลข<select aria-label={`ขนาดตัวเลข KPI ${idx+1}`} disabled={busy} value={card.value_size||'md'} onChange={e=>updateCard({value_size:e.target.value as typeof card.value_size})}><option value="sm">เล็ก (18px)</option><option value="md">กลาง (22px)</option><option value="lg">ใหญ่ (28px)</option><option value="xl">ใหญ่มาก (34px)</option></select></label></div>}
        </div>
        <div className="chart-kpi-grid-2">
          {card.style==='gradient'&&<div className="field"><label>ขนาดตัวเลข<select aria-label={`ขนาดตัวเลข KPI ${idx+1}`} disabled={busy} value={card.value_size||'md'} onChange={e=>updateCard({value_size:e.target.value as typeof card.value_size})}><option value="sm">เล็ก (18px)</option><option value="md">กลาง (22px)</option><option value="lg">ใหญ่ (28px)</option><option value="xl">ใหญ่มาก (34px)</option></select></label></div>}
          <div className="field"><label>การจัดแนวข้อความ<select aria-label={`จัดแนว KPI ${idx+1}`} disabled={busy} value={card.align||'left'} onChange={e=>updateCard({align:e.target.value as typeof card.align})}><option value="left">ชิดซ้าย</option><option value="center">กึ่งกลาง</option><option value="right">ชิดขวา</option></select></label></div>
          <div className="field"><label>ตำแหน่งไอคอน<select aria-label={`ตำแหน่งไอคอน KPI ${idx+1}`} disabled={busy} value={card.icon_position||'left'} onChange={e=>updateCard({icon_position:e.target.value as typeof card.icon_position})}><option value="left">ด้านซ้าย</option><option value="right">ด้านขวา</option><option value="top">ด้านบน</option></select></label></div>
        </div>
        <div className="field">
          <label>รูปภาพไอคอน (URL หรืออัปโหลด)</label>
          <div className="chart-kpi-img-row">
            <input aria-label={`URL รูปไอคอน KPI ${idx+1}`} maxLength={500} disabled={busy} placeholder="https://... หรืออัปโหลดรูป" value={card.icon_image||''} onChange={e=>updateCard({icon_image:e.target.value})}/>
            <label className="button chart-kpi-upload-btn">{kpiUploading===idx?'กำลังอัปโหลด…':'อัปโหลดรูป'}<input type="file" accept="image/*" hidden disabled={busy||kpiUploading===idx} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void uploadIcon(f);}}/></label>
            {card.icon_image&&<button type="button" disabled={busy} onClick={()=>updateCard({icon_image:''})}>ล้าง</button>}
          </div>
        </div>
        <details className="decoration-icon-settings">
          <summary>{card.icon&&<Icon name={card.icon as any} width="16" height="16"/>}เลือกไอคอนการ์ด{card.icon&&<small> · {card.icon}</small>}</summary>
          <IconPicker value={card.icon||''} disabled={busy} onChange={icon=>updateCard({icon})}/>
          {card.icon&&<button type="button" disabled={busy} onClick={()=>updateCard({icon:''})}>ไม่แสดงไอคอน</button>}
        </details>
      </div>
    </details>;
  })}
</div>}
{choice('ตำแหน่งคำอธิบายสี (Legend)','chart_legend',[['bottom','ด้านล่างกราฟ'],['scroll','แนวนอน เลื่อนได้'],['right','ด้านขวากราฟ'],['top','ด้านบนกราฟ'],['none','ซ่อน Legend']])}
<div className="field"><label>คำอธิบายใต้หัวข้อกราฟ (ไม่บังคับ)<input aria-label="คำอธิบายกราฟ" maxLength={120} placeholder="เช่น สรุปผลการตรวจสภาพรถบัสประจำเดือน" disabled={busy} value={d.chart_subtitle||''} onChange={e=>patch({chart_subtitle:e.target.value})}/></label></div>
</details>

<details className="advanced-settings" open><summary>การคลิกกราฟและรูปแบบ Modal ข้อมูลต้นทาง</summary>
{!defaultsMode&&choice('เมื่อคลิกแท่งหรือกลุ่มกราฟ','chart_click_mode',[['modal','แสดง Modal ข้อมูลต้นทาง (ตั้งต้น)'],['view','เปิด View ของตารางนี้ (พร้อมตัวกรองจากกราฟและแดชบอร์ด)']])}
{!defaultsMode&&d.chart_click_mode==='view'&&<>
  {choice('เลือก View ปลายทาง','chart_click_view',[['','-- เลือก View ของตารางนี้ --'],...views.filter(v=>v.name!==view.name&&v.table_name===view.table_name&&v.position!=='inline'&&['table','list','kanban','gallery','timeline','pivot','map','calendar'].includes(v.kind)).map(v=>[v.name,v.label] as const)])}
  <p className="hint">เมื่อคลิกแท่งหรือกลุ่มบนกราฟ ระบบจะเปิด View ที่เลือกพร้อมส่งตัวกรองของกลุ่มที่คลิกและตัวกรองทั้งหมดจากแดชบอร์ดไปด้วยอัตโนมัติ (หากไม่ได้เลือก View จะแสดง Modal แทน)</p>
</>}
{choice('รูปแบบแสดงข้อมูลใน Modal','chart_modal_layout',[['list','รายการพร้อมรายละเอียด (List)'],['table','ตารางข้อมูล (Table)'],['cards','การ์ดข้อมูล (Cards)'],['compact','รายการแบบย่อ (เฉพาะชื่อแถว)']])}
{!defaultsMode&&d.chart_modal_layout!=='compact'&&<div className="field">
  <label>คอลัมน์ที่แสดงใน Modal (ไม่เกิน 12 คอลัมน์)</label>
  <div className="chart-modal-cols-picker">
    {cols.map(c=>{
      const picked=(d.chart_modal_columns||[]).includes(c.name);
      return <label key={c.name} className={'chart-modal-col-chip'+(picked?' is-picked':'')}>
        <input type="checkbox" disabled={busy||(!picked&&(d.chart_modal_columns||[]).length>=12)} checked={picked} onChange={e=>{
          const cur=d.chart_modal_columns||[];
          patch({chart_modal_columns:e.target.checked?[...cur,c.name]:cur.filter(x=>x!==c.name)});
        }}/>
        <span>{c.label}</span>
      </label>;
    })}
  </div>
  <small className="hint">{(d.chart_modal_columns||[]).length?`เลือกแล้ว ${(d.chart_modal_columns||[]).length} คอลัมน์`:'ไม่เลือก = แสดง 5 คอลัมน์แรกของตารางโดยอัตโนมัติ'}</small>
</div>}
</details>
<p className="hint">คำนวณจากทุกแถวที่มีสิทธิ์เห็นในตารางหรือ Slice สูงสุด 100,000 รายการ · กดกลุ่มหรือแท่งเพื่อดูรายการต้นทาง · รองรับดาวน์โหลดรูป SVG</p>
</>}
{view.kind==='calendar'&&<>{column('วันเริ่มกิจกรรม','calendar_start',['date','datetime'])}{column('วันสิ้นสุดกิจกรรม (ไม่บังคับ)','calendar_end',['date','datetime'])}{column('ชื่อกิจกรรม','calendar_title')}{column('แบ่งสีกิจกรรมตาม','calendar_color')}{choice('มุมมองปฏิทินตั้งต้น','calendar_mode',[['month','เดือน'],['week','สัปดาห์'],['day','วัน'],['agenda','รายการนัดหมาย']])}{choice('วันแรกของสัปดาห์','calendar_week_start',[[1,'จันทร์'],[0,'อาทิตย์']])}{toggle('แสดงเวลาของกิจกรรม','calendar_show_time')}<p className="hint">แสดงเวลาไทย (กรุงเทพฯ) · กดกิจกรรมเพื่อดูรายละเอียด · วันที่สิ้นสุดรวมวันนั้น ส่วนวัน–เวลาสิ้นสุดใช้ก่อนเวลาสิ้นสุด</p></>}
{view.kind==='dashboard'&&<DashboardLayoutEditor view={view} views={views} busy={busy} onChange={onChange} defaultsMode={defaultsMode} defaults={defaults}/>}
</section>;}
