// Puente Aero32 · Trindade Massas · v2.2.0
//
// La web no puede hablar con el ERP desde HTTPS: el navegador bloquea el contenido mixto y la red de
// la fábrica es HTTP dentro de la LAN. Por eso la página pide un ticket de un solo uso al backend y
// abre este script, que es el único proceso que hace los POST contra la planta:
//
//   scriptable:///run/Aero32Bridge?ticket=<ticket>&ticketUrl=<url-encoded>
//
// El ticket viaja en la URL del deep link, no en este archivo. Acá sólo se canjea: el servidor
// responde el sobre { url, headers, body, bodies?, callback, steps? } y el script lo reenvía tal cual.
// Si el sobre trae `steps`, ejecuta cada paso en orden en el mismo viaje (lanzamiento y lectura del día)
// y devuelve un resultado compuesto { launch, read }. Si no trae `steps`, ejecuta el sobre simple legacy.
//
// Desde v2.1.0 el Relatório pide los dos lados del día en un solo ticket: `bodies` trae el pedido de
// entradas y el de salidas por separado, porque Aero32 no sabe leer un `ENTSAI` abierto. Cuando llegan dos
// cuerpos de movimientos, el script une las dos listas y guarda un único resultado `{ success, data, skipped }`
// que la página lee como el día entero. Un guion viejo que ignore `bodies` completa sólo las entradas y no rompe.
//
// v2.2.0 dice la verdad de cada fallo sin filtrar secretos: código estable, destino seguro
// (esquema/host/puerto/ruta), HTTP status si Scriptable lo expone, índice del cuerpo, lado E/S en
// movimientos y si una escritura quedó incierta. Nunca viajan ticket, encabezados ni credenciales
// en el callback ni en el resultado guardado.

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

const parametros = (args && args.queryParameters) || {};
const ticket = parametros.ticket;
const ticketUrl = parametros.ticketUrl;

if (!ticket || !ticketUrl) {
  await avisar(
    'Falta el ticket del puente (ticket_missing). Volvé a la página de Trindade e iniciá la acción de nuevo; no se llamó al ERP.',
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
  canje.allowInsecureRequest = true;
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

if (!sobre || !sobre.url || !sobre.callback || (estadoCanje && estadoCanje >= 400)) {
  const mensaje =
    (sobre && typeof sobre.message === 'string' && sobre.message) ||
    errorCanje ||
    'La Trindade no entregó un sobre válido para llamar al ERP.';
  if (sobre && sobre.callback) {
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
  let urlResultado = sobre.resultUrl;
  if (!/^https?:\/\//i.test(urlResultado)) {
    const origen = (ticketUrl.match(/^(https?:\/\/[^\/]+)/) || [])[1] || '';
    urlResultado = origen + (urlResultado.startsWith('/') ? '' : '/') + urlResultado;
  }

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
    envioResultado.allowInsecureRequest = true;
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
    Safari.open(sobre.callback + '&aero_result=stored');
  }
} else {
  const resultadoTexto = typeof datoResultado === 'string' ? datoResultado : JSON.stringify(datoResultado);
  Safari.open(sobre.callback + encodeURIComponent(resultadoTexto));
}
Script.complete();
