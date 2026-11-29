import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { createService } from '../src/service.js';
import { localToMs } from '../src/time.js';

const config = JSON.parse(readFileSync(new URL('../config/products.json', import.meta.url)));
const TZ = config.space.timezone;
const at = (day, hhmm) => localToMs(day, hhmm, TZ);

function setup(passes) {
  let clock = at('2026-11-30', '09:00');
  const db = openDb(':memory:');
  const cobot = { listPasses: async (m) => passes[m] ?? [] };
  const svc = createService({ db, cobot, config, now: () => clock });
  return { svc, db, set: (d, h) => { clock = at(d, h); } };
}
const bono = (count) => ({ m1: [{ id: 'p', cobotName: 'Bono 10 días', count, validFrom: '2026-01-01', validUntil: '2027-12-31' }] });

test('entrada descuenta medio día, salida a las 13:00 lo mantiene', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '09:00');
  let r = await svc.scan('m1');
  assert.equal(r.action, 'check_in'); assert.equal(r.remaining, 9.5); assert.equal(r.color, 'green');
  set('2026-11-30', '13:00');
  r = await svc.scan('m1');
  assert.equal(r.action, 'check_out'); assert.equal(r.dayUnits, 0.5); assert.equal(r.remaining, 9.5);
});

test('salida a las 16:00 cruzando franjas con >2 h ajusta a día completo', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '10:00'); await svc.scan('m1');
  set('2026-11-30', '16:00');
  const r = await svc.scan('m1');
  assert.equal(r.dayUnits, 1); assert.equal(r.remaining, 9);
});

test('13:50-14:10 = medio día', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '13:50'); await svc.scan('m1');
  set('2026-11-30', '14:10');
  assert.equal((await svc.scan('m1')).dayUnits, 0.5);
});

test('sin fichar salida: cierre automático a la hora de cierre = día completo', async () => {
  const { svc, set, db } = setup(bono(10));
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-12-01', '08:30');
  const r = await svc.scan('m1'); // primer escaneo del día siguiente: cierra el anterior y entra
  assert.equal(r.action, 'check_in');
  const v = db.prepare('SELECT * FROM visits ORDER BY id LIMIT 1').get();
  assert.equal(v.auto_closed, 1); assert.equal(v.check_out, at('2026-11-30', '19:00'));
  assert.equal(r.remaining, 8.5); // 1 (ayer) + 0.5 provisional hoy
});

test('doble escaneo accidental no cuenta como salida', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '09:01');
  assert.equal((await svc.scan('m1')).action, 'already_in');
});

test('naranja con 3 o menos, rojo sin saldo', async () => {
  const { svc, set } = setup(bono(3));
  set('2026-11-30', '09:00');
  assert.equal((await svc.scan('m1')).color, 'orange');
  const empty = setup({});
  empty.set('2026-11-30', '09:00');
  const r = await empty.svc.scan('m1');
  assert.equal(r.action, 'denied'); assert.equal(r.color, 'red');
});

test('último medio día: puede entrar, queda en rojo', async () => {
  const { svc, set } = setup({ m1: [{ id: 'p', cobotName: 'Bono 10 días', count: 0.5, validFrom: '2026-01-01', validUntil: '2027-12-31' }] });
  set('2026-11-30', '09:00');
  const r = await svc.scan('m1');
  assert.equal(r.action, 'check_in'); assert.equal(r.remaining, 0); assert.equal(r.color, 'red');
});

test('pase de día (sin medio día) descuenta 1 al entrar', async () => {
  const { svc, set } = setup({ m1: [{ id: 'p', cobotName: 'Pase de día', count: 2, validFrom: '2026-01-01', validUntil: '2027-12-31' }] });
  set('2026-11-30', '09:00');
  const r = await svc.scan('m1');
  assert.equal(r.remaining, 1); assert.equal(r.color, 'orange');
});

test('salir a comer y volver: un solo día completo, no dos', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '13:00'); await svc.scan('m1');
  set('2026-11-30', '15:00'); await svc.scan('m1');
  set('2026-11-30', '18:00');
  const r = await svc.scan('m1');
  assert.equal(r.dayUnits, 1); assert.equal(r.remaining, 9);
});

test('fuera de horario: no entra', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '19:30');
  assert.equal((await svc.scan('m1')).action, 'closed');
});

test('franja comprada: entra y sale varias veces sin coste extra, aunque no quede saldo', async () => {
  const { svc, set } = setup({ m1: [{ id: 'p', cobotName: 'Bono 10 días', count: 0.5, validFrom: '2026-01-01', validUntil: '2027-12-31' }] });
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '10:00'); await svc.scan('m1');
  set('2026-11-30', '11:00');
  let r = await svc.scan('m1');
  assert.equal(r.action, 'check_in'); assert.match(r.message, /sin coste extra/);
  set('2026-11-30', '13:30');
  r = await svc.scan('m1');
  assert.equal(r.dayUnits, 0.5); assert.equal(r.remaining, 0);
  set('2026-11-30', '15:00'); // franja de tarde no pagada y sin saldo
  assert.equal((await svc.scan('m1')).action, 'denied');
});

test('reentrada por la tarde con saldo: se descuenta medio día más al entrar', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '12:00'); await svc.scan('m1');
  set('2026-11-30', '15:00');
  const r = await svc.scan('m1');
  assert.equal(r.remaining, 9); assert.match(r.message, /medio día más/);
});

test('cortesía 15 (config): 9:00-14:10 = medio día', async () => {
  const { svc, set } = setup(bono(10));
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '14:10');
  assert.equal((await svc.scan('m1')).dayUnits, 0.5);
});

test('pase mensual que caduca y desaparece de Cobot: el histórico no genera descubierto', async () => {
  const data = { m1: [{ id: 'nov', cobotName: 'Bono 10 días', units: 2, validFrom: '2026-11-01', validUntil: '2026-11-30' }] };
  const db = openDb(':memory:');
  let clock = at('2026-11-30', '09:00');
  const svc = createService({ db, cobot: { listPasses: async (m) => data[m] ?? [] }, config, now: () => clock });
  await svc.scan('m1'); clock = at('2026-11-30', '18:00'); await svc.scan('m1'); // 1 día en noviembre
  data.m1 = [{ id: 'dic', cobotName: 'Bono 10 días', units: 2, validFrom: '2026-12-01', validUntil: '2026-12-31' }];
  clock = at('2026-12-01', '09:00');
  const r = await svc.scan('m1');
  assert.equal(r.overdraft, 0); assert.equal(r.remaining, 1.5);
});

test('si Cobot falla en la puerta, se usa el último saldo conocido', async () => {
  let fail = false;
  const db = openDb(':memory:');
  let clock = at('2026-11-30', '09:00');
  const cobot = { listPasses: async () => { if (fail) throw new Error('timeout'); return bono(10).m1; } };
  const svc = createService({ db, cobot, config, now: () => clock });
  await svc.status('m1');
  fail = true;
  const r = await svc.scan('m1');
  assert.equal(r.action, 'check_in'); assert.equal(r.remaining, 9.5);
});
