import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { IDENT } from "@/lib/columns";
import {
  ensurePublicFormTables,
  generatePublicFormId,
  generatePublicSlug,
  hydratePublicForm,
  PUBLIC_SUPPORTED_TYPES,
  withPublicFormsPg,
} from "@/lib/public-forms";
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
    throw new AuthError("เฉพาะผู้พัฒนาแอปเท่านั้นที่จัดการฟอร์มสาธารณะได้", 403);
  }
  return { token, user: resolved.user, application: resolved.application };
}

export async function GET(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, false);
    const items = await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      const res = await client.query(
        `SELECT * FROM _public_forms WHERE app_id = $1 ORDER BY created_at DESC`,
        [application.id]
      );
      return res.rows.map(hydratePublicForm);
    });
    return authJsonResponse(request, { items }, token);
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { token, user, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const tableName = typeof body.table_name === "string" ? body.table_name.trim() : "";
    if (!IDENT.test(tableName)) throw new AuthError("กรุณาเลือกตารางข้อมูลที่ถูกต้อง", 400);
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 140) : "";
    if (!title) throw new AuthError("กรุณากรอกชื่อฟอร์มสาธารณะ", 400);
    const description = typeof body.description === "string" ? body.description.trim().slice(0, 1000) : "";
    const successMessage =
      typeof body.success_message === "string" && body.success_message.trim()
        ? body.success_message.trim().slice(0, 500)
        : "ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณครับ";

    const rawVisible = Array.isArray(body.visible_columns) ? body.visible_columns : [];
    const visibleCols = [...new Set(rawVisible.filter((c): c is string => typeof c === "string" && IDENT.test(c)))];
    if (!visibleCols.length) throw new AuthError("กรุณาเลือกคอลัมน์ที่ให้ผู้กรอกเห็นอย่างน้อย 1 คอลัมน์", 400);

    const rawTracking = Array.isArray(body.tracking_columns) ? body.tracking_columns : [];
    const trackingCols = [...new Set(rawTracking.filter((c): c is string => typeof c === "string" && IDENT.test(c)))];

    const fixedValues: Record<string, string> = {};
    if (body.fixed_values && typeof body.fixed_values === "object" && !Array.isArray(body.fixed_values)) {
      for (const [k, v] of Object.entries(body.fixed_values as Record<string, unknown>)) {
        if (IDENT.test(k) && v != null && String(v).trim() !== "") {
          fixedValues[k] = String(v).slice(0, 500);
        }
      }
    }

    const expiresAt = body.expires_at ? Number(body.expires_at) : null;
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt < 0)) {
      throw new AuthError("วันหมดอายุไม่ถูกต้อง", 400);
    }
    const maxSubmissions = body.max_submissions ? Number(body.max_submissions) : null;
    if (maxSubmissions !== null && (!Number.isSafeInteger(maxSubmissions) || maxSubmissions < 1 || maxSubmissions > 1000000)) {
      throw new AuthError("จำนวนครั้งสูงสุดต้องเป็นจำนวนเต็มบวก", 400);
    }

    const created = await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      const colRes = await client.query(
        `SELECT name, type, is_virtual FROM _columns WHERE table_name = $1`,
        [tableName]
      );
      const physicalCols = new Map(
        colRes.rows
          .filter((r) => Number(r.is_virtual) === 0)
          .map((r) => [String(r.name), String(r.type)])
      );
      if (!physicalCols.size) throw new AuthError("ไม่พบตารางข้อมูลนี้ในระบบ", 404);
      for (const c of visibleCols) {
        const t = physicalCols.get(c);
        if (!t || !PUBLIC_SUPPORTED_TYPES.has(t)) {
          throw new AuthError(`คอลัมน์ [${c}] ไม่รองรับในฟอร์มสาธารณะ`, 400);
        }
      }
      const id = generatePublicFormId();
      const slug = generatePublicSlug();
      const now = Date.now();
      await client.query(
        `INSERT INTO _public_forms
          (id, slug, app_id, table_name, title, description, success_message, visible_columns_json, fixed_values_json,
           tracking_enabled, tracking_columns_json, active, expires_at, max_submissions, submission_count, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,0,$15,$16)`,
        [
          id,
          slug,
          application.id,
          tableName,
          title,
          description,
          successMessage,
          JSON.stringify(visibleCols),
          JSON.stringify(fixedValues),
          body.tracking_enabled === false ? 0 : 1,
          JSON.stringify(trackingCols),
          body.active === false ? 0 : 1,
          expiresAt,
          maxSubmissions,
          user.id,
          now,
        ]
      );
      const row = (await client.query(`SELECT * FROM _public_forms WHERE id = $1`, [id])).rows[0];
      return hydratePublicForm(row);
    });

    return authJsonResponse(request, created, token, 201);
  } catch (error) {
    return authFailure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) throw new AuthError("กรุณาระบุรหัสฟอร์มสาธารณะ", 400);

    const updated = await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      const curRow = (
        await client.query(`SELECT * FROM _public_forms WHERE id = $1 AND app_id = $2`, [id, application.id])
      ).rows[0];
      if (!curRow) throw new AuthError("ไม่พบฟอร์มสาธารณะนี้", 404);
      const cur = hydratePublicForm(curRow);

      const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 140) : cur.title;
      const description = typeof body.description === "string" ? body.description.trim().slice(0, 1000) : cur.description;
      const successMessage =
        typeof body.success_message === "string" && body.success_message.trim()
          ? body.success_message.trim().slice(0, 500)
          : cur.success_message;
      const visibleCols = Array.isArray(body.visible_columns)
        ? [...new Set(body.visible_columns.filter((c): c is string => typeof c === "string" && IDENT.test(c)))]
        : cur.visible_columns;
      if (!visibleCols.length) throw new AuthError("ต้องเลือกคอลัมน์อย่างน้อย 1 คอลัมน์", 400);

      const trackingCols = Array.isArray(body.tracking_columns)
        ? [...new Set(body.tracking_columns.filter((c): c is string => typeof c === "string" && IDENT.test(c)))]
        : cur.tracking_columns;

      let fixedValues = cur.fixed_values;
      if (body.fixed_values && typeof body.fixed_values === "object" && !Array.isArray(body.fixed_values)) {
        fixedValues = {};
        for (const [k, v] of Object.entries(body.fixed_values as Record<string, unknown>)) {
          if (IDENT.test(k) && v != null && String(v).trim() !== "") fixedValues[k] = String(v).slice(0, 500);
        }
      }

      const active = typeof body.active === "boolean" ? body.active : cur.active;
      const trackingEnabled = typeof body.tracking_enabled === "boolean" ? body.tracking_enabled : cur.tracking_enabled;
      const expiresAt = body.expires_at === undefined ? cur.expires_at : body.expires_at ? Number(body.expires_at) : null;
      const maxSubmissions =
        body.max_submissions === undefined ? cur.max_submissions : body.max_submissions ? Number(body.max_submissions) : null;

      await client.query(
        `UPDATE _public_forms
         SET title=$1, description=$2, success_message=$3, visible_columns_json=$4, fixed_values_json=$5,
             tracking_enabled=$6, tracking_columns_json=$7, active=$8, expires_at=$9, max_submissions=$10
         WHERE id=$11 AND app_id=$12`,
        [
          title,
          description,
          successMessage,
          JSON.stringify(visibleCols),
          JSON.stringify(fixedValues),
          trackingEnabled ? 1 : 0,
          JSON.stringify(trackingCols),
          active ? 1 : 0,
          expiresAt,
          maxSubmissions,
          id,
          application.id,
        ]
      );
      const row = (await client.query(`SELECT * FROM _public_forms WHERE id = $1`, [id])).rows[0];
      return hydratePublicForm(row);
    });

    return authJsonResponse(request, updated, token);
  } catch (error) {
    return authFailure(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const id = new URL(request.url).searchParams.get("id") || "";
    if (!id) throw new AuthError("กรุณาระบุรหัสฟอร์มสาธารณะ", 400);
    await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      const res = await client.query(`DELETE FROM _public_forms WHERE id = $1 AND app_id = $2`, [id, application.id]);
      if (!res.rowCount) throw new AuthError("ไม่พบฟอร์มสาธารณะนี้", 404);
    });
    return authJsonResponse(request, { ok: true }, token);
  } catch (error) {
    return authFailure(error);
  }
}
