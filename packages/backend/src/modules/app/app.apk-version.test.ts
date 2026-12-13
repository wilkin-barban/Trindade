import { describe, it } from 'node:test';
import assert from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import path, { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readApkVersionCode } from './app.apk-version.js';

const APK_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'apk');

/**
 * A ZIP with stored (uncompressed) entries.
 *
 * The reader walks the central directory rather than the local headers, so the fixture has to carry one; the CRC
 * is left at zero because nothing in this path validates it and a real crc32 would be code that exists only for the
 * test. Entry contents are placed byte for byte, which is what lets a test put arbitrary bytes where an APK puts
 * its binary manifest.
 */
function buildZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, entry.data);
    centrals.push(central, name);
    offset += 30 + name.length + entry.data.length;
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, end]);
}

describe('readApkVersionCode', () => {
  it('reads the build number the APK shipped in this repository carries', () => {
    // Pinned to the literal rather than to `LOCAL_APK_BUILD_NUMBER`, and to the file name rather than to a
    // wildcard: the whole point is to prove the number the backend announces is the one inside the binary, and
    // comparing a constant against itself would agree while naming the wrong build.
    const apk = readFileSync(path.join(APK_DIR, 'trindade-0.8.14.apk'));

    assert.strictEqual(readApkVersionCode(apk), 8029);
  });

  it('keeps the pilot pin of a public tag at or below the build the channel serves', () => {
    // El pin (`trindade-<versión>.build`) describe el binario que se publica con el tag público; el APK del
    // repositorio es el que el canal interno sirve. Son dos artefactos distintos y por eso el pin no tiene que
    // coincidir con el APK: lo que no puede pasar es que el tag publique un build **más nuevo** que el canal, ni que
    // el pin pertenezca a otra versión. El workflow compara el binario commiteado con el pin y falla cerrado, así que
    // este test avisa antes de que alguien empuje el tag.
    const version = '0.8.14';
    const pinPath = join(APK_DIR, `trindade-${version}.build`);
    if (!existsSync(pinPath)) return;

    const pin = Number(readFileSync(pinPath, 'utf8').trim());
    assert.ok(Number.isInteger(pin) && pin > 0, 'el pin debe ser un entero positivo');

    const apk = readFileSync(path.join(APK_DIR, `trindade-${version}.apk`));
    const channelBuild = readApkVersionCode(apk);
    assert.ok(channelBuild !== null);
    assert.ok(
      pin <= channelBuild,
      `el tag público no puede publicar ${pin} cuando el canal ya sirve ${channelBuild}`,
    );
  });

  it('answers null for bytes that are not a ZIP at all', () => {
    assert.strictEqual(readApkVersionCode(Buffer.from('this is not an android package')), null);
  });

  it('answers null for a ZIP that carries no AndroidManifest.xml', () => {
    const zip = buildZip([{ name: 'classes.dex', data: Buffer.from('dex\n035\0', 'binary') }]);

    assert.strictEqual(readApkVersionCode(zip), null);
  });

  it('answers null for a manifest that is not binary XML', () => {
    const zip = buildZip([{ name: 'AndroidManifest.xml', data: Buffer.from('<manifest versionCode="9"/>') }]);

    assert.strictEqual(readApkVersionCode(zip), null);
  });
});
