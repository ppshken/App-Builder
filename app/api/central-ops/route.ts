import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { systemDatabaseConfiguration } from "@/lib/database-config";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";

export const dynamic = "force-dynamic";

const IDENT = /^[a-z_][a-z0-9_]{0,80}$/i;
const SECRET_KEY_RE = /^[A-Z0-9_]{2,64}$/;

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

async function requireOwner(request: Request, mutate: boolean) {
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
  if (!resolved.access.owner) throw new AuthError("เฉพาะเจ้าของ Builder / Admin สูงสุดเท่านั้น", 403);
  const currentHash = createHash("sha256").update(token).digest("hex");
  return { token, currentHash, user: resolved.user };
}

function scanBackupsDir() {
  const dir = join(process.cwd(), "backups");
  if (!existsSync(dir)) return { count: 0, lastAt: null as number | null, totalBytes: 0 };
  let count = 0;
  let lastAt: number | null = null;
  let totalBytes = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!/\.(zip|sql|db|json|gz|tar)$/i.test(name)) continue;
      const st = statSync(join(dir, name));
      if (!st.isFile()) continue;
      count++;
      totalBytes += st.size;
      const m = st.mtimeMs;
      if (lastAt === null || m > lastAt) lastAt = m;
    }
  } catch {
    /* ignore */
  }
  return { count, lastAt, totalBytes };
}

function scanMediaFolders() {
  let count = 0;
  let bytes = 0;
  const roots = [join(process.cwd(), "data", "uploads"), join(process.cwd(), "data", "files")];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          count++;
          bytes += statSync(full).size;
        }
      }
    } catch {
      /* ignore */
    }
  };
  roots.forEach(walk);
  return { count, bytes };
}

function maskSecret(v: string) {
  if (!v) return "";
  if (v.length <= 6) return "••••••";
  return v.slice(0, 2) + "••••••" + v.slice(-4);
}

