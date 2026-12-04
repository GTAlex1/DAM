import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const documentPath = 'projects/damm-29df1/databases/(default)/documents';
const calendarPath = `${documentPath}/calendario_eventos/`;
const endpoint = `https://firestore.googleapis.com/v1/${documentPath}:runQuery`;
const fields = ['ambito', 'tipo', 'fecha', 'asignatura', 'titulo', 'hora'];
const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

const utc = date => date.toISOString().replaceAll(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const textValue = value => value.replaceAll(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/g, '')
  .replaceAll('\\', '\\\\').replaceAll(/\r\n|\r|\n/g, '\\n').replaceAll(/[,;]/g, '\\$&');
function fold(line) {
  let octets = 0;
  let result = '';
  for (const cp of line) {
    const bytes = Buffer.byteLength(cp);
    if (octets + bytes > 75) {
      result += '\r\n ';
      octets = 1;
    }
    result += cp;
    octets += bytes;
  }
  return result;
}

function madridUtc(date, time) {
  const local = Date.parse(`${date}T${time}:00Z`);
  const expected = date.split('-').join('') + time.replace(':', '');
  // Spain's UTC offsets for the supported school calendar years are +01/+02.
  // Search the earliest valid instant if the clock repeats an hour in autumn.
  for (const offset of [2, 1]) {
    const candidate = new Date(local - offset * 3_600_000);
    const parts = Object.fromEntries(formatter.formatToParts(candidate).map(p => [p.type, p.value]));
    if (parts.year + parts.month + parts.day + parts.hour + parts.minute === expected) return utc(candidate);
  }
  throw new Error('Hora local de Madrid inexistente');
}

export function buildCalendar(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('Respuesta inesperada de Firestore');
  const records = [];
  const seen = new Set();
  for (const row of rows) {
    const doc = row?.document;
    if (!doc) {
      if (row?.readTime && !row.error) continue; // Firestore devuelve una marca temporal si no hay eventos.
      throw new Error('Respuesta incompleta de Firestore');
    }
    const field = key => doc.fields?.[key]?.stringValue;
    // Defensa adicional a la consulta anónima: no serializar ni un dato de ámbito inesperado.
    if (field('ambito') !== 'global') throw new Error('Ámbito de calendario inesperado; no se publicará');
    const id = typeof doc.name === 'string' && doc.name.startsWith(calendarPath)
      ? doc.name.slice(calendarPath.length) : '';
    const tipo = field('tipo');
    const date = field('fecha');
    const title = field('titulo')?.trim();
    const subject = field('asignatura')?.trim();
    const time = tipo === 'examen' ? field('hora') || '' : '';
    const update = new Date(doc.updateTime);
    if (!id || id.includes('/') || seen.has(id) || !['examen', 'tarea'].includes(tipo) ||
        typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
        !title || title.length > 100 || !subject || subject.length > 60 ||
        (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) ||
        !Number.isFinite(update.valueOf())) {
      throw new Error('Evento público inválido; se conserva la publicación anterior');
    }
    seen.add(id);
    const uid = createHash('sha256').update(doc.name).digest('hex') + '@gtalex1.github.io';
    const prefix = tipo === 'examen' ? 'Examen' : 'Entrega';
    const dateStart = time ? 'DTSTART:' + madridUtc(date, time) : 'DTSTART;VALUE=DATE:' + date.replaceAll('-', '');
    records.push({ uid, lines: [
      'BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + utc(update),
      'LAST-MODIFIED:' + utc(update), dateStart,
      'SUMMARY:' + textValue(`${prefix} · ${subject}: ${title}`),
      'END:VEVENT',
    ] });
  }
  records.sort((a, b) => a.uid.localeCompare(b.uid, 'en'));
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Kazus//Calendario público DAM//ES',
    'CALSCALE:GREGORIAN', 'X-WR-CALNAME:DAM · Exámenes y entregas',
    ...records.flatMap(record => record.lines), 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';
}

export async function fetchCalendar(fetcher = fetch) {
  const result = await fetcher(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ structuredQuery: {
      select: { fields: fields.map(fieldPath => ({ fieldPath })) },
      from: [{ collectionId: 'calendario_eventos' }],
      where: { fieldFilter: {
        field: { fieldPath: 'ambito' }, op: 'EQUAL', value: { stringValue: 'global' },
      } },
    } }),
  });
  if (!result.ok) throw new Error(`Firestore respondió HTTP ${result.status}`);
  return buildCalendar(await result.json());
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = resolve(process.argv[2] || 'calendario-clase.ics');
  const calendar = await fetchCalendar();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, calendar);
  console.log(`Calendario público: ${(calendar.match(/BEGIN:VEVENT/g) || []).length} eventos`);
}
