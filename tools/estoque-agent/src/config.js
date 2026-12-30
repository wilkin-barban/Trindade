/**
 * La configuración del agente, toda por variables de entorno: el agente no guarda estado ni
 * configuración en archivos propios, así que lo que no venga del entorno no existe para él.
 *
 * ⚠ AUTENTICACIÓN FIREBIRD EN PAUSA (premisa del 2026-12-30): no se puede crear el usuario
 * TRINDADE_SYNC en el servidor del ERP — la empresa solo pone la PC de Trindade — y hay una
 * investigación en curso sobre qué vía de acceso a Firebird queda con solo la PC. Este módulo
 * recibe las credenciales por entorno (FB_USER / FB_PASSWORD) sin suponer qué usuario será ni
 * cómo se obtendrá: el mecanismo definitivo se cierra cuando la investigación concluya, y hasta
 * entonces el agente NO se instala.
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
      /** La base del ERP es de dialecto 1 (lo fijó la calibración de la captura). */
      dialect: Number(env.FB_DIALECT || 1),
      /** El texto del ERP viene en WIN1252; se transcodifica en el borde (firebird.js). */
      charset: env.FB_CHARSET || 'WIN1252',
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
