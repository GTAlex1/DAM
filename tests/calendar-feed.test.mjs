import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCalendar, fetchCalendar } from '../scripts/calendar-feed.mjs';

const mk = (id, patch = {}) => ({ document: {
  name: `projects/damm-29df1/databases/(default)/documents/calendario_eventos/${id}`,
  updateTime: '2026-07-14T05:34:12.123456Z',
  fields: Object.fromEntries(Object.entries({
    ambito: 'global', tipo: 'examen', fecha: '2026-07-14', hora: '08:15',
    titulo: 'Título de prueba', asignatura: 'Programación', ...patch,
  }).map(([k, stringValue]) => [k, { stringValue }])),
} });

test('timezone on summer/winter, all-day deadline, stable UIDs, no creator or private fields', () => {
  const verano = mk('sample', { usuario_uid: 'DONOTSHOW', descripcion: 'UNUSED' });
  const v = buildCalendar([verano]);
  assert.match(v, /DTSTART:20260714T061500Z\r\n/);
  assert.match(buildCalendar([mk('test', { fecha: '2026-12-04' })]), /DTSTART:20261204T071500Z/);
  const updated = buildCalendar([mk('sample', { fecha: '2026-07-15', tipo: 'tarea', hora: '' })]);
  assert.equal(v.match(/UID:[^\r]+/)[0], updated.match(/UID:[^\r]+/)[0]);
  assert.match(updated, /DTSTART;VALUE=DATE:20260715/);
  const conHora = buildCalendar([mk('sample', { fecha: '2026-12-08', tipo: 'tarea', hora: '14:00' })]);
  assert.match(conHora, /DTSTART:20261208T130000Z\r\n/);
  assert.match(conHora, /SUMMARY:Entrega · Programación/);
  assert.equal(v.match(/UID:[^\r]+/)[0], conHora.match(/UID:[^\r]+/)[0]);
  assert.match(buildCalendar([mk('dst', { fecha: '2027-03-28', tipo: 'tarea', hora: '02:30' })]),
    /DTSTART;VALUE=DATE:20270328/);
  assert.doesNotMatch(v, /DONOTSHOW|UNUSED/);
  assert.match(buildCalendar([{ readTime: '2032-01-01' }]), /^BEGIN:VCALENDAR[\s\S]*END:VCALENDAR/);
});

test('rejects private documents and unexpected result bodies before output', () => {
  assert.throws(() => buildCalendar([mk('valid'), mk('private', { ambito: 'personal', titulo: 'PRIVADO' })]), /Ámbito/);
  assert.throws(() => buildCalendar([]), /inesperada/);
  assert.throws(() => buildCalendar([mk('invalid', { fecha: '2026-02-31' })]), /inválido/);
  assert.throws(() => buildCalendar([mk('dupe'), mk('dupe')]), /inválido/);
});

test('escape ICS text and fold without splitting UTF-8 bytes', () => {
  const raw = buildCalendar([mk('escape', { titulo: 'a; b, c\\d\nEND:VEVENT ' + 'á'.repeat(65) })]);
  const full = raw.replaceAll('\r\n ', '');
  assert.equal(raw.match(/\r\nEND:VEVENT\r\n/g).length, 1);
  assert.ok(raw.split('\r\n').every(l => Buffer.byteLength(l) <= 75));
  assert.ok(full.includes('a\\; b\\, c\\\\d\\nEND:VEVENT ' + 'á'.repeat(65)));
});

test('only anonymous global Firestore query with narrow projection', async () => {
  const made = await fetchCalendar(async (url, opts) => {
    assert.match(url, /firestore\.googleapis\.com/);
    const q = JSON.parse(opts.body).structuredQuery;
    assert.deepEqual(q.where.fieldFilter.value, { stringValue: 'global' });
    assert.equal(q.where.fieldFilter.field.fieldPath, 'ambito');
    assert.equal(opts.headers.Authorization, undefined);
    assert.deepEqual(q.select.fields.map(f => f.fieldPath),
      ['ambito', 'tipo', 'fecha', 'asignatura', 'titulo', 'hora']);
    return { ok: true, json: async () => [mk('server')] };
  });
  assert.match(made, /^BEGIN:VCALENDAR/);
});
