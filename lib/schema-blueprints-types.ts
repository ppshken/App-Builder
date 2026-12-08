import { IDENT, UNIQUE_TYPES, blankColumn, type Column } from "./columns";

export type BlueprintColumn = Column;

export type BlueprintTable = {
  id: string;
  name: string;
  label: string;
  isExisting?: boolean;
  x: number;
  y: number;
  columns: BlueprintColumn[];
};

export type SchemaBlueprint = {
  id: string;
  app_id: string;
  name: string;
  description: string;
  status: "draft" | "applied";
  tables: BlueprintTable[];
  applied_at: number | null;
  created_by: number;
  created_at: number;
  updated_at: number;
};

export type BlueprintEdge = {
  id: string;
  sourceTable: string;
  targetTable: string;
  columnName: string;
  columnLabel: string;
  columnType: string;
  isPartOf: boolean;
  cascade: boolean;
  available: boolean;
  isPhysical: boolean;
};

export type BlueprintValidationResult = {
  valid: boolean;
  errors: string[];
  warnings: string[];
  creationOrder: BlueprintTable[];
  stats: {
    newTables: number;
    existingReferenced: number;
    totalColumns: number;
    relations: number;
  };
};

export const BLUEPRINT_CARD_WIDTH = 286;
export const BLUEPRINT_ROW_HEIGHT = 32;

export function blueprintCardHeight(table: BlueprintTable, expanded = false): number {
  const shown = expanded ? table.columns.length : Math.min(table.columns.length, 10);
  const moreBtn = table.columns.length > 10 ? 32 : 0;
  const addBtn = table.isExisting ? 0 : 34;
  // header (76) + id row (32) + columns + more + addBtn
  return 108 + shown * BLUEPRINT_ROW_HEIGHT + moreBtn + addBtn;
}

export function extractBlueprintEdges(tables: BlueprintTable[]): BlueprintEdge[] {
  const names = new Set(tables.map((t) => t.name));
  const out: BlueprintEdge[] = [];
  for (const t of tables) {
    for (const c of t.columns) {
      if (c.ref_table && ["ref", "list", "enum", "enumlist"].includes(c.type)) {
        out.push({
          id: `${t.name}:${c.name}`,
          sourceTable: t.name,
          targetTable: c.ref_table,
          columnName: c.name,
          columnLabel: c.label || c.name,
          columnType: c.type,
          isPartOf: !!c.is_part_of,
          cascade: !!(c.ref_delete_cascade || c.is_part_of),
          available: names.has(c.ref_table),
          isPhysical: c.type === "ref" && !c.is_virtual,
        });
      }
    }
  }
  return out;
}

export function sanitizeIdentifier(raw: string, fallback = "item"): string {
  const ascii = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
  if (!ascii) return fallback;
  return /^[a-z]/.test(ascii) ? ascii.slice(0, 48) : `${fallback}_${ascii}`.slice(0, 48);
}

export function makeDefaultBlueprintColumn(name = "name", label = "ชื่อ", isLabel = true): BlueprintColumn {
  return {
    ...blankColumn(),
    name,
    label,
    is_label: isLabel,
  };
}

export function autoLayoutBlueprintTables(tables: BlueprintTable[]): BlueprintTable[] {
  const edges = extractBlueprintEdges(tables);
  const adj = new Map<string, Set<string>>(tables.map((t) => [t.name, new Set()]));
  for (const e of edges) {
    if (e.available && e.sourceTable !== e.targetTable) {
      adj.get(e.targetTable)?.add(e.sourceTable);
      adj.get(e.sourceTable)?.add(e.targetTable);
    }
  }
  const byName = new Map(tables.map((t) => [t.name, t]));
  const pos: Record<string, { x: number; y: number }> = {};
  let baseY = 36;
  // Place parent tables (targets with fewer outgoing refs) first
  const sorted = [...tables].sort((a, b) => {
    const aOut = a.columns.filter((c) => c.type === "ref" && c.ref_table).length;
    const bOut = b.columns.filter((c) => c.type === "ref" && c.ref_table).length;
    return aOut - bOut;
  });
  for (const root of sorted) {
    if (pos[root.name]) continue;
    const queue: Array<{ name: string; level: number }> = [{ name: root.name, level: 0 }];
    const seen = new Set<string>([root.name]);
    const bottoms: number[] = [];
    let cursor = 0;
    while (cursor < queue.length) {
      const { name, level } = queue[cursor++];
      const y = bottoms[level] ?? baseY;
      pos[name] = { x: 36 + level * 380, y };
      bottoms[level] = y + blueprintCardHeight(byName.get(name)!, false) + 52;
      for (const next of adj.get(name) ?? []) {
        if (!pos[next] && !seen.has(next)) {
          seen.add(next);
          queue.push({ name: next, level: level + 1 });
        }
      }
    }
    baseY = Math.max(...bottoms, baseY + 180) + 36;
  }
  return tables.map((t) => ({
    ...t,
    x: pos[t.name]?.x ?? t.x,
    y: pos[t.name]?.y ?? t.y,
  }));
}

