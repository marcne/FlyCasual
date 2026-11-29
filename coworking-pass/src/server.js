// Servidor HTTP sin dependencias. Ver README para variables de entorno.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { openDb } from './db.js';
import { createCobot, membershipIdFromUrl } from './cobot.js';
import { createService } from './service.js';
import { renderResult, renderMessage, renderKiosk, renderAdmin } from './views.js';
import { localParts } from './time.js';

const env = (k, d) => process.env[k] ?? d;
const PORT = Number(env('PORT', 3000));
const BASE_URL = env('BASE_URL', `http://localhost:${PORT}`);
const SECRET = env('APP_SECRET', '');
const KIOSK_KEY = env('KIOSK_KEY', '');
const ADMIN_KEY = env('ADMIN_KEY', '');
const WEBHOOK_SECRET = env('COBOT_WEBHOOK_SECRET', '');
const REQUIRE_ROTATING_QR = env('REQUIRE_ROTATING_QR', 'true') === 'true';
const QR_WINDOW_S = 30;

if (!SECRET || SECRET.length < 32) { console.error('APP_SECRET (>= 32 caracteres) es obligatorio'); process.exit(1); }

const config = JSON.parse(readFileSync(env('PRODUCTS_FILE', new URL('../config/products.json', import.meta.url)), 'utf8'));
const db = openDb(env('DB_PATH', 'data/coworking.db'));
const cobot = createCobot();
const svc = createService({ db, cobot, config });

// ---------- utilidades de seguridad ----------
const hmac = (s) => createHmac('sha256', SECRET).update(s).digest('base64url');
const safeEq = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const sign = (v) => `${v}.${hmac(v)}`;
const unsign = (s) => { const i = s?.lastIndexOf('.') ?? -1; if (i < 0) return null; const v = s.slice(0, i); return safeEq(hmac(v), s.slice(i + 1)) ? v : null; };

// QR rotativo: el código cambia cada 30 s y solo se puede leer delante de la pantalla.
const qrCode = (w = Math.floor(Date.now() / 1000 / QR_WINDOW_S)) => sign(`q${w}`);
function qrValid(code) {
  const v = unsign(code);
  if (!v?.startsWith('q')) return false;
  const age = Math.floor(Date.now() / 1000 / QR_WINDOW_S) - Number(v.slice(1));
  return age >= 0 && age <= 3; // ~90-120 s de margen para redes lentas
}
// Permiso temporal para completar el primer login sin que caduque el QR (10 min).
const grant = () => sign(`g${Date.now()}`);
const grantValid = (g) => { const v = unsign(g); return !!v?.startsWith('g') && Date.now() - Number(v.slice(1)) < 10 * 60_000; };

