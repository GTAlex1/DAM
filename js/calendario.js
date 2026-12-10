// calendario.js — Calendario escolar con exámenes y tareas reales en Firestore.
//
// Se carga como MÓDULO (<script type="module">) porque reutiliza la sesión y la
// conexión de firebase-init.js en vez de abrir otra propia:
//   · auth / watchAuth / isAuthorized → quién es el usuario y si es el admin.
//   · getFirestore(auth.app)          → la MISMA instancia de Firestore de la app.
//
// Colecciones de Firestore (reglas en firestore.rules):
//   calendario_eventos/{id}  Exámenes y tareas. Cada documento tiene un ÁMBITO:
//                              · 'global'   → lo crea el admin; lo ve TODO el mundo
//                                             (también sin sesión).
//                              · 'personal' → lo crea un alumno con su usuario_uid;
//                                             solo lo ve él.
//                            Editar/borrar: su dueño (usuario_uid) o, si es global,
//                            el admin. Se leen con DOS consultas (ver más abajo).
//   calendario_hechas/{uid}  { hechas: { [idTarea]: true } }. Tareas que ha
//                            marcado cada usuario: privado, solo lo lee/escribe él.
//                            Sin sesión, las marcas se guardan en localStorage.
//
// Los festivos, vacaciones y demás fechas oficiales del curso siguen en
// `eventosFijos` (más abajo). Exámenes y tareas NO están en el código: salen
// únicamente de Firestore.

import { auth, watchAuth, puedeGestionarCalendarioGlobal } from './firebase-init.js?v=165a238c';
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, setDoc,
  deleteField, onSnapshot, query, where, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js';

import { diasHasta, enCurso, instanteHoraMadrid, relojCentro, yaPaso } from './calendario-tiempo.js?v=f4b7e12c';

const db = getFirestore(auth.app);

const COL_EVENTOS = 'calendario_eventos';
const COL_HECHAS = 'calendario_hechas';
const LS_HECHAS = 'calendario.tareasHechas.v1';

// Catálogo del desplegable «Asignatura». Se puede elegir «Otra…» y escribirla.
const ASIGNATURAS = [
  'Programación',
  'Bases de Datos',
  'Entornos de Desarrollo',
  'Lenguajes de Marcas',
  'Sistemas Informáticos',
  'Digitalizacion',
];
const OTRA = '__otra';

// ---------- Utilidades de fecha ----------
const pad = n => String(n).padStart(2, '0');