export function validateBlueprint(
  tables: BlueprintTable[],
  existingTableNames: Set<string>
): BlueprintValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const draftTables = tables.filter((t) => !t.isExisting);
  const existingOnCanvas = tables.filter((t) => t.isExisting);

  if (draftTables.length === 0) {
    errors.push("ยังไม่มีตารางแบบร่างที่จะสร้าง กรุณาเพิ่มตารางใหม่อย่างน้อย 1 ตาราง");
  }

  const seenTableNames = new Set<string>();
  const allAvailableNames = new Set<string>([
    ...existingTableNames,
    ...draftTables.map((t) => t.name.trim()),
  ]);

  let totalColumns = 0;
  let relations = 0;

  for (const t of draftTables) {
    const tName = (t.name || "").trim();
    const tLabel = (t.label || "").trim();
    const display = tLabel || tName || "(ไม่มีชื่อ)";

    if (!tName) {
      errors.push(`ตาราง "${display}" ยังไม่ได้ตั้งชื่อในระบบ`);
    } else if (!IDENT.test(tName)) {
      errors.push(`ชื่อในระบบของตาราง "${display}" (${tName}) ไม่ถูกต้อง (ต้องขึ้นต้นด้วย a-z และใช้ a-z, 0-9, _ เท่านั้น)`);
    } else {
      if (seenTableNames.has(tName)) {
        errors.push(`ชื่อตารางในระบบ "${tName}" ซ้ำกันในแผนผัง`);
      }
      seenTableNames.add(tName);
      if (existingTableNames.has(tName)) {
        errors.push(`ตาราง "${tName}" มีอยู่ในระบบจริงแล้ว กรุณาเปลี่ยนชื่อในระบบ`);
      }
    }

    if (!tLabel) {
      errors.push(`ตาราง "${tName || display}" ยังไม่ได้ตั้งชื่อที่แสดง`);
    }

    if (!Array.isArray(t.columns) || t.columns.length === 0) {
      errors.push(`ตาราง "${display}" ต้องมีอย่างน้อย 1 คอลัมน์`);
      continue;
    }

    totalColumns += t.columns.length;
    const seenCols = new Set<string>();
    for (let i = 0; i < t.columns.length; i++) {
      const c = t.columns[i];
      const cName = (c.name || "").trim();
      const cLabel = (c.label || "").trim();
      if (!cName) {
        errors.push(`ตาราง "${display}" คอลัมน์ที่ ${i + 1} ยังไม่ได้ตั้งชื่อในระบบ`);
      } else if (!IDENT.test(cName)) {
        errors.push(`ตาราง "${display}" คอลัมน์ "${cName}" มีชื่อในระบบไม่ถูกต้อง`);
      } else if (cName === "id") {
        errors.push(`ตาราง "${display}" ไม่ต้องสร้างคอลัมน์ "id" เอง (ระบบสร้างให้โดยอัตโนมัติ)`);
      } else {
        if (seenCols.has(cName)) {
          errors.push(`ตาราง "${display}" มีชื่อคอลัมน์ "${cName}" ซ้ำกัน`);
        }
        seenCols.add(cName);
      }

      if (!cLabel) {
        errors.push(`ตาราง "${display}" คอลัมน์ "${cName || `#${i + 1}`}" ยังไม่ได้ตั้งชื่อที่แสดง`);
      }

      if (c.is_unique && !UNIQUE_TYPES.includes(c.type)) {
        warnings.push(`ตาราง "${display}" คอลัมน์ "${cLabel || cName}" ชนิด ${c.type} ไม่รองรับการตั้งค่าห้ามซ้ำ ระบบจะปิดให้อัตโนมัติ`);
      }

      if (c.type === "ref") {
        relations++;
        if (!c.ref_table) {
          errors.push(`ตาราง "${display}" คอลัมน์อ้างอิง "${cLabel || cName}" ยังไม่ได้เลือกตารางปลายทาง`);
        } else if (!allAvailableNames.has(c.ref_table)) {
          errors.push(`ตาราง "${display}" คอลัมน์ "${cLabel || cName}" อ้างอิงไปยังตาราง "${c.ref_table}" ที่ไม่มีอยู่ในแผนผังหรือระบบ`);
        }
      }
    }
  }

  // Topological sort (parent tables first, child tables after)
  const draftByName = new Map(draftTables.map((t) => [t.name.trim(), t]));
  const inDegree = new Map<string, number>();
  const childrenOf = new Map<string, Set<string>>();
  for (const t of draftTables) {
    const n = t.name.trim();
    if (!n) continue;
    inDegree.set(n, 0);
    childrenOf.set(n, new Set());
  }
  for (const t of draftTables) {
    const child = t.name.trim();
    if (!child) continue;
    const deps = new Set<string>();
    for (const c of t.columns) {
      if (c.type === "ref" && c.ref_table && c.ref_table !== child && draftByName.has(c.ref_table)) {
        deps.add(c.ref_table);
      }
    }
    for (const parent of deps) {
      childrenOf.get(parent)!.add(child);
      inDegree.set(child, (inDegree.get(child) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [name, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(name);
  }
  const orderedNames: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    orderedNames.push(curr);
    for (const child of childrenOf.get(curr) ?? []) {
      const nextDeg = (inDegree.get(child) ?? 1) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg === 0) queue.push(child);
    }
  }

  const orderedSet = new Set(orderedNames);
  const remaining = draftTables.filter((t) => !orderedSet.has(t.name.trim()));
  if (remaining.length > 0 && draftTables.length > 0) {
    warnings.push(
      `พบความสัมพันธ์วนลูประหว่างตาราง (${remaining.map((t) => t.label || t.name).join(", ")}) ระบบจะสร้างตามลำดับที่เหมาะสมที่สุด`
    );
  }

  const creationOrder = [
    ...orderedNames.map((n) => draftByName.get(n)!).filter(Boolean),
    ...remaining,
  ];

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    creationOrder,
    stats: {
      newTables: draftTables.length,
      existingReferenced: existingOnCanvas.length,
      totalColumns,
      relations,
    },
  };
}
