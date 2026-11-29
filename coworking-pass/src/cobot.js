// Adaptador de Cobot. ÚNICO punto de contacto con Cobot: si la API real difiere, solo cambia este fichero.
//
// Verificado contra https://dev.cobot.me (API 1, 29-11-2026):
//  - OAuth: www.cobot.me/oauth/authorize y /oauth/access_token. Los tokens no caducan.
//  - GET www.cobot.me/api/user (scope read_user) -> { id, email, memberships: [{ id, space_subdomain, ... }] }
//  - GET {sub}.cobot.me/api/memberships/:id/time_passes/unused (scope read_time_passes, token de admin)
//    -> [{ id, name, created_at, expires_at, used_at, timespans }]  Un registro = un pase.
//  - DELETE {sub}.cobot.me/api/time_passes/:id (scope write_time_passes): la app borra los pases ya gastados.
//  - POST {sub}.cobot.me/api/subscriptions (scope write_subscriptions): avisos de compra (ver cobot-subscribe.js).
//  Los time passes no existen en la API 2; por eso se usa la API 1.
//  Nunca se usa el fichaje de Cobot (work_sessions / check_ins): gasta un pase entero por día y elige él cuál.
// Las rutas se pueden sobrescribir por variables de entorno sin tocar código.
//
// Minimización de datos: Cobot devuelve nombre/email en /user. Este módulo extrae SOLO el id de
// membresía y descarta el resto en memoria; nunca se registra ni se persiste.
import { readFileSync } from 'node:fs';

const env = (k, d) => process.env[k] ?? d;

export function createCobot(cfg = {}) {
  const mode = cfg.mode ?? env('COBOT_MODE', 'live');
  const sub = cfg.subdomain ?? env('COBOT_SUBDOMAIN', '');
  const urls = {
    authorize: env('COBOT_AUTHORIZE_URL', 'https://www.cobot.me/oauth/authorize'),
    token: env('COBOT_TOKEN_URL', 'https://www.cobot.me/oauth/access_token'),
    user: env('COBOT_USER_URL', 'https://www.cobot.me/api/user'),
    passes: env('COBOT_PASSES_URL', `https://${sub}.cobot.me/api/memberships/{membership_id}/time_passes/unused`),
  };
  const clientId = env('COBOT_CLIENT_ID', '');
  const clientSecret = env('COBOT_CLIENT_SECRET', '');
  const scope = env('COBOT_SCOPE', 'read_user');
  const spaceToken = env('COBOT_SPACE_TOKEN', ''); // token de admin del espacio, scope read_time_passes

  if (mode === 'mock') {
    const file = cfg.mockFile ?? env('COBOT_MOCK_FILE', new URL('../data/mock-passes.json', import.meta.url));
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const deleted = new Set();
    return {
      mode,
      authorizeUrl: (state, redirect) => `/auth/dev-login?state=${encodeURIComponent(state)}&redirect=${encodeURIComponent(redirect)}`,
      async membershipIdFromCode(code) { return code; }, // en mock el "code" es el member id
      // Como Cobot: un registro por pase. { count: 10 } se expande a 10 pases.
      async listPasses(memberId) {
        return (data[memberId] ?? []).flatMap((p) => {
          if (p.count == null) return [p];
          const whole = Math.floor(p.count), out = [];
          for (let i = 0; i < whole; i++) out.push({ ...p, id: `${p.id}-${i}`, units: 1, count: undefined });
          if (p.count > whole) out.push({ ...p, id: `${p.id}-r`, units: p.count - whole, count: undefined });
          return out;
        }).filter((p) => !deleted.has(p.id));
      },
      async deletePass(id) { deleted.add(id); },
    };
  }

  return {
    mode,
    authorizeUrl(state, redirect) {
      const u = new URL(urls.authorize);
      u.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, scope, state });
      return u.toString();
    },
    async membershipIdFromCode(code, redirect) {
      const tr = await fetch(urls.token, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect }),
      });
      if (!tr.ok) throw new Error(`Cobot token ${tr.status}`);
      const { access_token } = await tr.json();
      const ur = await fetch(urls.user, { headers: { authorization: `Bearer ${access_token}` } });
      if (!ur.ok) throw new Error(`Cobot user ${ur.status}`);
      const user = await ur.json();
      // Solo la membresía de NUESTRO espacio. Todo lo demás se descarta aquí.
      const m = (user.memberships || []).find((x) => x.space_subdomain === sub);
      return m ? String(m.id) : null;
    },
    async listPasses(memberId) {
      const r = await fetch(urls.passes.replace('{membership_id}', encodeURIComponent(memberId)), {
        headers: { authorization: `Bearer ${spaceToken}` },
      });
      if (!r.ok) throw new Error(`Cobot passes ${r.status}`);
      const raw = await r.json();
      // Solo producto y vigencia. Fechas Cobot: "2010/01/01 00:00:00 +0000".
      const day = (v, d) => (v ? String(v).slice(0, 10).replaceAll('/', '-') : d);
      return raw.filter((p) => !p.used_at).map((p) => ({
        id: String(p.id),
        cobotName: p.name ?? '',
        units: 1,
        validFrom: day(p.created_at, '1970-01-01'),
        validUntil: day(p.expires_at, '9999-12-31'),
      }));
    },
    async deletePass(id) {
      const r = await fetch(`https://${sub}.cobot.me/api/time_passes/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${spaceToken}` },
      });
      if (r.status === 404) return; // ya no existe: el objetivo está cumplido
      if (!r.ok) throw new Error(`Cobot delete ${r.status}`);
    },
  };
}

// Cuerpo de un aviso de Cobot: {"url": "https://<sub>.cobot.me/api/memberships/<id>"} -> id
export function membershipIdFromUrl(body) {
  try { return /\/api\/memberships\/([^/?#"]+)/.exec(JSON.parse(body).url)?.[1] ?? null; } catch { return null; }
}
