import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { UNIQUE_TYPES } from "@/lib/columns";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import {
  ensureBlueprintTables,
  generateBlueprintId,
  hydrateBlueprint,
  withBlueprintsPg,
} from "@/lib/schema-blueprints";
import { validateBlueprint, type BlueprintTable } from "@/lib/schema-blueprints-types";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";

export const dynamic = "force-dynamic";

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
    throw new AuthError("เฉพาะผู้พัฒนาแอปเท่านั้นที่จัดการแผนผังฐานข้อมูลได้", 403);
  }
  return { token, user: resolved.user, application: resolved.application, runtime };
}

function forwardHeaders(request: Request, includeJson = false): Headers {
  const h = new Headers();
  const cookie = request.headers.get("cookie");
  if (cookie) h.set("cookie", cookie);
  const host = request.headers.get("host");
  if (host) h.set("host", host);
  const origin = request.headers.get("origin");
  if (origin) h.set("origin", origin);
  if (includeJson) h.set("content-type", "application/json");
  return h;
}

export async function GET(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, false);
    const items = await withBlueprintsPg(async (client) => {
      await ensureBlueprintTables(client);
      const res = await client.query(
        `SELECT * FROM _schema_blueprints WHERE app_id = $1 ORDER BY updated_at DESC, created_at DESC`,
        [application.id]
      );
      return res.rows.map((r) => hydrateBlueprint(r));
    });
    return authJsonResponse(request, { blueprints: items });
  } catch (e) {
    return authFailure(e);
  }
}

export async function POST(request: Request) {
  try {
    const { token, user, application, runtime } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "create");

    if (action === "duplicate") {
      const sourceId = String(body.id || "").trim();
      if (!sourceId) throw new AuthError("กรุณาระบุแผนผังที่ต้องการทำสำเนา", 400);
      const created = await withBlueprintsPg(async (client) => {
        await ensureBlueprintTables(client);
        const existing = await client.query(
          `SELECT * FROM _schema_blueprints WHERE id = $1 AND app_id = $2`,
          [sourceId, application.id]
        );
        if (!existing.rows[0]) throw new AuthError("ไม่พบแผนผังต้นฉบับ", 404);
        const src = hydrateBlueprint(existing.rows[0]);
        const now = Date.now();
        const newId = generateBlueprintId();
        const newName = `${src.name} (สำเนา)`;
        // Reset applied tables back to draft copy only if user wants to edit freely, keep existing flags as-is
        await client.query(
          `INSERT INTO _schema_blueprints (id, app_id, name, description, status, payload_json, applied_at, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 'draft', $5, NULL, $6, $7, $8)`,
          [newId, application.id, newName, src.description, JSON.stringify(src.tables), user.id, now, now]
        );
        const res = await client.query(`SELECT * FROM _schema_blueprints WHERE id = $1`, [newId]);
        return hydrateBlueprint(res.rows[0]);
      });
      return authJsonResponse(request, { ok: true, blueprint: created });
    }

    if (action === "apply") {
      const id = String(body.id || "").trim();
      let tables: BlueprintTable[] = Array.isArray(body.tables) ? (body.tables as BlueprintTable[]) : [];
      let bpName = String(body.name || "").trim();
      let bpDesc = String(body.description || "").trim();

      if (id && tables.length === 0) {
        const loaded = await withBlueprintsPg(async (client) => {
          await ensureBlueprintTables(client);
          const res = await client.query(
            `SELECT * FROM _schema_blueprints WHERE id = $1 AND app_id = $2`,
            [id, application.id]
          );
          return res.rows[0] ? hydrateBlueprint(res.rows[0]) : null;
        });
        if (!loaded) throw new AuthError("ไม่พบแผนผังที่ต้องการสร้างตาราง", 404);
        tables = loaded.tables;
        bpName = bpName || loaded.name;
        bpDesc = bpDesc || loaded.description;
      }

      // Fetch real existing table names in current app
      const baseUrl = new URL(request.url);
      const listReq = new Request(`${baseUrl.origin}/api/tables`, {
        method: "GET",
        headers: forwardHeaders(request, false),
      });
      const listResp = await runtime.builder.listTables(listReq);
      const existingList = (await listResp.json().catch(() => [])) as Array<{ name: string }>;
      const existingNames = new Set(Array.isArray(existingList) ? existingList.map((t) => t.name) : []);

      const check = validateBlueprint(tables, existingNames);
      if (!check.valid) {
        return NextResponse.json(
          { ok: false, error: check.errors[0], errors: check.errors, warnings: check.warnings },
          { status: 400 }
        );
      }

      const created: Array<{ name: string; label: string }> = [];
      for (const tbl of check.creationOrder) {
        const cleanCols = tbl.columns.map((c) => ({
          ...c,
          name: c.name.trim(),
          label: c.label.trim(),
          is_unique: c.is_unique && UNIQUE_TYPES.includes(c.type) ? true : false,
        }));
        const createReq = new Request(`${baseUrl.origin}/api/tables`, {
          method: "POST",
          headers: forwardHeaders(request, true),
          body: JSON.stringify({
            name: tbl.name.trim(),
            label: tbl.label.trim(),
            columns: cleanCols,
          }),
        });
        const createResp = await runtime.builder.createTable(createReq);
        if (!createResp.ok) {
          const errJson = (await createResp.json().catch(() => ({}))) as { error?: string };
          return NextResponse.json(
            {
              ok: false,
              error: `สร้างตาราง "${tbl.label}" (${tbl.name}) ไม่สำเร็จ: ${errJson.error || "ข้อผิดพลาดไม่ทราบสาเหตุ"}`,
              created,
              failedTable: tbl.name,
            },
            { status: 400 }
          );
        }
        created.push({ name: tbl.name.trim(), label: tbl.label.trim() });
      }

      // Mark applied in DB and mark newly created tables as isExisting on the saved blueprint
      const createdSet = new Set(created.map((c) => c.name));
      const updatedTables = tables.map((t) =>
        createdSet.has(t.name.trim()) ? { ...t, isExisting: true } : t
      );
      const now = Date.now();
      let savedBlueprint = null;
      if (id) {
        savedBlueprint = await withBlueprintsPg(async (client) => {
          await ensureBlueprintTables(client);
          await client.query(
            `UPDATE _schema_blueprints
             SET name = COALESCE(NULLIF($1, ''), name),
                 description = $2,
                 status = 'applied',
                 payload_json = $3,
                 applied_at = $4,
                 updated_at = $4
             WHERE id = $5 AND app_id = $6`,
            [bpName, bpDesc, JSON.stringify(updatedTables), now, id, application.id]
          );
          const res = await client.query(`SELECT * FROM _schema_blueprints WHERE id = $1`, [id]);
          return res.rows[0] ? hydrateBlueprint(res.rows[0]) : null;
        });
      }

      return authJsonResponse(request, {
        ok: true,
        created,
        blueprint: savedBlueprint,
        warnings: check.warnings,
      });
    }

    // Default: create new draft blueprint
    const name = String(body.name || "").trim() || "แผนผังฐานข้อมูลใหม่";
    const description = String(body.description || "").trim();
    const tables = Array.isArray(body.tables) ? (body.tables as BlueprintTable[]) : [];
    const now = Date.now();
    const newId = generateBlueprintId();

    const created = await withBlueprintsPg(async (client) => {
      await ensureBlueprintTables(client);
      await client.query(
        `INSERT INTO _schema_blueprints (id, app_id, name, description, status, payload_json, applied_at, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'draft', $5, NULL, $6, $7, $8)`,
        [newId, application.id, name, description, JSON.stringify(tables), user.id, now, now]
      );
      const res = await client.query(`SELECT * FROM _schema_blueprints WHERE id = $1`, [newId]);
      return hydrateBlueprint(res.rows[0]);
    });

    return authJsonResponse(request, { ok: true, blueprint: created });
  } catch (e) {
    return authFailure(e);
  }
}

