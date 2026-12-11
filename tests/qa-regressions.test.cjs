const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { sqliteDatabaseAdapter } = require('../.test-build/database-sqlite.js');
const { initializeSystemFoundation } = require('../.test-build/system-foundation-startup.js');
const { provisionApplicationMetadata } = require('../.test-build/system-application-metadata.js');
const { SystemRequestIdentity } = require('../.test-build/system-request-identity.js');
const { SystemSessionRepository } = require('../.test-build/system-session-repository.js');
const { createSystemPlatformHttp } = require('../.test-build/system-platform-http.js');
const { createSystemTableHttp } = require('../.test-build/system-table-http.js');
const { createSystemFormHttp } = require('../.test-build/system-form-http.js');
const { createSystemLegacyDataHttp } = require('../.test-build/system-legacy-data-http.js');
const { createSystemTable, updateSystemTable } = require('../.test-build/system-builder-metadata.js');
const { tableAccess } = require('../.test-build/access.js');
const { applicationTable } = require('../.test-build/application-context.js');
const { createHash } = require('node:crypto');

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

test('OBS-01: revoking or disconnecting a shared table immediately revokes read access for an active user session (no 15s stale cache, no orphaned _application_datasets)', async () => {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  const db = sqliteDatabaseAdapter(raw, true);
  try {
    await initializeSystemFoundation(db);
    const now = Date.now();
    await db.execute({ kind: 'insert', table: '_roles', values: { name: 'staff', label: 'Staff', builder: 0 } });
    await db.execute({ kind: 'insert', table: '_users', values: { id: 1, email: 'owner@test.local', username: 'owner_test', name: 'Owner', role: 'owner', password_hash: 'x', active: 1, created_at: now } });
    await db.execute({ kind: 'insert', table: '_users', values: { id: 2, email: 'reader@test.local', username: 'reader_test', name: 'Reader', role: 'staff', password_hash: 'x', active: 1, created_at: now } });
    const sessions = new SystemSessionRepository(db);
    const { token: ownerToken } = await sessions.create(1);
    const { token: readerToken } = await sessions.create(2);

    const targetApp = 'a_' + '1'.repeat(24);
    await provisionApplicationMetadata(db, targetApp, 'Target App');

    // Give reader access to targetApp with read permission on shared table
    await db.execute({ kind: 'insert', table: '_application_local_roles', values: { app_id: targetApp, name: 'viewer', label: 'Viewer', auto_grant: 1 } });
    await db.execute({ kind: 'insert', table: '_application_members', values: { app_id: targetApp, user_id: 2, role_name: 'viewer', can_use: 1 } });

    // Create owned physical table `shared_cars` in `default` app
    await db.execute({ kind: 'insert', table: '_tables', values: { name: 'shared_cars', label: 'Shared Cars', owner_app_id: 'default', source_kind: 'INTERNAL_DATABASE', create_if: '', create_error: '' } });
    await db.execute({ kind: 'insert', table: '_columns', values: { table_name: 'shared_cars', name: 'plate', label: 'Plate', type: 'text', required: 1, pos: 0, options: '', is_virtual: 0, is_key: 0, is_label: 1, is_editable: 1, is_unique: 0 } });
    raw.exec('CREATE TABLE t_shared_cars (id INTEGER PRIMARY KEY AUTOINCREMENT, plate TEXT)');
    await db.execute({ kind: 'insert', table: 't_shared_cars', values: { plate: 'AB-1234' } });

    // Share `shared_cars` to targetApp via _table_shares + _application_datasets + _table_overlays
    await db.execute({ kind: 'insert', table: '_table_shares', values: { table_name: 'shared_cars', target_app_id: targetApp, can_read: 1, can_create: 0, can_update: 0, can_delete: 0, can_export: 0 } });
    await db.execute({ kind: 'insert', table: '_application_datasets', values: { app_id: targetApp, table_name: 'shared_cars', can_read: 1, can_create: 0, can_update: 0, can_delete: 0, can_export: 0 } });
    await db.execute({ kind: 'insert', table: applicationTable(targetApp, '_table_overlays'), values: { table_name: 'shared_cars', config_json: '{}' } });
    await db.execute({ kind: 'insert', table: applicationTable(targetApp, '_views'), values: { name: 'cars_view', label: 'Cars', table_name: 'shared_cars', kind: 'table', position: 'primary', pos: 1, columns_json: '["plate"]', sort_column: 'id', sort_dir: 'asc' } });

    const identity = new SystemRequestIdentity(db);
    const tableHttp = createSystemTableHttp(db);
    const platformHttp = createSystemPlatformHttp(db);

    // 1) Active user reads BEFORE revocation (populates identity cache!)
    const before = await identity.resolve(readerToken, { appId: targetApp });
    assert.equal(tableAccess(before.access, 'shared_cars').read, true);
    const viewBefore = await tableHttp(new Request(`https://builder.example.test/api/runtime/table?view=cars_view`, {
      headers: { cookie: `nocode_session=${readerToken}; nocode_app=${targetApp}` },
    }));
    assert.equal(viewBefore.status, 200);

    // 2) Owner disconnects shared table through real API (POST /api/shared-tables op=disconnect)
    const discRes = await platformHttp.sharedTablesPost(new Request('https://builder.example.test/api/shared-tables', {
      method: 'POST',
      headers: { cookie: `nocode_session=${ownerToken}; nocode_app=${targetApp}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'disconnect', table: 'shared_cars', target_app_id: targetApp }),
    }));
    assert.equal(discRes.status, 200);

    // 3) Immediately after disconnect, active user MUST be denied (both identity & View API!)
    const afterDisc = await identity.resolve(readerToken, { appId: targetApp });
    assert.equal(tableAccess(afterDisc.access, 'shared_cars').read, false, 'read must be false immediately after disconnect');
    const viewAfterDisc = await tableHttp(new Request(`https://builder.example.test/api/runtime/table?view=cars_view`, {
      headers: { cookie: `nocode_session=${readerToken}; nocode_app=${targetApp}` },
    }));
    assert.equal(viewAfterDisc.status, 403, 'View API must return 403 after disconnect');

    // 4) Re-grant, read again, then revoke via op=share with rights.read=false
    await db.execute({ kind: 'insert', table: '_table_shares', values: { table_name: 'shared_cars', target_app_id: targetApp, can_read: 1, can_create: 0, can_update: 0, can_delete: 0, can_export: 0 } });
    await db.execute({ kind: 'insert', table: '_application_datasets', values: { app_id: targetApp, table_name: 'shared_cars', can_read: 1, can_create: 0, can_update: 0, can_delete: 0, can_export: 0 } });
    await db.execute({ kind: 'insert', table: applicationTable(targetApp, '_table_overlays'), values: { table_name: 'shared_cars', config_json: '{}' } });

    const regranted = await identity.resolve(readerToken, { appId: targetApp });
    assert.equal(tableAccess(regranted.access, 'shared_cars').read, true);

    const revokeRes = await platformHttp.sharedTablesPost(new Request('https://builder.example.test/api/shared-tables', {
      method: 'POST',
      headers: { cookie: `nocode_session=${ownerToken}; nocode_app=default`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'share', table: 'shared_cars', target_app_id: targetApp, rights: { read: false, create: false, update: false, delete: false } }),
    }));
    assert.equal(revokeRes.status, 200);

    const afterRevoke = await identity.resolve(readerToken, { appId: targetApp });
    assert.equal(tableAccess(afterRevoke.access, 'shared_cars').read, false, 'read must be false immediately after share(read:false)');
    const viewAfterRevoke = await tableHttp(new Request(`https://builder.example.test/api/runtime/table?view=cars_view`, {
      headers: { cookie: `nocode_session=${readerToken}; nocode_app=${targetApp}` },
    }));
    assert.equal(viewAfterRevoke.status, 403, 'View API must return 403 after share(read:false)');
  } finally {
    await db.close();
  }
});

