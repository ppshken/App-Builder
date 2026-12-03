"use client";
import type { ViewDisplay } from "@/lib/view-display";

type ChartKind = NonNullable<ViewDisplay["chart_type"]>;

const CHART_ITEMS: { kind: ChartKind; label: string; icon: React.ReactNode }[] = [
  {
    kind: "bar",
    label: "แท่งแนวตั้ง",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <rect x="6" y="16" width="7" height="12" rx="2" fill="currentColor" opacity=".45" />
        <rect x="16" y="8" width="7" height="20" rx="2" fill="currentColor" opacity=".75" />
        <rect x="26" y="12" width="7" height="16" rx="2" fill="currentColor" />
        <rect x="36" y="5" width="7" height="23" rx="2" fill="currentColor" opacity=".65" />
      </svg>
    ),
  },
  {
    kind: "horizontal",
    label: "แท่งแนวนอน",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <rect x="6" y="5" width="34" height="5" rx="2" fill="currentColor" />
        <rect x="6" y="13" width="24" height="5" rx="2" fill="currentColor" opacity=".7" />
        <rect x="6" y="21" width="16" height="5" rx="2" fill="currentColor" opacity=".45" />
      </svg>
    ),
  },
  {
    kind: "stacked_bar",
    label: "แท่งซ้อน",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <rect x="8" y="18" width="8" height="10" rx="1" fill="currentColor" />
        <rect x="8" y="10" width="8" height="7" rx="1" fill="currentColor" opacity=".45" />
        <rect x="20" y="14" width="8" height="14" rx="1" fill="currentColor" />
        <rect x="20" y="6" width="8" height="7" rx="1" fill="currentColor" opacity=".45" />
        <rect x="32" y="20" width="8" height="8" rx="1" fill="currentColor" />
        <rect x="32" y="12" width="8" height="7" rx="1" fill="currentColor" opacity=".45" />
      </svg>
    ),
  },
  {
    kind: "grouped_bar",
    label: "แท่งเปรียบเทียบ",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <rect x="6" y="12" width="5" height="16" rx="1.5" fill="currentColor" />
        <rect x="12" y="17" width="5" height="11" rx="1.5" fill="currentColor" opacity=".45" />
        <rect x="22" y="7" width="5" height="21" rx="1.5" fill="currentColor" />
        <rect x="28" y="13" width="5" height="15" rx="1.5" fill="currentColor" opacity=".45" />
        <rect x="37" y="15" width="5" height="13" rx="1.5" fill="currentColor" />
      </svg>
    ),
  },
  {
    kind: "line",
    label: "กราฟเส้น",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <path d="M6 24 C12 24, 14 14, 20 15 C26 16, 28 8, 34 10 C38 11, 40 6, 43 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="6" cy="24" r="2.5" fill="currentColor" />
        <circle cx="20" cy="15" r="2.5" fill="currentColor" />
        <circle cx="34" cy="10" r="2.5" fill="currentColor" />
        <circle cx="43" cy="6" r="2.5" fill="currentColor" />
      </svg>
    ),
  },
  {
    kind: "area",
    label: "พื้นที่ไล่เฉด",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <path d="M6 25 C12 23, 15 13, 22 15 C29 17, 32 7, 42 8 L42 28 L6 28 Z" fill="currentColor" opacity=".25" />
        <path d="M6 25 C12 23, 15 13, 22 15 C29 17, 32 7, 42 8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    kind: "pie",
    label: "วงกลม",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <circle cx="24" cy="16" r="12" fill="currentColor" opacity=".28" />
        <path d="M24 16 L24 4 A12 12 0 0 1 36 16 Z" fill="currentColor" />
        <path d="M24 16 L36 16 A12 12 0 0 1 17 26 Z" fill="currentColor" opacity=".62" />
      </svg>
    ),
  },
  {
    kind: "donut",
    label: "โดนัท",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <circle cx="24" cy="16" r="10" fill="none" stroke="currentColor" strokeWidth="5" opacity=".25" />
        <circle cx="24" cy="16" r="10" fill="none" stroke="currentColor" strokeWidth="5" strokeDasharray="36 64" transform="rotate(-90 24 16)" />
      </svg>
    ),
  },
  {
    kind: "polar",
    label: "กลีบดอกไม้",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <path d="M24 16 L24 4 A12 12 0 0 1 35 12 Z" fill="currentColor" />
        <path d="M24 16 L33 13 A9 9 0 0 1 28 24 Z" fill="currentColor" opacity=".65" />
        <path d="M24 16 L27 22 A7 7 0 0 1 18 20 Z" fill="currentColor" opacity=".4" />
        <path d="M24 16 L15 19 A10 10 0 0 1 24 6 Z" fill="currentColor" opacity=".8" />
      </svg>
    ),
  },
  {
    kind: "radar",
    label: "เรดาร์",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <polygon points="24,4 36,12 32,26 16,26 12,12" fill="none" stroke="currentColor" strokeWidth="1.2" opacity=".3" />
        <polygon points="24,8 33,14 29,23 18,22 15,13" fill="currentColor" opacity=".32" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    ),
  },
  {
    kind: "funnel",
    label: "กรวยสัดส่วน",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <polygon points="7,5 41,5 36,11 12,11" fill="currentColor" />
        <polygon points="13,13 35,13 31,19 17,19" fill="currentColor" opacity=".7" />
        <polygon points="18,21 30,21 27,27 21,27" fill="currentColor" opacity=".42" />
      </svg>
    ),
  },
  {
    kind: "lollipop",
    label: "โลลิป๊อป",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <line x1="11" y1="28" x2="11" y2="15" stroke="currentColor" strokeWidth="2" />
        <circle cx="11" cy="13" r="3.5" fill="currentColor" opacity=".65" />
        <line x1="24" y1="28" x2="24" y2="9" stroke="currentColor" strokeWidth="2" />
        <circle cx="24" cy="7" r="3.5" fill="currentColor" />
        <line x1="37" y1="28" x2="37" y2="18" stroke="currentColor" strokeWidth="2" />
        <circle cx="37" cy="16" r="3.5" fill="currentColor" opacity=".5" />
      </svg>
    ),
  },
  {
    kind: "treemap",
    label: "Treemap",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <rect x="5" y="4" width="21" height="24" rx="2" fill="currentColor" />
        <rect x="28" y="4" width="15" height="13" rx="2" fill="currentColor" opacity=".65" />
        <rect x="28" y="19" width="7" height="9" rx="2" fill="currentColor" opacity=".42" />
        <rect x="37" y="19" width="6" height="9" rx="2" fill="currentColor" opacity=".28" />
      </svg>
    ),
  },
  {
    kind: "gauge",
    label: "มาตรวัด KPI",
    icon: (
      <svg viewBox="0 0 48 32" aria-hidden="true">
        <path d="M8 25 A16 16 0 0 1 40 25" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" opacity=".25" />
        <path d="M8 25 A16 16 0 0 1 34 12" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
        <circle cx="24" cy="25" r="2.5" fill="currentColor" />
      </svg>
    ),
  },
];

export default function ChartTypePicker({
  value,
  disabled,
  onChange,
}: {
  value: ChartKind;
  disabled?: boolean;
  onChange: (next: ChartKind) => void;
}) {
  return (
    <div className="chart-type-grid" role="radiogroup" aria-label="รูปแบบกราฟ">
      {CHART_ITEMS.map((item) => {
        const active = value === item.kind;
        return (
          <button
            key={item.kind}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            className={"chart-type-card" + (active ? " is-active" : "")}
            onClick={() => onChange(item.kind)}
          >
            <span className="chart-type-thumb">{item.icon}</span>
            <span className="chart-type-name">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
