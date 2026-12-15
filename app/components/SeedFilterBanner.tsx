"use client";
import type { DashboardAppliedFilter } from "./DashboardFilterBar";
import { formatDashboardFilterChip } from "@/lib/dashboard-seed-filters";
import Icon from "./Icon";

export default function SeedFilterBanner({
  filters,
  source,
  columns,
  onRemove,
  onClearAll,
}: {
  filters: DashboardAppliedFilter[];
  source?: string;
  columns?: { name: string; label: string }[];
  onRemove: (index: number) => void;
  onClearAll: () => void;
}) {
  if (!filters.length) return null;
  return (
    <div className="seed-filter-banner" role="region" aria-label="ตัวกรองที่ส่งมาจากหน้าก่อนหน้า">
      <span className="seed-filter-lead">
        <Icon name="filter" width="14" height="14" />
        <span>{source ? `กรองจาก ${source}:` : "ตัวกรองที่ใช้งานอยู่:"}</span>
      </span>
      <div className="seed-filter-chips">
        {filters.map((f, i) => (
          <span key={`${f.column}-${f.kind}-${i}`} className="seed-filter-chip">
            <span>{formatDashboardFilterChip(f, columns)}</span>
            <button
              type="button"
              aria-label="ลบตัวกรองนี้"
              onClick={() => onRemove(i)}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <button type="button" className="seed-filter-clear" onClick={onClearAll}>
        ล้างตัวกรอง
      </button>
    </div>
  );
}
