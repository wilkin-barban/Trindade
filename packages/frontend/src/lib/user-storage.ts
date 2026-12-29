/**
 * Estado local por usuario (Fase 3, 9A).
 *
 * Todo lo que la web guarda de una cuenta —colas de envío al ERP, outbox de
 * Salida, intentos pendientes, marcadores de verificación, ajustes de la
 * integración, teléfono de WhatsApp, último movimiento— vive bajo una clave
 * con namespace por id de usuario: `trindade.user.<id>.<clave legacy>`.
 * Otra cuenta que entre en el mismo navegador nunca lee, hereda ni pisa ese
 * estado: sin usuario activo las lecturas devuelven `null` y las escrituras
 * no hacen nada.
 *
 * Claves legacy compartidas: se borran, no se migran. Una clave sin dueño no
 * se puede atribuir a la cuenta que entra sin arriesgar entregarle el outbox
 * o el teléfono de la anterior, y la verdad operativa sigue en el servidor
 * (el movimiento/lanzamiento pendiente se vuelve a ofrecer desde el
 * histórico; la configuración del vault se relee del servidor). La limpieza
 * corre al iniciar sesión y al restaurar la sesión.
 *
 * Logout: se borra la sesión y el estado sensible de esa cuenta (ajustes con
 * usuario ERP, teléfono, último movimiento, marcadores de verificación,
 * intentos de lectura, test de conexión, auto-lectura). La única excepción
 * documentada es el trabajo debido al ERP —outbox de Salida, cola de Masas y
 * los intentos de escritura `entrada`/`saida` que los acompañan—: borrarlo
 * perdería el progreso multi-viaje (qué viajes ya se confirmaron y con qué
 * attempt renovar el claim) y un reenvío a ciegas podría duplicar asientos.
 * Queda bajo el namespace de su dueño, invisible para cualquier otra cuenta,
 * y al volver a entrar el mismo usuario se le ofrece continuar/verificar.
 *
 * Fuera del namespace, a propósito: `i18nextLng` (idioma del dispositivo),
 * `trindade.android.bypass` (preferencia del dispositivo anterior al login),
 * `auth_notice` en sessionStorage (un enum sin datos) y `auth_user` (el
 * puntero de identidad que permite resolver el namespace en el retorno del
 * puente antes de que la sesión se restaure; se borra en logout/401).
 */

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** La clave puntero de identidad que AuthContext mantiene; no es un secreto. */
export const AUTH_USER_POINTER_KEY = 'auth_user';

/**
 * Registro de claves legacy que pasan a namespace. Es la lista completa del
 * estado por usuario que la web persiste; una clave nueva de ese tipo se
 * agrega acá y se accede siempre por este módulo.
 */
export const USER_SCOPED_KEYS = [
  'trindade.aero.integration.v1',
  'trindade.aero.pending-sync.v1',
  'trindade.aero.session.v1',
  'trindade.aero.queue.v1',
  'trindade.aero.pending-attempt.v1',
  'trindade.aero.saida-pending-attempt.v1',
  'trindade.aero.reports-movimentos-attempt.v1',
  'trindade.aero.salida-movimentos-attempt.v1',
  'trindade.aero.estoque-movimentos-attempt.v1',
  'trindade.aero.auto-read.v1',
  'trindade.aero.bridge-pending.v1',
  'trindade.aero.pending-test.v1',
  'aero_test_outcome',
  'trindade.aero.massas-verify.v1',
  'trindade.aero.salida-verify.v1',
  'trindade.salida.outbox.v1',
  'trindade.salida.last-movement.v1',
  'trindade.salida.whatsapp-phone.v1',
] as const;

/**
 * Trabajo debido al ERP que sobrevive al logout bajo el namespace de su
 * dueño (ver la nota del módulo). Todo lo demás del registro se borra.
 */
export const USER_OWED_WORK_KEYS: ReadonlySet<string> = new Set([
  'trindade.aero.queue.v1',
  'trindade.salida.outbox.v1',
  'trindade.aero.pending-attempt.v1',
  'trindade.aero.saida-pending-attempt.v1',
]);

let activeUserId: number | null = null;
let activeUserPinned = false;

function validUserId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * Fija el usuario activo en memoria. AuthContext lo llama al entrar, al
 * restaurar y al salir (`null`); fijarlo evita depender del puntero cuando
 * la sesión ya se conoce.
 */
