"use client";
import { useEffect, useMemo, useState } from "react";
import type { Column } from "@/lib/columns";
import { displaySettings } from "@/lib/view-display";
import type { AppView } from "@/lib/views";
import { useAuth } from "./AuthProvider";
import { useAppSettings } from "./AppSettingsProvider";
import AppLoading from "./AppLoading";
import Icon from "./Icon";
import SeedFilterBanner from "./SeedFilterBanner";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import { matchesDashboardFilters, readSeedDashboardFilters, readSeedDashboardSearch, readSeedDashboardSource } from "@/lib/dashboard-seed-filters";
import useRealtimeRevision from "./useRealtimeRevision";
import ViewNotice from "./ViewNotice";

type Props = {
  table: string;
  runtimeView?: AppView;
  previewEmail?: string;
  dataRevision?: number;
  realtimeActive?: boolean;
  dashboardSearch?: string;
  dashboardFilters?: DashboardAppliedFilter[];
  initialValues?: Record<string, unknown>;
  onReturn?: (message?: string) => void;
  onOpenReference?: (table: string, id: number, kind?: "detail" | "form", source?: AppView) => void;
  onReady?: () => void;
};

type TableMeta = { name: string; label: string; columns: Column[] };

const DAY_MS = 86400000;

async function safeJson(r: Response) {
  const txt = await r.text();
  if (!txt) return {};
  try { return JSON.parse(txt); } catch { return { error: `HTTP ${r.status}` }; }
}

function parseDateMs(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const s = String(raw).trim();
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoDate) return Date.UTC(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]));
  const ts = Date.parse(s);
  if (!Number.isFinite(ts)) return null;
  const d = new Date(ts);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

