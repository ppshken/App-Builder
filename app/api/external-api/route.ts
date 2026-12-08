import { randomUUID } from "node:crypto";
import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { IDENT } from "@/lib/columns";
import {
  ensureExternalApiTables,
  generateApiKey,
  generateWebhookToken,
  hydrateApiKey,
  hydrateExternalApiLog,
  hydrateIncomingWebhook,
  withExternalApiPg,
} from "@/lib/external-api";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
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
    throw new AuthError("เฉพาะผู้พัฒนาแอปเท่านั้นที่จัดการ API Key และ Webhook ได้", 403);
  }
  return { token, user: resolved.user, application: resolved.application };
}

export async function GET(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, false);
    const data = await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const keysRes = await client.query(`SELECT * FROM _api_keys WHERE app_id = $1 ORDER BY created_at DESC`, [application.id]);
      const whRes = await client.query(`SELECT * FROM _incoming_webhooks WHERE app_id = $1 ORDER BY created_at DESC`, [application.id]);
      const logsRes = await client.query(
        `SELECT * FROM _external_api_logs WHERE app_id = $1 ORDER BY created_at DESC LIMIT 40`,
        [application.id]
      );
      return {
        keys: keysRes.rows.map(hydrateApiKey),
        webhooks: whRes.rows.map(hydrateIncomingWebhook),
        logs: logsRes.rows.map(hydrateExternalApiLog),
      };
    });
    return authJsonResponse(request, data, token);
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { token, user, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const op = String(body.op || "");

    if (op === "create_key") {
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 120) : "";
      if (!label) throw new AuthError("กรุณากรอกชื่อ API Key", 400);
      const allowedTables = Array.isArray(body.allowed_tables)
        ? [...new Set(body.allowed_tables.filter((t): t is string => typeof t === "string" && IDENT.test(t)))]
        : [];
      const expiresAt = body.expires_at ? Number(body.expires_at) : null;
      const { raw, prefix, hash } = generateApiKey();
      const id = randomUUID();
      const now = Date.now();

      const record = await withExternalApiPg(async (client) => {
        await ensureExternalApiTables(client);
        await client.query(
          `INSERT INTO _api_keys
            (id, app_id, label, key_prefix, key_hash, allowed_tables_json, can_read, can_create, can_update, can_delete, active, expires_at, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,$11,$12,$13)`,
          [
            id,
            application.id,
            label,
            prefix,
            hash,
            JSON.stringify(allowedTables),
            body.can_read === false ? 0 : 1,
            body.can_create === true ? 1 : 0,
            body.can_update === true ? 1 : 0,
            body.can_delete === true ? 1 : 0,
            expiresAt,
            user.id,
            now,
          ]
        );
        const row = (await client.query(`SELECT * FROM _api_keys WHERE id = $1`, [id])).rows[0];
        return hydrateApiKey(row);
      });
      return authJsonResponse(request, { key: record, raw_key: raw }, token, 201);
    }

    if (op === "create_webhook") {
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 120) : "";
      if (!label) throw new AuthError("กรุณากรอกชื่อ Incoming Webhook", 400);
      const tableName = typeof body.table_name === "string" ? body.table_name.trim() : "";
      if (!IDENT.test(tableName)) throw new AuthError("กรุณาเลือกตารางปลายทาง", 400);
      const mode = body.mode === "upsert" ? "upsert" : "insert";
      const upsertKey = typeof body.upsert_key === "string" ? body.upsert_key.trim() : "";
      if (mode === "upsert" && !IDENT.test(upsertKey)) {
        throw new AuthError("โหมด Upsert ต้องระบุคอลัมน์อ้างอิง (Upsert Key)", 400);
      }
      const fieldMap: Record<string, string> = {};
      if (body.field_map && typeof body.field_map === "object" && !Array.isArray(body.field_map)) {
        for (const [k, v] of Object.entries(body.field_map as Record<string, unknown>)) {
          if (IDENT.test(k) && typeof v === "string" && v.trim()) fieldMap[k] = v.trim().slice(0, 200);
        }
      }
      const fixedValues: Record<string, string> = {};
      if (body.fixed_values && typeof body.fixed_values === "object" && !Array.isArray(body.fixed_values)) {
        for (const [k, v] of Object.entries(body.fixed_values as Record<string, unknown>)) {
          if (IDENT.test(k) && v != null && String(v).trim() !== "") fixedValues[k] = String(v).trim().slice(0, 300);
        }
      }
      const secretHeader = typeof body.secret_header === "string" ? body.secret_header.trim().slice(0, 200) : "";
      const id = randomUUID();
      const whToken = generateWebhookToken();
      const now = Date.now();

      const record = await withExternalApiPg(async (client) => {
        await ensureExternalApiTables(client);
        await client.query(
          `INSERT INTO _incoming_webhooks
            (id, token, app_id, label, table_name, mode, upsert_key, field_map_json, fixed_values_json, secret_header, active, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,$11,$12)`,
          [
            id,
            whToken,
            application.id,
            label,
            tableName,
            mode,
            upsertKey,
            JSON.stringify(fieldMap),
            JSON.stringify(fixedValues),
            secretHeader,
            user.id,
            now,
          ]
        );
        const row = (await client.query(`SELECT * FROM _incoming_webhooks WHERE id = $1`, [id])).rows[0];
        return hydrateIncomingWebhook(row);
      });
      return authJsonResponse(request, { webhook: record }, token, 201);
    }

    throw new AuthError("ไม่รู้จักคำสั่ง API / Webhook", 400);
  } catch (error) {
    return authFailure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = String(body.kind || "");
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) throw new AuthError("กรุณาระบุรหัสรายการ", 400);

    if (kind === "key") {
      const updated = await withExternalApiPg(async (client) => {
        await ensureExternalApiTables(client);
        const res = await client.query(
          `UPDATE _api_keys SET active = $1 WHERE id = $2 AND app_id = $3 RETURNING *`,
          [body.active === false ? 0 : 1, id, application.id]
        );
        if (!res.rows[0]) throw new AuthError("ไม่พบ API Key นี้", 404);
        return hydrateApiKey(res.rows[0]);
      });
      return authJsonResponse(request, { key: updated }, token);
    }

    if (kind === "webhook") {
      const updated = await withExternalApiPg(async (client) => {
        await ensureExternalApiTables(client);
        const res = await client.query(
          `UPDATE _incoming_webhooks SET active = $1 WHERE id = $2 AND app_id = $3 RETURNING *`,
          [body.active === false ? 0 : 1, id, application.id]
        );
        if (!res.rows[0]) throw new AuthError("ไม่พบ Webhook นี้", 404);
        return hydrateIncomingWebhook(res.rows[0]);
      });
      return authJsonResponse(request, { webhook: updated }, token);
    }

    throw new AuthError("ไม่รู้จักชนิดรายการ", 400);
  } catch (error) {
    return authFailure(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const params = new URL(request.url).searchParams;
    const kind = params.get("kind") || "";
    const id = params.get("id") || "";
    if (!id) throw new AuthError("กรุณาระบุรหัสรายการ", 400);

    await withExternalApiPg(async (client) => {
      await ensureExternalApiTables(client);
      const tbl = kind === "webhook" ? "_incoming_webhooks" : kind === "key" ? "_api_keys" : "";
      if (!tbl) throw new AuthError("ชนิดรายการไม่ถูกต้อง", 400);
      const res = await client.query(`DELETE FROM ${tbl} WHERE id = $1 AND app_id = $2`, [id, application.id]);
      if (!res.rowCount) throw new AuthError("ไม่พบรายการนี้", 404);
    });
    return authJsonResponse(request, { ok: true }, token);
  } catch (error) {
    return authFailure(error);
  }
}
