"use client";
import { useEffect, useMemo, useState } from "react";
import { runtimeJSON } from "@/lib/runtime-cache";
import { normalizeDateTime } from "@/lib/datetime";
import type { AppView } from "@/lib/views";
import type { DashboardKpiCard } from "@/lib/view-display";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import type { DataRow } from "@/lib/special-view-data";
import Icon from "./Icon";
import "./chart-view.css";

function rowDay(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) return "";
  const s = v.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s.includes("T")) {
    try {
      return normalizeDateTime(s).slice(0, 10);
    } catch {
      return s.slice(0, 10);
    }
  }
  return s.slice(0, 10);
}

function filterRows(rows: DataRow[], filters?: DashboardAppliedFilter[], search = "") {
  let list = rows;
  if (filters?.length) {
    list = list.filter((row) =>
      filters.every((f) => {
        const val = row[f.column];
        if (f.kind === "date_range") {
          const day = rowDay(val);
          return Boolean(day && day >= f.start && day <= f.end);
        }
        if (f.kind === "empty") return val == null || val === "";
        return String(val ?? "") === f.value;
      })
    );
  }
  if (!search) return list;
  const term = search.toLocaleLowerCase();
  return list.filter((row) =>
    Object.values(row).some((value) => typeof value !== "object" && String(value ?? "").toLocaleLowerCase().includes(term))
  );
}

export default function DashboardKpiRow({
  cards,
  views,
  filtersByView,
  sharedColsByKey,
  search,
  searchViews,
  email = "",
  revision = 0,
}: {
  cards: DashboardKpiCard[];
  views: AppView[];
  filtersByView: Record<string, DashboardAppliedFilter[]>;
  sharedColsByKey: Record<string, string[]>;
  search: string;
  searchViews: string[];
  email?: string;
  revision?: number;
}) {
  const [rowsByKey, setRowsByKey] = useState<Record<string, DataRow[]>>({});

  const sources = useMemo(() => {
    const map = new Map<string, { table: string; slice: string; cols: string[] }>();
    for (const card of cards) {
      const v = views.find((x) => x.name === card.view);
      if (!v) continue;
      const key = `${v.table_name}::${v.slice_name || ""}`;
      if (!map.has(key)) {
        map.set(key, {
          table: v.table_name,
          slice: v.slice_name || "",
          cols: sharedColsByKey[key] || [],
        });
      }
    }
    return [...map.entries()];
  }, [cards, views, sharedColsByKey]);

  const sourceSig = sources.map(([k, s]) => `${k}:${s.cols.join(",")}`).join("|");

  useEffect(() => {
    if (!sources.length) return;
    let active = true;
    Promise.all(
      sources.map(async ([key, s]) => {
        const colQuery = s.cols.length ? `&columns=${encodeURIComponent(s.cols.join(","))}` : "";
        const url = `/api/view-data/${s.table}?slice=${encodeURIComponent(s.slice)}${colQuery}`;
        const j = await runtimeJSON(url, email, 15000);
        return [key, Array.isArray(j?.rows) ? (j.rows as DataRow[]) : []] as const;
      })
    )
      .then((pairs) => {
        if (!active) return;
        const next: Record<string, DataRow[]> = {};
        for (const [k, rows] of pairs) next[k] = rows;
        setRowsByKey(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [sourceSig, email, revision]);

  const computed = useMemo(() => {
    const aggNames: Record<string, string> = {
      count: "นับรายการ",
      sum: "ผลรวม",
      avg: "ค่าเฉลี่ย",
      min: "ค่าต่ำสุด",
      max: "ค่าสูงสุด",
    };
    return cards.map((card) => {
      const v = views.find((x) => x.name === card.view);
      const key = v ? `${v.table_name}::${v.slice_name || ""}` : "";
      const rawRows = key ? rowsByKey[key] || [] : [];
      const applySearch = !searchViews.length || (v ? searchViews.includes(v.name) : false);
      const rows = filterRows(rawRows, filtersByView[card.view], applySearch ? search : "");
      let val = 0;
      let validCount = 0;
      if (card.aggregate === "count") {
        val = rows.length;
        validCount = rows.length;
      } else if (card.column) {
        const nums: number[] = [];
        for (const r of rows) {
          const raw = r[card.column];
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
      const formatted = `${card.prefix || ""}${coreNum}${card.suffix || ""}`;
      return {
        id: card.id,
        label: card.label || v?.label || aggNames[card.aggregate] || "สรุป",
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
  }, [cards, views, rowsByKey, filtersByView, search, searchViews]);

  if (!computed.length) return null;

  return (
    <div className="dashboard-global-kpi-row modern-chart-kpi-grid" role="region" aria-label="สรุป KPI รวมของ Dashboard">
      {computed.map((k) => {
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
            ? {
                background: `color-mix(in srgb, ${baseColor} 10%, var(--panel, #fff))`,
                borderColor: `color-mix(in srgb, ${baseColor} 28%, var(--line, #e2e8f0))`,
              }
            : {}),
          ...(!isDarkBg && k.accentPos === "top" ? { borderTop: `3px solid ${baseColor}` } : {}),
          ...(!isDarkBg && k.accentPos === "left" ? { borderLeft: `4px solid ${baseColor}` } : {}),
          ...(!isDarkBg && k.accentPos === "right" ? { borderRight: `4px solid ${baseColor}` } : {}),
        };
        const iconNode = k.iconImage ? (
          <div className={"kpi-icon-box is-img" + (isDarkBg ? " is-dark" : "")}>
            <img src={k.iconImage} alt="" />
          </div>
        ) : k.icon ? (
          <div
            className={"kpi-icon-box" + (isDarkBg ? " is-dark" : "")}
            style={
              isDarkBg
                ? undefined
                : { background: `color-mix(in srgb, ${baseColor} 14%, transparent)`, color: baseColor }
            }
          >
            <Icon name={k.icon as any} width="20" height="20" />
          </div>
        ) : null;
        return (
          <div
            className={`modern-chart-kpi is-custom size-${k.valueSize} align-${k.align}${k.iconPosition === "top" ? " icon-top" : ""}`}
            key={k.id}
            style={cardStyle}
          >
            {iconNode && (k.iconPosition === "left" || k.iconPosition === "top") && iconNode}
            <div className="kpi-text-col">
              <small style={isDarkBg ? { color: "rgba(255,255,255,0.84)" } : undefined}>{k.label}</small>
              <strong style={isDarkBg ? { color: "#fff" } : k.color ? { color: k.color } : undefined}>{k.value}</strong>
              <span style={isDarkBg ? { color: "rgba(255,255,255,0.78)" } : undefined}>{k.sub}</span>
            </div>
            {iconNode && k.iconPosition === "right" && iconNode}
          </div>
        );
      })}
    </div>
  );
}
