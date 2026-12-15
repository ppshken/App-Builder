"use client";
import SearchSelect from "./SearchSelect";
import Icon from "./Icon";
import ActionValueEditor from "./ActionValueEditor";
import type { Column } from "@/lib/columns";
import type { ActionConfig, ModalInputField } from "@/lib/action-config";

type Table = { name: string; label: string; columns: Column[] };
type RuleLite = { name: string; label: string; table_name: string; kind?: string };
type PdfTplLite = { name: string; label: string; table_name: string };

export default function ActionExtraConfigEditor({
  kind,
  tableName,
  cols,
  tables,
  actions,
  pdfTemplates,
  values,
  config,
  busy,
  onValues,
  onConfig,
  formulaField,
}: {
  kind: string;
  tableName: string;
  cols: Column[];
  tables: Table[];
  actions: RuleLite[];
  pdfTemplates: PdfTplLite[];
  values: Record<string, string>;
  config: ActionConfig;
  busy: boolean;
  onValues: (values: Record<string, string>) => void;
  onConfig: (config: ActionConfig) => void;
  formulaField: (id: string, label: string, value: string, onChange: (v: string) => void, optional?: boolean) => React.ReactNode;
}) {
  const patchConfig = (p: Partial<ActionConfig>) => onConfig({ ...config, ...p });
  const physicalCols = cols.filter((c) => !c.is_virtual);

  if (kind === "modal_input") {
    const fields: ModalInputField[] = config.input_columns || [];
    const available = physicalCols.filter((c) => !fields.some((f) => f.column === c.name));
    const addField = () => {
      if (!available.length || fields.length >= 12) return;
      patchConfig({ input_columns: [...fields, { column: available[0].name, required: false, default_expr: "" }] });
    };
    const updateField = (idx: number, p: Partial<ModalInputField>) => {
      patchConfig({ input_columns: fields.map((f, i) => (i === idx ? { ...f, ...p } : f)) });
    };
    const removeField = (idx: number) => {
      patchConfig({ input_columns: fields.filter((_, i) => i !== idx) });
    };
    return (
      <div className="action-values">
        <h3>ตั้งค่า Modal กรอกข้อมูลด่วน (INPUT)</h3>
        <p className="hint">
          เมื่อผู้ใช้กดปุ่ม จะเปิด Popup ให้กรอกเฉพาะคอลัมน์ที่เลือกด้านล่าง และสามารถตั้งค่าคอลัมน์อื่นอัตโนมัติพร้อมกันได้
        </p>
        <div className="chart-kpi-grid-2">
          <div className="field">
            <label>
              หัวข้อ Modal (ไม่บังคับ)
              <input
                disabled={busy}
                maxLength={80}
                placeholder="ใช้ชื่อ Action เป็นค่าเริ่มต้น"
                value={config.modal_title || ""}
                onChange={(e) => patchConfig({ modal_title: e.target.value })}
              />
            </label>
          </div>
          <div className="field">
            <label>
              ข้อความปุ่มยืนยัน
              <input
                disabled={busy}
                maxLength={40}
                placeholder="บันทึก"
                value={config.modal_submit_label || ""}
                onChange={(e) => patchConfig({ modal_submit_label: e.target.value })}
              />
            </label>
          </div>
        </div>

        <div className="dashboard-filter-box-head" style={{ marginTop: 8 }}>
          <strong>คอลัมน์ที่ให้ผู้ใช้กรอกใน Modal ({fields.length}/12)</strong>
          <button type="button" className="primary" disabled={busy || !available.length || fields.length >= 12} onClick={addField}>
            + เพิ่มช่องกรอก
          </button>
        </div>

        {fields.length === 0 ? (
          <small className="hint">ยังไม่ได้เลือกช่องกรอก — กด &quot;+ เพิ่มช่องกรอก&quot; อย่างน้อย 1 คอลัมน์</small>
        ) : (
          <div className="chart-kpi-editor" style={{ margin: "6px 0 12px" }}>
            {fields.map((f, idx) => (
              <div className="dashboard-filter-box" key={`${f.column}-${idx}`}>
                <div className="dashboard-filter-target-row">
                  <SearchSelect
                    aria-label={`คอลัมน์ Modal ${idx + 1}`}
                    disabled={busy}
                    value={f.column}
                    onChange={(e) => updateField(idx, { column: e.target.value })}
                  >
                    {physicalCols
                      .filter((c) => c.name === f.column || !fields.some((x) => x.column === c.name))
                      .map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.label} ({c.type})
                        </option>
                      ))}
                  </SearchSelect>
                  <label className="checkbox-label" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={!!f.required}
                      onChange={(e) => updateField(idx, { required: e.target.checked })}
                    />
                    บังคับกรอก
                  </label>
                  <button
                    type="button"
                    className="chart-kpi-del-btn"
                    aria-label={`ลบช่องกรอก ${idx + 1}`}
                    disabled={busy}
                    onClick={() => removeField(idx)}
                  >
                    ×
                  </button>
                </div>
                {formulaField(
                  `action-${f.column}`,
                  "สูตรค่าเริ่มต้น (เว้นว่าง = ใช้ค่าเดิมของแถว)",
                  f.default_expr || "",
                  (v) => updateField(idx, { default_expr: v }),
                  true
                )}
              </div>
            ))}
          </div>
        )}

        <details className="dashboard-sub-details">
          <summary>เปลี่ยนค่าคอลัมน์อื่นอัตโนมัติพร้อมกัน (ไม่บังคับ · {Object.keys(values).length} ช่อง)</summary>
          <div style={{ marginTop: 10 }}>
            <ActionValueEditor
              columns={cols}
              values={values}
              mode="sequential"
              busy={busy}
              onChange={onValues}
              onMode={() => {}}
              formula={formulaField}
            />
          </div>
        </details>
      </div>
    );
  }

  if (kind === "add_to_table") {
    const targetTable = config.target_table || "";
    const targetCols = (tables.find((t) => t.name === targetTable)?.columns || []).filter((c) => !c.is_virtual);
    const tv = config.target_values || {};
    return (
      <div className="action-values">
        <h3>เพิ่มแถวไปยังอีกตารางหนึ่ง</h3>
        <p className="hint">สร้างแถวใหม่ในตารางปลายทางโดยดึงค่าจากแถวปัจจุบันผ่านสูตร (ไม่ต้องเปิดฟอร์ม)</p>
        <div className="field">
          <label htmlFor="action-target-table">ตารางปลายทาง</label>
          <SearchSelect
            id="action-target-table"
            disabled={busy}
            value={targetTable}
            onChange={(e) => patchConfig({ target_table: e.target.value, target_values: {} })}
          >
            <option value="">— เลือกตารางปลายทาง —</option>
            {tables.map((t) => (
              <option key={t.name} value={t.name}>
                {t.label} ({t.name})
              </option>
            ))}
          </SearchSelect>
        </div>
        {targetTable && (
          <div style={{ marginTop: 8 }}>
            <p className="hint">เลือกคอลัมน์ปลายทางที่ต้องการกำหนดค่า (สูตรอ่านค่าจากแถวต้นทาง {tableName})</p>
            {targetCols.map((c) => (
              <div key={c.name}>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={Object.hasOwn(tv, c.name)}
                    onChange={(e) => {
                      const next = { ...tv };
                      if (e.target.checked) next[c.name] = '""';
                      else delete next[c.name];
                      patchConfig({ target_values: next });
                    }}
                  />
                  {c.label} <small>({c.name})</small>
                </label>
                {Object.hasOwn(tv, c.name) &&
                  formulaField(`target-val-${c.name}`, `ค่าของ ${c.label}`, tv[c.name] || "", (v) =>
                    patchConfig({ target_values: { ...tv, [c.name]: v } })
                  )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (kind === "execute_on_rows") {
    const targetTable = config.target_table || "";
    const targetActions = actions.filter(
      (a) => a.table_name === targetTable && ["set", "add", "copy", "delete", "add_to_table", "call_webhook"].includes(a.kind || "")
    );
    return (
      <div className="action-values">
        <h3>รัน Action กับชุดแถวในตารางอื่น</h3>
        <p className="hint">ประเมินสูตรเพื่อหา id ของแถวปลายทาง (สูงสุด 200 แถว) แล้วสั่งรัน Action ปลายทางทีละแถว</p>
        <div className="chart-kpi-grid-2">
          <div className="field">
            <label htmlFor="exec-target-table">ตารางปลายทาง</label>
            <SearchSelect
              id="exec-target-table"
              disabled={busy}
              value={targetTable}
              onChange={(e) => patchConfig({ target_table: e.target.value, target_action: "" })}
            >
              <option value="">— เลือกตารางปลายทาง —</option>
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.label}
                </option>
              ))}
            </SearchSelect>
          </div>
          <div className="field">
            <label htmlFor="exec-target-action">Action ปลายทางที่จะสั่งรัน</label>
            <SearchSelect
              id="exec-target-action"
              disabled={busy || !targetTable}
              value={config.target_action || ""}
              onChange={(e) => patchConfig({ target_action: e.target.value })}
            >
              <option value="">— เลือก Action —</option>
              {targetActions.map((a) => (
                <option key={a.name} value={a.name}>
                  {a.label}
                </option>
              ))}
            </SearchSelect>
          </div>
        </div>
        {formulaField(
          "action-target-rows-expr",
          "สูตรเลือกชุดแถวปลายทาง (คืนค่าเป็นรายการ id)",
          config.target_rows_expr || "",
          (v) => patchConfig({ target_rows_expr: v })
        )}
        <small className="hint">
          ตัวอย่าง: SELECT(list_inspection[id], [inspection] = [_THISROW].[id]) หรือ LIST([car])
        </small>
      </div>
    );
  }

  if (kind === "export_pdf") {
    const matching = pdfTemplates.filter((t) => t.table_name === tableName);
    return (
      <div className="action-values">
        <h3>สร้างและเปิดไฟล์ PDF ทันที</h3>
        <div className="field">
          <label htmlFor="action-pdf-tpl">แม่แบบ PDF</label>
          <SearchSelect
            id="action-pdf-tpl"
            disabled={busy}
            value={config.pdf_template || ""}
            onChange={(e) => patchConfig({ pdf_template: e.target.value })}
          >
            <option value="">— เลือกแม่แบบ PDF —</option>
            {matching.map((t) => (
              <option key={t.name} value={t.name}>
                {t.label}
              </option>
            ))}
          </SearchSelect>
          {!matching.length && (
            <small className="hint">ยังไม่มีแม่แบบ PDF สำหรับตารางนี้ สร้างได้ที่เมนู Automation → แม่แบบ PDF</small>
          )}
        </div>
        {formulaField(
          "action-pdf-filename",
          "สูตรชื่อไฟล์ PDF (ไม่บังคับ)",
          config.pdf_filename_expr || "",
          (v) => patchConfig({ pdf_filename_expr: v }),
          true
        )}
        <small className="hint">ตัวอย่าง: CONCATENATE(&quot;ใบตรวจ_&quot;, [code]) · เว้นว่างจะใช้ชื่อแม่แบบและรหัสแถว</small>
      </div>
    );
  }

  if (kind === "copy_text") {
    return (
      <div className="action-values">
        <h3>คัดลอกข้อความลงคลิปบอร์ด</h3>
        {formulaField("action-copy-text", "สูตรข้อความที่จะคัดลอก", config.text_expr || "", (v) =>
          patchConfig({ text_expr: v })
        )}
        <small className="hint">ตัวอย่าง: CONCATENATE(&quot;ใบตรวจ &quot;, [code], &quot; สถานะ: &quot;, [status])</small>
      </div>
    );
  }

  if (kind === "open_map") {
    return (
      <div className="action-values">
        <h3>เปิดแผนที่นำทาง (Google Maps)</h3>
        {formulaField("action-map-expr", "สูตรพิกัด (Lat, Long) หรือที่อยู่", config.map_expr || "", (v) =>
          patchConfig({ map_expr: v })
        )}
        <small className="hint">ตัวอย่าง: [location] หรือ [address] · เปิด Google Maps แท็บใหม่ทันที</small>
      </div>
    );
  }

  if (kind === "open_file") {
    const fileCols = cols.filter((c) => c.type === "file");
    return (
      <div className="action-values">
        <h3>เปิดไฟล์จากคอลัมน์</h3>
        <div className="field">
          <label htmlFor="action-file-column">คอลัมน์ชนิดไฟล์ *</label>
          <SearchSelect
            id="action-file-column"
            disabled={busy || fileCols.length === 0}
            value={config.file_column || ""}
            onChange={(e) => patchConfig({ file_column: e.target.value })}
          >
            <option value="">-- เลือกคอลัมน์ชนิดไฟล์ --</option>
            {fileCols.map((c) => (
              <option key={c.name} value={c.name}>
                {c.label} ({c.name})
              </option>
            ))}
          </SearchSelect>
          {fileCols.length === 0 ? (
            <small className="err">ตารางนี้ยังไม่มีคอลัมน์ชนิดไฟล์ (file) กรุณาเพิ่มคอลัมน์ชนิดไฟล์ในหน้า Data ก่อน</small>
          ) : (
            <small className="hint">เมื่อกดปุ่ม ระบบจะเปิดไฟล์ที่แนบอยู่ในคอลัมน์นี้ของแถวที่เลือก</small>
          )}
        </div>
        <div className="field">
          <label htmlFor="action-file-target">วิธีเปิดไฟล์</label>
          <SearchSelect
            id="action-file-target"
            disabled={busy}
            value={config.url_target || "_blank"}
            onChange={(e) => patchConfig({ url_target: e.target.value as "_blank" | "_self" })}
          >
            <option value="_blank">เปิดในแท็บใหม่ (_blank)</option>
            <option value="_self">เปิดในแท็บเดิม (_self)</option>
          </SearchSelect>
        </div>
      </div>
    );
  }

  if (kind === "call_webhook") {
    return (
      <div className="action-values">
        <h3>เรียก Webhook / API ภายนอก</h3>
        <div className="field">
          <label htmlFor="action-webhook-method">HTTP Method</label>
          <SearchSelect
            id="action-webhook-method"
            disabled={busy}
            value={config.webhook_method || "POST"}
            onChange={(e) => patchConfig({ webhook_method: e.target.value as ActionConfig["webhook_method"] })}
          >
            <option value="POST">POST</option>
            <option value="GET">GET</option>
            <option value="PUT">PUT</option>
            <option value="PATCH">PATCH</option>
          </SearchSelect>
        </div>
        {formulaField("action-webhook-url", "สูตร URL Webhook (https://...)", config.webhook_url_expr || "", (v) =>
          patchConfig({ webhook_url_expr: v })
        )}
        <div className="field">
          <label htmlFor="action-webhook-headers">HTTP Headers (JSON Object · ไม่บังคับ)</label>
          <textarea
            id="action-webhook-headers"
            rows={2}
            disabled={busy}
            placeholder='{"Authorization": "Bearer YOUR_TOKEN"}'
            value={config.webhook_headers_json || ""}
            onChange={(e) => patchConfig({ webhook_headers_json: e.target.value })}
          />
        </div>
        {(config.webhook_method || "POST") !== "GET" && (
          <>
            {formulaField(
              "action-webhook-body",
              "สูตร Body Payload (ไม่บังคับ · เว้นว่าง = ส่ง JSON ข้อมูลแถวอัตโนมัติ)",
              config.webhook_body_expr || "",
              (v) => patchConfig({ webhook_body_expr: v }),
              true
            )}
          </>
        )}
      </div>
    );
  }

  return null;
}
