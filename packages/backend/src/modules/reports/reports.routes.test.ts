import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';

import { buildTemperatureReadings, buildTestApp } from '../../test-helper.js';
import { getSaoPauloDateString } from '../../utils/date.js';

/**
 * Helper: login as admin and return the JWT token.
 */
async function loginAs(app: FastifyInstance, username: string, password: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username, password },
  });
  return JSON.parse(res.body).token;
}

describe('Reports Routes', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let token: string;
  let workerToken: string;
  let workerUserId: number;
  let adminUserId: number;

  before(async () => {
    const result = await buildTestApp();
    app = result.app;
    db = result.db;
    // photosDir is available as result.photosDir for file-path assertions
    token = await loginAs(app, result.fixtures.admin.username, result.fixtures.admin.password);
    workerToken = await loginAs(app, result.fixtures.worker.username, result.fixtures.worker.password);
    workerUserId = result.fixtures.worker.id;
    adminUserId = result.fixtures.admin.id;
  });

  after(async () => {
    await app.close();
    db.close();
  });

  beforeEach(() => {
    if (db) {
      db.prepare('UPDATE reports SET is_active = 0').run();
    }
  });

  // ---- Authentication ----

  it('unauthenticated requests return 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      payload: { turno: 'tarde' },
    });
    assert.strictEqual(res.statusCode, 401);
  });

  it('unauthenticated mutation requests return 401 for report update, deactivate, and delete', async () => {
    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/reports/1',
      payload: { notes: 'Unauthenticated edit' },
    });
    assert.strictEqual(patchRes.statusCode, 401);

    const deactivateRes = await app.inject({
      method: 'PATCH',
      url: '/api/reports/1/deactivate',
    });
    assert.strictEqual(deactivateRes.statusCode, 401);

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/reports/1',
    });
    assert.strictEqual(deleteRes.statusCode, 401);
  });

  // ---- Reference Data ----

  it('GET /categories returns categories with tasks', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/categories',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.categories), 'categories should be an array');
    assert.ok(body.categories.length >= 3, 'should have at least 3 categories');

    const first = body.categories[0];
    assert.ok(first.tasks.length > 0, 'category should have tasks');
    assert.strictEqual(typeof first.name_pt, 'string');
    assert.strictEqual(typeof first.name_es, 'string');
  });

  it('GET /categories exposes each temperature task reading count', async () => {
    const categoryId = db.prepare(
      "INSERT INTO report_categories (name_pt, name_es, category_type, sort_order) VALUES ('Temperatura configurada', 'Temperatura configurada', 'temperature', 999)"
    ).run().lastInsertRowid;
    const taskId = db.prepare(
      "INSERT INTO report_tasks (category_id, name_pt, name_es, temperature_readings) VALUES (?, 'Câmara configurada', 'Cámara configurada', 3)"
    ).run(categoryId).lastInsertRowid;

    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/categories',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    const category = body.categories.find((item: { id: number }) => item.id === Number(categoryId));
    const task = category.tasks.find((item: { id: number }) => item.id === Number(taskId));
    assert.strictEqual(task.temperature_readings, 3);
    db.prepare('DELETE FROM report_tasks WHERE id = ?').run(taskId);
    db.prepare('DELETE FROM report_categories WHERE id = ?').run(categoryId);
  });



  // ---- Turno Detection ----

  it('GET /turno returns auto-detected shift', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/turno',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(
      body.turno === 'tarde' || body.turno === 'noite',
      `turno should be tarde or noite, got: ${body.turno}`
    );
  });

  // ---- Create Report ----

  it('POST / creates report and returns 201', async () => {
    const payload = {
      turno: 'tarde',
      notes: 'Test report notes',
      items: [
        { taskId: 1, checked: true },   // Pátio organizado
        { taskId: 2, checked: false },  // Câmaras limpas
        { taskId: 4, checked: true },
      ],
      temperatures: buildTemperatureReadings(db),
    };

    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });

    assert.strictEqual(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.ok(body.report, 'report should be present');
    assert.strictEqual(body.report.turno, 'tarde');
    assert.strictEqual(body.report.notes, 'Test report notes');
    assert.ok(body.report.id, 'report should have an id');
    assert.ok(body.report.report_date, 'report should have a date');
    assert.ok(body.report.created_at, 'report should have created_at');

    // Verify items
    assert.strictEqual(body.report.items.length, 3);
    const patioItem = body.report.items.find((i: any) => i.task_id === 1);
    assert.ok(patioItem, 'should have Pátio organizado item');
    assert.strictEqual(patioItem.checked, true);

    const camarasItem = body.report.items.find((i: any) => i.task_id === 2);
    assert.ok(camarasItem);
    assert.strictEqual(camarasItem.checked, false);

    // Verify temperatures
    assert.deepStrictEqual(
      body.report.temperatures.map(({ location, readingIndex, value }: any) => ({ location, readingIndex, value })),
      buildTemperatureReadings(db)
    );
  });

  it('POST / translates Spanish notes to Portuguese before saving', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error('network unavailable'))) as typeof fetch;
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/reports',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          turno: 'tarde',
          notes: 'Todo bien',
          temperatures: buildTemperatureReadings(db),
        },
      });

      assert.strictEqual(res.statusCode, 201);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.report.notes, 'Tudo bem');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('POST / auto-detects turno when not provided', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        notes: 'Auto-detect turno test',
        temperatures: buildTemperatureReadings(db),
      },
    });

    assert.strictEqual(res.statusCode, 201);
    const body = JSON.parse(res.body);
    assert.ok(
      body.report.turno === 'tarde' || body.report.turno === 'noite',
      'turno should be auto-detected'
    );
  });

  it('POST / rejects report creation without temperatures with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'No temperatures',
        temperatures: [],
      },
    });

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.ok(body.message.toLowerCase().includes('temperatura') || body.message.toLowerCase().includes('temperature'));
  });

  it('PATCH /:id rejects report update with empty temperatures with 400', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Has temperature',
        temperatures: buildTemperatureReadings(db),
      },
    });
    const reportId = JSON.parse(createRes.body).report.id;

    const res = await app.inject({
      method: 'PATCH',
      url: `/api/reports/${reportId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        temperatures: [],
      },
    });

    assert.strictEqual(res.statusCode, 400);
  });

  it('POST / validates body and returns 400 on bad input', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'manha', // invalid
      },
    });

    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'Invalid input');
  });

  // ---- List Reports ----

  it('GET / lists reports with date filter', async () => {
    // Create a few reports first
    await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Report A',
        temperatures: buildTemperatureReadings(db),
      },
    });

    await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'noite',
        notes: 'Report B',
        temperatures: buildTemperatureReadings(db),
      },
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/reports?period=today',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.reports), 'reports should be an array');
    assert.ok(body.reports.length >= 2, 'should have at least 2 reports');

    const first = body.reports[0];
    assert.strictEqual(typeof first.id, 'number');
    assert.strictEqual(typeof first.turno, 'string');
    assert.ok(first.user, 'report should have user info');
    assert.strictEqual(typeof first.user.display_name, 'string');
  });

  it('GET / supports yesterday period filter', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports?period=yesterday',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(Array.isArray(body.reports));
    // Reports created today won't appear in yesterday filter
    assert.strictEqual(body.reports.length, 0);
  });

  // ---- Get Single Report ----

  it('GET /:id returns report detail', async () => {
    // Create a report first
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        items: [{ taskId: 1, checked: true }],
        temperatures: buildTemperatureReadings(db),
      },
    });
    const reportId = JSON.parse(createRes.body).report.id;

    const res = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.report.id, reportId);
    assert.ok(body.report.items.length > 0);
  });


  it('preserves selectedProducts for check_assai and check_normal create, reopen, and update', async () => {
    db.prepare(`
      INSERT INTO report_categories (id, name_pt, name_es, category_type, sort_order, is_active)
      VALUES (701, 'Montagem Assaí', 'Montaje Assaí', 'check_assai', 701, 1),
             (702, 'Montagem Normal', 'Montaje Normal', 'check_normal', 702, 1)
    `).run();
    db.prepare(`
      INSERT INTO report_tasks (id, category_id, name_pt, name_es, is_active)
      VALUES (1701, 701, 'Produtos Assaí', 'Productos Assaí', 1),
             (1702, 702, 'Produtos Normal', 'Productos Normal', 1)
    `).run();

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        items: [
          { taskId: 1701, checked: true, selectedProducts: ['Nhoque Kg', 'Disgo 500g'] },
          { taskId: 1702, checked: true, selectedProducts: ['Nhoque 400g', 'Quadrada'] },
        ],
        temperatures: buildTemperatureReadings(db),
      },
    });

    assert.strictEqual(createRes.statusCode, 201);
    const reportId = JSON.parse(createRes.body).report.id;

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(detailRes.statusCode, 200);
    const detail = JSON.parse(detailRes.body).report;
    assert.deepStrictEqual(
      detail.items.find((item: any) => item.task_id === 1701).selectedProducts,
      ['Nhoque Kg', 'Disgo 500g']
    );
    assert.deepStrictEqual(
      detail.items.find((item: any) => item.task_id === 1702).selectedProducts,
      ['Nhoque 400g', 'Quadrada']
    );

    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/reports/${reportId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        items: [
          { taskId: 1701, checked: true, selectedProducts: ['Rolo kg'] },
          { taskId: 1702, checked: true, selectedProducts: ['Nhoque Kg'] },
        ],
      },
    });

    assert.strictEqual(updateRes.statusCode, 200);
    const updated = JSON.parse(updateRes.body).report;
    assert.deepStrictEqual(
      updated.items.find((item: any) => item.task_id === 1701).selectedProducts,
      ['Rolo kg']
    );
    assert.deepStrictEqual(
      updated.items.find((item: any) => item.task_id === 1702).selectedProducts,
      ['Nhoque Kg']
    );
  });

  it('GET /:id returns 404 for non-existent report', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/99999',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 404);
  });

  // ---- Update Report ----

  it('PATCH /:id updates report fields', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Original note',
        temperatures: buildTemperatureReadings(db),
      },
    });
    const reportId = JSON.parse(createRes.body).report.id;

    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/reports/${reportId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        notes: 'Updated note',
        items: [{ taskId: 1, checked: true }, { taskId: 4, checked: true }],
      },
    });

    assert.strictEqual(updateRes.statusCode, 200);
    const body = JSON.parse(updateRes.body);
    assert.strictEqual(body.report.notes, 'Updated note');
    assert.strictEqual(body.report.items.length, 2);
  });

  it('PATCH /:id translates Spanish notes to Portuguese before saving', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Tudo em ordem',
        temperatures: buildTemperatureReadings(db),
      },
    });
    const reportId = JSON.parse(createRes.body).report.id;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error('network unavailable'))) as typeof fetch;
    try {
      const updateRes = await app.inject({
        method: 'PATCH',
        url: `/api/reports/${reportId}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { notes: 'Todo bien' },
      });

      assert.strictEqual(updateRes.statusCode, 200);
      const body = JSON.parse(updateRes.body);
      assert.strictEqual(body.report.notes, 'Tudo bem');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  // ---- Edit Window ----

  it('PATCH /:id blocks edit for old reports (403)', async () => {
    // Two days back, not two hours: under the day-based window a report from this morning is still
    // editable, so a two-hour-old report no longer proves anything about this rule.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (999, 1, 'tarde', '2020-01-01', 'Old report', datetime('now', '-2 days'))`
    ).run();

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/reports/999',
      headers: { authorization: `Bearer ${token}` },
      payload: { notes: 'Should be blocked' },
    });

    assert.strictEqual(
      res.statusCode,
      403,
      `Expected 403 for old report, got ${res.statusCode}`
    );
    const body = JSON.parse(res.body);
    assert.ok(
      body.error.includes('somente leitura'),
      'Error should mention edit window'
    );
  });

  it('PATCH /:id allows editing a report created earlier the same day', async () => {
    // The point of the day-based window, asserted positively: five hours old is outside the loading
    // window and inside the reports one, so this is the case D6 changed.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (998, 1, 'tarde', '2020-01-01', 'Same-day report', datetime('now', '-5 hours'))`
    ).run();

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/reports/998',
      headers: { authorization: `Bearer ${token}` },
      payload: { notes: 'Should be allowed' },
    });

    assert.strictEqual(
      res.statusCode,
      200,
      `Expected 200 for a report from earlier today, got ${res.statusCode}: ${res.body}`
    );
  });

  it('PATCH /:id allows editing a report created the previous day', async () => {
    // Inserted directly, like the block above: this is about the window, not about report creation.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (995, 1, 'tarde', '2020-01-01', 'Yesterday report', datetime('now', '-1 day'))`
    ).run();

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/reports/995',
      headers: { authorization: `Bearer ${token}` },
      payload: { notes: 'Edited the next day' },
    });

    assert.strictEqual(
      res.statusCode,
      200,
      `Expected 200 for a previous-day report, got ${res.statusCode}: ${res.body}`
    );
  });

  it('PATCH /:id allows admin to edit a worker report of today, and refuses foreign worker with 403', async () => {
    const today = getSaoPauloDateString();
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (994, ?, 'tarde', ?, 'Worker report today', datetime('now'))`
    ).run(workerUserId, today);

    // Admin can edit worker's report of today
    const adminRes = await app.inject({
      method: 'PATCH',
      url: '/api/reports/994',
      headers: { authorization: `Bearer ${token}` },
      payload: { notes: 'Admin edited worker report' },
    });
    assert.strictEqual(adminRes.statusCode, 200);

    // Foreign worker (simulated by setting report owner to admin) cannot edit
    db.prepare('UPDATE reports SET user_id = ? WHERE id = 994').run(adminUserId);
    const foreignRes = await app.inject({
      method: 'PATCH',
      url: '/api/reports/994',
      headers: { authorization: `Bearer ${workerToken}` },
      payload: { notes: 'Foreign worker edit' },
    });
    assert.strictEqual(foreignRes.statusCode, 403);
  });

  // ---- Export ----

  it('GET /:id/export generates WhatsApp text in Portuguese', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Tudo em ordem.',
        items: [
          { taskId: 1, checked: true },
          { taskId: 2, checked: false },
        ],
        temperatures: buildTemperatureReadings(db),
      },
    });
    const reportId = JSON.parse(createRes.body).report.id;

    const res = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}/export`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.text, 'text should be present');
    assert.ok(typeof body.text === 'string');
    assert.ok(body.text.length > 50, 'export text should be substantial');

    // Verify Portuguese content
    assert.ok(body.text.includes('TARDE') || body.text.includes('NOITE'), 'should include turno header');
    const taskName = (db.prepare('SELECT name_pt FROM report_tasks WHERE id = 1').get() as { name_pt: string }).name_pt;
    assert.ok(body.text.includes(taskName), 'should include task name in Portuguese');
    assert.ok(body.text.includes('Tudo em ordem'), 'should include notes');

    // Verify emoji headers
    assert.ok(
      body.text.includes('🌅') || body.text.includes('🌙'),
      'should include turno emoji'
    );
  });

  it('GET /:id/export always includes the massas section, and no flag can remove it', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno: 'tarde',
        notes: 'Relatório com massas.',
        items: [
          { taskId: 1, checked: true },
        ],
        temperatures: buildTemperatureReadings(db),
      },
    });
    const report = JSON.parse(createRes.body).report;
    const reportId = report.id;
    const reportDate = report.report_date;

    // Three boxes of CASEIRA the ERP recorded for this day.
    db.prepare(`
      INSERT INTO aero_movements
        (movement_date, ent_lan, product_code, product_desc, quantity, entry_date, operator_name, movement_type, synced_at)
      VALUES (?, 9111, '001045', 'MASSA CASEIRA', 30, ?, 'WILKIN', 'E', '2026-10-21T12:00:00.000Z')
    `).run(reportDate, reportDate);

    const res = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}/export`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.text.includes('🍝 *LANÇAMENTO DE MASSAS*'), 'the section is not optional');
    assert.ok(body.text.includes('CASEIRA: 30 un'));
    assert.ok(!body.text.includes('MASSA '), 'the exported section strips the MASSA prefix');
    assert.ok(!body.text.includes('Total de Massas'));
    assert.ok(!body.text.includes('cx'));

    // The retired flag used to hide it; now it is ignored instead of honoured.
    const legacy = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}/export?includeMassas=false`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(legacy.statusCode, 200);
    assert.ok(JSON.parse(legacy.body).text.includes('🍝 *LANÇAMENTO DE MASSAS*'));
  });

  it('GET /:id/export returns 404 for missing report', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/99999/export',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 404);
  });

  it('GET /:id/export/txt is not provided', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/1/export/txt',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 404);
  });

  // ---- Photo Management ----

  const fakeJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
  ]);

  /**
   * An iPhone still in its container form: `ftyp` at bytes 4..8 and the brand at bytes 8..12.
   *
   * A HEIC and a HEIF differ only in the brand, and neither can be told apart from a JPEG without the bytes.
   */
  function isoBmffStill(brand: string): Buffer {
    return Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftyp', 'ascii'),
      Buffer.from(brand, 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('mif1heic', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
    ]);
  }

  const fakeHeic = isoBmffStill('heic');
  const fakePng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
  ]);
  const fakeWebp = Buffer.concat([
    Buffer.from('RIFF', 'ascii'),
    Buffer.from([0x24, 0x00, 0x00, 0x00]),
    Buffer.from('WEBPVP8 ', 'ascii'),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);

  function multipartBody(
    fieldname: string,
    filename: string,
    mimeType: string,
    data: Buffer
  ): { body: Buffer; boundary: string } {
    const boundary = `----FormBoundary${randomUUID()}`;
    const CRLF = '\r\n';
    const parts: Buffer[] = [];

    parts.push(Buffer.from(`--${boundary}${CRLF}`));
    parts.push(Buffer.from(`Content-Disposition: form-data; name="${fieldname}"; filename="${filename}"${CRLF}`));
    parts.push(Buffer.from(`Content-Type: ${mimeType}${CRLF}${CRLF}`));
    parts.push(data);
    parts.push(Buffer.from(`${CRLF}--${boundary}--${CRLF}`));

    return { body: Buffer.concat(parts), boundary };
  }

  async function createTestReport(turno: 'tarde' | 'noite' = 'tarde'): Promise<number> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        turno,
        notes: 'Photo test report',
        temperatures: buildTemperatureReadings(db),
      },
    });
    return JSON.parse(res.body).report.id;
  }

  it('POST /:id/photos uploads a valid JPEG and returns 201', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'test-photo.jpg', 'image/jpeg', fakeJpeg);

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 201);
    const result = JSON.parse(res.body);
    assert.ok(result.photo, 'photo should be present');
    assert.strictEqual(result.photo.report_id, reportId);
    assert.strictEqual(result.photo.mime_type, 'image/jpeg');
    assert.ok(result.photo.file_size > 0, 'file_size should be > 0');
    assert.ok(result.photo.file_path, 'file_path should be set');
    assert.ok(result.photo.file_path.endsWith('.jpg'), 'file_path should end with .jpg');
    assert.ok(result.photo.id, 'photo should have an id');
    assert.ok(result.photo.url.includes(`/api/reports/photos/${result.photo.id}`));
    assert.ok(result.photo.publicUrl.includes('/p/'));
  });

  it('POST /:id/photos rejects upload > 5MB with 413', async () => {
    const reportId = await createTestReport();
    // Create a 6MB fake PNG (well over the 5MB limit)
    const bigFile = Buffer.alloc(6 * 1024 * 1024, 0x41);
    // Put PNG header so it passes MIME sniffing check
    bigFile[0] = 0x89;
    bigFile[1] = 0x50; // P
    bigFile[2] = 0x4e; // N
    bigFile[3] = 0x47; // G
    const { body, boundary } = multipartBody('file', 'large.png', 'image/png', bigFile);

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 413, `Expected 413, got ${res.statusCode}: ${JSON.parse(res.body).error}`);
    const result = JSON.parse(res.body);
    assert.ok(result.error.toLowerCase().includes('large') || result.error.toLowerCase().includes('5mb') || result.error.toLowerCase().includes('too large'),
      `Error should mention file size, got: ${result.error}`);
  });

  it('POST /:id/photos rejects non-image MIME type with 415', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'doc.pdf', 'application/pdf', Buffer.from('PDF content'));

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 415);
    const result = JSON.parse(res.body);
    assert.ok(result.error.toLowerCase().includes('image'),
      `Error should mention image type, got: ${result.error}`);
  });

  it('POST /:id/photos rejects MIME and magic-byte mismatch with 415', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'fake.png', 'image/png', fakeJpeg);

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 415);
  });

  /** Upload one photo and hand back the injected response, so the cases below state only the bytes. */
  async function uploadPhoto(reportId: number, filename: string, mimeType: string, data: Buffer) {
    const { body, boundary } = multipartBody('file', filename, mimeType, data);
    return app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
  }

  /**
   * A report the admin owns, for a case that needs several in one test.
   *
   * `POST /api/reports` allows one active report per date and turno — the plant's rule, now also a
   * unique partial index — so a case that uploads ten photos to ten different reports cannot build
   * them through the route; these are inactive history rows for the same day.
   */
  function insertReportForPhotos(): number {
    return Number(
      db
        .prepare(`INSERT INTO reports (user_id, turno, report_date, notes, is_active) VALUES (?, 'tarde', ?, 'Photo case', 0)`)
        .run(adminUserId, getSaoPauloDateString()).lastInsertRowid,
    );
  }

  // Revision 12 widened `report_photos.mime_type` for exactly this: an iPhone camera hands the browser a HEIC, and
  // answering it with "invalid format" sends the operator away to convert a photo the server can already read.
  it('POST /:id/photos accepts an iPhone HEIC, stores it as itself and serves it back as image/heic', async () => {
    const reportId = await createTestReport();
    const res = await uploadPhoto(reportId, 'iphone.HEIC', 'image/heic', fakeHeic);

    assert.strictEqual(res.statusCode, 201, res.body);
    const photo = JSON.parse(res.body).photo;
    assert.strictEqual(photo.mime_type, 'image/heic');
    assert.ok(photo.file_path.endsWith('.heic'), `file_path should end with .heic, got ${photo.file_path}`);
    assert.strictEqual(photo.file_size, fakeHeic.length);

    // The stored type is what the response serves: the bytes come back unchanged, declared as HEIC.
    const served = await app.inject({
      method: 'GET',
      url: `/api/reports/photos/${photo.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(served.statusCode, 200);
    assert.ok(
      String(served.headers['content-type']).includes('image/heic'),
      `Content-Type should be image/heic, got ${served.headers['content-type']}`,
    );
    assert.deepStrictEqual(served.rawPayload, fakeHeic);
  });

  it('POST /:id/photos accepts a HEIF, stores it as itself and serves it back as image/heif', async () => {
    const reportId = await createTestReport();
    const heif = isoBmffStill('mif1');
    const res = await uploadPhoto(reportId, 'iphone.heif', 'image/heif', heif);

    assert.strictEqual(res.statusCode, 201, res.body);
    const photo = JSON.parse(res.body).photo;
    assert.strictEqual(photo.mime_type, 'image/heif');
    assert.ok(photo.file_path.endsWith('.heif'), `file_path should end with .heif, got ${photo.file_path}`);

    const served = await app.inject({
      method: 'GET',
      url: `/api/reports/photos/${photo.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(served.statusCode, 200);
    assert.ok(String(served.headers['content-type']).includes('image/heif'));
    assert.deepStrictEqual(served.rawPayload, heif);
  });

  it('POST /:id/photos accepts every brand of the two families the detector names', async () => {
    // The brand is the only thing separating the members of each family, so each one is uploaded on its own report:
    // a detector that recognised `heic` and guessed the rest would pass a single-brand case.
    const cases: ReadonlyArray<{ brand: string; mime: string; ext: string }> = [
      { brand: 'heic', mime: 'image/heic', ext: '.heic' },
      { brand: 'heix', mime: 'image/heic', ext: '.heic' },
      { brand: 'hevc', mime: 'image/heic', ext: '.heic' },
      { brand: 'hevx', mime: 'image/heic', ext: '.heic' },
      { brand: 'heim', mime: 'image/heic', ext: '.heic' },
      { brand: 'heis', mime: 'image/heic', ext: '.heic' },
      { brand: 'hevm', mime: 'image/heic', ext: '.heic' },
      { brand: 'hevs', mime: 'image/heic', ext: '.heic' },
      { brand: 'mif1', mime: 'image/heif', ext: '.heif' },
      { brand: 'msf1', mime: 'image/heif', ext: '.heif' },
    ];

    for (const testCase of cases) {
      const reportId = insertReportForPhotos();
      const res = await uploadPhoto(reportId, `still.${testCase.ext}`, testCase.mime, isoBmffStill(testCase.brand));

      assert.strictEqual(res.statusCode, 201, `${testCase.brand}: ${res.body}`);
      const photo = JSON.parse(res.body).photo;
      assert.strictEqual(photo.mime_type, testCase.mime, testCase.brand);
      assert.ok(photo.file_path.endsWith(testCase.ext), `${testCase.brand} should store ${testCase.ext}`);
    }
  });

  it('POST /:id/photos keeps JPEG, PNG and WebP working unchanged', async () => {
    const cases = [
      { name: 'photo.jpg', mime: 'image/jpeg', data: fakeJpeg, ext: '.jpg' },
      { name: 'photo.png', mime: 'image/png', data: fakePng, ext: '.png' },
      { name: 'photo.webp', mime: 'image/webp', data: fakeWebp, ext: '.webp' },
    ];

    for (const testCase of cases) {
      const reportId = insertReportForPhotos();
      const res = await uploadPhoto(reportId, testCase.name, testCase.mime, testCase.data);

      assert.strictEqual(res.statusCode, 201, `${testCase.mime}: ${res.body}`);
      const photo = JSON.parse(res.body).photo;
      assert.strictEqual(photo.mime_type, testCase.mime);
      assert.ok(photo.file_path.endsWith(testCase.ext), `${testCase.mime} should store ${testCase.ext}`);
    }
  });

  it('POST /:id/photos rejects a declared HEIC whose bytes are not ISO-BMFF with 415', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'fake.heic', 'image/heic', Buffer.from('not a heic at all'));

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 415, res.body);
  });

  it('POST /:id/photos rejects a HEIC declared as `image/jpeg` with 415', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'mislabelled.heic', 'image/jpeg', fakeHeic);

    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 415, res.body);
  });

  it('POST /:id/photos rejects the sixth photo with 409', async () => {
    const reportId = await createTestReport();

    for (let i = 0; i < 5; i += 1) {
      const { body, boundary } = multipartBody('file', `photo-${i}.jpg`, 'image/jpeg', fakeJpeg);
      const upload = await app.inject({
        method: 'POST',
        url: `/api/reports/${reportId}/photos`,
        headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: body,
      });
      assert.strictEqual(upload.statusCode, 201);
    }

    const { body, boundary } = multipartBody('file', 'photo-6.jpg', 'image/jpeg', fakeJpeg);
    const res = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 409);
  });

  it('POST /:id/photos refuses a photo on a report of another day (409)', async () => {
    // Two days back, not two hours: see the note on the PATCH block above.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (996, 1, 'tarde', '2020-01-01', 'Old report for photo test', datetime('now', '-2 days'))`
    ).run();

    const { body, boundary } = multipartBody('file', 'test.jpg', 'image/jpeg', fakeJpeg);

    const res = await app.inject({
      method: 'POST',
      url: '/api/reports/996/photos',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    assert.strictEqual(res.statusCode, 409);
    const result = JSON.parse(res.body);
    assert.ok(result.error.includes('outro dia'), `Expected the day rule, got: ${result.error}`);
    const count = db.prepare('SELECT COUNT(*) AS total FROM report_photos WHERE report_id = 996').get() as {
      total: number;
    };
    assert.strictEqual(count.total, 0);
  });

  it('GET /:id/photos returns photos for a report', async () => {
    const reportId = await createTestReport();

    // Upload two photos
    const { body: b1, boundary: bd1 } = multipartBody('file', 'a.jpg', 'image/jpeg', fakeJpeg);
    await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${bd1}`,
      },
      payload: b1,
    });

    const { body: b2, boundary: bd2 } = multipartBody('file', 'b.jpg', 'image/jpeg', fakeJpeg);
    await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${bd2}`,
      },
      payload: b2,
    });

    const res = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}/photos`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const result = JSON.parse(res.body);
    assert.ok(Array.isArray(result.photos), 'photos should be an array');
    assert.strictEqual(result.photos.length, 2, 'should have 2 photos');
    assert.strictEqual(result.photos[0].report_id, reportId);
    // Both have same source data (fakeJpeg), so both may detect as image/jpeg
    const mimeTypes = new Set(result.photos.map((p: any) => p.mime_type));
    assert.ok(mimeTypes.size >= 1, 'should have at least one distinct mime type');
  });

  it('GET /photos/:photoId serves photo file with correct content-type', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'serve-test.jpg', 'image/jpeg', fakeJpeg);

    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    const photoId = JSON.parse(uploadRes.body).photo.id;

    const res = await app.inject({
      method: 'GET',
      url: `/api/reports/photos/${photoId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const ct = res.headers['content-type'];
    assert.ok(ct, 'Content-Type should be present');
    assert.ok(ct.includes('image/jpeg'), `Content-Type should be image/jpeg, got: ${ct}`);
    assert.deepStrictEqual(res.rawPayload, fakeJpeg);
  });

  it('GET /photos/public/:token serves photo without authentication', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'public-test.jpg', 'image/jpeg', fakeJpeg);

    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    const photo = JSON.parse(uploadRes.body).photo;
    const tokenPart = photo.publicUrl.split('/').pop();

    const res = await app.inject({ method: 'GET', url: `/p/${tokenPart}` });

    assert.strictEqual(res.statusCode, 200);
    assert.ok(String(res.headers['content-type']).includes('image/jpeg'));
    assert.deepStrictEqual(res.rawPayload, fakeJpeg);
  });

  it('GET /photos/:photoId returns 404 for non-existent photo', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/photos/99999',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 404);
  });

  it('GET /photos/:photoId requires authentication (401)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/reports/photos/1',
    });

    assert.strictEqual(res.statusCode, 401);
  });

  it('DELETE /photos/:photoId removes a photo and returns success', async () => {
    const reportId = await createTestReport();
    const { body, boundary } = multipartBody('file', 'delete-me.jpg', 'image/jpeg', fakeJpeg);

    const uploadRes = await app.inject({
      method: 'POST',
      url: `/api/reports/${reportId}/photos`,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });

    const photoId = JSON.parse(uploadRes.body).photo.id;

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/reports/photos/${photoId}`,
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const result = JSON.parse(res.body);
    assert.strictEqual(result.success, true);

    // Verify it's gone from DB
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/reports/${reportId}/photos`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.strictEqual(JSON.parse(listRes.body).photos.length, 0);
  });

  it('DELETE /photos/:photoId refuses to delete on a report of another day (409)', async () => {
    // Two days back, not two hours: see the note on the PATCH block above.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at)
       VALUES (997, 1, 'tarde', '2020-01-01', 'Old report', datetime('now', '-2 days'))`
    ).run();
    db.prepare(
      `INSERT INTO report_photos (id, report_id, file_path, file_size, mime_type)
       VALUES (997, 997, 'old-photo.jpg', 1000, 'image/jpeg')`
    ).run();

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/reports/photos/997',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(res.statusCode, 409);
    const result = JSON.parse(res.body);
    assert.ok(result.error.includes('outro dia'), `Expected the day rule, got: ${result.error}`);
    const still = db.prepare('SELECT COUNT(*) AS total FROM report_photos WHERE id = 997').get() as {
      total: number;
    };
    assert.strictEqual(still.total, 1);
  });

  it('GET /history filters reports and returns server permission flags', async () => {
    db.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9101, 1, 'tarde', '2026-06-18', 'History A', datetime('now', '-30 minutes'))`).run();
    db.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9102, 2, 'noite', '2026-06-17', 'History B', datetime('now', '-2 hours'))`).run();

    const res = await app.inject({ method: 'GET', url: '/api/reports/history?date=2026-06-18&pageSize=30', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.ok(body.items.some((item: any) => item.id === 9101));
    assert.ok(!body.items.some((item: any) => item.id === 9102));
    const item = body.items.find((entry: any) => entry.id === 9101);
    assert.strictEqual(item.canEdit, true);
    assert.strictEqual(item.canDeactivate, true);
    // The row is dated 2026-06-18, which is a past day: its erase is closed even for the administrator
    // reading this list. The erasable case lives in the spec below, on today's date.
    assert.strictEqual(item.canDelete, false);
  });

  it('GET /history closes erase on a report whose day is already past', async () => {
    const today = getSaoPauloDateString();
    const yesterday = getSaoPauloDateString(new Date(Date.now() - 24 * 60 * 60 * 1000));
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9803, 1, 'tarde', ?, 'Old', datetime('now', '-1 day'))`
    ).run(yesterday);

    const res = await app.inject({ method: 'GET', url: `/api/reports/history?date=${yesterday}`, headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(res.statusCode, 200);
    const item = JSON.parse(res.body).items.find((entry: any) => entry.id === 9803);
    assert.strictEqual(item.canDelete, false, 'no role erases a day the calendar closed');
    assert.strictEqual(item.canDeactivate, true, 'retiring stays available on a past day');
    assert.strictEqual(item.canActivate, false);

    // And the day after it is still erasable, so the rule is the date and not a blanket refusal.
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9804, 1, 'noite', ?, 'Today', datetime('now'))`
    ).run(today);
    const todayRes = await app.inject({ method: 'GET', url: `/api/reports/history?date=${today}`, headers: { authorization: `Bearer ${token}` } });
    const todayItem = JSON.parse(todayRes.body).items.find((entry: any) => entry.id === 9804);
    assert.strictEqual(todayItem.canDelete, true);
  });

  it('DELETE /:id lets a worker erase their own report of today', async () => {
    const today = getSaoPauloDateString();
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9811, ?, 'tarde', ?, 'Mine', datetime('now'))`
    ).run(workerUserId, today);

    const res = await app.inject({ method: 'DELETE', url: '/api/reports/9811', headers: { authorization: `Bearer ${workerToken}` } });
    assert.strictEqual(res.statusCode, 204, res.body);
    const gone = db.prepare('SELECT id FROM reports WHERE id = 9811').get();
    assert.strictEqual(gone, undefined);
  });

  it('DELETE /:id refuses a report another operator wrote, and one from a past day', async () => {
    const today = getSaoPauloDateString();
    const yesterday = getSaoPauloDateString(new Date(Date.now() - 24 * 60 * 60 * 1000));
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9812, 1, 'tarde', ?, 'Not mine', datetime('now'))`
    ).run(today);
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9813, ?, 'noite', ?, 'Mine but old', datetime('now'))`
    ).run(workerUserId, yesterday);

    const foreign = await app.inject({ method: 'DELETE', url: '/api/reports/9812', headers: { authorization: `Bearer ${workerToken}` } });
    assert.strictEqual(foreign.statusCode, 403, foreign.body);
    // The code is the contract the client reads: the phone and the web translate `REPORT_DELETE_FORBIDDEN`
    // into the sentence that says why nothing was erased, so a 403 without it is a refusal nobody can name.
    assert.strictEqual(foreign.json().code, 'REPORT_DELETE_FORBIDDEN', foreign.body);
    assert.ok(db.prepare('SELECT id FROM reports WHERE id = 9812').get(), 'a refused erase keeps the report');

    const past = await app.inject({ method: 'DELETE', url: '/api/reports/9813', headers: { authorization: `Bearer ${workerToken}` } });
    assert.strictEqual(past.statusCode, 403, past.body);
    assert.ok(db.prepare('SELECT id FROM reports WHERE id = 9813').get(), 'no role erases a past day, not even its author');

    // And the administrator loses the past day too, while keeping today.
    const adminPast = await app.inject({ method: 'DELETE', url: '/api/reports/9813', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(adminPast.statusCode, 403, adminPast.body);
    const adminToday = await app.inject({ method: 'DELETE', url: '/api/reports/9812', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(adminToday.statusCode, 204, adminToday.body);
  });

  it('GET /history paginates more than 30 reports and combines month/user filters', async () => {
    // History rows: pagination is about volume, and only one report per
    // day/turno may be active now.
    const insert = db.prepare(`
      INSERT INTO reports (id, user_id, turno, report_date, notes, created_at, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 0)
    `);

    for (let i = 0; i < 35; i += 1) {
      insert.run(30000 + i, 1, i % 2 === 0 ? 'tarde' : 'noite', '2026-04-15', `April Wilkin ${i}`, `2026-04-15 08:${String(i).padStart(2, '0')}:00`);
    }
    for (let i = 0; i < 5; i += 1) {
      insert.run(30100 + i, 2, 'tarde', '2026-04-15', `April Other ${i}`, `2026-04-15 09:${String(i).padStart(2, '0')}:00`);
      insert.run(30200 + i, 1, 'tarde', '2026-05-15', `May Wilkin ${i}`, `2026-05-15 09:${String(i).padStart(2, '0')}:00`);
    }

    const firstPage = await app.inject({
      method: 'GET',
      url: '/api/reports/history?month=2026-04&userId=1&page=1&pageSize=30',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(firstPage.statusCode, 200);
    const pageOne = JSON.parse(firstPage.body);
    assert.strictEqual(pageOne.pagination.total, 35);
    assert.strictEqual(pageOne.pagination.totalPages, 2);
    assert.strictEqual(pageOne.items.length, 30);
    assert.ok(pageOne.items.every((item: any) => item.user.id === 1));
    assert.ok(pageOne.items.every((item: any) => item.report_date.startsWith('2026-04')));
    assert.ok(!pageOne.items.some((item: any) => item.id >= 30100 && item.id < 30200), 'other users should be excluded');
    assert.ok(!pageOne.items.some((item: any) => item.id >= 30200 && item.id < 30300), 'other months should be excluded');

    const secondPage = await app.inject({
      method: 'GET',
      url: '/api/reports/history?month=2026-04&userId=1&page=2&pageSize=30',
      headers: { authorization: `Bearer ${token}` },
    });

    assert.strictEqual(secondPage.statusCode, 200);
    const pageTwo = JSON.parse(secondPage.body);
    assert.strictEqual(pageTwo.items.length, 5);
    assert.deepStrictEqual(pageTwo.items.map((item: any) => item.id), [30004, 30003, 30002, 30001, 30000]);
  });

  it('admin deactivate and delete report history records transactionally', async () => {
    // Dated today on purpose: the case below pins that a past day is refused, and this one is about the
    // delete being transactional -- items and photos leave with the row, not before it.
    db.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes) VALUES (9103, 1, 'tarde', ?, 'Delete me')`).run(getSaoPauloDateString());
    db.prepare(`INSERT INTO report_items (report_id, task_id, checked) VALUES (9103, 1, 1)`).run();
    db.prepare(`INSERT INTO report_photos (id, report_id, file_path, file_size, mime_type) VALUES (9103, 9103, 'x.jpg', 10, 'image/jpeg')`).run();

    const deactivated = await app.inject({ method: 'PATCH', url: '/api/reports/9103/deactivate', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(deactivated.statusCode, 200);
    assert.strictEqual((db.prepare('SELECT is_active FROM reports WHERE id = 9103').get() as any).is_active, 0);

    const deleted = await app.inject({ method: 'DELETE', url: '/api/reports/9103', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(deleted.statusCode, 204);
    assert.strictEqual((db.prepare('SELECT COUNT(*) AS count FROM reports WHERE id = 9103').get() as any).count, 0);
    assert.strictEqual((db.prepare('SELECT COUNT(*) AS count FROM report_items WHERE report_id = 9103').get() as any).count, 0);
    assert.strictEqual((db.prepare('SELECT COUNT(*) AS count FROM report_photos WHERE report_id = 9103').get() as any).count, 0);
  });

  it('reactivates a deactivated report and audits it', async () => {
    db.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, is_active) VALUES (9105, 1, 'tarde', '2026-06-18', 'Reactivate me', 0)`).run();
    db.prepare(`INSERT INTO report_items (report_id, task_id, checked) VALUES (9105, 1, 1)`).run();

    const reactivated = await app.inject({ method: 'PATCH', url: '/api/reports/9105/activate', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(reactivated.statusCode, 200, reactivated.body);
    assert.deepStrictEqual(JSON.parse(reactivated.body), { success: true });
    assert.strictEqual((db.prepare('SELECT is_active FROM reports WHERE id = 9105').get() as any).is_active, 1);

    const audit = db.prepare("SELECT entity_id FROM audit_logs WHERE action = 'activate' AND entity_type = 'report' ORDER BY id DESC").get() as any;
    assert.strictEqual(audit.entity_id, 9105);

    const missing = await app.inject({ method: 'PATCH', url: '/api/reports/99999/activate', headers: { authorization: `Bearer ${token}` } });
    assert.strictEqual(missing.statusCode, 404);
  });

  it('worker is denied (403) from report reactivation', async () => {
    db.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, is_active) VALUES (9106, ?, 'tarde', '2026-06-18', 'Worker cannot reactivate', 0)`).run(workerUserId);

    const denied = await app.inject({ method: 'PATCH', url: '/api/reports/9106/activate', headers: { authorization: `Bearer ${workerToken}` } });
    assert.strictEqual(denied.statusCode, 403);
    assert.strictEqual((db.prepare('SELECT is_active FROM reports WHERE id = 9106').get() as any).is_active, 0);

    db.prepare('DELETE FROM reports WHERE id = 9106').run();
  });

  it('worker is denied (403) from report deactivate and delete', async () => {
    db.prepare(
      `INSERT INTO reports (id, user_id, turno, report_date, notes, is_active) VALUES (9104, ?, 'tarde', '2026-06-18', 'Worker cannot deactivate or delete', 1)`
    ).run(workerUserId);
    db.prepare(`INSERT INTO report_items (report_id, task_id, checked) VALUES (9104, 1, 1)`).run();

    const deactivateRes = await app.inject({
      method: 'PATCH',
      url: '/api/reports/9104/deactivate',
      headers: { authorization: `Bearer ${workerToken}` },
    });
    assert.strictEqual(deactivateRes.statusCode, 403);
    assert.strictEqual((db.prepare('SELECT is_active FROM reports WHERE id = 9104').get() as any).is_active, 1);

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/reports/9104',
      headers: { authorization: `Bearer ${workerToken}` },
    });
    assert.strictEqual(deleteRes.statusCode, 403);
    assert.strictEqual((db.prepare('SELECT COUNT(*) AS count FROM reports WHERE id = 9104').get() as any).count, 1, 'report must not be deleted');
    assert.strictEqual((db.prepare('SELECT COUNT(*) AS count FROM report_items WHERE report_id = 9104').get() as any).count, 1, 'report items must not be deleted');

    // Clean up
    db.prepare('DELETE FROM report_items WHERE report_id = 9104').run();
    db.prepare('DELETE FROM reports WHERE id = 9104').run();
  });


  it('cleanupExpiredPhotos deletes expired photo rows and files', async () => {
    const { cleanupExpiredPhotos } = await import('./reports.lifecycle.service.js');
    const { writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const result = await buildTestApp();
    const localApp = result.app;
    const localDb = result.db;
    try {
      const filePath = join(result.photosDir, 'expired.jpg');
      writeFileSync(filePath, fakeJpeg);
      localDb.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9701, 1, 'tarde', '2026-01-01', 'Expired photo report', datetime('now', '-31 days'))`).run();
      localDb.prepare(`INSERT INTO report_photos (id, report_id, file_path, file_size, mime_type, public_token, created_at) VALUES (9701, 9701, 'expired.jpg', ?, 'image/jpeg', 'expired-token', datetime('now', '-31 days'))`).run(fakeJpeg.length);

      const cleanup = cleanupExpiredPhotos(localDb, result.photosDir, 30);

      assert.strictEqual(cleanup.deleted, 1);
      assert.strictEqual((localDb.prepare('SELECT COUNT(*) AS count FROM report_photos WHERE id = 9701').get() as any).count, 0);
      assert.strictEqual(existsSync(filePath), false);
    } finally {
      await localApp.close();
      localDb.close();
    }
  });


  it('cleanupExpiredPhotos ages an ISO timestamp as the instant it is', async () => {
    // The column holds both SQLite's space-separated value and full ISO instants; comparing them as text gave the
    // ISO one an extra day of life, because 'T' sorts after ' '. The window is a time, so it is parsed as one.
    const { cleanupExpiredPhotos } = await import('./reports.lifecycle.service.js');
    const { writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const result = await buildTestApp();
    const localApp = result.app;
    const localDb = result.db;
    try {
      const filePath = join(result.photosDir, 'iso-expired.jpg');
      writeFileSync(filePath, fakeJpeg);
      // A row on the cutoff's calendar day but earlier in the day is the case the text comparison got wrong:
      // 'T' sorts after ' ' in the tenth column, so the row survived a run that should have evicted it.
      const cutoffInstant = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const iso = `${cutoffInstant.toISOString().slice(0, 10)}T00:00:00.000Z`;
      localDb.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9703, 1, 'tarde', '2026-01-01', 'ISO photo report', datetime('now', '-31 days'))`).run();
      localDb.prepare(`INSERT INTO report_photos (id, report_id, file_path, file_size, mime_type, public_token, created_at) VALUES (9703, 9703, 'iso-expired.jpg', ?, 'image/jpeg', 'iso-token', ?)`).run(fakeJpeg.length, iso);

      const cleanup = cleanupExpiredPhotos(localDb, result.photosDir, 30);

      assert.strictEqual(cleanup.deleted, 1);
      assert.strictEqual(existsSync(filePath), false);
    } finally {
      await localApp.close();
      localDb.close();
    }
  });

  it('cleanupExpiredPhotos keeps fresh photo rows and files', async () => {
    const { cleanupExpiredPhotos } = await import('./reports.lifecycle.service.js');
    const { writeFileSync, existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    const result = await buildTestApp();
    const localApp = result.app;
    const localDb = result.db;
    try {
      const filePath = join(result.photosDir, 'fresh.jpg');
      writeFileSync(filePath, fakeJpeg);
      localDb.prepare(`INSERT INTO reports (id, user_id, turno, report_date, notes, created_at) VALUES (9702, 1, 'tarde', '2026-01-01', 'Fresh photo report', datetime('now'))`).run();
      localDb.prepare(`INSERT INTO report_photos (id, report_id, file_path, file_size, mime_type, public_token, created_at) VALUES (9702, 9702, 'fresh.jpg', ?, 'image/jpeg', 'fresh-token', datetime('now', '-29 days'))`).run(fakeJpeg.length);

      const cleanup = cleanupExpiredPhotos(localDb, result.photosDir, 30);

      assert.strictEqual(cleanup.deleted, 0);
      assert.strictEqual(cleanup.errors, 0);
      assert.strictEqual((localDb.prepare('SELECT COUNT(*) AS count FROM report_photos WHERE id = 9702').get() as any).count, 1);
      assert.strictEqual(existsSync(filePath), true);
    } finally {
      await localApp.close();
      localDb.close();
    }
  });

  it('POST / prevents creating duplicate reports for the same turno on the same date', async () => {
    // Deactivate any existing active reports for today to avoid foreign key constraints
    db.prepare('UPDATE reports SET is_active = 0').run();

    const payload1 = {
      turno: 'tarde',
      notes: 'First report for tarde',
      temperatures: buildTemperatureReadings(db),
    };

    const payload2 = {
      turno: 'tarde',
      notes: 'Second report for tarde',
      temperatures: buildTemperatureReadings(db),
    };

    const payload3 = {
      turno: 'noite',
      notes: 'First report for noite',
      temperatures: buildTemperatureReadings(db),
    };

    const res1 = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: payload1,
    });
    assert.strictEqual(res1.statusCode, 201);

    const res2 = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}`, 'accept-language': 'es' },
      payload: payload2,
    });
    assert.strictEqual(res2.statusCode, 400);
    const body2 = JSON.parse(res2.body);
    assert.strictEqual(body2.error, 'Ya existe un reporte para este turno hoy.');
    assert.strictEqual(body2.existingReportId, JSON.parse(res1.body).report.id);

    const res2Pt = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}`, 'accept-language': 'pt-BR' },
      payload: payload2,
    });
    assert.strictEqual(res2Pt.statusCode, 400);
    const body2Pt = JSON.parse(res2Pt.body);
    assert.strictEqual(body2Pt.error, 'Já existe um relatório para este turno hoje.');

    const res3 = await app.inject({
      method: 'POST',
      url: '/api/reports',
      headers: { authorization: `Bearer ${token}` },
      payload: payload3,
    });
    assert.strictEqual(res3.statusCode, 201);
  });

  /**
   * The local audit trail of the reports module.
   *
   * The module already writes `audit_logs` for every change it makes. This is the other file: the plant's
   * operator reads `aero-integration.log` to answer "what happened today" without a database client, and a
   * report that only lives in `audit_logs` is invisible from there.
   */
  describe('the local audit line', () => {
    interface LocalLine {
      event: string;
      user: string;
      role: string;
      destinationUrl: string;
      phase: string | null;
      httpStatus: number | null;
      response: string | null;
      error: string | null;
      launchId: number | null;
      note: string;
      payload: Record<string, unknown>;
    }

    const logFile = () => join(logDir, 'aero-integration.log');
    const readLog = (): LocalLine[] =>
      readFileSync(logFile(), 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as LocalLine);

    let logDir: string;

    beforeEach(() => {
      logDir = mkdtempSync(join(tmpdir(), 'reports-audit-'));
      process.env.AERO_LOG_DIR = logDir;
    });

    afterEach(() => {
      delete process.env.AERO_LOG_DIR;
      rmSync(logDir, { recursive: true, force: true });
    });

    it('records report_create with the report it stored and no credentials', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/reports',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          turno: 'tarde',
          notes: 'Local audit line',
          temperatures: buildTemperatureReadings(db),
        },
      });
      assert.strictEqual(res.statusCode, 201, res.body);
      const { report } = JSON.parse(res.body) as {
        report: { id: number; report_date: string; turno: string; items: unknown[] };
      };

      const lines = readLog();
      assert.strictEqual(lines.length, 1);
      const [line] = lines;
      assert.strictEqual(line.event, 'report_create');
      assert.strictEqual(line.destinationUrl, 'local://reports');
      assert.strictEqual(line.note, 'local=reports · action=create');
      // A local write is not an attempt at anybody, so it has no phase and no status.
      assert.strictEqual(line.phase, null);
      assert.strictEqual(line.httpStatus, null);
      assert.strictEqual(line.response, null);
      assert.strictEqual(line.error, null);
      assert.strictEqual(line.launchId, null);
      assert.ok(line.user.length > 0, 'the line names the user who filed the report');
      assert.ok(line.role.length > 0, 'the line names the role of that user');

      assert.strictEqual(line.payload.reportId, report.id);
      assert.strictEqual(line.payload.reportDate, report.report_date);
      assert.strictEqual(line.payload.turno, report.turno);
      assert.strictEqual(line.payload.itemCount, report.items.length);

      const text = JSON.stringify(line).toLowerCase();
      for (const forbidden of ['authorization', 'password', 'senha', 'credential', 'basic ']) {
        assert.strictEqual(text.includes(forbidden), false, `the line carries ${forbidden}`);
      }
    });

    it('records report_photo with the photo it stored', async () => {
      const reportId = await createTestReport();
      const { body, boundary } = multipartBody('file', 'audit.jpg', 'image/jpeg', fakeJpeg);
      const res = await app.inject({
        method: 'POST',
        url: `/api/reports/${reportId}/photos`,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: body,
      });
      assert.strictEqual(res.statusCode, 201, res.body);
      const { photo } = JSON.parse(res.body) as { photo: { id: number; file_size: number } };

      const lines = readLog().filter((line) => line.event === 'report_photo');
      assert.strictEqual(lines.length, 1);
      const [line] = lines;
      assert.strictEqual(line.destinationUrl, 'local://reports');
      assert.strictEqual(line.note, 'local=reports · action=photo');
      assert.strictEqual(line.phase, null);
      assert.strictEqual(line.payload.reportId, reportId);
      assert.strictEqual(line.payload.photoId, photo.id);
      assert.strictEqual(line.payload.fileSize, photo.file_size);
      assert.strictEqual(line.payload.mimeType, 'image/jpeg');
    });

    it('writes nothing when the report is refused', async () => {
      // A duplicate turno answers 400: no row was created, so no line may claim one was.
      const first = await createTestReport('tarde');
      assert.ok(first > 0);
      const duplicate = await app.inject({
        method: 'POST',
        url: '/api/reports',
        headers: { authorization: `Bearer ${token}` },
        payload: { turno: 'tarde', temperatures: buildTemperatureReadings(db) },
      });
      assert.strictEqual(duplicate.statusCode, 400, duplicate.body);

      const creates = readLog().filter((line) => line.event === 'report_create');
      assert.strictEqual(creates.length, 1, 'only the accepted report is in the log');
      assert.strictEqual(creates[0].payload.reportId, first);
      assert.strictEqual(existsSync(logFile()), true);
    });
  });

  describe('GET /api/reports/day/salidas', () => {
    it('answers 401 without authentication', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/reports/day/salidas?date=2026-11-14',
      });
      assert.strictEqual(res.statusCode, 401);
    });

    it('rejects an invalid date with 400', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/reports/day/salidas?date=invalid-date',
        headers: { authorization: `Bearer ${workerToken}` },
      });
      assert.strictEqual(res.statusCode, 400);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.code, 'INVALID_DATE_FORMAT');
    });

    it('answers the day of salidas grouped by operator for any authenticated role', async () => {
      // Seed a salida movement
      db.prepare(`
        INSERT INTO salida_movements (id, movement_date, user_id, created_at)
        VALUES (801, '2026-11-14', ?, '2026-11-14 10:00:00')
      `).run(workerUserId);
      db.prepare(`
        INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
        VALUES (801, '1357', 'EMBALAG. DISCO 200g', 'embalagens', 20, 1)
      `).run();

      const res = await app.inject({
        method: 'GET',
        url: '/api/reports/day/salidas?date=2026-11-14',
        headers: { authorization: `Bearer ${workerToken}` },
      });
      assert.strictEqual(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.date, '2026-11-14');
      assert.strictEqual(body.movementCount, 1);
      assert.strictEqual(body.totalUnits, 20);
      assert.strictEqual(body.operators.length, 1);
      const workerUsername = (db.prepare('SELECT username FROM users WHERE id = ?').get(workerUserId) as { username: string }).username;
      assert.strictEqual(body.operators[0].username, workerUsername);
      assert.strictEqual(body.operators[0].products[0].code, '1357');
      assert.strictEqual(body.operators[0].products[0].units, 20);
    });

    it('shows every operator of the day, not only the caller', async () => {
      // The block exists so the report states the day, and the day is not one person's: whoever reads it has to see
      // what every worker launched, grouped by each one.
      const adminId = 1;
      db.prepare(`
        INSERT INTO salida_movements (id, movement_date, user_id, created_at)
        VALUES (811, '2026-11-13', ?, '2026-11-13 09:00:00'), (812, '2026-11-13', ?, '2026-11-13 11:00:00')
      `).run(workerUserId, adminId);
      db.prepare(`
        INSERT INTO salida_movement_items (movement_id, product_code, product_name, block, quantity, position)
        VALUES (811, '1357', 'EMBALAG. DISCO 200g', 'embalagens', 30, 1),
               (812, '1900', 'BOBINA ROLO', 'bobinas', 5, 1)
      `).run();

      const res = await app.inject({
        method: 'GET',
        url: '/api/reports/day/salidas?date=2026-11-13',
        headers: { authorization: `Bearer ${workerToken}` },
      });
      assert.strictEqual(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.strictEqual(body.movementCount, 2);
      assert.strictEqual(body.totalUnits, 35);
      assert.strictEqual(body.operators.length, 2, 'the day belongs to every operator, not to the caller');
      const usernames = body.operators.map((operator: { username: string }) => operator.username);
      const adminUsername = (db.prepare('SELECT username FROM users WHERE id = ?').get(adminId) as { username: string })
        .username;
      assert.ok(usernames.includes(adminUsername), 'the other operator who launched appears too');
      assert.strictEqual(
        new Set(usernames).size,
        2,
        'two different operators, each once, even though the caller is one of them',
      );
    });
  });
});
