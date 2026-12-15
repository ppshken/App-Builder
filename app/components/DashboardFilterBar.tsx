"use client";
import { useEffect, useMemo, useState } from "react";
import SearchSelect from "./SearchSelect";
import { useAuth } from "./AuthProvider";
import type { AppView } from "@/lib/views";
import type { DashboardDateFilter, DashboardDatePreset, DashboardDropdownFilter } from "@/lib/view-display";
import { dateLabel } from "@/lib/datetime";

export type DashboardAppliedFilter =
  | { kind: "date_range"; column: string; start: string; end: string; label?: string }
  | { kind: "eq"; column: string; value: string; label?: string }
  | { kind: "empty"; column: string; label?: string };

export type DashboardCrossFilter = {
  sourceView: string;
  table: string;
  column: string;
  value: string;
  label: string;
};

type Option = { value: string; label: string };
type PresetKey = "today" | "week" | "month" | "year";

function bangkokNow() {
  const now = new Date();
  const ms = now.getTime() + 7 * 60 * 60 * 1000;
  const d = new Date(ms);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    dow: d.getUTCDay(),
  };
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function isoDate(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function computeDatePreset(key: PresetKey): [string, string] {
  const { y, m, day, dow } = bangkokNow();
  if (key === "today") {
    const s = isoDate(y, m, day);
    return [s, s];
  }
  if (key === "week") {
    const offsetFromMon = dow === 0 ? 6 : dow - 1;
    const start = isoDate(y, m, day - offsetFromMon);
    const end = isoDate(y, m, day - offsetFromMon + 6);
    return [start, end];
  }
  if (key === "month") {
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return [isoDate(y, m, 1), isoDate(y, m, lastDay)];
  }
  return [`${y}-01-01`, `${y}-12-31`];
}

function readInitialState(
  storageKey: string,
  defaultPreset?: DashboardDatePreset
): { startDate: string; endDate: string; dropdownValues: Record<string, string> } {
  if (typeof window !== "undefined") {
    try {
      const sp = new URLSearchParams(window.location.search);
      const urlFrom = sp.get("from") || "";
      const urlTo = sp.get("to") || "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(urlFrom) && /^\d{4}-\d{2}-\d{2}$/.test(urlTo)) {
        return { startDate: urlFrom, endDate: urlTo, dropdownValues: {} };
      }
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          return {
            startDate: typeof parsed.startDate === "string" ? parsed.startDate : "",
            endDate: typeof parsed.endDate === "string" ? parsed.endDate : "",
            dropdownValues:
              parsed.dropdownValues && typeof parsed.dropdownValues === "object" ? parsed.dropdownValues : {},
          };
        }
      }
    } catch {
      /* ignore storage errors */
    }
  }
  if (defaultPreset && ["today", "week", "month", "year"].includes(defaultPreset)) {
    const [s, e] = computeDatePreset(defaultPreset as PresetKey);
    return { startDate: s, endDate: e, dropdownValues: {} };
  }
  return { startDate: "", endDate: "", dropdownValues: {} };
}

