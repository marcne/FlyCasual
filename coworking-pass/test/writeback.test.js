import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
import { createService } from '../src/service.js';
import { membershipIdFromUrl } from '../src/cobot.js';
import { localToMs } from '../src/time.js';

const config = JSON.parse(readFileSync(new URL('../config/products.json', import.meta.url)));
const at = (d, h) => localToMs(d, h, config.space.timezone);

// Cobot simulado: un registro por pase, borrables.
function fakeCobot(n, { failDeletes = 0 } = {}) {
  const passes = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, cobotName: 'Bono 10 días', units: 1, validFrom: '2026-01-01', validUntil: '9999-12-31' }));
  const deleted = [];
  let fails = failDeletes;
  return {
    deleted,
    listPasses: async () => passes.filter((p) => !deleted.includes(p.id)),
    deletePass: async (id) => { if (fails-- > 0) throw new Error('Cobot delete 500'); deleted.push(id); },
  };
}
function setup(cobot) {
  let clock = at('2026-11-30', '09:00');
  const db = openDb(':memory:');
  const svc = createService({ db, cobot, config, now: () => clock });
  return { svc, db, set: (d, h) => { clock = at(d, h); }, advance: (ms) => { clock += ms; } };
}

test('dos medios días gastan un pase: se borra en Cobot y el saldo no cambia', async () => {
  const cobot = fakeCobot(3);
  const { svc, set } = setup(cobot);
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '12:00'); await svc.scan('m1');          // medio día: el pase p0 queda a medias
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, []);
  set('2026-12-01', '15:00'); await svc.scan('m1');
  set('2026-12-01', '18:00');
  const before = await svc.scan('m1');                       // segundo medio día: p0 gastado
  assert.equal(before.remaining, 2);
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, ['p0']);
  const after = await svc.status('m1');                     // Cobot ya no lista p0
  assert.equal(after.remaining, 2); assert.equal(after.overdraft, 0);
});

test('con alguien dentro no se borra nada: su cargo provisional aún puede bajar', async () => {
  const cobot = fakeCobot(2);
  const { svc, set } = setup(cobot);
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '13:00'); await svc.scan('m1');
  set('2026-11-30', '15:00'); await svc.scan('m1');          // dentro: provisional 1 día
  assert.equal(await svc.syncConsumed('m1'), 0);
  set('2026-11-30', '18:00'); await svc.scan('m1');          // cierra: 1 día real
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, ['p0']);
});

test('si Cobot falla al borrar, se reintenta más tarde y el saldo no se ve afectado', async () => {
  const cobot = fakeCobot(2, { failDeletes: 1 });
  const { svc, set, advance, db } = setup(cobot);
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-11-30', '18:00'); await svc.scan('m1');
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, []);
  assert.equal(db.prepare('SELECT attempts FROM cobot_outbox').get().attempts, 1);
  assert.equal((await svc.status('m1')).remaining, 1);
  await svc.processOutbox();                                  // aún no toca reintentar
  assert.deepEqual(cobot.deleted, []);
  advance(3 * 60_000);
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, ['p0']);
  assert.equal((await svc.status('m1')).remaining, 1);
});

test('el cierre automático también borra el pase gastado', async () => {
  const cobot = fakeCobot(2);
  const { svc, set } = setup(cobot);
  set('2026-11-30', '09:00'); await svc.scan('m1');
  set('2026-12-01', '09:00'); await svc.scan('m1');          // cierra ayer a las 19:00 = 1 día
  await new Promise((r) => setImmediate(r));
  await svc.processOutbox();
  assert.deepEqual(cobot.deleted, ['p0']);
});

test('un pase retirado por un admin en Cobot (no por la app) pierde su saldo', async () => {
  const cobot = fakeCobot(3);
  const { svc } = setup(cobot);
  assert.equal((await svc.status('m1')).remaining, 3);
  cobot.deleted.push('p2');                                   // lo quita un admin
  await svc.refreshMember('m1');
  assert.equal((await svc.status('m1')).remaining, 2);
});

test('aviso de Cobot: se extrae solo el id de membresía', () => {
  assert.equal(membershipIdFromUrl('{"url": "https://co-up.cobot.me/api/memberships/93207605"}'), '93207605');
  assert.equal(membershipIdFromUrl('no json'), null);
  assert.equal(membershipIdFromUrl('{"url": "https://co-up.cobot.me/api/check_ins/1"}'), null);
});
