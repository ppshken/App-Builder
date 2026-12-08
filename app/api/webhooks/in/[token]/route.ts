import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  checkApiRateLimit,
  ensureExternalApiTables,
  hydrateIncomingWebhook,
  loadPhysicalColumns,
  normalizeExternalValue,
  readNestedPath,
  recordExternalApiLog,
  withExternalApiPg,
} from "@/lib/external-api";

export const dynamic = "force-dynamic";

function safeSecretMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (!token || !/^whk_[a-f0-9]{16,64}$/.test(token)) {
    return NextResponse.json({ ok: false, error: "Invalid webhook token" }, { status: 400 });
  }
  try {
    return await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const row = (await client.query(`SELECT * FROM _incoming_webhooks WHERE token = $1 LIMIT 1`, [token])).rows[0];
      if (!row) return NextResponse.json({ ok: false, error: "Webhook not found" }, { status: 404 });
      const wh = hydrateIncomingWebhook(row);
      const expectedSecret = String(row.secret_header || "").trim();

      if (!wh.active) {
        return NextResponse.json({ ok: false, error: "Webhook is disabled" }, { status: 403 });
      }
      if (!checkApiRateLimit(wh.id, 120)) {
        return NextResponse.json({ ok: false, error: "Rate limit exceeded (120 hits/minute)" }, { status: 429 });
      }
      if (expectedSecret) {
        const provided = (request.headers.get("x-webhook-secret") || "").trim();
        if (!provided || !safeSecretMatch(expectedSecret, provided)) {
          await recordExternalApiLog(client, {
            app_id: wh.app_id, kind: "webhook", source_id: wh.id, source_label: wh.label,
            method: "POST", table_name: wh.table_name, status_code: 401, message: "Invalid X-Webhook-Secret",
          });
          return NextResponse.json({ ok: false, error: "Invalid X-Webhook-Secret header" }, { status: 401 });
        }
      }

      const rawBody = await request.json().catch(() => null);
      if (!rawBody || typeof rawBody !== "object") {
        return NextResponse.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
      }
      const items = Array.isArray(rawBody) ? rawBody : [rawBody];
      if (!items.length || items.length > 100) {
        return NextResponse.json({ ok: false, error: "Payload must contain 1–100 JSON objects" }, { status: 400 });
      }

      const cols = await loadPhysicalColumns(client, wh.table_name);
      const hasFieldMap = Object.keys(wh.field_map).length > 0;
      let inserted = 0;
      let updated = 0;
      const ids: number[] = [];

      await client.query("BEGIN");
      try {
        for (const item of items) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw Object.assign(new Error("Each payload item must be an object"), { status: 400 });
          }
          const payload = item as Record<string, unknown>;
          const mapped = new Map<string, unknown>();

          if (hasFieldMap) {
            for (const [colName, jsonPath] of Object.entries(wh.field_map)) {
              const colDef = cols.get(colName);
              if (!colDef) continue;
              const rawVal = readNestedPath(payload, jsonPath);
              if (rawVal !== undefined) mapped.set(colName, normalizeExternalValue(colDef, rawVal));
            }
          } else {
            for (const [colName, colDef] of cols) {
              if (Object.hasOwn(payload, colName)) {
                mapped.set(colName, normalizeExternalValue(colDef, payload[colName]));
              }
            }
          }

          // Server-side fixed values
          for (const [k, v] of Object.entries(wh.fixed_values)) {
            const colDef = cols.get(k);
            if (colDef) mapped.set(k, normalizeExternalValue(colDef, v));
          }

          if (!mapped.size) {
            throw Object.assign(new Error("No mapped table columns found in webhook payload"), { status: 400 });
          }

          let existingId: number | null = null;
          if (wh.mode === "upsert" && wh.upsert_key && cols.has(wh.upsert_key) && mapped.has(wh.upsert_key)) {
            const keyVal = mapped.get(wh.upsert_key);
            if (keyVal !== null && keyVal !== undefined && keyVal !== "") {
              const found = await client.query(
                `SELECT id FROM "t_${wh.table_name}" WHERE "${wh.upsert_key}" = $1 LIMIT 1`,
                [keyVal]
              );
              if (found.rows[0]) existingId = Number(found.rows[0].id);
            }
          }

          if (existingId !== null) {
            const entries = [...mapped.entries()];
            const sets = entries.map(([c], i) => `"${c}" = $${i + 1}`).join(", ");
            const vals = [...entries.map(([, v]) => v), existingId];
            await client.query(`UPDATE "t_${wh.table_name}" SET ${sets} WHERE id = $${vals.length}`, vals);
            updated++;
            ids.push(existingId);
          } else {
            const entries = [...mapped.entries()];
            const colSql = entries.map(([c]) => `"${c}"`).join(", ");
            const phSql = entries.map((_, i) => `$${i + 1}`).join(", ");
            const ins = await client.query(
              `INSERT INTO "t_${wh.table_name}" (${colSql}) VALUES (${phSql}) RETURNING id`,
              entries.map(([, v]) => v)
            );
            inserted++;
            ids.push(Number(ins.rows[0].id));
          }
        }

        await client.query(
          `UPDATE _incoming_webhooks SET hit_count = hit_count + 1, last_hit_at = $1 WHERE id = $2`,
          [Date.now(), wh.id]
        );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        const st = Number((e as { status?: number }).status) || 400;
        await recordExternalApiLog(client, {
          app_id: wh.app_id, kind: "webhook", source_id: wh.id, source_label: wh.label,
          method: "POST", table_name: wh.table_name, status_code: st, message: (e as Error).message,
        });
        return NextResponse.json({ ok: false, error: (e as Error).message }, { status: st });
      }

      await recordExternalApiLog(client, {
        app_id: wh.app_id, kind: "webhook", source_id: wh.id, source_label: wh.label,
        method: "POST", table_name: wh.table_name, status_code: 200,
        message: `inserted=${inserted}, updated=${updated}`,
      });
      return NextResponse.json({ ok: true, table: wh.table_name, inserted, updated, ids });
    });
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message || "Internal error" }, { status: 500 });
  }
}
