/**
 * PIN de administrador por correo — Asistente IA Enfermería Cuba
 * Servidor mínimo en Google Apps Script (cuenta de Jordanys).
 *
 * Seguridad:
 * - El PIN SOLO se envía al correo fijo CORREO_ADMIN. El cliente nunca
 *   elige destinatario y nunca recibe el PIN (ni en claro ni hasheado).
 * - En el servidor se guarda solo HMAC-SHA256(PIN) con secreto propio.
 * - PIN de 4 dígitos, caduca a los 5 minutos, 3 intentos y bloqueo.
 *   El bloqueo se levanta solo desde el enlace enviado al correo fijo
 *   (o pasadas 24 h), así un atacante no puede desbloquearlo.
 * - Sesión vinculada a un dispositivo: token firmado HMAC con id de
 *   sesión comprobado en servidor. Si hay sesión en otro dispositivo,
 *   verificar el PIN NO la cierra: hace falta pulsar «Expulsar
 *   administrador» (acción expulsar) para sustituirla.
 * - Antiabuso del endpoint público: espera de 60 s entre envíos,
 *   máximo 6 PIN/hora y 20/día, registro de accesos.
 * - Sin secretos en este código: el secreto de firma se genera solo
 *   la primera vez y queda en las propiedades del script.
 */

var CORREO_ADMIN = 'franksofia2000@gmail.com';
var PIN_CADUCA_MS = 5 * 60 * 1000;
var MAX_INTENTOS = 3;
var ESPERA_ENTRE_ENVIOS_MS = 60 * 1000;
var MAX_ENVIOS_HORA = 6;
var MAX_ENVIOS_DIA = 20;
var BLOQUEO_MS = 24 * 60 * 60 * 1000;
var SESION_CADUCA_MS = 90 * 24 * 60 * 60 * 1000;
var TOKEN_EXPULSAR_MS = 10 * 60 * 1000;

/* ---------- entrada HTTP ---------- */

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var datos = {};
    try { datos = JSON.parse(e.postData.contents || '{}'); } catch (err) { datos = {}; }
    var accion = String(datos.accion || '');
    if (accion === 'solicitarPin') return json_(solicitarPin_(datos));
    if (accion === 'verificarPin') return json_(verificarPin_(datos));
    if (accion === 'expulsar') return json_(expulsar_(datos));
    if (accion === 'cerrarSesion') return json_(cerrarSesion_(datos));
    if (accion === 'estado') return json_(estado_(datos));
    return json_({ ok: false, motivo: 'accion_desconocida' });
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  // Enlace de desbloqueo que solo llega al correo fijo del administrador.
  var token = e && e.parameter ? String(e.parameter.desbloquear || '') : '';
  if (!token) return HtmlService.createHtmlOutput('<p>Servicio de PIN activo.</p>');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var st = leerEstado_();
    var valido = st.desbloqueoHash &&
      st.desbloqueoExpira > Date.now() &&
      igualSeguro_(hmac_(st.secreto, 'desbloqueo:' + token), st.desbloqueoHash);
    if (!valido) {
      return HtmlService.createHtmlOutput('<p>Enlace no válido o caducado.</p>');
    }
    st.bloqueadoHasta = 0;
    st.intentos = 0;
    st.desbloqueoHash = null;
    registrar_(st, 'desbloqueo', '', '');
    guardarEstado_(st);
    return HtmlService.createHtmlOutput(
      '<p>Acceso de administrador desbloqueado. Ya puedes pedir un PIN nuevo desde la aplicación.</p>');
  } finally {
    lock.releaseLock();
  }
}

/* ---------- acciones ---------- */

