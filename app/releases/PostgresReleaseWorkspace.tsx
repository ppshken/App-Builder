"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearRuntimeCache, invalidateRuntimeStorage } from "@/lib/runtime-cache";
import type { StructureChange, StructureImpact } from "@/lib/system-release-structure";

type Draft = { id: string; label: string; created_at?: number; updated_at?: number };
type PublishedItem = { id: string; label: string; created_at?: number; backup_file?: string; staging_checkpoint?: true };
type ArchivedItem = { id: string; label: string; created_at?: number; updated_at?: number };

type StagingItem = {
  staging_app_id: string;
  label: string;
  app_label: string;
  mode: string;
  created_at: number;
};

type StagingInfo = {
  current_app_id: string;
  current_app_label: string;
  is_staging: boolean;
  staging_of: {
    prod_app_id: string;
    prod_label: string;
    mode: string;
    label: string;
    created_at: number;
  } | null;
  stagings: StagingItem[];
};

type CompatibilityIssue = {
  severity: "error" | "warning";
  section: string;
  item: string;
  message: string;
};

type StagingDiff = {
  staging_app_id: string;
  prod_app_id: string;
  label: string;
  mode: string;
  total_changes: number;
  revision_stamp: string;
  compatibility?: {
    compatible: boolean;
    error_count: number;
    warning_count: number;
    checked_tables: number;
    issues: CompatibilityIssue[];
  };
  sections: Record<string, { added: string[]; changed: string[]; removed: string[] }>;
};

type Rehearsal = {
  draft_id: string;
  app_name: string;
  drift: boolean;
  ok: boolean;
  revision_stamp: string;
  errors: string[];
  diff: Record<string, { added: number; removed: number; changed: number }>;
  structure: StructureChange[];
  structure_rehearsed: boolean;
  structure_expires_at: number;
  impacts?: StructureImpact[];
};

type RequestRelease = (url: string, body?: unknown) => Promise<any>;

const sections: Record<string, string> = {
  _tables: "ตารางข้อมูลใหม่ (ย้ายเข้าแอปจริง)",
  _app_settings: "การตั้งค่าแอป",
  _table_overlays: "คอลัมน์คำนวณ/ตั้งค่าตารางร่วม",
  _views: "View",
  _slices: "Slice",
  _actions: "Action",
  _automations: "Automation",
  _pdf_templates: "แม่แบบ PDF",
};

const commands: Record<StructureChange["op"], string> = {
  create_table: "เพิ่มตาราง",
  add_column: "เพิ่มคอลัมน์",
  edit_virtual: "แก้สูตรคอลัมน์คำนวณ",
  rename_table: "เปลี่ยนชื่อตาราง",
  drop_table: "ลบตาราง",
  rename_column: "เปลี่ยนชื่อคอลัมน์",
  drop_column: "ลบคอลัมน์",
  convert_column: "แปลงชนิดคอลัมน์เดิม",
  retarget_ref: "ย้ายปลายทาง Ref",
};

const dataTypes = {
  text: "ข้อความ",
  longtext: "ข้อความยาว",
  number: "ตัวเลข",
  decimal: "ทศนิยม",
  date: "วันที่",
  datetime: "วัน–เวลา",
  yesno: "ใช่/ไม่ใช่",
  ref: "Ref",
  list: "List",
  enum: "Enum",
  enumlist: "EnumList",
  image: "รูปภาพ",
  file: "ไฟล์",
  user: "ผู้ใช้",
  phone: "โทรศัพท์",
  email: "อีเมล",
  url: "URL",
  price: "ราคา",
  percent: "เปอร์เซ็นต์",
  rating: "คะแนน",
  duration: "ระยะเวลา",
  time: "เวลา",
  color: "สี",
  signature: "ลายเซ็น",
  latlong: "พิกัด",
};

function fmtDateTime(ms?: number) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString("th-TH");
  } catch {
    return "";
  }
}

