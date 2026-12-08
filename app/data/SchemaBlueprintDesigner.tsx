"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Icon from "../components/Icon";
import EditorDialog from "../components/EditorDialog";
import { TYPES } from "../components/ColumnEditor";
import { UNIQUE_TYPES, blankColumn, type Column } from "@/lib/columns";
import {
  BLUEPRINT_CARD_WIDTH,
  BLUEPRINT_ROW_HEIGHT,
  autoLayoutBlueprintTables,
  blueprintCardHeight,
  extractBlueprintEdges,
  makeDefaultBlueprintColumn,
  sanitizeIdentifier,
  validateBlueprint,
  type BlueprintTable,
  type SchemaBlueprint,
} from "@/lib/schema-blueprints-types";
import "./schema-blueprint.css";

type ExistingTable = {
  name: string;
  label: string;
  columns: Column[];
};

type Props = {
  existingTables: ExistingTable[];
  application: string;
  onApplied: () => void;
};

type ConnectDrag = {
  sourceTable: string;
  startX: number;
  startY: number;
  currX: number;
  currY: number;
};

export default function SchemaBlueprintDesigner({ existingTables, application, onApplied }: Props) {
  const [blueprints, setBlueprints] = useState<SchemaBlueprint[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useState<string>("");
  const [bpName, setBpName] = useState("แผนผังฐานข้อมูลใหม่");
  const [bpDesc, setBpDesc] = useState("");
  const [tables, setTables] = useState<BlueprintTable[]>([]);
  const [dirty, setDirty] = useState(false);

  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [selectedColIdx, setSelectedColIdx] = useState<number | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>("");

  // Click-to-connect mode
  const [connectMode, setConnectMode] = useState(false);
  const [connectSource, setConnectSource] = useState<string>("");
  // Drag-to-connect live line
  const [connectDrag, setConnectDrag] = useState<ConnectDrag | null>(null);
  const [hoverTarget, setHoverTarget] = useState<string>("");

  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyModalOpen, setApplyModalOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdLinks, setCreatedLinks] = useState<Array<{ name: string; label: string }>>([]);

  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: string; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const existingNameSet = useMemo(() => new Set(existingTables.map((t) => t.name)), [existingTables]);
  const edges = useMemo(() => extractBlueprintEdges(tables), [tables]);
  const validation = useMemo(() => validateBlueprint(tables, existingNameSet), [tables, existingNameSet]);

  const activeBlueprint = useMemo(
    () => blueprints.find((b) => b.id === activeId) || null,
    [blueprints, activeId]
  );

  const selectedTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) || null,
    [tables, selectedTableId]
  );

  const selectedEdge = useMemo(
    () => edges.find((e) => e.id === selectedEdgeId) || null,
    [edges, selectedEdgeId]
  );

  const availableExistingToAdd = useMemo(() => {
    const onCanvas = new Set(tables.map((t) => t.name));
    return existingTables.filter((t) => !onCanvas.has(t.name));
  }, [existingTables, tables]);

  const allRefTargetOptions = useMemo(() => {
    const map = new Map<string, { name: string; label: string; isExisting: boolean }>();
    for (const t of existingTables) {
      map.set(t.name, { name: t.name, label: t.label, isExisting: true });
    }
    for (const t of tables) {
      if (t.name.trim()) {
        map.set(t.name.trim(), { name: t.name.trim(), label: t.label || t.name, isExisting: !!t.isExisting });
      }
    }
    return Array.from(map.values());
  }, [existingTables, tables]);

  function loadBlueprintIntoEditor(bp: SchemaBlueprint | null) {
    if (!bp) {
      setActiveId("");
      setBpName("แผนผังฐานข้อมูลใหม่");
      setBpDesc("");
      setTables([]);
      setDirty(false);
      setSelectedTableId("");
      setSelectedColIdx(null);
      setSelectedEdgeId("");
      return;
    }
    setActiveId(bp.id);
    setBpName(bp.name);
    setBpDesc(bp.description || "");
    setTables(bp.tables || []);
    setDirty(false);
    setSelectedTableId("");
    setSelectedColIdx(null);
    setSelectedEdgeId("");
  }

  async function fetchBlueprints(selectId?: string) {
    setLoading(true);
    setError("");
    try {
      const r = await fetch("/api/schema-blueprints");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "โหลดแผนผังไม่สำเร็จ");
      const list: SchemaBlueprint[] = j.blueprints || [];
      setBlueprints(list);
      if (selectId) {
        const found = list.find((b) => b.id === selectId) || list[0] || null;
        loadBlueprintIntoEditor(found);
      } else if (list.length > 0) {
        loadBlueprintIntoEditor(list[0]);
      } else {
        loadBlueprintIntoEditor(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "โหลดแผนผังไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchBlueprints();
  }, [application]);

  function mutateTables(updater: (prev: BlueprintTable[]) => BlueprintTable[]) {
    setTables((prev) => updater(prev));
    setDirty(true);
    setNotice("");
  }

  async function createNewBlueprint() {
    setSaving(true);
    setError("");
    setNotice("");
    setCreatedLinks([]);
    try {
      const idx = blueprints.length + 1;
      const r = await fetch("/api/schema-blueprints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: `แบบร่างแผนผัง ${idx}`,
          description: "",
          tables: [],
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "สร้างแบบร่างไม่สำเร็จ");
      const created: SchemaBlueprint = j.blueprint;
      setBlueprints((prev) => [created, ...prev]);
      loadBlueprintIntoEditor(created);
      setNotice("สร้างแบบร่างแผนผังใหม่แล้ว");
    } catch (e) {
      setError(e instanceof Error ? e.message : "สร้างแบบร่างไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  async function saveBlueprint(): Promise<string | null> {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if (!activeId) {
        const r = await fetch("/api/schema-blueprints", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "create", name: bpName.trim() || "แผนผังฐานข้อมูลใหม่", description: bpDesc, tables }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "บันทึกแบบร่างไม่สำเร็จ");
        const created: SchemaBlueprint = j.blueprint;
        setBlueprints((prev) => [created, ...prev]);
        setActiveId(created.id);
        setDirty(false);
        setNotice("บันทึกแบบร่างเรียบร้อย");
        return created.id;
      } else {
        const r = await fetch("/api/schema-blueprints", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: activeId, name: bpName.trim() || "แผนผังฐานข้อมูล", description: bpDesc, tables }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || "บันทึกแบบร่างไม่สำเร็จ");
        const updated: SchemaBlueprint = j.blueprint;
        setBlueprints((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
        setDirty(false);
        setNotice("บันทึกแบบร่างเรียบร้อย");
        return updated.id;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "บันทึกแบบร่างไม่สำเร็จ");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function duplicateCurrentBlueprint() {
    if (!activeId) return;
    setSaving(true);
    setError("");
    try {
      if (dirty) await saveBlueprint();
      const r = await fetch("/api/schema-blueprints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "duplicate", id: activeId }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "ทำสำเนาไม่สำเร็จ");
      const created: SchemaBlueprint = j.blueprint;
      setBlueprints((prev) => [created, ...prev]);
      loadBlueprintIntoEditor(created);
      setNotice("ทำสำเนาแบบร่างแล้ว");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ทำสำเนาไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  async function deleteCurrentBlueprint() {
    if (!activeId) return;
    if (!confirm(`ลบแบบร่าง "${bpName}"? (ไม่กระทบตารางจริงในฐานข้อมูล)`)) return;
    setSaving(true);
    setError("");
    try {
      const r = await fetch(`/api/schema-blueprints?id=${encodeURIComponent(activeId)}`, { method: "DELETE" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "ลบแบบร่างไม่สำเร็จ");
      const rest = blueprints.filter((b) => b.id !== activeId);
      setBlueprints(rest);
      loadBlueprintIntoEditor(rest[0] || null);
      setNotice("ลบแบบร่างเรียบร้อย");
    } catch (e) {
      setError(e instanceof Error ? e.message : "ลบแบบร่างไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  function addDraftTable() {
    const prefix = application === "default" ? "table_" : `${application}_t_`;
    let i = 1;
    while (existingNameSet.has(prefix + i) || tables.some((t) => t.name === prefix + i)) i++;
    const name = prefix + i;
    const id = `draft_${Date.now()}_${i}`;
    const colOffset = tables.length % 3;
    const rowOffset = Math.floor(tables.length / 3);
    const newTbl: BlueprintTable = {
      id,
      name,
      label: `ตารางใหม่ ${i}`,
      isExisting: false,
      x: 40 + colOffset * 340,
      y: 40 + rowOffset * 280,
      columns: [makeDefaultBlueprintColumn("name", "ชื่อ", true)],
    };
    mutateTables((prev) => [...prev, newTbl]);
    setSelectedTableId(id);
    setSelectedColIdx(null);
    setSelectedEdgeId("");
  }

  function addExistingTableToCanvas(tableName: string) {
    if (!tableName) return;
    const real = existingTables.find((t) => t.name === tableName);
    if (!real || tables.some((t) => t.name === real.name)) return;
    const id = `real_${real.name}`;
    const colOffset = tables.length % 3;
    const rowOffset = Math.floor(tables.length / 3);
    const node: BlueprintTable = {
      id,
      name: real.name,
      label: real.label,
      isExisting: true,
      x: 40 + colOffset * 340,
      y: 40 + rowOffset * 280,
      columns: real.columns,
    };
    mutateTables((prev) => [...prev, node]);
    setSelectedTableId(id);
    setSelectedColIdx(null);
    setSelectedEdgeId("");
  }

  function updateTable(id: string, patch: Partial<BlueprintTable>) {
    mutateTables((prev) => {
      const target = prev.find((t) => t.id === id);
      const oldName = target?.name;
      const newName = patch.name !== undefined ? patch.name : oldName;
      return prev.map((t) => {
        if (t.id === id) return { ...t, ...patch };
        // Cascade rename of ref_table pointers across draft tables
        if (oldName && newName && oldName !== newName && !t.isExisting) {
          const hasRef = t.columns.some((c) => c.ref_table === oldName);
          if (hasRef) {
            return {
              ...t,
              columns: t.columns.map((c) => (c.ref_table === oldName ? { ...c, ref_table: newName } : c)),
            };
          }
        }
        return t;
      });
    });
  }

  function removeTable(id: string) {
    mutateTables((prev) => prev.filter((t) => t.id !== id));
    if (selectedTableId === id) {
      setSelectedTableId("");
      setSelectedColIdx(null);
    }
  }

  function addColumnToTable(tableId: string) {
    const tbl = tables.find((t) => t.id === tableId);
    if (!tbl || tbl.isExisting) return;
    let i = tbl.columns.length + 1;
    while (tbl.columns.some((c) => c.name === `column_${i}`)) i++;
    const nextCols = [...tbl.columns, { ...blankColumn(), name: `column_${i}`, label: `คอลัมน์ ${i}` }];
    updateTable(tableId, { columns: nextCols });
    setSelectedTableId(tableId);
    setSelectedColIdx(nextCols.length - 1);
    setSelectedEdgeId("");
  }

  function updateColumn(tableId: string, colIdx: number, patch: Partial<Column>) {
    const tbl = tables.find((t) => t.id === tableId);
    if (!tbl || tbl.isExisting) return;
    const nextCols = tbl.columns.map((c, j) => {
      if (j === colIdx) return { ...c, ...patch };
      return {
        ...c,
        ...(patch.is_key ? { is_key: false } : {}),
        ...(patch.is_label && (c.type === "image") === ((patch.type || tbl.columns[colIdx].type) === "image")
          ? { is_label: false }
          : {}),
      };
    });
    updateTable(tableId, { columns: nextCols });
  }

  function removeColumn(tableId: string, colIdx: number) {
    const tbl = tables.find((t) => t.id === tableId);
    if (!tbl || tbl.isExisting || tbl.columns.length <= 1) return;
    const nextCols = tbl.columns.filter((_, j) => j !== colIdx);
    updateTable(tableId, { columns: nextCols });
    setSelectedColIdx(null);
  }

  function moveColumn(tableId: string, colIdx: number, delta: -1 | 1) {
    const tbl = tables.find((t) => t.id === tableId);
    if (!tbl || tbl.isExisting) return;
    const nextIdx = colIdx + delta;
    if (nextIdx < 0 || nextIdx >= tbl.columns.length) return;
    const copy = [...tbl.columns];
    const [item] = copy.splice(colIdx, 1);
    copy.splice(nextIdx, 0, item);
    updateTable(tableId, { columns: copy });
    setSelectedColIdx(nextIdx);
  }

  function createRelationBetween(sourceTableName: string, targetTableName: string) {
    const source = tables.find((t) => t.name === sourceTableName);
    const target = tables.find((t) => t.name === targetTableName);
    if (!source || !target) return;
    if (source.isExisting) {
      setError(`ตาราง "${source.label}" เป็นตารางจริงแล้ว กรุณาลากจากตารางแบบร่างไปยังตารางแม่`);
      return;
    }
    const baseName = sanitizeIdentifier(`${target.name}_id`, "ref_id");
    let colName = baseName;
    let n = 2;
    while (source.columns.some((c) => c.name === colName)) colName = `${baseName}_${n++}`;

    const newCol: Column = {
      ...blankColumn(),
      name: colName,
      label: target.label || target.name,
      type: "ref",
      ref_table: target.name,
      is_label: false,
      is_part_of: false,
      ref_delete_cascade: false,
    };
    const nextCols = [...source.columns, newCol];
    updateTable(source.id, { columns: nextCols });
    setSelectedEdgeId(`${source.name}:${colName}`);
    setSelectedTableId("");
    setSelectedColIdx(null);
    setConnectMode(false);
    setConnectSource("");
    setError("");
    setNotice(`เชื่อมความสัมพันธ์ ${source.label} → ${target.label} แล้ว`);
  }

  function updateEdgeColumn(sourceTableName: string, colName: string, patch: Partial<Column>) {
    const tbl = tables.find((t) => t.name === sourceTableName);
    if (!tbl || tbl.isExisting) return;
    const idx = tbl.columns.findIndex((c) => c.name === colName);
    if (idx < 0) return;
    updateColumn(tbl.id, idx, patch);
  }

  function removeEdgeRelation(sourceTableName: string, colName: string) {
    const tbl = tables.find((t) => t.name === sourceTableName);
    if (!tbl || tbl.isExisting) return;
    const idx = tbl.columns.findIndex((c) => c.name === colName);
    if (idx < 0) return;
    if (tbl.columns.length <= 1) {
      updateColumn(tbl.id, idx, { type: "text", ref_table: "", is_part_of: false, ref_delete_cascade: false });
    } else {
      removeColumn(tbl.id, idx);
    }
    setSelectedEdgeId("");
  }

  async function applyBlueprintToDatabase() {
    setApplying(true);
    setError("");
    setCreatedLinks([]);
    try {
      let idToApply = activeId;
      if (!idToApply || dirty) {
        const savedId = await saveBlueprint();
        if (!savedId) {
          setApplying(false);
          return;
        }
        idToApply = savedId;
      }
      const r = await fetch("/api/schema-blueprints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          id: idToApply,
          name: bpName,
          description: bpDesc,
          tables,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        throw new Error(j.error || "สร้างตารางจริงไม่สำเร็จ");
      }
      if (j.blueprint) {
        const updated: SchemaBlueprint = j.blueprint;
        setBlueprints((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
        setTables(updated.tables || []);
      }
      setDirty(false);
      setApplyModalOpen(false);
      setCreatedLinks(j.created || []);
      setNotice(`สร้างตารางจริงสำเร็จ ${(j.created || []).length} ตารางเรียบร้อยแล้ว`);
      onApplied();
    } catch (e) {
      setError(e instanceof Error ? e.message : "สร้างตารางจริงไม่สำเร็จ");
    } finally {
      setApplying(false);
    }
  }

  // Canvas dimensions
  const worldWidth = Math.max(820, ...tables.map((t) => t.x + BLUEPRINT_CARD_WIDTH + 140));
  const worldHeight = Math.max(540, ...tables.map((t) => t.y + blueprintCardHeight(t, !!expanded[t.id]) + 100));

  const fitCanvas = () => {
    const el = viewportRef.current;
    if (!el) return;
    setZoom(Math.max(0.35, Math.min(1, (el.clientWidth - 24) / worldWidth, (el.clientHeight - 24) / worldHeight)));
  };

  function handleCardClick(t: BlueprintTable) {
    if (connectMode) {
      if (!connectSource) {
        if (t.isExisting) {
          setError(`กรุณาเลือก "ตารางแบบร่าง" เป็นตารางลูก (ต้นทาง) ก่อน`);
          return;
        }
        setConnectSource(t.name);
        setError("");
      } else {
        createRelationBetween(connectSource, t.name);
      }
      return;
    }
    setSelectedTableId(t.id);
    setSelectedEdgeId("");
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!connectDrag || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left + viewportRef.current.scrollLeft) / zoom;
    const y = (e.clientY - rect.top + viewportRef.current.scrollTop) / zoom;
    setConnectDrag((prev) => (prev ? { ...prev, currX: x, currY: y } : null));
    const hit = tables.find(
      (t) =>
        x >= t.x &&
        x <= t.x + BLUEPRINT_CARD_WIDTH &&
        y >= t.y &&
        y <= t.y + blueprintCardHeight(t, !!expanded[t.id])
    );
    setHoverTarget(hit ? hit.name : "");
  }

  function handleCanvasPointerUp() {
    if (connectDrag) {
      if (hoverTarget) {
        createRelationBetween(connectDrag.sourceTable, hoverTarget);
      }
      setConnectDrag(null);
      setHoverTarget("");
    }
  }

  const labelOf = (tableName: string) =>
    tables.find((t) => t.name === tableName)?.label ||
    existingTables.find((t) => t.name === tableName)?.label ||
    tableName;

  return (
    <section className="bp-shell" aria-label="ออกแบบแผนผังฐานข้อมูล">
      {/* Top Blueprint Bar */}
      <div className="bp-topbar">
        <div className="bp-topbar-left">
          <select
            aria-label="เลือกแบบร่างแผนผัง"
            value={activeId}
            disabled={loading}
            onChange={(e) => {
              const found = blueprints.find((b) => b.id === e.target.value) || null;
              loadBlueprintIntoEditor(found);
            }}
          >
            {blueprints.length === 0 ? (
              <option value="">ยังไม่มีแบบร่างที่บันทึก</option>
            ) : (
              blueprints.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} {b.status === "applied" ? "(สร้างแล้ว)" : "(แบบร่าง)"}
                </option>
              ))
            )}
          </select>

          <input
            type="text"
            className="bp-name-input"
            aria-label="ชื่อแผนผัง"
            placeholder="ชื่อแผนผัง…"
            value={bpName}
            onChange={(e) => {
              setBpName(e.target.value);
              setDirty(true);
            }}
          />

          {activeBlueprint && (
            <span className="bp-pill">
              {activeBlueprint.status === "applied" ? "สร้างตารางแล้ว" : "แบบร่าง"}
            </span>
          )}
          {dirty && <span className="bp-pill bp-pill-dirty">ยังไม่บันทึก</span>}
        </div>

        <div className="bp-topbar-right">
          <button type="button" disabled={saving} onClick={createNewBlueprint}>
            <Icon name="plus" width="14" height="14" /> แบบร่างใหม่
          </button>
          {activeId && (
            <button type="button" disabled={saving} onClick={duplicateCurrentBlueprint}>
              ทำสำเนา
            </button>
          )}
          <button type="button" disabled={saving} onClick={() => saveBlueprint()}>
            <Icon name="check" width="14" height="14" /> {saving ? "กำลังบันทึก…" : "บันทึกแบบร่าง"}
          </button>
          {activeId && (
            <button type="button" disabled={saving} onClick={deleteCurrentBlueprint}>
              ลบ
            </button>
          )}
          <button
            type="button"
            className="primary"
            disabled={applying || validation.stats.newTables === 0}
            onClick={() => {
              setError("");
              setApplyModalOpen(true);
            }}
          >
            <Icon name="database" width="14" height="14" /> ตรวจสอบและสร้างตารางจริง ({validation.stats.newTables})
          </button>
        </div>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="success-banner" role="status">
          <span>{notice}</span>
          {createdLinks.length > 0 && (
            <span style={{ marginLeft: 10, display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
              {createdLinks.map((t) => (
                <Link key={t.name} href={`/t/${t.name}/edit`} style={{ textDecoration: "underline" }}>
                  ตั้งค่า {t.label}
                </Link>
              ))}
            </span>
          )}
        </div>
      )}

      {/* Canvas Action Toolbar */}
      <div className="bp-canvas-toolbar">
        <div className="bp-toolbar-group">
          <button type="button" className="primary" onClick={addDraftTable}>
            <Icon name="plus" width="14" height="14" /> เพิ่มตารางใหม่
          </button>

          <select
            aria-label="ดึงตารางจริงมาร่วมโยง"
            value=""
            onChange={(e) => {
              if (e.target.value) addExistingTableToCanvas(e.target.value);
            }}
          >
            <option value="">+ ดึงตารางจริงมาร่วมโยง ({availableExistingToAdd.length})</option>
            {availableExistingToAdd.map((t) => (
              <option key={t.name} value={t.name}>
                {t.label} ({t.name})
              </option>
            ))}
          </select>

          <button
            type="button"
            className={connectMode ? "bp-connect-active" : ""}
            onClick={() => {
              setConnectMode((v) => !v);
              setConnectSource("");
            }}
          >
            ↗ {connectMode ? "ยกเลิกโหมดเชื่อมเส้น" : "เชื่อมความสัมพันธ์ (Ref)"}
          </button>
        </div>

        <div className="bp-toolbar-group">
          <button type="button" aria-label="ย่อ" onClick={() => setZoom((z) => Math.max(0.35, +(z - 0.1).toFixed(2)))}>
            −
          </button>
          <span style={{ fontSize: 12, minWidth: 42, textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
          <button type="button" aria-label="ขยาย" onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.1).toFixed(2)))}>
            +
          </button>
          <button type="button" onClick={fitCanvas}>
            พอดีจอ
          </button>
          <button
            type="button"
            onClick={() => {
              mutateTables((prev) => autoLayoutBlueprintTables(prev));
              setZoom(1);
            }}
          >
            จัดเรียงอัตโนมัติ
          </button>
        </div>
      </div>

      {connectMode && (
        <div className="bp-connect-banner" role="status">
          <span>
            {!connectSource
              ? "ขั้นที่ 1: คลิกที่การ์ด 'ตารางลูก (แบบร่าง)' ที่ต้องการสร้างคอลัมน์อ้างอิง"
              : `ขั้นที่ 2: คลิกที่การ์ด 'ตารางแม่ (ปลายทาง)' เพื่อเชื่อมจาก "${labelOf(connectSource)}" → ตารางแม่`}
          </span>
          <button
            type="button"
            onClick={() => {
              setConnectMode(false);
              setConnectSource("");
            }}
          >
            ยกเลิก
          </button>
        </div>
      )}

      {/* Main Split Workspace: ER Canvas + Side Inspector */}
      <div className="bp-workspace">
        <div
          className="bp-viewport"
          ref={viewportRef}
          onPointerMove={handleCanvasPointerMove}
          onPointerUp={handleCanvasPointerUp}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedTableId("");
              setSelectedColIdx(null);
              setSelectedEdgeId("");
            }
          }}
        >
          {tables.length === 0 ? (
            <div className="bp-empty-canvas">
              <Icon name="table" width="32" height="32" />
              <h3>เริ่มออกแบบโครงสร้างฐานข้อมูลแบบแผนผัง</h3>
              <p>
                กด <strong>“เพิ่มตารางใหม่”</strong> เพื่อวาดตารางแบบร่าง หรือดึงตารางจริงที่มีอยู่แล้วมาวางร่วมกัน
                สามารถลากเส้นเชื่อมความสัมพันธ์และตรวจสอบความถูกต้องก่อนสร้างตารางจริงได้
              </p>
              <button type="button" className="primary" onClick={addDraftTable}>
                <Icon name="plus" width="14" height="14" /> เพิ่มตารางแรกในแผนผัง
              </button>
            </div>
          ) : (
            <div style={{ width: worldWidth * zoom, height: worldHeight * zoom }}>
              <div className="bp-world" style={{ width: worldWidth, height: worldHeight, transform: `scale(${zoom})` }}>
                {/* SVG Relationship Lines */}
                <svg className="bp-lines" width={worldWidth} height={worldHeight} aria-label="เส้นความสัมพันธ์">
                  <defs>
                    <marker
                      id="bp-arrow"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="7"
                      markerHeight="7"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
                    </marker>
                  </defs>

                  {edges
                    .filter((e) => e.available)
                    .map((e) => {
                      const src = tables.find((t) => t.name === e.sourceTable);
                      const dst = tables.find((t) => t.name === e.targetTable);
                      if (!src || !dst) return null;
                      const shownCols = expanded[src.id] ? src.columns : src.columns.slice(0, 10);
                      const colIndex = shownCols.findIndex((c) => c.name === e.columnName);
                      const sy =
                        src.y +
                        (colIndex < 0
                          ? blueprintCardHeight(src, false) - 44
                          : 108 + colIndex * BLUEPRINT_ROW_HEIGHT + 16);
                      const right = dst.x >= src.x;
                      const sx = src.x + (right ? BLUEPRINT_CARD_WIDTH : 0);
                      const tx = dst.x + (src.name === dst.name ? BLUEPRINT_CARD_WIDTH : right ? 0 : BLUEPRINT_CARD_WIDTH);
                      const ty = dst.y + 92;
                      const bend = src.name === dst.name ? sx + 80 : (sx + tx) / 2;
                      const d = `M ${sx} ${sy} C ${bend} ${sy}, ${bend} ${ty}, ${tx} ${ty}`;
                      const midX = (sx + tx) / 2;
                      const midY = (sy + ty) / 2;
                      return (
                        <g key={e.id} className={selectedEdgeId === e.id ? "selected" : ""}>
                          <path
                            d={d}
                            className="bp-line-hit"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setSelectedEdgeId(e.id);
                              setSelectedTableId("");
                              setSelectedColIdx(null);
                            }}
                          />
                          <path
                            d={d}
                            className={`bp-line ${!e.isPhysical ? "dashed" : ""} ${e.isPartOf ? "partof" : ""}`}
                            markerEnd="url(#bp-arrow)"
                          />
                          <text x={sx + (right ? 8 : -16)} y={sy - 6}>
                            {e.isPhysical ? "N" : ""}
                          </text>
                          <text x={tx + (right ? -14 : 8)} y={ty - 6}>
                            {e.isPhysical ? "1" : ""}
                          </text>
                          {e.isPartOf && (
                            <g className="bp-edge-tag" transform={`translate(${midX - 28}, ${midY - 10})`}>
                              <rect width="56" height="18" />
                              <text x="28" y="12" textAnchor="middle">
                                Part of
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}

                  {/* Live Drag-to-Connect Preview Line */}
                  {connectDrag && (
                    <path
                      d={`M ${connectDrag.startX} ${connectDrag.startY} C ${(connectDrag.startX + connectDrag.currX) / 2} ${connectDrag.startY}, ${(connectDrag.startX + connectDrag.currX) / 2} ${connectDrag.currY}, ${connectDrag.currX} ${connectDrag.currY}`}
                      className="bp-line dashed"
                      markerEnd="url(#bp-arrow)"
                    />
                  )}
                </svg>

                {/* Table Cards */}
                {tables.map((t) => {
                  const isExp = !!expanded[t.id];
                  const shownCols = isExp ? t.columns : t.columns.slice(0, 10);
                  const isSel = selectedTableId === t.id;
                  const isConnSrc = connectSource === t.name;
                  const isHoverTarget = hoverTarget === t.name && connectDrag !== null;

                  return (
                    <article
                      key={t.id}
                      className={`bp-card ${isSel ? "selected" : ""} ${isConnSrc ? "connect-source" : ""} ${isHoverTarget ? "connect-target-hover" : ""}`}
                      style={{ left: t.x, top: t.y, width: BLUEPRINT_CARD_WIDTH }}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCardClick(t);
                      }}
                    >
                      <header
                        className="bp-card-header"
                        onPointerDown={(e) => {
                          if ((e.target as HTMLElement).closest("button")) return;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          dragRef.current = {
                            id: t.id,
                            startX: e.clientX,
                            startY: e.clientY,
                            origX: t.x,
                            origY: t.y,
                          };
                        }}
                        onPointerMove={(e) => {
                          const d = dragRef.current;
                          if (!d || d.id !== t.id) return;
                          const nx = Math.max(12, Math.round(d.origX + (e.clientX - d.startX) / zoom));
                          const ny = Math.max(12, Math.round(d.origY + (e.clientY - d.startY) / zoom));
                          setTables((prev) => prev.map((item) => (item.id === t.id ? { ...item, x: nx, y: ny } : item)));
                          setDirty(true);
                        }}
                        onPointerUp={() => {
                          dragRef.current = null;
                        }}
                        onPointerCancel={() => {
                          dragRef.current = null;
                        }}
                      >
                        <div className="bp-card-title-row">
                          <span className="bp-card-title" title={t.label}>
                            {t.label || "(ยังไม่ตั้งชื่อ)"}
                          </span>
                          <span className="bp-pill">{t.isExisting ? "ตารางจริง" : "แบบร่าง"}</span>
                        </div>
                        <div className="bp-card-sub">
                          <code title={t.name}>{t.name}</code>
                          <span>{t.columns.length} คอลัมน์</span>
                        </div>

                        {!t.isExisting && (
                          <button
                            type="button"
                            className="bp-port"
                            title="ลากเพื่อเชื่อมความสัมพันธ์ (Ref) ไปยังตารางแม่"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              const sx = t.x + BLUEPRINT_CARD_WIDTH;
                              const sy = t.y + 37;
                              setConnectDrag({ sourceTable: t.name, startX: sx, startY: sy, currX: sx, currY: sy });
                            }}
                          >
                            ↗
                          </button>
                        )}
                      </header>

                      {/* Built-in id row */}
                      <div className="bp-col-row">
                        <span className="bp-col-icon">
                          <Icon name="key" width="12" height="12" />
                        </span>
                        <span className="bp-col-name">
                          id <small style={{ color: "var(--mute)" }}>อัตโนมัติ</small>
                        </span>
                        <span className="bp-col-type">number</span>
                      </div>

                      {/* Columns */}
                      {shownCols.map((c, idx) => (
                        <div
                          key={`${c.name}_${idx}`}
                          className={`bp-col-row ${isSel && selectedColIdx === idx ? "active-col" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (connectMode) {
                              handleCardClick(t);
                              return;
                            }
                            setSelectedTableId(t.id);
                            setSelectedColIdx(idx);
                            setSelectedEdgeId("");
                          }}
                        >
                          <span className="bp-col-icon" title={c.is_key ? "Key" : c.type === "ref" ? "Ref" : c.is_virtual ? "สูตร" : ""}>
                            {c.is_key ? (
                              <Icon name="key" width="12" height="12" />
                            ) : c.type === "ref" ? (
                              "↗"
                            ) : c.is_virtual ? (
                              "ƒ"
                            ) : (
                              "·"
                            )}
                          </span>
                          <span className="bp-col-name" title={`${c.label} (${c.name})`}>
                            {c.label || c.name}
                            {c.required ? " *" : ""}
                          </span>
                          <span className="bp-col-type" title={c.ref_table ? `ref → ${c.ref_table}` : c.type}>
                            {c.type === "ref" && c.ref_table ? `→ ${c.ref_table}` : c.type}
                          </span>
                        </div>
                      ))}

                      {t.columns.length > 10 && (
                        <button
                          type="button"
                          className="schema-more"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpanded((old) => ({ ...old, [t.id]: !old[t.id] }));
                          }}
                        >
                          {isExp ? "ย่อคอลัมน์" : `แสดงอีก ${t.columns.length - 10} คอลัมน์`}
                        </button>
                      )}

                      {!t.isExisting && (
                        <button
                          type="button"
                          className="bp-card-add-col"
                          onClick={(e) => {
                            e.stopPropagation();
                            addColumnToTable(t.id);
                          }}
                        >
                          <Icon name="plus" width="12" height="12" /> เพิ่มคอลัมน์
                        </button>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right Side Inspector */}
        <aside className="bp-inspector" aria-label="แผงตั้งค่าแผนผัง">
          {selectedEdge ? (
            <>
              <div className="bp-inspector-head">
                <div>
                  <h3>ตั้งค่าความสัมพันธ์ (Ref)</h3>
                  <p>
                    {labelOf(selectedEdge.sourceTable)} → {labelOf(selectedEdge.targetTable)}
                  </p>
                </div>
                <button type="button" onClick={() => setSelectedEdgeId("")}>
                  ปิด
                </button>
              </div>

              <div className="bp-field">
                <label>คอลัมน์อ้างอิงในตารางลูก</label>
                <div style={{ fontSize: 13 }}>
                  <strong>{selectedEdge.columnLabel}</strong> <small style={{ color: "var(--mute)" }}>({selectedEdge.columnName})</small>
                </div>
              </div>

              {(() => {
                const srcTbl = tables.find((t) => t.name === selectedEdge.sourceTable);
                const srcCol = srcTbl?.columns.find((c) => c.name === selectedEdge.columnName);
                const readonly = !!srcTbl?.isExisting;
                if (!srcTbl || !srcCol) return null;
                return (
                  <>
                    <div className="bp-field">
                      <label>ตารางแม่ (ปลายทาง)</label>
                      <select
                        disabled={readonly}
                        value={srcCol.ref_table || ""}
                        onChange={(e) => updateEdgeColumn(srcTbl.name, srcCol.name, { ref_table: e.target.value })}
                      >
                        {allRefTargetOptions.map((opt) => (
                          <option key={opt.name} value={opt.name}>
                            {opt.label} ({opt.name}) {opt.isExisting ? "[ตารางจริง]" : "[แบบร่าง]"}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="bp-check-grid" style={{ gridTemplateColumns: "1fr" }}>
                      <label>
                        <input
                          type="checkbox"
                          disabled={readonly}
                          checked={!!srcCol.is_part_of}
                          onChange={(e) =>
                            updateEdgeColumn(srcTbl.name, srcCol.name, {
                              is_part_of: e.target.checked,
                              ref_delete_cascade: e.target.checked ? true : !!srcCol.ref_delete_cascade,
                            })
                          }
                        />
                        Is a part of (รายการย่อยในฟอร์มตารางแม่)
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          disabled={readonly || !!srcCol.is_part_of}
                          checked={!!srcCol.ref_delete_cascade || !!srcCol.is_part_of}
                          onChange={(e) =>
                            updateEdgeColumn(srcTbl.name, srcCol.name, { ref_delete_cascade: e.target.checked })
                          }
                        />
                        ลบข้อมูลลูกอัตโนมัติเมื่อลบตารางแม่ (Cascade)
                      </label>
                    </div>

                    {readonly ? (
                      <p style={{ fontSize: 12, color: "var(--mute)", margin: 0 }}>
                        ความสัมพันธ์นี้เป็นของตารางจริง แก้ไขได้ที่{" "}
                        <Link href={`/t/${srcTbl.name}/edit`} style={{ textDecoration: "underline" }}>
                          หน้าตั้งค่าคอลัมน์
                        </Link>
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={() => removeEdgeRelation(srcTbl.name, srcCol.name)}
                        style={{ marginTop: 4 }}
                      >
                        ลบความสัมพันธ์นี้
                      </button>
                    )}
                  </>
                );
              })()}
            </>
          ) : selectedTable ? (
            <>
              <div className="bp-inspector-head">
                <div>
                  <h3>{selectedTable.isExisting ? "ตารางจริง (อ้างอิง)" : "ตั้งค่าตารางแบบร่าง"}</h3>
                  <p>{selectedTable.name}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTableId("");
                    setSelectedColIdx(null);
                  }}
                >
                  ปิด
                </button>
              </div>

              {selectedTable.isExisting ? (
                <>
                  <p style={{ fontSize: 12, color: "var(--mute)", margin: 0 }}>
                    ตารางนี้มีอยู่ในฐานข้อมูลจริงแล้ว วางไว้บนแผนผังเพื่อให้ตารางแบบร่างลากเส้นเชื่อมความสัมพันธ์มาหาได้
                  </p>
                  <div className="bp-col-list">
                    {selectedTable.columns.map((c) => (
                      <div key={c.name} className="bp-col-item">
                        <div className="bp-col-item-head" style={{ cursor: "default" }}>
                          <span className="bp-col-item-title">{c.label || c.name}</span>
                          <span className="bp-col-item-meta">{c.type}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <Link className="button" href={`/t/${selectedTable.name}/edit`}>
                      เปิดหน้าตั้งค่าตารางจริง
                    </Link>
                    <button type="button" onClick={() => removeTable(selectedTable.id)}>
                      นำออกจากแผนผังนี้
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="bp-field">
                    <label htmlFor="bp-tbl-label">ชื่อที่แสดงของตาราง</label>
                    <input
                      id="bp-tbl-label"
                      value={selectedTable.label}
                      placeholder="เช่น ใบสั่งซ่อม"
                      onChange={(e) => updateTable(selectedTable.id, { label: e.target.value })}
                    />
                  </div>
                  <div className="bp-field">
                    <label htmlFor="bp-tbl-name">ชื่อในระบบ (a-z, 0-9, _)</label>
                    <input
                      id="bp-tbl-name"
                      value={selectedTable.name}
                      placeholder="เช่น repair_orders"
                      onChange={(e) => updateTable(selectedTable.id, { name: e.target.value })}
                    />
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 4 }}>
                    <strong style={{ fontSize: 13 }}>คอลัมน์ ({selectedTable.columns.length})</strong>
                    <button type="button" onClick={() => addColumnToTable(selectedTable.id)}>
                      <Icon name="plus" width="12" height="12" /> เพิ่มคอลัมน์
                    </button>
                  </div>

                  <div className="bp-col-list">
                    {selectedTable.columns.map((c, idx) => {
                      const isOpen = selectedColIdx === idx;
                      return (
                        <div key={`${selectedTable.id}_col_${idx}`} className={`bp-col-item ${isOpen ? "open" : ""}`}>
                          <div
                            className="bp-col-item-head"
                            onClick={() => setSelectedColIdx(isOpen ? null : idx)}
                          >
                            <span className="bp-col-item-title">
                              {c.label || c.name || `คอลัมน์ ${idx + 1}`}
                              {c.required ? " *" : ""}
                            </span>
                            <span className="bp-col-item-meta">{c.type}</span>
                            <div className="bp-col-actions" onClick={(e) => e.stopPropagation()}>
                              <button type="button" disabled={idx === 0} title="เลื่อนขึ้น" onClick={() => moveColumn(selectedTable.id, idx, -1)}>
                                ↑
                              </button>
                              <button
                                type="button"
                                disabled={idx === selectedTable.columns.length - 1}
                                title="เลื่อนลง"
                                onClick={() => moveColumn(selectedTable.id, idx, 1)}
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                disabled={selectedTable.columns.length <= 1}
                                title="ลบคอลัมน์"
                                onClick={() => removeColumn(selectedTable.id, idx)}
                              >
                                ×
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div className="bp-col-item-body">
                              <div className="bp-field-row">
                                <div className="bp-field">
                                  <label>ชื่อที่แสดง</label>
                                  <input
                                    value={c.label}
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { label: e.target.value })}
                                  />
                                </div>
                                <div className="bp-field">
                                  <label>ชื่อในระบบ</label>
                                  <input
                                    value={c.name}
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { name: e.target.value })}
                                  />
                                </div>
                              </div>

                              <div className="bp-field">
                                <label>ชนิดข้อมูล</label>
                                <select
                                  value={c.type}
                                  onChange={(e) => {
                                    const nextType = e.target.value;
                                    updateColumn(selectedTable.id, idx, {
                                      type: nextType,
                                      is_unique: UNIQUE_TYPES.includes(nextType) ? c.is_unique : false,
                                      ref_table: nextType === "ref" ? c.ref_table || "" : "",
                                    });
                                  }}
                                >
                                  {TYPES.map(([val, lbl]) => (
                                    <option key={val} value={val}>
                                      {lbl} ({val})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              {c.type === "ref" && (
                                <>
                                  <div className="bp-field">
                                    <label>ตารางปลายทาง (Ref)</label>
                                    <select
                                      value={c.ref_table || ""}
                                      onChange={(e) => updateColumn(selectedTable.id, idx, { ref_table: e.target.value })}
                                    >
                                      <option value="">-- เลือกตารางปลายทาง --</option>
                                      {allRefTargetOptions.map((opt) => (
                                        <option key={opt.name} value={opt.name}>
                                          {opt.label} ({opt.name}) {opt.isExisting ? "[ตารางจริง]" : "[แบบร่าง]"}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div className="bp-check-grid" style={{ gridTemplateColumns: "1fr" }}>
                                    <label>
                                      <input
                                        type="checkbox"
                                        checked={!!c.is_part_of}
                                        onChange={(e) =>
                                          updateColumn(selectedTable.id, idx, {
                                            is_part_of: e.target.checked,
                                            ref_delete_cascade: e.target.checked ? true : !!c.ref_delete_cascade,
                                          })
                                        }
                                      />
                                      Is a part of (รายการย่อยในตารางแม่)
                                    </label>
                                    <label>
                                      <input
                                        type="checkbox"
                                        disabled={!!c.is_part_of}
                                        checked={!!c.ref_delete_cascade || !!c.is_part_of}
                                        onChange={(e) =>
                                          updateColumn(selectedTable.id, idx, { ref_delete_cascade: e.target.checked })
                                        }
                                      />
                                      ลบตามตารางแม่ (Cascade)
                                    </label>
                                  </div>
                                </>
                              )}

                              {(c.type === "enum" || c.type === "enumlist") && (
                                <div className="bp-field">
                                  <label>ตัวเลือก (คั่นด้วยเครื่องหมายจุลภาค ,)</label>
                                  <input
                                    value={c.options || ""}
                                    placeholder="เช่น รอดำเนินการ, กำลังทำ, เสร็จสิ้น"
                                    onChange={(e) =>
                                      updateColumn(selectedTable.id, idx, {
                                        options: e.target.value,
                                      })
                                    }
                                  />
                                </div>
                              )}

                              <div className="bp-check-grid">
                                <label>
                                  <input
                                    type="checkbox"
                                    disabled={["ref", "enumlist", "list", "signature", "file"].includes(c.type)}
                                    checked={!!c.is_label}
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { is_label: e.target.checked })}
                                  />
                                  Label
                                </label>
                                <label>
                                  <input
                                    type="checkbox"
                                    disabled={!!c.is_virtual || !!c.is_key}
                                    checked={!!c.required || !!c.is_key}
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { required: e.target.checked })}
                                  />
                                  จำเป็น
                                </label>
                                <label>
                                  <input
                                    type="checkbox"
                                    disabled={!!c.is_virtual || !UNIQUE_TYPES.includes(c.type)}
                                    checked={!!c.is_unique}
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { is_unique: e.target.checked })}
                                  />
                                  ห้ามซ้ำ
                                </label>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={!!c.is_virtual}
                                    onChange={(e) =>
                                      updateColumn(selectedTable.id, idx, {
                                        is_virtual: e.target.checked,
                                        is_editable: e.target.checked ? false : true,
                                      })
                                    }
                                  />
                                  ช่องคำนวณ (Virtual)
                                </label>
                              </div>

                              {c.is_virtual && (
                                <div className="bp-field">
                                  <label>สูตรคำนวณ</label>
                                  <input
                                    value={c.virtual_expr || ""}
                                    placeholder="เช่น [price] * [qty]"
                                    onChange={(e) => updateColumn(selectedTable.id, idx, { virtual_expr: e.target.value })}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeTable(selectedTable.id)}
                    style={{ marginTop: 6 }}
                  >
                    ลบตารางนี้ออกจากแผนผัง
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <div className="bp-inspector-head">
                <div>
                  <h3>ภาพรวมแบบร่าง</h3>
                  <p>คลิกที่การ์ดตารางหรือเส้นเชื่อมเพื่อแก้ไข</p>
                </div>
              </div>

              <div className="bp-summary-grid">
                <div className="bp-stat-box">
                  <strong>{validation.stats.newTables}</strong>
                  <span>ตารางแบบร่างใหม่</span>
                </div>
                <div className="bp-stat-box">
                  <strong>{validation.stats.existingReferenced}</strong>
                  <span>ตารางจริงบนแผนผัง</span>
                </div>
                <div className="bp-stat-box">
                  <strong>{validation.stats.totalColumns}</strong>
                  <span>คอลัมน์ใหม่ทั้งหมด</span>
                </div>
                <div className="bp-stat-box">
                  <strong>{validation.stats.relations}</strong>
                  <span>ความสัมพันธ์ (Ref)</span>
                </div>
              </div>

              <div className="bp-field">
                <label htmlFor="bp-desc">บันทึกย่อของแผนผัง</label>
                <textarea
                  id="bp-desc"
                  rows={2}
                  placeholder="อธิบายขอบเขตงานหรือหมายเหตุสำหรับทีม…"
                  value={bpDesc}
                  onChange={(e) => {
                    setBpDesc(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>

              {edges.length > 0 && (
                <div>
                  <strong style={{ fontSize: 12 }}>ความสัมพันธ์บนแผนผัง ({edges.length})</strong>
                  <div className="bp-col-list" style={{ marginTop: 6 }}>
                    {edges.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        style={{ textAlign: "left", fontSize: 12, padding: "6px 9px" }}
                        onClick={() => {
                          setSelectedEdgeId(e.id);
                          setSelectedTableId("");
                        }}
                      >
                        {labelOf(e.sourceTable)}.{e.columnLabel} → {labelOf(e.targetTable)}
                        {e.isPartOf ? " (Part of)" : ""}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ fontSize: 12, color: "var(--mute)", lineHeight: 1.6 }}>
                <strong style={{ color: "var(--ink)" }}>วิธีใช้งานอย่างเร็ว</strong>
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  <li>ลากหัวการ์ดเพื่อจัดตำแหน่งตารางบนผืนผ้าใบ</li>
                  <li>ลากปุ่ม <code>↗</code> ขวาบนของการ์ดตารางลูกไปวางบนตารางแม่เพื่อสร้าง Ref อัตโนมัติ</li>
                  <li>กด <strong>บันทึกแบบร่าง</strong> เพื่อเก็บไว้แก้ต่อ หรือกด <strong>ตรวจสอบและสร้างตารางจริง</strong> เมื่อพร้อม</li>
                </ul>
              </div>
            </>
          )}
        </aside>
      </div>

      {/* Validation & Apply Preview Dialog */}
      {applyModalOpen && (
        <EditorDialog
          title="ตรวจสอบและสร้างตารางจริง"
          subtitle="ระบบจะเรียงลำดับสร้างตารางแม่ก่อนตารางลูกให้อัตโนมัติ"
          busy={applying}
          onClose={() => setApplyModalOpen(false)}
          wide
          footer={
            <>
              <button type="button" disabled={applying} onClick={() => setApplyModalOpen(false)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="primary"
                disabled={applying || !validation.valid}
                onClick={applyBlueprintToDatabase}
              >
                <Icon name="check" width="14" height="14" />{" "}
                {applying ? "กำลังสร้างตารางจริง…" : `ยืนยันสร้างตารางจริง (${validation.creationOrder.length} ตาราง)`}
              </button>
            </>
          }
        >
          {validation.errors.length > 0 && (
            <div className="error-banner" role="alert">
              <strong>พบข้อผิดพลาดที่ต้องแก้ไขก่อนสร้าง ({validation.errors.length} รายการ)</strong>
              <ul className="bp-msg-list">
                {validation.errors.map((errMsg, i) => (
                  <li key={i}>{errMsg}</li>
                ))}
              </ul>
            </div>
          )}

          {validation.warnings.length > 0 && (
            <div style={{ padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 8, marginBottom: 10 }}>
              <strong style={{ fontSize: 12 }}>ข้อควรทราบ ({validation.warnings.length})</strong>
              <ul className="bp-msg-list">
                {validation.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <strong style={{ fontSize: 13 }}>
              ลำดับการสร้างตารางจริง ({validation.creationOrder.length} ตาราง · {validation.stats.totalColumns} คอลัมน์ · {validation.stats.relations} Ref)
            </strong>
            <div className="bp-plan-list">
              {validation.creationOrder.map((tbl, idx) => {
                const refs = tbl.columns.filter((c) => c.type === "ref" && c.ref_table);
                return (
                  <div key={tbl.id} className="bp-plan-row">
                    <div>
                      <strong>
                        {idx + 1}. {tbl.label}
                      </strong>{" "}
                      <span style={{ color: "var(--mute)", fontSize: 12 }}>({tbl.name})</span>
                      <small>
                        {tbl.columns.length} คอลัมน์
                        {refs.length > 0 ? ` · อ้างอิง → ${refs.map((r) => labelOf(r.ref_table!)).join(", ")}` : ""}
                      </small>
                    </div>
                    <span className="bp-pill">สร้างใหม่</span>
                  </div>
                );
              })}
            </div>
          </div>
        </EditorDialog>
      )}
    </section>
  );
}
