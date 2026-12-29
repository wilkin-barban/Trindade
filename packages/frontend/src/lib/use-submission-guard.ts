import { useRef } from 'react';
import {
  createIdempotencyIntent,
  createSyncGuard,
  type IdempotencyIntent,
  type SyncGuard,
} from './idempotency';

/**
 * La guarda síncrona de una pantalla, en un ref: adquiere antes del primer
 * `await`, a diferencia del estado `submitting` que recién bloquea en el
 * próximo render. El estado sigue existiendo para dibujar el botón ocupado;
 * la guarda es la que decide si la acción corre.
 */
export function useSyncGuard(): SyncGuard {
  const ref = useRef<SyncGuard | null>(null);
  if (ref.current === null) ref.current = createSyncGuard();
  return ref.current;
}

/** La intención idempotente de un formulario, estable entre renders. */
export function useIdempotencyIntent(): IdempotencyIntent {
  const ref = useRef<IdempotencyIntent | null>(null);
  if (ref.current === null) ref.current = createIdempotencyIntent();
  return ref.current;
}

/**
 * Intenciones idempotentes por alcance (una por foto, una por fila…): el
 * reintento de un lote reutiliza la clave de cada pieza ya intentada en vez
 * de generar una nueva al volver a pasar por ella.
 */
export function useKeyedIdempotencyIntents(): (scope: string) => IdempotencyIntent {
  const ref = useRef<Map<string, IdempotencyIntent> | null>(null);
  if (ref.current === null) ref.current = new Map();
  const map = ref.current;
  return (scope: string) => {
    let intent = map.get(scope);
    if (!intent) {
      intent = createIdempotencyIntent();
      map.set(scope, intent);
    }
    return intent;
  };
}

/** Guardas síncronas por alcance: una fila ocupada no bloquea a las demás. */
export function useKeyedSyncGuards(): (scope: string) => SyncGuard {
  const ref = useRef<Map<string, SyncGuard> | null>(null);
  if (ref.current === null) ref.current = new Map();
  const map = ref.current;
  return (scope: string) => {
    let guard = map.get(scope);
    if (!guard) {
      guard = createSyncGuard();
      map.set(scope, guard);
    }
    return guard;
  };
}
