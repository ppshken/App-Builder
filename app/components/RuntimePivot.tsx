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
  onReady?: () => void;
};

type TableMeta = { name: string; label: string; columns: Column[] };

async function safeJson(r: Response) {
  const txt = await r.text();
  if (!txt) return {};
  try { return JSON.parse(txt); } catch { return { error: `HTTP ${r.status}` }; }
}

export default function RuntimePivot({
  table,
  runtimeView,
  previewEmail = "",
  dataRevision = 0,
  realtimeActive = true,
  dashboardSearch,
  dashboardFilters,
  initialValues,
  onReturn,
  onReady,
}: Props) {
  const { application } = useAuth();
  const { settings } = useAppSettings();
  const realtimeRevision = useRealtimeRevision(table, realtimeActive);
  const requestedRelated = runtimeView?.position === "inline" ? (initialValues?.__related_scope as { owner?: string; id?: number; column?: string } | undefined) : undefined;
  const relatedScope = requestedRelated && typeof requestedRelated.owner === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner) && typeof requestedRelated.column === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column) && Number.isSafeInteger(requestedRelated.id) && requestedRelated.id! > 0 ? requestedRelated : undefined;

  const d = useMemo(
    () => displaySettings(runtimeView?.display, settings.display_defaults.pivot),
    [runtimeView?.display, settings.display_defaults.pivot]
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
  const [heatmap, setHeatmap] = useState(true);

  useEffect(() => {
    if (!table) return;
    let active = true;
    const controller = new AbortController();
    const hdrs: Record<string, string> = { "x-nocode-app": application, "x-nocode-route-app": application };
    const p = new URLSearchParams({ page: "1", page_size: "1000" });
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
        if (!r.ok) throw new Error(j.error || "โหลดข้อมูล Pivot ไม่สำเร็จ");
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

  const rowKey = d.pivot_row || "";
  const colKey = d.pivot_col || "";
  const valKey = d.pivot_value || "";
  const agg = d.pivot_aggregate || "count";

  const matrix = useMemo(() => {
    if (!rowKey || !colKey) return { rowLabels: [] as string[], colLabels: [] as string[], cells: new Map<string, number>(), rowTotals: new Map<string, number>(), colTotals: new Map<string, number>(), grandTotal: 0, maxCell: 0 };
    const rowSet = new Set<string>();
    const colSet = new Set<string>();
    const sums = new Map<string, number>();
    const counts = new Map<string, number>();
    const rowSums = new Map<string, number>();
    const rowCounts = new Map<string, number>();
    const colSums = new Map<string, number>();
    const colCounts = new Map<string, number>();
    let totalSum = 0;
    let totalCount = 0;

    for (const r of rows) {
      if (effectiveFilters?.length && !matchesDashboardFilters(r, effectiveFilters)) continue;
      const rl = String(r[`${rowKey}__label`] ?? r[rowKey] ?? "ไม่ระบุ").trim() || "ไม่ระบุ";
      const cl = String(r[`${colKey}__label`] ?? r[colKey] ?? "ไม่ระบุ").trim() || "ไม่ระบุ";
      const num = agg === "count" ? 1 : Number(r[valKey]) || 0;
      rowSet.add(rl);
      colSet.add(cl);
      const k = `${rl}\0${cl}`;
      sums.set(k, (sums.get(k) || 0) + num);
      counts.set(k, (counts.get(k) || 0) + 1);
      rowSums.set(rl, (rowSums.get(rl) || 0) + num);
      rowCounts.set(rl, (rowCounts.get(rl) || 0) + 1);
      colSums.set(cl, (colSums.get(cl) || 0) + num);
      colCounts.set(cl, (colCounts.get(cl) || 0) + 1);
      totalSum += num;
      totalCount += 1;
    }

    const term = (dashboardSearch ?? search).trim().toLocaleLowerCase();
    const rowLabels = Array.from(rowSet)
      .filter((rl) => !term || rl.toLocaleLowerCase().includes(term))
      .sort((a, b) => a.localeCompare(b, "th"));
    const colLabels = Array.from(colSet).sort((a, b) => a.localeCompare(b, "th"));

    const cells = new Map<string, number>();
    let maxCell = 0;
    for (const rl of rowLabels) {
      for (const cl of colLabels) {
        const k = `${rl}\0${cl}`;
        const cnt = counts.get(k) || 0;
        const val = cnt === 0 ? 0 : agg === "avg" ? (sums.get(k) || 0) / cnt : (sums.get(k) || 0);
        cells.set(k, val);
        if (val > maxCell) maxCell = val;
      }
    }

    const rowTotals = new Map<string, number>();
    for (const rl of rowLabels) {
      const cnt = rowCounts.get(rl) || 0;
      rowTotals.set(rl, cnt === 0 ? 0 : agg === "avg" ? (rowSums.get(rl) || 0) / cnt : (rowSums.get(rl) || 0));
    }
    const colTotals = new Map<string, number>();
    for (const cl of colLabels) {
      const cnt = colCounts.get(cl) || 0;
      colTotals.set(cl, cnt === 0 ? 0 : agg === "avg" ? (colSums.get(cl) || 0) / cnt : (colSums.get(cl) || 0));
    }
    const grandTotal = totalCount === 0 ? 0 : agg === "avg" ? totalSum / totalCount : totalSum;

    return { rowLabels, colLabels, cells, rowTotals, colTotals, grandTotal, maxCell };
  }, [rows, rowKey, colKey, valKey, agg, search, dashboardSearch, effectiveFilters]);

  const fmt = (n: number) => (agg === "avg" ? n.toLocaleString("th-TH", { maximumFractionDigits: 2 }) : n.toLocaleString("th-TH"));

  function exportCsv() {
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const head = [meta?.columns.find((c) => c.name === rowKey)?.label || rowKey, ...matrix.colLabels, "รวม"];
    const lines = [head.map(esc).join(",")];
    for (const rl of matrix.rowLabels) {
      const vals = matrix.colLabels.map((cl) => matrix.cells.get(`${rl}\0${cl}`) ?? 0);
      lines.push([rl, ...vals, matrix.rowTotals.get(rl) ?? 0].map(esc).join(","));
    }
    lines.push(["รวมทั้งหมด", ...matrix.colLabels.map((cl) => matrix.colTotals.get(cl) ?? 0), matrix.grandTotal].map(esc).join(","));
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${runtimeView?.name || table}-pivot.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !meta) return <AppLoading />;

  const rowColLabel = meta?.columns.find((c) => c.name === rowKey)?.label || rowKey;

  return (
    <div className="runtime-content runtime-kind-pivot">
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
        <section className="panel data-panel" aria-label={runtimeView?.label || "ตารางสรุปยอด"}>
          <div className="runtime-search-controls">
            <div className="data-toolbar">
              {dashboardSearch === undefined && (
                <div className="search-box">
                  <Icon name="search" />
                  <input aria-label="ค้นหาข้อมูล" placeholder="ค้นหาข้อมูล…" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              )}
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, whiteSpace: "nowrap" }}>
                <input type="checkbox" checked={heatmap} onChange={(e) => setHeatmap(e.target.checked)} />
                เฉดความเข้ม
              </label>
              <button type="button" className="excel-open" onClick={exportCsv} disabled={!matrix.rowLabels.length}>
                <Icon name="download" />
                <span>CSV</span>
              </button>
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
            <span>{rows.length.toLocaleString()} รายการต้นทาง</span>
            <span>{agg === "count" ? "นับจำนวน" : agg === "sum" ? "ผลรวม" : "ค่าเฉลี่ย"}</span>
          </div>
          <div className="data-records-scroll">
            <div className="special-view-body">

      {error && <ViewNotice status="error">{error}</ViewNotice>}

      {!rowKey || !colKey ? (
        <div className="empty-state">
          <h2>ยังไม่ได้กำหนดคอลัมน์แถวและหัวตาราง</h2>
          <p>ไปที่หน้า View → แท็บการแสดงผล แล้วเลือกคอลัมน์แถวและหัวตารางสำหรับ Pivot</p>
        </div>
      ) : matrix.rowLabels.length === 0 ? (
        <div className="empty-state"><h2>ไม่มีข้อมูลสำหรับสรุปยอด</h2></div>
      ) : (
        <div className="scroll pivot-table-wrap">
          <table className="pivot-table">
            <thead>
              <tr>
                <th>{rowColLabel}</th>
                {matrix.colLabels.map((cl) => (
                  <th key={cl} className="pivot-num">{cl}</th>
                ))}
                <th className="pivot-num pivot-total-col">รวม</th>
              </tr>
            </thead>
            <tbody>
              {matrix.rowLabels.map((rl) => (
                <tr key={rl}>
                  <th scope="row">{rl}</th>
                  {matrix.colLabels.map((cl) => {
                    const v = matrix.cells.get(`${rl}\0${cl}`) ?? 0;
                    const alpha = heatmap && matrix.maxCell > 0 && v > 0 ? Math.min(0.22, (v / matrix.maxCell) * 0.22) : 0;
                    return (
                      <td
                        key={cl}
                        className="pivot-num"
                        style={alpha > 0 ? { background: `color-mix(in srgb, var(--accent, #2563eb) ${Math.round(alpha * 100)}%, transparent)` } : undefined}
                      >
                        {v === 0 ? <span style={{ color: "var(--mute)" }}>—</span> : fmt(v)}
                      </td>
                    );
                  })}
                  <td className="pivot-num pivot-total-col"><strong>{fmt(matrix.rowTotals.get(rl) ?? 0)}</strong></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>รวมทั้งหมด</th>
                {matrix.colLabels.map((cl) => (
                  <th key={cl} className="pivot-num">{fmt(matrix.colTotals.get(cl) ?? 0)}</th>
                ))}
                <th className="pivot-num pivot-total-col">{fmt(matrix.grandTotal)}</th>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
