/**
 * La configuración del agente, toda por variables de entorno: el agente no guarda estado ni
 * configuración en archivos propios, así que lo que no venga del entorno no existe para él.
 *
 * ⚠ AUTENTICACIÓN FIREBIRD PENDIENTE: la captura del tráfico del 2026-12-30 confirma que el ERP
 * habla Firebird 2.5.8 directo (puerto 3050, base /aero32/aerosml/aerosml.gdb, dialecto 1,
 * charset ISO8859_1) y que no hay ruta MySQL ni HTTP para los saldos. La empresa solo pone la PC
 * de Trindade y no da administración del servidor para crear un usuario de solo lectura, así que
 * este módulo recibe FB_USER / FB_PASSWORD por entorno sin suponer usuario ni mecanismo; el
 * agente NO se instala hasta que exista una credencial válida.
 */
export function loadConfig(env = process.env) {
  const required = ['TRINDADE_SERVICE_TOKEN', 'FB_DATABASE'];
  const missing = required.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`faltan variables de entorno: ${missing.join(', ')}`);
  }
  return {
    /** La base pública de la API de Trindade (sin barra final). */
    apiUrl: (env.TRINDADE_API_URL || 'https://trindademasas.duckdns.org').replace(/\/+$/, ''),
    /** El token de servicio de la ingesta (alcance stock_snapshots:ingest). Solo vive aquí. */
    serviceToken: env.TRINDADE_SERVICE_TOKEN,
    firebird: {
      host: env.FB_HOST || '192.168.25.250',
      port: Number(env.FB_PORT || 3050),
      /** La ruta de la base tal como el cliente del ERP la pide al servidor (vista en la captura). */
      database: env.FB_DATABASE,
      user: env.FB_USER || '',
      password: env.FB_PASSWORD || '',
    },
    /** Horario de planta en America/Sao_Paulo: fuera de esta ventana el ciclo no lee ni publica. */
    plantHours: {
      startHour: Number(env.PLANT_START_HOUR || 6),
      endHour: Number(env.PLANT_END_HOUR || 18),
      /** Días laborables ISO (1 = lunes … 7 = domingo). */
      weekdays: (env.PLANT_WEEKDAYS || '1,2,3,4,5').split(',').map((d) => Number(d.trim())),
    },
  };
}
