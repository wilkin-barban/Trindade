import { z } from 'zod';

export const LatestReleaseResponseSchema = z.object({
  version: z.string(),
  apkUrl: z.string(),
  apkName: z.string(),
  apkSize: z.number().nullable(),
  buildNumber: z.number().int().nullable().optional(),
  publishedAt: z.string().nullable(),
  webUrl: z.string(),
});

export type LatestReleaseResponse = z.infer<typeof LatestReleaseResponseSchema>;

/**
 * What a preparation leaves behind, and what `/latest-release` reads instead of the constants.
 *
 * One shape for four uses: a `prepared-<buildNumber>.json` marker, the legacy `prepared-release.json` sidecar, the
 * answer of `POST /prepare-apk`, and the component the contract publishes. Two declarations of this would be exactly
 * the drift the strict schemas exist to prevent, and `strict()` is what makes a missing announcement field fail here
 * instead of being announced as `undefined`.
 *
 * `fileName` is matched by name and not by directory: the value is written next to the other binaries, so a value
 * that could climb out of that directory is not a release this server is willing to serve.
 */
export const PreparedReleaseSchema = z
  .object({
    version: z.string().min(1),
    buildNumber: z.number().int().positive(),
    fileName: z.string().regex(/^[^/\\]+\.apk$/i),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    size: z.number().int().nonnegative(),
    preparedAt: z.string().min(1),
  })
  .strict();

export type PreparedRelease = z.infer<typeof PreparedReleaseSchema>;
