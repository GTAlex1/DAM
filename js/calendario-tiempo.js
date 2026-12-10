// El calendario representa el horario del centro, no la zona del dispositivo.
const horaCentro = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function relojCentro(ahora = new Date()) {
  const partes = Object.fromEntries(horaCentro.formatToParts(ahora).map(({ type, value }) => [type, value]));
  return { fecha: `${partes.year}-${partes.month}-${partes.day}`, minuto: Number(partes.hour) * 60 + Number(partes.minute), instante: Number(ahora) };
}
// Localiza el primer instante válido para una hora de Madrid (también en el cambio de reloj).
export function instanteHoraMadrid(fecha, hora) {
  if (typeof hora !== 'string' || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(hora)) return null;
  const nominal = Date.parse(`${fecha}T${hora}:00Z`);
  if (!Number.isFinite(nominal)) return null;
  const [h, m] = hora.split(':').map(Number);
  for (const desfase of [2, 1]) {
    const instante = new Date(nominal - desfase * 3_600_000);
    const reloj = relojCentro(instante);
    if (reloj.fecha === fecha && reloj.minuto === h * 60 + m) return instante;
  }
  return null;
}

function leerHoras(hora) {
  const m = /^(\d{1,2}):([0-5]\d)(?:\s*[-–—]\s*(\d{1,2}):([0-5]\d))?$/.exec((hora || '').trim());
  if (!m || +m[1] > 23 || (m[3] !== undefined && +m[3] > 23)) return null;
  const inicio = +m[1] * 60 + +m[2];
  return { inicio, fin: m[3] === undefined ? inicio : +m[3] * 60 + +m[4] };
}
export function yaPaso(evento, reloj) {
  if (evento.fechaClave !== reloj.fecha) return evento.fechaClave < reloj.fecha;
  if (evento.tipo === 'tarea' && Number.isFinite(evento.venceEn)) return reloj.instante >= evento.venceEn;
  const horas = leerHoras(evento.hora);
  // «Sin hora» (o una hora desconocida) en el día de hoy dura hasta medianoche.
  return horas !== null && horas.fin >= horas.inicio && reloj.minuto >= horas.fin;
}
export function enCurso(evento, reloj) {
  if (evento.fechaClave !== reloj.fecha) return false;
  const horas = leerHoras(evento.hora);
  return !!horas && horas.inicio <= reloj.minuto && reloj.minuto < horas.fin;
}
export function diasHasta(fecha, hoy) {
  // Fechas civiles: cuenta días, no intervalos de 24 horas locales (cambio horario).
  return (Date.parse(fecha + 'T00:00:00Z') - Date.parse(hoy + 'T00:00:00Z')) / 86400000;
}
