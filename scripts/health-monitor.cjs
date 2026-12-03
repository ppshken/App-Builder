#!/usr/bin/env node
/**
 * Production Health & Alert Monitor CLI
 *
 * Checks:
 *   1. App HTTP /api/health endpoint (status 200 + latency)
 *   2. PostgreSQL 17 connectivity, DB size, active connections vs max_connections
 *   3. Disk usage via fs.statfsSync (warns when >= DISK_WARN_PCT, default 80%)
 *
 * Sends alert to ALERT_WEBHOOK_URL if any check fails or exceeds threshold.
 *
 * Usage:
 *   node scripts/health-monitor.cjs [--url=http://127.0.0.1:3000/api/health] [--disk-warn=80] [--json]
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

async function sendAlert(issues) {
  const webhook = (process.env.ALERT_WEBHOOK_URL || '').trim();
  if (!webhook) return;
  const text = `[ALERT] App-Builder Health Monitor\n` + issues.map(i => `- ${i}`).join('\n');
  try {
    await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'error', title: 'App-Builder Health Alert', text, content: text, timestamp: new Date().toISOString() }),
    });
  } catch (e) {
    console.error('Webhook alert failed:', e.message);
  }
}

async function main() {
  loadEnvLocal();
  const args = process.argv.slice(2);
  const urlArg = args.find(a => a.startsWith('--url='));
  const healthUrl = urlArg ? urlArg.slice(6) : (process.env.HEALTH_CHECK_URL || 'http://127.0.0.1:3000/api/health');
  const diskArg = args.find(a => a.startsWith('--disk-warn='));
  const diskWarnPct = diskArg ? Number(diskArg.slice(12)) : Number(process.env.DISK_WARN_PCT || 80);
  const asJson = args.includes('--json');

  const report = { timestamp: new Date().toISOString(), ok: true, checks: {}, issues: [] };

  // 1. App HTTP Health
  const t0 = Date.now();
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(5000) });
    const ms = Date.now() - t0;
    report.checks.http = { ok: res.ok, status: res.status, latencyMs: ms };
    if (!res.ok) report.issues.push(`HTTP health returned ${res.status} (${ms} ms)`);
  } catch (e) {
    report.checks.http = { ok: false, error: e.message };
    report.issues.push(`HTTP health unreachable: ${e.message}`);
  }

  // 2. PostgreSQL 17 Health
  const dbUrl = process.env.SYSTEM_DATABASE_URL;
  const caFile = process.env.SYSTEM_DATABASE_CA_FILE;
  const ssl = caFile && fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : undefined;
  const client = new Client({ connectionString: dbUrl, ssl, connectionTimeoutMillis: 5000 });
  const tPg = Date.now();
  try {
    await client.connect();
    const r = (await client.query(`
      SELECT
        pg_database_size(current_database())::bigint AS db_bytes,
        (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS active_conns,
        current_setting('max_connections')::int AS max_conns,
        current_setting('shared_buffers') AS shared_buffers,
        current_setting('random_page_cost') AS random_page_cost,
        current_setting('log_min_duration_statement') AS slow_query_ms
    `)).rows[0];
    const connPct = Math.round((r.active_conns / Math.max(1, r.max_conns)) * 100);
    report.checks.postgres = {
      ok: true,
      latencyMs: Date.now() - tPg,
      dbMB: Number((Number(r.db_bytes) / 1048576).toFixed(2)),
      connections: `${r.active_conns}/${r.max_conns} (${connPct}%)`,
      shared_buffers: r.shared_buffers,
      random_page_cost: r.random_page_cost,
      slow_query_ms: r.slow_query_ms,
    };
    if (connPct >= 80) report.issues.push(`PostgreSQL connections high: ${r.active_conns}/${r.max_conns} (${connPct}%)`);
  } catch (e) {
    report.checks.postgres = { ok: false, error: e.message };
    report.issues.push(`PostgreSQL unreachable: ${e.message}`);
  } finally {
    try { await client.end(); } catch {}
  }

  // 3. Disk Usage Check
  try {
    const stat = fs.statfsSync(process.cwd());
    const total = stat.blocks * stat.bsize;
    const free = stat.bavail * stat.bsize;
    const usedPct = total > 0 ? Number((((total - free) / total) * 100).toFixed(1)) : 0;
    report.checks.disk = {
      ok: usedPct < diskWarnPct,
      usedPct,
      freeGB: Number((free / 1073741824).toFixed(2)),
      totalGB: Number((total / 1073741824).toFixed(2)),
    };
    if (usedPct >= diskWarnPct) report.issues.push(`Disk usage ${usedPct}% >= ${diskWarnPct}% (free ${report.checks.disk.freeGB} GB)`);
  } catch (e) {
    report.checks.disk = { ok: false, error: e.message };
  }

  report.ok = report.issues.length === 0;
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`[${report.ok ? 'HEALTHY' : 'ALERT'}] HTTP=${report.checks.http.status || 'ERR'}(${report.checks.http.latencyMs ?? '-'}ms) | PG=${report.checks.postgres.ok ? `${report.checks.postgres.dbMB}MB conns=${report.checks.postgres.connections} sb=${report.checks.postgres.shared_buffers} rpc=${report.checks.postgres.random_page_cost} slow=${report.checks.postgres.slow_query_ms}` : 'ERR'} | Disk=${report.checks.disk.usedPct}% (${report.checks.disk.freeGB} GB free)`);
    if (report.issues.length) console.error('Issues:', report.issues);
  }

  if (!report.ok) {
    await sendAlert(report.issues);
    process.exit(1);
  }
}

main();
