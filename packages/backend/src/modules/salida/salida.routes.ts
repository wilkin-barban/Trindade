import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { existsSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { apiError } from '../../utils/api-error.js';
import { getSaoPauloDateString } from '../../utils/date.js';
import { SALIDA_PRODUCTS, findSalidaProduct } from './salida.catalog.js';
import { CreateSalidaBodySchema, SALIDA_ERROR_CODES, SalidaErpResultBodySchema } from './salida.schema.js';
import * as service from './salida.service.js';
import { claimSalidaMovement, releaseSalidaMovement } from './salida-dispatch.service.js';
import { appendLocalAeroLog } from '../integration/aero.log.service.js';

/**
 * The salida (baixa) endpoints, mounted at /api/salida.
 *
 * Every route but the public photo belongs to any authenticated account: the beta was a delivery decision, not a
 * rule of the plant, and it is over. The guard is declared per route rather than as a plugin hook so the
 * unauthenticated photo route cannot inherit it by accident.
 *
 * The service owns the rules; this file owns the wire. A refusal carries a semantic code so the page can
 * branch on the reason instead of matching a sentence.
 */
export interface SalidaRouteOptions {
  photosDir: string;
  publicBaseUrl?: string;
}

const MAX_PHOTO_SIZE = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'] as const;

/**
 * The brands an iPhone hands to a browser. `heic` and its variants are HEVC stills; `mif1`/`msf1` are the generic
 * HEIF container the same encoder also writes. The two families are one header apart, so only the brand separates
 * them.
 */
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs'] as const;
const HEIF_BRANDS = ['mif1', 'msf1'] as const;

/**
 * Content sniffing for the formats the upload accepts.
 *
 * The declared MIME type comes from the browser and a browser can be told anything, so the bytes are what
 * decide. Duplicated from `reports.routes.ts` on purpose: the two modules share a rule, not a lifecycle, and a
 * shared private helper between them would tie the reports module to a surface it does not own.
 */
function detectImageMime(data: Buffer): string | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (
    data.length >= 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // ISO base media file: `ftyp` at bytes 4..8, the brand at 8..12.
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

const dateQuery = z.object({ date: z.string().optional() });

/** A path parameter read as the identifier it claims to be, or `null` when it is not one. */
function parseId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  return Number.isSafeInteger(id) && id > 0 && String(id) === String(raw).trim() ? id : null;
}

export async function salidaRoutes(fastify: FastifyInstance, options: SalidaRouteOptions) {
  const { photosDir, publicBaseUrl } = options;
  // Any authenticated account reaches the module; anonymity does not.
  const signedIn: preHandlerHookHandler[] = [fastify.authenticate];

  const invalidId = (reply: FastifyReply) =>
    reply.status(400).send(apiError('Identificador inválido', SALIDA_ERROR_CODES.INVALID_ID));

  // ---- Catalog ----

  /**
   * GET /catalog
   *
   * The fixed 21 products, in the plant's order. Served from here so the screen does not carry a second copy
   * of a list that is invariable: a duplicated catalogue is the one that drifts.
   */
  fastify.get('/catalog', { preHandler: signedIn }, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ products: SALIDA_PRODUCTS });
  });

  // ---- Movements ----

  /**
   * POST /
   *
   * The launch. The movement is persisted before any attempt against the ERP, which is the invariant the
   * whole module exists for: a failed WebService leaves a `Pendente` movement in the history, never a lost
   * load. The date is the plant's today and the operator is the session.
   */
  fastify.post('/', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = CreateSalidaBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(apiError('Dados inválidos: informe de 1 a 21 produtos com quantidade inteira maior que zero',
          SALIDA_ERROR_CODES.INVALID_ITEMS, parsed.error.flatten()));
    }

    const unknown = parsed.data.items.find((item) => findSalidaProduct(item.code) === undefined);
    if (unknown) {
      return reply
        .status(400)
        .send(apiError('Produto fora da lista fixa de salidas', SALIDA_ERROR_CODES.UNKNOWN_PRODUCT,
          { code: unknown.code }));
    }

    const movement = service.createSalidaMovement(fastify.db, {
      items: parsed.data.items,
      userId: request.user!.sub,
      publicBaseUrl,
    });

    // The movement is already stored, so the line records a fact. A log that cannot be written is a warning:
    // turning a saved baixa into a 500 would tell the operator to launch it again and duplicate the movement.
    try {
      appendLocalAeroLog({
        event: 'salida_create',
        user: request.user!.username,
        role: request.user!.role,
        destinationUrl: 'local://salida',
        payload: {
          movementId: movement.id,
          movementDate: movement.movement_date,
          itemCount: movement.items.length,
          totalUnits: movement.total_units,
          blocks: [...new Set(movement.items.map((item) => item.block))],
        },
        note: 'local=salida · action=create',
      });
    } catch (error) {
      request.log.warn(`Failed to append the salida_create audit line: ${String(error)}`);
    }

    return reply.status(201).send({ movement });
  });

  /**
   * GET /?date=YYYY-MM-DD
   *
   * One plant day. Without a date it answers the plant's today rather than the server's, because the server
   * may be anywhere and the day the operator means is the day in São Paulo.
   */
  fastify.get('/', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = dateQuery.safeParse(request.query);
    const raw = parsed.success ? parsed.data.date : undefined;
    if (raw !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return reply
        .status(400)
        .send(apiError('Data inválida: use AAAA-MM-DD', SALIDA_ERROR_CODES.INVALID_DATE_FORMAT));
    }

    const date = raw ?? getSaoPauloDateString();
    return reply.send({ date, movements: service.listSalidaMovements(fastify.db, { date, publicBaseUrl }) });
  });

  /** GET /erp-only?date=YYYY-MM-DD: exits the day did not consume. */
  fastify.get('/erp-only', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = dateQuery.safeParse(request.query);
    const raw = parsed.success ? parsed.data.date : undefined;
    if (raw !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return reply.status(400).send(apiError('Data inválida: use AAAA-MM-DD', SALIDA_ERROR_CODES.INVALID_DATE_FORMAT));
    }
    const date = raw ?? getSaoPauloDateString();
    return reply.send({ date, seats: service.listSalidaErpOnlySeats(fastify.db, { date }) });
  });

  /**
   * GET /history
   *
   * The days that carry launches, newest first, each with its movements. Read-only: nothing in this module
   * edits or deletes a movement, so this is the only form the past has here.
   */
  fastify.get('/history', { preHandler: signedIn }, async (_request: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ days: service.salidaHistory(fastify.db, { publicBaseUrl }) });
  });

  /**
   * POST /:id/erp-result
   *
   * Records the outcome of sending this movement to the ERP.
   *
   * The trip to the ERP is its own state, separate from whether the ERP seat has been mirrored yet.
   * Persists erp_status, erp_message, and erp_sent_at. Idempotent: relaunching overwrites with the newer verdict.
   * Only a movement of the plant's today accepts the verdict: the same `hoy` that freezes a movement's photos,
   * so a trip that comes back days later cannot rewrite a day that has already been read.
   */
  fastify.post('/:id/erp-result', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    // Reenviar escribe en la empresa a nombre de quien lanzó la baja: sólo el dueño del movimiento o un
    // administrador pueden registrar el veredicto. El asiento de otro operario se lee, no se reenvía.
    const owner = service.salidaMovementOwnerId(fastify.db, movementId);
    const isAdmin = request.user!.role === 'Administrador';
    if (!isAdmin && (owner === null || owner !== request.user!.sub)) {
      return reply
        .status(403)
        .send(
          apiError(
            'Somente quem lançou o movimento ou um administrador pode registrar o resultado do ERP.',
            SALIDA_ERROR_CODES.NOT_OWNER,
          ),
        );
    }

    const parsed = SalidaErpResultBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(
          apiError(
            'Dados inválidos: informe status válido (sent, partial, failed)',
            SALIDA_ERROR_CODES.INVALID_ERP_RESULT,
            parsed.error.flatten(),
          ),
        );
    }

    // El resultado pertenece al día de planta del movimiento, con la misma noción de «hoy» que congela sus fotos:
    // un reintento que vuelve días después escribía el desenlace en un histórico que ya se leyó y se firmó. La
    // propiedad se preguntó antes, porque un movimiento ajeno es de otro operario antes que de otro día.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(
          apiError(
            'Movimento de outro dia: o resultado do ERP só pode ser registrado hoje.',
            SALIDA_ERROR_CODES.OUTSIDE_TODAY,
          ),
        );
    }

    // El veredicto no retrocede: un documento que la empresa ya registró no vuelve a «falló» porque alguien lo
    // reintente. Ese retroceso era la puerta para borrar después un movimiento con asiento en el ERP.
    const previous = service.salidaMovementErpStatus(fastify.db, movementId);
    if (previous === 'sent' && parsed.data.status !== 'sent') {
      return reply
        .status(409)
        .send(
          apiError(
            'Este movimento já foi registrado no ERP e o resultado não pode ser alterado.',
            SALIDA_ERROR_CODES.ERP_CONFIRMED,
          ),
        );
    }

    const movement = service.recordSalidaErpResult(fastify.db, {
      movementId,
      status: parsed.data.status,
      message: parsed.data.message,
      publicBaseUrl,
    });

    if (!movement) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    return reply.status(200).send({ movement });
  });

  // ---- Dispatch claim ----

  /**
   * POST /:id/dispatch-claim
   *
   * Reclama el reenvío de esta baja al ERP para una sola cuenta.
   *
   * La escritura al ERP la hace el cliente, así que el servidor no puede impedir que el ERP reciba una petición:
   * lo que puede es no dejar que dos clientes crean a la vez que les toca. El reclamo vence solo (`DISPATCH_TTL_MS`),
   * y el llamador lo suelta cuando su viaje no escribió nada.
   *
   * Sólo el día de planta: el pasado es lectura, y un reclamo sobre ayer habilitaría la escritura que el veredicto
   * después rechaza, dejando el documento en la empresa sin registro en Trindade.
   */
  fastify.post('/:id/dispatch-claim', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const owner = service.salidaMovementOwnerId(fastify.db, movementId);
    const isAdmin = request.user!.role === 'Administrador';
    if (!isAdmin && (owner === null || owner !== request.user!.sub)) {
      return reply
        .status(403)
        .send(
          apiError(
            'Somente quem lançou o movimento ou um administrador pode reenviá-lo ao ERP.',
            SALIDA_ERROR_CODES.NOT_OWNER,
          ),
        );
    }

    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(
          apiError(
            'Movimento de outro dia: o reenvio ao ERP só vale para hoje.',
            SALIDA_ERROR_CODES.OUTSIDE_TODAY,
          ),
        );
    }

    const outcome = claimSalidaMovement(fastify.db, movementId, request.user!.sub);
    if (!outcome.claimed) {
      return reply
        .status(409)
        .send(
          apiError(
            'Esta baixa já está sendo enviada ao ERP. Aguarde a resposta antes de tentar de novo.',
            SALIDA_ERROR_CODES.DISPATCH_IN_FLIGHT,
          ),
        );
    }

    return reply.status(200).send({
      movement_id: movementId,
      claimed_at: outcome.claimedAt,
      expires_at: outcome.expiresAt,
    });
  });

  /**
   * POST /:id/dispatch-release
   *
   * Suelta el reclamo porque ese viaje no escribió nada en la empresa.
   */
  fastify.post('/:id/dispatch-release', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const owner = service.salidaMovementOwnerId(fastify.db, movementId);
    const isAdmin = request.user!.role === 'Administrador';
    if (!isAdmin && (owner === null || owner !== request.user!.sub)) {
      return reply
        .status(403)
        .send(
          apiError(
            'Somente quem lançou o movimento ou um administrador pode liberar o reenvio.',
            SALIDA_ERROR_CODES.NOT_OWNER,
          ),
        );
    }

    releaseSalidaMovement(fastify.db, movementId, request.user!.sub);
    return reply.status(200).send({ movement_id: movementId, released: true });
  });

  // ---- Photos ----

  /**
   * GET /:id/photos
   *
   * The photos of one movement. The count is what the screen needs to know whether the add button still
   * applies, so the list is the whole answer.
   */
  fastify.get('/:id/photos', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    return reply.send({ photos: service.listSalidaPhotos(fastify.db, movementId, publicBaseUrl) });
  });

  /**
   * POST /:id/photos
   *
   * One optional photo of an existing movement, uploaded after the movement exists so a launch is never held
   * back by a camera. The limit is three, and it is answered as 409 because the movement is valid and only the
   * count refuses.
   */
  fastify.post('/:id/photos', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { id: string }).id);
    if (movementId === null) return invalidId(reply);
    if (!service.salidaMovementExists(fastify.db, movementId)) {
      return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    // Cualquier cuenta con sesión anexa fotos a un movimiento de la planta, sea o no quien lo lanzó: la evidencia
    // fotográfica de una baja es del turno, no del operario, y quien está en el depósito puede ser otro. Lo que
    // sí se conserva es el día: la foto pertenece al movimiento de hoy y el pasado es de sólo lectura.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: fotos só podem ser anexadas hoje.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    let data: Buffer | undefined;
    let mimeType: string | undefined;
    let fileTooLarge = false;

    try {
      const file = await request.file();
      if (!file) {
        return reply.status(400).send(apiError('Nenhum arquivo enviado', SALIDA_ERROR_CODES.INVALID_PHOTO));
      }
      const chunks: Buffer[] = [];
      for await (const chunk of file.file) chunks.push(chunk);
      fileTooLarge = Boolean((file.file as unknown as { truncated?: boolean }).truncated);
      data = Buffer.concat(chunks);
      mimeType = file.mimetype;
    } catch (error) {
      const failure = error as { code?: string; statusCode?: number };
      if (failure?.code === 'FST_REQ_FILE_TOO_LARGE' || failure?.statusCode === 413) {
        return reply
          .status(413)
          .send(apiError('Arquivo muito grande. O tamanho máximo é 5MB.', SALIDA_ERROR_CODES.PHOTO_TOO_LARGE));
      }
      fastify.log.error(error);
      return reply.status(400).send(apiError('Falha ao processar o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    if (fileTooLarge || (data && data.length > MAX_PHOTO_SIZE)) {
      return reply
        .status(413)
        .send(apiError('Arquivo muito grande. O tamanho máximo é 5MB.', SALIDA_ERROR_CODES.PHOTO_TOO_LARGE));
    }

    if (!data || data.length === 0) {
      return reply.status(400).send(apiError('Arquivo vazio', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    if (!mimeType || !ALLOWED_MIME_TYPES.includes(mimeType as (typeof ALLOWED_MIME_TYPES)[number])) {
      return reply
        .status(415)
        .send(
          apiError(
            'Formato inválido. Envie apenas imagens JPEG, PNG, WebP, HEIC ou HEIF.',
            SALIDA_ERROR_CODES.INVALID_PHOTO,
          ),
        );
    }

    const detected = detectImageMime(data);
    if (!detected || detected !== mimeType) {
      return reply
        .status(415)
        .send(
          apiError(
            'Arquivo inválido. O conteúdo não corresponde a uma imagem JPEG, PNG, WebP, HEIC ou HEIF.',
            SALIDA_ERROR_CODES.INVALID_PHOTO,
          ),
        );
    }

    if (service.countSalidaPhotos(fastify.db, movementId) >= service.MAX_SALIDA_PHOTOS) {
      return reply
        .status(409)
        .send(apiError('Limite de 3 fotos por movimento atingido.', SALIDA_ERROR_CODES.PHOTO_LIMIT));
    }

    const storedName = `${randomUUID()}${extensionForMime(detected)}`;
    try {
      await writeFile(join(photosDir, storedName), data);
    } catch (error) {
      fastify.log.error(error);
      return reply.status(500).send(apiError('Falha ao salvar o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }

    let photo;
    try {
      photo = service.saveSalidaPhoto(fastify.db, {
        movementId,
        filePath: storedName,
        fileSize: data.length,
        mimeType: detected,
        publicBaseUrl,
      });
    } catch (error) {
      // A file with no row is a file nobody will ever read: it is removed before the failure is reported.
      try {
        const written = join(photosDir, storedName);
        if (existsSync(written)) await unlink(written);
      } catch {
        fastify.log.warn(`Failed to delete orphan salida photo: ${storedName}`);
      }
      // The third photo may have been stored by a parallel upload between the count above and this insert: the
      // storage is the one that decides, and its refusal reads to the worker exactly like the early one.
      if (error instanceof service.SalidaPhotoLimitError) {
        return reply
          .status(409)
          .send(apiError('Limite de 3 fotos por movimento atingido.', SALIDA_ERROR_CODES.PHOTO_LIMIT));
      }
      throw error;
    }

    // Optional photo of a stored movement: same rule as the launch, the row is the fact and the line follows it.
    try {
      appendLocalAeroLog({
        event: 'salida_photo',
        user: request.user!.username,
        role: request.user!.role,
        destinationUrl: 'local://salida',
        payload: {
          movementId,
          photoId: photo.id,
          fileSize: photo.file_size,
          mimeType: photo.mime_type,
        },
        note: 'local=salida · action=photo',
      });
    } catch (error) {
      request.log.warn(`Failed to append the salida_photo audit line: ${String(error)}`);
    }

    return reply.status(201).send({ photo });
  });

  /**
   * GET /photos/:photoId
   *
   * The bytes of one photo to a signed-in client, which is the same credential the movement card already has.
   */
  fastify.get('/photos/:photoId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const photoId = parseId((request.params as { photoId: string }).photoId);
    if (photoId === null) return invalidId(reply);

    const photo = service.getSalidaPhotoById(fastify.db, photoId);
    if (!photo) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const filePath = join(photosDir, photo.file_path);
    if (!existsSync(filePath)) {
      return reply.status(404).send(apiError('Arquivo da foto não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const bytes = await readFile(filePath);
      return reply
        .header('Content-Type', photo.mime_type)
        .header('Cache-Control', 'private, no-store')
        .send(bytes);
    } catch {
      return reply.status(500).send(apiError('Falha ao ler o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }
  });

  /**
   * DELETE /photos/:photoId
   *
   * Removes the row first and the file after, best effort: a surviving file with no row is garbage, while a
   * row whose file is gone is a broken card. The movement itself is never touched.
   */
  fastify.delete('/photos/:photoId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const photoId = parseId((request.params as { photoId: string }).photoId);
    if (photoId === null) return invalidId(reply);

    const stored = service.getSalidaPhotoById(fastify.db, photoId);
    if (!stored) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }
    // El borrado sigue la misma regla que la carga: cualquier cuenta con sesión, sólo dentro del día del
    // movimiento. Borrar la foto de otro no expone nada que la tarjeta no muestre, y la evidencia de hoy se
    // corrige entre todos los que están en el depósito.
    const photoDate = service.salidaMovementDate(fastify.db, stored.movement_id);
    if (photoDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: fotos só podem ser apagadas hoje.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    const deleted = service.deleteSalidaPhoto(fastify.db, photoId);
    if (!deleted) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const filePath = join(photosDir, deleted.file_path);
      if (existsSync(filePath)) await unlink(filePath);
    } catch {
      fastify.log.warn(`Failed to delete salida photo file: ${deleted.file_path}`);
    }

    return reply.send({ success: true });
  });

  /**
   * DELETE /:movementId
   *
   * Retira un borrador local. El movimiento conciliado o ya enviado al ERP no se toca: la respuesta 409 explica
   * por qué y la tarjeta no ofrece la acción. Las fotos se borran después de sus filas, igual que en la ruta de
   * una foto: un archivo sin fila es basura, una fila sin archivo es una tarjeta rota.
   */
  fastify.delete('/:movementId', { preHandler: signedIn }, async (request: FastifyRequest, reply: FastifyReply) => {
    const movementId = parseId((request.params as { movementId: string }).movementId);
    if (movementId === null) return invalidId(reply);

    // El pasado es de sólo lectura, también para el borrado del movimiento entero: ayer ya se leyó y se firmó,
    // y las fotos de ayer ya estaban congeladas por su propia ruta. Sin esto, el dueño borraba desde acá lo que
    // la pantalla y la ruta de fotos le negaban.
    const movementDate = service.salidaMovementDate(fastify.db, movementId);
    if (movementDate !== null && movementDate !== getSaoPauloDateString()) {
      return reply
        .status(409)
        .send(apiError('Movimento de outro dia: só o de hoje pode ser excluído.', SALIDA_ERROR_CODES.HISTORY_FROZEN));
    }

    try {
      const { photos } = service.deleteSalidaMovement(fastify.db, {
        id: movementId,
        userId: request.user!.sub,
        userRole: request.user?.role,
      });

      for (const filePath of photos) {
        try {
          if (existsSync(join(photosDir, filePath))) await unlink(join(photosDir, filePath));
        } catch {
          fastify.log.warn(`Failed to delete salida photo file: ${filePath}`);
        }
      }

      try {
        appendLocalAeroLog({
          event: 'salida_delete',
          user: request.user!.username,
          role: request.user!.role,
          destinationUrl: 'local://salida',
          payload: { movementId, photoCount: photos.length },
          note: 'local=salida · action=delete',
        });
      } catch (error) {
        request.log.warn(`Failed to append the salida_delete audit line: ${String(error)}`);
      }

      return reply.send({ success: true });
    } catch (error) {
      const code = (error as unknown as { code?: string })?.code;
      if (code === 'NOT_FOUND') {
        return reply.status(404).send(apiError('Movimento não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
      }
      if (code === 'NOT_OWNER') {
        return reply
          .status(403)
          .send(apiError('Este movimento pertence a outro operário', SALIDA_ERROR_CODES.NOT_OWNER));
      }
      if (code === 'ERP_CONFIRMED') {
        return reply
          .status(409)
          .send(apiError('Esta saída já foi confirmada pelo ERP e não pode ser excluída', SALIDA_ERROR_CODES.ERP_CONFIRMED));
      }
      fastify.log.error(error);
      return reply.status(400).send(apiError('Não foi possível excluir o movimento', SALIDA_ERROR_CODES.DELETE_FAILED));
    }
  });

  /**
   * GET /photos/public/:token
   *
   * The one route without a session, and the token is the credential: it is what a share sheet hands to
   * somebody who has none. Nothing is listed here and the token is never logged.
   */
  fastify.get('/photos/public/:token', async (request: FastifyRequest, reply: FastifyReply) => {
    const { token } = request.params as { token: string };
    if (!token || token.length < 16) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const photo = service.getSalidaPhotoByPublicToken(fastify.db, token);
    if (!photo) {
      return reply.status(404).send(apiError('Foto não encontrada', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    const filePath = join(photosDir, photo.file_path);
    if (!existsSync(filePath)) {
      return reply.status(404).send(apiError('Arquivo da foto não encontrado', SALIDA_ERROR_CODES.NOT_FOUND));
    }

    try {
      const bytes = await readFile(filePath);
      return reply
        .header('Content-Type', photo.mime_type)
        .header('Cache-Control', 'private, no-store')
        .send(bytes);
    } catch {
      return reply.status(500).send(apiError('Falha ao ler o arquivo', SALIDA_ERROR_CODES.INVALID_PHOTO));
    }
  });
}
