"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Icon from "../components/Icon";

type CentralTableLite = {
  name: string;
  label: string;
  owner_app_id: string;
  rows?: number;
  total_bytes?: number;
};

type CentralAppLite = {
  id: string;
  label: string;
};

type OpsData = {
  health: {
    pg_connected: boolean;
    pg_latency_ms: number;
    pg_version: string;
    db_size_bytes: number;
    media_count: number;
    media_bytes: number;
    backup_count: number;
    last_backup_at: number | null;
    backup_stale: boolean;
    failed_jobs_24h: number;
    queued_jobs: number;
    orphan_media_count: number;
    orphan_media_bytes: number;
  };
  alerts: {
    backup_stale: boolean;
    orphan_media_count: number;
    orphan_media_bytes: number;
    recent_failures: { app_id: string; automation_name: string; error: string; created_at: number }[];
  };
  active_sessions: {
    token_prefix: string;
    user_id: number;
    name: string;
    email: string;
    role: string;
    created_at: number;
    last_seen: number;
    expires_at: number;
    is_current: boolean;
  }[];
  secrets: {
    key: string;
    label: string;
    category: string;
    masked_value: string;
    has_value: boolean;
    updated_at: number;
  }[];
};

function fmtBytes(n: number) {
  if (!n || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function fmtTime(ms: number | null) {
  if (!ms) return "ยังไม่มี";
  try {
    return new Date(ms).toLocaleString("th-TH", {
      timeZone: "Asia/Bangkok",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(ms);
  }
}

export default function CentralOverviewOps({
  tables,
  apps,
}: {
  tables: CentralTableLite[];
  apps: CentralAppLite[];
}) {
  const [ops, setOps] = useState<OpsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyOp, setBusyOp] = useState("");
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");

  // Secret form state
  const [secKey, setSecKey] = useState("");
  const [secLabel, setSecLabel] = useState("");
  const [secCat, setSecCat] = useState("webhook");
  const [secVal, setSecVal] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch("/api/central-ops", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "โหลดสถานะระบบไม่สำเร็จ");
      setOps(j);
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runOp = async (op: string, extra?: Record<string, unknown>) => {
    setBusyOp(op);
    setNotice("");
    setErr("");
    try {
      const r = await fetch("/api/central-ops", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op, ...extra }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "ดำเนินการไม่สำเร็จ");
      setNotice(j.message || "ดำเนินการสำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyOp("");
    }
  };

  const appNameMap = useMemo(() => new Map(apps.map((a) => [a.id, a.label])), [apps]);

  const topTables = useMemo(() => {
    return tables
      .slice()
      .sort((a, b) => (b.total_bytes || 0) - (a.total_bytes || 0) || (b.rows || 0) - (a.rows || 0))
      .slice(0, 5);
  }, [tables]);

  const maxBytes = Math.max(1, ...topTables.map((t) => t.total_bytes || 0));

  const saveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!secKey.trim()) return;
    await runOp("save_secret", {
      key: secKey.trim().toUpperCase(),
      label: secLabel.trim() || secKey.trim().toUpperCase(),
      category: secCat,
      value: secVal,
    });
    setSecKey("");
    setSecLabel("");
    setSecVal("");
  };

  const alertCount =
    (ops?.alerts.backup_stale ? 1 : 0) +
    (ops?.alerts.orphan_media_count ? 1 : 0) +
    (ops?.alerts.recent_failures.length ? 1 : 0);

  return (
    <div className="central-ops-stack">
      {notice && (
        <p className="success-banner" role="status">
          {notice}
        </p>
      )}
      {err && (
        <p className="err" role="alert">
          {err}
        </p>
      )}

      {/* 1. Live Health Strip */}
      <section className="central-ops-card" aria-label="สุขภาพระบบแบบเรียลไทม์">
        <div className="central-ops-head">
          <div>
            <h3>สุขภาพระบบแบบเร็ว (Live Health)</h3>
            <small className="hint">
              {ops ? `${ops.health.pg_version} · เชื่อมต่อปกติ (${ops.health.pg_latency_ms} ms)` : "กำลังตรวจสอบ…"}
            </small>
          </div>
          <button type="button" disabled={loading || !!busyOp} onClick={() => void load()}>
            <Icon name="refresh" width="14" height="14" />
            รีเฟรช
          </button>
        </div>

        {ops && (
          <div className="central-health-strip">
            <div className="central-health-item is-ok">
              <span>PostgreSQL</span>
              <strong>{ops.health.pg_latency_ms} ms</strong>
              <small>ขนาด DB {fmtBytes(ops.health.db_size_bytes)}</small>
            </div>
            <div className="central-health-item">
              <span>ไฟล์และรูปภาพ</span>
              <strong>{fmtBytes(ops.health.media_bytes)}</strong>
              <small>{ops.health.media_count.toLocaleString()} ไฟล์ทั้งหมด</small>
            </div>
            <div className={"central-health-item" + (ops.health.backup_stale ? " is-warn" : " is-ok")}>
              <span>Backup ล่าสุด</span>
              <strong>{ops.health.backup_stale ? "เกิน 24 ชม." : "ปกติ"}</strong>
              <small>
                {fmtTime(ops.health.last_backup_at)} ({ops.health.backup_count} ไฟล์)
              </small>
            </div>
            <div className={"central-health-item" + (ops.health.failed_jobs_24h > 0 ? " is-danger" : " is-ok")}>
              <span>Automation (24 ชม.)</span>
              <strong>{ops.health.failed_jobs_24h > 0 ? `${ops.health.failed_jobs_24h} ล้มเหลว` : "0 ล้มเหลว"}</strong>
              <small>กำลังรอคิว {ops.health.queued_jobs} งาน</small>
            </div>
          </div>
        )}
      </section>

      {/* 2. Actionable Alerts + 3. DB Maintenance side-by-side */}
      <div className="central-ops-grid-2">
        <section className="central-ops-card" aria-label="แจ้งเตือนปัญหาที่ต้องดูแล">
          <div className="central-ops-head">
            <h3>
              การแจ้งเตือนระบบ{" "}
              {ops && (
                <span className={"central-ops-badge" + (alertCount > 0 ? " is-warn" : " is-ok")}>
                  {alertCount > 0 ? `${alertCount} รายการ` : "ปกติ"}
                </span>
              )}
            </h3>
          </div>
          {!ops ? (
            <small className="hint">กำลังตรวจสอบ…</small>
          ) : alertCount === 0 ? (
            <p className="central-all-good">✓ ระบบทำงานปกติ ไม่พบปัญหาเร่งด่วนใน 24 ชั่วโมงที่ผ่านมา</p>
          ) : (
            <ul className="central-alert-list">
              {ops.alerts.backup_stale && (
                <li className="is-warn">
                  <div>
                    <strong>ยังไม่ได้สำรองข้อมูลภายใน 24 ชั่วโมง</strong>
                    <small>ล่าสุด: {fmtTime(ops.health.last_backup_at)}</small>
                  </div>
                  <Link href="/apps?tab=central&section=backups" className="button">
                    ไปสำรองข้อมูล
                  </Link>
                </li>
              )}
              {ops.alerts.orphan_media_count > 0 && (
                <li className="is-warn">
                  <div>
                    <strong>พบไฟล์อัปโหลดค้าง {ops.alerts.orphan_media_count} ไฟล์</strong>
                    <small>ใช้พื้นที่ {fmtBytes(ops.alerts.orphan_media_bytes)} (เก่ากว่า 24 ชม.)</small>
                  </div>
                  <button
                    type="button"
                    disabled={!!busyOp}
                    onClick={() => void runOp("cleanup_orphan_media")}
                  >
                    {busyOp === "cleanup_orphan_media" ? "กำลังล้าง…" : "กวาดล้าง"}
                  </button>
                </li>
              )}
              {ops.alerts.recent_failures.map((f, i) => (
                <li className="is-danger" key={`${f.app_id}-${f.automation_name}-${i}`}>
                  <div>
                    <strong>
                      Automation ล้มเหลว: {f.automation_name} ({appNameMap.get(f.app_id) || f.app_id})
                    </strong>
                    <small>
                      {f.error} · {fmtTime(f.created_at)}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="central-ops-card" aria-label="บำรุงรักษาฐานข้อมูล PostgreSQL">
          <div className="central-ops-head">
            <h3>บำรุงรักษาฐานข้อมูล (PostgreSQL)</h3>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            เครื่องมือดูแลประสิทธิภาพและความถูกต้องของฐานข้อมูลแบบกดปุ่มเดียว
          </p>
          <div className="central-maint-grid">
            <button type="button" disabled={!!busyOp} onClick={() => void runOp("vacuum_analyze")}>
              <Icon name="refresh" width="15" height="15" />
              <span>
                <strong>{busyOp === "vacuum_analyze" ? "กำลังทำงาน…" : "VACUUM ANALYZE"}</strong>
                <small>คืนพื้นที่และเร่งความเร็ว Query</small>
              </span>
            </button>
            <button type="button" disabled={!!busyOp} onClick={() => void runOp("sync_sequences")}>
              <Icon name="database" width="15" height="15" />
              <span>
                <strong>{busyOp === "sync_sequences" ? "กำลังซิงก์…" : "ซิงก์ Sequence ID"}</strong>
                <small>ป้องกัน duplicate key หลัง Restore</small>
              </span>
            </button>
            <button
              type="button"
              disabled={!!busyOp}
              onClick={() => void runOp("clear_old_automation_jobs", { days: 30 })}
            >
              <Icon name="trash" width="15" height="15" />
              <span>
                <strong>{busyOp === "clear_old_automation_jobs" ? "กำลังล้าง…" : "ล้างประวัติ Automation"}</strong>
                <small>ลบงานที่จบแล้วเก่ากว่า 30 วัน</small>
              </span>
            </button>
            <button type="button" disabled={!!busyOp} onClick={() => void runOp("cleanup_orphan_media")}>
              <Icon name="trash" width="15" height="15" />
              <span>
                <strong>{busyOp === "cleanup_orphan_media" ? "กำลังล้าง…" : "ล้างไฟล์ค้าง (Orphan)"}</strong>
                <small>ลบไฟล์อัปโหลดค้างเกิน 24 ชม.</small>
              </span>
            </button>
          </div>
        </section>
      </div>

      {/* 4. Top 5 Tables by Storage */}
      {topTables.length > 0 && (
        <section className="central-ops-card" aria-label="5 อันดับตารางที่ใช้พื้นที่มากที่สุด">
          <div className="central-ops-head">
            <h3>5 อันดับตารางที่ใช้พื้นที่มากที่สุด</h3>
            <Link href="/apps?tab=central&section=datasets" className="button">
              ดูทั้งหมด
            </Link>
          </div>
          <div className="central-top-bars">
            {topTables.map((t) => {
              const pct = Math.max(4, Math.round(((t.total_bytes || 0) / maxBytes) * 100));
              return (
                <div className="central-top-bar-row" key={t.name}>
                  <div className="central-top-bar-meta">
                    <strong>{t.label}</strong>
                    <small>
                      {appNameMap.get(t.owner_app_id) || t.owner_app_id} · {(t.rows || 0).toLocaleString()} แถว ·{" "}
                      {fmtBytes(t.total_bytes || 0)}
                    </small>
                  </div>
                  <div className="central-top-bar-track">
                    <div className="central-top-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 5. Active Sessions + 6. Global Secrets */}
      <div className="central-ops-grid-2">
        <section className="central-ops-card" aria-label="ผู้ใช้ที่ออนไลน์อยู่">
          <div className="central-ops-head">
            <h3>
              Session ที่กำลังออนไลน์{" "}
              <span className="central-ops-badge">{ops?.active_sessions.length || 0}</span>
            </h3>
          </div>
          {!ops?.active_sessions.length ? (
            <small className="hint">ไม่พบ Session ที่ใช้งานอยู่</small>
          ) : (
            <div className="scroll central-mini-table">
              <table>
                <thead>
                  <tr>
                    <th>ผู้ใช้</th>
                    <th>ใช้งานล่าสุด</th>
                    <th>จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {ops.active_sessions.map((s) => (
                    <tr key={s.token_prefix}>
                      <td>
                        <strong>{s.name}</strong>
                        <small style={{ display: "block", color: "var(--mute)" }}>
                          {s.email || s.role}
                        </small>
                      </td>
                      <td>
                        <small>{fmtTime(s.last_seen)}</small>
                      </td>
                      <td>
                        {s.is_current ? (
                          <span className="badge">ปัจจุบัน</span>
                        ) : (
                          <button
                            type="button"
                            className="danger"
                            disabled={!!busyOp}
                            onClick={() => void runOp("revoke_session", { token_prefix: s.token_prefix })}
                          >
                            บังคับออก
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="central-ops-card" aria-label="คลัง Credential และค่าตั้งค่าส่วนกลาง">
          <div className="central-ops-head">
            <h3>คลัง Credential ส่วนกลาง (Secrets)</h3>
          </div>
          <small className="hint" style={{ margin: 0 }}>
            เก็บ API Key, LINE Token, SMTP หรือ Webhook Secret ส่วนกลาง (ค่าจะถูกปิดบังอัตโนมัติ)
          </small>

          <form onSubmit={saveSecret} className="central-secret-form">
            <input
              placeholder="KEY (เช่น LINE_TOKEN)"
              maxLength={64}
              value={secKey}
              onChange={(e) => setSecKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
              required
            />
            <input
              placeholder="คำอธิบาย"
              maxLength={80}
              value={secLabel}
              onChange={(e) => setSecLabel(e.target.value)}
            />
            <select value={secCat} onChange={(e) => setSecCat(e.target.value)}>
              <option value="webhook">Webhook</option>
              <option value="line">LINE</option>
              <option value="smtp">SMTP / Email</option>
              <option value="api">API Key</option>
              <option value="general">ทั่วไป</option>
            </select>
            <input
              type="password"
              placeholder="ค่า Secret / Token"
              maxLength={4000}
              value={secVal}
              onChange={(e) => setSecVal(e.target.value)}
              required
            />
            <button type="submit" className="primary" disabled={!!busyOp || !secKey.trim() || !secVal}>
              บันทึก Secret
            </button>
          </form>

          {ops && ops.secrets.length > 0 && (
            <div className="scroll central-mini-table">
              <table>
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>ค่า</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {ops.secrets.map((s) => (
                    <tr key={s.key}>
                      <td>
                        <strong>{s.key}</strong>
                        <small style={{ display: "block", color: "var(--mute)" }}>
                          {s.label} · {s.category}
                        </small>
                      </td>
                      <td>
                        <code>{s.masked_value}</code>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="danger"
                          disabled={!!busyOp}
                          onClick={() => void runOp("delete_secret", { key: s.key })}
                        >
                          ลบ
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
