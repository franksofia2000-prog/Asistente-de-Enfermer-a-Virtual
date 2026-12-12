/* ============================================================================
 * offline-shim.js — Capa offline local de la APK "Asistente IA Enfermería Cuba"
 * ----------------------------------------------------------------------------
 * Sustituye al servidor web del prototipo (Hatch): intercepta los POST a
 * "./actions" que hace el cliente React (createActionClient) y los resuelve
 * EN EL TELÉFONO, con los mismos nombres de acción y la misma forma de
 * respuesta ({data} o {error}). Los datos se guardan en localStorage
 * (clave "enf-cuba-apk-v1"): sin servidor, sin nube, sin internet.
 *
 * La transcripción por voz NO usa el reconocimiento del navegador ni de
 * Google (envían el audio a la nube). La hace Whisper Base dentro del
 * teléfono, a través del plugin nativo Capacitor "AiEngine"
 * (window.Capacitor.Plugins.AiEngine); el resumen/ordenado lo hace Qwen 1.5B
 * en el teléfono, por el mismo plugin. Si el plugin nativo no está presente
 * (por ejemplo, abriendo esta web en un navegador de escritorio), el
 * procesado usa un analizador determinista local y lo dice en el resumen
 * ("modo sin Qwen"): nunca finge que Qwen procesó cuando no lo hizo.
 *
 * Reglas que se mantienen, tal como Jordanys las fijó:
 *  - Grabación global, nunca se pausa sola; solo la enfermera la detiene.
 *  - Detener NUNCA borra: el borrador queda guardado y el audio solo se
 *    borra cuando la enfermera acepta el resumen (acceptSummary).
 *  - Notas firmadas e inmutables: la corrección es con adenda, nunca editar.
 *  - Pase largo (2026-12-11): se procesa solo en partes de 12.000
 *    caracteres de prompt y 20 frases como máximo por parte (cada frase
 *    da como mucho una nota, así que el tope de 20 notas por parte no
 *    pierde nada en un pase normal), acumulando todas; el resumen dice
 *    cuántas partes se procesaron y si alguna nota quedó fuera o alguna
 *    parte falló (el borrador queda para reintentarlo).
 *  - Alta (2026-12-11): las pendientes y los descartados llevan cama y
 *    patientId cuando se conocían al crearlos, y el alta borra solo los
 *    vinculados a ese paciente (por patientId o por su cama), más los
 *    mensajes del chat que preguntaban por esas pendientes; las notas sin
 *    cama conocida no se tocan nunca.
 *  - Admin: email fijo franksofia2000@gmail.com por defecto, PIN de 4
 *    dígitos que caduca a los 5 minutos, máximo 3 intentos, y otro
 *    dispositivo nunca cierra la sesión automáticamente.
 *  - El PIN por correo NO es real en esta APK sin servidor de correo: se
 *    genera en el teléfono y se muestra en pantalla como SIMULACIÓN, igual
 *    que en el prototipo. No se finge un envío que no existe.
 * ========================================================================== */
