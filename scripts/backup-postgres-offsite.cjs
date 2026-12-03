#!/usr/bin/env node
/**
 * Automated PostgreSQL 17 Offsite Backup CLI (`pg_dump -Fc`)
 *
 * 1. Creates a compressed PostgreSQL custom-format dump (`PGDMP`).
 * 2. Verifies magic header & file size.
 * 3. Uploads offsite to S3 / Cloudflare R2 / MinIO (AWS SigV4) when configured.
 * 4. Prunes local dumps older than BACKUP_RETENTION_DAYS (default 14).
 * 5. Sends alert to ALERT_WEBHOOK_URL on error (or on success with --notify-success).
 *
 * Usage:
 *   node scripts/backup-postgres-offsite.cjs [--container=app-builder-postgres17] [--out-dir=./backups/pg] [--retention-days=14] [--notify-success]
 */

'use strict';
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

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
    container: process.env.POSTGRES_CONTAINER || 'app-builder-postgres17',
    outDir: path.resolve(process.env.BACKUP_OUT_DIR || path.join(process.cwd(), 'backups', 'pg')),
    retentionDays: Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS || 14) || 14),
    notifySuccess: false,
  };
  for (const a of argv) {
    if (a.startsWith('--container=')) out.container = a.slice(12).trim();
    else if (a.startsWith('--out-dir=')) out.outDir = path.resolve(a.slice(10).trim());
    else if (a.startsWith('--retention-days=')) out.retentionDays = Math.max(1, Number(a.slice(17)) || 14);
    else if (a === '--notify-success') out.notifySuccess = true;
  }
  return out;
}

function sha256Hex(d) { return crypto.createHash('sha256').update(d).digest('hex'); }
function hmacSha256(k, d) { return crypto.createHmac('sha256', k).update(d, 'utf8').digest(); }
function enc(v) { return encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()); }

async function uploadToS3(filePath, keyName) {
  const endpoint = (process.env.BACKUP_S3_ENDPOINT || process.env.MEDIA_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = (process.env.BACKUP_S3_BUCKET || '').trim();
  const accessKeyId = (process.env.BACKUP_S3_ACCESS_KEY_ID || process.env.MEDIA_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.BACKUP_S3_SECRET_ACCESS_KEY || process.env.MEDIA_S3_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;

  const region = (process.env.BACKUP_S3_REGION || process.env.MEDIA_S3_REGION || 'auto').trim() || 'auto';
  const prefix = (process.env.BACKUP_S3_PREFIX || 'pg-backups').trim().replace(/^\/+|\/+$/g, '');
  const key = prefix ? `${prefix}/${keyName}` : keyName;
  const bytes = fs.readFileSync(filePath);
  const parsed = new URL(endpoint);
  const basePath = parsed.pathname.replace(/\/+$/, '');
  const canonicalUri = `${basePath}/${enc(bucket)}/${key.split('/').map(enc).join('/')}`;
  const url = `${parsed.protocol}//${parsed.host}${canonicalUri}`;

  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(bytes);
  const headers = {
    'content-type': 'application/octet-stream',
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const sorted = Object.keys(headers).sort();
  const canonicalHeaders = sorted.map(k => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sorted.join(';');
  const canonicalRequest = ['PUT', canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmacSha256(hmacSha256(hmacSha256(hmacSha256('AWS4' + secretAccessKey, dateStamp), region), 's3'), 'aws4_request');
  const sig = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const reqHeaders = {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
  };
  delete reqHeaders.host;

  const res = await fetch(url, { method: 'PUT', headers: reqHeaders, body: new Uint8Array(bytes) });
  if (!res.ok) throw new Error(`Offsite S3 upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return `${endpoint}/${bucket}/${key}`;
}

async function sendAlert(title, message, level = 'error') {
  const webhook = (process.env.ALERT_WEBHOOK_URL || '').trim();
  if (!webhook) return;
  try {
    await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level,
        title,
        text: `[${level.toUpperCase()}] ${title}\n${message}`,
        content: `[${level.toUpperCase()}] **${title}**\n${message}`,
        timestamp: new Date().toISOString(),
      }),
    });
  } catch (e) {
    console.error('Webhook alert failed:', e.message);
  }
}

async function runDump(container, pgUser, pgDb, destPath) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath);
    const proc = spawn('docker', ['exec', container, 'pg_dump', '-U', pgUser, '-d', pgDb, '-Fc', '--no-owner'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stdout.pipe(out);
    proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
    proc.on('error', reject);
    out.on('error', reject);
    proc.on('close', code => {
      out.end(() => {
        if (code !== 0) reject(new Error(`pg_dump exited with code ${code}: ${stderr.trim()}`));
        else resolve();
      });
    });
  });
}

async function main() {
  loadEnvLocal();
  const args = parseArgs(process.argv.slice(2));
  const dbUrl = new URL(process.env.SYSTEM_DATABASE_URL || 'postgresql://postgres@127.0.0.1:5433/app_builder');
  const pgUser = decodeURIComponent(dbUrl.username || 'postgres');
  const pgDb = decodeURIComponent(dbUrl.pathname.replace(/^\//, '') || 'app_builder');

  fs.mkdirSync(args.outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${pgDb}-${stamp}.dump`;
  const tmpPath = path.join(args.outDir, `${fileName}.tmp`);
  const finalPath = path.join(args.outDir, fileName);

  const t0 = Date.now();
  try {
    await runDump(args.container, pgUser, pgDb, tmpPath);

    // Verify PGDMP header
    const fd = fs.openSync(tmpPath, 'r');
    const hdr = Buffer.alloc(5);
    fs.readSync(fd, hdr, 0, 5, 0);
    fs.closeSync(fd);
    if (hdr.toString('ascii') !== 'PGDMP') {
      throw new Error('Backup verification failed: missing PGDMP header');
    }
    fs.renameSync(tmpPath, finalPath);
    const sizeBytes = fs.statSync(finalPath).size;
    const sizeMB = (sizeBytes / 1048576).toFixed(2);
    const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);

    // Optional S3/R2/MinIO offsite upload
    const offsiteUrl = await uploadToS3(finalPath, fileName);

    // Prune local backups older than retentionDays
    const cutoff = Date.now() - args.retentionDays * 86_400_000;
    let pruned = 0;
    for (const f of fs.readdirSync(args.outDir)) {
      if (!f.endsWith('.dump')) continue;
      const full = path.join(args.outDir, f);
      if (fs.statSync(full).mtimeMs < cutoff) {
        fs.unlinkSync(full);
        pruned++;
      }
    }

    const summary = `Backup OK: ${fileName} (${sizeMB} MB) in ${elapsedSec}s | offsite=${offsiteUrl || 'local-only'} | pruned=${pruned}`;
    console.log(summary);
    if (args.notifySuccess) await sendAlert('PostgreSQL Backup Succeeded', summary, 'info');
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    console.error('BACKUP FAILED:', err.message);
    await sendAlert('PostgreSQL Backup FAILED', err.message, 'error');
    process.exit(1);
  }
}

main();