function dia(y, m, d) { return new Date(y, m, d); }
function rango(ini, fin) {
  const out = [];
  let d = new Date(ini);
  while (d <= fin) { out.push(new Date(d)); d.setDate(d.getDate() + 1); }
  return out;
}
function mismoDia(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function formatoCorto(d) {
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}
function formatoLargo(d) {
  return d.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
// Las fechas de Firestore se guardan como texto «AAAA-MM-DD» (sin hora ni zona
// horaria): así un examen del día 8 es siempre el día 8, esté quien esté donde esté.
function claveFecha(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fechaDesdeClave(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }
function claveValida(k) {
  return typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k) && claveFecha(fechaDesdeClave(k)) === k;
}
function inicioDeHoy() { return fechaDesdeClave(relojCentro().fecha); }

// Todo texto que viene de Firestore lo escribe un usuario cualquiera: se escapa
// SIEMPRE antes de meterlo en innerHTML (si no, alguien podría inyectar HTML/JS).
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

// ---------- Meses del curso, con sus días lectivos oficiales ----------
const mesesCurso = [
  { year: 2026, month: 8,  lectivos: 12 }, // Septiembre
  { year: 2026, month: 9,  lectivos: 21 }, // Octubre
  { year: 2026, month: 10, lectivos: 20 }, // Noviembre
  { year: 2026, month: 11, lectivos: 14 }, // Diciembre
  { year: 2027, month: 0,  lectivos: 15 }, // Enero
  { year: 2027, month: 1,  lectivos: 20 }, // Febrero
  { year: 2027, month: 2,  lectivos: 17 }, // Marzo
  { year: 2027, month: 3,  lectivos: 21 }, // Abril
  { year: 2027, month: 4,  lectivos: 21 }, // Mayo
  { year: 2027, month: 5,  lectivos: 17 }, // Junio
];
const NOMBRES_MES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

// Rango de fechas permitido al crear un evento: el curso completo.
const FECHA_MIN = claveFecha(new Date(mesesCurso[0].year, mesesCurso[0].month, 1));
const FECHA_MAX = claveFecha(new Date(mesesCurso.at(-1).year, mesesCurso.at(-1).month + 1, 0));

// ---------- Fechas oficiales del curso (fijas) ----------
// tipo: festivo | vacaciones | hito | cultural | evaluacion
// Todas llevan  ini (y fin, opcional, si dura varios días), tipo y label.
// Los exámenes y las tareas NO van aquí: se gestionan desde el calendario y
// viven en Firestore.
const eventosFijos = [
  // Septiembre 2026
  { ini: dia(2026,8,15), tipo:'hito',      label:'Comienzo de las clases' },
  { ini: dia(2026,8,24), tipo:'festivo',   label:'Día de la Merced (Ayto.)' },

  // Octubre 2026
  { ini: dia(2026,9,12), tipo:'festivo',   label:'Fiesta Nacional (Día del Pilar)' },

  // Noviembre 2026
  { ini: dia(2026,10,2), tipo:'festivo',   label:'Fiesta de Todos los Santos (traslado)' },

  // Diciembre 2026
  { ini: dia(2026,11,7), tipo:'festivo',   label:'Día de la Constitución' },
  { ini: dia(2026,11,8), tipo:'festivo',   label:'Inmaculada Concepción' },
  { ini: dia(2026,11,15), fin: dia(2026,11,17), tipo:'evaluacion', label:'Sesiones 1ª evaluación' },
  { ini: dia(2026,11,22), tipo:'evaluacion', label:'Publicación de notas en iPasen' },
  { ini: dia(2026,11,23), fin: dia(2027,0,10), tipo:'vacaciones', label:'Vacaciones de Navidad' },

  // Febrero 2027
  { ini: dia(2027,1,25), fin: dia(2027,1,26), tipo:'cultural', label:'Jornadas culturales por el Día de Andalucía' },

  // Marzo 2027
  { ini: dia(2027,2,1),  tipo:'festivo',   label:'Día de Andalucía' },
  { ini: dia(2027,2,15), fin: dia(2027,2,17), tipo:'evaluacion', label:'Sesiones 2ª evaluación' },
  { ini: dia(2027,2,19), tipo:'evaluacion', label:'Publicación de notas en iPasen' },
  { ini: dia(2027,2,20), fin: dia(2027,2,28), tipo:'vacaciones', label:'Vacaciones de Semana Santa' },

  // Abril 2027
  { ini: dia(2027,3,26), tipo:'festivo',   label:'Feria de Jerez (Ayto.)' },
  { ini: dia(2027,3,30), tipo:'hito',      label:'Día de la Comunidad Educativa' },

  // Mayo 2027
  { ini: dia(2027,4,24), tipo:'evaluacion', label:'Sesión de evaluación FINAL de FP — 2º DAM' },
  { ini: dia(2027,4,25), tipo:'evaluacion', label:'Publicación de notas de 2º DAM' },

  // Junio 2027
  { ini: dia(2027,5,10), tipo:'evaluacion', label:'Evaluación FINAL de FP — 1º DAM', propia:true },
  { ini: dia(2027,5,11), tipo:'evaluacion', label:'Publicación de notas en iPasen' },
  { ini: dia(2027,5,23), tipo:'hito',      label:'Último día lectivo' },
];

const notasSinFecha = [
  'Acto de graduación de Ciclos — pendiente de fecha',
];

// Expande cada evento fijo a su lista concreta de días (para pintar la rejilla)
eventosFijos.forEach(e => { e.dias = rango(e.ini, e.fin || e.ini); });

// ---------- Exámenes y tareas (Firestore) ----------
let eventosDin = [];            // eventos normalizados leídos de Firestore
let porFecha = new Map();       // 'AAAA-MM-DD' → [eventos]
let estadoEventos = 'cargando'; // 'cargando' | 'ok' | 'error'
let errorEventos = null;

function normalizarEvento(id, d) {
  if (!d || (d.tipo !== 'examen' && d.tipo !== 'tarea') || !claveValida(d.fecha)) return null;
  if (d.ambito !== 'global' && d.ambito !== 'personal') return null; // p. ej. documentos antiguos sin ámbito
  const asignatura = String(d.asignatura ?? '').trim();
  const titulo = String(d.titulo ?? '').trim();
  if (!titulo) return null;
  const hora = typeof d.hora === 'string' ? d.hora : '';
  const plazo = d.tipo === 'tarea' ? instanteHoraMadrid(d.fecha, hora) : null;
  return {
    id, dinamico: true, tipo: d.tipo, ambito: d.ambito,
    fechaClave: d.fecha, ini: fechaDesdeClave(d.fecha),
    asignatura, titulo,
    label: asignatura ? `${asignatura} — ${titulo}` : titulo,
    hora: d.tipo === 'tarea' && !plazo ? '' : hora,
    venceEn: plazo?.getTime(),
    lugar: typeof d.lugar === 'string' ? d.lugar : '',
    temario: typeof d.temario === 'string' ? d.temario : '',
    descripcion: typeof d.descripcion === 'string' ? d.descripcion : '', // solo tareas
    usuario_uid: typeof d.usuario_uid === 'string' ? d.usuario_uid : '',
  };
}

function comparaEventosDia(a, b) {
  if (a.tipo !== b.tipo) return a.tipo === 'examen' ? -1 : 1; // exámenes antes que tareas
  return (a.hora || '99:99').localeCompare(b.hora || '99:99') || a.label.localeCompare(b.label, 'es');
}

// Prioridad de color de fondo de celda (solo los tipos "grandes" tiñen la celda entera;
// evaluacion, examen y tarea se dibujan como puntos)
const PRIORIDAD_FONDO = ['festivo', 'vacaciones', 'hito', 'cultural'];

function eventosDelDia(fecha) {
  const fijos = eventosFijos.filter(e => e.dias.some(d => mismoDia(d, fecha)));
  const din = (porFecha.get(claveFecha(fecha)) || []).slice().sort(comparaEventosDia);
  return fijos.concat(din);
}

// ---------- Sesión y estado por usuario ----------
let user = null;          // usuario de Firebase o null
let hechas = new Set();   // ids de tareas marcadas por el usuario actual

let esAdmin = false; // Admin Principal o Admin inferior: pueden publicar para toda la clase (se comprueba al iniciar sesión)
// Editar/borrar: el dueño del evento o, si el evento es global, cualquier admin.
// (Solo controla qué botones se ven; el permiso real lo aplican las reglas de Firestore.)
const puedeGestionar = e => !!user && !!e.dinamico &&
  (e.usuario_uid === user.uid || (e.ambito === 'global' && esAdmin));
// Ámbito con el que se guarda un evento nuevo: el alumno, siempre personal; el admin elige en el formulario
// («Toda la clase» por defecto). Las reglas de Firestore vuelven a comprobarlo.
const ambitoNuevo = () => {
  if (!esAdmin) return 'personal';
  return form.querySelector('input[name="ambito"]:checked')?.value === 'personal' ? 'personal' : 'global';
};
const embebido = () => document.documentElement.classList.contains('auth-embebido');

function leerHechasLocal() {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_HECHAS) || '[]');
    return new Set(Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : []);
  } catch { return new Set(); }
}
function guardarHechasLocal() {
  try { localStorage.setItem(LS_HECHAS, JSON.stringify([...hechas])); }
  catch (err) { console.warn('No se pudo guardar en localStorage:', err); }
}
const igualesSets = (a, b) => a.size === b.size && [...a].every(x => b.has(x));

// ---------- Estado: mes mostrado ----------
let hoy = inicioDeHoy();
let idxMes = mesesCurso.findIndex(m => m.year === hoy.getFullYear() && m.month === hoy.getMonth());
if (idxMes === -1) {
  // Si hoy cae fuera del curso (verano, etc.), mostrar el mes más cercano dentro del rango.
  idxMes = hoy < new Date(mesesCurso[0].year, mesesCurso[0].month, 1) ? 0 : mesesCurso.length - 1;
}
let fechaSeleccionada = hoy;

