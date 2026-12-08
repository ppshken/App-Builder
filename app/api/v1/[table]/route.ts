import { NextResponse } from "next/server";
import { IDENT } from "@/lib/columns";
import {
  appAccessibleTableSet,
  checkApiRateLimit,
  ensureExternalApiTables,
  hashApiKey,
  hydrateApiKey,
  loadPhysicalColumns,
  normalizeExternalValue,
  recordExternalApiLog,
  withExternalApiPg,
} from "@/lib/external-api";
import type { ApiKeyRecord } from "@/lib/external-api-types";
import type { Client } from "pg";

export const dynamic = "force-dynamic";

function extractRawKey(request: Request): string {
  const auth = request.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return (request.headers.get("x-api-key") || "").trim();
}

async function authenticateKey(
  client: Client,
  request: Request,
  tableName: string,
  perm: "can_read" | "can_create" | "can_update" | "can_delete"
): Promise<{ key: ApiKeyRecord } | { error: string; status: number; key?: ApiKeyRecord }> {
  const raw = extractRawKey(request);
  if (!raw || !raw.startsWith("agk_")) {
    return { error: "Missing or invalid API Key (use Authorization: Bearer agk_... or X-API-Key)", status: 401 };
  }
  const hash = hashApiKey(raw);
  const row = (await client.query(`SELECT * FROM _api_keys WHERE key_hash = $1 LIMIT 1`, [hash])).rows[0];
  if (!row) return { error: "Invalid API Key", status: 401 };
  const key = hydrateApiKey(row);
  if (!key.active) return { error: "API Key is disabled", status: 403, key };
  if (key.expires_at !== null && Date.now() > key.expires_at) {
    return { error: "API Key has expired", status: 403, key };
  }
  if (!checkApiRateLimit(key.id, 120)) {
    return { error: "Rate limit exceeded (120 requests/minute)", status: 429, key };
  }
  if (!IDENT.test(tableName)) {
    return { error: "Invalid table name", status: 400, key };
  }
  const appTables = await appAccessibleTableSet(client, key.app_id);
  if (!appTables.has(tableName)) {
    return { error: `Table "${tableName}" not found in this application`, status: 404, key };
  }
  if (key.allowed_tables.length > 0 && !key.allowed_tables.includes(tableName)) {
    return { error: `API Key is not permitted to access table "${tableName}"`, status: 403, key };
  }
  if (!key[perm]) {
    return { error: `API Key does not have ${perm} permission`, status: 403, key };
  }
  await client.query(
    `UPDATE _api_keys SET last_used_at = $1, request_count = request_count + 1 WHERE id = $2`,
    [Date.now(), key.id]
  );
  return { key };
}

export async function GET(request: Request, ctx: { params: Promise<{ table: string }> }) {
  const { table } = await ctx.params;
  try {
    return await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const auth = await authenticateKey(client, request, table, "can_read");
      if ("error" in auth) {
        if (auth.key) {
          await recordExternalApiLog(client, {
            app_id: auth.key.app_id, kind: "rest_api", source_id: auth.key.id, source_label: auth.key.label,
            method: "GET", table_name: table, status_code: auth.status, message: auth.error,
          });
        }
        return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
      }
      const { key } = auth;
      const url = new URL(request.url);
      const idParam = url.searchParams.get("id");
      const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 50) || 50));
      const offset = Math.max(0, Number(url.searchParams.get("offset") || 0) || 0);
      const cols = await loadPhysicalColumns(client, table);
      const selectCols = ["id", ...cols.keys()].map((c) => `"${c}"`).join(", ");

      if (idParam) {
        const id = Number(idParam);
        if (!Number.isSafeInteger(id) || id < 1) {
          return NextResponse.json({ ok: false, error: "Invalid id parameter" }, { status: 400 });
        }
        const r = await client.query(`SELECT ${selectCols} FROM "t_${table}" WHERE id = $1 LIMIT 1`, [id]);
        await recordExternalApiLog(client, {
          app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
          method: "GET", table_name: table, status_code: r.rows[0] ? 200 : 404, message: `id=${id}`,
        });
        if (!r.rows[0]) return NextResponse.json({ ok: false, error: "Row not found" }, { status: 404 });
        return NextResponse.json({ ok: true, table, item: r.rows[0] });
      }

      const countRes = await client.query(`SELECT count(*)::int AS total FROM "t_${table}"`);
      const rowsRes = await client.query(
        `SELECT ${selectCols} FROM "t_${table}" ORDER BY id DESC LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      await recordExternalApiLog(client, {
        app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
        method: "GET", table_name: table, status_code: 200, message: `returned ${rowsRes.rows.length} rows`,
      });
      return NextResponse.json({
        ok: true,
        table,
        total: Number(countRes.rows[0]?.total || 0),
        limit,
        offset,
        items: rowsRes.rows,
      });
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ table: string }> }) {
  const { table } = await ctx.params;
  try {
    return await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const auth = await authenticateKey(client, request, table, "can_create");
      if ("error" in auth) {
        if (auth.key) {
          await recordExternalApiLog(client, {
            app_id: auth.key.app_id, kind: "rest_api", source_id: auth.key.id, source_label: auth.key.label,
            method: "POST", table_name: table, status_code: auth.status, message: auth.error,
          });
        }
        return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
      }
      const { key } = auth;
      const rawBody = await request.json().catch(() => null);
      if (!rawBody || (typeof rawBody !== "object")) {
        return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
      }
      const records = Array.isArray(rawBody) ? rawBody : [rawBody];
      if (!records.length || records.length > 100) {
        return NextResponse.json({ ok: false, error: "Body must contain 1–100 records" }, { status: 400 });
      }

      const cols = await loadPhysicalColumns(client, table);
      const insertedIds: number[] = [];
      await client.query("BEGIN");
      try {
        for (const rec of records) {
          if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
            throw Object.assign(new Error("Each record must be a JSON object"), { status: 400 });
          }
          const obj = rec as Record<string, unknown>;
          const names: string[] = [];
          const vals: unknown[] = [];
          for (const [colName, colDef] of cols) {
            if (!Object.hasOwn(obj, colName)) {
              if (colDef.required) {
                throw Object.assign(new Error(`Missing required field: ${colName}`), { status: 400 });
              }
              continue;
            }
            const v = normalizeExternalValue(colDef, obj[colName]);
            if (colDef.required && (v === null || v === undefined || v === "")) {
              throw Object.assign(new Error(`Required field cannot be empty: ${colName}`), { status: 400 });
            }
            names.push(colName);
            vals.push(v);
          }
          if (!names.length) throw Object.assign(new Error("No valid table columns provided"), { status: 400 });
          const ins = await client.query(
            `INSERT INTO "t_${table}" (${names.map((n) => `"${n}"`).join(", ")})
             VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
            vals
          );
          insertedIds.push(Number(ins.rows[0].id));
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        const st = Number((e as { status?: number }).status) || 400;
        await recordExternalApiLog(client, {
          app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
          method: "POST", table_name: table, status_code: st, message: (e as Error).message,
        });
        return NextResponse.json({ ok: false, error: (e as Error).message }, { status: st });
      }

      await recordExternalApiLog(client, {
        app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
        method: "POST", table_name: table, status_code: 201, message: `inserted ${insertedIds.length} row(s)`,
      });
      return NextResponse.json({ ok: true, table, id: insertedIds[0], ids: insertedIds }, { status: 201 });
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}