export function setActiveStorageUser(userId: number | null): void {
  activeUserId = validUserId(userId);
  activeUserPinned = true;
}

/** Solo para tests: vuelve a resolver el usuario desde el puntero. */
export function resetActiveStorageUser(): void {
  activeUserId = null;
  activeUserPinned = false;
}

/**
 * El id del usuario activo: el fijado en memoria o, en un retorno del puente
 * con la página recién cargada, el del puntero `auth_user` que el login
 * dejó. Sin ninguno de los dos no hay dueño y no se lee ni se escribe nada.
 */
export function activeStorageUserId(storage: StorageLike | null = safeLocalStorage()): number | null {
  if (activeUserPinned) return activeUserId;
  if (!storage) return null;
  try {
    const raw = storage.getItem(AUTH_USER_POINTER_KEY);
    if (!raw) return null;
    return validUserId((JSON.parse(raw) as { id?: unknown } | null)?.id);
  } catch {
    return null;
  }
}

/** La clave física de una clave legacy para un usuario. */
export function userScopedKey(legacyKey: string, userId: number): string {
  return `trindade.user.${userId}.${legacyKey}`;
}

/**
 * Un Storage que traduce cada clave legacy a su forma con namespace del
 * usuario activo en el momento de la operación. Sin usuario activo lee
 * `null` y descarta escrituras: el estado de nadie no se guarda en ningún
 * lado compartido.
 */
export function userScopedStorage(
  base: StorageLike | null = safeLocalStorage(),
): StorageLike | null {
  if (!base) return null;
  return {
    getItem(key: string): string | null {
      const userId = activeStorageUserId(base);
      if (userId === null) return null;
      try {
        return base.getItem(userScopedKey(key, userId));
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      const userId = activeStorageUserId(base);
      if (userId === null) return;
      base.setItem(userScopedKey(key, userId), value);
    },
    removeItem(key: string): void {
      const userId = activeStorageUserId(base);
      if (userId === null) return;
      try {
        base.removeItem(userScopedKey(key, userId));
      } catch {
        /* un storage que no olvida no rompe la pantalla */
      }
    },
  };
}

/** Lee una clave por usuario sin pasar por un wrapper. */
export function getUserItem(
  legacyKey: string,
  base: StorageLike | null = safeLocalStorage(),
): string | null {
  return userScopedStorage(base)?.getItem(legacyKey) ?? null;
}

export function setUserItem(
  legacyKey: string,
  value: string,
  base: StorageLike | null = safeLocalStorage(),
): void {
  try {
    userScopedStorage(base)?.setItem(legacyKey, value);
  } catch {
    /* modo privado o cuota llena: el estado local es una conveniencia */
  }
}

export function removeUserItem(
  legacyKey: string,
  base: StorageLike | null = safeLocalStorage(),
): void {
  userScopedStorage(base)?.removeItem(legacyKey);
}

/**
 * Borra las claves legacy compartidas (sin namespace) del registro. No se
 * migran: sin dueño conocido, entregarlas a la cuenta que entra sería
 * heredar estado ajeno. Idempotente y segura sin sesión.
 */
export function purgeLegacySharedState(base: StorageLike | null = safeLocalStorage()): void {
  if (!base) return;
  for (const key of USER_SCOPED_KEYS) {
    try {
      base.removeItem(key);
    } catch {
      /* seguir con el resto */
    }
  }
}

/**
 * Limpieza de logout/401 para una cuenta: borra su estado sensible con
 * namespace y conserva solo el trabajo debido al ERP (ver nota del módulo),
 * que queda invisible para cualquier otra cuenta. También purga las legacy
 * compartidas. Debe llamarse antes de borrar el puntero `auth_user` o con el
 * id explícito, porque después ya no hay dueño que resolver.
 */
export function clearSensitiveUserState(
  userId: number | null = activeStorageUserId(),
  base: StorageLike | null = safeLocalStorage(),
): void {
  purgeLegacySharedState(base);
  if (!base || userId === null) return;
  for (const key of USER_SCOPED_KEYS) {
    if (USER_OWED_WORK_KEYS.has(key)) continue;
    try {
      base.removeItem(userScopedKey(key, userId));
    } catch {
      /* seguir con el resto */
    }
  }
}