export default function PostgresReleaseWorkspace({
  drafts,
  published,
  archived,
  request,
  reload,
}: {
  drafts: Draft[];
  published: PublishedItem[];
  archived: ArchivedItem[];
  request: RequestRelease;
  reload: () => Promise<void>;
}) {
  const reviewPanel = useRef<HTMLElement>(null);
  const stagingReviewPanel = useRef<HTMLElement>(null);
  const [list, setList] = useState<"draft" | "published" | "archived">("draft");
  const [label, setLabel] = useState("");
  const [createMode, setCreateMode] = useState<"staging_config" | "staging_sandbox" | "pg_structure">("staging_config");
  const [includeData, setIncludeData] = useState(true);

  const [stagingInfo, setStagingInfo] = useState<StagingInfo | null>(null);
  const [stagingDiff, setStagingDiff] = useState<StagingDiff | null>(null);
  const [stagingConfirm, setStagingConfirm] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<{ id: string; revision_stamp: string } | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState("");

  const [report, setReport] = useState<Rehearsal | null>(null);
  const [appName, setAppName] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const [operation, setOperation] = useState<StructureChange["op"]>("create_table");
  const [table, setTable] = useState("");
  const [tableLabel, setTableLabel] = useState("");
  const [field, setField] = useState("");
  const [fieldLabel, setFieldLabel] = useState("");
  const [columnType, setColumnType] = useState("text");
  const [targetTable, setTargetTable] = useState("");
  const [computed, setComputed] = useState(false);
  const [formula, setFormula] = useState("");
  const [newName, setNewName] = useState("");
  const [options, setOptions] = useState("");
  const [refMode, setRefMode] = useState<"keep_ids" | "mapping">("keep_ids");
  const [rawMapping, setRawMapping] = useState("");
  const [destructive, setDestructive] = useState("");

  const loadStaging = useCallback(async () => {
    try {
      const r = await fetch("/api/releases/staging", { cache: "no-store" });
      if (r.ok) setStagingInfo(await r.json());
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    void loadStaging();
  }, [loadStaging]);

  const adding = operation === "create_table" || operation === "add_column";
  const changingName = operation === "rename_table" || operation === "rename_column";
  const requiresField = operation !== "rename_table" && operation !== "drop_table";
  const converting = operation === "convert_column";
  const usesRef = operation === "retarget_ref" || ((adding || converting) && columnType === "ref");
  const drops = report?.structure.some((change) => change.op === "drop_table" || change.op === "drop_column");
  const mutate = (body: unknown) => request("/api/releases", body);

  async function work(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function switchApp(appId: string, destination = "/views") {
    const response = await fetch("/api/applications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "select", id: appId }),
    });
    const j = await response.json();
    if (!response.ok) throw new Error(j.error || "สลับแอปไม่สำเร็จ");
    clearRuntimeCache();
    await invalidateRuntimeStorage();
    try {
      localStorage.setItem("nocode:application", JSON.stringify({ id: appId, at: Date.now() }));
    } catch {
      /* ignore */
    }
    location.assign(destination);
  }

  async function inspectStaging(stagingId: string) {
    setStagingDiff(null);
    setStagingConfirm("");
    const diff: StagingDiff = await request("/api/releases/staging", { op: "diff", staging_app_id: stagingId });
    setStagingDiff(diff);
    requestAnimationFrame(() => {
      stagingReviewPanel.current?.focus({ preventScroll: true });
      stagingReviewPanel.current?.scrollIntoView({ block: "start" });
    });
  }

  async function rehearse(id: string) {
    setReport(null);
    setConfirmation("");
    setDestructive("");
    const response = await fetch("/api/releases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "rehearse", draft_id: id }),
    });
    const result = await response.json();
    if (!response.ok && !(response.status === 422 && result?.draft_id)) {
      throw new Error(result?.error || "ซ้อมโครงสร้างไม่สำเร็จ");
    }
    setAppName(result.app_name || "");
    setReport(result as Rehearsal);
    requestAnimationFrame(() => {
      reviewPanel.current?.focus({ preventScroll: true });
      reviewPanel.current?.scrollIntoView({ block: "start" });
    });
  }

  async function saveStructure(structure: StructureChange[]) {
    if (!report) return;
    await mutate({ op: "update_draft", draft_id: report.draft_id, structure });
    setReport({ ...report, structure, structure_rehearsed: false, structure_expires_at: 0, errors: [], impacts: [] });
    setConfirmation("");
    setDestructive("");
  }

  function appendStructure() {
    if (!report) return;
    const column = {
      name: field.trim(),
      label: fieldLabel.trim(),
      type: columnType as Extract<StructureChange, { op: "add_column" }>["column"]["type"],
      ref_table: columnType === "ref" ? targetTable.trim() : null,
      is_virtual: computed,
      virtual_expr: computed ? formula.trim() : null,
      options: ["enum", "enumlist"].includes(columnType) ? options.trim() : "",
    };
    void work(async () => {
      const base = { table: table.trim() };
      const name = field.trim();
      let change: StructureChange;
      switch (operation) {
        case "create_table":
          change = { ...base, op: operation, label: tableLabel.trim(), columns: [column] };
          break;
        case "add_column":
          change = { ...base, op: operation, column };
          break;
        case "edit_virtual":
          change = { ...base, op: operation, name, expression: formula.trim() };
          break;
        case "drop_table":
          change = { ...base, op: operation };
          break;
        case "rename_table":
          change = { ...base, op: operation, new_name: newName.trim() };
          break;
        case "drop_column":
          change = { ...base, op: operation, name };
          break;
        case "rename_column":
          change = { ...base, op: operation, name, new_name: newName.trim() };
          break;
        case "convert_column":
          change = {
            ...base,
            op: operation,
            name,
            type: columnType,
            ...(options.trim() ? { options: options.trim() } : {}),
            ...(usesRef ? { ref_table: targetTable.trim() } : {}),
          };
          break;
        case "retarget_ref": {
          const mapping =
            refMode === "mapping"
              ? rawMapping
                  .trim()
                  .split(/\r?\n/)
                  .map((line) => {
                    const match = /^(\d+)\s*=\s*(\d+)$/.exec(line.trim());
                    if (!match) throw Error("ใส่รหัสเดิม = รหัสใหม่ บรรทัดละหนึ่งคู่ เช่น 12 = 34");
                    return { from: match[1], to: match[2] };
                  })
              : undefined;
          change = { ...base, op: operation, name, mode: refMode, ref_table: targetTable.trim(), mapping };
          break;
        }
      }
      await saveStructure([...report.structure, change]);
      setField("");
      setFieldLabel("");
      setFormula("");
      setNewName("");
      setOptions("");
      setRawMapping("");
    });
  }

  const pendingName = !!report && appName.trim() !== report.app_name;
  const activeDraftLabel = report ? drafts.find((d) => d.id === report.draft_id)?.label : "";
  const totalDraftItems = (stagingInfo?.stagings.length || 0) + drafts.length;

  return (
    <div className="readiness-page release-workspace">
      <header className="release-page-heading">
        <div>
          <h1>เวอร์ชันแอพ</h1>
          <p>สร้างเวอร์ชันพัฒนาแยกจากแอปจริง ตรวจความเปลี่ยนแปลงและซ้อมโครงสร้าง แล้วเผยแพร่เมื่อพร้อม</p>
        </div>
        <Link className="button" href="/readiness">
          ตรวจความพร้อมก่อนเผยแพร่
        </Link>
      </header>

      {error && (
        <p className="error-banner" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="success-banner" role="status">
          {notice}
        </p>
      )}

      {/* Current Workspace Banner */}
      <section className="panel release-current" aria-label="เวอร์ชันที่กำลังใช้งาน">
        <div>
          <small>พื้นที่ทำงานปัจจุบัน</small>
          <strong>
            {stagingInfo?.is_staging && stagingInfo.staging_of
              ? `เวอร์ชันพัฒนา (${stagingInfo.staging_of.mode === "shared" ? "Staging การตั้งค่า" : "Sandbox โครงสร้าง"}) · ${stagingInfo.staging_of.label}`
              : report
              ? `กำลังตรวจฉบับร่าง · ${activeDraftLabel || report.app_name}`
              : "เวอร์ชันจริง"}
          </strong>
          <p>
            {stagingInfo?.is_staging && stagingInfo.staging_of
              ? `กำลังแก้ไขแยกจากแอปจริง "${stagingInfo.staging_of.prod_label}" · แก้ View, Action, Dashboard, สูตร หรือแม่แบบ PDF ได้เต็มที่โดยไม่กระทบผู้ใช้จริง`
              : "การแก้ไขใน Builder จะบันทึกลงเวอร์ชันจริง · แนะนำให้สร้างเวอร์ชันพัฒนา (Staging) ก่อนปรับปรุงงานใหญ่"}
          </p>
        </div>
        <div className="row">
          {stagingInfo?.is_staging && stagingInfo.staging_of && (
            <>
              {stagingInfo.staging_of.mode === "shared" && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void work(() => inspectStaging(stagingInfo.current_app_id))}
                >
                  ตรวจ Diff และเผยแพร่กลับแอปจริง
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void work(() => switchApp(stagingInfo.staging_of!.prod_app_id, "/releases"))}
              >
                กลับแอปจริง
              </button>
            </>
          )}
          {!stagingInfo?.is_staging && report && (
            <button type="button" disabled={busy} onClick={() => setReport(null)}>
              กลับเวอร์ชันจริง
            </button>
          )}
        </div>
      </section>

      {/* Create New Dev Version / Draft */}
      {!stagingInfo?.is_staging && (
        <details className="panel release-create">
          <summary>สร้างเวอร์ชันพัฒนา / ฉบับร่างใหม่</summary>
          <div className="release-create-fields">
            <label>
              ชื่อเวอร์ชันพัฒนา / ฉบับร่าง
              <input
                disabled={busy}
                value={label}
                maxLength={80}
                placeholder="เช่น ปรับฟอร์มตรวจสภาพ v2 หรือ เพิ่ม Dashboard ใหม่"
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>

            <fieldset>
              <legend>ประเภทพื้นที่พัฒนา</legend>
              <div className="release-mode-options">
                <label>
                  <input
                    type="radio"
                    name="pg-release-mode"
                    checked={createMode === "staging_config"}
                    onChange={() => setCreateMode("staging_config")}
                  />
                  <span>
                    <strong>เวอร์ชันพัฒนาการตั้งค่า (Staging App) · แนะนำ</strong>
                    <small>
                      แยกแอปสำหรับพัฒนา View, Dashboard, Action, Slice, สูตร และแม่แบบ PDF โดยไม่กระทบผู้ใช้จริง เสร็จแล้วกดเผยแพร่กลับแอปจริงในคลิกเดียว
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="pg-release-mode"
                    checked={createMode === "staging_sandbox"}
                    onChange={() => setCreateMode("staging_sandbox")}
                  />
                  <span>
                    <strong>พื้นที่พัฒนาโครงสร้าง (Sandbox แยกตาราง)</strong>
                    <small>คัดลอกโครงสร้างตาราง + การตั้งค่า (+ ข้อมูล) ออกเป็นพื้นที่ทดลองแยกต่างหาก 100% ปลอดภัยต่อข้อมูลจริง</small>
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    name="pg-release-mode"
                    checked={createMode === "pg_structure"}
                    onChange={() => setCreateMode("pg_structure")}
                  />
                  <span>
                    <strong>แผนเปลี่ยนแปลงโครงสร้าง (Transaction Rehearsal)</strong>
                    <small>วางแผนเพิ่ม/แก้/แปลงคอลัมน์หรือตาราง แล้วซ้อมรันบน PostgreSQL Transaction Rollback เพื่อดูจำนวนแถวที่กระทบก่อนเผยแพร่จริง</small>
                  </span>
                </label>
              </div>
            </fieldset>

            {createMode === "staging_sandbox" && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={includeData}
                  onChange={(e) => setIncludeData(e.target.checked)}
                />
                คัดลอกข้อมูลเดิมมาไว้ทดสอบใน Sandbox ด้วย
              </label>
            )}

            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={busy || !label.trim()}
                onClick={() =>
                  void work(async () => {
                    if (createMode === "pg_structure") {
                      const draft = await mutate({ op: "create_draft", label });
                      setLabel("");
                      setList("draft");
                      await reload();
                      await rehearse(draft.id);
                      return;
                    }
                    const created = await request("/api/releases/staging", {
                      op: "create",
                      label,
                      mode: createMode === "staging_sandbox" ? "new" : "shared",
                      include_data: createMode === "staging_sandbox" && includeData,
                    });
                    setLabel("");
                    setList("draft");
                    await loadStaging();
                    setNotice(`สร้างเวอร์ชันพัฒนา "${created.label}" เรียบร้อยแล้ว กด "เปิดพื้นที่พัฒนา" เพื่อเริ่มแก้ไข`);
                  })
                }
              >
                {createMode === "pg_structure" ? "สร้างแผนโครงสร้างจากเวอร์ชันจริง" : "สร้างเวอร์ชันพัฒนาจากแอปจริง"}
              </button>
              <button
                type="button"
                disabled={busy || !label.trim()}
                onClick={() =>
                  void work(async () => {
                    await mutate({ op: "snapshot", label });
                    setLabel("");
                    setList("published");
                    await reload();
                    setNotice("บันทึกจุดเวอร์ชัน (Snapshot) แล้ว");
                  })
                }
              >
                บันทึก Snapshot เวอร์ชันจริง
              </button>
            </div>
          </div>
        </details>
      )}

      {/* Version Library Tabs */}
      <section className="panel release-library">
        <div className="release-list-tabs" role="group" aria-label="รายการเวอร์ชัน">
          {(
            [
              ["draft", `เวอร์ชันพัฒนา & ฉบับร่าง (${totalDraftItems})`],
              ["published", `ประวัติเผยแพร่ (${published.length})`],
              ["archived", `เก็บแล้ว (${archived.length})`],
            ] as const
          ).map(([key, title]) => (
            <button key={key} type="button" aria-pressed={list === key} onClick={() => setList(key)}>
              {title}
            </button>
          ))}
        </div>

        {list === "draft" && (
          <>
            {totalDraftItems === 0 && <p className="hint">ยังไม่มีเวอร์ชันพัฒนาหรือฉบับร่าง</p>}

            {/* Staging / Dev Apps */}
            {(stagingInfo?.stagings || []).map((st) => (
              <article key={st.staging_app_id} className="release-list-row">
                <div className="release-list-meta">
                  <strong>{st.label}</strong>
                  <span className="badge blue">
                    {st.mode === "shared" ? "Staging การตั้งค่า" : "Sandbox โครงสร้าง"}
                  </span>
                  <small>
                    {st.app_label}
                    {st.created_at ? ` · ${fmtDateTime(st.created_at)}` : ""}
                  </small>
                </div>
                <div className="row release-list-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void work(() => switchApp(st.staging_app_id, "/views"))}
                  >
                    เปิดพื้นที่พัฒนา
                  </button>
                  {st.mode === "shared" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void work(() => inspectStaging(st.staging_app_id))}
                    >
                      ตรวจ Diff และเผยแพร่
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void work(async () => {
                        await request("/api/releases/staging", { op: "archive", staging_app_id: st.staging_app_id });
                        if (stagingDiff?.staging_app_id === st.staging_app_id) setStagingDiff(null);
                        await loadStaging();
                      })
                    }
                  >
                    เก็บ
                  </button>
                </div>
              </article>
            ))}

            {/* Structure Plan Drafts */}
            {drafts.map((draft) => (
              <article key={draft.id} className="release-list-row">
                <div className="release-list-meta">
                  <strong>{draft.label}</strong>
                  <span className="badge">แผนโครงสร้าง</span>
                  {report?.draft_id === draft.id && <span className="badge blue">กำลังตรวจ</span>}
                  <small>
                    ซ้อมและเผยแพร่โครงสร้าง PostgreSQL
                    {draft.created_at ? ` · ${fmtDateTime(draft.created_at)}` : ""}
                  </small>
                </div>
                <div className="row release-list-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void work(() => rehearse(draft.id))}
                  >
                    ซ้อมและเผยแพร่
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void work(async () => {
                        await mutate({ op: "archive_draft", draft_id: draft.id });
                        if (report?.draft_id === draft.id) setReport(null);
                        await reload();
                      })
                    }
                  >
                    เก็บฉบับร่าง
                  </button>
                </div>
              </article>
            ))}
          </>
        )}

        {list === "published" && (
          <>
            {!published.length && <p className="hint">ยังไม่มีเวอร์ชันที่เผยแพร่</p>}
            {published.map((item) => (
              <article key={item.id} className="release-list-row">
                <div className="release-list-meta">
                  <strong>{item.label}</strong>
                  <small>{item.created_at ? fmtDateTime(item.created_at) : ""}</small>
                </div>
                <div className="row release-list-actions">
                  {item.staging_checkpoint && restoreTarget?.id !== item.id && (
                    <button type="button" disabled={busy} onClick={() => void work(async () => {
                      const current = await request("/api/releases");
                      setRestoreConfirm("");
                      setRestoreTarget({ id: item.id, revision_stamp: current.revision_stamp });
                    })}>
                      ย้อนการตั้งค่า
                    </button>
                  )}
                  {restoreTarget?.id === item.id && (
                    <>
                      <label>
                        พิมพ์ กู้คืนเวอร์ชัน
                        <input value={restoreConfirm} onChange={(event) => setRestoreConfirm(event.target.value)} />
                      </label>
                      <button type="button" disabled={busy} onClick={() => setRestoreTarget(null)}>ยกเลิก</button>
                      <button type="button" className="primary" disabled={busy || restoreConfirm !== "กู้คืนเวอร์ชัน"}
                        onClick={() => void work(async () => {
                          await mutate({ op: "restore", version_id: item.id, expected_stamp: restoreTarget.revision_stamp,
                            confirmation: restoreConfirm });
                          setRestoreTarget(null);
                          clearRuntimeCache();
                          await invalidateRuntimeStorage();
                          setNotice("กู้คืนการตั้งค่าแล้ว");
                          await reload();
                        })}>
                        ยืนยันกู้คืน
                      </button>
                    </>
                  )}
                  {item.backup_file && (
                    <a className="button" href={"/api/backups/" + encodeURIComponent(item.backup_file)} download>
                      ดาวน์โหลดไฟล์สำรองก่อนเผยแพร่
                    </a>
                  )}
                </div>
              </article>
            ))}
          </>
        )}

        {list === "archived" && (
          <>
            {!archived.length && <p className="hint">ยังไม่มีฉบับร่างที่เก็บแล้ว</p>}
            {archived.map((item) => (
              <article key={item.id} className="release-list-row">
                <div className="release-list-meta">
                  <strong>{item.label}</strong>
                  <small>
                    เก็บแล้ว
                    {item.updated_at
                      ? ` · ${fmtDateTime(item.updated_at)}`
                      : item.created_at
                      ? ` · ${fmtDateTime(item.created_at)}`
                      : ""}
                  </small>
                </div>
              </article>
            ))}
          </>
        )}
      </section>

      {/* Staging Diff & Publish Panel */}
      {stagingDiff && (
        <section ref={stagingReviewPanel} className="panel release-review" tabIndex={-1}>
          <div className="release-page-heading">
            <h2>ตรวจความเปลี่ยนแปลงก่อนเผยแพร่ · {stagingDiff.label}</h2>
            <div className="row">
              <button type="button" disabled={busy} onClick={() => void work(() => inspectStaging(stagingDiff.staging_app_id))}>
                ตรวจความเปลี่ยนแปลงใหม่
              </button>
              <button type="button" disabled={busy} onClick={() => setStagingDiff(null)}>
                ปิดผลตรวจ
              </button>
            </div>
          </div>
          <p>
            พบรายการที่แตกต่างจากแอปจริงทั้งหมด <strong>{stagingDiff.total_changes}</strong> รายการ · ระบบจะบันทึกจุดย้อนกลับของแอปจริงให้อัตโนมัติก่อนเผยแพร่
          </p>

          {stagingDiff.compatibility && (
            stagingDiff.compatibility.compatible ? (
              <p className="success-banner" role="status">
                ✓ ตรวจสอบความเข้ากันได้ผ่าน ({stagingDiff.compatibility.checked_tables} ตารางในแอปจริง · Error 0 · คำเตือน {stagingDiff.compatibility.warning_count})
              </p>
            ) : (
              <div className="error-banner" role="alert">
                <strong>
                  พบความไม่เข้ากันกับโครงสร้างข้อมูลจริง {stagingDiff.compatibility.error_count} รายการ (ต้องแก้ไขก่อนเผยแพร่)
                </strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                  {stagingDiff.compatibility.issues.map((iss, i) => (
                    <li key={i}>
                      [{sections[iss.section] || iss.section}] {iss.item}: {iss.message}
                    </li>
                  ))}
                </ul>
              </div>
            )
          )}
          {stagingDiff.compatibility?.compatible && stagingDiff.compatibility.warning_count > 0 && (
            <details className="release-extra">
              <summary>ข้อควรตรวจสอบ ({stagingDiff.compatibility.warning_count} รายการ)</summary>
              <ul>
                {stagingDiff.compatibility.issues.map((iss, i) => (
                  <li key={i}>
                    [{sections[iss.section] || iss.section}] {iss.item}: {iss.message}
                  </li>
                ))}
              </ul>
            </details>
          )}

          <details className="release-extra" open>
            <summary>รายละเอียดความเปลี่ยนแปลงแต่ละหมวด</summary>
            <div className="release-diff-summary">
              {Object.entries(stagingDiff.sections).map(([sec, diff]) => {
                const count = diff.added.length + diff.changed.length + diff.removed.length;
                return (
                  <div className="release-list-row" key={sec}>
                    <div className="release-list-meta">
                      <strong>{sections[sec] || sec}</strong>
                      <small>
                        เพิ่ม {diff.added.length} · แก้ไข {diff.changed.length} · ลบ {diff.removed.length}
                      </small>
                      {count > 0 && (
                        <small style={{ display: "block", marginTop: 4 }}>
                          {diff.added.length > 0 && `+ ${diff.added.join(", ")} `}
                          {diff.changed.length > 0 && `~ ${diff.changed.join(", ")} `}
                          {diff.removed.length > 0 && `- ${diff.removed.join(", ")}`}
                        </small>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </details>

          <div className="release-create-fields">
            <label>
              พิมพ์ “เผยแพร่” เพื่อยืนยันการนำการตั้งค่าจากเวอร์ชันพัฒนาขึ้นแอปจริง
              <input
                aria-label="ยืนยันเผยแพร่ Staging"
                disabled={busy}
                value={stagingConfirm}
                onChange={(e) => setStagingConfirm(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="primary"
              disabled={busy || stagingConfirm !== "เผยแพร่" || stagingDiff.compatibility?.compatible === false}
              onClick={() =>
                void work(async () => {
                  const res = await request("/api/releases/staging", {
                    op: "publish",
                    staging_app_id: stagingDiff.staging_app_id,
                    expected_stamp: stagingDiff.revision_stamp,
                    confirmation: stagingConfirm,
                  });
                  setStagingDiff(null);
                  setStagingConfirm("");
                  setNotice(res.message || "เผยแพร่ลงแอปจริงเรียบร้อยแล้ว");
                  if (stagingInfo?.is_staging && stagingInfo.staging_of) {
                    await switchApp(stagingInfo.staging_of.prod_app_id, "/releases");
                    return;
                  }
                  setList("published");
                  await reload();
                })
              }
            >
              เผยแพร่การตั้งค่าลงแอปจริง
            </button>
          </div>
        </section>
      )}

      {/* PostgreSQL Structure Rehearsal Panel */}
      {report && (
        <section ref={reviewPanel} className="panel release-review" tabIndex={-1}>
          <div className="release-page-heading">
            <h2>ตรวจและซ้อมแผนโครงสร้าง · {activeDraftLabel || report.app_name}</h2>
            <button type="button" disabled={busy} onClick={() => setReport(null)}>
              ปิดผลตรวจ
            </button>
          </div>

          <div className="release-create-fields">
            <label>
              ชื่อแอปในฉบับร่าง
              <input
                disabled={busy}
                value={appName}
                maxLength={120}
                onChange={(event) => setAppName(event.target.value)}
              />
            </label>
            {pendingName && (
              <button
                type="button"
                disabled={busy || !appName.trim()}
                onClick={() =>
                  void work(async () => {
                    await mutate({ op: "update_draft", draft_id: report.draft_id, app_name: appName });
                    await rehearse(report.draft_id);
                  })
                }
              >
                บันทึกชื่อในฉบับร่าง
              </button>
            )}
          </div>

          {report.drift && (
            <div className="error-banner" role="alert">
              <p>เวอร์ชันจริงเปลี่ยนหลังสร้างฉบับร่าง</p>
              <button
                type="button"
                disabled={busy || pendingName}
                onClick={() =>
                  void work(async () => {
                    await mutate({ op: "rebase_draft", draft_id: report.draft_id });
                    await rehearse(report.draft_id);
                  })
                }
              >
                อัปเดตฐานตั้งต้น (Rebase)
              </button>
            </div>
          )}

          <details className="release-extra" open={report.structure.length > 0 || undefined}>
            <summary>แผนโครงสร้างตาราง · {report.structure.length} รายการ</summary>
            <p className="hint">คำสั่งทำตามลำดับ เพิ่มตารางอ้างอิงก่อนเพิ่ม Ref ที่เชื่อมถึงตารางนั้น</p>
            {report.structure.length > 0 && (
              <ol>
                {report.structure.map((change, index) => (
                  <li key={index}>
                    {commands[change.op]} {change.table}
                    {change.op === "add_column" ? "." + change.column.name : "name" in change ? "." + change.name : ""}
                    {"new_name" in change
                      ? " → " + change.new_name
                      : "ref_table" in change && change.ref_table
                      ? " → " + change.ref_table
                      : "type" in change
                      ? " → " + (dataTypes[change.type as keyof typeof dataTypes] ?? change.type)
                      : ""}{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void work(() => saveStructure(report.structure.filter((_, pos) => pos !== index)))}
                    >
                      นำออก
                    </button>
                  </li>
                ))}
              </ol>
            )}
            <div className="release-create-fields">
              <label>
                คำสั่ง
                <select
                  value={operation}
                  disabled={busy}
                  onChange={(event) => setOperation(event.target.value as StructureChange["op"])}
                >
                  {Object.entries(commands).map(([value, title]) => (
                    <option key={value} value={value}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                ชื่อตารางในระบบ
                <input value={table} disabled={busy} onChange={(event) => setTable(event.target.value)} maxLength={41} />
              </label>
              {operation === "create_table" && (
                <label>
                  ชื่อที่แสดงของตาราง
                  <input
                    value={tableLabel}
                    disabled={busy}
                    onChange={(event) => setTableLabel(event.target.value)}
                    maxLength={120}
                  />
                </label>
              )}
              {requiresField && (
                <label>
                  {operation === "create_table" ? "คอลัมน์แรก" : "ชื่อคอลัมน์ในระบบ"}
                  <input value={field} disabled={busy} onChange={(event) => setField(event.target.value)} maxLength={41} />
                </label>
              )}
              {changingName && (
                <label>
                  ชื่อใหม่ในระบบ
                  <input value={newName} disabled={busy} onChange={(event) => setNewName(event.target.value)} maxLength={41} />
                </label>
              )}
              {adding && (
                <label>
                  ชื่อที่แสดงของคอลัมน์
                  <input
                    value={fieldLabel}
                    disabled={busy}
                    onChange={(event) => setFieldLabel(event.target.value)}
                    maxLength={120}
                  />
                </label>
              )}
              {(adding || converting) && (
                <label>
                  ชนิดข้อมูล
                  <select value={columnType} disabled={busy} onChange={(event) => setColumnType(event.target.value)}>
                    {Object.entries(dataTypes)
                      .filter(([value]) => !converting || value !== "user")
                      .map(([value, title]) => (
                        <option key={value} value={value}>
                          {title}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {usesRef && (
                <label>
                  ตารางอ้างอิง
                  <input
                    value={targetTable}
                    disabled={busy}
                    onChange={(event) => setTargetTable(event.target.value)}
                    maxLength={41}
                  />
                </label>
              )}
              {(adding || converting) && ["enum", "enumlist"].includes(columnType) && (
                <label>
                  ตัวเลือก คั่นด้วยจุลภาค
                  <input value={options} disabled={busy} onChange={(event) => setOptions(event.target.value)} maxLength={12000} />
                </label>
              )}
              {operation === "retarget_ref" && (
                <>
                  <label>
                    วิธีจับคู่รหัส
                    <select
                      value={refMode}
                      disabled={busy}
                      onChange={(event) => setRefMode(event.target.value as typeof refMode)}
                    >
                      <option value="keep_ids">ใช้รหัสเดิมและตรวจว่ามีในตารางใหม่</option>
                      <option value="mapping">ระบุคู่รหัสเอง</option>
                    </select>
                  </label>
                  {refMode === "mapping" && (
                    <label>
                      รหัสเดิม = รหัสใหม่ บรรทัดละคู่
                      <textarea
                        value={rawMapping}
                        disabled={busy}
                        onChange={(event) => setRawMapping(event.target.value)}
                        placeholder="12 = 34"
                      />
                    </label>
                  )}
                </>
              )}
              {adding && (
                <label className="checkbox-label">
                  <input type="checkbox" checked={computed} disabled={busy} onChange={(event) => setComputed(event.target.checked)} />
                  คอลัมน์คำนวณ
                </label>
              )}
              {(operation === "edit_virtual" || (adding && computed)) && (
                <label>
                  สูตรคำนวณ
                  <textarea value={formula} disabled={busy} onChange={(event) => setFormula(event.target.value)} maxLength={4000} />
                </label>
              )}
              <button
                type="button"
                disabled={
                  busy ||
                  !table.trim() ||
                  (requiresField && !field.trim()) ||
                  report.structure.length >= 20 ||
                  (changingName && !newName.trim()) ||
                  (usesRef && !targetTable.trim()) ||
                  (operation === "retarget_ref" && refMode === "mapping" && !rawMapping.trim()) ||
                  ((operation === "edit_virtual" || (adding && computed)) && !formula.trim())
                }
                onClick={appendStructure}
              >
                เพิ่มเข้าแผน
              </button>
            </div>
          </details>

          {report.structure.length > 0 && (
            <div className="release-create-fields">
              <button type="button" disabled={busy || report.drift || pendingName} onClick={() => void work(() => rehearse(report.draft_id))}>
                ซ้อมแผนโครงสร้าง
              </button>
              {report.structure_rehearsed && (
                <p className="success-banner" role="status">
                  ซ้อมผ่าน · ใช้ผลได้ถึง {new Date(report.structure_expires_at).toLocaleTimeString("th-TH")}
                </p>
              )}
              {!!report.impacts?.length && (
                <ul>
                  {report.impacts.map((impact, index) => (
                    <li key={index}>
                      {commands[impact.op]} {impact.table}
                      {impact.column ? "." + impact.column : ""} · {impact.rows.toLocaleString()} แถว
                      {impact.changed !== undefined ? " · เปลี่ยนค่า " + impact.changed.toLocaleString() + " แถว" : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {!!report.errors.length && (
            <ul className="error-banner" role="alert">
              {report.errors.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          )}

          <div className="release-create-fields">
            <label>
              พิมพ์ “เผยแพร่” เพื่อยืนยัน
              <input
                aria-label="ยืนยันเผยแพร่"
                disabled={busy}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </label>
            {drops && (
              <label>
                พิมพ์ “ลบข้อมูล” เพื่อยืนยันการลบตารางหรือคอลัมน์
                <input disabled={busy} value={destructive} onChange={(event) => setDestructive(event.target.value)} />
              </label>
            )}
            <button
              type="button"
              className="primary"
              disabled={
                busy ||
                pendingName ||
                report.drift ||
                !report.ok ||
                (!!report.structure.length && !report.structure_rehearsed) ||
                confirmation !== "เผยแพร่" ||
                (!!drops && destructive !== "ลบข้อมูล")
              }
              onClick={() =>
                void work(async () => {
                  await mutate({
                    op: "publish",
                    draft_id: report.draft_id,
                    expected_stamp: report.revision_stamp,
                    confirmation,
                    destructive_confirmation: destructive,
                  });
                  setReport(null);
                  setList("published");
                  await reload();
                  setNotice(report.structure.length ? "เผยแพร่โครงสร้างและการตั้งค่าแล้ว" : "เผยแพร่การตั้งค่าแล้ว");
                })
              }
            >
              {report.structure.length ? "เผยแพร่โครงสร้างและการตั้งค่า" : "เผยแพร่การตั้งค่า"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