const $ = id => document.getElementById(id);
const calEl = $('cal');
const mesLabelEl = $('mesLabel');
const mesLectivosEl = $('mesLectivos');
const detalleEl = $('detalle');
const btnAnterior = $('mesAnterior');
const btnSiguiente = $('mesSiguiente');
const examenesListEl = $('examenesList');
const tareasListEl = $('tareasList');
const tareasVencidasListEl = $('tareasVencidasList');
const msgEl = $('msgCal');
const btnNuevo = $('btnNuevoEvento');
const avisoSesion = $('avisoSesion');
const btnAcceder = $('btnAcceder');
const leyendaPersonal = $('leyendaPersonal');

// ---------- Mensajes (fuera del panel de detalle, que se repinta a menudo) ----------
let temporizadorMsg = 0;
function mostrarMsg(texto, tipo = 'ok') {
  clearTimeout(temporizadorMsg);
  msgEl.textContent = texto;
  msgEl.dataset.tipo = tipo;
  msgEl.hidden = !texto;
  if (texto) temporizadorMsg = setTimeout(() => { msgEl.hidden = true; }, 7000);
}

function mensajeError(err, accion) {
  if (err?.code === 'permission-denied') {
    return `No tienes permiso para ${accion}. Comprueba que has iniciado sesión y que las reglas de Firestore (firestore.rules) están publicadas.`;
  }
  if (err?.code === 'unavailable') return 'Sin conexión con Firestore. Inténtalo de nuevo en unos segundos.';
  return `No se pudo ${accion}. Revisa la consola del navegador.`;
}

// ---------- Rejilla del mes ----------
function pintaMes() {
  const { year, month, lectivos } = mesesCurso[idxMes];
  mesLabelEl.textContent = `${NOMBRES_MES[month]} ${year}`;
  mesLectivosEl.textContent = `${lectivos} días lectivos este mes`;
  btnAnterior.disabled = idxMes === 0;
  btnSiguiente.disabled = idxMes === mesesCurso.length - 1;

  const primerDiaSemana = (new Date(year, month, 1).getDay() + 6) % 7; // 0 = lunes
  const totalDias = new Date(year, month + 1, 0).getDate();

  let html = '';
  ['L','M','X','J','V','S','D'].forEach(d => { html += `<div class="cal-head">${d}</div>`; });
  for (let i = 0; i < primerDiaSemana; i++) html += `<div class="cal-day vacio"></div>`;

  for (let d = 1; d <= totalDias; d++) {
    const fecha = new Date(year, month, d);
    const evs = eventosDelDia(fecha);
    const tipoFondo = PRIORIDAD_FONDO.find(t => evs.some(e => e.tipo === t));
    const otros = evs.filter(e => !PRIORIDAD_FONDO.includes(e.tipo));
    const esHoy = mismoDia(fecha, hoy);
    const esSel = mismoDia(fecha, fechaSeleccionada);

    const clases = ['cal-day'];
    if (tipoFondo) clases.push('tipo-' + tipoFondo);
    if (esHoy) clases.push('hoy');
    if (esSel) clases.push('seleccionado');

    const etiquetaMini = tipoFondo
      ? `<div class="etiqueta-mini">${esc(evs.find(e => e.tipo === tipoFondo).label)}</div>` : '';
    // Punto hueco = evento personal. Las tareas que TÚ has completado se pintan atenuadas (clase "hecha")
    const visibles = otros.slice(0, 4);
    const restantes = evs.length - visibles.length - (tipoFondo ? 1 : 0);
    const mas = restantes > 0
      ? `<span class="cal-mas" title="${restantes} ${restantes === 1 ? 'evento más' : 'eventos más'}">+${restantes}</span>`
      : '';
    const dots = visibles.map(e =>
      `<span class="cal-dot dot-${e.tipo}${e.ambito === 'personal' ? ' personal' : ''}${e.tipo === 'tarea' && hechas.has(e.id) ? ' hecha' : ''}"></span>`
    ).join('');

    html += `<div class="${clases.join(' ')}" data-fecha="${claveFecha(fecha)}">
      <div class="num">${d}</div>
      ${etiquetaMini}
      <div class="cal-dots">${dots}${mas}</div>
    </div>`;
  }

  calEl.innerHTML = html;
  calEl.querySelectorAll('.cal-day:not(.vacio)').forEach(el => {
    el.addEventListener('click', () => {
      fechaSeleccionada = fechaDesdeClave(el.dataset.fecha);
      pintaMes();
      pintaDetalle();
    });
  });
}

// ---------- Panel de detalle del día ----------
// Un dato "Etiqueta valor"; si el valor no existe no se pinta nada
function campo(etiqueta, valor) {
  return valor ? `<span><span class="meta-k">${etiqueta}</span>${esc(valor)}</span>` : '';
}

// Etiqueta de ámbito. Solo se enseña con sesión iniciada: sin sesión todo lo que se ve es de
// la clase y la etiqueta no aportaría nada.
function htmlInsignia(e) {
  if (!user || !e.dinamico) return '';
  return e.ambito === 'global'
    ? '<span class="cal-ambito cal-ambito--global" title="Evento de la clase: lo ven todos los alumnos">Clase</span>'
    : '<span class="cal-ambito cal-ambito--personal" title="Evento personal: solo lo ves tú">Personal</span>';
}

function htmlAcciones(e) {
  if (!puedeGestionar(e)) return '';
  const id = esc(e.id);
  return `<span class="item-acciones">
    <button type="button" class="cal-btn cal-btn-mini" data-accion="editar" data-id="${id}">Editar</button>
    <button type="button" class="cal-btn cal-btn-mini cal-btn-peligro" data-accion="eliminar" data-id="${id}">Eliminar</button>
  </span>`;
}

