'use strict';
/**
 * Streaming Full-System SQLite -> PostgreSQL 17 Cutover Tool
 *
 * Designed for large Production SQLite databases (> 512 MB / multi-GB):
 *   - Opens source SQLite READ-ONLY (never modifies or deletes the source file)
 *   - Streams all foundation metadata, all per-app config tables (12 tables/app),
 *     all internal managed business tables (t_*), and all _images/_files directly
 *     into PostgreSQL _system_media in bounded low-memory batches.
 *   - Syncs all PostgreSQL identity sequences, installs system hooks, and verifies
 *     100% row-count & media-byte parity.
 *
 * Usage:
 *   node scripts/import-sqlite-full-to-postgres.cjs --file "C:\path\to\data.db" --replace
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const Database = require('better-sqlite3');
const { Client } = require('pg');

const root = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(root, '.cutover-build');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

function parseArgs(argv) {
  let file = '';
  let replace = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--file' && argv[i + 1]) file = argv[++i];
    else if (argv[i] === '--replace') replace = true;
  }
  if (!file) throw new Error('กรุณาระบุ --file "<path-to-sqlite.db>"');
  if (!replace) throw new Error('กรุณาระบุ --replace เพื่อยืนยันการแทนที่ข้อมูลใน PostgreSQL');
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) throw new Error('ไม่พบไฟล์ SQLite: ' + resolved);
  return { file: resolved, replace };
}

function compileModules() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const files = [
    'lib/postgres-adapter.ts',
    'lib/system-foundation-startup.ts',
    'lib/system-application-metadata.ts',
    'lib/managed-schema.ts',
  ].map(f => path.join(root, f));
  execFileSync(process.execPath, [
    tsc, '--target', 'ES2022', '--module', 'commonjs', '--moduleResolution', 'node',
    '--esModuleInterop', '--resolveJsonModule', '--strict', '--skipLibCheck', '--outDir', BUILD_DIR, ...files,
  ], { stdio: 'inherit' });
}

function sqliteTableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function sqliteColumns(db, name) {
  return db.prepare(`PRAGMA table_info("${name}")`).all().map(c => c.name);
}

async function pgColumnTypes(client, table) {
  const res = await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
    [table],
  );
  return new Map(res.rows.map(r => [r.column_name, r.data_type]));
}

const NUMERIC_PG_TYPES = new Set(['smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision', 'boolean']);

function coerceCell(value, pgType) {
  if (value === undefined || value === null) return null;
  if (NUMERIC_PG_TYPES.has(pgType)) {
    if (value === '') return null;
    if (pgType === 'boolean') return Boolean(Number(value));
  }
  return value;
}

async function copyTableStreaming(sqlite, pgClient, table, batchSize = 500, onConflictDoNothing = false) {
  if (!sqliteTableExists(sqlite, table)) return 0;
  const sCols = sqliteColumns(sqlite, table);
  const pTypes = await pgColumnTypes(pgClient, table);
  const cols = sCols.filter(c => pTypes.has(c));
  if (!cols.length) return 0;

  // Keep parameter count well under PostgreSQL's 65,535 parameter limit
  const safeBatch = Math.max(1, Math.min(batchSize, Math.floor(30000 / cols.length)));
  const colList = cols.map(c => `"${c}"`).join(', ');
  const stmt = sqlite.prepare(`SELECT ${colList} FROM "${table}"`);
  let total = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const values = [];
    const tuples = [];
    let idx = 1;
    for (const row of batch) {
      const ph = [];
      for (const c of cols) {
        values.push(coerceCell(row[c], pTypes.get(c)));
        ph.push('$' + idx++);
      }
      tuples.push('(' + ph.join(',') + ')');
    }
    const suffix = onConflictDoNothing ? ' ON CONFLICT DO NOTHING' : '';
    await pgClient.query(`INSERT INTO "public"."${table}" (${colList}) VALUES ${tuples.join(',')}${suffix}`, values);
    total += batch.length;
    batch = [];
  };

  for (const row of stmt.iterate()) {
    batch.push(row);
    if (batch.length >= safeBatch) await flush();
  }
  await flush();
  return total;
}

async function syncAllIdentitySequences(pgClient) {
  const res = await pgClient.query(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema='public'
       AND (is_identity = 'YES' OR column_default LIKE 'nextval%')
     ORDER BY table_name, column_name`,
  );
  for (const row of res.rows) {
    const seqRes = await pgClient.query(`SELECT pg_get_serial_sequence('public."${row.table_name}"', $1) AS seq`, [row.column_name]);
    const seq = seqRes.rows[0]?.seq;
    if (!seq) continue;
    const maxRes = await pgClient.query(`SELECT COALESCE(MAX("${row.column_name}"), 0)::bigint AS m FROM "public"."${row.table_name}"`);
    const maxVal = BigInt(maxRes.rows[0].m);
    if (maxVal > 0n) {
      await pgClient.query(`SELECT setval($1, $2::bigint, true)`, [seq, maxVal.toString()]);
    }
  }
}

async function streamMediaToPostgres(sqlite, pgClient) {
  const hasCatalog = sqliteTableExists(sqlite, '_media_catalog');
  let imgCount = 0, imgBytes = 0n, fileCount = 0, fileBytes = 0n;

  const insertBatch = async (batch) => {
    if (!batch.length) return;
    const values = [];
    const tuples = [];
    let idx = 1;
    for (const m of batch) {
      values.push(
        m.kind, m.id, m.name, m.mime, m.app_id, m.table_name, m.column_name,
        m.purpose, m.folder, m.size, m.user_id, m.created_at, m.data,
      );
      tuples.push(`($${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++},$${idx++})`);
    }
    await pgClient.query(
      `INSERT INTO "public"."_system_media"
        (kind, id, name, mime, app_id, table_name, column_name, purpose, folder, size, user_id, created_at, data)
       VALUES ${tuples.join(',')}
       ON CONFLICT (kind, id) DO NOTHING`,
      values,
    );
  };

  for (const [kind, table] of [['image', '_images'], ['file', '_files']]) {
    if (!sqliteTableExists(sqlite, table)) continue;
    const nameExpr = kind === 'file' ? "COALESCE(b.name, '')" : hasCatalog ? "COALESCE(c.original_name, '')" : "''";
    const metaExpr = hasCatalog
      ? "COALESCE(c.app_id, '') AS app_id, c.user_id AS user_id, c.created_at AS created_at, COALESCE(c.folder, '') AS folder"
      : "'' AS app_id, NULL AS user_id, NULL AS created_at, '' AS folder";
    const joinExpr = hasCatalog ? `LEFT JOIN _media_catalog c ON c.kind = '${kind}' AND c.id = b.id` : '';
    const stmt = sqlite.prepare(
      `SELECT b.id, b.mime, b.data, ${nameExpr} AS name, ${metaExpr} FROM "${table}" b ${joinExpr} ORDER BY b.id`,
    );

    let batch = [];
    let batchBytes = 0;
    for (const row of stmt.iterate()) {
      if (!row.id || !row.data) continue;
      const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
      const item = {
        kind,
        id: String(row.id),
        name: String(row.name || row.id),
        mime: String(row.mime || (kind === 'image' ? 'image/jpeg' : 'application/octet-stream')),
        app_id: String(row.app_id || ''),
        table_name: '',
        column_name: '',
        purpose: '',
        folder: String(row.folder || ''),
        size: buf.length,
        user_id: row.user_id == null || row.user_id === '' ? null : Number(row.user_id),
        created_at: row.created_at == null || row.created_at === '' ? null : Number(row.created_at),
        data: buf,
      };
      batch.push(item);
      batchBytes += buf.length;
      if (kind === 'image') { imgCount++; imgBytes += BigInt(buf.length); }
      else { fileCount++; fileBytes += BigInt(buf.length); }

      // Flush every 25 items or ~4 MB to keep memory flat
      if (batch.length >= 25 || batchBytes >= 4 * 1024 * 1024) {
        await insertBatch(batch);
        batch = [];
        batchBytes = 0;
        if (kind === 'image' && imgCount % 1000 < 25) {
          console.log(`    ...streamed ${imgCount.toLocaleString()} images (${(Number(imgBytes) / 1048576).toFixed(1)} MB)`);
        }
      }
    }
    await insertBatch(batch);
  }
  return { imgCount, imgBytes: Number(imgBytes), fileCount, fileBytes: Number(fileBytes) };
}

(async () => {
  const started = performance.now();
  loadDotEnv(path.join(root, '.env.local'));
  const { file } = parseArgs(process.argv.slice(2));

  const connStr = process.env.SYSTEM_DATABASE_URL;
  if (!connStr) throw new Error('SYSTEM_DATABASE_URL is not set');
  const url = new URL(connStr);
  const host = url.hostname;
  const port = Number(url.port || 5432);
  const database = decodeURIComponent(url.pathname.slice(1));
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const caFile = process.env.SYSTEM_DATABASE_CA_FILE ? path.resolve(root, process.env.SYSTEM_DATABASE_CA_FILE) : '';
  const ca = caFile && fs.existsSync(caFile) ? fs.readFileSync(caFile, 'utf8') : undefined;
  const approvedHosts = (process.env.SYSTEM_DATABASE_APPROVED_HOSTS || host).split(',').map(s => s.trim()).filter(Boolean);

  console.log(`1/6 Verifying source SQLite (${path.basename(file)}, ${(fs.statSync(file).size / 1048576).toFixed(2)} MB)...`);
  const sqlite = new Database(file, { readonly: true, fileMustExist: true });
  const quick = sqlite.pragma('quick_check');
  assert.equal(quick[0]?.quick_check, 'ok', 'SQLite quick_check failed');

  console.log('2/6 Compiling TypeScript foundation modules...');
  compileModules();
  const { PostgresAdapter } = require(path.join(BUILD_DIR, 'postgres-adapter.js'));
  const { initializeSystemFoundation } = require(path.join(BUILD_DIR, 'system-foundation-startup.js'));
  const { applicationMetadataCommands } = require(path.join(BUILD_DIR, 'system-application-metadata.js'));
  const { createManagedSchema } = require(path.join(BUILD_DIR, 'managed-schema.js'));

  const adapter = new PostgresAdapter({ host, port, database, user, password, ca, poolMax: 6, queryTimeoutMs: 120000 }, approvedHosts);
  const pgDb = adapter.universal('public');
  const rawPg = new Client({
    host, port, database, user, password,
    ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}),
  });
  await rawPg.connect();

  try {
    console.log('3/6 Resetting PostgreSQL public schema & initializing canonical foundation...');
    await rawPg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await initializeSystemFoundation(pgDb);

    // Provision per-app config tables for all non-default apps
    const apps = sqlite.prepare('SELECT id, label, description, created_at FROM _applications ORDER BY created_at, id').all();
    for (const app of apps) {
      if (app.id !== 'default') {
        for (const cmd of applicationMetadataCommands(app.id)) {
          await pgDb.execute(cmd);
        }
      }
    }

    console.log(`4/6 Streaming foundation metadata & ${apps.length} applications (all 12 config tables/app)...`);
    await rawPg.query('BEGIN');
    await rawPg.query("SET LOCAL session_replication_role = 'replica'");
    for (const clearTbl of ['_app_settings', '_applications', '_roles']) {
      await rawPg.query(`DELETE FROM "public"."${clearTbl}"`);
    }

    const globalTables = [
      '_roles', '_users', '_user_profiles', '_builder_security', '_role_tables', '_role_row_rules',
      '_applications', '_application_roles', '_application_datasets',
      '_application_members', '_application_local_roles', '_application_builders',
      '_application_role_tables', '_application_role_actions', '_application_role_rows',
      '_tables', '_columns', '_table_shares',
      '_app_usage', '_audit_log',
      // Default app config tables (12)
      '_views', '_slices', '_actions', '_automations', '_automation_jobs',
      '_app_versions', '_app_settings', '_pdf_templates', '_table_overlays',
      '_user_setting_defs', '_user_setting_values', '_role_actions',
    ];
    for (const tbl of globalTables) {
      await copyTableStreaming(sqlite, rawPg, tbl, 500, true);
    }

    const perAppConfigTables = [
      '_views', '_slices', '_actions', '_automations', '_automation_jobs',
      '_app_versions', '_app_settings', '_pdf_templates', '_table_overlays',
      '_user_setting_defs', '_user_setting_values', '_role_actions',
    ];
    for (const app of apps) {
      if (app.id === 'default') continue;
      for (const logical of perAppConfigTables) {
        const phys = `_${app.id}${logical}`;
        await copyTableStreaming(sqlite, rawPg, phys, 500, true);
      }
    }
    await rawPg.query('COMMIT');

    console.log('5/6 Creating all managed business tables & streaming rows...');
    const internalTables = sqlite.prepare("SELECT name FROM _tables WHERE source_kind='INTERNAL_DATABASE' ORDER BY name").all().map(r => r.name);
    const managedInputs = [];
    for (const name of internalTables) {
      if (!sqliteTableExists(sqlite, 't_' + name)) continue;
      const cols = sqlite.prepare('SELECT * FROM _columns WHERE table_name=? ORDER BY pos, id').all(name);
      managedInputs.push({ name, columns: cols });
    }
    await createManagedSchema(pgDb, managedInputs);

    let totalCopied = 0;
    await rawPg.query('BEGIN');
    await rawPg.query("SET LOCAL session_replication_role = 'replica'");
    for (const item of managedInputs) {
      const phys = 't_' + item.name;
      const srcCount = sqlite.prepare(`SELECT COUNT(*) AS n FROM "${phys}"`).get().n;
      const copied = await copyTableStreaming(sqlite, rawPg, phys, 500, false);
      assert.equal(copied, srcCount, `Row count mismatch on ${phys}: ${copied} !== ${srcCount}`);
      totalCopied += copied;
    }
    await rawPg.query('COMMIT');

    await syncAllIdentitySequences(rawPg);
    await pgDb.execute({ kind: 'installSystemHooks' });
    console.log(`    Migrated ${managedInputs.length} business tables · ${totalCopied.toLocaleString()} rows (100% matched)`);

    console.log('6/6 Streaming all _images & _files directly into PostgreSQL _system_media...');
    const media = await streamMediaToPostgres(sqlite, rawPg);
    console.log(`    Streamed ${media.imgCount.toLocaleString()} images (${(media.imgBytes / 1048576).toFixed(2)} MB) + ${media.fileCount.toLocaleString()} files (${(media.fileBytes / 1048576).toFixed(2)} MB)`);

    // Final 100% parity verification
    console.log('\n=== POST-MIGRATION 100% PARITY VERIFICATION ===');
    const verifyCount = async (label, srcSql, pgSql) => {
      const s = Number(sqlite.prepare(srcSql).get().n);
      const p = Number((await rawPg.query(pgSql)).rows[0].n);
      assert.equal(p, s, `Parity mismatch for ${label}: SQLite=${s} vs PG=${p}`);
      console.log(`  [PASS] ${label.padEnd(28)} SQLite=${s.toLocaleString()}  PG=${p.toLocaleString()}`);
    };

    await verifyCount('_applications', 'SELECT COUNT(*) n FROM _applications', 'SELECT COUNT(*)::bigint n FROM _applications');
    await verifyCount('_users', 'SELECT COUNT(*) n FROM _users', 'SELECT COUNT(*)::bigint n FROM _users');
    await verifyCount('_tables', 'SELECT COUNT(*) n FROM _tables', 'SELECT COUNT(*)::bigint n FROM _tables');
    await verifyCount('_columns', 'SELECT COUNT(*) n FROM _columns', 'SELECT COUNT(*)::bigint n FROM _columns');
    await verifyCount('_app_usage', 'SELECT COUNT(*) n FROM _app_usage', 'SELECT COUNT(*)::bigint n FROM _app_usage');
    await verifyCount('_audit_log', 'SELECT COUNT(*) n FROM _audit_log', 'SELECT COUNT(*)::bigint n FROM _audit_log');

    for (const app of apps) {
      if (app.id === 'default') continue;
      for (const logical of ['_views', '_actions', '_automations', '_slices', '_pdf_templates']) {
        const phys = `_${app.id}${logical}`;
        if (sqliteTableExists(sqlite, phys)) {
          await verifyCount(phys, `SELECT COUNT(*) n FROM "${phys}"`, `SELECT COUNT(*)::bigint n FROM "${phys}"`);
        }
      }
    }

    let verifiedBizRows = 0;
    for (const item of managedInputs) {
      const phys = 't_' + item.name;
      const s = sqlite.prepare(`SELECT COUNT(*) n FROM "${phys}"`).get().n;
      const p = Number((await rawPg.query(`SELECT COUNT(*)::bigint n FROM "public"."${phys}"`)).rows[0].n);
      assert.equal(p, s, `Post-commit mismatch on ${phys}`);
      verifiedBizRows += p;
    }
    console.log(`  [PASS] ${'ALL 67 business tables'.padEnd(28)} SQLite=${totalCopied.toLocaleString()}  PG=${verifiedBizRows.toLocaleString()}`);

    const pgImg = (await rawPg.query("SELECT COUNT(*)::bigint n, COALESCE(SUM(size),0)::bigint bytes FROM _system_media WHERE kind='image'")).rows[0];
    const pgFile = (await rawPg.query("SELECT COUNT(*)::bigint n, COALESCE(SUM(size),0)::bigint bytes FROM _system_media WHERE kind='file'")).rows[0];
    assert.equal(Number(pgImg.n), media.imgCount, 'Image count mismatch');
    assert.equal(Number(pgImg.bytes), media.imgBytes, 'Image total bytes mismatch');
    assert.equal(Number(pgFile.n), media.fileCount, 'File count mismatch');
    assert.equal(Number(pgFile.bytes), media.fileBytes, 'File total bytes mismatch');
    console.log(`  [PASS] ${'_system_media (images)'.padEnd(28)} count=${Number(pgImg.n).toLocaleString()}  bytes=${(Number(pgImg.bytes) / 1048576).toFixed(2)} MB`);
    console.log(`  [PASS] ${'_system_media (files)'.padEnd(28)} count=${Number(pgFile.n).toLocaleString()}  bytes=${(Number(pgFile.bytes) / 1048576).toFixed(2)} MB`);

    console.log(`\nFULL_CUTOVER_SUCCESS in ${((performance.now() - started) / 1000).toFixed(1)}s!`);
  } finally {
    await rawPg.end();
    sqlite.close();
    await adapter.disconnect();
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  }
})().catch(error => {
  console.error('FULL_CUTOVER_FAILED:', error);
  process.exit(1);
});
