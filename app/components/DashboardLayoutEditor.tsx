"use client";
import { useEffect, useState } from "react";
import SearchSelect from "./SearchSelect";
import ColumnDragHandle from "./ColumnDragHandle";
import Icon from "./Icon";
import IconPicker from "./IconPicker";
import { useAuth } from "./AuthProvider";
import type { AppView } from "@/lib/views";
import type { Column } from "@/lib/columns";
import {
  displaySettings,
  type DashboardDateFilter,
  type DashboardDatePreset,
  type DashboardDropdownFilter,
  type DashboardFilterTarget,
  type DashboardKpiCard,
  type ViewDisplay,
} from "@/lib/view-display";
import { DASHBOARD_PANEL_SIZES } from "@/lib/dashboard-layout";

type TableMeta = { name: string; label: string; columns: Column[] };

function canDropdownColumn(c: Column) {
  return !c.is_virtual && !["image", "signature", "file", "list", "enumlist", "longtext", "latlong"].includes(c.type);
}

function isNumericColumn(c: Column) {
  return ["number", "decimal", "price", "percent", "rating"].includes(c.type);
}

export default function DashboardLayoutEditor({
  view,
  views,
  busy,
  onChange,
  defaultsMode,
  defaults,
}: {
  view: AppView;
  views: AppView[];
  busy: boolean;
  onChange: (value: ViewDisplay) => void;
  defaultsMode: boolean;
  defaults?: ViewDisplay;
}) {
  const { application } = useAuth();
  const [tablesByName, setTablesByName] = useState<Record<string, TableMeta>>({});
  const [kpiUploading, setKpiUploading] = useState<number | null>(null);

  useEffect(() => {
    if (defaultsMode) return;
    let active = true;
    fetch("/api/tables", {
      headers: { "x-nocode-app": application, "x-nocode-route-app": application },
    })
      .then((r) => (r.ok ? r.json() : []))
      .then((list) => {
        if (!active || !Array.isArray(list)) return;
        const map: Record<string, TableMeta> = {};
        for (const t of list) if (t?.name) map[t.name] = t;
        setTablesByName(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [application, defaultsMode]);

  const d = displaySettings(view.display, defaults);
  const patch = (p: Partial<ViewDisplay>) => onChange({ ...view.display, ...p });

  const candidates = views.filter(
    (v) => v.name !== view.name && v.position !== "inline" && ["list", "table", "map", "chart", "calendar"].includes(v.kind)
  );
  const entries = [
    ...d.dashboard_views.map((name) => {
      const found = candidates.find((v) => v.name === name);
      return { name, label: found?.label || name, table_name: found?.table_name || "" };
    }),
    ...candidates.filter((v) => !d.dashboard_views.includes(v.name)),
  ];
  const selectedViews = d.dashboard_views
    .map((name) => candidates.find((v) => v.name === name))
    .filter((v): v is AppView => Boolean(v));

  const dateFilter: DashboardDateFilter = d.dashboard_date_filter || {
    enabled: false,
    show_presets: true,
    default_preset: "",
    targets: [],
  };
  const dropdownFilters: DashboardDropdownFilter[] = d.dashboard_dropdown_filters || [];
  const kpiCards: DashboardKpiCard[] = d.dashboard_kpi_cards || [];
  const searchViews: string[] = d.dashboard_search_views || [];
  const hiddenHeaders: string[] = d.dashboard_hidden_headers || [];

  const move = (name: string, target: string) => {
    const from = d.dashboard_views.indexOf(name);
    const to = d.dashboard_views.indexOf(target);
    if (busy || from < 0 || to < 0 || from === to) return;
    const next = [...d.dashboard_views];
    next.splice(to, 0, ...next.splice(from, 1));
    patch({ dashboard_views: next });
  };

  const toggleView = (viewName: string, checked: boolean) => {
    const next = checked ? [...d.dashboard_views, viewName] : d.dashboard_views.filter((n) => n !== viewName);
    const allowed = new Set(next);
    patch({
      dashboard_views: next,
      dashboard_panel_sizes: Object.fromEntries(
        Object.entries(d.dashboard_panel_sizes).filter(([name]) => allowed.has(name))
      ),
      dashboard_date_filter: {
        ...dateFilter,
        targets: (dateFilter.targets || []).filter((t) => allowed.has(t.view)),
      },
      dashboard_dropdown_filters: dropdownFilters.map((f) => ({
        ...f,
        targets: (f.targets || []).filter((t) => allowed.has(t.view)),
      })),
      dashboard_search_views: searchViews.filter((n) => allowed.has(n)),
      dashboard_hidden_headers: hiddenHeaders.filter((n) => allowed.has(n)),
      dashboard_kpi_cards: kpiCards.filter((c) => !c.view || allowed.has(c.view)),
    });
  };

  const columnsOfView = (viewName: string, mode: "date" | "dropdown" | "numeric") => {
    const targetView = selectedViews.find((v) => v.name === viewName);
    if (!targetView) return [];
    const cols = tablesByName[targetView.table_name]?.columns || [];
    if (mode === "date") return cols.filter((c) => ["date", "datetime"].includes(c.type));
    if (mode === "numeric") return cols.filter(isNumericColumn);
    return cols.filter(canDropdownColumn);
  };

  const updateDateFilter = (next: Partial<DashboardDateFilter>) => {
    patch({ dashboard_date_filter: { ...dateFilter, ...next } });
  };

  const addDateTarget = () => {
    const used = new Set((dateFilter.targets || []).map((t) => t.view));
    const firstAvail = selectedViews.find((v) => !used.has(v.name));
    if (!firstAvail) return;
    const dateCols = columnsOfView(firstAvail.name, "date");
    updateDateFilter({
      targets: [...(dateFilter.targets || []), { view: firstAvail.name, column: dateCols[0]?.name || "" }],
    });
  };

  const updateDateTarget = (idx: number, next: Partial<DashboardFilterTarget>) => {
    const targets = [...(dateFilter.targets || [])];
    const current = targets[idx];
    if (!current) return;
    const merged = { ...current, ...next };
    if (next.view && next.view !== current.view) {
      const dateCols = columnsOfView(next.view, "date");
      merged.column = dateCols[0]?.name || "";
    }
    targets[idx] = merged;
    updateDateFilter({ targets });
  };

  const removeDateTarget = (idx: number) => {
    updateDateFilter({ targets: (dateFilter.targets || []).filter((_, i) => i !== idx) });
  };

  const addDropdownFilter = () => {
    if (dropdownFilters.length >= 8) return;
    const firstView = selectedViews[0];
    const cols = firstView ? columnsOfView(firstView.name, "dropdown") : [];
    const firstCol = cols[0];
    const next: DashboardDropdownFilter = {
      id: `df_${Date.now().toString(36)}`,
      label: firstCol?.label || `ตัวกรองที่ ${dropdownFilters.length + 1}`,
      targets: firstView ? [{ view: firstView.name, column: firstCol?.name || "" }] : [],
    };
    patch({ dashboard_dropdown_filters: [...dropdownFilters, next] });
  };

  const updateDropdown = (idx: number, next: Partial<DashboardDropdownFilter>) => {
    patch({
      dashboard_dropdown_filters: dropdownFilters.map((f, i) => (i === idx ? { ...f, ...next } : f)),
    });
  };

  const removeDropdown = (idx: number) => {
    patch({ dashboard_dropdown_filters: dropdownFilters.filter((_, i) => i !== idx) });
  };

  const addKpiCard = () => {
    if (kpiCards.length >= 8 || !selectedViews.length) return;
    const firstView = selectedViews[0];
    const next: DashboardKpiCard = {
      id: `kpi_${Date.now().toString(36)}`,
      view: firstView.name,
      label: firstView.label,
      aggregate: "count",
      column: "",
      prefix: "",
      suffix: "",
      color: "#2563eb",
      color_end: "",
      style: "plain",
      accent_pos: "top",
      icon: "",
      icon_image: "",
      icon_position: "left",
      value_size: "md",
      align: "left",
    };
    patch({ dashboard_kpi_cards: [...kpiCards, next] });
  };

  const updateKpiCard = (idx: number, next: Partial<DashboardKpiCard>) => {
    patch({
      dashboard_kpi_cards: kpiCards.map((c, i) => (i === idx ? { ...c, ...next } : c)),
    });
  };

  const removeKpiCard = (idx: number) => {
    patch({ dashboard_kpi_cards: kpiCards.filter((_, i) => i !== idx) });
  };

  const choose = (
    label: string,
    key: "dashboard_layout" | "dashboard_columns",
    options: readonly (readonly [string | number, string])[]
  ) => (
    <label className="field">
      {label}
      <SearchSelect
        aria-label={label}
        disabled={busy}
        value={String(d[key])}
        onChange={(e) => patch({ [key]: key === "dashboard_columns" ? Number(e.target.value) : e.target.value })}
      >
        {options.map(([value, title]) => (
          <option key={value} value={value}>
            {title}
          </option>
        ))}
      </SearchSelect>
    </label>
  );

  const number = (
    label: string,
    key: "dashboard_gap" | "dashboard_height" | "dashboard_min_width",
    min: number,
    max: number
  ) => (
    <label className="field">
      {label}
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        disabled={busy}
        value={d[key]}
        onChange={(e) => patch({ [key]: Number(e.target.value) })}
      />
      <small className="hint">
        {min}–{max} px
      </small>
    </label>
  );

  return (
    <div className="dashboard-layout-settings">
      {choose("การเรียงหน้าแดชบอร์ด", "dashboard_layout", [
        ["auto", "อัตโนมัติตามพื้นที่หน้าจอ"],
        ["stack", "ต่อกันแนวตั้ง"],
        ["grid", "ตารางหลายช่อง"],
        ["tabs", "แท็บสลับหน้า"],
      ])}
      {["auto", "grid"].includes(d.dashboard_layout) &&
        choose("จำนวนช่องแดชบอร์ดบนคอมพิวเตอร์", "dashboard_columns", [
          [1, "สูงสุด 1 ช่อง"],
          [2, "สูงสุด 2 ช่อง"],
          [3, "สูงสุด 3 ช่อง"],
        ])}
      {d.dashboard_layout === "auto" && number("ความกว้างขั้นต่ำของช่องแดชบอร์ด", "dashboard_min_width", 240, 640)}
      <label className="display-check">
        <input
          type="checkbox"
          disabled={busy}
          checked={d.dashboard_mobile_tabs}
          onChange={(e) => patch({ dashboard_mobile_tabs: e.target.checked })}
        />
        ใช้แท็บบนมือถือ
      </label>
      <p className="hint">
        คำนวณจากพื้นที่ Dashboard จริง รวมเมื่อเปิด Sidebar หรือ Preview · บนมือถือไม่ขยายช่องตามขนาดใหญ่/กว้าง/สูง
      </p>

      {!defaultsMode && (
        <>
          <p className="hint">
            เลือกแล้ว {d.dashboard_views.length}/8 View · ลากปุ่มด้านหน้าเพื่อจัดลำดับ และเลือกขนาดด้านขวา
          </p>
          <div
            className="dashboard-pick-list dashboard-view-picker"
            data-column-sort
            role="group"
            aria-label="เลือก View และจัดลำดับแดชบอร์ด"
          >
            {entries.map((v) => {
              const i = d.dashboard_views.indexOf(v.name);
              const selected = i >= 0;
              return (
                <div
                  className={"dashboard-layout-entry" + (selected ? " selected" : "")}
                  key={v.name}
                  data-column-key={selected ? v.name : undefined}
                >
                  <ColumnDragHandle name={v.name} disabled={busy || !selected} onMove={(target) => move(v.name, target)} />
                  <label className="dashboard-entry-label">
                    <input
                      type="checkbox"
                      aria-label={"เลือก View " + v.label}
                      disabled={busy || (!selected && d.dashboard_views.length >= 8)}
                      checked={selected}
                      onChange={(e) => toggleView(v.name, e.target.checked)}
                    />
                    <span className="dashboard-entry-name">
                      <strong title={v.label}>
                        {selected ? i + 1 + ". " : ""}
                        {v.label}
                      </strong>
                      <small title={v.table_name}>{v.table_name}</small>
                    </span>
                  </label>
                  {selected && (
                    <>
                      <button
                        type="button"
                        className="dashboard-entry-move"
                        disabled={busy || i === 0}
                        aria-label={"เลื่อน View " + v.name + " ขึ้น"}
                        onClick={() => move(v.name, d.dashboard_views[i - 1])}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="dashboard-entry-move"
                        disabled={busy || i === d.dashboard_views.length - 1}
                        aria-label={"เลื่อน View " + v.name + " ลง"}
                        onClick={() => move(v.name, d.dashboard_views[i + 1])}
                      >
                        ↓
                      </button>
                      <SearchSelect
                        aria-label={"ขนาดช่อง " + v.label}
                        disabled={busy || !["grid", "auto"].includes(d.dashboard_layout)}
                        value={d.dashboard_panel_sizes[v.name] || "small"}
                        onChange={(e) =>
                          patch({
                            dashboard_panel_sizes: {
                              ...d.dashboard_panel_sizes,
                              [v.name]: e.target.value as (typeof DASHBOARD_PANEL_SIZES)[number][0],
                            },
                          })
                        }
                      >
                        {DASHBOARD_PANEL_SIZES.map(([size, title]) => (
                          <option key={size} value={size}>
                            {title}
                          </option>
                        ))}
                      </SearchSelect>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <p className="hint">ขนาดกว้าง/ใหญ่ใช้ 2 คอลัมน์เมื่อมีพื้นที่ ส่วนสูง/ใหญ่ใช้ความสูง 2 แถว</p>

          {/* === Dashboard Filters Section === */}
          <div className="dashboard-filter-editor">
            <label className="display-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={!!d.dashboard_filters_enabled}
                onChange={(e) => patch({ dashboard_filters_enabled: e.target.checked })}
              />
              เปิดใช้แถบตัวกรอง (Filter) ด้านบน Dashboard
            </label>

            {d.dashboard_filters_enabled && (
              <div className="dashboard-filter-editor-body">
                {selectedViews.length === 0 && (
                  <p className="hint">กรุณาเลือก View ใน Dashboard ด้านบนก่อน จึงจะเชื่อมตัวกรองได้</p>
                )}

                {/* 1. Date Range Filter */}
                <div className="dashboard-filter-box">
                  <div className="dashboard-filter-box-head">
                    <label className="display-check">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={!!dateFilter.enabled}
                        onChange={(e) => updateDateFilter({ enabled: e.target.checked })}
                      />
                      <strong>ตัวกรองช่วงวันที่ (วันที่เริ่มต้น – วันที่สิ้นสุด)</strong>
                    </label>
                    {dateFilter.enabled && (
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || (dateFilter.targets || []).length >= selectedViews.length}
                        onClick={addDateTarget}
                      >
                        + เชื่อม View
                      </button>
                    )}
                  </div>

                  {dateFilter.enabled && (
                    <div className="dashboard-filter-sub">
                      <label className="display-check">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={dateFilter.show_presets !== false}
                          onChange={(e) => updateDateFilter({ show_presets: e.target.checked })}
                        />
                        แสดงปุ่มทางลัด (วันนี้ · สัปดาห์นี้ · เดือนนี้ · ปีนี้)
                      </label>
                      <div className="field" style={{ margin: 0 }}>
                        <label>
                          ช่วงวันที่เริ่มต้นอัตโนมัติเมื่อเปิดหน้า
                          <select
                            aria-label="ช่วงวันที่เริ่มต้นอัตโนมัติ"
                            disabled={busy}
                            value={dateFilter.default_preset || ""}
                            onChange={(e) => updateDateFilter({ default_preset: e.target.value as DashboardDatePreset })}
                          >
                            <option value="">ไม่กำหนด (แสดงทั้งหมด)</option>
                            <option value="today">วันนี้</option>
                            <option value="week">สัปดาห์นี้ (จันทร์–อาทิตย์)</option>
                            <option value="month">เดือนนี้</option>
                            <option value="year">ปีนี้</option>
                          </select>
                        </label>
                      </div>
                      <small className="hint">
                        ถ้าไม่ระบุวันที่จะแสดงทั้งหมด · หากระบุวันที่เริ่มต้น ระบบจะบังคับให้กรอกวันที่สิ้นสุดด้วยก่อนกรอง
                      </small>

                      {(dateFilter.targets || []).length === 0 ? (
                        <small className="hint">ยังไม่ได้เชื่อม View ใด — กด "+ เชื่อม View" เพื่อระบุ View และคอลัมน์วันที่</small>
                      ) : (
                        <div className="dashboard-filter-targets">
                          {(dateFilter.targets || []).map((t, idx) => {
                            const usedOther = new Set(
                              (dateFilter.targets || []).filter((_, i) => i !== idx).map((x) => x.view)
                            );
                            const dateCols = columnsOfView(t.view, "date");
                            return (
                              <div className="dashboard-filter-target-row" key={`${t.view}-${idx}`}>
                                <select
                                  aria-label={`View ตัวกรองวันที่ ${idx + 1}`}
                                  disabled={busy}
                                  value={t.view}
                                  onChange={(e) => updateDateTarget(idx, { view: e.target.value })}
                                >
                                  {selectedViews
                                    .filter((v) => v.name === t.view || !usedOther.has(v.name))
                                    .map((v) => (
                                      <option key={v.name} value={v.name}>
                                        {v.label}
                                      </option>
                                    ))}
                                </select>
                                <select
                                  aria-label={`คอลัมน์วันที่ ${idx + 1}`}
                                  disabled={busy}
                                  value={t.column}
                                  onChange={(e) => updateDateTarget(idx, { column: e.target.value })}
                                >
                                  <option value="">— เลือกคอลัมน์วันที่ —</option>
                                  {dateCols.map((c) => (
                                    <option key={c.name} value={c.name}>
                                      {c.label} ({c.type})
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="chart-kpi-del-btn"
                                  aria-label={`ลบการเชื่อมวันที่ ${idx + 1}`}
                                  title="ลบ"
                                  disabled={busy}
                                  onClick={() => removeDateTarget(idx)}
                                >
                                  ×
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 2. Custom Dropdown Filters */}
                <div className="dashboard-filter-box">
                  <div className="dashboard-filter-box-head">
                    <strong>ตัวกรองดรอปดาวน์ ({dropdownFilters.length}/8)</strong>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || dropdownFilters.length >= 8 || selectedViews.length === 0}
                      onClick={addDropdownFilter}
                    >
                      + เพิ่มตัวกรองดรอปดาวน์
                    </button>
                  </div>

                  {dropdownFilters.length === 0 ? (
                    <small className="hint">
                      เพิ่มช่องดรอปดาวน์เพื่อกรองข้อมูลตามคอลัมน์เฉพาะ View ที่เลือกใน Dashboard ได้หลายช่อง
                    </small>
                  ) : (
                    <div className="chart-kpi-editor" style={{ margin: "6px 0 0" }}>
                      {dropdownFilters.map((df, idx) => {
                        const usedViews = new Set((df.targets || []).map((t) => t.view));
                        const addTarget = () => {
                          const avail = selectedViews.find((v) => !usedViews.has(v.name));
                          if (!avail) return;
                          const cols = columnsOfView(avail.name, "dropdown");
                          updateDropdown(idx, {
                            targets: [...(df.targets || []), { view: avail.name, column: cols[0]?.name || "" }],
                          });
                        };
                        const updateTarget = (tIdx: number, next: Partial<DashboardFilterTarget>) => {
                          const targets = [...(df.targets || [])];
                          const cur = targets[tIdx];
                          if (!cur) return;
                          const merged = { ...cur, ...next };
                          if (next.view && next.view !== cur.view) {
                            const cols = columnsOfView(next.view, "dropdown");
                            merged.column = cols[0]?.name || "";
                          }
                          targets[tIdx] = merged;
                          updateDropdown(idx, { targets });
                        };
                        const removeTarget = (tIdx: number) => {
                          updateDropdown(idx, { targets: (df.targets || []).filter((_, i) => i !== tIdx) });
                        };

                        return (
                          <details
                            className="chart-kpi-full-card"
                            key={df.id}
                            open={idx === dropdownFilters.length - 1}
                          >
                            <summary className="chart-kpi-full-summary">
                              <strong className="chart-kpi-sum-title">
                                {df.label || `ตัวกรองที่ ${idx + 1}`}
                              </strong>
                              <span className="badge">{(df.targets || []).length} View</span>
                              <button
                                type="button"
                                className="chart-kpi-del-btn"
                                aria-label={`ลบตัวกรอง ${idx + 1}`}
                                title="ลบตัวกรอง"
                                disabled={busy}
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  removeDropdown(idx);
                                }}
                              >
                                ×
                              </button>
                            </summary>
                            <div className="chart-kpi-full-body">
                              <div className="field">
                                <label>
                                  ชื่อตัวกรอง (Label)
                                  <input
                                    aria-label={`ชื่อตัวกรอง ${idx + 1}`}
                                    maxLength={60}
                                    disabled={busy}
                                    value={df.label}
                                    placeholder="เช่น ประเภทการตรวจ, เกรดรถ"
                                    onChange={(e) => updateDropdown(idx, { label: e.target.value })}
                                  />
                                </label>
                              </div>

                              <div className="dashboard-filter-box-head">
                                <small className="hint" style={{ margin: 0 }}>
                                  View และคอลัมน์ที่จะกรอง (เฉพาะ View ที่เลือกใน Dashboard)
                                </small>
                                <button
                                  type="button"
                                  disabled={busy || (df.targets || []).length >= selectedViews.length}
                                  onClick={addTarget}
                                >
                                  + เชื่อม View
                                </button>
                              </div>

                              {(df.targets || []).length === 0 ? (
                                <small className="hint">ยังไม่ได้เชื่อม View</small>
                              ) : (
                                <div className="dashboard-filter-targets">
                                  {(df.targets || []).map((t, tIdx) => {
                                    const usedOther = new Set(
                                      (df.targets || []).filter((_, i) => i !== tIdx).map((x) => x.view)
                                    );
                                    const cols = columnsOfView(t.view, "dropdown");
                                    return (
                                      <div className="dashboard-filter-target-row" key={`${t.view}-${tIdx}`}>
                                        <select
                                          aria-label={`View ดรอปดาวน์ ${idx + 1}-${tIdx + 1}`}
                                          disabled={busy}
                                          value={t.view}
                                          onChange={(e) => updateTarget(tIdx, { view: e.target.value })}
                                        >
                                          {selectedViews
                                            .filter((v) => v.name === t.view || !usedOther.has(v.name))
                                            .map((v) => (
                                              <option key={v.name} value={v.name}>
                                                {v.label}
                                              </option>
                                            ))}
                                        </select>
                                        <select
                                          aria-label={`คอลัมน์ดรอปดาวน์ ${idx + 1}-${tIdx + 1}`}
                                          disabled={busy}
                                          value={t.column}
                                          onChange={(e) => updateTarget(tIdx, { column: e.target.value })}
                                        >
                                          <option value="">— เลือกคอลัมน์ —</option>
                                          {cols.map((c) => (
                                            <option key={c.name} value={c.name}>
                                              {c.label}
                                            </option>
                                          ))}
                                        </select>
                                        <button
                                          type="button"
                                          className="chart-kpi-del-btn"
                                          aria-label={`ลบการเชื่อม ${tIdx + 1}`}
                                          title="ลบ"
                                          disabled={busy}
                                          onClick={() => removeTarget(tIdx)}
                                        >
                                          ×
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </details>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* === Global Dashboard KPI Row === */}
          <div className="dashboard-filter-editor">
            <div className="dashboard-filter-box-head">
              <strong>แถบการ์ด KPI รวมด้านบน Dashboard ({kpiCards.length}/8)</strong>
              <button
                type="button"
                className="primary"
                disabled={busy || kpiCards.length >= 8 || selectedViews.length === 0}
                onClick={addKpiCard}
              >
                + เพิ่มการ์ด KPI รวม
              </button>
            </div>
            <small className="hint" style={{ margin: 0 }}>
              แสดงแถวการ์ดสรุปตัวเลขรวมด้านบนสุดของ Dashboard อัปเดตตามตัวกรองวันที่และดรอปดาวน์อัตโนมัติ
            </small>

            {kpiCards.length > 0 && (
              <div className="chart-kpi-editor" style={{ margin: "4px 0 0" }}>
                {kpiCards.map((card, idx) => {
                  const numCols = columnsOfView(card.view, "numeric");
                  const aggText = { count: "Count", sum: "Sum", avg: "Avg", max: "Max", min: "Min" }[card.aggregate];
                  async function uploadIcon(file: File) {
                    setKpiUploading(idx);
                    try {
                      const fd = new FormData();
                      fd.set("file", file);
                      fd.set("purpose", "kpi_icon");
                      const r = await fetch("/api/images", { method: "POST", body: fd });
                      const j = await r.json();
                      if (r.ok && j.url) updateKpiCard(idx, { icon_image: j.url });
                    } finally {
                      setKpiUploading(null);
                    }
                  }
                  return (
                    <details className="chart-kpi-full-card" key={card.id} open={idx === kpiCards.length - 1}>
                      <summary className="chart-kpi-full-summary">
                        <span className="chart-kpi-swatch" style={{ background: card.color || "var(--accent)" }} />
                        {card.icon_image ? (
                          <img className="chart-kpi-mini-img" src={card.icon_image} alt="" />
                        ) : card.icon ? (
                          <Icon name={card.icon as any} width="15" height="15" />
                        ) : null}
                        <strong className="chart-kpi-sum-title">{card.label || `การ์ดที่ ${idx + 1}`}</strong>
                        <span className="badge">{aggText}</span>
                        <button
                          type="button"
                          className="chart-kpi-del-btn"
                          aria-label={`ลบการ์ด KPI รวม ${idx + 1}`}
                          title="ลบการ์ด"
                          disabled={busy}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            removeKpiCard(idx);
                          }}
                        >
                          ×
                        </button>
                      </summary>
                      <div className="chart-kpi-full-body">
                        <div className="chart-kpi-grid-2">
                          <div className="field">
                            <label>
                              ชื่อการ์ด
                              <input
                                aria-label={`ชื่อการ์ด KPI รวม ${idx + 1}`}
                                maxLength={80}
                                disabled={busy}
                                value={card.label}
                                placeholder="เช่น ยอดตรวจทั้งหมด"
                                onChange={(e) => updateKpiCard(idx, { label: e.target.value })}
                              />
                            </label>
                          </div>
                          <div className="field">
                            <label>
                              View แหล่งข้อมูล
                              <select
                                aria-label={`View การ์ด KPI รวม ${idx + 1}`}
                                disabled={busy}
                                value={card.view}
                                onChange={(e) => updateKpiCard(idx, { view: e.target.value, column: "" })}
                              >
                                <option value="">— เลือก View —</option>
                                {selectedViews.map((v) => (
                                  <option key={v.name} value={v.name}>
                                    {v.label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>
                        </div>

                        <div className="chart-kpi-grid-2">
                          <div className="field">
                            <label>
                              วิธีสรุป
                              <select
                                aria-label={`วิธีสรุป KPI รวม ${idx + 1}`}
                                disabled={busy}
                                value={card.aggregate}
                                onChange={(e) =>
                                  updateKpiCard(idx, {
                                    aggregate: e.target.value as DashboardKpiCard["aggregate"],
                                    column: e.target.value === "count" ? "" : card.column,
                                  })
                                }
                              >
                                <option value="count">นับรายการ (Count)</option>
                                <option value="sum">ผลรวม (Sum)</option>
                                <option value="avg">ค่าเฉลี่ย (Average)</option>
                                <option value="max">ค่าสูงสุด (Max)</option>
                                <option value="min">ค่าต่ำสุด (Min)</option>
                              </select>
                            </label>
                          </div>
                          {card.aggregate !== "count" && (
                            <div className="field">
                              <label>
                                คอลัมน์ตัวเลข
                                <select
                                  aria-label={`คอลัมน์ KPI รวม ${idx + 1}`}
                                  disabled={busy}
                                  value={card.column || ""}
                                  onChange={(e) => updateKpiCard(idx, { column: e.target.value })}
                                >
                                  <option value="">— เลือกคอลัมน์ตัวเลข —</option>
                                  {numCols.map((c) => (
                                    <option key={c.name} value={c.name}>
                                      {c.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </div>
                          )}
                        </div>

                        <div className="chart-kpi-grid-2">
                          <div className="field">
                            <label>
                              คำนำหน้า (Prefix)
                              <input
                                maxLength={20}
                                disabled={busy}
                                value={card.prefix || ""}
                                placeholder="เช่น ฿"
                                onChange={(e) => updateKpiCard(idx, { prefix: e.target.value })}
                              />
                            </label>
                          </div>
                          <div className="field">
                            <label>
                              หน่วยต่อท้าย (Suffix)
                              <input
                                maxLength={20}
                                disabled={busy}
                                value={card.suffix || ""}
                                placeholder="เช่น คัน, รายการ"
                                onChange={(e) => updateKpiCard(idx, { suffix: e.target.value })}
                              />
                            </label>
                          </div>
                        </div>

                        <div className="chart-kpi-grid-2">
                          <div className="field">
                            <label>
                              รูปแบบพื้นหลัง
                              <select
                                disabled={busy}
                                value={card.style || "plain"}
                                onChange={(e) =>
                                  updateKpiCard(idx, { style: e.target.value as DashboardKpiCard["style"] })
                                }
                              >
                                <option value="plain">พื้นขาว · แถบสี</option>
                                <option value="soft">พื้นสีอ่อน (Soft)</option>
                                <option value="gradient">พื้นหลังไล่เฉด (Gradient)</option>
                                <option value="filled">พื้นสีเต็มการ์ด (Filled)</option>
                              </select>
                            </label>
                          </div>
                          <div className="field">
                            <label>
                              ตำแหน่งแถบสี
                              <select
                                disabled={busy || ["gradient", "filled"].includes(card.style || "plain")}
                                value={card.accent_pos || "top"}
                                onChange={(e) =>
                                  updateKpiCard(idx, { accent_pos: e.target.value as DashboardKpiCard["accent_pos"] })
                                }
                              >
                                <option value="top">ด้านบน</option>
                                <option value="left">ด้านซ้าย</option>
                                <option value="right">ด้านขวา</option>
                                <option value="none">ไม่มีแถบสี</option>
                              </select>
                            </label>
                          </div>
                        </div>

                        <div className="chart-kpi-grid-2">
                          <div className="field">
                            <label>
                              สีหลัก (#RRGGBB)
                              <span className="decoration-color-input">
                                <input
                                  maxLength={7}
                                  disabled={busy}
                                  placeholder="#2563eb"
                                  value={card.color || ""}
                                  onChange={(e) => updateKpiCard(idx, { color: e.target.value })}
                                />
                                <input
                                  type="color"
                                  disabled={busy}
                                  value={/^#[a-f0-9]{6}$/i.test(card.color || "") ? card.color! : "#2563eb"}
                                  onChange={(e) => updateKpiCard(idx, { color: e.target.value })}
                                />
                              </span>
                            </label>
                          </div>
                          {card.style === "gradient" ? (
                            <div className="field">
                              <label>
                                สีปลายทาง Gradient
                                <span className="decoration-color-input">
                                  <input
                                    maxLength={7}
                                    disabled={busy}
                                    placeholder="อัตโนมัติ"
                                    value={card.color_end || ""}
                                    onChange={(e) => updateKpiCard(idx, { color_end: e.target.value })}
                                  />
                                  <input
                                    type="color"
                                    disabled={busy}
                                    value={/^#[a-f0-9]{6}$/i.test(card.color_end || "") ? card.color_end! : "#7c3aed"}
                                    onChange={(e) => updateKpiCard(idx, { color_end: e.target.value })}
                                  />
                                </span>
                              </label>
                            </div>
                          ) : (
                            <div className="field">
                              <label>
                                ขนาดตัวเลข
                                <select
                                  disabled={busy}
                                  value={card.value_size || "md"}
                                  onChange={(e) =>
                                    updateKpiCard(idx, { value_size: e.target.value as DashboardKpiCard["value_size"] })
                                  }
                                >
                                  <option value="sm">เล็ก (18px)</option>
                                  <option value="md">กลาง (22px)</option>
                                  <option value="lg">ใหญ่ (28px)</option>
                                  <option value="xl">ใหญ่มาก (34px)</option>
                                </select>
                              </label>
                            </div>
                          )}
                        </div>

                        <div className="chart-kpi-grid-2">
                          {card.style === "gradient" && (
                            <div className="field">
                              <label>
                                ขนาดตัวเลข
                                <select
                                  disabled={busy}
                                  value={card.value_size || "md"}
                                  onChange={(e) =>
                                    updateKpiCard(idx, { value_size: e.target.value as DashboardKpiCard["value_size"] })
                                  }
                                >
                                  <option value="sm">เล็ก (18px)</option>
                                  <option value="md">กลาง (22px)</option>
                                  <option value="lg">ใหญ่ (28px)</option>
                                  <option value="xl">ใหญ่มาก (34px)</option>
                                </select>
                              </label>
                            </div>
                          )}
                          <div className="field">
                            <label>
                              การจัดแนวข้อความ
                              <select
                                disabled={busy}
                                value={card.align || "left"}
                                onChange={(e) => updateKpiCard(idx, { align: e.target.value as DashboardKpiCard["align"] })}
                              >
                                <option value="left">ชิดซ้าย</option>
                                <option value="center">กึ่งกลาง</option>
                                <option value="right">ชิดขวา</option>
                              </select>
                            </label>
                          </div>
                          <div className="field">
                            <label>
                              ตำแหน่งไอคอน
                              <select
                                disabled={busy}
                                value={card.icon_position || "left"}
                                onChange={(e) =>
                                  updateKpiCard(idx, { icon_position: e.target.value as DashboardKpiCard["icon_position"] })
                                }
                              >
                                <option value="left">ด้านซ้าย</option>
                                <option value="right">ด้านขวา</option>
                                <option value="top">ด้านบน</option>
                              </select>
                            </label>
                          </div>
                        </div>

                        <div className="field">
                          <label>รูปภาพไอคอน (URL หรืออัปโหลด)</label>
                          <div className="chart-kpi-img-row">
                            <input
                              maxLength={500}
                              disabled={busy}
                              placeholder="https://... หรืออัปโหลดรูป"
                              value={card.icon_image || ""}
                              onChange={(e) => updateKpiCard(idx, { icon_image: e.target.value })}
                            />
                            <label className="button chart-kpi-upload-btn">
                              {kpiUploading === idx ? "กำลังอัปโหลด…" : "อัปโหลดรูป"}
                              <input
                                type="file"
                                accept="image/*"
                                hidden
                                disabled={busy || kpiUploading === idx}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = "";
                                  if (f) void uploadIcon(f);
                                }}
                              />
                            </label>
                            {card.icon_image && (
                              <button type="button" disabled={busy} onClick={() => updateKpiCard(idx, { icon_image: "" })}>
                                ล้าง
                              </button>
                            )}
                          </div>
                        </div>

                        <details className="decoration-icon-settings">
                          <summary>
                            {card.icon && <Icon name={card.icon as any} width="16" height="16" />}
                            เลือกไอคอนการ์ด{card.icon && <small> · {card.icon}</small>}
                          </summary>
                          <IconPicker value={card.icon || ""} disabled={busy} onChange={(icon) => updateKpiCard(idx, { icon })} />
                          {card.icon && (
                            <button type="button" disabled={busy} onClick={() => updateKpiCard(idx, { icon: "" })}>
                              ไม่แสดงไอคอน
                            </button>
                          )}
                        </details>
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
          </div>

          {/* === BI & Toolbar Controls === */}
          <div className="dashboard-filter-editor">
            <strong>ตัวเลือก BI และเครื่องมือ Dashboard</strong>
            <label className="display-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={!!d.dashboard_cross_filter}
                onChange={(e) => patch({ dashboard_cross_filter: e.target.checked })}
              />
              เปิดใช้ Interactive Cross-Filtering (กดแท่ง/ชิ้นกราฟเพื่อกรองทั้ง Dashboard)
            </label>
            <label className="display-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={d.dashboard_show_refresh !== false}
                onChange={(e) => patch({ dashboard_show_refresh: e.target.checked })}
              />
              แสดงปุ่มรีเฟรชทุก Panel และเวลาอัปเดตล่าสุด
            </label>
            <label className="display-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={!!d.dashboard_show_print}
                onChange={(e) => patch({ dashboard_show_print: e.target.checked })}
              />
              แสดงปุ่มพิมพ์ / บันทึก PDF รายงาน
            </label>

            {selectedViews.length > 0 && (
              <>
                <details className="dashboard-sub-details">
                  <summary>
                    จำกัด View ที่เชื่อมกับช่องค้นหาหลัก
                    <small> · {searchViews.length ? `${searchViews.length} View` : "ทุก View"}</small>
                  </summary>
                  <small className="hint">
                    ไม่เลือกเลย = ค้นหาทุก View · หากเลือกเฉพาะบาง View (เช่น ตาราง) กราฟที่ไม่ได้เลือกจะไม่เปลี่ยนตามช่องค้นหา
                  </small>
                  <div className="dashboard-check-grid">
                    {selectedViews.map((v) => {
                      const checked = searchViews.includes(v.name);
                      return (
                        <label className="display-check" key={v.name}>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={checked}
                            onChange={(e) =>
                              patch({
                                dashboard_search_views: e.target.checked
                                  ? [...searchViews, v.name]
                                  : searchViews.filter((n) => n !== v.name),
                              })
                            }
                          />
                          <span>{v.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </details>

                <details className="dashboard-sub-details">
                  <summary>
                    ซ่อนแถบหัวข้อและปุ่มขยายของ Panel
                    <small> · {hiddenHeaders.length ? `ซ่อน ${hiddenHeaders.length} View` : "แสดงทั้งหมด"}</small>
                  </summary>
                  <div className="dashboard-check-grid">
                    {selectedViews.map((v) => {
                      const checked = hiddenHeaders.includes(v.name);
                      return (
                        <label className="display-check" key={v.name}>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={checked}
                            onChange={(e) =>
                              patch({
                                dashboard_hidden_headers: e.target.checked
                                  ? [...hiddenHeaders, v.name]
                                  : hiddenHeaders.filter((n) => n !== v.name),
                              })
                            }
                          />
                          <span>{v.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </details>
              </>
            )}
          </div>
        </>
      )}

      {number("ระยะห่างหน้าแดชบอร์ด", "dashboard_gap", 0, 40)}
      {number("ความสูงแต่ละหน้าแดชบอร์ด", "dashboard_height", 240, 1000)}
    </div>
  );
}
