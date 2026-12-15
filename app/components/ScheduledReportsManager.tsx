"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Column } from "@/lib/columns";
import {
  LINE_CARD_STYLES,
  REPORT_DATE_RANGES,
  REPORT_FORMATS,
  SCHEDULE_KINDS,
  WEEKDAYS_TH,
  type LineCardStyle,
  type ReportDateRange,
  type ReportFormat,
  type ScheduleKind,
  type ScheduledReportLog,
  type ScheduledReportRecord,
} from "@/lib/scheduled-reports-types";
import type { ReceiptCardModel } from "@/lib/line-receipt-card";
import { NOTIFY_CHANNELS, type NotifyChannel } from "@/lib/workflow-config";
import Icon from "./Icon";
import "./feature-panels.css";

type TableInfo = { name: string; label: string; columns: Column[] };

const DEFAULT_SECRET: Record<NotifyChannel, string> = {
  in_app: "",
  email: "RESEND_API_KEY",
  line: "LINE_CHANNEL_TOKEN",
  telegram: "TELEGRAM_BOT_TOKEN",
};

export default function ScheduledReportsManager({ tables }: { tables: TableInfo[] }) {
  const [items, setItems] = useState<ScheduledReportRecord[]>([]);
  const [logs, setLogs] = useState<ScheduledReportLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");

  const [editing, setEditing] = useState<ScheduledReportRecord | null>(null);
  const [creating, setCreating] = useState(false);
  const [label, setLabel] = useState("");
  const [tableName, setTableName] = useState(tables[0]?.name || "");
  const [columns, setColumns] = useState<string[]>([]);
  const [dateColumn, setDateColumn] = useState("");
  const [dateRange, setDateRange] = useState<ReportDateRange>("all");
  const [groupColumn, setGroupColumn] = useState("");
  const [customTemplate, setCustomTemplate] = useState("");
  const [skipIfEmpty, setSkipIfEmpty] = useState(false);
  const [lineCardStyle, setLineCardStyle] = useState<LineCardStyle>("receipt");
  const [lineCardBadge, setLineCardBadge] = useState("REPORT");
  const [lineCardColor, setLineCardColor] = useState("#1DB446");
  const [showVirtualCols, setShowVirtualCols] = useState(false);
  const [dynOp, setDynOp] = useState<"group" | "sum" | "avg" | "min" | "max" | "count">("group");
  const [dynCol, setDynCol] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewData, setPreviewData] = useState<{
    row_count: number;
    summary_text: string;
    receipt_card?: ReceiptCardModel;
    would_skip: boolean;
  } | null>(null);
  const [previewErr, setPreviewErr] = useState("");
  const [format, setFormat] = useState<ReportFormat>("xlsx");
  const [channel, setChannel] = useState<NotifyChannel>("email");
  const [secretKey, setSecretKey] = useState("RESEND_API_KEY");
  const [targets, setTargets] = useState("");
  const [subject, setSubject] = useState("");
  const [scheduleKind, setScheduleKind] = useState<ScheduleKind>("daily");
  const [scheduleTime, setScheduleTime] = useState("08:00");
  const [scheduleDay, setScheduleDay] = useState(1);
  const [enabled, setEnabled] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const r = await fetch("/api/scheduled-reports", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "โหลดรายงานตามเวลาไม่สำเร็จ");
      setItems(Array.isArray(d.items) ? d.items : []);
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

  const currentTable = tables.find((t) => t.name === tableName);
  const allCols = currentTable?.columns || [];
  const physCols = allCols.filter((c) => !c.is_virtual);
  const virtualCols = allCols.filter((c) => c.is_virtual);
  const dateCols = physCols.filter((c) => ["date", "datetime"].includes(c.type));
  const scopedCols = columns.length > 0 ? allCols.filter((c) => columns.includes(c.name)) : physCols;
  const numCols = scopedCols.filter((c) => ["number", "decimal", "price", "percent", "rating"].includes(c.type));
  const dynColOptions = ["sum", "avg", "min", "max"].includes(dynOp) ? numCols : scopedCols;
  const allPhysSelected = physCols.length > 0 && physCols.every((c) => columns.includes(c.name));
  const selectedPhysCount = physCols.filter((c) => columns.includes(c.name)).length;
  const selectedVirtualCount = virtualCols.filter((c) => columns.includes(c.name)).length;

  function startCreate() {
    const first = tables[0];
    setEditing(null);
    setCreating(true);
    setLabel(first ? `รายงาน${first.label}ประจำวัน` : "รายงานประจำวัน");
    setTableName(first?.name || "");
    setColumns([]);
    const firstDateCol = (first?.columns || []).find((c) => !c.is_virtual && ["date", "datetime"].includes(c.type))?.name || "";
    setDateColumn(firstDateCol);
    setDateRange("all");
    setGroupColumn("");
    setCustomTemplate("");
    setSkipIfEmpty(false);
    setLineCardStyle("receipt");
    setLineCardBadge("REPORT");
    setLineCardColor("#1DB446");
    setShowVirtualCols(false);
    setPreviewData(null);
    setPreviewErr("");
    setFormat("xlsx");
    setChannel("email");
    setSecretKey("RESEND_API_KEY");
    setTargets("");
    setSubject("");
    setScheduleKind("daily");
    setScheduleTime("08:00");
    setScheduleDay(1);
    setEnabled(true);
    setErr("");
    setNotice("");
  }

  function startEdit(item: ScheduledReportRecord) {
    setCreating(false);
    setEditing(item);
    setLabel(item.label);
    setTableName(item.table_name);
    setColumns(item.columns);
    setDateColumn(item.date_column || "");
    setDateRange(item.date_range || "all");
    setGroupColumn(item.group_column || "");
    setCustomTemplate(item.custom_template || "");
    setSkipIfEmpty(Boolean(item.skip_if_empty));
    setLineCardStyle(item.line_card_style || "receipt");
    setLineCardBadge(item.line_card_badge || "REPORT");
    setLineCardColor(item.line_card_color || "#1DB446");
    const itemTable = tables.find((t) => t.name === item.table_name);
    const hasSelectedVirtual = (itemTable?.columns || []).some((c) => c.is_virtual && item.columns.includes(c.name));
    setShowVirtualCols(hasSelectedVirtual);
    setPreviewData(null);
    setPreviewErr("");
    setFormat(item.format);
    setChannel(item.channel);
    setSecretKey(item.secret_key);
    setTargets(item.targets);
    setSubject(item.subject);
    setScheduleKind(item.schedule_kind);
    setScheduleTime(item.schedule_time);
    setScheduleDay(item.schedule_day);
    setEnabled(item.enabled);
    setErr("");
    setNotice("");
  }

  async function save() {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const payload = {
        ...(editing ? { id: editing.id } : { table_name: tableName }),
        label: label.trim(),
        columns,
        date_column: dateRange === "all" ? "" : dateColumn,
        date_range: dateRange,
        group_column: groupColumn,
        custom_template: customTemplate,
        skip_if_empty: skipIfEmpty,
        line_card_style: lineCardStyle,
        line_card_badge: lineCardBadge.trim() || "REPORT",
        line_card_color: lineCardColor,
        format,
        channel,
        secret_key: secretKey.trim(),
        targets: targets.trim(),
        subject: subject.trim() || label.trim(),
        schedule_kind: scheduleKind,
        schedule_time: scheduleTime,
        schedule_day: Number(scheduleDay),
        enabled,
      };
      const r = await fetch("/api/scheduled-reports", {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "บันทึกรายงานไม่สำเร็จ");
      setCreating(false);
      setEditing(null);
      setNotice(editing ? "บันทึกการแก้ไขรายงานตามเวลาแล้ว" : "สร้างรายงานอัตโนมัติตามเวลาแล้ว");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function previewMessage() {
    setPreviewBusy(true);
    setPreviewErr("");
    try {
      const r = await fetch("/api/scheduled-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "preview",
          table_name: editing ? editing.table_name : tableName,
          label: label.trim() || "ตัวอย่างรายงาน",
          subject: subject.trim() || label.trim(),
          columns,
          date_column: dateRange === "all" ? "" : dateColumn,
          date_range: dateRange,
          group_column: groupColumn,
          custom_template: customTemplate,
          skip_if_empty: skipIfEmpty,
          line_card_style: lineCardStyle,
          line_card_badge: lineCardBadge.trim() || "REPORT",
          line_card_color: lineCardColor,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "ทดสอบข้อความไม่สำเร็จ");
      setPreviewData({
        row_count: Number(d.row_count || 0),
        summary_text: String(d.summary_text || ""),
        receipt_card: d.receipt_card as ReceiptCardModel | undefined,
        would_skip: Boolean(d.would_skip),
      });
    } catch (e) {
      setPreviewErr((e as Error).message);
      setPreviewData(null);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function runNow(item: ScheduledReportRecord) {
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const r = await fetch("/api/scheduled-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ op: "run_now", id: item.id }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "ส่งรายงานไม่สำเร็จ");
      setNotice(d.message || "ส่งรายงานเรียบร้อยแล้ว");
      await load();
    } catch (e) {
      setErr((e as Error).message);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(item: ScheduledReportRecord) {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/scheduled-reports", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, enabled: !item.enabled }),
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

  async function removeItem(item: ScheduledReportRecord) {
    if (!confirm(`ลบรายงานตามเวลา "${item.label}"?`)) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch(`/api/scheduled-reports?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "ลบไม่สำเร็จ");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const fmtSchedule = (it: ScheduledReportRecord) => {
    if (it.schedule_kind === "daily") return `ทุกวัน เวลา ${it.schedule_time} น.`;
    if (it.schedule_kind === "weekly") {
      const dayName = WEEKDAYS_TH.find(([d]) => d === it.schedule_day)?.[1] || "วันจันทร์";
      return `ทุก${dayName} เวลา ${it.schedule_time} น.`;
    }
    if (it.schedule_kind === "monthly") return `ทุกวันที่ ${it.schedule_day} ของเดือน เวลา ${it.schedule_time} น.`;
    return `ทุกๆ ${it.schedule_day} นาที`;
  };

  const activeCount = items.filter((i) => i.enabled).length;
  const successLogs = logs.filter((l) => l.status === "succeeded").length;

  return (
    <section className="fp-shell">
      <header className="fp-header">
        <div className="fp-header-copy">
          <h2>รายงานอัตโนมัติตามตารางเวลา (Scheduled Reports)</h2>
          <p>
            สร้างไฟล์ Excel (.xlsx), CSV หรือสรุปยอดอัตโนมัติ แล้วส่งเข้า Email, Telegram (แนบไฟล์จริง) หรือ LINE ตามเวลาไทย (UTC+7)
          </p>
        </div>
        {!creating && !editing && (
          <button type="button" className="primary" disabled={busy || !tables.length} onClick={startCreate}>
            <Icon name="plus" /> สร้างรายงานตามเวลา
          </button>
        )}
      </header>

      <div className="fp-stats">
        <div className="fp-stat-card">
          <small>รายงานทั้งหมด</small>
          <strong>{items.length}</strong>
        </div>
        <div className="fp-stat-card">
          <small>กำลังเปิดใช้งาน</small>
          <strong>{activeCount}</strong>
        </div>
        <div className="fp-stat-card">
          <small>ส่งสำเร็จล่าสุด</small>
          <strong>{successLogs}</strong>
        </div>
      </div>

      {err && <p className="error-banner" role="alert">{err}</p>}
      {notice && <p className="success-banner" role="status">{notice}</p>}

      {creating || editing ? (
        <div className="fp-form-card">
          <div className="fp-section-head">
            <div className="fp-section-title">
              <h3>{editing ? `แก้ไขรายงาน: ${editing.label}` : "สร้างรายงานอัตโนมัติใหม่"}</h3>
              <small>กำหนดแหล่งข้อมูล ช่องทางส่ง และตารางเวลาให้ครบถ้วนแล้วกดบันทึก</small>
            </div>
            <button type="button" onClick={() => { setCreating(false); setEditing(null); }}>
              ยกเลิก
            </button>
          </div>

          <div className="fp-form-group">
            <div className="fp-form-group-title">
              <span className="fp-step-badge">1</span>
              <span>แหล่งข้อมูลและคอลัมน์ในรายงาน</span>
            </div>
            <div className="fp-grid-2">
              <div className="field">
                <label>ชื่อรายงาน</label>
                <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="เช่น สรุปตรวจสภาพรถประจำวัน" />
              </div>
              {!editing && (
                <div className="field">
                  <label>ตารางข้อมูล</label>
                  <select
                    value={tableName}
                    onChange={(e) => {
                      const next = e.target.value;
                      setTableName(next);
                      setColumns([]);
                      const nextTbl = tables.find((t) => t.name === next);
                      const nextDateCol = (nextTbl?.columns || []).find((c) => !c.is_virtual && ["date", "datetime"].includes(c.type))?.name || "";
                      setDateColumn(nextDateCol);
                      setGroupColumn("");
                    }}
                  >
                    {tables.map((t) => (
                      <option key={t.name} value={t.name}>{t.label} ({t.name})</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="field">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                <label style={{ margin: 0 }}>คอลัมน์ในรายงาน (ไม่เลือก = รวมทุกคอลัมน์ข้อมูลจริง)</label>
                {virtualCols.length > 0 && (
                  <button
                    type="button"
                    className="fp-chip-check"
                    style={{ cursor: "pointer" }}
                    onClick={() => setShowVirtualCols((v) => !v)}
                  >
                    <span>
                      {showVirtualCols
                        ? `ซ่อนคอลัมน์คำนวณ (ƒ${selectedVirtualCount > 0 ? ` · เลือก ${selectedVirtualCount}` : ""})`
                        : `+ เพิ่มคอลัมน์คำนวณ (ƒ ${virtualCols.length})`}
                    </span>
                  </button>
                )}
              </div>
              <div className={showVirtualCols && virtualCols.length > 0 ? "fp-grid-2" : undefined}>
                <div className="fp-col-listbox">
                  <div className="fp-col-listbox-head">
                    <span>
                      คอลัมน์จริง ({selectedPhysCount}/{physCols.length})
                    </span>
                    <button
                      type="button"
                      className="fp-col-listbox-action"
                      onClick={() => {
                        const physNames = new Set(physCols.map((c) => c.name));
                        if (allPhysSelected) {
                          setColumns((prev) => prev.filter((n) => !physNames.has(n)));
                        } else {
                          setColumns((prev) => [...new Set([...prev, ...physCols.map((c) => c.name)])]);
                        }
                      }}
                    >
                      {allPhysSelected ? "ยกเลิกทั้งหมด" : "เลือกทั้งหมด"}
                    </button>
                  </div>
                  <div className="fp-col-listbox-body">
                    {physCols.map((c) => {
                      const checked = columns.includes(c.name);
                      return (
                        <label key={c.name} className={`fp-col-list-item ${checked ? "is-checked" : ""}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => setColumns(e.target.checked ? [...columns, c.name] : columns.filter((x) => x !== c.name))}
                          />
                          <span className="fp-col-list-label">{c.label}</span>
                          <small className="fp-col-list-meta">{c.name}</small>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {showVirtualCols && virtualCols.length > 0 && (
                  <div className="fp-col-listbox">
                    <div className="fp-col-listbox-head">
                      <span>
                        คอลัมน์คำนวณ ƒ ({selectedVirtualCount}/{virtualCols.length})
                      </span>
                      {selectedVirtualCount > 0 && (
                        <button
                          type="button"
                          className="fp-col-listbox-action"
                          onClick={() => {
                            const vNames = new Set(virtualCols.map((c) => c.name));
                            setColumns((prev) => prev.filter((n) => !vNames.has(n)));
                          }}
                        >
                          ล้างที่เลือก
                        </button>
                      )}
                    </div>
                    <div className="fp-col-listbox-body">
                      {virtualCols.map((c) => {
                        const checked = columns.includes(c.name);
                        return (
                          <label key={c.name} className={`fp-col-list-item ${checked ? "is-checked" : ""}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => setColumns(e.target.checked ? [...columns, c.name] : columns.filter((x) => x !== c.name))}
                            />
                            <span className="fp-col-list-label">{c.label} ƒ</span>
                            <small className="fp-col-list-meta">{c.name}</small>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div className="fp-grid-2" style={{ marginTop: 12 }}>
              <div className="field">
                <label>กรองช่วงเวลาของข้อมูล</label>
                <select
                  value={dateRange}
                  onChange={(e) => {
                    const next = e.target.value as ReportDateRange;
                    setDateRange(next);
                    if (next !== "all" && !dateColumn && dateCols[0]) setDateColumn(dateCols[0].name);
                  }}
                >
                  {(Object.entries(REPORT_DATE_RANGES) as [ReportDateRange, string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              {dateRange !== "all" && (
                <div className="field">
                  <label>คอลัมน์วันที่ที่ใช้กรอง *</label>
                  <select value={dateColumn} onChange={(e) => setDateColumn(e.target.value)}>
                    <option value="">-- เลือกคอลัมน์วันที่ --</option>
                    {dateCols.map((c) => (
                      <option key={c.name} value={c.name}>{c.label} ({c.name})</option>
                    ))}
                  </select>
                  {dateCols.length === 0 && (
                    <small className="err">ตารางนี้ยังไม่มีคอลัมน์ชนิดวันที่ (date / datetime)</small>
                  )}
                </div>
              )}
            </div>

            <div className="field" style={{ marginTop: 8 }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={skipIfEmpty}
                  onChange={(e) => setSkipIfEmpty(e.target.checked)}
                />
                <span>ไม่ส่งข้อความหากไม่มีข้อมูล (0 รายการ)</span>
              </label>
            </div>

            <div className="field" style={{ marginTop: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
                <label style={{ margin: 0 }}>ข้อความสรุปกำหนดเอง (ไม่บังคับ · เว้นว่างเพื่อใช้รูปแบบมาตรฐานอัตโนมัติ)</label>
                <button
                  type="button"
                  disabled={previewBusy || !(editing ? editing.table_name : tableName)}
                  onClick={() => void previewMessage()}
                >
                  {previewBusy ? "กำลังทดสอบ…" : "ทดสอบข้อความ (Preview)"}
                </button>
              </div>
              <div className="fp-chip-grid" style={{ marginBottom: 6 }}>
                {[
                  ["{{label}}", "ชื่อรายงาน"],
                  ["{{period}}", "ช่วงเวลา"],
                  ["{{date}}", "วันที่"],
                  ["{{time}}", "เวลา"],
                  ["{{count}}", "จำนวนรายการ"],
                  ["{{totals}}", "ผลรวมตัวเลข"],
                  ["{{recent}}", "5 รายการล่าสุด"],
                ].map(([token, desc]) => (
                  <button
                    key={token}
                    type="button"
                    className="fp-chip-check"
                    style={{ cursor: "pointer" }}
                    title={`แทรก ${desc}`}
                    onClick={() => setCustomTemplate((prev) => (prev ? prev + (prev.endsWith("\n") || prev.endsWith(" ") ? "" : " ") + token : token))}
                  >
                    <span>+ {desc}</span>
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", marginBottom: 8 }}>
                <select
                  aria-label="ชนิดตัวแปรระบุคอลัมน์"
                  style={{ width: "auto", minWidth: 165 }}
                  value={dynOp}
                  onChange={(e) => {
                    const nextOp = e.target.value as typeof dynOp;
                    setDynOp(nextOp);
                    const opts = ["sum", "avg", "min", "max"].includes(nextOp) ? numCols : scopedCols;
                    if (!opts.some((c) => c.name === dynCol)) setDynCol(opts[0]?.name || "");
                  }}
                >
                  <option value="group">แยกกลุ่ม ({"{{group:...}}"})</option>
                  <option value="sum">ผลรวม ({"{{sum:...}}"})</option>
                  <option value="avg">ค่าเฉลี่ย ({"{{avg:...}}"})</option>
                  <option value="min">ค่าต่ำสุด ({"{{min:...}}"})</option>
                  <option value="max">ค่าสูงสุด ({"{{max:...}}"})</option>
                  <option value="count">นับแถวที่มีค่า ({"{{count:...}}"})</option>
                </select>
                <select
                  aria-label="เลือกคอลัมน์ที่จะแทรก"
                  style={{ width: "auto", minWidth: 185 }}
                  value={dynColOptions.some((c) => c.name === dynCol) ? dynCol : (dynColOptions[0]?.name || "")}
                  onChange={(e) => setDynCol(e.target.value)}
                >
                  {dynColOptions.length === 0 ? (
                    <option value="">ไม่มีคอลัมน์ที่รองรับ</option>
                  ) : (
                    dynColOptions.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.label}{c.is_virtual ? " ƒ" : ""} ({c.name})
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  disabled={dynColOptions.length === 0}
                  onClick={() => {
                    const targetCol = dynColOptions.some((c) => c.name === dynCol) ? dynCol : (dynColOptions[0]?.name || "");
                    if (!targetCol) return;
                    const token = `{{${dynOp}:${targetCol}}}`;
                    setCustomTemplate((prev) => (prev ? prev + (prev.endsWith("\n") || prev.endsWith(" ") ? "" : " ") + token : token));
                  }}
                >
                  + แทรกตัวแปรคอลัมน์
                </button>
              </div>
              <textarea
                rows={5}
                value={customTemplate}
                onChange={(e) => setCustomTemplate(e.target.value)}
                placeholder={"ตัวอย่าง:\nสรุป {{label}} ({{period}})\nทั้งหมด {{count}} คัน\n\nแยกตามประเภท:\n{{group:inspection_type}}\n\nแยกตามสถานะ:\n{{group:status}}"}
              />
              {previewErr && <p className="err" style={{ marginTop: 6 }}>{previewErr}</p>}
              {previewData && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "12px 14px",
                    borderRadius: 10,
                    border: "1px solid var(--line)",
                    background: "var(--input)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                    <strong style={{ fontSize: 12.5 }}>
                      ตัวอย่างข้อความจริง ({previewData.row_count.toLocaleString("th-TH")} รายการ)
                      {previewData.would_skip && (
                        <span style={{ color: "var(--warn, #d97706)", marginLeft: 8 }}>· จะข้ามการส่ง (0 รายการ)</span>
                      )}
                    </strong>
                    <button type="button" style={{ minHeight: 24, height: 24, padding: "0 8px", fontSize: 11.5 }} onClick={() => setPreviewData(null)}>
                      ปิดตัวอย่าง
                    </button>
                  </div>
                  {channel === "line" && lineCardStyle === "receipt" && previewData.receipt_card ? (
                    <div className="fp-line-receipt-stage">
                      <div className="fp-line-receipt-card">
                        <div className="fp-line-receipt-badge" style={{ color: previewData.receipt_card.accentColor }}>
                          {previewData.receipt_card.badge}
                        </div>
                        <div className="fp-line-receipt-title">{previewData.receipt_card.title}</div>
                        {previewData.receipt_card.subtitle && (
                          <div className="fp-line-receipt-sub">{previewData.receipt_card.subtitle}</div>
                        )}
                        {previewData.receipt_card.sections.map((sec, si) => (
                          <div key={si} className="fp-line-receipt-sec">
                            {sec.map((item, ii) =>
                              item.kind === "heading" ? (
                                <div key={ii} className="fp-line-receipt-heading">{item.text}</div>
                              ) : (
                                <div key={ii} className="fp-line-receipt-row">
                                  <span>{item.left}</span>
                                  <strong>{item.right}</strong>
                                </div>
                              )
                            )}
                          </div>
                        ))}
                        {(previewData.receipt_card.footerLeft || previewData.receipt_card.footerRight) && (
                          <div className="fp-line-receipt-footer">
                            <span>{previewData.receipt_card.footerLeft}</span>
                            <span>{previewData.receipt_card.footerRight}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <pre
                      style={{
                        margin: 0,
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontFamily: "inherit",
                        fontSize: 13,
                        lineHeight: 1.55,
                        color: "var(--ink)",
                      }}
                    >
                      {previewData.summary_text}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="fp-form-group">
            <div className="fp-form-group-title">
              <span className="fp-step-badge">2</span>
              <span>รูปแบบไฟล์ ช่องทางส่ง และผู้รับ</span>
            </div>
            <div className="fp-grid-2">
              <div className="field">
                <label>รูปแบบรายงาน</label>
                <select value={format} onChange={(e) => setFormat(e.target.value as ReportFormat)}>
                  {(Object.entries(REPORT_FORMATS) as [ReportFormat, string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>ช่องทางการส่ง</label>
                <select
                  value={channel}
                  onChange={(e) => {
                    const next = e.target.value as NotifyChannel;
                    setChannel(next);
                    if (Object.values(DEFAULT_SECRET).includes(secretKey) || !secretKey) {
                      setSecretKey(DEFAULT_SECRET[next]);
                    }
                  }}
                >
                  {(Object.entries(NOTIFY_CHANNELS) as [NotifyChannel, string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="fp-grid-2">
              <div className="field">
                <label>ชื่อค่าลับ (Secret Key)</label>
                <input
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
                  placeholder={DEFAULT_SECRET[channel]}
                />
                <small className="hint">
                  ตั้งค่าได้ที่{" "}
                  <Link href="/apps?tab=central" target="_blank">
                    คลังค่าลับ (Global Secrets Vault) ↗
                  </Link>
                </small>
              </div>
              <div className="field">
                <label>ผู้รับรายงาน (คั่นหลายคนด้วยจุลภาค)</label>
                <input
                  value={targets}
                  onChange={(e) => setTargets(e.target.value)}
                  placeholder={
                    channel === "email"
                      ? "boss@company.com, ops@company.com"
                      : channel === "telegram"
                      ? "-1001234567890"
                      : "C1234567890abcdef"
                  }
                />
              </div>
            </div>

            <div className="field">
              <label>หัวข้ออีเมล / การ์ดสรุป</label>
              <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="เว้นว่างเพื่อใช้ชื่อรายงาน" />
            </div>

            {channel === "line" && (
              <div className="fp-grid-3" style={{ marginTop: 8 }}>
                <div className="field">
                  <label>รูปแบบการ์ด LINE</label>
                  <select value={lineCardStyle} onChange={(e) => setLineCardStyle(e.target.value as LineCardStyle)}>
                    {(Object.entries(LINE_CARD_STYLES) as [LineCardStyle, string][]).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </div>
                {lineCardStyle === "receipt" && (
                  <>
                    <div className="field">
                      <label>ป้ายหัวการ์ด (Eyebrow)</label>
                      <input
                        value={lineCardBadge}
                        maxLength={40}
                        onChange={(e) => setLineCardBadge(e.target.value)}
                        placeholder="เช่น REPORT หรือ รายงานประจำวัน"
                      />
                    </div>
                    <div className="field">
                      <label>สีป้ายหัวการ์ด</label>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input
                          type="color"
                          style={{ width: 42, padding: 2, height: 36 }}
                          value={/^#[0-9a-f]{6}$/i.test(lineCardColor) ? lineCardColor : "#1DB446"}
                          onChange={(e) => setLineCardColor(e.target.value)}
                        />
                        <input
                          value={lineCardColor}
                          maxLength={7}
                          onChange={(e) => setLineCardColor(e.target.value)}
                          placeholder="#1DB446"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="fp-form-group">
            <div className="fp-form-group-title">
              <span className="fp-step-badge">3</span>
              <span>ตารางเวลาส่งอัตโนมัติ (เวลาไทย UTC+7)</span>
            </div>
            <div className="fp-grid-3">
              <div className="field">
                <label>ความถี่ในการส่ง</label>
                <select value={scheduleKind} onChange={(e) => setScheduleKind(e.target.value as ScheduleKind)}>
                  {(Object.entries(SCHEDULE_KINDS) as [ScheduleKind, string][]).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>

              {scheduleKind === "weekly" && (
                <div className="field">
                  <label>วันในสัปดาห์</label>
                  <select value={scheduleDay} onChange={(e) => setScheduleDay(Number(e.target.value))}>
                    {WEEKDAYS_TH.map(([d, name]) => (
                      <option key={d} value={d}>{name}</option>
                    ))}
                  </select>
                </div>
              )}

              {scheduleKind === "monthly" && (
                <div className="field">
                  <label>วันที่ของเดือน (1–28)</label>
                  <input type="number" min={1} max={28} value={scheduleDay} onChange={(e) => setScheduleDay(Number(e.target.value))} />
                </div>
              )}

              {scheduleKind === "interval" ? (
                <div className="field">
                  <label>ทุกกี่นาที (ขั้นต่ำ 5)</label>
                  <input type="number" min={5} max={10080} value={scheduleDay} onChange={(e) => setScheduleDay(Number(e.target.value))} />
                </div>
              ) : (
                <div className="field">
                  <label>เวลาส่ง (เวลาไทย)</label>
                  <input type="time" value={scheduleTime} onChange={(e) => setScheduleTime(e.target.value)} />
                </div>
              )}
            </div>

            <label className={`fp-chip-check ${enabled ? "is-checked" : ""}`} style={{ width: "fit-content" }}>
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              <span>เปิดใช้งานการส่งอัตโนมัติทันที</span>
            </label>
          </div>

          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" onClick={() => { setCreating(false); setEditing(null); }}>ยกเลิก</button>
            <button type="button" className="primary" disabled={busy || !label.trim() || !targets.trim()} onClick={() => void save()}>
              <Icon name="check" /> {busy ? "กำลังบันทึก…" : editing ? "บันทึกการแก้ไข" : "สร้างรายงานตามเวลา"}
            </button>
          </div>
        </div>
      ) : loading ? (
        <p className="hint">กำลังโหลด…</p>
      ) : !items.length ? (
        <div className="fp-empty">
          <strong>ยังไม่มีรายงานอัตโนมัติตามตารางเวลา</strong>
          <p>กดปุ่ม “สร้างรายงานตามเวลา” ด้านบนเพื่อตั้งเวลาส่งไฟล์ Excel / CSV หรือสรุปยอดเข้า Email, Telegram หรือ LINE</p>
        </div>
      ) : (
        <div className="fp-item-list">
          {items.map((item) => (
            <article key={item.id} className="fp-item-card">
              <div className="fp-item-top">
                <div className="fp-item-title">
                  <strong>{item.label}</strong>
                  <span className={`fp-status-dot ${item.enabled ? "is-ok" : "is-off"}`}>
                    {item.enabled ? "● เปิดใช้งาน" : "○ ปิดชั่วคราว"}
                  </span>
                  <span className="badge">{REPORT_FORMATS[item.format]}</span>
                  <span className="badge blue">{item.channel.toUpperCase()}</span>
                </div>
                <div className="fp-item-actions">
                  <a className="button" href={`/api/scheduled-reports?download=${encodeURIComponent(item.id)}`} download>
                    ดาวน์โหลดตัวอย่าง
                  </a>
                  <button type="button" className="primary" disabled={busy} onClick={() => void runNow(item)}>
                    ส่งทันที
                  </button>
                  <button type="button" disabled={busy} onClick={() => startEdit(item)}>แก้ไข</button>
                  <button type="button" disabled={busy} onClick={() => void toggleEnabled(item)}>
                    {item.enabled ? "ปิด" : "เปิด"}
                  </button>
                  <button type="button" className="danger-text" disabled={busy} onClick={() => void removeItem(item)}>ลบ</button>
                </div>
              </div>
              <div className="fp-meta-bar">
                <span>ตาราง: <code>{item.table_name}</code></span>
                <span>กำหนดส่ง: <strong>{fmtSchedule(item)}</strong></span>
                <span>รอบถัดไป: {item.next_run_at ? new Date(item.next_run_at).toLocaleString("th-TH") : "—"}</span>
                {item.last_run_at && (
                  <span>ส่งล่าสุด: {new Date(item.last_run_at).toLocaleString("th-TH")} ({item.last_status})</span>
                )}
              </div>
              {item.last_error && <small className="err">ข้อผิดพลาดล่าสุด: {item.last_error}</small>}
            </article>
          ))}
        </div>
      )}

      {logs.length > 0 && !creating && !editing && (
        <details className="fp-logs">
          <summary>ประวัติการส่งรายงานล่าสุด ({logs.length} รายการ)</summary>
          <div className="fp-log-list">
            {logs.slice(0, 12).map((lg) => (
              <div key={lg.id} className="fp-log-row">
                <div>
                  <span className={`fp-status-dot ${lg.status === "succeeded" ? "is-ok" : "is-err"}`}>
                    {lg.status === "succeeded" ? "สำเร็จ" : "ไม่สำเร็จ"}
                  </span>{" "}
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
