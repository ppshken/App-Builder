import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { IDENT, normalizeValue, type Column } from "./columns";
import { systemDatabaseConfiguration } from "./database-config";
import { PUBLIC_SUPPORTED_TYPES, type PublicFormRecord } from "./public-forms-types";

export { PUBLIC_SUPPORTED_TYPES, type PublicFormRecord };

export async function withPublicFormsPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("ระบบฟอร์มสาธารณะรองรับโหมด PostgreSQL", 500);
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

export async function ensurePublicFormTables(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _public_forms (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      app_id TEXT NOT NULL,
      table_name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      success_message TEXT NOT NULL DEFAULT 'ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณครับ',
      visible_columns_json TEXT NOT NULL DEFAULT '[]',
      fixed_values_json TEXT NOT NULL DEFAULT '{}',
      tracking_enabled INTEGER NOT NULL DEFAULT 1,
      tracking_columns_json TEXT NOT NULL DEFAULT '[]',
      active INTEGER NOT NULL DEFAULT 1,
      expires_at BIGINT,
      max_submissions INTEGER,
      submission_count INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS _public_form_submissions (
      tracking_code TEXT PRIMARY KEY,
      form_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      table_name TEXT NOT NULL,
      row_id BIGINT NOT NULL,
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
}

export function hydratePublicForm(row: Record<string, unknown>): PublicFormRecord {
  const parseArr = (raw: unknown): string[] => {
    try {
      const p = JSON.parse(String(raw || "[]"));
      return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string" && IDENT.test(x)) : [];
    } catch {
      return [];
    }
  };
  const parseObj = (raw: unknown): Record<string, string> => {
    try {
      const p = JSON.parse(String(raw || "{}"));
      if (!p || typeof p !== "object" || Array.isArray(p)) return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(p)) {
        if (IDENT.test(k) && v != null) out[k] = String(v);
      }
      return out;
    } catch {
      return {};
    }
  };
  return {
    id: String(row.id),
    slug: String(row.slug),
    app_id: String(row.app_id),
    table_name: String(row.table_name),
    title: String(row.title || ""),
    description: String(row.description || ""),
    success_message: String(row.success_message || "ส่งข้อมูลเรียบร้อยแล้ว ขอบคุณครับ"),
    visible_columns: parseArr(row.visible_columns_json),
    fixed_values: parseObj(row.fixed_values_json),
    tracking_enabled: Number(row.tracking_enabled) !== 0,
    tracking_columns: parseArr(row.tracking_columns_json),
    active: Number(row.active) !== 0,
    expires_at: row.expires_at != null ? Number(row.expires_at) : null,
    max_submissions: row.max_submissions != null ? Number(row.max_submissions) : null,
    submission_count: Number(row.submission_count || 0),
    created_by: Number(row.created_by || 0),
    created_at: Number(row.created_at || 0),
  };
}

export function generatePublicSlug(): string {
  return "pf_" + randomBytes(5).toString("hex");
}

export function generateTrackingCode(): string {
  const raw = randomBytes(4).toString("hex").toUpperCase();
  return `TRK-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function generatePublicFormId(): string {
  return randomUUID();
}

export function normalizePublicColumnValue(col: Column, raw: unknown) {
  const normalized = normalizeValue(col, raw);
  if (Array.isArray(normalized)) return JSON.stringify(normalized);
  if (typeof normalized === "boolean") return normalized ? 1 : 0;
  return normalized;
}
