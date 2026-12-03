#!/usr/bin/env node
/**
 * Batched Retention Cleanup CLI for PostgreSQL `_app_usage` and `_audit_log`
 *
 * Deletes old log rows in bounded batches (default 10,000 rows/batch) using the
 * existing `occurred_at` B-tree indexes so production traffic is never blocked.
 *
 * Usage:
 *   node scripts/cleanup-old-logs.cjs [--dry-run] [--usage-days=180] [--audit-days=365] [--batch=10000] [--vacuum]
 */

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const DAY_MS = 86_400_000;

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

function parseArgs(argv) {
  const out = {
    dryRun: false,
    vacuum: false,
    usageDays: Math.max(1, Number(process.env.NOCODE_USAGE_RETENTION_DAYS || 180) || 180),
    auditDays: process.env.NOCODE_AUDIT_RETENTION_DAYS === '0' ? 0 : Math.max(7, Number(process.env.NOCODE_AUDIT_RETENTION_DAYS || 365) || 365),
    batch: 10000,
  };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--vacuum') out.vacuum = true;
    else if (a.startsWith('--usage-days=')) out.usageDays = Math.max(1, Number(a.slice(13)) || 180);
    else if (a.startsWith('--audit-days=')) out.auditDays = Math.max(0, Number(a.slice(13)) || 0);
    else if (a.startsWith('--batch=')) out.batch = Math.max(100, Math.min(50000, Number(a.slice(8)) || 10000));
  }
  return out;
}

async function deleteInBatches(client, table, pkCol, cutoff, batchSize) {
  let total = 0;
  while (true) {
    const res = await client.query(
      `WITH doomed AS (SELECT "${pkCol}" FROM "${table}" WHERE occurred_at < $1 LIMIT $2)
       DELETE FROM "${table}" t USING doomed d WHERE t."${pkCol}" = d."${pkCol}"`,
      [cutoff, batchSize]
    );
    total += res.rowCount || 0;
    if ((res.rowCount || 0) < batchSize) break;
  }
  return total;
}

async function main() {
  loadEnvLocal();
  const args = parseArgs(process.argv.slice(2));
  const dbUrl = process.env.SYSTEM_DATABASE_URL;
  if (!dbUrl) throw new Error('SYSTEM_DATABASE_URL is not set');
  const caFile = process.env.SYSTEM_DATABASE_CA_FILE;
  const ssl = caFile && fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : undefined;
  const client = new Client({ connectionString: dbUrl, ssl });
  await client.connect();

  try {
    const now = Date.now();
    const usageCutoff = now - args.usageDays * DAY_MS;
    const auditCutoff = now - args.auditDays * DAY_MS;

    const uStats = (await client.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE occurred_at < $1)::int AS expired FROM "_app_usage"`,
      [usageCutoff]
    )).rows[0];
    const aStats = (await client.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE occurred_at < $1)::int AS expired FROM "_audit_log"`,
      [auditCutoff]
    )).rows[0];

    console.log(`_app_usage: total=${uStats.total}, expired(>${args.usageDays}d)=${uStats.expired}`);
    console.log(`_audit_log: total=${aStats.total}, expired(>${args.auditDays}d)=${args.auditDays > 0 ? aStats.expired : 'disabled'}`);

    if (args.dryRun) {
      console.log('[DRY RUN] No rows deleted.');
      return;
    }

    const uDel = await deleteInBatches(client, '_app_usage', 'id', usageCutoff, args.batch);
    const aDel = args.auditDays > 0 ? await deleteInBatches(client, '_audit_log', 'event_id', auditCutoff, args.batch) : 0;
    console.log(`Deleted: _app_usage=${uDel}, _audit_log=${aDel}`);

    if (args.vacuum && (uDel > 0 || aDel > 0)) {
      await client.query(`VACUUM ANALYZE "_app_usage"`);
      await client.query(`VACUUM ANALYZE "_audit_log"`);
      console.log('VACUUM ANALYZE completed on _app_usage and _audit_log.');
    }
  } finally {
    await client.end();
  }
}

main().catch(err => {
  console.error('ERROR:', err);
  process.exit(1);
});