function htmlItemDetalle(e) {
  const sw = `<span class="sw sw-${e.tipo}"></span>`;

  if (e.tipo === 'examen') {
    const meta = campo('Hora', e.hora) + campo('Lugar', e.lugar);
    return `<div class="item" data-evid="${esc(e.id)}">${sw}<div class="item-cuerpo">
      <div class="item-linea"><span class="item-titulo">${esc(e.label)}</span>${htmlInsignia(e)}</div>
      ${meta ? `<div class="item-meta">${meta}</div>` : ''}
      ${e.temario ? `<div class="item-explicacion"><span class="meta-k">Temario</span>${esc(e.temario)}</div>` : ''}
    </div>${htmlAcciones(e)}</div>`;
  }

  if (e.tipo === 'tarea') {
    const hecha = hechas.has(e.id);
    return `<div class="item${hecha ? ' item-hecha' : ''}" data-evid="${esc(e.id)}">${sw}<div class="item-cuerpo">
      <div class="item-linea">
        <label class="tarea-check"><input type="checkbox" data-hecha="${esc(e.id)}"${hecha ? ' checked' : ''}><span class="tarea-label">${esc(e.label)}</span></label>${htmlInsignia(e)}
      </div>
      ${e.hora ? `<div class="item-meta">${campo('Hora límite', e.hora)}</div>` : ''}
      ${e.descripcion ? `<div class="item-explicacion"><span class="meta-k">Descripción</span>${esc(e.descripcion)}</div>` : ''}
    </div>${htmlAcciones(e)}</div>`;
  }

  const estrella = e.propia ? '<span class="estrella" title="Tu evaluación">★</span>' : '';
  return `<div class="item"><span class="sw sw-${e.tipo}"></span><div class="item-cuerpo">${esc(e.label)}${estrella}</div></div>`;
}

function pintaDetalle() {
  const evs = eventosDelDia(fechaSeleccionada);
  const btnAdd = user
    ? '<button type="button" class="cal-btn cal-btn-mini" data-accion="anadir">+ Añadir en este día</button>' : '';
  let html = `<div class="detalle-cab"><div class="fecha">${formatoLargo(fechaSeleccionada)}</div>${btnAdd}</div>`;
  html += evs.length
    ? evs.map(htmlItemDetalle).join('')
    : `<div class="vacio">Sin anotaciones para este día.</div>`;
  detalleEl.innerHTML = html;
}

// Un único par de listeners (delegación) para todo el panel: sobrevive a los repintados.
detalleEl.addEventListener('click', e => {
  const btn = e.target.closest('button[data-accion]');
  if (!btn) return;
  if (btn.dataset.accion === 'anadir') return abrirModal({ fecha: claveFecha(fechaSeleccionada) });
  const ev = eventosDin.find(x => x.id === btn.dataset.id);
  if (!ev || !puedeGestionar(ev)) return;
  if (btn.dataset.accion === 'editar') return abrirModal({ evento: ev });
  if (btn.dataset.accion === 'eliminar') return pedirEliminar(ev);
});
detalleEl.addEventListener('change', e => {
  const cb = e.target.closest('input[data-hecha]');
  if (cb) marcarTarea(cb.dataset.hecha, cb.checked, cb);
});

// ---------- Check de tareas (por usuario) ----------
// Con sesión → Firestore (calendario_hechas/{uid}): se sincroniza entre móvil y
// ordenador y las reglas lo hacen privado. Sin sesión → localStorage del navegador.
async function guardarHecha(id, hecha) {
  if (user) {
    await setDoc(doc(db, COL_HECHAS, user.uid), {
      hechas: { [id]: hecha ? true : deleteField() },
      actualizado: serverTimestamp(),
    }, { merge: true });
  } else {
    guardarHechasLocal();
  }
}

// Optimista: la interfaz cambia al instante y, si falla el guardado, se deshace.
// No se repinta el panel entero para no quitarle el foco al checkbox (teclado).
async function marcarTarea(id, hecha, checkbox) {
  const antes = new Set(hechas);
  if (hecha) hechas.add(id); else hechas.delete(id);
  const item = checkbox.closest('.item');
  item?.classList.toggle('item-hecha', hecha);
  pintaMes();
  pintaExamenes();
  try {
    await guardarHecha(id, hecha);
  } catch (err) {
    console.error('No se pudo guardar el estado de la tarea:', err);
    hechas = antes;
    checkbox.checked = !hecha;
    item?.classList.toggle('item-hecha', !hecha);
    pintaMes();
    pintaExamenes();
    mostrarMsg(mensajeError(err, 'guardar el estado de la tarea'), 'err');
  }
}

let cancelarHechas = null;
function cargarHechas() {
  if (cancelarHechas) { cancelarHechas(); cancelarHechas = null; }
  if (!user) { hechas = leerHechasLocal(); return; }
  hechas = new Set();
  cancelarHechas = onSnapshot(doc(db, COL_HECHAS, user.uid), snap => {
    const nuevo = new Set();
    const mapa = snap.exists() ? snap.data().hechas : null;
    if (mapa && typeof mapa === 'object') {
      for (const [k, v] of Object.entries(mapa)) if (v === true) nuevo.add(k);
    }
    if (!igualesSets(nuevo, hechas)) { hechas = nuevo; pintaMes(); pintaDetalle(); pintaExamenes(); }
  }, err => {
    console.error('Error al leer las tareas completadas:', err);
    mostrarMsg(mensajeError(err, 'leer tus tareas completadas'), 'err');
  });
}

// ---------- Próximos exámenes (solo Firestore) ----------
function textoCuenta(e, reloj) {
  const n = diasHasta(e.fechaClave, reloj.fecha);
  return { n, texto: enCurso(e, reloj) ? 'en curso' : n === 0 ? 'hoy' : n === 1 ? 'mañana' : `en ${n} días` };
}

function htmlTareaAgenda(e, reloj, vencida = false) {
  const h = hechas.has(e.id);
  const c = vencida ? { n: 0, texto: 'Vencida' } : textoCuenta(e, reloj);
  const texto = h ? '¡Hecha!' : e.hora && c.texto === 'hoy' ? 'Hoy' : c.texto;
  const etiqueta = [texto, e.hora].filter(Boolean).join(' · ');
  return `<div class="examen-item tarea-prox${h ? ' item-hecha' : ''}" role="button" tabindex="0" data-evid="${esc(e.id)}">
    <span class="e-fecha">${formatoCorto(e.ini)}</span>
    <span class="e-info"><span class="e-linea"><span class="e-label">${esc(e.label)}</span>${htmlInsignia(e)}</span></span>
    <span class="e-cuenta${!h && c.n <= 3 ? ' pronto' : ''}">${esc(etiqueta)}</span>
  </div>`;
}

