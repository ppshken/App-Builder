import {assertIdentifier,type Column} from './columns';
import {references} from './expression';
export type PdfCell={text:string;colSpan?:number;rowSpan?:number;bold?:boolean;align?:'left'|'center'|'right'};
export type PdfGrid={rows:number;cols:number;cells:PdfCell[][];widths:number[];heights:number[];header_rows:number;border_color:string;border_style:'solid'|'dashed'|'none';padding:number;header_background:string};
export type PdfRelatedImage={fit:'contain'|'cover';height:number};
export type PdfSummaryCell=Pick<PdfCell,'text'|'colSpan'|'align'|'bold'> & {total_column?:string;valign?:'top'|'middle'|'bottom'};
export type PdfRelated={fixed_rows?:boolean;blank_rules?:'grid'|'vertical';summary_rule?:'none'|'solid'|'double';summary_rows?:PdfSummaryCell[][];continuation_rows?:number;images?:Record<string,PdfRelatedImage>;source_kind?:'ref'|'list';list_column?:string;table_name:string;ref_column:string;columns:string[];labels:Record<string,string>;header_aligns?:Record<string,'left'|'center'|'right'>;cell_aligns?:Record<string,'left'|'center'|'right'>;vertical_aligns?:Record<string,'top'|'middle'|'bottom'>;header_color?:string;header_bold?:boolean;zebra_background?:string;vertical_align?:'top'|'middle'|'bottom';widths:number[];mode:'table'|'grid';grid_columns:number;rows_per_page:number;row_height:number;show_header:boolean;header_background:string;border_color:string;padding:number;filter_expr:string;sort_column:string;sort_dir:'asc'|'desc';limit:number};
export type PdfElement={id:string;kind:'text'|'field'|'image'|'line'|'box'|'page'|'table'|'related';x:number;y:number;width:number;height:number;text:string;column:string;image_src?:string;fontSize:number;color:string;background:string;align:'left'|'center'|'right';bold:boolean;page?:number;locked?:boolean;repeat_all_pages?:boolean;grid?:PdfGrid;related?:PdfRelated};
export type PdfLayout={margin_mm?:number;elements:PdfElement[];pages?:number;grid?:boolean;snap?:boolean};
export function blankPdfGrid(rows=3,cols=3):PdfGrid{return {rows,cols,cells:Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>({text:r===0?'หัวข้อ '+(c+1):''}))),widths:Array(cols).fill(1),heights:Array(rows).fill(1),header_rows:1,border_color:'#cbd5e1',border_style:'solid',padding:1,header_background:'#f1f5f9'};}
export function resizePdfGrid(old:PdfGrid,rows:number,cols:number):PdfGrid{return {...old,rows,cols,cells:Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>({...old.cells[r]?.[c]||{text:''},rowSpan:Math.min(old.cells[r]?.[c]?.rowSpan||1,rows-r),colSpan:Math.min(old.cells[r]?.[c]?.colSpan||1,cols-c)}))),widths:Array.from({length:cols},(_,i)=>old.widths[i]||1),heights:Array.from({length:rows},(_,i)=>old.heights[i]||1),header_rows:Math.min(old.header_rows,rows)};}
export function pdfVisibleCells(grid:PdfGrid){const covered=new Set<string>(),rows:{row:number;col:number;cell:PdfCell}[][]=[];for(let r=0;r<grid.rows;r++){const row=[];for(let c=0;c<grid.cols;c++){if(covered.has(r+':'+c))continue;const cell=grid.cells[r][c];for(let rr=r;rr<r+(cell.rowSpan||1);rr++)for(let cc=c;cc<c+(cell.colSpan||1);cc++){if(covered.has(rr+':'+cc))throw Error('ช่องตารางที่รวมซ้อนทับกัน กรุณาแยกช่องก่อน');covered.add(rr+':'+cc);}row.push({row:r,col:c,cell});}rows.push(row);}return rows;}
const object=(v:any)=>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('การตั้งค่าตารางไม่ถูกต้อง');return v;};
function number(v:any,min:number,max:number,integer=false){if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max||integer&&!Number.isInteger(v))throw Error('จำนวนหรือขนาดของตารางอยู่นอกช่วงที่กำหนด');}
function color(v:any){if(typeof v!=='string'||!/^#[a-fA-F0-9]{6}$/.test(v))throw Error('สีตารางต้องเป็นรหัสสี 6 หลัก');}
export function validatePdfDesignExtras(layout:PdfLayout,cols:Column[],parent:string,env:{columns:(t:string)=>Column[];formula:(t:string,e:unknown)=>string}){
 if(layout.margin_mm!==undefined)number(layout.margin_mm,5,40);if(layout.pages!==undefined)number(layout.pages,1,20,true);for(const key of ['grid','snap'] as const)if(layout[key]!==undefined&&typeof layout[key]!=='boolean')throw Error('การแสดงเส้นและจัดแนวต้องเป็นเปิดหรือปิด');if(JSON.stringify(layout).length>1000000)throw Error('แม่แบบมีข้อมูลเกิน 1 MB กรุณาลดจำนวนช่องหรือข้อความ');
 for(const e of layout.elements){if(e.page!==undefined)number(e.page,0,(layout.pages||1)-1,true);if(e.repeat_all_pages!==undefined&&(typeof e.repeat_all_pages!=='boolean'||e.kind==='related'&&e.repeat_all_pages))throw Error('ตารางลูกใช้ตำแหน่งหน้าเฉพาะ ส่วนหัว/ท้ายใช้แสดงทุกหน้าได้');if(e.locked!==undefined&&typeof e.locked!=='boolean')throw Error('การล็อกองค์ประกอบต้องเป็นเปิดหรือปิด');
 if(e.kind==='table'){const g=object(e.grid) as PdfGrid;number(g.rows,1,30,true);number(g.cols,1,12,true);number(g.header_rows,0,Math.min(3,g.rows),true);number(g.padding,0,5);color(g.border_color);color(g.header_background);if(!['solid','dashed','none'].includes(g.border_style))throw Error('รูปแบบเส้นตารางไม่ถูกต้อง');if(!Array.isArray(g.cells)||g.cells.length!==g.rows||g.cells.some(r=>!Array.isArray(r)||r.length!==g.cols))throw Error('จำนวนช่องตารางไม่ตรงกับแถวและคอลัมน์');for(const row of g.cells)for(const cell of row){object(cell);if(typeof cell.text!=='string'||cell.text.length>4000)throw Error('ข้อความในช่องต้องไม่เกิน 4,000 ตัวอักษร');if(cell.text.startsWith('='))env.formula(parent,cell.text.slice(1));else for(const match of cell.text.matchAll(/\[([a-z][a-z0-9_]{0,40})\]/g))if(match[1]!=='id'&&!cols.some(c=>c.name===match[1]))throw Error('ไม่พบคอลัมน์ ['+match[1]+'] ในช่องตาราง');if(cell.colSpan!==undefined)number(cell.colSpan,1,g.cols,true);if(cell.rowSpan!==undefined)number(cell.rowSpan,1,g.rows,true);if(cell.bold!==undefined&&typeof cell.bold!=='boolean')throw Error('ตัวหนาของช่องไม่ถูกต้อง');if(cell.align!==undefined&&!['left','center','right'].includes(cell.align))throw Error('การจัดข้อความในช่องไม่ถูกต้อง');}for(let r=0;r<g.rows;r++)for(let c=0;c<g.cols;c++)if(r+(g.cells[r][c].rowSpan||1)>g.rows||c+(g.cells[r][c].colSpan||1)>g.cols)throw Error('ช่องที่รวมต้องอยู่ภายในตาราง');pdfVisibleCells(g);for(const [weights,length] of [[g.widths,g.cols],[g.heights,g.rows]] as [number[],number][]){if(!Array.isArray(weights)||weights.length!==length)throw Error('สัดส่วนแถวหรือคอลัมน์ไม่ครบ');weights.forEach(n=>number(n,0.1,100));}}
 if(e.kind==='related'){const r=object(e.related) as PdfRelated;assertIdentifier(r.table_name);const children=env.columns(r.table_name);if(r.source_kind==='list'){assertIdentifier(r.list_column||'');if(!cols.some(c=>c.name===r.list_column&&c.type==='list'&&c.ref_table===r.table_name))throw Error('คอลัมน์ List ต้องอ้างถึงตารางลูกที่เลือก');}else{assertIdentifier(r.ref_column);if(!children.some(c=>c.name===r.ref_column&&c.type==='ref'&&c.ref_table===parent))throw Error('ตารางลูกต้องมี Ref อ้างถึงตารางแม่');}if(!Array.isArray(r.columns)||!r.columns.length||r.columns.length>12||new Set(r.columns).size!==r.columns.length||r.columns.some(n=>n!=='id'&&!children.some(c=>c.name===n)))throw Error('เลือกคอลัมน์ตารางลูก 1–12 ช่องที่ไม่ซ้ำกัน');object(r.labels);for(const [n,label] of Object.entries(r.labels))if(!r.columns.includes(n)||typeof label!=='string'||label.length>100)throw Error('ชื่อหัวตารางลูกไม่ถูกต้อง');for(const aligns of [r.header_aligns,r.cell_aligns])if(aligns!==undefined){object(aligns);for(const [n,a] of Object.entries(aligns))if(!r.columns.includes(n)||!['left','center','right'].includes(String(a)))throw Error('การจัดตำแหน่งคอลัมน์ตารางลูกไม่ถูกต้อง');}if(r.header_color!==undefined&&r.header_color!=='')color(r.header_color);if(r.header_bold!==undefined&&typeof r.header_bold!=='boolean')throw Error('ตัวหนาหัวตารางลูกไม่ถูกต้อง');if(r.zebra_background!==undefined&&r.zebra_background!==''&&r.zebra_background!=='transparent')color(r.zebra_background);if(r.vertical_align!==undefined&&!['top','middle','bottom'].includes(r.vertical_align))throw Error('การจัดแนวตั้งตารางลูกไม่ถูกต้อง');if(r.vertical_aligns!==undefined){object(r.vertical_aligns);for(const [n,a] of Object.entries(r.vertical_aligns))if(!r.columns.includes(n)||!['top','middle','bottom'].includes(String(a)))throw Error('การจัดแนวตั้งคอลัมน์ตารางลูกไม่ถูกต้อง');}if(!Array.isArray(r.widths)||r.widths.length!==r.columns.length)throw Error('สัดส่วนคอลัมน์ตารางลูกไม่ครบ');r.widths.forEach(n=>number(n,0.1,100));if(!['table','grid'].includes(r.mode))throw Error('เลือกรูปแบบตารางหรือการ์ด');if(r.continuation_rows!==undefined)number(r.continuation_rows,0,100,true);if(r.images!==undefined){object(r.images);for(const [name,img] of Object.entries(r.images)){object(img);if(!r.columns.includes(name)||!children.some(c=>c.name===name&&['image','signature'].includes(c.type))||!['contain','cover'].includes(img.fit))throw Error('การตั้งค่ารูปภาพตารางลูกไม่ถูกต้อง');number(img.height,1,100);}}validateRelatedSummary(r,cols,source=>env.formula(parent,source));number(r.grid_columns,1,4,true);number(r.rows_per_page,1,30,true);number(r.row_height,8,100);number(r.padding,0,5);if(r.mode==='table'&&(r.fixed_rows||r.summary_rows?.length))relatedSlotSize(e,r.rows_per_page);if(e.height<r.row_height*(r.mode==='table'&&r.show_header?2:1))throw Error('เพิ่มความสูงของตารางให้พอสำหรับหัวตารางและข้อมูลอย่างน้อย 1 แถว');number(r.limit,1,1000,true);color(r.header_background);color(r.border_color);if(typeof r.show_header!=='boolean')throw Error('ตัวเลือกหัวตารางไม่ถูกต้อง');if(typeof r.filter_expr!=='string')throw Error('สูตรกรองรายการลูกไม่ถูกต้อง');if(r.filter_expr.trim())env.formula(r.table_name,r.filter_expr);if(r.sort_column!=='id'&&!children.some(c=>c.name===r.sort_column&&!c.is_virtual))throw Error('คอลัมน์เรียงตารางลูกต้องเป็นข้อมูลจริง');if(!['asc','desc'].includes(r.sort_dir))throw Error('ทิศทางเรียงตารางลูกไม่ถูกต้อง');}
 }
}
export function pdfElementColumns(e:PdfElement){return [...((e.kind==='field'||(e.kind==='image'&&!e.image_src))&&e.column?[e.column]:[]),...(e.kind==='related'&&e.related?.source_kind==='list'&&e.related.list_column?[e.related.list_column]:[]),...((e.grid?.cells||e.related?.summary_rows)?(e.grid?.cells||e.related?.summary_rows||[]).flatMap(r=>r.flatMap(c=>c.text.startsWith('=')?references(c.text.slice(1)):[...c.text.matchAll(/\[([a-z][a-z0-9_]{0,40})\]/g)].map(m=>m[1]))):[])];}
export function pdfRelatedPageSize(e:PdfElement){if(!e.related)return 1;const r=e.related;const rows=Math.max(1,Math.floor(e.height/r.row_height)-(r.mode==='table'?Number(r.show_header)+(r.summary_rows?.length??0):0));return Math.min(rows,r.rows_per_page)*(r.mode==='grid'?r.grid_columns:1);}

export function pdfElementExpressions(e:PdfElement){return [...((e.grid?.cells||e.related?.summary_rows)?.flatMap(r=>r.filter(c=>c.text.startsWith('=')).map(c=>c.text.slice(1)))||[]),...(e.related?.filter_expr?[e.related.filter_expr]:[])];}

export function pdfPageGeometry(layout:PdfLayout,orientation:string){const margin=layout.margin_mm??16;return {width:(orientation==='landscape'?297:210)-margin*2,height:(orientation==='landscape'?210:297)-margin*2,margin};}
export function pdfContinuationElement(layout:PdfLayout,orientation:string,e:PdfElement):PdfElement{
 const slots=layout.elements.filter(n=>(n.page||0)===(e.page||0)&&n.kind==='related'),top=Math.min(...slots.map(n=>n.y));
 const repeated=layout.elements.filter(n=>n.repeat_all_pages&&n.kind!=='related'&&slots.some(slot=>n.x<slot.x+slot.width&&n.x+n.width>slot.x));
 const header=Math.max(0,...repeated.filter(n=>n.y+n.height<=top).map(n=>n.y+n.height));
 const y=e.y-Math.max(0,top-header);if(e.related?.continuation_rows===undefined)return {...e,y};
 // Reserve subsequent slots and repeated footers; never grow through another object.
 const bottom=Math.min(pdfPageGeometry(layout,orientation).height,...slots.filter(n=>n.id!==e.id&&n.y>e.y&&n.x<e.x+e.width&&n.x+n.width>e.x).map(n=>n.y-Math.max(0,top-header)),...repeated.filter(n=>n.y>=e.y+e.height).map(n=>n.y));
 return {...e,y,height:Math.max(0,bottom-y)};
}
function validateRelatedSummary(r:PdfRelated, columns:{name:string}[], validateFormula:(source:string)=>void){
 if(r.fixed_rows!==undefined&&typeof r.fixed_rows!=='boolean')throw Error('การล็อกแถวตารางลูกไม่ถูกต้อง');
 if(r.blank_rules!==undefined&&!['grid','vertical'].includes(r.blank_rules))throw Error('รูปแบบเส้นแถวว่างไม่ถูกต้อง');
 if(r.summary_rule!==undefined&&!['none','solid','double'].includes(r.summary_rule))throw Error('เส้นคั่นส่วนสรุปไม่ถูกต้อง');
 if(r.summary_rows===undefined)return;
 if(!Array.isArray(r.summary_rows)||r.summary_rows.length>12)throw Error('เพิ่มแถวสรุปได้ไม่เกิน 12 แถว');
 for(const row of r.summary_rows){
  if(!Array.isArray(row)||!row.length||row.length>r.columns.length)throw Error('จำนวนช่องสรุปไม่ถูกต้อง');
  let width=0;
  for(const cell of row){
   object(cell);
   if(cell.colSpan!==undefined)number(cell.colSpan,1,r.columns.length,true);
   width+=cell.colSpan??1;
   if(typeof cell.text!=='string'||cell.text.length>4000)throw Error('ข้อความส่วนสรุปไม่ถูกต้อง');
   if(cell.align!==undefined&&!['left','center','right'].includes(cell.align))throw Error('การจัดข้อความส่วนสรุปไม่ถูกต้อง');
   if(cell.bold!==undefined&&typeof cell.bold!=='boolean')throw Error('ตัวหนาส่วนสรุปไม่ถูกต้อง');
   if(cell.valign!==undefined&&!['top','middle','bottom'].includes(cell.valign))throw Error('การจัดแนวตั้งส่วนสรุปไม่ถูกต้อง');
   if(cell.total_column!==undefined&&!r.columns.includes(cell.total_column))throw Error('ไม่พบคอลัมน์ลูกที่รวมยอด');
   if(cell.text.startsWith('='))validateFormula(cell.text.slice(1));
   else for(const match of cell.text.matchAll(/\[([a-z][a-z0-9_]{0,40})\]/g)){
    if(match[1]!=='id'&&!columns.some(c=>c.name===match[1]))throw Error('ไม่พบคอลัมน์แม่ในส่วนสรุป ['+match[1]+']');
   }
  }
  if(width>r.columns.length)throw Error('ช่องสรุปรวมเกินความกว้างตาราง');
 }
}
export function pdfSummaryCells(row:PdfSummaryCell[],columns:number):PdfSummaryCell[]{
 const remaining=columns-row.reduce((sum,cell)=>sum+(cell.colSpan??1),0);
 return remaining>0?[...row,{text:'',colSpan:remaining}]:row;
}
function relatedSlotSize(e:PdfElement, requested:number){
 const r=e.related!;
 const capacity=Math.floor((e.height+0.000001)/r.row_height)-Number(r.show_header)-(r.summary_rows?.length??0);
 if(capacity<1||(r.fixed_rows&&requested>0&&capacity<requested))throw Error('กรอบตารางลูกสูงไม่พอสำหรับแถวรายการ หัวตาราง และส่วนสรุป กรุณาเพิ่มความสูงหรือลดจำนวนแถว');
 return Math.min(capacity,requested||100);
}
export function pdfRelatedPagePlan(layout:PdfLayout,orientation:string,e:PdfElement,total:number){
 const next=pdfContinuationElement(layout,orientation,e),r=e.related!,custom=r.mode==='table'&&!!(r.fixed_rows||r.summary_rows?.length),first=custom?relatedSlotSize(e,r.rows_per_page):pdfRelatedPageSize(e),continuation=r.continuation_rows===undefined?first:Math.min(Math.max(1,Math.floor(next.height/r.row_height)-(r.mode==='table'&&r.show_header?1:0)),r.continuation_rows||100)*(r.mode==='grid'?r.grid_columns:1);
 if(total>first&&next.height<r.row_height*(r.mode==='table'&&r.show_header?2:1))throw Error('หน้าถัดไปมีพื้นที่ไม่พอสำหรับตารางลูก กรุณาปรับหัว ท้าย หรือช่องตารางที่ซ้อนกัน');
 const pages:{offset:number;count:number;y:number;height:number;blankRows?:number;summary?:boolean}[]=[];let offset=0;
 do{const initial=pages.length===0,size=initial?first:custom?relatedSlotSize(next,r.continuation_rows??r.rows_per_page):continuation,count=Math.min(size,Math.max(0,total-offset));pages.push({offset,count,y:initial?e.y:next.y,height:initial?e.height:next.height,...(custom?{blankRows:r.fixed_rows?size-count:0,summary:offset+count>=total}:{})});offset+=count;if(pages.length>100)throw Error('รายงานเกิน 100 หน้า กรุณาลดรายการลูก');}while(offset<total);return pages;
}