const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map((c) => {
  const i = c.indexOf('='); return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1))];
}));
const secure = BASE_URL.startsWith('https');
const setCookie = (name, val, maxAge) =>
  `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

function memberFromDevice(req) {
  const tok = cookies(req).dev;
  if (!tok) return null;
  const row = db.prepare('SELECT member_id FROM devices WHERE token_hash = ?').get(sha(tok));
  if (row) db.prepare('UPDATE devices SET last_seen = ? WHERE token_hash = ?').run(Date.now(), sha(tok));
  return row?.member_id ?? null;
}

// ---------- rutas ----------
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', ...headers });
  res.end(body);
};
const redirect = (res, to, headers = {}) => { res.writeHead(302, { location: to, 'cache-control': 'no-store', ...headers }); res.end(); };
const keyOk = (key, expected) => expected && key && safeEq(sha(key), sha(expected));

async function handle(req, res) {
  const url = new URL(req.url, BASE_URL);
  const q = url.searchParams;

  if (url.pathname === '/scan') {
    const scanOk = !REQUIRE_ROTATING_QR || qrValid(q.get('c') || '') || grantValid(q.get('g') || '');
    if (!scanOk) return send(res, 403, renderMessage('QR caducado', 'Escanea el código que aparece en la pantalla de la entrada.', 'red'));
    const member = memberFromDevice(req);
    if (!member) return startLogin(res, `/scan?g=${encodeURIComponent(grant())}`);
    const result = await svc.scan(member);
    send(res, 200, renderResult(result, config));
    svc.processOutbox().catch((e) => console.error('outbox', e.message));
    return;
  }

  if (url.pathname === '/auth/callback') {
    const st = unsign(cookies(req).st || '');
    if (!st || st.split('|')[0] !== q.get('state')) return send(res, 400, renderMessage('Error', 'Sesión de acceso no válida. Vuelve a escanear.', 'red'));
    const next = st.split('|')[1] || '/';
    let memberId;
    try { memberId = await cobot.membershipIdFromCode(q.get('code'), `${BASE_URL}/auth/callback`); }
    catch (e) { console.error('cobot oauth', e.message); return send(res, 502, renderMessage('Error', 'No se pudo validar con Cobot.', 'red')); }
    if (!memberId) return send(res, 403, renderMessage('Sin membresía', 'Tu cuenta de Cobot no tiene membresía en este espacio.', 'red'));
    const tok = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO devices (token_hash, member_id, created_at) VALUES (?,?,?)').run(sha(tok), memberId, Date.now());
    return redirect(res, next.startsWith('/') ? next : '/', { 'set-cookie': [setCookie('dev', tok, 31536000), setCookie('st', '', 0)] });
  }

  if (url.pathname === '/auth/dev-login' && cobot.mode === 'mock') {
    if (!q.get('member')) return send(res, 200, renderMessage('Login de pruebas', `
      <form method="get"><input type="hidden" name="state" value="${esc(q.get('state'))}">
      <input name="member" placeholder="m-demo-1" style="font-size:1.2rem;padding:.5rem">
      <button style="font-size:1.2rem">Entrar</button></form>`, 'neutral'));
    return redirect(res, `/auth/callback?state=${encodeURIComponent(q.get('state'))}&code=${encodeURIComponent(q.get('member'))}`);
  }

  if (url.pathname === '/auth/forget') {
    const tok = cookies(req).dev;
    if (tok) db.prepare('DELETE FROM devices WHERE token_hash = ?').run(sha(tok));
    return send(res, 200, renderMessage('Dispositivo desvinculado', 'Este móvil ya no está asociado a tu membresía.', 'neutral'), { 'set-cookie': setCookie('dev', '', 0) });
  }

  if (url.pathname === '/me') {
    const member = memberFromDevice(req);
    if (!member) return send(res, 200, renderMessage('Sin vincular', 'Escanea el QR de la entrada para vincular este móvil.', 'neutral'));
    const s = await svc.status(member);
    return send(res, 200, renderResult({ action: 'status', color: s.color, remaining: s.remaining, productName: s.product?.name,
      halfDaysLeft: s.product?.allowsHalfDay ? Math.floor(s.remaining * 2) : null, message: 'Tu saldo actual.' }, config));
  }

  if (url.pathname === '/kiosk') {
    if (!keyOk(q.get('key'), KIOSK_KEY)) return send(res, 403, 'Forbidden');
    return send(res, 200, renderKiosk(REQUIRE_ROTATING_QR ? QR_WINDOW_S : 0));
  }
  if (url.pathname === '/kiosk/code') {
    if (!keyOk(q.get('key'), KIOSK_KEY)) return send(res, 403, 'Forbidden');
    const target = REQUIRE_ROTATING_QR ? `${BASE_URL}/scan?c=${encodeURIComponent(qrCode())}` : `${BASE_URL}/scan`;
    return send(res, 200, JSON.stringify({ url: target, ttl: QR_WINDOW_S }), { 'content-type': 'application/json' });
  }

  if (url.pathname === '/admin' || url.pathname === '/admin/export.csv') {
    if (!keyOk(q.get('key'), ADMIN_KEY)) return send(res, 403, 'Forbidden');
    const from = q.get('from') || localParts(Date.now(), config.space.timezone).day.slice(0, 8) + '01';
    const rows = db.prepare(`SELECT c.member_id, c.day, c.product_id, c.units, c.reason,
        (SELECT MIN(check_in) FROM visits v WHERE v.member_id=c.member_id AND v.day=c.day) AS first_in,
        (SELECT MAX(check_out) FROM visits v WHERE v.member_id=c.member_id AND v.day=c.day) AS last_out,
        (SELECT MAX(auto_closed) FROM visits v WHERE v.member_id=c.member_id AND v.day=c.day) AS auto
      FROM day_charges c WHERE c.day >= ? ORDER BY c.day DESC, c.member_id`).all(from);
    if (url.pathname.endsWith('.csv')) {
      const fmt = (ms) => (ms ? new Date(ms).toISOString() : '');
      const csv = ['member_id,day,product_id,units,reason,first_in,last_out,auto_closed',
        ...rows.map((r) => [r.member_id, r.day, r.product_id, r.units, `"${r.reason ?? ''}"`, fmt(r.first_in), fmt(r.last_out), r.auto ? 1 : 0].join(','))].join('\n');
      return send(res, 200, csv, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename=consumos-${from}.csv` });
    }
    const outbox = db.prepare("SELECT status, COUNT(*) n FROM cobot_outbox GROUP BY status").all();
    const failed = db.prepare("SELECT pass_id, member_id, attempts, last_error FROM cobot_outbox WHERE status = 'failed' OR (status = 'pending' AND attempts > 0) ORDER BY created_at").all();
    return send(res, 200, renderAdmin(rows, from, q.get('key'), config.space.timezone, { outbox, failed }));
  }

  // Avisos de Cobot (membership_added_time_passes / membership_removed_time_passes).
  // Cobot no firma los avisos: el secreto va en la ruta. El cuerpo solo trae la URL de la membresía.
  if (req.method === 'POST' && url.pathname.startsWith('/cobot/webhook/')) {
    if (!WEBHOOK_SECRET || !keyOk(url.pathname.slice('/cobot/webhook/'.length), WEBHOOK_SECRET)) return send(res, 403, 'Forbidden');
    const body = await readBody(req, 4096);
    const memberId = membershipIdFromUrl(body);
    send(res, 200, 'ok', { 'content-type': 'text/plain' });
    if (memberId) svc.refreshMember(memberId).catch((e) => console.error('webhook', e.message));
    return;
  }

  if (url.pathname === '/health') return send(res, 200, 'ok', { 'content-type': 'text/plain' });
  return send(res, 404, renderMessage('No encontrado', '', 'neutral'));
}

function startLogin(res, next) {
  const state = randomBytes(16).toString('base64url');
  return redirect(res, cobot.authorizeUrl(state, `${BASE_URL}/auth/callback`), { 'set-cookie': setCookie('st', sign(`${state}|${next}`), 900) });
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > max) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

createServer((req, res) => handle(req, res).catch((e) => {
  console.error(e);
  send(res, 500, renderMessage('Error', 'Algo ha fallado. Avisa en recepción.', 'red'));
})).listen(PORT, () => console.log(`coworking-pass en ${BASE_URL} (Cobot: ${cobot.mode})`));

// Cierre automático cada 5 min (además del cierre perezoso en cada escaneo) y cola hacia Cobot cada minuto.
setInterval(() => { try { const n = svc.autoClose(); if (n) console.log(`auto-checkout: ${n}`); } catch (e) { console.error(e); } }, 5 * 60_000).unref();
setInterval(() => { svc.processOutbox().then((n) => n && console.log(`cobot: ${n} pases borrados`)).catch((e) => console.error(e)); }, 60_000).unref();
