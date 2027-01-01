import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { writeFile, unlink, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSAI_PRODUCTS,
  NORMAL_PRODUCTS,
  CreateReportBodySchema,
  UpdateReportBodySchema,
  ReportQuerySchema,
  HistoryQuerySchema,
  ReportReceiptsQuerySchema,
} from './reports.schema.js';
import { apiError } from '../../utils/api-error.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { AERO_MOVEMENTS_ERROR_CODES } from '../integration/aero.movements.schema.js';
import { appendLocalAeroLog } from '../integration/aero.log.service.js';
import { dayReceipts } from './receipts.service.js';
import * as query from './reports.query.service.js';
import * as command from './reports.command.service.js';
import * as lifecycle from './reports.lifecycle.service.js';
import { generateWhatsAppText } from './export.service.js';
import { salidaReportDayView } from './salida-report.service.js';
import { log as auditLog } from '../audit/audit.service.js';
import {
  findIdempotentReplay,
  IdempotencyConflictError,
  parseIdempotencyKey,
  runIdempotent,
} from '../idempotency/idempotency.service.js';

export interface ReportsRouteOptions {
  photosDir: string;
  publicBaseUrl?: string;
}

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

/**
 * The brands an iPhone hands to a browser. `heic` and its variants are HEVC stills; `mif1`/`msf1` are the generic
 * HEIF container the same encoder also writes. The two families share one header, so only the brand separates them.
 */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'] as const;
const HEIF_BRANDS = ['mif1', 'msf1'] as const;

function detectImageMime(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  // ISO base media file: `ftyp` at bytes 4..8, the brand at 8..12. Same rule the salida upload applies, duplicated
  // on purpose: the two modules share a format, not a lifecycle.
  if (data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = data.subarray(8, 12).toString('ascii');
    if ((HEIC_BRANDS as readonly string[]).includes(brand)) return 'image/heic';
    if ((HEIF_BRANDS as readonly string[]).includes(brand)) return 'image/heif';
  }
  return null;
}

/** The extension is derived from the detected type, never from the name the client sent. */
function extensionForMime(mimeType: string): string {
  if (mimeType === 'image/png') return '.png';
  if (mimeType === 'image/webp') return '.webp';
  if (mimeType === 'image/heic') return '.heic';
  if (mimeType === 'image/heif') return '.heif';
  return '.jpg';
}

/** The formats a photo upload accepts, as one sentence the operator reads when the bytes are not one of them. */
const ACCEPTED_FORMATS = 'JPEG, PNG, WebP, HEIC ou HEIF';

/**
 * Reports module — Fastify plugin.
 *
 * Registered at /api/reports in server.ts.
 * All routes require authentication via `preHandler: [fastify.authenticate]`.
 */
