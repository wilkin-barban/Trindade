import type { FastifyInstance } from 'fastify';
import { requireRole } from '../auth/auth.middleware.js';
import { downloadApkBinary, getLatestRelease, prepareApk } from './app.service.js';

export async function appRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * Preparing replaces the binary this server hands out to every phone, so it is the administrator's act: the guard
   * is the same `preHandler` pair the rest of the backend uses, and the server -- never the button -- is the
   * boundary.
   */
  const adminGuard = [fastify.authenticate, requireRole('Administrador')];

  fastify.get('/latest-release', async (_request, reply) => {
    const release = await getLatestRelease();
    return reply.status(200).send(release);
  });

  fastify.get('/download-apk', async (_request, reply) => {
    const binary = await downloadApkBinary();
    if (!binary) {
      return reply.status(502).send({ message: 'APK download temporarily unavailable' });
    }
    return reply
      .header('Content-Type', 'application/vnd.android.package-archive')
      .header('Content-Disposition', 'attachment; filename="trindade.apk"')
      .send(binary.buffer);
  });

  /**
   * Brings the latest release into the served directory.
   *
   * A failure is never a bare 500: the whole point of the endpoint is that the operator learns why the APK was not
   * prepared, so every path answers the message the service wrote and the code the web translates.
   */
  fastify.post('/prepare-apk', { preHandler: adminGuard }, async (_request, reply) => {
    const outcome = await prepareApk();
    if (!outcome.ok) {
      return reply.status(502).send({
        error: 'APK preparation failed',
        code: outcome.code,
        message: outcome.message,
      });
    }
    return reply.status(200).send(outcome.release);
  });
}
