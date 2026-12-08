import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { systemDatabaseConfiguration } from "./database-config";
import type { BlueprintTable, SchemaBlueprint } from "./schema-blueprints-types";

export async function withBlueprintsPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("ฟีเจอร์ออกแบบแผนผังฐานข้อมูลรองรับโหมด PostgreSQL", 500);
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

export async function ensureBlueprintTables(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _schema_blueprints (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      payload_json TEXT NOT NULL DEFAULT '[]',
      applied_at BIGINT,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0,
      updated_at BIGINT NOT NULL DEFAULT 0
    )
  `);
}

export function hydrateBlueprint(row: Record<string, unknown>): SchemaBlueprint {
  let tables: BlueprintTable[] = [];
  try {
    const parsed = JSON.parse(String(row.payload_json || "[]"));
    if (Array.isArray(parsed)) tables = parsed;
  } catch {
    tables = [];
  }
  return {
    id: String(row.id || ""),
    app_id: String(row.app_id || ""),
    name: String(row.name || "แผนผังใหม่"),
    description: String(row.description || ""),
    status: row.status === "applied" ? "applied" : "draft",
    tables,
    applied_at: row.applied_at != null ? Number(row.applied_at) : null,
    created_by: Number(row.created_by || 0),
    created_at: Number(row.created_at || 0),
    updated_at: Number(row.updated_at || 0),
  };
}

export function generateBlueprintId(): string {
  return "bp_" + randomUUID().replace(/-/g, "").slice(0, 16);
}