test('QA-01: rejects same-table and cross-table circular virtual column formulas on create and edit with zero leftover schema', async () => {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  const db = sqliteDatabaseAdapter(raw, true);
  try {
    await initializeSystemFoundation(db);
    const now = Date.now();
    await db.execute({ kind: 'insert', table: '_users', values: { id: 1, email: 'owner@test.local', username: 'owner_qa01', name: 'Owner', role: 'owner', password_hash: 'x', active: 1, created_at: now } });
    const { token: ownerToken } = await new SystemSessionRepository(db).create(1);
    const identity = new SystemRequestIdentity(db);
    const ctx = await identity.resolve(ownerToken, { appId: 'default' });

    // 1) Same-table 3-node cycle on createTable: a=[b]+1, b=[c]+1, c=[a]+1
    await assert.rejects(
      () => db.transaction(session => createSystemTable(session, ctx, {
        name: 'qa01_cycle',
        label: 'QA01 Cycle',
        columns: [
          { name: 'base', label: 'Base', type: 'number' },
          { name: 'a', label: 'A', type: 'number', is_virtual: true, virtual_expr: '[b] + 1' },
          { name: 'b', label: 'B', type: 'number', is_virtual: true, virtual_expr: '[c] + 1' },
          { name: 'c', label: 'C', type: 'number', is_virtual: true, virtual_expr: '[a] + 1' },
        ],
      })),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /\ba\b/);
        assert.match(err.message, /\bb\b/);
        assert.match(err.message, /\bc\b/);
        return true;
      }
    );

    // Verify ZERO leftover table, columns, views, or physical table
    assert.equal((await db.execute({ kind: 'select', table: '_tables', columns: ['name'], filters: [{ column: 'name', operator: 'eq', value: 'qa01_cycle' }], limit: 1 })).rows.length, 0);
    assert.equal((await db.execute({ kind: 'select', table: '_columns', columns: ['name'], filters: [{ column: 'table_name', operator: 'eq', value: 'qa01_cycle' }], limit: 10 })).rows.length, 0);
    assert.equal((await db.execute({ kind: 'select', table: '_views', columns: ['name'], filters: [{ column: 'table_name', operator: 'eq', value: 'qa01_cycle' }], limit: 10 })).rows.length, 0);
    assert.equal(Number((await db.execute({ kind: 'tableExists', table: 't_qa01_cycle' })).rows[0]?.count || 0), 0);

    // 2) Valid non-circular chain MUST still succeed
    const okRes = await db.transaction(session => createSystemTable(session, ctx, {
      name: 'qa01_chain',
      label: 'QA01 Chain',
      columns: [
        { name: 'base', label: 'Base', type: 'number' },
        { name: 'v1', label: 'V1', type: 'number', is_virtual: true, virtual_expr: '[base] + 1' },
        { name: 'v2', label: 'V2', type: 'number', is_virtual: true, virtual_expr: '[v1] + 1' },
        { name: 'v3', label: 'V3', type: 'number', is_virtual: true, virtual_expr: '[v2] + 1' },
      ],
    }));
    assert.equal(okRes.name, 'qa01_chain');

    // 3) Introducing cycle via edit_column (v1 -> [v3] + 1) MUST be rejected & leave v1 unchanged
    await assert.rejects(
      () => db.transaction(session => updateSystemTable(session, ctx, 'qa01_chain', {
        op: 'edit_column',
        name: 'v1',
        virtual_expr: '[v3] + 1',
      })),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /\bv1\b/);
        assert.match(err.message, /\bv3\b/);
        return true;
      }
    );
    const v1After = (await db.execute({ kind: 'select', table: '_columns', columns: ['virtual_expr'], filters: [{ column: 'table_name', operator: 'eq', value: 'qa01_chain' }, { column: 'name', operator: 'eq', value: 'v1' }], limit: 1 })).rows[0];
    assert.equal(v1After.virtual_expr, '[base] + 1');

    // 4) Cross-table cycle: qa01_alpha.va -> SUM(qa01_beta[vb]) and qa01_beta.vb -> SUM(qa01_alpha[va])
    await db.transaction(session => createSystemTable(session, ctx, {
      name: 'qa01_alpha',
      label: 'Alpha',
      columns: [
        { name: 'num', label: 'Num', type: 'number' },
        { name: 'va', label: 'VA', type: 'number', is_virtual: true, virtual_expr: '[num] + 1' },
      ],
    }));
    await db.transaction(session => createSystemTable(session, ctx, {
      name: 'qa01_beta',
      label: 'Beta',
      columns: [
        { name: 'vb', label: 'VB', type: 'number', is_virtual: true, virtual_expr: 'SUM(qa01_alpha[va])' },
      ],
    }));
    await assert.rejects(
      () => db.transaction(session => updateSystemTable(session, ctx, 'qa01_alpha', {
        op: 'edit_column',
        name: 'va',
        virtual_expr: 'SUM(qa01_beta[vb])',
      })),
      (err) => {
        assert.equal(err.status, 400);
        assert.match(err.message, /qa01_alpha\.va/);
        assert.match(err.message, /qa01_beta\.vb/);
        return true;
      }
    );
  } finally {
    await db.close();
  }
});