async function ensureSecretsTable(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _central_secrets (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'general',
      value TEXT NOT NULL DEFAULT '',
      updated_at BIGINT NOT NULL DEFAULT 0
    )
  `);
}

export async function GET(request: Request) {
  try {
    const { token, currentHash } = await requireOwner(request, false);
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;

    const payload = await withPg(async (client) => {
      const t0 = Date.now();
      const verRes = await client.query(`SELECT version() AS ver, pg_database_size(current_database()) AS db_size`);
      const latencyMs = Date.now() - t0;
      const pgVersion = String(verRes.rows[0]?.ver || "").split(" ").slice(0, 2).join(" ");
      const dbSizeBytes = Number(verRes.rows[0]?.db_size || 0);

      // Active sessions
      const sessRes = await client.query(
        `SELECT s.token_hash, s.user_id, s.created_at, s.last_seen, s.expires_at,
                u.name, u.email, u.username, u.role
         FROM _sessions s
         LEFT JOIN _users u ON u.id = s.user_id
         WHERE s.expires_at > $1
         ORDER BY s.last_seen DESC
         LIMIT 100`,
        [now]
      );
      const activeSessions = sessRes.rows.map((r) => ({
        token_prefix: String(r.token_hash).slice(0, 16),
        user_id: Number(r.user_id),
        name: String(r.name || r.username || "User #" + r.user_id),
        email: String(r.email || ""),
        role: String(r.role || "user"),
        created_at: Number(r.created_at || 0),
        last_seen: Number(r.last_seen || 0),
        expires_at: Number(r.expires_at || 0),
        is_current: String(r.token_hash) === currentHash,
      }));

      // Automation jobs health across all apps
      const jobTablesRes = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND (table_name = '_automation_jobs' OR table_name LIKE '%__automation_jobs')`
      );
      let failedJobs24h = 0;
      let queuedJobs = 0;
      const recentFailures: { app_id: string; automation_name: string; error: string; created_at: number }[] = [];
      for (const row of jobTablesRes.rows) {
        const tbl = String(row.table_name);
        if (!IDENT.test(tbl)) continue;
        const appId = tbl === "_automation_jobs" ? "default" : tbl.replace(/__automation_jobs$/, "");
        try {
          const stats = await client.query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= $1) AS failed_24h,
               COUNT(*) FILTER (WHERE status IN ('queued','running')) AS queued
             FROM "${tbl}"`,
            [dayAgo]
          );
          failedJobs24h += Number(stats.rows[0]?.failed_24h || 0);
          queuedJobs += Number(stats.rows[0]?.queued || 0);
          const fails = await client.query(
            `SELECT automation_name, error, created_at
             FROM "${tbl}"
             WHERE status = 'failed' AND created_at >= $1
             ORDER BY created_at DESC LIMIT 5`,
            [dayAgo]
          );
          for (const f of fails.rows) {
            recentFailures.push({
              app_id: appId,
              automation_name: String(f.automation_name || ""),
              error: String(f.error || "ไม่ทราบสาเหตุ").slice(0, 160),
              created_at: Number(f.created_at || 0),
            });
          }
        } catch {
          /* ignore legacy/missing columns */
        }
      }
      recentFailures.sort((a, b) => b.created_at - a.created_at);

      // Media store stats & stale pending orphans
      let mediaDbCount = 0;
      let mediaDbBytes = 0;
      let orphanPendingCount = 0;
      let orphanPendingBytes = 0;
      try {
        const mRes = await client.query(
          `SELECT
             COUNT(*) AS cnt,
             COALESCE(SUM(size), 0) AS total_bytes,
             COUNT(*) FILTER (WHERE pending = 1 AND created_at < $1) AS orphan_cnt,
             COALESCE(SUM(size) FILTER (WHERE pending = 1 AND created_at < $1), 0) AS orphan_bytes
           FROM _media_store`,
          [dayAgo]
        );
        mediaDbCount = Number(mRes.rows[0]?.cnt || 0);
        mediaDbBytes = Number(mRes.rows[0]?.total_bytes || 0);
        orphanPendingCount = Number(mRes.rows[0]?.orphan_cnt || 0);
        orphanPendingBytes = Number(mRes.rows[0]?.orphan_bytes || 0);
      } catch {
        /* _media_store optional */
      }

      // Global secrets
      await ensureSecretsTable(client);
      const secRes = await client.query(
        `SELECT key, label, category, value, updated_at FROM _central_secrets ORDER BY category, key`
      );
      const secrets = secRes.rows.map((s) => ({
        key: String(s.key),
        label: String(s.label || s.key),
        category: String(s.category || "general"),
        masked_value: maskSecret(String(s.value || "")),
        has_value: Boolean(s.value),
        updated_at: Number(s.updated_at || 0),
      }));

      const backups = scanBackupsDir();
      const diskMedia = scanMediaFolders();
      const backupStale = backups.lastAt === null || now - backups.lastAt > 24 * 60 * 60 * 1000;

      return {
        health: {
          pg_connected: true,
          pg_latency_ms: latencyMs,
          pg_version: pgVersion,
          db_size_bytes: dbSizeBytes,
          media_count: mediaDbCount + diskMedia.count,
          media_bytes: mediaDbBytes + diskMedia.bytes,
          backup_count: backups.count,
          last_backup_at: backups.lastAt,
          backup_stale: backupStale,
          failed_jobs_24h: failedJobs24h,
          queued_jobs: queuedJobs,
          orphan_media_count: orphanPendingCount,
          orphan_media_bytes: orphanPendingBytes,
        },
        alerts: {
          backup_stale: backupStale,
          orphan_media_count: orphanPendingCount,
          orphan_media_bytes: orphanPendingBytes,
          recent_failures: recentFailures.slice(0, 8),
        },
        active_sessions: activeSessions,
        secrets,
      };
    });

    return authJsonResponse(request, payload, token, 200);
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { token, currentHash } = await requireOwner(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const op = typeof body.op === "string" ? body.op : "";

    const result = await withPg(async (client) => {
      if (op === "vacuum_analyze") {
        await client.query("VACUUM ANALYZE");
        return { ok: true, message: "ทำ VACUUM ANALYZE ฐานข้อมูล PostgreSQL สำเร็จแล้ว" };
      }

      if (op === "sync_sequences") {
        const seqRes = await client.query(`
          SELECT table_name, pg_get_serial_sequence(quote_ident(table_schema) || '.' || quote_ident(table_name), 'id') AS seq
          FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'id' AND table_name LIKE 't_%'
        `);
        let synced = 0;
        for (const r of seqRes.rows) {
          const tbl = String(r.table_name);
          const seq = r.seq ? String(r.seq) : "";
          if (!IDENT.test(tbl) || !seq) continue;
          await client.query(
            `SELECT setval($1, COALESCE((SELECT MAX(id) FROM "${tbl}"), 1), COALESCE((SELECT MAX(id) FROM "${tbl}"), 0) > 0)`,
            [seq]
          );
          synced++;
        }
        return { ok: true, synced, message: `ซิงก์ Sequence ID สำเร็จ ${synced} ตาราง` };
      }

      if (op === "clear_old_automation_jobs") {
        const days = Math.max(1, Math.min(365, Number(body.days || 30)));
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const jobTablesRes = await client.query(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = 'public' AND (table_name = '_automation_jobs' OR table_name LIKE '%__automation_jobs')`
        );
        let deleted = 0;
        for (const row of jobTablesRes.rows) {
          const tbl = String(row.table_name);
          if (!IDENT.test(tbl)) continue;
          try {
            const del = await client.query(
              `DELETE FROM "${tbl}" WHERE status IN ('succeeded','failed','cancelled') AND created_at < $1`,
              [cutoff]
            );
            deleted += del.rowCount || 0;
          } catch {
            /* ignore */
          }
        }
        return { ok: true, deleted, message: `ล้างประวัติ Automation เก่ากว่า ${days} วันแล้ว ${deleted} รายการ` };
      }

      if (op === "cleanup_orphan_media") {
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        let deleted = 0;
        try {
          const del = await client.query(`DELETE FROM _media_store WHERE pending = 1 AND created_at < $1`, [cutoff]);
          deleted = del.rowCount || 0;
        } catch {
          /* ignore */
        }
        return { ok: true, deleted, message: `กวาดล้างไฟล์ค้าง (Orphan Media) แล้ว ${deleted} ไฟล์` };
      }

      if (op === "revoke_session") {
        const prefix = typeof body.token_prefix === "string" ? body.token_prefix.trim() : "";
        if (!/^[a-f0-9]{16}$/i.test(prefix)) throw new AuthError("รหัส Session ไม่ถูกต้อง", 400);
        if (currentHash.startsWith(prefix)) throw new AuthError("ไม่สามารถยกเลิก Session ปัจจุบันของตัวเองได้", 400);
        const del = await client.query(`DELETE FROM _sessions WHERE token_hash LIKE $1`, [prefix + "%"]);
        return { ok: true, deleted: del.rowCount || 0, message: "บังคับออกจากระบบเรียบร้อยแล้ว" };
      }

      if (op === "save_secret") {
        await ensureSecretsTable(client);
        const key = String(body.key || "").trim().toUpperCase();
        const label = String(body.label || key).trim().slice(0, 80);
        const category = String(body.category || "general").trim().slice(0, 40);
        const value = String(body.value ?? "");
        if (!SECRET_KEY_RE.test(key)) throw new AuthError("ชื่อ Key ต้องเป็น A-Z, 0-9, _ (2–64 ตัวอักษร)", 400);
        if (value.length > 4000) throw new AuthError("ค่า Credential ยาวเกิน 4,000 ตัวอักษร", 400);
        await client.query(
          `INSERT INTO _central_secrets (key, label, category, value, updated_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, category = EXCLUDED.category, value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
          [key, label, category, value, Date.now()]
        );
        return { ok: true, message: `บันทึก ${key} เรียบร้อยแล้ว` };
      }

      if (op === "delete_secret") {
        await ensureSecretsTable(client);
        const key = String(body.key || "").trim().toUpperCase();
        if (!SECRET_KEY_RE.test(key)) throw new AuthError("ชื่อ Key ไม่ถูกต้อง", 400);
        await client.query(`DELETE FROM _central_secrets WHERE key = $1`, [key]);
        return { ok: true, message: `ลบ ${key} เรียบร้อยแล้ว` };
      }

      throw new AuthError("ไม่รู้จักคำสั่งการจัดการส่วนกลาง", 400);
    });

    return authJsonResponse(request, result, token, 200);
  } catch (error) {
    return authFailure(error);
  }
}
