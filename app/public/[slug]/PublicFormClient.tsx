"use client";

import { useCallback, useEffect, useState } from "react";
import "@/app/components/feature-panels.css";

type PublicColumn = {
  name: string;
  label: string;
  type: string;
  required: boolean;
  options: string;
  max_length: number | null;
};

type PublicFormInfo = {
  slug: string;
  title: string;
  description: string;
  success_message: string;
  tracking_enabled: boolean;
  active: boolean;
  expired: boolean;
  limit_reached: boolean;
  columns: PublicColumn[];
};

type TrackingResult = {
  tracking_code: string;
  submitted_at: number;
  fields: { name: string; label: string; type: string; value: unknown }[];
};

function parseOptions(raw: string): string[] {
  return raw
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function PublicFormClient({ slug, initialTrack }: { slug: string; initialTrack: string }) {
  const [form, setForm] = useState<PublicFormInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState<"form" | "track">(initialTrack ? "track" : "form");

  const [values, setValues] = useState<Record<string, unknown>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitted, setSubmitted] = useState<{ message: string; tracking_code: string | null } | null>(null);
  const [copied, setCopied] = useState(false);

  const [trackCode, setTrackCode] = useState(initialTrack.toUpperCase());
  const [tracking, setTracking] = useState<TrackingResult | null>(null);
  const [trackBusy, setTrackBusy] = useState(false);
  const [trackError, setTrackError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/public/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "ไม่พบฟอร์มนี้");
        return d.form as PublicFormInfo;
      })
      .then((info) => {
        if (!cancelled) setForm(info);
      })
      .catch((e) => {
        if (!cancelled) setLoadError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const lookupTrack = useCallback(
    async (code: string) => {
      const clean = code.trim().toUpperCase();
      if (!clean) return;
      setTrackBusy(true);
      setTrackError("");
      setTracking(null);
      try {
        const r = await fetch(`/api/public/${encodeURIComponent(slug)}?track=${encodeURIComponent(clean)}`, {
          cache: "no-store",
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "ไม่พบรหัสติดตามสถานะนี้");
        setTracking(d.tracking as TrackingResult);
      } catch (e) {
        setTrackError((e as Error).message);
      } finally {
        setTrackBusy(false);
      }
    },
    [slug]
  );

  useEffect(() => {
    if (initialTrack) void lookupTrack(initialTrack);
  }, [initialTrack, lookupTrack]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      const r = await fetch(`/api/public/${encodeURIComponent(slug)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "บันทึกข้อมูลไม่สำเร็จ");
      setSubmitted({ message: d.message || form.success_message, tracking_code: d.tracking_code || null });
      setValues({});
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="pf-page" style={{ textAlign: "center", paddingTop: 64 }}>
        <p className="hint">กำลังโหลดแบบฟอร์ม…</p>
      </div>
    );
  }

  if (loadError || !form) {
    return (
      <div className="pf-page">
        <div className="pf-card">
          <div className="pf-body" style={{ textAlign: "center" }}>
            <h2 style={{ margin: "0 0 8px", color: "var(--danger)" }}>ไม่สามารถเปิดฟอร์มนี้ได้</h2>
            <p className="hint" style={{ margin: 0 }}>{loadError || "ไม่พบฟอร์มสาธารณะ"}</p>
          </div>
        </div>
      </div>
    );
  }

  const unavailableReason = !form.active
    ? "ฟอร์มนี้ปิดรับข้อมูลชั่วคราว"
    : form.expired
    ? "ฟอร์มนี้หมดเวลารับข้อมูลแล้ว"
    : form.limit_reached
    ? "ฟอร์มนี้รับข้อมูลครบตามจำนวนที่กำหนดแล้ว"
    : "";

  return (
    <div className="pf-page">
      <main className="pf-card">
        <header className="pf-card-head">
          <h1>{form.title}</h1>
          {form.description && <p>{form.description}</p>}
        </header>

        {form.tracking_enabled && (
          <div className="pf-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "form"}
              className={`pf-tab ${tab === "form" ? "is-active" : ""}`}
              onClick={() => setTab("form")}
            >
              กรอกแบบฟอร์ม
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "track"}
              className={`pf-tab ${tab === "track" ? "is-active" : ""}`}
              onClick={() => setTab("track")}
            >
              ติดตามสถานะ (Tracking)
            </button>
          </div>
        )}

        <div className="pf-body">
          {tab === "form" ? (
            unavailableReason ? (
              <div className="fp-empty">
                <strong>{unavailableReason}</strong>
                {form.tracking_enabled && (
                  <p>คุณยังสามารถตรวจสอบสถานะรายการเดิมได้ในแท็บ “ติดตามสถานะ”</p>
                )}
              </div>
            ) : submitted ? (
              <div style={{ textAlign: "center", padding: "8px 4px" }}>
                <h2 style={{ margin: "0 0 8px", color: "var(--accent)", fontSize: 20 }}>ส่งข้อมูลเรียบร้อยแล้ว</h2>
                <p style={{ margin: "0 0 12px", color: "var(--ink)", whiteSpace: "pre-wrap" }}>{submitted.message}</p>

                {submitted.tracking_code && (
                  <div className="pf-tracking-box">
                    <div style={{ fontSize: 13, color: "var(--mute)" }}>รหัสติดตามสถานะของคุณ</div>
                    <div className="pf-tracking-code">{submitted.tracking_code}</div>
                    <div className="row" style={{ justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(submitted.tracking_code || "");
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2000);
                        }}
                      >
                        {copied ? "คัดลอกแล้ว ✓" : "คัดลอกรหัส"}
                      </button>
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          const code = submitted.tracking_code || "";
                          setTrackCode(code);
                          setTab("track");
                          void lookupTrack(code);
                        }}
                      >
                        ตรวจสอบสถานะงานนี้
                      </button>
                    </div>
                  </div>
                )}

                <button type="button" onClick={() => setSubmitted(null)}>
                  กรอกรายการใหม่
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmit} style={{ display: "grid", gap: 16 }}>
                {submitError && <p className="error-banner" role="alert">{submitError}</p>}

                {form.columns.map((col) => {
                  const val = values[col.name];
                  const set = (v: unknown) => setValues((prev) => ({ ...prev, [col.name]: v }));
                  const opts = parseOptions(col.options);
                  return (
                    <div key={col.name} className="field" style={{ margin: 0 }}>
                      <label htmlFor={`pf-${col.name}`}>
                        {col.label}
                        {col.required && <span style={{ color: "var(--danger)", marginLeft: 4 }}>*</span>}
                      </label>

                      {col.type === "longtext" ? (
                        <textarea
                          id={`pf-${col.name}`}
                          rows={4}
                          required={col.required}
                          maxLength={col.max_length || undefined}
                          value={String(val ?? "")}
                          onChange={(e) => set(e.target.value)}
                        />
                      ) : col.type === "yesno" ? (
                        <label className={`fp-chip-check ${Boolean(val) ? "is-checked" : ""}`} style={{ width: "fit-content" }}>
                          <input
                            id={`pf-${col.name}`}
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => set(e.target.checked)}
                          />
                          <span>ใช่ / ยืนยัน</span>
                        </label>
                      ) : col.type === "enum" ? (
                        <select
                          id={`pf-${col.name}`}
                          required={col.required}
                          value={String(val ?? "")}
                          onChange={(e) => set(e.target.value)}
                        >
                          <option value="">-- เลือก --</option>
                          {opts.map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      ) : col.type === "enumlist" ? (
                        <div className="fp-chip-grid">
                          {opts.map((o) => {
                            const list = Array.isArray(val) ? (val as string[]) : [];
                            const active = list.includes(o);
                            return (
                              <label key={o} className={`fp-chip-check ${active ? "is-checked" : ""}`}>
                                <input
                                  type="checkbox"
                                  checked={active}
                                  onChange={(e) => set(e.target.checked ? [...list, o] : list.filter((x) => x !== o))}
                                />
                                <span>{o}</span>
                              </label>
                            );
                          })}
                        </div>
                      ) : (
                        <input
                          id={`pf-${col.name}`}
                          required={col.required}
                          maxLength={col.max_length || undefined}
                          type={
                            ["number", "decimal", "price", "percent", "rating"].includes(col.type)
                              ? "number"
                              : col.type === "date"
                              ? "date"
                              : col.type === "datetime"
                              ? "datetime-local"
                              : col.type === "time"
                              ? "time"
                              : col.type === "email"
                              ? "email"
                              : col.type === "url"
                              ? "url"
                              : col.type === "phone"
                              ? "tel"
                              : col.type === "color"
                              ? "color"
                              : "text"
                          }
                          step={["decimal", "price", "percent"].includes(col.type) ? "any" : undefined}
                          value={String(val ?? "")}
                          onChange={(e) => set(e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}

                <button type="submit" className="primary" disabled={submitting} style={{ marginTop: 6, minHeight: 44 }}>
                  {submitting ? "กำลังส่งข้อมูล…" : "ส่งข้อมูล"}
                </button>
              </form>
            )
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void lookupTrack(trackCode);
                }}
                className="fp-inline-add"
              >
                <input
                  value={trackCode}
                  onChange={(e) => setTrackCode(e.target.value.toUpperCase())}
                  placeholder="กรอกรหัสติดตาม เช่น TRK-A1B2-C3D4"
                  style={{ fontWeight: 600, letterSpacing: "0.04em" }}
                />
                <button type="submit" className="primary" disabled={trackBusy || !trackCode.trim()}>
                  {trackBusy ? "กำลังค้นหา…" : "ตรวจสอบสถานะ"}
                </button>
              </form>

              {trackError && <p className="error-banner" role="alert">{trackError}</p>}

              {tracking && (
                <div className="pf-result-card">
                  <div className="pf-result-head">
                    <strong>รหัส: {tracking.tracking_code}</strong>
                    <small>ส่งเมื่อ {new Date(tracking.submitted_at).toLocaleString("th-TH")}</small>
                  </div>
                  <dl className="pf-result-fields">
                    {tracking.fields.map((f) => (
                      <div key={f.name}>
                        <dt>{f.label}</dt>
                        <dd>
                          {f.value === null || f.value === undefined || f.value === ""
                            ? "—"
                            : f.type === "yesno"
                            ? Number(f.value) === 1 || f.value === true
                              ? "ใช่"
                              : "ไม่ใช่"
                            : String(f.value)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
