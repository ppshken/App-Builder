import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { IDENT, normalizeValue, type Column } from "./columns";
import { systemDatabaseConfiguration } from "./database-config";
import type { ApiKeyRecord, ExternalApiLogRecord, IncomingWebhookRecord } from "./external-api-types";

export async function withExternalApiPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("External API & Webhook รองรับโหมด PostgreSQL", 500);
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

export async function ensureExternalApiTables(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _api_keys (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT UNIQUE NOT NULL,
      allowed_tables_json TEXT NOT NULL DEFAULT '[]',
      can_read INTEGER NOT NULL DEFAULT 1,
      can_create INTEGER NOT NULL DEFAULT 0,
      can_update INTEGER NOT NULL DEFAULT 0,
      can_delete INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      expires_at BIGINT,
      last_used_at BIGINT,
      request_count BIGINT NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS _incoming_webhooks (
      id TEXT PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      app_id TEXT NOT NULL,
      label TEXT NOT NULL,
      table_name TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'insert',
      upsert_key TEXT NOT NULL DEFAULT '',
      field_map_json TEXT NOT NULL DEFAULT '{}',
      fixed_values_json TEXT NOT NULL DEFAULT '{}',
      secret_header TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      hit_count BIGINT NOT NULL DEFAULT 0,
      last_hit_at BIGINT,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS _external_api_logs (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_label TEXT NOT NULL,
      method TEXT NOT NULL,
      table_name TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
}

export function generateApiKey() {
  const raw = "agk_live_" + randomBytes(24).toString("hex");
  const prefix = raw.slice(0, 17);
  const hash = hashApiKey(raw);
  return { raw, prefix, hash };
}

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw.trim()).digest("hex");
}

export function generateWebhookToken(): string {
  return "whk_" + randomBytes(16).toString("hex");
}

function parseStrArray(raw: unknown): string[] {
  try {
    const p = JSON.parse(String(raw || "[]"));
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string" && IDENT.test(x)) : [];
  } catch {
    return [];
  }
}

function parseStrRecord(raw: unknown): Record<string, string> {
  try {
    const p = JSON.parse(String(raw || "{}"));
    if (!p || typeof p !== "object" || Array.isArray(p)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p)) {
      if (IDENT.test(k) && v != null && String(v).trim() !== "") out[k] = String(v).trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function hydrateApiKey(r: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(r.id),
    app_id: String(r.app_id),
    label: String(r.label || ""),
    key_prefix: String(r.key_prefix || ""),
    allowed_tables: parseStrArray(r.allowed_tables_json),
    can_read: Number(r.can_read) !== 0,
    can_create: Number(r.can_create) !== 0,
    can_update: Number(r.can_update) !== 0,
    can_delete: Number(r.can_delete) !== 0,
    active: Number(r.active) !== 0,
    expires_at: r.expires_at != null ? Number(r.expires_at) : null,
    last_used_at: r.last_used_at != null ? Number(r.last_used_at) : null,
    request_count: Number(r.request_count || 0),
    created_at: Number(r.created_at || 0),
  };
}

export function hydrateIncomingWebhook(r: Record<string, unknown>): IncomingWebhookRecord {
  return {
    id: String(r.id),
    token: String(r.token),
    app_id: String(r.app_id),
    label: String(r.label || ""),
    table_name: String(r.table_name || ""),
    mode: String(r.mode) === "upsert" ? "upsert" : "insert",
    upsert_key: String(r.upsert_key || ""),
    field_map: parseStrRecord(r.field_map_json),
    fixed_values: parseStrRecord(r.fixed_values_json),
    has_secret: Boolean(String(r.secret_header || "").trim()),
    active: Number(r.active) !== 0,
    hit_count: Number(r.hit_count || 0),
    last_hit_at: r.last_hit_at != null ? Number(r.last_hit_at) : null,
    created_at: Number(r.created_at || 0),
  };
}

export function hydrateExternalApiLog(r: Record<string, unknown>): ExternalApiLogRecord {
  return {
    id: String(r.id),
    app_id: String(r.app_id),
    kind: String(r.kind) === "webhook" ? "webhook" : "rest_api",
    source_id: String(r.source_id || ""),
    source_label: String(r.source_label || ""),
    method: String(r.method || ""),
    table_name: String(r.table_name || ""),
    status_code: Number(r.status_code || 0),
    message: String(r.message || ""),
    created_at: Number(r.created_at || 0),
  };
}

export async function recordExternalApiLog(
  client: Client,
  entry: Omit<ExternalApiLogRecord, "id" | "created_at">
) {
  try {
    await client.query(
      `INSERT INTO _external_api_logs (id, app_id, kind, source_id, source_label, method, table_name, status_code, message, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        randomUUID(),
        entry.app_id,
        entry.kind,
        entry.source_id,
        entry.source_label.slice(0, 120),
        entry.method.slice(0, 16),
        entry.table_name.slice(0, 80),
        entry.status_code,
        entry.message.slice(0, 300),
        Date.now(),
      ]
    );
  } catch {
    /* never fail caller due to log write */
  }
}

export async function appAccessibleTableSet(client: Client, appId: string): Promise<Set<string>> {
  const owned = await client.query(`SELECT name FROM _tables WHERE owner_app_id = $1`, [appId]);
  const shared = await client.query(`SELECT table_name AS name FROM _table_shares WHERE target_app_id = $1`, [appId]);
  const ds = await client.query(`SELECT table_name AS name FROM _application_datasets WHERE app_id = $1 AND can_read = 1`, [appId]);
  return new Set([
    ...owned.rows.map((r) => String(r.name)),
    ...shared.rows.map((r) => String(r.name)),
    ...ds.rows.map((r) => String(r.name)),
  ]);
}

export async function loadPhysicalColumns(client: Client, tableName: string): Promise<Map<string, Column>> {
  const res = await client.query(`SELECT * FROM _columns WHERE table_name = $1 ORDER BY pos, id`, [tableName]);
  const map = new Map<string, Column>();
  for (const r of res.rows) {
    if (Number(r.is_virtual) === 1) continue;
    const col: Column = {
      name: String(r.name),
      label: String(r.label || r.name),
      type: String(r.type || "text") as Column["type"],
      required: Number(r.required) === 1,
      options: String(r.options || ""),
      is_virtual: false,
      max_length: r.max_length != null ? Number(r.max_length) : undefined,
    };
    map.set(col.name, col);
  }
  return map;
}

export function normalizeExternalValue(col: Column, raw: unknown) {
  const v = normalizeValue(col, raw);
  if (Array.isArray(v)) return JSON.stringify(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

/** Safely reads a dot-separated path (e.g. "data.vehicle.plate") with prototype-pollution protection. */
export function readNestedPath(obj: Record<string, unknown>, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split(".")) {
    if (!seg || seg === "__proto__" || seg === "constructor" || seg === "prototype") return undefined;
    if (cur === null || cur === undefined || typeof cur !== "object" || !Object.hasOwn(cur as object, seg)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

// Per-key sliding window rate limit (120 req / min)
const apiRateMap = new Map<string, number[]>();
export function checkApiRateLimit(keyId: string, limit = 120): boolean {
  const now = Date.now();
  const list = (apiRateMap.get(keyId) || []).filter((t) => now - t < 60_000);
  if (list.length >= limit) return false;
  list.push(now);
  apiRateMap.set(keyId, list);
  if (apiRateMap.size > 2000) {
    const first = apiRateMap.keys().next().value;
    if (first) apiRateMap.delete(first);
  }
  return true;
}
