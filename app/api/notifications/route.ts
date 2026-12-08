import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth-error";
import { authFailure } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import {
  ensureInAppNotificationsTable,
  hydrateInAppNotification,
  withNotificationsPg,
} from "@/lib/in-app-notifications";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";

export const dynamic = "force-dynamic";

async function resolveCurrentUser(request: Request, mutate: boolean) {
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
  const appId = resolved.application?.id || url.searchParams.get("app") || "default";
  return { user: resolved.user, appId };
}

export async function GET(request: Request) {
  try {
    const { user, appId } = await resolveCurrentUser(request, false);
    const url = new URL(request.url);
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 40)));
    const unreadOnly = url.searchParams.get("unread") === "1";

    const data = await withNotificationsPg(async (client) => {
      await ensureInAppNotificationsTable(client);
      const [rowsRes, countRes] = await Promise.all([
        client.query(
          `SELECT * FROM _in_app_notifications
           WHERE app_id = $1 AND user_id = $2 ${unreadOnly ? "AND is_read = 0" : ""}
           ORDER BY created_at DESC LIMIT $3`,
          [appId, user.id, limit]
        ),
        client.query(
          `SELECT COUNT(*)::int AS cnt FROM _in_app_notifications
           WHERE app_id = $1 AND user_id = $2 AND is_read = 0`,
          [appId, user.id]
        ),
      ]);
      return {
        notifications: rowsRes.rows.map((r) => hydrateInAppNotification(r)),
        unread_count: Number(countRes.rows[0]?.cnt || 0),
      };
    });

    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return authFailure(e);
  }
}

export async function PATCH(request: Request) {
  try {
    const { user, appId } = await resolveCurrentUser(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "read");
    const now = Date.now();

    const unread_count = await withNotificationsPg(async (client) => {
      await ensureInAppNotificationsTable(client);
      if (action === "read_all") {
        await client.query(
          `UPDATE _in_app_notifications SET is_read = 1, read_at = $1
           WHERE app_id = $2 AND user_id = $3 AND is_read = 0`,
          [now, appId, user.id]
        );
      } else {
        const id = String(body.id || "").trim();
        if (!id) throw new AuthError("กรุณาระบุรหัสรายการแจ้งเตือน", 400);
        await client.query(
          `UPDATE _in_app_notifications SET is_read = 1, read_at = $1
           WHERE id = $2 AND app_id = $3 AND user_id = $4`,
          [now, id, appId, user.id]
        );
      }
      const res = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM _in_app_notifications
         WHERE app_id = $1 AND user_id = $2 AND is_read = 0`,
        [appId, user.id]
      );
      return Number(res.rows[0]?.cnt || 0);
    });

    return NextResponse.json({ ok: true, unread_count });
  } catch (e) {
    return authFailure(e);
  }
}

export async function DELETE(request: Request) {
  try {
    const { user, appId } = await resolveCurrentUser(request, true);
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "";
    const clearRead = url.searchParams.get("clear_read") === "1";

    await withNotificationsPg(async (client) => {
      await ensureInAppNotificationsTable(client);
      if (clearRead) {
        await client.query(
          `DELETE FROM _in_app_notifications WHERE app_id = $1 AND user_id = $2 AND is_read = 1`,
          [appId, user.id]
        );
      } else if (id) {
        await client.query(
          `DELETE FROM _in_app_notifications WHERE id = $1 AND app_id = $2 AND user_id = $3`,
          [id, appId, user.id]
        );
      }
    });

    return NextResponse.json({ ok: true });
  } catch (e) {
    return authFailure(e);
  }
}
