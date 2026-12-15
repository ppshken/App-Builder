"use client";
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from "react";
import { chartGroups, chartSeriesGroups, chartSourceRows, rowLabel, type DataRow } from "@/lib/special-view-data";
import type { ViewDisplay } from "@/lib/view-display";
import type { Column } from "@/lib/columns";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import { buildChartBucketFilter } from "@/lib/dashboard-seed-filters";
import { runtimeJSON } from "@/lib/runtime-cache";
import { dateLabel, dateTimeLabel } from "@/lib/datetime";
import { appResourceUrl } from "@/lib/pwa";
import { useAuth } from "./AuthProvider";
import EditorDialog from "./EditorDialog";
import Icon from "./Icon";
import RecordLabel from "./RecordLabel";
import "./chart-view.css";

const PALETTES: Record<string, string[]> = {
  vibrant: ["#3b82f6", "#10b981", "#8b5cf6", "#f59e0b", "#ef4444", "#06b6d4", "#ec4899", "#6366f1", "#14b8a6", "#f97316"],
  ocean: ["#0284c7", "#0ea5e9", "#06b6d4", "#0891b2", "#2563eb", "#1d4ed8", "#38bdf8", "#0369a1", "#14b8a6", "#3b82f6"],
  sunset: ["#f97316", "#ec4899", "#f43f5e", "#a855f7", "#fb923c", "#e11d48", "#d946ef", "#f59e0b", "#c026d3", "#fb7185"],
  forest: ["#15803d", "#10b981", "#059669", "#65a30d", "#0d9488", "#16a34a", "#22c55e", "#047857", "#84cc16", "#14b8a6"],
  pastel: ["#60a5fa", "#34d399", "#a78bfa", "#fbbf24", "#f87171", "#22d3ee", "#f472b6", "#818cf8", "#2dd4bf", "#fb923c"],
  theme: ["var(--accent)", "#10b981", "#6366f1", "#f59e0b", "#06b6d4", "#ec4899", "#8b5cf6", "#14b8a6"],
  monochrome: ["#1d4ed8", "#2563eb", "#3b82f6", "#60a5fa", "#93c5fd", "#1e40af", "#38bdf8", "#0284c7"],
};

type TooltipState = {
  x: number;
  y: number;
  title: string;
  value: string;
  percent?: string;
  count?: number;
  series?: string;
  color: string;
};

function formatChartNumber(n: number, d: Required<ViewDisplay>): string {
  const fmt = d.chart_number_format || "standard";
  let core: string;
  if (fmt === "compact") {
    core = new Intl.NumberFormat("th-TH", { notation: "compact", maximumFractionDigits: 1 }).format(n);
  } else if (fmt === "currency") {
    core = "฿" + n.toLocaleString("th-TH", { maximumFractionDigits: 2 });
  } else if (fmt === "percent") {
    core = n.toLocaleString("th-TH", { maximumFractionDigits: 1 }) + "%";
  } else {
    core = n.toLocaleString("th-TH", { maximumFractionDigits: 2 });
  }
  return `${d.chart_value_prefix || ""}${core}${d.chart_value_suffix || ""}`;
}

function niceTicks(minVal: number, maxVal: number, count = 4): number[] {
  const lo = Math.min(0, minVal);
  const hi = Math.max(0, maxVal);
  const span = hi - lo || 1;
  const rawStep = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceStep = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.floor(lo / niceStep) * niceStep;
  const end = Math.ceil(hi / niceStep) * niceStep;
  const ticks: number[] = [];
  for (let v = start; v <= end + niceStep * 0.001; v += niceStep) {
    ticks.push(Math.round(v * 1e6) / 1e6);
    if (ticks.length > 10) break;
  }
  return ticks;
}

function buildLinePath(pts: { x: number; y: number }[], curve: string): string {
  if (!pts.length) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  if (curve === "step") {
    return pts.map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `H ${p.x} V ${p.y}`)).join(" ");
  }
  if (curve === "linear") {
    return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  }
  // Smooth Catmull-Rom to cubic Bezier
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