export async function reportsRoutes(fastify: FastifyInstance, opts: ReportsRouteOptions) {
  const { photosDir, publicBaseUrl } = opts;
  // ---- Reference Data (read-only lookups for the builder UI) ----

  fastify.get(
    '/categories',
    { preHandler: [fastify.authenticate] },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      const categories = query.getCategories(fastify.db);
      return reply.send({ categories });
    }
  );

  // ---- Product offers ----

  // The lists a client puts in front of an operator, served from here so a second client does not have
  // to duplicate the SPA's constants and drift from them.
  //
  // Not a constraint on what a report may store: the server accepts any product name, and the suite
  // asserts exactly that with names belonging to no list. This endpoint is the offer, and a report's
  // `selectedProducts` stays an array of strings for that reason.
  fastify.get(
    '/products',
    { preHandler: [fastify.authenticate] },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      return reply.send({ assai: ASSAI_PRODUCTS, normal: NORMAL_PRODUCTS });
    }
  );

  // ---- Incoming supplies ----

  /**
   * GET /api/reports/receipts?date=YYYY-MM-DD
   *
   * The day's incoming supplies, derived from the ERP mirror. It lives here rather than in the SPA so the
   * screen and the WhatsApp export read the same classification: an entry that is not a massa the plant
   * produces. Any signed-in operator reads it, because the mirror is a copy of what the company recorded.
   */
  fastify.get(
    '/receipts',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = ReportReceiptsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send(apiError('Data inválida: use AAAA-MM-DD', 'INVALID_DATE_FORMAT'));
      }

      const day = dayReceipts(fastify.db, parsed.data.date ?? getSaoPauloDateString());
      if (!day.migrated) {
        return reply
          .status(503)
          .send(
            apiError(
              'A tabela espelho do ERP não existe: rode as migrações',
              AERO_MOVEMENTS_ERROR_CODES.NOT_MIGRATED,
            ),
          );
      }

      return reply.send(day);
    }
  );

  /**
   * GET /api/reports/day/salidas?date=YYYY-MM-DD
   *
   * A day of salidas grouped by operator. Any authenticated role can read it.
   */
  fastify.get(
    '/day/salidas',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parsed = ReportReceiptsQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.status(400).send(apiError('Data inválida: use AAAA-MM-DD', 'INVALID_DATE_FORMAT'));
      }

      const day = salidaReportDayView(fastify.db, parsed.data.date ?? getSaoPauloDateString());
      return reply.send(day);
    },
  );

  // ---- Report CRUD ----

  fastify.post(
    '/',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = CreateReportBodySchema.safeParse(request.body);

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      const userId = request.user!.sub;
      const idempotencyKey = parseIdempotencyKey(request.headers);
      if (!idempotencyKey.ok) {
        return reply.status(400).send(apiError(
          'Envie a chave de idempotência (Idempotency-Key, UUID) e reutilize a mesma ao tentar de novo.',
          idempotencyKey.code,
        ));
      }
      try {
        // Replay antes de crear: el mismo reporte reintentado con la misma clave
        // devuelve el guardado, no un «ya existe un reporte para este turno».
        const replay = findIdempotentReplay<{ report: { id: number; turno: string; report_date: string; items: unknown[] } }>(
          fastify.db,
          { userId, action: 'reports.create', key: idempotencyKey.key, payload: parse.data },
        );
        if (replay) return reply.status(replay.status).send(replay.body);

        const notes = await command.prepareReportNotes(parse.data);
        const outcome = runIdempotent(fastify.db, {
          userId,
          action: 'reports.create',
          key: idempotencyKey.key,
          payload: parse.data,
          status: 201,
          create: () => ({ report: command.insertReport(fastify.db, userId, parse.data, notes) }),
        });
        if (outcome.replayed) return reply.status(outcome.status).send(outcome.body);
        const report = outcome.body.report;

        // Audit: report created
        auditLog(fastify.db, {
          userId,
          action: 'create',
          entityType: 'report',
          entityId: report.id,
          ipAddress: request.ip,
          details: { turno: report.turno },
        });

        // The report is stored, so this line records what the plant kept. A failure here is a warning and never
        // a 500: the operator would read the error as "the report was not created" and file it twice.
        try {
          appendLocalAeroLog({
            event: 'report_create',
            user: request.user!.username,
            role: request.user!.role,
            destinationUrl: 'local://reports',
            payload: {
              reportId: report.id,
              reportDate: report.report_date,
              turno: report.turno,
              itemCount: report.items.length,
            },
            note: 'local=reports · action=create',
          });
        } catch (error) {
          request.log.warn(`Failed to append the report_create audit line: ${String(error)}`);
        }

        return reply.status(outcome.status).send(outcome.body);
      } catch (err: any) {
        if (err instanceof IdempotencyConflictError) {
          return reply.status(409).send(apiError(
            'Esta chave de idempotência já foi usada com outro relatório. Gere uma nova chave para uma nova intenção.',
            'idempotency.conflict',
          ));
        }
        const langHeader = request.headers['accept-language'] || 'pt-BR';
        const isEs = String(langHeader).toLowerCase().startsWith('es');

        let errMsg = err.message;
        if (errMsg === 'reportAlreadyExists') {
          errMsg = isEs
            ? 'Ya existe un reporte para este turno hoy.'
            : 'Já existe um relatório para este turno hoje.';
        }
        const refusalBody: Record<string, unknown> = { error: errMsg, message: errMsg };
        if (typeof err.existingReportId === 'number') refusalBody.existingReportId = err.existingReportId;
        return reply.status(err.statusCode || 400).send(refusalBody);
      }
    }
  );

  fastify.get(
    '/',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = ReportQuerySchema.safeParse(request.query);

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid query params',
          details: parse.error.flatten(),
        });
      }

      const reports = query.listReports(fastify.db, parse.data);
      return reply.send({ reports });
    }
  );


  fastify.get(
    '/history',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = HistoryQuerySchema.safeParse(request.query);
      if (!parse.success) {
        return reply.status(400).send({ error: 'Invalid query params', details: parse.error.flatten() });
      }
      const result = lifecycle.listReportHistory(fastify.db, parse.data, request.user!);
      return reply.send(result);
    }
  );

  fastify.patch(
    '/:id/deactivate',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.user!.role !== 'Administrador') return reply.status(403).send({ error: 'Insufficient permissions' });
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);
      if (isNaN(reportId)) return reply.status(400).send({ error: 'Invalid report ID' });
      if (!lifecycle.deactivateReport(fastify.db, reportId)) return reply.status(404).send({ error: 'Report not found' });
      auditLog(fastify.db, { userId: request.user!.sub, action: 'deactivate', entityType: 'report', entityId: reportId, ipAddress: request.ip });
      return reply.send({ success: true });
    }
  );

  fastify.patch(
    '/:id/activate',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (request.user!.role !== 'Administrador') return reply.status(403).send({ error: 'Insufficient permissions' });
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);
      if (isNaN(reportId)) return reply.status(400).send({ error: 'Invalid report ID' });
      const activated = lifecycle.activateReport(fastify.db, reportId);
      if (activated === 'not-found') return reply.status(404).send({ error: 'Report not found' });
      if (activated === 'duplicate-active') {
        return reply.status(400).send({ error: 'Já existe um relatório ativo para este turno neste dia.' });
      }
      auditLog(fastify.db, { userId: request.user!.sub, action: 'activate', entityType: 'report', entityId: reportId, ipAddress: request.ip });
      return reply.send({ success: true });
    }
  );

  fastify.delete(
    '/:id',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);
      if (isNaN(reportId)) return reply.status(400).send({ error: 'Invalid report ID' });
      // Erasing is not a role, it is a row: the administrator erases any report of today, an operator
      // erases only the one they wrote, and no one erases a day the calendar has closed. The same
      // projection the card drew from decides the route, so the button and the answer cannot disagree.
      const permissions = lifecycle.getReportPermissions(fastify.db, reportId, request.user!);
      if (!permissions) return reply.status(404).send({ error: 'Report not found' });
      if (!permissions.canDelete) {
        return reply.status(403).send({ error: 'Insufficient permissions', code: 'REPORT_DELETE_FORBIDDEN' });
      }
      const photos = lifecycle.deleteReportTransactionally(fastify.db, reportId);
      if (!photos) return reply.status(404).send({ error: 'Report not found' });
      auditLog(fastify.db, { userId: request.user!.sub, action: 'delete', entityType: 'report', entityId: reportId, ipAddress: request.ip });
      for (const photo of photos) {
        const filePath = join(photosDir, photo.file_path);
        try { if (existsSync(filePath)) await unlink(filePath); } catch { fastify.log.warn(`Failed to delete photo file: ${filePath}`); }
      }
      return reply.status(204).send();
    }
  );

  fastify.get(
    '/:id',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);

      if (isNaN(reportId)) {
        return reply.status(400).send({ error: 'Invalid report ID' });
      }

      const report = query.getReport(fastify.db, reportId, request.user!);

      if (!report) {
        return reply.status(404).send({ error: 'Report not found' });
      }

      return reply.send({ report });
    }
  );

  fastify.patch(
    '/:id',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);

      if (isNaN(reportId)) {
        return reply.status(400).send({ error: 'Invalid report ID' });
      }

      const parse = UpdateReportBodySchema.safeParse(request.body);

      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid input',
          details: parse.error.flatten(),
        });
      }

      const result = await command.updateReport(fastify.db, reportId, parse.data, request.user!);

      if ('error' in result) {
        return reply.status(result.status).send({ error: result.error });
      }

      // Audit: report updated
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'update',
        entityType: 'report',
        entityId: reportId,
        ipAddress: request.ip,
      });

      return reply.send({ report: result });
    }
  );

  fastify.get(
    '/:id/export',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);

      if (isNaN(reportId)) {
        return reply.status(400).send({ error: 'Invalid report ID' });
      }

      const reportExists = fastify.db
        .prepare('SELECT 1 FROM reports WHERE id = ?')
        .get(reportId);
      if (!reportExists) {
        return reply.status(404).send({ error: 'Report not found' });
      }

      // `?captions=1`: el cliente va a compartir las fotos con el texto como pie, así que el cuerpo no lleva la
      // lista de enlaces. Sin esto WhatsApp arma una vista previa del dominio y la imagen queda suelta.
      const query = request.query as { captions?: string } | undefined;
      const omitPhotoLinks = query?.captions === '1';

      const expectedCount = fastify.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM report_tasks rt
           JOIN report_categories rc ON rt.category_id = rc.id
           WHERE rc.category_type = 'temperature'
             AND rc.is_active = 1
             AND rt.is_active = 1`
        )
        .get() as { count: number };

      const tempCount = fastify.db
        .prepare('SELECT COUNT(*) AS count FROM report_temperatures WHERE report_id = ?')
        .get(reportId) as { count: number } | undefined;

      if (!tempCount || tempCount.count < expectedCount.count) {
        return reply.status(400).send({ error: 'Falta colocar as temperaturas no relatório.' });
      }

      const text = generateWhatsAppText(fastify.db, reportId, publicBaseUrl, { omitPhotoLinks });

      if (text === null) {
        return reply.status(404).send({ error: 'Report not found' });
      }

      return reply.send({ text });
    }
  );

  // ---- Turno detection helper (exposed for frontend) ----

  fastify.get(
    '/turno',
    { preHandler: [fastify.authenticate] },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      return reply.send({ turno: query.detectTurno() });
    }
  );

  // ---- Photo Management ----


  // Serve a public photo file by token for WhatsApp links
  fastify.get(
    '/photos/public/:token',
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { token } = request.params as { token: string };
      if (!token || token.length < 16) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      const photo = lifecycle.getPhotoByPublicToken(fastify.db, token);
      if (!photo) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      const filePath = join(photosDir, photo.file_path);
      if (!existsSync(filePath)) {
        return reply.status(404).send({ error: 'Photo file not found on disk' });
      }

      try {
        const data = await readFile(filePath);
        return reply
          .header('Content-Type', photo.mime_type)
          .header('Cache-Control', 'private, no-store')
          .send(data);
      } catch {
        return reply.status(500).send({ error: 'Failed to read photo file' });
      }
    }
  );

  // Serve a photo file
  fastify.get(
    '/photos/:photoId',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { photoId } = request.params as { photoId: string };
      const id = parseInt(photoId, 10);

      if (isNaN(id)) {
        return reply.status(400).send({ error: 'Invalid photo ID' });
      }

      const photo = lifecycle.getPhotoById(fastify.db, id);

      if (!photo) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      const filePath = join(photosDir, photo.file_path);

      if (!existsSync(filePath)) {
        return reply.status(404).send({ error: 'Photo file not found on disk' });
      }

      try {
        const data = await readFile(filePath);
        return reply
          .header('Content-Type', photo.mime_type)
          .header('Cache-Control', 'private, no-store')
          .send(data);
      } catch {
        return reply.status(500).send({ error: 'Failed to read photo file' });
      }
    }
  );

  // Delete a photo
  fastify.delete(
    '/photos/:photoId',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { photoId } = request.params as { photoId: string };
      const id = parseInt(photoId, 10);

      if (isNaN(id)) {
        return reply.status(400).send({ error: 'Invalid photo ID' });
      }

      const photo = lifecycle.getPhotoById(fastify.db, id);

      if (!photo) {
        return reply.status(404).send({ error: 'Photo not found' });
      }

      // La evidencia es del turno: cualquier cuenta con sesión sube la foto de un reporte de hoy. El día del
      // registro es el único límite -- el pasado se leyó y se firmó -- y la edición del formulario conserva su
      // propia ventana de propiedad.
      if (!lifecycle.canManageReportPhotosToday(fastify.db, photo.report_id)) {
        return reply.status(409).send({ error: 'Registro de outro dia: fotos só podem ser alteradas no dia do registro.' });
      }

      const filePath = join(photosDir, photo.file_path);

      // Remove from DB first, then delete file (best-effort file cleanup)
      const deletedPhoto = lifecycle.deletePhoto(fastify.db, id, request.user!);
      if (deletedPhoto && 'error' in deletedPhoto) {
        return reply.status(deletedPhoto.status).send({ error: deletedPhoto.error });
      }

      // Audit: photo deleted
      if (deletedPhoto) {
        auditLog(fastify.db, {
          userId: request.user!.sub,
          action: 'delete',
          entityType: 'photo',
          entityId: id,
          ipAddress: request.ip,
          details: { reportId: deletedPhoto.report_id, fileName: deletedPhoto.file_path },
        });
      }

      try {
        if (existsSync(filePath)) {
          await unlink(filePath);
        }
      } catch {
        fastify.log.warn(`Failed to delete photo file: ${filePath}`);
      }

      return reply.send({ success: true });
    }
  );

  // Upload a photo to a report
  fastify.post(
    '/:id/photos',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);

      if (isNaN(reportId)) {
        return reply.status(400).send({ error: 'Invalid report ID' });
      }

      // Check report exists
      const report = query.getReport(fastify.db, reportId, request.user!);
      if (!report) {
        return reply.status(404).send({ error: 'Report not found' });
      }

      // La evidencia es del turno: cualquier cuenta con sesión sube la foto de un reporte de hoy. El día del
      // registro es el único límite -- el pasado se leyó y se firmó -- y la edición del formulario conserva su
      // propia ventana de propiedad.
      if (!lifecycle.canManageReportPhotosToday(fastify.db, reportId)) {
        return reply.status(409).send({ error: 'Registro de outro dia: fotos só podem ser alteradas no dia do registro.' });
      }

      const idempotencyKey = parseIdempotencyKey(request.headers);
      if (!idempotencyKey.ok) {
        return reply.status(400).send(apiError(
          'Envie a chave de idempotência (Idempotency-Key, UUID) e reutilize a mesma ao tentar de novo.',
          idempotencyKey.code,
        ));
      }

      // Parse multipart file
      let data: Buffer | undefined;
      let mimeType: string | undefined;
      let fileTooLarge = false;

      try {
        const file = await request.file();

        if (!file) {
          return reply.status(400).send({ error: 'No file uploaded' });
        }

        const chunks: Buffer[] = [];
        for await (const chunk of file.file) {
          chunks.push(chunk);
        }
        fileTooLarge = Boolean((file.file as any).truncated);
        data = Buffer.concat(chunks);
        mimeType = file.mimetype;
      } catch (err: any) {
        // @fastify/multipart throws when file exceeds size limit
        if (err?.code === 'FST_REQ_FILE_TOO_LARGE' || err?.statusCode === 413) {
          return reply.status(413).send({ error: 'File too large. Maximum size is 5MB.' });
        }
        fastify.log.error(err);
        return reply.status(400).send({ error: 'Failed to process uploaded file' });
      }

      if (fileTooLarge) {
        return reply.status(413).send({ error: 'Arquivo muito grande. O tamanho máximo é 5MB.' });
      }

      if (!data || data.length === 0) {
        return reply.status(400).send({ error: 'Empty file' });
      }

      // Validate MIME declaration and magic bytes. Browser MIME alone is not trusted.
      if (!mimeType || !ALLOWED_MIME_TYPES.includes(mimeType as any)) {
        return reply.status(415).send({ error: `Formato inválido. Envie apenas imagens ${ACCEPTED_FORMATS}.` });
      }

      if (data.length > MAX_PHOTO_SIZE) {
        return reply.status(413).send({ error: 'Arquivo muito grande. O tamanho máximo é 5MB.' });
      }

      const detectedMimeType = detectImageMime(data);
      if (!detectedMimeType || detectedMimeType !== mimeType) {
        return reply
          .status(415)
          .send({ error: `Arquivo inválido. O conteúdo não corresponde a uma imagem ${ACCEPTED_FORMATS}.` });
      }

      const photoPayload = {
        reportId,
        mimeType: detectedMimeType,
        sha256: createHash('sha256').update(data).digest('hex'),
      };
      try {
        const replay = findIdempotentReplay<{ photo: unknown }>(fastify.db, {
          userId: request.user!.sub,
          action: 'reports.photo.create',
          key: idempotencyKey.key,
          payload: photoPayload,
        });
        if (replay) return reply.status(replay.status).send(replay.body);
      } catch (err) {
        if (err instanceof IdempotencyConflictError) {
          return reply.status(409).send(apiError(
            'Esta chave de idempotência já foi usada com outra foto. Gere uma nova chave para uma nova intenção.',
            'idempotency.conflict',
          ));
        }
        throw err;
      }

      if (lifecycle.countPhotosByReport(fastify.db, reportId) >= lifecycle.MAX_REPORT_PHOTOS) {
        return reply.status(409).send({ error: 'Limite de 5 fotos por relatório atingido.' });
      }

      // Generate unique filename with extension strictly mapped from detected mimeType to prevent path traversal
      const ext = extensionForMime(detectedMimeType);
      const storedName = `${randomUUID()}${ext}`;

      // Write to disk
      try {
        await writeFile(join(photosDir, storedName), data);
      } catch (err) {
        fastify.log.error(err);
        return reply.status(500).send({ error: 'Failed to save file' });
      }

      // Store metadata in DB, en la misma transacción que la respuesta idempotente.
      let photo: lifecycle.ReportPhoto;
      try {
        const outcome = runIdempotent(fastify.db, {
          userId: request.user!.sub,
          action: 'reports.photo.create',
          key: idempotencyKey.key,
          payload: photoPayload,
          status: 201,
          create: () => ({
            photo: lifecycle.savePhoto(fastify.db, reportId, storedName, data!.length, mimeType!, request.user!),
          }),
        });
        if (outcome.replayed) {
          try {
            const writtenPath = join(photosDir, storedName);
            if (existsSync(writtenPath)) await unlink(writtenPath);
          } catch {
            fastify.log.warn(`Failed to delete duplicate report photo: ${storedName}`);
          }
          return reply.status(outcome.status).send(outcome.body);
        }
        photo = outcome.body.photo;
      } catch (err: any) {
        if (err instanceof IdempotencyConflictError) {
          try {
            const writtenPath = join(photosDir, storedName);
            if (existsSync(writtenPath)) await unlink(writtenPath);
          } catch {
            fastify.log.warn(`Failed to delete orphan photo file: ${storedName}`);
          }
          return reply.status(409).send(apiError(
            'Esta chave de idempotência já foi usada com outra foto. Gere uma nova chave para uma nova intenção.',
            'idempotency.conflict',
          ));
        }
        try {
          const writtenPath = join(photosDir, storedName);
          if (existsSync(writtenPath)) await unlink(writtenPath);
        } catch {
          fastify.log.warn(`Failed to delete orphan photo file: ${storedName}`);
        }
        if (err?.status) return reply.status(err.status).send({ error: err.message });
        throw err;
      }

      // Audit: photo uploaded
      auditLog(fastify.db, {
        userId: request.user!.sub,
        action: 'upload',
        entityType: 'photo',
        entityId: photo.id,
        ipAddress: request.ip,
        details: { reportId, fileName: storedName, fileSize: data.length },
      });

      // Same rule as the report itself: the photo row exists by now, and the line only records it.
      try {
        appendLocalAeroLog({
          event: 'report_photo',
          user: request.user!.username,
          role: request.user!.role,
          destinationUrl: 'local://reports',
          payload: {
            reportId,
            photoId: photo.id,
            fileSize: photo.file_size,
            mimeType: photo.mime_type,
          },
          note: 'local=reports · action=photo',
        });
      } catch (error) {
        request.log.warn(`Failed to append the report_photo audit line: ${String(error)}`);
      }

      return reply.status(201).send({ photo });
    }
  );

  // List photos for a report
  fastify.get(
    '/:id/photos',
    { preHandler: [fastify.authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { id } = request.params as { id: string };
      const reportId = parseInt(id, 10);

      if (isNaN(reportId)) {
        return reply.status(400).send({ error: 'Invalid report ID' });
      }

      // Check report exists
      const report = query.getReport(fastify.db, reportId, request.user!);
      if (!report) {
        return reply.status(404).send({ error: 'Report not found' });
      }

      const photos = lifecycle.getPhotosByReport(fastify.db, reportId, publicBaseUrl);
      return reply.send({ photos });
    }
  );
}