function DropdownControl({
  filter,
  views,
  value,
  email,
  revision,
  onLabelMap,
  onChange,
}: {
  filter: DashboardDropdownFilter;
  views: AppView[];
  value: string;
  email: string;
  revision: number;
  onLabelMap: (id: string, labels: Record<string, string>) => void;
  onChange: (val: string) => void;
}) {
  const { application } = useAuth();
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [hasEmpty, setHasEmpty] = useState(false);

  const validTargets = useMemo(
    () =>
      (filter.targets || [])
        .map((t) => ({ target: t, view: views.find((v) => v.name === t.view) }))
        .filter((x): x is { target: { view: string; column: string }; view: AppView } => Boolean(x.view && x.target.column)),
    [filter.targets, views]
  );

  const targetKey = validTargets.map((x) => `${x.view.table_name}:${x.view.slice_name || ""}:${x.target.column}`).join("|");

  useEffect(() => {
    if (!validTargets.length) {
      setOptions([]);
      setHasEmpty(false);
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      Promise.all(
        validTargets.map(async ({ target, view }) => {
          const params = new URLSearchParams({
            options_for: target.column,
            option_q: query,
            filters: "[]",
          });
          if (view.slice_name) params.set("slice", view.slice_name);
          const r = await fetch(`/api/data/${view.table_name}?${params}`, {
            signal: abort.signal,
            headers: {
              "x-nocode-preview-email": email,
              "x-nocode-app": application,
              "x-nocode-route-app": application,
            },
          });
          if (!r.ok) return { options: [] as Option[], empty: false };
          return (await r.json()) as { options?: Option[]; empty?: boolean };
        })
      )
        .then((results) => {
          if (abort.signal.aborted) return;
          const map = new Map<string, Option>();
          let anyEmpty = false;
          for (const res of results) {
            if (res.empty) anyEmpty = true;
            for (const o of res.options || []) {
              if (!map.has(o.value)) map.set(o.value, o);
            }
          }
          const list = [...map.values()];
          setOptions(list);
          setHasEmpty(anyEmpty);
          const labels: Record<string, string> = {};
          for (const o of list) labels["v:" + o.value] = o.label;
          onLabelMap(filter.id, labels);
        })
        .catch(() => {});
    }, query ? 200 : 0);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [targetKey, query, email, application, revision, filter.id, onLabelMap]);

  const title = filter.label || "ตัวกรอง";
  return (
    <div className="dashboard-filter-dropdown">
      <SearchSelect
        aria-label={title}
        value={value}
        onQueryChange={setQuery}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">ทุก{title}</option>
        {hasEmpty && <option value="__empty__">(ว่าง)</option>}
        {options.map((o) => (
          <option key={o.value} value={"v:" + o.value}>
            {o.label}
          </option>
        ))}
      </SearchSelect>
    </div>
  );
}