function pintaTareasProximas(reloj) {
  const tareas = eventosDin.filter(e => e.tipo === 'tarea');
  const lista = tareas.filter(e => !yaPaso(e, reloj))
    .sort((a, b) => (hechas.has(a.id) - hechas.has(b.id)) || a.ini - b.ini || a.label.localeCompare(b.label, 'es'));
  const n = lista.filter(e => hechas.has(e.id)).length;
  const progreso = lista.length
    ? `<div class="tareas-progreso"><progress max="${lista.length}" value="${n}"></progress><span>${n} de ${lista.length} hechas${n === lista.length ? ' 🎉' : ''}</span></div>` : '';
  if (tareasListEl) tareasListEl.innerHTML = progreso + (lista.map(e => htmlTareaAgenda(e, reloj)).join('')
    || `<p class="vacio">No hay tareas próximas.</p>`);
  const vencidas = tareas.filter(e => !hechas.has(e.id) && yaPaso(e, reloj))
    .sort((a, b) => b.ini - a.ini || a.label.localeCompare(b.label, 'es'));
  if (tareasVencidasListEl) tareasVencidasListEl.innerHTML = vencidas.map(e => htmlTareaAgenda(e, reloj, true)).join('')
    || `<p class="vacio">No hay tareas vencidas sin marcar.</p>`;
}

let ultimoRelojAgenda = relojCentro();
function pintaExamenes(reloj = relojCentro()) {
  ultimoRelojAgenda = reloj;
  if (estadoEventos !== 'ok') {
    const cargando = estadoEventos === 'cargando';
    const permisos = errorEventos?.code === 'permission-denied';
    examenesListEl.innerHTML = `<p class="vacio${cargando ? '' : ' vacio-error'}">${cargando
      ? 'Cargando exámenes…' : permisos
        ? 'No se pudieron leer los exámenes: Firestore ha denegado el acceso (revisa que las reglas estén publicadas).'
        : 'No se pudieron cargar los exámenes. Comprueba tu conexión y recarga la página.'}</p>`;
    const estado = `<p class="vacio${cargando ? '' : ' vacio-error'}">${cargando ? 'Cargando tareas…' : 'No se pudieron cargar las tareas.'}</p>`;
    if (tareasListEl) tareasListEl.innerHTML = estado;
    if (tareasVencidasListEl) tareasVencidasListEl.innerHTML = estado;
    return;
  }
  const proximos = eventosDin
    .filter(e => e.tipo === 'examen' && !yaPaso(e, reloj))
    .sort((a, b) => a.ini - b.ini || comparaEventosDia(a, b));

  examenesListEl.innerHTML = proximos.map(e => {
    const meta = [e.hora, e.lugar].filter(Boolean).join(' · ');
    const c = textoCuenta(e, reloj);
    return `<div class="examen-item" role="button" tabindex="0" data-evid="${esc(e.id)}" title="Ver el detalle${puedeGestionar(e) ? ', editarlo o eliminarlo' : ''}">
      <span class="e-fecha">${formatoCorto(e.ini)}</span>
      <span class="e-info">
        <span class="e-linea"><span class="e-label">${esc(e.label)}</span>${htmlInsignia(e)}</span>
        ${meta ? `<span class="e-meta">${esc(meta)}</span>` : ''}
      </span>
      <span class="e-cuenta${c.n <= 7 ? ' pronto' : ''}">${c.texto}</span>
    </div>`;
  }).join('') || `<p class="vacio">No hay exámenes próximos anotados.</p>`;
  pintaTareasProximas(reloj);
}

// Pulsar un examen de la lista lleva al día en el calendario y resalta su ficha, que es
// donde están los botones de Editar y Eliminar (si el usuario puede gestionarlo).
function irAEvento(id) {
  const ev = eventosDin.find(x => x.id === id);
  if (!ev) return;
  const i = mesesCurso.findIndex(m => m.year === ev.ini.getFullYear() && m.month === ev.ini.getMonth());
  if (i !== -1) idxMes = i;
  fechaSeleccionada = ev.ini;
  pintaMes(); pintaDetalle();
  detalleEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const ficha = detalleEl.querySelector(`.item[data-evid="${CSS.escape(id)}"]`);
  if (ficha) {
    ficha.classList.add('destacado');
    setTimeout(() => ficha.classList.remove('destacado'), 2000);
  }
}
for (const lista of [examenesListEl, tareasListEl, tareasVencidasListEl]) {
  if (!lista) continue;
  lista.addEventListener('click', e => {
    const it = e.target.closest('.examen-item[data-evid]');
    if (it) irAEvento(it.dataset.evid);
  });
  lista.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const it = e.target.closest('.examen-item[data-evid]');
    if (!it) return;
    e.preventDefault();
    irAEvento(it.dataset.evid);
  });
}

// ---------- Lectura en tiempo real de los eventos ----------
// Firestore no filtra por reglas: una consulta solo se acepta si ELLA MISMA garantiza que todo lo
// que devuelve se puede leer. Por eso son dos consultas independientes:
//   · ambito == 'global'      → los eventos de la clase; se leen incluso sin sesión.
//   · usuario_uid == mi uid   → mis eventos (personales); solo con sesión.
// Las dos filtran por un único campo con igualdad, así que no hace falta crear índices compuestos.
// Un evento del admin (global) sale en las dos consultas: al juntarlas se deduplica por id.
const fuenteEventos = { global: new Map(), personal: new Map() };
let cancelarGlobal = null;
let cancelarPersonal = null;

function mapaDesdeSnapshot(snap) {
  const m = new Map();
  snap.forEach(d => {
    const ev = normalizarEvento(d.id, d.data());
    if (ev) m.set(d.id, ev);
  });
  return m;
}

