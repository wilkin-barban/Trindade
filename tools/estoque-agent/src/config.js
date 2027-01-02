/**
 * La configuración del agente, toda por variables de entorno: el agente no guarda estado ni
 * configuración en archivos propios, así que lo que no venga del entorno no existe para él.
 *
 * AUTENTICACIÓN FIREBIRD: la captura del tráfico del 2026-12-30 confirma que el ERP habla
 * Firebird 2.5.8 directo (puerto 3050, base /aero32/aerosml/aerosml.gdb, dialecto 1, charset
 * ISO8859_1) y que no hay ruta MySQL ni HTTP para los saldos. Tampoco hay administración del
 * servidor para crear un usuario de solo lectura: la empresa de soporte del ERP ya no existe y
 * quien trabaja el sistema es Wilkin. La credencial llega por entorno en una de dos formas
 * excluyentes:
 *
 *   - FB_PASSWORD: la contraseña plana (el driver calcula el isc_dpb_password_enc como siempre).
 *   - FB_PASSWORD_ENC: el valor isc_dpb_password_enc ya calculado, tal como viaja en el attach
 *     del cliente del ERP; el driver parcheado lo inyecta en el DPB sin recalcularlo (modo
 *     replay — ver PATCHES.md). Es un secreto equivalente a la contraseña: vive solo como
 *     variable de entorno de máquina en la PC, nunca en el repo ni en los logs.
 *
 * Con las dos a la vez la configuración es ambigua y se rechaza; sin ninguna no hay attach
 * posible y también se rechaza. Ningún error de este módulo incluye el valor de una credencial.
 */
export function loadConfig(env = process.env) {
  const required = ['TRINDADE_SERVICE_TOKEN', 'FB_DATABASE'];
  const missing = required.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(`faltan variables de entorno: ${missing.join(', ')}`);
  }
  const user = (env.FB_USER || '').trim();
  if (!user) {
    throw new Error('falta FB_USER: el attach Firebird necesita el usuario del ERP');
  }
  const password = env.FB_PASSWORD || '';
  const passwordEnc = env.FB_PASSWORD_ENC || '';
  if (password && passwordEnc) {
    throw new Error(
      'FB_PASSWORD y FB_PASSWORD_ENC son excluyentes: configura una sola credencial Firebird',
    );
  }
  if (!password && !passwordEnc) {
    throw new Error('falta la credencial Firebird: configura FB_PASSWORD o FB_PASSWORD_ENC');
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
      user,
      password,
      /** El isc_dpb_password_enc ya calculado (modo replay); '' cuando la credencial es la plana. */
      passwordEnc,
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
