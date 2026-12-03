#!/usr/bin/env node
/**
 * Idempotent PostgreSQL 17 Performance Index & Tuning Script
 *
 * 1. Enables `pg_trgm` extension for fast ILIKE / substring search on 100K-1M+ rows.
 * 2. Scans all managed business tables (`t_*`) and creates:
 *    - B-tree indexes on all `ref`, `date`, `datetime`, `enum`, and `status`-like columns
 *      for instant SQL Filter / Slice / Foreign-Key / Aggregate pushdown.
 *    - GIN `gin_trgm_ops` indexes on text/label columns of tables with >= 500 rows
 *      for < 20ms substring (`?q=`) search across hundreds of thousands of rows.
 * 3. Runs `ANALYZE` so the PostgreSQL 17 query planner immediately uses the new indexes.
 *
 * Usage:
 *   node scripts/ensure-postgres-indexes.cjs [--tune] [--min-trgm-rows=500]
 */

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (k && !process.env[k]) process.env[k] = v;
  }
}

function ident(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `"${name}"`;
}

function shortIndexName(prefix, table, col) {
  const base = `${prefix}_${table}_${col}`.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
  if (base.length <= 60) return base;
  const crypto = require('node:crypto');
  const hash = crypto.createHash('sha1').update(base).digest('hex').slice(0, 8);
  return `${base.slice(0, 51)}_${hash}`;
}

async function main() {
  loadEnvLocal();
  const args = process.argv.slice(2);
  const doTune = args.includes('--tune');
  const minTrgmArg = args.find(a => a.startsWith('--min-trgm-rows='));
  const minTrgmRows = minTrgmArg ? Math.max(0, Number(minTrgmArg.slice(16)) || 500) : 500;

  const dbUrl = process.env.SYSTEM_DATABASE_URL;
  if (!dbUrl) throw new Error('SYSTEM_DATABASE_URL is not set');
  const caFile = process.env.SYSTEM_DATABASE_CA_FILE;
  const ssl = caFile && fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : undefined;
  const client = new Client({ connectionString: dbUrl, ssl });
  await client.connect();

  try {
    if (doTune) {
      console.log('Applying PostgreSQL 17 SSD/Production tuning via ALTER SYSTEM...');
      const settings = [
        ['shared_buffers', process.env.POSTGRES_SHARED_BUFFERS || '512MB'],
        ['effective_cache_size', process.env.POSTGRES_EFFECTIVE_CACHE_SIZE || '2GB'],
        ['work_mem', process.env.POSTGRES_WORK_MEM || '16MB'],
        ['maintenance_work_mem', process.env.POSTGRES_MAINTENANCE_WORK_MEM || '128MB'],
        ['random_page_cost', '1.1'],
        ['effective_io_concurrency', '200'],
        ['checkpoint_completion_target', '0.9'],
        ['wal_buffers', '16MB'],
        ['max_connections', process.env.POSTGRES_MAX_CONNECTIONS || '150'],
        ['log_min_duration_statement', process.env.POSTGRES_SLOW_QUERY_MS || '500'],
      ];
      for (const [k, v] of settings) {
        await client.query(`ALTER SYSTEM SET ${ident(k)} = '${String(v).replace(/'/g, "''")}'`);
      }
      await client.query(`SELECT pg_reload_conf()`);
      console.log('  ALTER SYSTEM applied & reloaded (shared_buffers/max_connections take effect on PG restart).');
    }

    // 1. Enable pg_trgm
    await client.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    // 2. Collect metadata from all _columns tables across all apps
    const colTables = (await client.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name='_columns' OR table_name LIKE '_a_%_columns')`
    )).rows.map(r => r.table_name);

    const existingTables = new Set(
      (await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 't_%'`)).rows.map(r => r.table_name)
    );

    const tableMeta = new Map(); // pgTable -> Map(colName -> { type, is_label, is_key })
    for (const ct of colTables) {
      const rows = (await client.query(`SELECT table_name, name, type, is_virtual, is_label, is_key FROM ${ident(ct)}`)).rows;
      for (const r of rows) {
        if (Number(r.is_virtual)) continue;
        const pgTbl = 't_' + r.table_name;
        if (!existingTables.has(pgTbl)) continue;
        let map = tableMeta.get(pgTbl);
        if (!map) { map = new Map(); tableMeta.set(pgTbl, map); }
        if (!map.has(r.name)) {
          map.set(r.name, { type: String(r.type || 'text'), is_label: Boolean(r.is_label), is_key: Boolean(r.is_key) });
        }
      }
    }

    let btreeCreated = 0;
    let trgmCreated = 0;
    let analyzed = 0;

    for (const [pgTbl, cols] of tableMeta) {
      const actualCols = new Map(
        (await client.query(
          `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1`,
          [pgTbl]
        )).rows.map(r => [r.column_name, r.data_type])
      );
      const rowCount = (await client.query(`SELECT count(*)::int AS cnt FROM ${ident(pgTbl)}`)).rows[0].cnt;

      for (const [colName, meta] of cols) {
        const pgType = actualCols.get(colName);
        if (!pgType) continue;

        // B-tree index on ref / date / datetime / enum / key columns for tables with >= 100 rows
        if (rowCount >= 100 && (['ref', 'date', 'datetime', 'enum', 'user'].includes(meta.type) || meta.is_key)) {
          const idx = shortIndexName('idx_bt', pgTbl, colName);
          await client.query(`CREATE INDEX IF NOT EXISTS ${ident(idx)} ON ${ident(pgTbl)} (${ident(colName)})`);
          btreeCreated++;
        }

        // GIN pg_trgm index on searchable text columns for tables with >= minTrgmRows
        if (rowCount >= minTrgmRows && pgType === 'text' && ['text', 'longtext', 'email', 'phone', 'enum', 'url'].includes(meta.type)) {
          const idx = shortIndexName('idx_trgm', pgTbl, colName);
          await client.query(`CREATE INDEX IF NOT EXISTS ${ident(idx)} ON ${ident(pgTbl)} USING gin (${ident(colName)} gin_trgm_ops)`);
          trgmCreated++;
        }
      }

      if (rowCount >= 100) {
        await client.query(`ANALYZE ${ident(pgTbl)}`);
        analyzed++;
      }
    }

    // Ensure _app_usage and _audit_log are analyzed
    await client.query(`ANALYZE "_app_usage"`);
    await client.query(`ANALYZE "_audit_log"`);

    console.log(`Index optimization complete: btree=${btreeCreated}, pg_trgm_gin=${trgmCreated}, tables_analyzed=${analyzed}`);
  } finally {
    await client.end();
  }
}

main().catch(err => {
  console.error('ERROR:', err);
  process.exit(1);
});
