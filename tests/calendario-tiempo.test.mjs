import test from 'node:test';
import assert from 'node:assert/strict';
import { diasHasta, enCurso, instanteHoraMadrid, relojCentro, yaPaso } from '../js/calendario-tiempo.js';

test('los exámenes de hoy respetan su hora de Madrid, no la zona del dispositivo', () => {
  const examen = { fechaClave: '2026-12-06', hora: '11:45' };
  const reloj = instant => relojCentro(new Date(instant));
  assert.equal(yaPaso(examen, reloj('2026-12-06T10:44:59Z')), false);
  assert.equal(yaPaso(examen, reloj('2026-12-06T10:45:00Z')), true);
  assert.equal(yaPaso(examen, reloj('2026-12-06T15:00:00Z')), true);
  assert.equal(yaPaso({ ...examen, fechaClave: '2026-12-07' }, reloj('2026-12-06T15:00:00Z')), false);
});
test('las tareas y los exámenes sin hora duran hasta la medianoche de Madrid', () => {
  const reloj = instant => relojCentro(new Date(instant));
  for (const hora of ['', undefined, 'por la tarde']) {
    const evento = { fechaClave: '2027-03-28', hora };
    assert.deepEqual(reloj('2027-03-28T21:59:00Z'), { fecha: '2027-03-28', minuto: 1439, instante: Date.parse('2027-03-28T21:59:00Z') });
    assert.equal(yaPaso(evento, reloj('2027-03-28T21:59:00Z')), false);
    assert.deepEqual(reloj('2027-03-28T22:00:00Z'), { fecha: '2027-03-29', minuto: 0, instante: Date.parse('2027-03-28T22:00:00Z') });
    assert.equal(yaPaso(evento, reloj('2027-03-28T22:00:00Z')), true);
  }
  assert.equal(diasHasta('2027-03-29', '2027-03-27'), 2);
});
test('un rango explícito se marca en curso y termina a la hora indicada', () => {
  const evento = { fechaClave: '2026-12-06', hora: '11:45 – 13:45' };
  const reloj = instant => relojCentro(new Date(instant));
  assert.equal(enCurso(evento, reloj('2026-12-06T10:44:59Z')), false);
  assert.equal(enCurso(evento, reloj('2026-12-06T10:45:00Z')), true);
  assert.equal(yaPaso(evento, reloj('2026-12-06T12:44:59Z')), false);
  assert.equal(enCurso(evento, reloj('2026-12-06T12:45:00Z')), false);
  assert.equal(yaPaso(evento, reloj('2026-12-06T12:45:00Z')), true);
});

test('las entregas vencen justo al llegar la hora límite y no se reabren al atrasar el reloj', () => {
  const fechaClave = '2026-10-25';
  const hora = '02:30';
  const venceEn = Number(instanteHoraMadrid(fechaClave, hora));
  const tarea = { tipo: 'tarea', fechaClave, hora, venceEn };
  const reloj = instant => relojCentro(new Date(instant));
  assert.equal(yaPaso(tarea, reloj('2026-10-25T00:29:59Z')), false);
  assert.equal(yaPaso(tarea, reloj('2026-10-25T00:30:00Z')), true);
  assert.equal(yaPaso(tarea, reloj('2026-10-25T01:10:00Z')), true);
  assert.equal(instanteHoraMadrid('2027-03-28', '02:30'), null);
  assert.equal(instanteHoraMadrid('2026-12-08', '24:00'), null);
});
