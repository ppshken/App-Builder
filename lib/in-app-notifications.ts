import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { systemDatabaseConfiguration } from "./database-config";
import type { InAppNotification, InAppNotificationTone } from "./in-app-notifications-types";

export async function withNotificationsPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("ระบบแจ้งเตือนในแอปรองรับโหมด PostgreSQL", 500);
  const useSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(connStr);
  const client = new Client({
    connectionString: connStr,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function ensureInAppNotificationsTable(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _in_app_notifications (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      tone TEXT NOT NULL DEFAULT 'info',
      table_name TEXT NOT NULL DEFAULT '',
      row_id INTEGER,
      view_name TEXT NOT NULL DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      read_at BIGINT,
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_in_app_notif_user_app
    ON _in_app_notifications (app_id, user_id, is_read, created_at DESC)
  `);
}

export function hydrateInAppNotification(row: Record<string, unknown>): InAppNotification {
  const t = String(row.tone || "info");
  return {
    id: String(row.id || ""),
    app_id: String(row.app_id || ""),
    user_id: Number(row.user_id || 0),
    title: String(row.title || "การแจ้งเตือน"),
    body: String(row.body || ""),
    tone: (["info", "success", "warning", "danger"].includes(t) ? t : "info") as InAppNotificationTone,
    table_name: String(row.table_name || ""),
    row_id: row.row_id != null ? Number(row.row_id) : null,
    view_name: String(row.view_name || ""),
    is_read: Number(row.is_read || 0) === 1,
    read_at: row.read_at != null ? Number(row.read_at) : null,
    created_at: Number(row.created_at || 0),
  };
}

export async function dispatchInAppNotification(input: {
  appId: string;
  targets: string[];
  title: string;
  body: string;
  tone?: InAppNotificationTone;
  tableName?: string;
  rowId?: number | null;
  viewName?: string;
  fallbackUserId?: number;
}): Promise<{ ok: boolean; sent: number; errors: string[] }> {
  const cleanTargets = (input.targets || []).map((t) => String(t || "").trim()).filter(Boolean);
  if (!cleanTargets.length && !input.fallbackUserId) {
    return { ok: false, sent: 0, errors: ["ไม่ระบุผู้รับแจ้งเตือนในแอป"] };
  }

  return withNotificationsPg(async (client) => {
    await ensureInAppNotificationsTable(client);
    const allUsersRes = await client.query(
      `SELECT id, LOWER(COALESCE(email,'')) AS email, LOWER(COALESCE(username,'')) AS username, LOWER(COALESCE(department,'')) AS department, active FROM _users WHERE active = 1`
    );
    const activeUsers = allUsersRes.rows as Array<{
      id: number;
      email: string;
      username: string;
      department: string;
    }>;

    const matchedIds = new Set<number>();
    for (const raw of cleanTargets) {
      const lower = raw.toLowerCase();
      if (lower === "*" || lower === "all" || lower === "ทั้งหมด") {
        for (const u of activeUsers) matchedIds.add(Number(u.id));
      } else if (lower.startsWith("dept:") || lower.startsWith("แผนก:")) {
        const dept = lower.replace(/^(dept:|แผนก:)/, "").trim();
        for (const u of activeUsers) {
          if (dept && u.department === dept) matchedIds.add(Number(u.id));
        }
      } else {
        for (const u of activeUsers) {
          if (u.email === lower || u.username === lower || String(u.id) === lower) {
            matchedIds.add(Number(u.id));
          }
        }
      }
    }

    if (matchedIds.size === 0 && input.fallbackUserId) {
      matchedIds.add(input.fallbackUserId);
    }

    if (matchedIds.size === 0) {
      return { ok: false, sent: 0, errors: [`ไม่พบบัญชีผู้ใช้ที่ตรงกับผู้รับ: ${cleanTargets.join(", ")}`] };
    }

    const now = Date.now();
    const title = (input.title || "การแจ้งเตือนใหม่").trim().slice(0, 200);
    const body = (input.body || "").trim().slice(0, 1000);
    const tone: InAppNotificationTone = (["info", "success", "warning", "danger"] as const).includes(input.tone as never)
      ? (input.tone as InAppNotificationTone)
      : "info";

    let sent = 0;
    for (const userId of matchedIds) {
      const id = "ntf_" + randomUUID().replace(/-/g, "").slice(0, 18);
      await client.query(
        `INSERT INTO _in_app_notifications (id, app_id, user_id, title, body, tone, table_name, row_id, view_name, is_read, read_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, NULL, $10)`,
        [
          id,
          input.appId || "default",
          userId,
          title,
          body,
          tone,
          input.tableName || "",
          input.rowId && Number.isSafeInteger(input.rowId) && input.rowId > 0 ? input.rowId : null,
          input.viewName || "",
          now,
        ]
      );
      sent++;
    }

    return { ok: true, sent, errors: [] };
  });
}

export async function countUnreadInAppNotifications(appId: string, userId: number): Promise<number> {
  try {
    return await withNotificationsPg(async (client) => {
      await ensureInAppNotificationsTable(client);
      const res = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM _in_app_notifications WHERE app_id = $1 AND user_id = $2 AND is_read = 0`,
        [appId || "default", userId]
      );
      return Number(res.rows[0]?.cnt || 0);
    });
  } catch {
    return 0;
  }
}