export async function PATCH(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = String(body.id || "").trim();
    if (!id) throw new AuthError("กรุณาระบุรหัสแผนผัง", 400);

    const updated = await withBlueprintsPg(async (client) => {
      await ensureBlueprintTables(client);
      const existing = await client.query(
        `SELECT * FROM _schema_blueprints WHERE id = $1 AND app_id = $2`,
        [id, application.id]
      );
      if (!existing.rows[0]) throw new AuthError("ไม่พบแผนผังนี้", 404);
      const current = hydrateBlueprint(existing.rows[0]);
      const nextName = body.name !== undefined ? String(body.name).trim() || current.name : current.name;
      const nextDesc = body.description !== undefined ? String(body.description).trim() : current.description;
      const nextTables = Array.isArray(body.tables) ? (body.tables as BlueprintTable[]) : current.tables;
      // If user adds new draft tables to an applied blueprint, flip status back to 'draft'
      const hasDraft = nextTables.some((t) => !t.isExisting);
      const nextStatus = hasDraft ? "draft" : current.status;
      const now = Date.now();

      await client.query(
        `UPDATE _schema_blueprints
         SET name = $1, description = $2, status = $3, payload_json = $4, updated_at = $5
         WHERE id = $6 AND app_id = $7`,
        [nextName, nextDesc, nextStatus, JSON.stringify(nextTables), now, id, application.id]
      );
      const res = await client.query(`SELECT * FROM _schema_blueprints WHERE id = $1`, [id]);
      return hydrateBlueprint(res.rows[0]);
    });

    return authJsonResponse(request, { ok: true, blueprint: updated });
  } catch (e) {
    return authFailure(e);
  }
}

export async function DELETE(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    if (!id) throw new AuthError("กรุณาระบุรหัสแผนผังที่ต้องการลบ", 400);

    await withBlueprintsPg(async (client) => {
      await ensureBlueprintTables(client);
      await client.query(`DELETE FROM _schema_blueprints WHERE id = $1 AND app_id = $2`, [id, application.id]);
    });
    return authJsonResponse(request, { ok: true });
  } catch (e) {
    return authFailure(e);
  }
}
