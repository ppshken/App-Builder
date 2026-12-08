"use client";
import React, { useEffect, useRef, useState } from "react";
import type { Column } from "@/lib/columns";

export const INLINE_EDITABLE_TYPES = new Set([
  "text",
  "longtext",
  "number",
  "decimal",
  "price",
  "percent",
  "rating",
  "date",
  "datetime",
  "time",
  "email",
  "phone",
  "url",
  "enum",
  "yesno",
  "color",
]);

export function isInlineEditableColumn(col: Column): boolean {
  if (!col || col.name === "id") return false;
  if (col.is_virtual) return false;
  if (col.is_editable === false || col.is_editable === 0) return false;
  if (col.virtual_expr && col.virtual_expr.trim()) return false;
  if (col.type === "enum" && col.ref_table) return false;
  return INLINE_EDITABLE_TYPES.has(col.type);
}

export function parseEnumOptions(options?: string | null): string[] {
  if (!options) return [];
  return options
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function toInputValue(col: Column, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (col.type === "yesno") {
    if (value === true || value === 1 || value === "1" || value === "true") return "1";
    if (value === false || value === 0 || value === "0" || value === "false") return "0";
    return "";
  }
  if (col.type === "datetime") {
    const s = String(value).trim();
    if (!s) return "";
    // Normalize "YYYY-MM-DD HH:mm:ss" -> "YYYY-MM-DDTHH:mm"
    return s.replace(" ", "T").slice(0, 16);
  }
  if (col.type === "date") {
    return String(value).trim().slice(0, 10);
  }
  return String(value);
}

export function normalizeInlineOutput(col: Column, raw: string): unknown {
  if (raw === "") return null;
  if (col.type === "yesno") {
    if (raw === "1") return 1;
    if (raw === "0") return 0;
    return null;
  }
  if (["number", "decimal", "price", "percent", "rating"].includes(col.type)) {
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  }
  if (col.type === "datetime") {
    return raw.replace("T", " ");
  }
  return raw;
}

export default function InlineCellEditor({
  column,
  value,
  busy,
  onCommit,
  onCancel,
}: {
  column: Column;
  value: unknown;
  busy?: boolean;
  onCommit: (nextValue: unknown) => void;
  onCancel: () => void;
}) {
  const initial = toInputValue(column, value);
  const [draft, setDraft] = useState(initial);
  const committed = useRef(false);

  useEffect(() => {
    setDraft(toInputValue(column, value));
    committed.current = false;
  }, [column, value]);

  function finish(val: string) {
    if (committed.current) return;
    committed.current = true;
    if (val === initial) {
      onCancel();
      return;
    }
    onCommit(normalizeInlineOutput(column, val));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      committed.current = true;
      onCancel();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      finish(draft);
    }
  }

  if (column.type === "enum") {
    const opts = parseEnumOptions(column.options);
    return (
      <select
        className="inline-cell-input"
        autoFocus
        disabled={busy}
        value={draft}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          finish(next);
        }}
        onBlur={() => finish(draft)}
        onKeyDown={onKeyDown}
      >
        <option value="">— ว่าง —</option>
        {opts.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
        {draft && !opts.includes(draft) && <option value={draft}>{draft}</option>}
      </select>
    );
  }

  if (column.type === "yesno") {
    return (
      <select
        className="inline-cell-input"
        autoFocus
        disabled={busy}
        value={draft}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const next = e.target.value;
          setDraft(next);
          finish(next);
        }}
        onBlur={() => finish(draft)}
        onKeyDown={onKeyDown}
      >
        <option value="">— ว่าง —</option>
        <option value="1">ใช่</option>
        <option value="0">ไม่ใช่</option>
      </select>
    );
  }

  const inputType =
    column.type === "date"
      ? "date"
      : column.type === "datetime"
        ? "datetime-local"
        : column.type === "time"
          ? "time"
          : ["number", "decimal", "price", "percent", "rating"].includes(column.type)
            ? "number"
            : column.type === "color"
              ? "color"
              : column.type === "email"
                ? "email"
                : column.type === "url"
                  ? "url"
                  : column.type === "phone"
                    ? "tel"
                    : "text";

  return (
    <input
      className="inline-cell-input"
      type={inputType}
      step={inputType === "number" ? "any" : undefined}
      autoFocus
      disabled={busy}
      value={draft}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft)}
      onKeyDown={onKeyDown}
    />
  );
}