function reconstruirEventos() {
  const porId = new Map([...fuenteEventos.global, ...fuenteEventos.personal]);
  eventosDin = [...porId.values()];
  porFecha = new Map();
  for (const ev of eventosDin) {
    if (!porFecha.has(ev.fechaClave)) porFecha.set(ev.fechaClave, []);
    porFecha.get(ev.fechaClave).push(ev);
  }
  pintaMes(); pintaDetalle(); pintaExamenes();
}

function iniciarEscuchaGlobal() {
  if (cancelarGlobal) cancelarGlobal();
  estadoEventos = 'cargando';
  errorEventos = null;
  pintaExamenes();
  cancelarGlobal = onSnapshot(query(collection(db, COL_EVENTOS), where('ambito', '==', 'global')), snap => {
    fuenteEventos.global = mapaDesdeSnapshot(snap);
    estadoEventos = 'ok';
    errorEventos = null;
    reconstruirEventos();
  }, err => {
    console.error('Error al leer los eventos de la clase:', err);
    fuenteEventos.global = new Map();
    estadoEventos = 'error';
    errorEventos = err;
    reconstruirEventos();
  });
}

// Se (re)arranca al iniciar o cerrar sesión, o al cambiar de cuenta.
function iniciarEscuchaPersonal() {
  if (cancelarPersonal) { cancelarPersonal(); cancelarPersonal = null; }
  fuenteEventos.personal = new Map();
  if (!user) { reconstruirEventos(); return; }
  cancelarPersonal = onSnapshot(query(collection(db, COL_EVENTOS), where('usuario_uid', '==', user.uid)), snap => {
    fuenteEventos.personal = mapaDesdeSnapshot(snap);
    reconstruirEventos();
  }, err => {
    console.error('Error al leer tus eventos personales:', err);
    fuenteEventos.personal = new Map();
    reconstruirEventos();
    mostrarMsg(mensajeError(err, 'leer tus eventos personales'), 'err');
  });
}

// ---------- Modal «Añadir / Editar evento» ----------
const modal = $('modalEvento');
const form = $('formEvento');
const campos = form.elements;
const selAsig = campos.asignatura;
const campoOtra = $('campoOtra');
const errorEl = $('errorEvento');
const avisoAmbito = $('avisoAmbito');
const btnGuardar = $('btnGuardarEvento');
let editando = null;   // evento que se está editando (null = creando uno nuevo)
let guardando = false;

// El desplegable se rellena aquí para que el catálogo viva en un solo sitio (ASIGNATURAS).
const opcionVacia = new Option('Elige una asignatura', '', true, true);
opcionVacia.disabled = true;
selAsig.append(opcionVacia);
ASIGNATURAS.forEach(n => selAsig.append(new Option(n, n)));
selAsig.append(new Option('Otra…', OTRA));
campos.fecha.min = FECHA_MIN;
campos.fecha.max = FECHA_MAX;

const tipoActual = () => editando
  ? editando.tipo
  : (form.querySelector('input[name="tipo"]:checked')?.value || 'examen');

function actualizarCampos() {
  const tipo = tipoActual();
  form.querySelectorAll('[data-solo]').forEach(n => { n.hidden = n.dataset.solo !== tipo; });
  campoOtra.hidden = selAsig.value !== OTRA;
}
form.addEventListener('change', e => {
  if (e.target.name === 'tipo' || e.target === selAsig) actualizarCampos();
});

function mostrarErrorForm(texto) { errorEl.textContent = texto; errorEl.hidden = !texto; }

// Deja claro quién verá el evento.
function pintarAvisoAmbito() {
  const ambito = editando ? editando.ambito : ambitoNuevo();
  avisoAmbito.dataset.ambito = ambito;
  avisoAmbito.textContent = ambito === 'global'
    ? 'Evento de la clase: lo verán todos los alumnos.'
    : 'Evento personal: solo lo verás tú.';
}
$('grupoAmbito').addEventListener('change', pintarAvisoAmbito);

function abrirModal({ fecha, evento } = {}) {
  if (!user) { mostrarMsg('Inicia sesión para añadir o editar exámenes y tareas.', 'err'); return; }
  if (evento && !puedeGestionar(evento)) return;
  editando = evento || null;
  form.reset();
  mostrarErrorForm('');

  form.querySelectorAll('input[name="tipo"]').forEach(r => { r.checked = r.value === (evento ? evento.tipo : 'examen'); });
  $('grupoTipo').hidden = !!evento;
  $('modalEventoTitulo').textContent = evento
    ? (evento.tipo === 'examen' ? 'Editar examen' : 'Editar tarea')
    : 'Añadir evento';
  btnGuardar.textContent = 'Guardar';

  // Los admins eligen quién lo verá (toda la clase / solo ellos); el alumno solo crea personales.
  $('grupoAmbito').hidden = !(esAdmin && !evento);
  pintarAvisoAmbito();

  if (evento) {
    campos.fecha.value = evento.fechaClave;
    if (ASIGNATURAS.includes(evento.asignatura)) selAsig.value = evento.asignatura;
    else { selAsig.value = OTRA; campos.asignaturaOtra.value = evento.asignatura; }
    campos.titulo.value = evento.titulo;
    campos.hora.value = evento.tipo === 'examen' ? evento.hora : '';
    campos.horaLimite.value = evento.tipo === 'tarea' ? evento.hora : '';
    campos.lugar.value = evento.lugar;
    campos.temario.value = evento.temario;
    campos.descripcion.value = evento.descripcion;
  } else {
    const hoyClave = relojCentro().fecha;
    const porDefecto = fecha && fecha >= FECHA_MIN && fecha <= FECHA_MAX ? fecha
      : (hoyClave >= FECHA_MIN && hoyClave <= FECHA_MAX ? hoyClave : FECHA_MIN);
    campos.fecha.value = porDefecto;
  }
  actualizarCampos();
  modal.showModal();
  campos.titulo.focus();
}

// Cerrar con la X / Cancelar, o pulsando fuera del cuadro (sin que arrastrar para
// seleccionar texto y soltar fuera lo cierre por accidente).
function cerrarAlPulsarFuera(dlg) {
  let pulsadoFuera = false;
  dlg.addEventListener('mousedown', e => { pulsadoFuera = e.target === dlg; });
  dlg.addEventListener('click', e => {
    if (e.target.closest('[data-cerrar]') || (e.target === dlg && pulsadoFuera)) dlg.close();
  });
}
cerrarAlPulsarFuera(modal);