(function () {
  "use strict";
  var KEY = "enf-cuba-apk-v1";
  var ADMIN_EMAIL_DEFECTO = "franksofia2000@gmail.com";
  /* Topes de escala (2026-12-11, auditoría de robustez): el almacén es un
     solo JSON en localStorage (~5-10 MB en WebView) que se reescribe entero
     en cada acción. Sin topes, el chat, los descartados y los pendientes
     crecen sin fin y acaban llenando la cuota y perdiendo datos en silencio.
     Los datos clínicos (pacientes/notas/tareas/labs) NO se podan nunca
     solos: solo se borran al dar el alta o por decisión de la enfermera.
     El tope de pacientes (80) está por encima de los 40-50 recomendados
     por sala; es un guardarraíl, no un límite clínico. */
  var MAX_CHAT = 200, MAX_DISCARDED = 100, MAX_PENDING = 60, MAX_PATIENTS = 80;
  var PIN_SOLICITUD_INTERVALO_MS = 30000; // mínimo 30 s entre solicitudes de PIN
  /* Pase largo (2026-12-11): el prompt de Qwen admite 12.000 caracteres
     como máximo (el mismo límite que AiEnginePlugin.complete) y cada parte
     admite 20 notas como máximo. Un pase de 40-50 pacientes se divide solo
     en partes por frases y se procesa parte a parte, acumulando las notas
     y tareas de todas. El resumen final dice cuántas partes se procesaron
     y si alguna nota quedó fuera del límite por parte. */
  var MAX_PROMPT_CHARS = 12000, MAX_NOTAS_POR_PARTE = 20;
  var SALUDO_IA =
    "Hola, soy tu asistente de enfermería personalizado. ¿Comenzamos? Cuando pulses «Escuchar» transcribo el pase y ordeno las notas por cama y paciente. Si me falta la cama de alguna nota, te lo pregunto aquí, por texto, sin pausar la grabación.";

  /* ------------------------------ almacén -------------------------------- */
  function vacio() {
    return {
      seq: { patient: 1, note: 1, task: 1, lab: 1, pending: 1, discarded: 1, chat: 1, log: 1 },
      seeded: false,
      patients: [], notes: [], tasks: [], labs: [], pendingNotes: [], discarded: [],
      chat: [], stats: { altas: 0, notasRegistradas: 0, tareasCompletadas: 0, minutosAhorrados: 0 },
      session: { estado: "inactiva", audioBorrado: false, demoCorrida: false, borrador: "", ultimoProcesado: null },
      profile: null,
      admin: { email: ADMIN_EMAIL_DEFECTO, pin: null, pinExpiraEn: null, intentosFallidos: 0, bloqueado: false, dispositivoVinculado: false, ultimoAcceso: null, sesionNombre: null, sesionDispositivo: null, sesionDispositivoId: null, sesionDesde: null, verificadoNombre: null, verificadoDispositivo: null, verificadoDispositivoId: null, pinUltimaSolicitud: null, pinSolicitudes: 0 },
      sync: { modo: "ambas", ultimaSincronizacion: null },
      adminLogs: [],
      audio: { grabando: false, archivo: null } // nombre del WAV local; se borra en acceptSummary
    };
  }
  function cargar() {
    try { var s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && s.patients) return s; } catch (e) {}
    var s2 = vacio(); guardar(s2); return s2;
  }
  /* Poda solo de listas no clínicas. Nunca toca pacientes/notas/tareas/labs. */
  function podarListas(s, fuerte) {
    if (s.chat.length > MAX_CHAT) s.chat = s.chat.slice(-MAX_CHAT);
    if (s.discarded.length > MAX_DISCARDED) s.discarded = s.discarded.slice(-MAX_DISCARDED);
    if (s.pendingNotes.length > MAX_PENDING) s.pendingNotes = s.pendingNotes.slice(-MAX_PENDING);
    if (s.adminLogs.length > 30) s.adminLogs = s.adminLogs.slice(0, 30);
    if (fuerte) { s.chat = s.chat.slice(-50); s.discarded = s.discarded.slice(-20); s.pendingNotes = s.pendingNotes.slice(-20); }
  }
  function guardar(s) {
    podarListas(s, false);
    try { localStorage.setItem(KEY, JSON.stringify(s)); return true; }
    catch (e) {
      /* Cuota de localStorage llena: antes se perdía el guardado en
         silencio (catch vacío). Ahora se poda fuerte y se reintenta una
         vez; si sigue sin caber, queda en memoria y se avisa por consola
         en vez de fingir que se guardó. */
      try { podarListas(s, true); localStorage.setItem(KEY, JSON.stringify(s)); return true; }
      catch (e2) { try { console.warn("[EnfermeriaIA-APK] no se pudo guardar: almacenamiento local lleno; los datos quedan solo en memoria."); } catch (e3) {} return false; }
    }
  }
  var store = cargar();
  function nextId(tabla) { var id = store.seq[tabla]; store.seq[tabla] = id + 1; return id; }
  function ahora() { return new Date().toISOString(); }
  function nombreDe(p) {
    return [p.nombre, p.segundoNombre, p.primerApellido, p.segundoApellido].filter(Boolean).join(" ");
  }
  function horaValida(h) {
    if (!h) return null;
    var m = String(h).match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    var hh = Number(m[1]), mm = Number(m[2]);
    if (hh > 23 || mm > 59) return null;
    return (hh < 10 ? "0" : "") + hh + ":" + (mm < 10 ? "0" : "") + mm;
  }
  function logAcceso(quien, resultado, intentos) {
    store.adminLogs.unshift({ id: nextId("log"), nombre: quien.nombre || "Sin registrar", email: quien.email || "—", dispositivo: quien.dispositivo || "Dispositivo desconocido", dispositivoId: quien.dispositivoId || "desconocido", resultado: resultado, intentos: intentos || 0, createdAt: ahora() });
    store.adminLogs = store.adminLogs.slice(0, 30);
  }
  function dispositivoId() {
    var id = null;
    try { id = localStorage.getItem("enf-cuba-device-id"); } catch (e) {}
    if (!id) { id = "apk-" + Math.random().toString(36).slice(2, 10); try { localStorage.setItem("enf-cuba-device-id", id); } catch (e) {} }
    return id;
  }
  function pluginAi() {
    try { return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AiEngine) || null; } catch (e) { return null; }
  }

  function cuadroTranscripcion() {
    var ta = document.getElementById("transcripcion-pase");
    if (ta) return ta;
    var areas = document.querySelectorAll("textarea");
    for (var i = 0; i < areas.length; i++) if (areas[i].offsetParent !== null) return areas[i];
    return areas[0] || null;
  }
  function enfocarCuadroTranscripcion() {
    // Al pulsar Escuchar el cuadro queda enfocado solo: Whisper escribe
    // ahí automáticamente, sin tocar el cuadro ni el micrófono del teclado.
    setTimeout(function () {
      var ta = cuadroTranscripcion();
      if (ta) { try { ta.focus({ preventScroll: false }); } catch (e) { try { ta.focus(); } catch (e2) {} } }
    }, 350);
  }
  function avisarErrorEscucha(msg) {
    try {
      store.chat.push({ id: nextId("chat"), autor: "ia", texto: "⚠️ " + msg, pendingNoteId: null, createdAt: ahora() });
      guardar(store);
    } catch (e) {}
    mostrarDiagnostico(null, msg);
  }

  /* --------------------------- datos iniciales ---------------------------- */
  function sembrar() {
    if (store.seeded) return false;
    var p5 = { id: nextId("patient"), nombre: "María", segundoNombre: "Elena", primerApellido: "González", segundoApellido: "Pérez", cama: 5, diagnostico: "Neumonía adquirida en la comunidad", app: "Hipertensión arterial. Alergia a la penicilina." };
    var p7 = { id: nextId("patient"), nombre: "José", segundoNombre: null, primerApellido: "Ramírez", segundoApellido: "Torres", cama: 7, diagnostico: "Posoperatorio de apendicectomía (segundo día)", app: "Sin antecedentes patológicos de interés." };
    var p9 = { id: nextId("patient"), nombre: "Carmen", segundoNombre: "Luisa", primerApellido: "Hernández", segundoApellido: "Díaz", cama: 9, diagnostico: "Pielonefritis aguda", app: "Diabetes mellitus tipo 2. Litiasis renal previa." };
    var p12 = { id: nextId("patient"), nombre: "Pedro", segundoNombre: null, primerApellido: "Martínez", segundoApellido: "Ruiz", cama: 12, diagnostico: "Insuficiencia cardíaca descompensada", app: "Cardiopatía isquémica. Fibrilación auricular." };
    store.patients.push(p5, p7, p9, p12);
    var hace3d = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
    store.notes.push(
      { id: nextId("note"), patientId: p5.id, texto: "Paciente con tos productiva y fiebre de 38,2 °C. Se mantiene oxigenoterapia y se vigila la saturación.", autor: "Lic. Yamila Torres", rol: "enfermeria", origen: "manual", addendaOfId: null, createdAt: ahora() },
      { id: nextId("note"), patientId: p5.id, texto: "Se indica ceftriaxona 1 g EV cada 24 h y control de signos vitales cada 4 horas.", autor: "Dr. Reinier Cabrera", rol: "medicina", origen: "manual", addendaOfId: null, createdAt: ahora() },
      { id: nextId("note"), patientId: p7.id, texto: "Posoperatorio sin complicaciones. Herida quirúrgica limpia y seca. Dolor controlado con dipirona.", autor: "Lic. Yamila Torres", rol: "enfermeria", origen: "manual", addendaOfId: null, createdAt: ahora() },
      { id: nextId("note"), patientId: p9.id, texto: "Refiere dolor lumbar y disuria. Se canaliza vía periférica y se inicia hidratación parenteral.", autor: "Lic. Yamila Torres", rol: "enfermeria", origen: "manual", addendaOfId: null, createdAt: ahora() },
      { id: nextId("note"), patientId: p12.id, texto: "Disnea en reposo y edemas en miembros inferiores. Se coloca en posición de Fowler y se administra furosemida según indicación.", autor: "Dr. Reinier Cabrera", rol: "medicina", origen: "manual", addendaOfId: null, createdAt: ahora() }
    );
    store.tasks.push(
      { id: nextId("task"), patientId: p5.id, texto: "Administrar ceftriaxona 1 g EV", hora: "09:00", alarma: true, enCalendario: false, hecha: false, createdAt: ahora() },
      { id: nextId("task"), patientId: p5.id, texto: "Control de signos vitales", hora: "10:00", alarma: true, enCalendario: false, hecha: false, createdAt: ahora() },
      { id: nextId("task"), patientId: p7.id, texto: "Toma de muestra de laboratorio (control posoperatorio)", hora: "06:30", alarma: true, enCalendario: false, hecha: true, createdAt: hace3d },
      { id: nextId("task"), patientId: p9.id, texto: "Control de diuresis", hora: "13:00", alarma: true, enCalendario: false, hecha: false, createdAt: ahora() },
      { id: nextId("task"), patientId: p12.id, texto: "Extracción de sangre para ionograma", hora: "07:00", alarma: true, enCalendario: false, hecha: true, createdAt: hace3d }
    );
    store.labs.push(
      { id: nextId("lab"), patientId: p5.id, examen: "Hemograma completo", resultado: "Leucocitos 14,2 ×10⁹/L", referencia: "4,5 – 11,0 ×10⁹/L", estado: "alterado", recibidoEn: "07:40" },
      { id: nextId("lab"), patientId: p5.id, examen: "Proteína C reactiva", resultado: "86 mg/L", referencia: "< 10 mg/L", estado: "alterado", recibidoEn: "07:40" },
      { id: nextId("lab"), patientId: p9.id, examen: "Urocultivo", resultado: "En proceso", referencia: "—", estado: "normal", recibidoEn: "08:15" },
      { id: nextId("lab"), patientId: p9.id, examen: "Creatinina", resultado: "92 µmol/L", referencia: "49 – 90 µmol/L", estado: "alterado", recibidoEn: "08:15" },
      { id: nextId("lab"), patientId: p12.id, examen: "Ionograma", resultado: "K⁺ 3,4 mmol/L · Na⁺ 138 mmol/L", referencia: "K⁺ 3,5 – 5,1 · Na⁺ 136 – 145 mmol/L", estado: "alterado", recibidoEn: "07:55" }
    );
    store.chat.push({ id: nextId("chat"), autor: "ia", texto: SALUDO_IA, pendingNoteId: null, createdAt: ahora() });
    store.seeded = true;
    guardar(store);
    return true;
  }

  /* ------------------------------ getState -------------------------------- */
  function getState() {
    var hace2d = Date.now() - 2 * 24 * 60 * 60 * 1000;
    var a = store.admin;
    return {
      seeded: store.seeded || store.patients.length > 0,
      patients: store.patients.slice().sort(function (x, y) { return x.cama - y.cama; }),
      notes: store.notes.slice(),
      tasks: store.tasks.slice().sort(function (x, y) { return x.hora < y.hora ? -1 : 1; }),
      labs: store.labs.slice(),
      pendingNotes: store.pendingNotes.slice(),
      discarded: store.discarded.slice(),
      chat: store.chat.slice(),
      session: { estado: store.session.estado, audioBorrado: store.session.audioBorrado, demoCorrida: store.session.demoCorrida, borrador: store.session.borrador || "", ultimoProcesado: store.session.ultimoProcesado },
      stats: store.stats,
      cleanupCandidates: store.tasks.filter(function (t) { return t.hecha && new Date(t.createdAt).getTime() < hace2d; }),
      profile: store.profile,
      admin: { email: a.email, pinPendiente: Boolean(a.pin), pinExpiraEn: a.pinExpiraEn, intentosRestantes: Math.max(0, 3 - a.intentosFallidos), bloqueado: a.bloqueado, dispositivoVinculado: a.dispositivoVinculado, ultimoAcceso: a.ultimoAcceso, sesionNombre: a.sesionNombre, sesionDispositivo: a.sesionDispositivo, sesionDispositivoId: a.sesionDispositivoId, sesionDesde: a.sesionDesde, verificadoNombre: a.verificadoNombre, verificadoDispositivo: a.verificadoDispositivo, verificadoDispositivoId: a.verificadoDispositivoId },
      sync: store.sync,
      adminLogs: store.adminLogs.slice(0, 30)
    };
  }
  function bumpStats(notas, minutos) {
    store.stats.notasRegistradas += notas || 0;
    store.stats.minutosAhorrados += minutos || 0;
  }
  function porCama(cama) { return store.patients.find(function (p) { return p.cama === cama; }) || null; }
  /* Cuando una nota pendiente se asigna o se elimina, los mensajes del chat
     que la referenciaban (pendingNoteId) quedaban huérfanos y la UI podía
     intentar abrir una nota que ya no existe. */
  function limpiarReferenciasPendientes() {
    var vivos = {};
    store.pendingNotes.forEach(function (p) { vivos[p.id] = true; });
    store.chat.forEach(function (m) { if (m.pendingNoteId != null && !vivos[m.pendingNoteId]) m.pendingNoteId = null; });
  }

  /* ------------- Qwen en el teléfono (mismo prompt del prototipo) ---------- */
  function promptQwen(transcripcion) {
    var lista = store.patients.map(function (p) { return "cama " + p.cama + ": " + nombreDe(p) + " — " + p.diagnostico; }).join("\n");
    return [
      "Eres el módulo que resume el pase de guardia de una sala hospitalaria en Cuba para una enfermera.",
      "Recibes la transcripción de lo que se dijo en el pase y la lista de pacientes de la sala. Tu trabajo:",
      "1) Separa la transcripción en fragmentos. Solo es clínico lo vinculado a un paciente: cama, nombre, diagnóstico, medicamento, dosis, examen, laboratorio, quirófano, procedimiento, tarea u hora. La conversación personal, los chistes y las quejas van a «descartados», cada uno con su motivo breve.",
      "2) Si un fragmento clínico menciona una cama o un nombre de la lista, va a «notasAsignadas» con esa cama. Redacta «nota» como nota clínica breve y fiel a lo dicho, en tercera persona: NO inventes dosis, datos ni camas que no se dijeron.",
      "3) Si un fragmento es clínico pero no se puede saber de qué paciente es, va a «notasSinAsignar»: «nota» redactada igual y «textoOriginal» con el fragmento tal como se dijo.",
      "4) Si un fragmento trae una acción con hora (curación, recogida, toma de muestra, administración…), rellena «tarea» con la acción en infinitivo breve y «hora» en formato HH:MM de 24 horas (convierte «las once y media» en 11:30 y «las siete de la tarde» en 19:00). Si no hay tarea con hora, ambos en null.",
      "5) «resumenBreve»: una sola frase con el total de lo procesado.",
      "6) NO partas un mismo fragmento en dos: si una frase menciona una cama y dentro de la misma frase trae una tarea con hora, todo va junto en UN solo elemento de «notasAsignadas» con esa cama, su «tarea» y su «hora». Nunca repitas esa misma tarea también en «notasSinAsignar».",
      "Devuelve SOLO un JSON con esta forma: {\"notasAsignadas\":[{\"cama\":5,\"nota\":\"...\",\"tarea\":null,\"hora\":null}],\"notasSinAsignar\":[{\"nota\":\"...\",\"textoOriginal\":\"...\",\"tarea\":null,\"hora\":null}],\"descartados\":[{\"texto\":\"...\",\"motivo\":\"...\"}],\"resumenBreve\":\"...\"}",
      "",
      "Pacientes de la sala:", lista, "",
      "Transcripción del pase:", transcripcion
    ].join("\n");
  }
  function extraerJson(texto) {
    var t = String(texto || "").replace(/```json|```/g, "");
    var i = t.indexOf("{"), j = t.lastIndexOf("}");
    if (i < 0 || j <= i) throw new Error("Qwen no devolvió un JSON válido.");
    return JSON.parse(t.slice(i, j + 1));
  }
  /* Analizador determinista local. SOLO se usa si el plugin nativo de Qwen
     no está disponible (por ejemplo, en un navegador). Es un analizador por
     reglas, no una IA, y el resumen lo dice. En la APK real Qwen está
     incluido, así que este camino no debe activarse. */
  var NUMEROS = { una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20 };
  function normalizar(s) { return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
  function horaDeFragmento(frag) {
    var m = frag.match(/(\d{1,2}):(\d{2})/);
    if (m) return horaValida(m[1] + ":" + m[2]);
    m = normalizar(frag).match(/las\s+(\w+)(?:\s+y\s+media)?(?:\s+de\s+la\s+(tarde|noche))?/);
    if (m) { var h = NUMEROS[m[1]] || parseInt(m[1], 10); if (!h) return null; if ((m[2] === "tarde" || m[2] === "noche") && h < 12) h += 12; return horaValida(h + ":" + (frag.indexOf("media") >= 0 ? "30" : "00")); }
    return null;
  }
  function procesadoPorReglas(transcripcion, camaInicial) {
    var partes = String(transcripcion).split(/(?<=[.!?])\s+|\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var out = { notasAsignadas: [], notasSinAsignar: [], descartados: [], resumenBreve: "" };
    var ultimaCama = camaInicial || null; // Regla 6 del prompt: una frase con cama y su tarea
    // con hora van juntas; en el pase hablado la tarea suele venir en la
    // frase siguiente ("Cama 5: ... Curación a las 11:30"), así que una
    // frase clínica sin cama hereda la última cama mencionada. camaInicial
    // es la última cama de la parte anterior: un pase largo dividido en
    // partes hereda la cama entre partes igual que entre frases.
    partes.forEach(function (frag) {
      var n = normalizar(frag);
      if (/turno|fin de semana|cafe|broma|chiste|queja|partido|futbol/.test(n) && !/cama|paciente|medic|dosis|examen|laboratorio|curacion|muestra|quir[oó]fano/.test(n)) {
        /* El descartado lleva la cama/paciente que se conocía al crearlo
           (la última cama mencionada), para que el alta del paciente pueda
           borrar sus restos; si no se conocía ninguna, queda en null y el
           alta no lo toca nunca. */
        var pacD = ultimaCama ? porCama(ultimaCama) : null;
        out.descartados.push({ texto: frag, motivo: "Conversación personal, sin relación con ningún paciente.", cama: ultimaCama, patientId: pacD ? pacD.id : null }); return;
      }
      var cama = null, m = n.match(/cama\s+(\d{1,3})/) || n.match(/cama\s+(\w+)/);
      if (m) { cama = /^\d+$/.test(m[1]) ? Number(m[1]) : (NUMEROS[m[1]] || null); }
      if (!cama) { var p = store.patients.find(function (pp) { return n.indexOf(normalizar(pp.nombre)) >= 0 || n.indexOf(normalizar(pp.primerApellido)) >= 0; }); if (p) cama = p.cama; }
      if (cama && porCama(cama)) ultimaCama = cama;
      if (!cama) cama = ultimaCama;
      var hora = horaDeFragmento(frag);
      var tarea = null;
      var tm = frag.match(/(curaci[oó]n[^.,;]*|recog\w+[^.,;]*|toma de muestra[^.,;]*|administr\w+[^.,;]*|extracci[oó]n[^.,;]*)/i);
      if (tm && hora) tarea = tm[1].trim();
      var item = { cama: cama, nota: frag, tarea: tarea, hora: hora };
      if (cama && porCama(cama)) out.notasAsignadas.push(item);
      else out.notasSinAsignar.push({ nota: frag, textoOriginal: frag, tarea: tarea, hora: hora, cama: cama });
    });
    out._ultimaCama = ultimaCama; // para heredar la cama a la parte siguiente
    out.resumenBreve = "Procesado en el teléfono (modo sin Qwen): " + out.notasAsignadas.length + " notas asignadas, " + out.notasSinAsignar.length + " pendientes y " + out.descartados.length + " descartados.";
    return out;
  }
  /* Aplica el resultado de UNA parte del pase (Qwen o por reglas) y
     devuelve los contadores, sin cerrar el procesado: el cierre (resumen
     final, pregunta por la primera pendiente, borrador) lo hace
     cerrarProcesado una sola vez, con los totales de TODAS las partes.
     Cada categoría se limita a MAX_NOTAS_POR_PARTE y lo que sobra se cuenta
     en `fuera` para avisar en el resumen, en vez de perderse en silencio.
     Las pendientes y los descartados llevan `cama` y `patientId` cuando se
     conocían al crearlos, para que el alta del paciente borre sus restos. */
  function aplicarResultado(r) {
    var notas = 0, tareas = 0, pendientes = 0, descartados = 0, fuera = 0, primerPendienteId = null, primerPendienteTexto = "";
    (r.notasAsignadas || []).forEach(function (n, i) {
      if (i >= MAX_NOTAS_POR_PARTE) { fuera++; return; }
      var patient = porCama(n.cama), hora = horaValida(n.hora), tarea = (n.tarea || "").trim() || null;
      if (!patient) {
        var pd = { id: nextId("pending"), texto: n.nota, horaSugerida: hora, tareaSugerida: tarea, cama: (typeof n.cama === "number" ? n.cama : null), patientId: null, createdAt: ahora() };
        store.pendingNotes.push(pd); pendientes++;
        if (primerPendienteId === null) { primerPendienteId = pd.id; primerPendienteTexto = n.nota; }
        return;
      }
      store.notes.push({ id: nextId("note"), patientId: patient.id, texto: n.nota, autor: "Resumen IA — pendiente de tu firma", rol: "enfermeria", origen: "ia", addendaOfId: null, createdAt: ahora() });
      notas++;
      if (tarea && hora) { store.tasks.push({ id: nextId("task"), patientId: patient.id, texto: tarea, hora: hora, alarma: true, enCalendario: false, hecha: false, createdAt: ahora() }); tareas++; }
    });
    (r.notasSinAsignar || []).forEach(function (n, i) {
      if (i >= MAX_NOTAS_POR_PARTE) { fuera++; return; }
      var hora2 = horaValida(n.hora), tarea2 = (n.tarea || "").trim() || null;
      var cama2 = (typeof n.cama === "number" ? n.cama : null);
      var pac2 = cama2 != null ? porCama(cama2) : null;
      var pd2 = { id: nextId("pending"), texto: "«" + (n.textoOriginal || n.nota) + "» — nota de la IA: " + n.nota, horaSugerida: hora2, tareaSugerida: tarea2, cama: cama2, patientId: pac2 ? pac2.id : null, createdAt: ahora() };
      store.pendingNotes.push(pd2); pendientes++;
      if (primerPendienteId === null) { primerPendienteId = pd2.id; primerPendienteTexto = n.nota; }
    });
    (r.descartados || []).forEach(function (d, i) {
      if (i >= MAX_NOTAS_POR_PARTE) { fuera++; return; }
      var camaD = (typeof d.cama === "number" ? d.cama : null);
      var pacD = camaD != null ? porCama(camaD) : null;
      store.discarded.push({ id: nextId("discarded"), texto: d.texto, motivo: d.motivo, cama: camaD, patientId: pacD ? pacD.id : null, createdAt: ahora() }); descartados++;
    });
    guardar(store);
    return { notas: notas, tareas: tareas, pendientes: pendientes, descartados: descartados, fuera: fuera, primerPendienteId: primerPendienteId, primerPendienteTexto: primerPendienteTexto };
  }
  function sumarTotales(total, c) {
    total.notas += c.notas; total.tareas += c.tareas; total.pendientes += c.pendientes; total.descartados += c.descartados; total.fuera += c.fuera;
    if (total.primerPendienteId === null && c.primerPendienteId !== null) { total.primerPendienteId = c.primerPendienteId; total.primerPendienteTexto = c.primerPendienteTexto; }
  }
  function totalVacio() { return { notas: 0, tareas: 0, pendientes: 0, descartados: 0, fuera: 0, primerPendienteId: null, primerPendienteTexto: "" }; }
  /* Divide el pase en partes por frases, de forma que el prompt de cada
     parte (instrucciones + lista de pacientes + texto) no supere
     MAX_PROMPT_CHARS y que ninguna parte lleve más de MAX_NOTAS_POR_PARTE
     frases: cada frase da como mucho una nota, así que con 20 frases la
     parte no supera nunca el tope de 20 notas y nada se pierde por el
     límite por parte. Una sola frase más larga que el límite queda como
     parte propia y Qwen la rechazará: esa parte se cuenta como fallida y el
     resumen lo dice, en vez de perder el pase entero. */
  function dividirEnPartes(transcripcion) {
    var frases = String(transcripcion).split(/(?<=[.!?])\s+|\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var base = promptQwen("").length; // instrucciones + lista de pacientes
    var partes = [], actual = "", nFrases = 0;
    frases.forEach(function (f) {
      var candidato = actual ? actual + " " + f : f;
      if (actual && (nFrases >= MAX_NOTAS_POR_PARTE || base + candidato.length > MAX_PROMPT_CHARS)) { partes.push(actual); actual = f; nFrases = 1; }
      else { actual = candidato; nFrases++; }
    });
    if (actual) partes.push(actual);
    return partes;
  }
  /* Cierre único del procesado, con los totales de todas las partes. El
     resumen dice cuántas partes se procesaron, si alguna falló y si alguna
     nota quedó fuera del límite por parte. Si alguna parte falló, el
     borrador (texto completo) queda guardado para volver a procesarlo; si
     todo fue bien, se limpia como antes. Solo se pregunta por la PRIMERA
     nota pendiente de todo el pase, no una por parte. */
  function cerrarProcesado(total, nPartes, partesOk, partesFallidas, textoOriginal, modoSinQwen) {
    var resumen = (modoSinQwen ? "Procesado en el teléfono (modo sin Qwen): " : "") +
      total.notas + " notas, " + total.tareas + " tareas, " + total.pendientes + " pendientes y " + total.descartados + " descartados, en " + nPartes + (nPartes === 1 ? " parte" : " partes") +
      " (" + partesOk + (partesOk === 1 ? " correcta" : " correctas") + (partesFallidas > 0 ? ", " + partesFallidas + (partesFallidas === 1 ? " con error" : " con error") : "") + ").";
    if (total.fuera > 0) resumen += " " + total.fuera + (total.fuera === 1 ? " nota quedó" : " notas quedaron") + " fuera del límite de " + MAX_NOTAS_POR_PARTE + " por parte y no se registraron: repásalas en otro pase más corto.";
    if (partesFallidas > 0) resumen += " Las partes con error no se procesaron; el borrador queda guardado para que vuelvas a procesarlo.";
    if (total.primerPendienteId !== null) {
      store.chat.push({ id: nextId("chat"), autor: "ia", texto: "Estoy procesando el pase y sigo grabando, no he pausado nada. Me falta un dato: ¿de qué cama es esta nota? «" + total.primerPendienteTexto + "» Escríbeme la cama aquí, por ejemplo: cama 7.", pendingNoteId: total.primerPendienteId, createdAt: ahora() });
    }
    store.session.demoCorrida = true;
    store.session.borrador = partesFallidas > 0 ? textoOriginal : "";
    if (store.session.estado === "inactiva") store.session.estado = "resumen_pendiente";
    store.session.ultimoProcesado = { resumen: resumen, notas: total.notas, tareas: total.tareas, pendientes: total.pendientes, descartados: total.descartados, fuera: total.fuera, partes: nPartes, partesProcesadas: partesOk, partesFallidas: partesFallidas, en: ahora() };
    guardar(store);
    return { notasCreadas: total.notas, tareasCreadas: total.tareas, pendientesCreadas: total.pendientes, descartadosCreados: total.descartados, notasFuera: total.fuera, partes: nPartes, partesProcesadas: partesOk, partesFallidas: partesFallidas, resumenBreve: resumen };
  }

  /* ------------------------------ acciones -------------------------------- */
  var acciones = {
    getState: function () { return getState(); },
    seedDemo: function () { return { seeded: sembrar() }; },
    resetDemo: function () { var a = store.admin.email; store = vacio(); store.admin.email = a; sembrar(); guardar(store); return { ok: true }; },
    addPatient: function (a) {
      if (!a.nombre || !a.primerApellido || !a.segundoApellido || !a.diagnostico || !a.app) throw new Error("Falta la cabecera obligatoria del paciente.");
      if (store.patients.length >= MAX_PATIENTS) throw new Error("La sala ya tiene " + MAX_PATIENTS + " pacientes activos: da de alta a alguno antes de añadir otro.");
      if (a.cama != null && store.patients.some(function (p) { return p.cama === a.cama; })) throw new Error("La cama " + a.cama + " ya está ocupada por otro paciente.");
      var p = { id: nextId("patient"), nombre: a.nombre.trim(), segundoNombre: (a.segundoNombre || "").trim() || null, primerApellido: a.primerApellido.trim(), segundoApellido: a.segundoApellido.trim(), cama: a.cama, diagnostico: a.diagnostico.trim(), app: a.app.trim() };
      store.patients.push(p); guardar(store); return { id: p.id };
    },
    addNote: function (a) {
      var n = { id: nextId("note"), patientId: a.patientId, texto: a.texto, autor: a.autor, rol: a.rol, origen: "manual", addendaOfId: a.addendaOfId || null, createdAt: ahora() };
      store.notes.push(n); bumpStats(1, 4); guardar(store); return { id: n.id };
    },
    addTask: function (a) {
      var t = { id: nextId("task"), patientId: a.patientId, texto: a.texto, hora: a.hora, alarma: true, enCalendario: false, hecha: false, createdAt: ahora() };
      store.tasks.push(t); guardar(store); return { id: t.id };
    },
    toggleTask: function (a) {
      var t = store.tasks.find(function (x) { return x.id === a.taskId; });
      if (!t) throw new Error("Esa tarea ya no existe.");
      t.hecha = a.hecha; if (a.hecha) store.stats.tareasCompletadas++; guardar(store); return { ok: true };
    },
    sendTaskToCalendar: function (a) {
      var t = store.tasks.find(function (x) { return x.id === a.taskId; });
      if (!t) throw new Error("Esa tarea ya no existe.");
      t.enCalendario = true; guardar(store);
      // En la APK la alarma la programa el sistema (AlarmManager) desde el
      // plugin nativo; aquí se marca en calendario y la alarma queda activa.
      return { ok: true };
    },
    addLabResult: function (a) {
      var l = { id: nextId("lab"), patientId: a.patientId, examen: a.examen, resultado: a.resultado, referencia: a.referencia || "—", estado: a.estado, recibidoEn: a.recibidoEn };
      store.labs.push(l); guardar(store); return { id: l.id };
    },
    startListening: function () {
      var pl = pluginAi();
      enfocarCuadroTranscripcion();
      if (!pl || !pl.startRecording) {
        var msgSinPlugin = "El micrófono de Whisper no está disponible en esta aplicación. Cierra la aplicación, vuelve a abrirla y pulsa Escuchar; si sigue igual, reinstala la APK actualizada.";
        avisarErrorEscucha(msgSinPlugin);
        return { ok: false, error: msgSinPlugin };
      }
      // No fingir grabación: solo se marca grabando si el plugin nativo
      // confirma (permiso concedido y micrófono activo). El error se
      // muestra en pantalla y en el chat, nunca se traga en silencio.
      return pl.startRecording().then(function () {
        store.session.estado = "grabando"; store.session.audioBorrado = false; guardar(store);
        enfocarCuadroTranscripcion();
        return { ok: true };
      }).catch(function (err) {
        store.session.estado = "inactiva"; guardar(store);
        var msg = (err && err.message) ? err.message : String(err || "No se pudo activar el micrófono.");
        avisarErrorEscucha(msg);
        // No lanzar: lanzar sacaba a la enfermera de la vista Escuchar.
        return { ok: false, error: msg };
      });
    },
    saveTranscriptionDraft: function (a) {
      store.session.borrador = (a.texto || "").trim() ? a.texto : ""; guardar(store); return { ok: true };
    },
    runDemoPase: function () {
      // Compatibilidad: la demo antigua ya no se usa en la UI, pero se
      // mantiene el resultado que el prototipo generaba.
      if (store.session.estado !== "grabando") throw new Error("Primero pulsa «Escuchar» para activar la grabación.");
      return procesarTranscripcion({ transcripcion: "Cama 5: se mantiene la antibioticoterapia y se vigila la temperatura cada 4 horas. Curación de la herida a las 11:30. Cama 9: paciente afebril, tolera la vía oral. Toma de muestra de laboratorio, hemograma, a las 19:00. Oye, ¿y al final qué pasó con el turno del fin de semana? Comentario en tono de broma sobre el café de la sala. Hay que recoger al paciente en el salón de operaciones a las 12:00." });
    },
    procesarTranscripcion: function (a) { return procesarTranscripcion(a); },
    stopListening: function () {
      // DETENER NUNCA BORRA: el borrador queda guardado y el audio queda en
      // el teléfono hasta que la enfermera acepte el resumen.
      var hubo = store.session.demoCorrida || store.notes.some(function (n) { return n.origen === "ia"; }) || store.pendingNotes.length > 0;
      store.session.estado = hubo ? "resumen_pendiente" : "inactiva"; guardar(store);
      var pl = pluginAi();
      if (pl && pl.stopRecording) {
        // Al detener, el plugin transcribe el último trozo y lo escribe
        // en el cuadro por onTranscript; si falla, se avisa, no se traga.
        pl.stopRecording().catch(function (err) { avisarErrorEscucha((err && err.message) || "No se pudo detener la grabación correctamente."); });
      }
      return { ok: true };
    },
    acceptSummary: function () {
      store.session.estado = "inactiva"; guardar(store);
      store.chat.push({ id: nextId("chat"), autor: "ia", texto: "Resumen aceptado y firmado. El audio del pase se ha borrado del teléfono: solo quedan las notas de texto, que ocupan unos pocos KB.", pendingNoteId: null, createdAt: ahora() });
      var n = store.notes.filter(function (x) { return x.origen === "ia"; }).length;
      bumpStats(n, n * 6); guardar(store);
      var pl = pluginAi();
      if (pl && pl.deleteAudio) {
        /* Antes audioBorrado se ponía a true antes de saber si el borrado
           había funcionado. Ahora solo se marca cuando el plugin confirma
           el borrado; si falla, queda en false y el audio sigue en el
           teléfono (el plugin borra además todos los WAV huérfanos). */
        pl.deleteAudio().then(function () { store.session.audioBorrado = true; guardar(store); }).catch(function () { store.session.audioBorrado = false; guardar(store); });
      } else { store.session.audioBorrado = true; guardar(store); }
      return { ok: true };
    },
    sendChatMessage: function (a) {
      store.chat.push({ id: nextId("chat"), autor: "enfermera", texto: a.texto, pendingNoteId: null, createdAt: ahora() });
      var asignadaA = null;
      var primera = store.pendingNotes[0];
      var m = String(a.texto || "").match(/cama\s*(\d{1,3})/i);
      if (primera && m) {
        var patient = porCama(Number(m[1]));
        if (patient) {
          store.notes.push({ id: nextId("note"), patientId: patient.id, texto: "Nota del pase asignada por ti: " + primera.texto, autor: "Resumen IA — asignada por la enfermera", rol: "enfermeria", origen: "ia", addendaOfId: null, createdAt: ahora() });
          store.pendingNotes = store.pendingNotes.filter(function (x) { return x.id !== primera.id; });
          limpiarReferenciasPendientes();
          if (primera.tareaSugerida && primera.horaSugerida) store.tasks.push({ id: nextId("task"), patientId: patient.id, texto: primera.tareaSugerida, hora: primera.horaSugerida, alarma: true, enCalendario: false, hecha: false, createdAt: ahora() });
          store.chat.push({ id: nextId("chat"), autor: "ia", texto: "Hecho. He asignado esa nota a la cama " + patient.cama + " (" + nombreDe(patient) + ") y he creado la tarea «" + (primera.tareaSugerida || "Recoger en el salón de operaciones") + "» a las " + (primera.horaSugerida || "12:00") + " con su alarma. Sigo escuchando; la grabación no se ha pausado.", pendingNoteId: null, createdAt: ahora() });
          asignadaA = nombreDe(patient);
        } else {
          store.chat.push({ id: nextId("chat"), autor: "ia", texto: "No tengo ningún paciente registrado en la cama " + m[1] + ". Revisa el número de cama y escríbelo de nuevo, por ejemplo: cama 7.", pendingNoteId: null, createdAt: ahora() });
        }
      }
      guardar(store); return { asignadaA: asignadaA };
    },
    assignPendingNote: function (a) {
      var p = store.pendingNotes.find(function (x) { return x.id === a.pendingNoteId; });
      if (!p) throw new Error("Esa nota pendiente ya no existe.");
      store.notes.push({ id: nextId("note"), patientId: a.patientId, texto: "Nota del pase asignada por ti: " + p.texto, autor: "Resumen IA — asignada por la enfermera", rol: "enfermeria", origen: "ia", addendaOfId: null, createdAt: ahora() });
      store.pendingNotes = store.pendingNotes.filter(function (x) { return x.id !== p.id; });
      limpiarReferenciasPendientes();
      if (p.tareaSugerida && p.horaSugerida) store.tasks.push({ id: nextId("task"), patientId: a.patientId, texto: p.tareaSugerida, hora: p.horaSugerida, alarma: true, enCalendario: false, hecha: false, createdAt: ahora() });
      guardar(store); return { ok: true };
    },
    restoreDiscarded: function (a) {
      var d = store.discarded.find(function (x) { return x.id === a.discardedId; });
      if (!d) throw new Error("Ese fragmento ya no está en la lista.");
      store.notes.push({ id: nextId("note"), patientId: a.patientId, texto: "Recuperado de descartados por la enfermera: " + d.texto, autor: "Enfermería", rol: "enfermeria", origen: "manual", addendaOfId: null, createdAt: ahora() });
      store.discarded = store.discarded.filter(function (x) { return x.id !== d.id; });
      guardar(store); return { ok: true };
    },
    deleteDiscarded: function (a) { store.discarded = store.discarded.filter(function (x) { return x.id !== a.discardedId; }); guardar(store); return { ok: true }; },
    cleanupTasks: function (a) { store.tasks = store.tasks.filter(function (t) { return a.taskIds.indexOf(t.id) < 0; }); guardar(store); return { ok: true }; },
    dischargePatient: function (a) {
      var pid = a.patientId;
      var paciente = store.patients.find(function (p) { return p.id === pid; });
      var camaPaciente = paciente ? paciente.cama : null;
      /* Restos huérfanos (2026-12-11): las pendientes y los descartados ya
         llevan cama/patientId cuando se conocían al crearlos. Al dar el
         alta se borran SOLO los vinculados a ESTE paciente: por patientId,
         o por cama cuando la nota nombra la cama de este paciente y aún no
         tenía patientId (p. ej. Qwen dijo «cama 15» cuando la cama estaba
         vacía y luego se ingresó ahí a este paciente). Las notas sin cama
         conocida no se tocan nunca: podrían ser de otro paciente. Los
         mensajes del chat que preguntaban por una pendiente borrada se
         borran enteros (la pregunta ya no tiene sentido sin su nota); las
         demás referencias se limpian como antes. Las notas/tareas/labs
         firmadas del paciente solo se borran con la confirmación de alta
         que ya existe en la UI, como antes. */
      function esDelPaciente(x) {
        if (x.patientId != null) return x.patientId === pid;
        return camaPaciente != null && x.cama != null && x.cama === camaPaciente;
      }
      var idsPendientesBorrados = store.pendingNotes.filter(esDelPaciente).map(function (x) { return x.id; });
      var pendientesBorradas = idsPendientesBorrados.length;
      var descartadosBorrados = store.discarded.filter(esDelPaciente).length;
      store.pendingNotes = store.pendingNotes.filter(function (x) { return !esDelPaciente(x); });
      store.discarded = store.discarded.filter(function (x) { return !esDelPaciente(x); });
      var mensajesBorrados = 0;
      store.chat = store.chat.filter(function (m) {
        if (m.pendingNoteId != null && idsPendientesBorrados.indexOf(m.pendingNoteId) >= 0) { mensajesBorrados++; return false; }
        return true;
      });
      store.notes = store.notes.filter(function (n) { return n.patientId !== pid; });
      store.tasks = store.tasks.filter(function (t) { return t.patientId !== pid; });
      store.labs = store.labs.filter(function (l) { return l.patientId !== pid; });
      store.patients = store.patients.filter(function (p) { return p.id !== pid; });
      limpiarReferenciasPendientes();
      store.stats.altas++; guardar(store);
      return { ok: true, pendientesEliminados: pendientesBorradas, descartadosEliminados: descartadosBorrados, mensajesChatEliminados: mensajesBorrados };
    },
    registerUser: function (a) {
      store.profile = { nombre: a.nombre, consentimiento: true, registradoEn: ahora(), ultimaActividad: ahora(), diasUso: 1, acciones: 0 };
      guardar(store); return { ok: true };
    },
    touchActivity: function () { if (store.profile) { store.profile.ultimaActividad = ahora(); store.profile.acciones++; guardar(store); } return { ok: true }; },
    setAdminEmail: function (a) { return setAdminEmail(a); },
    requestAdminPin: function (a) { return requestAdminPin(a); },
    verifyAdminPin: function (a) { return verifyAdminPin(a); },
    expelAdminSession: function (a) { return expelAdminSession(a); },
    unlinkAdminDevice: function (a) { return unlinkAdminDevice(a); },
    resetAdminAccess: function () { store.admin.pin = null; store.admin.pinExpiraEn = null; store.admin.intentosFallidos = 0; store.admin.bloqueado = false; store.admin.dispositivoVinculado = false; store.admin.sesionNombre = null; store.admin.sesionDispositivo = null; store.admin.sesionDispositivoId = null; store.admin.sesionDesde = null; store.admin.verificadoNombre = null; store.admin.verificadoDispositivo = null; store.admin.verificadoDispositivoId = null; guardar(store); return { ok: true }; },
    setSyncMode: function (a) { store.sync.modo = a.modo; guardar(store); return { ok: true }; },
    syncPanel: function (a) {
      // Sin servidor no hay sincronización real entre teléfonos: solo se
      // registra la hora local. El modo (wifi/móvil/ambas) se respeta en la
      // lógica de aviso, igual que en el prototipo.
      var tipo = a.tipoConexion || "wifi";
      if (store.sync.modo === "wifi" && tipo === "movil") return { ok: false, motivo: "modo_no_permite", sincronizadoEn: null };
      if (store.sync.modo === "movil" && tipo === "wifi") return { ok: false, motivo: "modo_no_permite", sincronizadoEn: null };
      if (tipo === "movil" && !a.avisoAceptado) return { ok: false, motivo: "falta_aviso", sincronizadoEn: null };
      store.sync.ultimaSincronizacion = ahora(); guardar(store);
      return { ok: true, motivo: "sincronizado", sincronizadoEn: store.sync.ultimaSincronizacion };
    }
  };
  function procesarTranscripcion(a) {
    var texto = String((a && a.transcripcion) || "").trim();
    if (texto.length < 10) throw new Error("La transcripción está vacía: habla o escribe el pase primero.");
    if (store.patients.length === 0) throw new Error("No hay pacientes registrados en la sala: registra primero las cabeceras.");
    // Pase largo (2026-12-11): se divide solo en partes y se procesa parte
    // a parte, acumulando notas/tareas de todas. La enfermera no hace nada
    // manual. El resumen final dice cuántas partes se procesaron y si
    // alguna nota quedó fuera o alguna parte falló.
    var partes = dividirEnPartes(texto);
    var pl = pluginAi();
    if (pl && pl.complete) {
      // Con Qwen: parte a parte, en serie. Si una parte falla (prompt
      // demasiado largo, Qwen sin memoria...), se cuenta y se sigue con
      // las demás; el borrador queda guardado para reintentarlo.
      var total = totalVacio();
      var ok = 0, fallidas = 0;
      var cadena = Promise.resolve();
      partes.forEach(function (parte) {
        cadena = cadena.then(function () {
          return pl.complete({ prompt: promptQwen(parte), maxTokens: 1200 }).then(function (res) {
            var r = extraerJson(res && res.text ? res.text : "");
            sumarTotales(total, aplicarResultado(r));
            ok++;
          }).catch(function () { fallidas++; });
        });
      });
      return cadena.then(function () { return cerrarProcesado(total, partes.length, ok, fallidas, texto, false); });
    }
    // Sin Qwen (analizador por reglas): también parte a parte, para que el
    // límite de 20 notas por parte no se coma un pase largo en silencio.
    // La última cama mencionada se hereda de una parte a la siguiente,
    // igual que entre frases dentro de una parte.
    var totalR = totalVacio();
    var ultimaCama = null;
    partes.forEach(function (parte) {
      var r = procesadoPorReglas(parte, ultimaCama);
      ultimaCama = r._ultimaCama;
      sumarTotales(totalR, aplicarResultado(r));
    });
    return cerrarProcesado(totalR, partes.length, partes.length, 0, texto, true);
  }

  /* --------------------------- admin (PIN, 4 dígitos) --------------------- */
  function sinSesion() { return { sesionNombre: null, sesionDispositivo: null, sesionDispositivoId: null, sesionDesde: null, verificadoNombre: null, verificadoDispositivo: null, verificadoDispositivoId: null }; }
  function requestAdminPin(quien) {
    var a = store.admin;
    if (a.bloqueado) { logAcceso(quien, "bloqueado", a.intentosFallidos); guardar(store); return { enviado: false, bloqueado: true, pinSimulado: null, expiraEn: null }; }
    /* Antes no había límite de solicitudes: se podía pedir un PIN nuevo
       sin parar (cada solicitud invalida el anterior y genera otro).
       Ahora hay un intervalo mínimo de 30 s entre solicitudes. */
    var ahoraMs = Date.now();
    if (a.pinUltimaSolicitud && ahoraMs - new Date(a.pinUltimaSolicitud).getTime() < PIN_SOLICITUD_INTERVALO_MS) {
      logAcceso(quien, "solicitud_demasiado_pronto", a.intentosFallidos); guardar(store);
      return { enviado: false, bloqueado: false, motivo: "espera", pinSimulado: null, expiraEn: a.pinExpiraEn };
    }
    var pin = String(Math.floor(1000 + Math.random() * 9000));
    a.pin = pin; a.pinExpiraEn = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    a.pinUltimaSolicitud = new Date(ahoraMs).toISOString(); a.pinSolicitudes = (a.pinSolicitudes || 0) + 1;
    logAcceso(quien, "solicitud", a.intentosFallidos); guardar(store);
    // SIN SERVIDOR DE CORREO: el PIN se muestra en pantalla (SIMULACIÓN).
    // El envío real por correo a franksofia2000@gmail.com exige un servidor;
    // está pendiente y documentado en README.md. No se finge el envío.
    return { enviado: true, bloqueado: false, pinSimulado: pin, expiraEn: a.pinExpiraEn };
  }
  function verifyAdminPin(a) {
    var adm = store.admin, quien = a;
    if (adm.bloqueado) { logAcceso(quien, "bloqueado", adm.intentosFallidos); guardar(store); return { ok: false, bloqueado: true, intentosRestantes: 0, motivo: "bloqueado", sesionNombre: adm.sesionNombre, sesionDispositivo: adm.sesionDispositivo, sesionDispositivoId: adm.sesionDispositivoId, sesionDesde: adm.sesionDesde, verificadoNombre: adm.verificadoNombre, verificadoDispositivo: adm.verificadoDispositivo, verificadoDispositivoId: adm.verificadoDispositivoId }; }
    if (!adm.pin || !adm.pinExpiraEn || new Date(adm.pinExpiraEn).getTime() < Date.now()) { logAcceso(quien, "fallido", adm.intentosFallidos); guardar(store); return { ok: false, bloqueado: false, intentosRestantes: Math.max(0, 3 - adm.intentosFallidos), motivo: "caducado", sesionNombre: adm.sesionNombre, sesionDispositivo: adm.sesionDispositivo, sesionDispositivoId: adm.sesionDispositivoId, sesionDesde: adm.sesionDesde, verificadoNombre: adm.verificadoNombre, verificadoDispositivo: adm.verificadoDispositivo, verificadoDispositivoId: adm.verificadoDispositivoId }; }
    if (String(a.pin) !== adm.pin) {
      adm.intentosFallidos++;
      if (adm.intentosFallidos >= 3) adm.bloqueado = true;
      logAcceso(quien, adm.bloqueado ? "bloqueado" : "fallido", adm.intentosFallidos); guardar(store);
      return { ok: false, bloqueado: adm.bloqueado, intentosRestantes: Math.max(0, 3 - adm.intentosFallidos), motivo: adm.bloqueado ? "bloqueado" : "incorrecto", sesionNombre: adm.sesionNombre, sesionDispositivo: adm.sesionDispositivo, sesionDispositivoId: adm.sesionDispositivoId, sesionDesde: adm.sesionDesde, verificadoNombre: adm.verificadoNombre, verificadoDispositivo: adm.verificadoDispositivo, verificadoDispositivoId: adm.verificadoDispositivoId };
    }
    adm.pin = null; adm.pinExpiraEn = null; adm.intentosFallidos = 0; adm.ultimoAcceso = ahora();
    var miId = dispositivoId();
    if (!adm.sesionDispositivoId) {
      adm.sesionNombre = quien.nombre || "Sin registrar"; adm.sesionDispositivo = quien.dispositivo || "Este teléfono"; adm.sesionDispositivoId = miId; adm.sesionDesde = ahora(); adm.dispositivoVinculado = true;
    } else if (adm.sesionDispositivoId !== miId) {
      adm.verificadoNombre = quien.nombre || "Sin registrar"; adm.verificadoDispositivo = quien.dispositivo || "Otro teléfono"; adm.verificadoDispositivoId = miId;
    }
    logAcceso(quien, "correcto", 0); guardar(store);
    return { ok: true, bloqueado: false, intentosRestantes: 3, motivo: "correcto", sesionNombre: adm.sesionNombre, sesionDispositivo: adm.sesionDispositivo, sesionDispositivoId: adm.sesionDispositivoId, sesionDesde: adm.sesionDesde, verificadoNombre: adm.verificadoNombre, verificadoDispositivo: adm.verificadoDispositivo, verificadoDispositivoId: adm.verificadoDispositivoId };
  }
  function setAdminEmail(a) {
    var adm = store.admin;
    if (adm.bloqueado) return { ok: false, bloqueado: true, intentosRestantes: 0, motivo: "bloqueado" };
    if (!adm.pin || new Date(adm.pinExpiraEn || 0).getTime() < Date.now()) return { ok: false, bloqueado: false, intentosRestantes: Math.max(0, 3 - adm.intentosFallidos), motivo: "sin_pin" };
    if (String(a.pin) !== adm.pin) {
      adm.intentosFallidos++; if (adm.intentosFallidos >= 3) adm.bloqueado = true; guardar(store);
      return { ok: false, bloqueado: adm.bloqueado, intentosRestantes: Math.max(0, 3 - adm.intentosFallidos), motivo: "incorrecto" };
    }
    adm.email = a.email; adm.pin = null; adm.pinExpiraEn = null; adm.intentosFallidos = 0; guardar(store);
    return { ok: true, bloqueado: false, intentosRestantes: 3, motivo: "cambiado" };
  }
  function expelAdminSession(quien) {
    var adm = store.admin, miId = dispositivoId();
    if (!adm.sesionDispositivoId) return { ok: false, motivo: "sin_sesion" };
    if (adm.sesionDispositivoId === miId) return { ok: false, motivo: "es_tu_sesion" };
    if (adm.verificadoDispositivoId !== miId) return { ok: false, motivo: "sin_verificacion" };
    adm.sesionNombre = adm.verificadoNombre; adm.sesionDispositivo = adm.verificadoDispositivo; adm.sesionDispositivoId = adm.verificadoDispositivoId; adm.sesionDesde = ahora();
    adm.verificadoNombre = null; adm.verificadoDispositivo = null; adm.verificadoDispositivoId = null;
    logAcceso(quien, "expulsion", 0); guardar(store); return { ok: true, motivo: "expulsada" };
  }
  function unlinkAdminDevice(quien) {
    var adm = store.admin, miId = dispositivoId();
    if (!adm.sesionDispositivoId) return { ok: false, motivo: "sin_sesion" };
    if (adm.sesionDispositivoId !== miId) return { ok: false, motivo: "sin_permiso" };
    adm.sesionNombre = null; adm.sesionDispositivo = null; adm.sesionDispositivoId = null; adm.sesionDesde = null; adm.dispositivoVinculado = false;
    guardar(store); return { ok: true, motivo: "cerrada" };
  }

  /* ------------------------- interceptor de fetch ------------------------- */
  var fetchOriginal = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    if (String(url).indexOf("/actions") < 0 && String(url) !== "./actions" && !/actions$/.test(String(url))) {
      return fetchOriginal(input, init);
    }
    var body = {};
    try { body = JSON.parse((init && init.body) || "{}"); } catch (e) {}
    var fn = acciones[body.action];
    if (!fn) return Promise.resolve(new Response(JSON.stringify({ error: "Acción desconocida: " + body.action }), { status: 404, headers: { "content-type": "application/json" } }));
    try {
      var r = fn(body.args || {});
      return Promise.resolve(r).then(function (data) {
        return new Response(JSON.stringify({ data: data }), { status: 200, headers: { "content-type": "application/json" } });
      }).catch(function (err) {
        return new Response(JSON.stringify({ error: err && err.message ? err.message : String(err) }), { status: 200, headers: { "content-type": "application/json" } });
      });
    } catch (err) {
      return Promise.resolve(new Response(JSON.stringify({ error: err && err.message ? err.message : String(err) }), { status: 200, headers: { "content-type": "application/json" } }));
    }
  };


  /* ------------- diagnóstico visible de Escuchar --------------------- */
  var diagEstado = { texto: "Diagnóstico: comprobando modelos…", error: "" };
  function mostrarDiagnostico(texto, error) {
    if (texto) diagEstado.texto = texto;
    if (error !== undefined && error !== null) diagEstado.error = String(error || "");
    try {
      var ta = cuadroTranscripcion();
      if (!ta || !ta.parentNode) return;
      var el = document.getElementById("diagnostico-escuchar");
      if (!el) {
        el = document.createElement("div");
        el.id = "diagnostico-escuchar";
        el.setAttribute("style", "margin:8px 0;padding:10px 12px;border:2px solid #b58900;border-radius:10px;background:#fff8e1;color:#333;font-size:14px;line-height:1.45;white-space:pre-wrap;word-break:break-word;");
        ta.parentNode.insertBefore(el, ta);
      }
      el.textContent = diagEstado.texto + (diagEstado.error ? "\nÚltimo error: " + diagEstado.error : "\nÚltimo error: ninguno");
    } catch (e) {}
  }
  function refrescarDiagnostico() {
    var pl = pluginAi();
    if (!pl || !pl.modelStatus) {
      mostrarDiagnostico("Diagnóstico: plugin nativo no disponible en esta vista.");
      return;
    }
    pl.modelStatus().then(function (st) {
      var mb = function (b) { return Math.round((b || 0) / 1000000); };
      var lineas = "Diagnóstico: Whisper " + (st.whisper ? "listo (" + mb(st.whisperBytes) + " MB)" : "NO listo (" + mb(st.whisperBytes) + " MB)") +
        " · Qwen " + (st.qwen ? "listo" : "no listo") +
        " · Librería nativa " + (st.libreriaNativa ? "cargada" : "NO cargada") +
        " · Espacio libre " + mb(st.libreBytes) + " MB";
      if (st.instalando) lineas += "\nPreparando modelos, espera: " + (st.estadoModelos || "") + (st.progreso >= 0 ? " (" + st.progreso + " %)" : "");
      else if (st.estadoModelos) lineas += "\n" + st.estadoModelos;
      lineas += "\nMicrófono: " + (st.grabando ? "grabando" : "parado") +
        " · " + (st.segundos || 0) + " s · nivel " + (st.nivel || 0) + " %" +
        " · trozos transcritos: " + (st.trozos || 0);
      mostrarDiagnostico(lineas, st.ultimoError || diagEstado.error);
    }).catch(function () {});
  }
  try {
    setInterval(function () { if (cuadroTranscripcion()) refrescarDiagnostico(); }, 2000);
    new MutationObserver(function () { if (cuadroTranscripcion() && !document.getElementById("diagnostico-escuchar")) refrescarDiagnostico(); })
      .observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  /* ------------- transcripción en directo (Whisper -> cuadro) ------------- */
  // El plugin nativo emite "transcript" con el texto que Whisper va
  // reconociendo. Este puente lo escribe en el cuadro de Escuchar con un
  // evento de entrada real, para que React lo guarde como borrador y el
  // botón "Procesar con la IA lo escuchado" se active (en web quedaba en
  // 0 caracteres y por eso estaba gris e inactivo).
  window.EnfermeriaAI = window.EnfermeriaAI || {};
  window.EnfermeriaAI.onTranscript = function (texto) {
    var ta = cuadroTranscripcion();
    if (!ta) return false;
    var setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    setter.call(ta, (ta.value ? ta.value + " " : "") + texto);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  window.EnfermeriaAI.onError = function (msg) { avisarErrorEscucha(String(msg || "Error de grabación.")); refrescarDiagnostico(); return true; };
  window.EnfermeriaAI.onDiag = function (diag) { refrescarDiagnostico(); return true; };
  // Texto de la vista previa web corregido en la APK: aquí Whisper
  // transcribe automáticamente en el cuadro, sin dictado del teclado.
  function corregirTextoVistaPrevia() {
    try {
      var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      var n;
      while ((n = walker.nextNode())) {
        if (n.nodeValue && n.nodeValue.indexOf("vista previa") >= 0 && n.nodeValue.indexOf("micrófono de tu teclado") >= 0) {
          n.nodeValue = "Whisper Base está transcribiendo tu voz dentro del teléfono, sin internet, y el texto aparece solo en el cuadro de abajo. No tienes que tocar el cuadro ni usar el micrófono del teclado. Al procesar, la IA ordena por cama y paciente; si le falta una cama, sonará un tono corto tipo WhatsApp y te preguntará por el chat de texto, sin pausar nada.";
        }
      }
    } catch (e) {}
  }
  try {
    new MutationObserver(corregirTextoVistaPrevia).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  window.EnfermeriaAI.estadoModelos = function () {
    var pl = pluginAi();
    if (pl && pl.modelStatus) return pl.modelStatus();
    return Promise.resolve({ whisper: false, qwen: false, modo: "sin plugin nativo" });
  };
  // Si la app se abre en la APK, siembra los datos ficticios en la primera
  // apertura, igual que el prototipo. (La UI también llama a seedDemo.)
  try { if (!store.seeded) sembrar(); } catch (e) {}
  console.log("[EnfermeriaIA-APK] capa offline activa: acciones locales, sin servidor.");
})();
