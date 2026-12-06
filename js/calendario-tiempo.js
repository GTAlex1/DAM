// El calendario representa el horario del centro, no la zona del dispositivo.
const horaCentro = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function relojCentro(ahora = new Date()) {
  const partes = Object.fromEntries(horaCentro.formatToParts(ahora).map(({ type, value }) => [type, value]));
  return { fecha: `${partes.year}-${partes.month}-${partes.day}`, minuto: Number(partes.hour) * 60 + Number(partes.minute) };
}
function leerHoras(hora) {
  const m = /^(\d{1,2}):([0-5]\d)(?:\s*[-–—]\s*(\d{1,2}):([0-5]\d))?$/.exec((hora || '').trim());
  if (!m || +m[1] > 23 || (m[3] !== undefined && +m[3] > 23)) return null;
  const inicio = +m[1] * 60 + +m[2];
  return { inicio, fin: m[3] === undefined ? inicio : +m[3] * 60 + +m[4] };
}
export function yaPaso(evento, reloj) {
  if (evento.fechaClave !== reloj.fecha) return evento.fechaClave < reloj.fecha;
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
