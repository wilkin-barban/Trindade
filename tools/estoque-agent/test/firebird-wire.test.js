import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import Firebird from 'node-firebird';

const require = createRequire(import.meta.url);
const { crypt } = require('node-firebird/lib/unix-crypt');

/**
 * El driver REAL (node-firebird 1.1.9 con el parche de PATCHES.md) contra un servidor
 * Firebird falso que habla lo mínimo del protocolo: acepta el op_connect con protocolo 11
 * — como el Firebird 2.5.8 del ERP — y captura el op_attach crudo.
 *
 * Lo que se afirma es el contrato de red del modo replay: el DPB lleva el password_enc
 * EXACTO que se configuró (tag 30, 11 bytes, sin recalcular), el saludo no lo lleva en
 * ningún sitio, y el plugin queda forzado a Legacy_Auth. La contraseña plana conserva el
 * comportamiento de siempre como regresión.
 *
 * ⚠ El valor de estas pruebas es FICTICIO (11 caracteres, como el real). El valor real no
 * entra en el repo: vive solo como secreto de máquina en la PC de la empresa.
 */
const FIXTURE_ENC = 'Fk9xQ2wEr7z';
const FIXTURE_PLAIN = 'clave-plana-de-prueba';

const OP_ACCEPT = 3;
const OP_RESPONSE = 9;
const OP_CONNECT = 1;
const OP_ATTACH = 19;
const OP_DETACH = 21;
const PROTOCOL_VERSION11 = 0x8000 | 11; // 32779, el que acepta Firebird 2.5
const DPB_PASSWORD = 29;
const DPB_PASSWORD_ENC = 30;
const CNCT_SPECIFIC_DATA = 7;
const CNCT_PLUGIN_NAME = 8;
const CNCT_PLUGIN_LIST = 10;

function int32(n) {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n, 0);
  return b;
}

function opResponse(handle = 42) {
  // handle, oid (quad en cero), buffer vacío, vector de estado: isc_arg_gds 0, isc_arg_end.
  return Buffer.concat([int32(OP_RESPONSE), int32(handle), int32(0), int32(0), int32(0), int32(1), int32(0), int32(0)]);
}

function opAccept() {
  return Buffer.concat([int32(OP_ACCEPT), int32(PROTOCOL_VERSION11), int32(1), int32(3)]);
}

/** Lector XDR incremental: devuelve null si el paquete aún no llegó entero. */
class XdrCursor {
  constructor(buffer) {
    this.buffer = buffer;
    this.pos = 0;
  }
  int() {
    if (this.pos + 4 > this.buffer.length) return null;
    const value = this.buffer.readInt32BE(this.pos);
    this.pos += 4;
    return value;
  }
  counted() {
    const len = this.int();
    if (len === null) return null;
    const padded = len + ((4 - (len % 4)) % 4);
    if (this.pos + padded > this.buffer.length) return null;
    const value = this.buffer.subarray(this.pos, this.pos + len);
    this.pos += padded;
    return value;
  }
}

/** Los ítems BLR simples: (tag, longitud, valor). El tag 7 del CNCT es multibloque. */
function parseBlrItems(buffer, { skipFirstByte = false } = {}) {
  const items = [];
  let pos = skipFirstByte ? 1 : 0;
  while (pos < buffer.length) {
    const tag = buffer[pos];
    const len = buffer[pos + 1];
    if (tag === CNCT_SPECIFIC_DATA) {
      // Multibloque: (tag, longitud+1, paso, datos…), posiblemente en varios bloques.
      const dataLen = len - 1;
      items.push({ tag, value: buffer.subarray(pos + 3, pos + 3 + dataLen) });
      pos += 3 + dataLen;
    } else {
      items.push({ tag, value: buffer.subarray(pos + 2, pos + 2 + len) });
      pos += 2 + len;
    }
  }
  return items;
}

/**
 * Un servidor Firebird de mentira: registra los paquetes crudos y responde lo justo para
 * que el attach del driver complete. `captured` guarda connect/attach ya parseados.
 */
