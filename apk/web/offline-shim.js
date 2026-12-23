/* ============================================================================
 * offline-shim.js — Capa offline local de la APK «Asistente IA Enfermería
 * Cuba» (versión 2026-12-15, para el cliente web actual index-3qbxak3x.js).
 * ----------------------------------------------------------------------------
 * Sustituye al servidor de la vista previa: intercepta los POST RPC
 * {action, args} a «./actions» que hace el cliente (createActionClient) y
 * los resuelve EN EL TELÉFONO, con los mismos nombres de acción y la misma
 * forma de respuesta ({data} o {error}) que server/src/actions.ts.
 * Los datos se guardan en localStorage (clave «enf-cuba-apk-v2»): sin
 * servidor, sin nube, sin internet y sin consumir datos móviles.
 *
 * Instalación nueva EN CERO: cero pacientes, cero tareas, cero notas y cero
 * laboratorio, sin ningún dato ficticio sembrado; cada usuario agrega sus
 * propios datos. La clave v2 es nueva a propósito: la v1 de la APK anterior
 * nacía con pacientes ficticios de demostración y notas inmutables con
 * adendas, y ese almacén no debe heredarse.
 *
 * Perfiles: solo enfermero (predeterminado) y médico; no hay perfil de
 * laboratorio. Es un asistente personal, no una historia clínica: las notas
 * de enfermería y las médicas se editan directamente desde el perfil de su
 * profesión (editar la de la otra profesión se rechaza en español) y los
 * resultados de laboratorio se editan desde cualquiera de los dos perfiles.
 * La cabecera del paciente lleva edad y alergias editables; sin alergias
 * conocidas la casilla dice «No refiere».
 *
 * Voz (órdenes de Jordanys, 2026-12-20 y 2026-12-22, corazón del
 * pase): nada del botón amarillo Whisper que falló en apk-15. Un solo
 * toque en «Dictar el pase» deja el cursor en el recuadro y arranca el
 * reconocimiento sin internet del propio teléfono
 * (AiEngine.startDictation, parciales según habla, continuo hasta
 * «Detener dictado») sin tocar el micrófono del teclado; si el
 * teléfono no confirma reconocimiento en el dispositivo, no se envía
 * audio a ningún servidor y se dicta con el micrófono del teclado.
 * Este shim no instala el SpeechRecognition falso de Whisper ni
 * inyecta diagnóstico sobre el recuadro. Whisper Base sigue dentro de
 * la APK sin usarse en el pase: quitarlo es decisión de Jordanys.
 *
 * Análisis: procesarTranscripcion intenta Qwen 1.5B en el teléfono
 * (AiEngine.complete, maxTokens 800) con un tiempo límite corto; si Qwen
 * no responde a tiempo, falla o devuelve algo ilegible, analiza al instante
 * la capa rápida local por reglas (la misma de client/src/analisis-local.ts
 * y del servidor) y el resumen lo dice con honestidad (motor «local»):
 * nunca finge que Qwen procesó cuando no lo hizo y nunca se queda colgado.
 * La propuesta se decide NOTA A NOTA (confirmarElementoPropuesta); en cada
 * decisión el chat queda reiniciado y, al decidir la última, también se
 * reinicia el panel del pase y se borra el audio (AiEngine.deleteAudio()).
 * Toda tarea aceptada o creada con hora nace con su alarma automática:
 * se marca alarma=true y se programa la notificación local del sistema con
 * el plugin Capacitor LocalNotifications (registrado en la APK), con
 * allowWhileIdle para que suene a su hora aunque el teléfono duerma.
 *
 * Administrador: PIN REAL por correo. Lo genera y lo envía el servidor
 * (Apps Script) a la dirección fija del administrador; en el teléfono
 * nunca se genera ni se muestra ningún PIN. Es la única parte que usa
 * internet, y solo al abrir el panel: el resto sigue sin conexión.
 * Caduca a los 5 minutos, máximo 3 intentos y otro dispositivo nunca
 * cierra la sesión automáticamente: solo con «Expulsar administrador».
 * ========================================================================== */
