import { dateLabel, normalizeDateTime } from "./datetime";
import type { DataFilter } from "./data-filters";
import { shiftDate } from "./special-view-data";
import type { DashboardAppliedFilter } from "@/app/components/DashboardFilterBar";

export function rowDayKey(v: unknown): string {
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

export function readSeedDashboardFilters(initialValues?: Record<string, unknown>): DashboardAppliedFilter[] {
  const raw = initialValues?.__dashboard_filters;
  if (!Array.isArray(raw)) return [];
  const out: DashboardAppliedFilter[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    if (typeof f.column !== "string" || !/^[a-z][a-z0-9_]{0,60}$/.test(f.column)) continue;
    const label = typeof f.label === "string" ? f.label : undefined;
    if (f.kind === "date_range" && typeof f.start === "string" && typeof f.end === "string") {
      out.push({ kind: "date_range", column: f.column, start: f.start, end: f.end, ...(label ? { label } : {}) });
    } else if (f.kind === "eq" && typeof f.value === "string") {
      out.push({ kind: "eq", column: f.column, value: f.value, ...(label ? { label } : {}) });
    } else if (f.kind === "empty") {
      out.push({ kind: "empty", column: f.column, ...(label ? { label } : {}) });
    }
  }
  return out;
}

export function readSeedDashboardSearch(initialValues?: Record<string, unknown>): string {
  return typeof initialValues?.__dashboard_search === "string" ? initialValues.__dashboard_search : "";
}

export function readSeedDashboardSource(initialValues?: Record<string, unknown>): string {
  return typeof initialValues?.__dashboard_source === "string" ? initialValues.__dashboard_source : "";
}

export function matchesDashboardFilters(row: Record<string, any>, filters: DashboardAppliedFilter[]): boolean {
  if (!filters.length) return true;
  return filters.every((f) => {
    const val = row[f.column];
    if (f.kind === "date_range") {
      const day = rowDayKey(val);
      return Boolean(day && day >= f.start && day <= f.end);
    }
    if (f.kind === "empty") return val == null || val === "";
    return String(val ?? "") === f.value;
  });
}

export function dashboardFiltersToDataFilters(
  filters: DashboardAppliedFilter[],
  columns: { name: string; type: string }[]
): DataFilter[] {
  if (!filters.length || !columns.length) return [];
  const out: DataFilter[] = [];
  for (const f of filters) {
    const col = columns.find((c) => c.name === f.column);
    if (!col) continue;
    if (f.kind === "date_range") {
      const isDt = col.type === "datetime";
      out.push(
        { column: f.column, op: "gte", value: isDt ? `${f.start}T00:00:00.000+07:00` : f.start },
        { column: f.column, op: "lte", value: isDt ? `${f.end}T23:59:59.999+07:00` : f.end }
      );
    } else if (f.kind === "empty") {
      out.push({ column: f.column, op: "empty" });
    } else if (f.kind === "eq") {
      out.push({ column: f.column, op: "eq", value: f.value });
    }
  }
  return out;
}

export function formatDashboardFilterChip(
  f: DashboardAppliedFilter,
  columns?: { name: string; label: string }[]
): string {
  const colLabel = columns?.find((c) => c.name === f.column)?.label || "";
  if (f.kind === "date_range") {
    const rangeText =
      f.start === f.end
        ? dateLabel(f.start) || f.start
        : `${dateLabel(f.start) || f.start} – ${dateLabel(f.end) || f.end}`;
    return colLabel ? `${colLabel}: ${f.label || rangeText}` : f.label || rangeText;
  }
  if (f.kind === "empty") {
    return colLabel ? `${colLabel}: ${f.label || "ไม่มีค่า"}` : f.label || "ไม่มีค่า";
  }
  const valText = f.label || f.value;
  return colLabel ? `${colLabel}: ${valText}` : valText;
}

export function buildChartBucketFilter(
  categoryCol: string,
  bucket: string,
  groupLabel: string,
  sampleRow?: Record<string, any>
): DashboardAppliedFilter | null {
  if (!categoryCol || groupLabel === "อื่นๆ") return null;
  if (bucket && bucket !== "none") {
    if (bucket === "day" && /^\d{4}-\d{2}-\d{2}$/.test(groupLabel)) {
      return { kind: "date_range", column: categoryCol, start: groupLabel, end: groupLabel, label: dateLabel(groupLabel) || groupLabel };
    }
    if (bucket === "week") {
      const m = groupLabel.match(/(\d{4}-\d{2}-\d{2})/);
      if (m) {
        const start = m[1];
        const end = shiftDate(start, 6);
        return { kind: "date_range", column: categoryCol, start, end, label: groupLabel };
      }
    }
    if (bucket === "month" && /^\d{4}-\d{2}$/.test(groupLabel)) {
      const [y, mo] = groupLabel.split("-").map(Number);
      const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate();
      const start = `${groupLabel}-01`;
      const end = `${groupLabel}-${String(lastDay).padStart(2, "0")}`;
      return { kind: "date_range", column: categoryCol, start, end, label: groupLabel };
    }
    if (bucket === "quarter") {
      const m = groupLabel.match(/^(\d{4})\s+Q([1-4])$/);
      if (m) {
        const y = Number(m[1]);
        const q = Number(m[2]);
        const startMo = (q - 1) * 3 + 1;
        const endMo = q * 3;
        const lastDay = new Date(Date.UTC(y, endMo, 0)).getUTCDate();
        const start = `${y}-${String(startMo).padStart(2, "0")}-01`;
        const end = `${y}-${String(endMo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
        return { kind: "date_range", column: categoryCol, start, end, label: groupLabel };
      }
    }
    if (bucket === "year" && /^\d{4}$/.test(groupLabel)) {
      return { kind: "date_range", column: categoryCol, start: `${groupLabel}-01-01`, end: `${groupLabel}-12-31`, label: groupLabel };
    }
  }
  const raw = sampleRow?.[categoryCol];
  if (raw == null || raw === "") {
    return { kind: "empty", column: categoryCol, label: groupLabel || "ไม่มีค่า" };
  }
  return { kind: "eq", column: categoryCol, value: String(raw), label: groupLabel || String(raw) };
}