async function handleUpdate(request: Request, table: string, method: "PUT" | "PATCH") {
  return withExternalApiPg(async (client) => {
    await ensureExternalApiTables(client);
    const auth = await authenticateKey(client, request, table, "can_update");
    if ("error" in auth) {
      if (auth.key) {
        await recordExternalApiLog(client, {
          app_id: auth.key.app_id, kind: "rest_api", source_id: auth.key.id, source_label: auth.key.label,
          method, table_name: table, status_code: auth.status, message: auth.error,
        });
      }
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }
    const { key } = auth;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
    }
    const idParam = new URL(request.url).searchParams.get("id") ?? body.id;
    const id = Number(idParam);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ ok: false, error: "Missing or invalid row id" }, { status: 400 });
    }
    const cols = await loadPhysicalColumns(client, table);
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [colName, colDef] of cols) {
      if (!Object.hasOwn(body, colName)) continue;
      vals.push(normalizeExternalValue(colDef, body[colName]));
      sets.push(`"${colName}" = $${vals.length}`);
    }
    if (!sets.length) {
      return NextResponse.json({ ok: false, error: "No valid columns to update" }, { status: 400 });
    }
    vals.push(id);
    const res = await client.query(
      `UPDATE "t_${table}" SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING id`,
      vals
    );
    const status = res.rows[0] ? 200 : 404;
    await recordExternalApiLog(client, {
      app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
      method, table_name: table, status_code: status, message: status === 200 ? `updated id=${id}` : `id=${id} not found`,
    });
    if (!res.rows[0]) return NextResponse.json({ ok: false, error: "Row not found" }, { status: 404 });
    return NextResponse.json({ ok: true, table, id });
  });
}

export async function PUT(request: Request, ctx: { params: Promise<{ table: string }> }) {
  try {
    return await handleUpdate(request, (await ctx.params).table, "PUT");
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}

export async function PATCH(request: Request, ctx: { params: Promise<{ table: string }> }) {
  try {
    return await handleUpdate(request, (await ctx.params).table, "PATCH");
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: { params: Promise<{ table: string }> }) {
  const { table } = await ctx.params;
  try {
    return await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const auth = await authenticateKey(client, request, table, "can_delete");
      if ("error" in auth) {
        if (auth.key) {
          await recordExternalApiLog(client, {
            app_id: auth.key.app_id, kind: "rest_api", source_id: auth.key.id, source_label: auth.key.label,
            method: "DELETE", table_name: table, status_code: auth.status, message: auth.error,
          });
        }
        return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
      }
      const { key } = auth;
      const id = Number(new URL(request.url).searchParams.get("id"));
      if (!Number.isSafeInteger(id) || id < 1) {
        return NextResponse.json({ ok: false, error: "Missing or invalid id parameter" }, { status: 400 });
      }
      const res = await client.query(`DELETE FROM "t_${table}" WHERE id = $1 RETURNING id`, [id]);
      const status = res.rows[0] ? 200 : 404;
      await recordExternalApiLog(client, {
        app_id: key.app_id, kind: "rest_api", source_id: key.id, source_label: key.label,
        method: "DELETE", table_name: table, status_code: status, message: status === 200 ? `deleted id=${id}` : `id=${id} not found`,
      });
      if (!res.rows[0]) return NextResponse.json({ ok: false, error: "Row not found" }, { status: 404 });
      return NextResponse.json({ ok: true, table, id });
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}
