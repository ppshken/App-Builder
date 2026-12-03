import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { applicationTable, validApplicationId } from "@/lib/application-context";
import { withAuditActor } from "@/lib/audit-context";
import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { systemDatabaseConfiguration } from "@/lib/database-config";
import { parseExpression, references } from "@/lib/expression";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import { cloneSystemApplication } from "@/lib/system-application-clone";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";

export const dynamic = "force-dynamic";

const SYNC_TABLES = ["_table_overlays", "_slices", "_views", "_actions", "_automations", "_pdf_templates", "_app_settings"] as const;
const DELETE_ORDER = ["_views", "_slices", "_actions", "_automations", "_pdf_templates", "_table_overlays"] as const;
const INSERT_ORDER = ["_table_overlays", "_slices", "_views", "_actions", "_automations", "_pdf_templates"] as const;

function syncKeyColumn(logical: string) {
  if (logical === "_app_settings") return "id";
  if (logical === "_table_overlays") return "table_name";
  return "name";
}

async function withPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("ยังไม่ได้ตั้งค่าการเชื่อมต่อ PostgreSQL", 500);
  const useSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(connStr);
  const client = new Client({
    connectionString: connStr,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function ensureStagingTable(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _app_staging_links (
      staging_app_id TEXT PRIMARY KEY,
      prod_app_id TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'shared',
      status TEXT NOT NULL DEFAULT 'active',
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0,
      published_at BIGINT
    )
  `);
}

async function requireBuilder(request: Request, mutate: boolean) {
  if (mutate) assertSameOrigin(request);
  const token = cookieToken(request.headers.get("cookie"));
  if (!token) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
  const runtime = await getSystemRuntime();
  const identity = new SystemRequestIdentity(runtime.database);
  const url = new URL(request.url);
  const resolved = await runtime.database.transaction((session) =>
    identity.resolveInSession(session, token, protectedRequestIdentityOptions(request, url))
  );
  if (!resolved.user) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
  if (!resolved.application) throw new AuthError("กรุณาเลือกแอป", 400);
  if (!resolved.access.builder && !resolved.access.owner) {
    throw new AuthError("ผู้พัฒนาแอปเท่านั้นที่จัดการเวอร์ชันพัฒนาได้", 403);
  }
  return { token, runtime, user: resolved.user, application: resolved.application, access: resolved.access };
}

async function readAppConfig(client: Client, appId: string) {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const logical of SYNC_TABLES) {
    const tbl = applicationTable(appId, logical);
    const key = syncKeyColumn(logical);
    const res = await client.query(`SELECT * FROM "${tbl}" ORDER BY "${key}"`);
    out[logical] = res.rows;
  }
  return out;
}

function reviewStamp(prodId: string, stagingId: string, live: unknown, staged: unknown) {
  return createHash("sha256").update(JSON.stringify([prodId, stagingId, live, staged])).digest("hex");
}

type CompatibilityIssue = {
  severity: "error" | "warning";
  section: string;
  item: string;
  message: string;
};

async function checkStagingCompatibility(
  client: Client,
  prodId: string,
  stagingId: string,
  stagingCfg: Record<string, Record<string, unknown>[]>
) {
  const issues: CompatibilityIssue[] = [];
  // Load all tables accessible by Production App (owned + shared + datasets)
  const ownedRes = await client.query(`SELECT name FROM _tables WHERE owner_app_id = $1`, [prodId]);
  const sharedRes = await client.query(`SELECT table_name AS name FROM _table_shares WHERE target_app_id = $1`, [prodId]);
  const dsRes = await client.query(
    `SELECT table_name AS name FROM _application_datasets WHERE app_id = $1 AND can_read = 1`,
    [prodId]
  );
  // Also include brand-new tables created in Staging App (will be promoted/owned by Production on publish)
  const stagingOwnedRes = await client.query(`SELECT name, label FROM _tables WHERE owner_app_id = $1 ORDER BY label, name`, [stagingId]);
  const stagingNewTables = stagingOwnedRes.rows.map((r) => ({
    name: String(r.name),
    label: String(r.label || r.name),
  }));

  const prodTables = new Set<string>([
    ...ownedRes.rows.map((r) => String(r.name)),
    ...sharedRes.rows.map((r) => String(r.name)),
    ...dsRes.rows.map((r) => String(r.name)),
    ...stagingNewTables.map((t) => t.name),
  ]);

  const colsByTable = new Map<string, Set<string>>();
  for (const tbl of prodTables) {
    const cRes = await client.query(`SELECT name FROM _columns WHERE table_name = $1`, [tbl]);
    colsByTable.set(tbl, new Set(["id", "_THIS", ...cRes.rows.map((r) => String(r.name))]));
  }

  // Include local virtual columns from Production's _table_overlays AND Staging's _table_overlays
  // (Staging's _table_overlays will be published alongside slices/views/actions)
  const addOverlayVirtuals = (rows: Record<string, unknown>[]) => {
    for (const row of rows) {
      const tbl = String(row.table_name || "");
      const set = colsByTable.get(tbl);
      if (!set || !row.config_json) continue;
      try {
        const ov = JSON.parse(String(row.config_json)) as { virtuals?: Array<{ name?: unknown }> };
        if (Array.isArray(ov?.virtuals)) {
          for (const v of ov.virtuals) {
            if (typeof v?.name === "string" && v.name.trim()) set.add(v.name.trim());
          }
        }
      } catch {
        /* ignore malformed overlay */
      }
    }
  };
  try {
    const prodOverlayRes = await client.query(
      `SELECT table_name, config_json FROM "${applicationTable(prodId, "_table_overlays")}"`
    );
    addOverlayVirtuals(prodOverlayRes.rows);
  } catch {
    /* ignore if table absent */
  }
  addOverlayVirtuals(stagingCfg._table_overlays || []);

  const checkFormula = (section: string, item: string, tbl: string, expr: unknown, fieldLabel: string) => {
    if (typeof expr !== "string" || !expr.trim()) return;
    try {
      parseExpression(expr);
      const cols = colsByTable.get(tbl);
      if (cols) {
        for (const ref of references(expr)) {
          if (!cols.has(ref)) {
            issues.push({
              severity: "error",
              section,
              item,
              message: `${fieldLabel}: ไม่พบคอลัมน์ [${ref}] ในตาราง ${tbl} ของแอปจริง`,
            });
          }
        }
      }
    } catch (e) {
      issues.push({
        severity: "error",
        section,
        item,
        message: `${fieldLabel}: สูตรไม่ถูกต้อง (${(e as Error).message})`,
      });
    }
  };

  const viewNames = new Set((stagingCfg._views || []).map((v) => String(v.name || "")));
  const sliceNames = new Set((stagingCfg._slices || []).map((s) => String(s.name || "")));

  // 1. Slices
  for (const s of stagingCfg._slices || []) {
    const name = String(s.label || s.name || "");
    const tbl = String(s.table_name || "");
    if (!prodTables.has(tbl)) {
      issues.push({ severity: "error", section: "_slices", item: name, message: `ไม่พบตาราง "${tbl}" ในแอปจริง` });
      continue;
    }
    checkFormula("_slices", name, tbl, s.filter_expr, "เงื่อนไข Slice");
    try {
      const cols = JSON.parse(String(s.columns_json || "[]"));
      const validCols = colsByTable.get(tbl);
      if (Array.isArray(cols) && validCols) {
        for (const c of cols) {
          if (typeof c === "string" && c && !validCols.has(c)) {
            issues.push({ severity: "warning", section: "_slices", item: name, message: `คอลัมน์ [${c}] ไม่มีอยู่ในตาราง ${tbl} ของแอปจริง` });
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 2. Views
  for (const v of stagingCfg._views || []) {
    const name = String(v.label || v.name || "");
    const kind = String(v.kind || "table");
    const tbl = String(v.table_name || "");
    if (!["dashboard", "custom"].includes(kind)) {
      if (!prodTables.has(tbl)) {
        issues.push({ severity: "error", section: "_views", item: name, message: `ไม่พบตาราง "${tbl}" ในแอปจริง` });
        continue;
      }
      if (v.slice_name && !sliceNames.has(String(v.slice_name))) {
        issues.push({ severity: "error", section: "_views", item: name, message: `อ้างอิง Slice "${String(v.slice_name)}" ที่ไม่มีอยู่` });
      }
      checkFormula("_views", name, tbl, v.show_if, "เงื่อนไข Show_If");
      const validCols = colsByTable.get(tbl);
      if (v.sort_column && validCols && !validCols.has(String(v.sort_column))) {
        issues.push({ severity: "warning", section: "_views", item: name, message: `คอลัมน์เรียงลำดับ [${String(v.sort_column)}] ไม่มีในตาราง ${tbl}` });
      }
    } else if (kind === "dashboard") {
      try {
        const disp = JSON.parse(String(v.display_json || "{}"));
        for (const child of Array.isArray(disp.dashboard_views) ? disp.dashboard_views : []) {
          if (!viewNames.has(String(child))) {
            issues.push({ severity: "error", section: "_views", item: name, message: `Dashboard อ้างอิง View "${String(child)}" ที่ไม่มีอยู่` });
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  // 3. Actions
  for (const a of stagingCfg._actions || []) {
    const name = String(a.label || a.name || "");
    const tbl = String(a.table_name || "");
    if (!prodTables.has(tbl)) {
      issues.push({ severity: "error", section: "_actions", item: name, message: `ไม่พบตาราง "${tbl}" ในแอปจริง` });
      continue;
    }
    checkFormula("_actions", name, tbl, a.condition_expr, "เงื่อนไข Action");
    try {
      const vals = JSON.parse(String(a.values_json || "{}"));
      const validCols = colsByTable.get(tbl);
      if (vals && typeof vals === "object") {
        for (const [col, expr] of Object.entries(vals)) {
          if (validCols && !validCols.has(col)) {
            issues.push({ severity: "error", section: "_actions", item: name, message: `คอลัมน์ปลายทาง [${col}] ไม่มีในตาราง ${tbl} ของแอปจริง` });
          }
          checkFormula("_actions", name, tbl, expr, `สูตรค่า [${col}]`);
        }
      }
    } catch {
      /* ignore */
    }
    try {
      const cfg = JSON.parse(String(a.config_json || "{}"));
      if (cfg?.target_table && !prodTables.has(String(cfg.target_table))) {
        issues.push({ severity: "error", section: "_actions", item: name, message: `ไม่พบตารางปลายทาง "${String(cfg.target_table)}" ในแอปจริง` });
      }
      if (Array.isArray(cfg?.input_columns)) {
        const validCols = colsByTable.get(tbl);
        for (const f of cfg.input_columns) {
          if (f?.column && validCols && !validCols.has(String(f.column))) {
            issues.push({ severity: "error", section: "_actions", item: name, message: `Modal Input อ้างอิงคอลัมน์ [${String(f.column)}] ที่ไม่มีในแอปจริง` });
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 4. Automations & PDF Templates
  for (const wf of stagingCfg._automations || []) {
    const name = String(wf.label || wf.name || "");
    const tbl = String(wf.table_name || "");
    if (tbl && !prodTables.has(tbl)) {
      issues.push({ severity: "error", section: "_automations", item: name, message: `ไม่พบตาราง "${tbl}" ในแอปจริง` });
    }
  }
  for (const tpl of stagingCfg._pdf_templates || []) {
    const name = String(tpl.label || tpl.name || "");
    const tbl = String(tpl.table_name || "");
    if (tbl && !prodTables.has(tbl)) {
      issues.push({ severity: "error", section: "_pdf_templates", item: name, message: `ไม่พบตาราง "${tbl}" ในแอปจริง` });
    }
  }

  const error_count = issues.filter((i) => i.severity === "error").length;
  const warning_count = issues.filter((i) => i.severity === "warning").length;
  return {
    compatible: error_count === 0,
    error_count,
    warning_count,
    checked_tables: prodTables.size,
    new_tables: stagingNewTables,
    issues: issues.slice(0, 50),
  };
}

function diffConfigs(prod: Record<string, Record<string, unknown>[]>, staging: Record<string, Record<string, unknown>[]>) {
  const sections: Record<string, { added: string[]; changed: string[]; removed: string[] }> = {};
  let totalChanges = 0;
  for (const logical of SYNC_TABLES) {
    const keyCol = syncKeyColumn(logical);
    const labelOf = (row: Record<string, unknown>) => String(row.label || row.name || row.table_name || row.id || "");
    const normalize = (row: Record<string, unknown>) => {
      if (logical === "_app_settings") {
        const { name: _ignoreName, ...rest } = row;
        return JSON.stringify(rest);
      }
      if (logical === "_automations") {
        const { enabled: _e, next_run_at: _n, ...rest } = row;
        return JSON.stringify(rest);
      }
      return JSON.stringify(row);
    };
    const pMap = new Map((prod[logical] || []).map((r) => [String(r[keyCol]), r]));
    const sMap = new Map((staging[logical] || []).map((r) => [String(r[keyCol]), r]));
    const added: string[] = [];
    const changed: string[] = [];
    const removed: string[] = [];
    for (const [k, sRow] of sMap) {
      const pRow = pMap.get(k);
      if (!pRow) added.push(labelOf(sRow));
      else if (normalize(pRow) !== normalize(sRow)) changed.push(labelOf(sRow));
    }
    for (const [k, pRow] of pMap) {
      if (!sMap.has(k)) removed.push(labelOf(pRow));
    }
    sections[logical] = { added, changed, removed };
    totalChanges += added.length + changed.length + removed.length;
  }
  return { sections, total_changes: totalChanges };
}

export async function GET(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, false);
    const data = await withPg(async (client) => {
      await ensureStagingTable(client);
      const selfLink = (
        await client.query(
          `SELECT l.*, a.label AS prod_label
           FROM _app_staging_links l
           LEFT JOIN _applications a ON a.id = l.prod_app_id
           WHERE l.staging_app_id = $1 AND l.status = 'active'
           LIMIT 1`,
          [application.id]
        )
      ).rows[0];

      const children = (
        await client.query(
          `SELECT l.staging_app_id, l.prod_app_id, l.label, l.mode, l.status, l.created_at, l.published_at,
                  a.label AS app_label
           FROM _app_staging_links l
           INNER JOIN _applications a ON a.id = l.staging_app_id
           WHERE l.prod_app_id = $1 AND l.status = 'active'
           ORDER BY l.created_at DESC`,
          [application.id]
        )
      ).rows;

      const curAppRow = (await client.query(`SELECT label FROM _applications WHERE id = $1 LIMIT 1`, [application.id])).rows[0];
      return {
        current_app_id: application.id,
        current_app_label: String(curAppRow?.label || application.id),
        is_staging: Boolean(selfLink),
        staging_of: selfLink
          ? {
              prod_app_id: String(selfLink.prod_app_id),
              prod_label: String(selfLink.prod_label || selfLink.prod_app_id),
              mode: String(selfLink.mode),
              label: String(selfLink.label),
              created_at: Number(selfLink.created_at || 0),
            }
          : null,
        stagings: children.map((c) => ({
          staging_app_id: String(c.staging_app_id),
          label: String(c.label),
          app_label: String(c.app_label || c.label),
          mode: String(c.mode),
          created_at: Number(c.created_at || 0),
        })),
      };
    });
    return authJsonResponse(request, data, token, 200);
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { token, runtime, user, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const op = typeof body.op === "string" ? body.op : "";

    if (op === "create") {
      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 80) : "";
      if (!label) throw new AuthError("กรุณากรอกชื่อเวอร์ชันพัฒนา", 400);
      const mode = body.mode === "new" ? "new" : "shared";
      const includeData = Boolean(body.include_data);
      const baseLabel = await withPg(async (client) => {
        const row = (await client.query(`SELECT label FROM _applications WHERE id = $1 LIMIT 1`, [application.id])).rows[0];
        return String(row?.label || application.id);
      });
      const stagingAppLabel = `${baseLabel} [Dev: ${label}]`.slice(0, 120);

      const created = await runtime.database.transaction(async (session) =>
        withAuditActor(user, "/api/releases/staging", () =>
          cloneSystemApplication(session, user, application.id, stagingAppLabel, mode, mode === "new" ? includeData : false)
        )
      );

      await withPg(async (client) => {
        await ensureStagingTable(client);
        await client.query(
          `INSERT INTO _app_staging_links (staging_app_id, prod_app_id, label, mode, status, created_by, created_at)
           VALUES ($1, $2, $3, $4, 'active', $5, $6)`,
          [created.id, application.id, label, mode, user.id, Date.now()]
        );
      });

      return authJsonResponse(
        request,
        { ok: true, staging_app_id: created.id, label, app_label: created.label, mode },
        token,
        201
      );
    }

    if (op === "diff") {
      const stagingId = typeof body.staging_app_id === "string" ? body.staging_app_id.trim() : "";
      if (!validApplicationId(stagingId)) throw new AuthError("รหัสแอปพัฒนาไม่ถูกต้อง", 400);
      const result = await withPg(async (client) => {
        await ensureStagingTable(client);
        const link = (
          await client.query(
            `SELECT * FROM _app_staging_links WHERE staging_app_id = $1 AND status = 'active' LIMIT 1`,
            [stagingId]
          )
        ).rows[0];
        if (!link) throw new AuthError("ไม่พบเวอร์ชันพัฒนานี้", 404);
        const prodId = String(link.prod_app_id);
        if (application.id !== prodId && application.id !== stagingId) {
          throw new AuthError("ไม่มีสิทธิ์ตรวจ Diff ของเวอร์ชันพัฒนานี้", 403);
        }
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        try {
          const prodCfg = await readAppConfig(client, prodId);
          const stagingCfg = await readAppConfig(client, stagingId);
          const compatibility = await checkStagingCompatibility(client, prodId, stagingId, stagingCfg);
          await client.query("COMMIT");
          const diff = diffConfigs(prodCfg, stagingCfg);
          if (compatibility.new_tables.length) {
            diff.sections._tables = {
              added: compatibility.new_tables.map((t) => `${t.label} (${t.name})`),
              changed: [],
              removed: [],
            };
            diff.total_changes += compatibility.new_tables.length;
          }
          return {
            staging_app_id: stagingId,
            prod_app_id: prodId,
            label: String(link.label),
            mode: String(link.mode),
            revision_stamp: reviewStamp(prodId, stagingId, prodCfg, { ...stagingCfg, __new_tables: compatibility.new_tables.map((t) => t.name) }),
            compatibility,
            ...diff,
          };
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        }
      });
      return authJsonResponse(request, result, token, 200);
    }

    if (op === "publish") {
      const stagingId = typeof body.staging_app_id === "string" ? body.staging_app_id.trim() : "";
      const confirmation = typeof body.confirmation === "string" ? body.confirmation.trim() : "";
      if (!validApplicationId(stagingId)) throw new AuthError("รหัสแอปพัฒนาไม่ถูกต้อง", 400);
      if (confirmation !== "เผยแพร่") throw new AuthError("กรุณาพิมพ์ “เผยแพร่” เพื่อยืนยัน", 400);

      const expectedStamp = typeof body.expected_stamp === "string" ? body.expected_stamp : "";
      if (!/^[a-f0-9]{64}$/.test(expectedStamp)) {
        throw new AuthError("กรุณาตรวจความเปลี่ยนแปลงก่อนเผยแพร่", 409);
      }

      const published = await withPg(async (client) => {
        await ensureStagingTable(client);
        await client.query("BEGIN");
        try {
          await client.query("SET LOCAL lock_timeout = '5s'");
          const link = (
            await client.query(
              `SELECT * FROM _app_staging_links WHERE staging_app_id = $1 AND status = 'active' LIMIT 1 FOR UPDATE`,
              [stagingId]
            )
          ).rows[0];
          if (!link) throw new AuthError("ไม่พบเวอร์ชันพัฒนานี้", 404);
          if (String(link.mode) !== "shared") {
            throw new AuthError(
              "เวอร์ชันพื้นที่พัฒนาโครงสร้าง (ตารางแยก) ใช้สำหรับทดลองแยกต่างหาก กรุณานำการเปลี่ยนแปลงโครงสร้างไปซ้อมในแผนโครงสร้างหรือใช้โหมดฉบับร่างการตั้งค่าเพื่อเผยแพร่อัตโนมัติ",
              409
            );
          }
          const prodId = String(link.prod_app_id);
          if (application.id !== prodId && application.id !== stagingId) {
            throw new AuthError("ไม่มีสิทธิ์เผยแพร่เวอร์ชันพัฒนานี้", 403);
          }

          const tables = [prodId, stagingId].flatMap((id) => SYNC_TABLES.map((name) => applicationTable(id, name))).sort();
          // Lock the same configuration tables written by the Builder forms.
          await client.query(`LOCK TABLE ${tables.map((name) => `"${name}"`).join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
          const prodBefore = await readAppConfig(client, prodId);
          const stagingCfg = await readAppConfig(client, stagingId);
          const compatibility = await checkStagingCompatibility(client, prodId, stagingId, stagingCfg);
          if (
            reviewStamp(prodId, stagingId, prodBefore, {
              ...stagingCfg,
              __new_tables: compatibility.new_tables.map((t) => t.name),
            }) !== expectedStamp
          ) {
            throw new AuthError("การตั้งค่าแอปจริงหรือเวอร์ชันพัฒนาเปลี่ยนหลังตรวจ กรุณาตรวจความเปลี่ยนแปลงอีกครั้ง", 409);
          }
          if (!compatibility.compatible) {
            throw new AuthError(
              `เผยแพร่ไม่ได้: พบความไม่เข้ากันกับข้อมูลจริง ${compatibility.error_count} รายการ (${compatibility.issues[0]?.message || ""})`,
              422
            );
          }

          // 1b. Promote brand-new tables created in Staging App so Production owns them,
          // while granting Staging continued access via _application_datasets.
          for (const newTbl of compatibility.new_tables) {
            await client.query(`UPDATE _tables SET owner_app_id = $1 WHERE name = $2 AND owner_app_id = $3`, [
              prodId,
              newTbl.name,
              stagingId,
            ]);
            await client.query(
              `INSERT INTO _application_datasets (app_id, table_name, can_read, can_create, can_update, can_delete, can_export)
               VALUES ($1, $2, 1, 1, 1, 1, 1)
               ON CONFLICT (app_id, table_name) DO NOTHING`,
              [stagingId, newTbl.name]
            );
          }

          const now = Date.now();
          const checkpointId = randomUUID();
          const versionsTbl = applicationTable(prodId, "_app_versions");
          await client.query(
            `INSERT INTO "${versionsTbl}" (id, owner, label, created_at, config_json, before_json)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              checkpointId,
              user.id,
              `ก่อนเผยแพร่จาก Dev: ${String(link.label)}`,
              now,
              JSON.stringify(prodBefore),
              JSON.stringify({ __staging_checkpoint: true }),
            ]
          );

          // 2. Replace config tables atomically in dependency order
          for (const logical of DELETE_ORDER) {
            const tbl = applicationTable(prodId, logical);
            await client.query(`DELETE FROM "${tbl}"`);
          }
          for (const logical of INSERT_ORDER) {
            const tbl = applicationTable(prodId, logical);
            const rows = stagingCfg[logical] || [];
            for (const row of rows) {
              const cols = Object.keys(row);
              if (!cols.length) continue;
              const colSql = cols.map((c) => `"${c}"`).join(", ");
              const valSql = cols.map((_, i) => `$${i + 1}`).join(", ");
              await client.query(
                `INSERT INTO "${tbl}" (${colSql}) VALUES (${valSql})`,
                cols.map((c) => row[c])
              );
            }
          }

          // 3. Update _app_settings (preserve prod app's original name)
          const prodName = prodBefore._app_settings?.[0]?.name;
          const stSettings = stagingCfg._app_settings?.[0];
          if (stSettings) {
            const merged = { ...stSettings, ...(prodName ? { name: prodName } : {}) };
            const cols = Object.keys(merged).filter((c) => c !== "id");
            if (cols.length) {
              const setSql = cols.map((c, i) => `"${c}" = $${i + 1}`).join(", ");
              await client.query(
                `UPDATE "${applicationTable(prodId, "_app_settings")}" SET ${setSql} WHERE id = 1`,
                cols.map((c) => merged[c])
              );
            }
          }

          await client.query("COMMIT");
          return {
            ok: true,
            prod_app_id: prodId,
            checkpoint_id: checkpointId,
            message: `เผยแพร่การตั้งค่าจาก "${String(link.label)}" ลงเวอร์ชันจริงเรียบร้อยแล้ว (บันทึกจุดย้อนกลับอัตโนมัติแล้ว)`,
          };
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          if ((err as { code?: string }).code === "55P03" || (err as { code?: string }).code === "40P01") {
            throw new AuthError("กำลังมีการเปลี่ยนการตั้งค่า กรุณาตรวจความเปลี่ยนแปลงและลองใหม่", 409);
          }
          throw err;
        }
      });

      return authJsonResponse(request, published, token, 200);
    }

    if (op === "archive") {
      const stagingId = typeof body.staging_app_id === "string" ? body.staging_app_id.trim() : "";
      if (!validApplicationId(stagingId)) throw new AuthError("รหัสแอปพัฒนาไม่ถูกต้อง", 400);
      await withPg(async (client) => {
        await ensureStagingTable(client);
        await client.query(`UPDATE _app_staging_links SET status = 'archived' WHERE staging_app_id = $1`, [stagingId]);
      });
      return authJsonResponse(request, { ok: true, message: "ซ่อนลิงก์เวอร์ชันพัฒนาแล้ว" }, token, 200);
    }

    throw new AuthError("ไม่รู้จักคำสั่ง Staging", 400);
  } catch (error) {
    return authFailure(error);
  }
}