(function () {
  "use strict";

  var KEY = "enf-cuba-apk-v2";
  var ADMIN_EMAIL_DEFECTO = "franksofia2000@gmail.com";
  /* Tiempo límite para Qwen en el teléfono (2026-12-22, corazón del
     pase: procesar tiene que ser rápido o no sirve frente a papel y
     bolígrafo). Antes se esperaban 12 s a Qwen antes de caer a la capa
     local: en un teléfono modesto eso era esperar 12 s para acabar en
     la capa local igualmente. Ahora la propuesta local se calcula
     ANTES (milisegundos) y Qwen solo tiene 4 s para mejorarla; si no
     responde en 4 s, la propuesta local ya calculada pasa al chat sin
     espera añadida. maxTokens baja a 600: la salida es JSON plano de
     fragmentos breves y generar de más solo demora. */
  var QWEN_TIMEOUT_MS = 4000;
  var QWEN_MAX_TOKENS = 600;
  var MAX_PROMPT_CHARS = 12000; // el mismo límite de AiEnginePlugin.complete
  var MAX_FRAGMENTOS = 60; // el mismo límite por análisis del servidor
  /* Topes solo para listas no clínicas (chat, descartados, pendientes y
     registro de accesos): los datos clínicos no se podan nunca solos. */
  var MAX_CHAT = 200, MAX_DISCARDED = 200, MAX_PENDING = 200, MAX_LOGS = 500;

  /* ------------------------------ almacén -------------------------------- */
  var memoriaLocal = {}; // respaldo si localStorage no estuviera disponible
  function leerClave(clave) {
    try { return window.localStorage.getItem(clave); }
    catch (e) { return Object.prototype.hasOwnProperty.call(memoriaLocal, clave) ? memoriaLocal[clave] : null; }
  }
  function escribirClave(clave, valor) {
    try { window.localStorage.setItem(clave, valor); return true; }
    catch (e) { memoriaLocal[clave] = valor; return false; }
  }

  function vacio() {
    return {
      seq: { patient: 1, note: 1, task: 1, lab: 1, pending: 1, discarded: 1, chat: 1, log: 1 },
      /* baseCreada = ya existen las filas base (sesión, estadísticas), como
         en el servidor: una instalación nueva nace sin ellas y getState
         devuelve seeded=false con todo en cero. */
      baseCreada: false,
      patients: [], notes: [], tasks: [], labs: [],
      pendingNotes: [], discarded: [], chat: [],
      session: {
        estado: "inactiva", audioBorrado: false, demoCorrida: false,
        borrador: "", propuesta: null, ultimoProcesado: null,
      },
      stats: { altas: 0, notasRegistradas: 0, tareasCompletadas: 0, minutosAhorrados: 0 },
      profile: null,
      admin: {
        email: ADMIN_EMAIL_DEFECTO, pinExpiraEn: null,
        intentosFallidos: 0, bloqueado: false, dispositivoVinculado: false,
        ultimoAcceso: null, sesionNombre: null, sesionDispositivo: null,
        sesionDispositivoId: null, sesionDesde: null, verificadoNombre: null,
        verificadoDispositivo: null, verificadoDispositivoId: null,
        /* Tokens del servidor: solo para llamar al servidor; getState
           nunca los expone a la pantalla. */
        tokenSesion: null, tokenExpulsar: null,
      },
      sync: { modo: "ambas", ultimaSincronizacion: null },
      adminLogs: [],
    };
  }

  function cargar() {
    try {
      var s = JSON.parse(leerClave(KEY) || "null");
      if (s && Array.isArray(s.patients) && s.seq && s.session && s.admin) {
        /* Compatibilidad defensiva: si faltara algún campo, se completa
           con su valor en cero en vez de romper la apertura. */
        var base = vacio();
        Object.keys(base).forEach(function (k) { if (s[k] === undefined) s[k] = base[k]; });
        Object.keys(base.session).forEach(function (k) { if (s.session[k] === undefined) s.session[k] = base.session[k]; });
        Object.keys(base.admin).forEach(function (k) { if (s.admin[k] === undefined) s.admin[k] = base.admin[k]; });
        /* El PIN ya no vive en el teléfono: se borra el que pudiera
           quedar guardado de la versión anterior. */
        delete s.admin.pin;
        Object.keys(base.seq).forEach(function (k) { if (!s.seq[k]) s.seq[k] = 1; });
        return s;
      }
    } catch (e) { /* almacén ilegible: se nace en cero, sin ficticios */ }
    return vacio();
  }

  var store = cargar();

  function podarListas(fuerte) {
    if (store.chat.length > MAX_CHAT) store.chat = store.chat.slice(-MAX_CHAT);
    if (store.discarded.length > MAX_DISCARDED) store.discarded = store.discarded.slice(-MAX_DISCARDED);
    if (store.pendingNotes.length > MAX_PENDING) store.pendingNotes = store.pendingNotes.slice(-MAX_PENDING);
    if (store.adminLogs.length > MAX_LOGS) store.adminLogs = store.adminLogs.slice(0, MAX_LOGS);
    if (fuerte) {
      store.chat = store.chat.slice(-50);
      store.discarded = store.discarded.slice(-50);
      store.pendingNotes = store.pendingNotes.slice(-50);
      store.adminLogs = store.adminLogs.slice(0, 50);
    }
  }

  /* Guardado local INMEDIATO y síncrono en cada acción: el paciente (y
     todo lo demás) queda guardado en el teléfono al instante, sin quedarse
     en «Guardando…» esperando red alguna. */
  function guardar() {
    podarListas(false);
    if (escribirClave(KEY, JSON.stringify(store))) return true;
    try {
      podarListas(true);
      if (escribirClave(KEY, JSON.stringify(store))) return true;
    } catch (e) { /* se avisa abajo */ }
    try { console.warn("[EnfermeriaIA-APK] no se pudo guardar: almacenamiento local lleno; los datos quedan solo en memoria."); } catch (e2) {}
    return false;
  }

  function nextId(tabla) { var id = store.seq[tabla]; store.seq[tabla] = id + 1; return id; }
  function ahora() { return new Date().toISOString(); }
  function nombreDe(p) {
    return [p.nombre, p.segundoNombre, p.primerApellido, p.segundoApellido].filter(Boolean).join(" ");
  }
  function porCama(cama) { return store.patients.find(function (p) { return p.cama === cama; }) || null; }
  function porId(lista, id) { return lista.find(function (x) { return x.id === id; }) || null; }

  /* Perfil personal de este teléfono: enfermero por defecto o médico.
     Sin perfil registrado todavía, enfermería, que es el predeterminado. */
  function perfilActual() {
    return {
      nombre: store.profile ? store.profile.nombre : "Enfermería",
      profesion: store.profile && store.profile.profesion === "medicina" ? "medicina" : "enfermeria",
    };
  }

  function bumpStats(delta) {
    store.baseCreada = true;
    store.stats.altas += delta.altas || 0;
    store.stats.notasRegistradas += delta.notas || 0;
    store.stats.tareasCompletadas += delta.tareas || 0;
    store.stats.minutosAhorrados += delta.minutos || 0;
  }

  function limpiarReferenciasPendientes() {
    var vivos = {};
    store.pendingNotes.forEach(function (p) { vivos[p.id] = true; });
    store.chat.forEach(function (m) {
      if (m.pendingNoteId != null && !vivos[m.pendingNoteId]) m.pendingNoteId = null;
    });
  }

  /* --------------------------- puente nativo ----------------------------- */
  function pluginAi() {
    try {
      return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AiEngine) || null;
    } catch (e) { return null; }
  }
  function pluginNotificaciones() {
    try {
      return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications) || null;
    } catch (e) { return null; }
  }

  /* ------------------------------- alarmas ------------------------------- */
  /* Fecha de la alarma según el día dicho: «mañana» y «pasado mañana»
     desplazan el día; «hoy» es hoy (si la hora ya pasó, suena enseguida);
     sin día dicho, la próxima vez que llegue esa hora. */
  function fechaAlarma(hora, dia) {
    var m = String(hora || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var fecha = new Date();
    fecha.setHours(Number(m[1]), Number(m[2]), 0, 0);
    var d = String(dia || "").toLowerCase();
    if (d.indexOf("pasado") >= 0) fecha.setDate(fecha.getDate() + 2);
    else if (d.indexOf("mañana") >= 0 || d.indexOf("manana") >= 0) fecha.setDate(fecha.getDate() + 1);
    else if (d.indexOf("hoy") >= 0) {
      if (fecha.getTime() <= Date.now()) fecha = new Date(Date.now() + 60 * 1000);
    } else if (fecha.getTime() <= Date.now()) {
      fecha.setDate(fecha.getDate() + 1);
    }
    return fecha;
  }

  var permisoNotificacionesPedido = false;
  /* Programa la alarma de una tarea en el sistema. La tarea ya nace con
     alarma=true (visible en la ficha); esto añade el aviso real del
     teléfono si el puente lo expone: primero un método de alarma del
     propio AiEngine si algún día existiera, y si no el plugin Capacitor
     LocalNotifications, que ya está registrado en la APK. Nunca bloquea
     el guardado: si el aviso no se puede programar, la tarea queda igual
     con su alarma marcada y se avisa por consola y diagnóstico. */
  function programarAlarma(tarea) {
    if (!tarea || !tarea.alarma || !tarea.hora) return;
    var paciente = porId(store.patients, tarea.patientId);
    var fecha = fechaAlarma(tarea.hora, tarea.dia);
    if (!fecha) return;
    var titulo = paciente ? "Cama " + paciente.cama + " — " + nombreDe(paciente) : "Tarea del servicio";
    var cuerpo = tarea.texto + " a las " + tarea.hora + (tarea.dia ? " (" + tarea.dia + ")" : "") + ".";
    try {
      var pl = pluginAi();
      var metodoAlarma = pl && (pl.scheduleAlarm || pl.programarAlarma || pl.setAlarm);
      if (metodoAlarma) {
        Promise.resolve(metodoAlarma.call(pl, {
          id: String(tarea.id), taskId: tarea.id, titulo: titulo, title: titulo,
          texto: cuerpo, body: cuerpo, hora: tarea.hora, dia: tarea.dia || null,
          fecha: fecha.toISOString(), at: fecha.getTime(), epochMillis: fecha.getTime(),
        })).catch(function () {});
        return;
      }
      var ln = pluginNotificaciones();
      if (ln && ln.schedule) {
        var programar = function () {
          Promise.resolve(ln.schedule({
            notifications: [{
              id: tarea.id,
              title: titulo,
              body: cuerpo,
              schedule: { at: fecha, allowWhileIdle: true },
            }],
          })).catch(function (err) {
            mostrarDiagnostico(null, "La tarea quedó creada con su alarma, pero el teléfono no aceptó programar el aviso: " + ((err && err.message) || err));
          });
        };
        if (!permisoNotificacionesPedido && ln.checkPermissions && ln.requestPermissions) {
          permisoNotificacionesPedido = true;
          Promise.resolve(ln.checkPermissions()).then(function (estado) {
            if (estado && estado.display === "granted") programar();
            else return Promise.resolve(ln.requestPermissions()).then(programar);
          }).catch(programar);
        } else {
          programar();
        }
      }
    } catch (e) { /* la alarma marcada en la ficha no depende de esto */ }
  }

  function cancelarAlarma(tarea) {
    try {
      var pl = pluginAi();
      if (pl && pl.cancelAlarm && tarea) {
        Promise.resolve(pl.cancelAlarm({ id: String(tarea.id) })).catch(function () {});
      }
      var ln = pluginNotificaciones();
      if (ln && ln.cancel && tarea) {
        Promise.resolve(ln.cancel({ notifications: [{ id: tarea.id }] })).catch(function () {});
      }
    } catch (e) {}
  }

  function crearTarea(patientId, texto, hora, dia, alarma) {
    var tarea = {
      id: nextId("task"), patientId: patientId, texto: texto, hora: hora,
      dia: dia || null, alarma: alarma !== false, enCalendario: false,
      hecha: false, createdAt: ahora(),
    };
    store.tasks.push(tarea);
    if (tarea.alarma) programarAlarma(tarea);
    return tarea;
  }

  /* ----------------------------- validación ------------------------------ */
  /* Los mismos límites que los esquemas del servidor, con los motivos en
     español visibles en pantalla en vez de un error técnico. */
  function textoObligatorio(valor, campo, maximo) {
    var t = String(valor == null ? "" : valor).trim();
    if (!t) throw new Error("Falta " + campo + ": escríbelo antes de guardar.");
    if (t.length > maximo) throw new Error("El texto de " + campo + " es demasiado largo: acórtalo un poco.");
    return t;
  }
  function textoOpcional(valor, maximo) {
    var t = String(valor == null ? "" : valor).trim();
    if (t.length > maximo) t = t.slice(0, maximo);
    return t;
  }
  function idPositivo(valor, mensaje) {
    var n = Number(valor);
    if (!Number.isInteger(n) || n <= 0) throw new Error(mensaje);
    return n;
  }
  function horaValida(h) {
    if (!h) return null;
    var m = String(h).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
  }
  function quienDe(args) {
    var a = args || {};
    return {
      nombre: textoOpcional(a.nombre, 80) || "Sin registrar",
      email: textoOpcional(a.email, 120),
      dispositivo: textoOpcional(a.dispositivo, 160) || "Dispositivo desconocido",
      dispositivoId: textoOpcional(a.dispositivoId, 80) || "desconocido",
    };
  }
  function logAcceso(quien, resultado, intentos) {
    store.adminLogs.unshift({
      id: nextId("log"), nombre: quien.nombre, email: quien.email || "—",
      dispositivo: quien.dispositivo, dispositivoId: quien.dispositivoId,
      resultado: resultado, intentos: intentos || 0, createdAt: ahora(),
    });
    if (store.adminLogs.length > MAX_LOGS) store.adminLogs = store.adminLogs.slice(0, MAX_LOGS);
  }

  /* ------------------------------- getState ------------------------------ */
  function propuestaGuardada() {
    var p = store.session.propuesta;
    if (!p || !Array.isArray(p.items)) return null;
    p.items = p.items.map(function (item, indice) {
      if (!item.id) item.id = "elemento-" + (indice + 1);
      if (item.dia === undefined) item.dia = null;
      return item;
    });
    if (!p.resueltos) p.resueltos = { notas: 0, tareas: 0, labs: 0, pendientes: 0, descartados: 0, rechazados: 0 };
    if (!p.motor) p.motor = "qwen";
    return p;
  }

  function getState() {
    var hace2d = Date.now() - 2 * 24 * 60 * 60 * 1000;
    var a = store.admin;
    var pendientes = store.pendingNotes.slice(-100);
    var descartados = store.discarded.slice(-100);
    var chat = store.chat.slice(-100);
    return {
      /* Instalación nueva EN CERO: seeded=false y todo vacío, sin ningún
         dato ficticio. Solo pasa a true cuando ya hay uso real. */
      seeded: store.patients.length > 0 || store.baseCreada,
      patients: store.patients.slice().sort(function (x, y) { return x.cama - y.cama; }).map(function (p) {
        return {
          id: p.id, nombre: p.nombre, segundoNombre: p.segundoNombre || null,
          primerApellido: p.primerApellido, segundoApellido: p.segundoApellido,
          cama: p.cama, edad: p.edad == null ? null : p.edad,
          diagnostico: p.diagnostico, app: p.app,
          alergias: p.alergias && String(p.alergias).trim() ? p.alergias : "No refiere",
        };
      }),
      notes: store.notes.slice().sort(function (x, y) { return x.id - y.id; }).map(function (n) {
        return {
          id: n.id, patientId: n.patientId, texto: n.texto, autor: n.autor,
          rol: n.rol === "medicina" ? "medicina" : "enfermeria",
          origen: n.origen === "ia" ? "ia" : "manual",
          createdAt: n.createdAt, updatedAt: n.updatedAt || null,
        };
      }),
      tasks: store.tasks.slice().sort(function (x, y) { return x.hora < y.hora ? -1 : x.hora > y.hora ? 1 : x.id - y.id; }).map(mapTask),
      labs: store.labs.slice().sort(function (x, y) { return x.id - y.id; }).map(function (l) {
        return {
          id: l.id, patientId: l.patientId, examen: l.examen, resultado: l.resultado,
          referencia: l.referencia, estado: l.estado, recibidoEn: l.recibidoEn,
          updatedAt: l.updatedAt || null,
        };
      }),
      pendingNotes: pendientes.map(function (p) {
        return {
          id: p.id, texto: p.texto, horaSugerida: p.horaSugerida || null,
          tareaSugerida: p.tareaSugerida || null, dia: p.dia || null, createdAt: p.createdAt,
        };
      }),
      discarded: descartados.map(function (d) {
        return { id: d.id, texto: d.texto, motivo: d.motivo, createdAt: d.createdAt };
      }),
      chat: chat.map(function (m) {
        return {
          id: m.id, autor: m.autor, texto: m.texto,
          pendingNoteId: m.pendingNoteId == null ? null : m.pendingNoteId,
          createdAt: m.createdAt,
        };
      }),
      pendingNotesTotal: store.pendingNotes.length,
      discardedTotal: store.discarded.length,
      chatTotal: store.chat.length,
      session: {
        estado: store.session.estado,
        audioBorrado: Boolean(store.session.audioBorrado),
        demoCorrida: Boolean(store.session.demoCorrida),
        borrador: store.session.borrador || "",
        propuesta: propuestaGuardada(),
        ultimoProcesado: store.session.ultimoProcesado || null,
      },
      stats: {
        altas: store.stats.altas, notasRegistradas: store.stats.notasRegistradas,
        tareasCompletadas: store.stats.tareasCompletadas,
        minutosAhorrados: store.stats.minutosAhorrados,
      },
      cleanupCandidates: store.tasks
        .filter(function (t) { return t.hecha && new Date(t.createdAt).getTime() < hace2d; })
        .map(mapTask),
      profile: store.profile ? {
        nombre: store.profile.nombre,
        profesion: store.profile.profesion === "medicina" ? "medicina" : "enfermeria",
        consentimiento: Boolean(store.profile.consentimiento),
        registradoEn: store.profile.registradoEn,
        ultimaActividad: store.profile.ultimaActividad,
        diasUso: store.profile.diasUso, acciones: store.profile.acciones,
      } : null,
      admin: {
        email: a.email,
        pinPendiente: Boolean(a.pinExpiraEn && new Date(a.pinExpiraEn).getTime() > Date.now()),
        pinExpiraEn: a.pinExpiraEn,
        intentosRestantes: Math.max(0, 3 - a.intentosFallidos),
        bloqueado: Boolean(a.bloqueado),
        dispositivoVinculado: Boolean(a.dispositivoVinculado),
        ultimoAcceso: a.ultimoAcceso, sesionNombre: a.sesionNombre,
        sesionDispositivo: a.sesionDispositivo,
        sesionDispositivoId: a.sesionDispositivoId, sesionDesde: a.sesionDesde,
        verificadoNombre: a.verificadoNombre,
        verificadoDispositivo: a.verificadoDispositivo,
        verificadoDispositivoId: a.verificadoDispositivoId,
      },
      sync: { modo: store.sync.modo, ultimaSincronizacion: store.sync.ultimaSincronizacion },
      adminLogs: store.adminLogs.slice(0, 30),
    };
  }
  function mapTask(t) {
    return {
      id: t.id, patientId: t.patientId, texto: t.texto, hora: t.hora,
      dia: t.dia || null, alarma: Boolean(t.alarma),
      enCalendario: Boolean(t.enCalendario), hecha: Boolean(t.hecha),
      createdAt: t.createdAt,
    };
  }

  /* ============ capa rápida local de análisis (sin IA) =================== */
  /* La misma capa que acompaña a Qwen en el cliente y en el servidor: si
     Qwen no responde en el teléfono, esta analiza el texto dictado al
     instante, sin internet, y la propuesta llega igual al chat para que la
     enfermera acepte o descarte nota a nota antes de anotarse nada. No
     inventa datos: separa por cama o nombre dicho, reconoce tareas con
     día u hora y laboratorio, hereda la cama solo entre fragmentos
     clínicos seguidos y lo que no es de los pacientes lo propone descartar.
     Una tarea clínica a medio entender nunca se descarta: queda pendiente
     de preguntar. La enfermera confirma siempre. */
  var NUMEROS_HABLADOS = {
    una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
    siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
    trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
    dieciocho: 18, diecinueve: 19, veinte: 20, veintiuna: 21,
    veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24,
    veinticinco: 25, veintiseis: 26, veintisiete: 27, veintiocho: 28,
    veintinueve: 29, treinta: 30,
  };
  function sinAcentos(texto) {
    return String(texto || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }
  var EXAMENES_LAB = [
    "hemoglobina", "hemo globina", "emo globina", "hemograma", "emo grama",
    "hemo grama", "urocultivo", "uro cultivo", "hemocultivo", "emo cultivo",
    "coprocultivo", "glicemia", "glice mia", "creatinina", "leucocitos",
    "plaquetas", "urea", "sodio", "potasio", "calcio", "bilirrubina",
    "transaminasas", "coagulacion", "gasometria", "cultivo", "vdrl",
    "proteinas totales", "albumina", "amilasa", "lipasa", "troponina",
    "eritrosedimentacion", "examen de orina", "heces fecales", "pcr",
  ];
  var PALABRAS_CLINICAS = [
    "dolor", "fiebre", "febril", "temperatura", "presion", "tension",
    "saturacion", "pulso", "frecuencia", "respiracion", "disnea",
    "dis nea", "tos", "vomito", "diarrea", "sangrado", "hemorragia",
    "edema", "herida", "curacion", "sonda", "cateter", "venoclisis",
    "veno clisis", "antibiotico", "antibioticoterapia", "medicamento",
    "dosis", "miligramo", "suero", "hidratacion", "diuresis", "diu resis",
    "orina", "salon de operaciones", "quirofano", "cirugia", "operacion",
    "posoperatorio", "alta medica", "ingreso", "traslado", "interconsulta",
    "radiografia", "ultrasonido", "ecografia", "tomografia", "biopsia",
    "transfusion", "oxigeno", "nebulizacion", "inyeccion", "vacuna",
    "signos vitales", "consciente", "inconsciente", "convulsion",
    "mareo", "nausea", "escalofrio", "sudoracion", "palidez", "ictericia",
    "abdomen", "torax", "pulmon", "corazon", "rinon", "higado",
    "neumonia", "neumo nia", "pielonefritis", "pielone fritiz",
    "apendicitis", "infeccion", "sepsis", "diabetes", "hipertension",
    "hipotension", "taquicardia", "bradicardia", "hipoglicemia",
    "hiperglicemia", "laboratorio", "muestra", "resultado", "examen",
    "paciente", "cama", "sala", "servicio", "terapia", "guardia", "evolucion", "diagnostico",
    "sangre", "extraer", "extraccion", "muestra de laboratorio",
    "salon", "operaciones", "pendiente de operar", "bajar al salon",
  ];
  var VERBOS_TAREA = [
    "recoger", "administrar", "poner", "tomar", "realizar", "hacer",
    "revisar", "cambiar", "medir", "pesar", "banar", "curar", "curacion",
    "canalizar", "retirar", "llevar", "trasladar", "preparar", "aplicar",
    "inyectar", "nebulizar", "aspirar", "movilizar", "levantar", "sentar",
    "alimentar", "controlar", "valorar", "evaluar", "extraer", "sacar",
    "bajar", "subir", "operar", "intervenir", "ingresar", "vigilar",
  ];
  /* Los verbos dictados suelen venir con pronombre pegado («extraerle»,
     «sacarle», «llevarlo»): se busca por la raíz, no por la palabra exacta,
     porque con la palabra exacta la tarea del hemograma de mañana no
     nacía y, sin tarea, tampoco nacía su alarma. */
  var RAIZ_VERBO_TAREA = new RegExp("\\b(?:" + VERBOS_TAREA.join("|") + ")\\w*\\b");

  function horaHablada(textoNormOriginal) {
    /* AM/PM dictado («a las 7 pm», «7:00 p. m.», «doce am»): se traduce
       a la parte del día que ya entiende el resto de la función. Sin
       esto, «7 pm» nacía como 07:00 y la alarma sonaba 12 horas antes. */
    var textoNorm = String(textoNormOriginal || "")
      .replace(/\bp\.?\s?m\.?\b/g, "de la tarde")
      .replace(/\ba\.?\s?m\.?\b/g, "de la manana");
    var digital = textoNorm.match(/\b(\d{1,2}):(\d{2})(?:\s+de la\s+(tarde|noche|manana|madrugada))?\b/);
    if (digital) {
      var hd = Number(digital[1]), md = Number(digital[2]);
      if ((digital[3] === "tarde" || digital[3] === "noche") && hd < 12) hd += 12;
      if (digital[3] === "manana" && hd === 12) hd = 0;
      if (hd <= 23 && md <= 59) return (hd < 10 ? "0" : "") + hd + ":" + (md < 10 ? "0" : "") + md;
    }
    var numeros = "una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce";
    var m = textoNorm.match(new RegExp(
      "\\ba\\s+las?\\s+(\\d{1,2}|" + numeros + ")(?:\\s+y\\s+(media|cuarto|\\d{1,2}))?(?:\\s+de la\\s+(tarde|noche|manana|madrugada))?\\b"
    )) || textoNorm.match(new RegExp(
      "\\b(\\d{1,2}|" + numeros + ")(?:\\s+y\\s+(media|cuarto|\\d{1,2}))\\s+de la\\s+(tarde|noche|manana|madrugada)\\b|\\b(\\d{1,2}|" + numeros + ")\\s+de la\\s+(tarde|noche|manana|madrugada)\\b"
    ));
    if (!m) return "";
    var horaTexto = m[1] || m[4];
    var parteDelDia = m[3] || m[5];
    if (!horaTexto) return "";
    var h = /^\d+$/.test(horaTexto) ? Number(horaTexto) : (NUMEROS_HABLADOS[horaTexto] || 0);
    if (h === 0 || h > 23) return "";
    var minutos = m[2] === "media" ? 30 : m[2] === "cuarto" ? 15 : m[2] ? Number(m[2]) : 0;
    if (minutos > 59) return "";
    if ((parteDelDia === "tarde" || parteDelDia === "noche") && h < 12) h += 12;
    if (parteDelDia === "manana" && h === 12) h = 0;
    return (h < 10 ? "0" : "") + h + ":" + (minutos < 10 ? "0" : "") + minutos;
  }

  /* Día dicho para una tarea. Ojo: «de la mañana» es la parte del día de
     la hora, no «mañana» como día siguiente; se retira antes de buscar. */
  function diaHablado(textoNorm) {
    var sinParteDelDia = textoNorm.replace(/\bde la manana\b/g, " ");
    if (/\bpasado manana\b/.test(sinParteDelDia)) return "pasado mañana";
    if (/\b(manana|dia de manana|al otro dia|dia siguiente)\b/.test(sinParteDelDia)) return "mañana";
    if (/\bhoy\b/.test(sinParteDelDia)) return "hoy";
    return "";
  }

  function analizarLocal(transcripcion, patients) {
    /* Separación pensada para el pase real, rápido y sin pausas claras:
       cada tarea con su día u hora es un fragmento propio. Así, «mañana a
       las siete hay que extraerle sangre para el hemograma y mañana a las
       nueve tiene salón de operaciones» son DOS tareas, no una sola y otra
       a medias. Las comas de una misma tarea no la parten. */
    var frases = String(transcripcion)
      .split(/(?<=[.!?…])\s+|\n+/)
      .map(function (f) { return f.trim(); })
      .filter(function (f) { return f.length > 1; });
    var clausulas = [];
    var inicioTarea =
      "(?:mañana|manana|al otro día|al otro dia|a las?|hay que|tiene|va|debe|extraer\\w*|sacar\\w*|llevar\\w*|preparar\\w*|recoger\\w*|bajar\\w*|curación|curacion|hemograma|salón|salon|administrar\\w*|cama)";
    frases.forEach(function (frase) {
      var porConjuncion = frase.split(new RegExp(
        "\\s+(?:y|además|ademas|también|tambien|luego|después|despues)\\s+(?=(?:el|la|los|las|un|una|se|" + inicioTarea + ")\\b)", "i"
      ));
      porConjuncion.forEach(function (parte) {
        var porComa = parte.split(new RegExp("[,;]\\s+(?=(?:" + inicioTarea + "|oye|qué|que bueno)\\b)", "i"));
        porComa.forEach(function (trozo) {
          var t = trozo.trim().replace(/[.!?…]+$/, "");
          if (t.length > 1) clausulas.push(t);
        });
      });
    });

    /* Continuaciones sueltas («hemograma», «a las siete») se unen a lo
       anterior; una cláusula que solo identifica la cama se une a la
       siguiente. Las muletillas no son fragmentos. */
    var unidas = [];
    clausulas.forEach(function (clausula) {
      var norm = sinAcentos(clausula).trim();
      if (/^(oye|bueno|eh|mira|vale|ok|aja)$/.test(norm)) return;
      var anterior = unidas[unidas.length - 1];
      var esContinuacion =
        /^(a las?|de la (manana|tarde|noche)|hemograma|urocultivo|hemoglobina)$/.test(norm) ||
        /^a las? \S+(\s+\S+){0,3}$/.test(norm);
      if (anterior && esContinuacion) {
        unidas[unidas.length - 1] = anterior + ", " + clausula;
        return;
      }
      if (
        anterior &&
        /^cama\s+\S+(\s+[a-z]+){0,4}$/.test(sinAcentos(anterior).trim()) &&
        !PALABRAS_CLINICAS.some(function (w) { return w !== "cama" && sinAcentos(anterior).indexOf(w) >= 0; })
      ) {
        unidas[unidas.length - 1] = anterior + ", " + clausula;
      } else {
        unidas.push(clausula);
      }
    });

    var fragmentos = [];
    unidas.forEach(function (clausula) {
      var norm = sinAcentos(clausula);
      var cama = 0;
      var camaMatch = norm.match(
        /\bcama\s+(\d{1,3}|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciseis|diecisiete|dieciocho|diecinueve|veinte|veintiuna|veintiuno|veintidos|veintitres|veinticuatro|veinticinco|veintiseis|veintisiete|veintiocho|veintinueve|treinta)\b/
      );
      if (camaMatch && camaMatch[1]) {
        cama = /^\d+$/.test(camaMatch[1]) ? Number(camaMatch[1]) : (NUMEROS_HABLADOS[camaMatch[1]] || 0);
      }
      if (cama === 0) {
        /* Nombre solo si identifica a UN paciente: si hay dos con el
           mismo nombre (o apellido), no se adivina y la nota queda
           pendiente de preguntar, para no asignarla al equivocado. */
        var candidatos = patients.filter(function (p) {
          var nombre = sinAcentos(p.nombre);
          var apellido = sinAcentos(p.primerApellido);
          return norm.indexOf(nombre + " " + apellido) >= 0 ||
            new RegExp("\\b" + nombre + "\\b").test(norm) ||
            new RegExp("\\b" + apellido + "\\b").test(norm);
        });
        if (candidatos.length === 1) cama = candidatos[0].cama;
      }
      var examen = EXAMENES_LAB.find(function (e) { return norm.indexOf(e) >= 0; });
      var hora = horaHablada(norm);
      var dia = diaHablado(norm);
      var esEvento =
        /(salon de operaciones|quirofano|curacion|traslado|interconsulta|radiografia|ultrasonido|ecografia|tomografia|biopsia|transfusion|alta medica|operacion|cirugia)/.test(norm);
      var hayAccion =
        RAIZ_VERBO_TAREA.test(norm) || esEvento ||
        Boolean(examen && /(sangre|muestra|extraer\w*|sacar\w*|toma)/.test(norm));
      /* Una acción con día u hora que no se entiende del todo NUNCA se
         descarta: queda clínica y, si falta la cama, pendiente de
         preguntar. Descartar solo lo claramente ajeno al hospital. */
      var accionConHorario = Boolean((hora || dia) && (hayAccion || /\b(hay que|tiene|va|debe|pendiente)\b/.test(norm)));
      /* Conversación ajena aunque mencione el servicio («qué bueno está el
         café del servicio»): sin cama dicha, examen ni tarea con horario,
         se propone descartar, nunca se hereda la cama anterior. */
      var esConversacionAjena =
        /(cafe|turno del fin de semana|fin de semana|cumpleanos|fiesta|futbol|pelicula|comida de la casa|chiste|broma)/.test(norm) &&
        cama === 0 && !examen && !accionConHorario;
      var esClinico =
        !esConversacionAjena &&
        (cama > 0 || Boolean(examen) || accionConHorario ||
          PALABRAS_CLINICAS.some(function (w) { return norm.indexOf(w) >= 0; }) ||
          RAIZ_VERBO_TAREA.test(norm));
      if (!esClinico) {
        fragmentos.push({
          tipo: "descartado", cama: 0, nota: "", original: clausula.slice(0, 300),
          tarea: "", hora: "", dia: "", soloTarea: false,
          motivo: "No es información de los pacientes ni del hospital.",
          labExamen: "", labResultado: "", labEstado: "sin", correccion: "",
        });
        return;
      }

      var tarea = "";
      if ((hora || dia) && hayAccion) {
        if (/hemograma|emo grama|hemo grama/.test(norm) && /(sangre|muestra|extraer\w*|sacar\w*|toma)/.test(norm)) {
          tarea = "Extraer sangre para hemograma";
        } else if (/salon de operaciones|quirofano/.test(norm)) {
          tarea = /recoger\w*/.test(norm)
            ? "Recoger en el salón de operaciones"
            : "Llevar al salón de operaciones";
        } else {
          tarea = clausula
            .replace(/^\s*cama\s+\S+\s*,?\s*/i, "")
            .replace(/\b(mañana|manana|al otro día|al otro dia|hoy)\b/gi, "")
            .replace(/\bhay que\b/gi, "")
            .replace(/\btiene pendiente\b/gi, "")
            .replace(/\btiene que\b/gi, "")
            .replace(/\ba las?\s+(\d{1,2}(:\d{2})?|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)(\s+y\s+(media|cuarto|\d{1,2}))?(\s+de la\s+(tarde|noche|mañana|madrugada))?/gi, "")
            .replace(/\s+/g, " ")
            .replace(/^[\s,;:.-]+|[\s,;:.-]+$/g, "")
            .trim();
          tarea = tarea.charAt(0).toUpperCase() + tarea.slice(1);
        }
      }

      /* Laboratorio: examen con resultado dicho o muestra pendiente.
         Ordenar extraer sangre mañana para un hemograma es TAREA con
         alarma, no un resultado de laboratorio. */
      var labExamen = "", labResultado = "", labEstado = "sin";
      var esExtraccionProgramada = Boolean(tarea && examen && /(sangre|muestra|extraer)/.test(norm));
      if (examen && !esExtraccionProgramada) {
        var numero = norm.match(/\b(?:en|de|es|salio en|dio)\s+(\d+(?:[.,]\d+)?)\b/);
        var pendiente = /pendiente|en proceso|esperando|todavia no|aun no/.test(norm);
        var valor = norm.match(/\b(negativo|positivo|normal|alterado|alto|bajo)\b/);
        if (numero && numero[1]) {
          labExamen = examen;
          labResultado = numero[1];
          labEstado = valor && valor[1] === "normal" ? "normal"
            : valor && (valor[1] === "alterado" || valor[1] === "alto" || valor[1] === "bajo") ? "alterado"
            : "pendiente";
        } else if (pendiente) {
          labExamen = examen;
          labResultado = "pendiente";
          labEstado = "pendiente";
        } else if (valor && valor[1]) {
          labExamen = examen;
          labResultado = valor[1];
          labEstado = valor[1] === "normal" || valor[1] === "negativo" ? "normal"
            : valor[1] === "alterado" || valor[1] === "alto" || valor[1] === "bajo" ? "alterado"
            : "pendiente";
        }
      }
      var nota = clausula.charAt(0).toUpperCase() + clausula.slice(1);
      fragmentos.push({
        tipo: "clinico", cama: cama, nota: nota.slice(0, 300),
        original: clausula.slice(0, 300), tarea: tarea.slice(0, 120),
        hora: tarea ? hora : "", dia: tarea ? dia : "",
        soloTarea: Boolean(tarea && (hora || dia)), motivo: "",
        labExamen: labExamen, labResultado: labResultado,
        labEstado: labEstado, correccion: "",
      });
    });
    return fragmentos;
  }

  /* Red determinista de términos partidos por el dictado («a febril»,
     «emo grama», «uro cultivo»…): la propuesta lleva el término correcto
     aunque Qwen lo deje pasar. Solo formas partidas inequívocas de una
     lista cerrada; nunca cifras, dosis ni horas, y «textoOriginal»
     conserva lo dictado. */
  var TERMINOS_PARTIDOS = [
    [/\bantibiótico terapia\b/gi, "antibioticoterapia"],
    [/\banti biótico terapia\b/gi, "antibioticoterapia"],
    [/\banti biótico\b/gi, "antibiótico"],
    [/\ba febril\b/gi, "afebril"],
    [/\bemo grama\b/gi, "hemograma"],
    [/\bhemo grama\b/gi, "hemograma"],
    [/\bemo cultivo\b/gi, "hemocultivo"],
    [/\bhemo cultivo\b/gi, "hemocultivo"],
    [/\buro cultivo\b/gi, "urocultivo"],
    [/\bcopro cultivo\b/gi, "coprocultivo"],
    [/\bdiu resis\b/gi, "diuresis"],
    [/\bglice mía\b/gi, "glicemia"],
    [/\bglice mia\b/gi, "glicemia"],
    [/\bcreati nina\b/gi, "creatinina"],
    [/\bleuco citos\b/gi, "leucocitos"],
    [/\bplaque tas\b/gi, "plaquetas"],
    [/\bemo globina\b/gi, "hemoglobina"],
    [/\bhemo globina\b/gi, "hemoglobina"],
    [/\bpielone fritiz\b/gi, "pielonefritis"],
    [/\bpielone fritis\b/gi, "pielonefritis"],
    [/\bneumo nía\b/gi, "neumonía"],
    [/\bdis nea\b/gi, "disnea"],
    [/\btaqui cardia\b/gi, "taquicardia"],
    [/\bbradi cardia\b/gi, "bradicardia"],
    [/\bhiper tensión\b/gi, "hipertensión"],
    [/\bhipo tensión\b/gi, "hipotensión"],
    [/\bhipo glicemia\b/gi, "hipoglicemia"],
    [/\bhiper glicemia\b/gi, "hiperglicemia"],
    [/\bgaso metría\b/gi, "gasometría"],
    [/\belectro cardiograma\b/gi, "electrocardiograma"],
    [/\bveno clisis\b/gi, "venoclisis"],
    [/\bsalón de operacione\b/gi, "salón de operaciones"],
  ];
  function corregirTerminos(texto) {
    var salida = String(texto || "");
    TERMINOS_PARTIDOS.forEach(function (par) {
      salida = salida.replace(par[0], function (coincidencia) {
        return coincidencia.charAt(0) === coincidencia.charAt(0).toUpperCase()
          ? par[1].charAt(0).toUpperCase() + par[1].slice(1)
          : par[1];
      });
    });
    return salida;
  }

  function palabrasDe(texto) {
    return sinAcentos(texto)
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter(function (w) {
        return w.length > 2 &&
          ["las", "los", "una", "uno", "para", "por", "con", "sin", "que", "hay", "manana", "tiene", "tienen", "debe", "deben", "siete", "ocho", "nueve", "diez", "once", "doce"].indexOf(w) < 0 &&
          !/^\d+$/.test(w);
      });
  }
  /* ¿La «nota» es en realidad solo la frase de la tarea («Curación de la
     herida a las 23:30»)? Si casi todo lo que dice ya está en la tarea, no
     es una observación nueva y no debe crear una nota aparte al aceptar. */
  function notaEsSoloLaTarea(nota, tarea) {
    var deLaNota = palabrasDe(nota);
    if (deLaNota.length === 0) return true;
    var deLaTarea = palabrasDe(tarea);
    var dentro = deLaNota.filter(function (w) {
      return deLaTarea.some(function (t) {
        return t === w || t.indexOf(w.slice(0, 6)) === 0 || w.indexOf(t.slice(0, 6)) === 0;
      });
    }).length;
    return dentro / deLaNota.length >= 0.7;
  }

  /* Construye la propuesta nota a nota desde los fragmentos (de Qwen o de
     la capa local), con las mismas reglas del servidor: herencia de cama
     solo entre fragmentos clínicos seguidos (un descartado o un pendiente
     la corta), términos recuperados, tarea con hora y alarma al aceptarla
     y laboratorio solo si se dijo examen con resultado o pendiente. */
  function construirPropuesta(fragmentos, motor) {
    var notasDetectadas = fragmentos.filter(function (f) { return f.tipo === "clinico"; }).length;
    var limitados = Math.max(0, fragmentos.length - MAX_FRAGMENTOS);
    var items = [];
    var correcciones = 0;
    var ultimaCama = null;
    var herenciaDisponible = false;

    fragmentos.slice(0, MAX_FRAGMENTOS).forEach(function (f, indice) {
      if (f.tipo === "descartado") {
        items.push({
          id: "elemento-" + (indice + 1), destino: "descartado", cama: null,
          paciente: null, patientId: null, nota: null, crearNota: false,
          tarea: null, hora: null, dia: null, laboratorio: null,
          textoOriginal: f.original,
          motivo: String(f.motivo || "").trim() || "No es información clínica; no genera nota.",
          correccion: null,
        });
        herenciaDisponible = false;
        return;
      }
      var hora = horaValida(String(f.hora || "").trim() || null);
      var tareaCruda = String(f.tarea || "").trim() || null;
      var tarea = tareaCruda ? corregirTerminos(tareaCruda) : null;
      var notaCruda = String(f.nota || "").trim() || f.original;
      var nota = corregirTerminos(notaCruda);
      var correccionDeterminista = nota !== notaCruda || (tarea !== null && tarea !== tareaCruda);
      var correccion = String(f.correccion || "").trim() ||
        (correccionDeterminista ? "término mal dictado recuperado" : null);
      if (correccion) correcciones += 1;
      var cama = null, heredada = false;
      if (f.cama > 0) cama = f.cama;
      else if (herenciaDisponible && ultimaCama !== null) { cama = ultimaCama; heredada = true; }
      var patient = cama !== null ? porCama(cama) : null;
      if (!patient || cama === null) {
        items.push({
          id: "elemento-" + (indice + 1), destino: "pendiente", cama: null,
          paciente: null, patientId: null, nota: nota, crearNota: true,
          tarea: tarea, hora: hora, dia: String(f.dia || "").trim() || null,
          laboratorio: null, textoOriginal: f.original,
          motivo: f.cama > 0
            ? "Se dijo la cama " + f.cama + ", pero no hay ningún paciente registrado en esa cama."
            : "No se dijo la cama ni el nombre del paciente.",
          correccion: correccion,
        });
        herenciaDisponible = false;
        return;
      }
      var esTareaSueltaConsecutiva = Boolean(
        tarea && (hora || String(f.dia || "").trim()) &&
        (f.soloTarea || heredada || notaEsSoloLaTarea(nota, tarea)) &&
        notaEsSoloLaTarea(nota, tarea)
      );
      items.push({
        id: "elemento-" + (indice + 1), destino: "ficha", cama: cama,
        paciente: nombreDe(patient), patientId: patient.id, nota: nota,
        crearNota: !esTareaSueltaConsecutiva, tarea: tarea, hora: hora,
        dia: String(f.dia || "").trim() || null,
        laboratorio: String(f.labExamen || "").trim() && String(f.labResultado || "").trim()
          ? {
              examen: corregirTerminos(String(f.labExamen).trim()),
              resultado: String(f.labResultado).trim(), referencia: null,
              estado: f.labEstado === "sin" ? "pendiente" : f.labEstado,
            }
          : null,
        textoOriginal: f.original, motivo: null, correccion: correccion,
      });
      ultimaCama = cama;
      herenciaDisponible = true;
    });

    var notasPropuestas = items.filter(function (i) { return i.destino === "ficha" && i.crearNota; }).length;
    var tareasPropuestas = items.filter(function (i) { return i.destino === "ficha" && i.tarea && i.hora; }).length;
    var labsPropuestos = items.filter(function (i) { return i.destino === "ficha" && i.laboratorio; }).length;
    var pendientesPropuestas = items.filter(function (i) { return i.destino === "pendiente"; }).length;
    var descartadosPropuestos = items.filter(function (i) { return i.destino === "descartado"; }).length;
    var avisoLimite = limitados > 0
      ? " Ojo: " + limitados + " fragmento(s) no entraron en la propuesta por el límite de " + MAX_FRAGMENTOS + " por análisis; analiza el resto por partes tras confirmar esta."
      : "";
    var resumenBreve =
      (motor === "local"
        ? "Qwen no respondió a tiempo en el teléfono, así que analizó el pase la capa rápida local, al instante y sin internet. Propone quedarse con"
        : "Qwen analizó el pase en el teléfono: propone quedarse con") +
      " " + notasPropuestas + " nota(s) por cama, " +
      tareasPropuestas + " tarea(s) con alarma y " + labsPropuestos + " resultado(s) de laboratorio; " +
      pendientesPropuestas + " sin cama y " + descartadosPropuestos + " fragmento(s) no clínico(s) para descartar." +
      (correcciones > 0 ? " Recuperó " + correcciones + " término(s) médico(s) que el dictado había copiado mal." : "") +
      avisoLimite;

    return {
      propuesta: {
        en: ahora(), motor: motor, resumen: resumenBreve,
        correcciones: correcciones, limitados: limitados,
        resueltos: { notas: 0, tareas: 0, labs: 0, pendientes: 0, descartados: 0, rechazados: 0 },
        items: items,
      },
      notasPropuestas: notasPropuestas, tareasPropuestas: tareasPropuestas,
      labsPropuestos: labsPropuestos, pendientesPropuestas: pendientesPropuestas,
      descartadosPropuestos: descartadosPropuestos, correcciones: correcciones,
      limitados: limitados, notasDetectadas: notasDetectadas,
      resumenBreve: resumenBreve, motor: motor,
    };
  }

  /* Aplica UN elemento aceptado de la propuesta (decisión nota a nota:
     nada de aceptar o descartar todo en general). */
  function aplicarElementoPropuesta(item) {
    var conteo = { notas: 0, tareas: 0, labs: 0, pendientes: 0, descartados: 0 };
    if (item.destino === "descartado") {
      store.discarded.push({
        id: nextId("discarded"), texto: item.textoOriginal,
        motivo: item.motivo || "No es información clínica; no genera nota.",
        createdAt: ahora(),
      });
      conteo.descartados += 1;
      return conteo;
    }
    var paciente = item.patientId != null ? porId(store.patients, item.patientId) : null;
    if (item.destino === "pendiente" || item.patientId === null || !paciente) {
      /* Sin cama, o el paciente ya no está en el servicio (alta mientras
         se decidía): queda pendiente de asignar, nunca se pierde. */
      store.pendingNotes.push({
        id: nextId("pending"),
        texto: "«" + item.textoOriginal + "» — nota de Qwen: " + (item.nota || item.textoOriginal),
        horaSugerida: item.hora || null, tareaSugerida: item.tarea || null,
        dia: item.dia || null, createdAt: ahora(),
      });
      conteo.pendientes += 1;
      return conteo;
    }
    if (item.crearNota && item.nota) {
      var perfil = perfilActual();
      store.notes.push({
        id: nextId("note"), patientId: item.patientId, texto: item.nota,
        autor: "Resumen IA — confirmado por " + perfil.nombre,
        rol: perfil.profesion, origen: "ia", createdAt: ahora(), updatedAt: null,
      });
      conteo.notas += 1;
    }
    /* Toda tarea aceptada con hora nace CON su alarma automática y su día
       (hoy o mañana): nunca una tarea suelta sin alarma visible. */
    if (item.tarea && item.hora) {
      crearTarea(item.patientId, item.tarea, item.hora, item.dia || null, true);
      conteo.tareas += 1;
    }
    var lab = item.laboratorio;
    if (lab) {
      var yaExiste = store.labs.some(function (l) {
        return l.patientId === item.patientId &&
          l.examen.toLowerCase() === String(lab.examen).toLowerCase() &&
          l.resultado.toLowerCase() === String(lab.resultado).toLowerCase();
      });
      if (!yaExiste) {
        var fecha = new Date();
        store.labs.push({
          id: nextId("lab"), patientId: item.patientId, examen: lab.examen,
          resultado: lab.resultado,
          referencia: lab.referencia || "Sin referencia dictada",
          estado: lab.estado,
          recibidoEn: item.hora ||
            ((fecha.getHours() < 10 ? "0" : "") + fecha.getHours() + ":" +
             (fecha.getMinutes() < 10 ? "0" : "") + fecha.getMinutes()),
          createdAt: ahora(), updatedAt: null,
        });
        conteo.labs += 1;
      }
    }
    return conteo;
  }

  /* Cierre de una propuesta decidida del todo: ambos chats se reinician
     sin mensajes anteriores, el borrador se vacía y el audio se borra.
     Reparación 2026-12-20: si quedaron notas sin cama, el chat NO puede
     nacer vacío («chat reiniciado» y nadie pregunta nada, aunque el
     aviso diga que hay una nota sin asignar): nace con la pregunta de
     la IA citando la primera nota pendiente, para que «Ir al chat a
     responder» lleve a una pregunta visible y contestable. */
  function cerrarPropuesta(resumen, resueltos) {
    store.chat = [];
    var pendiente = store.pendingNotes.slice().sort(function (x, y) { return x.id - y.id; })[0];
    if (pendiente) {
      store.chat.push({
        id: nextId("chat"), autor: "ia",
        texto: "Me quedó esta nota sin cama: " + pendiente.texto +
          " ¿De qué cama es? Escríbeme el número (por ejemplo: cama 7, o solo 7), " +
          "el número en palabras (cama siete) o el nombre del paciente.",
        pendingNoteId: pendiente.id, createdAt: ahora(),
      });
    }
    store.session.estado = "inactiva";
    store.session.audioBorrado = true;
    store.session.demoCorrida = false;
    store.session.borrador = "";
    store.session.propuesta = null;
    store.session.ultimoProcesado = {
      resumen: resumen, notas: resueltos.notas, tareas: resueltos.tareas,
      pendientes: resueltos.pendientes, descartados: resueltos.descartados,
      en: ahora(),
    };
    guardar();
    var pl = pluginAi();
    if (pl && pl.deleteAudio) {
      Promise.resolve(pl.deleteAudio()).then(function () {
        store.session.audioBorrado = true; guardar();
      }).catch(function () {
        store.session.audioBorrado = false; guardar();
      });
    }
  }

  /* ------------------------- Qwen en el teléfono ------------------------- */
  /* Guía CORTA, la misma del servidor: analizar rápido, fragmentos en
     orden, salida plana y pequeña. La herencia de cama la aplica esta
     capa, nunca el modelo. */
  function promptQwen(transcripcion) {
    var lista = store.patients
      .slice().sort(function (x, y) { return x.cama - y.cama; })
      .map(function (p) { return "cama " + p.cama + ": " + nombreDe(p) + " — " + p.diagnostico; })
      .join("\n");
    return (
      "Eres Qwen, la única IA de la app. Analiza RÁPIDO el pase dictado por voz en un servicio hospitalario de Cuba (puede ser una terapia o una sala abierta) y devuelve fragmentos EN EL ORDEN en que aparecen, uno por frase o idea, sin omitir nada. Es una propuesta: la enfermera aceptará o descartará antes de anotarse nada.\n" +
      "tipo=clinico si habla de un paciente o su atención (cama, nombre, diagnóstico, síntomas, medicación, dosis, curación, sonda, catéter, venoclisis, quirófano, traslado, alta, examen, laboratorio, tarea, hora); su nota breve y fiel en tercera persona va a la ficha. Clínico sin cama ni nombre sigue clinico con cama 0, nunca descartado. tipo=descartado solo lo ajeno al hospital y a los pacientes (conversación personal, saludos, café, turnos, bromas, quejas): motivo breve y nota/tarea/hora/laboratorio vacíos. Ante la duda, clinico.\n" +
      "cama: solo la dicha en ESE fragmento (cama 5, cama cinco) o la del paciente nombrado de la lista; si no, 0. Nunca completes la cama por contexto. original: el fragmento tal como se dijo. tarea: acción en infinitivo breve si la hay, con hora HH:MM 24 h (once y media=11:30, siete de la tarde=19:00, 7 pm=19:00, 7 am=07:00) y dia (hoy, mañana, pasado mañana o vacío; «de la mañana» es parte de la hora, no el día). Toda tarea con hora llevará alarma automática al aceptarla. soloTarea=true solo si es únicamente una acción con día u hora, sin observación nueva. Separa SIEMPRE cada tarea: «mañana hay que extraerle sangre para el hemograma a una hora y mañana tiene salón de operaciones a otra» son dos fragmentos clínicos con su tarea, día y hora, nunca uno descartado ni a medias. Una tarea clínica a medio entender sigue clinico, jamás descartado.\n" +
      "El dictado copia mal la terminología médica: recupérala por el contexto en la nota (a febril=afebril, antibiótico terapia=antibioticoterapia, emo grama=hemograma, uro cultivo=urocultivo, hemo globina=hemoglobina, glice mía=glicemia, diu resis=diuresis, dis nea=disnea, veno clisis=venoclisis, neumo nía=neumonía, pielone fritiz=pielonefritis) y pon en correccion «oído → correcto» (si nada, vacío). Muletillas no son fragmentos; quédate con la corrección final si se corrige hablando. Nunca cambies cifras, dosis ni horas; si un término no se entiende con seguridad o la duda cambia el significado (febril/afebril, hipo/hiper), déjalo tal como vino.\n" +
      "Laboratorio: si hay examen con resultado o muestra tomada pendiente, labExamen bien escrito, labResultado tal como se dijo y labEstado pendiente si aún no hay resultado o nadie lo valoró (en proceso nunca es normal), normal/alterado solo si se dijo. Ordenar tomar una muestra a una hora es tarea, sin laboratorio. Sin laboratorio: labExamen y labResultado vacíos, labEstado sin.\n" +
      "Devuelve SOLO un JSON con esta forma: {\"fragmentos\":[{\"tipo\":\"clinico\",\"cama\":5,\"nota\":\"...\",\"original\":\"...\",\"tarea\":\"\",\"hora\":\"\",\"dia\":\"\",\"soloTarea\":false,\"motivo\":\"\",\"labExamen\":\"\",\"labResultado\":\"\",\"labEstado\":\"sin\",\"correccion\":\"\"}]}\n\n" +
      "Pacientes del servicio:\n" + lista + "\n\nTranscripción del pase:\n" + transcripcion
    );
  }

  function extraerJson(texto) {
    var t = String(texto || "").replace(/```json|```/g, "");
    var i = t.indexOf("{"), j = t.lastIndexOf("}");
    if (i < 0 || j <= i) throw new Error("Qwen no devolvió un JSON válido.");
    return JSON.parse(t.slice(i, j + 1));
  }

  /* Sanea los fragmentos que devuelva Qwen: tipos y largos seguros, sin
     confiar en que el modelo respete el esquema al pie de la letra. */
  function sanearFragmentos(brutos) {
    if (!Array.isArray(brutos)) throw new Error("Qwen no devolvió fragmentos.");
    var fragmentos = brutos.map(function (f) {
      f = f || {};
      return {
        tipo: f.tipo === "descartado" ? "descartado" : "clinico",
        cama: Number.isInteger(Number(f.cama)) ? Number(f.cama) : 0,
        nota: textoOpcional(f.nota, 300),
        original: textoOpcional(f.original, 300) || textoOpcional(f.nota, 300),
        tarea: textoOpcional(f.tarea, 120),
        hora: textoOpcional(f.hora, 5),
        dia: textoOpcional(f.dia, 20),
        soloTarea: Boolean(f.soloTarea),
        motivo: textoOpcional(f.motivo, 120),
        labExamen: textoOpcional(f.labExamen, 80),
        labResultado: textoOpcional(f.labResultado, 80),
        labEstado: ["normal", "alterado", "pendiente"].indexOf(f.labEstado) >= 0 ? f.labEstado : "sin",
        correccion: textoOpcional(f.correccion, 120),
      };
    }).filter(function (f) { return f.original; });
    if (fragmentos.length === 0) throw new Error("Qwen no devolvió ningún fragmento.");
    return fragmentos;
  }

  function guardarPropuestaEnSesion(resultado) {
    store.baseCreada = true;
    store.session.propuesta = resultado.propuesta;
    store.session.estado = "resumen_pendiente";
    /* Chat reiniciado al llegar una propuesta nueva: ningún mensaje de
       pases anteriores puede quedar mezclado con esta. */
    store.chat = [];
    guardar();
    return {
      notasPropuestas: resultado.notasPropuestas,
      tareasPropuestas: resultado.tareasPropuestas,
      labsPropuestos: resultado.labsPropuestos,
      correcciones: resultado.correcciones,
      pendientesPropuestas: resultado.pendientesPropuestas,
      descartadosPropuestos: resultado.descartadosPropuestos,
      resumenBreve: resultado.resumenBreve,
      limitados: resultado.limitados,
      notasDetectadas: resultado.notasDetectadas,
      motor: resultado.motor,
    };
  }

  function procesarTranscripcion(args) {
    var texto = String((args && args.transcripcion) || "").trim();
    if (texto.length < 10) {
      throw new Error("Todavía no hay pase en el recuadro: tócalo, dicta con el micrófono del teclado del teléfono y después pulsa «Analizar con Qwen».");
    }
    if (texto.length > 8000) texto = texto.slice(0, 8000);
    if (propuestaGuardada()) {
      throw new Error("Qwen ya analizó un pase y su propuesta espera tu confirmación: acéptala o descártala en el chat de Qwen y después analiza lo siguiente. Lo nuevo que dictaste sigue guardado en pantalla.");
    }
    if (store.patients.length === 0) {
      throw new Error("No hay pacientes registrados en el servicio: registra primero las cabeceras.");
    }
    /* La propuesta local se calcula ya, en milisegundos: es la red de
       seguridad rápida. Si Qwen no responde en su límite corto, esta
       pasa al chat sin ninguna espera extra. */
    var propuestaLocalLista = null;
    var analizarLocalAhora = function () {
      if (!propuestaLocalLista) {
        var fragmentos = analizarLocal(texto, store.patients);
        if (fragmentos.length === 0) {
          throw new Error("No se pudo analizar lo dictado: no se reconoció ninguna frase. Lo dictado sigue guardado en pantalla; revísalo y pulsa «Analizar» de nuevo.");
        }
        propuestaLocalLista = construirPropuesta(fragmentos, "local");
      }
      return guardarPropuestaEnSesion(propuestaLocalLista);
    };
    var pl = pluginAi();
    if (!pl || !pl.complete) return analizarLocalAhora();
    var prompt = promptQwen(texto);
    if (prompt.length > MAX_PROMPT_CHARS) {
      /* Con muchos pacientes el prompt no cabe en el contexto de Qwen:
         analiza la capa local al instante en vez de fallar o truncar. */
      return analizarLocalAhora();
    }
    var temporizador = null;
    var limite = new Promise(function (_, rechazar) {
      temporizador = setTimeout(function () {
        rechazar(new Error("Qwen tardó más de " + Math.round(QWEN_TIMEOUT_MS / 1000) + " segundos en el teléfono."));
      }, QWEN_TIMEOUT_MS);
    });
    return Promise.race([
      Promise.resolve(pl.complete({ prompt: prompt, maxTokens: QWEN_MAX_TOKENS })),
      limite,
    ]).then(function (res) {
      var fragmentos = sanearFragmentos(extraerJson(res && res.text ? res.text : "").fragmentos);
      return guardarPropuestaEnSesion(construirPropuesta(fragmentos, "qwen"));
    }).catch(function () {
      /* Qwen no respondió a tiempo, falló o devolvió algo ilegible:
         analiza la capa rápida local, sin internet, y la propuesta llega
         igual al chat. Nunca se queda «analizando» sin fin. */
      return analizarLocalAhora();
    }).then(function (r) {
      if (temporizador) clearTimeout(temporizador);
      return r;
    }, function (err) {
      if (temporizador) clearTimeout(temporizador);
      throw err;
    });
  }

  /* Sanea una propuesta que ya calculó el cliente con su capa local
     (guardarPropuestaLocal): se guarda tal cual se está viendo en
     pantalla, con los campos completos y seguros. */
  function sanearPropuesta(p) {
    if (!p || !Array.isArray(p.items)) {
      throw new Error("La propuesta local no llegó completa: vuelve a analizar el pase.");
    }
    var items = p.items.slice(0, MAX_FRAGMENTOS).map(function (item, indice) {
      item = item || {};
      var lab = item.laboratorio;
      return {
        id: textoOpcional(item.id, 40) || "elemento-" + (indice + 1),
        destino: ["ficha", "pendiente", "descartado"].indexOf(item.destino) >= 0 ? item.destino : "pendiente",
        cama: item.cama == null ? null : Number(item.cama),
        paciente: item.paciente == null ? null : textoOpcional(item.paciente, 120),
        patientId: item.patientId == null ? null : Number(item.patientId),
        nota: item.nota == null ? null : textoOpcional(item.nota, 300),
        crearNota: Boolean(item.crearNota),
        tarea: item.tarea == null ? null : textoOpcional(item.tarea, 120),
        hora: item.hora == null ? null : horaValida(item.hora),
        dia: item.dia == null ? null : textoOpcional(item.dia, 20),
        laboratorio: lab && lab.examen && lab.resultado ? {
          examen: textoOpcional(lab.examen, 80),
          resultado: textoOpcional(lab.resultado, 80),
          referencia: lab.referencia == null ? null : textoOpcional(lab.referencia, 120),
          estado: ["normal", "alterado", "pendiente"].indexOf(lab.estado) >= 0 ? lab.estado : "pendiente",
        } : null,
        textoOriginal: textoOpcional(item.textoOriginal, 300),
        motivo: item.motivo == null ? null : textoOpcional(item.motivo, 200),
        correccion: item.correccion == null ? null : textoOpcional(item.correccion, 120),
      };
    });
    var r = p.resueltos || {};
    return {
      en: textoOpcional(p.en, 40) || ahora(),
      motor: p.motor === "qwen" ? "qwen" : "local",
      resumen: textoOpcional(p.resumen, 600),
      correcciones: Number(p.correcciones) || 0,
      limitados: Number(p.limitados) || 0,
      resueltos: {
        notas: Number(r.notas) || 0, tareas: Number(r.tareas) || 0,
        labs: Number(r.labs) || 0, pendientes: Number(r.pendientes) || 0,
        descartados: Number(r.descartados) || 0, rechazados: Number(r.rechazados) || 0,
      },
      items: items,
    };
  }

  /* ------------------------------ acciones ------------------------------- */
  var acciones = {
    getState: function () { return getState(); },



    registerUser: function (args) {
      var nombre = textoObligatorio(args && args.nombre, "tu nombre", 60);
      if (nombre.length < 2) throw new Error("Escribe tu nombre completo para registrarte en este teléfono.");
      var profesion = args && args.profesion ? args.profesion : "enfermeria";
      if (profesion !== "enfermeria" && profesion !== "medicina") {
        throw new Error("Elige tu perfil: enfermero o médico. No hay perfil de laboratorio.");
      }
      if (!args || args.consentimiento !== true) {
        throw new Error("Para registrarte, acepta primero guardar tu nombre y tus datos de uso en este teléfono.");
      }
      var fecha = ahora();
      if (store.profile) {
        store.profile.nombre = nombre;
        store.profile.profesion = profesion;
        store.profile.consentimiento = true;
        store.profile.ultimaActividad = fecha;
      } else {
        store.profile = {
          nombre: nombre, profesion: profesion, consentimiento: true,
          registradoEn: fecha, ultimaActividad: fecha, diasUso: 1, acciones: 1,
        };
      }
      guardar();
      return { ok: true };
    },

    updateProfileProfesion: function (args) {
      if (!args || (args.profesion !== "enfermeria" && args.profesion !== "medicina")) {
        throw new Error("Elige tu perfil: enfermero o médico. No hay perfil de laboratorio.");
      }
      if (!store.profile) throw new Error("Primero regístrate en este teléfono para elegir tu perfil.");
      store.profile.profesion = args.profesion;
      store.profile.ultimaActividad = ahora();
      guardar();
      return { ok: true };
    },

    touchActivity: function () {
      if (store.profile) {
        var fecha = new Date();
        var mismoDia = new Date(store.profile.ultimaActividad).toDateString() === fecha.toDateString();
        store.profile.ultimaActividad = fecha.toISOString();
        store.profile.acciones += 1;
        if (!mismoDia) store.profile.diasUso += 1;
        guardar();
      }
      return { ok: true };
    },

    addPatient: function (args) {
      var a = args || {};
      var nombre = textoObligatorio(a.nombre, "el primer nombre", 60);
      var primerApellido = textoObligatorio(a.primerApellido, "el primer apellido", 60);
      var segundoApellido = textoObligatorio(a.segundoApellido, "el segundo apellido", 60);
      var diagnostico = textoObligatorio(a.diagnostico, "el diagnóstico", 200);
      var app = textoObligatorio(a.app, "los antecedentes patológicos personales", 300);
      var cama = Number(a.cama);
      if (!Number.isInteger(cama) || cama < 1 || cama > 200) {
        throw new Error("Escribe el número de cama del paciente (entre 1 y 200).");
      }
      var edad = null;
      if (a.edad !== undefined && a.edad !== null && a.edad !== "") {
        edad = Number(a.edad);
        if (!Number.isInteger(edad) || edad < 0 || edad > 120) {
          throw new Error("Revisa la edad del paciente: debe ser un número de años entre 0 y 120.");
        }
      }
      /* Una cama, un paciente: dos fichas en la misma cama harían que el
         ordenado del pase asignara notas al paciente equivocado. */
      if (porCama(cama)) {
        throw new Error("La cama " + cama + " ya tiene un paciente en el servicio. Revisa el número de cama o da primero el alta al paciente anterior.");
      }
      var paciente = {
        id: nextId("patient"), nombre: nombre,
        segundoNombre: textoOpcional(a.segundoNombre, 60) || null,
        primerApellido: primerApellido, segundoApellido: segundoApellido,
        cama: cama, edad: edad, diagnostico: diagnostico, app: app,
        alergias: textoOpcional(a.alergias, 200) || "No refiere",
        createdAt: ahora(),
      };
      store.patients.push(paciente);
      guardar(); // guardado local inmediato, sin esperar red
      return { id: paciente.id };
    },

    updatePatientEdad: function (args) {
      var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
      var edad = Number(args && args.edad);
      if (!Number.isInteger(edad) || edad < 0 || edad > 120) {
        throw new Error("Revisa la edad del paciente: debe ser un número de años entre 0 y 120.");
      }
      var paciente = porId(store.patients, patientId);
      if (!paciente) throw new Error("Ese paciente ya no está en el servicio.");
      paciente.edad = edad;
      guardar();
      return { ok: true };
    },

    updatePatientAlergias: function (args) {
      var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
      var paciente = porId(store.patients, patientId);
      if (!paciente) throw new Error("Ese paciente ya no está en el servicio.");
      /* Si se deja vacío, la casilla vuelve a «No refiere». */
      paciente.alergias = textoOpcional(args && args.alergias, 200) || "No refiere";
      guardar();
      return { ok: true };
    },

    /* Alta: elimina el expediente completo del teléfono (notas, tareas y
       laboratorio de ese paciente) tras la confirmación explícita de la
       pantalla; solo queda la estadística anónima de la tesis. Así el
       teléfono va reciclando el espacio. */
    dischargePatient: function (args) {
      var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
      store.tasks.filter(function (t) { return t.patientId === patientId; }).forEach(cancelarAlarma);
      store.notes = store.notes.filter(function (n) { return n.patientId !== patientId; });
      store.tasks = store.tasks.filter(function (t) { return t.patientId !== patientId; });
      store.labs = store.labs.filter(function (l) { return l.patientId !== patientId; });
      store.patients = store.patients.filter(function (p) { return p.id !== patientId; });
      bumpStats({ altas: 1 });
      guardar();
      return { ok: true };
    },

    addNote: function (args) {
      var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
      if (!porId(store.patients, patientId)) throw new Error("Ese paciente ya no está en el servicio.");
      var texto = textoObligatorio(args && args.texto, "la nota", 600);
      var perfil = perfilActual();
      var nota = {
        id: nextId("note"), patientId: patientId, texto: texto,
        autor: perfil.nombre, rol: perfil.profesion, origen: "manual",
        createdAt: ahora(), updatedAt: null,
      };
      store.notes.push(nota);
      bumpStats({ notas: 1, minutos: 4 });
      guardar();
      return { id: nota.id };
    },

    /* Edición directa desde el perfil de su profesión (asistente personal,
       no historia clínica: sin adendas). La nota de la otra profesión se
       rechaza con el motivo en español. */
    updateNote: function (args) {
      var noteId = idPositivo(args && args.noteId, "Esa nota ya no está en la ficha.");
      var texto = textoObligatorio(args && args.texto, "la nota", 600);
      var nota = porId(store.notes, noteId);
      if (!nota) throw new Error("Esa nota ya no está en la ficha.");
      var perfil = perfilActual();
      if (nota.rol !== perfil.profesion) {
        throw new Error(
          nota.rol === "medicina"
            ? "Esa es una nota médica: se edita desde el perfil de médico."
            : "Esa es una nota de enfermería: se edita desde el perfil de enfermero."
        );
      }
      nota.texto = texto;
      nota.updatedAt = ahora();
      guardar();
      return { ok: true };
    },

    addTask: function (args) {
      var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
      if (!porId(store.patients, patientId)) throw new Error("Ese paciente ya no está en el servicio.");
      var texto = textoObligatorio(args && args.texto, "la tarea", 200);
      var hora = horaValida(args && args.hora);
      if (!hora) throw new Error("Escribe la hora de la tarea en formato de 24 horas, por ejemplo 19:00.");
      var tarea = crearTarea(
        patientId, texto, hora,
        textoOpcional(args && args.dia, 20) || null,
        !args || args.alarma !== false
      );
      guardar();
      return { id: tarea.id };
    },

    toggleTask: function (args) {
      var taskId = idPositivo(args && args.taskId, "Esa tarea ya no existe.");
      var tarea = porId(store.tasks, taskId);
      if (!tarea) throw new Error("Esa tarea ya no existe.");
      tarea.hecha = Boolean(args && args.hecha);
      if (tarea.hecha) {
        bumpStats({ tareas: 1 });
        cancelarAlarma(tarea);
      } else if (tarea.alarma) {
        programarAlarma(tarea);
      }
      guardar();
      return { ok: true };
    },

    /* La alarma la programa el sistema en el teléfono (notificación local
       con allowWhileIdle); aquí la tarea queda marcada en calendario y su
       alarma se (re)programa para que suene a su hora. */
    sendTaskToCalendar: function (args) {
      var taskId = idPositivo(args && args.taskId, "Esa tarea ya no existe.");
      var tarea = porId(store.tasks, taskId);
      if (!tarea) throw new Error("Esa tarea ya no existe.");
      tarea.enCalendario = true;
      tarea.alarma = true;
      programarAlarma(tarea);
      guardar();
      return { ok: true };
    },

    /* Limpieza periódica: elimina solo los eventos terminados que la
       enfermera seleccionó. Nunca borra nada por su cuenta. */
    cleanupTasks: function (args) {
      var ids = args && Array.isArray(args.taskIds) ? args.taskIds.slice(0, 100) : [];
      if (ids.length === 0) throw new Error("Selecciona primero los eventos terminados que quieres eliminar.");
      store.tasks.filter(function (t) { return ids.indexOf(t.id) >= 0; }).forEach(cancelarAlarma);
      store.tasks = store.tasks.filter(function (t) { return ids.indexOf(t.id) < 0; });
      guardar();
      return { ok: true };
    },

    addLabResult: function (args) {
      var a = args || {};
      var patientId = idPositivo(a.patientId, "Ese paciente ya no está en el servicio.");
      if (!porId(store.patients, patientId)) throw new Error("Ese paciente ya no está en el servicio.");
      var estado = ["normal", "alterado", "pendiente"].indexOf(a.estado) >= 0 ? a.estado : null;
      if (!estado) throw new Error("Elige el estado del resultado: normal, alterado o pendiente.");
      var recibidoEn = horaValida(a.recibidoEn);
      if (!recibidoEn) throw new Error("Escribe la hora en que se recibió el resultado, por ejemplo 07:40.");
      var lab = {
        id: nextId("lab"), patientId: patientId,
        examen: textoObligatorio(a.examen, "el examen", 120),
        resultado: textoObligatorio(a.resultado, "el resultado", 120),
        referencia: textoObligatorio(a.referencia, "la referencia", 120),
        estado: estado, recibidoEn: recibidoEn,
        createdAt: ahora(), updatedAt: null,
      };
      store.labs.push(lab);
      guardar();
      return { id: lab.id };
    },

    /* El laboratorio se edita desde el perfil de enfermero o de médico
       (no hay perfil de laboratorio). */
    updateLabResult: function (args) {
      var a = args || {};
      var labId = idPositivo(a.labId, "Ese resultado de laboratorio ya no está en la ficha.");
      var lab = porId(store.labs, labId);
      if (!lab) throw new Error("Ese resultado de laboratorio ya no está en la ficha.");
      var estado = ["normal", "alterado", "pendiente"].indexOf(a.estado) >= 0 ? a.estado : null;
      if (!estado) throw new Error("Elige el estado del resultado: normal, alterado o pendiente.");
      var recibidoEn = horaValida(a.recibidoEn);
      if (!recibidoEn) throw new Error("Escribe la hora en que se recibió el resultado, por ejemplo 07:40.");
      lab.examen = textoObligatorio(a.examen, "el examen", 120);
      lab.resultado = textoObligatorio(a.resultado, "el resultado", 120);
      lab.referencia = textoObligatorio(a.referencia, "la referencia", 120);
      lab.estado = estado;
      lab.recibidoEn = recibidoEn;
      lab.updatedAt = ahora();
      guardar();
      return { ok: true };
    },
  };

  /* --------------------- escucha y propuesta del pase -------------------- */
  /* La grabación la enciende la enfermera desde la pantalla Escuchar: el
     SpeechRecognition falso de este shim llama a AiEngine.startRecording()
     y esta acción solo marca la sesión. Si nadie está dictando por esa vía
     (por ejemplo, otra pantalla antigua), se pide la grabación al plugin
     igualmente, sin fingir que graba si el plugin la rechaza. */
  acciones.startListening = function () {
    if (propuestaGuardada()) return { ok: true };
    store.baseCreada = true;
    store.session.estado = "grabando";
    store.session.audioBorrado = false;
    guardar();
    var pl = pluginAi();
    if (pl && pl.startRecording && !reconocimientoActivo) {
      Promise.resolve(pl.startRecording()).catch(function (err) {
        store.session.estado = "inactiva";
        guardar();
        mostrarDiagnostico(null, (err && err.message) || "No se pudo activar el micrófono.");
      });
    }
    return { ok: true };
  };

  /* Detener NUNCA borra: el borrador queda guardado y, si hay propuesta
     esperando, la sesión queda en «resumen_pendiente». El micrófono lo
     detiene el stop() del reconocimiento falso; solo si nadie dicta por
     esa vía se pide la parada al plugin desde aquí. */
  acciones.stopListening = function () {
    store.baseCreada = true;
    store.session.estado = propuestaGuardada() ? "resumen_pendiente" : "inactiva";
    guardar();
    var pl = pluginAi();
    if (pl && pl.stopRecording && !reconocimientoActivo) {
      Promise.resolve(pl.stopRecording()).catch(function (err) {
        mostrarDiagnostico(null, (err && err.message) || "No se pudo detener la grabación correctamente.");
      });
    }
    return { ok: true };
  };

  acciones.saveTranscriptionDraft = function (args) {
    var texto = String((args && args.texto) || "").slice(0, 8000);
    store.baseCreada = true;
    store.session.borrador = texto.trim() ? texto : "";
    guardar();
    return { ok: true };
  };

  acciones.procesarTranscripcion = function (args) { return procesarTranscripcion(args); };

  /* Propuesta ya calculada por la capa local del cliente: se guarda en la
     sesión para decidirla nota a nota igual que una de Qwen. Si el shim
     hubiera terminado tarde el mismo pase, esta la sustituye: es la que la
     enfermera ya está viendo y decidiendo en pantalla. */
  acciones.guardarPropuestaLocal = function (args) {
    var propuesta = sanearPropuesta(args && args.propuesta);
    store.baseCreada = true;
    store.session.propuesta = propuesta;
    store.session.estado = "resumen_pendiente";
    store.chat = [];
    guardar();
    return { guardada: true, motivo: "guardada" };
  };

  /* Decisión NOTA A NOTA: aceptar anota solo ese elemento (nota, tarea con
     alarma, laboratorio, pendiente o descartado); descartar no anota nada
     de él. En cada decisión el chat queda reiniciado; al decidir la
     última, también el panel del pase y se borra el audio. */
  acciones.confirmarElementoPropuesta = function (args) {
    var elementoId = textoObligatorio(args && args.elementoId, "la nota de la propuesta", 40);
    var decision = args && args.decision;
    if (decision !== "aceptar" && decision !== "descartar") {
      throw new Error("Elige si aceptas o descartas esa nota.");
    }
    var propuesta = propuestaGuardada();
    if (!propuesta) {
      throw new Error("No hay ninguna propuesta esperando tu decisión: dicta el pase y analízalo primero.");
    }
    var item = propuesta.items.find(function (i) { return i.id === elementoId; });
    if (!item) {
      throw new Error("Esa nota ya se decidió o ya no está en la propuesta. Revisa las que quedan.");
    }
    var conteo = decision === "aceptar"
      ? aplicarElementoPropuesta(item)
      : { notas: 0, tareas: 0, labs: 0, pendientes: 0, descartados: 0 };
    if (conteo.notas > 0) bumpStats({ notas: conteo.notas, minutos: conteo.notas * 6 });
    var resueltos = {
      notas: propuesta.resueltos.notas + conteo.notas,
      tareas: propuesta.resueltos.tareas + conteo.tareas,
      labs: propuesta.resueltos.labs + conteo.labs,
      pendientes: propuesta.resueltos.pendientes + conteo.pendientes,
      descartados: propuesta.resueltos.descartados + conteo.descartados,
      rechazados: propuesta.resueltos.rechazados + (decision === "descartar" ? 1 : 0),
    };
    var restantesItems = propuesta.items.filter(function (i) { return i.id !== elementoId; });
    store.chat = []; // en CADA decisión el chat queda reiniciado
    var queSeHizo =
      decision === "descartar"
        ? "Descartaste esa nota: no se anotó nada de ella."
        : conteo.tareas > 0
          ? "Aceptaste esa tarea: quedó creada con su alarma automática" +
            (item.dia ? " para " + item.dia : "") +
            (item.hora ? " a las " + item.hora : "") +
            " en la ficha de su paciente."
          : conteo.notas > 0
            ? "Aceptaste esa nota: quedó anotada en la ficha de su paciente."
            : conteo.labs > 0
              ? "Aceptaste ese laboratorio: quedó en el módulo de laboratorio de su paciente."
              : conteo.pendientes > 0
                ? "Aceptaste esa nota sin cama: quedó en Pendientes de asignar, sin perderse."
                : "Confirmaste ese descarte: quedó en Descartados para tu revisión.";
    if (restantesItems.length > 0) {
      propuesta.items = restantesItems;
      propuesta.resueltos = resueltos;
      store.session.propuesta = propuesta;
      /* Si ya aceptó una nota sin cama, la pregunta nace YA en el chat
         (citándola), sin esperar a decidir el resto de la propuesta:
         asignarla al paciente correcto no puede quedar para después. */
      var pendienteYa = store.pendingNotes.slice().sort(function (x, y) { return x.id - y.id; })[0];
      if (pendienteYa) {
        responderChat("Tienes una nota sin cama: " + pendienteYa.texto +
          " ¿De qué cama es? Respóndeme con el número de cama (por ejemplo: cama 7, o solo 7), en palabras (cama siete) o con el nombre del paciente, y la asigno al paciente correcto.",
          pendienteYa.id);
      }
      store.session.estado = store.session.estado === "grabando" ? "grabando" : "resumen_pendiente";
      guardar();
      return {
        decision: decision, restantes: restantesItems.length,
        resumen: queSeHizo + " Quedan " + restantesItems.length +
          " por decidir, una a una. El chat quedó reiniciado, sin mensajes anteriores.",
      };
    }
    var resumen =
      queSeHizo + " Ya decidiste toda la propuesta, nota a nota: " +
      resueltos.notas + " nota(s) en las fichas, " +
      resueltos.tareas + " tarea(s) con alarma, " +
      resueltos.labs + " de laboratorio, " +
      resueltos.pendientes + " sin cama en Pendientes, " +
      resueltos.descartados + " en Descartados y " +
      resueltos.rechazados + " rechazada(s) por ti. " +
      "El chat de Qwen y el panel del pase se reiniciaron, sin mensajes anteriores, y el audio se borró.";
    cerrarPropuesta(resumen, resueltos);
    return { decision: decision, restantes: 0, resumen: resumen };
  };

  /* Confirmación completa (compatibilidad con el contrato del servidor):
     aceptar anota toda la propuesta; descartar no anota nada. En ambos
     casos ambos chats se reinician y el audio se borra. */
  acciones.confirmarPropuesta = function (args) {
    var decision = args && args.decision;
    if (decision !== "aceptar" && decision !== "descartar") {
      throw new Error("Elige si aceptas o descartas la propuesta.");
    }
    var propuesta = propuestaGuardada();
    if (!propuesta) {
      throw new Error("No hay ninguna propuesta de Qwen esperando confirmación: dicta el pase y pulsa «Analizar con Qwen» primero.");
    }
    var total = { notas: 0, tareas: 0, labs: 0, pendientes: 0, descartados: 0 };
    if (decision === "aceptar") {
      propuesta.items.forEach(function (item) {
        var c = aplicarElementoPropuesta(item);
        total.notas += c.notas; total.tareas += c.tareas; total.labs += c.labs;
        total.pendientes += c.pendientes; total.descartados += c.descartados;
      });
      if (total.notas > 0) bumpStats({ notas: total.notas, minutos: total.notas * 6 });
    }
    var resumen = decision === "aceptar"
      ? "Confirmaste la propuesta y Qwen ya lo anotó: " + total.notas + " nota(s) en las fichas, " +
        total.tareas + " tarea(s) con alarma, " + total.labs + " resultado(s) de laboratorio, " +
        total.pendientes + " sin cama en Pendientes de asignar y " + total.descartados +
        " fragmento(s) en Descartados. El chat de Qwen y el panel del pase se reiniciaron, sin mensajes anteriores, y el audio se borró."
      : "Descartaste la propuesta de Qwen: no se anotó nada en ninguna ficha. " +
        "El chat de Qwen y el panel del pase se reiniciaron, sin mensajes anteriores, y el audio se borró.";
    cerrarPropuesta(resumen, total);
    return {
      decision: decision, notasCreadas: total.notas, tareasCreadas: total.tareas,
      labsCreados: total.labs, pendientesCreadas: total.pendientes,
      descartadosCreados: total.descartados, resumen: resumen,
    };
  };

  acciones.acceptSummary = function () {
    if (!propuestaGuardada()) {
      store.chat = [];
      store.session.estado = "inactiva";
      store.session.audioBorrado = true;
      store.session.propuesta = null;
      guardar();
      var pl = pluginAi();
      if (pl && pl.deleteAudio) Promise.resolve(pl.deleteAudio()).catch(function () {});
      return { ok: true };
    }
    throw new Error("Hay una propuesta de Qwen esperando: acéptala o descártala en el chat de Qwen para que se anote y se reinicien los chats.");
  };


  /* --------------------------- chat y pendientes ------------------------- */
  /* Reparación 2026-12-20 (prueba real de Jordanys): antes el chat solo
     contestaba si el mensaje era exactamente «cama N» y había una nota
     pendiente; cualquier otra cosa («1», «uno», el nombre, una pregunta)
     quedaba en silencio y parecía que la IA no respondía. Ahora el chat
     SIEMPRE contesta, entiende el número suelto, en palabras o el nombre
     del paciente, y si no entiende repite la nota pendiente y las camas
     ocupadas para que la enfermera pueda responder. */
  var NUMEROS_PALABRA = {
    uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
    siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
    trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17,
    dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21,
    veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
    veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
    treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70,
    ochenta: 80, noventa: 90
  };
  function camaEnTexto(texto) {
    var norm = sinAcentos(texto);
    var m = norm.match(/cama\s*(\d{1,3})/) || norm.match(/^\s*(\d{1,3})\s*\.?\s*$/);
    if (m) return Number(m[1]);
    var palabras = norm.replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
    for (var i = 0; i < palabras.length; i++) {
      if (NUMEROS_PALABRA[palabras[i]] != null) {
        var total = NUMEROS_PALABRA[palabras[i]];
        // «treinta y cinco»: decena + y + unidad.
        if (total >= 30 && palabras[i + 1] === "y" &&
            NUMEROS_PALABRA[palabras[i + 2]] != null && NUMEROS_PALABRA[palabras[i + 2]] < 10) {
          total += NUMEROS_PALABRA[palabras[i + 2]];
        }
        return total;
      }
    }
    return null;
  }
  function pacienteEnTexto(texto) {
    var norm = " " + sinAcentos(texto).replace(/[^a-z\s]/g, " ") + " ";
    var encontrados = store.patients.filter(function (p) {
      return [p.nombre, p.primerApellido, p.segundoApellido].some(function (parte) {
        var n = sinAcentos(parte || "").trim();
        return n.length >= 3 && norm.indexOf(" " + n + " ") >= 0;
      });
    });
    return encontrados.length === 1 ? encontrados[0] : null;
  }
  function camasOcupadasTexto() {
    if (!store.patients.length) return "Todavía no hay pacientes registrados en el servicio.";
    return "Camas ocupadas: " + store.patients.slice()
      .sort(function (x, y) { return x.cama - y.cama; })
      .map(function (p) { return "cama " + p.cama + " (" + nombreDe(p) + ")"; })
      .join(", ") + ".";
  }
  function responderChat(texto, pendingNoteId) {
    store.chat.push({
      id: nextId("chat"), autor: "ia", texto: texto,
      pendingNoteId: pendingNoteId == null ? null : pendingNoteId,
      createdAt: ahora(),
    });
  }
  acciones.sendChatMessage = function (args) {
    var texto = textoObligatorio(args && args.texto, "el mensaje", 400);
    store.chat.push({
      id: nextId("chat"), autor: "enfermera", texto: texto,
      pendingNoteId: null, createdAt: ahora(),
    });
    var asignadaA = null;
    var primera = store.pendingNotes.slice().sort(function (x, y) { return x.id - y.id; })[0];
    if (!primera) {
      responderChat(propuestaGuardada()
        ? "Te leo. Arriba tienes mi propuesta del pase: acepta o descarta cada nota por separado y yo lo anoto todo, con sus alarmas. Si una nota queda sin cama, te preguntaré aquí de qué cama es."
        : "Te leo. Ahora mismo no tengo ninguna nota sin cama esperando respuesta. Cuando dictes el pase en Escuchar y lo analice, mi propuesta aparecerá aquí para que la aceptes o la descartes nota a nota; y si alguna nota queda sin cama, te preguntaré aquí y me respondes con el número de cama o el nombre del paciente.");
      guardar();
      return { asignadaA: null };
    }
    var cama = camaEnTexto(texto);
    var patient = cama != null ? porCama(cama) : pacienteEnTexto(texto);
    if (patient) {
      var perfil = perfilActual();
      var nombreCompleto = nombreDe(patient);
      store.notes.push({
        id: nextId("note"), patientId: patient.id,
        texto: "Nota del pase asignada por ti: " + primera.texto,
        autor: "Resumen IA — asignada por " + perfil.nombre,
        rol: perfil.profesion, origen: "ia", createdAt: ahora(), updatedAt: null,
      });
      store.pendingNotes = store.pendingNotes.filter(function (x) { return x.id !== primera.id; });
      limpiarReferenciasPendientes();
      if (primera.tareaSugerida && primera.horaSugerida) {
        crearTarea(patient.id, primera.tareaSugerida, primera.horaSugerida, primera.dia || null, true);
      }
      responderChat(primera.tareaSugerida && primera.horaSugerida
        ? "Hecho. He asignado esa nota a la cama " + patient.cama + " (" + nombreCompleto + ") y he creado la tarea «" + primera.tareaSugerida + "» a las " + primera.horaSugerida + " con su alarma para avisarte."
        : "Hecho. He asignado esa nota a la cama " + patient.cama + " (" + nombreCompleto + ").");
      asignadaA = nombreCompleto;
      var siguiente = store.pendingNotes.slice().sort(function (x, y) { return x.id - y.id; })[0];
      if (siguiente) {
        responderChat("Me queda otra nota sin cama: " + siguiente.texto +
          " ¿De qué cama es? Escríbeme el número o el nombre del paciente.",
          siguiente.id);
      }
    } else if (cama != null) {
      responderChat("No tengo ningún paciente registrado en la cama " + cama +
        ". " + camasOcupadasTexto() +
        " La nota sigue esperando: " + primera.texto + " ¿De qué cama es?",
        primera.id);
    } else {
      responderChat("No te entendí la cama. La nota que espera es esta: " + primera.texto +
        " Respóndeme con el número de cama (por ejemplo: cama 7, o solo 7), " +
        "en palabras (cama siete) o con el nombre del paciente. " + camasOcupadasTexto(),
        primera.id);
    }
    guardar();
    return { asignadaA: asignadaA };
  };

  acciones.assignPendingNote = function (args) {
    var pendingNoteId = idPositivo(args && args.pendingNoteId, "Esa nota pendiente ya no existe.");
    var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
    var pending = porId(store.pendingNotes, pendingNoteId);
    if (!pending) throw new Error("Esa nota pendiente ya no existe.");
    if (!porId(store.patients, patientId)) throw new Error("Ese paciente ya no está en el servicio.");
    var perfil = perfilActual();
    store.notes.push({
      id: nextId("note"), patientId: patientId,
      texto: "Nota del pase asignada por ti: " + pending.texto,
      autor: "Resumen IA — asignada por " + perfil.nombre,
      rol: perfil.profesion, origen: "ia", createdAt: ahora(), updatedAt: null,
    });
    store.pendingNotes = store.pendingNotes.filter(function (x) { return x.id !== pending.id; });
    limpiarReferenciasPendientes();
    if (pending.tareaSugerida && pending.horaSugerida) {
      crearTarea(patientId, pending.tareaSugerida, pending.horaSugerida, pending.dia || null, true);
    }
    guardar();
    return { ok: true };
  };

  acciones.deletePendingNote = function (args) {
    var pendingNoteId = idPositivo(args && args.pendingNoteId, "Esa nota pendiente ya no existe.");
    store.pendingNotes = store.pendingNotes.filter(function (x) { return x.id !== pendingNoteId; });
    limpiarReferenciasPendientes();
    guardar();
    return { ok: true };
  };

  acciones.restoreDiscarded = function (args) {
    var discardedId = idPositivo(args && args.discardedId, "Ese fragmento ya no está en la lista.");
    var patientId = idPositivo(args && args.patientId, "Ese paciente ya no está en el servicio.");
    var item = porId(store.discarded, discardedId);
    if (!item) throw new Error("Ese fragmento ya no está en la lista.");
    if (!porId(store.patients, patientId)) throw new Error("Ese paciente ya no está en el servicio.");
    var perfil = perfilActual();
    store.notes.push({
      id: nextId("note"), patientId: patientId,
      texto: "Recuperado de descartados: " + item.texto,
      autor: perfil.nombre, rol: perfil.profesion, origen: "manual",
      createdAt: ahora(), updatedAt: null,
    });
    store.discarded = store.discarded.filter(function (x) { return x.id !== item.id; });
    guardar();
    return { ok: true };
  };

  acciones.deleteDiscarded = function (args) {
    var discardedId = idPositivo(args && args.discardedId, "Ese fragmento ya no está en la lista.");
    store.discarded = store.discarded.filter(function (x) { return x.id !== discardedId; });
    guardar();
    return { ok: true };
  };

  /* ---------------- administrador (PIN real por correo) ------------------ */
  /* El PIN lo genera y lo envía el servidor de Apps Script a la dirección
     fija del administrador (franksofia2000@gmail.com): en el teléfono
     nunca se genera, se guarda ni se muestra ningún PIN. Es la única
     parte de la aplicación que usa internet, y solo al abrir el panel;
     todo lo demás sigue trabajando sin conexión. Caduca a los 5 minutos,
     máximo 3 intentos y otro dispositivo nunca cierra la sesión
     automáticamente: solo si pulsa «Expulsar administrador» tras
     verificar el PIN. Content-Type text/plain evita el preflight CORS. */
  var ADMIN_SERVIDOR_URL = "https://script.google.com/macros/s/AKfycbxiCL-Oq3u-_z7N4utj7N5NPwJgFRQKLniXLr61W2yF0GPBIXZCbOktpC5vs8QrZfl3PA/exec";
  var ERROR_RED_ADMIN = "No se pudo contactar con el servidor del administrador. " +
    "Hace falta internet solo para el panel de administrador; el resto de la " +
    "aplicación sigue trabajando sin conexión. Revisa la conexión e inténtalo de nuevo.";

  function llamarServidorAdmin(datos) {
    if (!fetchOriginal) return Promise.reject(new Error(ERROR_RED_ADMIN));
    /* El servidor de correo puede tardar: se le dan 90 segundos antes de
       dar error, para no cortar una respuesta que viene en camino. */
    var control = typeof AbortController !== "undefined" ? new AbortController() : null;
    var temporizador = control ? setTimeout(function () { control.abort(); }, 90000) : null;
    var opciones = {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(datos),
    };
    if (control) opciones.signal = control.signal;
    return fetchOriginal(ADMIN_SERVIDOR_URL, opciones).then(function (respuesta) {
      if (temporizador) clearTimeout(temporizador);
      return respuesta.text().then(function (texto) {
        var cuerpo = null;
        try { cuerpo = JSON.parse(texto); } catch (e) { cuerpo = null; }
        if (!cuerpo || typeof cuerpo !== "object") throw new Error(ERROR_RED_ADMIN);
        return cuerpo;
      });
    }).catch(function (e) {
      if (temporizador) clearTimeout(temporizador);
      if (e && e.message === ERROR_RED_ADMIN) throw e;
      throw new Error(ERROR_RED_ADMIN);
    });
  }

  function datosAdmin(accion, quien, extra) {
    var datos = {
      accion: accion, nombre: quien.nombre,
      dispositivo: quien.dispositivo, dispositivoId: quien.dispositivoId,
    };
    if (extra) Object.keys(extra).forEach(function (k) { datos[k] = extra[k]; });
    return datos;
  }

  function aplicarIntentos(adm, respuesta) {
    if (respuesta && respuesta.intentosRestantes != null) {
      var restantes = Math.max(0, Math.min(3, Number(respuesta.intentosRestantes) || 0));
      adm.intentosFallidos = 3 - restantes;
      return restantes;
    }
    return Math.max(0, 3 - adm.intentosFallidos);
  }

  acciones.requestAdminPin = function (args) {
    var quien = quienDe(args);
    var adm = store.admin;
    adm.email = ADMIN_EMAIL_DEFECTO;
    return llamarServidorAdmin(datosAdmin("solicitarPin", quien)).then(function (r) {
      adm.bloqueado = Boolean(r.bloqueado);
      if (r.enviado) {
        adm.pinExpiraEn = r.expiraEn ||
          new Date(Date.now() + 5 * 60 * 1000).toISOString();
        logAcceso(quien, "solicitud", adm.intentosFallidos);
      } else if (r.motivo === "espera") {
        /* El PIN anterior sigue vigente: no se envió otro todavía. */
        if (r.expiraEn) adm.pinExpiraEn = r.expiraEn;
        logAcceso(quien, "solicitud", adm.intentosFallidos);
      } else {
        if (adm.bloqueado) adm.pinExpiraEn = null;
        logAcceso(quien, adm.bloqueado ? "bloqueado" : "fallido", adm.intentosFallidos);
      }
      guardar();
      return {
        enviado: Boolean(r.enviado), bloqueado: adm.bloqueado,
        expiraEn: adm.pinExpiraEn, motivo: r.motivo || null,
        esperaSegundos: r.esperaSegundos != null ? r.esperaSegundos : null,
      };
    });
  };

  /* Aplica la respuesta de verificarPin del servidor al almacén local
     (sesión propia, sesión de otro a la espera de expulsar, o fallo ya
     contado por el servidor) y devuelve la forma que espera la pantalla. */
  function aplicarVerificacion(quien, r) {
    var adm = store.admin;
    adm.email = ADMIN_EMAIL_DEFECTO;
    adm.bloqueado = Boolean(r.bloqueado);
    var intentosRestantes = aplicarIntentos(adm, r);
    if (!r.ok) {
      if (r.motivo === "caducado" || r.motivo === "sin_pin" || adm.bloqueado) {
        adm.pinExpiraEn = null;
      }
      logAcceso(quien, adm.bloqueado ? "bloqueado" : "fallido", adm.intentosFallidos);
      guardar();
      return {
        ok: false, bloqueado: adm.bloqueado, intentosRestantes: intentosRestantes,
        motivo: r.motivo || "incorrecto", sesionDeOtro: false, puedeExpulsar: false,
        sesionActual: null,
      };
    }
    var fecha = ahora();
    adm.pinExpiraEn = null;
    adm.intentosFallidos = 0;
    adm.bloqueado = false;
    if (r.sesionDeOtro) {
      /* PIN correcto, pero la sesión del otro dispositivo NO se cierra ni
         se sustituye automáticamente: este queda solo como verificado,
         a la espera de que pulse «Expulsar administrador». */
      adm.tokenSesion = null;
      adm.tokenExpulsar = r.tokenExpulsar || null;
      adm.dispositivoVinculado = true;
      if (r.sesionActual) {
        adm.sesionNombre = r.sesionActual.nombre || null;
        adm.sesionDispositivo = r.sesionActual.dispositivo || null;
        adm.sesionDesde = r.sesionActual.desde || null;
      }
      adm.sesionDispositivoId = "otro-dispositivo";
      adm.verificadoNombre = quien.nombre;
      adm.verificadoDispositivo = quien.dispositivo;
      adm.verificadoDispositivoId = quien.dispositivoId;
      logAcceso(quien, "correcto", 0);
      guardar();
      return {
        ok: true, bloqueado: false, intentosRestantes: 3, motivo: "correcto",
        sesionDeOtro: true, puedeExpulsar: Boolean(r.puedeExpulsar),
        sesionActual: r.sesionActual || null,
      };
    }
    var mismaSesion = adm.sesionDispositivoId === quien.dispositivoId && adm.sesionDesde;
    adm.tokenSesion = r.tokenSesion || null;
    adm.tokenExpulsar = null;
    adm.dispositivoVinculado = true;
    adm.ultimoAcceso = fecha;
    adm.sesionNombre = quien.nombre;
    adm.sesionDispositivo = quien.dispositivo;
    adm.sesionDispositivoId = quien.dispositivoId;
    adm.sesionDesde = mismaSesion ? adm.sesionDesde : fecha;
    adm.verificadoNombre = null;
    adm.verificadoDispositivo = null;
    adm.verificadoDispositivoId = null;
    logAcceso(quien, "correcto", 0);
    guardar();
    return {
      ok: true, bloqueado: false, intentosRestantes: 3, motivo: "correcto",
      sesionDeOtro: false, puedeExpulsar: false, sesionActual: null,
    };
  }

  function verificarPinEnServidor(quien, pin) {
    return llamarServidorAdmin(datosAdmin("verificarPin", quien, {
      pin: String(pin == null ? "" : pin),
    })).then(function (r) { return aplicarVerificacion(quien, r); });
  }

  acciones.verifyAdminPin = function (args) {
    return verificarPinEnServidor(quienDe(args), args && args.pin);
  };

  /* El correo del administrador es fijo en el servidor y no se puede
     cambiar desde la aplicación: se verifica el PIN contra el servidor
     (con sus intentos y su bloqueo) y el correo queda como está. */
  acciones.setAdminEmail = function (args) {
    var quien = quienDe(args);
    var adm = store.admin;
    var email = textoOpcional(args && args.email, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Escribe un correo válido para el administrador.");
    }
    return verificarPinEnServidor(quien, args && args.pin).then(function (r) {
      adm.email = ADMIN_EMAIL_DEFECTO;
      guardar();
      return {
        ok: false,
        motivo: r.ok ? "correo_fijo" : r.motivo,
        intentosRestantes: r.intentosRestantes, bloqueado: r.bloqueado,
      };
    });
  };

  acciones.expelAdminSession = function (args) {
    var quien = quienDe(args);
    var adm = store.admin;
    if (!adm.tokenExpulsar) {
      /* Sin PIN verificado en este dispositivo no se puede cerrar la
         sesión de nadie: el intento queda registrado y la sesión del
         administrador sigue abierta, intacta. */
      if (adm.dispositivoVinculado) {
        logAcceso(quien, "fallido", adm.intentosFallidos);
        guardar();
      }
      return { ok: false, motivo: adm.dispositivoVinculado ? "sin_verificacion" : "sin_sesion" };
    }
    return llamarServidorAdmin(datosAdmin("expulsar", quien, {
      tokenExpulsar: adm.tokenExpulsar,
    })).then(function (r) {
      if (!r.ok) {
        adm.bloqueado = Boolean(r.bloqueado);
        logAcceso(quien, adm.bloqueado ? "bloqueado" : "fallido", adm.intentosFallidos);
        guardar();
        return { ok: false, motivo: r.motivo || "sin_verificacion" };
      }
      var fecha = ahora();
      adm.tokenSesion = r.tokenSesion || null;
      adm.tokenExpulsar = null;
      adm.pinExpiraEn = null;
      adm.intentosFallidos = 0;
      adm.bloqueado = false;
      adm.dispositivoVinculado = true;
      adm.sesionNombre = quien.nombre;
      adm.sesionDispositivo = quien.dispositivo;
      adm.sesionDispositivoId = quien.dispositivoId;
      adm.sesionDesde = fecha;
      adm.ultimoAcceso = fecha;
      adm.verificadoNombre = null;
      adm.verificadoDispositivo = null;
      adm.verificadoDispositivoId = null;
      logAcceso(quien, "expulsion", 0);
      guardar();
      return { ok: true, motivo: r.motivo || "expulsada" };
    });
  };

  function limpiarSesionLocalAdmin(adm) {
    adm.dispositivoVinculado = false;
    adm.sesionNombre = null;
    adm.sesionDispositivo = null;
    adm.sesionDispositivoId = null;
    adm.sesionDesde = null;
    adm.verificadoNombre = null;
    adm.verificadoDispositivo = null;
    adm.verificadoDispositivoId = null;
    adm.tokenSesion = null;
    adm.tokenExpulsar = null;
  }

  acciones.unlinkAdminDevice = function (args) {
    var quien = quienDe(args);
    var adm = store.admin;
    if (!adm.tokenSesion) {
      if (adm.dispositivoVinculado) {
        /* La sesión abierta es de otro dispositivo: desde aquí no se
           cierra sin verificar el PIN y pulsar «Expulsar administrador». */
        logAcceso(quien, "fallido", adm.intentosFallidos);
        guardar();
        return { ok: false, motivo: "sin_permiso" };
      }
      return { ok: false, motivo: "sin_sesion" };
    }
    return llamarServidorAdmin(datosAdmin("cerrarSesion", quien, {
      tokenSesion: adm.tokenSesion,
    })).then(function (r) {
      /* Si el servidor rechaza el token, esa sesión ya no existe allí:
         la copia local se limpia igual para no quedar vinculada a nada.
         Sin conexión no se llega aquí: el error deja la sesión intacta
         para poder reintentarlo. */
      limpiarSesionLocalAdmin(adm);
      adm.pinExpiraEn = null;
      logAcceso(quien, r.ok ? "expulsion" : "fallido", adm.intentosFallidos);
      guardar();
      return { ok: Boolean(r.ok), motivo: r.motivo || (r.ok ? "cerrada" : "sin_sesion") };
    });
  };

  /* La pantalla todavía llama a esta acción, pero ya no puede desbloquear
     nada: el bloqueo y los intentos los decide el servidor. Solo limpia
     la sesión guardada en este teléfono. */
  acciones.resetAdminAccess = function () {
    var adm = store.admin;
    limpiarSesionLocalAdmin(adm);
    guardar();
    return { ok: true };
  };

  acciones.setSyncMode = function (args) {
    if (!args || ["wifi", "movil", "ambas"].indexOf(args.modo) < 0) {
      throw new Error("Elige cómo sincronizar: solo por WiFi, solo por datos móviles o por ambas.");
    }
    store.sync.modo = args.modo;
    guardar();
    return { ok: true };
  };

  /* Sin servidor no hay sincronización real entre teléfonos: se respeta el
     modo elegido y el aviso previo de datos móviles, y se registra la hora
     local. Nunca se consume un dato móvil sin el Aceptar del administrador. */
  acciones.syncPanel = function (args) {
    var via = args && args.via;
    if (via !== "wifi" && via !== "movil") {
      throw new Error("Indica si la sincronización es por WiFi o por datos móviles.");
    }
    var modo = store.sync.modo || "ambas";
    var permite = modo === "ambas" ||
      (modo === "wifi" && via === "wifi") ||
      (modo === "movil" && via === "movil");
    if (!permite) return { ok: false, motivo: "modo_no_permite", sincronizadoEn: null };
    if (via === "movil" && !(args && args.aceptaDatosMoviles)) {
      return { ok: false, motivo: "falta_aviso", sincronizadoEn: null };
    }
    store.sync.ultimaSincronizacion = ahora();
    guardar();
    return { ok: true, motivo: "sincronizado", sincronizadoEn: store.sync.ultimaSincronizacion };
  };

  /* ------------------------- interceptor de fetch ------------------------ */
  function respuestaJson(cuerpo, estado) {
    var texto = JSON.stringify(cuerpo);
    if (typeof Response !== "undefined") {
      return new Response(texto, {
        status: estado || 200,
        headers: { "content-type": "application/json" },
      });
    }
    /* Respaldo mínimo para entornos sin Response (pruebas en Node). */
    return {
      status: estado || 200, ok: (estado || 200) < 400,
      headers: { get: function () { return "application/json"; } },
      json: function () { return Promise.resolve(JSON.parse(texto)); },
      text: function () { return Promise.resolve(texto); },
    };
  }

  var fetchOriginal = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    var metodo = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    var esAcciones = /(^|\/)actions(\?|$)/.test(String(url)) || String(url) === "./actions";
    if (!esAcciones || metodo !== "POST") {
      if (fetchOriginal) return fetchOriginal(input, init);
      return Promise.reject(new Error("Sin conexión: esta aplicación trabaja sin internet, en el propio teléfono."));
    }
    var body = {};
    try { body = JSON.parse((init && init.body) || "{}"); } catch (e) { body = {}; }
    var fn = acciones[body.action];
    if (!fn) {
      return Promise.resolve(respuestaJson(
        { error: "Acción desconocida en la aplicación instalada: " + body.action }, 404
      ));
    }
    try {
      return Promise.resolve(fn(body.args || {})).then(function (data) {
        return respuestaJson({ data: data }, 200);
      }).catch(function (err) {
        return respuestaJson(
          { error: err && err.message ? err.message : String(err) }, 200
        );
      });
    } catch (err) {
      return Promise.resolve(respuestaJson(
        { error: err && err.message ? err.message : String(err) }, 200
      ));
    }
  };

  /* ------------------- diagnóstico visible de Escuchar ------------------- */
  var diagEstado = { texto: "Diagnóstico: comprobando modelos…", error: "" };
  function cuadroTranscripcion() {
    try {
      if (typeof document === "undefined") return null;
      var ta = document.getElementById("transcripcion-pase");
      if (ta) return ta;
      var areas = document.querySelectorAll("textarea");
      for (var i = 0; i < areas.length; i++) if (areas[i].offsetParent !== null) return areas[i];
      return areas[0] || null;
    } catch (e) { return null; }
  }
  function mostrarDiagnostico(texto, error) {
    if (texto) diagEstado.texto = texto;
    if (error !== undefined && error !== null) diagEstado.error = String(error || "");
    try {
      if (typeof document === "undefined") return;
      var ta = cuadroTranscripcion();
      if (!ta || !ta.parentNode) return;
      var el = document.getElementById("diagnostico-escuchar");
      if (!el) {
        el = document.createElement("div");
        el.id = "diagnostico-escuchar";
        el.setAttribute("style", "margin:8px 0;padding:10px 12px;border:2px solid #b58900;border-radius:10px;background:#fff8e1;color:#333;font-size:14px;line-height:1.45;white-space:pre-wrap;word-break:break-word;");
        ta.parentNode.insertBefore(el, ta);
      }
      el.textContent = diagEstado.texto +
        (diagEstado.error ? "\nÚltimo error: " + diagEstado.error : "\nÚltimo error: ninguno");
    } catch (e) {}
  }
  function refrescarDiagnostico() {
    var pl = pluginAi();
    if (!pl || !pl.modelStatus) {
      mostrarDiagnostico("Diagnóstico: plugin nativo no disponible en esta vista.");
      return;
    }
    Promise.resolve(pl.modelStatus()).then(function (st) {
      st = st || {};
      var mb = function (b) { return Math.round((b || 0) / 1000000); };
      var lineas = "Diagnóstico: Whisper " + (st.whisper ? "listo (" + mb(st.whisperBytes) + " MB)" : "NO listo (" + mb(st.whisperBytes) + " MB)") +
        " · Qwen " + (st.qwen ? "listo" : "no listo") +
        " · Librería nativa " + (st.libreriaNativa ? "cargada" : "NO cargada") +
        " · Espacio libre " + mb(st.libreBytes) + " MB";
      if (st.instalando) {
        lineas += "\nPreparando modelos, espera: " + (st.estadoModelos || "") +
          (st.progreso >= 0 ? " (" + st.progreso + " %)" : "");
      } else if (st.estadoModelos) {
        lineas += "\n" + st.estadoModelos;
      }
      lineas += "\nMicrófono: " + (st.grabando ? "grabando" : "parado") +
        " · " + (st.segundos || 0) + " s · nivel " + (st.nivel || 0) + " %" +
        " · trozos transcritos: " + (st.trozos || 0) +
        " · en cola: " + (st.encolados || 0) +
        " · último trozo: " + (st.ultimoTrozoMs || 0) + " ms" +
        " · fuente: " + (st.fuenteAudio || "—") + " · pico: " + (st.picoMaximo || 0) +
        " · nativo: " + (st.nativoRelease ? "Release" : "?");
      if (pl.estadoDictadoTelefono) {
        pl.estadoDictadoTelefono().then(function (d) {
          lineas += "\nDictado sin internet del teléfono: " +
            (d && d.sinInternetDisponible ? "disponible en este teléfono (Android " + d.apiAndroid + ")"
              : "no disponible confirmado (Android " + ((d && d.apiAndroid) || "?") + "); se sigue con Whisper");
          mostrarDiagnostico(lineas, st.ultimoError || diagEstado.error);
        }).catch(function () { mostrarDiagnostico(lineas, st.ultimoError || diagEstado.error); });
      } else {
        mostrarDiagnostico(lineas, st.ultimoError || diagEstado.error);
      }
    }).catch(function () {});
  }
  /* Sin inyección de diagnóstico sobre el recuadro del pase
     (2026-12-20): el recuadro es del teclado del teléfono y nada debe
     aparecer encima ni interceptar el toque. mostrarDiagnostico/
     refrescarDiagnostico quedan solo para errores internos dormidos. */

  /* ============ SpeechRecognition falso respaldado por Whisper =========== */
  /* La pantalla Escuchar crea el reconocimiento con continuous=true e
     interimResults=true y espera onresult con frases finales, onerror con
     códigos conocidos («not-allowed», «audio-capture», «no-speech»,
     «aborted»…) y onend al cerrar. Este constructor cumple ese contrato
     con el plugin nativo: Whisper Base transcribe en el teléfono, sin
     internet, en trozos; cada trozo es una frase final. Nunca se pausa
     solo ni se corta por una pausa larga: solo stop()/abort() de la
     enfermera lo detienen. */
  var reconocimientoActivo = null;
  var ultimoTrozo = { texto: "", en: 0, canal: "" };

  function codigoErrorVoz(mensaje) {
    var m = sinAcentos(mensaje);
    if (/permiso|denegado|not-allowed|permission/.test(m)) return "not-allowed";
    if (/no se ha encontrado microfono|sin microfono|audio-capture/.test(m)) return "audio-capture";
    return "unknown";
  }

  function ReconocimientoWhisper() {
    this.lang = "es-ES";
    this.continuous = true;
    this.interimResults = true;
    this.maxAlternatives = 1;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.onstart = null;
    this._activo = false;
    this._deteniendo = false;
    this._abortado = false;
    this._resultados = [];
  }

  ReconocimientoWhisper.prototype._emitirFinal = function (texto) {
    var limpio = String(texto || "").trim();
    if (!limpio || !this._activo || this._abortado) return;
    var resultado = [{ transcript: limpio, confidence: 1 }];
    resultado.isFinal = true;
    this._resultados.push(resultado);
    if (typeof this.onresult === "function") {
      try {
        this.onresult({
          resultIndex: this._resultados.length - 1,
          results: this._resultados.slice(),
        });
      } catch (e) {}
    }
  };

  ReconocimientoWhisper.prototype._terminar = function () {
    var estabaActivo = this._activo;
    this._activo = false;
    this._deteniendo = false;
    if (reconocimientoActivo === this) reconocimientoActivo = null;
    if (estabaActivo && typeof this.onend === "function") {
      try { this.onend(); } catch (e) {}
    }
  };

  ReconocimientoWhisper.prototype.start = function () {
    if (this._activo) {
      var err = new Error("El micrófono ya está encendido.");
      err.name = "InvalidStateError";
      throw err;
    }
    var pl = pluginAi();
    if (!pl || !pl.startRecording) {
      var sinPlugin = new Error("El micrófono de Whisper no está disponible en esta aplicación. Cierra la aplicación, vuelve a abrirla y pulsa «Dictar por voz el pase»; si sigue igual, reinstala la APK actualizada.");
      sinPlugin.name = "InvalidStateError";
      throw sinPlugin;
    }
    var self = this;
    this._activo = true;
    this._deteniendo = false;
    this._abortado = false;
    this._resultados = [];
    reconocimientoActivo = this;
    /* startRecording pide el permiso de micrófono si falta y solo resuelve
       cuando el micrófono está grabando de verdad: no se finge grabación. */
    var confirmado = false;
    var vigilante = setTimeout(function () {
      if (confirmado || !self._activo) return;
      var mensaje = "El micrófono no confirmó el inicio en 8 segundos. Cierra la aplicación, vuelve a abrirla y pulsa «Dictar por voz el pase» de nuevo.";
      mostrarDiagnostico(null, mensaje);
      self._activo = false;
      if (reconocimientoActivo === self) reconocimientoActivo = null;
      if (typeof self.onerror === "function") { try { self.onerror({ error: "audio-capture", message: mensaje }); } catch (e) {} }
      if (typeof self.onend === "function") { try { self.onend(); } catch (e) {} }
    }, 8000);
    Promise.resolve(pl.startRecording()).then(function () {
      confirmado = true; clearTimeout(vigilante);
      if (!self._activo) return;
      mostrarDiagnostico(null, "");
      refrescarDiagnostico();
      if (typeof self.onstart === "function") {
        try { self.onstart(); } catch (e) {}
      }
    }).catch(function (err) {
      confirmado = true; clearTimeout(vigilante);
      var mensaje = (err && err.message) || String(err || "No se pudo activar el micrófono.");
      mostrarDiagnostico(null, mensaje);
      var codigo = codigoErrorVoz(mensaje);
      self._activo = false;
      if (reconocimientoActivo === self) reconocimientoActivo = null;
      if (typeof self.onerror === "function") {
        try { self.onerror({ error: codigo, message: mensaje }); } catch (e) {}
      }
      if (typeof self.onend === "function") {
        try { self.onend(); } catch (e) {}
      }
    });
  };

  /* stop(): la enfermera termina de dictar. El plugin transcribe el último
     trozo antes de resolver; se espera además una pequeña gracia para que
     ese trozo final llegue por onTranscript y entre como onresult ANTES
     de onend, porque al llegar onend la pantalla ordena el pase con lo
     dictado. Nada se borra: el audio queda hasta confirmar la propuesta. */
  ReconocimientoWhisper.prototype.stop = function () {
    if (!this._activo || this._deteniendo) return;
    this._deteniendo = true;
    var self = this;
    var pl = pluginAi();
    var parada = pl && pl.stopRecording
      ? Promise.resolve(pl.stopRecording())
      : Promise.resolve();
    parada.catch(function (err) {
      mostrarDiagnostico(null, (err && err.message) || "No se pudo detener la grabación correctamente.");
    }).then(function () {
      return new Promise(function (resolver) { setTimeout(resolver, 400); });
    }).then(function () {
      self._terminar();
    });
  };

  /* abort(): la pantalla se cierra o la enfermera cancela. Se detiene el
     micrófono sin emitir más frases; lo ya dictado queda como borrador. */
  ReconocimientoWhisper.prototype.abort = function () {
    if (!this._activo) return;
    this._abortado = true;
    this._deteniendo = true;
    var self = this;
    var pl = pluginAi();
    var parada = pl && pl.stopRecording
      ? Promise.resolve(pl.stopRecording())
      : Promise.resolve();
    parada.catch(function () {}).then(function () {
      if (typeof self.onerror === "function") {
        try { self.onerror({ error: "aborted", message: "Dictado cancelado." }); } catch (e) {}
      }
      self._terminar();
    });
  };

  /* Instala el reconocimiento falso SOLO si el plugin nativo está presente.
     En un navegador de prueba, sin plugin, el SpeechRecognition real queda
     intacto. Devuelve true si quedó instalado. */
  var reconocimientoInstalado = false;
  function instalarReconocimientoNativo() {
    if (reconocimientoInstalado) return true;
    var pl = pluginAi();
    if (!pl || !pl.startRecording || !pl.stopRecording) return false;
    window.SpeechRecognition = ReconocimientoWhisper;
    window.webkitSpeechRecognition = ReconocimientoWhisper;
    reconocimientoInstalado = true;
    /* El plugin también emite el evento «transcript» por el puente de
       Capacitor, además de llamar a EnfermeriaAI.onTranscript: se escucha
       por si alguna versión deja de usar la llamada directa, deduplicando
       el mismo trozo cuando llega por los dos canales. */
    try {
      if (typeof pl.addListener === "function") {
        pl.addListener("transcript", function (evento) {
          recibirTrozo(evento && evento.text, "evento");
        });
      }
    } catch (e) {}
    return true;
  }

  /* Recibe un trozo transcrito por Whisper. Si la enfermera está dictando,
     entra como frase final del reconocimiento (la pantalla lo añade sola
     a la transcripción y lo guarda como borrador). Si no hay dictado
     activo (trozo tardío tras detener), se escribe en el cuadro de
     Escuchar como hacía la versión anterior, para que nada se pierda. */
  function recibirTrozo(texto, canal) {
    var limpio = String(texto || "").trim();
    if (!limpio) return false;
    var ahoraMs = Date.now();
    if (
      limpio === ultimoTrozo.texto && canal !== ultimoTrozo.canal &&
      ahoraMs - ultimoTrozo.en < 2000
    ) {
      return true; // el mismo trozo por los dos canales: una sola vez
    }
    ultimoTrozo = { texto: limpio, en: ahoraMs, canal: canal || "" };
    if (reconocimientoActivo && reconocimientoActivo._activo && !reconocimientoActivo._abortado) {
      reconocimientoActivo._emitirFinal(limpio);
      refrescarDiagnostico();
      return true;
    }
    try {
      var ta = cuadroTranscripcion();
      if (!ta) {
        try {
          var previo = (store.session && store.session.borrador) || "";
          store.session.borrador = (previo ? previo.replace(/\s+$/, "") + " " : "") + limpio;
          guardar();
          return true;
        } catch (e2) { return false; }
      }
      var descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
      var setter = descriptor && descriptor.set;
      var nuevo = (ta.value ? ta.value.replace(/\s+$/, "") + " " : "") + limpio;
      if (setter) setter.call(ta, nuevo); else ta.value = nuevo;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  /* Puente que llama el plugin nativo (evalJs) con cada trozo de Whisper,
     con los errores de grabación y con el diagnóstico de nivel/segundos. */
  window.EnfermeriaAI = window.EnfermeriaAI || {};
  window.EnfermeriaAI.onTranscript = function () {
    /* El pase se dicta con el teclado del teléfono (2026-12-20): ningún
       trozo de Whisper debe escribirse en el recuadro. */
    return false;
  };
  window.EnfermeriaAI.onError = function (msg) {
    /* Un error de transcripción durante el pase NO pausa ni detiene la
       grabación: se muestra en el diagnóstico y se sigue escuchando.
       Solo la enfermera detiene el dictado. */
    mostrarDiagnostico(null, String(msg || "Error de grabación."));
    refrescarDiagnostico();
    return true;
  };
  window.EnfermeriaAI.onDiag = function () {
    refrescarDiagnostico();
    return true;
  };
  window.EnfermeriaAI.instalarReconocimientoNativo = instalarReconocimientoNativo;
  window.EnfermeriaAI.estadoModelos = function () {
    var pl = pluginAi();
    if (pl && pl.modelStatus) return pl.modelStatus();
    return Promise.resolve({ whisper: false, qwen: false, modo: "sin plugin nativo" });
  };
  /* Acceso de solo lectura para diagnóstico y pruebas. */
  window.EnfermeriaAI.accionesOffline = Object.keys(acciones);

  /* Ya no se instala el reconocimiento falso de Whisper (2026-12-20):
     la pantalla no lo usa y el dictado es el del teclado del teléfono. */

  try {
    console.log("[EnfermeriaIA-APK] capa offline activa: acciones locales, sin servidor" +
      (", pase dictado con el teléfono, un solo toque."));
  } catch (e) {}
})();
