import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { NotificationListQuerySchema } from './notifications.schema.js';
import * as notifications from './notifications.service.js';

/**
 * Notifications module — Fastify plugin.
 *
 * Registered at /api/notifications in routes.ts. Every route is behind the
 * same JWT guard as the rest of the API, and the mailbox is strictly the
 * caller's own: another user's row answers 404, never 403, so the endpoint
 * does not confirm that the row exists at all.
 */
export async function notificationsRoutes(fastify: FastifyInstance): Promise<void> {
  const signedIn = [fastify.authenticate];

  /**
   * GET /api/notifications
   *
   * - `afterId` (polling cursor): only rows with id > afterId, ascending.
   * - `beforeId` + `limit` (in-app centre): newest first, descending.
   * Listing lazily generates everything derivable for the caller first
   * (dispatch sweep, possible duplicates, credential/password/daily notes).
   */
  fastify.get(
    '/',
    { preHandler: signedIn },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const parse = NotificationListQuerySchema.safeParse(request.query);
      if (!parse.success) {
        return reply.status(400).send({
          error: 'Invalid query parameters',
          details: parse.error.flatten(),
        });
      }
      const result = notifications.listNotifications(fastify.db, request.user!.sub, parse.data);
      return reply.send(result);
    },
  );

  /** POST /api/notifications/read-all — marks every own unread row as read. */
  fastify.post(
    '/read-all',
    { preHandler: signedIn },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const updated = notifications.markAllNotificationsRead(fastify.db, request.user!.sub);
      return reply.send({ updated, unreadCount: 0 });
    },
  );

  /** POST /api/notifications/:id/read — only own rows; another user's id is a 404. */
  fastify.post(
    '/:id/read',
    { preHandler: signedIn },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const raw = (request.params as { id: string }).id;
      const id = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(id) || id <= 0) {
        return reply.status(404).send({ error: 'Notification not found' });
      }
      const item = notifications.markNotificationRead(fastify.db, request.user!.sub, id);
      if (!item) {
        return reply.status(404).send({ error: 'Notification not found' });
      }
      return reply.send({
        item,
        unreadCount: notifications.unreadCount(fastify.db, request.user!.sub),
      });
    },
  );
}
