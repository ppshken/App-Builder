#!/usr/bin/env node
/**
 * Zero-downtime Media Offload CLI for PostgreSQL `_system_media`
 *
 * Moves binary blobs (`data` BYTEA) from PostgreSQL `_system_media` to external
 * storage (`fs` local/Docker volume or `s3` S3/Cloudflare R2/MinIO), keeping
 * metadata + `storage_backend` + `storage_key` in PostgreSQL and reclaiming space.
 *
 * Usage:
 *   node scripts/migrate-media-to-storage.cjs --backend=fs --dir=./data/media-objects [--dry-run] [--vacuum] [--batch=50]
 *   node scripts/migrate-media-to-storage.cjs --backend=s3 [--dry-run] [--vacuum] [--batch=25]
 *   node scripts/migrate-media-to-storage.cjs --restore-to-db [--batch=50]
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');

function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}

function parseArgs(argv) {
  const out = { backend: '', dir: '', batch: 50, dryRun: false, vacuum: false, restoreToDb: false };
  for (const arg of argv) {
    if (arg.startsWith('--backend=')) out.backend = arg.slice(10).trim().toLowerCase();
    else if (arg.startsWith('--dir=')) out.dir = arg.slice(6).trim();
    else if (arg.startsWith('--batch=')) out.batch = Math.max(1, Math.min(200, Number(arg.slice(8)) || 50));
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--vacuum') out.vacuum = true;
    else if (arg === '--restore-to-db') out.restoreToDb = true;
  }
  return out;
}

function mediaObjectKey(kind, id, prefix = '') {
  const cleanId = String(id).trim().toLowerCase();
  const rel = `${kind}/${cleanId.slice(0, 2)}/${cleanId.slice(2, 4)}/${cleanId}.bin`;
  const cleanPrefix = String(prefix || '').trim().replace(/^\/+|\/+$/g, '');
  return cleanPrefix ? `${cleanPrefix}/${rel}` : rel;
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}
function encodeRfc3986(v) {
  return encodeURIComponent(v).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function encodeS3Path(p) {
  return p.split('/').map(encodeRfc3986).join('/');
}

function getS3Config() {
  const endpoint = (process.env.MEDIA_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = (process.env.MEDIA_S3_BUCKET || '').trim();
  const accessKeyId = (process.env.MEDIA_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.MEDIA_S3_SECRET_ACCESS_KEY || '').trim();
  const region = (process.env.MEDIA_S3_REGION || 'auto').trim() || 'auto';
  const prefix = (process.env.MEDIA_S3_PREFIX || '').trim().replace(/^\/+|\/+$/g, '');
  const fpRaw = (process.env.MEDIA_S3_FORCE_PATH_STYLE ?? '1').trim().toLowerCase();
  const forcePathStyle = !(fpRaw === '0' || fpRaw === 'false' || fpRaw === 'no');
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Missing MEDIA_S3_ENDPOINT / MEDIA_S3_BUCKET / MEDIA_S3_ACCESS_KEY_ID / MEDIA_S3_SECRET_ACCESS_KEY');
  }
  return { endpoint, bucket, region, accessKeyId, secretAccessKey, prefix, forcePathStyle };
}

function signS3(cfg, method, key, payload, extraHeaders) {
  const parsed = new URL(cfg.endpoint);
  let url, host, canonicalUri;
  if (cfg.forcePathStyle) {
    const basePath = parsed.pathname.replace(/\/+$/, '');
    canonicalUri = `${basePath}/${encodeRfc3986(cfg.bucket)}/${encodeS3Path(key)}`;
    host = parsed.host;
    url = `${parsed.protocol}//${host}${canonicalUri}`;
  } else {
    host = `${cfg.bucket}.${parsed.host}`;
    canonicalUri = `/${encodeS3Path(key)}`;
    url = `${parsed.protocol}//${host}${canonicalUri}`;
  }
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = payload ? sha256Hex(payload) : sha256Hex('');
  const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v) headers[k.toLowerCase()] = String(v).trim();
    }
  }
  const sorted = Object.keys(headers).sort();
  const canonicalHeaders = sorted.map(k => `${k}:${headers[k]}\n`).join('');
  const signedHeaders = sorted.join(';');
  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmacSha256('AWS4' + cfg.secretAccessKey, dateStamp);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const sig = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  const reqHeaders = {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
  };
  delete reqHeaders.host;
  return { url, headers: reqHeaders };
}

async function putFs(rootDir, key, bytes) {
  const full = path.resolve(rootDir, key);
  await fsp.mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.tmp-${crypto.randomUUID()}`;
  await fsp.writeFile(tmp, bytes);
  await fsp.rename(tmp, full);
  const st = await fsp.stat(full);
  if (st.size !== bytes.length) throw new Error(`FS size mismatch for ${key}: ${st.size} !== ${bytes.length}`);
}

async function getFs(rootDir, key) {
  return fsp.readFile(path.resolve(rootDir, key));
}

async function putS3(cfg, key, bytes, mime) {
  const { url, headers } = signS3(cfg, 'PUT', key, bytes, { 'content-type': mime || 'application/octet-stream' });
  const res = await fetch(url, { method: 'PUT', headers, body: new Uint8Array(bytes) });
  if (!res.ok) throw new Error(`S3 PUT ${key} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const head = signS3(cfg, 'HEAD', key, null);
  const hRes = await fetch(head.url, { method: 'HEAD', headers: head.headers });
  if (!hRes.ok) throw new Error(`S3 HEAD verify ${key} failed (${hRes.status})`);
  const len = Number(hRes.headers.get('content-length') || '-1');
  if (len !== bytes.length) throw new Error(`S3 size mismatch for ${key}: ${len} !== ${bytes.length}`);
}

async function getS3(cfg, key) {
  const { url, headers } = signS3(cfg, 'GET', key, null);
  const res = await fetch(url, { method: 'GET', headers });
  if (!res.ok) throw new Error(`S3 GET ${key} failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

function fmtMB(bytes) {
  return (Number(bytes) / (1024 * 1024)).toFixed(2) + ' MB';
}

async function main() {
  loadEnvLocal();
  const args = parseArgs(process.argv.slice(2));
  const backend = args.backend || (process.env.MEDIA_STORAGE_BACKEND || '').trim().toLowerCase();
  const fsDir = path.resolve(args.dir || process.env.MEDIA_STORAGE_DIR || path.join(process.cwd(), 'data', 'media-objects'));

  if (!args.restoreToDb && backend !== 'fs' && backend !== 's3') {
    console.error('Specify --backend=fs or --backend=s3 (or --restore-to-db)');
    process.exit(1);
  }
  const s3Cfg = backend === 's3' ? getS3Config() : null;

  const dbUrl = process.env.SYSTEM_DATABASE_URL;
  if (!dbUrl) throw new Error('SYSTEM_DATABASE_URL is not set');
  const caFile = process.env.SYSTEM_DATABASE_CA_FILE;
  const ssl = caFile && fs.existsSync(caFile) ? { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : undefined;
  const client = new Client({ connectionString: dbUrl, ssl });
  await client.connect();

  try {
    // Ensure columns exist (idempotent)
    await client.query(`ALTER TABLE "_system_media" ADD COLUMN IF NOT EXISTS "storage_backend" TEXT NOT NULL DEFAULT 'db'`);
    await client.query(`ALTER TABLE "_system_media" ADD COLUMN IF NOT EXISTS "storage_key" TEXT NOT NULL DEFAULT ''`);

    const beforeSize = (await client.query(`SELECT pg_total_relation_size('"_system_media"') AS sz, pg_database_size(current_database()) AS db_sz`)).rows[0];
    console.log(`Before: _system_media=${fmtMB(beforeSize.sz)} | total_db=${fmtMB(beforeSize.db_sz)}`);

    if (args.restoreToDb) {
      const { rows: todo } = await client.query(
        `SELECT count(*)::int AS cnt, COALESCE(sum(size),0)::bigint AS bytes FROM "_system_media" WHERE storage_backend <> 'db'`
      );
      console.log(`Restore-to-DB candidates: ${todo[0].cnt} objects (${fmtMB(todo[0].bytes)})`);
      if (args.dryRun || todo[0].cnt === 0) return;
      let restored = 0;
      const t0 = Date.now();
      while (true) {
        const { rows } = await client.query(
          `SELECT kind, id, size, storage_backend, storage_key FROM "_system_media" WHERE storage_backend <> 'db' ORDER BY kind, id LIMIT $1`,
          [args.batch]
        );
        if (!rows.length) break;
        for (const r of rows) {
          const bytes = r.storage_backend === 's3' ? await getS3(getS3Config(), r.storage_key) : await getFs(fsDir, r.storage_key);
          if (bytes.length !== Number(r.size)) throw new Error(`Restore size mismatch for ${r.kind}/${r.id}`);
          await client.query(
            `UPDATE "_system_media" SET data = $1, storage_backend = 'db', storage_key = '' WHERE kind = $2 AND id = $3`,
            [bytes, r.kind, r.id]
          );
          restored++;
        }
        process.stdout.write(`\rRestored ${restored}/${todo[0].cnt}...`);
      }
      console.log(`\nDone restoring ${restored} objects in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      return;
    }

    const { rows: stats } = await client.query(
      `SELECT count(*)::int AS cnt, COALESCE(sum(octet_length(data)),0)::bigint AS bytes FROM "_system_media" WHERE storage_backend = 'db' AND octet_length(data) > 0`
    );
    const totalCount = stats[0].cnt;
    const totalBytes = Number(stats[0].bytes);
    console.log(`Offload target: backend=${backend}${backend === 'fs' ? ` (${fsDir})` : ` (${s3Cfg.endpoint}/${s3Cfg.bucket})`}`);
    console.log(`Candidates in PostgreSQL BYTEA: ${totalCount} objects (${fmtMB(totalBytes)})`);

    if (args.dryRun) {
      console.log('[DRY RUN] No changes applied.');
      return;
    }

    let moved = 0;
    let movedBytes = 0;
    const t0 = Date.now();
    while (true) {
      const { rows } = await client.query(
        `SELECT kind, id, mime, size, data FROM "_system_media" WHERE storage_backend = 'db' AND octet_length(data) > 0 ORDER BY kind, id LIMIT $1`,
        [args.batch]
      );
      if (!rows.length) break;
      for (const row of rows) {
        const bytes = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
        if (bytes.length !== Number(row.size)) {
          throw new Error(`Source DB size mismatch for ${row.kind}/${row.id}: ${bytes.length} !== ${row.size}`);
        }
        const key = mediaObjectKey(row.kind, row.id, backend === 's3' ? s3Cfg.prefix : '');
        if (backend === 'fs') await putFs(fsDir, key, bytes);
        else await putS3(s3Cfg, key, bytes, row.mime);

        await client.query(
          `UPDATE "_system_media" SET storage_backend = $1, storage_key = $2, data = ''::bytea WHERE kind = $3 AND id = $4`,
          [backend, key, row.kind, row.id]
        );
        moved++;
        movedBytes += bytes.length;
      }
      if (moved % 200 === 0 || moved === totalCount) {
        const pct = totalCount ? ((moved / totalCount) * 100).toFixed(1) : '100.0';
        process.stdout.write(`\rOffloaded ${moved}/${totalCount} (${pct}%) — ${fmtMB(movedBytes)}...`);
      }
    }
    console.log(`\nOffload complete: ${moved} objects (${fmtMB(movedBytes)}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    if (args.vacuum) {
      console.log('Running VACUUM FULL "_system_media" to reclaim PostgreSQL disk space...');
      const tv = Date.now();
      await client.query(`VACUUM FULL "_system_media"`);
      console.log(`VACUUM FULL finished in ${((Date.now() - tv) / 1000).toFixed(1)}s`);
    }

    const afterSize = (await client.query(`SELECT pg_total_relation_size('"_system_media"') AS sz, pg_database_size(current_database()) AS db_sz`)).rows[0];
    console.log(`After:  _system_media=${fmtMB(afterSize.sz)} | total_db=${fmtMB(afterSize.db_sz)}`);
  } finally {
    await client.end();
  }
}

main().catch(err => {
  console.error('\nERROR:', err);
  process.exit(1);
});
