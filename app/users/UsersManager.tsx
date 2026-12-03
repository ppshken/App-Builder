"use client";
import ProfileAvatarField from "../components/ProfileAvatarField";
import BuilderAccessEditor,{type BuilderSecurity} from "./BuilderAccessEditor";
import {useRouter,useSearchParams} from "next/navigation";
import {useEffect,useState} from "react";
import {useAuth} from "../components/AuthProvider";
import UserSettingsEditor from "../components/UserSettingsEditor";
import EditorDialog from "../components/EditorDialog";
import ConfirmDialog from "../components/ConfirmDialog";
import SearchSelect from "../components/SearchSelect";
import Icon from "../components/Icon";
import AppLoading from "../components/AppLoading";

type User={login_locked_until?:number;id:number;name:string;email:string;username:string;nickname:string;department:string;avatar:string;role:string;role_label:string;active:number};
type Role={name:string;label:string};
type Overview={global_login_locked_until?:number;builder_security:BuilderSecurity;users:User[];roles:Role[];tables:{name:string;label:string}[];actions:{name:string;label:string;table_name:string;kind:string}[]};
const PAGE_SIZE=50;

function accountTypeLabel(role:string){
  if(role==="owner")return "เจ้าของ Builder";
  if(role==="developer")return "นักพัฒนา";
  return "ผู้ใช้งาน";
}

