"use client";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { tableAccess } from "@/lib/access";
import type { Column } from "@/lib/columns";
import { rowHighlightFor } from "@/lib/data-decoration";
import { clearRuntimeCache } from "@/lib/runtime-cache";
import { displaySettings } from "@/lib/view-display";
import { tableFormView, type AppView } from "@/lib/views";
import { useAuth } from "./AuthProvider";
import { useAppSettings } from "./AppSettingsProvider";
import AppLoading from "./AppLoading";
import DecoratedValue from "./DecoratedValue";
import Icon from "./Icon";
import SearchSelect from "./SearchSelect";
import SeedFilterBanner from "./SeedFilterBanner";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import { dashboardFiltersToDataFilters, readSeedDashboardFilters, readSeedDashboardSearch, readSeedDashboardSource } from "@/lib/dashboard-seed-filters";
import useRealtimeRevision from "./useRealtimeRevision";
import ViewNotice from "./ViewNotice";

type Props = {
  table: string;
  runtimeView?: AppView;
  views: AppView[];
  previewEmail?: string;
  dataRevision?: number;
  realtimeActive?: boolean;
  dashboardSearch?: string;
  dashboardFilters?: DashboardAppliedFilter[];
  initialValues?: Record<string, unknown>;
  onReturn?: (message?: string) => void;
  onOpenReference?: (table: string, id: number, kind?: "detail" | "form", source?: AppView) => void;
  onNavigate?: (view: AppView, id?: number, values?: Record<string, unknown>, source?: AppView) => void;
  onDataChange?: () => void;
  onReady?: () => void;
};

type TableMeta = {
  name: string;
  label: string;
  columns: Column[];
};

const EMPTY_LANE_KEY = "__empty__";