test('QA-02: Ref Valid_If=LIST("3") is consistently enforced across new form, edit form, ref search, and direct API save', async () => {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  const db = sqliteDatabaseAdapter(raw, true);
  try {
    await initializeSystemFoundation(db);
    const now = Date.now();
    await db.execute({ kind: 'insert', table: '_users', values: { id: 1, email: 'owner@test.local', username: 'owner_qa02', name: 'Owner', role: 'owner', password_hash: 'x', active: 1, created_at: now } });
    const { token } = await new SystemSessionRepository(db).create(1);
    const identity = new SystemRequestIdentity(db);
    const ctx = await identity.resolve(token, { appId: 'default' });

    await db.transaction(s => createSystemTable(s, ctx, {
      name: 'qa02_targets',
      label: 'Targets',
      columns: [{ name: 'name', label: 'Name', type: 'text', is_label: true, required: true }],
    }));
    await db.transaction(s => createSystemTable(s, ctx, {
      name: 'qa02_items',
      label: 'Items',
      columns: [
        { name: 'title', label: 'Title', type: 'text', is_label: true, required: true },
        { name: 'target_id', label: 'Target', type: 'ref', ref_table: 'qa02_targets' },
      ],
    }));
    await db.execute({ kind: 'insert', table: 't_qa02_targets', values: { id: 1, name: 'First' } });
    await db.execute({ kind: 'insert', table: 't_qa02_targets', values: { id: 3, name: 'Second' } });

    const formHttp = createSystemFormHttp(db);
    const callForm = (qs, body) => formHttp(new Request(`https://builder.example.test/api/runtime/form?view=qa02_items_form${qs}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { cookie: `nocode_session=${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));

    // Prime schema cache with unrestricted form first
    const openBefore = await (await callForm('')).json();
    assert.deepEqual(openBefore.fields.find(f => f.name === 'target_id').options.map(o => o.id), [1, 3]);

    // Update target_id Valid_If = LIST("3")
    await db.transaction(s => updateSystemTable(s, ctx, 'qa02_items', {
      op: 'edit_column',
      name: 'target_id',
      valid_if: 'LIST("3")',
    }));

    // 1) New form initial choices must show ONLY id 3
    const newForm = await (await callForm('')).json();
    assert.deepEqual(newForm.fields.find(f => f.name === 'target_id').options, [{ id: 3, label: 'Second' }]);

    // 2) Ref search must exclude id 1 and include id 3
    const searchExcluded = await (await callForm('&ref=target_id&q=First')).json();
    assert.deepEqual(searchExcluded.options, []);
    const searchIncluded = await (await callForm('&ref=target_id&q=Second')).json();
    assert.deepEqual(searchIncluded.options, [{ id: 3, label: 'Second' }]);

    // 3) Direct API save with disallowed ref id=1 must fail with 422; id=3 must succeed with 201
    assert.equal((await callForm('', { title: 'Bad Ref', target_id: 1 })).status, 422);
    const createdRes = await callForm('', { title: 'Good Ref', target_id: 3 });
    assert.equal(createdRes.status, 201);
    const createdId = (await createdRes.json()).id;

    // 4) Edit form for existing row must also enforce Valid_If = LIST("3")
    const editForm = await (await callForm(`&row=${createdId}`)).json();
    assert.deepEqual(editForm.fields.find(f => f.name === 'target_id').options, [{ id: 3, label: 'Second' }]);
  } finally {
    await db.close();
  }
});

test('QA-03: Expression API returns clear formula error cause and position for LOOKUP(), AVERAGE(), multi-hop Ref, and syntax errors', async () => {
  const raw = new Database(':memory:');
  raw.pragma('foreign_keys = ON');
  const db = sqliteDatabaseAdapter(raw, true);
  try {
    await initializeSystemFoundation(db);
    const now = Date.now();
    await db.execute({ kind: 'insert', table: '_users', values: { id: 1, email: 'owner@test.local', username: 'owner_qa03', name: 'Owner', role: 'owner', password_hash: 'x', active: 1, created_at: now } });
    const { token } = await new SystemSessionRepository(db).create(1);
    const identity = new SystemRequestIdentity(db);
    const ctx = await identity.resolve(token, { appId: 'default' });

    await db.transaction(s => createSystemTable(s, ctx, {
      name: 'qa03_t',
      label: 'QA03',
      columns: [
        { name: 'name', label: 'Name', type: 'text', is_label: true },
        { name: 'num', label: 'Num', type: 'number' },
      ],
    }));
    await db.execute({ kind: 'insert', table: 't_qa03_t', values: { name: 'A', num: 10 } });
    await db.execute({ kind: 'insert', table: 't_qa03_t', values: { name: 'B', num: 20 } });

    const dataHttp = createSystemLegacyDataHttp(db);
    const evalExpr = (source) => dataHttp.expressionData(new Request('https://builder.example.test/api/expression-data', {
      method: 'POST',
      headers: { cookie: `nocode_session=${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ table: 'qa03_t', source }),
    }));

    // 1) LOOKUP() -> must explain unsupported function LOOKUP + position
    const rLookup = await evalExpr('LOOKUP([name], "qa03_t", "name", "num")');
    assert.equal(rLookup.status, 400);
    const bLookup = await rLookup.json();
    assert.match(bLookup.error, /LOOKUP/);
    assert.match(bLookup.error, /ตำแหน่ง/);

    // 2) AVERAGE() -> must explain unsupported function AVERAGE + position
    const rAvg = await evalExpr('AVERAGE(qa03_t[num])');
    assert.equal(rAvg.status, 400);
    const bAvg = await rAvg.json();
    assert.match(bAvg.error, /AVERAGE/);
    assert.match(bAvg.error, /ตำแหน่ง/);

    // 3) Multi-hop Ref [a].[b].[c] -> must explain single-hop Ref limit + position
    const rHop = await evalExpr('[a].[b].[c]');
    assert.equal(rHop.status, 400);
    const bHop = await rHop.json();
    assert.match(bHop.error, /Ref|หลายช่วง|1 ชั้น/);
    assert.match(bHop.error, /ตำแหน่ง/);

    // 4) Syntax error missing ')'
    const rSyn = await evalExpr('([num] + 1');
    assert.equal(rSyn.status, 400);
    const bSyn = await rSyn.json();
    assert.match(bSyn.error, /\)/);
    assert.match(bSyn.error, /ตำแหน่ง/);

    // 5) Valid formula still evaluates cleanly
    const rOk = await evalExpr('SUM(qa03_t[num])');
    assert.equal(rOk.status, 200);
    const bOk = await rOk.json();
    assert.equal(bOk.ok, true);
    assert.equal(bOk.value, 30);
  } finally {
    await db.close();
  }
});
