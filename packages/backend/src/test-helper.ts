import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import Database from 'better-sqlite3';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';

import { createAuthenticate } from './modules/auth/auth.middleware.js';
import { authRoutes, type AuthRoutesOptions } from './modules/auth/auth.routes.js';
import { bootstrapRoutes } from './modules/auth/bootstrap.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { reportsRoutes } from './modules/reports/reports.routes.js';
import { loadingRoutes } from './modules/loading/loading.routes.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { auditRoutes } from './modules/audit/audit.routes.js';
import { appRoutes } from './modules/app/app.routes.js';
import { aeroIntegrationRoutes } from './modules/integration/aero.routes.js';
import { notificationsRoutes } from './modules/notifications/notifications.routes.js';
import { stockRoutes } from './modules/stock/stock.routes.js';
import { massasRoutes } from './modules/massas/massas.routes.js';
import { salidaRoutes } from './modules/salida/salida.routes.js';
import { getPhotoByPublicToken } from './modules/reports/reports.lifecycle.service.js';
import { REFERENCE_DATASET, verifyReferencePrerequisites } from './db/reference-data.js';

/**
 * Build a Fastify instance backed by an in-memory SQLite database
 * with the full schema and seed data loaded.
 */
export interface TestIdentity {
  id: number;
  username: string;
  password: string;
  role: 'Administrador' | 'Trabalhador';
}

export interface TestFixtures {
  admin: TestIdentity;
  worker: TestIdentity;
  jwtSecret: string;
}

/**
 * The vault key every test uses. It is a fixed, obviously fake value that never exists outside this repository,
 * and `buildTestApp` stamps it over whatever the shell exported so a developer machine holding the production key
 * can never encrypt a fixture with it.
 */
export const TEST_VAULT_KEY = Buffer.alloc(32, 7).toString('base64');

export function buildTemperatureReadings(db: import('better-sqlite3').Database) {
  const tasks = db.prepare(
    `SELECT rt.name_pt, rt.temperature_readings
     FROM report_tasks rt
     JOIN report_categories rc ON rc.id = rt.category_id
     WHERE rc.category_type = 'temperature' AND rc.is_active = 1 AND rt.is_active = 1
     ORDER BY rt.id`
  ).all() as { name_pt: string; temperature_readings: number }[];
  assertTemperatureTasks(tasks);
  return tasks.flatMap((task) => Array.from({ length: task.temperature_readings }, (_, index) => ({
    location: task.name_pt,
    readingIndex: index + 1,
    value: -18 - index,
  })));
}

function assertTemperatureTasks(tasks: { name_pt: string }[]): asserts tasks is { name_pt: string; temperature_readings: number }[] {
  if (tasks.length === 0) throw new Error('Test fixture requires at least one active temperature task');
}

/**
 * Puts a database into the state every test starts from: the shipped schema, the seed, the fixture rows the app
 * expects and the identities the suite logs in with.
 *
 * It is a function rather than the body of `buildTestApp` because the e2e server resets between spec files: the
 * suite shares one server for the whole run, so a spec that asserts an exact count of what exists cannot inherit
 * the previous file's rows. The identities are passed in, not generated, so a reset reproduces the same logins the
 * run already handed out through `/__test_fixtures`.
 */
export async function seedTestDatabase(db: Database.Database, fixtures: TestFixtures): Promise<void> {
  const schemaPath = join(import.meta.dirname, 'db/schema.sql');
  const seedPath = join(import.meta.dirname, 'db/seed.sql');
  db.exec(readFileSync(schemaPath, 'utf-8'));
  db.exec(readFileSync(seedPath, 'utf-8'));
  verifyReferencePrerequisites(db);

  db.exec(`
    INSERT OR IGNORE INTO drivers (id, name, driver_type) VALUES (4, 'André', 'fletero');
    INSERT OR IGNORE INTO drivers (id, name, driver_type) VALUES (9005, 'Fixture Casa', 'casa');
    INSERT OR IGNORE INTO drivers (id, name, driver_type) VALUES (9006, 'Fixture Fletero', 'fletero');
    INSERT OR IGNORE INTO vehicles (id, description, license_plate) VALUES (2, 'Casa BDG', 'BDG');
  `);

  const insertUser = db.prepare(
    'INSERT INTO users (username, password_hash, display_name, role_id, is_active) VALUES (?, ?, ?, ?, 1)'
  );
  for (const identity of [fixtures.admin, fixtures.worker]) {
    const result = insertUser.run(
      identity.username,
      await bcrypt.hash(identity.password, 4),
      identity.username,
      REFERENCE_DATASET.roles.find((role) => role.name === identity.role)!.id
    );
    identity.id = Number(result.lastInsertRowid);
  }

}