export default function Users({central=false}:{central?:boolean}){
  const router=useRouter(),params=useSearchParams();
  const {user:me}=useAuth(),[data,setData]=useState<Overview|null>(null),[tab,setTab]=useState((central?["users","roles"]:["users","roles","settings"]).includes(params.get(central?"userTab":"tab")||"")?params.get(central?"userTab":"tab")!:"users"),[query,setQuery]=useState(""),[error,setError]=useState(""),[success,setSuccess]=useState(""),[busy,setBusy]=useState(false);
  const [accountType,setAccountType]=useState(""),[departmentFilter,setDepartmentFilter]=useState(""),[statusFilter,setStatusFilter]=useState(""),[page,setPage]=useState(1);
  const [account,setAccount]=useState<{id?:number;name:string;email:string;username:string;nickname:string;department:string;avatar:string;role:string;active:boolean;password:string}|null>(null),[reset,setReset]=useState<User|null>(null),[password,setPassword]=useState(""),[confirm,setConfirm]=useState<{title:string;message:string;body:Record<string,unknown>;danger?:boolean}|null>(null);

  async function load(){const r=await fetch("/api/users",{cache:"no-store"}),j=await r.json();if(!r.ok)throw Error(j.error);setData(j);}
  useEffect(()=>{load().catch(e=>setError(e.message));},[]);
  useEffect(()=>{setPage(1);},[query,accountType,departmentFilter,statusFilter]);

  async function send(body:Record<string,unknown>,message:string){
    setBusy(true);setError("");setSuccess("");
    try{
      const r=await fetch("/api/users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),j=await r.json();
      if(!r.ok)throw Error(j.error);
      setAccount(null);setReset(null);setConfirm(null);setPassword("");
      await load();
      if(body.op==="edit_user"&&body.id===me?.id)router.refresh();
      setSuccess(message);
      return true;
    }catch(e){setError((e as Error).message);return false;}
    finally{setBusy(false);}
  }

  const lastOwner=(u:User)=>u.role==="owner"&&!!u.active&&data?.users.filter(u=>u.role==="owner"&&u.active).length===1;
  const close=()=>{if(!busy){setAccount(null);setReset(null);setError("");}};
  const feedback=<>{error&&<p className="error-banner" role="alert">{error}</p>}</>;
  if(!data)return <>{feedback}{!error&&<AppLoading/>}</>;

  const departments=[...new Set(data.users.map(u=>u.department||''))].sort((a,b)=>a.localeCompare(b,'th'));
  const filteredUsers=data.users.filter(u=>
    [String(u.id),u.name,u.email,u.username,u.nickname,u.department,accountTypeLabel(u.role)].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
    &&(!accountType||(accountType==='owner'?u.role==='owner':accountType==='developer'?u.role==='developer':(u.role!=='owner'&&u.role!=='developer')))
    &&(!departmentFilter||'dept:'+(u.department||'')===departmentFilter)
    &&(!statusFilter||Number(!!u.active)===Number(statusFilter))
  );
  const pages=Math.max(1,Math.ceil(filteredUsers.length/PAGE_SIZE));
  const currentPage=Math.min(page,pages);
  const visibleUsers=filteredUsers.slice((currentPage-1)*PAGE_SIZE,currentPage*PAGE_SIZE);
  const basicRole=data.builder_security.basic_role||data.roles.find(r=>r.name!=="owner"&&r.name!=="developer")?.name||"builder_user";

  return <section className="users-page">
    {!!data.global_login_locked_until&&data.global_login_locked_until>Date.now()&&<p className="error-banner" role="status">ระบบจำกัดการเข้าสู่ระบบส่วนกลางจนถึง {new Date(data.global_login_locked_until).toLocaleString("th-TH")} การปลดล็อกรายบัญชีไม่ล้างข้อจำกัดนี้</p>}
    <div className="page-heading">
      <div><div className="eyebrow">การตั้งค่าความปลอดภัย</div><h1>บัญชีผู้ใช้และ Builder</h1><p>จัดการบัญชีส่วนกลาง นักพัฒนา และสิทธิ์ผู้พัฒนาแอป</p></div>
      {tab==="users"&&<button className="primary" disabled={!data.builder_security.separated} title={!data.builder_security.separated?"กรุณาย้ายสิทธิ์เดิมในแท็บสิทธิ์จัดการ Builder ก่อนเพิ่มบัญชี":undefined} onClick={()=>{setError("");setAccount({name:"",email:"",username:"",nickname:"",department:"",avatar:"",role:basicRole,active:true,password:""});}}><Icon name="plus"/>เพิ่มผู้ใช้</button>}
    </div>

    <div className="users-tabs" role="tablist" aria-label="จัดการผู้ใช้และสิทธิ์">
      {[["users","ผู้ใช้"],["roles","สิทธิ์จัดการ Builder"],["settings","ค่าตั้งค่าผู้ใช้"]].filter(([id])=>!central||id!=="settings").map(([id,label])=><button key={id} role="tab" aria-selected={tab===id} onClick={()=>{history.replaceState(history.state,"",central?"/apps?tab=central&section=users&userTab="+id:"/users?tab="+id);setTab(id);setQuery("");setError("");}}>{label}{id!=="settings"&&<span className="badge">{id==="users"?data.users.length:data.builder_security.builders.length}</span>}</button>)}
    </div>

    {success&&<p className="success-banner" role="status"><Icon name="check"/>{success}</p>}
    {!account&&!reset&&!confirm&&feedback}

    {tab==="users"&&<div className="users-toolbar">
      <div className="search-box users-search-box"><Icon name="search"/><input aria-label="ค้นหาผู้ใช้" placeholder="ค้นหา ID, ชื่อ, ชื่อเล่น, บัญชี, อีเมล หรือแผนก…" value={query} onChange={e=>setQuery(e.target.value)}/></div>
      <div className="users-filters">
        <SearchSelect aria-label="กรองประเภทบัญชี" value={accountType} onChange={e=>setAccountType(e.target.value)}>
          <option value="">ทุกประเภทบัญชี</option>
          <option value="owner">เจ้าของ Builder</option>
          <option value="developer">นักพัฒนา</option>
          <option value="user">ผู้ใช้งาน</option>
        </SearchSelect>
        <SearchSelect aria-label="กรองแผนก" value={departmentFilter} onChange={e=>setDepartmentFilter(e.target.value)}>
          <option value="">ทุกแผนก</option>
          {departments.map(department=><option key={department} value={'dept:'+department}>{department||'ยังไม่ระบุแผนก'}</option>)}
        </SearchSelect>
        <SearchSelect aria-label="กรองสถานะ" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}>
          <option value="">ทุกสถานะ</option>
          <option value="1">เปิดใช้งาน</option>
          <option value="0">ปิดใช้งาน</option>
        </SearchSelect>
        {(accountType||departmentFilter||statusFilter)&&<button className="icon-button" type="button" aria-label="ล้างตัวกรองผู้ใช้" title="ล้างตัวกรอง" onClick={()=>{setAccountType('');setDepartmentFilter('');setStatusFilter('');}}><Icon name="close"/></button>}
      </div>
    </div>}

    {tab==="settings"?<UserSettingsEditor manage/>:tab==="users"?<>
      <p className="field-help">บัญชีนี้แยกจากตารางข้อมูลของแอป ผู้ใช้ที่ถูกปิดใช้งานจะเข้าสู่ระบบไม่ได้ · ประเภท “นักพัฒนา” สามารถกำหนดแอปที่ดูแลได้ในแท็บ “สิทธิ์จัดการ Builder”</p>
      <p className="users-result-count" role="status">แสดง {visibleUsers.length} จาก {filteredUsers.length} รายการที่พบ (ทั้งหมด {data.users.length} บัญชี)</p>
      <div className="scroll users-table-scroll users-table-viewport">
        <table className="users-table users-table-compact">
          <thead>
            <tr>
              <th>userID</th>
              <th>ผู้ใช้</th>
              <th>บัญชีผู้ใช้</th>
              <th>ชื่อเล่น</th>
              <th>อีเมล</th>
              <th>แผนก</th>
              <th>ประเภทบัญชี</th>
              <th>สถานะ</th>
              <th>จัดการ</th>
            </tr>
          </thead>
          <tbody>
            {visibleUsers.map(u=><tr key={u.id}>
              <td className="users-id-cell">{u.id}</td>
              <td><div className="users-name-cell">{u.avatar&&<img src={u.avatar} alt=""/>}<strong title={u.name}>{u.name}</strong>{u.id===me?.id&&<span className="badge blue">คุณ</span>}</div></td>
              <td title={u.username||u.email}>{u.username||u.email||'—'}</td>
              <td title={u.nickname}>{u.nickname||'—'}</td>
              <td title={u.email}>{u.email||'—'}</td>
              <td title={u.department}>{u.department||'ยังไม่ระบุแผนก'}</td>
              <td title={lastOwner(u)?'เจ้าของ Builder บัญชีสุดท้าย':undefined}>
                <span className={`badge ${u.role==='owner'?'blue':u.role==='developer'?'purple':''}`}>{accountTypeLabel(u.role)}</span>
              </td>
              <td>
                <span className={`badge ${u.active?"green":""}`}>{u.active?"เปิดใช้งาน":"ปิดใช้งาน"}</span>
                {!!u.login_locked_until&&u.login_locked_until>Date.now()&&<span className="badge" title={"ล็อกถึง "+new Date(u.login_locked_until).toLocaleString("th-TH")}>ล็อกเข้าสู่ระบบ</span>}
              </td>
              <td>
                <div className="users-row-buttons">
                  <button aria-label="แก้ไข" title="แก้ไข" onClick={()=>{setError("");setAccount({...u,active:!!u.active,password:""});}}><Icon name="edit"/></button>
                  <button aria-label="ปลดล็อกเข้าสู่ระบบ" title="ปลดล็อกเข้าสู่ระบบ" disabled={busy} onClick={()=>{setError("");setConfirm({title:"ปลดล็อกเข้าสู่ระบบ",message:`ล้างจำนวนครั้งที่เข้าสู่ระบบผิดของ ${u.name} เพื่อให้ลองเข้าสู่ระบบได้อีกครั้ง ไม่เปลี่ยนรหัสผ่านหรือสถานะบัญชี และไม่ล้างข้อจำกัดส่วนกลาง`,body:{op:"unlock_login",id:u.id}});}}><Icon name="key"/></button>
                  <button aria-label="ตั้งรหัสผ่านใหม่" title="ตั้งรหัสผ่านใหม่" onClick={()=>{setError("");setPassword("");setReset(u);}}><Icon name="lock"/></button>
                  <button aria-label="ออกจากระบบ" title="ออกจากระบบ" onClick={()=>{setError("");setConfirm({title:"ออกจากระบบทุกอุปกรณ์",message:`${u.name} ต้องเข้าสู่ระบบใหม่อีกครั้ง${u.id===me?.id?" รวมถึงบัญชีที่คุณกำลังใช้อยู่":""}`,body:{op:"revoke_sessions",id:u.id}});}}><Icon name="external"/></button>
                  <button aria-label="ลบบัญชี" className="danger" disabled={lastOwner(u)} title={lastOwner(u)?"ต้องมีเจ้าของแอปอย่างน้อยหนึ่งบัญชี":"ลบบัญชี"} onClick={()=>{setError("");setConfirm({title:"ลบบัญชีผู้ใช้",message:`ลบบัญชี ${u.name} ข้อมูลในตารางของแอปยังคงอยู่`,body:{op:"delete_user",id:u.id},danger:true});}}><Icon name="trash"/></button>
                </div>
              </td>
            </tr>)}
            {!visibleUsers.length&&<tr><td colSpan={9} className="users-empty">ไม่พบผู้ใช้ที่ตรงกับการค้นหาและตัวกรอง</td></tr>}
          </tbody>
        </table>
      </div>
      {filteredUsers.length>PAGE_SIZE&&<div className="app-members-pagination">
        <span>หน้า {currentPage} / {pages} · หน้าละ {PAGE_SIZE} บัญชี</span>
        <div>
          <button type="button" className="icon-button" aria-label="ผู้ใช้หน้าก่อนหน้า" disabled={busy||currentPage<=1} onClick={()=>setPage(currentPage-1)}><Icon name="chevron" style={{transform:"rotate(180deg)"}}/></button>
          <button type="button" className="icon-button" aria-label="ผู้ใช้หน้าถัดไป" disabled={busy||currentPage>=pages} onClick={()=>setPage(currentPage+1)}><Icon name="chevron"/></button>
        </div>
      </div>}
    </>:<BuilderAccessEditor security={data.builder_security} users={data.users} busy={busy} error={error} onSave={send}/>}

    {account&&<EditorDialog title={account.id?"แก้ไขผู้ใช้":"เพิ่มผู้ใช้"} busy={busy} onClose={close} footer={<><button disabled={busy} onClick={close}>ยกเลิก</button><button className="primary" disabled={busy} onClick={()=>send({...account,op:account.id?"edit_user":"create_user"},"บันทึกผู้ใช้แล้ว")}>{busy?"กำลังบันทึก…":"บันทึกผู้ใช้"}</button></>}>
      <div className="data-form">
        <ProfileAvatarField value={account.avatar} onChange={avatar=>setAccount(current=>current?{...current,avatar}:current)} busy={busy} onBusy={setBusy} onError={setError}/>
        <div className="field"><label htmlFor="user-nickname">ชื่อเล่น *</label><input id="user-nickname" autoFocus required maxLength={100} value={account.nickname} onChange={e=>setAccount({...account,nickname:e.target.value})}/></div>
        <div className="field"><label htmlFor="user-name">ชื่อผู้ใช้ *</label><input id="user-name" maxLength={100} value={account.name} onChange={e=>setAccount({...account,name:e.target.value})}/></div>
        <div className="field"><label htmlFor="user-department">แผนก *</label><input id="user-department" required maxLength={100} value={account.department} onChange={e=>setAccount({...account,department:e.target.value})}/></div>
        <div className="field"><label htmlFor="user-email">อีเมล (ไม่บังคับ)</label><input id="user-email" type="email" autoComplete="off" value={account.email} onChange={e=>setAccount({...account,email:e.target.value})}/></div>
        <div className="field">
          <label htmlFor="user-role">ประเภทบัญชี *</label>
          <SearchSelect id="user-role" value={account.role} disabled={!!account.id&&lastOwner(data.users.find(u=>u.id===account.id)!)} onChange={e=>setAccount({...account,role:e.target.value})}>
            <option value="">เลือกประเภทบัญชี</option>
            <option value="owner">เจ้าของ Builder</option>
            <option value="developer">นักพัฒนา</option>
            <option value={account.id&&account.role!=="owner"&&account.role!=="developer"?account.role:basicRole}>ผู้ใช้งาน</option>
          </SearchSelect>
        </div>
        <div className="field"><label htmlFor="user-username">บัญชีผู้ใช้งาน *</label><input id="user-username" required autoComplete="off" maxLength={100} value={account.username} onChange={e=>setAccount({...account,username:e.target.value})}/><small className="hint">ใช้ตัวอักษรอังกฤษ ตัวเลข จุด ขีดกลาง หรือขีดล่าง</small></div>
        {!account.id&&<div className="field"><label htmlFor="user-password">รหัสผ่าน * (4–128 ตัวอักษร)</label><input id="user-password" type="password" autoComplete="new-password" minLength={4} maxLength={128} value={account.password} onChange={e=>setAccount({...account,password:e.target.value})}/></div>}
        <label className="users-check"><input type="checkbox" checked={account.active} disabled={!!account.id&&lastOwner(data.users.find(u=>u.id===account.id)!)} onChange={e=>setAccount({...account,active:e.target.checked})}/>เปิดใช้งานบัญชี</label>
      </div>
      {account.id&&<p className="field-help">เปลี่ยนบัญชีผู้ใช้ อีเมล หรือปิดบัญชี จะออกจากระบบทุกอุปกรณ์{account.id===me?.id?" รวมถึงบัญชีที่คุณกำลังใช้อยู่":""}</p>}
      {feedback}
    </EditorDialog>}

    {reset&&<EditorDialog title="ตั้งรหัสผ่านใหม่" subtitle={reset.username||reset.email} busy={busy} onClose={close} footer={<><button disabled={busy} onClick={close}>ยกเลิก</button><button className="primary" disabled={busy} onClick={()=>send({op:"reset_password",id:reset.id,password},"ตั้งรหัสผ่านใหม่แล้ว")}>บันทึกรหัสผ่านใหม่</button></>}>
      <div className="field"><label htmlFor="reset-password">รหัสผ่านใหม่ (4–128 ตัวอักษร)</label><input id="reset-password" autoFocus type="password" autoComplete="new-password" maxLength={128} value={password} onChange={e=>setPassword(e.target.value)}/></div>
      <p className="field-help">ผู้ใช้จะออกจากระบบทุกอุปกรณ์และต้องใช้รหัสผ่านใหม่นี้{reset.id===me?.id?" รวมถึงบัญชีที่คุณกำลังใช้อยู่":""}</p>
      {feedback}
    </EditorDialog>}

    {confirm&&<ConfirmDialog titleId="users-confirm" busy={busy} onCancel={()=>{setConfirm(null);setError("");}}>
      <h2 id="users-confirm">{confirm.title}</h2>
      <p>{confirm.message}</p>
      {feedback}
      <div className="row">
        <button disabled={busy} onClick={()=>{setConfirm(null);setError("");}}>ยกเลิก</button>
        <button disabled={busy} className={confirm.danger?"danger":"primary"} onClick={()=>send(confirm.body,confirm.title+"แล้ว")}>{confirm.title}</button>
      </div>
    </ConfirmDialog>}
  </section>;
}
