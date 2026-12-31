import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePublicAppOrigin, trindadeApkDownloadUrl } from './app.urls.js';

describe('app public URLs', () => {
  it('uses PUBLIC_APP_URL in local development', () => {
    const env = { NODE_ENV: 'development', PUBLIC_APP_URL: 'http://localhost:5173/', PORT: '3000' };
    assert.equal(resolvePublicAppOrigin(env), 'http://localhost:5173');
    assert.equal(trindadeApkDownloadUrl(env), 'http://localhost:5173/api/app/download-apk');
  });

  it('defaults to the local server in development and tests, never to production', () => {
    const env = { NODE_ENV: 'test', PORT: '4321' };
    assert.equal(resolvePublicAppOrigin(env), 'http://localhost:4321');
    assert.equal(trindadeApkDownloadUrl(env), 'http://localhost:4321/api/app/download-apk');
  });

  it('defaults to the production origin when production has no configured URL', () => {
    const env = { NODE_ENV: 'production' };
    assert.equal(resolvePublicAppOrigin(env), 'https://trindademasas.duckdns.org');
    assert.equal(trindadeApkDownloadUrl(env), 'https://trindademasas.duckdns.org/api/app/download-apk');
  });

  it('accepts the configured production origin and rejects malformed or path-carrying values', () => {
    assert.equal(
      resolvePublicAppOrigin({ NODE_ENV: 'production', PUBLIC_APP_URL: 'https://trindademasas.duckdns.org/' }),
      'https://trindademasas.duckdns.org',
    );
    assert.equal(
      resolvePublicAppOrigin({ NODE_ENV: 'production', PUBLIC_APP_URL: 'https://other.example/path' }),
      'https://trindademasas.duckdns.org',
    );
    assert.equal(
      resolvePublicAppOrigin({ NODE_ENV: 'development', PUBLIC_APP_URL: 'ftp://bad.example' }),
      'http://localhost:3000',
    );
  });
});
