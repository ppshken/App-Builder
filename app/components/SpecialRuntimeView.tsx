"use client";
import useRealtimeRevision from "./useRealtimeRevision";
import { runtimeJSON, clearRuntimeCache } from "@/lib/runtime-cache";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import SeedFilterBanner from "./SeedFilterBanner";
import {
  matchesDashboardFilters,
  readSeedDashboardFilters,
  readSeedDashboardSearch,
  readSeedDashboardSource,
} from "@/lib/dashboard-seed-filters";

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useAppSettings } from "./AppSettingsProvider";
import { displaySettings, type DisplayKind } from "@/lib/view-display";
import { calendarRange, dateKey, type DataRow } from "@/lib/special-view-data";
import { type AppView } from "@/lib/views";
import { useAuth } from "./AuthProvider";
import { tableAccess } from "@/lib/access";
import AppLoading from "./AppLoading";
import Icon from "./Icon";
import MapView from "./MapView";
import ChartView from "./ChartView";
import CalendarView from "./CalendarView";
import RuntimeTable from "./RuntimeTable";

type Props = React.ComponentProps<typeof RuntimeTable> & {
  dataRevision?: number;
  views?: AppView[];
  dashboardFilters?: DashboardAppliedFilter[];
  dashboardFilterColumns?: string[];
  dashboardSharedColumns?: string[];
  dashboardExportRef?: MutableRefObject<(() => void) | null>;
  onDashboardCrossFilter?: (column: string, value: string, label: string) => void;
};

