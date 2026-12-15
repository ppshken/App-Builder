import {validateDashboardLayout} from './dashboard-layout';
import {parseExpression,references} from './expression';
import {customNodes,customNodeTargetError,customExpressions} from './custom-page';
import type {Column} from './columns';
import type {ViewDisplay} from './view-display';

export const SPECIAL_COLUMN_KEYS=['map_location','map_image','map_lat','map_lng','map_title','chart_category','chart_series','chart_value','calendar_start','calendar_end','calendar_title','calendar_color'] as const;

export function validateSpecialDisplay(d:ViewDisplay,cols:Column[]){
  validateDashboardLayout(d);
  if(d.map_data_view!==undefined&&(typeof d.map_data_view!=='string'||d.map_data_view!==''&&!/^[a-z][a-z0-9_]{0,40}$/.test(d.map_data_view)))throw Error('กรุณาเลือก View สำหรับข้อมูลแผนที่');
  if(d.chart_click_view!==undefined&&(typeof d.chart_click_view!=='string'||d.chart_click_view!==''&&!/^[a-z][a-z0-9_]{0,40}$/.test(d.chart_click_view)))throw Error('กรุณาเลือก View ปลายทางเมื่อคลิกกราฟให้ถูกต้อง');
  if(d.chart_modal_columns!==undefined&&(!Array.isArray(d.chart_modal_columns)||d.chart_modal_columns.length>12||new Set(d.chart_modal_columns).size!==d.chart_modal_columns.length||d.chart_modal_columns.some(n=>typeof n!=='string'||!cols.some(c=>c.name===n))))throw Error('คอลัมน์ใน Modal ข้อมูลต้นทางของกราฟเลือกได้ไม่เกิน 12 คอลัมน์และห้ามซ้ำ');
  for(const key of SPECIAL_COLUMN_KEYS){const value=d[key];if(value!==undefined&&(typeof value!=='string'||value!==''&&value!=='id'&&!cols.some(c=>c.name===value)))throw Error('คอลัมน์ของแผนที่ กราฟ หรือปฏิทินไม่ถูกต้อง กรุณาเลือกจากตารางนี้');}
  for(const key of ['map_lat','map_lng'] as const)if(d[key]&&d[key]!=='id'&&!cols.some(c=>c.name===d[key]&&['number','decimal'].includes(c.type)))throw Error('พิกัดต้องเป็นคอลัมน์ตัวเลข');
  if(d.chart_value&&d.chart_value!=='id'&&!cols.some(c=>c.name===d.chart_value&&['number','decimal','price','percent','rating'].includes(c.type)))throw Error('ค่ากราฟต้องเป็นคอลัมน์ตัวเลข ราคา เปอร์เซ็นต์ หรือคะแนน');
  if(d.map_location&&!cols.some(c=>c.name===d.map_location&&c.type==='latlong'))throw Error('แผนที่: เลือกคอลัมน์ชนิดพิกัด (Lat, Long)');
  if(d.map_image&&!cols.some(c=>c.name===d.map_image&&c.type==='image'))throw Error('รูปจุดบนแผนที่ต้องเป็นคอลัมน์รูปภาพ');
  for(const key of ['calendar_start','calendar_end'] as const)if(d[key]&&!cols.some(c=>c.name===d[key]&&['date','datetime'].includes(c.type)))throw Error('วันเริ่มและวันสิ้นสุดต้องเป็นคอลัมน์วันที่หรือวัน–เวลา');
  for(const [key,choices]of Object.entries({
    map_layout:['stack','split','map_only'],map_style:['standard','muted','grayscale'],map_marker:['pin','dot','number'],
    chart_type:['bar','horizontal','stacked_bar','grouped_bar','line','area','pie','donut','polar','radar','funnel','lollipop','treemap','gauge'],
    chart_aggregate:['count','sum','avg','min','max'],
    chart_date_bucket:['none','day','week','month','quarter','year'],
    chart_sort:['label','label_desc','value_asc','value_desc'],
    chart_palette:['theme','vibrant','ocean','sunset','forest','pastel','monochrome'],
    chart_curve:['smooth','linear','step'],
    chart_number_format:['standard','compact','currency','percent'],
    chart_legend:['bottom','scroll','right','top','none'],
    chart_click_mode:['modal','view'],
    chart_modal_layout:['list','table','cards','compact'],
    chart_user_display:['avatar_nickname_name','avatar_nickname','avatar_name','avatar','nickname_name','nickname','name'],
    calendar_mode:['month','week','day','agenda'],
    dashboard_layout:['auto','stack','grid','tabs'],
  })){const v=(d as Record<string,unknown>)[key];if(v!==undefined&&!choices.includes(String(v)))throw Error('ตัวเลือกรูปแบบแผนที่ กราฟ ปฏิทิน หรือแดชบอร์ดไม่ถูกต้อง');}
  for(const [key,min,max] of [['map_marker_size',8,20],['map_radius',0,24],['map_zoom',1,19],['map_height',240,800],['chart_height',240,800],['chart_limit',1,100],['chart_radius',0,20],['chart_stroke_width',1,6],['dashboard_columns',1,3],['dashboard_gap',0,40],['dashboard_height',240,1000]] as const){const v=d[key];if(v!==undefined&&(typeof v!=='number'||!Number.isInteger(v)||v<min||v>max))throw Error('ขนาดหรือจำนวนรายการของ View ต้องอยู่ในช่วงที่กำหนด');}
  if(d.chart_target!==undefined&&d.chart_target!==null&&(typeof d.chart_target!=='number'||!Number.isFinite(d.chart_target)))throw Error('ค่าเป้าหมายของกราฟต้องเป็นตัวเลข');
  for(const key of ['chart_subtitle','chart_x_title','chart_y_title','chart_value_prefix','chart_value_suffix','chart_target_label'] as const){
    const v=d[key];if(v!==undefined&&(typeof v!=='string'||v.length>120))throw Error('ข้อความตั้งค่ากราฟต้องไม่เกิน 120 ตัวอักษร');
  }
  for(const key of ['map_show_coordinates','map_show_summary','map_scroll_zoom','map_fit','chart_labels','chart_other_bucket','chart_gradient','chart_show_dots','chart_show_percent','chart_grid','chart_show_summary','calendar_show_time','dashboard_titles'] as const)if(d[key]!==undefined&&typeof d[key]!=='boolean')throw Error('ตัวเลือกแสดงผลต้องเป็นเปิดหรือปิด');
  if(d.calendar_week_start!==undefined&&![0,1].includes(d.calendar_week_start))throw Error('วันเริ่มสัปดาห์ต้องเป็นอาทิตย์หรือจันทร์');
  if(d.map_marker_color!==undefined&&(typeof d.map_marker_color!=='string'||d.map_marker_color!==''&&!/^#[a-f0-9]{6}$/i.test(d.map_marker_color)))throw Error('สีหมุดต้องเป็นรหัสสี เช่น #2563eb');
  if(d.chart_color!==undefined&&(typeof d.chart_color!=='string'||d.chart_color!==''&&!/^#[a-f0-9]{6}$/i.test(d.chart_color)))throw Error('สีกราฟต้องเป็นรหัสสี เช่น #2563eb');
  if(d.chart_kpi_cards!==undefined){
    if(!Array.isArray(d.chart_kpi_cards)||d.chart_kpi_cards.length>8)throw Error('การ์ดสรุป KPI เพิ่มได้สูงสุด 8 การ์ด');
    for(const card of d.chart_kpi_cards){
      if(!card||typeof card!=='object'||typeof card.label!=='string'||card.label.length>80)throw Error('ชื่อการ์ด KPI ไม่ถูกต้อง');
      if(!['count','sum','avg','min','max'].includes(card.aggregate))throw Error('วิธีสรุปของการ์ด KPI ไม่ถูกต้อง');
      if(card.column&&card.column!==''&&!cols.some(c=>c.name===card.column&&['number','decimal','price','percent','rating'].includes(c.type)))throw Error('คอลัมน์ตัวเลขของการ์ด KPI ไม่ถูกต้อง');
      if(card.prefix!==undefined&&(typeof card.prefix!=='string'||card.prefix.length>20))throw Error('คำนำหน้าของการ์ด KPI ต้องไม่เกิน 20 ตัวอักษร');
      if(card.suffix!==undefined&&(typeof card.suffix!=='string'||card.suffix.length>20))throw Error('หน่วยของการ์ด KPI ต้องไม่เกิน 20 ตัวอักษร');
      if(card.color!==undefined&&card.color!==''&&(typeof card.color!=='string'||!/^#[a-f0-9]{6}$/i.test(card.color)))throw Error('สีของการ์ด KPI ต้องเป็นรหัสสี เช่น #2563eb');
      if(card.color_end!==undefined&&card.color_end!==''&&(typeof card.color_end!=='string'||!/^#[a-f0-9]{6}$/i.test(card.color_end)))throw Error('สีปลายทาง Gradient ของการ์ด KPI ต้องเป็นรหัสสี เช่น #7c3aed');
      if(card.style!==undefined&&!['plain','soft','gradient','filled'].includes(card.style))throw Error('รูปแบบพื้นหลังการ์ด KPI ไม่ถูกต้อง');
      if(card.accent_pos!==undefined&&!['top','left','right','none'].includes(card.accent_pos))throw Error('ตำแหน่งแถบสีการ์ด KPI ไม่ถูกต้อง');
      if(card.icon!==undefined&&(typeof card.icon!=='string'||card.icon.length>60))throw Error('ไอคอนของการ์ด KPI ไม่ถูกต้อง');
      if(card.icon_image!==undefined&&(typeof card.icon_image!=='string'||card.icon_image.length>500))throw Error('รูปภาพไอคอนของการ์ด KPI ไม่ถูกต้อง');
      if(card.icon_position!==undefined&&!['left','right','top'].includes(card.icon_position))throw Error('ตำแหน่งไอคอนของการ์ด KPI ไม่ถูกต้อง');
      if(card.value_size!==undefined&&!['sm','md','lg','xl'].includes(card.value_size))throw Error('ขนาดตัวอักษรของการ์ด KPI ไม่ถูกต้อง');
      if(card.align!==undefined&&!['left','center','right'].includes(card.align))throw Error('การจัดแนวของการ์ด KPI ไม่ถูกต้อง');
    }
  }
  if(d.dashboard_views!==undefined&&(!Array.isArray(d.dashboard_views)||d.dashboard_views.length>8||new Set(d.dashboard_views).size!==d.dashboard_views.length||d.dashboard_views.some(n=>typeof n!=='string'||!/^[a-z][a-z0-9_]{0,40}$/.test(n))))throw Error('แดชบอร์ดเลือกได้ไม่เกิน 8 View และห้ามเลือกซ้ำ');
  if(d.dashboard_filters_enabled!==undefined&&typeof d.dashboard_filters_enabled!=='boolean')throw Error('การเปิด–ปิดตัวกรองแดชบอร์ดไม่ถูกต้อง');
  const checkTargets=(targets:unknown,label:string)=>{
    if(!Array.isArray(targets)||targets.length>8)throw Error(`${label}: เชื่อมได้ไม่เกิน 8 View`);
    const seen=new Set<string>();
    for(const t of targets){
      if(!t||typeof t!=='object'||typeof (t as any).view!=='string'||!/^[a-z][a-z0-9_]{0,40}$/.test((t as any).view))throw Error(`${label}: กรุณาเลือก View ให้ถูกต้อง`);
      if(typeof (t as any).column!=='string'||((t as any).column!==''&&!/^[a-z][a-z0-9_]{0,60}$/.test((t as any).column)))throw Error(`${label}: กรุณาเลือกคอลัมน์ให้ถูกต้อง`);
      if(seen.has((t as any).view))throw Error(`${label}: ห้ามเลือก View ซ้ำกัน`);
      seen.add((t as any).view);
    }
  };
  if(d.dashboard_date_filter!==undefined){
    const df=d.dashboard_date_filter;
    if(!df||typeof df!=='object'||typeof df.enabled!=='boolean')throw Error('การตั้งค่าตัวกรองวันที่ไม่ถูกต้อง');
    if(df.show_presets!==undefined&&typeof df.show_presets!=='boolean')throw Error('การตั้งค่าปุ่มทางลัดวันที่ไม่ถูกต้อง');
    if(df.default_preset!==undefined&&!['','today','week','month','year'].includes(df.default_preset))throw Error('ช่วงวันที่เริ่มต้นอัตโนมัติไม่ถูกต้อง');
    checkTargets(df.targets,'ตัวกรองวันที่แดชบอร์ด');
  }
  if(d.dashboard_dropdown_filters!==undefined){
    if(!Array.isArray(d.dashboard_dropdown_filters)||d.dashboard_dropdown_filters.length>8)throw Error('ตัวกรองดรอปดาวน์แดชบอร์ดเพิ่มได้สูงสุด 8 รายการ');
    for(const item of d.dashboard_dropdown_filters){
      if(!item||typeof item!=='object'||typeof item.id!=='string'||!item.id.trim()||item.id.length>40)throw Error('รหัสตัวกรองดรอปดาวน์ไม่ถูกต้อง');
      if(typeof item.label!=='string'||item.label.length>60)throw Error('ชื่อตัวกรองดรอปดาวน์ต้องไม่เกิน 60 ตัวอักษร');
      checkTargets(item.targets,`ตัวกรอง "${item.label||item.id}"`);
    }
  }
  if(d.dashboard_search_views!==undefined&&(!Array.isArray(d.dashboard_search_views)||d.dashboard_search_views.length>8||d.dashboard_search_views.some(n=>typeof n!=='string'||!/^[a-z][a-z0-9_]{0,40}$/.test(n))))throw Error('การเลือก View สำหรับช่องค้นหาแดชบอร์ดไม่ถูกต้อง');
  if(d.dashboard_cross_filter!==undefined&&typeof d.dashboard_cross_filter!=='boolean')throw Error('การตั้งค่า Cross-Filter ไม่ถูกต้อง');
  if(d.dashboard_show_print!==undefined&&typeof d.dashboard_show_print!=='boolean')throw Error('การตั้งค่าปุ่มพิมพ์รายงานไม่ถูกต้อง');
  if(d.dashboard_show_refresh!==undefined&&typeof d.dashboard_show_refresh!=='boolean')throw Error('การตั้งค่าปุ่มรีเฟรชไม่ถูกต้อง');
  if(d.dashboard_hidden_headers!==undefined&&(!Array.isArray(d.dashboard_hidden_headers)||d.dashboard_hidden_headers.length>8||d.dashboard_hidden_headers.some(n=>typeof n!=='string'||!/^[a-z][a-z0-9_]{0,40}$/.test(n))))throw Error('การตั้งค่าซ่อนหัวข้อ Panel ไม่ถูกต้อง');
  if(d.dashboard_kpi_cards!==undefined){
    if(!Array.isArray(d.dashboard_kpi_cards)||d.dashboard_kpi_cards.length>8)throw Error('การ์ด KPI รวมของแดชบอร์ดเพิ่มได้สูงสุด 8 การ์ด');
    for(const card of d.dashboard_kpi_cards){
      if(!card||typeof card!=='object'||typeof card.id!=='string'||!card.id.trim()||card.id.length>40)throw Error('รหัสการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(typeof card.view!=='string'||(card.view!==''&&!/^[a-z][a-z0-9_]{0,40}$/.test(card.view)))throw Error('View ของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(typeof card.label!=='string'||card.label.length>80)throw Error('ชื่อการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(!['count','sum','avg','min','max'].includes(card.aggregate))throw Error('วิธีสรุปของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.column!==undefined&&card.column!==''&&(typeof card.column!=='string'||!/^[a-z][a-z0-9_]{0,60}$/.test(card.column)))throw Error('คอลัมน์ของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.prefix!==undefined&&(typeof card.prefix!=='string'||card.prefix.length>20))throw Error('คำนำหน้าของการ์ด KPI แดชบอร์ดต้องไม่เกิน 20 ตัวอักษร');
      if(card.suffix!==undefined&&(typeof card.suffix!=='string'||card.suffix.length>20))throw Error('หน่วยของการ์ด KPI แดชบอร์ดต้องไม่เกิน 20 ตัวอักษร');
      if(card.color!==undefined&&card.color!==''&&(typeof card.color!=='string'||!/^#[a-f0-9]{6}$/i.test(card.color)))throw Error('สีของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.color_end!==undefined&&card.color_end!==''&&(typeof card.color_end!=='string'||!/^#[a-f0-9]{6}$/i.test(card.color_end)))throw Error('สีปลายทาง Gradient ของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.style!==undefined&&!['plain','soft','gradient','filled'].includes(card.style))throw Error('รูปแบบพื้นหลังการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.accent_pos!==undefined&&!['top','left','right','none'].includes(card.accent_pos))throw Error('ตำแหน่งแถบสีการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.icon!==undefined&&(typeof card.icon!=='string'||card.icon.length>60))throw Error('ไอคอนของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.icon_image!==undefined&&(typeof card.icon_image!=='string'||card.icon_image.length>500))throw Error('รูปภาพไอคอนของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.icon_position!==undefined&&!['left','right','top'].includes(card.icon_position))throw Error('ตำแหน่งไอคอนของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.value_size!==undefined&&!['sm','md','lg','xl'].includes(card.value_size))throw Error('ขนาดตัวอักษรของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
      if(card.align!==undefined&&!['left','center','right'].includes(card.align))throw Error('การจัดแนวของการ์ด KPI แดชบอร์ดไม่ถูกต้อง');
    }
  }
}

export function validateSpecialView(kind:string,d:ViewDisplay,views:{name:string;kind:string;position:string;table_name?:string}[],name:string,table?:string){
  if(kind==='custom'){for(const node of customNodes(d.custom_page?.children||[])){const error=customNodeTargetError(node,views.find(v=>v.name===node.view));if(error)throw Error(error);}for(const source of customExpressions(d.custom_page)){parseExpression(source);if(references(source).length)throw Error('สูตรหน้ากำหนดเองไม่มีแถวปัจจุบัน ใช้ SELECT หรือ LOOKUP แทน [คอลัมน์]');}}
  if(kind==='map'&&d.map_data_view){const target=views.find(v=>v.name===d.map_data_view),ownerTable=table||views.find(v=>v.name===name)?.table_name;if(!target||!['table','list'].includes(target.kind)||target.position==='inline'||target.name===name||ownerTable&&target.table_name!==ownerTable)throw Error('ข้อมูลแผนที่ต้องเลือก View ตารางหรือรายการจากตารางเดียวกัน');}
  if(kind==='map'&&!d.map_location&&(!d.map_lat||!d.map_lng||d.map_lat===d.map_lng))throw Error('แผนที่: เลือกคอลัมน์พิกัด (Lat, Long)');
  if(kind==='chart'&&(!d.chart_category||(d.chart_aggregate||'count')!=='count'&&!d.chart_value))throw Error('กราฟ: เลือกคอลัมน์แบ่งกลุ่ม และเลือกค่าตัวเลขเมื่อใช้การรวมยอด');
  if(kind==='chart'&&d.chart_click_view){const target=views.find(v=>v.name===d.chart_click_view),ownerTable=table||views.find(v=>v.name===name)?.table_name;if(!target||!['table','list','kanban','gallery','timeline','pivot','map','calendar'].includes(target.kind)||target.position==='inline'||target.name===name||ownerTable&&target.table_name!==ownerTable)throw Error('View ปลายทางเมื่อคลิกกราฟต้องเป็น View ข้อมูลของตารางเดียวกัน');}
  if(kind==='calendar'&&!d.calendar_start)throw Error('ปฏิทิน: เลือกคอลัมน์วันเริ่ม');
  if(kind==='kanban'&&!d.kanban_column)throw Error('Kanban: กรุณาเลือกคอลัมน์ที่ใช้แบ่งสถานะ (เช่น สถานะ / ขั้นตอน)');
  if(kind==='timeline'&&!d.timeline_start)throw Error('Timeline: กรุณาเลือกคอลัมน์วันเริ่ม');
  if(kind==='pivot'&&(!d.pivot_row||!d.pivot_col))throw Error('Pivot: กรุณาเลือกคอลัมน์แถวและคอลัมน์หัวตาราง');
  if(kind==='dashboard'){
    if(Object.keys(d.dashboard_panel_sizes||{}).some(name=>!d.dashboard_views?.includes(name)))throw Error('กำหนดขนาดได้เฉพาะ View ที่เลือกในแดชบอร์ด');
    if(!d.dashboard_views?.length)throw Error('แดชบอร์ด: เลือกอย่างน้อย 1 View');
    for(const child of d.dashboard_views)if(child===name||!views.some(v=>v.name===child&&['list','table','map','chart','calendar','kanban','gallery','timeline','pivot'].includes(v.kind)&&v.position!=='inline'))throw Error('แดชบอร์ดเลือกได้เฉพาะรายการ ตาราง แผนที่ กราฟ ปฏิทิน คัมบัง แกลเลอรี ไทม์ไลน์ หรือตารางสรุปที่มีอยู่ และห้ามซ้อนแดชบอร์ด');
    const selected=new Set(d.dashboard_views);
    for(const t of d.dashboard_date_filter?.targets||[])if(!selected.has(t.view))throw Error('ตัวกรองวันที่: เลือกได้เฉพาะ View ที่อยู่ในแดชบอร์ด');
    for(const f of d.dashboard_dropdown_filters||[])for(const t of f.targets||[])if(!selected.has(t.view))throw Error(`ตัวกรอง "${f.label||f.id}": เลือกได้เฉพาะ View ที่อยู่ในแดชบอร์ด`);
    for(const vn of d.dashboard_search_views||[])if(!selected.has(vn))throw Error('ช่องค้นหาแดชบอร์ด: เลือกได้เฉพาะ View ที่อยู่ในแดชบอร์ด');
    for(const vn of d.dashboard_hidden_headers||[])if(!selected.has(vn))throw Error('ซ่อนหัวข้อ Panel: เลือกได้เฉพาะ View ที่อยู่ในแดชบอร์ด');
    for(const card of d.dashboard_kpi_cards||[])if(card.view&&!selected.has(card.view))throw Error(`การ์ด KPI "${card.label||card.id}": เลือกได้เฉพาะ View ที่อยู่ในแดชบอร์ด`);
  }
}
