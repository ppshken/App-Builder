"use client";
import {useEffect,useState} from 'react';
import Link from 'next/link';
import Icon from '../../components/Icon';
import '../sources.css';

type ConnectionForm={
  host:string;
  port:number;
  database:string;
  user:string;
  password:string;
  schema:string;
  sslMode:'verify-full'|'require'|'disable';
};

type SavedProfile={id:string;label:string;host:string;port:number;database:string;user:string;schema:string;createdAt:number};

type TableInfo={schema:string;name:string;kind:string};
type ColumnInfo={name:string;dataType:string;nullable:boolean;primaryKey:boolean};
type DescribeResult={
  table:string;
  schema:string;
  primaryKey:string[];
  columns:ColumnInfo[];
  capabilities?:{read:boolean;write:boolean;reason?:string};
};
type PreviewResult={
  columns:string[];
  rows:Record<string,unknown>[];
  limit:number;
  offset:number;
};

async function callExternalPostgres(payload:Record<string,unknown>){
  const res=await fetch('/api/external-postgres',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload),
  });
  const json=await res.json();
  if(!res.ok)throw Error(json.error||'เชื่อมต่อ PostgreSQL ไม่สำเร็จ');
  return json;
}

export default function ExternalPostgresPage(){
  const [conn,setConn]=useState<ConnectionForm>({
    host:'127.0.0.1',
    port:5432,
    database:'postgres',
    user:'postgres',
    password:'',
    schema:'public',
    sslMode:'verify-full',
  });
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [tables,setTables]=useState<TableInfo[]>([]);
  const [query,setQuery]=useState('');
  const [selectedTable,setSelectedTable]=useState<string>('');
  const [schemaInfo,setSchemaInfo]=useState<DescribeResult|null>(null);
  const [preview,setPreview]=useState<PreviewResult|null>(null);
  const [limit,setLimit]=useState(25);
  const [offset,setOffset]=useState(0);
  const [profiles,setProfiles]=useState<SavedProfile[]>([]);
  const [profileLabel,setProfileLabel]=useState('');
  const [activeProfileId,setActiveProfileId]=useState('');

  useEffect(()=>{
    callExternalPostgres({op:'profiles_list'}).then(r=>setProfiles(Array.isArray(r.profiles)?r.profiles:[])).catch(()=>{});
  },[]);

  const patch=(p:Partial<ConnectionForm>)=>{setActiveProfileId('');setConn(prev=>({...prev,...p}));};

  function connectionPayload(){
    if(activeProfileId)return {profile_id:activeProfileId};
    return {
      connection:{
        host:conn.host.trim(),
        port:Number(conn.port),
        database:conn.database.trim(),
        user:conn.user.trim(),
        password:conn.password,
        sslMode:conn.sslMode,
      },
    };
  }

  async function saveProfile(){
    if(!profileLabel.trim()){setError('กรุณาตั้งชื่อโปรไฟล์ก่อนบันทึก');return;}
    setBusy(true);setError('');setNotice('');
    try{
      const res=await callExternalPostgres({op:'profiles_save',label:profileLabel.trim(),schema:conn.schema.trim()||'public',...connectionPayload()});
      setProfiles(prev=>[...prev,res.profile]);
      setActiveProfileId(res.profile.id);
      setProfileLabel('');
      setNotice(`บันทึกโปรไฟล์ "${res.profile.label}" (เข้ารหัสรหัสผ่านแล้ว)`);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  async function deleteProfile(id:string){
    setBusy(true);setError('');setNotice('');
    try{
      await callExternalPostgres({op:'profiles_delete',id});
      setProfiles(prev=>prev.filter(p=>p.id!==id));
      if(activeProfileId===id)setActiveProfileId('');
      setNotice('ลบโปรไฟล์การเชื่อมต่อแล้ว');
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  function selectProfile(p:SavedProfile){
    setConn(prev=>({...prev,host:p.host,port:p.port,database:p.database,user:p.user,password:'',schema:p.schema||'public'}));
    setActiveProfileId(p.id);
    setNotice(`เลือกโปรไฟล์ "${p.label}" แล้ว (ใช้รหัสผ่านที่เข้ารหัสบนเซิร์ฟเวอร์)`);
  }

  async function testConnection(){
    setBusy(true);setError('');setNotice('');
    try{
      const result=await callExternalPostgres({op:'test',...connectionPayload()});
      setNotice(`เชื่อมต่อสำเร็จ (${result.database||'PostgreSQL'} · ${result.connected?'connected':'ready'})`);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  async function discoverTables(){
    setBusy(true);setError('');setNotice('');
    try{
      const result=await callExternalPostgres({
        op:'tables',
        ...connectionPayload(),
        schema:conn.schema.trim()||'public',
      });
      const list=Array.isArray(result.tables)?result.tables as TableInfo[]:[];
      setTables(list);
      setSelectedTable('');
      setSchemaInfo(null);
      setPreview(null);
      setNotice(`พบตารางและ View ทั้งหมด ${list.length} รายการใน schema "${conn.schema.trim()||'public'}"`);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  async function inspectTable(tableName:string){
    setBusy(true);setError('');setSelectedTable(tableName);setPreview(null);setOffset(0);
    try{
      const result=await callExternalPostgres({
        op:'describe',
        ...connectionPayload(),
        schema:conn.schema.trim()||'public',
        table:tableName,
      });
      setSchemaInfo(result as DescribeResult);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  async function loadPreview(tableName:string,nextOffset:number,nextLimit:number){
    setBusy(true);setError('');
    try{
      const result=await callExternalPostgres({
        op:'preview',
        ...connectionPayload(),
        schema:conn.schema.trim()||'public',
        table:tableName,
        limit:nextLimit,
        offset:nextOffset,
      });
      setOffset(nextOffset);
      setPreview(result as PreviewResult);
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }

  const filteredTables=tables.filter(t=>t.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="external-sources">
      <header className="page-heading">
        <div>
          <h1>External PostgreSQL</h1>
          <p className="hint">ทดสอบการเชื่อมต่อ สำรวจ Schema ตรวจสอบสิทธิ์อ่าน/เขียน และดูตัวอย่างข้อมูลจากฐานข้อมูล PostgreSQL ภายนอก</p>
        </div>
        <div className="row">
          <Link href="/data-sources" className="button">กลับไปหน้า Data Sources</Link>
          <Link href="/data" className="button">ตารางทั้งหมด</Link>
        </div>
      </header>

      {error&&<p className="error-banner" role="alert">{error}</p>}
      {notice&&<p className="success-banner" role="status">{notice}</p>}

      <section className="panel" style={{marginBottom:'1rem'}}>
        <h2>การเชื่อมต่อ PostgreSQL</h2>
        <div className="external-fields">
          <label>Host (ต้องอยู่ใน Approved Hosts)
            <input disabled={busy} value={conn.host} onChange={e=>patch({host:e.target.value})} placeholder="db.example.com"/>
          </label>
          <label>Port
            <input disabled={busy} type="number" min={1} max={65535} value={conn.port} onChange={e=>patch({port:Number(e.target.value)})}/>
          </label>
          <label>Database
            <input disabled={busy} value={conn.database} onChange={e=>patch({database:e.target.value})}/>
          </label>
          <label>Schema
            <input disabled={busy} value={conn.schema} onChange={e=>patch({schema:e.target.value})} placeholder="public"/>
          </label>
          <label>Username
            <input disabled={busy} value={conn.user} onChange={e=>patch({user:e.target.value})}/>
          </label>
          <label>Password
            <input disabled={busy} type="password" value={conn.password} onChange={e=>patch({password:e.target.value})} autoComplete="off"/>
          </label>
          <label>SSL Mode
            <select disabled={busy} value={conn.sslMode} onChange={e=>patch({sslMode:e.target.value as ConnectionForm['sslMode']})}>
              <option value="verify-full">verify-full (แนะนำสำหรับ Production)</option>
              <option value="require">require</option>
              <option value="disable">disable (เฉพาะเครือข่ายภายใน/ทดสอบ)</option>
            </select>
          </label>
        </div>
        <div className="row" style={{marginTop:'0.75rem',flexWrap:'wrap',gap:'0.5rem'}}>
          <button type="button" className="primary" disabled={busy} onClick={testConnection}>
            <Icon name="play"/>ทดสอบการเชื่อมต่อ
          </button>
          <button type="button" disabled={busy} onClick={discoverTables}>
            <Icon name="search"/>สำรวจตารางและ View
          </button>
          <input
            disabled={busy}
            placeholder="ชื่อโปรไฟล์สำหรับบันทึก..."
            value={profileLabel}
            onChange={e=>setProfileLabel(e.target.value)}
            style={{maxWidth:'14rem'}}
          />
          <button type="button" disabled={busy||!profileLabel.trim()} onClick={saveProfile}>
            <Icon name="check"/>บันทึกโปรไฟล์เข้ารหัส
          </button>
        </div>
        {profiles.length>0&&(
          <div style={{marginTop:'0.75rem',display:'flex',flexWrap:'wrap',gap:'0.5rem',alignItems:'center'}}>
            <span className="hint">โปรไฟล์ที่บันทึกไว้:</span>
            {profiles.map(p=>(
              <span key={p.id} className="row" style={{gap:'0.25rem'}}>
                <button type="button" className={activeProfileId===p.id?'primary':''} disabled={busy} onClick={()=>selectProfile(p)}>
                  {p.label} ({p.host}:{p.port}/{p.database})
                </button>
                <button type="button" aria-label={'ลบโปรไฟล์ '+p.label} disabled={busy} onClick={()=>deleteProfile(p.id)}>×</button>
              </span>
            ))}
          </div>
        )}
      </section>

      <div className="external-source-layout">
        <aside className="panel external-source-list">
          <div className="designer-view-search">
            <Icon name="search"/>
            <input
              aria-label="ค้นหาตาราง PostgreSQL"
              placeholder="ค้นหาตาราง..."
              value={query}
              onChange={e=>setQuery(e.target.value)}
            />
          </div>
          {filteredTables.map(t=>(
            <button
              key={t.schema+'.'+t.name}
              type="button"
              className="nav-item"
              aria-current={selectedTable===t.name?'true':undefined}
              disabled={busy}
              onClick={()=>inspectTable(t.name)}
            >
              <Icon name="external"/>
              <span>{t.name}<small>{t.kind} · {t.schema}</small></span>
            </button>
          ))}
          {!tables.length&&<p className="hint">กด &ldquo;สำรวจตารางและ View&rdquo; เพื่อแสดงรายการจาก PostgreSQL</p>}
        </aside>

        <section className="panel external-source-editor">
          {schemaInfo?(
            <>
              <header className="page-heading">
                <div>
                  <h2>{schemaInfo.schema}.{schemaInfo.table}</h2>
                  <p className="hint">
                    Primary Key: {schemaInfo.primaryKey?.length?schemaInfo.primaryKey.join(', '):'ไม่มี (อ่านอย่างเดียว)'}
                    {schemaInfo.capabilities?.write===false?' · โหมดอ่านอย่างเดียว':''}
                  </p>
                </div>
                <div className="row">
                  <label style={{display:'flex',alignItems:'center',gap:'0.4rem'}}>
                    แถวต่อหน้า
                    <input
                      type="number"
                      min={1}
                      max={100}
                      style={{width:'4.5rem'}}
                      value={limit}
                      onChange={e=>setLimit(Math.max(1,Math.min(100,Number(e.target.value)||25)))}
                    />
                  </label>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={()=>loadPreview(schemaInfo.table,0,limit)}
                  >
                    <Icon name="play"/>ดูตัวอย่างข้อมูล
                  </button>
                </div>
              </header>

              <h3>โครงสร้างคอลัมน์ ({schemaInfo.columns.length})</h3>
              <div className="external-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>ชื่อคอลัมน์</th>
                      <th>ชนิดข้อมูล</th>
                      <th>Nullable</th>
                      <th>Primary Key</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schemaInfo.columns.map(col=>(
                      <tr key={col.name}>
                        <td><code>{col.name}</code></td>
                        <td>{col.dataType}</td>
                        <td>{col.nullable?'ได้':'NOT NULL'}</td>
                        <td>{col.primaryKey?'ใช่':'—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {preview&&(
                <div style={{marginTop:'1rem'}}>
                  <div className="row" style={{justifyContent:'space-between',alignItems:'center',marginBottom:'0.5rem'}}>
                    <h3>ตัวอย่างข้อมูล (แสดง {preview.rows.length} แถว · offset {offset})</h3>
                    <div className="row">
                      <button
                        type="button"
                        disabled={busy||offset===0}
                        onClick={()=>loadPreview(schemaInfo.table,Math.max(0,offset-limit),limit)}
                      >
                        หน้าก่อนหน้า
                      </button>
                      <button
                        type="button"
                        disabled={busy||preview.rows.length<limit}
                        onClick={()=>loadPreview(schemaInfo.table,offset+limit,limit)}
                      >
                        หน้าถัดไป
                      </button>
                    </div>
                  </div>
                  <div className="external-table-scroll">
                    <table>
                      <thead>
                        <tr>
                          {preview.columns.map(col=><th key={col}>{col}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.map((row,idx)=>(
                          <tr key={idx}>
                            {preview.columns.map(col=>(
                              <td key={col}>{row[col]==null?'':typeof row[col]==='object'?JSON.stringify(row[col]):String(row[col])}</td>
                            ))}
                          </tr>
                        ))}
                        {!preview.rows.length&&(
                          <tr><td colSpan={Math.max(1,preview.columns.length)}>ไม่มีข้อมูลในหน้านี้</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ):(
            <div className="empty-state">
              <Icon name="external"/>
              <h2>เลือกตารางจากรายการด้านซ้าย</h2>
              <p>ตรวจสอบคอลัมน์ Primary Key และดูตัวอย่างข้อมูลจาก PostgreSQL ภายนอกได้อย่างปลอดภัย</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