export default function SpecialRuntimeView(props: Props) {
  const realtimeRevision = useRealtimeRevision(props.table);
  const v = props.runtimeView!;
  const { settings } = useAppSettings();
  const { access } = useAuth();
  const rights = tableAccess(access, props.table);
  const d = displaySettings(v.display, settings.display_defaults[v.kind as DisplayKind]);

  const requestedRelated =
    v.position === "inline"
      ? (props.initialValues?.__related_scope as { owner?: string; id?: number; column?: string } | undefined)
      : undefined;
  const relatedScope =
    requestedRelated &&
    typeof requestedRelated.owner === "string" &&
    /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner) &&
    typeof requestedRelated.column === "string" &&
    /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column) &&
    Number.isSafeInteger(requestedRelated.id) &&
    requestedRelated.id! > 0
      ? requestedRelated
      : undefined;

  const seededFiltersKey = JSON.stringify(readSeedDashboardFilters(props.initialValues));
  const seededSearch = readSeedDashboardSearch(props.initialValues);
  const seededSource = readSeedDashboardSource(props.initialValues);
  const [seedFilters, setSeedFilters] = useState<DashboardAppliedFilter[]>(() =>
    readSeedDashboardFilters(props.initialValues)
  );
  useEffect(() => {
    setSeedFilters(readSeedDashboardFilters(props.initialValues));
  }, [seededFiltersKey]);

  const effectiveDashboardFilters = props.dashboardFilters ?? (seedFilters.length ? seedFilters : undefined);

  const [rows, setRows] = useState<DataRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [q, setQ] = useState(() => (props.dashboardSearch === undefined ? seededSearch : ""));
  useEffect(() => {
    if (props.dashboardSearch === undefined && seededSearch) setQ(seededSearch);
  }, [seededSearch, props.dashboardSearch]);

  const [date, setDate] = useState(() => dateKey(new Date().toISOString()));
  const [mode, setMode] = useState<string>(d.calendar_mode);
  const [revision, setRevision] = useState(0);
  useEffect(() => setMode(d.calendar_mode), [d.calendar_mode]);
  useEffect(() => {
    props.onScreenChange?.(v.name, false);
  }, [v.name, props.onScreenChange]);

  const range = calendarRange(date, mode, d.calendar_week_start);
  const calendar =
    v.kind === "calendar"
      ? "&start_column=" +
        encodeURIComponent(d.calendar_start) +
        "&end_column=" +
        encodeURIComponent(d.calendar_end) +
        "&from=" +
        range.start +
        "&to=" +
        range.end
      : "";

  const chartCols =
    v.kind === "chart"
      ? props.dashboardSharedColumns?.length
        ? props.dashboardSharedColumns
        : [
            ...new Set(
              [
                d.chart_category,
                d.chart_series,
                d.chart_value,
                ...(d.chart_kpi_cards || []).map((k) => k.column || ""),
                ...(d.chart_modal_columns || []),
                ...(props.dashboardFilterColumns || []),
                ...(effectiveDashboardFilters || []).map((f) => f.column),
                ...(relatedScope?.column ? [relatedScope.column] : []),
              ].filter(Boolean)
            ),
          ].sort()
      : [];
  const chartQuery = chartCols.length ? "&columns=" + encodeURIComponent(chartCols.join(",")) : "";
  const url = "/api/view-data/" + props.table + "?slice=" + encodeURIComponent(v.slice_name || "") + calendar + chartQuery;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    runtimeJSON(url, props.previewEmail || "", 15000)
      .then((j) => {
        if (active) setRows(j.rows);
      })
      .catch((e) => {
        if (active) {
          setError(e.message);
          setRows([]);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [url, revision, props.dataRevision, realtimeRevision, props.previewEmail]);

  useEffect(() => {
    if (!loading) props.onReady?.();
  }, [loading, props.onReady]);

  const latest = useRef(props);
  latest.current = props;
  const chartExportRef = useRef<(() => void) | null>(null);
  const open = useCallback((row: DataRow) => {
    const p = latest.current;
    if (p.onOpenReference) p.onOpenReference(p.table, row.id);
  }, []);

  const query = props.dashboardSearch ?? q;
  const filtered = useMemo(() => {
    let list = rows;
    if (relatedScope?.column && relatedScope.id) {
      list = list.filter((row) => String(row[relatedScope.column!] ?? "") === String(relatedScope.id));
    }
    if (effectiveDashboardFilters?.length) {
      list = list.filter((row) => matchesDashboardFilters(row, effectiveDashboardFilters));
    }
    if (!query) return list;
    const term = query.toLocaleLowerCase();
    return list.filter((row) =>
      Object.values(row).some((value) => typeof value !== "object" && String(value ?? "").toLocaleLowerCase().includes(term))
    );
  }, [rows, query, effectiveDashboardFilters, relatedScope?.column, relatedScope?.id]);

  const dataView = (props.views || []).find(
    (x) => x.name === d.map_data_view && x.table_name === props.table && ["table", "list"].includes(x.kind) && x.position !== "inline"
  );
  const chartClickTarget =
    v.kind === "chart" && d.chart_click_mode === "view" && d.chart_click_view
      ? (props.views || []).find(
          (x) =>
            x.name === d.chart_click_view &&
            x.table_name === props.table &&
            x.position !== "inline" &&
            ["table", "list", "kanban", "gallery", "timeline", "pivot", "map", "calendar"].includes(x.kind)
        )
      : undefined;

  const activeExportRef = props.dashboardExportRef || chartExportRef;

  return (
    <section className={"special-runtime-view kind-" + v.kind}>
      {relatedScope && (
        <div className="related-inline-page-header">
          <button
            type="button"
            className="icon-button"
            aria-label="กลับหน้ารายละเอียด"
            onClick={() => (props.onReturn ? props.onReturn() : history.back())}
          >
            <Icon name="back" />
          </button>
          <div>
            <h2>{v.label}</h2>
            <p className="hint">รายการที่อ้างอิงกับข้อมูลที่เลือก</p>
          </div>
        </div>
      )}
      {!relatedScope && !["map", "calendar"].includes(v.kind) && (
        <div className="page-heading">
          <div>
            <h1>{v.label}</h1>
            <p>{v.kind === "map" ? "ตำแหน่งข้อมูลบนแผนที่" : v.kind === "chart" ? "สรุปข้อมูลทุกแถวที่มีสิทธิ์เห็น" : "กิจกรรมและนัดหมาย"}</p>
          </div>
          {rights.create && props.referenceViews?.find((x) => x.table_name === props.table && x.kind === "form") && (
            <button
              className="primary"
              onClick={() => props.onNavigate?.(props.referenceViews!.find((x) => x.table_name === props.table && x.kind === "form")!)}
            >
              เพิ่มข้อมูล
            </button>
          )}
        </div>
      )}
      {props.dashboardSearch === undefined && (
        <div className="special-runtime-toolbar">
          <div className="search-box map-search special-view-search">
            <Icon name="search" />
            <input
              aria-label="ค้นหาข้อมูลใน View"
              placeholder="ค้นหาข้อมูล…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          {v.kind === "chart"
            ? d.chart_type !== "treemap" && (
                <button
                  type="button"
                  className="special-view-reload"
                  aria-label="ดาวน์โหลดรูปกราฟ (SVG)"
                  title="ดาวน์โหลดรูปกราฟ (SVG)"
                  disabled={loading || filtered.length === 0}
                  onClick={() => chartExportRef.current?.()}
                >
                  <Icon name="download" width="16" height="16" />
                  <span className="special-reload-label">SVG</span>
                </button>
              )
            : v.kind !== "map" && (
                <button
                  type="button"
                  className="special-view-reload"
                  aria-label="โหลดข้อมูลใหม่"
                  title="โหลดข้อมูลใหม่"
                  disabled={loading}
                  onClick={() => {
                    clearRuntimeCache("data");
                    setRevision((n) => n + 1);
                  }}
                >
                  <Icon name="refresh" width="16" height="16" />
                  <span className="special-reload-label">โหลดข้อมูลใหม่</span>
                </button>
              )}
        </div>
      )}
      {props.dashboardSearch === undefined && seedFilters.length > 0 && (
        <SeedFilterBanner
          filters={seedFilters}
          source={seededSource}
          onRemove={(i) => setSeedFilters((prev) => prev.filter((_, idx) => idx !== i))}
          onClearAll={() => setSeedFilters([])}
        />
      )}
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {loading && rows.length === 0 ? (
        <AppLoading />
      ) : (
        (!error || rows.length > 0) && (
          <>
            {v.kind === "map" && (
              <MapView
                rows={filtered}
                d={d}
                onOpen={open}
                dataViewLabel={dataView?.label}
                dataView={
                  dataView ? (
                    <RuntimeTable
                      {...props}
                      table={props.table}
                      runtimeView={dataView}
                      mapScope={v.name}
                      dashboardSearch={query}
                      dashboardFilters={effectiveDashboardFilters}
                      initialRow={undefined}
                      initialValues={undefined}
                      onReady={undefined}
                      onScreenChange={undefined}
                      registerNavigationGuard={undefined}
                      onNavigate={(next, id, values) => props.onNavigate?.(next, id, values, v)}
                    />
                  ) : undefined
                }
              />
            )}
            {v.kind === "chart" && (
              <ChartView
                rows={filtered}
                d={d}
                table={props.table}
                slice={v.slice_name || ""}
                previewEmail={props.previewEmail || ""}
                onOpen={open}
                exportRef={activeExportRef}
                hideExportButton={props.dashboardSearch === undefined || Boolean(props.dashboardExportRef)}
                onCrossFilter={
                  props.onDashboardCrossFilter && d.chart_category
                    ? (g) => props.onDashboardCrossFilter!(d.chart_category, g.value, g.label)
                    : undefined
                }
                onNavigateToView={
                  chartClickTarget
                    ? (groupFilter) => {
                        const combined = [
                          ...(effectiveDashboardFilters || []),
                          ...(groupFilter ? [groupFilter] : []),
                        ];
                        const seed: Record<string, unknown> = {};
                        if (combined.length) seed.__dashboard_filters = combined;
                        if (query) seed.__dashboard_search = query;
                        if (combined.length || query) seed.__dashboard_source = v.label;
                        props.onNavigate?.(chartClickTarget, undefined, Object.keys(seed).length ? seed : undefined, v);
                      }
                    : undefined
                }
              />
            )}
            {v.kind === "calendar" && (
              <CalendarView rows={filtered} d={d} date={date} onDate={setDate} mode={mode} onMode={setMode} onOpen={open} />
            )}
          </>
        )
      )}
    </section>
  );
}