export default function RuntimeKanban({
  table,
  runtimeView,
  views,
  previewEmail = "",
  dataRevision = 0,
  realtimeActive = true,
  dashboardSearch,
  dashboardFilters,
  initialValues,
  onReturn,
  onOpenReference,
  onNavigate,
  onDataChange,
  onReady,
}: Props) {
  const { access, application, expressionUser } = useAuth();
  const { settings } = useAppSettings();
  const rights = tableAccess(access, table);
  const realtimeRevision = useRealtimeRevision(table, realtimeActive);
  const requestedRelated = runtimeView?.position === "inline" ? (initialValues?.__related_scope as { owner?: string; id?: number; column?: string } | undefined) : undefined;
  const relatedScope = requestedRelated && typeof requestedRelated.owner === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner) && typeof requestedRelated.column === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column) && Number.isSafeInteger(requestedRelated.id) && requestedRelated.id! > 0 ? requestedRelated : undefined;

  const [meta, setMeta] = useState<TableMeta | null>(null);
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [pages, setPages] = useState(1);
  const [refLanes, setRefLanes] = useState<{ key: string; value: string; label: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const seededFiltersKey = JSON.stringify(readSeedDashboardFilters(initialValues));
  const seededSearch = readSeedDashboardSearch(initialValues);
  const seededSource = readSeedDashboardSource(initialValues);
  const [seedFilters, setSeedFilters] = useState<DashboardAppliedFilter[]>(() => readSeedDashboardFilters(initialValues));
  useEffect(() => { setSeedFilters(readSeedDashboardFilters(initialValues)); setPage(1); }, [seededFiltersKey]);
  const effectiveFilters = dashboardFilters ?? (seedFilters.length ? seedFilters : undefined);
  const apiDashboardFilters = useMemo(
    () => (meta && effectiveFilters?.length ? dashboardFiltersToDataFilters(effectiveFilters, meta.columns) : []),
    [meta, effectiveFilters]
  );
  const apiDashboardFiltersSig = JSON.stringify(apiDashboardFilters);
  const [search, setSearch] = useState(() => (dashboardSearch === undefined ? seededSearch : ""));
  const [debouncedSearch, setDebouncedSearch] = useState(() => (dashboardSearch ?? seededSearch).trim());
  useEffect(() => { if (dashboardSearch === undefined && seededSearch) { setSearch(seededSearch); setDebouncedSearch(seededSearch.trim()); setPage(1); } }, [seededSearch, dashboardSearch]);
  const [dragRowId, setDragRowId] = useState<number | null>(null);
  const [dragOverLane, setDragOverLane] = useState<string>("");
  const [movingId, setMovingId] = useState<number | null>(null);
  const [localRev, setLocalRev] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch((dashboardSearch ?? search).trim());
      setPage(1);
    }, dashboardSearch !== undefined ? 0 : search ? 200 : 0);
    return () => clearTimeout(t);
  }, [search, dashboardSearch]);

  const d = useMemo(
    () => displaySettings(runtimeView?.display, settings.display_defaults.kanban),
    [runtimeView?.display, settings.display_defaults.kanban]
  );

  const exprOptions = useMemo(
    () => ({
      ...expressionUser,
      userEmail: previewEmail,
    }),
    [previewEmail, expressionUser]
  );

  useEffect(() => {
    if (!table) return;
    let active = true;
    const controller = new AbortController();
    const hdrs: Record<string, string> = { "x-nocode-app": application, "x-nocode-route-app": application };

    const p = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (debouncedSearch) p.set("q", debouncedSearch);
    if (runtimeView?.slice_name) p.set("slice", runtimeView.slice_name);
    if (runtimeView?.sort_column) {
      p.set("sort", runtimeView.sort_column);
      p.set("dir", runtimeView.sort_dir || "desc");
    }
    const apiFilters = [
      ...(relatedScope ? [{ column: relatedScope.column!, op: "eq", value: String(relatedScope.id) }] : []),
      ...apiDashboardFilters,
    ];
    if (apiFilters.length) p.set("filters", JSON.stringify(apiFilters));
    if (previewEmail) p.set("as", previewEmail);
    if (application && application !== "default") p.set("app", application);

    const safeJson = async (r: Response) => {
      const txt = await r.text();
      if (!txt) return {};
      try { return JSON.parse(txt); } catch { return { error: `HTTP ${r.status}` }; }
    };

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
        if (!r.ok) throw new Error(j.error || "โหลดข้อมูล Kanban ไม่สำเร็จ");
        const list = Array.isArray(j.rows) ? j.rows : Array.isArray(j) ? j : [];
        return {
          rows: list,
          total: typeof j.total === "number" ? j.total : list.length,
          page: typeof j.page === "number" ? j.page : page,
          pages: typeof j.pages === "number" ? j.pages : 1,
        };
      }),
    ])
      .then(([tblMeta, dataRes]) => {
        if (!active) return;
        setMeta(tblMeta);
        setRows(dataRes.rows);
        setTotal(dataRes.total);
        setPages(Math.max(1, dataRes.pages));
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
  }, [table, page, pageSize, debouncedSearch, runtimeView?.slice_name, runtimeView?.sort_column, runtimeView?.sort_dir, relatedScope?.column, relatedScope?.id, apiDashboardFiltersSig, previewEmail, application, dataRevision, realtimeRevision, localRev]);

  const kanbanCol = useMemo(() => {
    if (!meta) return undefined;
    if (d.kanban_column) return meta.columns.find((c) => c.name === d.kanban_column);
    return meta.columns.find((c) => !c.is_virtual && c.type === "enum") || meta.columns.find((c) => !c.is_virtual);
  }, [meta, d.kanban_column]);

  // Auto-load all possible status rows when the Kanban lane column is a Ref table
  useEffect(() => {
    if (!kanbanCol || kanbanCol.type !== "ref" || !kanbanCol.ref_table) {
      setRefLanes([]);
      return;
    }
    let active = true;
    const controller = new AbortController();
    const hdrs: Record<string, string> = { "x-nocode-app": application, "x-nocode-route-app": application };
    const q = new URLSearchParams({ all: "1" });
    if (previewEmail) q.set("as", previewEmail);
    if (application && application !== "default") q.set("app", application);
    fetch(`/api/data/${encodeURIComponent(kanbanCol.ref_table)}?${q.toString()}`, {
      signal: controller.signal,
      headers: hdrs,
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) return [];
        const j = await r.json();
        return Array.isArray(j.rows) ? j.rows : Array.isArray(j) ? j : [];
      })
      .then((list: Record<string, any>[]) => {
        if (!active) return;
        setRefLanes(
          list.slice(0, 50).map((r) => ({
            key: String(r.id),
            value: String(r.id),
            label: String(r.__label || r.name || r.label || r.title || r.id),
          })),
        );
      })
      .catch(() => {
        if (active) setRefLanes([]);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [kanbanCol?.name, kanbanCol?.type, kanbanCol?.ref_table, application, previewEmail]);

  const imageCol = useMemo(() => {
    if (!meta || !d.kanban_image) return undefined;
    return meta.columns.find((c) => c.name === d.kanban_image);
  }, [meta, d.kanban_image]);

  const titleCol = useMemo(() => {
    if (!meta) return undefined;
    if (d.kanban_title) return meta.columns.find((c) => c.name === d.kanban_title);
    return meta.columns.find((c) => c.is_label && c.type !== "image") || meta.columns[0];
  }, [meta, d.kanban_title]);

  const subtitleCol = useMemo(() => {
    if (!meta || !d.kanban_subtitle) return undefined;
    return meta.columns.find((c) => c.name === d.kanban_subtitle);
  }, [meta, d.kanban_subtitle]);

  const sumCol = useMemo(() => {
    if (!meta || !d.kanban_sum_column) return undefined;
    return meta.columns.find((c) => c.name === d.kanban_sum_column);
  }, [meta, d.kanban_sum_column]);

  const extraCols = useMemo(() => {
    if (!meta) return [];
    const skip = new Set([kanbanCol?.name, titleCol?.name, subtitleCol?.name, imageCol?.name].filter(Boolean));
    const configured = runtimeView?.columns?.length
      ? runtimeView.columns.map((n) => meta.columns.find((c) => c.name === n)).filter((c): c is Column => !!c)
      : meta.columns;
    return configured.filter((c) => !skip.has(c.name) && c.type !== "image").slice(0, 4);
  }, [meta, runtimeView?.columns, kanbanCol, titleCol, subtitleCol, imageCol]);

  const filteredRows = rows;

  // Build ordered lanes (always seeding all statuses from manual config, Ref table, Enum options, or Yes/No)
  const lanes = useMemo(() => {
    const colName = kanbanCol?.name || "";
    const configuredLanes = (d.kanban_lanes || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const enumLanes =
      !configuredLanes.length && kanbanCol?.options
        ? String(kanbanCol.options)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const bucketMap = new Map<string, { key: string; value: string; label: string; rows: Record<string, any>[] }>();

    if (configuredLanes.length) {
      for (const val of configuredLanes) {
        const matchedRef = refLanes.find((rl) => rl.label === val || rl.key === val);
        const key = matchedRef ? matchedRef.key : val;
        const value = matchedRef ? matchedRef.value : val;
        bucketMap.set(key, { key, value, label: val, rows: [] });
      }
    } else if (kanbanCol?.type === "ref" && refLanes.length) {
      for (const rl of refLanes) {
        bucketMap.set(rl.key, { key: rl.key, value: rl.value, label: rl.label, rows: [] });
      }
    } else if (enumLanes.length) {
      for (const val of enumLanes) {
        bucketMap.set(val, { key: val, value: val, label: val, rows: [] });
      }
    } else if (kanbanCol?.type === "yesno") {
      bucketMap.set("1", { key: "1", value: "1", label: "ใช่", rows: [] });
      bucketMap.set("0", { key: "0", value: "0", label: "ไม่ใช่", rows: [] });
    }

    for (const row of filteredRows) {
      const raw = colName ? row[colName] : "";
      const isBlank = raw == null || String(raw).trim() === "";
      const key = isBlank ? EMPTY_LANE_KEY : String(raw);
      const label = isBlank ? "ไม่ระบุสถานะ" : String(row[`${colName}__label`] || raw);
      if (!bucketMap.has(key)) {
        bucketMap.set(key, { key, value: isBlank ? "" : String(raw), label, rows: [] });
      }
      bucketMap.get(key)!.rows.push(row);
    }

    const list = Array.from(bucketMap.values());
    return d.kanban_show_empty_lanes === false ? list.filter((l) => l.rows.length > 0) : list;
  }, [filteredRows, kanbanCol, refLanes, d.kanban_lanes, d.kanban_show_empty_lanes]);

  const canDrag =
    d.kanban_allow_drag !== false &&
    rights.update &&
    !!kanbanCol &&
    !kanbanCol.is_virtual &&
    kanbanCol.is_editable !== false &&
    kanbanCol.is_editable !== 0;

  async function moveCardToLane(rowId: number, targetLaneValue: string, targetLaneLabel: string) {
    if (!kanbanCol || !canDrag) return;
    const row = rows.find((r) => Number(r.id) === rowId);
    if (!row) return;
    if (row.__permissions?.update === false) {
      setError("คุณไม่มีสิทธิ์แก้ไขรายการนี้");
      return;
    }
    const currentVal = row[kanbanCol.name] == null ? "" : String(row[kanbanCol.name]);
    if (currentVal === targetLaneValue) return;

    const prevRows = rows;
    setMovingId(rowId);
    setError("");
    setNotice("");

    // Optimistic update
    setRows((old) =>
      old.map((r) =>
        Number(r.id) === rowId
          ? {
              ...r,
              [kanbanCol.name]: targetLaneValue,
              ...(kanbanCol.type === "ref" ? { [`${kanbanCol.name}__label`]: targetLaneLabel } : {}),
            }
          : r
      )
    );

    try {
      const hdrs: Record<string, string> = {
        "Content-Type": "application/json",
        "x-nocode-app": application,
        "x-nocode-route-app": application,
      };
      const payload: Record<string, unknown> = {
        [kanbanCol.name]: targetLaneValue,
        ...(row.__version ? { __version: row.__version } : {}),
      };
      const qs = new URLSearchParams({ id: String(rowId) });
      if (application && application !== "default") qs.set("app", application);
      const resp = await fetch(`/api/data/${encodeURIComponent(table)}?${qs.toString()}`, {
        method: "PUT",
        headers: hdrs,
        body: JSON.stringify(payload),
      });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(j.error || "อัปเดตสถานะไม่สำเร็จ");
      clearRuntimeCache("data");
      setNotice(`ย้าย "${row.__label || "#" + rowId}" ไปยัง "${targetLaneLabel}" แล้ว`);
      onDataChange?.();
      setLocalRev((n) => n + 1);
    } catch (e) {
      setRows(prevRows);
      setError(e instanceof Error ? e.message : "อัปเดตสถานะไม่สำเร็จ");
    } finally {
      setMovingId(null);
    }
  }

  function addInLane(laneValue: string) {
    if (!onNavigate || !kanbanCol) return;
    const formView = tableFormView(views, table, [], runtimeView?.slice_name);
    if (!formView) {
      setError("ยังไม่มี View ฟอร์มสำหรับเพิ่มข้อมูลของตารางนี้");
      return;
    }
    onNavigate(formView, undefined, laneValue ? { [kanbanCol.name]: laneValue } : undefined, runtimeView);
  }

  function renderFieldVal(col: Column, row: Record<string, any>) {
    const raw = row[`${col.name}__label`] ?? row[col.name];
    const text = raw == null || raw === "" ? "—" : Array.isArray(raw) ? raw.join(", ") : String(raw);
    const styleCfg = d.data_styles?.[col.name] || (col.type === "ref" ? row[`${col.name}__decoration`] : undefined);
    return (
      <DecoratedValue column={col.name} row={row} config={styleCfg} options={exprOptions}>
        {text}
      </DecoratedValue>
    );
  }

  if (loading && !meta) return <AppLoading />;

  return (
    <div className="runtime-content runtime-kind-kanban">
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
        <section className="panel data-panel" aria-label={runtimeView?.label || "กระดานคัมบัง"}>
          <div className="runtime-search-controls">
            {dashboardSearch === undefined && (
              <div className="data-toolbar">
                <div className="search-box">
                  <Icon name="search" />
                  <input
                    aria-label="ค้นหาข้อมูล"
                    placeholder="ค้นหาข้อมูล…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>
              </div>
            )}
            {dashboardSearch === undefined && seedFilters.length > 0 && (
              <SeedFilterBanner
                filters={seedFilters}
                source={seededSource}
                columns={meta?.columns}
                onRemove={(i) => { setSeedFilters((prev) => prev.filter((_, idx) => idx !== i)); setPage(1); }}
                onClearAll={() => { setSeedFilters([]); setPage(1); }}
              />
            )}
          </div>
          <div className="data-caption">
            <span>{filteredRows.length} รายการ · {lanes.length} สถานะ</span>
            <span>{canDrag ? "ลากการ์ดข้ามคอลัมน์เพื่อเปลี่ยนสถานะ" : "คลิกการ์ดเพื่อดูรายละเอียด"}</span>
          </div>
          <div className="data-records-scroll">
            <div className="special-view-body">

      {error && <ViewNotice status="error">{error}</ViewNotice>}
      {notice && <ViewNotice status="success">{notice}</ViewNotice>}

      {!kanbanCol ? (
        <div className="empty-state">
          <h2>ยังไม่ได้เลือกคอลัมน์แบ่งสถานะ</h2>
          <p>ไปที่หน้า View → แท็บการแสดงผล แล้วเลือกคอลัมน์สถานะสำหรับ Kanban</p>
        </div>
      ) : (
        <div className="kanban-board" role="region" aria-label="คอลัมน์สถานะ Kanban">
          {lanes.map((lane) => {
            const laneSum = sumCol
              ? lane.rows.reduce((acc, r) => acc + (Number(r[sumCol.name]) || 0), 0)
              : null;
            const isOver = dragOverLane === lane.key && dragRowId !== null;
            return (
              <div
                key={lane.key}
                className={`kanban-lane ${isOver ? "is-drag-over" : ""}`}
                onDragOver={(e) => {
                  if (!canDrag) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverLane !== lane.key) setDragOverLane(lane.key);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOverLane((prev) => (prev === lane.key ? "" : prev));
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverLane("");
                  const idNum = Number(e.dataTransfer.getData("text/plain") || dragRowId);
                  setDragRowId(null);
                  if (Number.isSafeInteger(idNum) && idNum > 0) {
                    void moveCardToLane(idNum, lane.value, lane.label);
                  }
                }}
              >
                <header className="kanban-lane-header">
                  <div className="kanban-lane-title-row">
                    <h3>{lane.label}</h3>
                    <span className="badge kanban-lane-count">{lane.rows.length}</span>
                  </div>
                  <div className="kanban-lane-sub">
                    {laneSum !== null && sumCol && (
                      <small>
                        {sumCol.label}: <strong>{laneSum.toLocaleString()}</strong>
                      </small>
                    )}
                    {rights.create && (
                      <button
                        type="button"
                        className="kanban-lane-add"
                        title={`เพิ่มรายการใน "${lane.label}"`}
                        onClick={() => addInLane(lane.value)}
                      >
                        <Icon name="plus" width="13" height="13" />
                      </button>
                    )}
                  </div>
                </header>

                <div className="kanban-lane-body">
                  {lane.rows.length === 0 ? (
                    <div className="kanban-lane-empty">ไม่มีรายการ</div>
                  ) : (
                    lane.rows.map((row) => {
                      const hl = rowHighlightFor(row, d.data_styles, exprOptions);
                      const cardStyle: CSSProperties | undefined =
                        hl.background || hl.accent
                          ? {
                              ...(hl.background ? { background: hl.background } : {}),
                              ...(hl.accent ? { boxShadow: `inset 4px 0 0 ${hl.accent}` } : {}),
                            }
                          : undefined;
                      const rowDraggable = canDrag && row.__permissions?.update !== false && movingId !== Number(row.id);

                      return (
                        <article
                          key={row.id}
                          draggable={rowDraggable}
                          style={cardStyle}
                          className={`kanban-card kanban-card-style-${d.kanban_card_style || "card"} ${dragRowId === Number(row.id) ? "is-dragging" : ""} ${movingId === Number(row.id) ? "is-moving" : ""}`}
                          onDragStart={(e) => {
                            if (!rowDraggable) return;
                            setDragRowId(Number(row.id));
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", String(row.id));
                          }}
                          onDragEnd={() => {
                            setDragRowId(null);
                            setDragOverLane("");
                          }}
                          onClick={() => onOpenReference?.(table, Number(row.id), "detail", runtimeView)}
                        >
                          {imageCol && row[imageCol.name] && (
                            <img className="kanban-card-image" src={String(row[imageCol.name])} alt="" loading="lazy" />
                          )}
                          <div className="kanban-card-title">
                            {titleCol ? renderFieldVal(titleCol, row) : String(row.__label ?? `#${row.id}`)}
                          </div>
                          {subtitleCol && row[subtitleCol.name] != null && String(row[subtitleCol.name]) !== "" && (
                            <div className="kanban-card-sub">{renderFieldVal(subtitleCol, row)}</div>
                          )}
                          {extraCols.length > 0 && (
                            <div className="kanban-card-fields">
                              {extraCols.map((c) => {
                                const val = row[c.name];
                                if (val == null || val === "") return null;
                                return (
                                  <div key={c.name} className="kanban-card-field">
                                    {d.kanban_show_labels !== false && <span className="kanban-field-label">{c.label}</span>}
                                    <span className="kanban-field-value">{renderFieldVal(c, row)}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
            </div>
          </div>
          <div className="data-pagination">
            <label>
              <span>ต่อหน้า</span>{" "}
              <SearchSelect
                aria-label="รายการต่อหน้า"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                {[10, 25, 50, 100].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </SearchSelect>
            </label>
            <span role="status" title={`หน้า ${page} / ${pages} · ทั้งหมด ${total} รายการ`}>
              หน้า {page} / {pages}
              <span className="pagination-total"> · {total} รายการ</span>
            </span>
            <div className="row">
              <button
                type="button"
                disabled={loading || page <= 1}
                aria-label="หน้าก่อนหน้า"
                title="หน้าก่อนหน้า"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <Icon name="chevron" width="16" height="16" style={{ transform: "rotate(180deg)" }} />
              </button>
              <button
                type="button"
                disabled={loading || page >= pages}
                aria-label="หน้าถัดไป"
                title="หน้าถัดไป"
                onClick={() => setPage((p) => Math.min(pages, p + 1))}
              >
                <Icon name="chevron" width="16" height="16" />
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
