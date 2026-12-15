// Puente Aero32 · Trindade Massas · v2.3.0
//
// La web no puede hablar con el ERP desde HTTPS: el navegador bloquea el contenido mixto y la red de
// la fábrica es HTTP dentro de la LAN. Por eso la página pide un ticket de un solo uso al backend y
// abre este script, que es el único proceso que hace los POST contra la planta:
//
//   scriptable:///run/Aero32Bridge?ticket=<ticket>&ticketUrl=<url-encoded>
//
// v2.3.0 fija los destinos: el ticket sólo se canjea en la URL exacta de Trindade, el sobre se
// valida entero antes del primer POST (callback de lista blanca con aero_attempt, resultUrl exacto,
// endpoint ERP de la planta según la acción, headers exactos, cuerpos certificados y steps espejo
// + lectura del lado correcto) y cualquier desvío se rechaza sin llamar al ERP. Un puente viejo
// sigue recibiendo el ticketUrl y un sobre compatible, pero no fija destinos: hay que recopiarlo.
//
// Mensajes PR11: código estable, destino seguro, HTTP status, índice del cuerpo, lado E/S y si una
// escritura quedó incierta. Nunca viajan ticket, encabezados ni credenciales en callbacks/resultados.

const VERSION_PUENTE = '2.3.0';
const ORIGEN_TRINDADE = 'https://trindademasas.duckdns.org';
const URL_CANJE = ORIGEN_TRINDADE + '/api/integration/aero/bridge-tickets/redeem';
const URL_RESULTADO = ORIGEN_TRINDADE + '/api/integration/aero/bridge-tickets/result';
const BASE_ERP = 'http://192.168.25.250:1453/api';
const ENDPOINTS_ERP = {
  entrada: BASE_ERP + '/entradasitem',
  entrada_lote: BASE_ERP + '/entradasitem',
  saida: BASE_ERP + '/saidasitem',
  movimentos: BASE_ERP + '/movimentoitem?_method=PATCH',
  test: BASE_ERP + '/usuarios',
};
const RUTAS_CALLBACK = [
  '/massas-launch',
  '/massas-history',
  '/salida',
  '/salida-history',
  '/reports',
  '/estoque',
  '/admin',
];

const TITULO = 'Trindade';
const TIEMPO_LIMITE = 10;
const LIMITE_BYTES_RESULTADO = 2 * 1024 * 1024;
const LIMITE_DETALLE = 240;

function avisar(mensaje) {
  const alerta = new Alert();
  alerta.title = TITULO;
  alerta.message = mensaje;
  alerta.addAction('Cerrar');
  return alerta.present();
}

function detalleSeguro(valor) {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  return texto ? texto.slice(0, LIMITE_DETALLE) : null;
}

