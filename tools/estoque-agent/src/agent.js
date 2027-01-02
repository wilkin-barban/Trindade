/**
 * El ciclo del agente: leer el ERP y publicar la instantánea. Nada más.
 *
 * Sin estado propio, por diseño: el agente no guarda filas, ni reintentos, ni «lo último que
 * mandé». Si la lectura falla, no se publica nada (una instantánea a medias es peor que ninguna:
 * el espejo mostraría saldos que el ERP nunca tuvo). Si la publicación falla, el ciclo termina en
 * error y la próxima pasada — la tarea programada lo lanza cada 5 minutos — vuelve a leer el ERP
 * tal como esté entonces. La frescura la dice el `synced_at` del servidor, no la memoria del agente.
 */

const SAO_PAULO = 'America/Sao_Paulo';

export function saoPauloNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  const weekdayMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    weekday: weekdayMap[get('weekday')],
  };
}

export function withinPlantHours(config, now = new Date()) {
  const local = saoPauloNow(now);
  return (
    config.plantHours.weekdays.includes(local.weekday) &&
    local.hour >= config.plantHours.startHour &&
    local.hour < config.plantHours.endHour
  );
}

/**
 * Publica la instantánea con el token de servicio. Cualquier respuesta que no sea 201 es un
 * fallo del ciclo: no hay reintento interno ni cola — la próxima pasada es el reintento.
 */
export async function postSnapshot(config, snapshot, fetchImpl = fetch) {
  const response = await fetchImpl(`${config.apiUrl}/api/integration/aero/stock-snapshots`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${config.serviceToken}`,
    },
    body: JSON.stringify(snapshot),
  });
  if (response.status !== 201) {
    const text = await response.text().catch(() => '');
    throw new Error(`la ingesta respondió ${response.status}: ${text.slice(0, 200)}`);
  }
  return response.json();
}

/**
 * Un ciclo completo. Devuelve qué pasó; lanza solo si el llamador quiere ver el error (main lo
 * registra y sale con código 1, para que la tarea programada deje constancia del fallo).
 */
export async function runCycle(config, reader, { now = new Date(), fetchImpl = fetch, log = console, onPhase } = {}) {
  if (!withinPlantHours(config, now)) {
    log.log('fuera del horario de planta: no se lee ni se publica');
    return { posted: false, reason: 'outside-plant-hours' };
  }
  const local = saoPauloNow(now);
  const snapshot = await reader.readSnapshot(local.date, now.toISOString(), onPhase);
  if (!snapshot || !Array.isArray(snapshot.balances) || snapshot.balances.length === 0) {
    throw new Error('la lectura del ERP vino vacía: no se publica una instantánea sin saldos');
  }
  const publishStartedAt = performance.now();
  const result = await postSnapshot(config, snapshot, fetchImpl);
  if (onPhase) onPhase('publicacion', performance.now() - publishStartedAt, { consultas: 0 });
  log.log(
    `instantánea ${result.snapshotId} publicada: ${result.balances} saldos, ${result.lots} lotes, ${result.movements} asientos`,
  );
  return { posted: true, result };
}
