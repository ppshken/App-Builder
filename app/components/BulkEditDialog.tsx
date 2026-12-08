"use client";
import React, { useMemo, useState } from "react";
import type { Column } from "@/lib/columns";
import EditorDialog from "./EditorDialog";
import Icon from "./Icon";
import { isInlineEditableColumn, normalizeInlineOutput, parseEnumOptions } from "./InlineCellEditor";

type FieldChange = {
  key: string;
  column: string;
  rawValue: string;
};

type BulkEditSummary = {
  total: number;
  success: number;
  failed: number;
  results: { id: number; ok: boolean; error?: string }[];
};

export default function BulkEditDialog({
  table,
  tableLabel,
  columns,
  selectedIds,
  versions,
  headers,
  onClose,
  onSaved,
}: {
  table: string;
  tableLabel: string;
  columns: Column[];
  selectedIds: number[];
  versions: Record<string, string>;
  headers?: Record<string, string>;
  onClose: () => void;
  onSaved: (summary: BulkEditSummary) => Promise<void>;
}) {
  const editableCols = useMemo(() => columns.filter(isInlineEditableColumn), [columns]);
  const [changes, setChanges] = useState<FieldChange[]>(() =>
    editableCols.length ? [{ key: "f-0", column: editableCols[0].name, rawValue: "" }] : [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<BulkEditSummary | null>(null);

  const usedColumns = new Set(changes.map((c) => c.column));

  function addField() {
    const nextCol = editableCols.find((c) => !usedColumns.has(c.name));
    if (!nextCol) return;
    setChanges((old) => [...old, { key: "f-" + Date.now() + "-" + old.length, column: nextCol.name, rawValue: "" }]);
  }

  function updateField(key: string, patch: Partial<FieldChange>) {
    setChanges((old) => old.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  function removeField(key: string) {
    setChanges((old) => old.filter((item) => item.key !== key));
  }

  function renderValueInput(col: Column | undefined, item: FieldChange) {
    if (!col) return null;
    if (col.type === "enum") {
      const opts = parseEnumOptions(col.options);
      return (
        <select
          disabled={busy}
          value={item.rawValue}
          onChange={(e) => updateField(item.key, { rawValue: e.target.value })}
        >
          <option value="">— ล้างค่า (ว่าง) —</option>
          {opts.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );
    }
    if (col.type === "yesno") {
      return (
        <select
          disabled={busy}
          value={item.rawValue}
          onChange={(e) => updateField(item.key, { rawValue: e.target.value })}
        >
          <option value="">— ล้างค่า (ว่าง) —</option>
          <option value="1">ใช่</option>
          <option value="0">ไม่ใช่</option>
        </select>
      );
    }
    const inputType =
      col.type === "date"
        ? "date"
        : col.type === "datetime"
          ? "datetime-local"
          : col.type === "time"
            ? "time"
            : ["number", "decimal", "price", "percent", "rating"].includes(col.type)
              ? "number"
              : col.type === "color"
                ? "color"
                : col.type === "email"
                  ? "email"
                  : col.type === "url"
                    ? "url"
                    : col.type === "phone"
                      ? "tel"
                      : "text";
    return (
      <input
        type={inputType}
        step={inputType === "number" ? "any" : undefined}
        disabled={busy}
        placeholder="เว้นว่างเพื่อล้างค่า"
        value={item.rawValue}
        onChange={(e) => updateField(item.key, { rawValue: e.target.value })}
      />
    );
  }

  async function submit() {
    if (busy || !changes.length || !selectedIds.length) return;
    setBusy(true);
    setError("");
    try {
      const updates: Record<string, unknown> = {};
      for (const item of changes) {
        const col = editableCols.find((c) => c.name === item.column);
        if (!col) continue;
        updates[col.name] = normalizeInlineOutput(col, item.rawValue);
      }
      if (!Object.keys(updates).length) {
        throw new Error("กรุณาเลือกอย่างน้อย 1 คอลัมน์ที่ต้องการแก้ไข");
      }
      const res = await fetch("/api/data/" + encodeURIComponent(table), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(headers || {}) },
        body: JSON.stringify({
          ids: selectedIds,
          versions,
          updates,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "ไม่สามารถบันทึกการแก้ไขหลายแถวได้");
      const result: BulkEditSummary = {
        total: json.total ?? selectedIds.length,
        success: json.success ?? 0,
        failed: json.failed ?? 0,
        results: Array.isArray(json.results) ? json.results : [],
      };
      setSummary(result);
      await onSaved(result);
      if (result.failed === 0) {
        onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "เกิดข้อผิดพลาดในการบันทึก");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EditorDialog
      title={`แก้ไขพร้อมกัน ${selectedIds.length} รายการ`}
      subtitle={`ตาราง ${tableLabel} · ระบบตรวจสอบสิทธิ์และกฎการตรวจสอบข้อมูลใหม่ทุกแถว`}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" disabled={busy} onClick={onClose}>
            {summary ? "ปิด" : "ยกเลิก"}
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !changes.length || !editableCols.length}
            onClick={() => void submit()}
          >
            <Icon name="check" />
            {busy ? "กำลังบันทึก…" : `บันทึกการแก้ไข (${selectedIds.length} แถว)`}
          </button>
        </>
      }
    >
      <div className="bulk-edit-dialog-body">
        {!editableCols.length ? (
          <p className="hint">ตารางนี้ไม่มีคอลัมน์ที่รองรับการแก้ไขแบบกลุ่ม</p>
        ) : (
          <>
            <div className="bulk-edit-rows">
              {changes.map((item) => {
                const col = editableCols.find((c) => c.name === item.column);
                return (
                  <div className="bulk-edit-row" key={item.key}>
                    <div className="bulk-edit-col-select">
                      <label>คอลัมน์</label>
                      <select
                        disabled={busy}
                        value={item.column}
                        onChange={(e) => updateField(item.key, { column: e.target.value, rawValue: "" })}
                      >
                        {editableCols.map((c) => (
                          <option key={c.name} value={c.name} disabled={c.name !== item.column && usedColumns.has(c.name)}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="bulk-edit-val-input">
                      <label>ค่าใหม่</label>
                      {renderValueInput(col, item)}
                    </div>
                    {changes.length > 1 && (
                      <button
                        type="button"
                        className="icon-button bulk-edit-remove"
                        title="ลบคอลัมน์นี้"
                        aria-label="ลบคอลัมน์นี้"
                        disabled={busy}
                        onClick={() => removeField(item.key)}
                      >
                        <Icon name="trash" width="15" height="15" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {changes.length < editableCols.length && (
              <button type="button" className="bulk-edit-add-btn" disabled={busy} onClick={addField}>
                <Icon name="plus" width="14" height="14" />
                เพิ่มคอลัมน์ที่ต้องการแก้
              </button>
            )}
          </>
        )}

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}

        {summary && (
          <div className="bulk-actions-summary" role="status">
            <strong>
              อัปเดตสำเร็จ {summary.success} / {summary.total} รายการ
              {summary.failed > 0 ? ` · ล้มเหลว ${summary.failed} รายการ` : ""}
            </strong>
            {summary.failed > 0 && (
              <ul>
                {summary.results
                  .filter((r) => !r.ok)
                  .map((r) => (
                    <li key={r.id}>
                      ID {r.id}: {r.error || "แก้ไขไม่สำเร็จ"}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </EditorDialog>
  );
}