function solicitarPin_(d) {
  var st = leerEstado_();
  var ahora = Date.now();
  var nombre = texto_(d.nombre, 80);
  var dispositivo = texto_(d.dispositivo, 80);

  if (st.bloqueadoHasta > ahora) {
    registrar_(st, 'solicitud_bloqueada', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: false, enviado: false, bloqueado: true, motivo: 'bloqueado',
             desbloqueoEn: new Date(st.bloqueadoHasta).toISOString() };
  }
  if (ahora - st.ultimoEnvio < ESPERA_ENTRE_ENVIOS_MS) {
    // No se genera otro PIN: el anterior sigue vigente hasta caducar.
    return { ok: true, enviado: false, bloqueado: false, motivo: 'espera',
             esperaSegundos: Math.ceil((ESPERA_ENTRE_ENVIOS_MS - (ahora - st.ultimoEnvio)) / 1000),
             expiraEn: st.pinExpira ? new Date(st.pinExpira).toISOString() : null };
  }
  st.envios = st.envios.filter(function (t) { return ahora - t < 24 * 60 * 60 * 1000; });
  var ultimaHora = st.envios.filter(function (t) { return ahora - t < 60 * 60 * 1000; }).length;
  if (ultimaHora >= MAX_ENVIOS_HORA || st.envios.length >= MAX_ENVIOS_DIA) {
    registrar_(st, 'limite_envios', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: false, enviado: false, bloqueado: false, motivo: 'limite_envios' };
  }
  if (MailApp.getRemainingDailyQuota() < 1) {
    return { ok: false, enviado: false, bloqueado: false, motivo: 'cuota_correo' };
  }

  var pin = generarPin_();
  st.pinDesafio = Utilities.getUuid();
  st.pinHash = hmac_(st.secreto, 'pin:' + st.pinDesafio + ':' + pin);
  st.pinExpira = ahora + PIN_CADUCA_MS;
  st.intentos = 0;
  st.ultimoEnvio = ahora;
  st.envios.push(ahora);
  registrar_(st, 'solicitud', nombre, dispositivo);
  guardarEstado_(st);

  MailApp.sendEmail(CORREO_ADMIN,
    'PIN de administrador: ' + pin,
    'Tu PIN de administrador es: ' + pin + '\n\n' +
    'Caduca en 5 minutos y solo sirve para entrar al panel de administrador.\n' +
    'Solicitado por: ' + (nombre || 'sin nombre') +
    ' · Dispositivo: ' + (dispositivo || 'sin identificar') + '\n\n' +
    'Si no lo pediste tú, ignora este correo: nadie puede entrar sin este PIN.');

  return { ok: true, enviado: true, bloqueado: false, motivo: 'enviado',
           expiraEn: new Date(st.pinExpira).toISOString() };
}

