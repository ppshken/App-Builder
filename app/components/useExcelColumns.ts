"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type ExcelColumnSpec = {
  key: string;
  label: string;
  type?: string;
  sampleValues?: unknown[];
  fixedWidth?: number;
  minWidth?: number;
  maxWidth?: number;
};

function estimateInitialWidth(col: ExcelColumnSpec): number {
  if (col.fixedWidth) return col.fixedWidth;
  const minW = col.minWidth ?? 72;
  const maxW = col.maxWidth ?? 240;
  const t = (col.type || "").toLowerCase();
  if (col.key === "id") return 86;
  if (t === "yesno" || t === "boolean") return 88;
  if (t === "image" || t === "signature") return 96;
  if (t === "date" || t === "time") return 118;
  if (t === "datetime") return 156;
  const headerLen = (col.label || col.key).length;
  let sampleLen = 0;
  if (col.sampleValues && col.sampleValues.length) {
    const lens = col.sampleValues
      .slice(0, 20)
      .map((v) => {
        if (v === null || v === undefined) return 0;
        if (Array.isArray(v)) return JSON.stringify(v).length;
        return String(v).length;
      })
      .sort((a, b) => a - b);
    sampleLen = lens[Math.floor(lens.length * 0.75)] || 0;
  }
  const chars = Math.max(headerLen + 3, sampleLen);
  const px = Math.round(chars * 7.6 + 26);
  if (["number", "decimal", "price", "percent", "rating", "integer", "real", "bigint"].includes(t)) {
    return Math.max(minW, Math.min(140, px));
  }
  return Math.max(minW, Math.min(maxW, px));
}

export function useExcelColumns(tableKey: string, specs: ExcelColumnSpec[]) {
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [resizingKey, setResizingKey] = useState<string | null>(null);
  const specsKey = specs.map((s) => s.key).join("|");
  const prevTable = useRef(tableKey);

  useEffect(() => {
    if (prevTable.current !== tableKey) {
      prevTable.current = tableKey;
      setOverrides({});
    }
  }, [tableKey]);

  const defaults = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of specs) map[s.key] = estimateInitialWidth(s);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableKey, specsKey, specs.length > 0 && (specs[0]?.sampleValues?.length ?? 0) > 0]);

  const getWidth = useCallback(
    (key: string) => overrides[key] ?? defaults[key] ?? 140,
    [overrides, defaults]
  );

  const startResize = useCallback(
    (key: string, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = overrides[key] ?? defaults[key] ?? 140;
      setResizingKey(key);
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (ev: MouseEvent) => {
        const next = Math.max(56, Math.min(800, Math.round(startW + (ev.clientX - startX))));
        setOverrides((old) => (old[key] === next ? old : { ...old, [key]: next }));
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setResizingKey(null);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [overrides, defaults]
  );

  const resetWidth = useCallback((key: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOverrides((old) => {
      if (!(key in old)) return old;
      const next = { ...old };
      delete next[key];
      return next;
    });
  }, []);

  return { getWidth, startResize, resetWidth, resizingKey };
}
