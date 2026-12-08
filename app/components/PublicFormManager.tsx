"use client";

import { useCallback, useEffect, useState } from "react";
import type { Column } from "@/lib/columns";
import { PUBLIC_SUPPORTED_TYPES, type PublicFormRecord } from "@/lib/public-forms-types";
import Icon from "./Icon";
import "./feature-panels.css";

type TableInfo = { name: string; label: string; columns: Column[] };

export default function PublicFormManager({
  tables,
  onClose,
}: {
  tables: TableInfo[];
  onClose: () => void;
}) {
  const [items, setItems] = useState<PublicFormRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedId, setCopiedId] = useState("");

  const [editing, setEditing] = useState<PublicFormRecord | null>(null);
  const [creating, setCreating] = useState(false);
  const [tableName, setTableName] = useState(tables[0]?.name || "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [successMessage, setSuccessMessage] = useState("ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณครับ");
  const [visibleCols, setVisibleCols] = useState<string[]>([]);
  const [trackingEnabled, setTrackingEnabled] = useState(true);
  const [trackingCols, setTrackingCols] = useState<string[]>([]);
  const [fixedKey, setFixedKey] = useState("");
  const [fixedVal, setFixedVal] = useState("");
  const [fixedValues, setFixedValues] = useState<Record<string, string>>({});
  const [expiresDate, setExpiresDate] = useState("");
  const [maxSubmissions, setMaxSubmissions] = useState("");
  const [active, setActive] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await fetch("/api/public-forms", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "โหลดรายการฟอร์มสาธารณะไม่สำเร็จ");
      setItems(Array.isArray(d.items) ? d.items : []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const currentTable = tables.find((t) => t.name === tableName);
  const supportedCols = (currentTable?.columns || []).filter(
    (c) => !c.is_virtual && PUBLIC_SUPPORTED_TYPES.has(c.type)
  );
  const allPhysicalCols = (currentTable?.columns || []).filter((c) => !c.is_virtual);

  function startCreate() {
    const firstTbl = tables[0];
    const cols = (firstTbl?.columns || [])
      .filter((c) => !c.is_virtual && PUBLIC_SUPPORTED_TYPES.has(c.type))
      .slice(0, 5)
      .map((c) => c.name);
    setEditing(null);
    setCreating(true);
    setTableName(firstTbl?.name || "");
    setTitle(firstTbl ? `แบบฟอร์ม${firstTbl.label}` : "แบบฟอร์มสาธารณะ");
    setDescription("");
    setSuccessMessage("ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณครับ");
    setVisibleCols(cols);
    setTrackingEnabled(true);
    setTrackingCols(cols.slice(0, 3));
    setFixedValues({});
    setExpiresDate("");
    setMaxSubmissions("");
    setActive(true);
    setErr("");
    setNotice("");
  }

  function startEdit(item: PublicFormRecord) {
    setCreating(false);
    setEditing(item);
    setTableName(item.table_name);
    setTitle(item.title);
    setDescription(item.description);
    setSuccessMessage(item.success_message);
    setVisibleCols(item.visible_columns);
    setTrackingEnabled(item.tracking_enabled);
    setTrackingCols(item.tracking_columns);
    setFixedValues(item.fixed_values);
    setExpiresDate(item.expires_at ? new Date(item.expires_at).toISOString().slice(0, 10) : "");
    setMaxSubmissions(item.max_submissions != null ? String(item.max_submissions) : "");
    setActive(item.active);
    setErr("");
    setNotice("");
  }

  async function saveForm() {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const payload = {
        ...(editing ? { id: editing.id } : { table_name: tableName }),
        title: title.trim(),
        description: description.trim(),
        success_message: successMessage.trim(),
        visible_columns: visibleCols,
        fixed_values: fixedValues,
        tracking_enabled: trackingEnabled,
        tracking_columns: trackingCols,
        active,
        expires_at: expiresDate ? new Date(`${expiresDate}T23:59:59+07:00`).getTime() : null,
        max_submissions: maxSubmissions.trim() ? Number(maxSubmissions) : null,
      };
      const r = await fetch("/api/public-forms", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "บันทึกฟอร์มสาธารณะไม่สำเร็จ");
      setCreating(false);
      setEditing(null);
      setNotice(editing ? "บันทึกการแก้ไขฟอร์มสาธารณะแล้ว" : "สร้างลิงก์ฟอร์มสาธารณะเรียบร้อยแล้ว");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(item: PublicFormRecord) {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/public-forms", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, active: !item.active }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "สลับสถานะไม่สำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeForm(item: PublicFormRecord) {
    if (!confirm(`ลบลิงก์ฟอร์มสาธารณะ "${item.title}"? (ข้อมูลที่ส่งเข้ามาแล้วในตารางจะไม่ถูกลบ)`)) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch(`/api/public-forms?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "ลบไม่สำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const shareUrl = (slug: string) => `${typeof window !== "undefined" ? window.location.origin : ""}/public/${slug}`;
  const totalSubs = items.reduce((s, i) => s + i.submission_count, 0);

  return (
    <div className="fp-modal-backdrop" role="dialog" aria-modal="true" aria-label="จัดการฟอร์มสาธารณะ (Public Form)">
      <div className="fp-modal-panel">
        <header className="fp-header">
          <div className="fp-header-copy">
            <h2>ฟอร์มสาธารณะ &amp; ลิงก์ติดตามสถานะ (Public Form)</h2>
            <p>แชร์ลิงก์ให้คนภายนอกกรอกข้อมูลลงตารางได้โดยไม่ต้องล็อกอิน พร้อมออกรหัส Tracking ตรวจสอบสถานะ</p>
          </div>
          <div className="row">
            {!creating && !editing && (
              <button type="button" className="primary" disabled={busy || !tables.length} onClick={startCreate}>
                <Icon name="plus" /> สร้างฟอร์มสาธารณะ
              </button>
            )}
            <button type="button" onClick={onClose}>ปิด</button>
          </div>
        </header>

        {!creating && !editing && (
          <div className="fp-stats">
            <div className="fp-stat-card">
              <small>ฟอร์มทั้งหมด</small>
              <strong>{items.length}</strong>
            </div>
            <div className="fp-stat-card">
              <small>เปิดรับข้อมูลอยู่</small>
              <strong>{items.filter((i) => i.active).length}</strong>
            </div>
            <div className="fp-stat-card">
              <small>ยอดส่งข้อมูลสะสม</small>
              <strong>{totalSubs.toLocaleString("th-TH")}</strong>
            </div>
          </div>
        )}

        {err && <p className="error-banner" role="alert">{err}</p>}
        {notice && <p className="success-banner" role="status">{notice}</p>}

        {creating || editing ? (
          <div className="fp-form-card">
            <div className="fp-section-head">
              <div className="fp-section-title">
                <h3>{editing ? `แก้ไขฟอร์ม: ${editing.title}` : "สร้างฟอร์มสาธารณะใหม่"}</h3>
                <small>เลือกเฉพาะคอลัมน์ที่ต้องการเปิดให้คนภายนอกกรอก ข้อมูลอื่นจะถูกซ่อนและป้องกันอัตโนมัติ</small>
              </div>
              <button type="button" onClick={() => { setCreating(false); setEditing(null); }}>ยกเลิก</button>
            </div>

            <div className="fp-form-group">
              <div className="fp-form-group-title">
                <span className="fp-step-badge">1</span>
                <span>ข้อมูลพื้นฐานและตารางปลายทาง</span>
              </div>
              <div className="fp-grid-2">
                <div className="field">
                  <label>ชื่อฟอร์ม</label>
                  <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="เช่น แบบฟอร์มแจ้งซ่อม / สมัครสมาชิก" />
                </div>
                {!editing && (
                  <div className="field">
                    <label>ตารางข้อมูลปลายทาง</label>
                    <select
                      value={tableName}
                      onChange={(e) => {
                        const next = e.target.value;
                        setTableName(next);
                        const tbl = tables.find((t) => t.name === next);
                        const cols = (tbl?.columns || [])
                          .filter((c) => !c.is_virtual && PUBLIC_SUPPORTED_TYPES.has(c.type))
                          .slice(0, 5)
                          .map((c) => c.name);
                        setVisibleCols(cols);
                        setTrackingCols(cols.slice(0, 3));
                      }}
                    >
                      {tables.map((t) => <option key={t.name} value={t.name}>{t.label} ({t.name})</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="field">
                <label>คำอธิบาย (แสดงใต้หัวข้อฟอร์ม)</label>
                <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="คำแนะนำสำหรับผู้กรอก…" />
              </div>
            </div>

            <div className="fp-form-group">
              <div className="fp-form-group-title">
                <span className="fp-step-badge">2</span>
                <span>คอลัมน์ที่เปิดให้กรอก และค่าเริ่มต้นฝั่งเซิร์ฟเวอร์</span>
              </div>
              <div className="field">
                <label>คอลัมน์ที่ผู้ภายนอกเห็นและกรอกได้ ({visibleCols.length} ช่อง)</label>
                <div className="fp-chip-grid">
                  {supportedCols.map((c) => {
                    const checked = visibleCols.includes(c.name);
                    return (
                      <label key={c.name} className={`fp-chip-check ${checked ? "is-checked" : ""}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setVisibleCols(e.target.checked ? [...visibleCols, c.name] : visibleCols.filter((x) => x !== c.name))
                          }
                        />
                        <span>{c.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="field">
                <label>ค่าคงที่บังคับฝั่งเซิร์ฟเวอร์ (Fixed Values — ซ่อนจากผู้กรอกและแก้ไม่ได้)</label>
                <div className="fp-inline-add">
                  <select value={fixedKey} onChange={(e) => setFixedKey(e.target.value)}>
                    <option value="">-- เลือกคอลัมน์ --</option>
                    {allPhysicalCols.map((c) => <option key={c.name} value={c.name}>{c.label} ({c.name})</option>)}
                  </select>
                  <input value={fixedVal} onChange={(e) => setFixedVal(e.target.value)} placeholder="ค่าคงที่ เช่น รอดำเนินการ" />
                  <button
                    type="button"
                    disabled={!fixedKey || !fixedVal.trim()}
                    onClick={() => {
                      setFixedValues({ ...fixedValues, [fixedKey]: fixedVal.trim() });
                      setFixedKey("");
                      setFixedVal("");
                    }}
                  >
                    เพิ่มค่าคงที่
                  </button>
                </div>
                {Object.keys(fixedValues).length > 0 && (
                  <div className="fp-chip-grid" style={{ marginTop: 8 }}>
                    {Object.entries(fixedValues).map(([k, v]) => (
                      <span key={k} className="badge blue" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        {k} = {v}
                        <button type="button" style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, minHeight: 0 }} onClick={() => { const next = { ...fixedValues }; delete next[k]; setFixedValues(next); }}>×</button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="fp-form-group">
              <div className="fp-form-group-title">
                <span className="fp-step-badge">3</span>
                <span>การติดตามสถานะ (Tracking) และข้อจำกัดการรับข้อมูล</span>
              </div>
              <label className={`fp-chip-check ${trackingEnabled ? "is-checked" : ""}`} style={{ width: "fit-content" }}>
                <input type="checkbox" checked={trackingEnabled} onChange={(e) => setTrackingEnabled(e.target.checked)} />
                <span>เปิดระบบออกรหัสติดตามสถานะ (Tracking Portal)</span>
              </label>

              {trackingEnabled && (
                <div className="field">
                  <label>คอลัมน์ที่แสดงในหน้าติดตามสถานะ (เลือกเฉพาะข้อมูลที่เปิดเผยได้ เช่น สถานะ, หัวข้อ)</label>
                  <div className="fp-chip-grid">
                    {allPhysicalCols.map((c) => {
                      const checked = trackingCols.includes(c.name);
                      return (
                        <label key={c.name} className={`fp-chip-check ${checked ? "is-checked" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setTrackingCols(e.target.checked ? [...trackingCols, c.name] : trackingCols.filter((x) => x !== c.name))
                            }
                          />
                          <span>{c.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="fp-grid-2">
                <div className="field">
                  <label>วันหมดอายุลิงก์ (ไม่บังคับ)</label>
                  <input type="date" value={expiresDate} onChange={(e) => setExpiresDate(e.target.value)} />
                </div>
                <div className="field">
                  <label>จำกัดจำนวนครั้งที่ส่งสูงสุด (ไม่บังคับ)</label>
                  <input type="number" min={1} value={maxSubmissions} onChange={(e) => setMaxSubmissions(e.target.value)} placeholder="ไม่จำกัด" />
                </div>
              </div>

              <div className="field">
                <label>ข้อความขอบคุณหลังส่งสำเร็จ</label>
                <input value={successMessage} onChange={(e) => setSuccessMessage(e.target.value)} />
              </div>

              <label className={`fp-chip-check ${active ? "is-checked" : ""}`} style={{ width: "fit-content" }}>
                <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
                <span>เปิดรับข้อมูลทันที</span>
              </label>
            </div>

            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" onClick={() => { setCreating(false); setEditing(null); }}>ยกเลิก</button>
              <button type="button" className="primary" disabled={busy || !title.trim() || !visibleCols.length} onClick={() => void saveForm()}>
                <Icon name="check" /> {busy ? "กำลังบันทึก…" : editing ? "บันทึกการแก้ไข" : "สร้างลิงก์ฟอร์มสาธารณะ"}
              </button>
            </div>
          </div>
        ) : loading ? (
          <p className="hint">กำลังโหลด…</p>
        ) : !items.length ? (
          <div className="fp-empty">
            <strong>ยังไม่มีฟอร์มสาธารณะในแอปนี้</strong>
            <p>กดปุ่ม “สร้างฟอร์มสาธารณะ” ด้านบน เพื่อสร้างลิงก์แชร์ให้คนภายนอกกรอกข้อมูลโดยไม่ต้องล็อกอิน</p>
          </div>
        ) : (
          <div className="fp-item-list">
            {items.map((item) => {
              const url = shareUrl(item.slug);
              return (
                <article key={item.id} className="fp-item-card">
                  <div className="fp-item-top">
                    <div className="fp-item-title">
                      <strong>{item.title}</strong>
                      <span className={`fp-status-dot ${item.active ? "is-ok" : "is-off"}`}>
                        {item.active ? "● เปิดรับข้อมูล" : "○ ปิดชั่วคราว"}
                      </span>
                      <span className="badge blue">
                        ส่งแล้ว {item.submission_count}{item.max_submissions ? ` / ${item.max_submissions}` : ""} รายการ
                      </span>
                    </div>
                    <div className="fp-item-actions">
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          navigator.clipboard?.writeText(url);
                          setCopiedId(item.id);
                          setTimeout(() => setCopiedId(""), 2000);
                        }}
                      >
                        {copiedId === item.id ? "คัดลอกลิงก์แล้ว ✓" : "คัดลอกลิงก์"}
                      </button>
                      <a className="button" href={`/public/${item.slug}`} target="_blank" rel="noreferrer">
                        เปิดดูฟอร์ม ↗
                      </a>
                      <button type="button" disabled={busy} onClick={() => startEdit(item)}>แก้ไข</button>
                      <button type="button" disabled={busy} onClick={() => void toggleActive(item)}>
                        {item.active ? "ปิดรับ" : "เปิดรับ"}
                      </button>
                      <button type="button" className="danger-text" disabled={busy} onClick={() => void removeForm(item)}>ลบ</button>
                    </div>
                  </div>
                  <div className="fp-meta-bar">
                    <span>ตาราง: <code>{item.table_name}</code></span>
                    <span>ลิงก์: <code>/public/{item.slug}</code></span>
                    {item.tracking_enabled && <span>เปิดระบบ Tracking</span>}
                    {item.expires_at && <span>หมดอายุ: {new Date(item.expires_at).toLocaleDateString("th-TH")}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