function polarToXY(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const sweep = endAngle - startAngle;
  if (sweep >= 359.99) {
    const p1 = polarToXY(cx, cy, r, 0);
    const p2 = polarToXY(cx, cy, r, 180);
    return `M ${cx} ${cy} L ${p1.x} ${p1.y} A ${r} ${r} 0 1 1 ${p2.x} ${p2.y} A ${r} ${r} 0 1 1 ${p1.x} ${p1.y} Z`;
  }
  const s = polarToXY(cx, cy, r, startAngle);
  const e = polarToXY(cx, cy, r, endAngle);
  const large = sweep > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y} Z`;
}

export default function ChartView({
  rows,
  d,
  table,
  slice,
  previewEmail,
  onOpen,
  exportRef,
  hideExportButton,
  onCrossFilter,
  onNavigateToView,
}: {
  rows: DataRow[];
  d: Required<ViewDisplay>;
  table?: string;
  slice?: string;
  previewEmail?: string;
  onOpen: (r: DataRow) => void;
  exportRef?: MutableRefObject<(() => void) | null>;
  hideExportButton?: boolean;
  onCrossFilter?: (group: { label: string; value: string }) => void;
  onNavigateToView?: (groupFilter: DashboardAppliedFilter | null) => void;
}) {
  const uid = useId().replace(/:/g, "");
  const { application } = useAuth();
  const svgRef = useRef<SVGSVGElement>(null);
  const [modalCols, setModalCols] = useState<Column[]>([]);
  const [fieldUsers, setFieldUsers] = useState<{ id: number; name: string; nickname: string; username: string; avatar: string }[]>([]);

  useEffect(() => {
    if (!table) return;
    let active = true;
    runtimeJSON("/api/tables", previewEmail || "", 30000)
      .then((list) => {
        if (!active || !Array.isArray(list)) return;
        const found = (list as { name: string; columns?: Column[] }[]).find((t) => t.name === table);
        if (found && Array.isArray(found.columns)) setModalCols(found.columns);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [table, previewEmail]);

  const isUserCategory = Boolean(d.chart_category && modalCols.some((c) => c.name === d.chart_category && c.type === "user"));
  const isUserSeries = Boolean(d.chart_series && modalCols.some((c) => c.name === d.chart_series && c.type === "user"));

  useEffect(() => {
    if (!isUserCategory && !isUserSeries) return;
    let active = true;
    runtimeJSON("/api/field-users", previewEmail || "", 30000)
      .then((list) => {
        if (active && Array.isArray(list)) setFieldUsers(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isUserCategory, isUserSeries, previewEmail]);

  const userMode = d.chart_user_display || "avatar_nickname_name";
  const showUserAvatar = isUserCategory && ["avatar_nickname_name", "avatar_nickname", "avatar_name", "avatar"].includes(userMode);
  const userAvatarOnly = isUserCategory && userMode === "avatar";

  const userById = useMemo(() => {
    const map = new Map<string, { id: number; name: string; nickname: string; username: string; avatar: string }>();
    for (const u of fieldUsers) map.set(String(u.id), u);
    return map;
  }, [fieldUsers]);

  const formatUserLabel = (u: { name: string; nickname: string; id: number }) => {
    const nick = (u.nickname || "").trim();
    const full = (u.name || "").trim();
    if (userMode === "avatar_nickname" || userMode === "nickname") return nick || full || `ผู้ใช้ #${u.id}`;
    if (userMode === "avatar_name" || userMode === "name") return full || nick || `ผู้ใช้ #${u.id}`;
    return nick && full ? `${nick} · ${full}` : nick || full || `ผู้ใช้ #${u.id}`;
  };

  const displayRows = useMemo(() => {
    if ((!isUserCategory && !isUserSeries) || !userById.size) return rows;
    return rows.map((r) => {
      let next = r;
      if (isUserCategory && d.chart_category && r[d.chart_category] != null && r[d.chart_category] !== "") {
        const u = userById.get(String(r[d.chart_category]));
        if (u) {
          next = {
            ...next,
            [d.chart_category + "__label"]: formatUserLabel(u),
            [d.chart_category + "__avatar"]: u.avatar ? appResourceUrl(u.avatar, application) : "",
          };
        }
      }
      if (isUserSeries && d.chart_series && r[d.chart_series] != null && r[d.chart_series] !== "") {
        const u = userById.get(String(r[d.chart_series]));
        if (u) {
          next = {
            ...(next === r ? { ...r } : next),
            [d.chart_series + "__label"]: formatUserLabel(u),
          };
        }
      }
      return next;
    });
  }, [rows, isUserCategory, isUserSeries, userById, d.chart_category, d.chart_series, userMode, application]);

  const avatarForIds = (ids: number[], fallbackLabel: string): { avatar: string; initial: string } | null => {
    if (!showUserAvatar || !d.chart_category || !ids.length) return null;
    const first = displayRows.find((r) => r.id === ids[0]);
    const avatar = first ? String(first[d.chart_category + "__avatar"] || "") : "";
    const initial = (fallbackLabel || "?").trim().slice(0, 1).toUpperCase();
    return { avatar, initial };
  };
  const exportSvg = () => {
    const el = svgRef.current;
    if (!el) return;
    const xml = new XMLSerializer().serializeToString(el);
    const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `chart-${d.chart_type}-${Date.now()}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  useEffect(() => {
    if (!exportRef) return;
    exportRef.current = exportSvg;
    return () => {
      exportRef.current = null;
    };
  });
  const groups = useMemo(
    () => chartGroups(displayRows, d),
    [displayRows, d.chart_category, d.chart_value, d.chart_aggregate, d.chart_date_bucket, d.chart_sort, d.chart_limit, d.chart_other_bucket]
  );
  const seriesData = useMemo(
    () => (["stacked_bar", "grouped_bar"].includes(d.chart_type) && d.chart_series ? chartSeriesGroups(displayRows, d) : null),
    [displayRows, d.chart_type, d.chart_category, d.chart_series, d.chart_value, d.chart_aggregate, d.chart_date_bucket, d.chart_sort, d.chart_limit]
  );

  const [selected, setSelected] = useState<{ label: string; ids: number[]; value: number; count: number } | null>(null);
  const [shown, setShown] = useState(100);
  const [modalLayout, setModalLayout] = useState<"list" | "table" | "cards" | "compact">(d.chart_modal_layout || "list");
  const [modalSearch, setModalSearch] = useState("");
  const [modalExtraById, setModalExtraById] = useState<Record<number, DataRow> | null>(null);
  const [modalLoadingExtra, setModalLoadingExtra] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);

  useEffect(() => {
    setModalLayout(d.chart_modal_layout || "list");
  }, [d.chart_modal_layout]);

  const activeModalColNames = useMemo(() => {
    if (d.chart_modal_columns?.length) return d.chart_modal_columns;
    if (!modalCols.length) return [];
    const labelCol = modalCols.find((c) => c.is_label)?.name;
    return modalCols
      .filter((c) => c.name !== labelCol && !["image", "file", "signature", "longtext", "list"].includes(c.type))
      .slice(0, 5)
      .map((c) => c.name);
  }, [d.chart_modal_columns, modalCols]);

  useEffect(() => {
    if (!selected || !table || modalLayout === "compact" || !activeModalColNames.length) return;
    const sample = rows.find((r) => r.id === selected.ids[0]);
    const missingCols = activeModalColNames.filter((col) => !sample || !(col in sample));
    if (!missingCols.length) return;
    let active = true;
    setModalLoadingExtra(true);
    const colsParam = [...new Set(activeModalColNames)].sort().join(",");
    runtimeJSON(
      `/api/view-data/${encodeURIComponent(table)}?slice=${encodeURIComponent(slice || "")}&columns=${encodeURIComponent(colsParam)}`,
      previewEmail || "",
      15000
    )
      .then((j) => {
        if (!active || !Array.isArray(j?.rows)) return;
        const map: Record<number, DataRow> = {};
        for (const r of j.rows as DataRow[]) map[r.id] = r;
        setModalExtraById(map);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setModalLoadingExtra(false);
      });
    return () => {
      active = false;
    };
  }, [selected, table, slice, previewEmail, modalLayout, activeModalColNames.join(","), rows]);

  const palette = useMemo(() => {
    const base = PALETTES[d.chart_palette || "vibrant"] || PALETTES.vibrant;
    if (d.chart_color && /^#[0-9a-f]{6}$/i.test(d.chart_color)) {
      if (d.chart_palette === "monochrome" || d.chart_palette === "theme") {
        return [d.chart_color, ...base.slice(1)];
      }
      return [d.chart_color, ...base.filter((c) => c.toLowerCase() !== d.chart_color.toLowerCase())];
    }
    return base;
  }, [d.chart_palette, d.chart_color]);

  const colorAt = (i: number) => palette[i % palette.length];
  const singleColor = d.chart_color && /^#[0-9a-f]{6}$/i.test(d.chart_color) ? d.chart_color : palette[0];
  const fmt = (n: number) => formatChartNumber(n, d);

  const customKpis = useMemo(() => {
    const cards = d.chart_kpi_cards || [];
    if (!cards.length) return null;
    const aggNames: Record<string, string> = { count: "นับรายการ", sum: "ผลรวม", avg: "ค่าเฉลี่ย", min: "ค่าต่ำสุด", max: "ค่าสูงสุด" };
    return cards.map((card) => {
      const col = card.column || d.chart_value || "";
      let val = 0;
      let validCount = 0;
      if (card.aggregate === "count") {
        val = rows.length;
        validCount = rows.length;
      } else {
        const nums: number[] = [];
        for (const r of rows) {
          const raw = r[col];
          if (raw == null || raw === "") continue;
          const n = Number(raw);
          if (Number.isFinite(n)) nums.push(n);
        }
        validCount = nums.length;
        if (nums.length) {
          if (card.aggregate === "sum") val = nums.reduce((a, b) => a + b, 0);
          else if (card.aggregate === "avg") val = nums.reduce((a, b) => a + b, 0) / nums.length;
          else if (card.aggregate === "min") val = Math.min(...nums);
          else if (card.aggregate === "max") val = Math.max(...nums);
        }
      }
      const coreNum = val.toLocaleString("th-TH", { maximumFractionDigits: 2 });
      const formatted = card.prefix || card.suffix
        ? `${card.prefix || ""}${coreNum}${card.suffix || ""}`
        : fmt(val);
      return {
        label: card.label || aggNames[card.aggregate] || "สรุป",
        value: formatted,
        sub: `${aggNames[card.aggregate] || ""}${validCount ? ` · ${validCount.toLocaleString()} รายการ` : ""}`,
        color: card.color && /^#[0-9a-f]{6}$/i.test(card.color) ? card.color : undefined,
        colorEnd: card.color_end && /^#[0-9a-f]{6}$/i.test(card.color_end) ? card.color_end : undefined,
        style: card.style || "plain",
        accentPos: card.accent_pos || "top",
        icon: card.icon || "",
        iconImage: card.icon_image || "",
        iconPosition: card.icon_position || "left",
        valueSize: card.value_size || "md",
        align: card.align || "left",
      };
    });
  }, [d.chart_kpi_cards, d.chart_value, rows, d.chart_number_format, d.chart_value_prefix, d.chart_value_suffix]);

  if (!groups.length) return <p className="empty-state">ไม่พบข้อมูลสำหรับกราฟตามเงื่อนไขที่เลือก</p>;

  const sum = groups.reduce((a, g) => a + g.value, 0);
  const avg = sum / Math.max(1, groups.length);
  const topGroup = groups.reduce((best, g) => (g.value > best.value ? g : best), groups[0]);
  const isRadial = ["pie", "donut", "polar"].includes(d.chart_type);
  if (isRadial && (groups.some((g) => g.value < 0) || sum <= 0)) {
    return <p className="err">กราฟวงกลม/โดนัท/กลีบดอกไม้ต้องมียอดรวมมากกว่า 0 และไม่มีค่าติดลบ กรุณาเลือกกราฟแท่งหรือเส้น</p>;
  }

  const showTip = (e: React.MouseEvent, t: Omit<TooltipState, "x" | "y">) => {
    setTooltip({ ...t, x: Math.min(window.innerWidth - 250, e.clientX + 14), y: Math.max(12, e.clientY - 42) });
  };
  const hideTip = () => {
    setTooltip(null);
    setHoveredIdx(null);
  };
  const openGroup = (g: { label: string; ids: number[]; value: number; count: number }) => {
    const firstRow = g.ids.length ? rows.find((r) => r.id === g.ids[0]) : undefined;
    if (onCrossFilter && d.chart_category) {
      const rawVal = firstRow && firstRow[d.chart_category] != null ? String(firstRow[d.chart_category]) : g.label;
      onCrossFilter({ label: g.label, value: rawVal });
      return;
    }
    if (d.chart_click_mode === "view" && onNavigateToView) {
      const groupFilter = buildChartBucketFilter(d.chart_category, d.chart_date_bucket, g.label, firstRow);
      if (groupFilter) {
        onNavigateToView(groupFilter);
        return;
      }
    }
    setShown(100);
    setModalSearch("");
    setModalLayout(d.chart_modal_layout || "list");
    setSelected(g);
  };

  const H = d.chart_height || 380;
  const W = 760;
  const rad = d.chart_radius ?? 8;
  const strokeW = d.chart_stroke_width ?? 3;
  const useGrad = d.chart_gradient !== false;
  const showGrid = d.chart_grid !== false;
  const showDots = d.chart_show_dots !== false;
  const targetVal = typeof d.chart_target === "number" && Number.isFinite(d.chart_target) ? d.chart_target : null;

  const aggLabel =
    d.chart_aggregate === "count" ? "นับรายการ" :
    d.chart_aggregate === "avg" ? "ค่าเฉลี่ย" :
    d.chart_aggregate === "min" ? "ค่าต่ำสุด" :
    d.chart_aggregate === "max" ? "ค่าสูงสุด" : "ผลรวม";

  const legendItems = seriesData
    ? seriesData.seriesNames.map((name, i) => ({
        label: name,
        color: colorAt(i),
        value: seriesData.categories.reduce((s, c) => s + (c.series[name]?.value || 0), 0),
        count: seriesData.categories.reduce((s, c) => s + (c.series[name]?.count || 0), 0),
        ids: seriesData.categories.flatMap((c) => c.series[name]?.ids || []),
      }))
    : groups.map((g, i) => ({
        label: g.label,
        color: ["bar", "horizontal", "line", "area", "lollipop"].includes(d.chart_type) && d.chart_palette === "monochrome" ? singleColor : colorAt(i),
        value: g.value,
        count: g.count,
        ids: g.ids,
      }));

  // Render SVG body by chart type
  const renderChart = () => {
    // 1. TREEMAP (HTML flex tiles)
    if (d.chart_type === "treemap") {
      const posSum = groups.reduce((s, g) => s + Math.max(0.001, Math.abs(g.value)), 0);
      return (
        <div className="modern-chart-treemap" style={{ minHeight: Math.max(220, H - 20) }}>
          {groups.map((g, i) => {
            const pct = (Math.abs(g.value) / posSum) * 100;
            const c = colorAt(i);
            return (
              <button
                key={g.label}
                type="button"
                className="modern-chart-treemap-tile"
                style={{
                  flex: `${Math.max(8, Math.round(pct * 2))} 1 ${Math.max(96, Math.round(pct * 5.2))}px`,
                  background: useGrad ? `linear-gradient(135deg, ${c}, color-mix(in srgb, ${c} 72%, #0f172a))` : c,
                }}
                onMouseMove={(e) => {
                  setHoveredIdx(i);
                  showTip(e, { title: g.label, value: fmt(g.value), percent: pct.toFixed(1) + "%", count: g.count, color: c });
                }}
                onMouseLeave={hideTip}
                onClick={() => openGroup(g)}
              >
                <span title={g.label}>{g.label}</span>
                <div>
                  <strong>{fmt(g.value)}</strong>
                  {d.chart_show_percent && <small> · {pct.toFixed(1)}%</small>}
                </div>
              </button>
            );
          })}
        </div>
      );
    }

    // 2. GAUGE (Semi-circle KPI Gauge)
    if (d.chart_type === "gauge") {
      const goal = targetVal && targetVal > 0 ? targetVal : Math.max(sum, 100);
      const pct = Math.max(0, Math.min(100, (sum / goal) * 100));
      const cx = 240, cy = Math.min(H - 54, 210), r = Math.min(160, cy - 28);
      const startA = -90, endA = -90 + (pct / 100) * 180;
      const trackStart = polarToXY(cx, cy, r, -90);
      const trackEnd = polarToXY(cx, cy, r, 90);
      const valEnd = polarToXY(cx, cy, r, endA);
      const largeArc = endA - startA > 180 ? 1 : 0;
      return (
        <svg ref={svgRef} className="is-radial" role="img" aria-label="กราฟมาตรวัด KPI" viewBox={`0 0 480 ${Math.max(250, cy + 56)}`} style={{ maxHeight: H, margin: "0 auto", maxWidth: 480 }}>
          <defs>
            <linearGradient id={`gauge-${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor={colorAt(0)} />
              <stop offset="100%" stopColor={colorAt(1)} />
            </linearGradient>
          </defs>
          <path d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${trackEnd.x} ${trackEnd.y}`} fill="none" stroke="var(--line, #e2e8f0)" strokeWidth={24} strokeLinecap="round" />
          {pct > 0 && (
            <path d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 ${largeArc} 1 ${valEnd.x} ${valEnd.y}`} fill="none" stroke={useGrad ? `url(#gauge-${uid})` : singleColor} strokeWidth={24} strokeLinecap="round" />
          )}
          <text x={cx} y={cy - 28} textAnchor="middle" fill="var(--ink, #0f172a)" fontSize={34} fontWeight={700}>{fmt(sum)}</text>
          <text x={cx} y={cy - 2} textAnchor="middle" fill="var(--mute, #64748b)" fontSize={13}>
            {pct.toFixed(1)}% ของ {d.chart_target_label || "เป้าหมาย"} ({fmt(goal)})
          </text>
          <text x={trackStart.x} y={cy + 26} textAnchor="middle" fill="var(--mute)" fontSize={11}>0</text>
          <text x={trackEnd.x} y={cy + 26} textAnchor="middle" fill="var(--mute)" fontSize={11}>{fmt(goal)}</text>
        </svg>
      );
    }

    // 3. PIE / DONUT / POLAR
    if (isRadial) {
      const cx = 210, cy = H / 2, outerR = Math.min(138, H / 2 - 26);
      const maxVal = Math.max(1, ...groups.map((g) => g.value));
      let angle = 0;
      return (
        <svg ref={svgRef} className="is-radial" role="img" aria-label="กราฟวงกลม" viewBox={`0 0 420 ${H}`} style={{ height: H, maxWidth: 420, margin: "0 auto" }}>
          <defs>
            {groups.map((_, i) => (
              <linearGradient key={i} id={`rad-${uid}-${i}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={colorAt(i)} />
                <stop offset="100%" stopColor={colorAt(i)} stopOpacity={0.78} />
              </linearGradient>
            ))}
          </defs>
          {d.chart_type === "polar" && [0.25, 0.5, 0.75, 1].map((f) => (
            <circle key={f} cx={cx} cy={cy} r={outerR * f} fill="none" stroke="var(--line, #e2e8f0)" strokeDasharray="3 3" />
          ))}
          {groups.map((g, i) => {
            const pct = (g.value / sum) * 100;
            const sweep = d.chart_type === "polar" ? 360 / groups.length : (g.value / sum) * 360;
            const start = angle;
            const end = angle + sweep;
            angle = end;
            const r = d.chart_type === "polar" ? Math.max(22, (g.value / maxVal) * outerR) : outerR;
            const isHover = hoveredIdx === i;
            const mid = polarToXY(cx, cy, isHover ? 6 : 0, start + sweep / 2);
            const dx = isHover ? mid.x - cx : 0;
            const dy = isHover ? mid.y - cy : 0;
            const lblPos = polarToXY(cx, cy, d.chart_type === "donut" ? outerR * 0.76 : r * 0.65, start + sweep / 2);
            return (
              <g
                key={g.label}
                className="modern-chart-slice"
                transform={`translate(${dx},${dy})`}
                opacity={hoveredIdx !== null && !isHover ? 0.55 : 1}
                onMouseMove={(e) => {
                  setHoveredIdx(i);
                  showTip(e, { title: g.label, value: fmt(g.value), percent: pct.toFixed(1) + "%", count: g.count, color: colorAt(i) });
                }}
                onMouseLeave={hideTip}
                onClick={() => openGroup(g)}
              >
                <path d={arcPath(cx, cy, r, start, end)} fill={useGrad ? `url(#rad-${uid}-${i})` : colorAt(i)} stroke="var(--panel, #fff)" strokeWidth={2} />
                {d.chart_labels && sweep >= 24 && (
                  <text x={lblPos.x} y={lblPos.y} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize={11} fontWeight={600} style={{ pointerEvents: "none" }}>
                    {d.chart_show_percent ? `${pct.toFixed(0)}%` : fmt(g.value)}
                  </text>
                )}
              </g>
            );
          })}
          {d.chart_type === "donut" && (
            <>
              <circle cx={cx} cy={cy} r={outerR * 0.56} fill="var(--panel, #fff)" />
              <text x={cx} y={cy - 4} textAnchor="middle" fill="var(--ink, #0f172a)" fontSize={22} fontWeight={700}>{fmt(sum)}</text>
              <text x={cx} y={cy + 16} textAnchor="middle" fill="var(--mute, #64748b)" fontSize={11}>{aggLabel}</text>
            </>
          )}
        </svg>
      );
    }

    // 4. RADAR (Spider Web Chart)
    if (d.chart_type === "radar") {
      const cx = 230, cy = H / 2, outerR = Math.min(130, H / 2 - 36);
      const maxVal = Math.max(1, ...groups.map((g) => Math.abs(g.value)), targetVal ?? 0);
      const n = groups.length;
      const pts = groups.map((g, i) => polarToXY(cx, cy, (Math.max(0, g.value) / maxVal) * outerR, (360 / n) * i));
      const poly = pts.map((p) => `${p.x},${p.y}`).join(" ");
      return (
        <svg ref={svgRef} className="is-radial" role="img" aria-label="กราฟเรดาร์" viewBox={`0 0 460 ${H}`} style={{ height: H, maxWidth: 460, margin: "0 auto" }}>
          {[0.25, 0.5, 0.75, 1].map((f) => {
            const ringPts = groups.map((_, i) => polarToXY(cx, cy, outerR * f, (360 / n) * i)).map((p) => `${p.x},${p.y}`).join(" ");
            return <polygon key={f} points={ringPts} fill="none" stroke="var(--line, #e2e8f0)" strokeWidth={1} />;
          })}
          {groups.map((g, i) => {
            const end = polarToXY(cx, cy, outerR, (360 / n) * i);
            const lbl = polarToXY(cx, cy, outerR + 18, (360 / n) * i);
            return (
              <g key={g.label}>
                <line x1={cx} y1={cy} x2={end.x} y2={end.y} stroke="var(--line, #e2e8f0)" strokeWidth={1} />
                <text x={lbl.x} y={lbl.y} textAnchor={lbl.x < cx - 8 ? "end" : lbl.x > cx + 8 ? "start" : "middle"} dominantBaseline="central" fill="var(--ink, #334155)" fontSize={11}>
                  {g.label.length > 14 ? g.label.slice(0, 13) + "…" : g.label}
                </text>
              </g>
            );
          })}
          <polygon points={poly} fill={singleColor} fillOpacity={0.22} stroke={singleColor} strokeWidth={strokeW} strokeLinejoin="round" />
          {pts.map((p, i) => (
            <circle
              key={groups[i].label}
              cx={p.x}
              cy={p.y}
              r={hoveredIdx === i ? 7 : 5}
              fill={colorAt(i)}
              stroke="#fff"
              strokeWidth={2}
              className="modern-chart-dot"
              onMouseMove={(e) => {
                setHoveredIdx(i);
                showTip(e, { title: groups[i].label, value: fmt(groups[i].value), count: groups[i].count, color: colorAt(i) });
              }}
              onMouseLeave={hideTip}
              onClick={() => openGroup(groups[i])}
            />
          ))}
        </svg>
      );
    }

    // 5. FUNNEL
    if (d.chart_type === "funnel") {
      const maxVal = Math.max(1, ...groups.map((g) => Math.abs(g.value)));
      const padY = 14, rowH = Math.max(28, (H - padY * 2) / groups.length);
      const barH = Math.max(20, rowH - 6);
      const centerX = W / 2, maxW = 460;
      return (
        <svg ref={svgRef} className="is-cartesian" role="img" aria-label="กราฟกรวย" viewBox={`0 0 ${W} ${Math.max(H, padY * 2 + groups.length * rowH)}`} style={{ height: Math.max(H, padY * 2 + groups.length * rowH) }}>
          {groups.map((g, i) => {
            const topW = Math.max(60, (Math.abs(g.value) / maxVal) * maxW);
            const nextVal = groups[i + 1] ? Math.abs(groups[i + 1].value) : Math.abs(g.value) * 0.72;
            const botW = Math.max(46, (nextVal / maxVal) * maxW);
            const y0 = padY + i * rowH;
            const y1 = y0 + barH;
            const pts = `${centerX - topW / 2},${y0} ${centerX + topW / 2},${y0} ${centerX + botW / 2},${y1} ${centerX - botW / 2},${y1}`;
            const pct = (Math.abs(g.value) / maxVal) * 100;
            const c = colorAt(i);
            return (
              <g
                key={g.label}
                className="modern-chart-bar"
                opacity={hoveredIdx !== null && hoveredIdx !== i ? 0.55 : 1}
                onMouseMove={(e) => {
                  setHoveredIdx(i);
                  showTip(e, { title: g.label, value: fmt(g.value), percent: pct.toFixed(1) + "%", count: g.count, color: c });
                }}
                onMouseLeave={hideTip}
                onClick={() => openGroup(g)}
              >
                <polygon points={pts} fill={c} rx={4} />
                <text x={centerX} y={y0 + barH / 2} textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize={12} fontWeight={600}>
                  {g.label.slice(0, 22)} · {fmt(g.value)}{d.chart_show_percent ? ` (${pct.toFixed(0)}%)` : ""}
                </text>
              </g>
            );
          })}
        </svg>
      );
    }

    // 6. HORIZONTAL BAR
    if (d.chart_type === "horizontal") {
      const maxVal = Math.max(1, ...groups.map((g) => Math.abs(g.value)), targetVal ?? 0);
      const slot = Math.max(showUserAvatar ? 36 : 30, (H - 36) / groups.length);
      const totalH = Math.max(H, 36 + groups.length * slot);
      const barH = Math.min(26, Math.max(12, slot - 10));
      const leftPad = showUserAvatar ? (userAvatarOnly ? 44 : 184) : 156, rightPad = 92, trackW = W - leftPad - rightPad;
      return (
        <svg ref={svgRef} className="is-cartesian" role="img" aria-label="กราฟแท่งแนวนอน" viewBox={`0 0 ${W} ${totalH}`} style={{ height: totalH }}>
          <defs>
            {groups.map((_, i) => (
              <linearGradient key={i} id={`hbar-${uid}-${i}`} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor={d.chart_palette === "monochrome" ? singleColor : colorAt(i)} stopOpacity={0.82} />
                <stop offset="100%" stopColor={d.chart_palette === "monochrome" ? singleColor : colorAt(i)} />
              </linearGradient>
            ))}
            {showUserAvatar && groups.map((g, i) => {
              const y0 = 20 + i * slot + (slot - barH) / 2;
              return (
                <clipPath key={`hc-${i}`} id={`hclip-${uid}-${i}`}>
                  <circle cx={leftPad - 20} cy={y0 + barH / 2} r={12} />
                </clipPath>
              );
            })}
          </defs>
          {targetVal !== null && targetVal > 0 && (
            <g>
              <line x1={leftPad + (targetVal / maxVal) * trackW} x2={leftPad + (targetVal / maxVal) * trackW} y1={12} y2={totalH - 12} stroke="#f59e0b" strokeWidth={1.8} strokeDasharray="5 4" />
              <text x={leftPad + (targetVal / maxVal) * trackW + 4} y={14} fill="#d97706" fontSize={11} fontWeight={600}>{d.chart_target_label || "เป้าหมาย"}: {fmt(targetVal)}</text>
            </g>
          )}
          {groups.map((g, i) => {
            const y0 = 20 + i * slot + (slot - barH) / 2;
            const bw = Math.max(3, (Math.abs(g.value) / maxVal) * trackW);
            const pct = sum > 0 ? (g.value / sum) * 100 : 0;
            const c = d.chart_palette === "monochrome" ? singleColor : colorAt(i);
            return (
              <g
                key={g.label}
                className="modern-chart-bar"
                opacity={hoveredIdx !== null && hoveredIdx !== i ? 0.5 : 1}
                onMouseMove={(e) => {
                  setHoveredIdx(i);
                  showTip(e, { title: g.label, value: fmt(g.value), percent: sum > 0 ? pct.toFixed(1) + "%" : undefined, count: g.count, color: c });
                }}
                onMouseLeave={hideTip}
                onClick={() => openGroup(g)}
              >
                {showUserAvatar && (() => {
                  const av = avatarForIds(g.ids, g.label);
                  if (!av) return null;
                  const acx = leftPad - 20;
                  const acy = y0 + barH / 2;
                  return av.avatar ? (
                    <g>
                      <circle cx={acx} cy={acy} r={12.5} fill="var(--input, #f1f5f9)" stroke="var(--line, #e2e8f0)" strokeWidth={1} />
                      <image href={av.avatar} x={acx - 12} y={acy - 12} width={24} height={24} preserveAspectRatio="xMidYMid slice" clipPath={`url(#hclip-${uid}-${i})`} />
                    </g>
                  ) : (
                    <g>
                      <circle cx={acx} cy={acy} r={12} fill={c} fillOpacity={0.18} stroke={c} strokeWidth={1.2} />
                      <text x={acx} y={acy} textAnchor="middle" dominantBaseline="central" fill={c} fontSize={11} fontWeight={700}>{av.initial}</text>
                    </g>
                  );
                })()}
                {!userAvatarOnly && (
                  <text x={showUserAvatar ? leftPad - 38 : leftPad - 10} y={y0 + barH / 2} textAnchor="end" dominantBaseline="central" fill="var(--ink, #1e293b)" fontSize={12}>
                    {g.label.length > 20 ? g.label.slice(0, 19) + "…" : g.label}
                  </text>
                )}
                <rect x={leftPad} y={y0} width={trackW} height={barH} rx={Math.min(rad, barH / 2)} fill="var(--input, #f1f5f9)" />
                <rect x={leftPad} y={y0} width={bw} height={barH} rx={Math.min(rad, barH / 2)} fill={useGrad ? `url(#hbar-${uid}-${i})` : c} />
                {d.chart_labels && (
                  <text x={leftPad + bw + 8} y={y0 + barH / 2} dominantBaseline="central" fill="var(--ink, #0f172a)" fontSize={12} fontWeight={600}>
                    {fmt(g.value)}{d.chart_show_percent && sum > 0 ? ` (${pct.toFixed(0)}%)` : ""}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      );
    }

    // 7. STACKED / GROUPED BAR (Multi-Series)
    if (seriesData && seriesData.categories.length && seriesData.seriesNames.length) {
      const cats = seriesData.categories;
      const sNames = seriesData.seriesNames;
      const isStacked = d.chart_type === "stacked_bar";
      const maxVal = Math.max(
        1,
        ...cats.map((c) => (isStacked ? c.total : Math.max(0, ...sNames.map((sn) => c.series[sn]?.value || 0)))),
        targetVal ?? 0
      );
      const ticks = niceTicks(0, maxVal, 4);
      const topTick = ticks[ticks.length - 1] || maxVal;
      const padL = 62, padR = 24, padT = 26, padB = 56;
      const plotW = Math.max(W - padL - padR, cats.length * 56);
      const svgW = plotW + padL + padR;
      const plotH = H - padT - padB;
      const yOf = (v: number) => padT + plotH - (v / topTick) * plotH;
      const step = plotW / cats.length;
      return (
        <svg ref={svgRef} className="is-cartesian" role="img" aria-label="กราฟแท่งหลายชุดข้อมูล" viewBox={`0 0 ${svgW} ${H}`} style={{ height: H, minWidth: Math.min(1200, svgW) }}>
          {showGrid && ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={svgW - padR} y1={yOf(t)} y2={yOf(t)} stroke="var(--line, #e2e8f0)" strokeDasharray={t === 0 ? undefined : "3 3"} />
              <text x={padL - 8} y={yOf(t)} textAnchor="end" dominantBaseline="central" fill="var(--mute, #64748b)" fontSize={11}>{fmt(t)}</text>
            </g>
          ))}
          {cats.map((cat, ci) => {
            const cx = padL + step * (ci + 0.5);
            if (isStacked) {
              let acc = 0;
              const bw = Math.min(44, step * 0.62);
              return (
                <g key={cat.label}>
                  {sNames.map((sn, si) => {
                    const entry = cat.series[sn];
                    const v = entry?.value || 0;
                    if (v <= 0) return null;
                    const y1 = yOf(acc);
                    acc += v;
                    const y0 = yOf(acc);
                    const c = colorAt(si);
                    return (
                      <rect
                        key={sn}
                        x={cx - bw / 2}
                        y={y0}
                        width={bw}
                        height={Math.max(1, y1 - y0)}
                        rx={si === sNames.length - 1 ? Math.min(rad, 6) : 0}
                        fill={c}
                        className="modern-chart-bar"
                        onMouseMove={(e) => showTip(e, { title: cat.label, series: sn, value: fmt(v), count: entry?.count, color: c })}
                        onMouseLeave={hideTip}
                        onClick={() => openGroup({ label: `${cat.label} · ${sn}`, ids: entry.ids, value: v, count: entry.count })}
                      />
                    );
                  })}
                  {d.chart_labels && <text x={cx} y={yOf(acc) - 6} textAnchor="middle" fill="var(--ink)" fontSize={11} fontWeight={600}>{fmt(acc)}</text>}
                  <text x={cx} y={H - padB + 16} textAnchor="middle" fill="var(--mute)" fontSize={11}>{cat.label.length > 10 ? cat.label.slice(0, 9) + "…" : cat.label}</text>
                </g>
              );
            }
            // Grouped bar
            const groupW = Math.min(step * 0.78, sNames.length * 22);
            const bw = Math.max(6, groupW / sNames.length - 2);
            return (
              <g key={cat.label}>
                {sNames.map((sn, si) => {
                  const entry = cat.series[sn];
                  const v = entry?.value || 0;
                  const bx = cx - groupW / 2 + si * (groupW / sNames.length) + 1;
                  const y0 = yOf(Math.max(0, v));
                  const bh = Math.max(1, yOf(0) - y0);
                  const c = colorAt(si);
                  return (
                    <rect
                      key={sn}
                      x={bx}
                      y={y0}
                      width={bw}
                      height={bh}
                      rx={Math.min(rad, bw / 2)}
                      fill={c}
                      className="modern-chart-bar"
                      onMouseMove={(e) => showTip(e, { title: cat.label, series: sn, value: fmt(v), count: entry?.count || 0, color: c })}
                      onMouseLeave={hideTip}
                      onClick={() => entry && openGroup({ label: `${cat.label} · ${sn}`, ids: entry.ids, value: v, count: entry.count })}
                    />
                  );
                })}
                <text x={cx} y={H - padB + 16} textAnchor="middle" fill="var(--mute)" fontSize={11}>{cat.label.length > 10 ? cat.label.slice(0, 9) + "…" : cat.label}</text>
              </g>
            );
          })}
        </svg>
      );
    }

    // 8. CARTESIAN: VERTICAL BAR / LINE / AREA / LOLLIPOP (also fallback for stacked/grouped when no series selected)
    const minVal = Math.min(0, ...groups.map((g) => g.value));
    const maxVal = Math.max(1, ...groups.map((g) => g.value), targetVal ?? 0);
    const ticks = niceTicks(minVal, maxVal, 4);
    const loTick = ticks[0];
    const hiTick = ticks[ticks.length - 1] || maxVal;
    const padL = 62, padR = 24, padT = 28, padB = showUserAvatar ? (userAvatarOnly ? 44 : 84) : 62;
    const plotW = Math.max(W - padL - padR, groups.length * (showUserAvatar ? 58 : 46));
    const svgW = plotW + padL + padR;
    const plotH = H - padT - padB;
    const yOf = (v: number) => padT + plotH - ((v - loTick) / Math.max(0.0001, hiTick - loTick)) * plotH;
    const zeroY = yOf(0);
    const step = plotW / groups.length;
    const xOf = (i: number) => padL + step * (i + 0.5);
    const pts = groups.map((g, i) => ({ x: xOf(i), y: yOf(g.value) }));
    const lineD = buildLinePath(pts, d.chart_curve || "smooth");
    const areaD = pts.length ? `${lineD} L ${pts[pts.length - 1].x} ${zeroY} L ${pts[0].x} ${zeroY} Z` : "";

    return (
      <svg ref={svgRef} className="is-cartesian" role="img" aria-label="กราฟข้อมูล" viewBox={`0 0 ${svgW} ${H}`} style={{ height: H, minWidth: Math.min(1200, svgW) }}>
        <defs>
          <linearGradient id={`area-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={singleColor} stopOpacity={0.34} />
            <stop offset="100%" stopColor={singleColor} stopOpacity={0.02} />
          </linearGradient>
          {groups.map((_, i) => (
            <linearGradient key={i} id={`bar-${uid}-${i}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor={d.chart_palette === "monochrome" ? singleColor : colorAt(i)} />
              <stop offset="100%" stopColor={d.chart_palette === "monochrome" ? singleColor : colorAt(i)} stopOpacity={0.68} />
            </linearGradient>
          ))}
          {showUserAvatar && groups.map((_, i) => (
            <clipPath key={`vc-${i}`} id={`vclip-${uid}-${i}`}>
              <circle cx={xOf(i)} cy={H - padB + 18} r={12} />
            </clipPath>
          ))}
        </defs>

        {showGrid && ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={svgW - padR} y1={yOf(t)} y2={yOf(t)} stroke={t === 0 ? "var(--mute, #94a3b8)" : "var(--line, #e2e8f0)"} strokeDasharray={t === 0 ? undefined : "3 3"} strokeOpacity={t === 0 ? 0.5 : 1} />
            <text x={padL - 8} y={yOf(t)} textAnchor="end" dominantBaseline="central" fill="var(--mute, #64748b)" fontSize={11}>{fmt(t)}</text>
          </g>
        ))}

        {d.chart_y_title && (
          <text x={14} y={padT + plotH / 2} textAnchor="middle" transform={`rotate(-90 14 ${padT + plotH / 2})`} fill="var(--mute)" fontSize={11} fontWeight={600}>{d.chart_y_title}</text>
        )}
        {d.chart_x_title && (
          <text x={padL + plotW / 2} y={H - 6} textAnchor="middle" fill="var(--mute)" fontSize={11} fontWeight={600}>{d.chart_x_title}</text>
        )}

        {targetVal !== null && targetVal >= loTick && targetVal <= hiTick && (
          <g>
            <line x1={padL} x2={svgW - padR} y1={yOf(targetVal)} y2={yOf(targetVal)} stroke="#f59e0b" strokeWidth={1.8} strokeDasharray="6 4" />
            <text x={svgW - padR - 4} y={yOf(targetVal) - 6} textAnchor="end" fill="#d97706" fontSize={11} fontWeight={600}>
              {d.chart_target_label || "เป้าหมาย"}: {fmt(targetVal)}
            </text>
          </g>
        )}

        {d.chart_type === "area" && areaD && <path d={areaD} fill={useGrad ? `url(#area-${uid})` : singleColor} fillOpacity={useGrad ? 1 : 0.18} />}
        {["line", "area"].includes(d.chart_type) && lineD && (
          <path d={lineD} fill="none" stroke={singleColor} strokeWidth={strokeW} strokeLinecap="round" strokeLinejoin="round" />
        )}

        {groups.map((g, i) => {
          const cx = xOf(i), cy = yOf(g.value);
          const pct = sum > 0 ? (g.value / sum) * 100 : 0;
          const c = ["line", "area"].includes(d.chart_type) || d.chart_palette === "monochrome" ? singleColor : colorAt(i);
          const bw = Math.min(48, Math.max(10, step * 0.58));
          const isHover = hoveredIdx === i;
          return (
            <g
              key={g.label}
              className="modern-chart-bar"
              onMouseMove={(e) => {
                setHoveredIdx(i);
                showTip(e, { title: g.label, value: fmt(g.value), percent: sum > 0 ? pct.toFixed(1) + "%" : undefined, count: g.count, color: c });
              }}
              onMouseLeave={hideTip}
              onClick={() => openGroup(g)}
            >
              {isHover && ["line", "area"].includes(d.chart_type) && (
                <line x1={cx} x2={cx} y1={padT} y2={padT + plotH} stroke={singleColor} strokeDasharray="3 3" strokeOpacity={0.45} />
              )}
              {d.chart_type === "lollipop" ? (
                <>
                  <line x1={cx} x2={cx} y1={zeroY} y2={cy} stroke={c} strokeWidth={3} strokeLinecap="round" opacity={hoveredIdx !== null && !isHover ? 0.45 : 0.85} />
                  <circle cx={cx} cy={cy} r={isHover ? 9 : 7} fill={c} stroke="#fff" strokeWidth={2} />
                </>
              ) : ["line", "area"].includes(d.chart_type) ? (
                (showDots || isHover) && <circle cx={cx} cy={cy} r={isHover ? 7 : 4.5} fill={c} stroke="#fff" strokeWidth={2} className="modern-chart-dot" />
              ) : (
                <rect
                  x={cx - bw / 2}
                  y={Math.min(zeroY, cy)}
                  width={bw}
                  height={Math.max(2, Math.abs(zeroY - cy))}
                  rx={Math.min(rad, bw / 2)}
                  fill={useGrad ? `url(#bar-${uid}-${i})` : c}
                  opacity={hoveredIdx !== null && !isHover ? 0.52 : 1}
                />
              )}
              {d.chart_labels && (
                <text x={cx} y={g.value < 0 ? cy + 16 : cy - 9} textAnchor="middle" fill="var(--ink, #0f172a)" fontSize={11} fontWeight={600}>
                  {fmt(g.value)}
                </text>
              )}
              {showUserAvatar && (() => {
                const av = avatarForIds(g.ids, g.label);
                if (!av) return null;
                const acy = H - padB + 18;
                return av.avatar ? (
                  <g>
                    <circle cx={cx} cy={acy} r={12.5} fill="var(--input, #f1f5f9)" stroke="var(--line, #e2e8f0)" strokeWidth={1} />
                    <image href={av.avatar} x={cx - 12} y={acy - 12} width={24} height={24} preserveAspectRatio="xMidYMid slice" clipPath={`url(#vclip-${uid}-${i})`} />
                  </g>
                ) : (
                  <g>
                    <circle cx={cx} cy={acy} r={12} fill={c} fillOpacity={0.18} stroke={c} strokeWidth={1.2} />
                    <text x={cx} y={acy} textAnchor="middle" dominantBaseline="central" fill={c} fontSize={11} fontWeight={700}>{av.initial}</text>
                  </g>
                );
              })()}
              {!userAvatarOnly && (
                <text
                  x={cx}
                  y={showUserAvatar ? H - padB + 44 : H - padB + 14}
                  transform={groups.length > 7 ? `rotate(-32 ${cx} ${showUserAvatar ? H - padB + 44 : H - padB + 14})` : undefined}
                  textAnchor={groups.length > 7 ? "end" : "middle"}
                  fill="var(--mute, #475569)"
                  fontSize={11}
                >
                  {g.label.length > 12 ? g.label.slice(0, 11) + "…" : g.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    );
  };

  const showInlineExport = !hideExportButton && d.chart_type !== "treemap";
  return (
    <section className="chart-view modern-chart-card" style={{ "--chart-height": H + "px" } as React.CSSProperties}>
      {(d.chart_subtitle || showInlineExport) && (
        <div className="modern-chart-top">
          {d.chart_subtitle ? <p className="modern-chart-subtitle">{d.chart_subtitle}</p> : <span />}
          {showInlineExport && (
            <div className="modern-chart-tools">
              <button type="button" className="modern-chart-export-btn" onClick={exportSvg} title="ดาวน์โหลดรูปกราฟ (SVG)">
                <Icon name="download" width="13" height="13" />SVG
              </button>
            </div>
          )}
        </div>
      )}

      {d.chart_show_summary !== false && (
        <div className="modern-chart-kpi-grid">
          {customKpis ? (
            customKpis.map((k, idx) => {
              const baseColor = k.color || "var(--accent, #2563eb)";
              const endColor = k.colorEnd || `color-mix(in srgb, ${baseColor} 68%, #0f172a)`;
              const isDarkBg = k.style === "gradient" || k.style === "filled";
              const cardStyle: React.CSSProperties = {
                textAlign: k.align,
                ...(k.style === "gradient"
                  ? { background: `linear-gradient(135deg, ${baseColor}, ${endColor})`, color: "#fff", borderColor: "transparent" }
                  : k.style === "filled"
                  ? { background: baseColor, color: "#fff", borderColor: "transparent" }
                  : k.style === "soft"
                  ? { background: `color-mix(in srgb, ${baseColor} 10%, var(--panel, #fff))`, borderColor: `color-mix(in srgb, ${baseColor} 28%, var(--line, #e2e8f0))` }
                  : {}),
                ...(!isDarkBg && k.accentPos === "top" ? { borderTop: `3px solid ${baseColor}` } : {}),
                ...(!isDarkBg && k.accentPos === "left" ? { borderLeft: `4px solid ${baseColor}` } : {}),
                ...(!isDarkBg && k.accentPos === "right" ? { borderRight: `4px solid ${baseColor}` } : {}),
              };
              const iconNode = k.iconImage ? (
                <span className={"kpi-icon-box is-img" + (isDarkBg ? " is-dark" : "")} style={!isDarkBg ? { background: `color-mix(in srgb, ${baseColor} 12%, transparent)` } : undefined}>
                  <img src={k.iconImage} alt="" />
                </span>
              ) : k.icon ? (
                <span className={"kpi-icon-box" + (isDarkBg ? " is-dark" : "")} style={!isDarkBg ? { background: `color-mix(in srgb, ${baseColor} 12%, transparent)`, color: baseColor } : undefined}>
                  <Icon name={k.icon as any} width="20" height="20" />
                </span>
              ) : null;
              return (
                <div
                  className={`modern-chart-kpi is-custom style-${k.style} icon-${k.iconPosition} align-${k.align} size-${k.valueSize}`}
                  key={idx}
                  style={cardStyle}
                >
                  {iconNode && k.iconPosition !== "right" && iconNode}
                  <div className="kpi-text-col">
                    <small style={isDarkBg ? { color: "rgba(255,255,255,0.85)" } : undefined}>{k.label}</small>
                    <strong style={isDarkBg ? { color: "#fff" } : k.color ? { color: k.color } : undefined}>{k.value}</strong>
                    <span style={isDarkBg ? { color: "rgba(255,255,255,0.75)" } : undefined}>{k.sub}</span>
                  </div>
                  {iconNode && k.iconPosition === "right" && iconNode}
                </div>
              );
            })
          ) : (
            <>
              <div className="modern-chart-kpi">
                <small>ยอดรวม ({aggLabel})</small>
                <strong>{fmt(sum)}</strong>
                <span>{rows.length.toLocaleString()} รายการ</span>
              </div>
              <div className="modern-chart-kpi">
                <small>เฉลี่ยต่อกลุ่ม</small>
                <strong>{fmt(avg)}</strong>
                <span>{groups.length} กลุ่มที่แสดง</span>
              </div>
              <div className="modern-chart-kpi">
                <small>สูงสุด</small>
                <strong>{fmt(topGroup.value)}</strong>
                <span title={topGroup.label}>{topGroup.label}</span>
              </div>
              {targetVal !== null && (
                <div className="modern-chart-kpi">
                  <small>{d.chart_target_label || "เป้าหมาย"}</small>
                  <strong>{fmt(targetVal)}</strong>
                  <span>{targetVal > 0 ? `${((sum / targetVal) * 100).toFixed(1)}%` : "—"}</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className={`modern-chart-body legend-${d.chart_legend || "bottom"}`}>
        <div className="modern-chart-stage">{renderChart()}</div>
        {(d.chart_legend || "bottom") !== "none" && d.chart_type !== "gauge" && (
          <div className="modern-chart-legend">
            {legendItems.map((item, i) => {
              const pct = sum > 0 ? (item.value / sum) * 100 : 0;
              return (
                <button
                  key={item.label}
                  type="button"
                  className={hoveredIdx === i ? "is-active" : undefined}
                  onMouseEnter={() => setHoveredIdx(i)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  onClick={() => openGroup({ label: item.label, ids: item.ids, value: item.value, count: item.count })}
                >
                  <span className="lg-dot" style={{ background: item.color }} />
                  {showUserAvatar && (() => {
                    const av = avatarForIds(item.ids, item.label);
                    if (!av) return null;
                    return av.avatar ? (
                      <img className="lg-avatar" src={av.avatar} alt="" />
                    ) : (
                      <span className="lg-avatar-fallback" style={{ background: `color-mix(in srgb, ${item.color} 18%, transparent)`, color: item.color }}>{av.initial}</span>
                    );
                  })()}
                  {!userAvatarOnly && <span className="lg-label" title={item.label}>{item.label}</span>}
                  <strong>{fmt(item.value)}</strong>
                  {d.chart_show_percent && sum > 0 && <small>{pct.toFixed(0)}%</small>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="modern-chart-footer">
        <span>{rows.length.toLocaleString()} รายการที่มีสิทธิ์เห็น · แสดง {groups.length} กลุ่ม · {aggLabel}</span>
        <span>{d.chart_click_mode === "view" && onNavigateToView ? "คลิกที่แท่งหรือกลุ่มเพื่อเปิด View ปลายทาง" : "คลิกที่แท่งหรือกลุ่มเพื่อดูรายการต้นทาง"}</span>
      </div>

      {tooltip && (
        <div className="modern-chart-tooltip" style={{ left: tooltip.x, top: tooltip.y }}>
          <strong>{tooltip.title}{tooltip.series ? ` · ${tooltip.series}` : ""}</strong>
          <div className="tt-row">
            <span className="tt-swatch" style={{ background: tooltip.color }} />
            <span>{tooltip.value}{tooltip.percent ? ` (${tooltip.percent})` : ""}</span>
          </div>
          {tooltip.count !== undefined && <small style={{ opacity: 0.78 }}>{tooltip.count.toLocaleString()} รายการ</small>}
        </div>
      )}

      {selected && (() => {
        const rawSource = chartSourceRows(rows, selected.ids, selected.count).map((r) =>
          modalExtraById && modalExtraById[r.id] ? { ...r, ...modalExtraById[r.id] } : r
        );
        const modalTerm = modalSearch.trim().toLocaleLowerCase();
        const filteredSource = modalTerm
          ? rawSource.filter((r) =>
              rowLabel(r, "").toLocaleLowerCase().includes(modalTerm) ||
              activeModalColNames.some((col) =>
                String(r[col + "__label"] ?? r[col] ?? "").toLocaleLowerCase().includes(modalTerm)
              )
            )
          : rawSource;
        const visibleSource = filteredSource.slice(0, shown);
        const colDefs = activeModalColNames.map((name) => {
          const c = modalCols.find((x) => x.name === name);
          return { name, label: c?.label || name, type: c?.type || "text" };
        });
        const formatModalVal = (row: DataRow, col: { name: string; type: string }) => {
          const v = row[col.name + "__label"] ?? row[col.name];
          if (v == null || v === "") return "—";
          if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
          if (col.type === "date") return dateLabel(String(v)) || String(v);
          if (col.type === "datetime") return dateTimeLabel(String(v)) || String(v);
          if (col.type === "yesno") return v === true || v === "true" || v === "1" || v === 1 ? "ใช่" : "ไม่ใช่";
          return String(v);
        };
        return (
          <EditorDialog title={"ข้อมูลต้นทาง: " + selected.label} onClose={() => setSelected(null)} wide={modalLayout === "table" || modalLayout === "cards"}>
            <div className="chart-modal-toolbar">
              <div className="chart-modal-meta">
                <span>{filteredSource.length.toLocaleString()} รายการ · {fmt(selected.value)}</span>
                {modalLoadingExtra && <small>กำลังโหลดรายละเอียด…</small>}
              </div>
              <div className="chart-modal-layout-switch" role="group" aria-label="รูปแบบแสดงข้อมูล">
                {([
                  ["list", "รายการ"],
                  ["table", "ตาราง"],
                  ["cards", "การ์ด"],
                  ["compact", "ย่อ"],
                ] as const).map(([key, lbl]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={modalLayout === key}
                    onClick={() => setModalLayout(key)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="search-box chart-modal-search">
              <Icon name="search" width="15" height="15" />
              <input
                aria-label="ค้นหาในรายการต้นทาง"
                placeholder="ค้นหาในกลุ่มนี้…"
                value={modalSearch}
                onChange={(e) => { setModalSearch(e.target.value); setShown(100); }}
              />
            </div>

            {visibleSource.length === 0 ? (
              <p className="empty-state">ไม่พบรายการที่ตรงกับคำค้นหา</p>
            ) : modalLayout === "table" ? (
              <div className="chart-source-table-wrap">
                <table className="chart-source-table">
                  <thead>
                    <tr>
                      <th>รายการ</th>
                      {colDefs.map((c) => <th key={c.name}>{c.label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSource.map((r) => (
                      <tr key={r.id} tabIndex={0} onClick={() => { setSelected(null); onOpen(r); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(null); onOpen(r); } }}>
                        <td className="chart-source-table-main"><RecordLabel text={rowLabel(r, "")} image={r.__image} /></td>
                        {colDefs.map((c) => <td key={c.name}>{formatModalVal(r, c)}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : modalLayout === "cards" ? (
              <div className="chart-source-cards">
                {visibleSource.map((r) => (
                  <button key={r.id} type="button" className="chart-source-card" onClick={() => { setSelected(null); onOpen(r); }}>
                    <div className="chart-source-card-head">
                      <RecordLabel text={rowLabel(r, "")} image={r.__image} />
                      <Icon name="chevron" width="15" height="15" />
                    </div>
                    {colDefs.length > 0 && (
                      <dl className="chart-source-card-fields">
                        {colDefs.map((c) => (
                          <div key={c.name}>
                            <dt>{c.label}</dt>
                            <dd>{formatModalVal(r, c)}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </button>
                ))}
              </div>
            ) : modalLayout === "list" ? (
              <div className="chart-source-list is-detailed">
                {visibleSource.map((r) => (
                  <button key={r.id} type="button" className="chart-source-list-item" onClick={() => { setSelected(null); onOpen(r); }}>
                    <div className="chart-source-list-body">
                      <strong className="chart-source-list-title"><RecordLabel text={rowLabel(r, "")} image={r.__image} /></strong>
                      {colDefs.length > 0 && (
                        <div className="chart-source-list-sub">
                          {colDefs.map((c) => (
                            <span key={c.name}><em>{c.label}:</em> {formatModalVal(r, c)}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    <Icon name="chevron" width="16" height="16" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="chart-source-list is-compact">
                {visibleSource.map((r) => (
                  <button key={r.id} type="button" onClick={() => { setSelected(null); onOpen(r); }}>
                    <RecordLabel text={rowLabel(r, "")} image={r.__image} />
                    <Icon name="chevron" width="15" height="15" />
                  </button>
                ))}
              </div>
            )}

            {filteredSource.length > shown && (
              <button type="button" className="chart-modal-more-btn" onClick={() => setShown((n) => n + 100)}>
                แสดงเพิ่มอีก 100 รายการ (เหลือ {(filteredSource.length - shown).toLocaleString()})
              </button>
            )}
          </EditorDialog>
        );
      })()}
    </section>
  );
}