function verificarPin_(d) {
  var st = leerEstado_();
  var ahora = Date.now();
  var nombre = texto_(d.nombre, 80);
  var dispositivo = texto_(d.dispositivo, 80);
  var dispositivoId = texto_(d.dispositivoId, 80);
  var pin = String(d.pin || '');

  if (st.bloqueadoHasta > ahora) {
    registrar_(st, 'verificacion_bloqueada', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: false, bloqueado: true, motivo: 'bloqueado', intentosRestantes: 0,
             desbloqueoEn: new Date(st.bloqueadoHasta).toISOString() };
  }
  if (!st.pinHash || !st.pinExpira) {
    return { ok: false, bloqueado: false, motivo: 'sin_pin',
             intentosRestantes: MAX_INTENTOS - st.intentos };
  }
  if (st.pinExpira < ahora) {
    st.pinHash = null; st.pinExpira = 0;
    registrar_(st, 'pin_caducado', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: false, bloqueado: false, motivo: 'caducado',
             intentosRestantes: MAX_INTENTOS - st.intentos };
  }
  var correcto = /^\d{4}$/.test(pin) &&
    igualSeguro_(hmac_(st.secreto, 'pin:' + st.pinDesafio + ':' + pin), st.pinHash);
  if (!correcto) {
    st.intentos += 1;
    var bloqueado = st.intentos >= MAX_INTENTOS;
    if (bloqueado) {
      st.pinHash = null; st.pinExpira = 0;
      st.bloqueadoHasta = ahora + BLOQUEO_MS;
      var tokenDesbloqueo = Utilities.getUuid() + Utilities.getUuid();
      st.desbloqueoHash = hmac_(st.secreto, 'desbloqueo:' + tokenDesbloqueo);
      st.desbloqueoExpira = ahora + BLOQUEO_MS;
      registrar_(st, 'bloqueado', nombre, dispositivo);
      guardarEstado_(st);
      MailApp.sendEmail(CORREO_ADMIN,
        'Acceso de administrador bloqueado',
        'Se bloquearon los intentos de entrar al panel de administrador tras ' +
        MAX_INTENTOS + ' PIN incorrectos.\n' +
        'Último intento: ' + (nombre || 'sin nombre') +
        ' · Dispositivo: ' + (dispositivo || 'sin identificar') + '\n\n' +
        'Si fuiste tú, desbloquea el acceso aquí (enlace válido 24 horas):\n' +
        ScriptApp.getService().getUrl() + '?desbloquear=' + tokenDesbloqueo + '\n\n' +
        'Si no fuiste tú, no pulses el enlace: el acceso seguirá bloqueado 24 horas ' +
        'y tu sesión abierta no se ha cerrado.');
      return { ok: false, bloqueado: true, motivo: 'bloqueado', intentosRestantes: 0,
               desbloqueoEn: new Date(st.bloqueadoHasta).toISOString() };
    }
    registrar_(st, 'fallido', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: false, bloqueado: false, motivo: 'incorrecto',
             intentosRestantes: MAX_INTENTOS - st.intentos };
  }

  // PIN correcto: se consume siempre, haya sesión de otro o no.
  st.pinHash = null; st.pinExpira = 0; st.intentos = 0;
  var sesionDeOtro = st.sesion && st.sesion.dispositivoId !== dispositivoId;
  if (sesionDeOtro) {
    // La sesión del otro dispositivo NO se cierra ni se sustituye:
    // este dispositivo queda verificado y decide si pulsa «Expulsar».
    registrar_(st, 'correcto_sesion_de_otro', nombre, dispositivo);
    guardarEstado_(st);
    return { ok: true, bloqueado: false, motivo: 'correcto', intentosRestantes: MAX_INTENTOS,
             sesionDeOtro: true, puedeExpulsar: true,
             sesionActual: { nombre: st.sesion.nombre, dispositivo: st.sesion.dispositivo,
                             desde: new Date(st.sesion.desde).toISOString() },
             tokenExpulsar: firmar_(st.secreto, {
               tipo: 'expulsar', sid: st.sesion.id, dev: dispositivoId,
               nombre: nombre, dispositivo: dispositivo, exp: ahora + TOKEN_EXPULSAR_MS }) };
  }
  var sesion = nuevaSesion_(st, nombre, dispositivo, dispositivoId);
  registrar_(st, 'correcto', nombre, dispositivo);
  guardarEstado_(st);
  return { ok: true, bloqueado: false, motivo: 'correcto', intentosRestantes: MAX_INTENTOS,
           sesionDeOtro: false, puedeExpulsar: false,
           tokenSesion: tokenSesion_(st, sesion) };
}

function expulsar_(d) {
  var st = leerEstado_();
  var datos = verificarFirma_(st.secreto, String(d.tokenExpulsar || ''));
  if (!datos || datos.tipo !== 'expulsar' || !st.sesion || datos.sid !== st.sesion.id) {
    return { ok: false, motivo: 'token_no_valido' };
  }
  registrar_(st, 'expulsion', datos.nombre, datos.dispositivo);
  var sesion = nuevaSesion_(st, datos.nombre, datos.dispositivo, datos.dev);
  guardarEstado_(st);
  return { ok: true, motivo: 'expulsado', tokenSesion: tokenSesion_(st, sesion) };
}

function cerrarSesion_(d) {
  var st = leerEstado_();
  var sesion = sesionValida_(st, String(d.tokenSesion || ''));
  if (!sesion) return { ok: false, motivo: 'token_no_valido' };
  registrar_(st, 'cierre_sesion', sesion.nombre, sesion.dispositivo);
  st.sesion = null;
  guardarEstado_(st);
  return { ok: true, motivo: 'cerrada' };
}

function estado_(d) {
  var st = leerEstado_();
  var sesion = sesionValida_(st, String(d.tokenSesion || ''));
  if (!sesion) return { ok: false, motivo: 'token_no_valido' };
  return { ok: true, correoAdmin: CORREO_ADMIN,
           sesion: { nombre: sesion.nombre, dispositivo: sesion.dispositivo,
                     desde: new Date(sesion.desde).toISOString() },
           bloqueado: st.bloqueadoHasta > Date.now(),
           registro: st.registro.slice(-50) };
}

