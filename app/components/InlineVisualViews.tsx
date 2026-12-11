"use client";
import { useState, type CSSProperties, type ReactNode } from "react";
import type { Column } from "@/lib/columns";
import type { ViewDisplay } from "@/lib/view-display";
import type { AppView } from "@/lib/views";
import type { ListItem } from "./PagedList";
import PreviewImage from "./PreviewImage";
import ChartView from "./ChartView";
import MapView from "./MapView";
import Icon from "./Icon";

const DAY_MS = 86400000;

export type InlineVisualProps = {
  view: AppView;
  d: Required<ViewDisplay>;
  rows: ListItem[];
  cols: Column[];
  sourceCols: Column[];
  text: (c: Column, row: ListItem) => string;
  open: (row: ListItem, kind?: "detail" | "form") => void;
  buttons: (row: ListItem) => ReactNode;
  canEdit: boolean;
  isDraft: boolean;
  onKanbanMove?: (row: ListItem, laneCol: string, nextLane: string) => Promise<void>;
};

function toDataRows(rows: ListItem[]) {
  return rows.map((r) => ({
    id: r.id,
    ...(r.values || {}),
    __label: r.label,
    __image: r.image,
  }));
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

export default function InlineVisualViews({
  view,
  d,
  rows,
  cols,
  sourceCols,
  text,
  open,
  canEdit,
  isDraft,
  onKanbanMove,
}: InlineVisualProps) {
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [overLane, setOverLane] = useState<string | null>(null);

  const openByDataRow = (dr: Record<string, any>) => {
    const hit = rows.find((r) => r.id === Number(dr.id));
    if (hit) open(hit);
  };

  if (view.kind === "gallery") {
    const imgCol =
      sourceCols.find((c) => c.name === d.gallery_image) ||
      sourceCols.find((c) => c.type === "image");
    const titleCol = sourceCols.find((c) => c.name === d.gallery_title);
    const subCol = sourceCols.find((c) => c.name === d.gallery_subtitle);
    const badgeCol = sourceCols.find((c) => c.name === d.gallery_badge);
    const aspect = (d.gallery_aspect || "4:3").replace(":", " / ");
    return (
      <div
        className="gallery-grid inline-visual-spacing"
        style={{ "--gallery-cols": String(d.gallery_columns || 4), "--gallery-aspect": aspect } as CSSProperties}
      >
        {rows.map((row) => {
          const imgVal = imgCol ? row.values?.[imgCol.name] : row.image;
          const imgSrc = typeof imgVal === "string" && imgVal.trim() ? imgVal : "";
          const title = titleCol ? text(titleCol, row) : row.label;
          const sub = subCol ? text(subCol, row) : "";
          const badge = badgeCol ? text(badgeCol, row) : "";
          return (
            <article key={isDraft ? row.key : row.id} className="gallery-card">
              <div className="gallery-thumb" onClick={() => open(row)}>
                {imgSrc ? (
                  <PreviewImage src={imgSrc} alt={title} loading="lazy" />
                ) : (
                  <span className="gallery-placeholder">
                    <Icon name="image" width="28" height="28" />
                  </span>
                )}
                {badge && badge !== "—" && (
                  <span className="gallery-badge-overlay">{badge}</span>
                )}
              </div>
              <div className="gallery-caption" onClick={() => open(row)}>
                <strong>{title}</strong>
                {sub && sub !== "—" && <small>{sub}</small>}
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  if (view.kind === "chart") {
    const dataRows = toDataRows(rows);
    const fallbackCat = d.chart_category || cols[0]?.name || sourceCols[0]?.name || "";
    const chartD: Required<ViewDisplay> = {
      ...d,
      chart_category: fallbackCat,
      chart_height: Math.min(d.chart_height || 300, 340),
    };
    return (
      <div className="inline-visual-box inline-chart-box">
        <ChartView rows={dataRows} d={chartD} onOpen={openByDataRow} />
      </div>
    );
  }

  if (view.kind === "map") {
    const dataRows = toDataRows(rows);
    const mapD: Required<ViewDisplay> = {
      ...d,
      map_height: Math.min(d.map_height || 300, 320),
      map_scroll_zoom: false,
    };
    return (
      <div className="inline-visual-box inline-map-box">
        <MapView rows={dataRows} d={mapD} onOpen={openByDataRow} />
      </div>
    );
  }

  if (view.kind === "kanban") {
    const laneCol =
      sourceCols.find((c) => c.name === d.kanban_column) ||
      sourceCols.find((c) => !c.is_virtual && ["enum", "text", "yesno", "ref"].includes(c.type));
    const titleCol = sourceCols.find((c) => c.name === d.kanban_title);
    const subCol = sourceCols.find((c) => c.name === d.kanban_subtitle);
    const imgCol = sourceCols.find((c) => c.name === d.kanban_image);
    const sumCol = sourceCols.find((c) => c.name === d.kanban_sum_column);

    const configuredLanes = (d.kanban_lanes || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const enumLanes =
      !configuredLanes.length && laneCol?.options
        ? laneCol.options
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    const laneOrder = configuredLanes.length ? configuredLanes : enumLanes;
    const grouped = new Map<string, ListItem[]>();
    if (d.kanban_show_empty_lanes !== false) {
      for (const l of laneOrder) grouped.set(l, []);
    }
    for (const row of rows) {
      const raw = laneCol ? text(laneCol, row) : "ทั้งหมด";
      const laneKey = raw && raw !== "—" ? raw : "ไม่ระบุ";
      if (!grouped.has(laneKey)) grouped.set(laneKey, []);
      grouped.get(laneKey)!.push(row);
    }
    const extraCols = cols.filter(
      (c) =>
        c.name !== laneCol?.name &&
        c.name !== titleCol?.name &&
        c.name !== subCol?.name &&
        c.name !== imgCol?.name &&
        c.name !== view.inline_ref
    ).slice(0, 3);
    const allowDrag = Boolean(
      d.kanban_allow_drag && !isDraft && canEdit && laneCol && !laneCol.is_virtual && onKanbanMove
    );

    return (
      <div className="kanban-board inline-visual-spacing" role="region" aria-label="คอลัมน์สถานะ Kanban">
        {Array.from(grouped.entries()).map(([lane, items]) => {
          const sumVal = sumCol
            ? items.reduce((acc, r) => acc + (Number(r.values?.[sumCol.name]) || 0), 0)
            : null;
          return (
            <section
              key={lane}
              className={`kanban-lane ${overLane === lane ? "is-drag-over" : ""}`}
              onDragOver={
                allowDrag
                  ? (e) => {
                      e.preventDefault();
                      if (overLane !== lane) setOverLane(lane);
                    }
                  : undefined
              }
              onDragLeave={allowDrag ? () => setOverLane(null) : undefined}
              onDrop={
                allowDrag
                  ? async (e) => {
                      e.preventDefault();
                      setOverLane(null);
                      const id = Number(e.dataTransfer.getData("text/plain")) || draggingId;
                      setDraggingId(null);
                      const target = rows.find((r) => r.id === id);
                      if (target && laneCol && onKanbanMove) {
                        await onKanbanMove(target, laneCol.name, lane === "ไม่ระบุ" ? "" : lane);
                      }
                    }
                  : undefined
              }
            >
              <header className="kanban-lane-header">
                <div className="kanban-lane-title-row">
                  <h3>{lane}</h3>
                  <span className="badge kanban-lane-count">{items.length}</span>
                </div>
                {sumCol && sumVal !== null && (
                  <div className="kanban-lane-sub">
                    รวม {sumCol.label}: <strong>{sumVal.toLocaleString("th-TH", { maximumFractionDigits: 2 })}</strong>
                  </div>
                )}
              </header>
              <div className="kanban-lane-body">
                {items.length === 0 ? (
                  <div className="kanban-lane-empty">ไม่มีรายการ</div>
                ) : (
                  items.map((row) => {
                    const imgSrc =
                      imgCol && typeof row.values?.[imgCol.name] === "string"
                        ? row.values[imgCol.name]
                        : "";
                    return (
                      <article
                        key={isDraft ? row.key : row.id}
                        draggable={allowDrag}
                        onDragStart={
                          allowDrag
                            ? (e) => {
                                setDraggingId(row.id);
                                e.dataTransfer.setData("text/plain", String(row.id));
                              }
                            : undefined
                        }
                        onDragEnd={() => {
                          setDraggingId(null);
                          setOverLane(null);
                        }}
                        className={`kanban-card kanban-card-style-${d.kanban_card_style || "card"} ${draggingId === row.id ? "is-dragging" : ""}`}
                        onClick={() => open(row)}
                      >
                        {imgSrc && (
                          <img className="kanban-card-image" src={imgSrc} alt="" loading="lazy" />
                        )}
                        <div className="kanban-card-title">
                          {titleCol ? text(titleCol, row) : row.label}
                        </div>
                        {subCol && (
                          <div className="kanban-card-sub">{text(subCol, row)}</div>
                        )}
                        {extraCols.length > 0 && (
                          <div className="kanban-card-fields">
                            {extraCols.map((c) => (
                              <div key={c.name} className="kanban-card-field">
                                {d.kanban_show_labels !== false && (
                                  <span className="kanban-field-label">{c.label}</span>
                                )}
                                <span className="kanban-field-value">{text(c, row)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </section>
          );
        })}
      </div>
    );
  }

  if (view.kind === "pivot") {
    const rowCol = sourceCols.find((c) => c.name === d.pivot_row) || cols[0] || sourceCols[0];
    const colCol = sourceCols.find((c) => c.name === d.pivot_col);
    const valCol = sourceCols.find((c) => c.name === d.pivot_value);
    const agg = d.pivot_aggregate || "count";

    const rowKeys: string[] = [];
    const colKeys: string[] = [];
    const cells = new Map<string, number[]>();

    for (const row of rows) {
      const rk = rowCol ? text(rowCol, row) || "ไม่ระบุ" : "ทั้งหมด";
      const ck = colCol ? text(colCol, row) || "ไม่ระบุ" : "รวม";
      if (!rowKeys.includes(rk)) rowKeys.push(rk);
      if (!colKeys.includes(ck)) colKeys.push(ck);
      const cellKey = `${rk}\0${ck}`;
      if (!cells.has(cellKey)) cells.set(cellKey, []);
      const num = valCol ? Number(row.values?.[valCol.name]) : 1;
      cells.get(cellKey)!.push(Number.isFinite(num) ? num : 0);
    }

    const calc = (nums?: number[]) => {
      if (!nums || !nums.length) return 0;
      if (agg === "count") return nums.length;
      const sum = nums.reduce((a, b) => a + b, 0);
      return agg === "avg" ? sum / nums.length : sum;
    };
    const fmt = (n: number) =>
      n.toLocaleString("th-TH", { maximumFractionDigits: agg === "count" ? 0 : 2 });

    let maxCell = 0;
    const cellVals = new Map<string, number>();
    for (const rk of rowKeys) {
      for (const ck of colKeys) {
        const v = calc(cells.get(`${rk}\0${ck}`));
        cellVals.set(`${rk}\0${ck}`, v);
        if (v > maxCell) maxCell = v;
      }
    }
    const allNums = rowKeys.flatMap((rk) => colKeys.flatMap((ck) => cells.get(`${rk}\0${ck}`) || []));

    return (
      <div className="scroll pivot-table-wrap inline-visual-spacing">
        <table className="pivot-table">
          <thead>
            <tr>
              <th>{rowCol?.label || "กลุ่ม"}</th>
              {colKeys.map((ck) => (
                <th key={ck} className="pivot-num">{ck}</th>
              ))}
              {colKeys.length > 1 && <th className="pivot-num pivot-total-col">รวม</th>}
            </tr>
          </thead>
          <tbody>
            {rowKeys.map((rk) => {
              const allRowNums = colKeys.flatMap((ck) => cells.get(`${rk}\0${ck}`) || []);
              return (
                <tr key={rk}>
                  <th scope="row">{rk}</th>
                  {colKeys.map((ck) => {
                    const v = cellVals.get(`${rk}\0${ck}`) ?? 0;
                    const alpha = maxCell > 0 && v > 0 ? Math.min(0.22, (v / maxCell) * 0.22) : 0;
                    return (
                      <td
                        key={ck}
                        className="pivot-num"
                        style={alpha > 0 ? { background: `color-mix(in srgb, var(--accent, #2563eb) ${Math.round(alpha * 100)}%, transparent)` } : undefined}
                      >
                        {v === 0 ? <span style={{ color: "var(--mute)" }}>—</span> : fmt(v)}
                      </td>
                    );
                  })}
                  {colKeys.length > 1 && (
                    <td className="pivot-num pivot-total-col">
                      <strong>{fmt(calc(allRowNums))}</strong>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">รวมทั้งหมด</th>
              {colKeys.map((ck) => {
                const colNums = rowKeys.flatMap((rk) => cells.get(`${rk}\0${ck}`) || []);
                return (
                  <td key={ck} className="pivot-num">
                    <strong>{fmt(calc(colNums))}</strong>
                  </td>
                );
              })}
              {colKeys.length > 1 && (
                <td className="pivot-num pivot-total-col">
                  <strong>{fmt(calc(allNums))}</strong>
                </td>
              )}
            </tr>
          </tfoot>
        </table>
      </div>
    );
  }

  if (view.kind === "timeline") {
    const startCol =
      sourceCols.find((c) => c.name === d.timeline_start) ||
      sourceCols.find((c) => ["date", "datetime"].includes(c.type));
    const endCol = sourceCols.find((c) => c.name === d.timeline_end);
    const titleCol = sourceCols.find((c) => c.name === d.timeline_title);
    const groupCol = sourceCols.find((c) => c.name === d.timeline_group);

    const parsed = rows
      .map((row) => {
        const sMs = startCol ? parseDateMs(row.values?.[startCol.name]) : null;
        if (sMs === null) return null;
        const rawEnd = endCol ? parseDateMs(row.values?.[endCol.name]) : null;
        const eMs = rawEnd !== null && rawEnd >= sMs ? rawEnd + DAY_MS : sMs + DAY_MS;
        const title = titleCol ? text(titleCol, row) : row.label;
        const laneKey = groupCol ? text(groupCol, row) || "ไม่ระบุ" : String(row.id);
        const laneLabel = groupCol ? laneKey : title;
        return { row, title, start: sMs, end: eMs, laneKey, laneLabel };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (!parsed.length) {
      return <p className="hint inline-visual-spacing">ไม่พบรายการที่มีข้อมูลวันที่</p>;
    }

    const winStart = Math.min(...parsed.map((p) => p.start));
    const winEnd = Math.max(...parsed.map((p) => p.end), winStart + 7 * DAY_MS);
    const spanMs = Math.max(winEnd - winStart, DAY_MS);

    const tickCount = 5;
    const ticks = Array.from({ length: tickCount }, (_, i) => {
      const ms = winStart + Math.round((spanMs * i) / (tickCount - 1));
      return {
        ms,
        leftPct: (i / (tickCount - 1)) * 100,
        label: new Date(ms).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" }),
      };
    });

    const laneMap = new Map<string, { key: string; label: string; items: typeof parsed }>();
    for (const it of parsed) {
      if (!laneMap.has(it.laneKey)) laneMap.set(it.laneKey, { key: it.laneKey, label: it.laneLabel, items: [] });
      laneMap.get(it.laneKey)!.items.push(it);
    }
    const lanes = Array.from(laneMap.values());

    const now = new Date();
    const todayMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const todayPct = todayMs >= winStart && todayMs <= winEnd ? ((todayMs - winStart) / spanMs) * 100 : null;

    return (
      <div className="timeline-grid-wrap inline-visual-spacing">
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
                  const leftPct = ((it.start - winStart) / spanMs) * 100;
                  const widthPct = Math.max(4, ((it.end - it.start) / spanMs) * 100);
                  const sLbl = new Date(it.start).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
                  const eLbl = new Date(it.end - DAY_MS).toLocaleDateString("th-TH", { day: "numeric", month: "short", timeZone: "UTC" });
                  return (
                    <button
                      key={isDraft ? it.row.key : it.row.id}
                      type="button"
                      className="timeline-bar"
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={`${it.title} (${sLbl}${eLbl !== sLbl ? " – " + eLbl : ""})`}
                      onClick={() => open(it.row)}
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
    );
  }

  return null;
}