function leerFormulario() {
  const tipo = tipoActual();
  const fecha = campos.fecha.value;
  const asignatura = (selAsig.value === OTRA ? campos.asignaturaOtra.value : selAsig.value).trim();
  const titulo = campos.titulo.value.trim();

  if (!claveValida(fecha)) return { error: 'Elige una fecha.', campo: campos.fecha };
  if (fecha < FECHA_MIN || fecha > FECHA_MAX) {
    return { error: 'La fecha tiene que estar dentro del curso (sept. 2026 – jun. 2027).', campo: campos.fecha };
  }
  if (!asignatura) {
    return { error: 'Elige la asignatura.', campo: selAsig.value === OTRA ? campos.asignaturaOtra : selAsig };
  }
  if (asignatura.length > 60) return { error: 'La asignatura admite 60 caracteres como máximo.', campo: campos.asignaturaOtra };
  if (!titulo) return { error: 'Escribe un título.', campo: campos.titulo };
  if (titulo.length > 100) return { error: 'El título admite 100 caracteres como máximo.', campo: campos.titulo };

  const datos = { tipo, fecha, asignatura, titulo };
  if (tipo === 'examen') {
    datos.hora = campos.hora.value || '';
    datos.lugar = campos.lugar.value.trim();
    datos.temario = campos.temario.value.trim();
    if (datos.lugar.length > 60) return { error: 'El lugar admite 60 caracteres como máximo.', campo: campos.lugar };
    if (datos.temario.length > 1500) return { error: 'El temario admite 1500 caracteres como máximo.', campo: campos.temario };
  } else {
    const hora = campos.horaLimite.value;
    if (hora && !instanteHoraMadrid(fecha, hora)) {
      return { error: 'Esa hora no existe en el horario peninsular para la fecha elegida.', campo: campos.horaLimite };
    }
    if (hora) datos.hora = hora;
    else if (editando) datos.hora = deleteField();
    const descripcion = campos.descripcion.value.trim();
    if (descripcion.length > 1500) return { error: 'La descripción admite 1500 caracteres como máximo.', campo: campos.descripcion };
    // Sin descripción no se guarda el campo (así las tareas siguen valiendo con las reglas antiguas);
    // al editar, si se vacía una descripción que existía, se borra.
    if (descripcion) datos.descripcion = descripcion;
    else if (editando?.descripcion) datos.descripcion = deleteField();
  }
  return { datos };
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  if (guardando) return;
  if (!user) return mostrarErrorForm('Tu sesión ha caducado. Vuelve a iniciar sesión.');

  const { datos, error, campo: campoError } = leerFormulario();
  if (error) { mostrarErrorForm(error); campoError?.focus(); return; }

  guardando = true;
  btnGuardar.disabled = true;
  btnGuardar.textContent = 'Guardando…';
  mostrarErrorForm('');
  try {
    if (editando) {
      // El tipo, el ámbito, el dueño y la fecha de creación no cambian nunca (lo exigen las reglas).
      const { tipo, ...editables } = datos;
      await updateDoc(doc(db, COL_EVENTOS, editando.id), editables);
    } else {
      // ambito + usuario_uid deciden quién lo ve (ver firestore.rules). Nunca se cambian al editar.
      await addDoc(collection(db, COL_EVENTOS), {
        ...datos,
        ambito: ambitoNuevo(),
        usuario_uid: user.uid,
        creado: serverTimestamp(),
      });
    }
    // Se lleva el calendario al día guardado para que se vea lo que se acaba de anotar.
    const f = fechaDesdeClave(datos.fecha);
    const i = mesesCurso.findIndex(m => m.year === f.getFullYear() && m.month === f.getMonth());
    if (i !== -1) idxMes = i;
    fechaSeleccionada = f;
    modal.close();
    pintaMes(); pintaDetalle(); pintaExamenes();
    mostrarMsg(editando ? 'Cambios guardados.' : (datos.tipo === 'examen' ? 'Examen añadido.' : 'Tarea añadida.'));
  } catch (err) {
    console.error('Error al guardar el evento:', err);
    mostrarErrorForm(mensajeError(err, 'guardar el evento'));
  } finally {
    guardando = false;
    btnGuardar.disabled = false;
    btnGuardar.textContent = 'Guardar';
  }
});

// ---------- Confirmación previa al eliminar ----------
const modalEliminar = $('modalEliminar');
const btnConfirmarEliminar = $('btnConfirmarEliminar');
const errorEliminar = $('errorEliminar');
let eventoAEliminar = null;
let borrando = false;
cerrarAlPulsarFuera(modalEliminar);
modalEliminar.addEventListener('close', () => { eventoAEliminar = null; });

function pedirEliminar(ev) {
  if (!puedeGestionar(ev)) return;
  eventoAEliminar = ev;
  $('eliminarTipo').textContent = ev.tipo === 'examen' ? 'este examen' : 'esta tarea';
  $('eliminarTitulo').textContent = ev.label;
  $('eliminarAviso').textContent = (ev.ambito === 'global'
    ? 'Es un evento de la clase: dejará de verse para todos los alumnos. '
    : '') + 'Esta acción no se puede deshacer.';
  errorEliminar.hidden = true;
  modalEliminar.showModal();
}

btnConfirmarEliminar.addEventListener('click', async () => {
  const ev = eventoAEliminar;
  if (!ev || borrando) return;
  borrando = true;
  btnConfirmarEliminar.disabled = true;
  btnConfirmarEliminar.textContent = 'Eliminando…';
  errorEliminar.hidden = true;
  try {
    await deleteDoc(doc(db, COL_EVENTOS, ev.id));
    modalEliminar.close();
    mostrarMsg(ev.tipo === 'examen' ? 'Examen eliminado.' : 'Tarea eliminada.');
    // Quita también su marca de «hecha» para no acumular ids huérfanos (mejor esfuerzo).
    if (ev.tipo === 'tarea' && user && hechas.has(ev.id)) guardarHecha(ev.id, false).catch(() => {});
  } catch (err) {
    console.error('Error al eliminar el evento:', err);
    errorEliminar.textContent = mensajeError(err, 'eliminar el evento');
    errorEliminar.hidden = false;
  } finally {
    borrando = false;
    btnConfirmarEliminar.disabled = false;
    btnConfirmarEliminar.textContent = 'Eliminar';
  }
});