export default function DashboardFilterBar({
  dashboardId,
  dateFilter,
  dropdownFilters,
  views,
  email = "",
  revision = 0,
  mobileOpen = false,
  crossFilter = null,
  onClearCrossFilter,
  onActiveCountChange,
  onFiltersChange,
}: {
  dashboardId: string;
  dateFilter: DashboardDateFilter;
  dropdownFilters: DashboardDropdownFilter[];
  views: AppView[];
  email?: string;
  revision?: number;
  mobileOpen?: boolean;
  crossFilter?: DashboardCrossFilter | null;
  onClearCrossFilter?: () => void;
  onActiveCountChange?: (count: number) => void;
  onFiltersChange: (byView: Record<string, DashboardAppliedFilter[]>) => void;
}) {
  const storageKey = `dash_filter_v1_${dashboardId}`;
  const [initDone, setInitDone] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [dropdownValues, setDropdownValues] = useState<Record<string, string>>({});
  const [optionLabels, setOptionLabels] = useState<Record<string, Record<string, string>>>({});

  useEffect(() => {
    const initial = readInitialState(storageKey, dateFilter?.enabled ? dateFilter.default_preset : "");
    setStartDate(initial.startDate);
    setEndDate(initial.endDate);
    setDropdownValues(initial.dropdownValues);
    setInitDone(true);
  }, [storageKey, dateFilter?.enabled, dateFilter?.default_preset]);

  useEffect(() => {
    if (!initDone || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ startDate, endDate, dropdownValues }));
    } catch {
      /* ignore storage errors */
    }
  }, [initDone, storageKey, startDate, endDate, dropdownValues]);

  const handleLabelMap = useMemo(
    () => (id: string, labels: Record<string, string>) => {
      setOptionLabels((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...labels } }));
    },
    []
  );

  const showDate = !!dateFilter?.enabled && (dateFilter.targets || []).some((t) => t.view && t.column);
  const validDropdowns = useMemo(
    () => (dropdownFilters || []).filter((f) => (f.targets || []).some((t) => t.view && t.column)),
    [dropdownFilters]
  );

  const dateError = useMemo(() => {
    if (!showDate) return "";
    if (startDate && !endDate) return "กรุณากรอกวันที่สิ้นสุดด้วย";
    if (!startDate && endDate) return "กรุณากรอกวันที่เริ่มต้นด้วย";
    if (startDate && endDate && endDate < startDate) return "วันที่สิ้นสุดต้องไม่น้อยกว่าวันที่เริ่มต้น";
    return "";
  }, [showDate, startDate, endDate]);

  const activePreset = useMemo<PresetKey | null>(() => {
    if (!startDate || !endDate) return null;
    for (const key of ["today", "week", "month", "year"] as PresetKey[]) {
      const [s, e] = computeDatePreset(key);
      if (startDate === s && endDate === e) return key;
    }
    return null;
  }, [startDate, endDate]);

  const byView = useMemo(() => {
    const map: Record<string, DashboardAppliedFilter[]> = {};
    const push = (viewName: string, f: DashboardAppliedFilter) => {
      if (!map[viewName]) map[viewName] = [];
      map[viewName].push(f);
    };

    if (showDate && startDate && endDate && !dateError) {
      for (const t of dateFilter.targets || []) {
        if (t.view && t.column) {
          push(t.view, { kind: "date_range", column: t.column, start: startDate, end: endDate });
        }
      }
    }

    for (const df of validDropdowns) {
      const raw = dropdownValues[df.id];
      if (!raw) continue;
      const optLabel = optionLabels[df.id]?.[raw];
      for (const t of df.targets || []) {
        if (!t.view || !t.column) continue;
        if (raw === "__empty__") {
          push(t.view, { kind: "empty", column: t.column, ...(optLabel ? { label: optLabel } : {}) });
        } else if (raw.startsWith("v:")) {
          push(t.view, { kind: "eq", column: t.column, value: raw.slice(2), ...(optLabel ? { label: optLabel } : {}) });
        }
      }
    }

    if (crossFilter) {
      for (const v of views) {
        if (v.table_name === crossFilter.table && v.name !== crossFilter.sourceView) {
          push(v.name, { kind: "eq", column: crossFilter.column, value: crossFilter.value, label: crossFilter.label });
        }
      }
    }

    return map;
  }, [showDate, startDate, endDate, dateError, dateFilter, validDropdowns, dropdownValues, optionLabels, crossFilter, views]);

  useEffect(() => {
    onFiltersChange(byView);
  }, [byView, onFiltersChange]);

  const activeCount =
    (showDate && startDate && endDate && !dateError ? 1 : 0) +
    Object.values(dropdownValues).filter(Boolean).length +
    (crossFilter ? 1 : 0);

  useEffect(() => {
    onActiveCountChange?.(activeCount);
  }, [activeCount, onActiveCountChange]);

  const hasControls = showDate || validDropdowns.length > 0;
  const hasAnyValue = Boolean(startDate || endDate || Object.values(dropdownValues).some(Boolean) || crossFilter);

  const handlePreset = (key: PresetKey) => {
    if (activePreset === key) {
      setStartDate("");
      setEndDate("");
      return;
    }
    const [s, e] = computeDatePreset(key);
    setStartDate(s);
    setEndDate(e);
  };

  const clearAll = () => {
    setStartDate("");
    setEndDate("");
    setDropdownValues({});
    onClearCrossFilter?.();
  };

  // Active chips (visible on Desktop, Tablet, and Mobile even when filter panel is collapsed)
  const chips: { key: string; text: string; onRemove: () => void }[] = [];
  if (showDate && startDate && endDate && !dateError) {
    chips.push({
      key: "date",
      text: `${dateLabel(startDate)} – ${dateLabel(endDate)}`,
      onRemove: () => {
        setStartDate("");
        setEndDate("");
      },
    });
  }
  for (const df of validDropdowns) {
    const raw = dropdownValues[df.id];
    if (!raw) continue;
    const displayVal = raw === "__empty__" ? "(ว่าง)" : optionLabels[df.id]?.[raw] || raw.slice(2);
    chips.push({
      key: `dd_${df.id}`,
      text: `${df.label || "ตัวกรอง"}: ${displayVal}`,
      onRemove: () => setDropdownValues((prev) => ({ ...prev, [df.id]: "" })),
    });
  }
  if (crossFilter) {
    chips.push({
      key: "cross",
      text: `กราฟ: ${crossFilter.label}`,
      onRemove: () => onClearCrossFilter?.(),
    });
  }

  if (!hasControls && chips.length === 0) return null;

  return (
    <>
      {hasControls && (
        <div
          className={"dashboard-filter-bar" + (mobileOpen || dateError ? " is-mobile-open" : "")}
          role="region"
          aria-label="ตัวกรองข้อมูล Dashboard"
        >
          <div className="dashboard-filter-row">
            {showDate && (
              <div className="dashboard-date-group">
                <div className="dashboard-date-inputs">
                  <label className="dashboard-date-field">
                    <span>วันที่เริ่มต้น</span>
                    <input
                      type="date"
                      aria-label="วันที่เริ่มต้น"
                      className={!startDate && endDate ? "is-invalid" : undefined}
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </label>
                  <span className="dashboard-date-sep" aria-hidden="true">
                    –
                  </span>
                  <label className="dashboard-date-field">
                    <span>วันที่สิ้นสุด</span>
                    <input
                      type="date"
                      aria-label="วันที่สิ้นสุด"
                      className={
                        (startDate && !endDate) || (startDate && endDate && endDate < startDate)
                          ? "is-invalid"
                          : undefined
                      }
                      value={endDate}
                      min={startDate || undefined}
                      onChange={(e) => setEndDate(e.target.value)}
                    />
                  </label>
                </div>
                {dateFilter.show_presets !== false && (
                  <div className="dashboard-date-presets" role="group" aria-label="ช่วงวันที่ทางลัด">
                    {(
                      [
                        ["today", "วันนี้"],
                        ["week", "สัปดาห์นี้"],
                        ["month", "เดือนนี้"],
                        ["year", "ปีนี้"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        className={"dashboard-preset-btn" + (activePreset === key ? " is-active" : "")}
                        aria-pressed={activePreset === key}
                        onClick={() => handlePreset(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {validDropdowns.map((df) => (
              <DropdownControl
                key={df.id}
                filter={df}
                views={views}
                value={dropdownValues[df.id] || ""}
                email={email}
                revision={revision}
                onLabelMap={handleLabelMap}
                onChange={(val) => setDropdownValues((prev) => ({ ...prev, [df.id]: val }))}
              />
            ))}

            {hasAnyValue && (
              <button type="button" className="dashboard-filter-clear" onClick={clearAll}>
                ล้างตัวกรอง
              </button>
            )}
          </div>

          {dateError && (
            <div className="dashboard-filter-error" role="alert">
              {dateError}
            </div>
          )}
        </div>
      )}

      {chips.length > 0 && (
        <div className="dashboard-active-chips" aria-label="ตัวกรองที่กำลังใช้งาน">
          {chips.map((c) => (
            <span className="dashboard-filter-chip" key={c.key}>
              <span>{c.text}</span>
              <button type="button" aria-label={`ลบตัวกรอง ${c.text}`} onClick={c.onRemove}>
                ×
              </button>
            </span>
          ))}
          {chips.length > 1 && (
            <button type="button" className="dashboard-chip-clear-all" onClick={clearAll}>
              ล้างทั้งหมด
            </button>
          )}
        </div>
      )}
    </>
  );
}
