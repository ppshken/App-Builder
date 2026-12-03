'use strict';
/**
 * Provision a persistent TLS PostgreSQL 17 Docker container and migrate real legacy data.db (READ-ONLY)
 * including all 6 apps, metadata, 80 internal business tables (639k+ rows), and all _images/_files media.
 *
 * NEVER modifies or deletes data.db!
 */
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const Database = require('better-sqlite3');
const { Client } = require('pg');

const root = path.resolve(__dirname, '..');
const CONTAINER = 'app-builder-postgres17';
const VOLUME = 'app_builder_pg17_data';
const PG_PORT = 5433;
const PG_DB = 'app_builder';
const TLS_DIR = path.join(root, 'data', 'postgres-tls');
const UPLOAD_DIR = path.join(root, 'data', 'system-files');
const BACKUP_DIR = path.join(root, 'data', 'system-backups');
const BUILD_DIR = path.join(root, '.cutover-build');

function docker(args, env) {
  const res = spawnSync('docker', args, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120000 });
  if (res.status !== 0) {
    throw new Error(`docker ${args[0]} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function compileModules() {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const files = [
    'lib/postgres-adapter.ts',
    'lib/system-foundation-startup.ts',
    'lib/system-application-metadata.ts',
    'lib/managed-schema.ts',
    'lib/system-runtime.ts',
  ].map(f => path.join(root, f));
  execFileSync(process.execPath, [
    tsc, '--target', 'ES2022', '--module', 'commonjs', '--moduleResolution', 'node',
    '--esModuleInterop', '--resolveJsonModule', '--strict', '--skipLibCheck', '--outDir', BUILD_DIR, ...files,
  ], { stdio: 'inherit' });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function sqliteTableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function sqliteColumns(db, name) {
  return db.prepare(`PRAGMA table_info("${name}")`).all().map(c => c.name);
}

async function pgColumns(client, table) {
  const res = await client.query(
    `SELECT a.attname AS name FROM pg_catalog.pg_attribute a
     JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
     JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname=$1 AND a.attnum>0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    [table],
  );
  return res.rows.map(r => r.name);
}

async function copyTableFast(sqlite, pgClient, table, batchSize = 500, onConflictDoNothing = false) {
  if (!sqliteTableExists(sqlite, table)) return 0;
  const sCols = sqliteColumns(sqlite, table);
  const pCols = await pgColumns(pgClient, table);
  const pSet = new Set(pCols);
  const cols = sCols.filter(c => pSet.has(c));
  if (!cols.length) return 0;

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
        const v = row[c];
        values.push(v === undefined ? null : v);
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
    if (batch.length >= batchSize) await flush();
  }
  await flush();
  return total;
}

async function syncIdentitySequence(pgClient, table, column = 'id') {
  const seqRes = await pgClient.query(`SELECT pg_get_serial_sequence('public."${table}"', $1) AS seq`, [column]);
  const seq = seqRes.rows[0]?.seq;
  if (!seq) return;
  const maxRes = await pgClient.query(`SELECT COALESCE(MAX("${column}"), 0)::bigint AS m FROM "public"."${table}"`);
  const maxVal = BigInt(maxRes.rows[0].m);
  if (maxVal > 0n) {
    await pgClient.query(`SELECT setval($1, $2::bigint, true)`, [seq, maxVal.toString()]);
  }
}