btnNuevo.addEventListener('click', () => abrirModal({ fecha: claveFecha(fechaSeleccionada) }));
// Abre el modal de acceso de firebase-init.js (no existe si la página va embebida en un iframe).
btnAcceder.addEventListener('click', () => $('btn-auth-trigger')?.click());

// ---------- Navegación de meses ----------
btnAnterior.addEventListener('click', () => { if (idxMes > 0) { idxMes--; pintaMes(); } });
btnSiguiente.addEventListener('click', () => { if (idxMes < mesesCurso.length - 1) { idxMes++; pintaMes(); } });

// ---------- Sesión ----------
function actualizarInterfazSesion() {
  btnNuevo.hidden = !user;
  avisoSesion.hidden = !!user;
  leyendaPersonal.hidden = !user;
  btnAcceder.hidden = embebido() || !$('btn-auth-trigger');
  if (!user) { // cerraron sesión (p. ej. en otra pestaña) con algún diálogo abierto
    if (modal.open) modal.close();
    if (modalEliminar.open) modalEliminar.close();
  }
}

// Averigua si la sesión es de un admin (principal o inferior) y repinta los botones si cambia.
async function comprobarAdmin(u) {
  let admin = false;
  try { admin = !!u && await puedeGestionarCalendarioGlobal(u); } catch { /* sin rol: se trata como alumno */ }
  if ((user?.uid ?? null) !== (u?.uid ?? null)) return; // la sesión cambió mientras se comprobaba
  if (admin !== esAdmin) { esAdmin = admin; pintaMes(); pintaDetalle(); }
}

let primeraVez = true;
watchAuth(u => {
  const cambio = (u?.uid ?? null) !== (user?.uid ?? null);
  user = u || null;
  if (cambio) esAdmin = false;
  if (primeraVez || cambio) comprobarAdmin(user);
  actualizarInterfazSesion();
  if (primeraVez || cambio) { cargarHechas(); iniciarEscuchaPersonal(); }
  // Los eventos de la clase se leen desde que se conoce la sesión y se reintentan si un
  // intento anterior falló; los personales se reenganchan cada vez que cambia el usuario.
  if (primeraVez || estadoEventos === 'error') iniciarEscuchaGlobal();
  primeraVez = false;
  pintaMes(); pintaDetalle(); pintaExamenes(); // sesión y marcas
});

// ---------- Próximos 5 festivos (festivo + vacaciones), aunque sean de otro mes ----------
function textoRango(e) {
  return e.fin ? `${formatoCorto(e.ini)} – ${formatoCorto(e.fin)}` : formatoCorto(e.ini);
}
function pintaFestivos() {
  const reloj = relojCentro();
  const inicioHoy = fechaDesdeClave(reloj.fecha);
  const festivos = eventosFijos
    .filter(e => e.tipo === 'festivo' || e.tipo === 'vacaciones')
    .filter(e => (e.fin || e.ini) >= inicioHoy)
    .sort((a, b) => a.ini - b.ini)
    .slice(0, 5);

  const cuenta = e => {
    const n = diasHasta(claveFecha(e.ini), reloj.fecha);
    return n === 0 ? 'hoy' : n === 1 ? 'mañana' : n < 0 ? 'en curso' : `en ${n} días`;
  };
  $('festivosList').innerHTML = festivos.map(e => `<div class="festivo-item tipo-${e.tipo}">
      <span class="f-fecha">${textoRango(e)}</span>
      <span class="f-label">${esc(e.label)}</span>
      <span class="f-cuenta">${cuenta(e)}</span>
    </div>`
  ).join('') || `<p class="vacio">No quedan más festivos en lo que resta de curso.</p>`;
}

// ---------- Tabla de días lectivos ----------
{
  const totalLectivos = mesesCurso.reduce((acc, m) => acc + m.lectivos, 0);
  $('tablaLectivos').innerHTML = `
  <tr>${mesesCurso.map(m => `<th>${NOMBRES_MES[m.month].slice(0,3)}</th>`).join('')}<th>Total</th></tr>
  <tr>${mesesCurso.map(m => `<td>${m.lectivos}</td>`).join('')}<td class="total">${totalLectivos}</td></tr>
`;
}

// ---------- Notas sin fecha ----------
$('notasList').innerHTML = notasSinFecha.map(n => `<li>${esc(n)}</li>`).join('');

// ---------- Primer pintado (antes de que responda Firebase) ----------
hechas = leerHechasLocal();
pintaMes();
pintaDetalle();
pintaExamenes();
actualizarInterfazSesion();
pintaFestivos();

function refrescarHoraAgenda() {
  const reloj = relojCentro();
  const anterior = ultimoRelojAgenda;
  const cambiaDia = reloj.fecha !== claveFecha(hoy);
  if (cambiaDia) {
    const seguiaHoy = mismoDia(fechaSeleccionada, hoy)
      && mesesCurso[idxMes].year === hoy.getFullYear() && mesesCurso[idxMes].month === hoy.getMonth();
    hoy = fechaDesdeClave(reloj.fecha);
    if (seguiaHoy) {
      const mes = mesesCurso.findIndex(m => m.year === hoy.getFullYear() && m.month === hoy.getMonth());
      if (mes !== -1) idxMes = mes;
      fechaSeleccionada = hoy;
    }
    pintaMes(); pintaDetalle(); pintaFestivos();
  }
  const cambiaAgenda = cambiaDia || reloj.fecha !== anterior.fecha || (
    reloj.minuto !== anterior.minuto && eventosDin.some(e =>
      yaPaso(e, anterior) !== yaPaso(e, reloj) || enCurso(e, anterior) !== enCurso(e, reloj))
  );
  if (cambiaAgenda) pintaExamenes(reloj);
}
setInterval(refrescarHoraAgenda, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refrescarHoraAgenda(); });
window.addEventListener('focus', refrescarHoraAgenda);