export default function RuntimeTimeline({
  table,
  runtimeView,
  previewEmail = "",
  dataRevision = 0,
  realtimeActive = true,
  dashboardSearch,
  dashboardFilters,
  initialValues,
  onReturn,
  onOpenReference,
  onReady,
}: Props) {
  const { application } = useAuth();
  const { settings } = useAppSettings();
  const realtimeRevision = useRealtimeRevision(table, realtimeActive);
  const requestedRelated = runtimeView?.position === "inline" ? (initialValues?.__related_scope as { owner?: string; id?: number; column?: string } | undefined) : undefined;
  const relatedScope = requestedRelated && typeof requestedRelated.owner === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner) && typeof requestedRelated.column === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column) && Number.isSafeInteger(requestedRelated.id) && requestedRelated.id! > 0 ? requestedRelated : undefined;

  const d = useMemo(
    () => displaySettings(runtimeView?.display, settings.display_defaults.timeline),
    [runtimeView?.display, settings.display_defaults.timeline]
  );

  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const seededFiltersKey = JSON.stringify(readSeedDashboardFilters(initialValues));
  const seededSearch = readSeedDashboardSearch(initialValues);
  const seededSource = readSeedDashboardSource(initialValues);
  const [seedFilters, setSeedFilters] = useState<DashboardAppliedFilter[]>(() => readSeedDashboardFilters(initialValues));
  useEffect(() => { setSeedFilters(readSeedDashboardFilters(initialValues)); }, [seededFiltersKey]);
  const effectiveFilters = dashboardFilters ?? (seedFilters.length ? seedFilters : undefined);
  const [search, setSearch] = useState(() => (dashboardSearch === undefined ? seededSearch : ""));
  useEffect(() => { if (dashboardSearch === undefined && seededSearch) setSearch(seededSearch); }, [seededSearch, dashboardSearch]);
  const [scale, setScale] = useState<"day" | "week" | "month">(d.timeline_scale || "week");
  const [anchorMs, setAnchorMs] = useState<number>(() => {
    const n = new Date();
    return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()) - 3 * DAY_MS;
  });

  useEffect(() => {
    if (!table) return;
    let active = true;
    const controller = new AbortController();
    const hdrs: Record<string, string> = { "x-nocode-app": application, "x-nocode-route-app": application };
    const p = new URLSearchParams({ page: "1", page_size: "300" });
    if (runtimeView?.slice_name) p.set("slice", runtimeView.slice_name);
    if (relatedScope) p.set("filters", JSON.stringify([{ column: relatedScope.column!, op: "eq", value: String(relatedScope.id) }]));
    if (previewEmail) p.set("as", previewEmail);
    if (application && application !== "default") p.set("app", application);

    setLoading((prev) => prev || rows.length === 0);
    Promise.all([
      fetch(`/api/tables${application && application !== "default" ? "?app=" + encodeURIComponent(application) : ""}`, {
        signal: controller.signal,
        headers: hdrs,
      }).then(async (r) => {
        const j = await safeJson(r);
        if (!r.ok) throw new Error(j.error || "โหลดโครงสร้างตารางไม่สำเร็จ");
        const found = Array.isArray(j) ? (j as TableMeta[]).find((t) => t.name === table) : null;
        if (!found) throw new Error(`ไม่พบตาราง ${table}`);
        return found;
      }),
      fetch(`/api/data/${encodeURIComponent(table)}?${p.toString()}`, {
        signal: controller.signal,
        headers: hdrs,
        cache: "no-store",
      }).then(async (r) => {
        const j = await safeJson(r);
        if (!r.ok) throw new Error(j.error || "โหลดข้อมูลไทม์ไลน์ไม่สำเร็จ");
        return Array.isArray(j.rows) ? j.rows : Array.isArray(j) ? j : [];
      }),
    ])
      .then(([tblMeta, dataRows]) => {
        if (!active) return;
        setMeta(tblMeta);
        setRows(dataRows);
        setError("");
        setLoading(false);
        onReady?.();
      })
      .catch((e) => {
        if (!active || controller.signal.aborted) return;
        setError(e instanceof Error ? e.message : "โหลดข้อมูลไม่สำเร็จ");
        setLoading(false);
        onReady?.();
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [table, runtimeView?.slice_name, relatedScope?.column, relatedScope?.id, previewEmail, application, dataRevision, realtimeRevision]);

  const spanDays = scale === "day" ? 14 : scale === "week" ? 30 : 90;
  const winStart = anchorMs;
  const winEnd = anchorMs + spanDays * DAY_MS;

  const startCol = d.timeline_start || meta?.columns.find((c) => ["date", "datetime"].includes(c.type))?.name || "";
  const endCol = d.timeline_end || "";
  const groupCol = d.timeline_group || "";
  const titleCol = d.timeline_title || "";

  const term = (dashboardSearch ?? search).trim().toLocaleLowerCase();
  const items = useMemo(() => {
    if (!startCol) return [];
    const list: Array<{ row: Record<string, any>; group: string; title: string; start: number; end: number }> = [];
    for (const row of rows) {
      if (effectiveFilters?.length && !matchesDashboardFilters(row, effectiveFilters)) {
        continue;
      }
      if (term && !Object.entries(row).some(([k, v]) => !k.startsWith("__") && v != null && String(v).toLocaleLowerCase().includes(term))) {
        continue;
      }
      const s = parseDateMs(row[startCol]);
      if (s === null) continue;
      const eRaw = endCol ? parseDateMs(row[endCol]) : null;
      const e = eRaw !== null && eRaw >= s ? eRaw + DAY_MS : s + DAY_MS;
      const title = (titleCol ? String(row[`${titleCol}__label`] ?? row[titleCol] ?? "") : "") || String(row.__label ?? `#${row.id}`);
      const group = groupCol ? String(row[`${groupCol}__label`] ?? row[groupCol] ?? "ไม่ระบุ") : title;
      list.push({ row, group, title, start: s, end: e });
    }
    return list;
  }, [rows, startCol, endCol, groupCol, titleCol, term, effectiveFilters]);

  const lanes = useMemo(() => {
    const map = new Map<string, typeof items>();
    for (const it of items) {
      const key = groupCol ? it.group : `${it.row.id}`;
      const label = groupCol ? it.group : it.title;
      if (!map.has(key + "::" + label)) map.set(key + "::" + label, []);
      map.get(key + "::" + label)!.push(it);
    }
    return Array.from(map.entries()).map(([k, arr]) => ({
      key: k,
      label: k.split("::").slice(1).join("::"),
      items: arr,
    }));
  }, [items, groupCol]);

  const ticks = useMemo(() => {
    const step = scale === "day" ? 1 : scale === "week" ? 3 : 7;
    const out: Array<{ ms: number; label: string; leftPct: number }> = [];
    for (let i = 0; i < spanDays; i += step) {
      const ms = winStart + i * DAY_MS;
      const dt = new Date(ms);
      out.push({
        ms,
        label: dt.toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" }),
        leftPct: (i / spanDays) * 100,
      });
    }
    return out;
  }, [winStart, spanDays, scale]);

  const todayMs = useMemo(() => {
    const n = new Date();
    return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate());
  }, []);
  const todayPct = todayMs >= winStart && todayMs <= winEnd ? ((todayMs - winStart) / (winEnd - winStart)) * 100 : null;

  if (loading && !meta) return <AppLoading />;

  return (
    <div className="runtime-content runtime-kind-timeline">
      {relatedScope && (
        <div className="related-inline-page-header">
          <button type="button" className="icon-button" aria-label="กลับหน้ารายละเอียด" onClick={() => (onReturn ? onReturn() : history.back())}>
            <Icon name="back" />
          </button>
          <div>
            <h2>{runtimeView?.label}</h2>
            <p className="hint">รายการที่อ้างอิงกับข้อมูลที่เลือก</p>
          </div>
        </div>
      )}
      <div>
        <section className="panel data-panel" aria-label={runtimeView?.label || "ไทม์ไลน์"}>
          <div className="runtime-search-controls">
            <div className="data-toolbar">
              {dashboardSearch === undefined && (
                <div className="search-box">
                  <Icon name="search" />
                  <input aria-label="ค้นหาข้อมูล" placeholder="ค้นหาข้อมูล…" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              )}
              <div className="timeline-controls">
                <button type="button" onClick={() => setAnchorMs((a) => a - Math.ceil(spanDays / 2) * DAY_MS)}>‹ ก่อนหน้า</button>
                <button type="button" onClick={() => setAnchorMs(todayMs - 3 * DAY_MS)}>วันนี้</button>
                <button type="button" onClick={() => setAnchorMs((a) => a + Math.ceil(spanDays / 2) * DAY_MS)}>ถัดไป ›</button>
                <div className="timeline-scale-tabs" role="group" aria-label="มาตราส่วนเวลา">
                  {(["day", "week", "month"] as const).map((sc) => (
                    <button key={sc} type="button" aria-pressed={scale === sc} onClick={() => setScale(sc)}>
                      {sc === "day" ? "14 วัน" : sc === "week" ? "1 เดือน" : "3 เดือน"}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {dashboardSearch === undefined && seedFilters.length > 0 && (
              <SeedFilterBanner
                filters={seedFilters}
                source={seededSource}
                columns={meta?.columns}
                onRemove={(i) => setSeedFilters((prev) => prev.filter((_, idx) => idx !== i))}
                onClearAll={() => setSeedFilters([])}
              />
            )}
          </div>
          <div className="data-caption">
            <span>{items.length} รายการ · {lanes.length} แถว</span>
            <span>คลิกที่แท่งเวลาเพื่อดูรายละเอียด</span>
          </div>
          <div className="data-records-scroll">
            <div className="special-view-body">

      {error && <ViewNotice status="error">{error}</ViewNotice>}

      {!startCol ? (
        <div className="empty-state">
          <h2>ยังไม่ได้เลือกคอลัมน์วันเริ่ม</h2>
          <p>ไปที่หน้า View → แท็บการแสดงผล แล้วเลือกคอลัมน์วันเริ่มสำหรับ Timeline</p>
        </div>
      ) : lanes.length === 0 ? (
        <div className="empty-state">
          <h2>ไม่พบรายการที่มีข้อมูลวันที่ในช่วงนี้</h2>
        </div>
      ) : (
        <div className="timeline-grid-wrap">
          <div className="timeline-header">
            <div className="timeline-label-col">รายการ / กลุ่ม ({lanes.length})</div>
            <div className="timeline-track-col">
              {ticks.map((t) => (
                <span key={t.ms} className="timeline-tick" style={{ left: `${t.leftPct}%` }}>
                  {t.label}
                </span>
              ))}
            </div>
          </div>

          <div className="timeline-rows">
            {lanes.map((lane) => (
              <div key={lane.key} className="timeline-row">
                <div className="timeline-label-col" title={lane.label}>{lane.label}</div>
                <div className="timeline-track-col">
                  {todayPct !== null && <span className="timeline-today-line" style={{ left: `${todayPct}%` }} />}
                  {lane.items.map((it) => {
                    if (it.end <= winStart || it.start >= winEnd) return null;
                    const clampedStart = Math.max(it.start, winStart);
                    const clampedEnd = Math.min(it.end, winEnd);
                    const leftPct = ((clampedStart - winStart) / (winEnd - winStart)) * 100;
                    const widthPct = Math.max(2.2, ((clampedEnd - clampedStart) / (winEnd - winStart)) * 100);
                    const sLbl = new Date(it.start).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
                    const eLbl = new Date(it.end - DAY_MS).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
                    return (
                      <button
                        key={it.row.id}
                        type="button"
                        className="timeline-bar"
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        title={`${it.title} (${sLbl}${eLbl !== sLbl ? " – " + eLbl : ""})`}
                        onClick={() => onOpenReference?.(table, Number(it.row.id), "detail", runtimeView)}
                      >
                        <span>{it.title}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
