"use client";
import { useEffect, useState } from "react";
import ConfirmDialog from "./ConfirmDialog";
import SearchSelect from "./SearchSelect";
import UserField from "./UserField";
import { useAuth } from "./AuthProvider";
import { normalizeValue, type Column } from "@/lib/columns";
import type { RowAction } from "@/lib/automation";
import { appearance as actionAppearance } from "@/lib/action-config";
import { contrastRatio } from "@/lib/app-settings";
import { evaluateExpression, type ExpressionContext } from "@/lib/expression";
import { dateTimeInput } from "@/lib/datetime";
import { booleanLabel } from "@/lib/boolean-labels";

type RefOpt = { id: number; label: string };

function safeDateTimeLocal(v: unknown): string {
  if (v == null || v === "") return "";
  const s = String(v).trim();
  if (!s) return "";
  try {
    return dateTimeInput(s).slice(0, 16);
  } catch {
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(s);
    return m ? `${m[1]}T${m[2]}` : "";
  }
}

function safeDateVal(v: unknown): string {
  if (v == null || v === "") return "";
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : "";
}

function RefSelectField({
  table,
  value,
  disabled,
  email,
  onChange,
}: {
  table: string;
  value: unknown;
  disabled: boolean;
  email: string;
  onChange: (val: unknown) => void;
}) {
  const { application } = useAuth();
  const [query, setQuery] = useState("");
  const [opts, setOpts] = useState<RefOpt[]>([]);
  const selectedId = value == null || value === "" ? "" : String(value);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/ref-options/${table}`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-nocode-preview-email": email,
          "x-nocode-app": application,
          "x-nocode-route-app": application,
        },
        body: JSON.stringify({
          query,
          cursor: 0,
          selectedIds: selectedId ? [selectedId] : [],
          selectedOnly: false,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (controller.signal.aborted || !data) return;
          const merged = [...(Array.isArray(data.selected) ? data.selected : []), ...(Array.isArray(data.rows) ? data.rows : [])];
          const seen = new Map<number, RefOpt>();
          for (const r of merged) {
            const id = Number(r?.id);
            if (!Number.isSafeInteger(id) || seen.has(id)) continue;
            seen.set(id, { id, label: String(r.__label ?? r.label ?? id) });
          }
          setOpts([...seen.values()]);
        })
        .catch(() => {});
    }, query ? 200 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [table, query, selectedId, email, application]);

  return (
    <SearchSelect
      disabled={disabled}
      value={selectedId}
      onQueryChange={setQuery}
      onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
    >
      <option value="">— เลือกข้อมูล —</option>
      {opts.map((o) => (
        <option key={o.id} value={String(o.id)}>
          {o.label}
        </option>
      ))}
    </SearchSelect>
  );
}

export default function ActionInputModal({
  table,
  action,
  row,
  columns,
  expressionOptions,
  email = "",
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  table: string;
  action: RowAction;
  row: Record<string, any>;
  columns: Column[];
  expressionOptions: ExpressionContext;
  email?: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSubmit: (values: Record<string, unknown>) => void;
}) {
  const { application } = useAuth();
  const fields = action.config?.input_columns || [];

  const computeInitialValues = (sourceRow: Record<string, any>) => {
    const init: Record<string, unknown> = {};
    for (const f of fields) {
      const col = columns.find((c) => c.name === f.column);
      let v: unknown = sourceRow[f.column];
      if (f.default_expr?.trim()) {
        try {
          const evaluated = evaluateExpression(f.default_expr, sourceRow, expressionOptions);
          v = col ? normalizeValue(col, evaluated) : evaluated;
        } catch {
          try {
            v = evaluateExpression(f.default_expr, sourceRow, expressionOptions);
          } catch {
            /* keep source row value */
          }
        }
      } else if (col && v !== undefined && v !== null && v !== "") {
        try {
          v = normalizeValue(col, v);
        } catch {
          /* keep raw value */
        }
      }
      if (col && (col.type === "enumlist" || col.type === "list")) {
        init[f.column] = Array.isArray(v) ? v.map(String) : [];
      } else {
        init[f.column] = v ?? "";
      }
    }
    return init;
  };

  const [vals, setVals] = useState<Record<string, unknown>>(() => computeInitialValues(row));
  const [loadingRow, setLoadingRow] = useState(false);
  const [uploadingCol, setUploadingCol] = useState<string | null>(null);
  const [localErr, setLocalErr] = useState("");

  // Fetch full row so columns not visible in the table/list view still show their real values & work in default_expr!
  useEffect(() => {
    if (!table || !row?.id) return;
    let active = true;
    setLoadingRow(true);
    fetch(`/api/data/${table}?id=${encodeURIComponent(String(row.id))}`, {
      headers: {
        "x-nocode-preview-email": email,
        "x-nocode-app": application,
        "x-nocode-route-app": application,
      },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((list) => {
        if (!active) return;
        const full = Array.isArray(list) ? list[0] : Array.isArray(list?.rows) ? list.rows[0] : null;
        if (full && typeof full === "object") {
          setVals(computeInitialValues({ ...row, ...full }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingRow(false);
      });
    return () => {
      active = false;
    };
  }, [table, row?.id, action.name, email, application]);

  const ac = actionAppearance(action.appearance, action.kind).color;
  const light = ac ? contrastRatio(ac, "#172033") > contrastRatio(ac, "#ffffff") : false;

  const uploadImage = async (colName: string, file: File) => {
    setUploadingCol(colName);
    setLocalErr("");
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("table", table);
      fd.set("column", colName);
      const r = await fetch("/api/images", { method: "POST", body: fd });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "อัปโหลดรูปไม่สำเร็จ");
      if (j.url) setVals((prev) => ({ ...prev, [colName]: j.url }));
    } catch (e) {
      setLocalErr((e as Error).message);
    } finally {
      setUploadingCol(null);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setLocalErr("");
    const payload: Record<string, unknown> = {};
    for (const f of fields) {
      const col = columns.find((c) => c.name === f.column);
      let v = vals[f.column];
      const empty = v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
      if (f.required && empty) {
        setLocalErr(`กรุณากรอก "${col?.label || f.column}"`);
        return;
      }
      if (col && !empty) {
        try {
          v = normalizeValue(col, v);
        } catch (err) {
          setLocalErr((err as Error).message);
          return;
        }
      }
      payload[f.column] = empty ? (col && ["enumlist", "list"].includes(col.type) ? [] : null) : v;
    }
    onSubmit(payload);
  };

  return (
    <ConfirmDialog titleId="action-input-modal" busy={busy} onCancel={onCancel}>
      <form onSubmit={submit} className="action-input-modal-form">
        <h2 id="action-input-modal">{action.config?.modal_title?.trim() || action.label}</h2>
        {loadingRow && <small className="hint">กำลังโหลดค่าล่าสุด…</small>}
        <div className="action-input-modal-fields">
          {fields.map((f) => {
            const col = columns.find((c) => c.name === f.column);
            if (!col) return null;
            const val = vals[f.column];
            const set = (next: unknown) => setVals((prev) => ({ ...prev, [f.column]: next }));
            return (
              <div className="field" key={f.column}>
                <label>
                  {col.label}
                  {f.required && <span style={{ color: "var(--danger, #dc2626)" }}> *</span>}
                </label>
                {col.type === "longtext" ? (
                  <textarea
                    rows={3}
                    disabled={busy}
                    required={!!f.required}
                    value={val == null ? "" : String(val)}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : col.type === "enum" ? (
                  <SearchSelect
                    disabled={busy}
                    value={val == null ? "" : String(val)}
                    onChange={(e) => set(e.target.value)}
                  >
                    <option value="">— เลือก{col.label} —</option>
                    {(col.options || "")
                      .split(",")
                      .map((o) => o.trim())
                      .filter(Boolean)
                      .map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                  </SearchSelect>
                ) : col.type === "enumlist" ? (
                  <div className="action-input-enumlist">
                    {(col.options || "")
                      .split(",")
                      .map((o) => o.trim())
                      .filter(Boolean)
                      .map((o) => {
                        const arr = Array.isArray(val) ? val.map(String) : [];
                        const checked = arr.includes(o);
                        return (
                          <label className="checkbox-label" key={o}>
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={checked}
                              onChange={(e) => set(e.target.checked ? [...arr, o] : arr.filter((x) => x !== o))}
                            />
                            <span>{o}</span>
                          </label>
                        );
                      })}
                  </div>
                ) : col.type === "yesno" ? (
                  <SearchSelect
                    disabled={busy}
                    value={
                      val === true || val === 1 || val === "1"
                        ? "1"
                        : val === false || val === 0 || val === "0"
                        ? "0"
                        : ""
                    }
                    onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))}
                  >
                    <option value="">— เลือก —</option>
                    <option value="1">{booleanLabel(col, 1)}</option>
                    <option value="0">{booleanLabel(col, 0)}</option>
                  </SearchSelect>
                ) : col.type === "user" ? (
                  <UserField value={val} disabled={busy} onChange={set} />
                ) : col.type === "ref" && col.ref_table ? (
                  <RefSelectField table={col.ref_table} value={val} disabled={busy} email={email} onChange={set} />
                ) : col.type === "image" ? (
                  <div className="chart-kpi-img-row">
                    <input
                      type="text"
                      disabled={busy}
                      placeholder="URL รูปภาพ หรืออัปโหลด"
                      value={val == null ? "" : String(val)}
                      onChange={(e) => set(e.target.value)}
                    />
                    <label className="button chart-kpi-upload-btn">
                      {uploadingCol === col.name ? "กำลังอัปโหลด…" : "อัปโหลดรูป"}
                      <input
                        type="file"
                        accept="image/*"
                        hidden
                        disabled={busy || uploadingCol === col.name}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void uploadImage(col.name, file);
                        }}
                      />
                    </label>
                  </div>
                ) : col.type === "date" ? (
                  <input
                    type="date"
                    disabled={busy}
                    required={!!f.required}
                    value={safeDateVal(val)}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : col.type === "datetime" ? (
                  <input
                    type="datetime-local"
                    disabled={busy}
                    required={!!f.required}
                    value={safeDateTimeLocal(val)}
                    onChange={(e) => set(e.target.value)}
                  />
                ) : ["number", "decimal", "price", "percent", "rating"].includes(col.type) ? (
                  <input
                    type="number"
                    step="any"
                    disabled={busy}
                    required={!!f.required}
                    value={val == null ? "" : String(val)}
                    onChange={(e) => set(e.target.value === "" ? null : e.target.value)}
                  />
                ) : (
                  <input
                    type={
                      col.type === "color"
                        ? "color"
                        : col.type === "time"
                        ? "time"
                        : col.type === "phone"
                        ? "tel"
                        : col.type === "email"
                        ? "email"
                        : col.type === "url"
                        ? "url"
                        : "text"
                    }
                    disabled={busy}
                    required={!!f.required}
                    value={val == null ? "" : String(val)}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
              </div>
            );
          })}
        </div>
        {(localErr || error) && (
          <p className="err" role="alert">
            {localErr || error}
          </p>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button
            type="submit"
            className={!ac ? "primary" : undefined}
            style={ac ? { background: ac, borderColor: ac, color: light ? "#172033" : "#fff" } : undefined}
            disabled={busy || !!uploadingCol}
          >
            {busy ? "กำลังบันทึก…" : action.config?.modal_submit_label?.trim() || "บันทึก"}
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            ยกเลิก
          </button>
        </div>
      </form>
    </ConfirmDialog>
  );
}
