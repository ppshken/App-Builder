"use client";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { Column } from "@/lib/columns";
import { displaySettings } from "@/lib/view-display";
import type { AppView } from "@/lib/views";
import { useAuth } from "./AuthProvider";
import { useAppSettings } from "./AppSettingsProvider";
import AppLoading from "./AppLoading";
import DecoratedValue from "./DecoratedValue";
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

async function safeJson(r: Response) {
  const txt = await r.text();
  if (!txt) return {};
  try { return JSON.parse(txt); } catch { return { error: `HTTP ${r.status}` }; }
}

export default function RuntimeGallery({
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
  const { application, expressionUser } = useAuth();
  const { settings } = useAppSettings();
  const realtimeRevision = useRealtimeRevision(table, realtimeActive);
  const requestedRelated = runtimeView?.position === "inline" ? (initialValues?.__related_scope as { owner?: string; id?: number; column?: string } | undefined) : undefined;
  const relatedScope = requestedRelated && typeof requestedRelated.owner === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.owner) && typeof requestedRelated.column === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(requestedRelated.column) && Number.isSafeInteger(requestedRelated.id) && requestedRelated.id! > 0 ? requestedRelated : undefined;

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
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const d = useMemo(
    () => displaySettings(runtimeView?.display, settings.display_defaults.gallery),
    [runtimeView?.display, settings.display_defaults.gallery]
  );

  const exprOptions = useMemo(
    () => ({ ...expressionUser, userEmail: previewEmail }),
    [previewEmail, expressionUser]
  );

  useEffect(() => {
    if (!table) return;
    let active = true;
    const controller = new AbortController();
    const hdrs: Record<string, string> = { "x-nocode-app": application, "x-nocode-route-app": application };
    const p = new URLSearchParams({ page: "1", page_size: "250" });
    if (runtimeView?.slice_name) p.set("slice", runtimeView.slice_name);
    if (runtimeView?.sort_column) {
      p.set("sort", runtimeView.sort_column);
      p.set("dir", runtimeView.sort_dir || "desc");
    }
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
        if (!r.ok) throw new Error(j.error || "โหลดข้อมูลแกลเลอรีไม่สำเร็จ");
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
  }, [table, runtimeView?.slice_name, runtimeView?.sort_column, runtimeView?.sort_dir, relatedScope?.column, relatedScope?.id, previewEmail, application, dataRevision, realtimeRevision]);

  const imageCol = useMemo(() => {
    if (!meta) return undefined;
    if (d.gallery_image) return meta.columns.find((c) => c.name === d.gallery_image);
    return meta.columns.find((c) => c.type === "image");
  }, [meta, d.gallery_image]);

  const titleCol = useMemo(() => {
    if (!meta) return undefined;
    if (d.gallery_title) return meta.columns.find((c) => c.name === d.gallery_title);
    return meta.columns.find((c) => c.is_label && c.type !== "image") || meta.columns[0];
  }, [meta, d.gallery_title]);

  const subtitleCol = useMemo(() => {
    if (!meta || !d.gallery_subtitle) return undefined;
    return meta.columns.find((c) => c.name === d.gallery_subtitle);
  }, [meta, d.gallery_subtitle]);

  const badgeCol = useMemo(() => {
    if (!meta || !d.gallery_badge) return undefined;
    return meta.columns.find((c) => c.name === d.gallery_badge);
  }, [meta, d.gallery_badge]);

  const term = (dashboardSearch ?? search).trim().toLocaleLowerCase();
  const filteredRows = useMemo(() => {
    let list = effectiveFilters?.length ? rows.filter((row) => matchesDashboardFilters(row, effectiveFilters)) : rows;
    if (!term) return list;
    return list.filter((row) =>
      Object.entries(row).some(([k, v]) => !k.startsWith("__") && v != null && String(v).toLocaleLowerCase().includes(term))
    );
  }, [rows, term, effectiveFilters]);

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxIdx(null);
      else if (e.key === "ArrowLeft") setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i));
      else if (e.key === "ArrowRight") setLightboxIdx((i) => (i !== null && i < filteredRows.length - 1 ? i + 1 : i));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIdx, filteredRows.length]);

  const aspectMap: Record<string, string> = { "1:1": "1 / 1", "4:3": "4 / 3", "16:9": "16 / 9" };
  const imgUrlOf = (row: Record<string, any>) => {
    const raw = imageCol ? row[imageCol.name] : row.__image;
    return typeof raw === "string" && raw.trim() ? raw.trim() : "";
  };
  const textOf = (col: Column | undefined, row: Record<string, any>) => {
    if (!col) return "";
    const v = row[`${col.name}__label`] ?? row[col.name];
    return v == null || v === "" ? "" : Array.isArray(v) ? v.join(", ") : String(v);
  };

  if (loading && !meta) return <AppLoading />;
  const activeItem = lightboxIdx !== null ? filteredRows[lightboxIdx] : null;

  return (
    <div className="runtime-content runtime-kind-gallery">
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
        <section className="panel data-panel" aria-label={runtimeView?.label || "แกลเลอรีรูปภาพ"}>
          <div className="runtime-search-controls">
            {dashboardSearch === undefined && (
              <div className="data-toolbar">
                <div className="search-box">
                  <Icon name="search" />
                  <input aria-label="ค้นหาข้อมูล" placeholder="ค้นหาข้อมูล…" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
              </div>
            )}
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
            <span>{filteredRows.length} รายการ</span>
            <span>คลิกที่ภาพเพื่อขยายดูเต็มจอ</span>
          </div>
          <div className="data-records-scroll">
            <div className="special-view-body">

      {error && <ViewNotice status="error">{error}</ViewNotice>}

      {filteredRows.length === 0 ? (
        <div className="empty-state">
          <span className="empty-icon"><Icon name="image" width="30" height="30" /></span>
          <h2>{term ? "ไม่พบรายการที่ตรงเงื่อนไข" : "ยังไม่มีรูปภาพในแกลเลอรี"}</h2>
        </div>
      ) : (
        <div
          className="gallery-grid"
          style={{ "--gallery-cols": d.gallery_columns || 4, "--gallery-aspect": aspectMap[d.gallery_aspect || "4:3"] || "4 / 3" } as CSSProperties}
        >
          {filteredRows.map((row, idx) => {
            const src = imgUrlOf(row);
            const title = (titleCol ? textOf(titleCol, row) : "") || String(row.__label ?? `#${row.id}`);
            const sub = textOf(subtitleCol, row);
            const badgeText = textOf(badgeCol, row);
            return (
              <article key={row.id} className="gallery-card">
                <button type="button" className="gallery-thumb" onClick={() => setLightboxIdx(idx)} aria-label={`ดูภาพ ${title}`}>
                  {src ? (
                    <img src={src} alt={title} loading="lazy" />
                  ) : (
                    <span className="gallery-placeholder">
                      <Icon name="image" width="28" height="28" />
                      <small>ไม่มีรูปภาพ</small>
                    </span>
                  )}
                  {badgeCol && badgeText && (
                    <span className="gallery-badge-overlay">
                      <DecoratedValue column={badgeCol.name} row={row} config={d.data_styles?.[badgeCol.name]} options={exprOptions}>
                        {badgeText}
                      </DecoratedValue>
                    </span>
                  )}
                </button>
                <div className="gallery-caption" onClick={() => onOpenReference?.(table, Number(row.id), "detail", runtimeView)}>
                  <strong title={title}>{title}</strong>
                  {sub && <small title={sub}>{sub}</small>}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {activeItem && lightboxIdx !== null && (
        <div className="gallery-lightbox" role="dialog" aria-modal="true" aria-label="ดูภาพขนาดเต็ม" onClick={() => setLightboxIdx(null)}>
          <div className="gallery-lightbox-box" onClick={(e) => e.stopPropagation()}>
            <header className="gallery-lightbox-head">
              <div>
                <strong>{(titleCol ? textOf(titleCol, activeItem) : "") || String(activeItem.__label ?? `#${activeItem.id}`)}</strong>
                {subtitleCol && textOf(subtitleCol, activeItem) && <small>{textOf(subtitleCol, activeItem)}</small>}
              </div>
              <div className="gallery-lightbox-actions">
                <span className="hint">{lightboxIdx + 1} / {filteredRows.length}</span>
                {onOpenReference && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const id = Number(activeItem.id);
                      setLightboxIdx(null);
                      onOpenReference(table, id, "detail", runtimeView);
                    }}
                  >
                    เปิดรายละเอียด
                  </button>
                )}
                <button type="button" className="icon-button" aria-label="ปิด" onClick={() => setLightboxIdx(null)}>
                  <Icon name="close" width="18" height="18" />
                </button>
              </div>
            </header>
            <div className="gallery-lightbox-stage">
              <button
                type="button"
                className="gallery-nav-btn prev"
                disabled={lightboxIdx <= 0}
                aria-label="ภาพก่อนหน้า"
                onClick={() => setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
              >
                ‹
              </button>
              {imgUrlOf(activeItem) ? (
                <img src={imgUrlOf(activeItem)} alt="" />
              ) : (
                <div className="gallery-placeholder" style={{ minHeight: 240 }}>
                  <Icon name="image" width="40" height="40" />
                  <small>รายการนี้ไม่มีรูปภาพ</small>
                </div>
              )}
              <button
                type="button"
                className="gallery-nav-btn next"
                disabled={lightboxIdx >= filteredRows.length - 1}
                aria-label="ภาพถัดไป"
                onClick={() => setLightboxIdx((i) => (i !== null && i < filteredRows.length - 1 ? i + 1 : i))}
              >
                ›
              </button>
            </div>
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
