import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceDay, marginalOnEntry, computeBalance, trafficLight, toMin } from '../src/pricing.js';

const half = {
  allowsHalfDay: true, granularityMinutes: 1, shortStayMaxMinutes: 120, courtesyMinutes: 0,
  bands: [{ name: 'mañana', start: '09:00', end: '14:00' }, { name: 'tarde', start: '14:00', end: '19:00' }],
};
const iv = (a, b) => ({ start: toMin(a), end: toMin(b) });

test('mañana sola = medio día', () => assert.equal(priceDay([iv('09:00', '13:30')], half).units, 0.5));
test('tarde sola = medio día', () => assert.equal(priceDay([iv('15:00', '19:00')], half).units, 0.5));
test('13:50-14:10 cruza franjas pero <= 2 h = medio día', () =>
  assert.equal(priceDay([iv('13:50', '14:10')], half).units, 0.5));
test('13:00-15:01 (2h01) cruza franjas = día completo', () =>
  assert.equal(priceDay([iv('13:00', '15:01')], half).units, 1));
test('exactamente 2 h cruzando = medio día', () => assert.equal(priceDay([iv('13:00', '15:00')], half).units, 0.5));
test('salir a comer y volver se agrega en el día', () =>
  assert.equal(priceDay([iv('09:00', '13:00'), iv('15:00', '18:00')], half).units, 1));
test('dos visitas cortas en la misma franja = medio día', () =>
  assert.equal(priceDay([iv('09:00', '10:00'), iv('11:00', '13:00')], half).units, 0.5));
test('nunca más de 1 día', () => assert.equal(priceDay([iv('08:00', '19:00')], half).units, 1));
test('tolerancia: 9:00-14:15 con 20 min de cortesía = medio día', () =>
  assert.equal(priceDay([iv('09:00', '14:15')], { ...half, courtesyMinutes: 20 }).units, 0.5));
test('producto sin medio día = 1', () =>
  assert.equal(priceDay([iv('10:00', '10:30')], { ...half, allowsHalfDay: false }).units, 1));
test('granularidad redondea hacia arriba', () =>
  assert.equal(priceDay([iv('10:00', '10:07')], { ...half, granularityMinutes: 15 }).minutes, 15));

test('FIFO consume primero el pase que caduca antes y descarta el caducado', () => {
  const passes = [
    { id: 'a', units: 2, validFrom: '2026-01-01', validUntil: '2026-06-30' },
    { id: 'b', units: 10, validFrom: '2026-01-01', validUntil: '2026-12-31' },
  ];
  const charges = [{ day: '2026-03-01', units: 1 }, { day: '2026-07-01', units: 0.5 }];
  // a: 1 usado, 1 caduca sin usar. b: 0.5 usado.
  assert.deepEqual(computeBalance(passes, charges, '2026-07-02').remaining, 9.5);
});
test('descubierto si no hay saldo', () =>
  assert.equal(computeBalance([], [{ day: '2026-01-01', units: 1 }], '2026-01-02').remaining, -1));

test('semáforo', () => {
  assert.equal(trafficLight(5, 0.5), 'green');
  assert.equal(trafficLight(3, 0.5), 'orange');
  assert.equal(trafficLight(0.5, 0.5), 'orange');
  assert.equal(trafficLight(0, 0.5), 'red');
  assert.equal(trafficLight(0.5, 1), 'red');
});

test('cortesía de 15: 9:00-14:15 = medio día; 9:00-14:16 = día completo', () => {
  const c = { ...half, courtesyMinutes: 15 };
  assert.equal(priceDay([iv('09:00', '14:15')], c).units, 0.5);
  assert.equal(priceDay([iv('09:00', '14:16')], c).units, 1);
});
test('cortesía por delante: 13:50-19:00 = medio día (tarde)', () =>
  assert.equal(priceDay([iv('13:50', '19:00')], { ...half, courtesyMinutes: 15 }).units, 0.5));
test('compatibilidad: bandToleranceMinutes sigue funcionando', () => {
  const { courtesyMinutes, ...legacy } = half;
  assert.equal(priceDay([iv('09:00', '14:15')], { ...legacy, bandToleranceMinutes: 20 }).units, 0.5);
});
test('reentrada en franja pagada: coste 0; en franja nueva: 0,5', () => {
  const morning = [iv('09:00', '11:00')];
  assert.equal(marginalOnEntry(morning, toMin('12:00'), half), 0);
  assert.equal(marginalOnEntry(morning, toMin('15:00'), half), 0.5);
  assert.equal(marginalOnEntry([iv('09:00', '16:00')], toMin('17:00'), half), 0);
  assert.equal(marginalOnEntry([], toMin('09:00'), half), 0.5);
});