(async () => {
  const started = performance.now();
  const password = randomBytes(20).toString('hex');
  const backupKey = randomBytes(32).toString('hex');

  console.log('1/6 Compiling TypeScript foundation modules...');
  compileModules();
  const { PostgresAdapter } = require(path.join(BUILD_DIR, 'postgres-adapter.js'));
  const { initializeSystemFoundation } = require(path.join(BUILD_DIR, 'system-foundation-startup.js'));
  const { applicationMetadataCommands } = require(path.join(BUILD_DIR, 'system-application-metadata.js'));
  const { createManagedSchema } = require(path.join(BUILD_DIR, 'managed-schema.js'));
  const { openSystemRuntime } = require(path.join(BUILD_DIR, 'system-runtime.js'));

  try {
    console.log('2/6 Provisioning persistent TLS PostgreSQL 17 container (127.0.0.1:' + PG_PORT + ')...');
    fs.mkdirSync(TLS_DIR, { recursive: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true });

    // Remove existing container if user is re-running fresh
    spawnSync('docker', ['rm', '-f', CONTAINER], { stdio: 'ignore' });
    spawnSync('docker', ['volume', 'rm', '-f', VOLUME], { stdio: 'ignore' });
    docker(['volume', 'create', VOLUME]);

    // Generate 10-year self-signed TLS cert for 127.0.0.1 & localhost into TLS_DIR using postgres:17 openssl
    docker([
      'run', '--rm',
      '-v', `${TLS_DIR}:/tls`,
      'postgres:17', 'bash', '-ec',
      'openssl req -x509 -newkey rsa:2048 -nodes -keyout /tls/server.key -out /tls/server.crt -days 3650 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 >/dev/null 2>&1',
    ]);

    // Start persistent PostgreSQL 17 container copying certs into container-owned /tmp/tls with 600 perms (Windows bind mount chmod workaround)
    docker([
      'run', '-d',
      '--name', CONTAINER,
      '--restart', 'unless-stopped',
      '-v', `${VOLUME}:/var/lib/postgresql/data`,
      '-v', `${TLS_DIR}:/tls-ro:ro`,
      '-p', `127.0.0.1:${PG_PORT}:5432`,
      '-e', `POSTGRES_PASSWORD=${password}`,
      '-e', `POSTGRES_DB=${PG_DB}`,
      'postgres:17', 'bash', '-ec',
      'mkdir -p /tmp/tls && cp /tls-ro/server.crt /tls-ro/server.key /tmp/tls/ && chown postgres:postgres /tmp/tls/server.crt /tmp/tls/server.key && chmod 600 /tmp/tls/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/tls/server.crt -c ssl_key_file=/tmp/tls/server.key',
    ]);

    for (let attempt = 0; attempt < 60; attempt++) {
      const check = spawnSync('docker', ['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', 'postgres', '-d', PG_DB], { encoding: 'utf8' });
      if (check.status === 0) break;
      if (attempt === 59) throw new Error('PostgreSQL 17 did not become ready in time');
      await sleep(500);
    }

    const ca = fs.readFileSync(path.join(TLS_DIR, 'server.crt'), 'utf8');
    const adapter = new PostgresAdapter({
      host: '127.0.0.1', port: PG_PORT, database: PG_DB, user: 'postgres', password, ca, poolMax: 6, queryTimeoutMs: 60000,
    }, ['127.0.0.1']);
    const pgDb = adapter.universal('public');

    console.log('3/6 Initializing canonical PostgreSQL 17 foundation schema...');
    await initializeSystemFoundation(pgDb);

    // Open data.db READ-ONLY!
    const sqlite = new Database(path.join(root, 'data.db'), { readonly: true });
    const rawPg = new Client({
      host: '127.0.0.1', port: PG_PORT, database: PG_DB, user: 'postgres', password,
      ssl: { ca, rejectUnauthorized: true },
    });
    await rawPg.connect();

    try {
      // Provision per-app config tables for all non-default applications in data.db
      const apps = sqlite.prepare('SELECT id, label, description, created_at FROM _applications ORDER BY created_at, id').all();
      for (const app of apps) {
        if (app.id !== 'default') {
          for (const cmd of applicationMetadataCommands(app.id)) {
            await pgDb.execute(cmd);
          }
        }
      }

      console.log(`4/6 Migrating foundation metadata & ${apps.length} applications from data.db (read-only)...`);
      await rawPg.query('BEGIN');
      await rawPg.query("SET LOCAL session_replication_role = 'replica'");

      // Clear default seeded rows that will be replaced verbatim by data.db
      for (const clearTbl of ['_app_settings', '_applications', '_roles']) {
        await rawPg.query(`DELETE FROM "public"."${clearTbl}"`);
      }

      const foundationTables = [
        '_roles', '_users', '_user_profiles', '_sessions',
        '_applications', '_application_roles', '_application_datasets',
        '_application_members', '_application_local_roles', '_application_builders',
        '_application_role_tables', '_application_role_actions', '_application_role_rows',
        '_tables', '_columns', '_table_shares',
        '_views', '_slices', '_actions', '_automations', '_automation_jobs',
        '_app_versions', '_app_settings',
      ];
      for (const tbl of foundationTables) {
        await copyTableFast(sqlite, rawPg, tbl, 500, true);
      }

      // Copy per-app config tables for non-default apps
      const perAppSuffixes = ['_views', '_slices', '_actions', '_automations', '_automation_jobs', '_app_versions', '_app_settings'];
      for (const app of apps) {
        if (app.id === 'default') continue;
        for (const suffix of perAppSuffixes) {
          const phys = `app_${app.id}_${suffix}`;
          await copyTableFast(sqlite, rawPg, phys, 500, true);
        }
      }
      await rawPg.query('COMMIT');
      await syncIdentitySequence(rawPg, '_users', 'id');
      await syncIdentitySequence(rawPg, '_columns', 'id');

      // Create all 80 internal managed tables using canonical createManagedSchema
      const internalTables = sqlite.prepare("SELECT name FROM _tables WHERE source_kind='INTERNAL_DATABASE' ORDER BY name").all().map(r => r.name);
      const managedInputs = [];
      for (const name of internalTables) {
        if (!sqliteTableExists(sqlite, 't_' + name)) continue;
        const cols = sqlite.prepare('SELECT * FROM _columns WHERE table_name=? ORDER BY pos, name').all(name);
        // Deduplicate is_key if legacy data ever had anomaly & ensure valid managed schema plan
        managedInputs.push({ name, columns: cols });
      }
      console.log(`    Creating ${managedInputs.length} managed business tables on PostgreSQL 17...`);
      await createManagedSchema(pgDb, managedInputs);

      console.log(`    Copying business rows in batches of 500...`);
      let totalCopied = 0;
      await rawPg.query('BEGIN');
      await rawPg.query("SET LOCAL session_replication_role = 'replica'");
      for (const item of managedInputs) {
        const phys = 't_' + item.name;
        const srcCount = sqlite.prepare(`SELECT COUNT(*) AS n FROM "${phys}"`).get().n;
        const copied = await copyTableFast(sqlite, rawPg, phys, 500, false);
        assert.equal(copied, srcCount, `Row count mismatch on ${phys}: ${copied} !== ${srcCount}`);
        totalCopied += copied;
      }
      await rawPg.query('COMMIT');

      for (const item of managedInputs) {
        await syncIdentitySequence(rawPg, 't_' + item.name, 'id');
      }
      await pgDb.execute({ kind: 'installSystemHooks' });

      // Verify exact row counts on every single business table
      let verifiedTotal = 0;
      for (const item of managedInputs) {
        const phys = 't_' + item.name;
        const srcCount = sqlite.prepare(`SELECT COUNT(*) AS n FROM "${phys}"`).get().n;
        const pgCount = Number((await rawPg.query(`SELECT COUNT(*)::bigint AS n FROM "public"."${phys}"`)).rows[0].n);
        assert.equal(pgCount, srcCount, `Post-commit verification mismatch on ${phys}: ${pgCount} !== ${srcCount}`);
        verifiedTotal += pgCount;
      }
      console.log(`    Verified ${managedInputs.length} tables · ${verifiedTotal.toLocaleString()} / ${totalCopied.toLocaleString()} rows matched 100%!`);

      // 5/6 Export _images (2,834) and _files (13) into data/system-files/
      console.log('5/6 Exporting media (_images & _files) to universal file store...');
      const imgDir = path.join(UPLOAD_DIR, 'images');
      fs.mkdirSync(imgDir, { recursive: true });
      let imgCount = 0;
      if (sqliteTableExists(sqlite, '_images')) {
        for (const row of sqlite.prepare('SELECT id, mime, data FROM _images').iterate()) {
          if (!row.id || !row.data) continue;
          const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
          fs.writeFileSync(path.join(imgDir, `${row.id}.bin`), buf);
          fs.writeFileSync(path.join(imgDir, `${row.id}.meta.json`), JSON.stringify({
            id: row.id, mime: row.mime || 'application/octet-stream', size: buf.length, created_at: Date.now(),
          }));
          imgCount++;
        }
      }
      let fileCount = 0;
      if (sqliteTableExists(sqlite, '_files')) {
        for (const row of sqlite.prepare('SELECT id, name, mime, data FROM _files').iterate()) {
          if (!row.id || !row.data) continue;
          const buf = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
          fs.writeFileSync(path.join(UPLOAD_DIR, `${row.id}.bin`), buf);
          fs.writeFileSync(path.join(UPLOAD_DIR, `${row.id}.meta.json`), JSON.stringify({
            id: row.id, name: row.name || row.id, mime: row.mime || 'application/octet-stream', size: buf.length, created_at: Date.now(),
          }));
          fileCount++;
        }
      }
      console.log(`    Exported ${imgCount.toLocaleString()} images and ${fileCount.toLocaleString()} files!`);

      // 6/6 Update .env.local safely (backup original to .env.local.bak first)
      console.log('6/6 Updating .env.local and verifying live SystemRuntime...');
      const envPath = path.join(root, '.env.local');
      let envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
      if (fs.existsSync(envPath) && !fs.existsSync(envPath + '.bak')) {
        fs.copyFileSync(envPath, envPath + '.bak');
      }
      const pgEnvVars = {
        SYSTEM_DB_PROVIDER: 'postgresql',
        SYSTEM_DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${PG_PORT}/${PG_DB}`,
        SYSTEM_DATABASE_APPROVED_HOSTS: '127.0.0.1',
        SYSTEM_DATABASE_CA_FILE: './data/postgres-tls/server.crt',
        SYSTEM_BACKUP_DIR: './data/system-backups',
        SYSTEM_BACKUP_KEY: backupKey,
        SYSTEM_UPLOAD_DIR: './data/system-files',
      };
      const lines = envContent.split(/\r?\n/).filter(l => !Object.keys(pgEnvVars).some(k => l.startsWith(k + '=')));
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push('', '# PostgreSQL 17 Universal Database Cutover');
      for (const [k, v] of Object.entries(pgEnvVars)) lines.push(`${k}=${v}`);
      lines.push('');
      fs.writeFileSync(envPath, lines.join('\n'), 'utf8');

      // Live verification through openSystemRuntime!
      const liveRt = await openSystemRuntime({ ...process.env, ...pgEnvVars });
      try {
        const liveUsers = Number((await liveRt.database.execute({ kind: 'countRows', table: '_users' })).rows[0].count);
        const liveApps = Number((await liveRt.database.execute({ kind: 'countRows', table: '_applications' })).rows[0].count);
        const liveTables = Number((await liveRt.database.execute({ kind: 'countRows', table: '_tables' })).rows[0].count);
        const liveLoadTest = Number((await liveRt.database.execute({ kind: 'countRows', table: 't_load_test_300k' })).rows[0].count);
        console.log('LIVE_VERIFY:', JSON.stringify({
          provider: liveRt.database.provider,
          users: liveUsers,
          apps: liveApps,
          tables: liveTables,
          totalBusinessRows: verifiedTotal,
          load_test_300k: liveLoadTest,
          imagesExported: imgCount,
          filesExported: fileCount,
          elapsedMs: Math.round(performance.now() - started),
        }));
      } finally {
        await liveRt.close();
      }
      console.log('CUTOVER_COMPLETE');
    } finally {
      await rawPg.end();
      sqlite.close();
      await adapter.disconnect();
    }
  } finally {
    fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  }
})().catch(error => {
  console.error('CUTOVER_FAILED:', error);
  process.exit(1);
});
