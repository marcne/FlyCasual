import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCobot } from '../src/cobot.js';

// Respuestas copiadas de la documentación oficial (dev.cobot.me, API 1).
test('normaliza time_passes/unused y extrae solo el id de membresía', async () => {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    const body = String(url).includes('access_token') ? { access_token: 't', token_type: 'bearer' }
      : String(url).endsWith('/api/user') ? { id: 'user-x', email: 'x@example.com', memberships: [
          { id: 'other', space_subdomain: 'otro' }, { id: '37856087504', space_subdomain: 'mi-espacio' }] }
      : [{ id: 'eaf3', created_at: '2026/01/05 10:00:00 +0000', expires_at: null, used_at: null, name: 'Bono 10 días', timespans: '9-5pm' },
         { id: 'used', created_at: '2026/01/05 10:00:00 +0000', expires_at: '2026/01/31 23:59:59 +0000', used_at: '2026/01/10 09:00:00 +0000', name: 'Bono 10 días' },
         { id: 'mes', created_at: '2026/01/01 00:00:00 +0000', expires_at: '2026/01/31 23:59:59 +0000', used_at: null, name: 'Pase de día' }];
    return { ok: true, json: async () => body };
  };
  const c = createCobot({ mode: 'live', subdomain: 'mi-espacio' });
  assert.equal(await c.membershipIdFromCode('code', 'https://x/cb'), '37856087504');
  assert.deepEqual(await c.listPasses('37856087504'), [
    { id: 'eaf3', cobotName: 'Bono 10 días', units: 1, validFrom: '2026-01-05', validUntil: '9999-12-31' },
    { id: 'mes', cobotName: 'Pase de día', units: 1, validFrom: '2026-01-01', validUntil: '2026-01-31' },
  ]);
  assert.match(calls.at(-1), /^https:\/\/mi-espacio\.cobot\.me\/api\/memberships\/37856087504\/time_passes\/unused$/);
});