async function fakeFirebirdServer() {
  const captured = { connectRaw: null, cnct: null, dpb: null };
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let pending = Buffer.alloc(0);
    let stage = 'connect';
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const cursor = new XdrCursor(pending);
        if (stage === 'connect') {
          const start = cursor.pos;
          const op = cursor.int();
          if (op === null) return;
          if (op !== OP_CONNECT) throw new Error(`se esperaba op_connect, llegó ${op}`);
          cursor.int(); // op_attach como versión de la petición
          cursor.int(); // CONNECT_VERSION3
          cursor.int(); // arquitectura
          if (cursor.counted() === null) return; // base
          const protocolCount = cursor.int();
          if (protocolCount === null) return;
          const cnct = cursor.counted();
          if (cnct === null) return;
          let complete = true;
          for (let i = 0; i < protocolCount * 5; i += 1) {
            if (cursor.int() === null) { complete = false; break; }
          }
          if (!complete) return;
          captured.connectRaw = pending.subarray(start, cursor.pos);
          captured.cnct = parseBlrItems(cnct);
          pending = pending.subarray(cursor.pos);
          stage = 'attach';
          socket.write(opAccept());
        } else if (stage === 'attach') {
          const op = cursor.int();
          if (op === null) return;
          if (op !== OP_ATTACH) throw new Error(`se esperaba op_attach, llegó ${op}`);
          cursor.int(); // objeto
          if (cursor.counted() === null) return; // base
          const dpb = cursor.counted();
          if (dpb === null) return;
          captured.dpb = parseBlrItems(dpb, { skipFirstByte: true });
          pending = pending.subarray(cursor.pos);
          stage = 'detach';
          socket.write(opResponse());
        } else {
          const op = cursor.int();
          if (op === null) return;
          if (op !== OP_DETACH) throw new Error(`se esperaba op_detach, llegó ${op}`);
          if (cursor.int() === null) return;
          pending = pending.subarray(cursor.pos);
          socket.write(opResponse());
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    captured,
    port: server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function attachAsync(options) {
  return new Promise((resolve, reject) => {
    Firebird.attach(options, (err, db) => (err ? reject(err) : resolve(db)));
  });
}

function detachAsync(db) {
  return new Promise((resolve, reject) => {
    db.detach((err) => (err ? reject(err) : resolve()));
  });
}

const baseOptions = (port, extra) => ({
  host: '127.0.0.1',
  port,
  database: '/aero32/aerosml/aerosml.gdb',
  user: 'SYSDBA',
  encoding: 'UTF8',
  lowercase_keys: false,
  pageSize: 4096,
  ...extra,
});

describe('el driver real contra el servidor falso (protocolo 11)', () => {
  it('en modo replay el DPB lleva el password_enc exacto, sin recalcular, y el saludo no lo lleva', { timeout: 15000 }, async () => {
    const fake = await fakeFirebirdServer();
    try {
      const db = await attachAsync(baseOptions(fake.port, { passwordEnc: FIXTURE_ENC }));
      await detachAsync(db);

      const { connectRaw, cnct, dpb } = fake.captured;
      assert.ok(dpb, 'el servidor falso debió capturar el attach');

      // El saludo no filtra el valor: ni en crudo ni como specific_data del CNCT.
      assert.equal(connectRaw.indexOf(Buffer.from(FIXTURE_ENC, 'utf8')), -1);
      assert.equal(cnct.some((item) => item.tag === CNCT_SPECIFIC_DATA), false);

      // El plugin queda forzado a Legacy_Auth, en nombre y en lista.
      const pluginName = cnct.find((item) => item.tag === CNCT_PLUGIN_NAME);
      assert.equal(pluginName?.value.toString('utf8'), 'Legacy_Auth');
      const pluginList = cnct.find((item) => item.tag === CNCT_PLUGIN_LIST);
      assert.equal(pluginList?.value.toString('utf8'), 'Legacy_Auth');

      // El DPB: tag 30 con los 11 bytes exactos del valor configurado…
      const enc = dpb.find((item) => item.tag === DPB_PASSWORD_ENC);
      assert.ok(enc, 'el DPB debe llevar isc_dpb_password_enc');
      assert.equal(enc.value.length, 11);
      assert.equal(enc.value.toString('utf8'), FIXTURE_ENC);
      // …sin doble cifrado (si el driver lo recalculara, los bytes serían otros)…
      assert.notEqual(enc.value.toString('utf8'), crypt(FIXTURE_ENC, '9z').substring(2));
      // …y sin contraseña plana en ningún tag.
      assert.equal(dpb.some((item) => item.tag === DPB_PASSWORD), false);
      assert.ok(dpb.some((item) => item.value.toString('utf8') === 'SYSDBA'));
    } finally {
      await fake.close();
    }
  });

  it('con contraseña plana el DPB lleva el cálculo de siempre (regresión)', { timeout: 15000 }, async () => {
    const fake = await fakeFirebirdServer();
    try {
      const db = await attachAsync(baseOptions(fake.port, { password: FIXTURE_PLAIN }));
      await detachAsync(db);

      const { cnct, dpb } = fake.captured;
      const enc = dpb.find((item) => item.tag === DPB_PASSWORD_ENC);
      assert.ok(enc, 'el DPB debe llevar isc_dpb_password_enc');
      assert.equal(enc.value.toString('utf8'), crypt(FIXTURE_PLAIN, '9z').substring(2));
      assert.equal(enc.value.length, 11);
      // Sin passwordEnc no se fuerza nada: el plugin ofrecido sigue siendo el de siempre.
      const pluginName = cnct.find((item) => item.tag === CNCT_PLUGIN_NAME);
      assert.equal(pluginName?.value.toString('utf8'), 'Srp');
    } finally {
      await fake.close();
    }
  });
});