export async function buildTestApp(options: Pick<AuthRoutesOptions, 'authAdmissionLimiter'> = {}): Promise<{
  app: import('fastify').FastifyInstance;
  db: import('better-sqlite3').Database;
  photosDir: string;
  fixtures: TestFixtures;
}> {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');

  // Overwrite, never default: a test run must not be able to reach a real vault key through the shell.
  process.env.AERO_VAULT_KEY = TEST_VAULT_KEY;

  const fixtures: TestFixtures = {
    admin: { id: 0, username: `admin-${randomUUID()}`, password: randomUUID(), role: 'Administrador' },
    worker: { id: 0, username: `worker-${randomUUID()}`, password: randomUUID(), role: 'Trabalhador' },
    jwtSecret: randomUUID(),
  };
  await seedTestDatabase(db, fixtures);

  const app = Fastify({ logger: false });

  // Register multipart with 5MB limit
  await app.register(multipart, {
    limits: {
      fileSize: 5 * 1024 * 1024,
    },
  });

  // Create temp directory for photo storage in tests
  const photosDir = join(tmpdir(), `trindade-test-photos-${Date.now()}`);
  mkdirSync(photosDir, { recursive: true });

  // Decorate at top level (NOT inside plugins — Fastify encapsulation prevents propagation)
  app.decorate('db', db);
  app.decorate('authenticate', createAuthenticate(fixtures.jwtSecret));

  // Register routes
  await app.register(authRoutes, {
    prefix: '/api/auth',
    jwtSecret: fixtures.jwtSecret,
    // The browser talks to this app through the Vite dev server, whose origin is what it puts in `Origin`.
    allowedOrigins: ['http://localhost:5173'],
    ...options,
  });
  await app.register(bootstrapRoutes, { prefix: '/api/auth' });
  await app.register(dashboardRoutes, { prefix: '/api/dashboard' });
  await app.register(reportsRoutes, { prefix: '/api/reports', photosDir, publicBaseUrl: 'https://example.test' });
  await app.register(loadingRoutes, { prefix: '/api/loading' });
  await app.register(adminRoutes, { prefix: '/api/admin' });
  await app.register(auditRoutes, { prefix: '/api/admin' });
  await app.register(appRoutes, { prefix: '/api/app' });
  await app.register(aeroIntegrationRoutes, { prefix: '/api/integration/aero' });
  await app.register(notificationsRoutes, { prefix: '/api/notifications' });
  // The launch screen is what the ERP mirror is read next to, so the E2E app serves it like production does.
  await app.register(massasRoutes, { prefix: '/api/massas-launch' });
  // The baixa module is served here for the same reason the launch screen is: a screen tested against a
  // server that does not mount its routes can only assert its error state.
  await app.register(salidaRoutes, { prefix: '/api/salida', photosDir, publicBaseUrl: 'https://example.test' });
  // The counting history is read from the counter's own routes: without them the E2E app answered 404 for the
  // day and for the list of counted days, and a browser test of that screen could only assert its error.
  await app.register(stockRoutes, { prefix: '/api/stock' });


// Authenticated user options for history filters
app.get('/api/users/options', { preHandler: [app.authenticate] }, async (_request, reply) => {
  const users = app.db
    .prepare('SELECT id, display_name FROM users WHERE is_active = 1 ORDER BY display_name ASC')
    .all();
  return reply.send({ users });
});

  // Shortened route for serving public report photos (e.g. for WhatsApp copy-paste links)
  app.get(
    '/p/:token',
    async (request, reply) => {
      const { token } = request.params as { token: string };
      if (!token || token.length < 8) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      const photo = getPhotoByPublicToken(app.db, token);
      if (!photo) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      const filePath = join(photosDir, photo.file_path);
      if (!existsSync(filePath)) {
        return reply.status(404).send({ error: 'Photo file not found on disk' });
      }

      const contentType = photo.mime_type || 'image/jpeg';
      reply.header('Content-Type', contentType);
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');

      const buffer = await import('node:fs/promises').then(fs => fs.readFile(filePath));
      return reply.send(buffer);
    }
  );

  app.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  // Register a test-only admin route for role guard verification
  const { requireRole } = await import('./modules/auth/auth.middleware.js');
  app.get(
    '/__test_admin_only',
    { preHandler: [app.authenticate, requireRole('Administrador')] },
    async () => 'ok'
  );

  app.get('/__test_fixtures', async () => ({
    admin: fixtures.admin,
    worker: fixtures.worker,
  }));

  // Drop every table and seed the database again, so a spec file starts from the state a single-file run sees.
  // Mounted only by this helper -- `server.ts` never imports it -- and it answers 204 instead of describing what
  // it removed. The identities are the same ones `/__test_fixtures` already handed out, so a spec's credentials
  // keep working after the reset.
  app.post('/__test_reset', async (_request, reply) => {
    db.pragma('foreign_keys = OFF');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    db.transaction(() => {
      for (const table of tables) db.prepare(`DROP TABLE IF EXISTS "${table.name}"`).run();
    })();
    db.pragma('foreign_keys = ON');
    await seedTestDatabase(db, fixtures);
    return reply.status(204).send();
  });

  await app.ready();

  // Fase 3: las creaciones críticas exigen `Idempotency-Key`. Los tests que no
  // prueban idempotencia simulan el cliente Fase 3: cada POST crítico sin clave
  // recibe un UUID nuevo, como una intención nueva. Un test que quiera probar
  // la ausencia manda la cabecera vacía (`'idempotency-key': ''`) y llega tal
  // cual; uno que pruebe replay/conflicto manda su clave explícita.
  const criticalCreate =
    /^\/api\/(massas-launch|salida|reports|loading\/schedules)(\?|$)|^\/api\/(salida|reports)\/\d+\/photos(\?|$)/;
  const originalInject = app.inject.bind(app);
  (app as { inject: unknown }).inject = (options: {
    method?: string;
    url?: string;
    headers?: Record<string, string>;
    [key: string]: unknown;
  }) => {
    if (
      typeof options === 'object' &&
      options !== null &&
      String(options.method ?? 'GET').toUpperCase() === 'POST' &&
      typeof options.url === 'string' &&
      criticalCreate.test(options.url) &&
      !(options.headers && Object.keys(options.headers).some((name) => name.toLowerCase() === 'idempotency-key'))
    ) {
      options = {
        ...options,
        headers: { ...(options.headers ?? {}), 'idempotency-key': randomUUID() },
      };
    }
    return (originalInject as (opts: unknown) => unknown)(options);
  };

  return { app, db, photosDir, fixtures };
}
