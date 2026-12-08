"use client";

import { useCallback, useEffect, useState } from "react";
import type { Column } from "@/lib/columns";
import type { ApiKeyRecord, ExternalApiLogRecord, IncomingWebhookRecord } from "@/lib/external-api-types";
import Icon from "./Icon";
import "./feature-panels.css";

type TableInfo = { name: string; label: string; columns: Column[] };

export default function ExternalApiManager({ tables }: { tables: TableInfo[] }) {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [webhooks, setWebhooks] = useState<IncomingWebhookRecord[]>([]);
  const [logs, setLogs] = useState<ExternalApiLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [newRawKey, setNewRawKey] = useState("");
  const [copied, setCopied] = useState("");

  const [keyOpen, setKeyOpen] = useState(false);
  const [keyLabel, setKeyLabel] = useState("");
  const [keyTables, setKeyTables] = useState<string[]>([]);
  const [canRead, setCanRead] = useState(true);
  const [canCreate, setCanCreate] = useState(false);
  const [canUpdate, setCanUpdate] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [keyExpires, setKeyExpires] = useState("");

  const [whOpen, setWhOpen] = useState(false);
  const [whLabel, setWhLabel] = useState("");
  const [whTable, setWhTable] = useState(tables[0]?.name || "");
  const [whMode, setWhMode] = useState<"insert" | "upsert">("insert");
  const [whUpsertKey, setWhUpsertKey] = useState("");
  const [whSecret, setWhSecret] = useState("");
  const [mapCol, setMapCol] = useState("");
  const [mapPath, setMapPath] = useState("");
  const [fieldMap, setFieldMap] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await fetch("/api/external-api", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "โหลดข้อมูล API & Webhook ไม่สำเร็จ");
      setKeys(Array.isArray(d.keys) ? d.keys : []);
      setWebhooks(Array.isArray(d.webhooks) ? d.webhooks : []);
      setLogs(Array.isArray(d.logs) ? d.logs : []);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
  const whTableCols = (tables.find((t) => t.name === whTable)?.columns || []).filter((c) => !c.is_virtual);

  async function createKey() {
    setBusy(true);
    setErr("");
    setNotice("");
    setNewRawKey("");
    try {
      const r = await fetch("/api/external-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "create_key",
          label: keyLabel.trim(),
          allowed_tables: keyTables,
          can_read: canRead,
          can_create: canCreate,
          can_update: canUpdate,
          can_delete: canDelete,
          expires_at: keyExpires ? new Date(`${keyExpires}T23:59:59+07:00`).getTime() : null,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "สร้าง API Key ไม่สำเร็จ");
      setNewRawKey(d.raw_key || "");
      setKeyOpen(false);
      setKeyLabel("");
      setKeyTables([]);
      setNotice("สร้าง API Key เรียบร้อยแล้ว กรุณาคัดลอกเก็บไว้ทันที (แสดงครั้งเดียวเท่านั้น)");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createWebhook() {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const r = await fetch("/api/external-api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "create_webhook",
          label: whLabel.trim(),
          table_name: whTable,
          mode: whMode,
          upsert_key: whUpsertKey,
          field_map: fieldMap,
          secret_header: whSecret.trim(),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "สร้าง Incoming Webhook ไม่สำเร็จ");
      setWhOpen(false);
      setWhLabel("");
      setFieldMap({});
      setWhSecret("");
      setNotice("สร้าง Incoming Webhook เรียบร้อยแล้ว");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleItem(kind: "key" | "webhook", id: string, active: boolean) {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/external-api", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, id, active }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "อัปเดตสถานะไม่สำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteItem(kind: "key" | "webhook", id: string, label: string) {
    if (!confirm(`ลบ ${kind === "key" ? "API Key" : "Webhook"} "${label}"?`)) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch(`/api/external-api?kind=${kind}&id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "ลบไม่สำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const copy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(""), 2000);
  };

  const totalHits = keys.reduce((s, k) => s + k.request_count, 0) + webhooks.reduce((s, w) => s + w.hit_count, 0);

  return (
    <section className="fp-shell">
      <header className="fp-header">
        <div className="fp-header-copy">
          <h2>External REST API &amp; Incoming Webhook</h2>
          <p>
            เชื่อมต่อระบบภายนอก (ERP, GPS, บัญชี, LINE Bot, n8n / Make) ด้วย API Key รายแอป และ Incoming Webhook พร้อมบันทึก Log ทุกคำขอ
          </p>
        </div>
      </header>

      <div className="fp-stats">
        <div className="fp-stat-card">
          <small>API Keys ที่ใช้งานอยู่</small>
          <strong>{keys.filter((k) => k.active).length} / {keys.length}</strong>
        </div>
        <div className="fp-stat-card">
          <small>Incoming Webhooks</small>
          <strong>{webhooks.filter((w) => w.active).length} / {webhooks.length}</strong>
        </div>
        <div className="fp-stat-card">
          <small>คำขอรวมทั้งหมด</small>
          <strong>{totalHits.toLocaleString("th-TH")}</strong>
        </div>
      </div>

      {err && <p className="error-banner" role="alert">{err}</p>}
      {notice && <p className="success-banner" role="status">{notice}</p>}

      {newRawKey && (
        <div className="fp-secret-banner">
          <strong>API Key ใหม่ของคุณ (คัดลอกเก็บไว้ทันที จะไม่แสดงซ้ำอีก)</strong>
          <div className="fp-code-box">
            <code>{newRawKey}</code>
            <button type="button" className="primary" onClick={() => copy("raw", newRawKey)}>
              {copied === "raw" ? "คัดลอกแล้ว ✓" : "คัดลอก Key"}
            </button>
          </div>
          <small className="hint">
            ตัวอย่าง: <code>curl -H &quot;Authorization: Bearer {newRawKey}&quot; {origin}/api/v1/{tables[0]?.name || "table_name"}</code>
          </small>
        </div>
      )}

      {/* Section 1: REST API Keys */}
      <div className="fp-section">
        <div className="fp-section-head">
          <div className="fp-section-title">
            <h3>
              <span className="fp-step-badge">1</span>
              <span>REST API Keys</span>
              <span className="badge">/api/v1/&lt;table&gt;</span>
            </h3>
            <small>รองรับ GET (อ่าน), POST (เพิ่ม/Bulk สูงสุด 100 แถว), PUT/PATCH (แก้ไข), DELETE (ลบ) · Rate Limit 120 req/นาที</small>
          </div>
          <button type="button" className="primary" disabled={busy} onClick={() => setKeyOpen(!keyOpen)}>
            <Icon name="plus" /> {keyOpen ? "ปิดฟอร์ม" : "สร้าง API Key"}
          </button>
        </div>

        {keyOpen && (
          <div className="fp-form-card">
            <div className="fp-grid-2">
              <div className="field">
                <label>ชื่อ API Key</label>
                <input value={keyLabel} onChange={(e) => setKeyLabel(e.target.value)} placeholder="เช่น ERP Sync / PowerBI / n8n" />
              </div>
              <div className="field">
                <label>วันหมดอายุ (ไม่บังคับ)</label>
                <input type="date" value={keyExpires} onChange={(e) => setKeyExpires(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label>สิทธิ์การทำงาน</label>
              <div className="fp-chip-grid">
                {[
                  ["อ่าน (GET)", canRead, setCanRead],
                  ["เพิ่ม (POST)", canCreate, setCanCreate],
                  ["แก้ไข (PUT/PATCH)", canUpdate, setCanUpdate],
                  ["ลบ (DELETE)", canDelete, setCanDelete],
                ].map(([lbl, checked, setter]) => (
                  <label key={lbl as string} className={`fp-chip-check ${checked ? "is-checked" : ""}`}>
                    <input type="checkbox" checked={checked as boolean} onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)} />
                    <span>{lbl as string}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label>จำกัดเฉพาะตาราง (ไม่เลือก = เข้าถึงได้ทุกตารางในแอปนี้)</label>
              <div className="fp-chip-grid">
                {tables.map((t) => {
                  const checked = keyTables.includes(t.name);
                  return (
                    <label key={t.name} className={`fp-chip-check ${checked ? "is-checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setKeyTables(e.target.checked ? [...keyTables, t.name] : keyTables.filter((x) => x !== t.name))}
                      />
                      <span>{t.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setKeyOpen(false)}>ยกเลิก</button>
              <button type="button" className="primary" disabled={busy || !keyLabel.trim()} onClick={() => void createKey()}>
                <Icon name="check" /> สร้าง API Key
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <p className="hint">กำลังโหลด…</p>
        ) : !keys.length ? (
          <div className="fp-empty">
            <strong>ยังไม่มี API Key ในแอปนี้</strong>
            <p>สร้าง API Key เพื่อเชื่อมต่อระบบภายนอกผ่าน REST API v1</p>
          </div>
        ) : (
          <div className="fp-item-list">
            {keys.map((k) => (
              <article key={k.id} className="fp-item-card">
                <div className="fp-item-top">
                  <div className="fp-item-title">
                    <strong>{k.label}</strong>
                    <code>{k.key_prefix}••••</code>
                    <span className={`fp-status-dot ${k.active ? "is-ok" : "is-off"}`}>
                      {k.active ? "● ใช้งานอยู่" : "○ ปิดชั่วคราว"}
                    </span>
                    <span className="badge blue">
                      {[k.can_read && "GET", k.can_create && "POST", k.can_update && "PUT", k.can_delete && "DEL"].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <div className="fp-item-actions">
                    <button type="button" disabled={busy} onClick={() => void toggleItem("key", k.id, !k.active)}>
                      {k.active ? "ปิดชั่วคราว" : "เปิดใช้งาน"}
                    </button>
                    <button type="button" className="danger-text" disabled={busy} onClick={() => void deleteItem("key", k.id, k.label)}>
                      เพิกถอน
                    </button>
                  </div>
                </div>
                <div className="fp-meta-bar">
                  <span>ตาราง: {k.allowed_tables.length ? k.allowed_tables.join(", ") : "ทุกตารางในแอป"}</span>
                  <span>เรียกแล้ว: <strong>{k.request_count.toLocaleString("th-TH")}</strong> ครั้ง</span>
                  {k.last_used_at && <span>ล่าสุด: {new Date(k.last_used_at).toLocaleString("th-TH")}</span>}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Section 2: Incoming Webhooks */}
      <div className="fp-section">
        <div className="fp-section-head">
          <div className="fp-section-title">
            <h3>
              <span className="fp-step-badge">2</span>
              <span>Incoming Webhooks</span>
              <span className="badge">POST /api/webhooks/in/&lt;token&gt;</span>
            </h3>
            <small>ให้ระบบภายนอกยิง JSON เข้ามา Insert หรือ Upsert ลงตารางได้ทันที รองรับ Nested JSON Path Mapping</small>
          </div>
          <button type="button" className="primary" disabled={busy || !tables.length} onClick={() => setWhOpen(!whOpen)}>
            <Icon name="plus" /> {whOpen ? "ปิดฟอร์ม" : "สร้าง Webhook รับข้อมูล"}
          </button>
        </div>

        {whOpen && (
          <div className="fp-form-card">
            <div className="fp-grid-2">
              <div className="field">
                <label>ชื่อ Webhook</label>
                <input value={whLabel} onChange={(e) => setWhLabel(e.target.value)} placeholder="เช่น รับพิกัด GPS / รับออเดอร์จาก LINE" />
              </div>
              <div className="field">
                <label>ตารางปลายทาง</label>
                <select value={whTable} onChange={(e) => { setWhTable(e.target.value); setWhUpsertKey(""); setFieldMap({}); }}>
                  {tables.map((t) => (
                    <option key={t.name} value={t.name}>{t.label} ({t.name})</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="fp-grid-3">
              <div className="field">
                <label>โหมดบันทึก</label>
                <select value={whMode} onChange={(e) => setWhMode(e.target.value as "insert" | "upsert")}>
                  <option value="insert">เพิ่มแถวใหม่เสมอ (Insert)</option>
                  <option value="upsert">อัปเดตถ้าซ้ำ / เพิ่มถ้าใหม่ (Upsert)</option>
                </select>
              </div>
              {whMode === "upsert" && (
                <div className="field">
                  <label>คอลัมน์อ้างอิงเช็คซ้ำ (Upsert Key)</label>
                  <select value={whUpsertKey} onChange={(e) => setWhUpsertKey(e.target.value)}>
                    <option value="">-- เลือกคอลัมน์ --</option>
                    {whTableCols.map((c) => <option key={c.name} value={c.name}>{c.label} ({c.name})</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label>X-Webhook-Secret (ไม่บังคับ)</label>
                <input value={whSecret} onChange={(e) => setWhSecret(e.target.value)} placeholder="รหัสยืนยันความปลอดภัย" />
              </div>
            </div>
            <div className="field">
              <label>Mapping JSON Path (ไม่ระบุ = จับคู่ชื่อคอลัมน์ตรงกัน 1:1 อัตโนมัติ)</label>
              <div className="fp-inline-add">
                <select value={mapCol} onChange={(e) => setMapCol(e.target.value)}>
                  <option value="">-- คอลัมน์ตาราง --</option>
                  {whTableCols.map((c) => <option key={c.name} value={c.name}>{c.label} ({c.name})</option>)}
                </select>
                <input value={mapPath} onChange={(e) => setMapPath(e.target.value)} placeholder="JSON path เช่น data.vehicle.plate" />
                <button
                  type="button"
                  disabled={!mapCol || !mapPath.trim()}
                  onClick={() => {
                    setFieldMap({ ...fieldMap, [mapCol]: mapPath.trim() });
                    setMapCol("");
                    setMapPath("");
                  }}
                >
                  เพิ่ม Mapping
                </button>
              </div>
              {Object.keys(fieldMap).length > 0 && (
                <div className="fp-chip-grid" style={{ marginTop: 8 }}>
                  {Object.entries(fieldMap).map(([k, v]) => (
                    <span key={k} className="badge blue" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      {k} ← {v}
                      <button type="button" style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, minHeight: 0 }} onClick={() => { const n = { ...fieldMap }; delete n[k]; setFieldMap(n); }}>×</button>
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setWhOpen(false)}>ยกเลิก</button>
              <button type="button" className="primary" disabled={busy || !whLabel.trim() || (whMode === "upsert" && !whUpsertKey)} onClick={() => void createWebhook()}>
                <Icon name="check" /> สร้าง Incoming Webhook
              </button>
            </div>
          </div>
        )}

        {!webhooks.length ? (
          <div className="fp-empty">
            <strong>ยังไม่มี Incoming Webhook ในแอปนี้</strong>
            <p>สร้างลิงก์รับข้อมูลเพื่อให้ ERP, GPS, LINE Bot หรือ n8n ส่งข้อมูลเข้ามาลงตารางอัตโนมัติ</p>
          </div>
        ) : (
          <div className="fp-item-list">
            {webhooks.map((w) => {
              const url = `${origin}/api/webhooks/in/${w.token}`;
              return (
                <article key={w.id} className="fp-item-card">
                  <div className="fp-item-top">
                    <div className="fp-item-title">
                      <strong>{w.label}</strong>
                      <span className={`fp-status-dot ${w.active ? "is-ok" : "is-off"}`}>
                        {w.active ? "● เปิดรับข้อมูล" : "○ ปิดชั่วคราว"}
                      </span>
                      <span className="badge">{w.mode === "upsert" ? `Upsert (${w.upsert_key})` : "Insert"}</span>
                      {w.has_secret && <span className="badge blue">Secret Header</span>}
                    </div>
                    <div className="fp-item-actions">
                      <button type="button" className="primary" onClick={() => copy(w.id, url)}>
                        {copied === w.id ? "คัดลอก URL แล้ว ✓" : "คัดลอก URL"}
                      </button>
                      <button type="button" disabled={busy} onClick={() => void toggleItem("webhook", w.id, !w.active)}>
                        {w.active ? "ปิด" : "เปิด"}
                      </button>
                      <button type="button" className="danger-text" disabled={busy} onClick={() => void deleteItem("webhook", w.id, w.label)}>
                        ลบ
                      </button>
                    </div>
                  </div>
                  <div className="fp-meta-bar">
                    <span>ตาราง: <code>{w.table_name}</code></span>
                    <span>Endpoint: <code>POST /api/webhooks/in/{w.token}</code></span>
                    <span>รับแล้ว: <strong>{w.hit_count.toLocaleString("th-TH")}</strong> ครั้ง</span>
                    {w.last_hit_at && <span>ล่าสุด: {new Date(w.last_hit_at).toLocaleString("th-TH")}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 3: Logs */}
      {logs.length > 0 && (
        <details className="fp-logs">
          <summary>ประวัติการเรียก API &amp; Webhook ล่าสุด ({logs.length} รายการ)</summary>
          <div className="fp-log-list">
            {logs.slice(0, 15).map((lg) => (
              <div key={lg.id} className="fp-log-row">
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span className={`fp-status-dot ${lg.status_code >= 200 && lg.status_code < 300 ? "is-ok" : "is-err"}`}>
                    {lg.status_code}
                  </span>
                  <code>{lg.method}</code>
                  <strong>{lg.source_label}</strong>
                  <span className="hint">({lg.table_name})</span>
                  <span>{lg.message}</span>
                </div>
                <small className="hint">{new Date(lg.created_at).toLocaleString("th-TH")}</small>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
