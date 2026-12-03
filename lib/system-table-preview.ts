import type {UniversalDatabase} from './database-core';
import {dateTimeInput} from './datetime';
import type {systemTablePage} from './system-table-page';
import {createSystemTableHttp} from './system-table-http';
import {createSystemFormHttp} from './system-form-http';
import type {systemManagedForm} from './system-managed-form';

type TablePage=Awaited<ReturnType<typeof systemTablePage>>;
type ManagedForm=Awaited<ReturnType<typeof systemManagedForm>>;
type PreviewForm=Omit<ManagedForm,'fields'>&{fields:(Omit<ManagedForm['fields'][number],'nextAfter'|'scopeKey'>&{cursor:string|null})[]};
const escapes:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const escapeHtml=(value:unknown)=>String(value??'').replace(/[&<>"']/g,char=>escapes[char]);

function document(title:string,content:string){
  return `<!doctype html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>
body{margin:0;font:15px system-ui,sans-serif;color:#202d45;background:#f5f7fb}
main{max-width:960px;margin:24px auto;padding:0 16px}h1{font-size:22px;margin:0 0 12px}
p{color:#55637a}.table-scroll{overflow:auto;background:white;border:1px solid #dce3ef;border-radius:8px}
table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:9px 14px;border-bottom:1px solid #e2e7f0}
th{background:#edf2fa}nav,form{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}
a,button{font:inherit;color:#17479d;background:white;border:1px solid #cbd7ea;border-radius:6px;padding:6px 12px}
.entry-form{display:grid;gap:14px;max-width:520px}.entry-form label{display:grid;gap:5px}
.entry-form input,.entry-form select,.entry-form textarea{font:inherit;padding:9px;border:1px solid #cbd7ea;border-radius:6px}
.ref-field{display:grid;gap:5px;min-width:0}.ref-controls{display:flex;gap:8px;align-items:center}
.ref-controls input{min-width:0;flex:1}.ref-field select{width:100%;min-width:0}.ref-status{font-size:13px;color:#55637a}
.danger{color:#9d2525}.confirm-delete{color:white;background:#a82626;border-color:#a82626}
[hidden]{display:none!important}
[aria-readonly="true"]{background:#e8edf5;color:#55637a}
</style></head><body><main>${content}</main></body></html>`;
}

export function tablePreviewLanding(){
  return document('ทดสอบ Table View',`<h1>ทดสอบ Table View บน PostgreSQL</h1>
<p>เลือกบัญชีจำลองเพื่อตรวจสิทธิ์ในการเห็นข้อมูล</p>
<form method="post" action="/demo-session">
<button name="account" value="reader">ผู้ใช้ที่จำกัดสิทธิ์</button>
<button name="account" value="owner">เจ้าของแอป</button>
</form>`);
}

const requestsUrl='/table?view=requests_view';
const editUrl=(id:number)=>'/form?view=request_form&id='+id;
const deleteUrl=(id:number)=>'/table?view=requests_view&intent=delete&id='+id;

function tableContent(data:TablePage){
  const pageLink=(page:number,label:string)=>{
    const query=new URLSearchParams({view:data.view.name,page:String(page),page_size:String(data.page_size)});
    return `<a href="/table?${escapeHtml(query.toString())}">${label}</a>`;
  };
  const editable=new Set(data.editable_ids);
  const deletable=new Set(data.deletable_ids);
  const showActions=editable.size>0||deletable.size>0;
  const headers=data.columns.map(column=>`<th scope="col">${escapeHtml(column.label)}</th>`).join('')+(showActions?'<th scope="col">จัดการ</th>':'');
  const rows=data.rows.map(row=>{
    const id=row.id;
    const edit=typeof id==='number'&&editable.has(id)?`<a href="${editUrl(id)}">แก้ไข</a>`:'';
    const remove=typeof id==='number'&&deletable.has(id)?`<a class="danger" href="${escapeHtml(deleteUrl(id))}">ลบ</a>`:'';
    return `<tr>${data.columns.map(column=>`<td>${escapeHtml(row[column.name]??'—')}</td>`).join('')}${showActions?`<td>${edit} ${remove}</td>`:''}</tr>`;
  }).join('');
  return `<h1>${escapeHtml(data.view.label)}</h1><p>${data.total} รายการ</p>
${data.rows.length?`<div class="table-scroll"><table><thead><tr>${headers}</tr></thead><tbody>${rows}</tbody></table></div>`:'<p>ไม่มีข้อมูล</p>'}
<nav aria-label="แบ่งหน้า">${data.page>1?pageLink(data.page-1,'ก่อนหน้า'):''}
<span>หน้า ${data.page} / ${data.pages}</span>
${data.page<data.pages?pageLink(data.page+1,'ถัดไป'):''}
<a href="/">เปลี่ยนบัญชีทดสอบ</a><a href="${data.view.name==='requests_view'?'/table?view=inbox_view':requestsUrl}">${data.view.name==='requests_view'?'รายการอ้างอิง':'ดูรายการคำขอ'}</a><a href="/form?view=request_form">เพิ่มคำขอ</a></nav>`;
}

function pageHeaders(response:Response,isForm:boolean){
    const headers=new Headers({
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"+(isForm?"; script-src 'self'; connect-src 'self'":""),
    });
    for(const cookie of response.headers.getSetCookie())headers.append('Set-Cookie',cookie);
    return headers;
}

export function createSystemTablePreview(database:UniversalDatabase){
  const read=createSystemTableHttp(database,'requests_view'),form=createSystemFormHttp(database);
  return async(request:Request)=>{
    const url=new URL(request.url),path=url.pathname;
    if(path==='/ref')return form(request);
    if(path==='/form'&&url.searchParams.has('evaluate'))return form(request);
    const isForm=path==='/form';
    const isDelete=path==='/table'&&url.searchParams.get('intent')==='delete';
    const response=await (isForm?form(request):read(request));
    const headers=pageHeaders(response,isForm);
    const payload=await response.json();
    if((isForm||isDelete)&&request.method==='POST'&&response.ok){
      headers.set('Location',requestsUrl);
      return new Response(null,{headers,status:303});
    }
    if(isDelete){
      const html=response.ok?document('ยืนยันการลบ',`<h1>ยืนยันการลบ</h1>
<p>${escapeHtml(payload.label)} · รหัส ${payload.id}${payload.description?' · '+escapeHtml(payload.description):''}</p>
${payload.childCount>0?`<p class="danger">รายการลูกที่จะลบพร้อมกัน ${payload.childCount} รายการ</p>`:''}
<form method="post" action="${escapeHtml(deleteUrl(payload.id))}">
<input type="hidden" name="__version" value="${escapeHtml(payload.version)}">
<button class="confirm-delete" type="submit">ยืนยันลบ</button> <a href="${requestsUrl}">ยกเลิก</a></form>`)
        :document('ลบรายการไม่ได้',`<h1>ลบรายการไม่ได้</h1><p>${escapeHtml(payload.error)}</p><a href="${requestsUrl}">กลับรายการคำขอ</a>`);
      return new Response(html,{headers,status:response.status});
    }
    const html=response.ok?(isForm?document(formTitle(payload),formContent(payload)):document(payload.view.label,tableContent(payload)))
      :isForm?document('ทำรายการไม่ได้',`<h1>ทำรายการไม่ได้</h1><p>${escapeHtml(payload.error)}</p><a href="${url.searchParams.has('id')?requestsUrl:'/form?view=request_form'}">กลับ${url.searchParams.has('id')?'รายการคำขอ':'ไปที่ฟอร์ม'}</a>`)
      :document('เปิดตารางไม่ได้',`<h1>เปิดตารางไม่ได้</h1><p>${escapeHtml(payload.error)}</p><a href="/">กลับหน้าเลือกบัญชี</a>`);
    return new Response(html,{headers,status:response.status});
  };
}

const formTitle=(form:PreviewForm)=>form.id===null?form.label:'แก้ไขคำขอ';

function formContent(form:PreviewForm){
  const fields=form.fields.map(field=>{
    const multiple=field.type==='list'||field.type==='enumlist';
    const attrs=`name="${escapeHtml(field.name)}${multiple?'[]':''}"${field.required?' required':''}`;
    if(field.type==='ref'||field.type==='list')return `<div class="ref-field" data-ref-field="${escapeHtml(field.name)}" data-cursor="${escapeHtml(field.cursor)}"${field.refDeps.length?` data-ref-deps="${escapeHtml(field.refDeps.join(','))}"`:''}>
<div class="ref-controls" hidden><input type="search" maxlength="120" aria-label="ค้นหา ${escapeHtml(field.label)}" placeholder="ค้นหาด้วยชื่อหรือรหัส">
<button type="button" hidden>โหลดเพิ่มเติม</button></div>
<label>${escapeHtml(field.label)}<select ${attrs}${multiple?' multiple size="6"':''}>${multiple?'':'<option value="">เลือกค่า</option>'}${field.options.map(option=>`<option value="${option.id}"${field.selectedIds.includes(option.id)?' selected':''}>${escapeHtml(option.label)}</option>`).join('')}</select></label>
<div class="ref-status" role="status"></div></div>`;
    const value=escapeHtml(field.type==='datetime'?dateTimeInput(field.value):field.value);
    if(field.type==='enumlist')return `<label>${escapeHtml(field.label)}<select ${attrs} multiple size="5" aria-label="${escapeHtml(field.label)}">
${field.choices.map(choice=>`<option value="${escapeHtml(choice)}"${field.selectedChoices.includes(choice)?' selected':''}>${escapeHtml(choice)}</option>`).join('')}</select></label>`;
    if(field.type==='enum')return `<label>${escapeHtml(field.label)}<select ${attrs} aria-label="${escapeHtml(field.label)}">
<option value="">เลือกค่า</option>${field.choices.map(choice=>`<option value="${escapeHtml(choice)}"${choice===field.value?' selected':''}>${escapeHtml(choice)}</option>`).join('')}</select></label>`;
    if(field.type==='yesno')return `<label>${escapeHtml(field.label)}<select ${attrs} aria-label="${escapeHtml(field.label)}">
<option value="">เลือกค่า</option><option value="1"${field.value==='1'?' selected':''}>ใช่</option>
<option value="0"${field.value==='0'?' selected':''}>ไม่ใช่</option></select></label>`;
    const attributes=field.type==='number'||field.type==='decimal'?'type="number" step="any"'
      :field.type==='date'?'type="date"'
      :field.type==='datetime'?'type="datetime-local" step="0.001"'
      :field.type==='time'?'type="time" step="1"'
      :field.type==='phone'?'type="tel" maxlength="64"'
      :field.type==='email'?'type="email" maxlength="254"'
      :field.type==='url'?'type="url" maxlength="2048"':'maxlength="2000"';
    const input=field.type==='longtext'?`<textarea ${attrs} aria-label="${escapeHtml(field.label)}" rows="3">\n${value}</textarea>`:`<input ${attrs} aria-label="${escapeHtml(field.label)}" ${attributes} value="${value}">`;
    return `<label>${escapeHtml(field.label)}<span data-required-for="${escapeHtml(field.name)}" aria-hidden="true">${field.required?' *':''}</span>${input}${field.type==='datetime'?'<small>เวลาไทย (UTC+7)</small>':''}</label>`;
  }).map((html,index)=>`<div data-form-field="${escapeHtml(form.fields[index].name)}">${html}</div>`).join('');
  const action=new URLSearchParams({view:form.name});
  if(form.id!==null)action.set('id',String(form.id));
  return `<h1>${escapeHtml(formTitle(form))}</h1><form class="entry-form" method="post" action="/form?${escapeHtml(action)}">
${form.version?`<input type="hidden" name="__version" value="${escapeHtml(form.version)}">`:''}
${fields}<div role="status" data-required-status></div><div><button type="submit">บันทึกข้อมูล</button> <a href="${form.id===null?'/table?view=inbox_view&page_size=1':requestsUrl}">ยกเลิก</a></div></form>
<script defer src="/ref-picker.js"></script>`;
}