/* ---------- sesión y tokens ---------- */

function nuevaSesion_(st, nombre, dispositivo, dispositivoId) {
  st.sesion = { id: Utilities.getUuid(), nombre: nombre, dispositivo: dispositivo,
                dispositivoId: dispositivoId, desde: Date.now() };
  return st.sesion;
}

function tokenSesion_(st, sesion) {
  return firmar_(st.secreto, { tipo: 'sesion', sid: sesion.id,
    dev: sesion.dispositivoId, exp: Date.now() + SESION_CADUCA_MS });
}

function sesionValida_(st, token) {
  var datos = verificarFirma_(st.secreto, token);
  if (!datos || datos.tipo !== 'sesion' || !st.sesion) return null;
  if (datos.sid !== st.sesion.id || datos.dev !== st.sesion.dispositivoId) return null;
  return st.sesion;
}

function firmar_(secreto, datos) {
  var cuerpo = b64url_(JSON.stringify(datos));
  return cuerpo + '.' + b64urlBytes_(hmacBytes_(secreto, cuerpo));
}

function verificarFirma_(secreto, token) {
  var partes = String(token).split('.');
  if (partes.length !== 2) return null;
  var esperado = b64urlBytes_(hmacBytes_(secreto, partes[0]));
  if (!igualSeguro_(esperado, partes[1])) return null;
  var datos;
  try {
    datos = JSON.parse(Utilities.newBlob(
      Utilities.base64DecodeWebSafe(partes[0])).getDataAsString());
  } catch (err) { return null; }
  if (!datos.exp || datos.exp < Date.now()) return null;
  return datos;
}

/* ---------- estado persistente ---------- */

function leerEstado_() {
  var props = PropertiesService.getScriptProperties();
  var crudo = props.getProperty('estado');
  var st = crudo ? JSON.parse(crudo) : {};
  if (!st.secreto) st.secreto = Utilities.getUuid() + Utilities.getUuid();
  st.pinHash = st.pinHash || null;
  st.pinDesafio = st.pinDesafio || '';
  st.pinExpira = st.pinExpira || 0;
  st.intentos = st.intentos || 0;
  st.bloqueadoHasta = st.bloqueadoHasta || 0;
  st.desbloqueoHash = st.desbloqueoHash || null;
  st.desbloqueoExpira = st.desbloqueoExpira || 0;
  st.ultimoEnvio = st.ultimoEnvio || 0;
  st.envios = st.envios || [];
  st.sesion = st.sesion || null;
  st.registro = st.registro || [];
  return st;
}

function guardarEstado_(st) {
  PropertiesService.getScriptProperties().setProperty('estado', JSON.stringify(st));
}

function registrar_(st, evento, nombre, dispositivo) {
  st.registro.push({ cuando: new Date().toISOString(), evento: evento,
                     nombre: nombre || '', dispositivo: dispositivo || '' });
  if (st.registro.length > 100) st.registro = st.registro.slice(-100);
}

/* ---------- utilidades ---------- */

function generarPin_() {
  // Derivado de un UUID aleatorio; no se usa Math.random.
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + ':' + Date.now());
  var n = ((bytes[0] & 0xff) << 8) | (bytes[1] & 0xff);
  return ('0000' + (n % 10000)).slice(-4);
}

function hmacBytes_(secreto, texto) {
  return Utilities.computeHmacSha256Signature(texto, secreto);
}

function hmac_(secreto, texto) {
  return hmacBytes_(secreto, texto).map(function (b) {
    return ('0' + (b & 0xff).toString(16)).slice(-2);
  }).join('');
}

function b64url_(texto) {
  return Utilities.base64EncodeWebSafe(texto).replace(/=+$/, '');
}

function b64urlBytes_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function igualSeguro_(a, b) {
  if (a.length !== b.length) return false;
  var dif = 0;
  for (var i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}

function texto_(valor, maximo) {
  return String(valor || '').slice(0, maximo);
}

function json_(objeto) {
  return ContentService.createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}
