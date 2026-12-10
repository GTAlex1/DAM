import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import test from 'node:test';

const files = await Promise.all(['DAM/1-DAM/Calendario.html', 'js/calendario-tiempo.js', 'js/calendario.js']
  .map(path => readFile(new URL('../' + path, import.meta.url), 'utf8')));

test('Calendario: guarda, muestra, vence y elimina la hora límite con el formulario real', async () => {
  const [html, time, app] = files;
  const { window } = new JSDOM(html, { runScripts: 'outside-only', url: 'https://test.invalid/DAM/DAM/1-DAM/Calendario.html' });
  try {
    let now = Date.parse('2026-12-08T12:59:59Z');
    const escrituras = [];
    let snapshotPersonal;
    let refrescar;
    let horario = {};
    let id = 0;
    const borra = Symbol('deleteField');
    const renderPersonal = () => snapshotPersonal(Object.entries(horario).map(([id, d]) => ({ id, data: () => d })));
    Object.assign(window, {
      Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } },
      setInterval: fn => { refrescar = fn; },
      CSS: { escape: value => value }, // Solo IDs sintéticos alfanuméricos.
      auth: { app: {} },
      watchAuth: callback => callback({ uid: 'personal-sintetico' }),
      puedeGestionarCalendarioGlobal: () => false,
      getFirestore: () => ({}), doc: (_, name, id) => ({ name, id }),
      collection: (_, name) => name,
      query: (name, field) => ({ name, field }),
      where: field => field,
      onSnapshot: (ref, callback) => {
        if (ref.field === 'ambito') callback([]);
        else if (ref.field === 'usuario_uid') { snapshotPersonal = callback; renderPersonal(); }
        else callback({ exists: () => false });
        return () => {};
      },
      serverTimestamp: () => ({}),
      deleteField: () => borra,
      addDoc: async (name, data) => {
        assert.equal(name, 'calendario_eventos');
        escrituras.push(data);
        horario = { ...horario, ['fake' + (++id)]: data };
        renderPersonal();
      },
      updateDoc: async (ref, data) => {
        assert.equal(ref.id, 'fake1');
        escrituras.push(data);
        const doc = { ...horario[ref.id], ...data };
        for (const [k, v] of Object.entries(doc)) if (v === borra) delete doc[k];
        horario[ref.id] = doc;
        renderPersonal();
      },
      deleteDoc: async () => assert.fail('No se debe eliminar el documento'),
      setDoc: async () => assert.fail('No se deben tocar marcas de tareas'),
    });
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; };
    window.HTMLElement.prototype.scrollIntoView = () => {};
    // Ejecutar el mismo módulo y plantilla que la web, con Firestore y el reloj aislados.
    window.eval(time.replaceAll('export function ', 'function '));
    window.eval(app.replace(/^import\s[\s\S]*?;$/gm, ''));
    const $ = sel => window.document.querySelector(sel);
    const form = $('#formEvento');
    const field = name => form.elements.namedItem(name);
    const submit = async () => {
      form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      await new Promise(resolve => setImmediate(resolve));
    };

    $('[data-accion="anadir"]').click();
    $('input[name="tipo"][value="tarea"]').click();
    assert.equal(field('horaLimite').closest('label').hidden, false);
    assert.equal(field('hora').closest('label').hidden, true);
    field('titulo').value = 'Entrega sintética';
    field('asignatura').selectedIndex = 1;
    field('horaLimite').value = '14:00';
    await submit();
    assert.equal(escrituras[0].hora, '14:00');
    assert.equal(escrituras[0].ambito, 'personal');
    assert.match($('#tareasList').textContent, /Hoy · 14:00/);
    assert.match(window.document.querySelector('[data-evid="fake1"]').textContent, /Entrega sintética/);
    assert.doesNotMatch($('#tareasVencidasList').textContent, /Entrega sintética/);

    now = Date.parse('2026-12-08T13:00:00Z');
    refrescar();
    assert.doesNotMatch($('#tareasList').textContent, /Entrega sintética/);
    assert.match($('#tareasVencidasList').textContent, /Vencida · 14:00/);
    $('#tareasVencidasList [data-evid="fake1"]').click();
    $('[data-accion="editar"][data-id="fake1"]').click();
    assert.equal(field('horaLimite').value, '14:00');
    field('horaLimite').value = '';
    await submit();
    assert.equal(escrituras[1].hora, borra);
    assert.equal(Object.keys(escrituras[1]).includes('ambito'), false);
    assert.match($('#tareasList').textContent, /Entrega sintética/);
    assert.doesNotMatch($('#tareasVencidasList').textContent, /Entrega sintética/);
  } finally { window.close(); }
});