function destinoSeguro(url) {
  const texto = String(url || '');
  const coincidencia = texto.match(/^(https?):\/\/(?:[^/@?#]+@)?([^/?#]+)(\/[^?#]*)?/i);
  if (!coincidencia) return null;
  const ruta = (coincidencia[3] || '').replace(/\/+$/, '');
  return coincidencia[1].toLowerCase() + '://' + coincidencia[2] + ruta;
}

function estadoHttp(pedido) {
  const estado = pedido && pedido.response ? pedido.response.statusCode : null;
  return typeof estado === 'number' && isFinite(estado) ? estado : null;
}

function codigoDeRed(error) {
  const mensaje = error && error.message ? String(error.message).toLowerCase() : '';
  if (
    mensaje.indexOf('timed out') !== -1 ||
    mensaje.indexOf('timeout') !== -1 ||
    mensaje.indexOf('tempo esgotado') !== -1
  ) {
    return 'erp_timeout';
  }
  return 'erp_unreachable';
}

function errorEstructurado(datos) {
  const salida = {
    success: false,
    code: datos.code,
    message: detalleSeguro(datos.message) || datos.code,
  };
  const destino = destinoSeguro(datos.endpoint);
  if (destino) salida.endpoint = destino;
  if (typeof datos.httpStatus === 'number') salida.httpStatus = datos.httpStatus;
  if (typeof datos.bodyIndex === 'number') salida.bodyIndex = datos.bodyIndex;
  if (datos.side === 'E' || datos.side === 'S') salida.side = datos.side;
  if (datos.uncertain) salida.uncertain = true;
  const detalle = detalleSeguro(datos.detail);
  if (detalle && detalle !== salida.message) salida.detail = detalle;
  return salida;
}

function abrirCallbackError(callbackUrl, datos) {
  const error = errorEstructurado(datos);
  let url =
    callbackUrl +
    '&aero_error=' +
    encodeURIComponent(error.code) +
    '&aero_msg=' +
    encodeURIComponent(error.message);
  if (error.endpoint) url += '&aero_endpoint=' + encodeURIComponent(error.endpoint);
  if (typeof error.httpStatus === 'number') url += '&aero_http_status=' + error.httpStatus;
  if (typeof error.bodyIndex === 'number') url += '&aero_body_index=' + error.bodyIndex;
  if (error.side) url += '&aero_side=' + error.side;
  if (error.uncertain) url += '&aero_uncertain=1';
  url += '&aero_bridge=' + VERSION_PUENTE;
  Safari.open(url);
}

function ladoDelCuerpo(cuerpo) {
  try {
    const parsed = JSON.parse(cuerpo);
    return parsed && (parsed.ENTSAI === 'E' || parsed.ENTSAI === 'S') ? parsed.ENTSAI : null;
  } catch (error) {
    return null;
  }
}

function esEscritura(url) {
  return /entradasitem|saidasitem/i.test(String(url || ''));
}

// ---- Validación v2.3.0: nada de esto hace red; todo rechazo es antes del primer POST al ERP ----

function esObjetoPlano(valor) {
  return Boolean(valor) && typeof valor === 'object' && !Array.isArray(valor);
}

function clavesExactas(objeto, obligatorias, opcionales) {
  const claves = Object.keys(objeto);
  for (let i = 0; i < obligatorias.length; i += 1) {
    if (claves.indexOf(obligatorias[i]) === -1) return false;
  }
  const permitidas = obligatorias.concat(opcionales || []);
  for (let i = 0; i < claves.length; i += 1) {
    if (permitidas.indexOf(claves[i]) === -1) return false;
  }
  return true;
}

function fechaValida(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const partes = texto.split('-');
  const anio = Number(partes[0]);
  const mes = Number(partes[1]);
  const dia = Number(partes[2]);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  return fecha.getUTCFullYear() === anio && fecha.getUTCMonth() === mes - 1 && fecha.getUTCDate() === dia;
}

function decodificar(texto) {
  try {
    return decodeURIComponent(String(texto).replace(/\+/g, ' '));
  } catch (error) {
    return null;
  }
}

/**
 * Callback válido: origen exacto, ruta de lista blanca, query sin duplicados, claves propias
 * acotadas y los tres parámetros del servidor al final en orden aero_attempt, aero_action y aero_data
 * con aero_data vacío. Devuelve { accion, attemptId } o null.
 */
function validarCallback(callback) {
  if (typeof callback !== 'string' || callback.indexOf('#') !== -1) return null;
  if (callback.indexOf(ORIGEN_TRINDADE + '/') !== 0) return null;
  const resto = callback.slice(ORIGEN_TRINDADE.length);
  const corte = resto.indexOf('?');
  if (corte === -1) return null;
  const ruta = resto.slice(0, corte);
  if (RUTAS_CALLBACK.indexOf(ruta) === -1 && !/^\/reports\/\d+(\/edit)?$/.test(ruta)) return null;
  const pares = resto.slice(corte + 1).split('&');
  if (pares.length < 3) return null;
  const vistos = {};
  const valores = {};
  const orden = [];
  for (let i = 0; i < pares.length; i += 1) {
    const igual = pares[i].indexOf('=');
    if (igual <= 0) return null;
    const clave = decodificar(pares[i].slice(0, igual));
    const valor = decodificar(pares[i].slice(igual + 1));
    if (clave === null || valor === null || vistos[clave]) return null;
    vistos[clave] = true;
    valores[clave] = valor;
    orden.push(clave);
  }
  const ultimas = orden.slice(-3);
  if (ultimas[0] !== 'aero_attempt' || ultimas[1] !== 'aero_action' || ultimas[2] !== 'aero_data') return null;
  if (valores.aero_data !== '') return null;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(valores.aero_attempt)) return null;
  if (!Object.prototype.hasOwnProperty.call(ENDPOINTS_ERP, valores.aero_action)) return null;
  for (let i = 0; i < orden.length - 3; i += 1) {
    const clave = orden[i];
    const valor = valores[clave];
    if (clave === 'date') {
      if (!fechaValida(valor)) return null;
    } else if (clave === 'tab') {
      if (valor !== 'integration') return null;
    } else if (clave === 'saida_attempt' || clave === 'movimentos_attempt') {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(valor)) return null;
    } else {
      return null;
    }
  }
  return { accion: valores.aero_action, attemptId: valores.aero_attempt };
}

function headersValidos(headers) {
  if (!esObjetoPlano(headers)) return false;
  if (!clavesExactas(headers, ['Authorization', 'Content-Type', 'Accept'])) return false;
  if (headers['Content-Type'] !== 'application/json' || headers.Accept !== 'application/json') return false;
  const auth = headers.Authorization;
  return typeof auth === 'string' && /^Basic [A-Za-z0-9+/]+={0,2}$/.test(auth) && auth.length <= 4096;
}

function cuerpoObjeto(cuerpo) {
  if (typeof cuerpo !== 'string' || cuerpo.length === 0 || cuerpo.length > 65536) return null;
  try {
    const parsed = JSON.parse(cuerpo);
    return esObjetoPlano(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
}

function cantidadValida(valor) {
  return typeof valor === 'number' && isFinite(valor) && Math.floor(valor) === valor && valor > 0 && valor <= 100000000;
}

function cuerpoMasasValido(cuerpo) {
  const o = cuerpoObjeto(cuerpo);
  if (!o) return null;
  if (!clavesExactas(o, ['PRO_COD', 'PRO_DES', 'PRO_QTD', 'PRO_CST', 'ENT_DTA', 'ENT_USU', 'ENT_SER', 'ENT_DTANOT', 'ENT_DTMOVI', 'ENT_OBS', 'LOTES'])) return null;
  if (!/^\d{6}$/.test(o.PRO_COD)) return null;
  if (typeof o.PRO_DES !== 'string' || !o.PRO_DES.trim() || o.PRO_DES.length > 200) return null;
  if (!cantidadValida(o.PRO_QTD) || o.PRO_CST !== '000') return null;
  if (!fechaValida(o.ENT_DTA) || o.ENT_DTANOT !== o.ENT_DTA || o.ENT_DTMOVI !== o.ENT_DTA) return null;
  if (typeof o.ENT_USU !== 'string' || !o.ENT_USU.trim() || o.ENT_USU !== o.ENT_USU.toUpperCase() || o.ENT_USU.length > 100) return null;
  if (o.ENT_SER !== 'APL') return null;
  if (typeof o.ENT_OBS !== 'string' || !/^Trindade #\d+(, #\d+)*$/.test(o.ENT_OBS)) return null;
  if (!Array.isArray(o.LOTES) || o.LOTES.length !== 0) return null;
  return o;
}

function cuerpoSalidaValido(cuerpo) {
  const o = cuerpoObjeto(cuerpo);
  if (!o) return null;
  if (!clavesExactas(o, ['PRO_COD', 'PRO_DES', 'PRO_QTD', 'PED_DTA', 'PED_USU', 'PED_SER', 'PED_DTANOT', 'PED_OBS', 'LOTES'])) return null;
  if (!/^\d{6}$/.test(o.PRO_COD)) return null;
  if (typeof o.PRO_DES !== 'string' || !o.PRO_DES.trim() || o.PRO_DES.length > 200) return null;
  if (!cantidadValida(o.PRO_QTD)) return null;
  if (!fechaValida(o.PED_DTA) || o.PED_DTANOT !== o.PED_DTA) return null;
  if (typeof o.PED_USU !== 'string' || !o.PED_USU.trim() || o.PED_USU !== o.PED_USU.toUpperCase() || o.PED_USU.length > 100) return null;
  if (o.PED_SER !== 'APL' || o.PED_OBS !== 'Saida de insumos via Trindade') return null;
  if (!Array.isArray(o.LOTES) || o.LOTES.length !== 0) return null;
  return o;
}

function cuerpoMovimientosValido(cuerpo) {
  const o = cuerpoObjeto(cuerpo);
  if (!o) return null;
  if (!clavesExactas(o, ['_method', 'CODFOR', 'NOMUSU', 'CODPRO', 'DTINI', 'DTFIM', 'ENTSAI'])) return null;
  if (o._method !== 'PATCH' || o.CODFOR !== null || o.NOMUSU !== null || o.CODPRO !== null) return null;
  if (!fechaValida(o.DTINI) || o.DTFIM !== o.DTINI) return null;
  if (o.ENTSAI !== 'E' && o.ENTSAI !== 'S') return null;
  return o;
}

function cuerposDe(nivel) {
  return Array.isArray(nivel.bodies) ? nivel.bodies : null;
}

/** Cuerpos de escritura/lectura según la acción, con conteos exactos del contrato certificado. */
function cuerposValidos(accion, nivel) {
  const bodies = cuerposDe(nivel);
  if (accion === 'test') {
    if (bodies !== null) return null;
    const o = cuerpoObjeto(nivel.body);
    return o && Object.keys(o).length === 0 ? [nivel.body] : null;
  }
  if (accion === 'entrada') {
    if (bodies !== null) return null;
    return cuerpoMasasValido(nivel.body) ? [nivel.body] : null;
  }
  if (accion === 'entrada_lote') {
    if (!bodies || bodies.length < 2 || bodies.length > 8 || bodies[0] !== nivel.body) return null;
    let fecha = null;
    for (let i = 0; i < bodies.length; i += 1) {
      const o = cuerpoMasasValido(bodies[i]);
      if (!o) return null;
      if (fecha === null) fecha = o.ENT_DTA;
      else if (o.ENT_DTA !== fecha) return null;
    }
    return bodies;
  }
  if (accion === 'saida') {
    const lista = bodies === null ? [nivel.body] : bodies;
    if (lista.length < 1 || lista.length > 8) return null;
    if (bodies !== null && (bodies.length < 2 || bodies[0] !== nivel.body)) return null;
    let fecha = null;
    for (let i = 0; i < lista.length; i += 1) {
      const o = cuerpoSalidaValido(lista[i]);
      if (!o) return null;
      if (fecha === null) fecha = o.PED_DTA;
      else if (o.PED_DTA !== fecha) return null;
    }
    return lista;
  }
  if (accion === 'movimentos') {
    const lista = bodies === null ? [nivel.body] : bodies;
    if (lista.length < 1 || lista.length > 2) return null;
    if (bodies !== null && (bodies.length !== 2 || bodies[0] !== nivel.body)) return null;
    const lados = {};
    let fecha = null;
    for (let i = 0; i < lista.length; i += 1) {
      const o = cuerpoMovimientosValido(lista[i]);
      if (!o || lados[o.ENTSAI]) return null;
      lados[o.ENTSAI] = true;
      if (fecha === null) fecha = o.DTINI;
      else if (o.DTINI !== fecha) return null;
    }
    return lista;
  }
  return null;
}

function fechaEscritura(accion, cuerpos) {
  const o = cuerpoObjeto(cuerpos[0]);
  if (!o) return null;
  return accion === 'saida' ? o.PED_DTA : o.ENT_DTA;
}

/**
 * Sobre completo válido o null. La acción sale del callback validado; url, resultUrl, headers,
 * cuerpos y steps tienen que coincidir con esa acción y con los destinos fijados.
 */
function validarSobre(sobre) {
  if (!esObjetoPlano(sobre)) return null;
  if (!clavesExactas(sobre, ['attemptId', 'url', 'method', 'headers', 'body', 'callback', 'resultUrl'], ['bodies', 'steps'])) return null;
  if (typeof sobre.attemptId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sobre.attemptId)) return null;
  const callback = validarCallback(sobre.callback);
  if (!callback || callback.attemptId !== sobre.attemptId) return null;
  const accion = callback.accion;
  if (sobre.resultUrl !== URL_RESULTADO) return null;
  if (sobre.url !== ENDPOINTS_ERP[accion] || sobre.method !== 'POST') return null;
  if (!headersValidos(sobre.headers)) return null;
  const cuerpos = cuerposValidos(accion, sobre);
  if (!cuerpos) return null;
  let total = 0;
  for (let i = 0; i < cuerpos.length; i += 1) total += cuerpos[i].length;
  if (total > 262144) return null;

  const esEscrituraAccion = accion === 'entrada' || accion === 'entrada_lote' || accion === 'saida';
  if (!esEscrituraAccion) {
    if (sobre.steps !== undefined) return null;
    return { accion: accion };
  }
  if (!Array.isArray(sobre.steps) || sobre.steps.length !== 2) return null;
  const paso1 = sobre.steps[0];
  const paso2 = sobre.steps[1];
  if (!esObjetoPlano(paso1) || !esObjetoPlano(paso2)) return null;
  if (!clavesExactas(paso1, ['url', 'method', 'headers', 'body'], ['bodies'])) return null;
  if (!clavesExactas(paso2, ['url', 'method', 'headers', 'body'], ['bodies'])) return null;
  if (paso1.url !== sobre.url || paso1.method !== 'POST' || paso1.body !== sobre.body) return null;
  if (JSON.stringify(paso1.headers) !== JSON.stringify(sobre.headers)) return null;
  if (JSON.stringify(paso1.bodies || null) !== JSON.stringify(sobre.bodies || null)) return null;
  if (paso2.url !== ENDPOINTS_ERP.movimentos || paso2.method !== 'POST' || paso2.bodies !== undefined) return null;
  if (JSON.stringify(paso2.headers) !== JSON.stringify(sobre.headers)) return null;
  const lectura = cuerpoMovimientosValido(paso2.body);
  if (!lectura) return null;
  const ladoEsperado = accion === 'saida' ? 'S' : 'E';
  if (lectura.ENTSAI !== ladoEsperado) return null;
  if (lectura.DTINI !== fechaEscritura(accion, cuerpos)) return null;
  return { accion: accion };
}

const parametros = (args && args.queryParameters) || {};
const ticket = parametros.ticket;
const ticketUrl = parametros.ticketUrl;

if (
  typeof ticket !== 'string' ||
  !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
  ticketUrl !== URL_CANJE
) {
  await avisar(
    'El puente rechazó el ticket porque su dirección de canje no es la fijada de Trindade (bridge_untrusted_ticket_url). No se llamó al ERP ni se abrió ninguna página. Recopiá Aero32Bridge v2.3.0 e iniciá la acción de nuevo.',
  );
  Script.complete();
  return;
}

let sobre = null;
let estadoCanje = null;
let errorCanje = null;
try {
  const canje = new Request(ticketUrl);
  canje.method = 'POST';
  canje.headers = { 'X-Trindade-Ticket': ticket, Accept: 'application/json' };
  canje.allowInsecureRequest = false;
  canje.timeoutInterval = TIEMPO_LIMITE;
  const textoCanje = await canje.loadString();
  estadoCanje = estadoHttp(canje);
  try {
    sobre = JSON.parse(textoCanje);
  } catch (error) {
    sobre = null;
    errorCanje = detalleSeguro(textoCanje);
  }
} catch (error) {
  sobre = null;
  errorCanje = error && error.message ? String(error.message) : 'Error al canjear el ticket';
}

if (!sobre || (estadoCanje && estadoCanje >= 400)) {
  const mensaje =
    (sobre && typeof sobre.message === 'string' && sobre.message) ||
    errorCanje ||
    'La Trindade no entregó un sobre válido para llamar al ERP.';
  if (sobre && validarCallback(sobre.callback)) {
    abrirCallbackError(sobre.callback, {
      code: 'ticket_redeem_failed',
      message: mensaje,
      endpoint: ticketUrl,
      httpStatus: estadoCanje,
    });
  } else {
    await avisar(
      'No se pudo canjear el ticket del puente (ticket_redeem_failed' +
        (estadoCanje ? ', HTTP ' + estadoCanje : '') +
        '). No se llamó al ERP. Volvé a la página e iniciá la acción de nuevo.',
    );
  }
  Script.complete();
  return;
}

const sobreValidado = validarSobre(sobre);
if (!sobreValidado) {
  const datosRechazo = {
    code: 'bridge_envelope_rejected',
    message:
      'El puente rechazó el sobre del servidor porque no coincidía con el destino fijado, así que no llamó al ERP. Recopiá Aero32Bridge v2.3.0 e iniciá la acción otra vez.',
  };
  if (validarCallback(sobre.callback)) {
    abrirCallbackError(sobre.callback, datosRechazo);
  } else {
    await avisar(datosRechazo.message + ' (bridge_envelope_rejected)');
  }
  Script.complete();
  return;
}

async function enviarCuerpo(url, method, headers, cuerpo, indice) {
  const pedido = new Request(url);
  pedido.method = method || 'POST';
  pedido.headers = headers;
  pedido.body = cuerpo;
  pedido.allowInsecureRequest = true;
  pedido.timeoutInterval = TIEMPO_LIMITE;
  const texto = await pedido.loadString();
  const estado = estadoHttp(pedido);
  let parsed = null;
  try {
    parsed = JSON.parse(texto);
  } catch (error) {
    parsed = null;
  }

  if (estado && estado >= 400) {
    const mensaje =
      parsed && typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : detalleSeguro(texto) || 'El ERP respondió con error HTTP ' + estado;
    return errorEstructurado({
      code: 'erp_http_error',
      message: mensaje,
      detail: detalleSeguro(texto),
      endpoint: url,
      httpStatus: estado,
      bodyIndex: indice,
      side: ladoDelCuerpo(cuerpo),
      uncertain: esEscritura(url),
    });
  }

  if (parsed && typeof parsed === 'object') {
    if (parsed.success !== true && estado) parsed.httpStatus = estado;
    return parsed;
  }

  const detalle = detalleSeguro(texto);
  return errorEstructurado({
    code: 'bridge_unreadable',
    message: detalle || 'Error al enviar al ERP',
    detail: detalle,
    endpoint: url,
    httpStatus: estado,
    bodyIndex: indice,
    side: ladoDelCuerpo(cuerpo),
    uncertain: esEscritura(url),
  });
}

async function sendPostBatch(url, method, headers, bodies, callbackUrl) {
  const responses = [];
  for (let indice = 0; indice < bodies.length; indice += 1) {
    try {
      responses.push(await enviarCuerpo(url, method, headers, bodies[indice], indice));
    } catch (error) {
      const estructurado = errorEstructurado({
        code: codigoDeRed(error),
        message: error && error.message ? String(error.message) : 'Error al enviar al ERP',
        endpoint: url,
        bodyIndex: indice,
        side: ladoDelCuerpo(bodies[indice]),
        uncertain: esEscritura(url),
      });
      if (indice === 0) {
        // El primer cuerpo prueba el alcance. Se devuelve la causa real (timeout o inalcanzable),
        // no siempre «Wi-Fi»: un timeout de escritura puede haber grabado en el ERP.
        abrirCallbackError(callbackUrl, estructurado);
        Script.complete();
        return { aborted: true, responses: [] };
      }
      responses.push(estructurado);
    }
  }
  return { aborted: false, responses };
}

function parseBatchResponses(responses) {
  return responses.length === 1 ? responses[0] : responses;
}

let datoResultado = null;

if (Array.isArray(sobre.steps) && sobre.steps.length > 0) {
  const pasoLanzamiento = sobre.steps[0];
  const cuerposLanzamiento =
    Array.isArray(pasoLanzamiento.bodies) && pasoLanzamiento.bodies.length > 0
      ? pasoLanzamiento.bodies
      : [pasoLanzamiento.body];
  const batchLanzamiento = await sendPostBatch(
    pasoLanzamiento.url,
    pasoLanzamiento.method || 'POST',
    pasoLanzamiento.headers || sobre.headers,
    cuerposLanzamiento,
    sobre.callback,
  );
  if (batchLanzamiento.aborted) {
    return;
  }
  const launch = parseBatchResponses(batchLanzamiento.responses);

  let read = null;
  if (sobre.steps.length > 1) {
    const pasoLectura = sobre.steps[1];
    try {
      read = await enviarCuerpo(
        pasoLectura.url,
        pasoLectura.method || 'POST',
        pasoLectura.headers || sobre.headers,
        pasoLectura.body,
        0,
      );
      if (read && read.success !== true && !read.code) {
        read = errorEstructurado({
          code: 'movements_unreadable',
          message: read.message || 'Error al leer movimentos del ERP',
          endpoint: pasoLectura.url,
          side: ladoDelCuerpo(pasoLectura.body),
        });
      }
    } catch (error) {
      // Un fallo en la lectura no anula el resultado del lanzamiento ya registrado.
      read = errorEstructurado({
        code: codigoDeRed(error),
        message: error && error.message ? String(error.message) : 'Error al leer movimentos del ERP',
        endpoint: pasoLectura.url,
        side: ladoDelCuerpo(pasoLectura.body),
      });
    }
  }

  datoResultado = { launch, read };

  try {
    const longitudSerializada = JSON.stringify({ data: datoResultado }).length;
    if (longitudSerializada > LIMITE_BYTES_RESULTADO) {
      datoResultado = {
        launch,
        read: errorEstructurado({
          code: 'read_omitted_too_large',
          message: 'La lectura automática se omitió porque el resultado superaba el límite de guardado.',
        }),
      };
    }
  } catch (error) {
    // Si la serialización fallara, se continúa con datoResultado
  }
} else {
  const cuerpos = Array.isArray(sobre.bodies) && sobre.bodies.length > 0 ? sobre.bodies : [sobre.body];
  const batchLegacy = await sendPostBatch(sobre.url, 'POST', sobre.headers, cuerpos, sobre.callback);
  if (batchLegacy.aborted) {
    return;
  }
  datoResultado = parseBatchResponses(batchLegacy.responses);

  if (cuerpos.length > 1 && /movimentoitem/i.test(String(sobre.url))) {
    const partes = Array.isArray(datoResultado) ? datoResultado : [datoResultado];
    const todasListas = partes.every(function (parte) {
      return parte && parte.success === true && Array.isArray(parte.data);
    });
    if (todasListas) {
      let asientos = [];
      let saltados = 0;
      for (let indice = 0; indice < partes.length; indice += 1) {
        asientos = asientos.concat(partes[indice].data);
        if (typeof partes[indice].skipped === 'number' && isFinite(partes[indice].skipped)) {
          saltados += partes[indice].skipped;
        }
      }
      datoResultado = { success: true, data: asientos, skipped: saltados };
    } else {
      const indiceFallado = partes.findIndex(function (parte) {
        return !parte || parte.success !== true || !Array.isArray(parte.data);
      });
      const fallado = indiceFallado >= 0 ? partes[indiceFallado] : null;
      datoResultado = errorEstructurado({
        code: 'movements_side_failed',
        message:
          fallado && typeof fallado.message === 'string' && fallado.message.trim()
            ? fallado.message
            : 'movements_unreadable',
        detail: fallado && fallado.detail ? fallado.detail : null,
        endpoint: fallado && fallado.endpoint ? fallado.endpoint : sobre.url,
        httpStatus: fallado && typeof fallado.httpStatus === 'number' ? fallado.httpStatus : null,
        bodyIndex: indiceFallado >= 0 ? indiceFallado : null,
        side: indiceFallado === 1 ? 'S' : indiceFallado === 0 ? 'E' : null,
      });
    }
  }
}

if (sobre.resultUrl) {
  const urlResultado = URL_RESULTADO;

  let estadoGuardado = null;
  let errorGuardado = null;
  try {
    const envioResultado = new Request(urlResultado);
    envioResultado.method = 'POST';
    envioResultado.headers = {
      'X-Trindade-Ticket': ticket,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    envioResultado.body = JSON.stringify({ data: datoResultado });
    envioResultado.allowInsecureRequest = false;
    envioResultado.timeoutInterval = TIEMPO_LIMITE;
    const textoGuardado = await envioResultado.loadString();
    estadoGuardado = estadoHttp(envioResultado);
    if (estadoGuardado && estadoGuardado >= 400) {
      errorGuardado = detalleSeguro(textoGuardado) || 'La Trindade rechazó guardar el resultado.';
    }
  } catch (error) {
    errorGuardado = error && error.message ? String(error.message) : 'Error al guardar el resultado';
  }

  if (errorGuardado) {
    const accion = (String(sobre.callback).match(/[?&]aero_action=([^&]+)/) || [])[1] || '';
    abrirCallbackError(sobre.callback, {
      code: 'result_not_stored',
      message: errorGuardado,
      endpoint: urlResultado,
      httpStatus: estadoGuardado,
      uncertain: accion === 'entrada' || accion === 'entrada_lote' || accion === 'saida',
    });
  } else {
    Safari.open(sobre.callback + '&aero_result=stored&aero_bridge=' + VERSION_PUENTE);
  }
} else {
  const resultadoTexto = typeof datoResultado === 'string' ? datoResultado : JSON.stringify(datoResultado);
  Safari.open(sobre.callback + encodeURIComponent(resultadoTexto) + '&aero_bridge=' + VERSION_PUENTE);
}
Script.complete();
