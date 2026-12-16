/**
 * Idempotencia y guarda síncrona anti doble toque (Fase 3, 7A).
 *
 * Una clave `Idempotency-Key` por intención lógica: se genera al confirmar,
 * se reutiliza en el reintento de esa misma intención (timeout, red caída,
 * respuesta perdida) y se renueva tras el éxito o cuando el contenido cambia
 * y el usuario confirma de nuevo. La huella del contenido decide: misma
 * huella, misma clave; huella distinta, clave nueva.
 *
 * La guarda síncrona bloquea antes del primer `await`: un `useState` recién
 * cambia en el próximo render, y dos toques en el mismo tick pasan los dos.
 * Un ref (o este objeto) cambia en el acto.
 */

export function newIdempotencyKey(): string {
  const cryptoObject = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return cryptoObject.randomUUID();
  }
  // Fallback para navegadores sin randomUUID: 16 bytes aleatorios con forma
  // de UUID v4. No es un secreto; solo tiene que no repetirse entre intenciones.
  const bytes = new Uint8Array(16);
  if (cryptoObject && typeof cryptoObject.getRandomValues === 'function') {
    cryptoObject.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Huella estable del contenido de una intención (orden de claves fijo). */
export function intentFingerprint(content: unknown): string {
  if (content === null || typeof content !== 'object') return JSON.stringify(content) ?? 'null';
  if (Array.isArray(content)) return `[${content.map(intentFingerprint).join(',')}]`;
  const record = content as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${intentFingerprint(record[key])}`).join(',')}}`;
}

export interface IdempotencyIntent {
  /**
   * La clave para confirmar este contenido: la misma si es la misma intención
   * que ya se intentó, una nueva si el contenido cambió.
   */
  keyFor(content: unknown): string;
  /** Headers listos para el cliente API. */
  headersFor(content: unknown): Record<string, string>;
  /** La intención se cumplió: la próxima confirmación es otra intención. */
  succeed(): void;
  /** Descarta la intención sin éxito (formulario cerrado/reiniciado). */
  reset(): void;
  /** La clave vigente, si ya se generó una. */
  current(): string | null;
}

export function createIdempotencyIntent(
  generate: () => string = newIdempotencyKey,
): IdempotencyIntent {
  let fingerprint: string | null = null;
  let key: string | null = null;
  return {
    keyFor(content: unknown): string {
      const next = intentFingerprint(content);
      if (key === null || fingerprint !== next) {
        key = generate();
        fingerprint = next;
      }
      return key;
    },
    headersFor(content: unknown): Record<string, string> {
      return { 'Idempotency-Key': this.keyFor(content) };
    },
    succeed(): void {
      fingerprint = null;
      key = null;
    },
    reset(): void {
      fingerprint = null;
      key = null;
    },
    current(): string | null {
      return key;
    },
  };
}

/**
 * ¿El servidor rechazó por idempotencia? `409` con código `idempotency.*`
 * (clave reutilizada con otro contenido, intención en curso, etc.). El
 * mensaje veraz lo pone el normalizador de errores; esto es para decidir.
 */
export function isIdempotencyConflict(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { status?: unknown; code?: unknown };
  return (
    record.status === 409 &&
    typeof record.code === 'string' &&
    record.code.trim().toLowerCase().startsWith('idempotency.')
  );
}

export interface SyncGuard {
  /** `true` si este toque ganó; `false` si ya hay una acción en curso. */
  tryAcquire(): boolean;
  release(): void;
  readonly busy: boolean;
}

/**
 * Guarda síncrona: el primer toque adquiere en el acto, antes de cualquier
 * `await` o render; el segundo, aunque llegue en el mismo tick, rebota.
 */
export function createSyncGuard(): SyncGuard {
  let busy = false;
  return {
    tryAcquire(): boolean {
      if (busy) return false;
      busy = true;
      return true;
    },
    release(): void {
      busy = false;
    },
    get busy(): boolean {
      return busy;
    },
  };
}
